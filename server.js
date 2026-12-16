import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readdirSync, statfsSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { limiter } from './lib/limit.js';
import { addDays, cents, isDay, today, UserError } from './lib/util.js';

// LOCAL=1: teste no próprio computador. Só aceita conexões desta máquina, por isso dispensa senha.
const env = process.env, LOCAL = !!env.LOCAL, DEMO = !!env.DEMO, TEST = env.DEFAULT_TENANT === '1';
const MULTI = !LOCAL && !DEMO; // várias contas, com login
const PORT = Number(env.PORT || 3000), PUBLIC = (env.PUBLIC_URL || '').trim().replace(/\/+$/, ''), HTTPS = /^https:\/\//.test(PUBLIC);
const META_OAUTH = !!(PUBLIC && env.META_APP_ID && env.META_APP_SECRET);
const DATA = env.DATA_DIR || './data', OLD = join(DATA, 'prumo.db');
const die = m => { console.error('O Prumofy não iniciou. ' + m); process.exit(1); };
const oldDb = () => existsSync(OLD) && statSync(OLD).size > 0;

// ---------- partida ----------
// Conferido antes de carregar os módulos que criam arquivos na pasta de dados.
if (env.NODE_ENV === 'production') {
  if (env.DEFAULT_TENANT || LOCAL) die('LOCAL e DEFAULT_TENANT dispensam o login e não podem ser usados em produção. Remova-os do .env.');
  if (DEMO && (existsSync(OLD) || existsSync(join(DATA, 'contas.db')))) die('DEMO dispensa o login, e esta pasta tem dados reais: ' + resolve(DATA));
}
if (MULTI && PUBLIC && (!URL.canParse(PUBLIC) || (env.NODE_ENV === 'production' && !HTTPS))) die('PUBLIC_URL precisa ser o endereço completo, começando com https://');
if (MULTI && !TEST && oldDb() && !(env.OWNER_LOGIN && env.ADMIN_PASSWORD))
  die(`Há um banco da versão anterior em ${resolve(OLD)}. Defina OWNER_LOGIN e ADMIN_PASSWORD no .env para entregá-lo à conta do dono. Nada foi alterado.`);

const { db, get, has, set, tx, hasTenant, withTenant, deleteTenant, adoptLegacy } = await import('./lib/db.js');
const cakto = await import('./lib/cakto.js'), kiwify = await import('./lib/kiwify.js'), hotmart = await import('./lib/hotmart.js');
const meta = await import('./lib/meta.js'), rules = await import('./lib/rules.js');
const dolar = await import('./lib/dolar.js');
const { report, previous } = await import('./lib/metrics.js');
const { mailReady, sendReset } = await import('./lib/mail.js');
// Contas e administração só existem no modo com login.
const acc = MULTI ? await import('./lib/accounts.js') : null;
const { adminRoutes, forgetClient } = MULTI ? await import('./lib/admin.js') : {};

if (MULTI) {
  try {
    if (env.OWNER_LOGIN) {
      const reset = env.OWNER_RESET === '1', owner = await acc.ensureOwner(env.OWNER_LOGIN, env.ADMIN_PASSWORD, { reset });
      if (reset) console.warn('[partida] OWNER_RESET=1: a senha do administrador voltou a ser a de ADMIN_PASSWORD, e as sessões dele foram encerradas. Remova OWNER_RESET do .env.');
      if (!TEST && oldDb() && !adoptLegacy(owner.id))
        throw new UserError(`Existem dois bancos para a conta do dono: ${resolve(OLD)} e ${resolve(DATA, 'contas', owner.id + '.db')}. Guarde uma cópia dos dois e deixe só o certo. Nada foi sobrescrito.`);
    }
  } catch (e) { die(e.message); }
  // Banco sem conta: exclusão interrompida ou contas.db restaurado de uma cópia antiga. Só avisa, nunca apaga.
  const ids = new Set(acc.listUsers().map(u => u.id)), dir = join(DATA, 'contas');
  const lost = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.db') && !ids.has(f.slice(0, -3))) : [];
  if (lost.length) console.warn(`[partida] ${lost.length} banco(s) sem conta em ${dir}: ${lost.join(', ')}`);
}

// ---------- erros ----------
// Só UserError chega à tela. O resto pode conter SQL ou caminhos, e fica no log.
const explain = e => e instanceof UserError ? { status: e.status, text: e.message }
  : e?.errcode === 13 ? { status: 507, text: 'O espaço de dados da sua conta acabou. Nada novo foi gravado.' }
    : { status: 500, text: 'Algo deu errado. Tente de novo.' };
const log = (id, label, e) => console.error(`[conta ${id || 'local'}] [${label}]`, e instanceof UserError ? e.message : e);

// ---------- limites ----------
const MIN = 60e3, HOUR = 60 * MIN;
const L = {
  pair: limiter({ max: 8, windowMs: 15 * MIN }), ip: limiter({ max: 40, windowMs: 15 * MIN }), email: limiter({ max: 100, windowMs: HOUR }),
  // Conta admin, ou qualquer nome de usuário, exista ou não: limite mais rígido, sem revelar qual é o verdadeiro.
  adminPair: limiter({ max: 5, windowMs: 15 * MIN }), adminAll: limiter({ max: 20, windowMs: HOUR }),
  confirm: limiter({ max: 5, windowMs: 15 * MIN }),
  signHour: limiter({ max: 3, windowMs: HOUR }), signDay: limiter({ max: 10, windowMs: 24 * HOUR }),
  forgotIp: limiter({ max: 10, windowMs: HOUR }), forgotEmail: limiter({ max: 3, windowMs: HOUR }), mailDay: limiter({ max: 80, windowMs: 24 * HOUR }),
  resetIp: limiter({ max: 20, windowMs: HOUR }), hook: limiter({ max: 300, windowMs: MIN }),
  all: limiter({ max: 300, windowMs: MIN }), report: limiter({ max: 60, windowMs: MIN }), sync: limiter({ max: 1, windowMs: MIN }), keys: limiter({ max: 10, windowMs: HOUR }),
};
// Confere e conta no mesmo passo, antes de qualquer await: pedidos simultâneos não passam juntos.
const take = (pairs, text = 'Muitas tentativas. Aguarde um pouco e tente de novo.') => {
  if (pairs.some(([l, k]) => l.blocked(k))) throw new UserError(text, 429);
  for (const [l, k] of pairs) l.hit(k);
};
const MAX_EXPENSES = 500, MAX_RULES = 30;
const room = (table, max, text) => { if (MULTI && db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n >= max) throw new UserError(text); };

