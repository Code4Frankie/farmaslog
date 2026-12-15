import fs from 'node:fs';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { env } from '../../src/config/env.js';
import { User } from '../../src/models/User.js';
import { startTestEnv, makeUser, login, makePartnerKey } from '../helpers/setup.js';
import authRoutes from '../../src/routes/auth.routes.js';
import verifyRoutes from '../../src/routes/verify.routes.js';
import farmerRoutes from '../../src/routes/farmer.routes.js';
import accessRoutes from '../../src/routes/access.routes.js';
import adminRoutes from '../../src/routes/admin.routes.js';
import webhookRoutes from '../../src/routes/webhook.routes.js';
import referenceRoutes from '../../src/routes/reference.routes.js';
import meRoutes from '../../src/routes/me.routes.js';
import staffRoutes from '../../src/routes/staff.routes.js';
import publicRoutes from '../../src/routes/public.routes.js';
import agentRoutes from '../../src/routes/agent.routes.js';
import contentRoutes from '../../src/routes/content.routes.js';

/**
 * ACCESS-CONTROL MATRIX
 * Every route in the API is listed below with who may call it. The tests then:
 *   1. fail if a route exists that is not listed (a new route must get a rule), or a listed route no longer exists;
 *   2. call every staff route with no sign-in: must be 401;
 *   3. call every staff route as every role that is NOT allowed: must be 403 (never a 2xx, never a 5xx);
 *   4. call the safe (GET) routes as the allowed roles: must not be turned away;
 *   5. try forged, expired, disabled and wrong-kind credentials.
 * Calls that change data are only made as roles that must be refused; what allowed roles can do is covered by the feature tests.
 */
const SA = 'super_admin', DM = 'data_manager', FA = 'field_agent', PV = 'partner_verifier', FI = 'finance', AU = 'auditor';
const ALL_ROLES = [SA, DM, FA, PV, FI, AU];

// Where each router file is mounted in app.js. A router file that is not listed here fails the test.
const MOUNTS = {
  'auth.routes.js': ['/v1/auth', authRoutes], 'verify.routes.js': ['/v1/verify', verifyRoutes], 'farmer.routes.js': ['/v1/farmers', farmerRoutes],
  'access.routes.js': ['/v1', accessRoutes], 'admin.routes.js': ['/v1', adminRoutes], 'content.routes.js': ['/v1', contentRoutes],
  'webhook.routes.js': ['/v1/webhooks', webhookRoutes], 'reference.routes.js': ['/v1/reference', referenceRoutes], 'me.routes.js': ['/v1/me', meRoutes],
  'staff.routes.js': ['/v1/staff', staffRoutes], 'public.routes.js': ['/v1/public', publicRoutes], 'agent.routes.js': ['/v1/agent', agentRoutes],
};

const PUBLIC = { kind: 'public' };            // open on purpose; writes are guarded by a phone proof or a captcha, not by sign-in
const SIGNED = { kind: 'signature' };         // third-party webhook, guarded by a signature
const APIKEY = { kind: 'apikey' };            // partners' API key, not a staff sign-in
const J = (roles, extra = {}) => ({ kind: 'jwt', roles, ...extra });
const ANY = J(ALL_ROLES);
const SA_ONLY = J([SA]);
const READ_STAFF = J([SA, DM, AU]);
const LOGS = J([SA, FI, AU, PV]);

