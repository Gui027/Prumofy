import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { db, get, has, set, tenantId, tx } from './db.js';
import { addDays, cents, dayOf, HISTORY_DAYS, http, inTime, today, UserError } from './util.js';

const BASE = () => process.env.CAKTO_BASE || 'https://api.cakto.com.br';
export const EVENTS = ['purchase_approved', 'purchase_refused', 'refund', 'refund_requested', 'chargeback',
  'pix_gerado', 'boleto_gerado', 'picpay_gerado', 'openfinance_nubank_gerado', 'pix_expirado', 'subscription_renewed'];

// Quanto da venda é realmente seu. A comissão informada pela Cakto já vem sem taxas,
// afiliados e coprodutores. Serve para o formato da API e para o do webhook.
export function myNet(o, email = get('cakto_email')) {
  const items = v => (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object');
  const list = items(o.commissions);
  const mail = Object.fromEntries(items(o.commissionedUsers).map(u => [String(u.id), u.email]));
  const value = c => cents(c.commissionValue ?? c.totalAmount);
  const who = c => String(c.user ?? mail[String(c.userId)] ?? '').toLowerCase();
  const want = (email || '').trim().toLowerCase();
  let mine = want ? list.filter(c => who(c) === want) : list.filter(c => c.type === 'producer');
  if (mine.length) return { net: mine.reduce((s, c) => s + value(c), 0), exact: 1 };
  return { net: cents(o.amount) - cents(o.fees), exact: 0 };
}

const RANK = { waiting_payment: 0, processing: 0, scheduled: 0, retrying: 0, refused: 1, canceled: 1, authorized: 1,
  paid: 2, refund_requested: 3, in_protest: 4, prechargeback: 4, MED: 4, refunded: 5, chargedback: 5 };
const EVENT_STATUS = { purchase_approved: 'paid', subscription_renewed: 'paid', refund: 'refunded', chargeback: 'chargedback',
  refund_requested: 'refund_requested', purchase_refused: 'refused', pix_gerado: 'waiting_payment',
  boleto_gerado: 'waiting_payment', pix_expirado: 'canceled' };

const upsert = db.prepare(`INSERT INTO orders VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(id) DO UPDATE SET ref_id=excluded.ref_id, parent_ref=COALESCE(NULLIF(excluded.parent_ref,''),parent_ref),
 status=excluded.status, offer_type=excluded.offer_type, product_id=excluded.product_id, product_name=excluded.product_name,
 currency=excluded.currency, method=excluded.method, amount=excluded.amount, net=excluded.net, net_exact=excluded.net_exact,
 paid_at=COALESCE(excluded.paid_at,paid_at), paid_day=COALESCE(excluded.paid_day,paid_day),
 utm_source=excluded.utm_source, utm_campaign=excluded.utm_campaign, utm_medium=excluded.utm_medium,
 utm_content=excluded.utm_content, utm_term=excluded.utm_term, sck=excluded.sck, updated_at=excluded.updated_at`);

// Limites por conta. Textos longos são cortados, porque quem tem a chave do webhook escolhe o que envia.
export const MAX_ORDERS = 150000;
const MAX_TEXT = 300;
const s = v => (v === null || v === undefined || typeof v === 'object' ? '' : String(v).slice(0, MAX_TEXT));

export function saveOrder(o, { status, fromWebhook, net: known } = {}) {
  const st = s(o.status) || status || 'unknown';
  const id = typeof o.id === 'object' ? '' : String(o.id ?? '');
  if (!id || id.length > 100) return false;
  const cur = db.prepare('SELECT status FROM orders WHERE id=?').get(id);
  // Conta cheia recusa só pedido novo: o reembolso de um pedido existente precisa entrar.
  // Nenhum pedido é apagado, então o maior rowid é a quantidade, sem contar linha por linha.
  if (!cur && tenantId() && db.prepare('SELECT MAX(rowid) n FROM orders').get().n >= MAX_ORDERS) { set('orders_full', '1'); return false; }
  if (fromWebhook) {
    // Webhooks podem chegar fora de ordem: uma venda reembolsada não volta a "paga" por um evento atrasado.
    if (cur && (RANK[cur.status] ?? 0) > (RANK[st] ?? 0)) return false;
  }
  const { net, exact } = known == null ? myNet(o) : { net: cents(known), exact: 1 }; // known: quem chamou já sabe a parte do dono da conta
  const paid = s(o.paidAt) || null;
  upsert.run(id, s(o.refId), s(o.parent_order), st, s(o.offer_type) || 'main', s(o.product?.id), s(o.product?.name),
    s(o.currency) || 'BRL', s(o.paymentMethod), cents(o.amount), net, exact, s(o.createdAt), dayOf(o.createdAt), paid, dayOf(paid),
    s(o.utm_source), s(o.utm_campaign), s(o.utm_medium), s(o.utm_content), s(o.utm_term), s(o.sck), new Date().toISOString());
  return true;
}

const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
export function verify(raw, headers, body, secret = get('cakto_webhook_secret')) {
  if (!secret) return false;
  const sig = headers['x-cakto-signature'], ts = headers['x-cakto-timestamp'];
  if (sig && ts) {
    let t = Number(ts); if (!Number.isFinite(t)) t = Date.parse(ts) / 1000;
    if (t > 1e11) t /= 1000;
    if (!(Math.abs(Date.now() / 1000 - t) <= 300)) return false;
    const want = 'v1=' + createHmac('sha256', secret).update(ts + '.').update(raw).digest('hex');
    return String(sig).split(',').some(x => same(x.trim(), want));
  }
  return typeof body?.secret === 'string' && same(body.secret, secret);
}

export function handleWebhook(raw, headers) {
  // A assinatura vem primeiro: quem não a tem recebe sempre a mesma resposta.
  let body; try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; }
  if (!verify(raw, headers, body)) throw new UserError('Assinatura inválida', 401);
  if (!body || typeof body !== 'object') throw new UserError('JSON inválido');
  set('cakto_last_webhook', new Date().toISOString());
  const status = EVENT_STATUS[body.event];
  if (!body.data?.id || !(status || body.data.status)) return 'ignored';
  return saveOrder(body.data, { status, fromWebhook: true }) ? 'saved' : 'stale';
}

