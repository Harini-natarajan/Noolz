/**
 * NOOLZ admin security test suite.
 *
 * Runs the real Express app in-process against a THROWAWAY database
 * (`noolz_authtest_<random>` on the same MongoDB server) which is dropped at the end.
 * It never reads or modifies production collections.
 *
 *   npm run test:auth
 */
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '.env') });
process.env.NODE_ENV = 'test';

const { default: app } = await import('./app.js');
const { default: Admin } = await import('./models/Admin.js');
const { default: AdminSession } = await import('./models/AdminSession.js');
const { default: AuditLog } = await import('./models/AuditLog.js');

const TEST_DB = `noolz_authtest_${crypto.randomBytes(4).toString('hex')}`;
const PASSWORD = 'Correct-Horse-Battery-9';
const NEW_PASSWORD = 'Another-Strong-Pass-42';
const CSRF = { 'X-Requested-With': 'noolz-admin' };

await mongoose.connect(process.env.MONGO_URI, { dbName: TEST_DB });
console.log(`\nUsing throwaway database: ${TEST_DB}\n`);

const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;

let passed = 0;
let failed = 0;
const check = (cond, title) => {
  if (cond) { passed++; console.log(`  ✓ ${title}`); }
  else { failed++; console.error(`  ✗ FAILED: ${title}`); }
};

// Minimal cookie jar
const makeClient = () => {
  const jar = {};
  return {
    jar,
    async call(method, url, { body, headers = {}, token, raw } = {}) {
      const h = { ...headers };
      if (!raw && body !== undefined) h['Content-Type'] = 'application/json';
      if (token) h.Authorization = `Bearer ${token}`;
      const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
      if (cookie) h.Cookie = cookie;
      const res = await fetch(base + url, {
        method,
        headers: h,
        body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined,
      });
      const setCookies = res.headers.getSetCookie?.() || [];
      for (const sc of setCookies) {
        const [pair] = sc.split(';');
        const [name, ...rest] = pair.split('=');
        const value = rest.join('=');
        if (!value || /expires=thu, 01 jan 1970/i.test(sc)) delete jar[name];
        else jar[name] = value;
      }
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data, headers: res.headers, setCookies };
    },
  };
};

const login = (c, identifier = 'testadmin', password = PASSWORD) =>
  c.call('POST', '/auth/login', { body: { identifier, password } });

