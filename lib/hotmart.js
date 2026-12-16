import { createHash, timingSafeEqual } from 'node:crypto';
import { db, get, has, set, tenantId, tx } from './db.js';
import { saveOrder } from './cakto.js';
import { addDays, HISTORY_DAYS, http, inTime, today, UserError } from './util.js';

const TOKEN_BASE = () => process.env.HOTMART_AUTH_BASE || 'https://api-sec-vlc.hotmart.com';
const API_BASE = () => process.env.HOTMART_BASE || 'https://developers.hotmart.com';
const cache = new Map();
export const resetToken = (tenant = tenantId()) => cache.delete(tenant);
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const date = v => typeof v === 'number' || /^\d{11,}$/.test(String(v || '')) ? new Date(Number(v)).toISOString() : String(v || '');

async function token() {
  const id = get('hotmart_client_id'), secret = get('hotmart_client_secret'), basic = get('hotmart_basic');
  if (!id || !secret || !basic) throw new UserError('Preencha as três credenciais da Hotmart.');
  const who = tenantId(), key = createHash('sha256').update(id + '\0' + secret + '\0' + basic).digest('hex'), old = cache.get(who);
  if (old?.key === key && old.exp > Date.now()) return old.value;
  const q = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret });
  const auth = /^Basic\s/i.test(basic) ? basic : 'Basic ' + basic;
  const r = await http(TOKEN_BASE() + '/security/oauth/token?' + q, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' } });
  if (!r.ok || !r.body?.access_token) throw new UserError(r.status === 401 ? 'A Hotmart recusou as credenciais.' : 'A Hotmart não emitiu o token (HTTP ' + r.status + ').', 502);
  cache.set(who, { key, value: r.body.access_token, exp: Date.now() + Math.max(60, Number(r.body.expires_in || 3600) - 300) * 1000 });
  return r.body.access_token;
}

