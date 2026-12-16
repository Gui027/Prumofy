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

test('Hotmart: importa o histórico longo, com comissão real, origem e venda internacional', async () => {
  for (const k of ['client_id', 'client_secret', 'basic']) set('hotmart_' + k, 'x');
  set('cakto_email', 'eu@exemplo.com'); set('hotmart_history', ''); hotmart.resetToken();
  const when = Date.now() - 200 * 864e5, original = globalThis.fetch, calls = [];
  const sale = (transaction, price, currency, fee) => ({ product: { id: 1, name: 'Curso' }, purchase: { transaction, status: 'COMPLETE', order_date: when, approved_date: when,
    commission_as: 'PRODUCER', price: { value: price, currency_code: currency }, hotmart_fee: { total: fee, currency_code: currency }, payment: { type: 'PIX' },
    tracking: { source: 'FB', external_code: 'camp-9', source_sck: 'click-9' } } });
  let refuse = false;
  globalThis.fetch = async url => {
    const u = new URL(url), p = u.searchParams, json = (b, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.pathname.endsWith('/token')) return json({ access_token: 't', expires_in: 3600 });
    calls.push(u);
    if (p.get('transaction_status') || when < +p.get('start_date') || when >= +p.get('end_date')) return json({ items: [] });
    if (u.pathname.endsWith('/commissions')) return refuse ? json({}, 403) : json({ items: [
      { transaction: 'A', commissions: [{ source: 'PRODUCER', commission: { value: 60, currency_value: 'BRL' } }, { source: 'AFFILIATE', commission: { value: 30, currency_value: 'BRL' } }] },
      { transaction: 'B', commissions: [{ source: 'PRODUCER', commission: { value: 9, currency_value: 'USD' } }] }] });
    return p.get('page_token') ? json({ items: [sale('B', 200, 'MXN', 20)] }) : json({ items: [sale('A', 100, 'BRL', 10)], page_info: { next_page_token: '2' } });
  };
  const row = id => { const r = db.prepare('SELECT * FROM orders WHERE id=?').get('hotmart:' + id); return [r.currency, r.amount, r.net, r.net_exact, r.utm_source, r.utm_campaign, r.sck]; };
  try {
    assert.equal(await hotmart.sync(2), 2);
    assert.deepEqual(row('A'), ['BRL', 10000, 6000, 1, 'FB', 'camp-9', 'click-9']);
    assert.deepEqual(row('B'), ['USD', 1000, 900, 1, 'FB', 'camp-9', 'click-9']);
    calls.length = 0; assert.equal(await hotmart.sync(2), 0); assert.equal(calls.length, 4); // depois, só a janela curta
    refuse = true; set('hotmart_history', ''); await hotmart.sync(2);
    assert.deepEqual(row('A').slice(1, 4), [10000, 9000, 0]); // sem comissão: estima e avisa
  } finally { globalThis.fetch = original; set('cakto_email', ''); }
});

test('Dólar: converte cada venda pela cotação do dia, e a digitada prevalece', async () => {
  const dolar = await import('../lib/dolar.js'), { report } = await import('../lib/metrics.js'), { saveOrder } = await import('../lib/cakto.js');
  const sale = (id, day) => saveOrder({ id, status: 'paid', currency: 'USD', amount: 10, product: { name: 'D' }, createdAt: day + 'T15:00:00Z', paidAt: day + 'T15:00:00Z' }, { net: 8 });
  sale('usd-1', '2026-03-06'); sale('usd-2', '2026-03-08'); // sexta e domingo
  const total = (a, b) => { const r = report(a, b); return [r.total.gross, r.total.net, r.quality.foreign]; };
  const original = globalThis.fetch;
  try {
    assert.deepEqual(total('2026-03-06', '2026-03-08'), [0, 0, 2]);
    globalThis.fetch = async () => new Response(JSON.stringify([{ data: '05/03/2026', valor: '5.0000' }, { data: '06/03/2026', valor: '5.5000' }]));
    await dolar.refresh();
    assert.deepEqual(total('2026-03-06', '2026-03-08'), [11000, 8800, 0]);
    assert.equal(dolar.usdRate('2026-03-05'), 5); assert.equal(dolar.usdRate('2020-01-01'), 0);
    set('usd_brl', '6'); assert.deepEqual(total('2026-03-06', '2026-03-06'), [6000, 4800, 0]);
  } finally { globalThis.fetch = original; set('usd_brl', ''); }
});

test('Histórico longo: Cakto e Meta importam em partes, continuam de onde pararam e param se a conexão mudar', async () => {
  const cakto = await import('../lib/cakto.js'), meta = await import('../lib/meta.js'), { addDays, today } = await import('../lib/util.js');
  set('cakto_client_id', 'c'); set('cakto_client_secret', 's'); cakto.resetToken(); set('meta_token', 'm');
  set('meta_accounts', JSON.stringify([{ id: 'act_5', name: 'A', currency: 'BRL' }]));
  const old = addDays(today(), -300), original = globalThis.fetch, starts = [];
  let alive = true, fail = false;
  globalThis.fetch = async url => {
    const u = new URL(url), p = u.searchParams, json = (b, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.pathname.endsWith('/token/')) return json({ access_token: 't', expires_in: 36000 });
    if (u.pathname.endsWith('/insights')) {
      const t = JSON.parse(p.get('time_range')); starts.push(t.until);
      if (fail && t.since <= old && t.until >= old) return json({ error: { code: 17, message: 'limite' } }, 400);
      return json({ data: p.get('level') === 'campaign' && t.since <= old && t.until >= old ? [{ campaign_id: '77', campaign_name: 'Antiga', spend: '12.34', date_start: old }] : [] });
    }
    if (fail && p.get('page') === '2') return json({}, 500);
    const page = p.get('page'), id = 'antigo-' + page;
    return json(p.get('currency') === 'USD' ? { results: [], next: null } : { next: page === '1' ? 'x' : null,
      results: [{ id, status: 'paid', amount: 10, fees: 1, product: { id: 'p', name: 'P' }, createdAt: old + 'T15:00:00Z', paidAt: old + 'T15:00:00Z' }] });
  };
  const n = () => db.prepare("SELECT COUNT(*) n FROM orders WHERE id LIKE 'antigo-%'").get().n;
  const spent = () => db.prepare("SELECT SUM(spend) n FROM spend WHERE account='act_5'").get().n;
  const { get } = await import('../lib/db.js'), soon = () => Date.now() + 60000;
  try {
    alive = false; await cakto.history(soon(), () => alive); await meta.history(soon(), () => alive);
    assert.deepEqual([n(), spent(), get('cakto_history'), get('meta_history')], [0, null, '', '']);
    alive = fail = true;
    await assert.rejects(cakto.history(soon(), () => alive)); await assert.rejects(meta.history(soon(), () => alive), /Limite/);
    assert.equal(get('cakto_history'), 'BRL ' + old); const stop = get('meta_history'); assert.ok(stop >= old);
    fail = false; starts.length = 0;
    await cakto.history(soon(), () => alive); await meta.history(soon(), () => alive);
    assert.equal(starts[0], stop); // não recomeça do início
    assert.deepEqual([n(), spent(), get('cakto_history'), get('meta_history')], [2, 1234, 'ok', 'ok']);
  } finally { globalThis.fetch = original; }
});
