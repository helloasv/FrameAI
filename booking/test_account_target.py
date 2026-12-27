"""One-time target flags use synthetic owners, local SQLite and loopback HTTP."""
import concurrent.futures
import json
import time
import unittest

import booking
from test_booking import StoreFixture, HttpFixture, payload
from test_offers import offer, selection
import test_operator_handoff
import test_portal


class AccountTargetTests(StoreFixture, unittest.TestCase):
    dispatch = test_operator_handoff.OperatorHandoffTests.dispatch
    manage = test_operator_handoff.OperatorHandoffTests.manage

    def setUp(self):
        super().setUp()
        self.tokens = {}
        with self.store.connection() as db:
            for user_id, role in enumerate(('customer', 'customer', 'staff', 'admin'), 1):
                db.execute('INSERT INTO portal_users VALUES (?,?,?,?,?,?,0)',
                           (user_id, 'synthetic' + str(user_id), 'login@example.invalid', role, 'unused', 'unused'))
                self.tokens[user_id] = self.store._session(db, user_id)
        self.store.set_offer(offer(), 'fixture')

    def create_order(self, *, paid=True, claimed=True, membership=True):
        value = payload(service='chatgpt-plus', expectedPrice=180, selection=selection(autoSubmit=claimed),
                        email='order-contact@example.invalid') if membership else payload()
        order_id = self.store.create(value, 1)[0]['orderId']
        if paid:
            amount = 180 if membership else 29
            self.store.mutate(order_id, 'paylink', amount, 'https://qr.alipay.com/synthetic_' + order_id)
            self.store.mutate(order_id, 'paid', amount)
        return order_id

    def read(self, order_id, action='read', user_id=1, **extra):
        return self.dispatch(user_id, 'status', dict(orderId=order_id, action=action, **extra))[1]

    def audit(self, order_id):
        with self.store.connection() as db:
            return [dict(row) for row in db.execute("SELECT * FROM portal_audit WHERE order_id=? AND action LIKE 'target_%'", (order_id,))]

    def assert_rejected(self, order_id, action='target_same'):
        with self.assertRaises(booking.Conflict):
            self.read(order_id, action)
        result = self.read(order_id)
        self.assertNotIn('targetAvailable', result)
        self.assertNotIn('targetHint', result)
        self.assertEqual(self.audit(order_id), [])

    def test_paid_owner_sees_masked_order_contact_and_choice_only_in_status_and_queue(self):
        order_id = self.create_order()
        before = self.read(order_id)
        self.assertTrue(before['targetAvailable'])
        self.assertEqual(before['targetHint'], 'o***@example.invalid')
        self.assertNotIn('accountTarget', before)
        result = self.read(order_id, 'target_same')
        self.assertEqual(result['accountTarget'], 'same')
        self.assertNotIn('targetAvailable', result)
        self.assertEqual(result['targetHint'], before['targetHint'])
        for actor in (3, 4):
            item = self.dispatch(actor, 'queue', {})[1]['items'][0]
            self.assertEqual(item['accountTarget'], 'same')
            self.assertNotIn('targetAvailable', item)
            self.assertNotIn('targetHint', item)
        for output in (self.dispatch(1, 'orders', {})[1], self.store.show(order_id), self.store.orders(10)):
            self.assertNotIn('accountTarget', str(output))
        rendered = json.dumps(self.audit(order_id))
        self.assertNotIn('order-contact', rendered)
        self.assertEqual(self.audit(order_id)[0]['actor'], 'owner')

    def test_choice_after_claim_invalidates_an_open_confirmation(self):
        order_id = self.create_order()
        self.manage(3, order_id, 'confirmed')
        self.read(order_id, 'target_contact')
        self.read(order_id, 'target_contact')
        with self.assertRaises(booking.PortalError) as stale:
            self.manage(3, order_id, 'prepare', revision=0, channel='manual', verified=True)
        self.assertEqual(stale.exception.code, 'stale_order')
        self.manage(3, order_id, 'prepare', revision=1, channel='manual', verified=True)
        self.assertEqual(self.dispatch(3, 'queue', {})[1]['items'][0]['execution']['state'], 'started')

    def test_contact_support_same_retry_is_noop_after_fulfillment_and_alternative_conflicts(self):
        order_id = self.create_order()
        self.assertTrue(self.read(order_id, 'target_contact')['supportRequested'])
        events = self.audit(order_id)
        self.manage(3, order_id, 'confirmed')
        self.manage(3, order_id, 'resolve')
        self.manage(3, order_id, 'prepare', revision=0, channel='manual', verified=True)
        self.manage(3, order_id, 'submitted', revision=1, receipt='SYNTHETIC_123')
        retry = self.read(order_id, 'target_contact')
        self.assertEqual(retry['accountTarget'], 'contact')
        self.assertFalse(retry['supportRequested'])
        self.assertNotIn('targetAvailable', retry)
        self.assertNotIn('targetHint', retry)
        self.manage(3, order_id, 'done', revision=2)
        self.assertEqual(self.read(order_id, 'target_contact')['accountTarget'], 'contact')
        with self.assertRaises(booking.Conflict):
            self.read(order_id, 'target_same')
        self.assertEqual(self.audit(order_id), events)

    def test_requires_paid_claimed_membership_and_never_reopens_after_operator_work(self):
        self.assert_rejected(self.create_order(paid=False))
        self.assert_rejected(self.create_order(claimed=False))
        self.assert_rejected(self.create_order(membership=False))
        # Separate new fixtures avoid the per-account purchase throttle.
        with self.store.connection() as db:
            db.execute('UPDATE orders SET created_at=created_at-61')
        for action in ('prepare', 'submitted', 'hold', 'done'):
            order_id = self.create_order()
            self.manage(3, order_id, 'confirmed')
            self.assertTrue(self.read(order_id)['targetAvailable'])
            self.manage(3, order_id, 'prepare', revision=0, channel='manual', verified=True)
            if action in ('submitted', 'done'):
                self.manage(3, order_id, 'submitted', revision=1, receipt='SYNTHETIC_' + order_id.replace('-', '')[:12])
            if action == 'hold':
                self.manage(3, order_id, 'hold', revision=1, reason='unknown')
            if action == 'done':
                self.manage(3, order_id, 'done', revision=2)
            self.assert_rejected(order_id)

    def test_auto_payment_must_be_verified_and_claimed_target_expires_with_order(self):
        order_id = self.create_order()
        with self.store.connection() as db:
            db.execute("INSERT INTO payment_intents(order_id,out_trade_no,gateway_binding,amount_fen,state,created_at,expires_at,next_query_at,provider) VALUES (?,?,?,18000,'review',?,?,?,'zpay')",
                       (order_id, 'synthetic', 'synthetic', int(time.time()), int(time.time()) + 100, int(time.time())))
        self.assert_rejected(order_id)
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET state='paid' WHERE order_id=?", (order_id,))
        self.assertTrue(self.read(order_id)['handoffRequired'])
        with self.assertRaises(booking.Conflict):
            self.read(order_id, 'target_same')
        with self.store.connection() as db:
            db.execute('UPDATE orders SET created_at=? WHERE order_id=?', (int(time.time()) - booking.RETENTION_SECONDS, order_id))
        with self.assertRaises(booking.OrderNotFound):
            self.read(order_id, 'target_same')

    def test_only_owner_no_extra_fields_and_concurrent_choices_have_one_winner(self):
        order_id = self.create_order()
        for actor in (2, 3, 4):
            for action in ('read', 'target_same', 'target_contact'):
                with self.assertRaises(booking.OrderNotFound):
                    self.read(order_id, action, user_id=actor)
        for key in ('email', 'session', 'target', 'password'):
            with self.assertRaises(booking.PortalError) as error:
                self.read(order_id, 'target_same', **{key: 'synthetic'})
            self.assertEqual(error.exception.status, 400)
        def choose(action):
            try:
                return self.read(order_id, action)['accountTarget']
            except booking.Conflict:
                return 'conflict'
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            choices = list(pool.map(choose, ['target_same', 'target_contact']))
        self.assertEqual(choices.count('conflict'), 1)
        self.assertEqual(len(self.audit(order_id)), 1)
        self.assertEqual(self.read(order_id, 'target_' + self.read(order_id)['accountTarget'])['accountTarget'], self.read(order_id)['accountTarget'])


