"""Private pricing uses synthetic inputs and isolated databases only."""
import concurrent.futures
import copy
import json
import time
import unittest

import booking
from test_booking import StoreFixture, HttpFixture, payload
import test_portal


class PricingTests(StoreFixture, unittest.TestCase):
    def config(self):
        value = self.store.pricing()
        value['settings'] = dict(fx=2, fundingPct=20, serviceUsd=1, cardUsd=2,
                                 collectionCny=3, collectionPct=10)
        for row in value['rows']:
            row.update(costUsd=4, commissionCny=5)
        return value

    def test_defaults_revision_atomic_save_and_legacy_stale_checks(self):
        initial = self.store.pricing()
        self.assertIsNone(initial['settings']['fx'])
        self.assertEqual(initial['rows'][0]['region'], 'default')
        self.assertTrue(all(row['costUsd'] is None for row in initial['rows']))
        value = self.config()
        value['rows'][0]['price'] = 60
        saved = self.store.save_pricing(value)
        self.assertNotEqual(saved['revision'], initial['revision'])
        self.assertEqual(saved, self.store.pricing())
        for operation in (lambda: self.store.save_pricing(value),
                          lambda: self.store.set_price('install', 30, revision=initial['revision']),
                          lambda: self.store.set_offer(dict(service='chatgpt-plus', fee=0, minutes=30,
                               regions=[], revision=initial['revision']), 'synthetic')):
            with self.assertRaises(booking.PortalError) as error:
                operation()
            self.assertEqual((error.exception.status, error.exception.code), (409, 'pricing_changed'))
        self.assertEqual(saved, self.store.pricing())
        self.store.set_price('install', 31)
        self.assertNotEqual(saved['revision'], self.store.pricing()['revision'])

    def test_validation_precision_and_full_rows(self):
        for key, invalid in [('fx', 0), ('fx', 1.0000001), ('fx', True), ('fx', float('inf')),
                             ('fundingPct', 100), ('collectionPct', -1), ('serviceUsd', .001),
                             ('cardUsd', '1'), ('collectionCny', float('nan')), ('fx', 100001)]:
            value = self.config()
            value['settings'][key] = invalid
            with self.subTest(key=key, invalid=invalid), self.assertRaises(booking.PortalError):
                self.store.save_pricing(value)
        for mutate in (lambda v: v['rows'].pop(), lambda v: v['rows'].append(v['rows'][0]),
                       lambda v: v['rows'][0].update(costUsd=.001),
                       lambda v: v['rows'][0].update(commissionCny=100000.01),
                       lambda v: v['rows'][0].update(commissionCny=True),
                       lambda v: v['rows'][0].update(price=1.5)):
            value = self.config()
            mutate(value)
            with self.assertRaises(booking.PortalError):
                self.store.save_pricing(value)

    def test_concurrent_save_one_winner_and_non_ascii_revision(self):
        values = [copy.deepcopy(self.config()) for _ in range(2)]
        values[1]['settings']['fx'] = 3
        def save(value):
            try:
                self.store.save_pricing(value)
                return 200
            except booking.PortalError as error:
                return error.status
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(save, values)), [200, 409])
        value = self.config()
        value['revision'] = '合成'
        self.assertEqual(save(value), 409)

    def test_half_cent_rounds_cost_before_profit_and_unknown_remains_unknown(self):
        data = dict(settings=dict(fx=1, fundingPct=0, serviceUsd=0, cardUsd=0,
                    collectionCny=0, collectionPct=.5), costUsd='0', commissionCny='0', total=1)
        self.assertEqual(self.store._profit(json.dumps(data)),
                         dict(costCny=.01, commissionCny=0, profitCny=.99, marginPct=99))
        value = self.config()
        value['settings']['fx'] = None
        self.store.save_pricing(value)
        self.store.create(payload())
        self.assertNotIn('profit', self.store.portal_orders(admin=True)[0])

    def test_snapshots_immutable_private_and_cascade_pruned(self):
        old = self.store.create(payload())[0]['orderId']
        self.store.save_pricing(self.config())
        receipt, _ = self.store.create(payload())
        order_id = receipt['orderId']
        items = {item['orderId']: item for item in self.store.portal_orders(admin=True)}
        self.assertNotIn('profit', items[old])
        # (4+1+2)*2/.8 + 3 + 29*.1 + 5 = 28.4
        expected = dict(costCny=28.4, commissionCny=5, profitCny=.6, marginPct=2.07)
        self.assertEqual(items[order_id]['profit'], expected)
        self.assertTrue(all('profit' not in item for item in self.store.portal_orders()))
        self.assertNotIn('profit', self.store.progress(dict(orderId=order_id, email='synthetic@example.com', action='read')))
        changed = self.config()
        changed['settings']['fx'] = 3
        self.store.save_pricing(changed)
        self.store.set_price('install', 100)
        items = {item['orderId']: item for item in self.store.portal_orders(admin=True)}
        self.assertEqual(items[order_id]['profit'], expected)
        now = int(time.time())
        with self.store.connection() as db:
            db.execute('UPDATE orders SET created_at=?', (now-booking.RETENTION_SECONDS,))
        self.store.prune(now)
        with self.store.connection() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM order_profit_snapshots').fetchone()[0], 0)

    def test_regional_rows_snapshot_and_base_catalog_preserved(self):
        self.store.set_price('chatgpt-plus', 40)
        self.store.set_offer(dict(service='chatgpt-plus', fee=6, minutes=30,
                                 regions=[dict(region='US', price=50)]), 'synthetic')
        value = self.config()
        row = next(row for row in value['rows'] if row['service'] == 'chatgpt-plus')
        row['price'] = 60
        self.store.save_pricing(value)
        with self.store.connection() as db:
            self.assertEqual(db.execute("SELECT price FROM catalog WHERE service='chatgpt-plus'").fetchone()[0], 40)
            db.execute("INSERT INTO portal_users VALUES (1,'synthetic','synthetic@example.invalid','customer','unused','unused',0)")
        order_id = self.store.create(payload(service='chatgpt-plus', expectedPrice=60,
            selection=dict(region='US', purpose='open', fee=6, minutes=30)), 1)[0]['orderId']
        self.assertIn('profit', self.store.portal_orders(admin=True)[0])
        self.assertNotIn('profit', self.store.portal_orders(1, admin=True)[0])
        self.assertNotIn('profit', self.store.progress(dict(orderId=order_id, action='read'), 1))

    def test_v7_migration_additive_and_concurrent(self):
        self.store.create(payload())
        with self.store.connection() as db:
            for table in ('order_profit_snapshots', 'private_regional_costs', 'private_pricing_settings'):
                db.execute('DROP TABLE '+table)
            db.execute('DROP TABLE IF EXISTS order_redemption')
            db.execute('DROP TABLE IF EXISTS order_handoff')
            db.execute('DROP TABLE IF EXISTS order_execution')
            db.execute('PRAGMA user_version=7')
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            before = {table: [tuple(r) for r in db.execute('SELECT * FROM '+table)] for table in tables}
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(lambda _: booking.Store(self.path), range(3)))
        with self.store.connection() as db:
            for table in tables:
                self.assertEqual([tuple(r) for r in db.execute('SELECT * FROM '+table)], before[table])
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], booking.SCHEMA_VERSION)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])


