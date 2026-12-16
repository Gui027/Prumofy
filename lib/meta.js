import { db, get, set, tx } from './db.js';
import { usdRate } from './dolar.js';
import { addDays, cents, HISTORY_DAYS, http, inTime, today, UserError } from './util.js';

const BASE = () => (process.env.META_BASE || 'https://graph.facebook.com') + '/' + (process.env.META_VERSION || 'v26.0');
const EDGE = { campaign: 'campaigns', adset: 'adsets', ad: 'ads' };

const oauthError = b => String(b?.error?.error_user_msg || b?.error?.message || b?.error_description || 'A Meta recusou a conexão.').slice(0, 300);
const graphDiagnostic = (endpoint, response, error = response.body?.error) => ({
  endpoint, httpStatus: response.status,
  code: Number.isInteger(error?.code) ? error.code : undefined,
  subcode: Number.isInteger(error?.error_subcode) ? error.error_subcode : undefined,
  traceId: /^[\w-]{1,100}$/.test(error?.fbtrace_id || '') ? error.fbtrace_id : undefined,
});
export async function exchangeCode(code, redirectUri) {
  const id = process.env.META_APP_ID, secret = process.env.META_APP_SECRET;
  if (!id || !secret) throw new UserError('A conexão automática com a Meta ainda não foi configurada.', 503);
  const token = async (params, stage) => {
    const r = await http(BASE() + '/oauth/access_token?' + new URLSearchParams(params), {}, 30000);
    if (!r.ok || r.body?.error || !r.body?.access_token) {
      const error = new UserError('Meta: ' + oauthError(r.body), 502);
      error.graphDiagnostic = { stage, ...graphDiagnostic('/oauth/access_token', r) };
      throw error;
    }
    return r.body;
  };
  const short = await token({ client_id: id, client_secret: secret, redirect_uri: redirectUri, code }, 'exchange_code');
  // O Login do Facebook para Empresas pode devolver diretamente um token de usuário do sistema.
  // Ele já foi criado para trabalho contínuo e não aceita a troca usada por tokens pessoais.
  const check = await http(BASE() + '/debug_token?' + new URLSearchParams({ input_token: short.access_token, access_token: id + '|' + secret }), {}, 30000);
  const debug = check.ok && check.body?.data?.is_valid ? check.body.data : null;
  const grantedAccountIds = [...new Set((debug?.granular_scopes || [])
    .filter(s => ['ads_read', 'ads_management'].includes(s.scope))
    .flatMap(s => Array.isArray(s.target_ids) ? s.target_ids : [])
    .map(String).map(x => x.replace(/^act_/, '')).filter(x => /^\d+$/.test(x)))].slice(0, 200);
  const systemUserId = debug?.type === 'SYSTEM_USER' && /^\d+$/.test(String(debug.user_id || '')) ? String(debug.user_id) : '';
  const tokenDiagnostic = {
    ...graphDiagnostic('/debug_token', check, check.body?.error ?? check.body?.data?.error),
    valid: Boolean(debug),
    type: ['USER', 'SYSTEM_USER'].includes(debug?.type) ? debug.type : 'unknown',
    scopes: Array.isArray(debug?.scopes)
      ? ['ads_read', 'ads_management', 'business_management'].filter(scope => debug.scopes.includes(scope))
      : null,
    grantedAccountCount: grantedAccountIds.length,
    hasSystemUserId: Boolean(systemUserId),
  };
  if (debug?.type === 'SYSTEM_USER') return { ...short, grantedAccountIds, systemUserId, tokenDiagnostic };
  // O token recebido pelo login é curto. A troca no servidor evita pedir que o cliente reconecte em poucas horas.
  return { ...await token({ grant_type: 'fb_exchange_token', client_id: id, client_secret: secret, fb_exchange_token: short.access_token }, 'extend_user_token'), grantedAccountIds, systemUserId, tokenDiagnostic };
}

