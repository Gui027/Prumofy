// Testa o sistema contra servidores falsos da Cakto e da Meta, sem tocar em contas reais.
// O cálculo roda no banco único (DEFAULT_TENANT); o acesso, na conta do dono. O isolamento fica em server.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const listen = h => new Promise(ok => { const s = createServer({ keepAliveTimeout: 60e3 }, h).listen(0, () => ok([s, 'http://127.0.0.1:' + s.address().port])); });
const body = async r => { let b = ''; for await (const c of r) b += c; return b; };
let orders = [], metaStatus = {}, posts = [], refuse = false, metaSpend = { 1111111111: '100.00', 2222222222: '200.00' };
const [cs, cu] = await listen(async (q, r) => {
  const u = new URL(q.url, 'http://x'), j = (o, c = 200) => { r.writeHead(c); r.end(JSON.stringify(o)); };
  if (u.pathname.endsWith('/token/')) { const good = new URLSearchParams(await body(q)).get('client_secret') === 'ok'; return j(good ? { access_token: 'T', expires_in: 36000 } : { error: 'invalid_client' }, good ? 200 : 401); }
  if (q.headers.authorization !== 'Bearer T') return j({}, 401);
  const all = orders.filter(o => (o.currency || 'BRL') === u.searchParams.get('currency')), p = +u.searchParams.get('page');
  j({ count: all.length, next: p * 2 < all.length ? 'x' : null, results: all.slice(p * 2 - 2, p * 2) });
});
const [ms, mu] = await listen(async (q, r) => {
  const u = new URL(q.url, 'http://x'), j = (o, c = 200) => { r.writeHead(c); r.end(JSON.stringify(o)); }, id = u.pathname.split('/')[2];
  if (q.headers.authorization !== 'Bearer M') return j({ error: { code: 190, message: 'bad' } }, 400);
  if (q.method === 'POST') { const st = new URLSearchParams(await body(q)).get('status'); posts.push([id, st]); if (!refuse) metaStatus[id] = st; return j({ success: true }); }
  if (u.pathname.endsWith('/me/adaccounts')) return j({ data: [{ id: 'act_9', name: 'A', currency: 'BRL' }] });
  if (u.pathname.endsWith('/campaigns')) return j({ data: ['1111111111', '2222222222'].map((x, i) => ({ id: x, name: 'C' + i, status: metaStatus[x] || 'ACTIVE', effective_status: metaStatus[x] || 'ACTIVE' })) });
  if (u.pathname.endsWith('/insights')) {
    const t = JSON.parse(u.searchParams.get('time_range'));
    if (u.searchParams.get('level') !== 'campaign' || !(t.since <= D && t.until >= D)) return j({ data: [] });
    const after = u.searchParams.get('after'), x = after ? '2222222222' : '1111111111';
    return j({ data: [{ campaign_id: x, campaign_name: x, spend: metaSpend[x], date_start: D }], paging: after ? {} : { next: 'x', cursors: { after: 'z' } } });
  }
  if (/^\d+$/.test(id)) return j({ status: metaStatus[id] || 'ACTIVE', effective_status: metaStatus[id] || 'ACTIVE' });
  j({ data: [] });
});
Object.assign(process.env, { DATA_DIR: mkdtempSync(join(tmpdir(), 'prumo')), CAKTO_BASE: cu, META_BASE: mu, ADMIN_PASSWORD: 'senha-de-teste', OWNER_LOGIN: 'dono.teste', DEFAULT_TENANT: '1', PORT: '0' });
for (const k of ['LOCAL', 'DEMO', 'NODE_ENV', 'PUBLIC_URL']) delete process.env[k];
const { today, dayOf } = await import('../lib/util.js');
const D = today(), NOW = new Date().toISOString();
const { db, set, get, withTenant } = await import('../lib/db.js');
const cakto = await import('../lib/cakto.js'), meta = await import('../lib/meta.js'), { report } = await import('../lib/metrics.js'), rules = await import('../lib/rules.js');
const { server } = await import('../server.js');
if (!server.listening) await new Promise(r => server.once('listening', r));
const base = 'http://127.0.0.1:' + server.address().port;
const owner = (await import('../lib/accounts.js')).listUsers()[0].id, LOGIN = '{"email":"dono.teste","password":"senha-de-teste"}';
test.after(() => { cs.close(); ms.close(); server.close(); setTimeout(() => process.exit(), 100); });

