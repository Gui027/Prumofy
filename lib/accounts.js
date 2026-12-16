import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './db.js';
import { UserError } from './util.js';

// Versão dos termos aceita no cadastro. Mude junto com public/termos.html e public/privacidade.html.
export const TERMS_VERSION = '2026-12-15';

// Cadastro, senhas e sessões. Os dados de cada conta ficam em outro banco (lib/db.js).
const file = process.env.DEMO ? ':memory:' : join(DATA_DIR, 'contas.db');
const db = new DatabaseSync(file);
if (file !== ':memory:') try { chmodSync(file, 0o600); } catch { /* sistema sem permissões POSIX */ }
db.exec(`
PRAGMA busy_timeout=5000;
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pass TEXT NOT NULL,
  hook TEXT NOT NULL UNIQUE, owner INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0, terms_at TEXT, terms_version TEXT);
-- De sessões e redefinições só guardamos o SHA-256 do token.
CREATE TABLE IF NOT EXISTS sessions(
  hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS s_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS s_expires ON sessions(expires);
-- Uma linha por conta: pedir de novo substitui (e invalida) o pedido anterior.
CREATE TABLE IF NOT EXISTS resets(
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL);
`);

// Colunas que um banco de uma versão anterior ainda não tem.
for (const [name, type] of [['is_admin', 'INTEGER NOT NULL DEFAULT 0'], ['terms_at', 'TEXT'], ['terms_version', 'TEXT']])
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === name)) {
    try { db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; }
  }

// A sessão do admin alcança os dados de todas as contas, por isso dura menos. Em ms; o cookie usa o mesmo valor.
export const sessionMs = admin => admin ? 864e5 : 14 * 864e5;
const RESET_MS = 30 * 60e3, MAX_SESSIONS = 20;
const COLS = 'u.id, u.name, u.email, u.hook, u.created_at, u.is_admin';
const q = {
  byId: db.prepare('SELECT * FROM users WHERE id=?'),
  byEmail: db.prepare('SELECT * FROM users WHERE email=?'),
  byHook: db.prepare(`SELECT ${COLS} FROM users u WHERE hook=?`),
  bySession: db.prepare(`SELECT ${COLS} FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires>?`),
  list: db.prepare(`SELECT ${COLS} FROM users u ORDER BY created_at, id`),
  count: db.prepare('SELECT count(*) n FROM users'),
  insert: db.prepare('INSERT INTO users(id,name,email,pass,hook,owner,is_admin,created_at,terms_at,terms_version) VALUES(?,?,?,?,?,?,?,?,?,?)'),
  rename: db.prepare('UPDATE users SET name=? WHERE id=?'),
  promote: db.prepare('UPDATE users SET owner=1, is_admin=1 WHERE id=?'),
  setPass: db.prepare('UPDATE users SET pass=? WHERE id=?'),
  swapPass: db.prepare('UPDATE users SET pass=? WHERE id=? AND pass=?'),
  delUser: db.prepare('DELETE FROM users WHERE id=? AND pass=?'),
  addSession: db.prepare('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)'),
  delSession: db.prepare('DELETE FROM sessions WHERE hash=?'),
  delSessions: db.prepare('DELETE FROM sessions WHERE user_id=? AND hash<>?'),
  trimSessions: db.prepare('DELETE FROM sessions WHERE user_id=? AND hash NOT IN (SELECT hash FROM sessions WHERE user_id=? ORDER BY expires DESC, rowid DESC LIMIT ?)'),
  oldSessions: db.prepare('DELETE FROM sessions WHERE expires<=?'),
  putReset: db.prepare('INSERT OR REPLACE INTO resets(user_id,hash,expires) VALUES(?,?,?)'),
  hasReset: db.prepare('SELECT 1 FROM resets WHERE hash=? AND expires>?'),
  useReset: db.prepare('DELETE FROM resets WHERE hash=? AND expires>? RETURNING user_id'),
  delReset: db.prepare('DELETE FROM resets WHERE user_id=?'),
  oldResets: db.prepare('DELETE FROM resets WHERE expires<=?'),
};
// IMMEDIATE: reserva a escrita já na abertura, então conferir e gravar valem como um passo só.
const tx = fn => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
};
const purge = () => { const now = Date.now(); q.oldSessions.run(now); q.oldResets.run(now); };
purge();

const pub = r => r ? { id: r.id, name: r.name, email: r.email, hook: r.hook, created_at: r.created_at, admin: r.is_admin === 1 } : null;
const str = v => typeof v === 'string' ? v : '';
const sha = t => createHash('sha256').update(str(t)).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

