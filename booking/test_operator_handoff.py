"""Atomic handoff regression checks with synthetic users and isolated SQLite."""
import concurrent.futures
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

    def test_atomic_claim_roles_takeover_and_independent_event_state(self):
        order_id = self.create_order()
        self.assertNotIn('operator', self.item(order_id))
        self.rejected(1, order_id, 'confirmed', 403, 'forbidden')
        def claim(user_id):
            try:
                return user_id, self.manage(user_id, order_id, 'confirmed')[0]
            except booking.PortalError as error:
                return user_id, error.status
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(claim, [2, 3, 2, 3]))
        winners = [user_id for user_id, status in results if status == 200]
        self.assertEqual(len(winners), 1)
        self.assertEqual(sorted(status for _, status in results), [200, 409, 409, 409])
        owner = winners[0]
        other = 3 if owner == 2 else 2
        username = 'staff001' if owner == 2 else 'staff002'
        self.assert_work(order_id, username, 'claimed')
        for action in ('confirmed', 'submitted', 'hold', 'done'):
            self.rejected(other, order_id, action, 409, 'stale_order')
        self.rejected(owner, order_id, 'confirmed', 409, 'stale_order')
        self.rejected(owner, order_id, 'takeover', 403, 'forbidden', expectedOperator=username)
        for action in ('submitted', 'hold', 'submitted', 'hold'):
            self.assertEqual(self.manage(owner, order_id, action), (200, {'ok': True}))
            self.assert_work(order_id, username, action)
        self.store.mutate(order_id, 'confirmed', actor='cli:synthetic', _cli=True)
        self.assert_work(order_id, username, 'hold')
        self.rejected(4, order_id, 'takeover', 400, 'invalid_fields')
        self.rejected(4, order_id, 'takeover', 400, 'invalid_request', expectedOperator=3)
        self.rejected(4, order_id, 'takeover', 409, 'stale_order', expectedOperator=None)
        self.manage(4, order_id, 'takeover', expectedOperator=username)
        self.assert_work(order_id, 'admin001', 'hold')
        self.rejected(5, order_id, 'takeover', 409, 'stale_order', expectedOperator=username)
        self.rejected(4, order_id, 'takeover', 409, 'stale_order', expectedOperator='admin001')
        self.rejected(owner, order_id, 'done', 409, 'stale_order')
        self.manage(4, order_id, 'submitted')
        self.manage(4, order_id, 'done')
        self.manage(other, order_id, 'done')
        self.assert_work(order_id, 'admin001', 'done', 'done')
        with self.store.connection() as db:
            events = [row[0] for row in db.execute('SELECT action FROM portal_audit WHERE order_id=? ORDER BY audit_id', (order_id,))]
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 9)
        self.assertEqual(events.count('confirmed'), 1)
        self.assertEqual(events.count('takeover'), 1)
        self.assertEqual(events.count('done'), 1)
        self.assertEqual(events[-5:], ['submitted', 'hold', 'takeover', 'submitted', 'done'])

    def test_competing_admin_takeovers_have_one_winner_and_cli_name_grants_no_authority(self):
        order_id = self.create_order()
        self.manage(2, order_id, 'confirmed')
        def takeover(user_id):
            try:
                return self.manage(user_id, order_id, 'takeover', expectedOperator='staff001')[0]
            except booking.PortalError as error:
                return error.status
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(takeover, [4, 5])), [200, 409])
        with self.store.connection() as db:
            db.execute("UPDATE portal_users SET username='cli' WHERE user_id=3")
        self.rejected(3, order_id, 'done', 409, 'stale_order')
        self.rejected(3, order_id, 'hold', 409, 'stale_order')
        self.rejected(3, order_id, 'done', 400, 'invalid_fields', _cli=True)

    def test_orphan_processing_requires_admin_takeover_cli_stays_compatible(self):
        order_id = self.create_order()
        self.store.mutate(order_id, 'confirmed', actor='cli', _cli=True)
        self.store.mutate(order_id, 'confirmed', actor='cli', _cli=True)
        self.assert_work(order_id, None, 'claimed')
        for user_id in (2, 4):
            for action in ('confirmed', 'done', 'submitted', 'hold'):
                self.rejected(user_id, order_id, action, 409, 'stale_order')
        self.manage(4, order_id, 'takeover', expectedOperator=None)
        self.assert_work(order_id, 'admin001', 'claimed')
        self.manage(4, order_id, 'done')
        self.store.mutate(order_id, 'done', actor='cli', _cli=True)
        self.assert_work(order_id, 'admin001', 'done', 'done')
        unknown = self.create_order()
        with self.store.connection() as db:
            db.execute("UPDATE order_progress SET stage='processing' WHERE order_id=?", (unknown,))
        self.assert_work(unknown, None, 'claimed')
        self.manage(4, unknown, 'takeover', expectedOperator=None)
        self.assert_work(unknown, 'admin001', 'claimed')

    def test_work_states_never_grant_payment_require_membership_and_actual_claim(self):
        unpaid = self.create_order(paid=False)
        for action in ('submitted', 'hold', 'takeover'):
            with self.assertRaises(ValueError):
                self.manage(4, unpaid, action, **({'expectedOperator': None} if action == 'takeover' else {}))
        self.assertEqual(self.item(unpaid)['stage'], 'pending')
        self.assertEqual(self.item(unpaid)['fulfillment']['claimState'], 'unpaid')
        ordinary = self.create_order(membership=False)
        self.manage(2, ordinary, 'confirmed')
        for action in ('submitted', 'hold'):
            with self.assertRaises(ValueError):
                self.manage(2, ordinary, action)
        self.manage(2, ordinary, 'done')
        paid = self.create_order()
        self.manage(2, paid, 'confirmed')
        with self.store.connection() as db:
            db.execute('UPDATE fulfillments SET claimed_at=NULL WHERE order_id=?', (paid,))
        for action in ('submitted', 'hold'):
            with self.assertRaises(ValueError):
                self.manage(2, paid, action)
        self.assert_work(paid, 'staff001', 'claimed')
        with self.assertRaises(booking.PortalError):
            self.store.mutate(paid, 'hold', actor='buyer001')

    def test_gateway_payment_supports_work_states_without_payment_override(self):
        self.store = booking.Store(self.path, FakeGateway())
        value = payload(service='chatgpt-plus', expectedPrice=180, selection=selection(autoSubmit=True))
        order_id = self.store.create(value, 1)[0]['orderId']
        self.assertEqual(self.item(order_id)['paymentState'], 'waiting')
        with self.assertRaises(ValueError):
            self.manage(2, order_id, 'submitted')
        self.store.accept_payment({'out_trade_no': order_id.replace('-', ''), 'amount_fen': 18000, 'trade_no': 'synthetic_trade'})
        self.manage(2, order_id, 'confirmed')
        self.manage(2, order_id, 'submitted')
        self.manage(2, order_id, 'hold')
        self.assert_work(order_id, 'staff001', 'hold')
        self.assertEqual(self.item(order_id)['paymentState'], 'paid')
        self.assertEqual(self.store.portal_orders(1)[0]['stage'], 'processing')
