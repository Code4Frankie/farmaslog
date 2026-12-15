import request from 'supertest';
import { spawnSync } from 'node:child_process';
import { env } from '../../src/config/env.js';
import { Otp } from '../../src/models/Otp.js';
import { Farmer } from '../../src/models/Farmer.js';
import { AuditLog } from '../../src/models/AuditLog.js';
import { outbox } from '../../src/services/sms.service.js';
import { startTestEnv } from '../helpers/setup.js';

// OTP screen mode: no SMS provider yet, so the registration code is shown on the page. It proves nothing about who owns the phone,
// so records are marked phoneCheck "on_screen". Looking at a record by phone number ("access") never uses it.
let testEnv, app;
const reqOtp = (phone, purpose = 'register') => request(app).post('/v1/public/otp/request').send({ phone, purpose });
const check = (phone, code, purpose = 'register') => request(app).post('/v1/public/otp/verify').send({ phone, purpose, code });
const consent = { given: true, wordingVersion: 'consent-v1-draft', language: 'en', partnerSharing: true };
const resetCooldown = () => Otp.updateMany({}, { $set: { lastSentAt: new Date(Date.now() - 3600_000) } });

beforeAll(async () => { testEnv = await startTestEnv(); app = testEnv.app; });
afterAll(() => testEnv?.stop());
beforeEach(async () => { outbox.length = 0; await Otp.deleteMany({}); await Farmer.deleteMany({}); await AuditLog.deleteMany({}); env.otp.mode = 'screen'; });
afterEach(() => { env.otp.mode = 'live'; });

test('registration gets a random 6-digit code on the page and no text message goes out', async () => {
  const r = await reqOtp('08000000901');
  expect(r.status).toBe(202);
  expect(r.body).toMatchObject({ status: 'sent_if_valid', onScreen: true });
  expect(r.body.screenCode).toMatch(/^\d{6}$/);
  expect(outbox).toHaveLength(0);
  expect(r.body.testMode).toBeUndefined();
});

test('the code is different each time and only the shown code works', async () => {
  const a = (await reqOtp('08000000902')).body.screenCode;
  await resetCooldown();
  const b = (await reqOtp('08000000902')).body.screenCode;
  expect(a === b).toBe(false); // one in a million chance of a false failure
  expect((await check('08000000902', a)).status).toBe(400);
  const ok = await check('08000000902', b);
  expect(ok.status).toBe(200);
  expect(ok.body.phoneProof).toBeTruthy();
  expect((await check('08000000902', b)).status).toBe(400); // used once
});

test('limits still apply, and a repeat request inside the cooldown shows no code', async () => {
  const first = await reqOtp('08000000903');
  const again = await reqOtp('08000000903');
  expect(first.body.screenCode).toBeTruthy();
  expect(again.status).toBe(202);
  expect(again.body).toMatchObject({ onScreen: true });
  expect(again.body.screenCode).toBeUndefined();
});

test('looking at a record by phone ("access") never uses on-screen codes: it still needs a text message', async () => {
  const r = await reqOtp('08000000904', 'access');
  expect(r.body.screenCode).toBeUndefined();
  expect(r.body.onScreen).toBeUndefined();
  expect(r.status).toBe(202);
  expect(outbox).toHaveLength(1); // a real text message was sent instead (the test outbox)
});

test('a farmer registered with an on-screen code is a real record marked phone not confirmed', async () => {
  const code = (await reqOtp('08000000905')).body.screenCode;
  const { body: { phoneProof } } = await check('08000000905', code);
  const r = await request(app).post('/v1/public/registrations').send({ phoneProof, name: 'Ada Farmer', phone: '08000000905', state: 'Benue', lga: 'Vandeikya', crop: 'Yam', reportedAreaHa: 2, consent });
  expect(r.status).toBe(202);
  const f = await Farmer.findOne({ name: 'Ada Farmer' }).lean();
  expect(f).toMatchObject({ phoneCheck: 'on_screen', isSynthetic: false, status: 'pending_review' });
});

test('the audit trail marks screen-mode codes', async () => {
  const code = (await reqOtp('08000000906')).body.screenCode;
  await check('08000000906', code);
  const logs = await AuditLog.find({ action: { $in: ['otp.requested', 'otp.verified'] }, 'changes.mode': 'screen' }).lean();
  expect(logs).toHaveLength(2);
});

test('live mode is unchanged and /health shows the mode', async () => {
  expect((await request(app).get('/health')).body).toEqual({ status: 'ok', otpMode: 'screen' });
  env.otp.mode = 'live';
  expect((await request(app).get('/health')).body).toEqual({ status: 'ok' });
  const r = await reqOtp('08000000907');
  expect(r.body.screenCode).toBeUndefined();
});

describe('the production guard', () => {
  const run = (extra) => spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/config/env.js'); console.log('loaded')"], {
    cwd: new URL('../..', import.meta.url).pathname,
    env: { PATH: process.env.PATH, NODE_ENV: 'production', MONGODB_URI: 'mongodb://x/x', JWT_SECRET: 'x'.repeat(40), LOOKUP_HMAC_SECRET: 'y'.repeat(40), OTP_MODE: 'screen', ...extra },
    encoding: 'utf8',
  });
  test('refuses to start in production with screen mode on, unless explicitly allowed', () => {
    const blocked = run({});
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toMatch(/ALLOW_SCREEN_OTP/);
    expect(run({ ALLOW_SCREEN_OTP: 'true' }).stdout).toMatch(/loaded/);
  });
});
