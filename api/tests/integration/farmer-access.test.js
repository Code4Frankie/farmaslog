import request from 'supertest';
import { Farmer } from '../../src/models/Farmer.js';
import { Farm } from '../../src/models/Farm.js';
import { Otp } from '../../src/models/Otp.js';
import { AuditLog } from '../../src/models/AuditLog.js';
import { env as appEnv } from '../../src/config/env.js';
import { outbox } from '../../src/services/sms.service.js';
import { startTestEnv, makeUser, login, makePartnerKey } from '../helpers/setup.js';

// Phase 8: a farmer sees and corrects their own record after proving the phone with a code (purpose "access").
let testEnv, app, manager, key;
const consent = { given: true, wordingVersion: 'consent-v1-draft', language: 'en', partnerSharing: true };
const lastCode = () => outbox.at(-1).text.match(/\b(\d{6})\b/)[1];
const resetCooldown = () => Otp.updateMany({}, { $set: { lastSentAt: new Date(Date.now() - 3600_000) } });
async function proof(phone, purpose) {
  await resetCooldown();
  await request(app).post('/v1/public/otp/request').send({ phone, purpose });
  const r = await request(app).post('/v1/public/otp/verify').send({ phone, purpose, code: lastCode() });
  return r.body.phoneProof;
}
// A farmer registers themselves; optionally a data manager approves the record.
async function farmer(phone, { approve = false, over = {} } = {}) {
  const p = await proof(phone, 'register');
  await request(app).post('/v1/public/registrations').send({ phoneProof: p, name: 'Ada Farmer', phone, state: 'Benue', lga: 'Vandeikya', community: 'Ihugh', crop: 'Yam', reportedAreaHa: 2, consent, ...over });
  const f = await Farmer.findOne({ phoneNormalized: `+234${phone.slice(1)}`, name: over.name ?? 'Ada Farmer' });
  if (approve) await request(app).post(`/v1/farmers/${f._id}/review`).set('Authorization', `Bearer ${manager}`).send({ decision: 'approve' });
  return Farmer.findById(f._id);
}
const mine = (phone, pr) => request(app).post('/v1/public/my-records').send({ phone, phoneProof: pr });
const fix = (id, phone, pr, body) => request(app).patch(`/v1/public/my-records/${id}`).send({ phone, phoneProof: pr, ...body });
const verify = (phone) => request(app).get('/v1/verify').set('Authorization', `Bearer ${key}`).query({ phone });

beforeAll(async () => {
  testEnv = await startTestEnv(); app = testEnv.app;
  await makeUser('data_manager', 'dm@a.test'); manager = await login(app, 'dm@a.test');
  ({ fullKey: key } = await makePartnerKey());
});
afterAll(() => testEnv?.stop());
beforeEach(async () => { outbox.length = 0; await Farmer.deleteMany({}); await Farm.deleteMany({}); await AuditLog.deleteMany({}); });

test('a phone proof for the right number and purpose is needed', async () => {
  await farmer('08000000701');
  expect((await mine('08000000701', undefined)).status).toBe(400);
  expect((await mine('08000000701', 'nonsense')).status).toBe(403);
  const registerProof = await proof('08000000701', 'register');
  expect((await mine('08000000701', registerProof)).status).toBe(403); // a registration proof does not open records
  const other = await proof('08000000799', 'access');
  const r = await mine('08000000701', other);
  expect(r.status).toBe(403);
  expect(r.body.errorCode).toBe('PHONE_NOT_VERIFIED');
});

test('a farmer sees their own record, and only what they gave us', async () => {
  const f = await farmer('08000000702', { over: { inclusion: { gender: 'female' }, location: { lat: 7.3, lng: 9.0 } } });
  const r = await mine('08000000702', await proof('08000000702', 'access'));
  expect(r.status).toBe(200);
  expect(r.body.records).toHaveLength(1);
  const rec = r.body.records[0];
  expect(rec).toMatchObject({ id: String(f._id), name: 'Ada Farmer', state: 'Benue', lga: 'Vandeikya', crop: 'Yam', reportedAreaHa: 2, status: 'pending_review', locationShared: true, confirmedInField: false, canEdit: true, pendingCorrection: null,
    inclusion: { gender: 'female' }, consent: { status: 'valid', partnerSharing: true } });
  const text = JSON.stringify(rec);
  for (const leak of ['reviewNote', 'evidence', 'enrichment', 'registeredBy', 'programmeRequested', '"lat"', '"lng"', '+2348000000702', 'sourceRef']) expect(text).not.toContain(leak);
});

