"""Isolated payment orchestration tests; no network payment provider."""
import concurrent.futures
import http.client
import json
import os
import tempfile
import threading
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import booking


class FakeGateway:
    mode = "alipay"
    gateway = "https://synthetic.example.test/gateway"
    app_id = "synthetic_app"
    seller_id = "synthetic_seller"

    def __init__(self):
        self.created = []
        self.result = None
        self.fail = False

    def precreate(self, number, amount, subject):
        self.created.append((number, amount, subject))
        if self.fail:
            raise TimeoutError()
        return "https://qr.alipay.com/synthetic123"

    def query(self, number):
        return self.result

    def parse_notify(self, raw):
        if raw != b"verified=synthetic":
            raise ValueError("invalid signature")
        return self.result


class Payments(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "db.sqlite3"
        self.gateway = FakeGateway()
        self.store = booking.Store(self.path, self.gateway)
        with self.store.connection() as db:
            db.execute("INSERT INTO portal_users VALUES (1,'synthetic','synthetic@example.test','customer','unused','unused',0)")

    def tearDown(self):
        self.temp.cleanup()

    def create(self, owner=1):
        value = {"requestId": str(uuid.uuid4()), "service": "install", "email": "synthetic@example.test", "consent": True, "expectedPrice": 29}
        return self.store.create(value, owner)[0]["orderId"], value

    def verified(self, order_id, trade="synthetic_trade"):
        return {"out_trade_no": order_id.replace("-", ""), "amount_fen": 2900, "trade_no": trade}

    def test_atomic_v4_migration_preserves_all_old_rows_and_no_collection(self):
        order_id, _ = self.create(owner=None)
        with self.store.connection() as db:
            for table in ("fulfillments", "regional_prices", "membership_offers", "payment_intents"):
                db.execute("DROP TABLE " + table)
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute("PRAGMA user_version=4")
            tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            before = {table: [tuple(row) for row in db.execute("SELECT * FROM " + table)] for table in tables}
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: booking.Store(self.path, self.gateway), range(4)))
        migrated = booking.Store(self.path, self.gateway)
        with migrated.connection() as db:
            for table, rows in before.items():
                self.assertEqual([tuple(row) for row in db.execute("SELECT * FROM " + table)], rows)
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], booking.SCHEMA_VERSION)
            self.assertEqual(db.execute("SELECT count(*) FROM payment_intents").fetchone()[0], 0)
        self.assertEqual(self.gateway.created, [])
        self.assertNotIn("paymentMode", migrated.progress({"orderId": order_id, "email": "synthetic@example.test", "action": "read"}))

    def test_idempotency_concurrency_and_manual_bypass(self):
        order_id, value = self.create()
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.store.create(value, 1), range(8)))
            list(pool.map(lambda _: self.store.accept_payment(self.verified(order_id)), range(8)))
        self.assertEqual(len(self.gateway.created), 1)
        self.assertEqual(self.gateway.created[0][1], 2900)
        for action in ("paid", "paylink", "reopen", "cancelled"):
            with self.assertRaises(ValueError):
                self.store.mutate(order_id, action, 29, "https://qr.alipay.com/synthetic123")
        with self.assertRaises(booking.Conflict):
            self.store.progress({"orderId": order_id, "action": "reported"}, owner=1)
        self.store.mutate(order_id, "confirmed")
        self.store.mutate(order_id, "done")
        self.store.accept_payment(self.verified(order_id))
        self.assertEqual(self.store.show(order_id)["stage"], "done")
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM portal_audit WHERE action='payment_verified'").fetchone()[0], 1)

    def test_amount_and_unique_transaction_fail_closed(self):
        order_id, _ = self.create()
        bad = dict(self.verified(order_id), amount_fen=29)
        with self.assertRaises(ValueError):
            self.store.accept_payment(bad)
        self.assertEqual(self.store.show(order_id)["stage"], "awaiting_payment")
        self.store.accept_payment(self.verified(order_id))
        self.gateway.precreate = lambda *args: "https://qr.alipay.com/synthetic456"
        other, _ = self.create()
        with self.assertRaises(Exception):
            self.store.accept_payment(self.verified(other))
        self.assertEqual(self.store.show(other)["stage"], "awaiting_payment")

    def test_uncertain_create_only_queries_and_expiry_hides_url(self):
        self.gateway.fail = True
        order_id, value = self.create()
        self.store.create(value, 1)
        self.assertEqual(len(self.gateway.created), 1)
        self.assertEqual(self.store.portal_orders(1)[0]["paymentState"], "review")
        self.gateway.result = self.verified(order_id)
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET next_query_at=0")
        self.assertEqual(self.store.reconcile_once(), 1)
        self.assertEqual(self.store.show(order_id)["stage"], "paid")
        self.assertEqual(self.store.reconcile_once(), 0)
        self.gateway.fail = False
        self.gateway.precreate = lambda *args: "https://qr.alipay.com/synthetic789"
        other, _ = self.create()
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET expires_at=0,next_query_at=? WHERE order_id=?", (int(booking.time.time()) + 60, other))
        self.store.reconcile_once()
        status = self.store.progress({"orderId": other, "action": "read"}, owner=1)
        self.assertEqual(status["paymentState"], "review")
        self.assertIsNone(status["paymentUrl"])
        self.gateway.result = self.verified(other, "late_synthetic")
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET next_query_at=0 WHERE order_id=?", (other,))
        self.assertEqual(self.store.reconcile_once(), 1)

    def test_gateway_binding_expiry_and_transient_query_failure(self):
        order_id, _ = self.create()
        replacement = FakeGateway()
        replacement.seller_id = "other_synthetic_seller"
        other = booking.Store(self.path, replacement)
        self.assertEqual(other.portal_orders(1)[0]["paymentState"], "review")
        self.assertIsNone(other.progress({"orderId": order_id, "action": "read"}, 1)["paymentUrl"])
        with self.assertRaises(ValueError):
            other.accept_payment(self.verified(order_id))
        self.assertEqual(other.reconcile_once(), 0)
        disabled = booking.Store(self.path)
        self.assertIsNone(disabled.progress({"orderId": order_id, "action": "read"}, 1)["paymentUrl"])
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET next_query_at=0")
        self.gateway.query = lambda _: (_ for _ in ()).throw(TimeoutError())
        self.store.reconcile_once()
        self.assertEqual(self.store.portal_orders(1)[0]["paymentState"], "waiting")
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET expires_at=0")
        self.assertIsNone(self.store.progress({"orderId": order_id, "action": "read"}, 1)["paymentUrl"])
        self.assertEqual(self.store.portal_orders(1)[0]["paymentState"], "review")

    def test_duplicate_provider_url_enters_review_without_reissue(self):
        self.create()
        order_id, value = self.create()
        self.assertEqual(self.store.progress({"orderId": order_id, "action": "read"}, 1)["paymentState"], "review")
        self.store.create(value, 1)
        self.assertEqual(len(self.gateway.created), 2)

    def test_reconciliation_is_fair_and_stops_after_one_day(self):
        for _ in range(55):
            order_id, _ = self.create(owner=None)
            with self.store.connection() as db:
                self.store._new_intent(db, order_id, 29)
        queried = []
        self.gateway.query = lambda number: queried.append(number)
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET next_query_at=0")
        self.store.reconcile_once()
        self.assertEqual(len(queried), 50)
        self.store.reconcile_once()
        self.assertEqual(len(set(queried)), 55)
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET next_query_at=0,created_at=0")
        self.store.reconcile_once()
        self.assertEqual(len(queried), 55)

    def test_quote_only_enables_owned_inquiries_and_cli_redacts_auto_url(self):
        self.store.set_price("install", None)
        def inquiry(owner):
            value = {"requestId": str(uuid.uuid4()), "service": "install", "email": "synthetic@example.test", "consent": True, "expectedPrice": None}
            return self.store.create(value, owner)[0]["orderId"]
        manual = inquiry(None)
        automatic = inquiry(1)
        self.store.quote(manual, 29)
        self.assertEqual(len(self.gateway.created), 0)
        self.store.quote(automatic, 29)
        self.assertEqual(len(self.gateway.created), 1)
        self.assertIsNone(self.store.show(automatic)["payment_url"])
        self.assertIsNone(next(row for row in self.store.orders(100) if row["order_id"] == automatic)["payment_url"])
        self.assertEqual(self.store.progress({"orderId": automatic, "action": "read"}, 1)["paymentState"], "waiting")

    def test_staff_recheck_permissions_cooldown_and_late_recovery(self):
        order_id, _ = self.create()
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET created_at=?,expires_at=0,next_query_at=0", (int(booking.time.time()) - 2 * 86400,))
            db.execute("INSERT INTO portal_users VALUES (2,'staff_synthetic','staff@example.test','staff','unused','unused',0)")
            db.execute("INSERT INTO portal_users VALUES (3,'admin_synthetic','admin@example.test','admin','unused','unused',0)")
            customer = self.store._session(db, 1)
            staff = self.store._session(db, 2)
            admin = self.store._session(db, 3)
        self.assertEqual(self.store.reconcile_once(), 0)
        with booking.BookingServer(self.store, 0) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                def call(token=None):
                    conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                    headers = {"Origin": booking.ORIGIN, "Content-Type": "application/json"}
                    if token:
                        headers["Cookie"] = booking.COOKIE_NAME + "=" + token
                    conn.request("POST", "/api/portal/manage", json.dumps({"orderId": order_id, "action": "recheck"}), headers)
                    response = conn.getresponse()
                    result = response.status, json.loads(response.read())
                    conn.close()
                    return result
                self.assertEqual(call()[0], 401)
                self.assertEqual(call(customer)[0], 403)
                with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
                    results = list(pool.map(call, [staff, admin, staff]))
                self.assertEqual(sum(status == 200 for status, _ in results), 1)
                self.assertEqual(sum(status == 429 for status, _ in results), 2)
                self.assertIn((200, {"ok": True, "verified": False}), results)
                with self.store.connection() as db:
                    db.execute("UPDATE payment_intents SET last_recheck_at=0")
                self.gateway.result = self.verified(order_id)
                self.assertEqual(call(admin), (200, {"ok": True, "verified": True}))
                self.assertEqual(call(staff)[0], 409)
            finally:
                server.shutdown()
                thread.join()
        self.assertEqual(self.store.show(order_id)["stage"], "paid")
        self.assertEqual(len(self.gateway.created), 1)

    def test_recheck_timeout_and_mismatch_never_report_verified(self):
        order_id, _ = self.create()
        self.gateway.query = lambda _: (_ for _ in ()).throw(TimeoutError())
        with self.assertRaises(booking.PortalError) as error:
            self.store.recheck(order_id, "synthetic_staff")
        self.assertEqual(error.exception.status, 503)
        with self.assertRaises(booking.PortalError) as error:
            self.store.recheck(order_id, "synthetic_staff")
        self.assertEqual(error.exception.status, 429)
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET last_recheck_at=0")
        self.gateway.query = lambda _: dict(self.verified(order_id), amount_fen=1)
        with self.assertRaises(ValueError):
            self.store.recheck(order_id, "synthetic_staff")
        self.assertEqual(self.store.show(order_id)["stage"], "awaiting_payment")
        replacement = FakeGateway()
        replacement.app_id = "other_app"
        with self.assertRaises(ValueError):
            booking.Store(self.path, replacement).recheck(order_id, "synthetic_staff")

    def test_serve_sandbox_requires_explicit_nondefault_database(self):
        from alipay_gateway import AlipayGateway, GATEWAYS
        gateway = FakeGateway()
        gateway.gateway = GATEWAYS["sandbox"]
        for configured_db in (None, booking.DEFAULT_DB):
            env = {"FRAMEAI_ALIPAY_CONFIG": "synthetic-config"}
            if configured_db is not None:
                env["FRAMEAI_DB"] = configured_db
            with patch.dict(os.environ, env, clear=True), patch.object(AlipayGateway, "from_file", return_value=gateway), patch.object(booking, "Store") as constructor:
                with self.assertRaises(ValueError):
                    booking.main(["serve", "--port", "0"])
                constructor.assert_not_called()
        with patch.dict(os.environ, {"FRAMEAI_ALIPAY_CONFIG": "synthetic-config", "FRAMEAI_DB": str(self.path)}, clear=True), patch.object(AlipayGateway, "from_file", return_value=gateway), patch.object(booking, "Store") as constructor, patch.object(booking, "BookingServer"), patch.object(booking.threading, "Thread"):
            booking.main(["serve", "--port", "0"])
            constructor.assert_called_once_with(str(self.path), gateway=gateway)
        with patch.dict(os.environ, {}, clear=True), patch.object(AlipayGateway, "from_file") as loader, patch.object(booking, "Store") as constructor, patch.object(booking, "BookingServer"):
            booking.main(["serve", "--port", "0"])
            loader.assert_not_called()
            constructor.assert_called_once_with(booking.DEFAULT_DB, gateway=None)

    def test_notify_route_verifies_and_replays_plain_success(self):
        order_id, _ = self.create()
        self.gateway.result = self.verified(order_id)
        with booking.BookingServer(self.store, 0) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                def post(body, kind="application/x-www-form-urlencoded"):
                    conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
                    conn.request("POST", "/api/alipay/notify", body, {"Content-Type": kind})
                    response = conn.getresponse()
                    result = response.status, response.read()
                    conn.close()
                    return result
                self.assertEqual(post(b"bad=signature"), (400, b"fail"))
                self.assertEqual(post(b"verified=synthetic", "application/json"), (400, b"fail"))
                self.assertEqual(post(b"verified=synthetic", "Application/X-WWW-Form-Urlencoded;charset=UTF-8"), (200, b"success"))
                self.assertEqual(post(b"verified=synthetic"), (200, b"success"))
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    unittest.main()
