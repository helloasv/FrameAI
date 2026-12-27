"""Synthetic checkout smoke only; no payment or fulfilment integration exists here."""
import concurrent.futures
import contextlib
import http.client
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest import mock
import uuid

import booking


class _SyntheticLedger:
    """Disposable model, deliberately separate from booking's production schema.

    Owns its temporary database; accepts no database/address configuration and
    never performs I/O other than SQLite. Methods are test fixture operations.
    """

    def __init__(self):
        self.temp = tempfile.TemporaryDirectory(prefix="frameai-synthetic-ledger-")
        self.path = Path(self.temp.name) / "simulation.sqlite3"
        with self.connection() as db:
            db.executescript("""
                CREATE TABLE balances (
                    account TEXT PRIMARY KEY, amount INTEGER NOT NULL CHECK(amount >= 0));
                INSERT INTO balances VALUES ('merchant_available', 0), ('card', 100000);
                CREATE TABLE orders (
                    id TEXT PRIMARY KEY, amount INTEGER NOT NULL,
                    paid INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'unpaid',
                    deliveries INTEGER NOT NULL DEFAULT 0 CHECK(deliveries BETWEEN 0 AND 1));
                CREATE TABLE events (
                    id TEXT PRIMARY KEY, order_id TEXT NOT NULL, amount INTEGER NOT NULL,
                    result TEXT NOT NULL);
                CREATE TABLE debits (
                    order_id TEXT NOT NULL, account TEXT NOT NULL, amount INTEGER NOT NULL,
                    PRIMARY KEY(order_id, account));
            """)

    @contextlib.contextmanager
    def connection(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def add_fixture(self, receipt):
        with self.connection() as db:
            db.execute("INSERT INTO orders(id,amount) VALUES (?,?)",
                       (receipt["orderId"], receipt["price"]))

    def notify(self, order_id, event_id, amount):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            event = db.execute("SELECT * FROM events WHERE id=?", (event_id,)).fetchone()
            if event:
                if (event["order_id"], event["amount"]) != (order_id, amount):
                    return "event_conflict"
                return event["result"]
            order = db.execute("SELECT * FROM orders WHERE id=?", (order_id,)).fetchone()
            if amount != order["amount"]:
                result = "amount_mismatch"
            elif order["paid"]:
                result = "already_paid"
            else:
                result = "paid"
                db.execute("UPDATE orders SET paid=1,state='paid' WHERE id=?", (order_id,))
                db.execute("UPDATE balances SET amount=amount+? WHERE account='merchant_available'", (amount,))
            db.execute("INSERT INTO events VALUES (?,?,?,?)", (event_id, order_id, amount, result))
            return result

    def fulfil(self, order_id, outcome="success"):
        # A timeout models an already-issued debit whose outcome is unknown.
        # Only reconcile() can resolve it; another fulfil call cannot debit.
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            order = db.execute("SELECT * FROM orders WHERE id=?", (order_id,)).fetchone()
            if order["state"] in ("delivered", "pending_review"):
                return {"state": order["state"]}
            if not order["paid"]:
                return {"state": "unpaid"}
            if outcome == "failure":
                db.execute("UPDATE orders SET state='retryable_failure' WHERE id=?", (order_id,))
                return {"state": "retryable_failure"}
            if outcome not in ("success", "timeout"):
                raise ValueError("synthetic outcome only")
            balances = dict(db.execute("SELECT account,amount FROM balances"))
            gaps = {account: order["amount"] - balance for account, balance in balances.items()
                    if balance < order["amount"]}
            if gaps:
                return {"state": "insufficient_balance", "shortfall": gaps}
            for account in balances:
                db.execute("UPDATE balances SET amount=amount-? WHERE account=?", (order["amount"], account))
                db.execute("INSERT INTO debits VALUES (?,?,?)", (order_id, account, order["amount"]))
            state = "pending_review" if outcome == "timeout" else "delivered"
            db.execute("UPDATE orders SET state=?,deliveries=? WHERE id=?",
                       (state, int(state == "delivered"), order_id))
            return {"state": state}

    def reconcile(self, order_id):
        # Synthetic confirmation of the previously issued operation, no new debit.
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE orders SET state='delivered',deliveries=1 WHERE id=? AND state='pending_review'",
                       (order_id,))

    def snapshot(self, order_id):
        with self.connection() as db:
            return {
                "order": dict(db.execute("SELECT * FROM orders WHERE id=?", (order_id,)).fetchone()),
                "balances": dict(db.execute("SELECT account,amount FROM balances")),
                "debits": [tuple(row) for row in db.execute(
                    "SELECT account,amount FROM debits WHERE order_id=? ORDER BY account", (order_id,))],
            }


class CheckoutSandboxTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="frameai-synthetic-booking-")
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "booking" / "orders.sqlite3"
        self.store = booking.Store(self.path)
        self.server = booking.BookingServer(self.store, port=0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        self.ledger = _SyntheticLedger()
        self.addCleanup(self.ledger.temp.cleanup)

    def stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.assertFalse(self.thread.is_alive())

    def cli(self, *args):
        output = io.StringIO()
        # Windows has no Linux admin identity. Only that gate is mocked there;
        # parsing, Store, SQL, serialization and command dispatch remain real.
        gate = mock.patch.object(booking, "require_admin") if os.name == "nt" else contextlib.nullcontext()
        old_umask = os.umask(0o077)
        try:
            with mock.patch.dict(os.environ, {"FRAMEAI_DB": str(self.path)}), gate, contextlib.redirect_stdout(output):
                booking.main(list(args))
        finally:
            os.umask(old_umask)
        return json.loads(output.getvalue())

    def request(self, value=None):
        # Fixed loopback destination and fixed route; no external URL argument.
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            conn.request("GET" if value is None else "POST",
                         "/api/catalog" if value is None else "/api/bookings",
                         body=None if value is None else json.dumps(value),
                         headers={"Origin": booking.ORIGIN, "Content-Type": "application/json"})
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def fixture(self, service="install", amount=113):
        self.cli("price", service, str(amount))
        value = {"service": service, "email": "synthetic-checkout@example.invalid",
                 "requestId": str(uuid.uuid4()), "consent": True, "expectedPrice": amount}
        status, receipt = self.request(value)
        self.assertEqual(status, 201)
        self.ledger.add_fixture(receipt)
        return value, receipt

    def paid_fixture(self):
        _, receipt = self.fixture()
        self.assertEqual(self.ledger.notify(receipt["orderId"], "synthetic-payment", receipt["price"]), "paid")
        return receipt["orderId"]

    def test_all_15_catalog_prices_receipts_cli_statuses_and_simulated_delivery(self):
        self.assertEqual(len(booking.DESKTOP_SERVICE_IDS), 15)
        expected = {service: 101 + index for index, service in enumerate(booking.DESKTOP_SERVICE_IDS)}
        for service, amount in expected.items():
            self.assertEqual(self.cli("price", service, str(amount)), {"id": service, "price": amount})
        status, catalog = self.request()
        self.assertEqual(status, 200)
        self.assertEqual(catalog, {"items": [dict(id=item["id"], price=item["price"])
            for item in self.cli("prices")["items"] if item["id"] in booking.DESKTOP_SERVICE_IDS]})
        self.assertEqual({item["id"]: item["price"] for item in catalog["items"]}, expected)
        receipts = []
        for service, amount in expected.items():
            with self.subTest(service=service):
                value, receipt = self.fixture(service, amount)
                receipts.append(receipt)
                self.assertEqual(receipt["price"], amount)
                original = self.cli("show", receipt["orderId"])
                self.cli("price", service, str(amount + 200))
                self.assertEqual(self.request()[1]["items"][list(booking.DESKTOP_SERVICE_IDS).index(service)]["price"], amount + 200)
                self.assertEqual(self.request(dict(value, requestId=str(uuid.uuid4()))),
                                 (409, {"error": "price_changed"}))
                self.assertEqual(self.request(value), (200, receipt))
                self.cli("price", service, "ask")
                self.assertEqual(self.cli("show", receipt["orderId"]), original)
                self.assertEqual(self.request(value), (200, receipt))
                before = self.ledger.snapshot(receipt["orderId"])["balances"]
                self.assertEqual(self.ledger.notify(receipt["orderId"], "synthetic-" + service, amount), "paid")
                after_payment = self.ledger.snapshot(receipt["orderId"])["balances"]
                self.assertEqual(after_payment, {"merchant_available": before["merchant_available"] + amount,
                                                 "card": before["card"]})
                self.cli("paylink", receipt["orderId"], str(amount), "https://qr.alipay.com/synthetic_" + service)
                self.cli("paid", receipt["orderId"], str(amount))
                self.assertEqual(self.cli("update", receipt["orderId"], "confirmed")["status"], "confirmed")
                self.assertEqual(self.ledger.fulfil(receipt["orderId"]), {"state": "delivered"})
                snapshot = self.ledger.snapshot(receipt["orderId"])
                self.assertEqual(snapshot["balances"], {"merchant_available": before["merchant_available"],
                                                        "card": before["card"] - amount})
                self.assertEqual(snapshot["order"]["deliveries"], 1)
                self.assertEqual(snapshot["debits"], [("card", amount), ("merchant_available", amount)])
                self.assertEqual(self.cli("update", receipt["orderId"], "done")["status"], "done")
                final = self.cli("show", receipt["orderId"])
                self.assertEqual((final["price"], final["receipt_price"]), (amount, amount))
                self.assertEqual(self.request(value), (200, receipt))
        self.assertEqual(len(self.cli("list", "--limit", "100")), 15)
        self.assertTrue(all(item["price"] is None for item in self.request()[1]["items"]))
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM orders").fetchone()[0], 15)
            self.assertEqual(sum(row[0] for row in db.execute("SELECT price FROM orders")), sum(expected.values()))

    def test_mismatched_payment_and_unpaid_never_deliver(self):
        _, receipt = self.fixture()
        order_id = receipt["orderId"]
        before = self.ledger.snapshot(order_id)
        self.assertEqual(self.ledger.notify(order_id, "synthetic-mismatch", receipt["price"] + 1), "amount_mismatch")
        self.assertEqual(self.ledger.fulfil(order_id), {"state": "unpaid"})
        self.assertEqual(self.ledger.snapshot(order_id), before)
        with self.ledger.connection() as db:
            self.assertEqual(db.execute("SELECT result FROM events").fetchone()[0], "amount_mismatch")

    def test_each_balance_shortfall_is_explicit_and_never_debits(self):
        order_id = self.paid_fixture()
        for account in ("merchant_available", "card"):
            with self.subTest(account=account):
                with self.ledger.connection() as db:
                    db.execute("UPDATE balances SET amount=113")
                    db.execute("UPDATE balances SET amount=112 WHERE account=?", (account,))
                before = self.ledger.snapshot(order_id)
                self.assertEqual(self.ledger.fulfil(order_id),
                                 {"state": "insufficient_balance", "shortfall": {account: 1}})
                self.assertEqual(self.ledger.snapshot(order_id), before)
        with self.ledger.connection() as db:
            db.execute("UPDATE balances SET amount=113")
        self.assertEqual(self.ledger.fulfil(order_id), {"state": "delivered"})

    def test_timeout_requires_reconciliation_without_blind_redebit(self):
        order_id = self.paid_fixture()
        self.assertEqual(self.ledger.fulfil(order_id, "timeout"), {"state": "pending_review"})
        pending = self.ledger.snapshot(order_id)
        self.assertEqual(pending["order"]["deliveries"], 0)
        self.assertEqual(len(pending["debits"]), 2)
        for _ in range(3):
            self.assertEqual(self.ledger.fulfil(order_id), {"state": "pending_review"})
            self.assertEqual(self.ledger.snapshot(order_id), pending)
        self.ledger.reconcile(order_id)
        self.ledger.reconcile(order_id)
        self.assertEqual(self.ledger.fulfil(order_id), {"state": "delivered"})
        final = self.ledger.snapshot(order_id)
        self.assertEqual(final["balances"], pending["balances"])
        self.assertEqual(final["debits"], pending["debits"])
        self.assertEqual(final["order"]["deliveries"], 1)

    def test_concurrent_notifications_and_delivery_are_exactly_once(self):
        _, receipt = self.fixture()
        order_id, amount = receipt["orderId"], receipt["price"]
        def notify(index):
            return self.ledger.notify(order_id, "synthetic-event-" + str(index % 3), amount)
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(notify, range(18)))
        self.assertTrue(set(results) <= {"paid", "already_paid"})
        self.assertEqual(self.ledger.snapshot(order_id)["balances"], {"merchant_available": amount, "card": 100000})
        self.assertEqual(self.ledger.notify(order_id, "synthetic-event-0", amount + 1), "event_conflict")
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(lambda _: self.ledger.fulfil(order_id), range(18)))
        self.assertTrue(all(result == {"state": "delivered"} for result in results))
        final = self.ledger.snapshot(order_id)
        self.assertEqual(final["order"]["deliveries"], 1)
        self.assertEqual(final["balances"], {"merchant_available": 0, "card": 100000 - amount})
        self.assertEqual(final["debits"], [("card", amount), ("merchant_available", amount)])

    def test_known_failure_can_retry_success_once(self):
        order_id = self.paid_fixture()
        before = self.ledger.snapshot(order_id)
        self.assertEqual(self.ledger.fulfil(order_id, "failure"), {"state": "retryable_failure"})
        failed = self.ledger.snapshot(order_id)
        self.assertEqual(failed["balances"], before["balances"])
        self.assertEqual(failed["debits"], [])
        self.assertEqual(self.ledger.fulfil(order_id), {"state": "delivered"})
        delivered = self.ledger.snapshot(order_id)
        self.assertEqual(delivered["order"]["deliveries"], 1)
        self.assertEqual(self.ledger.fulfil(order_id), {"state": "delivered"})
        self.assertEqual(self.ledger.snapshot(order_id), delivered)


if __name__ == "__main__":
    unittest.main()
