"""Atomic handoff regression checks with synthetic users and isolated SQLite."""
import concurrent.futures
import sqlite3
from email.message import Message
from types import SimpleNamespace
import unittest

import booking
from test_booking import StoreFixture, payload
from test_offers import offer, selection
from test_payments import FakeGateway


class OperatorHandoffTests(StoreFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.tokens = {}
        with self.store.connection() as db:
            users = [('buyer001', 'customer'), ('staff001', 'staff'),
                     ('staff002', 'staff'), ('admin001', 'admin'), ('admin002', 'admin')]
            for user_id, (username, role) in enumerate(users, 1):
                db.execute('INSERT INTO portal_users VALUES (?,?,?,?,?,?,0)',
                           (user_id, username, 'synthetic@example.invalid', role, 'unused', 'unused'))
                self.tokens[user_id] = self.store._session(db, user_id)
        self.store.set_offer(offer(), 'fixture')

    def dispatch(self, user_id, route, value):
        handler = object.__new__(booking.Handler)
        handler.path = '/api/portal/' + route
        handler.headers = Message()
        handler.headers['Cookie'] = booking.COOKIE_NAME + '=' + self.tokens[user_id]
        handler.server = SimpleNamespace(store=self.store, rate_limit=lambda *_: None)
        handler.send_json = lambda status, body, *_: (status, body)
        return handler.portal(value)

    def manage(self, user_id, order_id, action, **extra):
        return self.dispatch(user_id, 'manage', dict(orderId=order_id, action=action, **extra))

    def rejected(self, user_id, order_id, action, status, code, **extra):
        with self.assertRaises(booking.PortalError) as error:
            self.manage(user_id, order_id, action, **extra)
        self.assertEqual((error.exception.status, error.exception.code), (status, code))

    def create_order(self, *, paid=True, membership=True):
        value = payload(service='chatgpt-plus', expectedPrice=180,
                        selection=selection(autoSubmit=True)) if membership else payload()
        order_id = self.store.create(value, 1)[0]['orderId']
        if paid:
            amount = 180 if membership else 29
            self.store.mutate(order_id, 'paylink', amount, 'https://qr.alipay.com/synthetic_' + order_id)
            self.store.mutate(order_id, 'paid', amount)
        return order_id

    def item(self, order_id):
        return next(item for item in self.store.portal_orders() if item['orderId'] == order_id)

    def assert_work(self, order_id, operator, state, stage='processing'):
        item = self.item(order_id)
        self.assertEqual((item['operator'], item['workState'], item['stage']), (operator, state, stage))
        for result in (self.store.portal_orders(1), self.store.show(order_id), self.store.orders(100),
                       self.store.progress({'orderId': order_id, 'action': 'read'}, 1)):
            self.assertNotIn('operator', str(result))
            self.assertNotIn('workState', str(result))

    def execution(self, order_id):
        return self.item(order_id)['execution']

    def step(self, user_id, order_id, action, **extra):
        return self.manage(user_id, order_id, action, revision=self.execution(order_id)['revision'], **extra)

    def prepare(self, order_id, user_id=2):
        return self.step(user_id, order_id, 'prepare', channel='manual', verified=True)

    def test_atomic_claim_execution_takeover_and_customer_isolation(self):
        order_id = self.create_order()
        def claim(user_id):
            try:
                return self.manage(user_id, order_id, 'confirmed')[0]
            except booking.PortalError as error:
                return error.status
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(claim, [2, 3])), [200, 409])
        operator = self.item(order_id)['operator']
        owner = 2 if operator == 'staff001' else 3
        other = 3 if owner == 2 else 2
        self.assertEqual(self.execution(order_id)['state'], 'ready')
        self.rejected(other, order_id, 'prepare', 409, 'stale_order', revision=0, channel='manual', verified=True)
        self.prepare(order_id, owner)
        self.rejected(owner, order_id, 'done', 409, 'execution_conflict', revision=1)
        self.step(owner, order_id, 'submitted', receipt='SYNTHETIC_123')
        self.step(owner, order_id, 'hold', reason='unknown')
        self.rejected(owner, order_id, 'done', 409, 'execution_conflict', revision=3)
        self.rejected(owner, order_id, 'prepare', 409, 'execution_conflict', revision=3, channel='manual', verified=True)
        self.rejected(4, order_id, 'takeover', 409, 'stale_order', revision=2, expectedOperator=operator)
        self.step(4, order_id, 'takeover', expectedOperator=operator)
        self.assertEqual(self.execution(order_id)['receipt'], 'SYNTHETIC_123')
        self.rejected(owner, order_id, 'done', 409, 'stale_order', revision=4)
        self.rejected(4, order_id, 'submitted', 409, 'execution_conflict', revision=4, receipt='DIFFERENT_123')
        self.step(4, order_id, 'submitted', receipt='synthetic_123')
        self.step(4, order_id, 'done')
        self.assert_work(order_id, 'admin001', 'done', 'done')
        for output in (self.store.portal_orders(1), self.store.progress({'orderId':order_id,'action':'read'}, 1), self.store.show(order_id)):
            self.assertNotIn('execution', str(output))
            self.assertNotIn('SYNTHETIC_123', str(output))
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], booking.SCHEMA_VERSION)

    def test_validation_reference_uniqueness_and_cli_bypass(self):
        first = self.create_order()
        self.manage(2, first, 'confirmed')
        for extra in ({'revision':True,'channel':'manual','verified':True}, {'revision':0,'channel':'manual','verified':False}):
            self.rejected(2, first, 'prepare', 400, 'invalid_execution', **extra)
        self.prepare(first)
        for receipt in ('no_digits', '12345', 'https://invalid', 'sk-secret123', 'token12345', 'secret_123', '123456 '):
            self.rejected(2, first, 'submitted', 400, 'invalid_execution', revision=1, receipt=receipt)
        self.step(2, first, 'submitted', receipt='SYNTHETIC_456')
        with self.store.connection() as db:
            db.execute('UPDATE orders SET created_at=created_at-61')
        second = self.create_order()
        self.manage(2, second, 'confirmed')
        self.prepare(second)
        self.rejected(2, second, 'submitted', 409, 'receipt_conflict', revision=1, receipt='synthetic_456')
        for action in ('prepare', 'submitted', 'hold', 'done'):
            with self.assertRaises(booking.PortalError):
                self.store.mutate(second, action, actor='cli', _cli=True)
        self.rejected(2, second, 'hold', 400, 'invalid_fields', revision=1, reason='unknown', receipt='SYNTHETIC_456')

    def test_legacy_migration_reconciles_original_reference_only_and_cascades(self):
        order_id = self.create_order()
        self.manage(2, order_id, 'confirmed')
        with self.store.connection() as db:
            self.store.audit(db, 'staff001', 'submitted', order_id)
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE order_execution')
            db.execute('PRAGMA user_version=9')
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(lambda _: booking.Store(self.path), range(3)))
        self.assertTrue(self.execution(order_id)['legacy'])
        self.rejected(2, order_id, 'prepare', 409, 'execution_conflict', revision=0, channel='manual', verified=True)
        self.rejected(2, order_id, 'done', 409, 'execution_conflict', revision=0)
        self.step(2, order_id, 'hold', reason='unknown')
        self.step(2, order_id, 'submitted', receipt='ORIGINAL_123')
        self.step(2, order_id, 'done')
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            db.execute('DELETE FROM orders WHERE order_id=?', (order_id,))
            self.assertEqual(db.execute('SELECT count(*) FROM order_execution').fetchone()[0], 0)

    def test_migration_never_reissues_an_inflight_order_without_a_receipt(self):
        order_id = self.create_order()
        self.manage(2, order_id, 'confirmed')
        with self.store.connection() as db:
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE order_execution')
            db.execute('PRAGMA user_version=9')
        booking.Store(self.path)
        self.assertTrue(self.execution(order_id)['legacy'])
        self.assertEqual(self.execution(order_id)['state'], 'hold')
        self.rejected(2, order_id, 'prepare', 409, 'execution_conflict', revision=0, channel='manual', verified=True)
        self.rejected(2, order_id, 'done', 409, 'execution_conflict', revision=0)

    def test_takeover_ready_is_not_legacy_and_preserves_ordinary_flow(self):
        order_id = self.create_order()
        self.manage(2, order_id, 'confirmed')
        self.step(4, order_id, 'takeover', expectedOperator='staff001')
        self.assertFalse(self.execution(order_id)['legacy'])
        self.prepare(order_id, 4)
        with self.store.connection() as db:
            db.execute('UPDATE orders SET created_at=created_at-61')
        ordinary = self.create_order(membership=False)
        self.manage(2, ordinary, 'confirmed')
        self.manage(2, ordinary, 'done')
        self.assertNotIn('execution', self.item(ordinary))

    def test_gateway_payment_claim_and_authority_remain_required(self):
        self.store = booking.Store(self.path, FakeGateway())
        order_id = self.store.create(payload(service='chatgpt-plus', expectedPrice=180,
            selection=selection(autoSubmit=True)), 1)[0]['orderId']
        self.rejected(2, order_id, 'prepare', 409, 'execution_conflict', revision=0, channel='manual', verified=True)
        self.store.accept_payment({'out_trade_no': order_id.replace('-', ''), 'amount_fen':18000, 'trade_no':'synthetic_trade'})
        self.manage(2, order_id, 'confirmed')
        self.rejected(1, order_id, 'prepare', 403, 'forbidden', revision=0, channel='manual', verified=True)
        self.rejected(2, order_id, 'takeover', 403, 'forbidden', revision=0, expectedOperator='staff001')
        with self.store.connection() as db:
            db.execute('UPDATE fulfillments SET claimed_at=NULL WHERE order_id=?', (order_id,))
        self.rejected(2, order_id, 'prepare', 409, 'execution_conflict', revision=0, channel='manual', verified=True)
        with self.store.connection() as db:
            db.execute('UPDATE fulfillments SET claimed_at=1 WHERE order_id=?', (order_id,))
        self.dispatch(1, 'status', dict(orderId=order_id, action='handoff', targetEmail='same', subscription='inactive', confirmed=True, revision=0))
        self.prepare(order_id)
        self.step(2, order_id, 'reserve', supplyRef='SUPPLY123')
        self.step(2, order_id, 'sent')
        self.dispatch(1, 'status', dict(orderId=order_id, action='redeem_report', reference='GATEWAY_123', revision=self.item(order_id)['execution']['revision']))
        self.step(2, order_id, 'submitted', receipt='GATEWAY_123', verified=True)
        self.step(2, order_id, 'done', verified=True)
        self.assertEqual(self.item(order_id)['paymentState'], 'paid')

    def test_claim_requires_effective_gateway_payment_even_with_paid_claimed_stage(self):
        self.store = booking.Store(self.path, FakeGateway())
        order_id = self.store.create(payload(service='chatgpt-plus', expectedPrice=180,
            selection=selection(autoSubmit=True)), 1)[0]['orderId']
        with self.store.connection() as db:
            db.execute("UPDATE order_progress SET stage='paid' WHERE order_id=?", (order_id,))
            self.store._issue_code(db, order_id)
            intent = dict(db.execute('SELECT * FROM payment_intents WHERE order_id=?', (order_id,)).fetchone())
            before_audit = db.execute('SELECT count(*) FROM portal_audit').fetchone()[0]
        for raw_state, binding, expires_at, effective in (
                ('waiting', intent['gateway_binding'], intent['expires_at'], 'waiting'),
                ('review', intent['gateway_binding'], intent['expires_at'], 'review'),
                ('waiting', intent['gateway_binding'], 0, 'review'),
                ('waiting', 'synthetic_other_gateway', intent['expires_at'], 'review')):
            with self.subTest(raw_state=raw_state, binding=binding, expires_at=expires_at):
                with self.store.connection() as db:
                    db.execute('UPDATE payment_intents SET state=?,gateway_binding=?,expires_at=? WHERE order_id=?',
                               (raw_state, binding, expires_at, order_id))
                self.assertEqual(self.item(order_id)['paymentState'], effective)
                with self.assertRaisesRegex(ValueError, 'processing requires verified payment'):
                    self.manage(2, order_id, 'confirmed')
                with self.assertRaisesRegex(ValueError, 'processing requires verified payment'):
                    self.store.mutate(order_id, 'confirmed', actor='cli', _cli=True)
                self.assertEqual(self.item(order_id)['stage'], 'paid')
                self.assertNotIn('operator', self.item(order_id))
                with self.store.connection() as db:
                    self.assertEqual(db.execute('SELECT count(*) FROM portal_audit').fetchone()[0], before_audit)

    def test_unpaid_gateway_still_blocks_execution_and_takeover(self):
        self.store = booking.Store(self.path, FakeGateway())
        order_id = self.store.create(payload(service='chatgpt-plus', expectedPrice=180,
            selection=selection(autoSubmit=True)), 1)[0]['orderId']
        self.store.accept_payment({'out_trade_no': order_id.replace('-', ''), 'amount_fen':18000,
                                   'trade_no':'synthetic_trade'})
        self.manage(2, order_id, 'confirmed')
        for state in ('waiting', 'review'):
            with self.subTest(state=state):
                with self.store.connection() as db:
                    db.execute('UPDATE payment_intents SET state=? WHERE order_id=?', (state, order_id))
                self.rejected(2, order_id, 'prepare', 409, 'execution_conflict',
                              revision=0, channel='manual', verified=True)
                self.rejected(4, order_id, 'takeover', 409, 'execution_conflict',
                              revision=0, expectedOperator='staff001')
                self.assert_work(order_id, 'staff001', 'claimed')
                self.assertEqual(self.execution(order_id)['revision'], 0)

    def test_competing_prepare_and_takeover_have_one_winner(self):
        order_id = self.create_order()
        self.manage(2, order_id, 'confirmed')
        def prepare(_):
            try:
                return self.manage(2, order_id, 'prepare', revision=0, channel='partner', verified=True)[0]
            except booking.PortalError as error:
                return error.status
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(prepare, range(2))), [200,409])
        def takeover(user_id):
            try:
                return self.manage(user_id, order_id, 'takeover', revision=1, expectedOperator='staff001')[0]
            except booking.PortalError as error:
                return error.status
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(takeover, (4,5))), [200,409])
        self.assertEqual(self.execution(order_id)['revision'], 2)
        self.assertEqual(self.execution(order_id)['state'], 'started')

    def test_v9_migration_failure_rolls_back_table_and_version(self):
        self.create_order()
        with self.store.connection(foreign_keys=False) as db:
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE order_execution')
            db.execute('PRAGMA user_version=9')
            db.execute("INSERT INTO order_progress(order_id,stage) VALUES ('synthetic-orphan','pending')")
            before = [tuple(row) for row in db.execute('SELECT * FROM orders')]
        with self.assertRaises(sqlite3.IntegrityError):
            booking.Store(self.path)
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 9)
            self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='order_execution'").fetchone())
            self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM orders')], before)
