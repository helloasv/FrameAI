"""External manual transfer: isolated synthetic references, no credentials or CDKs."""
import concurrent.futures
import json
import unittest
import booking
from test_booking import StoreFixture
import test_customer_handoff
from test_offers import offer


class RedemptionTests(StoreFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.tokens = {}
        with self.store.connection() as db:
            for user_id, role in enumerate(('customer', 'customer', 'staff', 'admin'), 1):
                db.execute('INSERT INTO portal_users VALUES (?,?,?,?,?,?,0)',
                           (user_id, 'synthetic' + str(user_id), 'login@example.invalid', role, 'unused', 'unused'))
                self.tokens[user_id] = self.store._session(db, user_id)
        self.store.set_offer(offer(), 'fixture')
    dispatch = test_customer_handoff.CustomerHandoffTests.dispatch
    manage = test_customer_handoff.CustomerHandoffTests.manage
    create_order = test_customer_handoff.CustomerHandoffTests.create_order
    read = test_customer_handoff.CustomerHandoffTests.read
    automatic = test_customer_handoff.CustomerHandoffTests.automatic
    submit = test_customer_handoff.CustomerHandoffTests.submit
    rejects = test_customer_handoff.CustomerHandoffTests.rejects

    def prepared(self, channel='manual'):
        oid = self.automatic()
        self.submit(oid)
        self.manage(3, oid, 'confirmed')
        self.manage(3, oid, 'prepare', revision=0, channel=channel, verified=True)
        return oid

    def item(self, oid, user=3):
        return next(i for i in self.dispatch(user, 'queue', {})[1]['items'] if i['orderId'] == oid)

    def step(self, oid, action, user=3, **extra):
        return self.manage(user, oid, action, revision=self.read(oid)['redemption']['revision'], **extra)[1]

    def sent(self, oid, supply='SUPPLY123'):
        self.step(oid, 'reserve', supplyRef=supply)
        self.step(oid, 'sent')

    def report(self, oid, reference='ORIGINAL123', **changes):
        value = dict(orderId=oid, action='redeem_report', reference=reference,
                     revision=self.read(oid)['redemption']['revision'])
        value.update(changes)
        return self.dispatch(1, 'status', value)[1]

    def test_manual_and_partner_privacy_verification_and_completion(self):
        for channel in ('manual', 'partner'):
            oid = self.prepared(channel)
            self.assertEqual(self.read(oid)['redemption'], {'phase':'reserve','revision':1})
            self.rejects(lambda: self.step(oid, 'submitted', receipt='ORIGINAL123', verified=True), 'redemption_conflict')
            self.sent(oid, 'SUPPLY' + channel + '123')
            result = self.report(oid, 'ORIGINAL' + channel + '123')
            self.assertEqual(result['stage'], 'processing')
            self.assertEqual(result['redemption']['phase'], 'reported')
            self.assertNotIn('reference', result['redemption'])
            self.assertNotIn('supplyRef', result['redemption'])
            self.assertEqual(self.item(oid)['execution']['state'], 'started')
            self.assertEqual(self.item(oid)['execution']['receipt'], '')
            self.assertEqual(self.item(oid)['redemption']['reference'], 'ORIGINAL' + channel + '123')
            self.assertNotIn('reference', self.item(oid, 4)['redemption'])
            self.assertNotIn('supplyRef', self.item(oid, 4)['redemption'])
            self.rejects(lambda: self.step(oid, 'submitted', receipt='ORIGINAL' + channel + '123'), 'verification_required')
            self.rejects(lambda: self.step(oid, 'submitted', receipt='DIFFERENT123', verified=True), 'redemption_conflict')
            self.step(oid, 'submitted', receipt='ORIGINAL' + channel + '123', verified=True)
            self.assertEqual(self.item(oid,4)['execution']['receipt'], '')
            self.rejects(lambda: self.report(oid), 'redemption_conflict')
            self.rejects(lambda: self.step(oid, 'done'), 'verification_required')
            self.step(oid, 'done', verified=True)
            self.assertEqual(self.read(oid)['redemption']['phase'], 'done')
            self.assertNotIn('reference', self.item(oid)['redemption'])

    def test_first_public_reference_only_after_owner_redemption(self):
        oid = self.prepared()
        self.rejects(lambda: self.step(oid, 'reserve', supplyRef=None), 'invalid_reference')
        self.step(oid, 'reserve', supplyRef=None, verified=True)
        self.assertTrue(self.item(oid)['redemption']['deferredRef'])
        self.assertNotIn('deferredRef', self.read(oid)['redemption'])
        self.rejects(lambda: self.report(oid), 'redemption_conflict')
        self.step(oid, 'sent')
        self.rejects(lambda: self.step(oid, 'submitted', receipt='MONKEY123', verified=True), 'redemption_conflict')
        self.report(oid, 'MONKEY123')
        self.rejects(lambda: self.step(oid, 'submitted', receipt='MONKEY123'), 'verification_required')
        self.step(oid, 'submitted', receipt='MONKEY123', verified=True)
        self.step(oid, 'done', verified=True)
        self.assertEqual(self.read(oid)['redemption']['phase'], 'done')

    def test_candidates_not_unique_supply_and_verified_receipts_unique(self):
        first, second = self.prepared(), self.prepared()
        self.sent(first)
        self.rejects(lambda: self.step(second, 'reserve', supplyRef='supply123'), 'supply_conflict')
        self.sent(second, 'SUPPLY456')
        self.report(first)
        self.report(second)
        self.step(first, 'submitted', receipt='ORIGINAL123', verified=True)
        self.rejects(lambda: self.step(second, 'submitted', receipt='original123', verified=True), 'receipt_conflict')
        self.report(second, 'CORRECTED456')
        self.step(second, 'submitted', receipt='CORRECTED456', verified=True)

    def test_hold_recovery_at_every_phase_and_takeover_keeps_original(self):
        oid = self.prepared()
        for action, extra in [('reserve', {'supplyRef':'SUPPLY123'}), ('sent', {}), ('report', {})]:
            self.step(oid, 'hold', reason='unknown')
            self.step(oid, 'resume')
            if action == 'report': self.report(oid)
            else: self.step(oid, action, **extra)
        self.step(oid, 'hold', reason='unknown')
        self.step(oid, 'takeover', user=4, expectedOperator='synthetic3')
        self.assertEqual(self.item(oid,4)['redemption']['supplyRef'], 'SUPPLY123')
        self.assertEqual(self.item(oid,4)['redemption']['reference'], 'ORIGINAL123')
        self.rejects(lambda: self.step(oid, 'submitted', receipt='ORIGINAL123', verified=True), 'stale_order')
        self.step(oid, 'submitted', user=4, receipt='ORIGINAL123', verified=True)
        self.step(oid, 'hold', user=4, reason='unknown')
        self.step(oid, 'resume', user=4)
        self.step(oid, 'done', user=4, verified=True)

    def test_strict_secret_rejection_ownership_stale_concurrent_and_cascade(self):
        oid = self.prepared()
        for reference in ('session123', 'token123', 'CDK-123456', 'ZC-123456', 'JWT12345', 'AAAA-BBBB-1234', 'https://example.invalid', 'words without id', oid, 'nodigits', True):
            self.rejects(lambda: self.step(oid, 'reserve', supplyRef=reference), 'invalid_reference')
        self.sent(oid)
        with self.assertRaises(booking.OrderNotFound):
            self.read(oid, 'redeem_report', user_id=2, reference='ORIGINAL123', revision=3)
        with self.assertRaises(booking.PortalError):
            self.report(oid, password='not accepted')
        def report(reference):
            try:
                self.read(oid, 'redeem_report', reference=reference, revision=3)
                return 'ok'
            except booking.PortalError as error: return error.code
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(list(pool.map(report,['ORIGINAL123','OTHER456'])), ['ok','stale_order'])
        self.rejects(lambda: self.read(oid, 'redeem_report', reference='ORIGINAL123', revision=3), 'stale_order')
        before = self.read(oid)['redemption']['revision']
        current = self.item(oid)['redemption']['reference']
        self.report(oid,current)
        self.assertEqual(self.read(oid)['redemption']['revision'],before)
        with self.store.connection() as db:
            self.assertNotIn(current, json.dumps([dict(r) for r in db.execute('SELECT * FROM portal_audit')]))
            db.execute('DELETE FROM orders WHERE order_id=?',(oid,))
            self.assertIsNone(db.execute('SELECT * FROM order_redemption WHERE order_id=?',(oid,)).fetchone())

    def test_v11_migration_preserves_all_existing_rows_and_does_not_backfill(self):
        oid = self.automatic()
        self.submit(oid)
        self.manage(3,oid,'confirmed')
        with self.store.connection() as db:
            db.execute("INSERT INTO order_execution VALUES (?,1,'started','manual',NULL,'',1)",(oid,))
            db.execute('DROP TABLE order_redemption')
            db.execute('PRAGMA user_version=11')
            tables=[r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
            self.assertEqual(len(tables),19)
            before={t:[tuple(r) for r in db.execute('SELECT * FROM '+t)] for t in tables}
        self.store=booking.Store(self.path)
        with self.store.connection() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],12)
            self.assertEqual(before,{t:[tuple(r) for r in db.execute('SELECT * FROM '+t)] for t in tables})
            self.assertEqual(db.execute('SELECT count(*) FROM order_redemption').fetchone()[0],0)
        self.manage(3,oid,'submitted',revision=1,receipt='HISTORY123')
        self.manage(3,oid,'done',revision=2,verified=True)


if __name__ == '__main__':
    unittest.main()
