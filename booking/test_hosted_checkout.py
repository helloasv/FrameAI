"""Hosted checkout capability, settlement and missing-link recovery. No external IO."""
import concurrent.futures
import http.client
from pathlib import Path
import secrets
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock
from urllib.parse import parse_qs, urlsplit
import uuid

import booking
from zpay_gateway import ZpayGateway


class HostedCheckout(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.transport = Mock(side_effect=AssertionError("unexpected provider call"))
        self.config = dict(environment="production", enable_production=True, pid="9999901",
                           key=secrets.token_hex(24), cid="4321")
        self.gateway = ZpayGateway(self.config, hosted=True, transport=self.transport)
        self.store = booking.Store(Path(temp.name, "shop.sqlite3"), self.gateway)
        with self.store.connection() as db:
            db.execute("INSERT INTO portal_users VALUES (1,'owner','a@example.invalid','admin','x','y',0)")
        self.value = dict(requestId=str(uuid.uuid4()), service="install", expectedPrice=29,
                          consent=True, email="a@example.invalid")

    def create(self):
        receipt = self.store.create(self.value, 1, client_ip="192.0.2.10")[0]
        self.oid = receipt["orderId"]
        return self.progress()

    def progress(self):
        return self.store.progress(dict(action="read", orderId=self.oid), 1)

    def intent(self):
        with self.store.connection() as db:
            return dict(db.execute("SELECT * FROM payment_intents WHERE order_id=?", (self.oid,)).fetchone())

    def orphan(self):
        self.store.hosted = False
        self.gateway.precreate = Mock(side_effect=TimeoutError())
        self.assertEqual(self.create()["paymentState"], "review")
        self.store.hosted = True
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET created_at=created_at-1800,expires_at=expires_at-1800")
        return self.intent()["out_trade_no"]

    def settle(self, number):
        self.store.accept_payment(dict(out_trade_no=number, amount_fen=2900, trade_no="test_trade"))

    def test_local_issuance_scan_and_replay(self):
        status = self.create()
        url = status["paymentUrl"]
        self.assertRegex(url, r"^https://ai\.thelinkfx\.com/api/zpay/pay/[0-9a-f]{48}$")
        self.assertEqual(status["paymentState"], "waiting")
        self.assertEqual(self.create()["paymentUrl"], url)
        self.assertEqual(self.store.reconcile_once(), 0)
        token = url.rsplit("/", 1)[1]
        with self.assertRaises(booking.OrderNotFound):
            self.store.progress(dict(action="read", orderId=self.oid), 2)
        for bad in (token + "?total=1", token[:-1], "0"*48, token + "\n"):
            with self.assertRaises(booking.OrderNotFound):
                self.store.hosted_destination(bad)
        self.assertIsNone(self.store.show(self.oid)["payment_url"])
        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            redirects = list(pool.map(self.store.hosted_destination, [token]*3))
        self.assertEqual(len(set(redirects)), 1)
        query = parse_qs(urlsplit(redirects[0]).query)
        intent = self.intent()
        self.assertEqual(query["out_trade_no"], [intent["out_trade_no"]])
        self.assertEqual(query["money"], ["29.00"])
        self.assertLessEqual(intent["expires_at"], int(time.time()) + 900)
        self.assertLessEqual(intent["next_query_at"], int(time.time()) + 60)
        self.transport.assert_not_called()
        self.settle(intent["out_trade_no"])
        self.assertIsNone(self.progress()["paymentUrl"])
        with self.assertRaises(booking.OrderNotFound):
            self.store.hosted_destination(token)

    def test_return_cannot_settle_or_redirect_to_a_supplied_url(self):
        link = urlsplit(self.create()["paymentUrl"]).path
        with booking.BookingServer(self.store, 0) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                for path in (link, link+"?money=0", "/api/zpay/return?status=1&next=https://example.invalid"):
                    conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                    conn.request("GET", path)
                    response = conn.getresponse()
                    self.assertEqual(response.status, 303)
                    self.assertIn("no-store", response.getheader("Cache-Control"))
                    self.assertEqual(response.getheader("Referrer-Policy"), "no-referrer")
                    if path == link:
                        self.assertTrue(response.getheader("Location").startswith("https://zpayz.cn/submit.php?"))
                    else:
                        self.assertEqual(response.getheader("Location"), booking.ORIGIN+"/?orders=1")
                    self.assertEqual(response.read(), b"")
                    conn.close()
            finally:
                server.shutdown()
                thread.join(3)
        self.assertEqual(self.progress()["paymentState"], "waiting")
        self.transport.assert_not_called()

    def test_expiry_binding_and_amount_are_rechecked(self):
        token = self.create()["paymentUrl"].rsplit("/", 1)[1]
        for column, value in (("expires_at", 1), ("amount_fen", 10), ("gateway_binding", "other")):
            old = self.intent()[column]
            with self.store.connection() as db:
                db.execute(f"UPDATE payment_intents SET {column}=?", (value,))
            with self.assertRaises(booking.OrderNotFound):
                self.store.hosted_destination(token)
            with self.store.connection() as db:
                db.execute(f"UPDATE payment_intents SET {column}=?", (old,))
        with self.assertRaises(ValueError):
            self.store.restore_unissued(self.oid)
        self.transport.assert_not_called()

    def test_recovery_requires_unambiguous_absence_and_retains_number(self):
        number = self.orphan()
        check = self.gateway.query_not_found = Mock(side_effect=TimeoutError())
        with self.assertRaises(TimeoutError):
            self.store.restore_unissued(self.oid)
        self.assertIsNone(self.progress()["paymentUrl"])
        check.side_effect = None
        check.return_value = False
        with self.assertRaises(ValueError):
            self.store.restore_unissued(self.oid)
        check.return_value = True
        self.store.restore_unissued(self.oid)
        check.assert_called_with(number)
        self.assertEqual(self.intent()["out_trade_no"], number)
        self.assertEqual(self.progress()["paymentState"], "waiting")
        self.assertEqual(self.progress()["stage"], "awaiting_payment")
        self.assertEqual(self.create()["orderId"], self.oid)
        with self.assertRaises(ValueError):
            self.store.restore_unissued(self.oid)
        self.gateway.precreate.assert_called_once()
        self.settle(number)
        self.assertEqual(self.progress()["paymentState"], "paid")

    def test_callback_during_absence_check_wins(self):
        number = self.orphan()
        def settled(_number):
            self.settle(number)
            return True
        self.gateway.query_not_found = settled
        with self.assertRaises(ValueError):
            self.store.restore_unissued(self.oid)
        self.assertEqual(self.progress()["stage"], "paid")
        self.assertIsNone(self.progress()["paymentUrl"])
