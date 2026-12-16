// Ponta a ponta no modo de produção: várias contas, servidores falsos da Cakto, da Meta e da Resend.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, what, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(15)) { const v = await fn(); if (v) return v; } assert.fail('não aconteceu a tempo: ' + what); };
const listen = h => new Promise(ok => { const s = createServer({ keepAliveTimeout: 60e3 }, h).listen(0, '127.0.0.1', () => ok([s, 'http://127.0.0.1:' + s.address().port])); });
const body = async r => { let b = ''; for await (const c of r) b += c; return b; };
const json = (r, o, c = 200) => { r.writeHead(c); r.end(JSON.stringify(o)); };

// Cada cliente dos servidores falsos tem valores próprios, mas os MESMOS ids de pedido e de campanha.
const CAMP = '1111111111', amount = {}, spend = {}, metaStatus = {}, metaPosts = [], metaAuth = [], caktoCalls = [], hold = {};
const [cs, cu] = await listen(async (q, r) => {
  const b = await body(q);
  if (q.url.includes('/token/')) {
    const f = new URLSearchParams(b), id = f.get('client_id');
    return f.get('client_secret') === 'ok' ? json(r, { access_token: 'T-' + id, expires_in: 36000 }) : json(r, {}, 401);
  }
  const who = q.headers.authorization.slice(9), u = new URL(q.url, 'http://x'); caktoCalls.push(who);
  if (hold[who]) await hold[who];
  await wait(Math.random() * 8);
  if (u.pathname.includes('/products/')) return json(r, { results: [{ id: 'p' }], next: null });
  if (u.pathname.includes('/webhook/')) return json(r, { fields: { secret: 'seg-' + JSON.parse(b).url } });
  const at = new Date().toISOString();
  json(r, { count: 1, next: null, results: u.searchParams.get('currency') === 'BRL' && amount[who] ? [{ id: 'pedido-1', refId: 'R1', status: 'paid', offer_type: 'main',
    product: { id: 'p', name: 'Produto ' + who }, amount: amount[who], fees: 0, paymentMethod: 'pix', createdAt: at, paidAt: at, utm_campaign: CAMP }] : [] });
});
let rejectAssignedAccounts = false;
let systemScopes = ['ads_read'];
const [ms, mu] = await listen(async (q, r) => {
  const b = await body(q), u = new URL(q.url, 'http://x'), id = u.pathname.split('/')[2], who = (q.headers.authorization || '').slice(7);
  if (u.pathname.endsWith('/debug_token')) {
    const system = u.searchParams.get('input_token') === 'M-sistema';
    return json(r, { data: { is_valid: true, type: system ? 'SYSTEM_USER' : 'USER', ...(system && { user_id: '9001', scopes: systemScopes }) } });
  }
  if (u.pathname.endsWith('/oauth/access_token')) {
    if (u.searchParams.get('client_id') !== 'app-123' || u.searchParams.get('client_secret') !== 'segredo-app') return json(r, { error: { message: 'app inválido' } }, 400);
    if (u.searchParams.get('grant_type') === 'fb_exchange_token') return json(r, u.searchParams.get('fb_exchange_token') === 'M-oauth-curto' ? { access_token: 'M-oauth', expires_in: 5184000 } : { error: { message: 'token inválido' } }, u.searchParams.get('fb_exchange_token') === 'M-oauth-curto' ? 200 : 400);
    const access = { 'codigo-oauth': 'M-oauth-curto', 'codigo-sistema': 'M-sistema' }[u.searchParams.get('code')];
    return json(r, access ? { access_token: access } : { error: { message: 'código inválido' } }, access ? 200 : 400);
  }
  metaAuth.push(who);
  await wait(Math.random() * 8);
  if (!(who in spend)) return json(r, { error: { code: 190, message: 'bad' } }, 400);
  if (q.method === 'POST') { metaPosts.push([who, id, new URLSearchParams(b).get('status')]); metaStatus[who] = metaPosts.at(-1)[2]; return json(r, { success: true }); }
  const st = { status: metaStatus[who] || 'ACTIVE', effective_status: metaStatus[who] || 'ACTIVE' };
  if (u.pathname.endsWith('/me/adaccounts')) return json(r, { data: [{ id: 'act_1', name: 'Anúncios ' + who, currency: 'BRL' }] });
  if (u.pathname.endsWith('/9001/assigned_ad_accounts')) {
    if (rejectAssignedAccounts) return json(r, { error: { code: 100, error_subcode: 33, fbtrace_id: 'trace-teste', message: 'token M-sistema' } }, 400);
    return json(r, { data: [{ id: 'act_1', name: 'Anuncios ' + who, currency: 'BRL' }] });
  }
  if (u.pathname.endsWith('/act_1')) return json(r, { id: 'act_1', name: 'Anuncios ' + who, currency: 'BRL' });
  if (u.pathname.endsWith('/campaigns')) return json(r, { data: [{ id: CAMP, name: 'Campanha ' + who, ...st }] });
  if (u.pathname.endsWith('/insights')) {
    const t = JSON.parse(u.searchParams.get('time_range'));
    return json(r, { data: u.searchParams.get('level') === 'campaign' && t.since <= D && t.until >= D ? [{ campaign_id: CAMP, campaign_name: 'x', spend: spend[who], date_start: D }] : [] });
  }
  if (/^\d+$/.test(id)) return json(r, st);
  json(r, { data: [] });
});
const mails = []; let mailMode = [200, 0];
const [rs, ru] = await listen(async (q, r) => { mails.push(JSON.parse(await body(q))); const [c, ms] = mailMode; await wait(ms); json(r, c === 200 ? { id: 'x' } : { name: 'validation_error' }, c); });

for (const k of ['LOCAL', 'DEMO', 'DEFAULT_TENANT', 'NODE_ENV', 'SIGNUP_OPEN', 'LEGAL_READY', 'MAX_ACCOUNTS', 'TIMEZONE']) delete process.env[k];
const DATA = mkdtempSync(join(tmpdir(), 'prumo-srv-'));
Object.assign(process.env, { DATA_DIR: DATA, PORT: '0', CAKTO_BASE: cu, META_BASE: mu, RESEND_BASE: ru, RESEND_API_KEY: 're_x', MAIL_FROM: 'Prumo <a@b.com>',
  PUBLIC_URL: 'https://prumo.exemplo/', TRUST_PROXY: '1', OWNER_LOGIN: 'dono.teste', ADMIN_PASSWORD: 'dono-123', SIGNUP_OPEN: '1', LEGAL_READY: '1',
  META_APP_ID: 'app-123', META_APP_SECRET: 'segredo-app', META_DIALOG_BASE: 'https://facebook.exemplo' });
const { today } = await import('../lib/util.js'), D = today();
const logs = []; for (const m of ['log', 'warn', 'error']) console[m] = (...a) => logs.push(a.map(x => x?.stack || String(x)).join(' '));
const { server, cycle } = await import('../server.js');
const { db, get, set, withTenant } = await import('../lib/db.js'), acc = await import('../lib/accounts.js');
if (!server.listening) await new Promise(r => server.once('listening', r));
const PORT = server.address().port, base = 'http://127.0.0.1:' + PORT, PW = 'senha-bem-boa';
test.after(() => { for (const s of [cs, ms, rs, server]) { s.close(); s.closeAllConnections(); } setTimeout(() => process.exit(), 100); });

