import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

Object.assign(process.env, { DATA_DIR: mkdtempSync(join(tmpdir(), 'prumo-checkouts-')), DEFAULT_TENANT: '1' });
const { db, set } = await import('../lib/db.js');
const kiwify = await import('../lib/kiwify.js');
const hotmart = await import('../lib/hotmart.js');

test('Kiwify: valida HMAC, normaliza valores e mantém UTMs', () => {
  set('kiwify_webhook_token', 'segredo-kiwify');
  const body = JSON.stringify({
    order_id: 'kw-1', order_ref: 'REF1', order_status: 'paid', payment_method: 'pix',
    created_at: '2026-12-15T12:00:00.000Z', approved_date: '2026-12-15T12:02:00.000Z',
    Product: { product_id: 'p1', product_name: 'Curso K' },
    Commissions: { charge_amount: 10000, my_commission: 8000, charge_currency: 'BRL' },
    TrackingParameters: { utm_source: 'FB', utm_campaign: '123', utm_medium: '456', utm_content: '789' }
  });
  const raw = Buffer.from(body), signature = createHmac('sha1', 'segredo-kiwify').update(raw).digest('hex');
  assert.equal(kiwify.handleWebhook(raw, signature), 'saved');
  const row = db.prepare('SELECT * FROM orders WHERE id=?').get('kiwify:kw-1');
  assert.deepEqual([row.status, row.amount, row.net, row.net_exact, row.product_name, row.utm_campaign],
    ['paid', 10000, 8000, 1, 'Curso K', '123']);
  assert.throws(() => kiwify.handleWebhook(raw, '0'.repeat(40)), /Assinatura inválida/);
});

test('Kiwify: autentica, importa o histórico completo e preserva o valor líquido', async () => {
  set('kiwify_client_id', 'cliente-k'); set('kiwify_client_secret', 'segredo-k'); set('kiwify_account_id', 'conta-k');
  kiwify.resetToken();
  const original = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (String(url).endsWith('/oauth/token')) return new Response(JSON.stringify({ access_token: 'token-k', expires_in: 86400 }), { status: 200 });
    return new Response(JSON.stringify({ pagination: { count: 1, page_number: 1, page_size: 100 }, data: [{
      id: 'kw-api-1', reference: 'KREF', status: 'paid', created_at: '2026-12-15T12:00:00.000Z', approved_date: '2026-12-15T12:01:00.000Z',
      product: { id: 'kp1', name: 'Curso pela API' }, payment_method: 'pix', currency: 'BRL', parent_order_id: 'kw-main',
      payment: { charge_amount: 12500, net_amount: 10000, charge_currency: 'BRL' },
      tracking: { utm_source: 'FB', utm_campaign: 'camp-k', utm_content: 'ad-k', sck: 'click-k' }
    }] }), { status: 200 });
  };
  try { assert.equal(await kiwify.sync(7), 1); } finally { globalThis.fetch = original; }
  assert.match(calls[1].url, /\/sales\?/); assert.equal(calls[1].opts.headers['x-kiwify-account-id'], 'conta-k');
  const row = db.prepare('SELECT * FROM orders WHERE id=?').get('kiwify:kw-api-1');
  assert.deepEqual([row.amount, row.net, row.net_exact, row.offer_type, row.parent_ref, row.utm_campaign, row.sck],
    [12500, 10000, 1, 'bump', 'kiwify:kw-main', 'camp-k', 'click-k']);
});

test('Hotmart: valida Hottok, ignora comissão da plataforma e identifica order bump', () => {
  set('hotmart_hottok', 'hottok-seguro');
  const raw = Buffer.from(JSON.stringify({ data: {
    product: { id: 10, name: 'Curso H' },
    commissions: [{ source: 'PRODUCER', value: 80 }, { source: 'MARKETPLACE', value: 20 }],
    purchase: { transaction: 'HP1', status: 'APPROVED', order_date: 1797336000000, approved_date: 1797336060000,
      full_price: { value: 100, currency_value: 'BRL' }, payment: { type: 'CREDIT_CARD' },
      origin: { src: 'FB', xcod: 'campanha-1', sck: 'click-1' },
      order_bump: { is_order_bump: true, parent_purchase_transaction: 'HP0' } }
  }}));
  assert.equal(hotmart.handleWebhook(raw, { 'x-hotmart-hottok': 'hottok-seguro' }), 'saved');
  const row = db.prepare('SELECT * FROM orders WHERE id=?').get('hotmart:HP1');
  assert.deepEqual([row.status, row.amount, row.net, row.offer_type, row.parent_ref, row.utm_source, row.utm_campaign, row.sck],
    ['paid', 10000, 8000, 'bump', 'hotmart:HP0', 'FB', 'campanha-1', 'click-1']);
  assert.throws(() => hotmart.handleWebhook(raw, { 'x-hotmart-hottok': 'errado' }), /Assinatura inválida/);
});
