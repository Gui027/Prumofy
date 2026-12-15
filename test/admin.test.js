import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'prumo-admin-'));
process.env.DATA_DIR = dir;
for (const k of ['LOCAL', 'DEMO', 'DEFAULT_TENANT', 'MAX_ACCOUNTS']) delete process.env[k];
const { closeTenant, db, deleteTenant, KEY, set, withTenant } = await import('../lib/db.js');
const { createSession, createUser, deleteUser, listUsers, rename } = await import('../lib/accounts.js');
const { previous, report } = await import('../lib/metrics.js');
const { adminRoutes, forgetClient, limits } = await import('../lib/admin.js');

const FROM = '2026-06-01', TO = '2026-06-30', PASS = 'senha-de-teste-1';
const file = u => join(dir, 'contas', u.id + '.db');
const call = (route, q) => adminRoutes['GET /api/admin/' + route](null, new URLSearchParams(q));
const overview = (q = {}) => call('overview', { from: FROM, to: TO, ...q });
const client = (u, q = {}) => call('client', { id: u.id, from: FROM, to: TO, ...q });
const line = (o, u) => o.clients.find(c => c.id === u.id);
let n = 0;
const user = name => createUser({ name, email: `${name.toLowerCase()}@teste.example`, password: PASS });
const order = (day, amount, net, { product = 'Curso', status = 'paid', utm = 'c1', type = 'main', currency = 'BRL' } = {}) =>
  db.prepare(`INSERT INTO orders(id,ref_id,parent_ref,status,offer_type,product_name,currency,method,amount,net,net_exact,created_day,paid_day,utm_source,utm_campaign,utm_medium,utm_content)
    VALUES(?,?,'',?,?,?,?,'pix',?,?,1,?,?,'FONTE-BRUTA',?,'MEIO-BRUTO','CONTEUDO-BRUTO')`)
    .run('PEDIDO-' + ++n, 'REF-' + n, status, type, product, currency, amount, net, day, day, utm);
const campaign = (id, name, status = 'ACTIVE') => db.prepare("INSERT INTO objects VALUES(?,'campaign',NULL,'act_1',?,?,?,5000)").run(id, name, status, status);
const spend = (day, id, v) => db.prepare("INSERT INTO spend VALUES(?,'campaign',?,'act_1',?,100,10)").run(day, id, v);
const simple = (u, gross, cost) => withTenant(u.id, () => {
  set('ad_tax_pct', '0'); campaign('c1', 'Campanha ' + u.name);
  if (gross) order('2026-06-10', gross, gross);
  if (cost) spend('2026-06-10', 'c1', cost);
});
// Silencia e guarda o que o módulo registra.
const quiet = async fn => {
  const old = console.error, log = [];
  console.error = (...a) => log.push(a.join(' '));
  try { await fn(); } finally { console.error = old; }
  return log;
};

const A = await user('Ana'), B = await user('Bia'), C = await user('Caio'), D = await user('Duda'), E = await user('Edu'), F = await user('Fabi'), G = await user('Gil');
const SECRETS = ['TOKEN-META-SECRETO', 'CHAVE-CAKTO-SECRETA', 'WEBHOOK-SECRETO', 'ID-CAKTO-PRIVADO'];
const session = createSession(A.id);
withTenant(A.id, () => {
  set('cakto_client_id', SECRETS[3]); set('cakto_client_secret', SECRETS[1]); set('cakto_webhook_secret', SECRETS[2]);
  set('meta_token', SECRETS[0]); set('meta_accounts', JSON.stringify([{ id: 'act_1', name: 'Conta', currency: 'BRL' }]));
  set('cakto_last_sync', '2026-06-30T10:00:00.000Z'); set('meta_last_sync', '2026-06-30T09:00:00.000Z');
  set('revenue_tax_pct', '6'); set('refund_cost', '3.5'); set('usd_brl', '5');
  db.prepare("INSERT INTO expenses VALUES(NULL,'Ferramenta',9900,'monthly','2026-01-01',NULL)").run();
  campaign('c1', 'Antiga'); campaign('c2', 'Nova'); campaign('c3', 'Parada', 'PAUSED');
  order('2026-05-10', 10000, 9000); order('2026-06-05', 50000, 45000); order('2026-06-06', 2000, 1800, { product: 'Bônus', type: 'orderbump' });
  order('2026-06-07', 3000, 2500, { currency: 'USD', utm: 'c2', product: 'Mentoria' });
  order('2026-04-01', 700, 600, { product: 'Voltou', status: 'refunded' }); order('2026-06-08', 700, 600, { product: 'Voltou', utm: 'sem-campanha' });
  order('2026-07-02', 50000, 45000); order('2026-06-09', 1000, 900, { status: 'refunded' });
  spend('2026-05-10', 'c1', 4000); spend('2026-06-05', 'c1', 15000); spend('2026-06-07', 'c2', 3000);
});
simple(B, 20000, 10000); // ROI 1, lucro 100
simple(C, 40000, 20000); // ROI 1, lucro 200: vence o empate
simple(D, 5000, 10000);  // ROI -0,5
simple(E, 90000, 0);     // sem gasto em anúncios: fim da lista, apesar do maior lucro e do ROI 8 que a despesa gera
withTenant(E.id, () => db.prepare("INSERT INTO expenses VALUES(NULL,'Ferramenta',10000,'once','2026-06-02',NULL)").run());
withTenant(F.id, () => db.prepare('SELECT 1').get()); // banco vazio
// G: banco ainda não existe

