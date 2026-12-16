import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UserError } from './util.js';

export const DATA_DIR = process.env.DATA_DIR || './data';
mkdirSync(DATA_DIR, { recursive: true });
const keyFile = join(DATA_DIR, 'secret.key');
if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 });
export const KEY = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex');

const SCHEMA = `
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
-- Nenhum dado do comprador (nome, e-mail, CPF, telefone) é guardado.
CREATE TABLE IF NOT EXISTS orders(
  id TEXT PRIMARY KEY, ref_id TEXT, parent_ref TEXT, status TEXT, offer_type TEXT,
  product_id TEXT, product_name TEXT, currency TEXT, method TEXT,
  amount INTEGER, net INTEGER, net_exact INTEGER,
  created_at TEXT, created_day TEXT, paid_at TEXT, paid_day TEXT,
  utm_source TEXT, utm_campaign TEXT, utm_medium TEXT, utm_content TEXT, utm_term TEXT, sck TEXT,
  updated_at TEXT);
CREATE INDEX IF NOT EXISTS o_paid ON orders(paid_day);
CREATE INDEX IF NOT EXISTS o_created ON orders(created_day);
CREATE INDEX IF NOT EXISTS o_ref ON orders(ref_id);
CREATE TABLE IF NOT EXISTS objects(
  id TEXT PRIMARY KEY, level TEXT, parent TEXT, account TEXT, name TEXT,
  status TEXT, effective_status TEXT, daily_budget INTEGER);
CREATE TABLE IF NOT EXISTS spend(
  day TEXT, level TEXT, id TEXT, account TEXT, spend INTEGER, impressions INTEGER, clicks INTEGER,
  PRIMARY KEY(day, level, id));
CREATE TABLE IF NOT EXISTS expenses(
  id INTEGER PRIMARY KEY, name TEXT, amount INTEGER, kind TEXT, start_day TEXT, end_day TEXT);
CREATE TABLE IF NOT EXISTS rules(
  id INTEGER PRIMARY KEY, name TEXT, level TEXT, metric TEXT, threshold REAL,
  min_spend INTEGER, days INTEGER, mode TEXT, enabled INTEGER);
CREATE TABLE IF NOT EXISTS actions(
  id INTEGER PRIMARY KEY, at TEXT, day TEXT, origin TEXT, rule_id INTEGER, object_id TEXT,
  object_name TEXT, level TEXT, action TEXT, reason TEXT, ok INTEGER, error TEXT);
`;

// Um banco por conta, em contas/<id>.db. A conta corrente acompanha a cadeia assíncrona de withTenant.
const als = new AsyncLocalStorage();
const DIR = join(DATA_DIR, 'contas'), OLD = join(DATA_DIR, 'prumo.db');
const SINGLE = !!process.env.LOCAL || !!process.env.DEMO || process.env.DEFAULT_TENANT === '1';
const MAX_OPEN = 50, MAX_STMTS = 300, MAX_PAGES = 51200; // 51200 páginas de 4 KB: 200 MB por conta
const open = new Map(); // id -> banco aberto, do menos para o mais usado
const gone = new Set(); // contas excluídas: uma tarefa atrasada não pode recriar o arquivo
let legacy = null;

const fileOf = id => {
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw new Error('Identificador de conta inválido.');
  return join(DIR, id + '.db');
};
const alive = id => { const f = fileOf(id); if (gone.has(id)) throw new UserError('Conta excluída.', 401); return f; };
function connect(file, pages) {
  const raw = new DatabaseSync(file);
  // Teto, cache e tamanho do WAL valem por conexão, então entram a cada abertura.
  try {
    raw.exec('PRAGMA busy_timeout=2000; PRAGMA cache_size=-512; PRAGMA journal_size_limit=16777216;' + (pages ? `PRAGMA max_page_count=${pages};` : ''));
    raw.exec(SCHEMA);
  } catch (e) { raw.close(); throw e; }
  return { raw, stmts: new Map(), tx: false };
}
// isTransaction só existe a partir do Node 22.16; tx() marca por conta própria.
const busy = h => h.tx || h.raw.isTransaction === true;
const shut = h => { if (busy(h)) throw new Error('Banco da conta com transação aberta.'); h.stmts.clear(); h.raw.close(); };

function current() {
  const id = als.getStore();
  if (id === undefined) {
    if (!SINGLE) throw new Error('Acesso ao banco sem conta corrente.');
    return legacy ??= connect(process.env.DEMO ? ':memory:' : OLD);
  }
  const file = alive(id);
  let h = open.get(id);
  if (h) open.delete(id);
  else {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    h = connect(file, MAX_PAGES);
    // Descarta os menos usados. Quem está em transação fica, mesmo passando do limite por um momento.
    for (const [k, x] of open) { if (open.size < MAX_OPEN) break; if (!busy(x)) { open.delete(k); shut(x); } }
  }
  open.set(id, h);
  return h;
}

