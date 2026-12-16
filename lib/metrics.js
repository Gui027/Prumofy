import { db, get } from './db.js';
import { usdRate } from './dolar.js';
import { addDays, cents, eachDay } from './util.js';

const PAID = new Set(['paid', 'refund_requested']);
const BACK = new Set(['refunded', 'chargedback']);
const DISPUTE = new Set(['in_protest', 'prechargeback', 'MED']);
const pct = k => (Number(get(k)) || 0) / 100;
// 12,15% sobre o total faturado equivalem a aproximadamente 13,83% sobre a mídia.
export const DEFAULT_META_AD_TAX_PCT = 13.83;

// "123|nome", "nome|123" e só "123" funcionam; sem ID, tenta nome exato, se for único.
function resolver() {
  const byId = new Map(), byName = { campaign: new Map(), adset: new Map(), ad: new Map() };
  for (const o of db.prepare('SELECT * FROM objects').all()) {
    byId.set(o.id, o);
    const m = byName[o.level], k = String(o.name ?? '').trim().toLowerCase();
    m.set(k, m.has(k) ? null : o);
  }
  const find = (v, level) => {
    if (!v) return null;
    let s = v; try { s = decodeURIComponent(v.replace(/\+/g, ' ')); } catch {}
    for (const part of s.split('|').reverse()) { const o = byId.get(part.trim()); if (o?.level === level) return o; }
    return byName[level].get(s.trim().toLowerCase()) || null;
  };
  const cache = new Map();
  return {
    byId,
    resolve(o) {
      const key = o.utm_campaign + '\n' + o.utm_medium + '\n' + o.utm_content;
      if (cache.has(key)) return cache.get(key);
      const ad = find(o.utm_content, 'ad');
      const adset = (ad && byId.get(ad.parent)) || find(o.utm_medium, 'adset');
      const campaign = (adset && byId.get(adset.parent)) || find(o.utm_campaign, 'campaign');
      const r = { campaign: campaign?.id, adset: adset?.id, ad: ad?.id };
      cache.set(key, r);
      return r;
    },
  };
}

const blank = () => ({ sold: 0, refunds: 0, refundCount: 0, dispute: 0, gross: 0, net: 0, sales: 0, items: 0, spend: 0, impressions: 0, clicks: 0, expenses: 0 });

function finish(r, withExpenses) {
  const base = get('revenue_tax_base') === 'net' ? r.net : r.gross;
  r.platform = r.gross - r.net;
  r.revTax = Math.round(base * pct('revenue_tax_pct'));
  const adTaxRate = Number(get('ad_tax_pct') || DEFAULT_META_AD_TAX_PCT) / 100;
  r.adTax = Math.round(r.spend * adTaxRate);
  r.refundCost = r.refundCount * cents(get('refund_cost'));
  r.adCost = r.spend + r.adTax;
  r.profit = r.net - r.revTax - r.adCost - r.refundCost - (withExpenses ? r.expenses : 0);
  const invested = r.adCost + (withExpenses ? r.expenses : 0);
  r.roi = invested ? r.profit / invested : null;
  r.roas = r.spend ? r.gross / r.spend : null;
  r.margin = r.gross ? r.profit / r.gross : null;
  r.cpa = r.sales && r.spend ? Math.round(r.adCost / r.sales) : null;
  r.ticket = r.sales ? Math.round(r.gross / r.sales) : null;
  const kept = r.net - r.revTax - r.refundCost;
  // ROAS em que esta campanha empata, dado quanto sobra de cada real vendido.
  r.breakeven = r.gross && kept > 0 ? (1 + adTaxRate) * r.gross / kept : null;
  return r;
}

function expensesByDay(from, to) {
  const out = {};
  const list = db.prepare('SELECT * FROM expenses').all();
  for (const d of eachDay(from, to)) {
    const inMonth = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).getUTCDate();
    let s = 0;
    for (const e of list) {
      if (e.kind === 'once') { if (e.start_day === d) s += e.amount; }
      else if (d >= e.start_day && (!e.end_day || d <= e.end_day))
        s += e.amount / inMonth;
    }
    out[d] = s;
  }
  return out;
}