beforeEach(() => { Object.assign(limits, { ttl: 60e3, stale: 600e3, budget: 20e3 }); for (const u of listUsers()) forgetClient(u.id); });
after(() => {
  for (const u of listUsers()) closeTenant(u.id);
  // contas.db fica aberto até o fim do processo: no Windows, a pasta temporária pode sobrar com esse arquivo.
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
});

test('ranking: ROI, empate pelo lucro, sem investimento no fim', async () => {
  const o = await overview(), names = o.clients.map(c => c.name);
  assert.equal(line(o, B).roi, line(o, C).roi);
  assert.ok(names.indexOf('Caio') < names.indexOf('Bia') && names.indexOf('Bia') < names.indexOf('Duda'));
  const ranked = o.clients.filter(c => c.rank !== null);
  assert.deepEqual(ranked.map(c => c.rank), [1, 2, 3, 4]);
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1].roi >= ranked[i].roi);
  assert.deepEqual(names.slice(4), ['Edu', 'Fabi', 'Gil']);
  assert.ok(o.clients.slice(4).every(c => c.spend === 0 && c.rank === null));
  assert.equal(line(o, E).roi, 8, 'o ROI do cliente continua visível, só não disputa posição');
  assert.equal(o.partial, false);
});

test('números iguais aos que o cliente vê em report()', async () => {
  const o = await overview();
  let profit = 0, invested = 0;
  for (const u of [A, B, C, D, E, F]) {
    const r = withTenant(u.id, () => report(FROM, TO)), c = line(o, u);
    for (const k of ['gross', 'spend', 'adCost', 'net', 'profit', 'roi', 'roas', 'sales']) assert.equal(c[k], r.total[k], u.name + ' ' + k);
    assert.equal(c.offers, r.products.length);
    profit += r.total.profit; invested += r.total.adCost + r.total.expenses;
    const d = await client(u);
    assert.deepEqual(d.total, r.total);
    assert.deepEqual(d.days, r.days);
    assert.deepEqual(d.previous, withTenant(u.id, () => previous(FROM, TO)));
    assert.equal(d.campaigns.length, r.rows.length);
  }
  assert.equal(o.totals.profit, profit);
  assert.equal(o.totals.roi, profit / invested);
});

test('formato do contrato e conexões', async () => {
  const o = await overview(), a = line(o, A);
  assert.deepEqual(Object.keys(o), ['from', 'to', 'updated_at', 'partial', 'totals', 'clients']);
  assert.deepEqual(Object.keys(o.totals), ['clients', 'connected', 'gross', 'adCost', 'profit', 'roi', 'new_offers']);
  for (const c of o.clients) assert.deepEqual(Object.keys(c), ['rank', 'id', 'name', 'email', 'created_at', 'cakto', 'meta', 'last_sync', 'gross', 'spend',
    'adCost', 'net', 'profit', 'roi', 'roas', 'sales', 'offers', 'new_offers', 'new_campaigns', 'active_campaigns', 'error']);
  assert.deepEqual([o.totals.clients, o.totals.connected], [7, 1]);
  assert.deepEqual([a.cakto, a.meta, a.last_sync, a.active_campaigns], [true, true, '2026-06-30T10:00:00.000Z', 2]);
  assert.deepEqual([line(o, B).cakto, line(o, B).meta, line(o, B).last_sync], [false, false, null]);
});