// X-Real-IP só vale com TRUST_PROXY=1 e um proxy que sempre o defina; sem isso, o visitante escolheria o próprio IP.
const ipOf = req => {
  const h = env.TRUST_PROXY === '1' ? String(req.headers['x-real-ip'] || '').trim() : '';
  const ip = (isIP(h) ? h : req.socket.remoteAddress || '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIP(ip) !== 6) return ip;
  // Uma casa recebe um bloco /64 inteiro: conta como um só endereço.
  const [a, b] = ip.split('%')[0].split('::'), x = a ? a.split(':') : [], y = b ? b.split(':') : [];
  return [...x, ...Array(Math.max(0, 8 - x.length - y.length)).fill('0'), ...y].slice(0, 4).map(p => parseInt(p, 16).toString(16)).join(':');
};

// ---------- sincronização ----------
// Estado por conta, só em memória. Em LOCAL e DEMO há uma conta só, com id null.
const states = new Map();
const stateOf = id => {
  if (!states.has(id)) states.set(id, { cakto: { running: false, error: null }, kiwify: { running: false, error: null }, hotmart: { running: false, error: null }, meta: { running: false, error: null },
    last: { cakto: 0, kiwify: 0, hotmart: 0, meta: 0 }, gen: { cakto: 0, kiwify: 0, hotmart: 0, meta: 0 }, ticking: null, again: false, busy: false });
  return states.get(id);
};
const inAccount = async (id, fn) => id ? await withTenant(id, fn) : await fn();
const ready = { meta: () => has('meta_token') && meta.accounts().length, cakto: () => has('cakto_client_id') && has('cakto_client_secret'),
  kiwify: () => has('kiwify_client_id') && has('kiwify_client_secret') && has('kiwify_account_id'),
  hotmart: () => has('hotmart_client_id') && has('hotmart_client_secret') && has('hotmart_basic') };
const connector = { meta, cakto, kiwify, hotmart };

// Devolve true só se esta chamada executou a busca e ela terminou bem.
async function runSync(id, st, which, days) {
  const s = st[which];
  if (s.running) return false;
  s.running = true;
  try { await connector[which].sync(days, Date.now() + 20 * MIN); s.error = null; return true; }
  catch (e) { s.error = explain(e).text; log(id, which, e); return false; }
  finally { s.running = false; s.at = Date.now(); }
}
// Pede uma nova conferência completa. gen evita que uma busca já em andamento a dê por feita.
const restart = (st, which) => { set(which + '_full_day', ''); set(which + '_history', ''); st.last[which] = 0; st.gen[which]++; };
const EVERY = { cakto: 10 * MIN, kiwify: 10 * MIN, hotmart: 10 * MIN, meta: 15 * MIN };
const HISTORY_SLICE = 1.5 * MIN;
async function tick(id, st) {
  for (const k of ['cakto', 'kiwify', 'hotmart', 'meta']) {
    if (st[k].running || Date.now() - st.last[k] < EVERY[k]) continue;
    st.last[k] = Date.now();
    try {
      if (!ready[k]()) continue;
      // 1ª vez e uma vez por dia: busca uma janela maior para recuperar eventos perdidos e reembolsos.
      const day = today(), gen = st.gen[k], full = get(k + '_full_day') !== day;
      if (!await runSync(id, st, k, full ? (k !== 'meta' || !get('meta_last_sync') ? 60 : 28) : 2)) continue;
      if (full && gen === st.gen[k]) set(k + '_full_day', day);
      if (k === 'meta') await rules.run();
    } catch (e) { st[k].error = explain(e).text; log(id, k, e); }
  }
}
// Histórico longo: em segundo plano, uma conta por vez e em fatias. Não ocupa vaga nem marca a conexão como ocupada,
// então as buscas do dia e o botão Atualizar seguem normais. As gravações são repetíveis, e as duas buscas podem coincidir.
let past = Promise.resolve();
function importHistory(id, st) {
  if (st.importing || !importing().some(k => k !== 'hotmart')) return;
  st.importing = true;
  past = past.then(() => states.get(id) === st && inAccount(id, async () => {
    for (const k of ['cakto', 'meta']) {
      try {
        if (st[k].error || !ready[k]() || !get(k + '_last_sync') || get(k + '_history') === 'ok') continue;
        const gen = st.gen[k];
        await connector[k].history(Date.now() + HISTORY_SLICE, () => gen === st.gen[k] && states.get(id) === st);
      } catch (e) { log(id, k + ' histórico', e); } // tenta de onde parou no próximo ciclo
    }
  })).catch(e => log(id, 'histórico', e)).finally(() => { st.importing = false; });
}
// Conexões cujo histórico longo ainda não terminou.
const importing = () => DEMO ? [] : ['cakto', 'hotmart', 'meta'].filter(k => ready[k]() && (k === 'hotmart' ? !has('hotmart_history') : get(k + '_history') !== 'ok'));

// Três contas por vez. Quem passa de um minuto libera a vaga e continua, para não segurar as demais; MAX_RUN limita o total.
const SLOTS = 3, MAX_RUN = 10, queue = [];
let slots = 0, running = 0;
function pump() {
  while (queue.length && slots < SLOTS && running < MAX_RUN) {
    const { id, st, done } = queue.shift();
    let held = true;
    const free = () => { if (held) { held = false; slots--; pump(); } };
    slots++; running++;
    const t = setTimeout(free, MIN);
    // A conta vem da fila, nunca de quem liberou a vaga.
    inAccount(id, async () => { await tick(id, st); importHistory(id, st); }).catch(e => log(id, 'ciclo', e))
      .finally(() => {
        clearTimeout(t); running--; st.ticking = null;
        if (st.again && states.get(id) === st) { st.again = false; enqueue(id, true); } // conexão salva durante o ciclo: busca já, sem esperar o próximo
        free(); pump(); done();
      });
  }
}
const enqueue = (id, first) => {
  const st = stateOf(id);
  if (first && st.ticking) st.again = true;
  return st.ticking ??= new Promise(done => { queue[first ? 'unshift' : 'push']({ id, st, done }); setImmediate(pump); });
};
export async function cycle() {
  // Conta que nunca abriu o painel não tem banco, e o ciclo não cria.
  const ids = MULTI ? acc.listUsers().map(u => u.id) : [null], alive = new Set(ids);
  for (const id of states.keys()) if (!alive.has(id)) states.delete(id);
  const age = id => Math.min(...Object.values(stateOf(id).last));
  const due = ids.filter(id => (!MULTI || hasTenant(id)) && ['cakto', 'kiwify', 'hotmart', 'meta'].some(k => Date.now() - stateOf(id).last[k] >= EVERY[k]));
  await Promise.all(due.sort((a, b) => age(a) - age(b)).map(id => enqueue(id)));
}
// A cotação vem antes: gastos e vendas em dólar dependem dela.
const runCycle = () => { dolar.refresh().then(cycle).catch(e => console.error('[ciclo]', e)); };

// ---------- painel ----------
const SITE = PUBLIC || 'https://SEU-DOMINIO';
const config = ({ user, st }) => {
  const full = has('orders_full') ? `Sua conta atingiu o limite de ${cakto.MAX_ORDERS.toLocaleString('pt-BR')} pedidos. Vendas novas não entram no cálculo, e as regras só avisam.` : null;
  return {
    demo: DEMO, local: LOCAL, importing: importing(), webhook_url: SITE + '/webhooks/cakto' + (user ? '/' + user.hook : ''), public_ok: HTTPS,
    webhook_urls: Object.fromEntries(['cakto', 'kiwify', 'hotmart'].map(p => [p, SITE + '/webhooks/' + p + (user ? '/' + user.hook : '')])),
    account: user ? { name: user.name, email: user.email, admin: user.admin } : null,
    script: `<script src="${SITE}/utm.js" defer></script>`,
    meta: { token: DEMO || has('meta_token'), oauth: META_OAUTH, accounts: meta.accounts(), last: get('meta_last_sync'), ...st.meta },
    cakto: { client_id: get('cakto_client_id'), secret: DEMO || has('cakto_client_secret'), webhook: DEMO || has('cakto_webhook_secret'),
      last: get('cakto_last_sync'), last_webhook: get('cakto_last_webhook'), ...st.cakto, error: st.cakto.error || full },
    kiwify: { connected: DEMO || ready.kiwify() || has('kiwify_webhook_token'), api: DEMO || ready.kiwify(), client_id: get('kiwify_client_id'),
      account_id: get('kiwify_account_id'), webhook: DEMO || has('kiwify_webhook_token'), last: get('kiwify_last_sync'),
      last_webhook: get('kiwify_last_webhook'), ...st.kiwify },
    hotmart: { connected: DEMO || ready.hotmart(), webhook: DEMO || has('hotmart_hottok'), last: get('hotmart_last_sync'), stored: hotmart.stored(),
      last_webhook: get('hotmart_last_webhook'), ...st.hotmart },
    calc: Object.fromEntries(['ad_tax_pct', 'revenue_tax_pct', 'revenue_tax_base', 'refund_cost', 'usd_brl', 'cakto_email'].map(k => [k, get(k)])),
  };
};
const range = q => {
  const from = q.get('from'), to = q.get('to');
  if (!isDay(from) || !isDay(to) || from > to || to > addDays(from, 400)) throw new UserError('Período inválido.');
  return [from, to];
};
const LEVELS = ['campaign', 'adset', 'ad'];
const num = (v, min, max, label) => { const s = String(v ?? '').trim(), n = Number(s.replace(',', '.')); if (s === '' || !Number.isFinite(n) || n < min || n > max) throw new UserError(label + ' inválido.'); return n; };
const text = (v, label) => { const s = typeof v === 'string' ? v.trim() : ''; if (!s || s.length > 120) throw new UserError(label + ' é obrigatório, com até 120 caracteres.'); return s; };
// Campo opcional de texto: ausente vira vazio; tipo errado ou longo demais é recusado.
const field = (v, label, max = 500) => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string' || v.trim().length > max) throw new UserError(label + ' inválido.');
  return v.trim();
};
const saved = k => { try { return get(k); } catch { return ''; } }; // chave corrompida não impede colar outra
// Uma troca de chave por vez em cada conta: duas juntas poderiam restaurar a chave errada.
const alone = fn => async (...args) => {
  const c = args[2];
  if (c.st.busy) throw new UserError('Já há uma conexão em andamento nesta conta. Aguarde terminar.', 409);
  c.st.busy = true;
  try { return await fn(...args); } finally { c.st.busy = false; }
};
const newKey = c => { if (MULTI) take([[L.keys, c.id]], 'Muitas trocas de chave. Tente de novo em uma hora.'); };
const newMetaToken = alone(async (b, q, c, oauthAccountIds, oauthSystemUserId) => {
  const token = field(b.token, 'Token', 2000), old = saved('meta_token'), oldGrants = saved('meta_account_grants'), oldSystemUser = saved('meta_system_user_id');
  const grants = Array.isArray(oauthAccountIds)
    ? [...new Set(oauthAccountIds.map(String).map(x => x.replace(/^act_/, '')).filter(x => /^\d+$/.test(x)))].slice(0, 200)
    : [];
  newKey(c);
  set('meta_token', token);
  set('meta_account_grants', JSON.stringify(grants));
  set('meta_system_user_id', /^\d+$/.test(String(oauthSystemUserId || '')) ? oauthSystemUserId : '');
  try { const list = await meta.listAccounts(); c.st.meta.error = null; return list; }
  catch (e) { set('meta_token', old); set('meta_account_grants', oldGrants); set('meta_system_user_id', oldSystemUser); throw e; }
});

