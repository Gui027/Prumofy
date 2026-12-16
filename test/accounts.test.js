import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = mkdtempSync(join(tmpdir(), 'prumo-contas-'));
Object.assign(process.env, { DATA_DIR: dir, DEFAULT_TENANT: '1', MAX_ACCOUNTS: '1000' });
delete process.env.DEMO;

// Conta os scrypt em andamento, sem trocar o cálculo de verdade.
const real = crypto.scrypt;
let now = 0, peak = 0, calls = 0, lastOpts;
crypto.scrypt = (p, s, l, o, cb) => {
  calls++; lastOpts = o; peak = Math.max(peak, ++now);
  real(p, s, l, o, (...r) => { now--; cb(...r); });
};
syncBuiltinESMExports();

const url = new URL('../lib/accounts.js', import.meta.url).href;
const A = await import(url);
const raw = new DatabaseSync(join(dir, 'contas.db')); // segunda conexão: enxerga o que foi mesmo gravado
const PW = 'senha-bem-boa-1', PW2 = 'outra-senha-boa-2';
let seq = 0;
const mk = (x = {}) => A.createUser({ name: 'Ana', email: `u${++seq}@exemplo.com`, password: PW, ...x });
const fails = (p, status) => assert.rejects(p, e => e.constructor.name === 'UserError' && e.status === status);
const n = (sql, ...a) => raw.prepare(sql).get(...a).n;
const child = async (code, env = {}) => {
  const { stdout } = await promisify(execFile)(process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `const A = await import(${JSON.stringify(url)});${code}`],
    { env: { ...process.env, ...env } });
  return stdout.trim();
};

test('cria conta: normaliza, valida e nunca devolve o hash', async () => {
  const u = await mk({ name: '  Ana  ', email: '  Ana@Exemplo.COM ' });
  assert.deepEqual(Object.keys(u).sort(), ['admin', 'created_at', 'email', 'hook', 'id', 'name']);
  assert.equal(u.email, 'ana@exemplo.com'); assert.equal(u.name, 'Ana');
  assert.match(u.id, /^[0-9a-f]{32}$/); assert.match(u.hook, /^[0-9a-f]{32}$/);
  assert.equal(lastOpts.N, 32768); assert.equal(lastOpts.r, 8); assert.equal(lastOpts.p, 1);
  for (const bad of [
    { name: '' }, { name: ' ' }, { name: 'x'.repeat(81) }, { name: 'a\nb' }, { name: {} },
    { email: 'x' }, { email: 'a@b' }, { email: 'a b@c.com' }, { email: 'a@c.com\nBcc: d@e.com' }, { email: null },
    { email: 'a'.repeat(250) + '@b.com' }, { password: '123456789' }, { password: 'x'.repeat(201) }, { password: 1234567890 },
  ]) await fails(mk(bad), 400);
  await fails(A.createUser(), 400);
  await mk({ name: 'x'.repeat(80), password: 'x'.repeat(200) });
  await mk({ password: 'x'.repeat(10) });
});

test('e-mail único, inclusive em cadastros simultâneos e em processos diferentes', async () => {
  const same = i => mk({ email: i % 2 ? 'Junto@exemplo.com' : 'junto@exemplo.com' });
  const r = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => same(i)));
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 1);
  for (const x of r) if (x.status === 'rejected') assert.equal(x.reason.status, 409);
  const before = calls;
  await fails(same(0), 409);
  assert.equal(calls, before, 'e-mail repetido não gasta scrypt');
  const out = await Promise.all([1, 2, 3, 4].map(() => child(
    `await A.createUser({name:'P',email:'proc@exemplo.com',password:'${PW}'}).then(()=>console.log('ok'),e=>console.log(e.status))`)));
  assert.deepEqual(out.sort(), ['409', '409', '409', 'ok']);
  assert.equal(n("SELECT count(*) n FROM users WHERE email='proc@exemplo.com'"), 1);
});

test('login: certo, errado, inexistente e senha com acento', async () => {
  const u = await mk({ password: 'coração-de-mãe' });
  assert.deepEqual(await A.verifyLogin(' ' + u.email.toUpperCase(), 'coração-de-mãe'), u);
  assert.deepEqual(await A.verifyLogin(u.email, 'coração-de-mãe'.normalize('NFD')), u);
  for (const p of ['coração-de-mae', '', null, undefined, {}, 'x'.repeat(1e5)]) assert.equal(await A.verifyLogin(u.email, p), null);
  for (const e of ['nao@existe.com', null, {}, "' OR 1=1 --"]) assert.equal(await A.verifyLogin(e, PW), null);
});