const MATRIX = {
  // sign-in and sign-up
  'POST /v1/auth/login': PUBLIC, 'POST /v1/auth/signup': PUBLIC, 'POST /v1/auth/agent-signup': PUBLIC,
  'GET /v1/auth/me': ANY, 'POST /v1/auth/change-password': ANY,
  // farmers, public side (each needs a phone proof or captcha)
  'POST /v1/public/otp/request': PUBLIC, 'POST /v1/public/otp/verify': PUBLIC, 'POST /v1/public/registrations': PUBLIC,
  'POST /v1/public/my-records': PUBLIC, 'PATCH /v1/public/my-records/:id': PUBLIC, 'POST /v1/public/my-records/:id/consent-withdrawal': PUBLIC,
  'GET /v1/reference/areas': PUBLIC, 'GET /v1/reference/consent': PUBLIC, 'GET /v1/reference/pages/:slug': PUBLIC,
  'POST /v1/webhooks/paystack': SIGNED,
  'GET /v1/verify': APIKEY,
  // farmers, staff side
  'POST /v1/farmers': J([SA, DM, FA]), 'POST /v1/farmers/sync': J([SA, DM, FA]),
  'GET /v1/farmers': J([SA, DM, FA, AU]), 'GET /v1/farmers/export.csv': J([SA, DM]), 'GET /v1/farmers/:id': J([SA, DM, FA, AU]),
  'PATCH /v1/farmers/:id': J([SA, DM]), 'POST /v1/farmers/:id/review': J([SA, DM]), 'POST /v1/farmers/:id/correction-review': J([SA, DM]),
  'POST /v1/farmers/:id/confirm-real': J([SA, DM, FA]), 'POST /v1/farmers/:id/field-verification': J([SA, DM, FA]),
  'POST /v1/farmers/:id/consent-withdrawal': J([SA, DM, FA]), 'POST /v1/farmers/:id/reconsent': J([SA, DM, FA]),
  'POST /v1/farmers/:id/enrich': J([SA, DM]), 'POST /v1/farmers/:id/files': J([SA, DM, FA]),
  // an agent may only open files of records they registered, so "allowed" is not asserted here
  'GET /v1/farmers/:id/files/:fileId': J([SA, DM, FA], { skipAllowed: true }),
  'GET /v1/agent/summary': J([FA]), 'GET /v1/agent/visits': J([FA]),
  // partners and keys
  'POST /v1/partners': SA_ONLY, 'GET /v1/partners': SA_ONLY, 'POST /v1/partners/:partnerId/reject': SA_ONLY, 'POST /v1/partners/:partnerId/approve': SA_ONLY,
  'POST /v1/users': SA_ONLY, 'POST /v1/partners/:partnerId/api-keys': SA_ONLY, 'GET /v1/partners/:partnerId/api-keys': SA_ONLY,
  'POST /v1/api-keys/:keyId/revoke': SA_ONLY, 'POST /v1/api-keys/:keyId/rotate': SA_ONLY,
  'GET /v1/me/api-keys': J([PV]), 'POST /v1/me/api-keys': J([PV]), 'POST /v1/me/api-keys/:id/revoke': J([PV]),
  // team
  'GET /v1/staff': SA_ONLY, 'POST /v1/staff': SA_ONLY, 'POST /v1/staff/:id/reset-password': SA_ONLY,
  'POST /v1/staff/:id/approve': SA_ONLY, 'POST /v1/staff/:id/reject': SA_ONLY, 'POST /v1/staff/:id/status': SA_ONLY,
  // reports and logs
  'GET /v1/usage': LOGS, 'GET /v1/verification-logs': LOGS, 'GET /v1/audit-logs': J([SA, AU]),
  'GET /v1/admin/inclusion-stats': READ_STAFF, 'GET /v1/admin/consent-details': READ_STAFF, 'PUT /v1/admin/consent-details': SA_ONLY,
  // consent wording and website pages
  'GET /v1/admin/consent-texts': READ_STAFF, 'POST /v1/admin/consent-texts': SA_ONLY, 'GET /v1/admin/consent-texts/:version': READ_STAFF,
  'PUT /v1/admin/consent-texts/:version/:language': SA_ONLY, 'DELETE /v1/admin/consent-texts/:version/:language': SA_ONLY,
  'DELETE /v1/admin/consent-texts/:version': SA_ONLY, 'POST /v1/admin/consent-texts/:version/publish': SA_ONLY,
  'GET /v1/admin/pages': READ_STAFF, 'GET /v1/admin/pages/:slug': READ_STAFF, 'PUT /v1/admin/pages/:slug': SA_ONLY, 'POST /v1/admin/pages/:slug/publish': SA_ONLY,
};

const joinPath = (prefix, p) => `${prefix}${p === '/' ? '' : p}`;
function discover() {
  const found = new Set();
  for (const [prefix, router] of Object.values(MOUNTS)) {
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const p of [].concat(layer.route.path)) for (const m of Object.keys(layer.route.methods)) found.add(`${m.toUpperCase()} ${joinPath(prefix, p)}`);
    }
  }
  return found;
}