const api = {
  'GET /api/config': (_, q, c) => config(c),
  'GET /api/report': (_, q, c) => {
    const [from, to] = range(q), level = LEVELS.includes(q.get('level')) ? q.get('level') : 'campaign';
    if (MULTI) take([[L.report, c.id]], 'Muitas consultas em pouco tempo. Aguarde um minuto.');
    const t = performance.now(), r = { ...report(from, to, level), previous: previous(from, to) };
    // O cálculo ocupa o servidor todo: consulta pesada gasta mais do limite da própria conta.
    if (MULTI) for (let ms = performance.now() - t; ms > 250; ms -= 250) L.report.hit(c.id);
    return r;
  },
  'POST /api/status': b => meta.setStatus(field(b.id, 'Campanha'), b.status, { reason: 'Feito por você no painel' }),
  'GET /api/actions': () => db.prepare('SELECT * FROM actions ORDER BY id DESC LIMIT 100').all(),
  'POST /api/sync': async (_, q, c) => {
    if (DEMO) return config(c);
    if (MULTI) take([[L.sync, c.id]], 'Os dados acabaram de ser atualizados. Aguarde um minuto.');
    await Promise.all([ready.cakto() && runSync(c.id, c.st, 'cakto', 3), ready.kiwify() && runSync(c.id, c.st, 'kiwify', 3), ready.hotmart() && runSync(c.id, c.st, 'hotmart', 3),
      ready.meta() && runSync(c.id, c.st, 'meta', 2)]);
    return config(c);
  },
  'GET /api/expenses': () => db.prepare('SELECT * FROM expenses ORDER BY start_day DESC').all(),
  'POST /api/expenses': b => {
    if (!isDay(b.start_day) || (b.end_day && (!isDay(b.end_day) || b.end_day < b.start_day))) throw new UserError('Data inválida.');
    room('expenses', MAX_EXPENSES, `O limite é de ${MAX_EXPENSES} despesas por conta. Exclua alguma antes de criar outra.`);
    db.prepare('INSERT INTO expenses VALUES(NULL,?,?,?,?,?)').run(text(b.name, 'Nome'), cents(num(b.amount, 0.01, 1e8, 'Valor')),
      b.kind === 'monthly' ? 'monthly' : 'once', b.start_day, b.end_day || null);
    return {};
  },
  'POST /api/expenses/delete': b => { db.prepare('DELETE FROM expenses WHERE id=?').run(Number(b.id)); return {}; },
  'GET /api/rules': () => db.prepare('SELECT * FROM rules ORDER BY id').all(),
  'POST /api/rules': b => {
    const metric = ['profit', 'roi', 'sales'].includes(b.metric) ? b.metric : 'profit';
    room('rules', MAX_RULES, `O limite é de ${MAX_RULES} regras por conta. Exclua alguma antes de criar outra.`);
    db.prepare('INSERT INTO rules VALUES(NULL,?,?,?,?,?,?,?,1)').run(text(b.name, 'Nome'), LEVELS.includes(b.level) ? b.level : 'campaign', metric,
      num(b.threshold, -1e7, 1e7, 'Limite'), cents(num(b.min_spend, 1, 1e7, 'Gasto mínimo')), [1, 3, 7].includes(Number(b.days)) ? Number(b.days) : 1,
      b.mode === 'pause' ? 'pause' : 'alert');
    return {};
  },
  'POST /api/rules/update': b => {
    const id = Number(b.id);
    if (b.delete) db.prepare('DELETE FROM rules WHERE id=?').run(id);
    else if ('enabled' in b) db.prepare('UPDATE rules SET enabled=? WHERE id=?').run(b.enabled ? 1 : 0, id);
    else if (['pause', 'alert'].includes(b.mode)) db.prepare('UPDATE rules SET mode=? WHERE id=?').run(b.mode, id);
    return {};
  },
  'POST /api/settings/calc': (b, q, c) => {
    const adTax = b.ad_tax_pct === '' ? '' : num(b.ad_tax_pct, 0, 100, 'Imposto da Meta');
    const v = { ad_tax_pct: adTax, revenue_tax_pct: num(b.revenue_tax_pct, 0, 100, 'Imposto sobre vendas'),
      revenue_tax_base: b.revenue_tax_base === 'net' ? 'net' : 'gross', refund_cost: num(b.refund_cost, 0, 1e5, 'Custo por reembolso'),
      usd_brl: b.usd_brl ? num(b.usd_brl, 0.01, 100, 'Cotação') : '', cakto_email: field(b.cakto_email, 'E-mail', 254) };
    const usd = get('usd_brl'), mail = get('cakto_email');
    tx(() => { for (const k in v) set(k, v[k]); });
    if (usd !== get('usd_brl')) { restart(c.st, 'meta'); if (ready.meta()) enqueue(c.id, true); }
    if (mail !== get('cakto_email')) restart(c.st, 'cakto');
    return config(c);
  },
  'POST /api/settings/cakto': alone(async (b, q, c) => {
    const id = field(b.client_id, 'client_id'), secret = field(b.client_secret, 'client_secret');
    if ('webhook_secret' in b) set('cakto_webhook_secret', field(b.webhook_secret, 'Chave do webhook'));
    if (!id && !secret) return config(c);
    newKey(c);
    const old = [get('cakto_client_id'), saved('cakto_client_secret')];
    if (id) set('cakto_client_id', id);
    if (secret) set('cakto_client_secret', secret);
    cakto.resetToken();
    // Confere a chave na hora. Se não servir, volta a anterior.
    let found;
    try { found = await cakto.check(); }
    catch (e) { set('cakto_client_id', old[0]); set('cakto_client_secret', old[1]); cakto.resetToken(); throw e; }
    c.st.cakto.error = null; restart(c.st, 'cakto'); enqueue(c.id, true);
    return { ...config(c), found };
  }),
  'POST /api/settings/cakto/webhook': alone(async (_, q, c) => { newKey(c); return { products: await cakto.createWebhook(PUBLIC, c.user?.hook), ...config(c) }; }),
  'POST /api/settings/kiwify': alone(async (b, q, c) => {
    if ('webhook_token' in b) { newKey(c); set('kiwify_webhook_token', field(b.webhook_token, 'Token do webhook', 500)); return config(c); }
    const next = [field(b.client_id, 'Client ID'), field(b.client_secret, 'Client Secret'), field(b.account_id, 'Account ID')];
    if (next.some(x => !x)) throw new UserError('Preencha as três informações da Kiwify.');
    newKey(c);
    const keys = ['kiwify_client_id', 'kiwify_client_secret', 'kiwify_account_id'], old = keys.map(saved);
    keys.forEach((k, i) => set(k, next[i])); kiwify.resetToken();
    let found;
    try { found = await kiwify.check(); if (HTTPS && !has('kiwify_webhook_token')) await kiwify.createWebhook(PUBLIC, c.user?.hook); }
    catch (e) { keys.forEach((k, i) => set(k, old[i])); kiwify.resetToken(); throw e; }
    c.st.kiwify.error = null; restart(c.st, 'kiwify'); enqueue(c.id, true);
    return { ...config(c), found };
  }),
  'POST /api/settings/hotmart': alone(async (b, q, c) => {
    const next = [field(b.client_id, 'Client ID'), field(b.client_secret, 'Client Secret'), field(b.basic, 'Token Basic', 2000), field(b.hottok, 'Hottok', 1000)];
    if (next.some(x => !x)) throw new UserError('Preencha as quatro credenciais da Hotmart.');
    newKey(c);
    const keys = ['hotmart_client_id', 'hotmart_client_secret', 'hotmart_basic', 'hotmart_hottok'];
    const old = keys.map(saved); keys.forEach((k, i) => set(k, next[i])); hotmart.resetToken();
    let found;
    try { found = await hotmart.check(); }
    catch (e) { keys.forEach((k, i) => set(k, old[i])); hotmart.resetToken(); throw e; }
    c.st.hotmart.error = null; restart(c.st, 'hotmart'); enqueue(c.id, true);
    return { ...config(c), found };
  }),
  // Sem token novo, só relista as contas de anúncios com o atual.
  'POST /api/settings/meta': (b, q, c) => b.token ? newMetaToken(b, q, c) : meta.listAccounts(),
  'POST /api/settings/meta/accounts': alone(async (b, q, c) => {
    if (!Array.isArray(b.ids)) throw new UserError('Escolha ao menos uma conta.');
    const ids = new Set(b.ids);
    const chosen = (await meta.listAccounts()).filter(a => ids.has(a.id));
    if (!chosen.length) throw new UserError('Escolha ao menos uma conta.');
    for (const a of meta.accounts()) if (!ids.has(a.id)) { db.prepare('DELETE FROM spend WHERE account=?').run(a.id); db.prepare('DELETE FROM objects WHERE account=?').run(a.id); }
    set('meta_accounts', JSON.stringify(chosen)); set('meta_last_sync', ''); restart(c.st, 'meta'); enqueue(c.id, true);
    return config(c);
  }),
};