// ---------- validação ----------
const normEmail = v => str(v).trim().toLowerCase();
const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const checkEmail = v => {
  const e = normEmail(v);
  if (e.length > 254 || !EMAIL.test(e)) throw new UserError('Informe um e-mail válido.');
  return e;
};
const checkName = v => {
  const n = str(v).trim();
  if (!n || [...n].length > 80 || /[\x00-\x1f\x7f]/.test(n)) throw new UserError('Informe um nome de 1 a 80 caracteres.');
  return n;
};
// O dono pode entrar com um nome de usuário. O cadastro público exige e-mail, então ninguém registra um nome desses.
const checkLogin = v => {
  const l = normEmail(v);
  if (/^[a-z0-9._-]{3,40}$/.test(l)) return l;
  if (l.length > 254 || !EMAIL.test(l)) throw new UserError('OWNER_LOGIN precisa ser um nome de usuário (3 a 40 letras sem acento, números, ponto, hífen ou _) ou um e-mail.');
  return l;
};
const checkPassword = (v, min = 10) => {
  const n = [...str(v)].length;
  if (n < min || n > 200) throw new UserError(`A senha precisa ter de ${min} a 200 caracteres.`);
  return v;
};

// ---------- scrypt ----------
// Cada cálculo usa 32 MB: poucos por vez, e fila curta para uma enxurrada não derrubar o servidor.
const MAX_RUNNING = 2, MAX_WAITING = 50;
let running = 0;
const waiting = [];
const next = () => {
  while (running < MAX_RUNNING && waiting.length) { running++; waiting.shift()(); }
};
const derive = (password, salt) => new Promise((ok, fail) => {
  if (waiting.length >= MAX_WAITING) return fail(new UserError('Muitos acessos ao mesmo tempo. Tente de novo em instantes.', 503));
  waiting.push(() => {
    const done = (e, key) => { running--; next(); e ? fail(e) : ok(key); };
    // NFC: a mesma senha com acento vale em qualquer teclado ou sistema.
    try { scrypt(password.normalize('NFC'), salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, done); }
    catch (e) { done(e); }
  });
  next();
});
const hashPassword = async password => {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + (await derive(password, salt)).toString('hex');
};
// Sem conta, o cálculo é feito do mesmo jeito contra um hash falso: o tempo não revela quem tem cadastro.
const FAKE = randomBytes(16).toString('hex') + ':' + randomBytes(32).toString('hex');
const matches = async (password, stored) => {
  const [salt, hash] = (stored || FAKE).split(':');
  const p = str(password), fits = p.length <= 400;
  const same = timingSafeEqual(await derive(fits ? p : '', Buffer.from(salt, 'hex')), Buffer.from(hash, 'hex'));
  return same && fits && !!stored;
};

// ---------- contas ----------
const OWNER_MIN = 8; // só para a senha do dono, que vem do .env
const maxAccounts = () => {
  const v = process.env.MAX_ACCOUNTS, n = Number(v);
  return v?.trim() && Number.isInteger(n) && n >= 0 ? n : 200;
};
const checkFree = email => {
  if (q.byEmail.get(email)) throw new UserError('Já existe uma conta com este e-mail.', 409);
};
const checkRoom = () => {
  if (q.count.get().n >= maxAccounts()) throw new UserError('O cadastro está fechado no momento.', 403);
};
// Só o formato, sem gastar scrypt nem consultar o banco: erro de digitação não conta como tentativa de cadastro.
export const checkSignup = d => { checkName(d?.name); checkEmail(d?.email); checkPassword(d?.password); };
export const hasRoom = () => q.count.get().n < maxAccounts();
export const usage = () => ({ accounts: q.count.get().n, max: maxAccounts() });
const create = async ({ name, email, password, accept }, owner) => {
  name = checkName(name); email = owner ? checkLogin(email) : checkEmail(email); checkPassword(password, owner ? OWNER_MIN : 10);
  // Confere antes, para não gastar scrypt à toa, e de novo ao gravar, porque outro cadastro pode ter chegado.
  const check = () => { checkFree(email); if (!owner) checkRoom(); };
  check();
  const pass = await hashPassword(password);
  return tx(() => {
    check();
    const id = randomBytes(16).toString('hex'), now = new Date().toISOString(), ok = accept === true;
    q.insert.run(id, name, email, pass, randomBytes(16).toString('hex'), owner ? 1 : 0, owner ? 1 : 0, now, ok ? now : null, ok ? TERMS_VERSION : null);
    return pub(q.byId.get(id));
  });
};
export const createUser = async data => create(data || {}, false);

export async function verifyLogin(email, password) {
  const u = q.byEmail.get(normEmail(email));
  if (!await matches(password, u?.pass)) return null;
  // Se a senha mudou ou a conta foi apagada durante o cálculo, o acesso não vale mais.
  const now = q.byId.get(u.id);
  return now?.pass === u.pass ? pub(now) : null;
}

