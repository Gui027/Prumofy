// Isolamento entre contas. Roda no modo de produção: sem conta corrente, nada abre.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

for (const k of ['LOCAL', 'DEMO', 'DEFAULT_TENANT']) delete process.env[k];
const DATA = process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'prumo-contas'));
const wait = ms => new Promise(r => setTimeout(r, ms)), newId = () => randomBytes(16).toString('hex');
const file = id => join(DATA, 'contas', id + '.db');
const child = (code, env = {}) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code],
  { env: { ...process.env, ...env }, encoding: 'utf8' });
const lib = n => JSON.stringify(pathToFileURL(join(import.meta.dirname, '../lib', n)).href);

// Cakto falsa: o token emitido revela qual client_id o pediu.
let issued = [], used = [], hooks = [], slow = 0;
const fake = createServer(async (q, r) => {
  let b = ''; for await (const c of q) b += c;
  const j = (o, c = 200) => { r.writeHead(c); r.end(JSON.stringify(o)); };
  if (q.url.includes('/token/')) {
    const id = new URLSearchParams(b).get('client_id'); issued.push(id); await wait(slow);
    return j({ access_token: 'T-' + id, expires_in: 36000 });
  }
  const who = q.headers.authorization.slice(9); used.push(who);
  await wait(5);
  if (q.url.includes('/products/')) return j({ results: [{ id: 'p' }], next: null });
  if (q.url.includes('/webhook/')) { hooks.push(JSON.parse(b).url); return j({ fields: { secret: 'sec-' + who } }); }
  const brl = q.url.includes('currency=BRL');
  j({ count: 1, next: null, results: brl ? [{ id: 'mesmo-id', status: 'paid', amount: who === 'a' ? 10 : 20, createdAt: new Date().toISOString() }] : [] });
});
await new Promise(ok => fake.listen(0, '127.0.0.1', ok));
process.env.CAKTO_BASE = 'http://127.0.0.1:' + fake.address().port;

const D = await import('../lib/db.js'), { db, get, set, tx, withTenant, tenantId, closeTenant, deleteTenant, adoptLegacy } = D;
const cakto = await import('../lib/cakto.js'), meta = await import('../lib/meta.js');
const A = newId(), B = newId(), ids = [A, B];
test.after(() => { fake.close(); fake.closeAllConnections(); for (const f of readdirSync(join(DATA, 'contas'))) if (f.endsWith('.db')) closeTenant(f.slice(0, 32)); rmSync(DATA, { recursive: true, force: true }); });

