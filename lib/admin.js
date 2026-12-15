// Painel de administração: SOMENTE LEITURA, com dados de TODAS as contas.
// ATENÇÃO: este módulo não confere quem está pedindo. server.js só pode atender estas rotas depois de
// verificar user.admin === true, a cada requisição; para os demais, responde o 404 de rota inexistente.
// Nunca devolve token, chave, hook, hash, sessão, UTM, id de campanha ou id de pedido: cada resposta é
// montada campo a campo, sem copiar a conta nem linhas do banco.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { listUsers } from './accounts.js';
import { closeTenant, DATA_DIR, db, get, withTenant } from './db.js';
import { accounts } from './meta.js';
import { previous, report } from './metrics.js';
import { addDays, eachDay, isDay, UserError } from './util.js';

// ttl: validade do cálculo. budget: tempo máximo de uma visão geral; o que faltar fica para o próximo pedido.
// stale: até quando um cálculo vencido ainda serve quando o tempo acaba. Tudo em ms (os testes ajustam).
export const limits = { ttl: 60e3, stale: 10 * 60e3, budget: 20e3 };
const MAX_ROWS = 2000, MAX_DETAILS = 20, MAX_QUEUE = 4;
const FAILED = 'Não foi possível calcular esta conta.', LATER = 'Cálculo ainda não concluído. Atualize em instantes.';

// ---------- entrada ----------
const range = q => {
  const from = q.get('from'), to = q.get('to');
  if (!isDay(from) || !isDay(to) || from < '2000-01-01' || to > '2099-12-31' || from > to || to > addDays(from, 400)) throw new UserError('Período inválido.');
  return [from, to];
};
const userOf = id => {
  const u = listUsers().find(x => x.id === id);
  if (!u) throw new UserError('Conta não encontrada.', 404);
  return u;
};

// ---------- leitura de uma conta ----------
// Sem arquivo não há o que ler, e abrir criaria o banco (inclusive o de uma conta já excluída): devolve null.
// Fecha ao terminar: percorrer 200 contas não pode deixar dezenas de bancos abertos. Quem estiver usando
// a conta reabre sozinho, porque lib/db.js busca a conexão a cada instrução.
function read(id, fn) {
  if (!existsSync(join(DATA_DIR, 'contas', id + '.db'))) return null;
  try { return withTenant(id, fn); }
  finally { try { closeTenant(id); } catch { /* em uso: o limite de lib/db.js cuida */ } }
}

// Só pergunta se o segredo existe; não o decifra.
const has = db.prepare("SELECT 1 FROM settings WHERE k=? AND v<>''");
const active = db.prepare("SELECT COUNT(*) n FROM objects WHERE level='campaign' AND effective_status='ACTIVE'");
const OFFLINE = { cakto: false, meta: false, last_sync: null, cakto_last_sync: null, meta_last_sync: null, active_campaigns: 0 };
function connection() {
  const c = get('cakto_last_sync') || null, m = get('meta_last_sync') || null;
  return { cakto: !!has.get('cakto_client_id') && !!has.get('cakto_client_secret'), meta: !!has.get('meta_token') && accounts().length > 0,
    last_sync: c && m ? (c > m ? c : m) : c || m, cakto_last_sync: c, meta_last_sync: m, active_campaigns: active.get().n };
}

// Venda reembolsada também conta como primeira venda: o produto já existia.
const saleDays = db.prepare(`SELECT product_name name, MIN(paid_day) first, MAX(paid_day) last FROM orders WHERE paid_day IS NOT NULL
  AND status IN ('paid','refund_requested','refunded','chargedback','in_protest','prechargeback','MED') GROUP BY product_name`);
const spendDays = db.prepare("SELECT id, MIN(day) first FROM spend WHERE level='campaign' AND spend>0 GROUP BY id");
const within = (d, from, to) => !!d && d >= from && d <= to;
const history = () => ({ sold: new Map(saleDays.all().map(x => [x.name, x])), spent: new Map(spendDays.all().map(x => [x.id, x.first])) });

