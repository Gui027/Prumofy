import { createHash, timingSafeEqual } from 'node:crypto';
import { get, set, tenantId, tx } from './db.js';
import { saveOrder } from './cakto.js';
import { addDays, http, inTime, today, UserError } from './util.js';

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
  if (!r.ok) throw new UserError('Hotmart respondeu HTTP ' + r.status + '.', 502);
  return r.body;
}

function normalize(item) {
  const p = item.purchase || {}, product = item.product || {}, tracking = p.origin || item.tracking || item.origin || {};
  const commissions = Array.isArray(item.commissions) ? item.commissions : [];
  const currency = p.full_price?.currency_value || p.price?.currency_code || p.price?.currency_value || 'BRL';
  const net = commissions.filter(c => String(c.source || '').toUpperCase() !== 'MARKETPLACE').reduce((n, c) => {
    const converted = c.currency_conversion;
    return n + Number(converted?.converted_to_currency === currency ? converted.converted_value : c.value || c.amount || 0);
  }, 0);
  const statuses = { APPROVED: 'paid', COMPLETE: 'paid', REFUNDED: 'refunded', PARTIALLY_REFUNDED: 'refunded',
    CHARGEBACK: 'chargedback', WAITING_PAYMENT: 'waiting_payment', PRINTED_BILLET: 'waiting_payment',
    CANCELLED: 'canceled', EXPIRED: 'canceled', NO_FUNDS: 'refused', BLOCKED: 'refused' };
  return {
    id: 'hotmart:' + p.transaction, refId: p.transaction, status: statuses[p.status] || String(p.status || '').toLowerCase(),
    parent_order: p.order_bump?.parent_purchase_transaction ? 'hotmart:' + p.order_bump.parent_purchase_transaction : '',
    offer_type: p.order_bump?.is_order_bump ? 'bump' : 'main', product: { id: product.id || product.ucode, name: product.name }, currency,
    paymentMethod: p.payment?.method || p.payment?.type, amount: Number(p.full_price?.value ?? p.price?.value ?? 0),
    commissions: commissions.length ? [{ type: 'producer', commissionValue: net }] : [],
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

export async function sync(days, until = Infinity) {
  let n = 0;
  // Sem filtro a Hotmart traz APPROVED e COMPLETE. Os outros estados precisam de consultas próprias.
  for (const status of ['', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CHARGEBACK']) {
    let page = '';
    for (let i = 0; i < 2000; i++) {
      inTime(until);
      const q = new URLSearchParams({ start_date: String(Date.parse(addDays(today(), -days))), max_results: '500' });
      if (status) q.set('transaction_status', status);
      if (page) q.set('page_token', page);
      const b = await call('/payments/api/v1/sales/history?' + q);
      if (!Array.isArray(b?.items)) throw new UserError('A Hotmart devolveu uma lista de vendas inesperada.', 502);
      tx(() => { for (const item of b.items) if (item?.purchase?.transaction) saveOrder(normalize(item)); });
      n += b.items.length; page = b.page_info?.next_page_token || '';
      if (!page || !b.items.length) break;
    }
  }
  set('hotmart_last_sync', new Date().toISOString());
  return n;
}

export function handleWebhook(raw, headers) {
  const hottok = get('hotmart_hottok'), got = headers['x-hotmart-hottok'];
  if (!hottok || !got || !same(hottok, got)) throw new UserError('Assinatura inválida', 401);
  let body; try { body = JSON.parse(raw.toString('utf8')); } catch { throw new UserError('JSON inválido'); }
  if (!body?.data?.purchase?.transaction) return 'ignored';
  const saved = saveOrder(normalize(body.data), { fromWebhook: true });
  set('hotmart_last_webhook', new Date().toISOString());
  return saved ? 'saved' : 'stale';
}
