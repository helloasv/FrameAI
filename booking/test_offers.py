"""Synthetic offer/owner-claim regression tests; no sockets or provider I/O."""
import concurrent.futures
from email.message import Message
import hashlib
import json
import sqlite3
from types import SimpleNamespace
import time
import unittest
import uuid

import booking
from test_booking import StoreFixture, payload
from test_payments import FakeGateway


def offer(**changes):
    return dict(service="chatgpt-plus", fee=6, minutes=30,
                regions=[{"region": "US", "price": 180}], **changes)


def selection(**changes):
    return dict({"region": "US", "purpose": "open", "fee": 6, "minutes": 30}, **changes)


class OfferTests(StoreFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.tokens = {}
        with self.store.connection() as db:
            for user_id, role in enumerate(("customer", "customer", "staff", "admin"), 1):
                db.execute("INSERT INTO portal_users VALUES (?,?,?,?,?,?,0)",
                           (user_id, "synthetic" + str(user_id), "synthetic@example.invalid", role, "unused", "unused"))
                self.tokens[user_id] = self.store._session(db, user_id)
        self.store.set_price("chatgpt-plus", 150)
        self.store.set_offer(offer(), "synthetic-admin")

    def purchase(self, **changes):
        return payload(service="chatgpt-plus", expectedPrice=180,
                       selection=selection(), **changes)

    def progress(self, order_id, owner=1):
        return self.store.progress({"orderId": order_id, "action": "read"}, owner)

    def paid_order(self):
        receipt, _ = self.store.create(self.purchase(), 1)
        order_id = receipt["orderId"]
        self.store.mutate(order_id, "paylink", 180, "https://qr.alipay.com/synthetic_offer")
        self.store.mutate(order_id, "paid", 180)
        return order_id, self.progress(order_id)["fulfillment"]["cdk"]

    def handler(self, route, owner=None):
        # Exercise actual request dispatch/role gates without opening a socket.
        handler = object.__new__(booking.Handler)
        handler.path = "/api/portal/" + route
        handler.headers = Message()
        if owner is not None:
            handler.headers["Cookie"] = booking.COOKIE_NAME + "=" + self.tokens[owner]
        handler.server = SimpleNamespace(store=self.store, rate_limit=lambda *_: None)
        handler.send_json = lambda status, body, *_: (status, body)
        return handler

    def test_catalog_opt_in_and_offer_replacement_preserve_inclusive_default(self):
        handler = self.handler("unused")
        handler.path = "/api/catalog"
        regular = handler.do_GET()[1]["items"]
        self.assertTrue(all("offer" not in item for item in regular))
        handler.headers["X-FrameAI-Offers"] = "1"
        detailed = handler.do_GET()[1]["items"]
        self.assertEqual({item["id"] for item in detailed if "offer" in item}, booking.MEMBERSHIPS)
        item = next(item for item in detailed if item["id"] == "chatgpt-plus")
        self.assertEqual(item["offer"], {"minutes": 30, "regions": [{"region": "US", "price": 180}]})
        self.store.set_offer(dict(offer(), fee=0, minutes=10080, regions=[]), "synthetic-admin")
        item = next(item for item in self.store.catalog(True)["items"] if item["id"] == "chatgpt-plus")
        self.assertEqual(item["price"], 150)
        self.assertEqual(item["offer"], {"fee": 0, "minutes": 10080, "regions": []})

    def test_offer_permission_and_claim_requires_actual_order_owner(self):
        for owner, status in ((None, 401), (1, 403), (3, 403)):
            with self.subTest(owner=owner), self.assertRaises(booking.PortalError) as error:
                self.handler("offer", owner).portal(offer())
            self.assertEqual(error.exception.status, status)
        self.assertEqual(self.handler("offer", 4).portal(offer()), (200, {"ok": True}))
        order_id, code = self.paid_order()
        for owner in (2, 3, 4):
            with self.subTest(owner=owner), self.assertRaises(booking.OrderNotFound):
                self.handler("claim", owner).portal({"orderId": order_id, "cdk": code})
        with self.assertRaises(booking.PortalError) as error:
            self.handler("claim").portal({"orderId": order_id, "cdk": code})
        self.assertEqual(error.exception.status, 401)
        self.assertEqual(self.handler("claim", 1).portal({"orderId": order_id, "cdk": code}), (200, {"ok": True}))

    def test_offer_validation_is_atomic_and_prevents_fee_consuming_total(self):
        before = self.store.catalog(True)
        bad = [dict(offer(), service=service) for service in ("install", "codex-credits", "missing", [])]
        bad += [dict(offer(), **{field: value}) for field, values in (
            ("fee", [-1, True, 1.0, "6", 10000, 150]),
            ("minutes", [0, False, 1.0, "30", 10081]),
            ("regions", [None, {}, [{"region": "US", "price": 6}], [{"region": "US", "price": True}],
                         [{"region": "US", "price": None}], [{"region": "US", "price": 100001}],
                         [{"region": "XX", "price": 180}], [{"region": "default", "price": 180}],
                         [{"region": "US", "price": 180}] * 2,
                         [{"region": "US", "price": 180}, {"region": "PH", "price": 2}],
                         [{"region": "US", "price": 180, "secret": "synthetic"}]])) for value in values]
        bad += [dict(offer(), extra=True), {key: value for key, value in offer().items() if key != "fee"}]
        for value in bad:
            with self.subTest(value=value), self.assertRaises(booking.PortalError):
                self.store.set_offer(value, "synthetic-admin")
            self.assertEqual(self.store.catalog(True), before)
        for price in (1, 6):
            with self.assertRaises(ValueError):
                self.store.set_price("chatgpt-plus", price)
        self.assertEqual(self.store.catalog(True), before)

    def test_selection_validation_and_unowned_or_nonmembership_rejected(self):
        bad = [dict(selection(), **{field: value}) for field, values in (
            ("region", ["XX", "us", None, []]), ("purpose", ["other", None, []]),
            ("fee", [True, -1, 1.5]), ("minutes", [False, 0, 10081]),
            ("autoSubmit", [None, 0, 1, "true", [], {}])) for value in values]
        bad += [dict(selection(), extra="synthetic"), {"region": "US"}]
        for value in bad:
            with self.subTest(value=value), self.assertRaises(booking.PortalError):
                booking.checked_selection(value)
        for owner, changes in ((None, {}), (1, {"service": "install"}), (1, {"expectedPrice": None})):
            with self.assertRaises(booking.PortalError):
                self.store.create(dict(self.purchase(), **changes), owner)
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM orders").fetchone()[0], 0)

    def test_selection_stale_regions_prices_fees_minutes_and_default(self):
        for changes in ({"selection": selection(region="PH")}, {"expectedPrice": 150},
                        {"selection": selection(fee=5)}, {"selection": selection(minutes=31)}):
            with self.subTest(changes=changes), self.assertRaises(booking.PriceChanged):
                self.store.create(dict(self.purchase(), **changes), 1)
        value = dict(self.purchase(), expectedPrice=150, selection=selection(region="default", purpose="renew"))
        for automatic in (None, False, True):
            choice = selection(region="default", purpose="renew")
            if automatic is not None:
                choice["autoSubmit"] = automatic
            with self.subTest(autoSubmit=automatic), self.assertRaises(booking.PriceChanged):
                self.store.create(dict(value, selection=choice), 1)
        self.store.set_offer(dict(offer(), regions=[]), "synthetic-admin")
        receipt, _ = self.store.create(value, 1)
        self.assertEqual(receipt["price"], 150)
        self.assertEqual(self.progress(receipt["orderId"])["fulfillment"]["region"], "default")
        with self.assertRaises(booking.PriceChanged):
            self.store.create(self.purchase(), 1)
        self.store.set_price("chatgpt-plus", None)
        with self.assertRaises(booking.PriceChanged):
            self.store.create(dict(value, requestId=str(uuid.uuid4())), 1)

    def test_only_chatgpt_memberships_allow_regional_offers(self):
        self.assertEqual(booking.CHATGPT_MEMBERSHIPS,
                         {"chatgpt-plus", "chatgpt-go", "chatgpt-pro-100", "chatgpt-pro-200", "chatgpt-pro-500"})
        for service in sorted(booking.CHATGPT_MEMBERSHIPS):
            with self.subTest(service=service):
                self.store.set_offer(dict(offer(), service=service), "synthetic-admin")
                item = next(item for item in self.store.catalog(True)["items"] if item["id"] == service)
                self.assertEqual(item["offer"]["regions"], [{"region": "US", "price": 180}])
        for index, service in enumerate(sorted(booking.MEMBERSHIPS - booking.CHATGPT_MEMBERSHIPS)):
            with self.subTest(service=service):
                self.store.set_price(service, 150)
                self.store.set_offer(dict(offer(), service=service, regions=[]), "synthetic-admin")
                # v7 databases may retain regional prices from an earlier catalog.
                with self.store.connection() as db:
                    db.execute("INSERT INTO regional_prices VALUES (?,?,?)", (service, "US", 180))
                item = next(item for item in self.store.catalog(True)["items"] if item["id"] == service)
                self.assertEqual(item["offer"], {"fee": 6, "minutes": 30, "regions": []})
                with self.assertRaises(booking.PortalError) as error:
                    self.store.set_offer(dict(offer(), service=service), "synthetic-admin")
                self.assertEqual((error.exception.status, error.exception.code), (400, "invalid_offer"))
                with self.assertRaises(booking.PriceChanged):
                    self.store.create(dict(self.purchase(), service=service), 1)
                flat = dict(self.purchase(), service=service, expectedPrice=150,
                            selection=selection(region="default"))
                receipt, _ = self.store.create(flat, 1 if index < 4 else 2)
                self.assertEqual(receipt["price"], 150)
                self.store.set_offer(dict(offer(), service=service, regions=[]), "synthetic-admin")
                with self.store.connection() as db:
                    self.assertEqual(db.execute("SELECT count(*) FROM regional_prices WHERE service=?",
                                                (service,)).fetchone()[0], 0)

    def test_web_without_selection_reselects_but_desktop_and_old_receipts_survive(self):
        self.store.set_offer(dict(offer(), regions=[]), "synthetic-admin")
        old = payload(service="chatgpt-plus", expectedPrice=150)
        receipt, _ = self.store.create(old, 1)
        self.store.set_offer(offer(), "synthetic-admin")
        self.assertEqual(self.store.create(old, 1), (receipt, False))
        for expected in (150, None):
            fresh = payload(service="chatgpt-plus", expectedPrice=expected)
            with self.subTest(expected=expected), self.assertRaises(booking.PriceChanged):
                self.store.create(fresh, 1)
        desktop, _ = self.store.create(payload(service="chatgpt-plus", expectedPrice=150))
        self.assertEqual(desktop["price"], 150)
        self.store.set_price("chatgpt-plus", None)
        inquiry, _ = self.store.create(payload(service="chatgpt-plus", expectedPrice=None), 1)
        self.assertIsNone(inquiry["price"])

    def test_historical_nonchatgpt_region_replay_and_status_survive(self):
        self.store.set_price("claude-pro", 180)
        self.store.set_offer(dict(offer(), service="claude-pro", regions=[]), "synthetic-admin")
        value = dict(self.purchase(), service="claude-pro", selection=selection(region="default"))
        receipt, _ = self.store.create(value, 1)
        with self.store.connection() as db:
            db.execute("UPDATE fulfillments SET region='US' WHERE order_id=?", (receipt["orderId"],))
            db.execute("INSERT INTO regional_prices VALUES ('claude-pro','US',180)")
        value["selection"] = selection()
        self.store.set_price("claude-pro", 200)
        self.assertEqual(self.store.create(value, 1), (receipt, False))
        self.assertEqual(self.progress(receipt["orderId"])["fulfillment"]["region"], "US")

    def test_old_receipt_replay_survives_reprice_but_changed_selection_conflicts(self):
        value = self.purchase()
        receipt, created = self.store.create(value, 1)
        self.assertTrue(created)
        self.store.set_price("chatgpt-plus", 160)
        self.store.set_offer(dict(offer(), fee=8, minutes=45, regions=[]), "synthetic-admin")
        self.assertEqual(self.store.create(value, 1), (receipt, False))
        for changes in ({"selection": selection(region="default")}, {"selection": selection(purpose="upgrade")},
                        {"selection": selection(fee=8)}, {"selection": selection(minutes=45)},
                        {"expectedPrice": 181}):
            with self.subTest(changes=changes), self.assertRaises(booking.Conflict):
                self.store.create(dict(value, **changes), 1)
        with self.assertRaises(booking.Conflict):
            self.store.create(value, 2)
        with self.assertRaises(booking.Conflict):
            self.store.create({key: val for key, val in value.items() if key != "selection"}, 1)
        snapshot = self.progress(receipt["orderId"])["fulfillment"]
        self.assertEqual((snapshot["fee"], snapshot["minutes"], snapshot["region"]), (6, 30, "US"))

    def test_manual_payment_and_claim_gate_every_fulfillment_stage(self):
        receipt, _ = self.store.create(self.purchase(), 1)
        order_id = receipt["orderId"]
        dummy = "FA-AAAAA-BBBBB-CCCCC-DDDDD"
        self.assertEqual(self.progress(order_id)["fulfillment"]["claimState"], "unpaid")
        with self.assertRaises(booking.OrderNotFound):
            self.store.claim(1, order_id, dummy)
        for action in ("paid", "confirmed"):
            with self.assertRaises(ValueError):
                self.store.mutate(order_id, action, 180)
        self.store.mutate(order_id, "paylink", 180, "https://qr.alipay.com/synthetic_offer")
        with self.assertRaises(ValueError):
            self.store.mutate(order_id, "paid", 179)
        self.store.mutate(order_id, "paid", 180)
        ready = self.progress(order_id)["fulfillment"]
        code = ready["cdk"]
        self.assertEqual(ready["claimState"], "ready")
        self.assertIsNone(ready["claimedAt"])
        for action in ("confirmed",):
            with self.assertRaises(ValueError):
                self.store.mutate(order_id, action)
        for bad in (None, "bad", code.lower()):
            with self.assertRaises(booking.PortalError):
                self.store.claim(1, order_id, bad)
        with self.assertRaises(booking.OrderNotFound):
            self.store.claim(1, order_id, dummy if code != dummy else "FA-EEEEE-FFFFF-GGGGG-HHHHH")
        self.store.mutate(order_id, "paid", 180)
        self.assertEqual(self.progress(order_id)["fulfillment"]["cdk"], code)
        self.assertEqual(self.store.claim(1, order_id, code), {"ok": True})
        claimed = self.progress(order_id)["fulfillment"]["claimedAt"]
        for action in ("confirmed",):
            self.store.mutate(order_id, action)
            self.assertEqual(self.store.claim(1, order_id, code), {"ok": True})
        self.assertEqual(self.progress(order_id)["fulfillment"]["claimedAt"], claimed)
        self.assertEqual(self.progress(order_id)["stage"], "processing")
        with self.assertRaises(booking.PortalError):
            self.store.mutate(order_id, "done")

    def test_concurrent_owner_claims_issue_one_audit_and_keep_key_out_of_queues(self):
        order_id, code = self.paid_order()
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            results = list(executor.map(lambda _: self.store.claim(1, order_id, code), range(12)))
        self.assertEqual(results, [{"ok": True}] * 12)
        for owner in (None, 1):
            queue = self.store.portal_orders(owner)
            self.assertEqual(queue[0]["fulfillment"]["claimState"], "claimed")
            self.assertNotIn("cdk", queue[0]["fulfillment"])
            self.assertNotIn(code, json.dumps(queue))
        with self.store.connection() as db:
            audits = [dict(row) for row in db.execute("SELECT * FROM portal_audit WHERE action='claim'")]
            self.assertEqual(len(audits), 1)
        self.assertNotIn(code, json.dumps(audits))
        self.assertNotIn("synthetic@example.invalid", json.dumps(audits))

    def test_auto_submit_idempotency_distinguishes_true_and_normalizes_false(self):
        for automatic in (False, True):
            value = dict(self.purchase(), selection=selection(autoSubmit=automatic))
            receipt, _ = self.store.create(value, 1)
            normalized = selection(autoSubmit=True) if automatic else selection()
            self.assertEqual(self.store.create(dict(value, selection=normalized), 1), (receipt, False))
            with self.assertRaises(booking.Conflict):
                self.store.create(dict(value, selection=selection(autoSubmit=not automatic)), 1)
            details = self.progress(receipt["orderId"])["fulfillment"]
            if automatic:
                self.assertIs(details["autoSubmit"], True)
            else:
                self.assertNotIn("autoSubmit", details)
            self.assertEqual(details["claimState"], "unpaid")
            self.assertNotIn("cdk", details)

    def test_authenticated_purchase_accepts_auto_submit_and_keeps_price_lock(self):
        value = dict(self.purchase(), selection=selection(autoSubmit=True))
        value.pop("email")
        with self.assertRaises(booking.PortalError) as error:
            self.handler("purchase").portal(dict(value))
        self.assertEqual(error.exception.status, 401)
        with self.assertRaises(booking.PriceChanged):
            self.handler("purchase", 1).portal(dict(value, expectedPrice=179))
        status, receipt = self.handler("purchase", 1).portal(dict(value))
        self.assertEqual(status, 201)
        self.assertEqual(receipt["price"], 180)
        self.assertEqual(self.handler("purchase", 1).portal(dict(value)), (200, receipt))
        self.assertIs(self.progress(receipt["orderId"])["fulfillment"]["autoSubmit"], True)

    def assert_auto_submitted(self, order_id):
        details = self.progress(order_id)["fulfillment"]
        self.assertIs(details["autoSubmit"], True)
        self.assertEqual(details["claimState"], "claimed")
        self.assertIsInstance(details["claimedAt"], int)
        with self.store.connection() as db:
            row = db.execute("SELECT cdk,claimed_at FROM fulfillments WHERE order_id=?", (order_id,)).fetchone()
            code, claimed_at = row
            audits = [dict(row) for row in db.execute("SELECT * FROM portal_audit WHERE order_id=? AND action='auto_submit'", (order_id,))]
        self.assertRegex(code, r"^FA(?:-[A-Z2-9]{5}){4}$")
        self.assertEqual(claimed_at, details["claimedAt"])
        self.assertEqual(len(audits), 1)
        for result in (details, self.store.portal_orders(), self.store.portal_orders(1), audits):
            self.assertNotIn(code, json.dumps(result))
            self.assertNotIn('"cdk"', json.dumps(result))
        return code, claimed_at

    def test_manual_auto_submit_is_atomic_once_and_allows_fulfillment(self):
        value = dict(self.purchase(), selection=selection(autoSubmit=True))
        order_id = self.store.create(value, 1)[0]["orderId"]
        with self.assertRaises(ValueError):
            self.store.mutate(order_id, "paid", 180)
        self.store.mutate(order_id, "paylink", 180, "https://qr.alipay.com/synthetic_auto")
        with self.assertRaises(ValueError):
            self.store.mutate(order_id, "paid", 179)
        before = self.progress(order_id)["fulfillment"]
        self.assertEqual(before["claimState"], "unpaid")
        self.assertIsNone(before["claimedAt"])
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.store.mutate(order_id, "paid", 180), range(12)))
        original = self.assert_auto_submitted(order_id)
        self.store.mutate(order_id, "paid", 180)
        self.assertEqual(self.assert_auto_submitted(order_id), original)
        self.store.mutate(order_id, "confirmed")
        with self.assertRaises(booking.PortalError):
            self.store.mutate(order_id, "done")
        self.assertEqual(self.assert_auto_submitted(order_id), original)

    def test_gateway_auto_submit_requires_verification_and_handles_concurrent_callbacks(self):
        self.store = booking.Store(self.path, FakeGateway())
        value = dict(self.purchase(), selection=selection(autoSubmit=True))
        order_id = self.store.create(value, 1)[0]["orderId"]
        verified = {"out_trade_no": order_id.replace("-", ""), "amount_fen": 18000, "trade_no": "synthetic_auto_trade"}
        for result in (dict(verified, amount_fen=17900), dict(verified, out_trade_no="unknown")):
            with self.assertRaises(ValueError):
                self.store.accept_payment(result)
        self.assertEqual(self.progress(order_id)["fulfillment"]["claimState"], "unpaid")
        with self.assertRaises(ValueError):
            self.store.mutate(order_id, "paid", 180)
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: self.store.accept_payment(verified), range(12)))
        original = self.assert_auto_submitted(order_id)
        with self.assertRaises(ValueError):
            self.store.accept_payment(dict(verified, trade_no="different_synthetic_trade"))
        self.store.mutate(order_id, "confirmed")
        self.store.accept_payment(verified)
        self.assertEqual(self.assert_auto_submitted(order_id), original)
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM portal_audit WHERE action='payment_verified'").fetchone()[0], 1)

    @unittest.skipIf(sqlite3.sqlite_version_info < (3, 35), "v6 fixture requires SQLite DROP COLUMN")
    def test_v6_migration_is_additive_and_preserves_existing_ready_code(self):
        order_id, code = self.paid_order()
        with self.store.connection() as db:
            db.execute("ALTER TABLE fulfillments DROP COLUMN auto_submit")
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute("PRAGMA user_version=6")
            tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            columns = {table: [row[1] for row in db.execute("PRAGMA table_info(" + table + ")")] for table in tables}
            before = {table: [tuple(row) for row in db.execute("SELECT * FROM " + table)] for table in tables}
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: booking.Store(self.path), range(4)))
        with self.store.connection() as db:
            for table in tables:
                self.assertEqual([tuple(row) for row in db.execute("SELECT " + ",".join(columns[table]) + " FROM " + table)], before[table], table)
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], booking.SCHEMA_VERSION)
            self.assertEqual(db.execute("SELECT auto_submit FROM fulfillments").fetchone()[0], 0)
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("UPDATE fulfillments SET auto_submit=2")
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        details = self.progress(order_id)["fulfillment"]
        self.assertNotIn("autoSubmit", details)
        self.assertEqual(details["cdk"], code)
        self.assertEqual(details["claimState"], "ready")
        self.store.claim(1, order_id, code)
        self.assertEqual(self.progress(order_id)["fulfillment"]["claimState"], "claimed")

    def test_expired_claim_is_hidden_and_cleanup_cascades_without_removing_accounts_or_offers(self):
        order_id, code = self.paid_order()
        automatic = booking.Store(self.path, FakeGateway())
        automatic.create(self.purchase(), 1)
        now = int(time.time())
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM payment_intents").fetchone()[0], 1)
            db.execute("UPDATE orders SET created_at=?", (now - booking.RETENTION_SECONDS,))
        with self.assertRaises(booking.OrderNotFound):
            self.store.claim(1, order_id, code)
        self.assertEqual(self.store.portal_orders(), [])
        self.assertEqual(self.store.prune(now), 2)
        with self.store.connection() as db:
            for table in ("orders", "fulfillments", "order_progress", "portal_order_owners", "payment_intents"):
                self.assertEqual(db.execute("SELECT count(*) FROM " + table).fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM portal_users").fetchone()[0], 4)
            self.assertEqual(db.execute("SELECT count(*) FROM membership_offers").fetchone()[0], len(booking.MEMBERSHIPS))
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])

    @unittest.skipIf(sqlite3.sqlite_version_info < (3, 35), "v5 fixture requires SQLite DROP COLUMN")
    def test_v5_migration_preserves_rows_and_existing_alipay_intent_binding(self):
        gateway = FakeGateway()
        legacy = booking.Store(self.path, gateway)
        value = payload(service="install", expectedPrice=29)
        order_id = legacy.create(value, 1)[0]["orderId"]
        # This is the v5 binding formula, explicitly excluding provider/mode.
        binding = hashlib.sha256(json.dumps([gateway.gateway, gateway.app_id, gateway.seller_id], separators=(",", ":")).encode()).hexdigest()
        with legacy.connection() as db:
            db.execute("UPDATE payment_intents SET gateway_binding=?", (binding,))
            for table in ("fulfillments", "regional_prices", "membership_offers"):
                db.execute("DROP TABLE " + table)
            db.execute("ALTER TABLE payment_intents DROP COLUMN provider")
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute("PRAGMA user_version=5")
            tables = [row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            columns = {table: [row[1] for row in db.execute("PRAGMA table_info(" + table + ")")] for table in tables}
            before = {table: [tuple(row) for row in db.execute("SELECT * FROM " + table)] for table in tables}
        created_before = list(gateway.created)
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            list(executor.map(lambda _: booking.Store(self.path, gateway), range(4)))
        migrated = booking.Store(self.path, gateway)
        self.assertEqual(migrated.gateway_binding, binding)
        self.assertEqual(gateway.created, created_before)
        with migrated.connection() as db:
            for table in tables:
                self.assertEqual([tuple(row) for row in db.execute("SELECT " + ",".join(columns[table]) + " FROM " + table)], before[table], table)
            self.assertEqual(db.execute("SELECT provider FROM payment_intents").fetchone()[0], "alipay")
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], booking.SCHEMA_VERSION)
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(db.execute("PRAGMA foreign_key_check").fetchall(), [])
        self.assertEqual(migrated.progress({"orderId": order_id, "action": "read"}, 1)["paymentState"], "waiting")
        migrated.accept_payment({"out_trade_no": order_id.replace("-", ""), "amount_fen": 2900, "trade_no": "synthetic_v5_trade"})
        self.assertEqual(migrated.progress({"orderId": order_id, "action": "read"}, 1)["stage"], "paid")
        self.assertNotIn("fulfillment", migrated.progress({"orderId": order_id, "action": "read"}, 1))


if __name__ == "__main__":
    unittest.main()
