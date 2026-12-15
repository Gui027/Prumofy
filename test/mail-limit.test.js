// Limitador e e-mail de redefinição, contra um servidor falso local. Nenhum e-mail real é enviado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { limiter } from '../lib/limit.js';
import { mailReady, sendReset } from '../lib/mail.js';

const KEY = 're_chave_secreta', TOKEN = 'tokensecreto', TO = 'pessoa@example.com';
const LINK = 'https://prumo.example/redefinir-senha?a=1&token=' + TOKEN;
let seen = [], replies = [];
const srv = createServer(async (q, r) => {
  let b = ''; for await (const c of q) b += c;
  seen.push({ method: q.method, url: q.url, headers: q.headers, body: JSON.parse(b) });
  const a = replies.shift() || [200, { id: 'x' }];
  if (a === 'cai') return q.socket.destroy();
  r.writeHead(a[0], a[2]); r.end(typeof a[1] === 'string' ? a[1] : JSON.stringify(a[1]));
});
await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
const base = 'http://127.0.0.1:' + srv.address().port;
test.after(() => { srv.closeAllConnections(); srv.close(); });
test.beforeEach(() => {
  seen = []; replies = [];
  Object.assign(process.env, { RESEND_API_KEY: KEY, MAIL_FROM: 'Prumo <nao-responda@conta.example.com>', RESEND_BASE: base });
});
const fails = async (p, re) => {
  const e = await p.then(() => assert.fail('deveria falhar'), x => x);
  assert.match(e.message, re);
  const all = [e.message, e.stack, JSON.stringify(e), String(e.cause)].join('\n');
  for (const s of [KEY, TOKEN, LINK, TO]) assert.ok(!all.includes(s), 'o erro vazou dado sensível');
  return e;
};

test('limitador: bloqueia no máximo, desliza e zera', () => {
  let t = 0; const l = limiter({ max: 3, windowMs: 100, now: () => t });
  l.hit('a'); t = 50; l.hit('a'); assert.equal(l.blocked('a'), false);
  t = 90; l.hit('a'); assert.equal(l.blocked('a'), true); assert.equal(l.blocked('b'), false);
  t = 99; assert.equal(l.blocked('a'), true);
  t = 100; assert.equal(l.blocked('a'), false, 'o primeiro hit venceu');
  l.hit('a'); assert.equal(l.blocked('a'), true, 'os outros dois ainda contam');
  l.reset('a'); assert.equal(l.blocked('a'), false); assert.equal(l.size, 0);
});
test('limitador: chaves vencidas saem da memória', () => {
  let t = 0; const l = limiter({ max: 2, windowMs: 100, now: () => t });
  for (let i = 0; i < 500; i++) { l.hit(i); if (i % 2) l.hit(i); }
  assert.equal(l.size, 500);
  t = 100; l.hit('nova'); assert.equal(l.size, 1);
});
test('limitador: um milhão de chaves não estoura a memória nem solta quem está bloqueado', () => {
  const l = limiter({ max: 2, windowMs: 1e9, maxKeys: 1000 });
  l.hit('alvo'); l.hit('alvo');
  for (let i = 0; i < 1e6; i++) l.hit('k' + i);
  assert.equal(l.size, 1001); assert.equal(l.blocked('alvo'), true);
  for (let i = 0; i < 5000; i++) { l.hit('b' + i); l.hit('b' + i); }
  assert.ok(l.size <= 2000);
});
test('limitador: recusa configuração inválida', () => {
  for (const o of [{ max: 0, windowMs: 1 }, { max: 1, windowMs: NaN }, { max: '5', windowMs: 1 }, { max: 1 }]) assert.throws(() => limiter(o), TypeError);
});
test('limitador: não segura o processo', () => {
  const code = `import { limiter } from ${JSON.stringify(new URL('../lib/limit.js', import.meta.url).href)}; limiter({ max: 1, windowMs: 3600000 }).hit('a');`;
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', code], { timeout: 20000 }).status, 0);
});

