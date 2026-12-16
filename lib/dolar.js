// Cotação do dólar dia a dia, do Banco Central (PTAX de venda, série 1 do SGS). É a mesma para todas as contas.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, get } from './db.js';
import { addDays, http, isDay, today } from './util.js';

const BASE = () => process.env.DOLAR_BASE || 'https://api.bcb.gov.br';
const FILE = join(DATA_DIR, 'dolar.json'), YEARS = 5, GOOD = 3 * 36e5, RETRY = 10 * 6e4, MAX_GAP = 15;
let rates = new Map(), next = 0, going = null;
// A última lista fica no disco, para o servidor reiniciar com cotação mesmo se o Banco Central estiver fora do ar.
try { rates = new Map(JSON.parse(readFileSync(FILE, 'utf8'))); } catch {}

const br = d => d.split('-').reverse().join('/');
async function load() {
  const end = today(), q = new URLSearchParams({ formato: 'json', dataInicial: br(addDays(end, -365 * YEARS)), dataFinal: br(end) });
  const r = await http(BASE() + '/dados/serie/bcdata.sgs.1/dados?' + q, {}, 15000);
  const list = (Array.isArray(r.body) ? r.body : []).map(x => [String(x?.data).split('/').reverse().join('-'), Number(x?.valor)])
    .filter(([d, v]) => isDay(d) && v > 0.5 && v < 100);
  if (!r.ok || !list.length) throw new Error('HTTP ' + r.status);
  rates = new Map(list);
  try { writeFileSync(FILE + '.tmp', JSON.stringify(list)); renameSync(FILE + '.tmp', FILE); } catch (e) { console.error('[dólar] não gravou a cópia:', e.message); }
}
// Nunca lança erro: sem resposta, vale a última lista, e tenta de novo em 10 minutos.
export function refresh() {
  if (Date.now() < next) return going ?? Promise.resolve();
  next = Date.now() + GOOD;
  return going = load().catch(e => { next = Date.now() + RETRY; console.error('[dólar]', e.message); }).finally(() => { going = null; });
}

// Reais por dólar no dia. Fim de semana e feriado usam o último dia útil. Cotação digitada em Ajustes vale para todos os dias.
// 0 quando não há cotação: quem chama deixa o valor fora da conta e avisa.
export function usdRate(day) {
  const fixed = Number(get('usd_brl'));
  if (fixed > 0) return fixed;
  if (!day || !rates.size) return 0;
  for (let i = 0, d = day; i <= MAX_GAP; i++, d = addDays(d, -1)) if (rates.has(d)) return rates.get(d);
  return 0;
}