test('is_new: primeira venda ou primeiro gasto dentro do período', async () => {
  const d = await client(A), offer = x => d.offers.find(p => p.name === x), camp = x => d.campaigns.find(c => c.name === x);
  assert.deepEqual(Object.keys(d), ['client', 'total', 'previous', 'days', 'offers', 'campaigns']);
  assert.deepEqual(Object.keys(d.offers[0]), ['name', 'first_sale', 'last_sale', 'gross', 'net', 'items', 'is_new']);
  assert.deepEqual(Object.keys(d.campaigns[0]), ['name', 'status', 'effective_status', 'first_spend', 'adCost', 'gross', 'profit', 'roi', 'sales', 'is_new']);
  assert.deepEqual([offer('Curso').first_sale, offer('Curso').last_sale, offer('Curso').is_new], ['2026-05-10', '2026-07-02', false]);
  assert.equal(offer('Bônus').is_new, true);
  assert.equal(offer('Voltou').is_new, false, 'venda reembolsada antes do período já era uma venda');
  assert.deepEqual([camp('Antiga').first_spend, camp('Antiga').is_new], ['2026-05-10', false]);
  assert.deepEqual([camp('Nova').first_spend, camp('Nova').is_new], ['2026-06-07', true]);
  assert.deepEqual([camp('Sem campanha identificada').first_spend, camp('Sem campanha identificada').is_new], [null, false]);
});

test('new_offers e new_campaigns batem com o is_new do detalhe', async () => {
  const o = await overview();
  let sum = 0;
  for (const u of listUsers()) {
    const d = await client(u), c = line(o, u);
    assert.equal(c.new_offers, d.offers.filter(x => x.is_new).length, u.name);
    assert.equal(c.new_campaigns, d.campaigns.filter(x => x.is_new).length, u.name);
    sum += c.new_offers;
  }
  assert.deepEqual([line(o, A).offers, line(o, A).new_offers, line(o, A).new_campaigns], [4, 2, 1]); // Bônus e Mentoria; Nova
  assert.deepEqual([line(o, E).new_offers, line(o, E).new_campaigns, line(o, G).new_offers, line(o, G).new_campaigns], [1, 0, 0, 0]);
  assert.equal(o.totals.new_offers, sum);
  const may = await overview({ from: '2026-05-01', to: '2026-05-31' });
  assert.deepEqual([line(may, A).new_offers, line(may, A).new_campaigns, may.totals.new_offers], [1, 1, 1]);
});

test('banco inexistente: zeros no mesmo formato, sem criar arquivo', async () => {
  const o = await overview(), d = await client(G), empty = await client(F);
  assert.equal(line(o, G).error, null);
  assert.equal(line(o, G).profit, 0);
  assert.deepEqual({ ...d, client: null }, { ...empty, client: null });
  assert.deepEqual(Object.keys(d.client), Object.keys(empty.client));
  assert.equal(existsSync(file(G)), false);
});

test('nenhum segredo na resposta', async () => {
  const out = JSON.stringify([await overview(), ...await Promise.all(listUsers().map(u => client(u)))]);
  const raw = withTenant(A.id, () => db.prepare("SELECT v FROM settings WHERE k IN ('meta_token','cakto_client_secret','cakto_webhook_secret')").all().map(r => r.v));
  assert.equal(raw.length, 3);
  for (const s of [...SECRETS, ...raw, ...listUsers().map(u => u.hook), session, KEY.toString('hex'), PASS, 'PEDIDO-', 'REF-', '-BRUT', 'sem-campanha', 'act_1', dir])
    assert.ok(!out.includes(s), 'vazou: ' + s);
  assert.doesNotMatch(out, /"(hook|pass|hash|token|secret|utm_\w+|client_id|cakto_email)"/);
});

test('id e período inválidos', async () => {
  for (const q of [{ from: '' }, { to: 'x' }, { from: '2026-07-01' }, { from: '2025-01-01' }, { from: '0000-01-01', to: '0000-01-02' }, { from: '9999-12-01', to: '9999-12-31' }]) {
    await assert.rejects(overview(q), { status: 400, message: 'Período inválido.' });
    await assert.rejects(client(A, q), { status: 400 });
  }
  await assert.rejects(call('overview', {}), { status: 400 });
  for (const id of ['', '../contas', A.id.toUpperCase() + 'x', A.id + '\n']) await assert.rejects(client({ id }), { status: 400 });
  const none = { id: randomBytes(16).toString('hex') };
  await assert.rejects(client(none), { status: 404 });
  assert.equal(existsSync(file(none)), false);
});