export function report(from, to, level = 'campaign') {
  const R = resolver();
  // Venda adicional sem UTM herda a campanha da venda principal.
  const orders = db.prepare(`SELECT o.id, o.status, o.offer_type, o.product_name, o.currency, o.method, o.amount, o.net, o.net_exact, o.paid_day, o.utm_source,
    COALESCE(NULLIF(o.utm_campaign,''), p.utm_campaign, '') utm_campaign, COALESCE(NULLIF(o.utm_medium,''), p.utm_medium, '') utm_medium,
    COALESCE(NULLIF(o.utm_content,''), p.utm_content, '') utm_content
    FROM orders o LEFT JOIN orders p ON o.parent_ref<>'' AND p.ref_id=o.parent_ref WHERE o.paid_day BETWEEN ? AND ? GROUP BY o.id`).all(from, to);
  const total = blank(), rows = new Map(), days = {}, products = new Map(), methods = new Map();
  const exp = expensesByDay(from, to);
  for (const d of eachDay(from, to)) { days[d] = blank(); days[d].expenses = Math.round(exp[d]); }
  const row = id => { if (!rows.has(id)) rows.set(id, blank()); return rows.get(id); };
  let foreign = 0, estimated = 0;
  const dollar = {}, usdOn = day => dollar[day] ??= usdRate(day);
  for (const o of orders) {
    if (o.currency !== 'BRL') {
      // Venda em dólar vira real pela cotação do dia em que foi paga.
      const usd = o.currency === 'USD' ? usdOn(o.paid_day) : 0;
      if (!(usd > 0)) { foreign++; continue; }
      o.amount = Math.round(o.amount * usd); o.net = Math.round(o.net * usd);
    }
    const back = BACK.has(o.status), disp = DISPUTE.has(o.status), paid = PAID.has(o.status);
    if (!back && !disp && !paid) continue;
    const id = R.resolve(o)[level] || 'none';
    const targets = [total, days[o.paid_day], row(id)];
    for (const t of targets) {
      t.sold += o.amount;
      if (back) { t.refunds += o.amount; t.refundCount++; }
      else if (disp) t.dispute += o.amount;
      else { t.gross += o.amount; t.net += o.net; t.items++; if (o.offer_type === 'main') t.sales++; }
    }
    if (paid) {
      if (!o.net_exact) estimated++;
      const p = products.get(o.product_name) || { name: o.product_name, gross: 0, net: 0, items: 0 };
      p.gross += o.amount; p.net += o.net; p.items++; products.set(o.product_name, p);
      const m = methods.get(o.method) || { name: o.method, gross: 0, items: 0 };
      m.gross += o.amount; m.items++; methods.set(o.method, m);
    }
  }
  for (const s of db.prepare('SELECT * FROM spend WHERE level=? AND day BETWEEN ? AND ?').all(level, from, to)) {
    for (const t of [row(s.id), ...(level === 'campaign' ? [total, days[s.day]] : [])]) {
      t.spend += s.spend; t.impressions += s.impressions; t.clicks += s.clicks;
    }
  }
  if (level !== 'campaign') for (const s of db.prepare("SELECT * FROM spend WHERE level='campaign' AND day BETWEEN ? AND ?").all(from, to))
    for (const t of [total, days[s.day]]) { t.spend += s.spend; t.impressions += s.impressions; t.clicks += s.clicks; }
  total.expenses = Math.round(Object.values(exp).reduce((a, b) => a + b, 0));
  finish(total, true);
  // Pedidos gerados e ainda não pagos, pela data de criação.
  const pend = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(amount),0) v FROM orders WHERE status='waiting_payment' AND currency='BRL' AND created_day BETWEEN ? AND ?").get(from, to);
  const out = [...rows].map(([id, r]) => {
    const o = R.byId.get(id), up = o?.parent && R.byId.get(o.parent);
    return { id, name: id === 'none' ? 'Sem campanha identificada' : o.name, parent: up?.name || null, account: o?.account || null,
      status: o?.status || null, effective_status: o?.effective_status || null, daily_budget: o?.daily_budget ?? null, ...finish(r, false) };
  }).sort((a, b) => a.profit - b.profit);
  const none = rows.get('none');
  return { from, to, level, total, pending: { count: pend.n, amount: pend.v }, rows: out,
    days: Object.entries(days).map(([day, r]) => ({ day, ...finish(r, true) })),
    products: [...products.values()].sort((a, b) => b.gross - a.gross), methods: [...methods.values()].sort((a, b) => b.gross - a.gross),
    quality: { foreign, estimated, unattributed: none?.items || 0, items: total.items } };
}

export const previous = (from, to) => {
  const n = eachDay(from, to).length;
  const t = report(addDays(from, -n), addDays(from, -1)).total;
  return { profit: t.profit, roi: t.roi, spend: t.spend, gross: t.gross };
};