async function call(path, params = {}, method = 'GET') {
  const token = get('meta_token');
  if (!token) throw new UserError('Cole o token da Meta em Conexões.');
  const q = new URLSearchParams(params);
  const r = await http(BASE() + path + (method === 'GET' && q.size ? '?' + q : ''),
    { method, headers: { Authorization: 'Bearer ' + token }, ...(method === 'POST' ? { body: q } : {}) });
  const e = r.body?.error;
  if (e || !r.ok) {
    let error;
    if (e?.code === 190) error = new UserError('O token da Meta expirou ou é inválido. Gere outro em Conexões.');
    else if (e?.code === 200 || e?.code === 10) error = new UserError('O token da Meta não tem permissão para isso. Ele precisa de ads_read e ads_management e de acesso à conta.');
    else if ([4, 17, 613, 80000, 80004].includes(e?.code)) error = new UserError('Limite de chamadas da Meta atingido. Nova tentativa no próximo ciclo.', 502);
    else error = new UserError('Meta: ' + String(e?.error_user_msg || e?.message || 'HTTP ' + r.status).slice(0, 300), 502);
    error.graphDiagnostic = graphDiagnostic(path.replace(/\d+/g, ':id'), r);
    throw error;
  }
  if (!r.body) throw new UserError('A Meta devolveu uma resposta que não é JSON.', 502);
  return r.body;
}
async function* pages(path, params) {
  let after;
  do {
    const b = await call(path, { limit: '200', ...params, ...(after ? { after } : {}) });
    yield b.data || [];
    after = b.paging?.next ? b.paging.cursors?.after : null;
  } while (after);
}

export async function listAccounts() {
  const out = [];
  const fields = 'id,name,currency,timezone_name,account_status';
  let granted = [];
  try { granted = JSON.parse(get('meta_account_grants') || '[]'); } catch { /* use the traditional listing */ }
  granted = Array.isArray(granted) ? [...new Set(granted.map(String).map(x => x.replace(/^act_/, '')).filter(x => /^\d+$/.test(x)))].slice(0, 200) : [];
  const systemUserId = /^\d+$/.test(get('meta_system_user_id')) ? get('meta_system_user_id') : '';
  // System-user tokens issued by Facebook Login for Business do not expose /me/adaccounts.
  // The login tells us the exact assets selected, so query those accounts directly.
  if (granted.length) {
    for (const id of granted) out.push(await call('/act_' + id, { fields }));
  } else if (systemUserId) {
    for await (const p of pages('/' + systemUserId + '/assigned_ad_accounts', { fields })) out.push(...p);
  } else {
    for await (const p of pages('/me/adaccounts', { fields })) out.push(...p);
  }
  return out.map(a => ({ id: a.id, name: a.name, currency: a.currency, timezone: a.timezone_name }));
}
export const accounts = () => JSON.parse(get('meta_accounts') || '[]');

const saveObj = db.prepare(`INSERT INTO objects VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
 name=excluded.name, parent=excluded.parent, account=excluded.account, status=excluded.status,
 effective_status=excluded.effective_status, daily_budget=excluded.daily_budget`);
const stubObj = db.prepare(`INSERT INTO objects VALUES(?,?,?,?,?,'UNKNOWN','UNKNOWN',NULL) ON CONFLICT(id) DO NOTHING`);
const saveSpend = db.prepare('INSERT OR REPLACE INTO spend VALUES(?,?,?,?,?,?,?)');

// Reais por unidade da moeda da conta, hoje.
function rateOf(acc) {
  if (acc.currency === 'BRL') return 1;
  const rate = acc.currency === 'USD' ? usdRate(today()) : 0;
  if (!(rate > 0)) throw new UserError(acc.currency === 'USD'
    ? `A conta ${acc.name} é em dólar. A cotação automática está indisponível agora: aguarde ou informe uma em Ajustes do cálculo.`
    : `A conta ${acc.name} usa ${acc.currency}, moeda que o sistema ainda não converte.`);
  return rate;
}
const PARENT = { adset: 'campaign_id', ad: 'adset_id' };
// Troca os gastos guardados de um período pelos da Meta. Em dólar, cada dia usa a própria cotação.
async function loadSpend(acc, level, a, b, rate, still) {
  const rows = [], parent = PARENT[level];
  const f = [`${level}_id`, `${level}_name`, parent, 'spend', 'impressions', 'inline_link_clicks'].filter(Boolean).join(',');
  for await (const p of pages(`/${acc.id}/insights`, { level, time_increment: '1', fields: f, time_range: JSON.stringify({ since: a, until: b }) }))
    { still(); rows.push(...p); }
  still();
  tx(() => {
    db.prepare('DELETE FROM spend WHERE account=? AND level=? AND day BETWEEN ? AND ?').run(acc.id, level, a, b);
    for (const r of rows) {
      const id = r[`${level}_id`];
      stubObj.run(id, level, parent ? r[parent] : null, acc.id, r[`${level}_name`] || id);
      saveSpend.run(r.date_start, level, id, acc.id, Math.round(cents(r.spend) * (acc.currency === 'USD' ? usdRate(r.date_start) || rate : 1)), Number(r.impressions || 0), Number(r.inline_link_clicks || 0));
    }
  });
}