// ---------- conta ----------
const COOKIE = `; Path=/; HttpOnly; SameSite=Lax${HTTPS ? '; Secure' : ''}`;
// Abre a sessão da pessoa e encerra a que este navegador usava.
const enter = (u, old) => { acc.endSession(old); return { 'Set-Cookie': `prumo=${acc.createSession(u.id)}; Max-Age=${acc.sessionMs(u.admin) / 1000}${COOKIE}` }; };
const noCookie = { 'Set-Cookie': `prumo=; Max-Age=0${COOKIE}` };
const tokenOf = req => /(?:^|;\s*)prumo=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1] || '';
let disk = { at: -Infinity, ok: true };
const diskOk = () => {
  if (performance.now() - disk.at > MIN) {
    let ok = true; try { const s = statfsSync(DATA); ok = s.bavail * s.bsize > 2 * 2 ** 30; } catch { /* sistema sem statfs */ }
    if (!ok) console.warn('[cadastro] Menos de 2 GB livres em disco: cadastro fechado.');
    disk = { at: performance.now(), ok };
  }
  return disk.ok;
};
// Nunca aceita cadastros enquanto as minutas jurídicas ainda tiverem campos pendentes.
const legalReady = () => env.LEGAL_READY === '1';
const signupOpen = () => env.SIGNUP_OPEN === '1' && legalReady() && acc.hasRoom() && diskOk();
const resetReady = () => HTTPS && mailReady(); // sem https, o link levaria o token em texto aberto
const strings = (b, ...keys) => { for (const k of keys) if (typeof b[k] !== 'string') throw new UserError('Preencha todos os campos.'); };
const emailKey = v => v.trim().toLowerCase();