test('a phone with no record gets an empty list, and the code request looked the same either way', async () => {
  const known = await farmer('08000000703');
  await resetCooldown();
  const a = await request(app).post('/v1/public/otp/request').send({ phone: '08000000703', purpose: 'access' });
  const b = await request(app).post('/v1/public/otp/request').send({ phone: '08000000704', purpose: 'access' });
  expect(a.status).toBe(202); expect(b.status).toBe(202);
  expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
  const r = await mine('08000000704', await proof('08000000704', 'access'));
  expect(r.body.records).toEqual([]);
  expect(known).toBeTruthy();
});

test('two farmers on one phone both appear', async () => {
  await farmer('08000000705'); await farmer('08000000705', { over: { name: 'Bola Farmer' } });
  const r = await mine('08000000705', await proof('08000000705', 'access'));
  expect(r.body.records.map((x) => x.name).sort()).toEqual(['Ada Farmer', 'Bola Farmer']);
});

test('before approval every correction applies at once, and the audit trail keeps no personal values', async () => {
  const f = await farmer('08000000706');
  const pr = await proof('08000000706', 'access');
  const r = await fix(f._id, '08000000706', pr, { name: 'Adaeze Farmer', lga: 'Gwer West', ward: 'Ward 4', crop: 'Rice', reportedAreaHa: 3.5 });
  expect(r.status).toBe(200);
  expect(r.body.awaitingApproval).toEqual([]);
  expect(r.body.record).toMatchObject({ name: 'Adaeze Farmer', lga: 'Gwer West', ward: 'Ward 4', crop: 'Rice', reportedAreaHa: 3.5 });
  const row = await Farmer.findById(f._id).lean();
  expect(row.status).toBe('pending_review');
  const logs = await AuditLog.find({ entityId: String(f._id), action: { $in: ['farmer.updated', 'farmer.self_corrected'] } }).lean();
  expect(logs.map((l) => l.action).sort()).toEqual(['farmer.self_corrected', 'farmer.updated']);
  expect(logs.every((l) => !l.actorId)).toBe(true); // made by the farmer, not by staff
  expect(JSON.stringify(logs)).not.toMatch(/Adaeze/);
});

test('after approval, name and area wait for a data manager; the rest applies at once; partners see nothing new until approved', async () => {
  const f = await farmer('08000000707', { approve: true });
  const pr = await proof('08000000707', 'access');
  const r = await fix(f._id, '08000000707', pr, { name: 'Adaeze Farmer', lga: 'Gwer West', crop: 'Cassava', ward: 'Ward 2' });
  expect(r.status).toBe(200);
  expect(r.body.applied.sort()).toEqual(['crop', 'ward']);
  expect(r.body.awaitingApproval.sort()).toEqual(['lga', 'name']);
  expect(r.body.record.name).toBe('Ada Farmer'); // not changed yet
  expect(r.body.record.pendingCorrection).toMatchObject({ name: 'Adaeze Farmer', lga: 'Gwer West' });
  const seen = await verify('08000000707');
  expect(seen.body.location.lga).toBe('Vandeikya');
  expect(seen.body.crop).toBe('Cassava'); // an uncontroversial detail is live

  const queue = await request(app).get('/v1/farmers').set('Authorization', `Bearer ${manager}`).query({ pendingCorrection: true });
  expect(queue.body.total).toBe(1);
  const ok = await request(app).post(`/v1/farmers/${f._id}/correction-review`).set('Authorization', `Bearer ${manager}`).send({ decision: 'approve' });
  expect(ok.status).toBe(200);
  expect(ok.body).toMatchObject({ name: 'Adaeze Farmer', lga: 'Gwer West', pendingCorrection: null });
  expect((await verify('08000000707')).body.location.lga).toBe('Gwer West');
  expect(await AuditLog.countDocuments({ action: 'farmer.correction.approved' })).toBe(1);
  // nothing left to review
  expect((await request(app).post(`/v1/farmers/${f._id}/correction-review`).set('Authorization', `Bearer ${manager}`).send({ decision: 'approve' })).status).toBe(409);
});

test('a data manager can turn a correction down, and the record stays as it was', async () => {
  const f = await farmer('08000000708', { approve: true });
  await fix(f._id, '08000000708', await proof('08000000708', 'access'), { lga: 'Gwer West' });
  const no = await request(app).post(`/v1/farmers/${f._id}/correction-review`).set('Authorization', `Bearer ${manager}`).send({ decision: 'reject' });
  expect(no.body).toMatchObject({ lga: 'Vandeikya', pendingCorrection: null });
  expect(await AuditLog.countDocuments({ action: 'farmer.correction.rejected' })).toBe(1);
});