let ipN = 0, userN = 0;
const ip = () => { ipN++; return `10.${ipN >> 16}.${(ipN >> 8) & 255}.${ipN & 255}`; };
const req = async (path, { post, cookie = '', headers = {}, from = ip(), method } = {}) => {
  const r = await fetch(base + path, { redirect: 'manual', method: method || (post === undefined ? 'GET' : 'POST'),
    headers: { 'x-real-ip': from, ...(post !== undefined && { 'x-prumo': '1' }), ...(cookie && { cookie }), ...headers },
    body: post === undefined ? undefined : typeof post === 'string' ? post : JSON.stringify(post) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
  return { status: r.status, text, json: j, headers: r.headers, cookie: r.headers.get('set-cookie')?.split(';')[0] };
};
const signup = async (extra = {}) => {
  const email = `pessoa${++userN}@exemplo.com`, r = await req('/api/signup', { post: { name: 'Pessoa ' + userN, email, password: PW, accept: true, ...extra } });
  assert.equal(r.status, 200, r.text);
  const u = acc.userBySession(r.cookie.slice(6));
  return { ...u, cookie: r.cookie, get: p => req(p, { cookie: r.cookie }), post: (p, b = {}) => req(p, { cookie: r.cookie, post: b }) };
};
const login = (email, password, o) => req('/api/login', { post: { email, password }, ...o });
const period = `/api/report?from=${D}&to=${D}`;
const conn = async (u, name) => {
  let r = await u.post('/api/settings/cakto', { client_id: name, client_secret: 'ok' }); assert.equal(r.status, 200, r.text);
  await until(async () => (await u.get('/api/config')).json.cakto.last, 'vendas de ' + name);
  r = await u.post('/api/settings/meta', { token: 'M-' + name }); assert.equal(r.status, 200, r.text);
  r = await u.post('/api/settings/meta/accounts', { ids: ['act_1'] }); assert.equal(r.status, 200, r.text);
  let c; const t = Date.now();
  // Disco lento atrasa as gravações: espera mais, mas para no primeiro erro de verdade.
  await until(async () => { await wait(100); c = (await u.get('/api/config')).json; assert.equal(c.meta.error, null); return c.meta.last && !c.meta.running; }, 'gastos de ' + name, 60000)
    .catch(e => { throw new Error(`${e.message} (${Date.now() - t} ms) ${JSON.stringify(c?.meta)} ${logs.slice(-5).join(' / ')}`); });
};
const raw = text => new Promise(ok => { const s = connect(PORT, '127.0.0.1', () => s.write(text)); let b = ''; s.on('data', c => b += c); s.on('close', () => ok(b)); s.on('error', () => ok(b)); });
const files = id => existsSync(join(DATA, 'contas')) ? readdirSync(join(DATA, 'contas')).filter(f => f.startsWith(id)) : [];
const sign = (key, text, ts = String(Math.floor(Date.now() / 1000))) => ({ 'x-cakto-timestamp': ts, 'x-cakto-signature': 'v1=' + createHmac('sha256', key).update(ts + '.' + text).digest('hex') });

let A, B, owner;

test('pedido malformado recebe 4xx e não derruba o processo', async () => {
  for (const path of ['//', 'http://[', '///', '/%', '/\\..\\x']) assert.match(await raw(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`), /^HTTP\/1\.1 4\d\d/, path);
  const c = (await login('dono.teste', 'dono-123')).cookie; owner = { cookie: c, ...acc.userBySession(c.slice(6)) };
  for (const b of ['null', '[]', '"x"', '{', '5']) {
    assert.equal((await req('/api/login', { post: b })).status, 400, b);
    assert.equal((await req('/api/rules', { post: b, cookie: c })).status, 400, b);
  }
  assert.equal((await req('/api/login', { post: { email: {}, password: [] } })).status, 400);
  assert.equal((await req('/api/login', { post: { email: 'x'.repeat(5000), password: 'x' } })).status, 413);
  assert.equal((await req('/api/rules', { post: { name: 'x'.repeat(70000) }, cookie: c })).status, 413);
  assert.equal((await req('/health')).status, 200);
});

test('páginas, cabeçalhos, cache, compressão e 404', async () => {
  const r = await req('/termos', { headers: { 'accept-encoding': 'gzip, br' } }), h = r.headers;
  assert.equal(r.status, 200); assert.match(h.get('content-security-policy'), /base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'/);
  assert.equal(h.get('x-frame-options'), 'DENY'); assert.match(h.get('strict-transport-security'), /max-age=31536000/); assert.equal(h.get('content-encoding'), 'br');
  assert.equal((await req('/termos', { headers: { 'accept-encoding': 'gzip, br;q=0' } })).headers.get('content-encoding'), 'gzip');
  assert.equal((await req('/termos', { headers: { 'accept-encoding': 'identity' } })).text, r.text);
  assert.equal((await req('/termos', { headers: { 'if-none-match': h.get('etag') } })).status, 304);
  const head = await req('/termos', { method: 'HEAD' }); assert.equal(head.status, 200); assert.equal(head.text, '');
  for (const p of ['/entrar', '/criar-conta', '/recuperar-senha', '/redefinir-senha']) assert.equal((await req(p)).headers.get('cache-control'), 'no-store', p);
  const no = await req('/nada'); assert.equal(no.status, 404); assert.match(no.headers.get('content-type'), /html/); assert.match(no.text, /não/i);
  for (const p of ['/../server.js', '/%2e%2e/server.js', '/..%2fserver.js', '/data/secret.key', '/auth.html', '/admin.html', '/__proto__', '/constructor']) assert.equal((await req(p)).status, 404, p);
  for (const p of ['/webhooks/x', '/webhooks/cakto']) { const x = await req(p, { post: {} }); assert.equal(x.status, 404); assert.ok(x.json.error); }
  assert.equal((await req('/termos', { post: {} })).status, 405);
  for (const [f, t] of [['og.png', 'image/png'], ['icon-192.png', 'image/png'], ['icon-512.png', 'image/png'], ['apple-touch-icon.png', 'image/png'], ['site.webmanifest', 'application/manifest+json'],
    ['robots.txt', 'text/plain; charset=utf-8'], ['sitemap.xml', 'application/xml; charset=utf-8'], ['utm.js', 'text/javascript; charset=utf-8']]) {
    const x = await req('/' + f); assert.equal(x.status, 200, f); assert.equal(x.headers.get('content-type'), t);
  }
  const app = await req('/app'); assert.equal(app.status, 302); assert.equal(app.headers.get('location'), '/entrar');
  const inside = await req('/app', { cookie: owner.cookie }); assert.equal(inside.status, 200); assert.equal(inside.headers.get('cache-control'), 'no-store');
  assert.equal((await req('/api/config', { method: 'OPTIONS' })).headers.get('access-control-allow-origin'), null);
});

test('cadastro: aceite, cabeçalho próprio, limite por IP e cookie', async () => {
  const from = ip(), data = { name: 'Zé', email: 'ze@exemplo.com', password: PW, accept: true }, send = (x, o) => req('/api/signup', { post: { ...data, ...x }, from, ...o });
  assert.equal((await fetch(base + '/api/signup', { method: 'POST', body: JSON.stringify(data) })).status, 403);
  for (const accept of [undefined, false, 'true', 1]) assert.equal((await send({ accept })).status, 400);
  assert.equal((await send({ password: 'curta' })).status, 400); assert.equal((await send({ email: 'x' })).status, 400);
  const ok = await send(); assert.equal(ok.status, 200); assert.deepEqual(ok.json, {});
  const c = ok.headers.get('set-cookie'); for (const x of ['HttpOnly', 'SameSite=Lax', 'Secure', 'Path=/', 'Max-Age=1209600']) assert.ok(c.includes(x), x);
  const row = new DatabaseSync(join(DATA, 'contas.db'), { readOnly: true }).prepare("SELECT terms_at, terms_version, is_admin FROM users WHERE email='ze@exemplo.com'").get();
  assert.equal(row.terms_version, acc.TERMS_VERSION); assert.ok(Date.parse(row.terms_at)); assert.equal(row.is_admin, 0);
  assert.equal((await send()).status, 409); assert.equal((await send()).status, 409);
  assert.equal((await send({ email: 'outro@exemplo.com' })).status, 429);
  assert.equal(files(acc.userBySession(ok.cookie.slice(6)).id).length, 0, 'o cadastro não cria banco');
  process.env.SIGNUP_OPEN = '0';
  // SIGNUP_OPEN é lido na hora do pedido.
  assert.equal((await req('/api/signup', { post: data })).status, 403); assert.equal((await req('/api/public')).json.signup_open, false);
  process.env.SIGNUP_OPEN = '1';
  assert.deepEqual((await req('/api/public')).json, { signup_open: true, reset_available: true, home: null });
  assert.equal((await req('/api/public', { cookie: ok.cookie })).json.home, '/app'); assert.equal((await req('/api/public', { cookie: owner.cookie })).json.home, '/admin');
});

test('duas contas conectam as próprias chaves; a pausa automática só atinge a conta no prejuízo', async () => {
  A = await signup(); B = await signup();
  Object.assign(amount, { a: '50.00', b: '900.00' }); Object.assign(spend, { 'M-a': '200.00', 'M-b': '100.00' });
  for (const u of [A, B]) assert.equal((await u.post('/api/rules', { name: 'R', level: 'campaign', metric: 'profit', threshold: 0, min_spend: 10, days: 1, mode: 'pause' })).status, 200);
  await Promise.all([conn(A, 'a'), conn(B, 'b')]);
  await until(async () => (await A.get('/api/actions')).json.length, 'pausa da conta A');
  await cycle();
  assert.deepEqual(metaPosts, [['M-a', CAMP, 'PAUSED']]);
  const [ra, rb] = [(await A.get(period)).json, (await B.get(period)).json];
  assert.equal(ra.total.gross, 5000); assert.equal(rb.total.gross, 90000); assert.equal(ra.rows[0].effective_status, 'PAUSED'); assert.equal(rb.rows[0].effective_status, 'ACTIVE');
  assert.equal((await A.get('/api/actions')).json.length, 1); assert.deepEqual((await B.get('/api/actions')).json, []);
  // A mesma campanha, acionada à mão por B, usa o token de B e não muda nada em A.
  metaPosts.length = 0;
  assert.equal((await B.post('/api/status', { id: CAMP, status: 'PAUSED' })).status, 200); assert.equal((await B.post('/api/status', { id: CAMP, status: 'ACTIVE' })).status, 200);
  assert.deepEqual(metaPosts, [['M-b', CAMP, 'PAUSED'], ['M-b', CAMP, 'ACTIVE']]);
  assert.equal((await A.get('/api/actions')).json.length, 1);
});

test('login da Meta usa OAuth, prende o retorno à sessão e salva o token longo', async () => {
  const C = await signup();
  assert.equal((await req('/auth/meta')).headers.get('location'), '/entrar?aviso=sessao');
  assert.equal((await C.get('/api/config')).json.meta.oauth, true);
  let start = await C.get('/auth/meta');
  assert.equal(start.status, 302);
  let dialog = new URL(start.headers.get('location'));
  assert.equal(dialog.origin, 'https://facebook.exemplo');
  assert.equal(dialog.searchParams.get('client_id'), 'app-123');
  assert.equal(dialog.searchParams.get('redirect_uri'), 'https://prumo.exemplo/auth/meta/callback');
  assert.equal(dialog.searchParams.get('scope'), 'ads_read,ads_management');
  const firstState = dialog.searchParams.get('state');
  assert.equal((await B.get(`/auth/meta/callback?code=codigo-oauth&state=${firstState}`)).headers.get('location'), '/app?meta=invalid');
  assert.equal(withTenant(C.id, () => get('meta_token')), '');

  start = await C.get('/auth/meta'); dialog = new URL(start.headers.get('location'));
  const state = dialog.searchParams.get('state'); Object.assign(spend, { 'M-oauth': '25.00' });
  const callback = await C.get(`/auth/meta/callback?code=codigo-oauth&state=${state}`);
  assert.equal(callback.headers.get('location'), '/app?meta=connected');
  assert.equal(withTenant(C.id, () => get('meta_token')), 'M-oauth');
  assert.equal((await C.post('/api/settings/meta')).json[0].name, 'Anúncios M-oauth');
  assert.equal((await C.get(`/auth/meta/callback?code=codigo-oauth&state=${state}`)).headers.get('location'), '/app?meta=invalid', 'state só vale uma vez');
});

test('login da Meta aceita diretamente token de usuário do sistema', async () => {
  const C = await signup(), start = await C.get('/auth/meta'), state = new URL(start.headers.get('location')).searchParams.get('state');
  Object.assign(spend, { 'M-sistema': '30.00' });
  assert.equal((await C.get(`/auth/meta/callback?code=codigo-sistema&state=${state}`)).headers.get('location'), '/app?meta=connected');
  assert.equal(withTenant(C.id, () => get('meta_token')), 'M-sistema');
  assert.equal(withTenant(C.id, () => get('meta_system_user_id')), '9001');
  assert.equal((await C.post('/api/settings/meta')).json[0].name, 'Anuncios M-sistema');
});

test('retorno da Meta registra o erro do Graph sem guardar credenciais no log', async () => {
  const account = await signup();
  const start = await account.get('/auth/meta');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  spend['M-sistema'] = '30.00';
  rejectAssignedAccounts = true;
  try {
    const result = await account.get(`/auth/meta/callback?code=codigo-sistema&state=${state}`);
    assert.equal(result.headers.get('location'), '/app?meta=error');
    assert.equal(withTenant(account.id, () => get('meta_token')), '');
    const entry = logs.findLast(line => line.includes(account.id) && line.includes('[conexão Meta]'));
    assert.match(entry, /"scopes":\["ads_read"\]/);
    assert.match(entry, /"endpoint":"\/:id\/assigned_ad_accounts","httpStatus":400,"code":100,"subcode":33,"traceId":"trace-teste"/);
    assert.doesNotMatch(entry, /M-sistema|codigo-sistema|segredo-app/);
  } finally {
    rejectAssignedAccounts = false;
  }
});

test('token de sistema sem permissões de anúncios recebe aviso específico', async () => {
  const account = await signup();
  const start = await account.get('/auth/meta');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const before = metaAuth.length;
  systemScopes = [];
  try {
    const result = await account.get(`/auth/meta/callback?code=codigo-sistema&state=${state}`);
    assert.equal(result.headers.get('location'), '/app?meta=missing-ads-permissions');
    assert.equal(withTenant(account.id, () => get('meta_token')), '');
    assert.ok(!metaAuth.slice(before).includes('M-sistema'));
  } finally {
    systemScopes = ['ads_read'];
  }
});

test('uma conta não alcança campanha, regra ou despesa que só existe na outra', async () => {
  withTenant(A.id, () => db.prepare("INSERT INTO objects VALUES('777','campaign',NULL,'act_1','Só de A','ACTIVE','ACTIVE',NULL)").run());
  metaPosts.length = 0;
  for (const post of [{ id: '777', status: 'PAUSED' }, { id: '777', status: 'PAUSED', user: A.id, account: A.id, tenant: A.id }])
    assert.equal((await B.post('/api/status?id=' + A.id, post)).status, 404);
  assert.deepEqual(metaPosts, []);
  await A.post('/api/expenses', { name: 'marca-a', amount: '10', kind: 'once', start_day: '2020-01-01' });
  const id = (await A.get('/api/expenses')).json[0].id;
  await B.post('/api/expenses/delete', { id }); assert.equal((await A.get('/api/expenses')).json.length, 1);
  const rule = (await A.get('/api/rules')).json[0];
  await B.post('/api/rules/update', { id: rule.id, delete: true }); assert.deepEqual((await A.get('/api/rules')).json, [rule]);
  withTenant(A.id, () => db.exec("DELETE FROM objects WHERE id='777'"));
});

test('200 chamadas intercaladas: nada de uma conta aparece na outra, e cada token só sai da sua conta', async () => {
  await B.post('/api/expenses', { name: 'marca-b', amount: '20', kind: 'once', start_day: '2020-01-01' });
  metaPosts.length = 0;
  const marks = { a: ['Produto b', 'M-b', 'marca-b', B.hook, B.email], b: ['Produto a', 'M-a', 'marca-a', A.hook, A.email] }, seen = new Set();
  const jobs = Array.from({ length: 200 }, (_, i) => async () => {
    const [k, u] = i % 2 ? ['a', A] : ['b', B], n = (i >> 1) % 10;
    const r = n < 2 ? await u.get(period) : n === 2 ? await u.get('/api/config') : n === 3 ? await u.post('/api/sync') : n === 4 ? await u.get('/api/rules') : n === 5 ? await u.get('/api/actions')
      : n === 6 ? await u.get('/api/expenses') : n === 7 ? await u.post('/api/status', { id: CAMP, status: i % 4 < 2 ? 'ACTIVE' : 'PAUSED' }) : n === 8 ? await u.post('/api/settings/meta', {}) : await u.get('/api/config');
    seen.add(r.status); assert.ok(r.status === 200 || (n === 3 && r.status === 429), r.status + r.text);
    for (const m of marks[k]) assert.ok(!r.text.includes(m), `${k} recebeu ${m}`);
    if (n < 2) assert.equal(r.json.total.gross, k === 'a' ? 5000 : 90000);
  });
  await Promise.all(jobs.map(async f => { await wait(Math.random() * 100); await f(); }));
  assert.ok(metaPosts.length >= 20);
  // B só enviou ACTIVE ou PAUSED pelos próprios pedidos: 10 por conta, sempre com o próprio token.
  for (const t of ['M-a', 'M-b']) assert.equal(metaPosts.filter(p => p[0] === t).length, 10);
});

test('erro de uma conta não aparece nem atrasa as outras', async () => {
  const bad = await signup(), slow = await signup(), good = await signup();
  Object.assign(amount, { bad: '1.00', slow: '1.00', good: '7.00' });
  let free; hold['slow'] = new Promise(ok => { free = ok; });
  for (const [u, n] of [[bad, 'bad'], [slow, 'slow'], [good, 'good']]) withTenant(u.id, () => { set('cakto_client_id', n); set('cakto_client_secret', 'ok'); });
  withTenant(bad.id, () => db.prepare("UPDATE settings SET v='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==' WHERE k='cakto_client_secret'").run());
  const all = cycle();
  await until(async () => (await good.get('/api/config')).json.cakto.last, 'venda da conta boa');
  const cfg = (await bad.get('/api/config')).json;
  assert.match(cfg.cakto.error, /Cole a chave de novo/);
  for (const u of [slow, good, B]) assert.equal((await u.get('/api/config')).json.cakto.error, null);
  assert.equal((await slow.get('/api/config')).json.cakto.running, true); assert.equal((await good.get('/api/config')).json.cakto.running, false);
  assert.equal((await bad.post('/api/settings/cakto', { client_id: 'bad', client_secret: 'ok' })).status, 200, 'dá para colar outra chave');
  free(); delete hold['slow']; await all;
});

test('mais contas lentas que vagas: todas terminam e o ciclo não repete conta em andamento', async () => {
  const us = []; for (let i = 0; i < 7; i++) us.push(await signup());
  us.forEach((u, i) => { amount['fila' + i] = '1.00'; withTenant(u.id, () => { set('cakto_client_id', 'fila' + i); set('cakto_client_secret', 'ok'); set('cakto_history', 'ok'); }); });
  const before = caktoCalls.length; await Promise.all([cycle(), cycle()]);
  for (const [i, u] of us.entries()) withTenant(u.id, () => { assert.ok(get('cakto_last_sync')); assert.equal(db.prepare('SELECT product_name n FROM orders').get().n, 'Produto fila' + i); });
  assert.equal(caktoCalls.slice(before).filter(x => x.startsWith('fila')).length, 14, 'duas moedas por conta, uma vez só');
});

test('contas de anúncios escolhidas com a busca da Cakto em andamento são buscadas logo em seguida', async () => {
  const u = await signup(); amount.junto = '3.00'; spend['M-junto'] = '1.00';
  await u.post('/api/settings/cakto', { client_id: 'junto', client_secret: 'ok' }); await until(async () => (await u.get('/api/config')).json.cakto.last, 'vendas');
  let free; hold.junto = new Promise(ok => { free = ok; });
  await u.post('/api/settings/meta', { token: 'M-junto' });
  withTenant(u.id, () => set('cakto_email', '')); await u.post('/api/settings/calc', { ad_tax_pct: 0, revenue_tax_pct: 0, refund_cost: 0, cakto_email: 'a@b.com' });
  const all = cycle(); await until(async () => (await u.get('/api/config')).json.cakto.running, 'busca da Cakto');
  withTenant(u.id, () => assert.equal(get('meta_accounts'), '[]'));
  await u.post('/api/settings/meta/accounts', { ids: ['act_1'] }); free(); delete hold.junto; await all;
  await until(async () => (await u.get('/api/config')).json.meta.last, 'gastos, sem outro ciclo');
});

test('a conferência do dia não é dada como feita se havia busca manual ou mudança no meio', async () => {
  let free; hold['b'] = new Promise(ok => { free = ok; });
  const calc = cakto_email => ({ ad_tax_pct: '13.83', revenue_tax_pct: '0', revenue_tax_base: 'gross', refund_cost: '0', usd_brl: '', cakto_email });
  await B.post('/api/settings/calc', calc('x@exemplo.com'));
  const all = cycle(); await until(async () => (await B.get('/api/config')).json.cakto.running, 'busca de B');
  await B.post('/api/settings/calc', calc('')); // muda no meio: a busca em andamento já não vale como completa
  free(); delete hold['b']; await all;
  assert.equal(withTenant(B.id, () => get('cakto_full_day')), '');
  await cycle(); assert.equal(withTenant(B.id, () => get('cakto_full_day')), D);
});

test('webhook: cada conta no seu endereço; hook inexistente e assinatura errada são indistinguíveis', async () => {
  const r = await A.post('/api/settings/cakto/webhook'); assert.equal(r.json.products, 1);
  const url = 'https://prumo.exemplo/webhooks/cakto/' + A.hook, key = 'seg-' + url; assert.equal(r.json.webhook_url, url);
  const ev = JSON.stringify({ event: 'purchase_approved', data: { id: 'w1', status: 'paid', amount: 5, product: { name: 'N'.repeat(200000) }, commissions: [null, 5], createdAt: {} } });
  const hit = (hook, text, headers) => req('/webhooks/cakto/' + hook, { method: 'POST', post: text, headers: { 'x-prumo': '', ...headers } });
  const count = id => withTenant(id, () => db.prepare("SELECT COUNT(*) n FROM orders WHERE id='w1'").get().n);
  const dirs = readdirSync(join(DATA, 'contas')).length, answers = [];
  for (const [h, t, x] of [['0'.repeat(32), ev, sign(key, ev)], [B.hook, ev, sign(key, ev)], [A.hook, ev, sign('x', ev)], [A.hook, ev, {}], [A.hook, '{', {}], [A.hook, ev, sign(key, ev, '1000')], [A.hook, 'x'.repeat(3e5), {}]])
    answers.push(await hit(h, t, x));
  for (const a of answers) { assert.equal(a.status, 401); assert.equal(a.text, answers[0].text); assert.deepEqual([...a.headers.keys()], [...answers[0].headers.keys()]); }
  assert.equal(count(A.id) + count(B.id), 0); assert.equal(readdirSync(join(DATA, 'contas')).length, dirs);
  assert.deepEqual((await hit(A.hook, ev, sign(key, ev))).json, { result: 'saved' });
  assert.equal(count(A.id), 1); assert.equal(count(B.id), 0);
  assert.equal(withTenant(A.id, () => db.prepare("SELECT product_name n FROM orders WHERE id='w1'").get().n.length), 300);
  const other = JSON.stringify({ event: 'refund', data: { id: 'x'.repeat(101) } }); assert.equal((await hit(A.hook, other, sign(key, other))).status, 200);
  assert.equal((await hit(A.hook, 'null', sign(key, 'null'))).status, 400);
  assert.equal((await req('/webhooks/cakto', { post: ev, headers: sign(key, ev) })).status, 404);
  withTenant(A.id, () => db.exec("DELETE FROM orders WHERE id='w1'"));
});

test('cotas por conta: despesas, regras e pedidos', async () => {
  const u = await signup(), e = { name: 'x', amount: 1, kind: 'once', start_day: D };
  await u.post('/api/expenses', e);
  withTenant(u.id, () => { for (let i = 1; i < 500; i++) db.prepare("INSERT INTO expenses VALUES(NULL,'x',1,'once',?,NULL)").run(D); for (let i = 0; i < 30; i++) db.prepare("INSERT INTO rules VALUES(NULL,'x','ad','profit',0,1,1,'alert',1)").run(); });
  const full = await u.post('/api/expenses', e); assert.equal(full.status, 400); assert.match(full.json.error, /500/);
  assert.equal((await u.post('/api/rules', { name: 'x', threshold: 0, min_spend: 1 })).status, 400);
  assert.equal((await B.post('/api/expenses', e)).status, 200, 'outra conta segue');
  for (const x of [{ ...e, start_day: '2026-02-31' }, { ...e, start_day: [D] }, { ...e, name: {} }, { ...e, name: 'x'.repeat(121) }, { ...e, amount: '' }]) assert.equal((await B.post('/api/expenses', x)).status, 400);
  withTenant(u.id, () => { set('cakto_webhook_secret', 'k'); db.exec("INSERT INTO orders(rowid,id,status) VALUES(150000,'antigo','paid')"); });
  const hook = async (id, event) => { const t = JSON.stringify({ event, data: { id, amount: 1 } }); await req('/webhooks/cakto/' + u.hook, { post: t, headers: sign('k', t) }); };
  await hook('novo', 'purchase_approved'); await hook('antigo', 'refund');
  assert.deepEqual(withTenant(u.id, () => db.prepare('SELECT id, status FROM orders').all().map(o => ({ ...o }))), [{ id: 'antigo', status: 'refunded' }]);
  assert.match((await u.get('/api/config')).json.cakto.error, /limite de 150\.000 pedidos/);
});

test('disco da conta cheio: erro claro, e as outras continuam gravando', async () => {
  const u = await signup(); await u.get('/api/config');
  withTenant(u.id, () => {
    assert.equal(db.prepare('PRAGMA max_page_count').get().max_page_count, 51200);
    db.prepare("INSERT INTO settings VALUES('peso', zeroblob(150000000))").run();
    assert.throws(() => { for (let i = 0; i < 20; i++) db.prepare('INSERT INTO settings VALUES(?, zeroblob(5000000))').run('p' + i); }, e => e.errcode === 13);
    for (let i = 0, full = 0; i < 5000 && !full; i++) try { db.prepare('INSERT INTO settings VALUES(?, zeroblob(3000))').run('q' + i); } catch { full = 1; }
  });
  let r; for (let i = 0; i < 200; i++) { r = await u.post('/api/expenses', { name: 'x'.repeat(120), amount: 1, start_day: D }); if (r.status !== 200) break; }
  assert.equal(r.status, 507); assert.match(r.json.error, /espaço de dados/);
  assert.equal((await B.post('/api/expenses', { name: 'x', amount: 1, start_day: D })).status, 200);
  withTenant(u.id, () => db.exec("DELETE FROM settings WHERE k GLOB 'p*'")); assert.equal((await u.post('/api/expenses', { name: 'x', amount: 1, start_day: D })).status, 200);
});

test('erro interno vira mensagem genérica; aviso útil da Meta continua', async () => {
  const u = await signup(); await u.get('/api/rules'); withTenant(u.id, () => db.exec('DROP TABLE rules'));
  const r = await u.get('/api/rules'); assert.equal(r.status, 500); assert.equal(r.json.error, 'Algo deu errado. Tente de novo.');
  assert.ok(logs.some(l => l.includes(u.id) && /no such table/.test(l)));
  const m = await u.post('/api/settings/meta', { token: 'invalido' }); assert.equal(m.status, 400); assert.match(m.json.error, /expirou ou é inválido/);
  assert.equal(withTenant(u.id, () => get('meta_token')), '');
});

test('login: limite vale para pedidos simultâneos e não é zerado entrando em outra conta', async () => {
  const from = ip(), many = await Promise.all(Array.from({ length: 50 }, () => login(A.email, 'senha-errada', { from })));
  const n = s => many.filter(r => r.status === s).length;
  assert.equal(n(401), 8); assert.equal(n(429), 42);
  assert.equal((await login(A.email, PW, { from })).status, 429); assert.equal((await login(A.email, PW)).status, 200, 'de outro IP, o dono da conta entra');
  // IP: 8 já contados. Entrar na própria conta não devolve tentativas.
  for (let i = 0; i < 32; i++) await login(i % 4 ? `n${i}@exemplo.com` : B.email, PW, { from });
  assert.equal((await login('outro@exemplo.com', 'x', { from })).status, 429);
  assert.equal((await login('nao@existe.com', PW)).json.error, (await login(B.email, 'errada-errada')).json.error);
  // IPv6 do mesmo /64 conta como um só; cabeçalho inválido cai no endereço do socket.
  const six = await Promise.all(Array.from({ length: 10 }, (_, i) => login('seis@exemplo.com', 'x', { from: '2001:db8:0:1::' + i })));
  assert.equal(six.filter(r => r.status === 429).length, 2);
  const junk = await Promise.all(Array.from({ length: 10 }, (_, i) => login('lixo@exemplo.com', 'x', { from: 'lixo' + i })));
  assert.equal(junk.filter(r => r.status === 429).length, 2);
});

test('login do admin: mesma tela, resposta própria, sessão de 24 h e limite mais rígido', async () => {
  const r = await login(' DONO.Teste ', 'dono-123'); assert.equal(r.status, 200); assert.deepEqual(r.json, { admin: true }); assert.match(r.headers.get('set-cookie'), /Max-Age=86400;/);
  assert.deepEqual((await login(A.email, PW)).json, { admin: false });
  const tries = async (name, n, from) => { const s = []; for (let i = 0; i < n; i++) s.push((await login(name, 'errada', { from: from || ip() })).status); return s; };
  // Nome inexistente se comporta igual ao verdadeiro: o limite não revela qual é o do dono.
  for (const name of ['dono.teste', 'nao.existe']) assert.deepEqual(await tries(name, 6, ip()), [401, 401, 401, 401, 401, 429], name);
  assert.equal((await tries('dono.teste', 20)).at(-1), 429);
  assert.equal((await login('dono.teste', 'dono-123')).status, 429); assert.equal((await req('/api/config', { cookie: owner.cookie })).status, 200, 'a sessão aberta continua');
  assert.equal((await login(A.email, PW)).status, 200); const m = mails.length;
  assert.equal((await req('/api/password/forgot', { post: { email: 'dono.teste' } })).status, 200); await wait(100); assert.equal(mails.length, m);
  for (const email of ['chefe', 'dono.teste']) assert.equal((await req('/api/signup', { post: { name: 'X', email, password: PW, accept: true } })).status, 400);
});

test('esqueci a senha: mesma resposta e tempo, link certo, uso único', async () => {
  const ask = async (email, o) => { const t = performance.now(), r = await req('/api/password/forgot', { post: { email }, ...o }); return { ...r, ms: performance.now() - t }; };
  mails.length = 0; mailMode = [200, 1500];
  const yes = await ask(B.email.toUpperCase(), { headers: { 'x-forwarded-host': 'mau.example' } }), no = await ask('nao@existe.com');
  assert.equal(yes.status, 200); assert.equal(yes.text, no.text); assert.ok(yes.ms < 700 && no.ms < 700, `${yes.ms} ${no.ms}`);
  await until(() => mails.length, 'e-mail'); mailMode = [403, 0];
  assert.equal((await ask(B.email)).status, 200); await until(() => mails.length === 2, 'segundo e-mail'); mailMode = [200, 0];
  assert.deepEqual(mails[1].to, [B.email]);
  const link = /https:\S+/.exec(mails[1].text)[0]; assert.match(link, /^https:\/\/prumo\.exemplo\/redefinir-senha#token=[\w-]{43}$/);
  const token = link.split('=')[1], old = B.cookie;
  assert.ok(!logs.some(l => l.includes(token) || l.includes(B.email)), 'nem token nem e-mail no log');
  assert.equal((await ask(B.email)).status, 200); assert.equal((await ask(B.email)).status, 200); await wait(200); assert.equal(mails.length, 3, 'a partir do 4º pedido não envia');
  const last = /token=([\w-]+)/.exec(mails[2].text)[1], reset = (token, password) => req('/api/password/reset', { post: { token, password } });
  assert.equal((await reset(token, 'nova-senha-boa')).status, 400, 'o pedido novo invalida o anterior');
  assert.equal((await reset(last, 'curta')).status, 400); assert.equal((await reset(last, 'nova-senha-boa')).status, 200); assert.equal((await reset(last, 'nova-senha-boa')).status, 400);
  assert.equal((await req('/api/config', { cookie: old })).status, 401);
  const c = (await login(B.email, 'nova-senha-boa')).cookie; B.cookie = c; B.get = p => req(p, { cookie: c }); B.post = (p, b = {}) => req(p, { cookie: c, post: b });
  const key = process.env.RESEND_API_KEY; process.env.RESEND_API_KEY = '';
  for (const e of [B.email, 'nao@existe.com']) assert.equal((await ask(e)).status, 503);
  assert.equal((await req('/api/public')).json.reset_available, false); process.env.RESEND_API_KEY = key;
  const from = ip(); for (let i = 0; i < 10; i++) await ask(`f${i}@exemplo.com`, { from }); assert.equal((await ask('f@exemplo.com', { from })).status, 429);
});

test('sessão: sair revoga; trocar a senha derruba só as outras', async () => {
  const u = await signup(), other = (await login(u.email, PW)).cookie;
  assert.deepEqual((await u.get('/api/config')).json.account, { name: u.name, email: u.email, admin: false });
  assert.equal((await u.post('/api/account', { name: '<img src=x>' })).status, 200); assert.equal((await u.get('/api/config')).json.account.name, '<img src=x>');
  assert.equal((await u.post('/api/account/password', { current: 'errada-errada', password: 'nova-senha-1' })).status, 400);
  assert.equal((await u.post('/api/account/password', { current: PW, password: 'nova-senha-1' })).status, 200);
  assert.equal((await u.get('/api/config')).status, 200); assert.equal((await req('/api/config', { cookie: other })).status, 401);
  assert.equal((await req('/api/logout', { cookie: u.cookie })).status, 404, 'GET não encerra sessão'); assert.equal((await u.get('/api/config')).status, 200);
  const out = await u.post('/api/logout'); assert.match(out.headers.get('set-cookie'), /prumo=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax; Secure/);
  assert.equal((await u.get('/api/config')).status, 401);
  const v = await signup(), tries = []; for (let i = 0; i < 6; i++) tries.push((await v.post('/api/account/delete', { password: 'errada-errada' })).status);
  assert.deepEqual(tries, [400, 400, 400, 400, 400, 429]);
  for (const p of ['rules', 'sync', 'status', 'logout', 'account/delete', 'settings/cakto']) assert.equal((await fetch(base + '/api/' + p, { method: 'POST', headers: { cookie: v.cookie }, body: '{}' })).status, 403, p);
});

test('excluir a conta durante a sincronização: nada volta, nada mais sai, e as outras seguem', async () => {
  const u = await signup(); amount['sai'] = '1.00'; spend['M-sai'] = '500.00'; await conn(u, 'sai');
  assert.equal((await u.post('/api/rules', { name: 'R', threshold: 0, min_spend: 1, mode: 'pause' })).status, 200);
  let free; hold['sai'] = new Promise(ok => { free = ok; });
  withTenant(u.id, () => set('cakto_full_day', '')); const sync = u.post('/api/sync'); await wait(150);
  assert.equal((await u.post('/api/account/delete', { password: 'errada-errada' })).status, 400); assert.ok(files(u.id).length);
  const del = await u.post('/api/account/delete', { password: PW }); assert.equal(del.status, 200, del.text); assert.match(del.headers.get('set-cookie'), /Max-Age=0/);
  assert.deepEqual(files(u.id), []);
  const calls = caktoCalls.length, meta = metaAuth.filter(x => x === 'M-sai').length;
  free(); delete hold['sai']; await sync; await cycle(); await wait(150);
  assert.deepEqual(files(u.id), []); assert.ok(!caktoCalls.slice(calls).includes('sai')); assert.ok(metaAuth.filter(x => x === 'M-sai').length <= meta + 1);
  assert.equal((await u.get('/api/config')).status, 401); assert.equal((await req('/webhooks/cakto/' + u.hook, { post: '{}' })).status, 401);
  assert.equal((await login(u.email, PW)).status, 401); assert.equal((await A.get(period)).json.total.gross, 5000);
});

test('admin: só a conta do dono alcança; cadastro com campos extras não promove', async () => {
  const x = await signup({ admin: true, is_admin: 1, owner: 1, id: owner.id, hook: 'f'.repeat(32), terms_version: 'z' });
  assert.equal(x.admin, false); assert.notEqual(x.id, owner.id); assert.notEqual(x.hook, 'f'.repeat(32));
  await x.post('/api/account', { name: 'X', admin: true, is_admin: 1 });
  assert.equal((await x.get('/api/config')).json.account.admin, false); assert.equal(owner.admin, true);
  const q = `?from=${D}&to=${D}`, same = (a, b) => { assert.equal(a.status, 404); assert.equal(a.text, b.text); assert.deepEqual([...a.headers.keys()], [...b.headers.keys()]); };
  const noApi = await x.get('/api/nao-existe'), noPage = await x.get('/nao-existe');
  for (const p of ['/api/admin/overview' + q, `/api/admin/client${q}&id=${A.id}`, '/api/admin/x']) { same(await x.get(p), noApi); assert.equal((await req(p)).status, 401); assert.equal((await req(p)).text, (await req('/api/nao-existe')).text); }
  same(await x.get('/admin'), noPage);
  const v = await req('/admin'); assert.equal(v.status, 302); assert.equal(v.headers.get('location'), '/entrar');
  const O = p => req(p, { cookie: owner.cookie });
  const page = await O('/admin'); assert.equal(page.headers.get('cache-control'), 'no-store'); if (existsSync(new URL('../public/admin.html', import.meta.url))) assert.equal(page.status, 200);
  const r = await O('/api/admin/overview' + q); assert.equal(r.status, 200, r.text); assert.equal(r.json.clients.find(c => c.id === A.id).gross, 5000);
  for (const s of ['M-a', 'seg-', A.hook, 'pedido-1']) assert.ok(!r.text.includes(s), s);
  assert.equal((await O(`/api/admin/client${q}&id=${A.id}`)).json.total.gross, 5000);
  assert.equal((await req('/api/admin/overview', { cookie: owner.cookie, post: {} })).status, 404);
  assert.equal((await O('/api/config')).json.account.admin, true);
});

test('conexão derrubada: leitura repete uma vez; envio, nunca', async () => {
  const { http } = await import('../lib/util.js'); let n = 0;
  const [s, u] = await listen((q, r) => ++n % 2 ? q.socket.destroy() : json(r, { ok: 1 }));
  assert.equal((await http(u)).ok, true); assert.equal(n, 2);
  await assert.rejects(http(u, { method: 'POST', body: 'x' }), /Sem resposta/); assert.equal(n, 3); s.close(); s.closeAllConnections();
});

// ---------- partida, em processos próprios ----------
const SERVER = join(import.meta.dirname, '../server.js'), LIB = n => JSON.stringify(pathToFileURL(join(import.meta.dirname, '../lib', n)).href);
const clean = { ...process.env }; for (const k of ['OWNER_LOGIN', 'ADMIN_PASSWORD', 'TRUST_PROXY', 'DATA_DIR']) delete clean[k];
const run = (args, env) => new Promise(ok => {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { env: { ...clean, ...env } }); let out = '', up = false;
  const t = setTimeout(() => p.kill(), 20000), end = () => { clearTimeout(t); };
  const add = c => { out += c; const m = /http:\/\/localhost:(\d+)/.exec(out); if (m && !up) { up = true; end(); ok({ p, out, base: 'http://localhost:' + m[1], stop: () => new Promise(r => { p.once('exit', r); p.kill(); }) }); } };
  p.stdout.on('data', add); p.stderr.on('data', add); p.on('exit', code => { end(); if (!up) ok({ code, out }); });
});
const legacy = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prumo-antigo-'));
  // Encerrado sem fechar: parte dos dados só existe no WAL.
  await run(['--input-type=module', '-e', `import { set, db } from ${LIB('db.js')}; db.exec('PRAGMA wal_autocheckpoint=0'); set('meta_token','token-antigo'); db.exec("INSERT INTO rules VALUES(NULL,'Regra antiga','campaign','profit',0,1,1,'alert',1)"); process.kill(process.pid,'SIGKILL');`], { DATA_DIR: dir, DEFAULT_TENANT: '1' });
  assert.ok(existsSync(join(dir, 'prumo.db-wal'))); return dir;
};
const OWN = { OWNER_LOGIN: 'dono.teste', ADMIN_PASSWORD: 'dono-123' };
const http = async (b, path, o = {}) => { const r = await fetch(b + path, { ...o, headers: { 'x-prumo': '1', ...o.headers } }); return { status: r.status, text: await r.text(), cookie: r.headers.get('set-cookie')?.split(';')[0] }; };

test('partida: banco antigo vai para a conta do dono, uma vez só, e a senha trocada continua valendo', async () => {
  const dir = await legacy(), enter = (b, password) => http(b, '/api/login', { method: 'POST', body: JSON.stringify({ email: OWN.OWNER_LOGIN, password }) });
  let s = await run([SERVER], { DATA_DIR: dir, ...OWN }); assert.ok(s.base, s.out); assert.equal(existsSync(join(dir, 'prumo.db')), false);
  let l = await enter(s.base, OWN.ADMIN_PASSWORD); assert.equal(l.status, 200);
  assert.match((await http(s.base, '/api/rules', { headers: { cookie: l.cookie } })).text, /Regra antiga/); assert.equal(JSON.parse((await http(s.base, '/api/config', { headers: { cookie: l.cookie } })).text).meta.token, true);
  assert.equal((await http(s.base, '/api/account/password', { method: 'POST', headers: { cookie: l.cookie }, body: JSON.stringify({ current: OWN.ADMIN_PASSWORD, password: 'trocada-no-painel' }) })).status, 200);
  await s.stop();
  s = await run([SERVER], { DATA_DIR: dir, ...OWN }); assert.ok(s.base, s.out);
  assert.equal((await enter(s.base, OWN.ADMIN_PASSWORD)).status, 401); l = await enter(s.base, 'trocada-no-painel');
  assert.match((await http(s.base, '/api/rules', { headers: { cookie: l.cookie } })).text, /Regra antiga/); await s.stop();
  // Recuperar o acesso: volta a valer a senha do .env, e o log avisa sem mostrá-la.
  s = await run([SERVER], { DATA_DIR: dir, ...OWN, OWNER_RESET: '1' }); assert.match(s.out, /OWNER_RESET=1/); assert.ok(!s.out.includes(OWN.ADMIN_PASSWORD));
  assert.equal((await http(s.base, '/api/config', { headers: { cookie: l.cookie } })).status, 401); assert.equal((await enter(s.base, OWN.ADMIN_PASSWORD)).status, 200); await s.stop();
  // Os dois bancos juntos: para, explica e não mexe em nenhum.
  writeFileSync(join(dir, 'prumo.db'), 'conteudo'); const mine = join(dir, 'contas', readdirSync(join(dir, 'contas')).find(f => f.endsWith('.db'))), was = readFileSync(mine);
  s = await run([SERVER], { DATA_DIR: dir, ...OWN }); assert.equal(s.code, 1); assert.match(s.out, /dois bancos/);
  assert.equal(readFileSync(join(dir, 'prumo.db'), 'utf8'), 'conteudo'); assert.deepEqual(readFileSync(mine), was);
});

test('partida: recusa configuração perigosa sem tocar nos arquivos', async () => {
  const dir = await legacy(), before = readdirSync(dir).sort(), bytes = readFileSync(join(dir, 'prumo.db'));
  for (const [env, re] of [[{}, /OWNER_LOGIN e ADMIN_PASSWORD/], [{ OWNER_LOGIN: 'a@b.com' }, /ADMIN_PASSWORD/], [{ ADMIN_PASSWORD: 'dono-123' }, /OWNER_LOGIN/],
    ...['LOCAL', 'DEFAULT_TENANT', 'DEMO'].map(k => [{ NODE_ENV: 'production', ...OWN, [k]: '1' }, /login/]), [{ NODE_ENV: 'production', ...OWN, PUBLIC_URL: 'http://x.com' }, /https/]]) {
    const r = await run([SERVER], { DATA_DIR: dir, ...env }); assert.equal(r.code, 1, JSON.stringify(env) + r.out); assert.match(r.out, re);
  }
  assert.deepEqual(readdirSync(dir).sort(), before); assert.deepEqual(readFileSync(join(dir, 'prumo.db')), bytes);
  const e = mkdtempSync(join(tmpdir(), 'prumo-vazio-')), r = await run([SERVER], { DATA_DIR: e, OWNER_LOGIN: 'a@b.com', ADMIN_PASSWORD: 'curta' }); assert.equal(r.code, 1); assert.match(r.out, /8 a 200/);
});

test('contas.db de versão anterior ganha as colunas novas, e o dono vira admin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prumo-migra-')); mkdirSync(join(dir, 'contas'));
  const run1 = () => run(['--input-type=module', '-e', `const A = await import(${LIB('accounts.js')}); console.log(JSON.stringify([await A.ensureOwner('dono.teste','dono-123'), ...A.listUsers()].map(u => [u.email, u.admin])));`], { DATA_DIR: dir });
  await run1(); cpSync(join(dir, 'contas.db'), join(dir, 'x.db')); const d = new DatabaseSync(join(dir, 'contas.db'));
  for (const c of ['is_admin', 'terms_at', 'terms_version']) d.exec('ALTER TABLE users DROP COLUMN ' + c);
  d.exec("INSERT INTO users(id,name,email,pass,hook,created_at) VALUES('" + '1'.repeat(32) + "','Z','z@exemplo.com','0:0','h','2026')"); d.close();
  assert.deepEqual(JSON.parse((await run1()).out), [['dono.teste', true], ['z@exemplo.com', false], ['dono.teste', true]]);
});

test('LOCAL e DEMO: sem login, "/" abre o painel e as rotas de conta não existem', async () => {
  for (const mode of ['LOCAL', 'DEMO']) {
    const dir = mkdtempSync(join(tmpdir(), 'prumo-modo-')), s = await run([SERVER], { DATA_DIR: dir, PUBLIC_URL: '', [mode]: '1' }); assert.ok(s.base, s.out);
    for (const p of ['/', '/app', '/index.html']) assert.match((await http(s.base, p)).text, /id="app"/);
    const c = JSON.parse((await http(s.base, '/api/config')).text); assert.equal(c.account, null); assert.ok(c.webhook_url.endsWith('/webhooks/cakto'));
    for (const p of ['signup', 'login', 'logout', 'password/forgot', 'password/reset', 'account', 'account/password', 'account/delete', 'admin/overview']) assert.equal((await http(s.base, '/api/' + p, { method: 'POST', body: '{}' })).status, 404, p);
    assert.equal((await http(s.base, '/api/admin/overview')).status, 404); assert.equal((await http(s.base, '/admin')).status, 404);
    assert.equal((await http(s.base, '/api/expenses', { method: 'POST', body: JSON.stringify({ name: 'x', amount: 1, start_day: D }) })).status, 200);
    const r = await http(s.base, `/api/report?from=${D}&to=${D}`); assert.equal(r.status, 200); if (mode === 'DEMO') assert.equal(JSON.parse(r.text).rows.length, 0);
    if (mode === 'LOCAL') { assert.equal(existsSync(join(dir, 'contas.db')), false); assert.ok(existsSync(join(dir, 'prumo.db'))); }
    await s.stop();
  }
});
