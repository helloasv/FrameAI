"""Order progress uses synthetic fixtures and loopback HTTP only."""
import concurrent.futures
import contextlib
import io
import json
import os
import sqlite3
import time
import unittest
from unittest import mock
import uuid

import booking
from test_booking import StoreFixture, HttpFixture, payload

LINK = 'https://qr.alipay.com/synthetic_order'


class ProgressTests(StoreFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.value = payload()
        self.receipt, _ = self.store.create(self.value)
        self.order_id = self.receipt['orderId']

    def cli(self, *args):
        output = io.StringIO()
        old_umask = os.umask(0o077)
        try:
            with mock.patch.dict(os.environ, {'FRAMEAI_DB': str(self.path)}), mock.patch.object(booking, 'require_admin') as gate, contextlib.redirect_stdout(output):
                booking.main(list(args))
            gate.assert_called_once()
        finally:
            os.umask(old_umask)
        return json.loads(output.getvalue())

    def progress(self, action='read'):
        return self.store.progress({'orderId': self.order_id, 'email': self.value['email'], 'action': action})

    def test_cli_full_flow_receipt_and_support(self):
        self.assertEqual(self.progress(), {'orderId': self.order_id, 'service': 'install', 'price': 29,
            'stage': 'pending', 'paymentUrl': None, 'contact': None, 'supportRequested': False})
        for _ in range(2):
            self.assertTrue(self.progress('support')['supportRequested'])
        result = self.cli('contact', self.order_id, 'wechat', 'Support_123')
        self.assertFalse(result['supportRequested'])
        self.assertEqual(self.progress()['contact'], {'kind': 'wechat', 'value': 'Support_123'})
        for _ in range(2):
            self.assertEqual(self.cli('paylink', self.order_id, '29', LINK)['stage'], 'awaiting_payment')
        self.assertEqual(self.progress()['paymentUrl'], LINK)
        for _ in range(2):
            self.assertEqual(self.progress('reported')['stage'], 'reported')
            self.assertIsNone(self.progress()['paymentUrl'])
        for _ in range(2):
            self.assertEqual(self.cli('paid', self.order_id, '29')['stage'], 'paid')
        for action, stage in [('confirmed', 'processing'), ('done', 'done')]:
            for _ in range(2):
                result = self.cli('update', self.order_id, action)
                self.assertEqual((result['status'], result['stage']), (action, stage))
        self.assertEqual(self.store.create(self.value), (self.receipt, False))
        self.assertIn('supportRequested', self.cli('list')[0])
        self.assertIn('stage', self.cli('show', self.order_id))
        self.cli('contact', self.order_id, 'email', 'support@example.invalid')
        self.assertEqual(self.progress()['contact']['kind'], 'email')

    def test_rejects_payment_escalation_and_bad_amounts_links_contacts(self):
        for action in ('paid', 'confirmed', 'done'):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, action, 29)
        with self.assertRaises(booking.Conflict):
            self.progress('reported')
        for amount in (None, False, 0, 30, '29', 29.0):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, 'paylink', amount, LINK)
        for link in ('http://qr.alipay.com/abcdef', LINK + '?a=b', LINK + '#x', LINK + '/x',
                     'https://qr.alipay.com.evil/abcdef', 'https://user@qr.alipay.com/abcdef',
                     'https://qr.alipay.com/short', LINK + '\n', ' ' + LINK, LINK + 'x' * 161):
            with self.subTest(link=link), self.assertRaises(ValueError):
                self.store.mutate(self.order_id, 'paylink', 29, link)
        for kind, contact in [('wechat', 'https://bad.example'), ('wechat', 'free text'), ('wechat', 'ab'),
                              ('wechat', '微信客服'), ('email', LINK), ('email', 'bad\n@example.invalid'), ('other', 'abc123')]:
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, 'contact', value=(kind, contact))
        self.store.mutate(self.order_id, 'paylink', 29, LINK)
        with self.assertRaises(ValueError):
            self.store.mutate(self.order_id, 'paylink', 29, LINK + 'other')
        with self.assertRaises(ValueError):
            self.store.mutate(self.order_id, 'paid', 30)
        other, _ = self.store.create(payload())
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.mutate(other['orderId'], 'paylink', 29, LINK)
        self.assertEqual(self.store.show(other['orderId'])['stage'], 'pending')
        self.assertIsNone(self.store.show(other['orderId'])['payment_url'])
        self.progress('reported')
        with self.assertRaises(ValueError):
            self.store.mutate(self.order_id, 'cancelled')

    def test_quote_required_cancellation_and_expiry_cascade(self):
        inquiry, _ = self.store.create(payload(service='codex-credits', expectedPrice=None))
        with self.assertRaises(ValueError):
            self.store.mutate(inquiry['orderId'], 'paylink', 29, LINK)
        self.store.quote(inquiry['orderId'], 73)
        self.store.mutate(inquiry['orderId'], 'paylink', 73, LINK)
        with self.assertRaises(ValueError):
            self.store.mutate(inquiry['orderId'], 'cancelled')
        self.assertEqual(self.store.mutate(inquiry['orderId'], 'paid', 73)['stage'], 'paid')
        for _ in range(2):
            self.assertEqual(self.store.mutate(self.order_id, 'cancelled')['stage'], 'cancelled')
        now = int(time.time())
        with self.store.connection() as db:
            self.assertEqual(len(db.execute('PRAGMA table_info(orders)').fetchall()), 10)
            db.execute('UPDATE orders SET created_at=?', (now - booking.RETENTION_SECONDS,))
        for action in ('read', 'support', 'reported'):
            with self.assertRaises(booking.OrderNotFound):
                self.progress(action)
        with self.assertRaises(booking.OrderNotFound):
            self.store.show(self.order_id)
        self.assertEqual(self.store.orders(100), [])
        self.assertEqual(self.store.prune(now), 2)
        with self.store.connection() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM order_progress').fetchone()[0], 0)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_reopen_requires_manual_admin_original_link_and_matching_amount(self):
        for action in ('reopen', 'paid'):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, action, 29)
        self.cli('paylink', self.order_id, '29', LINK)
        with self.assertRaises(ValueError):
            self.cli('update', self.order_id, 'cancelled')
        self.progress('reported')
        for amount in (None, False, 0, 30, '29'):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, 'reopen', amount)
        # Retrying link issuance cannot remove a report or solicit a second payment.
        for _ in range(2):
            self.assertEqual(self.cli('paylink', self.order_id, '29', LINK)['stage'], 'reported')
            self.assertIsNone(self.progress()['paymentUrl'])
        for _ in range(2):
            self.assertEqual(self.cli('reopen', self.order_id, '29')['stage'], 'awaiting_payment')
            self.assertEqual(self.progress()['paymentUrl'], LINK)
        self.progress('reported')
        self.cli('paid', self.order_id, '29')
        for action in ('reopen', 'cancelled'):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, action, 29)
        self.assertEqual(self.cli('paylink', self.order_id, '29', LINK)['stage'], 'paid')
        self.assertIsNone(self.progress()['paymentUrl'])
        for _ in range(2):
            self.assertTrue(self.progress('support')['supportRequested'])
            self.assertEqual(self.progress()['stage'], 'paid')
        with self.assertRaises(booking.Conflict):
            self.progress('reported')

    def test_concurrent_payment_links_cannot_be_shared(self):
        other, _ = self.store.create(payload())
        def assign(order_id):
            try:
                self.store.mutate(order_id, 'paylink', 29, LINK)
                return True
            except sqlite3.IntegrityError:
                return False
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(assign, [self.order_id, other['orderId']])), [False, True])

    def test_queue_priorities_filters_limit_and_single_join(self):
        ids = []
        for _ in range(7):
            receipt, _ = self.store.create(payload())
            ids.append(receipt['orderId'])
        self.store.mutate(ids[0], 'paylink', 29, LINK)
        self.store.progress({'orderId': ids[0], 'email': self.value['email'], 'action': 'reported'})
        self.store.mutate(ids[1], 'paylink', 29, LINK + 'paid')
        self.store.mutate(ids[1], 'paid', 29)
        self.store.mutate(ids[2], 'cancelled')
        self.store.mutate(ids[3], 'cancelled')
        self.store.progress({'orderId': ids[3], 'email': self.value['email'], 'action': 'support'})
        with self.store.connection() as db:
            db.execute("UPDATE order_progress SET stage='legacy_done' WHERE order_id=?", (ids[4],))
            db.execute('UPDATE orders SET created_at=? WHERE order_id=?',
                (int(time.time()) - booking.RETENTION_SECONDS, ids[5]))
        queue = self.cli('queue', '--limit', '100')
        self.assertEqual([row['order_id'] for row in queue[:3]], [ids[3], ids[0], ids[1]])
        self.assertFalse(set([ids[2], ids[4], ids[5]]) & {row['order_id'] for row in queue})
        self.assertEqual(len(self.cli('queue', '--limit', '2')), 2)
        statements = []
        original = self.store.connection
        @contextlib.contextmanager
        def traced():
            with original() as db:
                db.set_trace_callback(statements.append)
                yield db
        for queue_mode in (True, False):
            statements.clear()
            with mock.patch.object(self.store, 'connection', traced):
                self.store.orders(100, queue=queue_mode)
            self.assertEqual(len([sql for sql in statements if sql.startswith('SELECT')]), 1)

    def test_new_admin_commands_gate_before_opening_database(self):
        for args in [('paylink', self.order_id, '29', LINK), ('paid', self.order_id, '29'),
                     ('contact', self.order_id, 'wechat', 'Support_123'), ('reopen', self.order_id, '29'), ('queue',)]:
            with mock.patch.object(booking, 'require_admin', side_effect=PermissionError), mock.patch.object(booking, 'Store') as store:
                with self.assertRaises(PermissionError):
                    booking.main(args)
                store.assert_not_called()

    def test_v2_failed_migration_rolls_back_and_concurrent_retry_is_safe(self):
        with self.store.connection() as db:
            for table in ('fulfillments', 'regional_prices', 'membership_offers', 'payment_intents', 'portal_consultations', 'portal_order_owners', 'portal_sessions', 'portal_invites', 'portal_users', 'portal_contact', 'portal_audit'):
                db.execute('DROP TABLE ' + table)
            db.execute('DROP TABLE order_progress')
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute('PRAGMA user_version=2')
            db.execute('CREATE TABLE order_progress (sentinel TEXT)')
            before = [tuple(row) for row in db.execute('SELECT * FROM orders')]
        with self.assertRaises(sqlite3.OperationalError):
            booking.Store(self.path)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 2)
            self.assertEqual(db.execute('SELECT * FROM orders').fetchall(), before)
            self.assertEqual([row[1] for row in db.execute('PRAGMA table_info(order_progress)')], ['sentinel'])
            db.execute('DROP TABLE order_progress')
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: booking.Store(self.path), range(8)))
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], booking.SCHEMA_VERSION)
            self.assertEqual(db.execute('SELECT count(*) FROM order_progress').fetchone()[0], 1)
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')

    def test_v2_migration_preserves_every_order_column_catalog_and_legacy_stages(self):
        with self.store.connection() as db:
            for table in ('fulfillments', 'regional_prices', 'membership_offers', 'payment_intents', 'portal_consultations', 'portal_order_owners', 'portal_sessions', 'portal_invites', 'portal_users', 'portal_contact', 'portal_audit'):
                db.execute('DROP TABLE ' + table)
            db.execute('DROP TABLE order_progress')
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute('PRAGMA user_version=2')
            db.execute("UPDATE orders SET status='confirmed',price=73,receipt_price=29")
            db.execute("UPDATE catalog SET price=89 WHERE service='install'")
            before = [tuple(row) for row in db.execute('SELECT * FROM orders')]
            catalog = [tuple(row) for row in db.execute('SELECT * FROM catalog')]
        self.store = booking.Store(self.path)
        with self.store.connection() as db:
            self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM orders')], before)
            self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM catalog')], catalog)
        self.assertEqual(self.progress()['stage'], 'legacy_confirmed')
        self.assertTrue(self.progress('support')['supportRequested'])
        for action in ('paylink', 'confirmed', 'done', 'cancelled', 'reopen'):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, action, 73, LINK)
        for amount in (None, False, 0, 29, 74):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, 'paid', amount)
        for _ in range(2):
            self.assertEqual(self.cli('paid', self.order_id, '73')['stage'], 'paid')
        self.assertIsNone(self.progress()['paymentUrl'])
        self.assertIsNone(self.store.show(self.order_id)['payment_url'])
        self.store.mutate(self.order_id, 'confirmed')
        with self.store.connection() as db:
            for table in ('fulfillments', 'regional_prices', 'membership_offers', 'payment_intents', 'portal_consultations', 'portal_order_owners', 'portal_sessions', 'portal_invites', 'portal_users', 'portal_contact', 'portal_audit'):
                db.execute('DROP TABLE ' + table)
            db.execute('DROP TABLE order_progress')
            db.execute("UPDATE orders SET status='done'")
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute('PRAGMA user_version=2')
        self.store = booking.Store(self.path)
        self.assertEqual(self.progress()['stage'], 'legacy_done')
        for action in ('paylink', 'paid', 'confirmed', 'done', 'cancelled'):
            with self.assertRaises(ValueError):
                self.store.mutate(self.order_id, action, 73, LINK)


