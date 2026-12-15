import { db, get } from './db.js';
import { report } from './metrics.js';
import { setStatus } from './meta.js';
import { addDays, today } from './util.js';

const MAX_PER_DAY = Number(process.env.MAX_AUTO_PAUSES || 5);
const fresh = k => { const t = Date.parse(get(k)); return t && Date.now() - t < 45 * 60000; };
const brl = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Pausa automática só com dados confiáveis. Se a Cakto cair, toda campanha pareceria no
// prejuízo, então nesse caso as regras apenas avisam.
export function blocker(r) {
  if (process.env.DEMO) return null;
  if (!fresh('cakto_last_sync')) return 'vendas da Cakto desatualizadas';
  if (!fresh('meta_last_sync')) return 'gastos da Meta desatualizados';
  if (r.quality.items >= 5 && r.quality.unattributed / r.quality.items > 0.2) return 'mais de 20% das vendas estão sem campanha identificada';
  if (get('orders_full')) return 'a conta atingiu o limite de pedidos guardados';
  if (r.quality.foreign) return 'há vendas em outra moeda fora do cálculo';
  return null;
}
export const matches = (rule, row) => row.id !== 'none' && row.spend >= rule.min_spend &&
  (rule.metric === 'profit' ? row.profit < rule.threshold * 100
    : rule.metric === 'roi' ? row.roi !== null && row.roi * 100 < rule.threshold
      : row.sales < rule.threshold);

// Lido na hora: outra regra, ou você, pode ter pausado enquanto esta esperava a Meta.
const statusOf = db.prepare('SELECT effective_status FROM objects WHERE id=?');

export async function run() {
  const out = [], reports = new Map();
  for (const rule of db.prepare('SELECT * FROM rules WHERE enabled=1').all()) {
    // Regras com o mesmo período e nível usam o mesmo cálculo. Entre um cálculo e outro, as demais contas são atendidas.
    const day = today(), key = day + rule.days + rule.level;
    if (!reports.has(key)) { await new Promise(ok => setImmediate(ok)); reports.set(key, report(addDays(day, 1 - rule.days), day, rule.level)); }
    const r = reports.get(key);
    const stop = blocker(r);
    for (const row of r.rows) {
      if (!matches(rule, row) || statusOf.get(row.id)?.effective_status !== 'ACTIVE') continue;
      // Você reativou hoje? A regra respeita sua decisão até amanhã.
      if (db.prepare("SELECT 1 FROM actions WHERE object_id=? AND day=? AND action='activate' AND origin='manual' AND ok=1").get(row.id, today())) continue;
      const reason = `${rule.name}: lucro ${brl(row.profit)}, gasto ${brl(row.spend)}, ${row.sales} venda(s) em ${rule.days} dia(s)`;
      const used = db.prepare("SELECT COUNT(*) n FROM actions WHERE day=? AND origin='rule' AND action='pause' AND ok=1").get(today()).n;
      const hold = stop || (used >= MAX_PER_DAY ? `limite de ${MAX_PER_DAY} pausas automáticas por dia` : null);
      if (rule.mode === 'pause' && !hold) {
        try { await setStatus(row.id, 'PAUSED', { origin: 'rule', rule: rule.id, reason }); out.push(['pause', row.id]); }
        catch (e) { out.push(['error', row.id, e.message]); }
        continue;
      }
      if (db.prepare("SELECT 1 FROM actions WHERE object_id=? AND rule_id=? AND day=? AND action='alert'").get(row.id, rule.id, today())) continue;
      db.prepare('INSERT INTO actions VALUES(NULL,?,?,?,?,?,?,?,?,?,1,NULL)').run(new Date().toISOString(), today(), 'rule', rule.id, row.id, row.name, row.level || rule.level,
        'alert', reason + (rule.mode === 'pause' && hold ? `. Não pausou: ${hold}.` : ''));
      out.push(['alert', row.id]);
    }
  }
  return out;
}