test('mailReady: exige chave, remetente válido e base segura', async () => {
  assert.equal(mailReady(), true);
  for (const [k, v, ok] of [
    ['RESEND_API_KEY', '', false], ['RESEND_API_KEY', 're_a\nb', false],
    ['MAIL_FROM', '', false], ['MAIL_FROM', 'Prumo', false], ['MAIL_FROM', 'Prumo <x>', false], ['MAIL_FROM', 'a@b.com', true],
    ['RESEND_BASE', 'http://example.com', false], ['RESEND_BASE', 'nada', false], ['RESEND_BASE', '', true],
  ]) { const old = process.env[k]; process.env[k] = v; assert.equal(mailReady(), ok, k + '=' + v); process.env[k] = old; }
  delete process.env.RESEND_API_KEY;
  assert.equal((await fails(sendReset(TO, LINK), /não está configurado/)).status, 503);
  assert.equal(seen.length, 0);
});
test('e-mail: pedido no formato da Resend, com HTML e texto', async () => {
  await sendReset(TO, LINK);
  const [{ method, url, headers, body }] = seen;
  assert.equal(seen.length, 1); assert.equal(method + ' ' + url, 'POST /emails');
  assert.equal(headers.authorization, 'Bearer ' + KEY); assert.match(headers['content-type'], /^application\/json/);
  assert.ok(headers['user-agent']); assert.ok(headers['idempotency-key']);
  assert.deepEqual(Object.keys(body).sort(), ['from', 'html', 'subject', 'text', 'to']);
  assert.deepEqual(body.to, [TO]); assert.equal(body.from, process.env.MAIL_FROM);
  assert.ok(body.text.includes(LINK)); assert.ok(body.html.includes(`href="${LINK.replace('&', '&amp;')}"`));
  for (const s of [body.text, body.html]) { assert.match(s, /30 minutos/); assert.match(s, /não pediu a redefinição, ignore/); }
  assert.ok(!/<script|<img|<link|undefined/i.test(body.html)); assert.ok(!body.subject.includes(TOKEN));
});
test('e-mail: link não injeta HTML', async () => {
  await sendReset(TO, 'https://prumo.example/?t="><b>x');
  assert.ok(!seen[0].body.html.includes('"><b>'));
});
test('e-mail: recusa destino ou link inválido sem chamar a API', async () => {
  for (const to of ['a@b.com,c@d.com', 'a@b.com\r\nBcc: c@d.com', '', null]) await fails(sendReset(to, LINK), /destino inválido/);
  for (const l of ['javascript:' + TOKEN, 'http://[' + TOKEN, '', null]) await fails(sendReset(TO, l), /Link de redefinição inválido/);
  assert.equal(seen.length, 0);
});
test('e-mail: recusa definitiva não repete e não vaza nada', async t => {
  const out = []; for (const m of ['log', 'info', 'warn', 'error']) t.mock.method(console, m, (...a) => out.push(a));
  replies = [[403, { name: 'validation_error', message: [KEY, LINK, TO].join(' ') }]];
  await fails(sendReset(TO, LINK), /HTTP 403, validation_error/); assert.equal(seen.length, 1);
  replies = [[400, { name: LINK }]]; await fails(sendReset(TO, LINK), /\(HTTP 400\)/);
  replies = [[429, { name: 'daily_quota_exceeded' }]]; await fails(sendReset(TO, LINK), /daily_quota_exceeded/);
  assert.equal(seen.length, 3); assert.deepEqual(out, []);
});
test('e-mail: falha passageira repete uma vez com a mesma chave de idempotência', async () => {
  for (const r of [[500, 'erro'], [429, { name: 'rate_limit_exceeded' }], 'cai']) {
    seen = []; replies = [r]; await sendReset(TO, LINK);
    assert.equal(seen.length, 2); assert.equal(seen[0].headers['idempotency-key'], seen[1].headers['idempotency-key']);
  }
  seen = []; replies = ['cai', 'cai', 'cai']; await fails(sendReset(TO, LINK), /Sem resposta da Resend/); assert.equal(seen.length, 2);
});
test('e-mail: não segue redirecionamento', async () => {
  const to = [307, '', { location: base + '/outro' }]; replies = [to, to];
  await fails(sendReset(TO, LINK), /Sem resposta/); assert.ok(seen.every(s => s.url === '/emails'));
});
