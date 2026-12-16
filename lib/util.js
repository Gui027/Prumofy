// Dinheiro é sempre guardado em centavos inteiros, para não acumular erro de ponto flutuante.
export const cents = v => {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(v);
  // Acima de R$ 1 bilhão só pode ser dado corrompido, e o inteiro deixaria de caber com exatidão.
  return Math.abs(n) <= 1e9 ? Math.round(n * 100) : 0;
};
export const TZ = process.env.TIMEZONE || 'America/Sao_Paulo';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayOf = d => {
  if (!d) return null;
  const t = new Date(d);
  return Number.isNaN(t.getTime()) ? null : fmt.format(t);
};
export const today = () => fmt.format(new Date());
export const addDays = (day, n) => {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const eachDay = (from, to) => {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
// 2026-02-31 passa no Date.parse, mas volta como março.
export const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && addDays(s, 0) === s;
export class UserError extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// Até onde vai o histórico importado na conexão.
export const HISTORY_DAYS = 730;
// Prazo total de uma busca, conferido entre as páginas.
export const inTime = until => { if (Date.now() > until) throw new UserError('A busca demorou demais e foi interrompida. Nova tentativa no próximo ciclo.', 502); };

export async function http(url, opts = {}, ms = 60000) {
  let r, text;
  const go = async () => { r = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) }); text = await r.text(); };
  try {
    // Conexão reaproveitada que o outro lado acabou de fechar: repete uma vez, e só leitura. Uma pausa nunca é reenviada.
    await go().catch(e => { if ((opts.method || 'GET') === 'GET' && ['ECONNRESET', 'UND_ERR_SOCKET'].includes(e.cause?.code)) return go(); throw e; });
  } catch (e) { throw new UserError('Sem resposta de ' + new URL(url).host + ' (' + (e.cause?.code || e.name) + ')', 502); }
  let body; try { body = JSON.parse(text); } catch { body = null; }
  return { ok: r.ok, status: r.status, body, text, headers: r.headers };
}
