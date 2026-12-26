import contextlib
import concurrent.futures
import http.client
import io
import json
import os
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
        for status in ("confirmed", "done", "cancelled"):
            self.assertEqual(cli("update", receipt["orderId"], status)["status"], status)
        self.assertEqual(self.store.create(value), (receipt, False))
        now = int(time.time())
        self.assertEqual(self.store.prune(now), 0)
        with self.store.connection() as db:
            db.execute("UPDATE orders SET created_at=?", (now - booking.RETENTION_SECONDS,))
        self.assertEqual(self.store.prune(now), 1)
        self.assertEqual(cli("list"), [])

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


class HttpTests(StoreFixture, unittest.TestCase):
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