test('moving the farm pin or size undoes an earlier field confirmation: a farmer can never make a record "verified"', async () => {
  const f = await farmer('08000000709', { approve: true, over: { location: { lat: 7.3, lng: 9.0 } } });
  await request(app).post(`/v1/farmers/${f._id}/field-verification`).set('Authorization', `Bearer ${manager}`).send({ outcome: 'verified', method: 'site_visit' });
  expect((await verify('08000000709')).body.verificationStatus).toBe('verified');
  const r = await fix(f._id, '08000000709', await proof('08000000709', 'access'), { location: { lat: 7.31, lng: 9.01 } });
  expect(r.status).toBe(200);
  expect(r.body.record.confirmedInField).toBe(false);
  expect((await verify('08000000709')).body.verificationStatus).toBe('review_required');
  const farm = await Farm.findOne({ farmerId: f._id }).lean();
  expect(farm.location.source).toBe('farmer_pin');
});

test('nobody can open or change a record that is not on their phone, and the answer is the same as for a record that does not exist', async () => {
  const a = await farmer('08000000710'); const b = await farmer('08000000711');
  const pr = await proof('08000000710', 'access');
  const theirs = await fix(b._id, '08000000710', pr, { crop: 'Maize' });
  const missing = await fix('64b0000000000000000000aa', '08000000710', pr, { crop: 'Maize' });
  const junk = await fix('not-an-id', '08000000710', pr, { crop: 'Maize' });
  for (const r of [theirs, missing, junk]) { expect(r.status).toBe(404); expect(r.body.errorCode).toBe('RECORD_NOT_FOUND'); }
  expect(theirs.body.message).toBe(missing.body.message);
  expect((await Farm.findOne({ farmerId: b._id })).crop).toBe('Yam');
  const w = await request(app).post(`/v1/public/my-records/${b._id}/consent-withdrawal`).send({ phone: '08000000710', phoneProof: pr });
  expect(w.status).toBe(404);
  expect(a).toBeTruthy();
});

test('personal documents and photos are refused, and an empty correction is refused', async () => {
  const f = await farmer('08000000712');
  const pr = await proof('08000000712', 'access');
  expect((await fix(f._id, '08000000712', pr, { bvn: '12345678901' })).status).toBe(400);
  expect((await fix(f._id, '08000000712', pr, { dateOfBirth: '1980-01-01', crop: 'Rice' })).status).toBe(400);
  expect((await fix(f._id, '08000000712', pr, {})).status).toBe(400);
});

test('a farmer can withdraw consent; the record disappears for partners and can no longer be edited online', async () => {
  const f = await farmer('08000000713', { approve: true });
  expect((await verify('08000000713')).status).toBe(200);
  const pr = await proof('08000000713', 'access');
  const w = await request(app).post(`/v1/public/my-records/${f._id}/consent-withdrawal`).send({ phone: '08000000713', phoneProof: pr, reason: 'I changed my mind' });
  expect(w.status).toBe(200);
  expect(w.body.record).toMatchObject({ consent: { status: 'withdrawn' }, canEdit: false });
  expect((await verify('08000000713')).status).toBe(404);
  expect((await request(app).post(`/v1/public/my-records/${f._id}/consent-withdrawal`).send({ phone: '08000000713', phoneProof: pr })).status).toBe(409);
  expect((await fix(f._id, '08000000713', pr, { crop: 'Rice' })).body.errorCode).toBe('CONSENT_WITHDRAWN');
  const log = await AuditLog.findOne({ action: 'farmer.consent.withdrawn' }).lean();
  expect(log.actorId).toBeUndefined();
  expect(JSON.stringify(log)).not.toMatch(/changed my mind/);
});

test('a rejected record is shown but cannot be changed online', async () => {
  const f = await farmer('08000000714');
  await request(app).post(`/v1/farmers/${f._id}/review`).set('Authorization', `Bearer ${manager}`).send({ decision: 'reject' });
  const pr = await proof('08000000714', 'access');
  expect((await mine('08000000714', pr)).body.records[0]).toMatchObject({ status: 'rejected', canEdit: false });
  expect((await fix(f._id, '08000000714', pr, { crop: 'Rice' })).status).toBe(409);
});

test('in OTP test mode only test records can be opened, so real farmers are never exposed by the fixed code', async () => {
  const real = await farmer('08000000715'); // made in live mode: not a test record
  appEnv.otp.mode = 'test'; appEnv.otp.testCode = '123456';
  try {
    await resetCooldown();
    await request(app).post('/v1/public/otp/request').send({ phone: '08000000715', purpose: 'access' });
    const v = await request(app).post('/v1/public/otp/verify').send({ phone: '08000000715', purpose: 'access', code: '123456' });
    const r = await mine('08000000715', v.body.phoneProof);
    expect(r.body.records).toEqual([]);
    expect((await fix(real._id, '08000000715', v.body.phoneProof, { crop: 'Rice' })).status).toBe(404);
    await Farmer.updateOne({ _id: real._id }, { $set: { isSynthetic: true } });
    expect((await mine('08000000715', v.body.phoneProof)).body.records).toHaveLength(1);
  } finally { appEnv.otp.mode = 'live'; }
});
