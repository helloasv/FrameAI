"""Personal registration coaching; isolated synthetic orders and v8 migration."""
import concurrent.futures
import json
import re
import sqlite3
import unittest
import uuid

import booking
from test_booking import StoreFixture, HttpFixture, payload
from test_payments import FakeGateway
import test_portal


class RegistrationHelpTests(StoreFixture, unittest.TestCase):
    def test_guidance_price_cost_snapshot_and_gateway_order(self):
        self.assertIn('registration-help', booking.GUIDANCE_IDS)
        self.assertNotIn('registration-help', booking.MEMBERSHIPS)
        value = payload(service='registration-help', expectedPrice=10)
        self.assertEqual(booking.validate(json.dumps(value).encode()), value)
        for private in ('password', 'verificationCode', 'thirdPartyToken', 'details'):
            with self.subTest(private=private), self.assertRaises(booking.InvalidBooking):
                booking.validate(json.dumps(dict(value, **{private: 'synthetic'})).encode())
        config = self.store.pricing()
        row = next(row for row in config['rows'] if row['service'] == 'registration-help')
        self.assertEqual(row, dict(service='registration-help', region='default', price=10,
                                   costUsd=None, commissionCny=0))
        config['settings']['fx'] = 2
        row.update(costUsd=1, commissionCny=1)
        self.store.save_pricing(config, 'synthetic-admin')
        with self.store.connection() as db:
            db.execute("INSERT INTO portal_users VALUES (1,'synthetic','synthetic@example.invalid','customer','unused','unused',0)")
        gateway = FakeGateway()
        store = booking.Store(self.path, gateway)
        receipt, created = store.create(value, 1)
        self.assertTrue(created)
        self.assertEqual(receipt['price'], 10)
        self.assertEqual(gateway.created[0][1], 1000)
        self.assertEqual(store.create(value, 1), (receipt, False))
        self.assertEqual(len(gateway.created), 1)
        self.assertEqual(store.portal_orders(admin=True)[0]['profit'],
                         dict(costCny=3, commissionCny=1, profitCny=7, marginPct=70))
        self.assertNotIn('profit', store.portal_orders(1)[0])
        store.set_price('registration-help', 12)
        self.assertEqual(store.create(value, 1), (receipt, False))
        with self.assertRaises(booking.PriceChanged):
            store.create(dict(value, requestId=str(uuid.uuid4())), 1)
        store.accept_payment(dict(out_trade_no=receipt['orderId'].replace('-', ''),
            amount_fen=1000, trade_no='synthetic-registration-trade'))
        store.mutate(receipt['orderId'], 'confirmed')
        store.mutate(receipt['orderId'], 'done')
        self.assertEqual(store.portal_orders(1)[0]['stage'], 'done')


class RegistrationHelpHttpTests(HttpFixture, unittest.TestCase):
    call = test_portal.PortalHttpTests.call
    account = test_portal.PortalHttpTests.account

    def test_admin_price_customer_purchase_queue_and_privacy(self):
        admin = self.account('syntheticAdmin', 'admin')
        customer = self.account('syntheticCustomer')
        staff = self.account('syntheticStaff', 'staff')
        self.assertEqual(self.call('price', dict(service='registration-help', price=12), staff)[0], 403)
        self.assertEqual(self.call('price', dict(service='registration-help', price=12), admin)[0], 200)
        purchase = dict(service='registration-help', expectedPrice=12, consent=True, requestId=str(uuid.uuid4()))
        self.assertEqual(self.call('purchase', dict(purchase, password='synthetic'), customer)[0], 400)
        status, receipt, _ = self.call('purchase', purchase, customer)
        self.assertEqual((status, receipt['price']), (201, 12))
        self.assertEqual(self.call('purchase', purchase, customer)[:2], (200, receipt))
        for route, token in (('orders', customer), ('queue', staff), ('queue', admin)):
            item = self.call(route, token=token)[1]['items'][0]
            self.assertEqual((item['orderId'], item['service']), (receipt['orderId'], 'registration-help'))
        self.assertEqual(self.call('status', dict(orderId=receipt['orderId'], action='read'), customer)[0], 200)


