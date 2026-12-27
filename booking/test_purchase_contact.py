"""First checkout contact binding, using synthetic accounts and loopback only."""
import concurrent.futures
import threading
import unittest
import uuid
from unittest import mock

import booking
from test_booking import HttpFixture, payload
from test_payments import FakeGateway
import test_portal


class PurchaseContactTests(HttpFixture, unittest.TestCase):
    call = test_portal.PortalHttpTests.call
    account = test_portal.PortalHttpTests.account

    def missing_contact_admin(self):
        token = self.account('owner001', 'admin')
        with self.store.connection() as db:
            db.execute("UPDATE portal_users SET email='' WHERE username='owner001'")
        return token

    def purchase(self, **changes):
        return dict(requestId=str(uuid.uuid4()), service='install', expectedPrice=29,
                    consent=True, **changes)

    def saved_email(self, username='owner001'):
        with self.store.connection() as db:
            return db.execute('SELECT email FROM portal_users WHERE username=?', (username,)).fetchone()[0]

    def test_missing_admin_email_binds_and_status_works_with_safe_retry(self):
        token = self.missing_contact_admin()
        value = self.purchase(contactEmail='owner@example.invalid')
        status, receipt, _ = self.call('purchase', value, token)
        self.assertEqual(status, 201)
        self.assertEqual(self.saved_email(), value['contactEmail'])
        self.assertEqual(self.call('session', token=token)[1]['user']['email'], value['contactEmail'])
        self.assertEqual(self.call('purchase', value, token)[:2], (200, receipt))
        read = dict(orderId=receipt['orderId'], action='read')
        self.assertEqual(self.call('status', read, token)[0], 200)
        self.assertEqual(len(self.call('orders', token=token)[1]['items']), 1)
        self.assertEqual(self.store.show(receipt['orderId'])['email'], value['contactEmail'])
        # Later normal checkouts omit the optional first-contact field.
        self.assertEqual(self.call('purchase', self.purchase(), token)[0], 201)

    def test_missing_invalid_and_unconsented_contact_do_not_persist(self):
        token = self.missing_contact_admin()
        self.assertEqual(self.call('purchase', self.purchase(), token)[:2],
                         (400, {'error': 'contact_required'}))
        for email in ('', 'bad', None, False, [], 'a\n@example.invalid'):
            with self.subTest(email=email):
                self.assertEqual(self.call('purchase', self.purchase(contactEmail=email), token)[:2],
                                 (400, {'error': 'invalid_contact'}))
        value = self.purchase(contactEmail='owner@example.invalid')
        self.assertEqual(self.call('purchase', dict(value, consent=False), token)[0], 400)
        self.assertEqual(self.saved_email(), '')
        self.assertEqual(self.call('orders', token=token)[1], {'items': []})

    def test_price_and_late_failure_roll_back_contact_and_order(self):
        token = self.missing_contact_admin()
        value = self.purchase(contactEmail='owner@example.invalid')
        self.assertEqual(self.call('purchase', dict(value, expectedPrice=30), token)[:2],
                         (409, {'error': 'price_changed'}))
        self.assertEqual(self.saved_email(), '')
        with mock.patch.object(self.store, '_snapshot_profit', side_effect=booking.PortalError(503, 'temporarily_unavailable')):
            self.assertEqual(self.call('purchase', value, token)[:2],
                             (503, {'error': 'temporarily_unavailable'}))
        self.assertEqual(self.saved_email(), '')
        self.assertEqual(self.call('orders', token=token)[1], {'items': []})
        self.assertEqual(self.call('purchase', value, token)[0], 201)

    def test_existing_contact_and_wrong_buyer_cannot_overwrite_or_replay(self):
        owner = self.missing_contact_admin()
        other = self.account('customer2')
        value = self.purchase(contactEmail='owner@example.invalid')
        receipt = self.call('purchase', value, owner)[1]
        changed = dict(value, contactEmail='changed@example.invalid')
        self.assertEqual(self.call('purchase', changed, owner)[:2], (409, {'error': 'contact_changed'}))
        self.assertEqual(self.call('purchase', value, other)[:2], (409, {'error': 'contact_changed'}))
        self.assertEqual(self.saved_email('customer2'), test_portal.EMAIL)
        # A second blank account cannot bind by replaying somebody else's request.
        with self.store.connection() as db:
            db.execute("UPDATE portal_users SET email='' WHERE username='customer2'")
        self.assertEqual(self.call('purchase', value, other)[:2], (409, {'error': 'request_conflict'}))
        self.assertEqual(self.saved_email('customer2'), '')
        self.assertEqual(self.call('status', dict(orderId=receipt['orderId'], action='read'), other)[0], 404)
        self.assertEqual(self.saved_email(), value['contactEmail'])

    def test_concurrent_first_bindings_have_one_winner(self):
        token = self.missing_contact_admin()
        owner = self.store.user(token)['user_id']
        barrier = threading.Barrier(2)

        def create(email):
            value = payload(email=email, expectedPrice=29)
            barrier.wait(timeout=5)
            try:
                self.store.create(value, owner, contact_email=email)
                return 201, email
            except booking.PortalError as error:
                return error.status, error.code

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(create, ('first@example.invalid', 'second@example.invalid')))
        self.assertEqual(sorted(result[0] for result in results), [201, 409])
        self.assertIn((409, 'contact_changed'), results)
        winner = next(result[1] for result in results if result[0] == 201)
        self.assertEqual(self.saved_email(), winner)
        self.assertEqual(len(self.store.portal_orders(owner)), 1)

    def test_zpay_missing_ip_rolls_back_then_creates_once_with_saved_contact(self):
        class ZpayMock(FakeGateway):
            mode = 'zpay'

            def precreate(self, number, amount, subject, client_ip):
                self.created.append((number, amount, subject, client_ip))
                return 'https://zpayz.cn/pay/synthetic123'

        token = self.missing_contact_admin()
        gateway = ZpayMock()
        self.store.gateway = gateway
        self.store.checkout_mode = gateway.mode
        self.store.gateway_binding = 'synthetic-binding'
        value = self.purchase(contactEmail='owner@example.invalid')
        self.assertEqual(self.call('purchase', value, token)[:2],
                         (503, {'error': 'temporarily_unavailable'}))
        self.assertEqual(self.saved_email(), '')
        headers = {'X-FrameAI-Client-IP': '192.0.2.1'}
        status, receipt, _ = self.call('purchase', value, token, headers=headers)
        self.assertEqual(status, 201)
        self.assertEqual(self.call('purchase', value, token, headers=headers)[:2], (200, receipt))
        self.assertEqual(len(gateway.created), 1)
        read = self.call('status', dict(orderId=receipt['orderId'], action='read'), token)
        self.assertEqual(read[0], 200)
        self.assertEqual(read[1]['paymentMode'], 'alipay')
        self.assertEqual(read[1]['paymentState'], 'waiting')


if __name__ == '__main__':
    unittest.main()
