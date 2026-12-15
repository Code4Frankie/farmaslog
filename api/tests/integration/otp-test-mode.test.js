import request from 'supertest';
import { spawnSync } from 'node:child_process';
import { env } from '../../src/config/env.js';
import { Otp } from '../../src/models/Otp.js';
import { Farmer } from '../../src/models/Farmer.js';
import { AuditLog } from '../../src/models/AuditLog.js';
import { outbox } from '../../src/services/sms.service.js';
import { startTestEnv } from '../helpers/setup.js';

// OTP test mode: for trying the whole sign-up without an SMS provider. Nothing is sent, one fixed code works, and the records
// it creates are flagged as test data. These tests switch the mode on for the running process and put it back afterwards.
let testEnv, app;
const PHONE = '08000000601';
const reqOtp = (phone = PHONE) => request(app).post('/v1/public/otp/request').send({ phone, purpose: 'register' });
const check = (code, phone = PHONE) => request(app).post('/v1/public/otp/verify').send({ phone, purpose: 'register', code });

beforeAll(async () => { testEnv = await startTestEnv(); app = testEnv.app; });
afterAll(() => testEnv?.stop());
beforeEach(async () => { outbox.length = 0; await Otp.deleteMany({}); await AuditLog.deleteMany({}); env.otp.mode = 'test'; env.otp.testCode = '123456'; });
afterEach(() => { env.otp.mode = 'live'; });

test('sends no text message, and tells the form it is in test mode', async () => {
  const r = await reqOtp();
  expect(r.status).toBe(202);
  expect(r.body).toMatchObject({ status: 'sent_if_valid', testMode: true });
  expect(r.body.testHint).toMatch(/123456/);
  expect(outbox).toHaveLength(0);
});

test('the fixed code gives a phone proof; a wrong code does not', async () => {
  await reqOtp();
  expect((await check('654321')).status).toBe(400);
  const ok = await check('123456');
  expect(ok.status).toBe(200);
  expect(ok.body.phoneProof).toBeTruthy();
});

test('the normal limits still apply (tries are limited, the code is single use)', async () => {
  await reqOtp();
  expect((await check('123456')).status).toBe(200);
  expect((await check('123456')).status).toBe(400);
  await Otp.deleteMany({});
  await reqOtp('08000000602');
  for (let i = 0; i < env.otp.maxAttempts; i += 1) await check('000000', '08000000602');
  expect((await check('123456', '08000000602')).status).toBe(400);
});

test('a self-registration made in test mode is flagged as test data', async () => {
  await reqOtp('08000000603');
  const { phoneProof } = (await check('123456', '08000000603')).body;
  const r = await request(app).post('/v1/public/registrations').send({
    phoneProof, name: 'Test Mode Farmer', phone: '08000000603', state: 'Benue', lga: 'Vandeikya', crop: 'Yam', reportedAreaHa: 1,
    consent: { given: true, wordingVersion: 'consent-v1-draft', language: 'en', partnerSharing: true },
  });
  expect(r.status).toBe(202);
  const farmer = await Farmer.findOne({ sourceRef: `self:${r.body.reference}` });
  expect(farmer.isSynthetic).toBe(true);
});

test('the audit trail shows which codes were issued and used in test mode', async () => {
  await reqOtp('08000000604'); await check('123456', '08000000604');
  const logs = await AuditLog.find({ action: { $in: ['otp.requested', 'otp.verified'] }, 'changes.mode': 'test' }).lean();
  expect(logs.map((l) => l.action).sort()).toEqual(expect.arrayContaining(['otp.requested', 'otp.verified']));
});

test('live mode is unchanged: a real message goes out and the answer has no test fields', async () => {
  env.otp.mode = 'live';
  const r = await reqOtp('08000000605');
  expect(r.body).toEqual({ status: 'sent_if_valid', resendAfterSeconds: env.otp.resendSeconds });
  expect(outbox).toHaveLength(1);
});

test('health says when the deployment is in test mode', async () => {
  expect((await request(app).get('/health')).body).toEqual({ status: 'ok', otpMode: 'test' });
  env.otp.mode = 'live';
  expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
});

describe('the production guard', () => {
  const run = (extra) => spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/config/env.js'); console.log('loaded')"], {
    cwd: new URL('../..', import.meta.url).pathname,
    env: { PATH: process.env.PATH, NODE_ENV: 'production', MONGODB_URI: 'mongodb://x/x', JWT_SECRET: 'x'.repeat(40), LOOKUP_HMAC_SECRET: 'y'.repeat(40), OTP_MODE: 'test', ...extra },
    encoding: 'utf8',
  });
  test('refuses to start in production with test mode on, unless explicitly allowed', () => {
    const blocked = run({});
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toMatch(/ALLOW_TEST_OTP/);
    expect(run({ ALLOW_TEST_OTP: 'true' }).stdout).toMatch(/loaded/);
  });
  test('the test code must be six digits', () => {
    expect(run({ ALLOW_TEST_OTP: 'true', OTP_TEST_CODE: '12' }).stderr).toMatch(/OTP_TEST_CODE/);
  });
});