const EMPTY = { gross: 0, spend: 0, adCost: 0, net: 0, profit: 0, roi: null, roas: null, sales: 0, offers: 0, new_offers: 0, new_campaigns: 0 };
const UNKNOWN = Object.fromEntries(Object.keys(EMPTY).map(k => [k, null]));
function measure(id, from, to) {
  let link = OFFLINE, nums = EMPTY, invested = 0, error = null;
  try {
    read(id, () => {
      link = connection();
      const { total: t, products, rows: camps } = report(from, to), { sold, spent } = history();
      nums = { gross: t.gross, spend: t.spend, adCost: t.adCost, net: t.net, profit: t.profit, roi: t.roi, roas: t.roas, sales: t.sales, offers: products.length,
        // Mesmos itens que o detalhe da conta marca com is_new.
        new_offers: products.filter(p => within(sold.get(p.name)?.first, from, to)).length, new_campaigns: camps.filter(x => within(spent.get(x.id), from, to)).length };
      invested = t.adCost + t.expenses; // a mesma base do ROI de report()
    });
  } catch (e) { console.error('[admin]', id, e.message); nums = UNKNOWN; error = FAILED; }
  return { at: Date.now(), link, nums, invested, error };
}

// Cede o event loop. Depois de um cálculo pesado, descansa de verdade, para atender quem ficou esperando.
const rest = ms => new Promise(ok => ms > 100 ? setTimeout(ok, Math.min(ms / 2, 200)) : setImmediate(ok));
const put = (map, key, v, max) => { map.delete(key); map.set(key, v); if (map.size > max) map.delete(map.keys().next().value); };

// ---------- visão geral ----------
const rows = new Map(), details = new Map(); // "id|from|to" -> cálculo, do mais antigo ao mais novo
const keyOf = (id, from, to) => id + '|' + from + '|' + to;

// Maior ROI primeiro; empate, maior lucro.
const byRoi = (a, b) => (a.roi === null) - (b.roi === null) || (b.roi ?? 0) - (a.roi ?? 0) || b.profit - a.profit;
// Só disputa posição quem gastou em anúncios: despesa sozinha também gera ROI, mas não é investimento.
// Depois vem quem não gastou, por lucro, e as contas com erro no fim.
const ranked = c => c.spend > 0;
const order = (a, b) => !!a.error - !!b.error || ranked(b) - ranked(a) || (ranked(a) ? byRoi(a, b) : b.profit - a.profit);

async function overview(from, to) {
  const start = Date.now(), got = new Map(), todo = [];
  for (const { id } of listUsers()) {
    const c = rows.get(keyOf(id, from, to)), age = c ? start - c.at : Infinity;
    if (age < limits.stale) got.set(id, c);
    if (age >= limits.ttl) todo.push({ id, at: c?.at ?? 0 });
  }
  // Começa por quem nunca foi calculado: mesmo sem tempo para todas, os próximos pedidos completam a lista.
  todo.sort((a, b) => a.at - b.at);
  let late = false;
  for (const { id } of todo) {
    const t = Date.now();
    if (t - start >= limits.budget) { late = true; break; }
    const c = measure(id, from, to);
    got.set(id, c);
    if (c.error) rows.delete(keyOf(id, from, to)); else put(rows, keyOf(id, from, to), c, MAX_ROWS);
    await rest(Date.now() - t);
  }
  // Relê a lista: quem foi excluído durante o cálculo sai, e nome e e-mail vêm atualizados.
  const totals = { clients: 0, connected: 0, gross: 0, adCost: 0, profit: 0, roi: null, new_offers: 0 }, clients = [];
  let invested = 0, partial = late, oldest = Date.now();
  for (const u of listUsers()) {
    const c = got.get(u.id) || { at: oldest, link: OFFLINE, nums: UNKNOWN, invested: 0, error: LATER }, n = c.nums, l = c.link;
    totals.clients++;
    if (l.cakto || l.meta) totals.connected++;
    if (c.error) partial = true;
    else { totals.gross += n.gross; totals.adCost += n.adCost; totals.profit += n.profit; totals.new_offers += n.new_offers; invested += c.invested; }
    oldest = Math.min(oldest, c.at);
    clients.push({ rank: null, id: u.id, name: u.name, email: u.email, created_at: u.created_at, cakto: l.cakto, meta: l.meta, last_sync: l.last_sync,
      ...n, active_campaigns: l.active_campaigns, error: c.error });
  }
  if (invested) totals.roi = totals.profit / invested;
  clients.sort(order).forEach((c, i) => { if (ranked(c)) c.rank = i + 1; });
  return { from, to, updated_at: new Date(oldest).toISOString(), partial, totals, clients };
}