// Rotas sem login. Devolvem { body, headers, after }: after roda depois que a resposta saiu.
const open = {
  'GET /api/public': (_, { token }) => {
    if (!MULTI) return { body: { signup_open: false, reset_available: false, home: null } };
    const u = acc.userBySession(token);
    return { body: { signup_open: signupOpen(), reset_available: resetReady(), home: u ? (u.admin ? '/admin' : '/app') : null } };
  },
  ...(MULTI && {
    'POST /api/signup': async (b, { ip, token }) => {
      if (!signupOpen()) throw new UserError('O cadastro está fechado no momento.', 403);
      if (b.accept !== true) throw new UserError('Para criar a conta, aceite os termos de uso e a política de privacidade.');
      acc.checkSignup(b);
      take([[L.signHour, ip], [L.signDay, ip]], 'Muitos cadastros a partir desta rede. Tente de novo mais tarde.');
      // Campo a campo: nada além disto, vindo de fora, chega ao cadastro.
      const u = await acc.createUser({ name: b.name, email: b.email, password: b.password, accept: true });
      const n = acc.usage(); if (n.accounts >= n.max * 0.8) console.warn(`[cadastro] ${n.accounts} de ${n.max} contas em uso.`);
      return { headers: enter(u, token) };
    },
    'POST /api/login': async (b, { ip, token }) => {
      strings(b, 'email', 'password');
      const email = emailKey(b.email), pair = ip + '|' + email, strict = !email.includes('@') || acc.isAdminLogin(email), byPair = strict ? L.adminPair : L.pair;
      take([[byPair, pair], [L.ip, ip], [strict ? L.adminAll : L.email, email]], 'Muitas tentativas. Aguarde 15 minutos.');
      const u = await acc.verifyLogin(b.email, b.password);
      if (!u) throw new UserError('E-mail ou senha incorretos.', 401);
      byPair.reset(pair); // só este par: zerar o IP deixaria o atacante entrar na própria conta para continuar
      return { body: { admin: u.admin }, headers: enter(u, token) };
    },
    'POST /api/logout': (b, { token }) => { acc.endSession(token); return { headers: noCookie }; },
    'POST /api/password/forgot': (b, { ip }) => {
      if (!resetReady()) throw new UserError('O envio de e-mail não está disponível no momento.', 503);
      strings(b, 'email');
      take([[L.forgotIp, ip]]);
      const email = emailKey(b.email), skip = L.forgotEmail.blocked(email);
      L.forgotEmail.hit(email);
      // Tudo que depende de a conta existir acontece depois da resposta, igual para todos.
      return { after: async () => {
        if (skip || !email.includes('@') || L.mailDay.blocked('')) return;
        const r = acc.createReset(email);
        if (!r) return;
        L.mailDay.hit('');
        await sendReset(r.user.email, PUBLIC + '/redefinir-senha#token=' + r.token);
      } };
    },
    'POST /api/password/reset': async (b, { ip }) => {
      strings(b, 'token', 'password');
      take([[L.resetIp, ip]]);
      const u = await acc.consumeReset(b.token, b.password);
      for (const l of [L.pair, L.adminPair]) l.reset(ip + '|' + u.email);
      return {};
    },
  }),
};
// Rotas com login que mexem na própria conta. Mesmo formato de resposta das abertas.
const confirming = async (c, fn) => {
  take([[L.confirm, c.id]], 'Muitas tentativas. Aguarde 15 minutos.');
  const r = await fn(); L.confirm.reset(c.id); return r;
};
const account = !MULTI ? {} : {
  'POST /api/account': (b, c) => { strings(b, 'name'); acc.rename(c.id, b.name); return {}; },
  'POST /api/account/password': async (b, c) => {
    strings(b, 'current', 'password');
    await confirming(c, () => acc.changePassword(c.id, b.current, b.password));
    acc.endSessions(c.id, c.token);
    return {};
  },
  'POST /api/account/delete': async (b, c) => {
    strings(b, 'password');
    await confirming(c, () => acc.deleteUser(c.id, b.password));
    // Daqui em diante, sem await: nenhuma tarefa desta conta roda entre um passo e outro.
    try { deleteTenant(c.id); } catch (e) { log(c.id, 'exclusão: o arquivo do banco ficou no disco', e); }
    cakto.resetToken(c.id); kiwify.resetToken(c.id); hotmart.resetToken(c.id); states.delete(c.id);
    for (const k of ['all', 'report', 'sync', 'keys']) L[k].reset(c.id);
    try { forgetClient(c.id); } catch (e) { log(c.id, 'exclusão', e); }
    return { headers: noCookie };
  },
};