export function rename(userId, name) {
  name = checkName(name);
  if (!q.rename.run(name, str(userId)).changes) throw new UserError('Conta não encontrada.', 401);
  return pub(q.byId.get(userId));
}

const confirm = async (userId, password) => {
  const u = q.byId.get(str(userId));
  if (!u) throw new UserError('Conta não encontrada.', 401);
  // 400, e não 401: a pessoa continua logada, só errou a senha, e a tela trata 401 como sessão encerrada.
  if (!await matches(password, u.pass)) throw new UserError('Senha atual incorreta.');
  return u;
};
const CHANGED = 'A senha desta conta acabou de mudar. Tente de novo.';

// Não mexe nas sessões: quem chama decide qual manter, com endSessions(userId, token).
export async function changePassword(userId, current, password) {
  checkPassword(password);
  const u = await confirm(userId, current), pass = await hashPassword(password);
  return tx(() => {
    if (!q.swapPass.run(pass, u.id, u.pass).changes) throw new UserError(CHANGED, 409);
    q.delReset.run(u.id);
    return pub(q.byId.get(u.id));
  });
}

// Sessões e pedidos de redefinição saem junto (CASCADE). O banco da conta é apagado por quem chama: deleteTenant(id).
export async function deleteUser(userId, password) {
  const u = await confirm(userId, password);
  if (!q.delUser.run(u.id, u.pass).changes) throw new UserError(CHANGED, 409);
  return pub(u);
}

export const isAdminLogin = login => q.byEmail.get(normEmail(login))?.is_admin === 1;
export const userByHook = hook => /^[0-9a-f]{32}$/.test(str(hook)) ? pub(q.byHook.get(hook)) : null;
export const listUsers = () => q.list.all().map(pub);

// Conta do dono, criada na partida. Se já existe, fica como está: a senha trocada no painel continua valendo.
// reset: recupera o acesso, trocando a senha pela informada e encerrando as sessões.
export async function ensureOwner(login, password, { reset = false } = {}) {
  login = checkLogin(login);
  if (!q.byEmail.get(login)) {
    try { return await create({ name: 'Administrador', email: login, password }, true); }
    catch (e) { if (e.status !== 409) throw e; } // outro processo criou primeiro
  }
  const u = q.byEmail.get(login);
  if (u.owner) {
    if (reset) {
      checkPassword(password, OWNER_MIN);
      const pass = await hashPassword(password);
      tx(() => { q.setPass.run(pass, u.id); q.delSessions.run(u.id, ''); q.delReset.run(u.id); });
    }
    if (!u.is_admin) q.promote.run(u.id); // dono reconhecido antes de existir o papel de admin
    return pub(q.byId.get(u.id));
  }
  // O e-mail não é verificado no cadastro: sem a senha certa, um estranho herdaria o banco do dono.
  if (!await matches(password, u.pass))
    throw new UserError('OWNER_LOGIN já tem uma conta criada pelo site, e ADMIN_PASSWORD não é a senha dela.', 409);
  q.promote.run(u.id); q.delSessions.run(u.id, ''); // sessões de antes durariam 14 dias com acesso de admin
  return pub(q.byId.get(u.id));
}

// ---------- sessões ----------
export function createSession(userId) {
  const token = newToken();
  tx(() => {
    purge();
    const u = q.byId.get(str(userId));
    if (!u) throw new UserError('Conta não encontrada.', 401);
    q.addSession.run(sha(token), userId, Date.now() + sessionMs(u.is_admin === 1));
    q.trimSessions.run(userId, userId, MAX_SESSIONS);
  });
  return token;
}
export const userBySession = token => pub(q.bySession.get(sha(token), Date.now()));
export const endSession = token => { q.delSession.run(sha(token)); };
export const endSessions = (userId, exceptToken) => { q.delSessions.run(str(userId), exceptToken ? sha(exceptToken) : ''); };

// ---------- redefinição de senha ----------
export function createReset(email) {
  return tx(() => {
    purge();
    const user = pub(q.byEmail.get(normEmail(email)));
    if (!user) return null;
    const token = newToken();
    q.putReset.run(user.id, sha(token), Date.now() + RESET_MS);
    return { token, user };
  });
}
export async function consumeReset(token, password) {
  const hash = sha(token), bad = () => new UserError('Este link expirou ou já foi usado. Peça um novo.');
  checkPassword(password);
  if (!q.hasReset.get(hash, Date.now())) throw bad();
  const pass = await hashPassword(password);
  // O link só é gasto aqui, junto com a troca: dois usos ao mesmo tempo, só um passa.
  return tx(() => {
    const r = q.useReset.get(hash, Date.now());
    if (!r) throw bad();
    q.setPass.run(pass, r.user_id);
    q.delSessions.run(r.user_id, '');
    return pub(q.byId.get(r.user_id));
  });
}
