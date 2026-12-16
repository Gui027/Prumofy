import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { get, set, tenantId, tx } from './db.js';
import { saveOrder } from './cakto.js';
import { addDays, http, inTime, today, UserError } from './util.js';

const BASE = () => process.env.KIWIFY_BASE || 'https://public-api.kiwify.com/v1';
const tokens = new Map();
export const resetToken = (tenant = tenantId()) => tokens.delete(tenant);

const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
const money = v => Number(v || 0) / 100;
const pick = (o, ...keys) => keys.map(k => o?.[k]).find(v => v !== undefined && v !== null && v !== '') ?? '';

async function token() {
  const id = get('kiwify_client_id'), secret = get('kiwify_client_secret');
  if (!id || !secret) throw new UserError('Preencha o Client ID e o Client Secret da Kiwify.');
  const who = tenantId(), key = createHash('sha256').update(id + '\0' + secret).digest('hex'), old = tokens.get(who);
  if (old?.key === key && old.exp > Date.now()) return old.value;
  const r = await http(BASE() + '/oauth/token', { method: 'POST', body: new URLSearchParams({ client_id: id, client_secret: secret }) });
  if (!r.ok || !r.body?.access_token) throw new UserError(r.status === 400 ? 'A Kiwify recusou o Client ID ou o Client Secret.' : 'A Kiwify não emitiu o token (HTTP ' + r.status + ').', 502);
  tokens.set(who, { key, value: r.body.access_token, exp: Date.now() + Math.max(60, Number(r.body.expires_in || 86400) - 300) * 1000 });
  return r.body.access_token;
}