const order = (id, o = {}) => ({ id, refId: 'R' + id, status: 'paid', offer_type: 'main', product: { id: 'p', name: 'P' }, amount: '100.00', fees: '7.48',
  commissions: [{ userId: '1', type: 'producer', commissionValue: 92.52 }], paymentMethod: 'pix', createdAt: NOW, paidAt: NOW, utm_campaign: '1111111111', ...o });

test('sincroniza as duas pontas e calcula o lucro até o centavo', async () => {
  set('cakto_client_id', 'a'); set('cakto_client_secret', 'ok'); set('meta_token', 'M');
  set('meta_accounts', JSON.stringify([{ id: 'act_9', name: 'A', currency: 'BRL' }]));
  orders = [order('1'), order('2', { utm_campaign: 'C0|1111111111' }), order('3', { status: 'refunded' }),
    order('4', { parent_order: 'R1', offer_type: 'orderbump', utm_campaign: '', amount: '50.00', commissions: [{ type: 'producer', commissionValue: 45 }] }),
    order('5', { status: 'waiting_payment', paidAt: null }), order('6', { currency: 'USD' })];
  assert.equal(await cakto.sync(3), 6);
  await meta.sync(2);
  const r = report(D, D), t = r.total;
  assert.equal(t.gross, 25000); assert.equal(t.net, 9252 * 2 + 4500); assert.equal(t.spend, 30000); assert.equal(t.adTax, 4149);
  assert.equal(t.profit, 23004 - 34149); assert.equal(t.refunds, 10000); assert.equal(t.sales, 2); assert.equal(t.items, 3);
  assert.equal(r.pending.count, 1); assert.equal(r.quality.foreign, 1); assert.equal(r.quality.unattributed, 0);
  const c = r.rows.find(x => x.id === '1111111111');
  assert.equal(c.profit, 23004 - 11383); assert.equal(r.rows.reduce((s, x) => s + x.profit, 0), t.profit);
  db.prepare("INSERT INTO expenses VALUES(NULL,'x',1000,'once',?,NULL)").run(D);
  assert.equal(report(D, D).total.profit, t.profit - 1000); db.exec('DELETE FROM expenses');
});
test('no ROAS de empate, o lucro é zero', () => {
  set('revenue_tax_pct', '6');
  const c = report(D, D).rows.find(x => x.id === '1111111111');
  const spend = c.gross / c.breakeven;
  assert.ok(Math.abs(c.net - c.revTax - spend * 1.1383 - c.refundCost) < 1); set('revenue_tax_pct', '0');
});
test('usa a sua comissão quando você é coprodutor', () => {
  const o = { amount: 100, fees: 5, commissions: [{ user: 'a@x.com', type: 'producer', totalAmount: 50 }, { user: 'Eu@x.com', type: 'coproducer', totalAmount: 45 }] };
  assert.equal(cakto.myNet(o, 'eu@x.com').net, 4500); assert.equal(cakto.myNet(o, '').net, 5000);
});
test('webhook: aceita assinatura certa, recusa errada ou velha e não desfaz reembolso', async () => {
  set('cakto_webhook_secret', 'segredo');
  const post = (o, { key = 'segredo', ts = String(Math.floor(Date.now() / 1000)) } = {}) => {
    const b = JSON.stringify(o);
    return fetch(base + '/webhooks/cakto', { method: 'POST', body: b, headers: { 'x-cakto-timestamp': ts, 'x-cakto-signature': 'v1=' + createHmac('sha256', key).update(ts + '.' + b).digest('hex') } });
  };
  const e = (event, status) => ({ event, data: order('w1', { status, amount: 100, commissions: [{ type: 'producer', totalAmount: 92.52 }] }) });
  const st = () => db.prepare("SELECT status FROM orders WHERE id='w1'").get()?.status;
  assert.equal((await post(e('purchase_approved', 'paid'), { key: 'x' })).status, 401);
  assert.equal((await post(e('purchase_approved', 'paid'), { ts: '1000' })).status, 401);
  assert.equal(st(), undefined);
  assert.equal((await post(e('purchase_approved', 'paid'))).status, 200); await post(e('purchase_approved', 'paid'));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM orders WHERE id='w1'").get().n, 1);
  await post(e('refund', 'refunded')); await post(e('purchase_approved', 'paid')); assert.equal(st(), 'refunded');
  assert.equal((await post({ event: 'checkout_abandonment', data: {} })).status, 200);
  db.exec("DELETE FROM orders WHERE id='w1'");
});
test('converte venda em dólar quando há cotação', () => {
  set('usd_brl', '5'); const r = report(D, D); assert.equal(r.total.gross, 75000); assert.equal(r.quality.foreign, 0);
  set('usd_brl', ''); db.exec("DELETE FROM orders WHERE id='6'");
});
test('regra pausa só a campanha no prejuízo, e só com dados frescos', async () => {
  db.prepare("INSERT INTO rules VALUES(NULL,'R','campaign','profit',-50,5000,1,'pause',1)").run();
  set('cakto_last_sync', new Date(Date.now() - 3600e3).toISOString()); posts = [];
  assert.deepEqual(await rules.run(), [['alert', '2222222222']]); assert.equal(posts.length, 0);
  set('cakto_last_sync', new Date().toISOString());
  assert.deepEqual(await rules.run(), [['pause', '2222222222']]); assert.deepEqual(posts, [['2222222222', 'PAUSED']]);
  await meta.setStatus('2222222222', 'ACTIVE'); assert.deepEqual(await rules.run(), []);
});
test('não mostra como pausada se a Meta não confirmar', async () => {
  refuse = true; await assert.rejects(meta.setStatus('1111111111', 'PAUSED'), /não confirmou/); refuse = false;
  assert.equal(db.prepare("SELECT status FROM objects WHERE id='1111111111'").get().status, 'ACTIVE');
});
test('acesso: exige senha e não devolve segredos', async () => {
  withTenant(owner, () => { set('meta_token', 'M'); set('cakto_webhook_secret', 'segredo'); set('cakto_client_id', 'a'); set('cakto_client_secret', 'ok'); });
  assert.equal((await fetch(base + '/api/config')).status, 401);
  const h = { 'x-prumo': '1' };
  assert.equal((await fetch(base + '/api/login', { method: 'POST', headers: h, body: LOGIN.replace('senha-de', 'errada') })).status, 401);
  const l = await fetch(base + '/api/login', { method: 'POST', headers: h, body: LOGIN });
  const cookie = l.headers.get('set-cookie').split(';')[0];
  const t = await (await fetch(base + '/api/config', { headers: { cookie } })).text();
  assert.ok(t.includes('webhook_url') && !t.includes('segredo'));
  assert.equal((await fetch(base + '/api/sync', { method: 'POST', headers: { cookie } })).status, 403);
  withTenant(owner, () => { assert.notEqual(db.prepare("SELECT v FROM settings WHERE k='meta_token'").get().v, 'M'); assert.equal(get('meta_token'), 'M'); });
  assert.equal((await fetch(base + '/../data/secret.key')).status, 404);
});
test('conectar a Cakto: confere a chave na hora e mantém a antiga se a nova falhar', async () => {
  const h = { 'x-prumo': '1' }, l = await fetch(base + '/api/login', { method: 'POST', headers: h, body: LOGIN }), cookie = l.headers.get('set-cookie').split(';')[0];
  const save = o => fetch(base + '/api/settings/cakto', { method: 'POST', headers: { ...h, cookie }, body: JSON.stringify(o) });
  const bad = await save({ client_id: 'x', client_secret: 'errado' }); assert.equal(bad.status, 400); assert.match((await bad.json()).error, /recusou/);
  withTenant(owner, () => { assert.equal(get('cakto_client_id'), 'a'); assert.equal(get('cakto_client_secret'), 'ok'); });
  const ok = await save({ client_id: 'a', client_secret: 'ok' }); assert.equal((await ok.json()).found, orders.filter(o => !o.currency).length);
});
test('ajustes da Meta aceitam zero manual e campo vazio para voltar ao automático', async () => {
  const headers = { 'x-prumo': '1' };
  const login = await fetch(base + '/api/login', { method: 'POST', headers, body: LOGIN });
  headers.cookie = login.headers.get('set-cookie').split(';')[0];
  for (const rate of [0, '']) {
    const body = JSON.stringify({ ad_tax_pct: rate, revenue_tax_pct: 0, refund_cost: 0 });
    const response = await fetch(base + '/api/settings/calc', { method: 'POST', headers, body });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).calc.ad_tax_pct, String(rate));
  }
});
test('o dia da venda segue o horário de Brasília', () => assert.equal(dayOf('2026-12-15T02:30:00Z'), '2026-12-14'));