const fakeId = '64b0000000000000000000aa';
let testEnv, app, farmerId;
const tokens = {};
const call = (method, path, token) => {
  let r = request(app)[method.toLowerCase()](path);
  if (token) r = r.set('Authorization', `Bearer ${token}`);
  return method === 'GET' ? r : r.set('Content-Type', 'application/json').send('{}');
};
const concrete = (path) => path
  .replace('/v1/farmers/:id', `/v1/farmers/${farmerId}`)
  .replace(':partnerId', fakeId).replace(':keyId', fakeId).replace(':fileId', fakeId).replace(':id', fakeId)
  .replace(':version', 'consent-v1-draft').replace(':language', 'en').replace(':slug', 'privacy');
const split = (key) => { const i = key.indexOf(' '); return [key.slice(0, i), key.slice(i + 1)]; };
const jwtRoutes = Object.entries(MATRIX).filter(([, v]) => v.kind === 'jwt');
const sign = (sub, secret = env.jwtSecret, exp = Math.floor(Date.now() / 1000) + 3600) => jwt.sign({ sub: String(sub), exp }, secret, { algorithm: 'HS256' });

beforeAll(async () => {
  testEnv = await startTestEnv(); app = testEnv.app;
  const { partner } = await makePartnerKey();
  for (const role of ALL_ROLES) {
    const u = await makeUser(role, `${role}@m.test`, role === PV ? partner._id : undefined);
    if (role === FA) { u.state = 'Benue'; u.lga = 'Vandeikya'; await u.save(); }
    tokens[role] = await login(app, `${role}@m.test`);
  }
  // A real record inside the agent's patch, so a route that loads the record first still reaches its role check.
  const r = await request(app).post('/v1/farmers').set('Authorization', `Bearer ${tokens[DM]}`).send({
    name: 'Matrix Farmer', phone: '08000009001', state: 'Benue', lga: 'Vandeikya', isSynthetic: true,
    consent: { given: true, wordingVersion: 'consent-v1-draft', language: 'en', method: 'agent_checkbox', partnerSharing: true },
    farm: { crop: 'Maize', reportedAreaHa: 1 },
  });
  expect(r.status).toBe(201);
  farmerId = r.body.id;
});
afterAll(() => testEnv?.stop());

describe('the list of routes is complete', () => {
  test('every route file is mounted and listed in this test', () => {
    const files = fs.readdirSync(new URL('../../src/routes/', import.meta.url)).filter((f) => f.endsWith('.js'));
    expect(files.sort()).toEqual(Object.keys(MOUNTS).sort());
  });
  test('every route has an access rule here, and every rule here is a real route', () => {
    const found = discover();
    const unlisted = [...found].filter((k) => !MATRIX[k]);
    const stale = Object.keys(MATRIX).filter((k) => !found.has(k));
    expect({ unlisted, stale }).toEqual({ unlisted: [], stale: [] });
  });
});

describe('staff routes need a sign-in', () => {
  test.each(jwtRoutes.map(([k]) => k))('%s: no sign-in is refused with 401', async (key) => {
    const [method, path] = split(key);
    const r = await call(method, concrete(path));
    expect(r.status).toBe(401);
  });
});

describe('a role that is not allowed is refused', () => {
  const cases = jwtRoutes.flatMap(([key, rule]) => ALL_ROLES.filter((r) => !rule.roles.includes(r)).map((role) => [key, role]));
  test.each(cases)('%s as %s is refused with 403', async (key, role) => {
    const [method, path] = split(key);
    const r = await call(method, concrete(path), tokens[role]);
    expect({ status: r.status, code: r.body?.errorCode }).toEqual({ status: 403, code: 'FORBIDDEN' });
  });
});

describe('an allowed role is not turned away (read-only routes)', () => {
  const cases = jwtRoutes.filter(([key, rule]) => key.startsWith('GET ') && !rule.skipAllowed).flatMap(([key, rule]) => rule.roles.map((role) => [key, role]));
  test.each(cases)('%s as %s is let in', async (key, role) => {
    const [method, path] = split(key);
    const r = await call(method, concrete(path), tokens[role]);
    expect([401, 403]).not.toContain(r.status);
    expect(r.status).toBeLessThan(500);
  });
});