async function call(path, opts = {}, retry = true) {
  const account = get('kiwify_account_id');
  if (!account) throw new UserError('Preencha o Account ID da Kiwify.');
  const r = await http(BASE() + path, { ...opts, headers: { Authorization: 'Bearer ' + await token(), 'x-kiwify-account-id': account,
    'Content-Type': opts.body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json' } });
  if (r.status === 401 && retry) { resetToken(); return call(path, opts, false); }
  if (r.status === 400 && /scope|permission/i.test(String(r.body?.message || ''))) throw new UserError('A chave da Kiwify não tem permissão para vendas e webhooks.');
  if (r.status === 429) throw new UserError('Limite de chamadas da Kiwify atingido. Nova tentativa no próximo ciclo.', 502);
  if (!r.ok) throw new UserError('Kiwify respondeu HTTP ' + r.status + ': ' + String(r.body?.message || r.body?.error || r.text).slice(0, 200), 502);
  if (!r.body) throw new UserError('A Kiwify devolveu uma resposta inesperada.', 502);
  return r.body;
}

function normalize(o) {
  const p = o.payment || {}, tracking = o.tracking || {};
  const amount = pick(p, 'charge_amount') || o.order_amount || o.amount || 0;
  const net = pick(p, 'net_amount') || o.net_amount;
  return {
    id: 'kiwify:' + o.id, refId: o.reference, parent_order: o.parent_order_id ? 'kiwify:' + o.parent_order_id : '',
    status: o.status, offer_type: o.parent_order_id ? 'bump' : 'main', product: o.product || {}, currency: p.charge_currency || o.currency || 'BRL',
    paymentMethod: o.payment_method, amount: money(amount), fees: net === '' ? 0 : money(amount) - money(net),
    commissions: net === '' ? [] : [{ type: 'producer', commissionValue: money(net) }], createdAt: o.created_at,
    paidAt: o.approved_date || (o.status === 'paid' ? o.created_at : ''), utm_source: tracking.utm_source || tracking.src,
    utm_campaign: tracking.utm_campaign, utm_medium: tracking.utm_medium, utm_content: tracking.utm_content,
    utm_term: tracking.utm_term, sck: tracking.sck || tracking.src
  };
}

export async function check() {
  const q = new URLSearchParams({ start_date: addDays(today(), -7), end_date: today(), page_size: '1', page_number: '1', view_full_sale_details: 'true' });
  const b = await call('/sales?' + q);
  if (!Array.isArray(b.data)) throw new UserError('A Kiwify devolveu uma lista de vendas inesperada.', 502);
  return Number(b.pagination?.count) || b.data.length;
}

export async function sync(days, until = Infinity) {
  let n = 0;
  for (let page = 1; page <= 2000; page++) {
    inTime(until);
    const q = new URLSearchParams({ start_date: addDays(today(), -days), end_date: today(), page_size: '100', page_number: String(page), view_full_sale_details: 'true' });
    const b = await call('/sales?' + q);
    if (!Array.isArray(b.data)) throw new UserError('A Kiwify devolveu uma lista de vendas inesperada.', 502);
    tx(() => { for (const o of b.data) if (o?.id) saveOrder(normalize(o)); });
    n += b.data.length;
    if (!b.data.length || b.data.length < 100 || page * 100 >= Number(b.pagination?.count || 0)) break;
  }
  set('kiwify_last_sync', new Date().toISOString());
  return n;
}

export async function createWebhook(publicUrl, hook) {
  if (hook ? !/^[0-9a-f]{32}$/.test(hook) : tenantId()) throw new Error('Endereço de webhook da conta inválido.');
  if (!/^https:\/\//.test(publicUrl || '')) throw new UserError('Defina PUBLIC_URL no .env com o endereço https do sistema.');
  const secret = randomBytes(24).toString('hex');
  await call('/webhooks', { method: 'POST', body: JSON.stringify({ name: 'Prumofy', url: publicUrl.replace(/\/$/, '') + '/webhooks/kiwify' + (hook ? '/' + hook : ''),
    products: 'all', triggers: ['compra_aprovada', 'compra_reembolsada', 'chargeback', 'subscription_renewed'], token: secret }) });
  set('kiwify_webhook_token', secret);
  return true;
}

export function handleWebhook(raw, signature) {
  const token = get('kiwify_webhook_token');
  if (!token || !signature) throw new UserError('Assinatura inválida', 401);
  const want = createHmac('sha1', token).update(raw).digest('hex');
  if (!same(String(signature).toLowerCase(), want)) throw new UserError('Assinatura inválida', 401);
  let body; try { body = JSON.parse(raw.toString('utf8')); } catch { throw new UserError('JSON inválido'); }
  if (!body?.order_id || !body?.order_status) return 'ignored';

  const commissions = body.Commissions || body.commissions || {};
  const tracking = body.TrackingParameters || body.tracking_parameters || body.tracking || {};
  const product = body.Product || body.product || {};
  const amount = pick(commissions, 'charge_amount', 'sale_amount', 'amount') || body.order_amount || body.amount;
  const mine = pick(commissions, 'my_commission', 'commission_amount', 'producer_value');
  const created = pick(body, 'created_at', 'order_date');
  const paid = pick(body, 'approved_date', 'paid_at') || (body.order_status === 'paid' ? created : '');
  const saved = saveOrder({
    id: 'kiwify:' + body.order_id, refId: body.order_ref, status: body.order_status,
    product: { id: pick(product, 'product_id', 'id'), name: pick(product, 'product_name', 'name') },
    currency: pick(commissions, 'charge_currency', 'currency') || 'BRL', paymentMethod: body.payment_method,
    amount: money(amount), fees: mine === '' ? 0 : money(amount) - money(mine),
    commissions: mine === '' ? [] : [{ type: 'producer', commissionValue: money(mine) }],
    createdAt: created, paidAt: paid,
    utm_source: pick(tracking, 'utm_source', 'source'), utm_campaign: pick(tracking, 'utm_campaign', 'campaign'),
    utm_medium: pick(tracking, 'utm_medium', 'medium'), utm_content: pick(tracking, 'utm_content', 'content'),
    utm_term: pick(tracking, 'utm_term', 'term'), sck: pick(tracking, 'sck', 'src')
  }, { fromWebhook: true });
  set('kiwify_last_webhook', new Date().toISOString());
  return saved ? 'saved' : 'stale';
}