try {
  await Admin.create({ username: 'testadmin', email: 'test.admin@example.com', password: PASSWORD });

  // 1 ─────────────────────────────────────────────
  console.log('1. Valid admin login');
  const a = makeClient();
  const ok = await login(a);
  check(ok.status === 200 && ok.data.accessToken, 'valid credentials return an access token');
  check(!JSON.stringify(ok.data).includes(PASSWORD) && !ok.data.admin?.password, 'response contains no password data');
  const sc = ok.setCookies.find((s) => s.startsWith('noolz_rt='));
  check(sc && /HttpOnly/i.test(sc), 'refresh cookie is HttpOnly');
  check(sc && /SameSite=Strict/i.test(sc), 'refresh cookie is SameSite=Strict');
  check(sc && /Path=\/api\/auth/i.test(sc), 'refresh cookie is scoped to /api/auth');
  check(!JSON.stringify(ok.data).includes('refresh'), 'refresh token is never in the JSON body');
  const token1 = ok.data.accessToken;

  const stored = await Admin.findOne({ username: 'testadmin' }).select('+password').lean();
  check(stored.password.startsWith('$2') && stored.password !== PASSWORD, 'password stored as a bcrypt hash');

  // 2 / 3 ─────────────────────────────────────────
  console.log('\n2/3. Invalid password and invalid username');
  const bad1 = await login(makeClient(), 'testadmin', 'wrong-password-1');
  const bad2 = await login(makeClient(), 'nobody-here', 'wrong-password-2');
  check(bad1.status === 401 && bad2.status === 401, 'both return 401');
  check(bad1.data.message === bad2.data.message, 'identical generic message (no account enumeration)');

  const inj = await login(makeClient(), { $ne: null }, { $ne: null });
  check(inj.status === 400, 'NoSQL operator injection in login is rejected (400)');

  // 5 / 6 ─────────────────────────────────────────
  console.log('\n5/6. Protected API without / with bad tokens');
  const anon = makeClient();
  check((await anon.call('GET', '/stock/overview')).status === 401, 'no token → 401 (stock)');
  check((await anon.call('GET', '/hero-banners')).status === 401, 'no token → 401 (banners list)');
  check((await anon.call('POST', '/products', { body: {} })).status === 401, 'no token → 401 (create product)');
  check((await anon.call('DELETE', '/products/abc')).status === 401, 'no token → 401 (delete product)');
  check((await anon.call('GET', '/stock/overview', { token: 'garbage.token.value' })).status === 401, 'malformed token → 401');

  // 7 ─────────────────────────────────────────────
  console.log('\n7. Expired / forged tokens');
  const decoded = jwt.decode(token1);
  const common = { issuer: 'noolz-api', audience: 'noolz-admin', subject: decoded.sub };
  const expired = jwt.sign({ sid: decoded.sid }, process.env.JWT_ACCESS_SECRET, { ...common, expiresIn: -10 });
  const expRes = await anon.call('GET', '/auth/me', { token: expired });
  check(expRes.status === 401 && expRes.data.code === 'TOKEN_EXPIRED', 'expired token → 401 TOKEN_EXPIRED');
  const wrongSecret = jwt.sign({ sid: decoded.sid }, 'x'.repeat(40), { ...common, expiresIn: '5m' });
  check((await anon.call('GET', '/auth/me', { token: wrongSecret })).status === 401, 'token signed with wrong secret → 401');
  const noneAlg = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sid: decoded.sid, sub: decoded.sub, iss: 'noolz-api', aud: 'noolz-admin' })).toString('base64url')}.`;
  check((await anon.call('GET', '/auth/me', { token: noneAlg })).status === 401, '"alg: none" token → 401');
  const refreshAsAccess = jwt.sign({ sid: decoded.sid }, process.env.JWT_REFRESH_SECRET, { ...common, audience: 'noolz-admin-refresh', expiresIn: '5m' });
  check((await anon.call('GET', '/auth/me', { token: refreshAsAccess })).status === 401, 'refresh-type token cannot be used as access token');

  // 8 ─────────────────────────────────────────────
  console.log('\n8. Customer / non-admin identity');
  const fakeUser = new mongoose.Types.ObjectId();
  const customerToken = jwt.sign(
    { sid: new mongoose.Types.ObjectId().toString(), role: 'admin' },
    process.env.JWT_ACCESS_SECRET,
    { issuer: 'noolz-api', audience: 'noolz-admin', subject: fakeUser.toString(), expiresIn: '5m' }
  );
  const custRes = await anon.call('GET', '/stock/overview', { token: customerToken });
  check(custRes.status === 401, 'validly-signed token for an unknown user / no session is rejected (role claim is not trusted)');

  // authorised admin features keep working
  console.log('\n13. Existing admin features with a valid session');
  check((await a.call('GET', '/hero-banners', { token: token1 })).status === 200, 'banner management list works');
  check((await a.call('GET', '/stock/overview', { token: token1 })).status === 200, 'stock overview works');
  check((await a.call('GET', '/products')).status === 200, 'public product list works');
  check((await a.call('GET', '/auth/me', { token: token1 })).data.admin?.username === 'testadmin', '/auth/me works');

  const fd = new FormData();
  fd.append('title', 'x');
  fd.append('image', new Blob([Buffer.from('this is not an image at all')], { type: 'image/png' }), 'evil.png');
  const up = await a.call('POST', '/hero-banners', { body: fd, raw: true, token: token1 });
  check(up.status === 400, 'upload with fake image content (spoofed mimetype) is rejected');
  const js = await a.call('POST', '/hero-banners', { body: { title: 'x', imageUrl: 'javascript:alert(1)' }, token: token1 });
  check(js.status === 400, 'javascript: URLs are rejected in banner fields');

  // 9 ─────────────────────────────────────────────
  console.log('\n9. Token refresh + rotation');
  check((await a.call('POST', '/auth/refresh')).status === 403, 'refresh without CSRF header → 403');
  const oldRt = a.jar.noolz_rt;
  const r1 = await a.call('POST', '/auth/refresh', { headers: CSRF });
  check(r1.status === 200 && r1.data.accessToken, 'refresh returns a new access token');
  check(a.jar.noolz_rt && a.jar.noolz_rt !== oldRt, 'refresh token rotated');
  const token2 = r1.data.accessToken;
  check((await a.call('GET', '/auth/me', { token: token2 })).status === 200, 'new access token works');

  // immediate replay of the old cookie = benign race, session survives
  const replayClient = makeClient();
  replayClient.jar.noolz_rt = oldRt;
  const race = await replayClient.call('POST', '/auth/refresh', { headers: CSRF });
  check(race.status === 401 && race.data.code === 'REFRESH_RACE', 'immediate replay is treated as a race (no token issued)');
  check((await a.call('GET', '/auth/me', { token: token2 })).status === 200, 'session survives a benign race');

  // replay after grace window = theft → session revoked
  await AdminSession.updateMany({}, { $set: { rotatedAt: new Date(Date.now() - 120000) } });
  const reuse = await replayClient.call('POST', '/auth/refresh', { headers: CSRF });
  check(reuse.status === 401 && reuse.data.code === 'REVOKED_TOKEN', 'reuse of a rotated token is detected');
  check((await a.call('GET', '/auth/me', { token: token2 })).status === 401, 'reuse detection revokes the whole session');

  // 10 ────────────────────────────────────────────
  console.log('\n10. Logout & session invalidation');
  const b = makeClient();
  const lb = await login(b);
  const tokenB = lb.data.accessToken;
  check((await b.call('POST', '/auth/logout')).status === 403, 'logout without CSRF header → 403');
  const rtB = b.jar.noolz_rt;
  const lo = await b.call('POST', '/auth/logout', { headers: CSRF });
  check(lo.status === 200, 'logout succeeds');
  check((await b.call('GET', '/auth/me', { token: tokenB })).status === 401, 'access token is dead immediately after logout');
  const afterLogout = makeClient();
  afterLogout.jar.noolz_rt = rtB;
  check((await afterLogout.call('POST', '/auth/refresh', { headers: CSRF })).status === 401, 'refresh token is dead after logout');

  // 11 ────────────────────────────────────────────
  console.log('\n11. Password change');
  const c1 = makeClient(); const c2 = makeClient();
  const s1 = (await login(c1)).data.accessToken;
  const s2 = (await login(c2)).data.accessToken;
  const sessionsList = await c1.call('GET', '/auth/sessions', { token: s1 });
  check(sessionsList.data.sessions?.length >= 2 && sessionsList.data.sessions.some((s) => s.current), 'active sessions are listed');
  const wrong = await c1.call('POST', '/auth/change-password', { token: s1, body: { currentPassword: 'nope-nope-nope', newPassword: NEW_PASSWORD } });
  check(wrong.status === 400, 'wrong current password is rejected');
  const weak = await c1.call('POST', '/auth/change-password', { token: s1, body: { currentPassword: PASSWORD, newPassword: 'short' } });
  check(weak.status === 400, 'weak new password is rejected');
  const same = await c1.call('POST', '/auth/change-password', { token: s1, body: { currentPassword: PASSWORD, newPassword: PASSWORD } });
  check(same.status === 400, 'reusing the same password is rejected');
  const chg = await c1.call('POST', '/auth/change-password', { token: s1, body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD } });
  check(chg.status === 200 && chg.data.accessToken, 'password change succeeds');
  check((await c1.call('GET', '/auth/me', { token: s1 })).status === 401, 'old access token of changing device invalid');
  check((await c2.call('GET', '/auth/me', { token: s2 })).status === 401, 'other device session invalidated');
  check((await c2.call('POST', '/auth/refresh', { headers: CSRF })).status === 401, 'other device cannot refresh');
  check((await c1.call('GET', '/auth/me', { token: chg.data.accessToken })).status === 200, 'new session issued to the changing device');
  check((await login(makeClient(), 'testadmin', PASSWORD)).status === 401, 'old password no longer works');
  const relogin = await login(makeClient(), 'testadmin', NEW_PASSWORD);
  check(relogin.status === 200, 'new password works');

  // session revoke
  const d = makeClient();
  const dTok = (await login(d, 'test.admin@example.com', NEW_PASSWORD)).data.accessToken;
  const list = await d.call('GET', '/auth/sessions', { token: dTok });
  const other = list.data.sessions.find((s) => !s.current);
  const rv = await d.call('DELETE', `/auth/sessions/${other.id}`, { token: dTok });
  check(rv.status === 200, 'admin can revoke another session (login by email works too)');

  // deactivation
  await Admin.updateOne({ username: 'testadmin' }, { $set: { isActive: false } });
  check((await d.call('GET', '/auth/me', { token: dTok })).status === 401, 'deactivated admin: existing tokens stop working');
  check((await login(makeClient(), 'testadmin', NEW_PASSWORD)).status === 401, 'deactivated admin cannot log in');
  await Admin.updateOne({ username: 'testadmin' }, { $set: { isActive: true } });

  // 4 ─────────────────────────────────────────────
  console.log('\n4. Brute-force throttling');
  const bf = makeClient();
  let last;
  for (let i = 0; i < 6; i++) last = await login(bf, 'testadmin', `wrong-${i}`);
  check(last.status === 429 && last.data.retryAfter > 0 && last.headers.get('retry-after'), 'repeated failures → 429 with Retry-After');
  const lockedGood = await login(bf, 'testadmin', NEW_PASSWORD);
  check(lockedGood.status === 429, 'even the correct password is delayed while throttled (temporary, not permanent)');
  await mongoose.connection.collection('loginthrottles').updateMany({}, { $set: { lockUntil: new Date(Date.now() - 1000) } });
  check((await login(makeClient(), 'testadmin', NEW_PASSWORD)).status === 200, 'access returns after the delay expires (no permanent lockout)');

  // misc hardening
  console.log('\nMisc. hardening');
  const health = await anon.call('GET', '/health');
  check(health.headers.get('x-content-type-options') === 'nosniff' && !health.headers.get('x-powered-by'), 'helmet headers present, x-powered-by hidden');
  const evil = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.example' } });
  check(!evil.headers.get('access-control-allow-origin'), 'CORS: unknown origin gets no allow-origin header');
  const good = await fetch(`${base}/health`, { headers: { Origin: 'https://noolz.co.in' } });
  check(good.headers.get('access-control-allow-origin') === 'https://noolz.co.in', 'CORS: production origin allowed');
  const csrfEvil = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { Origin: 'https://evil.example', ...CSRF } });
  check(csrfEvil.status === 403, 'cross-origin logout/refresh rejected');
  const big = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'a', password: 'x'.repeat(7 * 1024 * 1024) }) });
  check(big.status === 413, 'oversized request body → 413');
  const malformed = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json' });
  const mj = await malformed.json();
  check(malformed.status === 400 && !JSON.stringify(mj).includes('at '), 'malformed JSON → 400 without stack trace');
  const injProducts = await anon.call('GET', '/products?category[$ne]=x&q=(a%2B)%2B%24');
  check(injProducts.status === 200, 'operator / regex injection in product query is neutralised');

  const logs = await AuditLog.distinct('action');
  check(['LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT', 'PASSWORD_CHANGED', 'REFRESH_TOKEN_REUSE'].every((x) => logs.includes(x)), 'audit log recorded login, failure, logout, password change, token reuse');
  const secretsInLog = JSON.stringify(await AuditLog.find().lean());
  check(!secretsInLog.includes(PASSWORD) && !secretsInLog.includes(NEW_PASSWORD), 'audit log contains no passwords');
} catch (err) {
  failed++;
  console.error('Unexpected test error:', err);
} finally {
  if (mongoose.connection.name === TEST_DB) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}