class AccountTargetHttpTests(HttpFixture, unittest.TestCase):
    call = test_portal.PortalHttpTests.call
    account = test_portal.PortalHttpTests.account

    def test_authenticated_endpoint_only_and_no_free_text(self):
        customer = self.account('buyer001')
        user_id = self.store.user(customer)['user_id']
        self.store.set_offer(offer(), 'fixture')
        value = payload(service='chatgpt-plus', expectedPrice=180, selection=selection(autoSubmit=True))
        order_id = self.store.create(value, user_id)[0]['orderId']
        self.store.mutate(order_id, 'paylink', 180, 'https://qr.alipay.com/synthetic_target')
        self.store.mutate(order_id, 'paid', 180)
        body = dict(orderId=order_id, action='target_same')
        self.assertEqual(self.call('status', body)[0], 401)
        for path in ('/api/order-status', '/api/progress'):
            self.assertNotEqual(self.request(path=path, value=dict(body, email=value['email']))[0], 200)
        self.assertEqual(self.call('status', dict(body, target='anything'), customer)[0], 400)
        self.assertEqual(self.call('status', body, customer)[0], 200)
        self.assertEqual(self.call('status', dict(body, action='target_contact'), customer)[:2], (409, {'error': 'invalid_transition'}))
        self.store.disable('buyer001')
        self.assertEqual(self.call('status', body, customer)[0], 401)