test('login leva tempo equivalente para e-mail inexistente', async () => {
  const u = await mk();
  const time = async (e, p) => {
    const before = calls, t = performance.now();
    await A.verifyLogin(e, p);
    assert.equal(calls - before, 1, 'sempre exatamente um scrypt');
    return performance.now() - t;
  };
  const yes = [], no = [];
  for (let i = 0; i < 15; i++) { yes.push(await time(u.email, 'senha-errada-9')); no.push(await time('nao@existe.com', 'senha-errada-9')); }
  const med = a => a.sort((x, y) => x - y)[7];
  const ratio = med(yes) / med(no);
  assert.ok(ratio > 0.6 && ratio < 1.67, 'razão ' + ratio);
  await time(u.email, 'x'.repeat(5000));
  await time('nao@existe.com', null);
});

test('scrypt: no máximo 2 por vez, fila limitada e recuperação', async () => {
  const u = await mk();
  peak = 0;
  const r = await Promise.allSettled(Array.from({ length: 120 }, () => A.verifyLogin(u.email, PW)));
  assert.equal(peak, 2);
  assert.equal(r.filter(x => x.status === 'fulfilled' && x.value.id === u.id).length, 52);
  const no = r.filter(x => x.status === 'rejected');
  assert.equal(no.length, 68);
  for (const x of no) assert.equal(x.reason.status, 503);
  assert.ok(await A.verifyLogin(u.email, PW));
});

test('sessão: só hash no banco, expira em 14 dias e é limpa', async t => {
  const u = await mk(), s = A.createSession(u.id);
  assert.deepEqual(A.userBySession(s), u);
  const hash = crypto.createHash('sha256').update(s).digest('hex');
  assert.equal(n('SELECT count(*) n FROM sessions WHERE hash=?', hash), 1);
  assert.equal(A.userBySession(hash), null, 'o hash não serve de token');
  for (const x of ['', null, undefined, {}, 'x']) assert.equal(A.userBySession(x), null);
  assert.throws(() => A.createSession('0'.repeat(32)), e => e.status === 401);
  const t0 = Date.now();
  mock.timers.enable({ apis: ['Date'], now: t0 + 14 * 864e5 - 5000 });
  t.after(() => mock.timers.reset());
  assert.ok(A.userBySession(s));
  mock.timers.setTime(t0 + 14 * 864e5 + 1);
  assert.equal(A.userBySession(s), null);
  const other = A.createSession((await mk()).id);
  assert.equal(n('SELECT count(*) n FROM sessions WHERE hash=?', hash), 0);
  A.endSession(other);
});

test('encerra uma sessão, as outras ou todas, sem tocar em outra conta', async () => {
  const u = await mk(), v = await mk();
  const [a, b, c] = [1, 2, 3].map(() => A.createSession(u.id)), z = A.createSession(v.id);
  A.endSession(a); A.endSession(null);
  assert.equal(A.userBySession(a), null); assert.ok(A.userBySession(b));
  A.endSessions(u.id, b);
  assert.ok(A.userBySession(b)); assert.equal(A.userBySession(c), null);
  A.endSessions(u.id);
  assert.equal(A.userBySession(b), null); assert.ok(A.userBySession(z));
});

test('redefinição: novo pedido invalida o anterior; uso único; derruba sessões', async () => {
  const u = await mk(), s = A.createSession(u.id);
  assert.equal(A.createReset('nao@existe.com'), null); assert.equal(A.createReset(null), null);
  const r1 = A.createReset(u.email.toUpperCase()), r2 = A.createReset(u.email);
  assert.deepEqual(r2.user, u);
  assert.equal(n('SELECT count(*) n FROM resets WHERE user_id=?', u.id), 1);
  assert.equal(n('SELECT count(*) n FROM resets WHERE hash=?', r2.token), 0);
  await fails(A.consumeReset(r1.token, PW2), 400);
  await fails(A.consumeReset(r2.token, 'curta'), 400); // senha ruim não gasta o link
  await fails(A.consumeReset(null, PW2), 400);
  assert.ok(A.userBySession(s));
  const r = await Promise.allSettled([1, 2, 3, 4].map(i => A.consumeReset(r2.token, PW2 + i)));
  const won = r.findIndex(x => x.status === 'fulfilled');
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 1);
  for (const x of r) if (x.status === 'rejected') assert.equal(x.reason.status, 400);
  assert.deepEqual(r[won].value, u);
  assert.equal(A.userBySession(s), null);
  assert.ok(await A.verifyLogin(u.email, PW2 + (won + 1)));
  assert.equal(await A.verifyLogin(u.email, PW), null);
  await fails(A.consumeReset(r2.token, PW), 400);
});