test('cache por conta e período; nome sempre atual; forgetClient limpa', async () => {
  const one = await overview(), det = await client(B);
  withTenant(B.id, () => order('2026-06-11', 1000, 1000));
  rename(B.id, 'Beatriz');
  const two = await overview();
  assert.equal(line(two, B).gross, line(one, B).gross);
  assert.equal(two.updated_at, one.updated_at);
  assert.equal(line(two, B).name, 'Beatriz');
  assert.equal((await client(B)).total.gross, det.total.gross);
  assert.equal(line(await overview({ from: '2026-06-11' }), B).gross, 1000, 'outro período não usa o mesmo cálculo');
  forgetClient(B.id);
  assert.equal(line(await overview(), B).gross, line(one, B).gross + 1000);
  assert.equal((await client(B)).total.gross, det.total.gross + 1000);
  withTenant(B.id, () => order('2026-06-12', 1000, 1000));
  limits.ttl = 0;
  assert.equal(line(await overview(), B).gross, line(one, B).gross + 2000, 'vencido, calcula de novo');
});

test('pedidos iguais dividem o cálculo e a fila tem limite', async () => {
  const [a, b] = await Promise.all([overview(), overview()]);
  assert.equal(a, b);
  const many = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(i => overview({ from: '2026-06-0' + i })));
  assert.deepEqual(many.map(r => r.status === 'fulfilled' ? 200 : r.reason.status), [200, 200, 200, 200, 503, 503]);
  assert.equal((await overview()).partial, false, 'a fila volta a andar');
});

test('sem tempo: responde parcial e completa nos pedidos seguintes', async () => {
  limits.budget = 0;
  const o = await overview();
  assert.equal(o.partial, true);
  assert.ok(o.clients.every(c => c.error && c.roi === null && c.rank === null));
  limits.budget = 20e3;
  assert.equal((await overview()).partial, false);
  limits.ttl = 0; limits.budget = 0;
  const old = await overview();
  assert.equal(old.partial, true);
  assert.ok(old.clients.every(c => !c.error), 'usa o cálculo vencido em vez de esconder a conta');
});

test('erro em uma conta não derruba as demais nem mostra o detalhe', async () => {
  const X = await user('Xis');
  withTenant(X.id, () => db.prepare('SELECT 1').get()); closeTenant(X.id);
  for (const s of ['-wal', '-shm']) rmSync(file(X) + s, { force: true });
  writeFileSync(file(X), 'isto não é um banco '.repeat(500));
  const log = await quiet(async () => {
    const o = await overview(), x = line(o, X);
    assert.equal(o.partial, true);
    assert.equal(o.clients.at(-1).id, X.id);
    assert.deepEqual([x.rank, x.roi, x.profit, x.error], [null, null, null, 'Não foi possível calcular esta conta.']);
    assert.equal(line(o, C).error, null);
    await assert.rejects(client(X), { status: 502, message: 'Não foi possível calcular esta conta.' });
  });
  assert.ok(log.length === 2 && log.every(l => l.includes(X.id) && !l.includes('@')));
  await deleteUser(X.id, PASS); deleteTenant(X.id); forgetClient(X.id);
});

test('segredo corrompido não impede a leitura', async () => {
  withTenant(D.id, () => { set('cakto_client_id', 'x'); db.prepare("INSERT INTO settings VALUES('cakto_client_secret','lixo')").run(); });
  const c = line(await overview(), D);
  assert.deepEqual([c.cakto, c.error], [true, null]);
});

test('conta excluída durante o cálculo some e o banco não volta', async () => {
  const Y = await user('Ypsilon');
  simple(Y, 10000, 5000);
  const real = Y.id;
  await overview(); await client(Y);
  forgetClient(real);
  // A exclusão acontece na primeira pausa, com os dois cálculos em andamento.
  const going = Promise.allSettled([overview({ to: '2026-06-29' }), client(Y)]);
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(join(dir, 'contas.db'));
  raw.exec('PRAGMA foreign_keys=ON'); raw.prepare('DELETE FROM users WHERE id=?').run(real); raw.close();
  deleteTenant(real); forgetClient(real);
  const [o, d] = await going;
  assert.equal(o.status, 'fulfilled');
  assert.equal(line(o.value, Y), undefined);
  assert.equal(o.value.totals.clients, 7);
  assert.equal(d.reason?.status, 404);
  assert.equal(line(await overview(), Y), undefined);
  await assert.rejects(client(Y), { status: 404 });
  assert.equal(existsSync(file(Y)), false);
});

test('contas excluídas do banco, mas ainda listadas, não recriam o arquivo', async () => {
  const Z = await user('Zeca');
  simple(Z, 10000, 5000);
  deleteTenant(Z.id); // antes de deleteUser, de propósito
  assert.equal(line(await overview(), Z).gross, 0);
  await client(Z);
  assert.equal(existsSync(file(Z)), false);
  await deleteUser(Z.id, PASS); forgetClient(Z.id);
});
