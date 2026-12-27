"""Native ZPAY link handling and same-order recovery. No external IO."""
import concurrent.futures
from pathlib import Path
import secrets
import tempfile
import threading
import unittest
from unittest.mock import Mock
import uuid

import booking
from zpay_gateway import ZpayGateway, PaymentDestination, ZpayInsufficientBalance


class NativeCheckout(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.transport = Mock(side_effect=AssertionError("unexpected provider call"))
        self.config = dict(environment="production", enable_production=True, pid="9999901",
                           key=secrets.token_hex(24), cid="4321")
        self.gateway = ZpayGateway(self.config, transport=self.transport)
        self.gateway.precreate = Mock(side_effect=ZpayInsufficientBalance())
        self.gateway.query_not_found = Mock(return_value=True)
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

    def retry(self):
        return self.store.retry_code(self.oid, 1, "192.0.2.10")

    def test_owner_only_and_provider_rejection(self):
        self.assertEqual(self.create()["paymentIssue"], "unavailable")
        self.assertEqual(self.store.portal_orders()[0]["paymentIssue"], "balance")
        self.assertTrue(self.progress()["canRequestQr"])
        with self.assertRaises(booking.Conflict):
            self.store.retry_code(self.oid, 2, "192.0.2.10")
        self.gateway.query_not_found.assert_not_called()
        with self.assertRaises(booking.PortalError):
            self.store.retry_code(self.oid, 1, None)
        self.gateway.query_not_found.return_value = False
        with self.assertRaises(booking.PortalError):
            self.retry()
        self.gateway.precreate.assert_called_once()
        self.assertIsNone(self.progress()["paymentUrl"])

    def test_no_retry_when_provider_status_unknown(self):
        self.gateway.precreate.side_effect = TimeoutError()
        self.assertNotIn("canRequestQr", self.create())
        with self.assertRaises(booking.Conflict):
            self.retry()
        self.gateway.query_not_found.assert_not_called()

    def test_second_attempt_timeout_consumes_permission(self):
        self.create()
        self.gateway.precreate.side_effect = TimeoutError()
        self.retry()
        self.assertNotIn("paymentIssue", self.progress())
        with self.assertRaises(booking.Conflict):
            self.retry()
        self.assertEqual(self.gateway.precreate.call_count, 2)

    def test_only_one_retry_across_two_tabs(self):
        self.create()
        original = self.intent()["out_trade_no"]
        barrier = threading.Barrier(2)
        self.gateway.query_not_found.side_effect = lambda _: (barrier.wait(4), True)[1]
        self.gateway.precreate.side_effect = None
        self.gateway.precreate.return_value = PaymentDestination("https://qr.alipay.com/synthetic123", qr=True)

        def click():
            try:
                return self.retry()["ok"]
            except booking.Conflict:
                return False
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results = [pool.submit(click) for _ in range(2)]
            self.assertEqual(sum(f.result() for f in results), 1)
        self.assertEqual(self.gateway.precreate.call_count, 2)
        self.assertEqual(self.intent()["out_trade_no"], original)
        self.assertEqual(self.progress()["paymentState"], "waiting")
        self.assertNotIn("paymentIssue", self.progress())
        self.assertNotIn("canRequestQr", self.progress())

    def test_callback_wins_over_retry(self):
        self.create()

        def settled(number):
            self.store.accept_payment(dict(out_trade_no=number, amount_fen=2900, trade_no="test_trade"))
            return True

        self.gateway.query_not_found.side_effect = settled
        with self.assertRaises(booking.Conflict):
            self.retry()
        self.gateway.precreate.assert_called_once()
        self.assertEqual(self.progress()["stage"], "paid")
        self.assertIsNone(self.progress()["paymentUrl"])

    def test_browser_destination_does_not_become_a_qr(self):
        self.gateway.precreate.side_effect = None
        self.gateway.precreate.return_value = PaymentDestination("https://zpayz.cn/pay/fixture", qr=False)
        self.assertEqual(self.create()["paymentDisplay"], "link")
        with self.assertRaises(booking.Conflict):
            self.retry()