test('redefinição pedida durante o uso do link antigo invalida o antigo', async () => {
  const u = await mk(), old = A.createReset(u.email);
  const p = A.consumeReset(old.token, PW2), fresh = A.createReset(u.email);
  await fails(p, 400);
  assert.ok(await A.verifyLogin(u.email, PW));
  await A.consumeReset(fresh.token, PW2);
});

test('redefinição expira em 30 minutos e é limpa', async t => {
  const u = await mk(), v = await mk(), r = A.createReset(u.email), t0 = Date.now();
  mock.timers.enable({ apis: ['Date'], now: t0 + 30 * 60e3 + 1 });
  t.after(() => mock.timers.reset());
  await fails(A.consumeReset(r.token, PW2), 400);
  A.createReset(v.email);
  assert.equal(n('SELECT count(*) n FROM resets WHERE user_id=?', u.id), 0);
});

test('troca de senha', async () => {
  const u = await mk(), s = A.createSession(u.id), r = A.createReset(u.email);
  await fails(A.changePassword(u.id, 'senha-errada-9', PW2), 400);
  await fails(A.changePassword('x', PW, PW2), 401);
  await fails(A.changePassword(u.id, PW, 'curta'), 400);
  const both = await Promise.allSettled([A.changePassword(u.id, PW, PW2), A.changePassword(u.id, PW, PW2)]);
  assert.equal(both.filter(x => x.status === 'fulfilled').length, 1);
  assert.ok(await A.verifyLogin(u.email, PW2)); assert.equal(await A.verifyLogin(u.email, PW), null);
  assert.ok(A.userBySession(s), 'sessões ficam a cargo de endSessions');
  await fails(A.consumeReset(r.token, PW), 400);
});

test('login em andamento não vale se a senha mudar no meio', async () => {
  const u = await mk(), r = A.createReset(u.email);
  const pass = raw.prepare('SELECT pass FROM users WHERE id=?').get(u.id).pass;
  const p = A.verifyLogin(u.email, PW);
  raw.prepare("UPDATE users SET pass='00:00' WHERE id=?").run(u.id);
  assert.equal(await p, null);
  raw.prepare('UPDATE users SET pass=? WHERE id=?').run(pass, u.id);
  assert.ok(await A.verifyLogin(u.email, PW)); assert.ok(r);
});

test('nome, webhook e lista', async () => {
  const u = await mk();
  assert.equal(A.rename(u.id, ' Bia ').name, 'Bia');
  assert.throws(() => A.rename(u.id, ''), e => e.status === 400);
  assert.throws(() => A.rename('x', 'Bia'), e => e.status === 401);
  assert.equal(A.userByHook(u.hook).id, u.id);
  for (const h of ['', null, {}, u.hook.toUpperCase() + 'x', '0'.repeat(32)]) assert.equal(A.userByHook(h), null);
  const all = A.listUsers();
  assert.ok(all.some(x => x.id === u.id)); assert.ok(all.every(x => !('pass' in x) && !('owner' in x)));
});

test('apaga a conta com sessões e pedidos de redefinição', async () => {
  const u = await mk(), s = A.createSession(u.id), r = A.createReset(u.email);
  await fails(A.deleteUser(u.id, 'senha-errada-9'), 400);
  assert.ok(A.userBySession(s));
  assert.deepEqual(await A.deleteUser(u.id, PW), u);
  assert.equal(A.userBySession(s), null); assert.equal(A.userByHook(u.hook), null);
  assert.equal(await A.verifyLogin(u.email, PW), null);
  await fails(A.consumeReset(r.token, PW2), 400);
  assert.equal(n('SELECT (SELECT count(*) FROM sessions WHERE user_id=?)+(SELECT count(*) FROM resets WHERE user_id=?) n', u.id, u.id), 0);
  assert.notEqual((await mk({ email: u.email })).id, u.id);
});

test('MAX_ACCOUNTS vale também para cadastros simultâneos; o dono entra mesmo assim', async t => {
  t.after(() => { process.env.MAX_ACCOUNTS = '1000'; });
  const total = A.listUsers().length;
  process.env.MAX_ACCOUNTS = String(total + 2);
  const r = await Promise.allSettled(Array.from({ length: 6 }, () => mk()));
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 2);
  for (const x of r) if (x.status === 'rejected') assert.equal(x.reason.status, 403);
  assert.equal(A.listUsers().length, total + 2);
  assert.ok(await A.ensureOwner('cheio@exemplo.com', PW));
});