export const tenantId = () => als.getStore() ?? null;
export const withTenant = (id, fn) => { alive(id); return als.run(id, fn); };
// Só olha se o arquivo existe: perguntar não cria o banco.
export const hasTenant = id => !gone.has(id) && existsSync(fileOf(id));
export function closeTenant(id) {
  fileOf(id);
  const h = open.get(id);
  if (!h) return false;
  shut(h); open.delete(id);
  return true;
}
export function deleteTenant(id) {
  const f = fileOf(id);
  closeTenant(id); gone.add(id);
  // "recursive" liga as novas tentativas quando o Windows ainda segura o arquivo.
  for (const x of ['', '-wal', '-shm', '-journal']) rmSync(f + x, { force: true, recursive: true, maxRetries: 5, retryDelay: 50 });
}
// Entrega o banco antigo a uma conta. Chame antes do primeiro acesso a ela. Devolve true se transferiu.
export function adoptLegacy(id) {
  const f = alive(id);
  if (!existsSync(OLD) || existsSync(f)) return false;
  if (existsSync(f + '-wal')) throw new Error('Há um arquivo -wal sem banco para esta conta. Confira a pasta de dados.');
  if (legacy && !process.env.DEMO) { shut(legacy); legacy = null; }
  // Sair do modo WAL grava tudo no arquivo principal e falha se outro processo estiver usando o banco.
  const raw = new DatabaseSync(OLD);
  try {
    raw.exec('PRAGMA busy_timeout=2000');
    const c = raw.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (c.busy || raw.prepare('PRAGMA journal_mode=DELETE').get().journal_mode !== 'delete') throw new Error('O banco antigo está em uso por outro processo.');
  } finally { raw.close(); }
  if (existsSync(OLD + '-wal')) throw new Error('O banco antigo ainda tem dados pendentes no WAL.');
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  renameSync(OLD, f);
  return true;
}

// Instrução preguiçosa: é preparada (e guardada) no banco da conta corrente a cada execução.
const stmt = sql => {
  const { stmts, raw } = current();
  let s = stmts.get(sql);
  if (!s) { if (stmts.size >= MAX_STMTS) stmts.clear(); stmts.set(sql, s = raw.prepare(sql)); }
  return s;
};
export const db = {
  exec: sql => current().raw.exec(sql),
  prepare: sql => ({
    get: (...a) => stmt(sql).get(...a),
    all: (...a) => stmt(sql).all(...a),
    run: (...a) => stmt(sql).run(...a),
    // Lê tudo de uma vez: um cursor aberto ficaria inválido se o banco fosse descartado.
    iterate: (...a) => stmt(sql).all(...a)[Symbol.iterator](),
  }),
};

const SECRET = new Set(['meta_token', 'cakto_client_secret', 'cakto_webhook_secret', 'kiwify_client_secret', 'kiwify_webhook_token',
  'hotmart_client_secret', 'hotmart_basic', 'hotmart_hottok']);
const enc = s => {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', KEY, iv);
  const b = Buffer.concat([c.update(s, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), b]).toString('base64');
};
const dec = s => {
  const b = Buffer.from(s, 'base64'), d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
};
export const DEFAULTS = {
  ad_tax_pct: '', revenue_tax_pct: '0', revenue_tax_base: 'gross',
  refund_cost: '0', usd_brl: '', cakto_email: '', cakto_client_id: '', meta_accounts: '[]',
};
export const get = k => {
  const r = db.prepare('SELECT v FROM settings WHERE k=?').get(k);
  if (!r || r.v === null) return DEFAULTS[k] ?? '';
  if (!SECRET.has(k) || !r.v) return r.v;
  try { return dec(r.v); }
  catch { throw new UserError('Não foi possível abrir a chave guardada. Cole a chave de novo em Conexões.'); }
};
// Existe valor? Não abre o segredo, então funciona mesmo com ele corrompido.
export const has = k => !!(db.prepare('SELECT v FROM settings WHERE k=?').get(k)?.v || DEFAULTS[k]);
export const set = (k, v) => db.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v')
  .run(k, SECRET.has(k) && v ? enc(String(v)) : String(v ?? ''));
export const tx = fn => {
  const h = current();
  h.raw.exec('BEGIN'); h.tx = true;
  try {
    const r = fn();
    if (typeof r?.then === 'function') { r.then(null, () => {}); throw new Error('tx não aceita função assíncrona.'); }
    h.raw.exec('COMMIT');
    return r;
  } catch (e) {
    // O SQLite pode já ter desfeito sozinho (disco cheio, por exemplo); o erro original é o que importa.
    try { h.raw.exec('ROLLBACK'); } catch {}
    throw e;
  } finally { h.tx = false; }
};