class V8RegistrationMigrationTests(StoreFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        with self.store.connection() as db:
            db.execute("INSERT INTO portal_users VALUES (1,'synthetic','synthetic@example.invalid','customer','unused','unused',0)")
            db.execute("INSERT INTO portal_sessions VALUES ('synthetic-session',1,9999999999)")
            db.execute("INSERT INTO portal_invites VALUES ('synthetic-invite','staff',9999999999)")
            db.execute("UPDATE portal_contact SET wechat='SyntheticSupport',email='support@example.invalid'")
            db.execute("INSERT INTO portal_consultations VALUES ('synthetic-consultation',1,'install',123,0)")
        self.store.set_price('chatgpt-plus', 40, 'synthetic-admin')
        self.store.set_offer(dict(service='chatgpt-plus', fee=6, minutes=30,
            regions=[dict(region='US', price=50)]), 'synthetic-admin')
        config = self.store.pricing()
        config['settings']['fx'] = 2
        for row in config['rows']:
            row.update(costUsd=1, commissionCny=1)
        self.store.save_pricing(config, 'synthetic-admin')
        self.order = self.store.create(payload(service='chatgpt-plus', expectedPrice=50,
            selection=dict(region='US', purpose='open', fee=6, minutes=30, autoSubmit=True)), 1)[0]['orderId']
        self.store.create(payload())
        with self.store.connection() as db:
            db.execute("INSERT INTO payment_intents VALUES (?,'synthetic-payment','synthetic-binding',5000,'waiting',NULL,123,456,456,0,'alipay')", (self.order,))
            db.execute("CREATE INDEX synthetic_orders_email ON orders(email)")
            db.execute("CREATE INDEX synthetic_catalog_price ON catalog(price)")
            db.execute("""CREATE TRIGGER synthetic_order_update AFTER UPDATE OF price ON orders BEGIN
                INSERT INTO portal_audit(action,created_at,order_id,actor) VALUES ('synthetic-order-trigger',1,NEW.order_id,'synthetic'); END""")
            db.execute("""CREATE TRIGGER synthetic_catalog_update AFTER UPDATE OF price ON catalog BEGIN
                INSERT INTO portal_audit(action,created_at,actor) VALUES ('synthetic-catalog-trigger',1,'synthetic'); END""")
        # Build the actual old whitelist, rather than merely changing user_version.
        with self.store.connection(foreign_keys=False) as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute("DELETE FROM private_regional_costs WHERE service='registration-help'")
            db.execute("DELETE FROM catalog WHERE service='registration-help'")
            for table in ('orders', 'catalog'):
                sql = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()[0]
                sql = sql.replace(",'registration-help'", '')
                sql = re.sub(r'^CREATE TABLE "?' + table + r'"?', 'CREATE TABLE ' + table + '_v8', sql)
                objects = [r[0] for r in db.execute("SELECT sql FROM sqlite_master WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL", (table,))]
                db.execute(sql)
                db.execute(f'INSERT INTO {table}_v8 SELECT * FROM {table}')
                db.execute('DROP TABLE ' + table)
                db.execute(f'ALTER TABLE {table}_v8 RENAME TO {table}')
                for statement in objects:
                    db.execute(statement)
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute('PRAGMA user_version=8')
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
        with self.store.connection() as db:
            self.tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            self.before = {table: [tuple(r) for r in db.execute('SELECT * FROM ' + table)] for table in self.tables}
            self.objects = [tuple(r) for r in db.execute("SELECT name,sql FROM sqlite_master WHERE type IN ('index','trigger') AND tbl_name NOT IN ('order_execution','order_handoff','order_redemption') ORDER BY name")]

    def test_v8_rebuild_preserves_every_row_schema_object_and_concurrent_start(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            stores = list(pool.map(lambda _: booking.Store(self.path), range(12)))
        with stores[0].connection() as db:
            self.assertEqual(db.execute('PRAGMA foreign_keys').fetchone()[0], 1)
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], booking.SCHEMA_VERSION)
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            for table, rows in self.before.items():
                current = [tuple(r) for r in db.execute('SELECT * FROM ' + table)]
                self.assertEqual(current, rows + [('registration-help', 10)] if table == 'catalog' else rows, table)
            self.assertEqual([tuple(r) for r in db.execute("SELECT name,sql FROM sqlite_master WHERE type IN ('index','trigger') AND tbl_name NOT IN ('order_execution','order_handoff','order_redemption') ORDER BY name")], self.objects)
            self.assertFalse(any('_v9' in r[0] for r in db.execute("SELECT name FROM sqlite_master")))
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute("INSERT INTO catalog VALUES ('unknown-service',10)")
        self.assertEqual(stores[0].create(payload(service='registration-help', expectedPrice=10))[0]['price'], 10)
        stores[0].set_price('registration-help', 11)
        booking.Store(self.path)
        self.assertEqual(stores[0].catalog(True)['items'][-1]['price'], 11)
        with stores[0].connection() as db:
            db.execute('UPDATE orders SET price=51 WHERE order_id=?', (self.order,))
            actions = {r[0] for r in db.execute('SELECT action FROM portal_audit')}
            self.assertTrue({'synthetic-order-trigger', 'synthetic-catalog-trigger'} <= actions)

    def test_foreign_key_failure_rolls_back_rebuild_and_version(self):
        with self.store.connection(foreign_keys=False) as db:
            db.execute("INSERT INTO order_progress(order_id,stage) VALUES ('synthetic-orphan','pending')")
            before_sql = [tuple(r) for r in db.execute("SELECT name,sql FROM sqlite_master ORDER BY name")]
        with self.assertRaises(sqlite3.IntegrityError):
            booking.Store(self.path)
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 8)
            self.assertEqual([tuple(r) for r in db.execute("SELECT name,sql FROM sqlite_master ORDER BY name")], before_sql)
            self.assertEqual([tuple(r) for r in db.execute('SELECT * FROM orders')], self.before['orders'])
            self.assertEqual([tuple(r) for r in db.execute('SELECT * FROM catalog')], self.before['catalog'])
            self.assertEqual(db.execute("SELECT count(*) FROM order_progress WHERE order_id='synthetic-orphan'").fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