test('sem conta corrente, todo acesso lança erro e nenhum banco é criado', () => {
  const none = /sem conta corrente/, s = db.prepare('SELECT 1');
  for (const f of [() => get('usd_brl'), () => set('usd_brl', '5'), () => tx(() => {}), () => db.exec('SELECT 1'), () => s.get(), () => s.all(), () => s.run(), () => s.iterate(), () => meta.accounts()])
    assert.throws(f, none);
  assert.equal(tenantId(), null); assert.equal(existsSync(join(DATA, 'prumo.db')), false); assert.equal(existsSync(join(DATA, 'contas')), false);
});
test('ID inválido nunca vira caminho de arquivo', () => {
  for (const id of ['', '..', '../prumo', A + '/', A + '\n', A.toUpperCase() + 'G', A.slice(1), A + 'a', null, undefined, 1, [A], {}])
    for (const f of [x => withTenant(x, () => 1), closeTenant, deleteTenant, adoptLegacy]) assert.throws(() => f(id), /inválido/);
});
test('duas contas intercaladas em awaits concorrentes não se misturam', async () => {
  const ins = db.prepare('INSERT INTO expenses VALUES(NULL,?,?,?,?,?)'), all = db.prepare('SELECT name FROM expenses');
  await Promise.all(ids.flatMap(id => [1, 2, 3].map(n => withTenant(id, async () => {
    for (let i = 0; i < 20; i++) {
      set('meta_token', id); set('k' + n, id + i); await wait(Math.random() * 3);
      assert.equal(tenantId(), id); assert.equal(get('meta_token'), id); assert.equal(get('k' + n), id + i);
      tx(() => { ins.run(id, 1, 'once', '2026-01-01', null); ins.run(id, 1, 'once', '2026-01-01', null); });
      await new Promise(setImmediate);
    }
  }))));
  for (const id of ids) withTenant(id, () => {
    const r = all.all(); assert.equal(r.length, 120); assert.ok(r.every(x => x.name === id)); assert.equal([...all.iterate()].length, 120);
    assert.notEqual(db.prepare("SELECT v FROM settings WHERE k='meta_token'").get().v, id);
  });
  assert.equal(tenantId(), null);
});
test('tx confirma e desfaz só no banco da própria conta', () => {
  const put = v => set('t', v), read = id => withTenant(id, () => get('t'));
  withTenant(A, () => put('a0')); withTenant(B, () => put('b0'));
  // B grava dentro da transação de A; a falha de A não desfaz B.
  assert.throws(() => withTenant(A, () => tx(() => { put('a1'); withTenant(B, () => tx(() => put('b1'))); throw new Error('falhou'); })), /falhou/);
  assert.equal(read(A), 'a0'); assert.equal(read(B), 'b1');
  withTenant(A, () => {
    assert.throws(() => tx(async () => put('x')), /assíncrona/); assert.equal(get('t'), 'a0');
    assert.throws(() => tx(() => closeTenant(A)), /transação aberta/); assert.throws(() => tx(() => deleteTenant(A)), /transação aberta/);
    assert.equal(tx(() => { put('a2'); return 7; }), 7);
  });
  assert.equal(read(A), 'a2');
});
test('descarte de bancos: instrução antiga segue valendo e transação aberta é poupada', () => {
  const s = db.prepare("SELECT v FROM settings WHERE k='t'"), many = Array.from({ length: 60 }, newId);
  withTenant(A, () => {
    assert.equal(s.get().v, 'a2');
    tx(() => { set('t', 'a3'); for (const id of many) withTenant(id, () => set('t', id)); assert.equal(s.get().v, 'a3'); });
  });
  const wal = readdirSync(join(DATA, 'contas')).filter(f => f.endsWith('-wal'));
  assert.ok(wal.length <= 50, 'abertos: ' + wal.length); assert.ok(!wal.includes(many[0] + '.db-wal'));
  for (const id of many) assert.equal(withTenant(id, () => s.get().v), id);
  assert.equal(withTenant(A, () => s.get().v), 'a3');
  assert.equal(closeTenant(A), true); assert.equal(closeTenant(A), false); assert.equal(withTenant(A, () => s.get().v), 'a3');
});
test('Cakto: token e pedidos por conta, inclusive com chamadas simultâneas', async () => {
  withTenant(A, () => { set('cakto_client_id', 'a'); set('cakto_client_secret', 's'); }); withTenant(B, () => { set('cakto_client_id', 'b'); set('cakto_client_secret', 's'); });
  await Promise.all(ids.map(id => withTenant(id, () => cakto.sync(1))));
  for (const [id, v] of [[A, 1000], [B, 2000]]) assert.deepEqual(withTenant(id, () => db.prepare('SELECT id, amount FROM orders').all().map(o => [o.id, o.amount])), [['mesmo-id', v]]);
  assert.deepEqual(issued.toSorted(), ['a', 'b']);
  await withTenant(A, () => cakto.check()); assert.equal(issued.length, 2);
  withTenant(A, () => cakto.resetToken()); await withTenant(B, () => cakto.check()); assert.equal(issued.length, 2);
  await withTenant(A, () => cakto.check()); assert.equal(issued.length, 3);
});
test('Cakto: token pedido com a chave antiga não serve para a nova', async () => {
  await withTenant(A, async () => {
    cakto.resetToken(); slow = 40; const old = cakto.check(); await wait(10);
    set('cakto_client_id', 'a-nova'); cakto.resetToken(); await old; slow = 0; used = [];
    await cakto.check(); assert.deepEqual(used, ['a-nova']);
  });
});
test('Cakto: webhook criado com o endereço da conta', async () => {
  const hook = newId();
  await withTenant(B, async () => {
    await assert.rejects(cakto.createWebhook('https://x.com'), /inválido/); await assert.rejects(cakto.createWebhook('https://x.com', '../a'), /inválido/);
    assert.equal(await cakto.createWebhook('https://x.com/', hook), 1);
  });
  assert.deepEqual(hooks, ['https://x.com/webhooks/cakto/' + hook]);
  assert.equal(withTenant(B, () => get('cakto_webhook_secret')), 'sec-b'); assert.equal(withTenant(A, () => get('cakto_webhook_secret')), '');
  const raw = Buffer.from(JSON.stringify({ event: 'purchase_approved', secret: 'sec-b', data: { id: 'w', amount: 1 } }));
  assert.throws(() => withTenant(A, () => cakto.handleWebhook(raw, {})), /Assinatura/); assert.equal(withTenant(B, () => cakto.handleWebhook(raw, {})), 'saved');
  assert.equal(withTenant(A, () => db.prepare("SELECT 1 FROM orders WHERE id='w'").get()), undefined);
});
test('exclusão apaga os arquivos e uma tarefa atrasada não recria o banco', async () => {
  const late = withTenant(B, async () => { await wait(20); set('t', 'volta'); });
  deleteTenant(B);
  await assert.rejects(late, /excluída/); assert.throws(() => withTenant(B, () => 1), /excluída/);
  assert.deepEqual(readdirSync(join(DATA, 'contas')).filter(f => f.startsWith(B)), []);
  assert.equal(withTenant(A, () => get('t')), 'a3'); deleteTenant(newId());
});
test('adoptLegacy leva ao destino o que ainda estava só no WAL', () => {
  const id = newId(), old = join(DATA, 'prumo.db');
  assert.equal(adoptLegacy(id), false);
  // Processo encerrado sem fechar o banco, como numa queda.
  const r = child(`import { set, db } from ${lib('db.js')}; db.exec('PRAGMA wal_autocheckpoint=0'); set('meta_token', 'do-wal'); set('usd_brl', '5'); process.kill(process.pid, 'SIGKILL');`, { DEFAULT_TENANT: '1' });
  assert.ok(existsSync(old + '-wal'), r.stderr);
  assert.equal(adoptLegacy(A), false); assert.ok(existsSync(old), 'conta com banco próprio não é sobrescrita');
  assert.equal(adoptLegacy(id), true);
  for (const x of ['', '-wal', '-shm']) assert.equal(existsSync(old + x), false);
  withTenant(id, () => { assert.equal(get('meta_token'), 'do-wal'); assert.equal(get('usd_brl'), '5'); });
  assert.equal(adoptLegacy(id), false); assert.ok(existsSync(file(id)));
});
test('adoptLegacy recusa banco em uso por outra conexão e não perde nada', async () => {
  const { DatabaseSync } = await import('node:sqlite'), old = join(DATA, 'prumo.db'), id = newId();
  const x = new DatabaseSync(old); x.exec("PRAGMA journal_mode=WAL; CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT); INSERT INTO settings VALUES('usd_brl','6')");
  assert.throws(() => adoptLegacy(id)); assert.ok(existsSync(old)); assert.equal(existsSync(file(id)), false);
  x.close(); assert.equal(adoptLegacy(id), true); assert.equal(withTenant(id, () => get('usd_brl')), '6');
});
test('LOCAL, DEMO e DEFAULT_TENANT=1 usam o banco antigo; outros valores, não', () => {
  const code = `import { set, get } from ${lib('db.js')}; set('t', 'x'); process.stdout.write(get('t'));`;
  for (const [env, ok, disk] of [[{ LOCAL: '1' }, 1, 1], [{ DEFAULT_TENANT: '1' }, 1, 1], [{ DEMO: '1' }, 1, 0], [{ DEFAULT_TENANT: '0' }, 0, 0], [{}, 0, 0]]) {
    const dir = mkdtempSync(join(tmpdir(), 'prumo-modo')), r = child(code, { ...env, DATA_DIR: dir });
    assert.equal(r.stdout, ok ? 'x' : ''); assert.equal(r.status === 0, !!ok); assert.equal(existsSync(join(dir, 'prumo.db')), !!disk);
    rmSync(dir, { recursive: true, force: true });
  }
});
