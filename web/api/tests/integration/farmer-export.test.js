import request from 'supertest';
import { Farmer } from '../../src/models/Farmer.js';
import { Farm } from '../../src/models/Farm.js';
import { AuditLog } from '../../src/models/AuditLog.js';
import { registerFarmer } from '../../src/services/farmer.service.js';
import { startTestEnv, makeUser, login, makePartnerKey } from '../helpers/setup.js';

let testEnv, app, manager, agent, auditor, partner;
const consent = { given: true, wordingVersion: 'consent-v1-draft', language: 'en', method: 'agent_checkbox', partnerSharing: true };
const make = (over = {}) => registerFarmer({ name: 'Ada Farmer', phone: '08000000801', state: 'Benue', lga: 'Vandeikya', consent, farm: { crop: 'Yam', reportedAreaHa: 2 }, source: 'field_agent', ...over }, { actor: null });
const get = (token, q = '') => request(app).get(`/v1/farmers/export.csv${q}`).set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
  testEnv = await startTestEnv(); app = testEnv.app;
  await makeUser('data_manager', 'dm@e.test'); manager = await login(app, 'dm@e.test');
  await makeUser('auditor', 'au@e.test'); auditor = await login(app, 'au@e.test');
  const a = await makeUser('field_agent', 'ag@e.test'); a.state = 'Benue'; a.lga = 'Vandeikya'; await a.save(); agent = await login(app, 'ag@e.test');
  const { partner: p, fullKey } = await makePartnerKey(); partner = fullKey; expect(p).toBeTruthy();
});
afterAll(() => testEnv?.stop());
beforeEach(async () => { await Farmer.deleteMany({}); await Farm.deleteMany({}); await AuditLog.deleteMany({}); });

test('a data manager downloads a CSV with a header, one row per farmer, and the test marker', async () => {
  await make(); await make({ name: 'Bola Test', phone: '08000000802', isSynthetic: true });
  const r = await get(manager);
  expect(r.status).toBe(200);
  expect(r.headers['content-type']).toMatch(/text\/csv/);
  expect(r.headers['content-disposition']).toMatch(/attachment; filename="farmaslog-farmers-/);
  const lines = r.text.replace(/^\uFEFF/, '').trim().split('\r\n');
  expect(lines[0]).toMatch(/^farmaslog_id,name,phone,/);
  expect(lines[0]).toMatch(/test_record$/);
  expect(lines).toHaveLength(3);
  const ada = lines.find((l) => l.includes('Ada Farmer')); const bola = lines.find((l) => l.includes('Bola Test'));
  expect(ada).toMatch(/,\+2348000000801,/); expect(ada).toMatch(/,Yam,2,/); expect(ada.endsWith(',no')).toBe(true);
  expect(bola.endsWith(',yes')).toBe(true);
  expect(r.headers['x-row-count']).toBe('2');
});

test('filters narrow the file, and nothing internal is in it', async () => {
  await make({ programmeRequested: 'SECRET-PROGRAMME' }); await make({ name: 'Bola Farmer', phone: '08000000803', state: 'Kano', lga: 'Nasarawa' });
  expect((await get(manager, '?state=Kano')).text).not.toContain('Ada Farmer');
  expect((await get(manager, '?state=Kano')).headers['x-row-count']).toBe('1');
  const all = (await get(manager)).text;
  expect(all).not.toContain('SECRET-PROGRAMME');
  expect((await get(manager, '?status=nonsense')).status).toBe(400);
});

test('a name that looks like a spreadsheet formula is quoted, and commas are kept inside the cell', async () => {
  await make({ name: '=HYPERLINK("http://x","click")', community: 'Ihugh, Vandeikya' });
  const t = (await get(manager)).text;
  expect(t).toContain('"\'=HYPERLINK(""http://x"",""click"")"');
  expect(t).toContain('"Ihugh, Vandeikya"');
});

test('only a data manager or super admin can download; the audit log keeps counts, not people', async () => {
  await make();
  expect((await get(agent)).status).toBe(403);
  expect((await get(auditor)).status).toBe(403);
  expect((await request(app).get('/v1/farmers/export.csv')).status).toBe(401);
  expect((await request(app).get('/v1/farmers/export.csv').set('Authorization', `Bearer ${partner}`)).status).toBeGreaterThanOrEqual(401);
  await get(manager, '?state=Benue');
  const log = await AuditLog.findOne({ action: 'farmers.exported' }).lean();
  expect(log.changes).toMatchObject({ filters: ['state'], count: 1, truncated: false });
  expect(JSON.stringify(log)).not.toMatch(/Ada|0800000/);
});

test('a test record becomes real when a data manager or an agent in the patch confirms it; only the flag changes', async () => {
  const { farmer: f } = await make({ isSynthetic: true });
  await Farmer.updateOne({ _id: f._id }, { $set: { status: 'active', farmaslogId: 'FL-TESTTEST' } });
  const ag = await request(app).post(`/v1/farmers/${f._id}/confirm-real`).set('Authorization', `Bearer ${agent}`).send({});
  expect(ag.status).toBe(200);
  expect(ag.body.isSynthetic).toBe(false);
  const row = await Farmer.findById(f._id).lean();
  expect(row).toMatchObject({ isSynthetic: false, status: 'active', consentStatus: 'valid' });
  expect((await request(app).post(`/v1/farmers/${f._id}/confirm-real`).set('Authorization', `Bearer ${manager}`).send({})).body.errorCode).toBe('NOT_A_TEST_RECORD');
  const log = await AuditLog.findOne({ action: 'farmer.test_flag_cleared' }).lean();
  expect(log.actorRole).toBe('field_agent');
  expect(await get(manager).then((r) => r.text.split('\r\n').find((l) => l.includes('Ada')).endsWith(',no'))).toBe(true);
  expect((await request(app).post(`/v1/farmers/${f._id}/confirm-real`).set('Authorization', `Bearer ${auditor}`).send({})).status).toBe(403);
});