// Um token por conta, preso à chave que o gerou: trocar a chave invalida até um pedido de token em andamento.
const toks = new Map();
export const resetToken = (tenant = tenantId()) => { toks.delete(tenant); };
async function token() {
  const id = get('cakto_client_id'), secret = get('cakto_client_secret');
  if (!id || !secret) throw new UserError('Preencha o client_id e o client_secret da Cakto.');
  const who = tenantId(), key = createHash('sha256').update(JSON.stringify([id, secret])).digest('hex'), t = toks.get(who);
  if (t && t.key === key && t.exp > Date.now()) return t.v;
  const r = await http(BASE() + '/public_api/token/', { method: 'POST', body: new URLSearchParams({ client_id: id, client_secret: secret }) });
  if (!r.ok) throw new UserError(r.status === 401 ? 'A Cakto recusou o client_id ou o client_secret.' : 'A Cakto não emitiu o token (HTTP ' + r.status + ').');
  if (!r.body?.access_token) throw new UserError('A Cakto devolveu uma resposta inesperada ao emitir o token.', 502);
  get('cakto_client_id'); // lança erro se a conta foi excluída durante a espera: nada de guardar token dela
  for (const [k, x] of toks) if (!(x.exp > Date.now())) toks.delete(k);
  toks.set(who, { v: r.body.access_token, key, exp: Date.now() + (r.body.expires_in - 300) * 1000 });
  return r.body.access_token;
}
async function call(path, opts = {}, retry = true) {
  const r = await http(BASE() + path, { ...opts, headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' } });
  if (r.status === 401 && retry) { resetToken(); return call(path, opts, false); }
  if (r.status === 403) throw new UserError('A chave da Cakto não tem permissão para isso. Crie outra marcando a leitura de pedidos (orders).');
  if (r.status === 429) throw new UserError('Limite de chamadas da Cakto atingido. Nova tentativa no próximo ciclo.', 502);
  if (!r.ok) throw new UserError('Cakto respondeu HTTP ' + r.status + ': ' + String(r.body?.detail || r.text).slice(0, 200), 502);
  if (!r.body) throw new UserError('A Cakto devolveu uma resposta que não é JSON.', 502);
  return r.body;
}

// Testa a chave com uma leitura pequena e devolve quantos pedidos existem nos últimos 7 dias.
export async function check() {
  const b = await call('/public_api/orders/?' + new URLSearchParams({ createdAt__gte: addDays(today(), -7), currency: 'BRL', limit: '1', page: '1' }));
  return Number(b.count) || 0;
}

// Confere os pedidos direto na API: corrige webhook perdido e reembolso antigo.
export async function sync(days, until = Infinity) {
  const since = addDays(today(), -days);
  let n = 0;
  for (const currency of ['BRL', 'USD']) {
    for (let page = 1; page <= 2000; page++) {
      inTime(until);
      const q = new URLSearchParams({ createdAt__gte: since, currency, ordering: 'createdAt', limit: '200', page: String(page) });
      const b = await call('/public_api/orders/?' + q);
      if (!Array.isArray(b.results)) throw new UserError('A Cakto devolveu uma lista de pedidos inesperada.', 502);
      tx(() => { for (const o of b.results) saveOrder(o); });
      n += b.results.length;
      if (!b.next || !b.results.length) break;
    }
  }
  set('cakto_last_sync', new Date().toISOString());
  return n;
}

// Importa o histórico longo em partes, do mais antigo ao mais novo. Guarda onde parou e continua no próximo ciclo.
// still() diz se a conexão ainda é a mesma: trocada no meio, nada do que chegou depois vale.
export async function history(until, still) {
  const first = addDays(today(), -HISTORY_DAYS), moedas = ['BRL', 'USD'];
  let [currency, since] = (get('cakto_history') || 'BRL ' + first).split(' ');
  for (let i = moedas.indexOf(currency); i < moedas.length; i++, since = first) {
    for (let page = 1, from = since; page <= 2000; page++) {
      if (Date.now() > until) return;
      const q = new URLSearchParams({ createdAt__gte: from, currency: moedas[i], ordering: 'createdAt', limit: '200', page: String(page) });
      const b = await call('/public_api/orders/?' + q);
      if (!still()) return;
      if (!Array.isArray(b.results)) throw new UserError('A Cakto devolveu uma lista de pedidos inesperada.', 502);
      tx(() => {
        for (const o of b.results) { saveOrder(o); const d = dayOf(o.createdAt); if (d > since) since = d; }
        set('cakto_history', moedas[i] + ' ' + since);
      });
      // O histórico não pode ocupar o espaço das vendas novas.
      if (db.prepare('SELECT MAX(rowid) n FROM orders').get().n > MAX_ORDERS * 0.7) return void set('cakto_history', 'ok');
      if (!b.next || !b.results.length) break;
    }
  }
  set('cakto_history', 'ok');
}

// hook identifica a conta no endereço. Sem ele, só no modo de uma conta (LOCAL).
export async function createWebhook(publicUrl, hook) {
  if (hook ? !/^[0-9a-f]{32}$/.test(hook) : tenantId()) throw new Error('Endereço de webhook da conta inválido.');
  if (!/^https:\/\//.test(publicUrl || '')) throw new UserError('Defina PUBLIC_URL no .env com o endereço https do sistema.');
  if (has('cakto_webhook_secret')) throw new UserError('Já existe um webhook configurado. Apague a chave atual antes de criar outro.');
  const products = [];
  for (let page = 1; page <= 100; page++) {
    const b = await call('/public_api/products/?' + new URLSearchParams({ page: String(page), limit: '100' }));
    products.push(...b.results.map(p => p.id));
    if (!b.next || !b.results.length) break;
  }
  if (!products.length) throw new UserError('Nenhum produto encontrado na sua conta da Cakto.');
  const b = await call('/public_api/webhook/', { method: 'POST',
    body: JSON.stringify({ name: 'Prumofy', url: publicUrl.replace(/\/$/, '') + '/webhooks/cakto' + (hook ? '/' + hook : ''), products, events: EVENTS }) });
  if (!b.fields?.secret) throw new UserError('O webhook foi criado, mas a Cakto não devolveu a chave. Copie-a do painel da Cakto e cole aqui.');
  set('cakto_webhook_secret', b.fields.secret);
  return products.length;
}