// ---------- servidor ----------
const tooBig = () => new UserError('Corpo grande demais', 413);
const readBody = (req, max) => new Promise((ok, no) => {
  if (Number(req.headers['content-length']) > max) return no(tooBig());
  let parts = [], n = 0;
  req.on('data', c => { n += c.length; if (n > max) { parts = []; no(tooBig()); } else parts.push(c); });
  req.on('end', () => ok(Buffer.concat(parts))); req.on('error', () => no(new UserError('Pedido interrompido.')));
});
const readJson = async (req, max) => {
  const raw = (await readBody(req, max)).toString();
  let b; try { b = JSON.parse(raw || '{}'); } catch { throw new UserError('Pedido inválido.'); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new UserError('Pedido inválido.');
  return b;
};

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };
const FILES = new Set(['landing.css', 'landing.js', 'auth.css', 'auth.js', 'legal.css', 'app.css', 'app.js', 'conta.css', 'conta.js', 'admin.css', 'admin.js',
  'simulador.css', 'simulador.js', 'utm.js', 'icon.svg', 'checkout-cakto.svg', 'checkout-kiwify.svg', 'checkout-hotmart.svg', 'favicon.ico', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'og.png', 'onest.woff2',
  'robots.txt', 'sitemap.xml', 'site.webmanifest'].map(f => '/' + f));
const AUTH = ['/entrar', '/criar-conta', '/recuperar-senha', '/redefinir-senha'];
const LEGAL = { '/termos': 'termos.html', '/privacidade': 'privacidade.html' };
const legalPages = legalReady() ? LEGAL : { '/termos': 'legal-pendente.html', '/privacidade': 'legal-pendente.html' };
const PAGES = MULTI ? { '/': 'landing.html', ...legalPages, ...Object.fromEntries(AUTH.map(p => [p, 'auth.html'])), '/app': 'index.html', '/admin': 'admin.html' }
  : { '/': 'index.html', '/index.html': 'index.html', '/app': 'index.html', ...LEGAL };
const NOT_FOUND = '<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><title>Página não encontrada | Prumofy</title><h1>Página não encontrada</h1><p><a href="/">Ir para o início</a></p></html>';