// Pedidos iguais dividem o mesmo cálculo; períodos diferentes esperam a vez.
const running = new Map();
const share = (key, fn) => {
  if (!running.has(key)) running.set(key, fn().finally(() => running.delete(key)));
  return running.get(key);
};
let tail = Promise.resolve(), queued = 0;
const inLine = fn => {
  if (queued >= MAX_QUEUE) throw new UserError('Há outros cálculos em andamento. Tente de novo em instantes.', 503);
  queued++;
  const p = tail.then(fn).finally(() => { queued--; });
  tail = p.catch(() => {});
  return p;
};

// ---------- uma conta ----------
// O mesmo que report() devolve para uma conta vazia (o teste confere).
const ZERO = { sold: 0, refunds: 0, refundCount: 0, dispute: 0, gross: 0, net: 0, sales: 0, items: 0, spend: 0, impressions: 0, clicks: 0, expenses: 0,
  platform: 0, revTax: 0, adTax: 0, refundCost: 0, adCost: 0, profit: 0, roi: null, roas: null, margin: null, cpa: null, ticket: null, breakeven: null };
async function detail(id, from, to) {
  const key = keyOf(id, from, to), isNew = d => within(d, from, to);
  let c = details.get(key);
  if (!c || Date.now() - c.at >= limits.ttl) {
    let main, before;
    try {
      const t = Date.now();
      main = read(id, () => {
        const link = connection(), r = report(from, to), { sold, spent } = history();
        return { link, total: r.total, days: r.days,
          offers: r.products.map(p => {
            const d = sold.get(p.name);
            return { name: p.name, first_sale: d?.first ?? null, last_sale: d?.last ?? null, gross: p.gross, net: p.net, items: p.items, is_new: isNew(d?.first) };
          }),
          campaigns: r.rows.map(x => {
            const first = spent.get(x.id) ?? null;
            return { name: x.name, status: x.status, effective_status: x.effective_status, first_spend: first, adCost: x.adCost, gross: x.gross,
              profit: x.profit, roi: x.roi, sales: x.sales, is_new: isNew(first) };
          }).sort(byRoi) };
      });
      await rest(Date.now() - t);
      before = read(id, () => previous(from, to));
    } catch (e) {
      userOf(id); // excluída no meio do cálculo: 404, e não erro
      console.error('[admin]', id, e.message);
      throw new UserError(FAILED, 502);
    }
    c = { at: Date.now(), previous: before || { profit: 0, roi: null, spend: 0, gross: 0 },
      ...(main || { link: OFFLINE, total: { ...ZERO }, days: eachDay(from, to).map(day => ({ day, ...ZERO })), offers: [], campaigns: [] }) };
    userOf(id); // não guarda nada de quem acabou de sair
    put(details, key, c, MAX_DETAILS);
  }
  const u = userOf(id);
  return { client: { id: u.id, name: u.name, email: u.email, created_at: u.created_at, ...c.link },
    total: c.total, previous: c.previous, days: c.days, offers: c.offers, campaigns: c.campaigns };
}

// ---------- rotas ----------
export const adminRoutes = {
  'GET /api/admin/overview': async (_, q) => {
    const [from, to] = range(q);
    return share(from + '|' + to, async () => inLine(() => overview(from, to)));
  },
  'GET /api/admin/client': async (_, q) => {
    const id = q.get('id');
    if (!/^[0-9a-f]{32}$/.test(id || '')) throw new UserError('Conta inválida.');
    const [from, to] = range(q);
    userOf(id);
    return share(keyOf(id, from, to), () => detail(id, from, to));
  },
};

// Chame na exclusão da conta, logo depois de deleteTenant(id).
export function forgetClient(id) {
  for (const m of [rows, details]) for (const k of m.keys()) if (k.startsWith(id + '|')) m.delete(k);
}