class ProgressHttpTests(HttpFixture, unittest.TestCase):
    # Reuse loopback setup/request helpers, not the inherited booking tests.
    def test_progress_http_contract_and_identity_boundaries(self):
        value = payload()
        _, receipt = self.request(value=value)
        body = {'orderId': receipt['orderId'], 'email': value['email'], 'action': 'read'}
        def request(value=body, **kwargs):
            return self.request(path='/api/order-status', value=value, **kwargs)
        status, result = request()
        self.assertEqual(status, 200)
        self.assertEqual(set(result), {'orderId', 'service', 'price', 'stage', 'paymentUrl', 'contact', 'supportRequested'})
        for changes in ({'orderId': str(uuid.uuid4())}, {'orderId': str(uuid.uuid1())}, {'orderId': 'bad'},
                        {'email': 'other@example.invalid'}, {'email': 'bad'}, {'email': None}):
            self.assertEqual(request(dict(body, **changes)), (404, {'error': 'not_found'}))
        for changes in ({'action': 'paid'}, {'action': []}, {'extra': True}):
            self.assertEqual(request(dict(body, **changes))[0], 400)
        self.assertEqual(request(dict(body, action='reported'))[0], 409)
        self.assertTrue(request(dict(body, action='support'))[1]['supportRequested'])
        self.assertEqual(request(headers={'Origin': 'https://other.example'})[0], 403)
        self.assertEqual(request(headers={'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(request(raw=b'x' * 1025)[0], 413)
        self.assertEqual(request(raw=b'{"orderId":"a","orderId":"b"}')[0], 400)
        for path in ('/api/order-status', '/api/order-status?email=synthetic@example.invalid', '/api/orders', '/api/bookings'):
            self.assertEqual(self.request('GET', path)[0], 404)
        with mock.patch.object(self.store, 'progress', side_effect=sqlite3.OperationalError('private')):
            self.assertEqual(request(), (503, {'error': 'temporarily_unavailable'}))
        with self.store.connection() as db:
            db.execute('UPDATE orders SET created_at=?', (int(time.time()) - booking.RETENTION_SECONDS,))
        self.assertEqual(request(), (404, {'error': 'not_found'}))


if __name__ == '__main__':
    unittest.main()