// Arquivo, versões comprimidas e ETag ficam em memória até o arquivo mudar no disco.
const files = new Map(), brotli = promisify(brotliCompress), gz = promisify(gzip);
async function load(name) {
  const path = join(import.meta.dirname, 'public', name);
  let s; try { s = await stat(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const key = s.mtimeMs + ':' + s.size, old = files.get(name);
  if (old?.key === key) return old;
  const raw = await readFile(path), small = /\.(html|css|js|svg|txt|xml|webmanifest)$/.test(name);
  const f = { key, raw, etag: 'W/"' + createHash('sha256').update(raw).digest('base64url').slice(0, 22) + '"',
    br: small && await brotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }), gzip: small && await gz(raw) };
  files.set(name, f);
  return f;
}
const accepts = (req, enc) => new RegExp(`\\b${enc}\\b(?!\\s*;\\s*q=0(\\.0*)?\\s*(,|$))`).test(req.headers['accept-encoding'] || '');
async function sendFile(req, res, name, cache, code = 200) {
  const f = await load(name), head = { 'Content-Type': MIME[extname(name)], 'Cache-Control': cache };
  if (!f) return false;
  if (f.br) head.Vary = 'Accept-Encoding';
  if (cache !== 'no-store') {
    head.ETag = f.etag;
    if ((req.headers['if-none-match'] || '').includes(f.etag)) { res.writeHead(304, head); res.end(); return true; }
  }
  const enc = f.br && ['br', 'gzip'].find(e => accepts(req, e)), body = enc ? f[enc] : f.raw;
  if (enc) head['Content-Encoding'] = enc;
  res.writeHead(code, { ...head, 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
const notFound = async (req, res) => {
  if (await sendFile(req, res, '404.html', 'no-store', 404)) return;
  res.writeHead(404, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' }); res.end(NOT_FOUND);
};
const send = (res, code, obj, extra = {}) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(obj)); };
const redirect = (res, to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
// Resposta antes de ler o corpo: se ele é enorme ou não diz o tamanho, encerra a conexão em vez de receber tudo.
const close = req => req.method === 'GET' || Number(req.headers['content-length']) <= 2 ** 20 ? {} : { Connection: 'close' };

// Estado curto e de uso único: o retorno da Meta só pode concluir a conexão na mesma sessão que a iniciou.
const metaStates = new Map(), META_STATE_MS = 10 * MIN;
const metaRedirectUri = () => PUBLIC + '/auth/meta/callback';
async function metaOAuth(req, res, u, who) {
  if (req.method !== 'GET') return send(res, 405, { error: 'Método não permitido' }, { Allow: 'GET', ...close(req) });
  const token = MULTI ? tokenOf(req) : '', user = MULTI ? acc.userBySession(token) : null, id = user?.id ?? null;
  who.id = id;
  if (MULTI && !user) return redirect(res, '/entrar?aviso=sessao');
  if (!META_OAUTH) throw new UserError('A conexão automática com a Meta ainda não foi configurada.', 503);
  if (!HTTPS && env.NODE_ENV === 'production') throw new UserError('A conexão com a Meta exige HTTPS.', 503);

  if (u.pathname === '/auth/meta') {
    if (MULTI) take([[L.all, id]], 'Muitas tentativas. Aguarde um minuto.');
    const now = Date.now();
    for (const [k, v] of metaStates) if (v.expires <= now) metaStates.delete(k);
    // Impede crescimento sem limite mesmo se muitas sessões iniciarem e abandonarem o login.
    while (metaStates.size >= 1000) metaStates.delete(metaStates.keys().next().value);
    const state = randomBytes(32).toString('base64url');
    metaStates.set(state, { id, session: createHash('sha256').update(token || 'local').digest('base64url'), expires: now + META_STATE_MS });
    const p = new URLSearchParams({ client_id: env.META_APP_ID, redirect_uri: metaRedirectUri(), response_type: 'code', state });
    if (env.META_LOGIN_CONFIG_ID) p.set('config_id', env.META_LOGIN_CONFIG_ID);
    else p.set('scope', 'ads_read,ads_management');
    const dialog = (env.META_DIALOG_BASE || 'https://www.facebook.com').replace(/\/+$/, '');
    return redirect(res, `${dialog}/${env.META_VERSION || 'v26.0'}/dialog/oauth?${p}`);
  }

  const state = u.searchParams.get('state') || '', pending = metaStates.get(state);
  metaStates.delete(state);
  const session = createHash('sha256').update(token || 'local').digest('base64url');
  if (!pending || pending.expires <= Date.now() || pending.id !== id || pending.session !== session)
    return redirect(res, '/app?meta=invalid');
  if (u.searchParams.has('error') || !u.searchParams.get('code')) return redirect(res, '/app?meta=cancelled');
  let tokenDiagnostic;
  try {
    const code = u.searchParams.get('code');
    if (code.length > 2000) throw new UserError('Retorno inválido da Meta.');
    const exchanged = await meta.exchangeCode(code, metaRedirectUri());
    tokenDiagnostic = exchanged.tokenDiagnostic;
    const scopes = tokenDiagnostic.scopes;
    if (tokenDiagnostic.type === 'SYSTEM_USER' && scopes &&
        !scopes.includes('ads_read') && !scopes.includes('ads_management') &&
        !exchanged.grantedAccountIds.length) {
      log(id, 'conexão Meta', new UserError(JSON.stringify({ token: tokenDiagnostic, error: 'missing_ads_permissions' })));
      return redirect(res, '/app?meta=missing-ads-permissions');
    }
    const ctx = { id, user, token, st: stateOf(id) };
    await inAccount(id, () => newMetaToken({ token: exchanged.access_token }, u.searchParams, ctx, exchanged.grantedAccountIds, exchanged.systemUserId));
    return redirect(res, '/app?meta=connected');
  } catch (e) {
    const details = JSON.stringify({ token: tokenDiagnostic, graph: e.graphDiagnostic, error: e.name });
    log(id, 'conexão Meta', new UserError(details));
    return redirect(res, '/app?meta=error');
  }
}

async function webhook(req, res, platform, hook, query) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' }, { Allow: 'POST' });
  // Sem hook, só no modo de uma conta e nos testes.
  if (!hook && MULTI && !TEST) return send(res, 404, { error: 'Não encontrado' }, close(req));
  // Endereço inexistente, assinatura errada e corpo grande demais recebem a mesma resposta.
  const refuse = () => send(res, 401, { error: 'Assinatura inválida' }, close(req));
  const user = hook ? acc?.userByHook(hook) : null;
  if (hook && !user) return refuse();
  if (user) take([[L.hook, user.id]], 'Muitos eventos em pouco tempo.');
  try {
    const raw = await readBody(req, 256 * 1024);
    const handle = platform === 'cakto' ? () => cakto.handleWebhook(raw, req.headers)
      : platform === 'kiwify' ? () => kiwify.handleWebhook(raw, query.get('signature'))
        : () => hotmart.handleWebhook(raw, req.headers);
    send(res, 200, { result: await inAccount(user?.id, handle) });
  } catch (e) { if (e.status !== 413 && e.status !== 401) throw e; refuse(); }
}

async function apiCall(req, res, u, who) {
  const method = req.method === 'HEAD' ? 'GET' : req.method, key = method + ' ' + u.pathname, post = method === 'POST';
  if (!post && method !== 'GET') return send(res, 405, { error: 'Método não permitido' }, { Allow: 'GET, POST', ...close(req) });
  // O cabeçalho próprio impede que outro site dispare ações com a sua sessão.
  if (post && req.headers['x-prumo'] !== '1') return send(res, 403, { error: 'Origem não permitida' }, close(req));
  const token = MULTI ? tokenOf(req) : '';
  const finish = ({ body = {}, headers, after }) => {
    if (after) res.once('close', () => { after().catch(e => console.error('[e-mail]', e.message)); });
    send(res, 200, body, headers);
  };
  if (Object.hasOwn(open, key)) return finish(await open[key](post ? await readJson(req, 4096) : null, { ip: ipOf(req), token }));

  // A conta sai só da sessão, nunca do corpo, da consulta ou de cabeçalho. O corpo só é lido depois disso.
  const user = MULTI ? acc.userBySession(token) : null, id = user?.id ?? null;
  who.id = id;
  if (MULTI && !user) return send(res, 401, { error: 'Entre na sua conta.' }, close(req));
  if (MULTI) take([[L.all, id]], 'Muitos pedidos em pouco tempo. Aguarde um minuto.');
  const body = post ? await readJson(req, 64 * 1024) : null;
  // Administração: fora do contexto de qualquer conta. Quem não é admin segue e cai no 404 comum.
  if (user?.admin && Object.hasOwn(adminRoutes, key)) return send(res, 200, await adminRoutes[key](body, u.searchParams));
  const ctx = { id, user, token, st: stateOf(id) };
  if (Object.hasOwn(account, key)) return finish(await account[key](body, ctx));
  if (!Object.hasOwn(api, key)) return send(res, 404, { error: 'Não encontrado' });
  return send(res, 200, await inAccount(id, () => api[key](body, u.searchParams, ctx)));
}

async function page(req, res, path) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Método não permitido' }, { Allow: 'GET, HEAD', ...close(req) });
  const go = to => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
  if (FILES.has(path)) {
    const days = path.endsWith('.woff2') ? 365 : /\.(png|ico)$/.test(path) ? 1 : 0;
    return await sendFile(req, res, path.slice(1), days ? `public, max-age=${days * 86400}` : 'no-cache') || notFound(req, res);
  }
  if (!MULTI && AUTH.includes(path)) return go('/');
  if (!Object.hasOwn(PAGES, path)) return notFound(req, res);
  if (MULTI && (path === '/app' || path === '/admin')) {
    const user = acc.userBySession(tokenOf(req));
    if (!user) return go('/entrar');
    if (path === '/admin' && !user.admin) return notFound(req, res);
  }
  // Painel e telas de conta nunca ficam guardados no navegador.
  const open = path in LEGAL || (MULTI && path === '/');
  return await sendFile(req, res, PAGES[path], open ? 'no-cache' : 'no-store') || notFound(req, res);
}

const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'";
async function handle(req, res, who) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', CSP);
  if (HTTPS && MULTI) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  // Impede que um site aberto no navegador alcance o painel local por outro nome de domínio.
  if (LOCAL && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return send(res, 403, { error: 'Acesso só por este computador' });
  if (!URL.canParse(req.url, 'http://x')) return send(res, 400, { error: 'Endereço inválido' }, close(req));
  const u = new URL(req.url, 'http://x'), path = u.pathname;
  if (path === '/health') return send(res, 200, { ok: true });
  const hook = /^\/webhooks\/(cakto|kiwify|hotmart)(?:\/([0-9a-f]{32}))?$/.exec(path);
  if (hook) return await webhook(req, res, hook[1], hook[2], u.searchParams);
  if (path.startsWith('/webhooks/')) return send(res, 404, { error: 'Não encontrado' }, close(req));
  if (path === '/auth/meta' || path === '/auth/meta/callback') return await metaOAuth(req, res, u, who);
  if (path.startsWith('/api/')) return await apiCall(req, res, u, who);
  return await page(req, res, path);
}
export const server = createServer((req, res) => {
  const who = { id: null };
  handle(req, res, who).catch(e => {
    if (!(e instanceof UserError)) log(who.id, 'pedido', e);
    const { status, text: error } = explain(e);
    if (res.headersSent) return res.destroy();
    send(res, status, { error }, status === 413 ? close(req) : {});
  }).catch(e => { console.error('[resposta]', e); res.destroy(); });
});
server.requestTimeout = MIN;
server.keepAliveTimeout = 65e3; // maior que os 60 s do nginx, para nunca fechar uma conexão que ele vai reaproveitar
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `A porta ${PORT} já está em uso. O Prumofy já está aberto em outra janela?` : e.message); process.exit(1); });
server.listen(PORT, LOCAL ? '127.0.0.1' : undefined, () => {
  console.log(`Prumofy em http://localhost:${server.address().port}`);
  if (!DEMO) { setInterval(runCycle, MIN); setTimeout(runCycle, 2000); }
});