export async function sync(days, until = Infinity) {
  const list = accounts();
  if (!list.length) throw new UserError('Escolha ao menos uma conta de anúncios em Conexões.');
  // Conferido depois de cada espera: quem trocou as contas no meio da busca não pode receber de volta os dados da antiga.
  const still = acc => {
    inTime(until);
    if (!accounts().some(a => a.id === acc.id)) throw new UserError('As contas de anúncios mudaram durante a busca. Nova tentativa no próximo ciclo.', 409);
  };
  for (const acc of list) {
    const rate = rateOf(acc);
    for (const level of ['campaign', 'adset', 'ad']) {
      const parent = PARENT[level];
      const fields = ['id', 'name', 'status', 'effective_status', parent, level !== 'ad' && 'daily_budget'].filter(Boolean).join(',');
      for await (const p of pages(`/${acc.id}/${EDGE[level]}`, { fields })) {
        still(acc);
        tx(() => p.forEach(o => saveObj.run(o.id, level, parent ? o[parent] : null, acc.id, o.name, o.status, o.effective_status,
          o.daily_budget ? Math.round(Number(o.daily_budget) * rate) : null)));
      }
      const end = today();
      for (let a = addDays(end, -days); a <= end; a = addDays(a, 7)) {
        const b = addDays(a, 6) < end ? addDays(a, 6) : end;
        await loadSpend(acc, level, a, b, rate, () => still(acc));
      }
    }
  }
  set('meta_last_sync', new Date().toISOString());
}

// Importa os gastos antigos em semanas, da mais nova para a mais velha. Guarda onde parou e continua no próximo ciclo,
// para não esgotar o limite de chamadas da Meta, que a pausa automática também usa.
const MAX_SPEND = 300000;
export async function history(until, still) {
  const first = addDays(today(), -HISTORY_DAYS);
  // A conferência diária completa já cobre os 28 dias mais recentes.
  let b = get('meta_history') || addDays(today(), -27);
  while (b >= first) {
    // Só entre semanas: cada ciclo conclui ao menos uma, mesmo com muitas contas de anúncios.
    if (Date.now() > until) return;
    const a = addDays(b, -6);
    for (const acc of accounts()) for (const level of ['campaign', 'adset', 'ad']) {
      if (!still()) return;
      await loadSpend(acc, level, a, b, rateOf(acc), () => { if (!still()) throw new UserError('As contas de anúncios mudaram durante a busca.', 409); });
    }
    if (db.prepare('SELECT COUNT(*) n FROM spend').get().n > MAX_SPEND) break; // espaço reservado para os gastos novos
    set('meta_history', b = addDays(a, -1));
  }
  set('meta_history', 'ok');
}

export async function setStatus(id, status, { origin = 'manual', rule = null, reason = '' } = {}) {
  const o = db.prepare('SELECT * FROM objects WHERE id=?').get(id);
  if (!o) throw new UserError('Campanha não encontrada.', 404);
  if (!['ACTIVE', 'PAUSED'].includes(status) || !/^\w+$/.test(id)) throw new UserError('Status inválido.');
  let error = null, eff = status;
  try {
    if (!process.env.DEMO) {
      await call('/' + id, { status }, 'POST');
      // Relê na Meta: só mostramos "pausada" quando a própria Meta confirma.
      const now = await call('/' + id, { fields: 'status,effective_status' });
      if (now.status !== status) throw new UserError('A Meta não confirmou a mudança de status.', 502);
      eff = now.effective_status;
    }
    db.prepare('UPDATE objects SET status=?, effective_status=? WHERE id=?').run(status, eff, id);
  } catch (e) { error = e; }
  db.prepare('INSERT INTO actions VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?)').run(new Date().toISOString(), today(), origin, rule, id, o.name, o.level,
    status === 'PAUSED' ? 'pause' : 'activate', reason, error ? 0 : 1, error?.message || null);
  if (error) throw error;
  return { id, status, effective_status: eff };
}
