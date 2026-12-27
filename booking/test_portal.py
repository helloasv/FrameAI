"""Portal security and role workflows; isolated SQLite and loopback HTTP only."""
import concurrent.futures
import contextlib
import http.client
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

PASSWORD = 'synthetic-password-123'
EMAIL = 'synthetic@example.invalid'


def registration(username='customer1', **extra):
    return dict(username=username, password=PASSWORD, email=EMAIL, **extra)


class PortalHttpTests(HttpFixture, unittest.TestCase):
    def call(self, route, value=None, token=None, headers=None, raw=None, method='POST'):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=10)
        request_headers = {'Origin': booking.ORIGIN, 'Content-Type': 'application/json'}
        if token:
            request_headers['Cookie'] = booking.COOKIE_NAME + '=' + token
        request_headers.update(headers or {})
        try:
            connection.request(method, '/api/portal/' + route,
                               body=raw if raw is not None else json.dumps(value if value is not None else {}).encode(),
                               headers=request_headers)
            response = connection.getresponse()
            body, result_headers = json.loads(response.read()), dict(response.getheaders())
            self.assertEqual(result_headers.get('Cache-Control'), 'no-store')
            return response.status, body, result_headers
        finally:
            connection.close()

    def account(self, username, role='customer'):
        extra = {} if role == 'customer' else {'invite': self.store.invite(role)['invite']}
        status, body, headers = self.call('register', registration(username, **extra))
        self.assertEqual(status, 200)
        self.assertEqual(body['user']['role'], role)
        return headers['Set-Cookie'].split(';')[0].split('=', 1)[1]

    def test_session_cookie_login_logout_expiry_and_disabled(self):
        self.assertEqual(self.call('session')[1], {'user': None, 'contact': {'wechat': '', 'email': ''}, 'consultation': None, 'checkoutMode': 'manual'})
        token = self.account('customer1')
        _, _, headers = self.call('login', {'username': 'CUSTOMER1', 'password': PASSWORD}, token)
        cookie = headers['Set-Cookie']
        for flag in ('__Host-', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=43200'):
            self.assertIn(flag, cookie)
        new_token = cookie.split(';')[0].split('=', 1)[1]
        self.assertIsNone(self.call('session', token=token)[1]['user'])
        self.assertEqual(self.call('session', token=new_token)[1]['user']['username'], 'customer1')
        self.assertEqual(self.call('logout', token=new_token)[2]['Set-Cookie'].split('Max-Age=')[1].split(';')[0], '0')
        self.assertEqual(self.call('orders', token=new_token)[:2], (401, {'error': 'authentication_required'}))
        token = self.store.login({'username': 'customer1', 'password': PASSWORD})
        with self.store.connection() as db:
            db.execute('UPDATE portal_sessions SET expires_at=?', (int(time.time()),))
        self.assertIsNone(self.call('session', token=token)[1]['user'])
        token = self.store.login({'username': 'customer1', 'password': PASSWORD})
        self.store.disable('CUSTOMER1')
        self.assertEqual(self.call('orders', token=token)[0], 401)
        self.assertEqual(self.call('login', {'username': 'customer1', 'password': PASSWORD})[:2], (401, {'error': 'invalid_login'}))
        self.assertEqual(self.call('login', {'username': 'missing1', 'password': PASSWORD})[:2], (401, {'error': 'invalid_login'}))

    def test_validation_transport_and_duplicate_cookie(self):
        for value in (registration('abc'), registration('bad name'), registration('x' * 33),
                      dict(registration(), password='short'), dict(registration(), password='x' * 97),
                      dict(registration(), email='bad'), dict(registration(), role='admin')):
            self.assertEqual(self.call('register', value)[0], 400)
        token = self.account('customer1')
        self.assertEqual(self.call('register', registration('CUSTOMER1'))[:2], (409, {'error': 'username_taken'}))
        self.assertEqual(self.call('session', headers={'Origin': 'null'})[0], 403)
        self.assertEqual(self.call('session', headers={'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(self.call('session', raw=b' ' * 1025)[0], 413)
        for raw in (b'{', b'{"x":1,"x":2}', b'NaN', b'[]', b'\xff'):
            self.assertEqual(self.call('session', raw=raw)[0], 400)
        self.assertEqual(self.call('session', method='GET')[0], 404)
        duplicate = booking.COOKIE_NAME + '=' + token + '; ' + booking.COOKIE_NAME + '=' + token
        self.assertEqual(self.call('orders', headers={'Cookie': duplicate})[0], 401)
        self.assertEqual(self.call('session', {'extra': True})[0], 400)

    def test_order_ownership_legacy_isolation_replay_and_contact_fallback(self):
        legacy, _ = self.store.create(payload(email=EMAIL))
        customer, other = self.account('customer1'), self.account('customer2')
        self.assertEqual(self.call('orders', token=customer)[1], {'items': []})
        purchase = {'requestId': str(uuid.uuid4()), 'service': 'install', 'expectedPrice': 29, 'consent': True}
        status, receipt, _ = self.call('purchase', purchase, customer)
        self.assertEqual(status, 201)
        self.assertEqual(self.call('purchase', purchase, customer)[:2], (200, receipt))
        self.assertEqual(self.call('purchase', purchase, other)[:2], (409, {'error': 'request_conflict'}))
        self.assertEqual(self.request(value=dict(purchase, email=EMAIL))[0], 409)
        body = {'orderId': receipt['orderId'], 'action': 'read'}
        self.assertEqual(self.call('status', body, other)[0], 404)
        self.assertEqual(self.request(path='/api/order-status', value=dict(body, email=EMAIL))[0], 404)
        self.assertEqual(self.call('status', dict(body, orderId=legacy['orderId']), customer)[0], 404)
        self.assertEqual(self.request(path='/api/order-status', value={'orderId': legacy['orderId'], 'action': 'read', 'email': EMAIL})[0], 200)
        self.store.set_contact('Support_123', 'help@example.invalid', 'admin')
        self.assertEqual(self.call('status', body, customer)[1]['contact'], {'kind': 'wechat', 'value': 'Support_123'})
        self.store.mutate(receipt['orderId'], 'contact', value=('email', 'single@example.invalid'))
        self.assertEqual(self.call('status', body, customer)[1]['contact']['value'], 'single@example.invalid')
        items = self.call('orders', token=customer)[1]['items']
        self.assertEqual(len(items), 1)
        self.assertEqual(set(items[0]), {'orderId', 'service', 'price', 'stage', 'createdAt', 'supportRequested'})
        self.assertIs(type(items[0]['createdAt']), int)
        self.assertEqual(self.call('purchase', dict(purchase, requestId=str(uuid.uuid4()), expectedPrice=30), customer)[:2], (409, {'error': 'price_changed'}))

    def test_roles_management_payment_workflow_and_safe_audit(self):
        customer = self.account('customer1')
        staff = self.account('staff001', 'staff')
        admin = self.account('admin001', 'admin')
        for route in ('queue', 'manage', 'price', 'contact', 'invite', 'resolve'):
            self.assertEqual(self.call(route, token=customer)[0], 403)
        for route in ('price', 'contact', 'invite'):
            self.assertEqual(self.call(route, token=staff)[0], 403)
        self.assertEqual(self.call('contact', {'wechat': 'Support_123', 'email': EMAIL}, admin)[0], 200)
        self.assertEqual(self.call('price', {'service': 'codex-credits', 'price': None}, admin)[0], 200)
        purchase = {'requestId': str(uuid.uuid4()), 'service': 'codex-credits', 'expectedPrice': None, 'consent': True}
        receipt = self.call('purchase', purchase, customer)[1]
        order_id = receipt['orderId']
        status = {'orderId': order_id, 'action': 'support'}
        self.assertTrue(self.call('status', status, customer)[1]['supportRequested'])
        self.assertEqual(self.call('manage', {'orderId': order_id, 'action': 'resolve'}, staff)[0], 200)
        queue = self.call('queue', token=staff)[1]
        self.assertEqual(queue['items'][0]['email'], EMAIL)
        self.assertFalse(queue['items'][0]['supportRequested'])
        self.assertEqual(self.call('manage', {'orderId': order_id, 'action': 'done'}, staff)[:2], (409, {'error': 'invalid_transition'}))
        link = 'https://qr.alipay.com/synthetic_portal'
        operations = [('quote', {'amount': 73}), ('paylink', {'amount': 73, 'value': link})]
        for action, extra in operations:
            self.assertEqual(self.call('manage', dict(orderId=order_id, action=action, **extra), staff)[:2], (200, {'ok': True}))
        self.assertEqual(self.call('status', {'orderId': order_id, 'action': 'read'}, customer)[1]['paymentUrl'], link)
        self.assertEqual(self.call('status', {'orderId': order_id, 'action': 'reported'}, customer)[1]['stage'], 'reported')
        for action, extra in [('reopen', {'amount': 73}), ('paid', {'amount': 73}), ('confirmed', {}), ('done', {})]:
            self.assertEqual(self.call('manage', dict(orderId=order_id, action=action, **extra), staff)[0], 200)
        self.assertEqual(self.call('purchase', purchase, customer)[:2], (200, receipt))
        self.assertEqual(self.call('queue', token=staff)[1]['items'][0]['stage'], 'done')
        self.assertEqual(self.call('contact', {'wechat': '', 'email': ''}, admin)[0], 200)
        invite = self.call('invite', token=admin)[1]['invite']
        self.assertEqual(self.call('register', registration('staff002', invite=invite))[1]['user']['role'], 'staff')
        with self.store.connection() as db:
            audits = [dict(row) for row in db.execute('SELECT * FROM portal_audit')]
        rendered = json.dumps(audits)
        for secret in (EMAIL, PASSWORD, link, invite, 'Support_123'):
            self.assertNotIn(secret, rendered)
        self.assertIn('staff001', rendered)
        self.assertIn('paid', rendered)

    def test_consultation_separate_idempotent_replace_resolve_and_retention(self):
        customer = self.account('customer1')
        staff = self.account('staff001', 'staff')
        self.assertEqual(self.call('consult', {'service': 'install'})[0], 401)
        self.assertEqual(self.call('consult', {'service': 'missing'}, customer)[0], 400)
        self.assertEqual(self.call('consult', {'service': 'install', 'text': 'no'}, customer)[0], 400)
        self.assertEqual(self.call('consult', {'service': 'install'}, customer)[:2], (200, {'ok': True}))
        first = self.call('queue', token=staff)[1]['consultations'][0]
        self.assertIsInstance(first['id'], str)
        self.assertEqual(set(first), {'id', 'email', 'service', 'createdAt'})
        self.call('consult', {'service': 'install'}, customer)
        self.assertEqual(self.call('queue', token=staff)[1]['consultations'], [first])
        self.call('consult', {'service': 'setup'}, customer)
        changed = self.call('queue', token=staff)[1]['consultations'][0]
        self.assertEqual(changed, dict(first, service='setup'))
        self.assertEqual(self.call('session', token=customer)[1]['consultation'], {'service': 'setup', 'createdAt': first['createdAt']})
        self.assertEqual(self.call('orders', token=customer)[1]['items'], [])
        self.assertEqual(self.store.orders(100), [])
        self.assertEqual(self.call('resolve', {'id': first['id']}, customer)[0], 403)
        self.assertEqual(self.call('resolve', {'id': first['id']}, staff)[:2], (200, {'ok': True}))
        self.assertIsNone(self.call('session', token=customer)[1]['consultation'])
        self.assertEqual(self.call('queue', token=staff)[1]['consultations'], [])
        self.call('consult', {'service': 'install'}, customer)
        with self.store.connection() as db:
            db.execute('UPDATE portal_consultations SET created_at=?', (int(time.time()) - booking.RETENTION_SECONDS,))
        self.assertEqual(self.store.consultations(), [])
        self.store.prune()
        with self.store.connection() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM portal_consultations').fetchone()[0], 0)

    def test_auth_rate_limit_and_session_cap(self):
        for _ in range(10):
            self.assertEqual(self.call('login', {'username': 'missing1', 'password': PASSWORD})[0], 401)
        self.assertEqual(self.call('login', {'username': 'missing1', 'password': PASSWORD})[:2], (429, {'error': 'rate_limited'}))
        token = self.account('customer1')
        for _ in range(12):
            token = self.store.login({'username': 'customer1', 'password': PASSWORD})
        with self.store.connection() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM portal_sessions').fetchone()[0], 10)
        for _ in range(121):
            result = self.call('session', token=token)
            if result[0] == 429:
                break
        self.assertEqual(result[:2], (429, {'error': 'rate_limited'}))


class PortalStoreTests(StoreFixture, unittest.TestCase):
    def test_queue_keeps_all_outstanding_and_support_beyond_history_cap(self):
        now = int(time.time())
        with self.store.connection() as db:
            for index in range(1105):
                order_id = str(uuid.uuid4())
                db.execute('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?)',
                           (order_id, str(uuid.uuid4()), 'install', EMAIL, 1, 29, 'done', now, now, 29))
                db.execute("INSERT INTO order_progress(order_id,stage) VALUES (?,'done')", (order_id,))
            outstanding, support, expired = [str(uuid.uuid4()) for _ in range(3)]
            for order_id, stage, requested, created in [(outstanding, 'pending', 0, now - 100),
                                                       (support, 'done', 1, now - 100),
                                                       (expired, 'pending', 1, now - booking.RETENTION_SECONDS)]:
                db.execute('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?)',
                           (order_id, str(uuid.uuid4()), 'install', EMAIL, 1, 29, 'pending', created, now, 29))
                db.execute('INSERT INTO order_progress(order_id,stage,support_requested) VALUES (?,?,?)',
                           (order_id, stage, requested))
        items = self.store.portal_orders()
        self.assertEqual(len(items), 1002)
        self.assertTrue({outstanding, support} <= {item['orderId'] for item in items})
        self.assertNotIn(expired, {item['orderId'] for item in items})
        self.assertEqual([item['createdAt'] for item in items], sorted((item['createdAt'] for item in items), reverse=True))
        with self.store.connection() as db:
            for index in range(1005):
                user_id = db.execute('INSERT INTO portal_users(username,email,role,password_hash,salt) VALUES (?,?,?,?,?)',
                                    ('fixture' + str(index), EMAIL, 'customer', 'synthetic', 'synthetic')).lastrowid
                db.execute('INSERT INTO portal_consultations VALUES (?,?,?,?,0)',
                           (str(uuid.uuid4()), user_id, 'install', now))
        self.assertEqual(len(self.store.consultations()), 1005)

    def test_per_account_creation_throttle_retries_and_consult_changes(self):
        owner = self.store.user(self.store.register(registration()))['user_id']
        values = [payload(email=EMAIL) for _ in range(6)]
        with mock.patch.object(booking.time, 'time', return_value=2000000000):
            receipts = [self.store.create(value, owner)[0] for value in values[:5]]
            for value, receipt in zip(values[:5], receipts):
                self.assertEqual(self.store.create(value, owner), (receipt, False))
            with self.assertRaises(booking.PortalError) as error:
                self.store.create(values[5], owner)
            self.assertEqual((error.exception.status, error.exception.code), (429, 'rate_limited'))
            other = self.store.user(self.store.register(registration('customer2')))['user_id']
            self.assertTrue(self.store.create(payload(email=EMAIL), other)[1])
            for service in ('install', 'setup', 'install', 'setup', 'install'):
                self.assertEqual(self.store.consult(owner, service), {'ok': True})
                self.assertEqual(self.store.consult(owner, service), {'ok': True})
            with self.assertRaises(booking.PortalError):
                self.store.consult(owner, 'setup')
            self.assertEqual(self.store.consultation(owner)['service'], 'install')
        with mock.patch.object(booking.time, 'time', return_value=2000000060):
            self.assertTrue(self.store.create(values[5], owner)[1])
            self.assertEqual(self.store.consult(owner, 'setup'), {'ok': True})

    def test_prune_audit_retention_boundary(self):
        now = int(time.time())
        with self.store.connection() as db:
            for created in (now - booking.RETENTION_SECONDS - 1, now - booking.RETENTION_SECONDS, now):
                db.execute('INSERT INTO portal_audit(action,created_at,actor) VALUES (?,?,?)', ('price', created, 'admin'))
        self.store.prune(now)
        with self.store.connection() as db:
            self.assertEqual([row[0] for row in db.execute('SELECT created_at FROM portal_audit')], [now])

    def test_invites_one_time_concurrent_expiry_and_password_storage(self):
        invite = self.store.invite('admin')['invite']
        def register(index):
            try:
                return self.store.register(registration('admin00' + str(index), invite=invite))
            except booking.PortalError as exc:
                return exc.code
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(register, range(2)))
        self.assertEqual(results.count('invalid_invite'), 1)
        with self.store.connection() as db:
            users = [dict(row) for row in db.execute('SELECT * FROM portal_users')]
        self.assertEqual(users[0]['role'], 'admin')
        self.assertEqual(users[0]['password_hash'], booking.password_digest(PASSWORD, users[0]['salt']))
        self.store.register(registration('customer1'))
        with self.store.connection() as db:
            salts = [row[0] for row in db.execute('SELECT salt FROM portal_users')]
        self.assertEqual(len(set(salts)), 2)
        self.assertNotIn(PASSWORD.encode(), self.path.read_bytes())
        self.assertNotIn(invite.encode(), self.path.read_bytes())
        expired = self.store.invite('staff')['invite']
        with self.store.connection() as db:
            db.execute('UPDATE portal_invites SET expires_at=?', (int(time.time()),))
        with self.assertRaises(booking.PortalError) as caught:
            self.store.register(registration('staff001', invite=expired))
        self.assertEqual(caught.exception.code, 'invalid_invite')

    def test_atomic_binding_rollback_and_concurrent_cross_user_replay(self):
        first = self.store.user(self.store.register(registration('customer1')))['user_id']
        second = self.store.user(self.store.register(registration('customer2')))['user_id']
        value = payload(email=EMAIL)
        with self.store.connection() as db:
            db.execute("CREATE TRIGGER reject_owner BEFORE INSERT ON portal_order_owners BEGIN SELECT RAISE(ABORT,'synthetic'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.create(value, first)
        self.assertEqual(self.store.orders(100), [])
        with self.store.connection() as db:
            db.execute('DROP TRIGGER reject_owner')
        def create(owner):
            try:
                return self.store.create(value, owner)
            except booking.Conflict:
                return 'conflict'
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(create, [first, second]))
        self.assertEqual(results.count('conflict'), 1)
        self.assertEqual(len(self.store.orders(100)), 1)

    def test_v3_forward_migration_preserves_data_and_rolls_back_on_failure(self):
        receipt, _ = self.store.create(payload())
        self.store.mutate(receipt['orderId'], 'contact', value=('wechat', 'Support_123'))
        with self.store.connection() as db:
            before = {table: [tuple(row) for row in db.execute('SELECT * FROM ' + table)] for table in ('orders', 'catalog', 'order_progress')}
            for table in ('fulfillments', 'regional_prices', 'membership_offers', 'payment_intents', 'portal_consultations', 'portal_order_owners', 'portal_sessions', 'portal_invites', 'portal_users', 'portal_contact', 'portal_audit'):
                db.execute('DROP TABLE ' + table)
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute('PRAGMA user_version=3')
            db.execute('CREATE TABLE portal_users(sentinel TEXT)')
        with self.assertRaises(sqlite3.OperationalError):
            booking.Store(self.path)
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 3)
            db.execute('DROP TABLE portal_users')
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda _: booking.Store(self.path), range(4)))
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], booking.SCHEMA_VERSION)
            for table, rows in before.items():
                self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM ' + table)], rows)
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_root_cli_invite_disable_gate_and_json(self):
        for args in (['invite', 'admin'], ['disable', 'customer1']):
            with mock.patch.object(booking, 'require_root', side_effect=PermissionError), mock.patch.object(booking, 'Store') as constructor:
                with self.assertRaises(PermissionError):
                    booking.main(args)
                constructor.assert_not_called()
        def cli(args):
            output = io.StringIO()
            old_umask = os.umask(0o077)
            try:
                with mock.patch.object(booking, 'require_root') as gate, mock.patch.dict(os.environ, {'FRAMEAI_DB': str(self.path)}), contextlib.redirect_stdout(output):
                    booking.main(args)
                gate.assert_called_once()
                return json.loads(output.getvalue())
            finally:
                os.umask(old_umask)
        invitation = cli(['invite', 'admin'])
        self.assertEqual(set(invitation), {'invite', 'expiresAt'})
        token = self.store.register(registration('admin001', invite=invitation['invite']))
        self.assertEqual(cli(['disable', 'admin001']), {'ok': True})
        self.assertIsNone(self.store.user(token))


if __name__ == '__main__':
    unittest.main()
