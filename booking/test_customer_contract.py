"""Customer response and fee-free selection contracts; isolated loopback only."""
import copy
import http.client
import json
from types import SimpleNamespace
import unittest
from unittest.mock import Mock
import uuid

import booking
from test_booking import HttpFixture, StoreFixture, payload
from test_offers import offer, selection
import test_portal
from zpay_gateway import ZpayInsufficientBalance


class InclusivePriceTests(StoreFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        with self.store.connection() as db:
            db.execute("INSERT INTO portal_users VALUES (1,'buyer001','synthetic@example.invalid','customer','unused','unused',0)")
        self.store.set_offer(offer(), 'fixture')

    def purchase(self, *, legacy=False):
        choice = selection(autoSubmit=True)
        if not legacy:
            del choice['fee']
        return payload(service='chatgpt-plus', expectedPrice=180, selection=choice)

    def test_authoritative_fee_snapshot_total_and_cross_version_replay(self):
        for legacy in (False, True):
            value = self.purchase(legacy=legacy)
            original = copy.deepcopy(value)
            receipt, created = self.store.create(value, 1)
            self.assertTrue(created)
            self.assertEqual(value, original)
            self.assertEqual(receipt['price'], 180)
            with self.store.connection() as db:
                self.assertEqual(db.execute('SELECT fee FROM fulfillments WHERE order_id=?', (receipt['orderId'],)).fetchone()[0], 6)
            alternate = copy.deepcopy(value)
            if legacy:
                del alternate['selection']['fee']
            else:
                alternate['selection']['fee'] = 6
            self.assertEqual(self.store.create(alternate, 1), (receipt, False))
            bad = copy.deepcopy(alternate)
            bad['selection']['fee'] = 7
            with self.assertRaises(booking.Conflict):
                self.store.create(bad, 1)

    def test_old_retry_uses_original_snapshot_after_offer_changes(self):
        value = self.purchase()
        receipt = self.store.create(value, 1)[0]
        self.store.set_offer(dict(offer(), fee=8, minutes=45), 'fixture')
        self.assertEqual(self.store.create(value, 1), (receipt, False))
        legacy_retry = copy.deepcopy(value)
        legacy_retry['selection']['fee'] = 6
        self.assertEqual(self.store.create(legacy_retry, 1), (receipt, False))
        for changed in (dict(value, requestId=str(uuid.uuid4())),
                        dict(value, expectedPrice=179)):
            with self.assertRaises(booking.Conflict):
                self.store.create(changed, 1)
        fresh = self.purchase()
        fresh['selection']['minutes'] = 45
        self.assertEqual(self.store.create(fresh, 1)[0]['price'], 180)
        with self.store.connection() as db:
            self.assertEqual(db.execute('SELECT fee FROM fulfillments ORDER BY rowid DESC LIMIT 1').fetchone()[0], 8)
        fresh['requestId'] = str(uuid.uuid4())
        fresh['selection']['fee'] = 6
        with self.assertRaises(booking.PriceChanged):
            self.store.create(fresh, 1)


class CustomerHttpContractTests(HttpFixture, unittest.TestCase):
    call = test_portal.PortalHttpTests.call
    account = test_portal.PortalHttpTests.account

    def setUp(self):
        super().setUp()
        self.gateway = SimpleNamespace(mode='zpay', gateway='https://synthetic.example.invalid',
                                       app_id='synthetic', seller_id='synthetic', hosted=False,
                                       precreate=Mock(return_value='https://qr.alipay.com/synthetic_contract'),
                                       query_not_found=Mock(return_value=True))
        self.store = booking.Store(self.path, self.gateway)
        self.server.store = self.store
        self.store.set_offer(offer(), 'fixture')

    def assert_private_absent(self, result):
        rendered = json.dumps(result)
        for term in ('"fee"', '"zpay"', 'merchantOrder', 'gateway_binding'):
            self.assertNotIn(term, rendered)

    def catalog(self, token=None, **headers):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=10)
        if token:
            headers['Cookie'] = booking.COOKIE_NAME + '=' + token
        try:
            connection.request('GET', '/api/catalog', headers=headers)
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader('Cache-Control'), 'no-store')
            return json.loads(response.read())
        finally:
            connection.close()

    def test_catalog_fee_requires_admin_session_and_explicit_header(self):
        customer = self.account('buyer001')
        staff = self.account('staff001', 'staff')
        admin = self.account('admin001', 'admin')
        for token, explicit in ((None, True), (customer, True), (staff, True), (admin, False),
                                ('x' * 43, True)):
            headers = {'X-FrameAI-Offers': '1'}
            if explicit:
                headers['X-FrameAI-Admin'] = '1'
            self.assert_private_absent(self.catalog(token, **headers))
        privileged = self.catalog(admin, **{'X-FrameAI-Offers': '1', 'X-FrameAI-Admin': '1'})
        self.assertEqual(next(item for item in privileged['items'] if item['id'] == 'chatgpt-plus')['offer']['fee'], 6)
        self.assertEqual(next(item for item in self.store.catalog(True)['items'] if item['id'] == 'chatgpt-plus')['offer']['fee'], 6)
        self.store.disable('admin001')
        self.assert_private_absent(self.catalog(admin, **{'X-FrameAI-Offers': '1', 'X-FrameAI-Admin': '1'}))

    def test_customer_auth_modes_and_staff_buyer_views_are_filtered(self):
        customer = self.account('buyer001')
        staff = self.account('staff001', 'staff')
        for token, mode in ((None, 'alipay'), (customer, 'alipay'), (staff, 'zpay')):
            self.assertEqual(self.call('session', token=token)[1]['checkoutMode'], mode)
        self.assertEqual(self.call('register', test_portal.registration('buyer002'))[1]['checkoutMode'], 'alipay')
        login = self.call('login', {'username': 'buyer002', 'password': test_portal.PASSWORD})
        self.assertEqual(login[1]['checkoutMode'], 'alipay')
        self.assertEqual(self.call('logout', token=customer)[1]['checkoutMode'], 'alipay')
        # Staff shopping on their own account uses the same customer response contract.
        choice = selection()
        del choice['fee']
        value = dict(requestId=str(uuid.uuid4()), service='chatgpt-plus', expectedPrice=180,
                     consent=True, selection=choice)
        status, receipt, _ = self.call('purchase', value, staff, headers={'X-FrameAI-Client-IP': '192.0.2.10'})
        self.assertEqual(status, 201)
        self.assertEqual(receipt['price'], 180)
        self.assertEqual(self.call('purchase', value, staff)[1], receipt)
        order_id = receipt['orderId']
        read = dict(orderId=order_id, action='read')
        before = self.call('status', read, staff)[1]
        self.assert_private_absent(before)
        self.assertEqual(before['paymentMode'], 'alipay')
        self.assertEqual(before['paymentUrl'], 'https://qr.alipay.com/synthetic_contract')
        with self.store.connection() as db:
            number = db.execute('SELECT out_trade_no FROM payment_intents WHERE order_id=?', (order_id,)).fetchone()[0]
        self.store.accept_payment(dict(out_trade_no=number, amount_fen=18000, trade_no='synthetic_contract_trade'))
        result = self.call('status', read, staff)[1]
        self.assert_private_absent(result)
        code = result['fulfillment']['cdk']
        self.assertEqual(self.call('claim', dict(orderId=order_id, cdk=code), staff)[:2], (200, {'ok': True}))
        self.assertEqual(self.call('claim', dict(orderId=order_id, cdk=code), staff)[:2], (200, {'ok': True}))
        self.assert_private_absent(self.call('orders', token=staff)[1])
        queue = self.call('queue', token=staff)[1]['items'][0]
        self.assertEqual(queue['fulfillment']['fee'], 6)
        self.assertEqual(queue['paymentMode'], 'zpay')

    def test_retry_and_anonymous_status_keep_original_urls_and_no_private_fields(self):
        customer = self.account('buyer001')
        self.gateway.precreate.side_effect = ZpayInsufficientBalance()
        value = dict(requestId=str(uuid.uuid4()), service='install', expectedPrice=29, consent=True)
        receipt = self.call('purchase', value, customer, headers={'X-FrameAI-Client-IP': '192.0.2.10'})[1]
        order_id = receipt['orderId']
        status = self.call('status', dict(orderId=order_id, action='read'), customer)[1]
        self.assertEqual(status['paymentMode'], 'alipay')
        self.assertEqual(status['paymentIssue'], 'unavailable')
        self.assert_private_absent(status)
        self.gateway.precreate.side_effect = None
        self.assertEqual(self.call('payment-code', dict(orderId=order_id), customer,
                                   headers={'X-FrameAI-Client-IP': '192.0.2.10'})[:2], (200, {'ok': True}))
        self.assert_private_absent(self.call('status', dict(orderId=order_id, action='read'), customer)[1])
        legacy = self.store.create(payload())[0]['orderId']
        status, body = self.request(path='/api/order-status', value=dict(orderId=legacy, email='synthetic@example.com', action='read'))
        self.assertEqual(status, 200)
        self.assert_private_absent(body)
