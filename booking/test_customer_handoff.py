"""Structured handoff checks use synthetic data and local isolated SQLite only."""
import concurrent.futures
import json
import time
import unittest

import booking
import test_account_target
from test_offers import offer
from test_booking import StoreFixture


class CustomerHandoffTests(StoreFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.tokens = {}
        with self.store.connection() as db:
            for user_id, role in enumerate(('customer', 'customer', 'staff', 'admin'), 1):
                db.execute('INSERT INTO portal_users VALUES (?,?,?,?,?,?,0)',
                           (user_id, 'synthetic' + str(user_id), 'login@example.invalid', role, 'unused', 'unused'))
                self.tokens[user_id] = self.store._session(db, user_id)
        self.store.set_offer(offer(), 'fixture')

    dispatch = test_account_target.AccountTargetTests.dispatch
    manage = test_account_target.AccountTargetTests.manage
    create_order = test_account_target.AccountTargetTests.create_order
    read = test_account_target.AccountTargetTests.read

    def automatic(self, **changes):
        order_id = self.create_order(**changes)
        with self.store.connection() as db:
            db.execute("INSERT INTO payment_intents(order_id,out_trade_no,gateway_binding,amount_fen,state,created_at,expires_at,next_query_at,provider) VALUES (?,?,?,18000,'paid',?,?,?,'zpay')",
                       (order_id, order_id.replace('-', ''), 'synthetic', int(time.time()), int(time.time()) + 100, int(time.time())))
        return order_id

    def submit(self, order_id, user_id=1, **changes):
        value = dict(orderId=order_id, action='handoff', targetEmail='same', subscription='inactive', confirmed=True, revision=0)
        value.update(changes)
        return self.dispatch(user_id, 'status', value)[1]

    def rejects(self, callback, code):
        with self.assertRaises(booking.PortalError) as error:
            callback()
        self.assertEqual(error.exception.code, code)

    def test_owner_binding_masking_idempotence_and_assigned_operator_access(self):
        order_id = self.automatic()
        self.assertEqual(self.read(order_id)['deliveryState'], 'waiting')
        with self.assertRaises(booking.OrderNotFound):
            self.submit(order_id, user_id=2)
        result = self.submit(order_id)
        self.assertEqual(result['handoff']['emailHint'], 'o***@example.invalid')
        self.assertTrue(result['handoff']['same'])
        self.assertNotIn('order-contact@', json.dumps(result))
        self.assertEqual(self.submit(order_id)['handoff']['revision'], 1)
        for viewer in (3, 4):
            self.assertNotIn('email', self.dispatch(viewer, 'queue', {})[1]['items'][0]['handoff'])
        self.manage(3, order_id, 'confirmed')
        self.assertEqual(self.read(order_id)['deliveryState'], 'ready')
        item = self.dispatch(3, 'queue', {})[1]['items'][0]
        self.assertEqual(item['handoff']['email'], 'order-contact@example.invalid')
        self.assertNotIn('email', self.dispatch(4, 'queue', {})[1]['items'][0]['handoff'])
        with self.store.connection() as db:
            audit = [dict(r) for r in db.execute("SELECT * FROM portal_audit WHERE action='handoff'")]
        self.assertEqual(len(audit), 1)
        self.assertNotIn('order-contact@', json.dumps(audit))

    def test_revision_prepare_lock_partner_and_delivery_verification(self):
        order_id = self.automatic()
        self.manage(3, order_id, 'confirmed')
        self.rejects(lambda: self.manage(3, order_id, 'prepare', revision=0, channel='manual', verified=True), 'handoff_required')
        self.submit(order_id, subscription='active')
        self.rejects(lambda: self.manage(3, order_id, 'prepare', revision=0, channel='manual', verified=True), 'stale_order')
        self.rejects(lambda: self.manage(3, order_id, 'prepare', revision=1, channel='partner', verified=True), 'subscription_conflict')
        self.rejects(lambda: self.submit(order_id, revision=0, subscription='unknown'), 'stale_order')
        self.submit(order_id, revision=1, targetEmail='target@example.invalid', subscription='unknown')
        self.manage(3, order_id, 'prepare', revision=2, channel='manual', verified=True)
        self.assertFalse(self.read(order_id)['handoffEditable'])
        self.assertEqual(self.read(order_id)['deliveryState'], 'started')
        self.rejects(lambda: self.submit(order_id, revision=2), 'handoff_locked')
        self.manage(3, order_id, 'reserve', revision=3, supplyRef='SUPPLY123')
        self.manage(3, order_id, 'sent', revision=4)
        self.read(order_id, 'redeem_report', reference='SYNTHETIC123', revision=5)
        self.manage(3, order_id, 'submitted', revision=6, receipt='SYNTHETIC123', verified=True)
        self.rejects(lambda: self.manage(3, order_id, 'done', revision=7), 'verification_required')
        self.manage(3, order_id, 'done', revision=7, verified=True)
        self.assertEqual(self.read(order_id)['deliveryState'], 'done')
        self.assertNotIn('email', self.dispatch(3, 'queue', {})[1]['items'][0]['handoff'])

    def test_strict_fields_paid_claimed_membership_and_manual_continuity(self):
        order_id = self.automatic()
        for changes in ({'password': 'synthetic'}, {'confirmed': 1}, {'revision': True},
                        {'targetEmail': 'bad@example.invalid\nsecret'}, {'subscription': []}, {'targetEmail': {}}):
            with self.subTest(changes=changes):
                with self.assertRaises(booking.PortalError):
                    self.submit(order_id, **changes)
        for changes in ({'paid': False}, {'claimed': False}, {'membership': False}):
            other = self.automatic(**changes)
            self.rejects(lambda: self.submit(other), 'handoff_locked')
        with self.store.connection() as db:
            db.execute("UPDATE payment_intents SET state='review' WHERE order_id=?", (order_id,))
        self.rejects(lambda: self.submit(order_id), 'handoff_locked')
        manual = self.create_order()
        self.read(manual, 'target_same')
        self.manage(3, manual, 'confirmed')
        self.manage(3, manual, 'prepare', revision=0, channel='manual', verified=True)

    def test_partner_inactive_and_legacy_started_continue_without_new_handoff(self):
        order_id = self.automatic()
        self.submit(order_id)
        self.manage(3, order_id, 'confirmed')
        self.manage(3, order_id, 'prepare', revision=0, channel='partner', verified=True)
        self.assertEqual(self.read(order_id)['deliveryState'], 'started')
        legacy = self.automatic()
        self.manage(3, legacy, 'confirmed')
        with self.store.connection() as db:
            db.execute("INSERT INTO order_execution VALUES (?,0,'started','manual',NULL,'',?)", (legacy, int(time.time())))
        self.manage(3, legacy, 'submitted', revision=0, receipt='LEGACY123')
        self.manage(3, legacy, 'done', revision=1)
        self.assertEqual(self.read(legacy)['deliveryState'], 'done')

    def test_concurrent_update_and_cascade_and_v10_migration(self):
        order_id = self.automatic()
        self.submit(order_id)
        def update(email):
            try:
                return self.submit(order_id, revision=1, targetEmail=email)['handoff']['revision']
            except booking.PortalError as error:
                return error.code
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(update, ['first@example.invalid', 'second@example.invalid']))
        self.assertCountEqual(results, [2, 'stale_order'])
        # Leave populated records for both an open and a finished v10 job.
        retained = [self.automatic(), self.automatic()]
        for oid in retained:
            self.manage(3, oid, 'confirmed')
        def snapshot(db):
            tables = [r[0] for r in db.execute("""SELECT name FROM sqlite_master
                WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('order_handoff','order_redemption')""")]
            self.assertEqual(len(tables), 18)
            return {name: [tuple(r) for r in db.execute('SELECT * FROM "' + name + '"')] for name in tables}
        with self.store.connection() as db:
            db.execute('DELETE FROM orders WHERE order_id=?', (order_id,))
            self.assertIsNone(db.execute('SELECT * FROM order_handoff WHERE order_id=?', (order_id,)).fetchone())
            for oid in retained:
                db.execute("INSERT INTO order_execution VALUES (?,1,'started','manual',NULL,'',?)", (oid, int(time.time())))
        self.manage(3, retained[1], 'submitted', revision=1, receipt='HISTORY556')
        self.manage(3, retained[1], 'done', revision=2)
        with self.store.connection() as db:
            db.execute('DROP TABLE order_redemption')
            db.execute('DROP TABLE order_handoff')
            db.execute('PRAGMA user_version=10')
            before = snapshot(db)
            self.assertEqual(len(before['orders']), 2)
        migrated = booking.Store(self.path)
        with migrated.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 12)
            self.assertEqual(snapshot(db), before)
            self.assertEqual(db.execute('SELECT count(*) FROM order_handoff').fetchone()[0], 0)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
        self.store = migrated
        for oid, state in zip(retained, ['started','done']):
            old = self.read(oid)
            self.assertEqual(old['deliveryState'], state)
            self.assertFalse(old['handoffEditable'])
            self.assertNotIn('handoff', old)


if __name__ == '__main__':
    unittest.main()