class PricingHttpTests(HttpFixture, unittest.TestCase):
    call = test_portal.PortalHttpTests.call
    account = test_portal.PortalHttpTests.account

    def test_admin_only_actions_body_limit_legacy_and_queue_privacy(self):
        admin = self.account('syntheticAdmin', 'admin')
        staff = self.account('syntheticStaff', 'staff')
        customer = self.account('syntheticCustomer')
        for token, status in ((None, 401), (staff, 403), (customer, 403)):
            self.assertEqual(self.call('price', dict(action='pricing'), token)[0], status)
            self.assertEqual(self.call('price', dict(action='savePricing'), token)[0], status)
        initial = self.call('price', dict(action='pricing'), admin)[1]
        value = copy.deepcopy(initial)
        value['settings']['fx'] = 2
        for row in value['rows']:
            row['costUsd'] = 1
        raw = json.dumps(dict(action='savePricing', **value)).encode()
        raw += b' ' * (1100-len(raw))
        self.assertEqual(self.call('price', token=admin, raw=raw)[0], 200)
        self.assertEqual(self.call('price', dict(action='savePricing', **initial), admin)[:2],
                         (409, dict(error='pricing_changed')))
        self.assertEqual(self.call('session', token=admin, raw=b' '*1025)[0], 413)
        self.assertEqual(self.call('price', token=admin, raw=b' '*8193)[0], 413)
        self.assertEqual(self.call('price', dict(service='install', price=30), admin)[0], 200)
        self.store.create(payload())
        self.assertIn('profit', self.call('queue', token=admin)[1]['items'][0])
        self.assertNotIn('profit', self.call('queue', token=staff)[1]['items'][0])


if __name__ == '__main__':
    unittest.main()