async function call(path) {
  const r = await http(API_BASE() + path, { headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' } });
  if (r.status === 401) { resetToken(); throw new UserError('A Hotmart recusou as credenciais. Gere novas chaves em Ferramentas > Credenciais.'); }
  if (r.status === 429) throw new UserError('Limite de chamadas da Hotmart atingido. Nova tentativa no próximo ciclo.', 502);
  if (!r.ok) throw Object.assign(new UserError('Hotmart respondeu HTTP ' + r.status + '.', 502), { http: r.status });
  return r.body;
}

const sum = list => list.reduce((n, c) => n + c.value, 0);
// Valor da venda e a sua parte, sempre na mesma moeda. Em venda internacional o comprador paga em uma moeda e a
// comissão sai em outra: vale a moeda da comissão, e o valor da venda é convertido pela proporção entre as duas.
function settle(p, commissions) {
  const price = Number(p.full_price?.value ?? p.price?.value ?? 0);
  const priceCur = p.full_price?.currency_value || p.price?.currency_code || p.price?.currency_value || 'BRL';
  const fee = p.hotmart_fee?.currency_code === priceCur ? Number(p.hotmart_fee.total) || 0 : 0;
  const parts = (Array.isArray(commissions) ? commissions : []).map(c => {
    const own = c.commission || c, conv = c.currency_conversion, use = conv?.converted_to_currency === priceCur;
    return { source: String(c.source || '').toUpperCase(), value: Number(use ? conv.converted_value : own.value ?? own.amount) || 0,
      cur: use ? priceCur : own.currency_value || own.currency_code || priceCur };
  });
  const people = parts.filter(c => c.source !== 'MARKETPLACE');
  let mine = people.filter(c => c.source === String(p.commission_as || 'PRODUCER').toUpperCase());
  if (!mine.length && people.length === 1) mine = people;
  if (!mine.length) return { currency: priceCur, amount: price, fees: fee, net: null };
  const cur = mine[0].cur, net = sum(mine.filter(c => c.cur === cur));
  if (cur === priceCur) return { currency: cur, amount: price, fees: fee, net };
  const paid = sum(people.filter(c => c.cur === cur)), market = sum(parts.filter(c => c.source === 'MARKETPLACE' && c.cur === cur));
  return { currency: cur, amount: market ? paid + market : fee && fee < price ? paid * price / (price - fee) : paid, fees: 0, net };
}

// O histórico traz a origem em purchase.tracking e não traz comissões; o webhook usa purchase.origin e data.commissions.
function normalize(item, commissions = item.commissions) {
  const p = item.purchase || {}, product = item.product || {}, tracking = p.tracking || p.origin || item.tracking || item.origin || {};
  const { currency, amount, fees, net } = settle(p, commissions);
  const statuses = { APPROVED: 'paid', COMPLETE: 'paid', REFUNDED: 'refunded', PARTIALLY_REFUNDED: 'refunded',
    CHARGEBACK: 'chargedback', WAITING_PAYMENT: 'waiting_payment', PRINTED_BILLET: 'waiting_payment',
    CANCELLED: 'canceled', EXPIRED: 'canceled', NO_FUNDS: 'refused', BLOCKED: 'refused' };
  return {
    id: 'hotmart:' + p.transaction, refId: p.transaction, status: statuses[p.status] || String(p.status || '').toLowerCase(),
    parent_order: p.order_bump?.parent_purchase_transaction ? 'hotmart:' + p.order_bump.parent_purchase_transaction : '',
    offer_type: p.order_bump?.is_order_bump ? 'bump' : 'main', product: { id: product.id || product.ucode, name: product.name }, currency,
    paymentMethod: p.payment?.method || p.payment?.type, amount, fees, net,
    createdAt: date(p.order_date), paidAt: date(p.approved_date),
    utm_source: tracking.src || tracking.source || tracking.utm_source, utm_campaign: tracking.xcod || tracking.external_code || tracking.utm_campaign,
    utm_medium: tracking.utm_medium, utm_content: tracking.utm_content, utm_term: tracking.utm_term,
    sck: tracking.source_sck || tracking.sck || tracking.src
  };
}

export async function check() {
  const q = new URLSearchParams({ max_results: '1', start_date: String(Date.parse(addDays(today(), -7))) });
  const b = await call('/payments/api/v1/sales/history?' + q);
  return Array.isArray(b?.items) ? b.items.length : 0;
}

const save = (o, opts) => saveOrder(o, { ...opts, net: o.net });

async function* pages(path, params, until) {
  let page = '';
  for (let i = 0; i < 2000; i++) {
    inTime(until);
    const q = new URLSearchParams({ ...params, max_results: '500' });
    if (page) q.set('page_token', page);
    const b = await call(path + '?' + q);
    if (!Array.isArray(b?.items)) throw new UserError('A Hotmart devolveu uma lista de vendas inesperada.', 502);
    yield b.items;
    page = b.page_info?.next_page_token || '';
    if (!page || !b.items.length) return;
  }
}

// Comissão de cada transação. Se a Hotmart recusar esta consulta, a venda entra com o líquido estimado.
// Falha passageira interrompe a busca, para não trocar uma comissão exata por estimativa.
async function commissionsOf(params, until) {
  const out = new Map();
  try {
    for await (const items of pages('/payments/api/v1/sales/commissions', params, until))
      for (const x of items) if (x?.transaction) out.set(x.transaction, x.commissions);
  } catch (e) { if (!(e.http >= 400 && e.http < 500)) throw e; console.error('[hotmart] comissões indisponíveis: HTTP ' + e.http); }
  return out;
}

const STEP = 90, DAY = 864e5;
export async function sync(days, until = Infinity) {
  // Primeira importação: traz o histórico longo. As seguintes só conferem a janela pedida.
  const first = !has('hotmart_history'), end = Date.now();
  let n = 0;
  for (let from = Date.parse(addDays(today(), -(first ? HISTORY_DAYS : days))); from < end; from += STEP * DAY) {
    const range = { start_date: String(from), end_date: String(Math.min(from + STEP * DAY, end)) };
    // Sem filtro a Hotmart traz APPROVED e COMPLETE. Os outros estados precisam de consultas próprias.
    for (const status of ['', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CHARGEBACK']) {
      const params = status ? { ...range, transaction_status: status } : range;
      let found;
      for await (const items of pages('/payments/api/v1/sales/history', params, until)) {
        if (items.length) found ??= await commissionsOf(params, until);
        tx(() => { for (const item of items) if (item?.purchase?.transaction) save(normalize(item, found.get(item.purchase.transaction))); });
        n += items.length;
      }
    }
  }
  if (first) set('hotmart_history', 'ok');
  set('hotmart_last_sync', new Date().toISOString());
  return n;
}

// Quantas vendas da Hotmart estão guardadas, e de quando a quando.
export const stored = () => db.prepare("SELECT COUNT(*) n, MIN(paid_day) first, MAX(paid_day) last FROM orders WHERE id>='hotmart:' AND id<'hotmart;'").get();

export function handleWebhook(raw, headers) {
  const hottok = get('hotmart_hottok'), got = headers['x-hotmart-hottok'];
  if (!hottok || !got || !same(hottok, got)) throw new UserError('Assinatura inválida', 401);
  let body; try { body = JSON.parse(raw.toString('utf8')); } catch { throw new UserError('JSON inválido'); }
  if (!body?.data?.purchase?.transaction) return 'ignored';
  const saved = save(normalize(body.data), { fromWebhook: true });
  set('hotmart_last_webhook', new Date().toISOString());
  return saved ? 'saved' : 'stale';
}
