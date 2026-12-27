import contextlib
import concurrent.futures
import http.client
import io
import json
import os
import sqlite3
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest import mock
import uuid

import booking


def payload(**changes):
    value = {"service": "install", "email": "synthetic@example.com", "requestId": str(uuid.uuid4()), "consent": True}
    value.update(changes)
    return value


class StoreFixture:
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "private" / "orders.sqlite3"
        self.store = booking.Store(self.path)


class BookingTests(StoreFixture, unittest.TestCase):
    def test_server_prices_idempotency_and_conflict(self):
        value = payload()
        first, created = self.store.create(value)
        self.assertTrue(created)
        self.assertEqual(first["price"], 29)
        self.assertEqual(first["status"], "pending")
        uuid.UUID(first["orderId"])
        repeated, created = self.store.create(value)
        self.assertFalse(created)
        self.assertEqual(first, repeated)
        with self.assertRaises(booking.Conflict):
            self.store.create(dict(value, service="setup"))
        with self.assertRaises(booking.Conflict):
            self.store.create(dict(value, email="other@example.com"))
        self.assertEqual(self.store.create(payload(service="setup"))[0]["price"], 59)

    def test_validation_rejects_extra_fields_bad_email_and_consent(self):
        cases = [payload(price=1), payload(details="secret"), payload(password="secret"),
                 payload(consent=1), payload(consent=False), payload(service=[]),
                 payload(email="a@localhost"), payload(email="a\n@example.com"),
                 payload(email="a..b@example.com"), payload(email="a@-bad.example"),
                 payload(email="a" * 65 + "@example.com"), payload(requestId=str(uuid.uuid1())),
                 payload(requestId=3), [], None]
        for value in cases:
            with self.subTest(value=value):
                with self.assertRaises(booking.InvalidBooking):
                    booking.validate(json.dumps(value).encode())
        for raw in (b'{"email":"a@example.com","email":"b@example.com"}', b'\xff', b'{', b'NaN'):
            with self.assertRaises(booking.InvalidBooking):
                booking.validate(raw)
        self.assertEqual(booking.validate(json.dumps(payload()).encode())["service"], "install")

    def test_admin_updates_and_retention(self):
        value = payload()
        receipt, _ = self.store.create(value)
        env = {"FRAMEAI_DB": str(self.path)}
        def cli(*args):
            output = io.StringIO()
            with mock.patch.dict(os.environ, env), mock.patch.object(booking, "require_admin"), contextlib.redirect_stdout(output):
                booking.main(list(args))
            return json.loads(output.getvalue())
        self.assertEqual(len(cli("list")), 1)
        self.assertEqual(cli("show", receipt["orderId"])["email"], value["email"])
        cli("paylink", receipt["orderId"], "29", "https://qr.alipay.com/synthetic_admin")
        cli("paid", receipt["orderId"], "29")
        for status in ("confirmed", "done"):
            self.assertEqual(cli("update", receipt["orderId"], status)["status"], status)
        with self.assertRaises(ValueError):
            cli("update", receipt["orderId"], "cancelled")
        self.assertEqual(self.store.create(value), (receipt, False))
        now = int(time.time())
        self.assertEqual(self.store.prune(now), 0)
        with self.store.connection() as db:
            db.execute("UPDATE orders SET created_at=?", (now - booking.RETENTION_SECONDS,))
        self.assertEqual(self.store.prune(now), 1)
        self.assertEqual(cli("list"), [])

    def test_membership_validation_catalog_and_stale_prices(self):
        catalog = self.store.catalog()["items"]
        self.assertEqual([item["id"] for item in catalog], list(booking.DESKTOP_SERVICE_IDS))
        self.assertTrue(all(item["price"] is None for item in catalog[:-2]))
        for item in catalog:
            value = payload(service=item["id"], expectedPrice=item["price"])
            self.assertEqual(booking.validate(json.dumps(value).encode()), value)
            self.assertEqual(self.store.create(value)[0]["price"], item["price"])
        for price in (False, True, 0, -1, 100001, 1.0, "29"):
            with self.subTest(price=price), self.assertRaises(booking.InvalidBooking):
                booking.validate(json.dumps(payload(expectedPrice=price)).encode())
        with self.assertRaises(booking.InvalidBooking):
            booking.validate(json.dumps(payload(service="chatgpt-plus")).encode())
        self.store.set_price("chatgpt-plus", 100000)
        with self.assertRaises(booking.PriceChanged):
            self.store.create(payload(service="chatgpt-plus", expectedPrice=None))
        with self.assertRaises(booking.PriceChanged):
            self.store.create(payload(expectedPrice=None))
        self.store.set_price("install", None)
        self.assertIsNone(self.store.create(payload())[0]["price"])

    def test_quote_and_prices_cli_keep_original_receipts(self):
        value = payload(service="codex-credits", expectedPrice=None)
        receipt, _ = self.store.create(value)
        def cli(*args):
            output = io.StringIO()
            with mock.patch.dict(os.environ, {"FRAMEAI_DB": str(self.path)}), mock.patch.object(booking, "require_admin"), contextlib.redirect_stdout(output):
                booking.main(list(args))
            return json.loads(output.getvalue())
        self.assertEqual(cli("prices"), self.store.catalog(offers=True))
        for amount in ("1", "100000", "ask"):
            self.assertEqual(cli("price", "codex-credits", amount)["price"], None if amount == "ask" else int(amount))
        quoted = cli("quote", receipt["orderId"], "73")
        self.assertEqual(quoted["price"], 73)
        self.assertIsNone(quoted["receipt_price"])
        self.assertEqual(quoted["status"], "pending")
        self.assertEqual(self.store.create(value), (receipt, False))
        with self.assertRaises(ValueError):
            cli("quote", receipt["orderId"], "74")
        other, _ = self.store.create(payload(service="claude-pro", expectedPrice=None))
        cli("update", other["orderId"], "cancelled")
        with self.assertRaises(ValueError):
            cli("quote", other["orderId"], "74")
        for order_id in (receipt["orderId"], str(uuid.uuid4())):
            with self.assertRaises(ValueError):
                self.store.quote(order_id, None)
        for amount in ("0", "100001", "1.5", "-1"):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                cli("price", "install", amount)

    def test_admin_permission_gate(self):
        with mock.patch.object(booking, "require_admin", side_effect=PermissionError), mock.patch.object(booking, "Store") as store:
            with self.assertRaises(PermissionError):
                booking.main(["list"])
            store.assert_not_called()

    def test_concurrent_retries_create_one_order(self):
        value = payload()
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as executor:
            results = list(executor.map(lambda _: self.store.create(value), range(12)))
        self.assertEqual(sum(created for _, created in results), 1)
        self.assertEqual(len({result["orderId"] for result, _ in results}), 1)
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM orders").fetchone()[0], 1)

    @unittest.skipUnless(os.name == "posix", "POSIX file permissions")
    def test_restrictive_permissions(self):
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.path.parent.stat().st_mode & 0o777, 0o700)


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "orders.sqlite3"
        with sqlite3.connect(self.path) as db:
            db.execute("""CREATE TABLE orders (
                order_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
                service TEXT NOT NULL CHECK(service IN ('install','setup')),
                email TEXT NOT NULL, consent INTEGER NOT NULL CHECK(consent=1),
                price INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','confirmed','done','cancelled')),
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)""")
            self.rows = [(str(uuid.uuid4()), str(uuid.uuid4()), "install", "synthetic@example.com", 1, 29, status, 100, 101)
                         for status in ("pending", "confirmed", "done", "cancelled")]
            db.executemany("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?)", self.rows)

    def test_concurrent_migration_preserves_legacy_orders_and_is_idempotent(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as executor:
            stores = list(executor.map(lambda _: booking.Store(self.path), range(12)))
        store = stores[0]
        with store.connection() as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], booking.SCHEMA_VERSION)
            rows = db.execute("SELECT * FROM orders ORDER BY rowid").fetchall()
            self.assertEqual([tuple(row)[:9] for row in rows], self.rows)
            self.assertTrue(all(row["receipt_price"] == 29 for row in rows))
            self.assertEqual([row[0] for row in db.execute("SELECT stage FROM order_progress ORDER BY rowid")],
                             ["pending", "legacy_confirmed", "legacy_done", "cancelled"])
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        for row in self.rows:
            receipt, created = store.create(payload(requestId=row[1]))
            self.assertFalse(created)
            self.assertEqual(receipt, {"orderId": row[0], "price": 29, "status": "pending"})
        store.set_price("install", None)
        booking.Store(self.path)
        self.assertIsNone(store.catalog()["items"][-2]["price"])
        self.assertIsNone(store.create(payload(service="chatgpt-plus", expectedPrice=None))[0]["price"])

    def test_migration_failure_rolls_back_without_partial_schema(self):
        with sqlite3.connect(self.path) as db:
            db.execute("UPDATE orders SET price=0")
        with self.assertRaises(sqlite3.IntegrityError):
            booking.Store(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM orders").fetchone()[0], 4)
            self.assertEqual(db.execute("SELECT price FROM orders LIMIT 1").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE name IN ('orders_v2','catalog')").fetchall(), [])

    def test_failure_after_table_swap_restores_original_table_and_future_schema_is_rejected(self):
        with sqlite3.connect(self.path) as db:
            db.execute("CREATE TABLE catalog (sentinel TEXT)")
        with self.assertRaises(sqlite3.OperationalError):
            booking.Store(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT * FROM orders ORDER BY rowid").fetchall(), self.rows)
            self.assertNotIn("receipt_price", [row[1] for row in db.execute("PRAGMA table_info(orders)")])
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 0)
            db.execute("PRAGMA user_version=99")
        with self.assertRaises(ValueError):
            booking.Store(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 99)
            self.assertEqual(db.execute("SELECT * FROM orders ORDER BY rowid").fetchall(), self.rows)


class HttpFixture(StoreFixture):
    def setUp(self):
        super().setUp()
        self.server = booking.BookingServer(self.store, 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def request(self, method="POST", path="/api/bookings", value=None, headers=None, raw=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        self.addCleanup(conn.close)
        request_headers = {"Origin": booking.ORIGIN, "Content-Type": "application/json"}
        if headers:
            request_headers.update(headers)
        body = raw if raw is not None else json.dumps(payload() if value is None else value).encode()
        conn.request(method, path, body=body if method == "POST" else None, headers=request_headers)
        response = conn.getresponse()
        return response.status, json.loads(response.read())


class HttpTests(HttpFixture, unittest.TestCase):
    def test_http_create_duplicate_conflict_and_health(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        value = payload(service="setup")
        status, receipt = self.request(value=value)
        self.assertEqual(status, 201)
        self.assertEqual(receipt["price"], 59)
        self.assertEqual(self.request(value=value), (200, receipt))
        self.assertEqual(self.request(value=dict(value, email="other@example.com"))[0], 409)
        self.assertEqual(self.request("GET", "/healthz"), (200, {"ok": True}))
        for path in ("/api/bookings", "/api/bookings/" + receipt["orderId"], "/healthz?x=1", "/"):
            self.assertEqual(self.request("GET", path)[0], 404)

    def test_public_catalog_and_membership_receipt(self):
        status, catalog = self.request("GET", "/api/catalog", headers={"Origin": "https://other.example"})
        self.assertEqual(status, 200)
        self.assertEqual(catalog, self.store.catalog())
        self.assertEqual(len(catalog["items"]), 15)
        status, expanded = self.request("GET", "/api/catalog", headers={"X-FrameAI-Offers": "1"})
        self.assertEqual(status, 200)
        self.assertEqual(len(expanded["items"]), 16)
        self.assertEqual(expanded["items"][-1], {"id": "registration-help", "price": 10})
        self.assertEqual(self.request("GET", "/api/catalog", headers={"X-FrameAI-Offers": "0"})[1], catalog)
        self.assertTrue(all(set(item) == {"id", "price"} for item in catalog["items"]))
        self.assertEqual(self.request("GET", "/api/catalog?x=1")[0], 404)
        value = payload(service="google-plus", expectedPrice=None)
        status, receipt = self.request(value=value)
        self.assertEqual(status, 201)
        self.assertEqual(set(receipt), {"orderId", "price", "status"})
        self.assertIsNone(receipt["price"])
        self.store.quote(receipt["orderId"], 80)
        self.store.set_price("google-plus", 99)
        self.assertEqual(self.request(value=value), (200, receipt))
        self.assertEqual(self.request(value=payload(service="google-plus", expectedPrice=None)), (409, {"error": "price_changed"}))
        self.assertEqual(self.request(value=payload(service="google-plus"))[0], 400)
        status, current = self.request(value=payload(service="google-plus", expectedPrice=99))
        self.assertEqual((status, current["price"]), (201, 99))
        with mock.patch.object(self.store, "catalog", side_effect=sqlite3.OperationalError("private")):
            self.assertEqual(self.request("GET", "/api/catalog"), (503, {"error": "temporarily_unavailable"}))

    def test_http_rejections(self):
        self.assertEqual(self.request(headers={"Origin": "https://other.example"})[0], 403)
        self.assertEqual(self.request(headers={"Origin": "null"})[0], 403)
        self.assertEqual(self.request(headers={"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.request(raw=b"x" * 1025)[0], 413)
        self.assertEqual(self.request(raw=b"{")[0], 400)
        self.assertEqual(self.request(value=payload(price=0))[0], 400)
        self.assertEqual(self.request(path="/other")[0], 404)
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        self.addCleanup(conn.close)
        conn.request("POST", "/api/bookings", body=b"{}", headers={"Content-Type": "application/json"})
        response = conn.getresponse()
        self.assertEqual(response.status, 403)
        response.read()

    def test_database_error_is_generic(self):
        with mock.patch.object(self.store, "create", side_effect=booking.sqlite3.OperationalError("private context")):
            self.assertEqual(self.request(), (503, {"error": "temporarily_unavailable"}))


if __name__ == "__main__":
    unittest.main()