test('ensureOwner é idempotente e não redefine a senha', async () => {
  const [a, b] = await Promise.all([A.ensureOwner('Dono@exemplo.com', PW), A.ensureOwner('dono@exemplo.com', PW)]);
  assert.deepEqual(a, b);
  await A.changePassword(a.id, PW, PW2);
  assert.deepEqual(await A.ensureOwner('dono@exemplo.com', PW), a);
  assert.deepEqual(await A.ensureOwner('dono@exemplo.com', ''), a);
  assert.ok(await A.verifyLogin(a.email, PW2)); assert.equal(await A.verifyLogin(a.email, PW), null);
  await fails(A.ensureOwner('novo-dono@exemplo.com', 'curta'), 400); assert.equal(a.admin, true);
});

test('dono com nome de usuário: mínimo de 8, sessão de 24 h, e o cadastro público não alcança o nome', async t => {
  const o = await A.ensureOwner(' Chefe.Teste ', 'oito-ok8');
  assert.equal(o.email, 'chefe.teste'); assert.equal(o.name, 'Administrador'); assert.equal(o.admin, true);
  assert.equal((await A.verifyLogin('CHEFE.teste', 'oito-ok8')).admin, true);
  assert.equal(A.isAdminLogin('chefe.teste'), true); assert.equal(A.isAdminLogin('ninguem'), false);
  for (const l of ['ab', 'com espaço', 'açaí', 'x'.repeat(41), 'a/b', '', null]) await fails(A.ensureOwner(l, PW), 400);
  await fails(A.ensureOwner('chefe2', 'sete-77'), 400); await fails(mk({ password: 'oito-ok8' }), 400);
  await fails(mk({ email: 'chefe3' }), 400); await fails(mk({ email: 'chefe.teste' }), 400);
  await fails(A.changePassword(o.id, 'oito-ok8', 'oito-ok9'), 400);
  const u = await mk({ admin: true, is_admin: 1, owner: 1 }); assert.equal(u.admin, false);
  const s = A.createSession(o.id), c = A.createSession(u.id), t0 = Date.now();
  mock.timers.enable({ apis: ['Date'], now: t0 + 864e5 - 5000 }); t.after(() => mock.timers.reset());
  assert.ok(A.userBySession(s)); mock.timers.setTime(t0 + 864e5 + 1000); assert.equal(A.userBySession(s), null); assert.ok(A.userBySession(c));
});

test('OWNER_RESET: troca a senha só do dono e encerra as sessões dele', async () => {
  const o = await A.ensureOwner('reset.teste', 'senha-a-1'), s = A.createSession(o.id), u = await mk(), z = A.createSession(u.id);
  await A.ensureOwner('reset.teste', 'senha-b-2'); assert.ok(A.userBySession(s)); assert.ok(await A.verifyLogin('reset.teste', 'senha-a-1'));
  await fails(A.ensureOwner('reset.teste', 'curta', { reset: true }), 400);
  assert.equal((await A.ensureOwner('reset.teste', 'senha-b-2', { reset: true })).id, o.id);
  assert.equal(A.userBySession(s), null); assert.ok(A.userBySession(z));
  assert.ok(await A.verifyLogin('reset.teste', 'senha-b-2')); assert.equal(await A.verifyLogin('reset.teste', 'senha-a-1'), null);
  await fails(A.ensureOwner(u.email, PW2, { reset: true }), 409); assert.ok(await A.verifyLogin(u.email, PW), 'conta criada pelo site não é tomada');
});

test('limite de 20 sessões por conta: sai a mais antiga', async () => {
  const u = await mk(), s = []; for (let i = 0; i < 21; i++) s.push(A.createSession(u.id));
  assert.equal(n('SELECT count(*) n FROM sessions WHERE user_id=?', u.id), 20); assert.equal(A.userBySession(s[0]), null); assert.ok(A.userBySession(s[20]));
});

test('ensureOwner não entrega o lugar do dono a quem se cadastrou com o e-mail dele', async () => {
  const u = await mk();
  await fails(A.ensureOwner(u.email, PW2), 409);
  assert.equal((await A.ensureOwner(u.email, PW)).id, u.id);
  assert.equal((await A.ensureOwner(u.email, PW2)).id, u.id); // já reconhecida como dona
});

test('contas e sessões sobrevivem ao reinício; nada sensível em texto puro no disco', async () => {
  const u = await mk({ password: 'segredo-unico-777' }), s = A.createSession(u.id), r = A.createReset(u.email);
  assert.equal(await child(`console.log(A.userBySession(${JSON.stringify(s)}).id)`), u.id);
  const disk = ['contas.db', 'contas.db-wal'].map(f => readFileSync(join(dir, f), 'latin1')).join('');
  assert.ok(disk.includes(u.email));
  for (const x of ['segredo-unico-777', s, r.token]) assert.ok(!disk.includes(x));
});