describe('public routes only take what they should', () => {
  const writes = Object.entries(MATRIX).filter(([k, v]) => v.kind === 'public' && !k.startsWith('GET '));
  test.each(writes.map(([k]) => k))('%s with nothing sent is refused as a bad request, never accepted', async (key) => {
    const [method, path] = split(key);
    const r = await call(method, concrete(path));
    expect(r.status).toBe(400);
  });
  test('the public reads answer without a sign-in and never fail', async () => {
    for (const p of ['/v1/reference/areas', '/v1/reference/consent', '/v1/reference/pages/privacy', '/health']) {
      const r = await request(app).get(p);
      expect([401, 403]).not.toContain(r.status);
      expect(r.status).toBeLessThan(500);
    }
  });
  test('the health check says nothing about the database or the people in it', async () => {
    const r = await request(app).get('/health');
    expect(Object.keys(r.body).every((k) => ['status', 'otpMode'].includes(k))).toBe(true);
  });
});

describe('the webhook and the partner API are not staff sign-ins', () => {
  test('a webhook without a valid signature is refused', async () => {
    const none = await request(app).post('/v1/webhooks/paystack').set('Content-Type', 'application/json').send('{"event":"charge.success"}');
    const wrong = await request(app).post('/v1/webhooks/paystack').set('Content-Type', 'application/json').set('x-paystack-signature', 'deadbeef').send('{"event":"charge.success"}');
    expect([none.status, wrong.status]).toEqual([401, 401]);
  });
  test('the verify endpoint refuses no key, and refuses a staff sign-in token used as a key', async () => {
    expect((await request(app).get('/v1/verify?phone=08000009001')).status).toBe(401);
    for (const role of ALL_ROLES) expect((await request(app).get('/v1/verify?phone=08000009001').set('Authorization', `Bearer ${tokens[role]}`)).status).toBe(401);
  });
  test('a partner API key is refused on staff routes', async () => {
    const { fullKey } = await makePartnerKey();
    for (const [key] of jwtRoutes.slice(0, 12)) {
      const [method, path] = split(key);
      expect((await call(method, concrete(path), fullKey)).status).toBe(401);
    }
  });
});

describe('forged and unusable staff tokens', () => {
  const route = ['GET', '/v1/farmers'];
  test('a token signed with the wrong secret, with no signature, or expired is refused', async () => {
    const forged = sign(farmerId, 'x'.repeat(40));
    const dm = await User.findOne({ email: `${DM}@m.test` });
    const wrong = sign(dm._id, 'not-the-real-secret-at-all-not-the-real-secret');
    const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: String(dm._id) })).toString('base64url')}.`;
    const expired = sign(dm._id, env.jwtSecret, Math.floor(Date.now() / 1000) - 60);
    for (const t of [forged, wrong, unsigned, expired, 'garbage']) expect((await call(...route, t)).status).toBe(401);
  });
  test('a token for a disabled person stops working at once', async () => {
    const u = await makeUser(DM, 'gone@m.test');
    const t = await login(app, 'gone@m.test');
    expect((await call(...route, t)).status).toBe(200);
    await User.updateOne({ _id: u._id }, { status: 'disabled' });
    expect((await call(...route, t)).status).toBe(401);
  });
  test('a person on a temporary password can only see their own details and change the password', async () => {
    const u = await makeUser(DM, 'temp@m.test');
    const t = await login(app, 'temp@m.test');
    await User.updateOne({ _id: u._id }, { mustChangePassword: true });
    const blocked = await call(...route, t);
    expect({ s: blocked.status, c: blocked.body.errorCode }).toEqual({ s: 403, c: 'PASSWORD_CHANGE_REQUIRED' });
    expect((await call('GET', '/v1/auth/me', t)).status).toBe(200);
  });
  test('a role cannot be raised by editing the token: the role is read from the database, not the token', async () => {
    const fi = await User.findOne({ email: `${FI}@m.test` });
    const t = jwt.sign({ sub: String(fi._id), role: SA }, env.jwtSecret, { algorithm: 'HS256', expiresIn: '1h' });
    const r = await call('GET', '/v1/audit-logs', t);
    expect(r.status).toBe(403);
  });
});

describe('unknown routes', () => {
  test('answer with a plain JSON 404 and no internal details', async () => {
    const r = await request(app).get('/v1/does-not-exist');
    expect(r.status).toBe(404);
    expect(r.headers['content-type']).toMatch(/json/);
    expect(JSON.stringify(r.body)).not.toMatch(/stack|node_modules|at \w+ \(/);
  });
});
