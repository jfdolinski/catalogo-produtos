// Usuários, sessões e permissões do painel.
// O token de administração (config.json) continua valendo como acesso total: serve para o primeiro acesso,
// para criar os usuários e para os scripts de implantação/verificação.
import crypto from 'node:crypto';
import { db, ADMIN_TOKEN } from './db.js';
import { priceLocal, COMPANY_CITY_COLS } from './menor-preco.js';

// Módulos do painel que podem ser liberados por usuário
export const MODULES = {
  dashboard: 'Dashboard',
  produtos: 'Produtos (cadastro, mesclagem, edição em massa)',
  atualizacao: 'Atualização (fila, planilha, busca automática)',
  parametros: 'Parâmetros',
  empresas: 'Empresas',
  dcb: 'DCB (lista de princípios ativos)',
  ncm: 'NCM e regras tributárias',
  cobranca: 'Cobrança (planos e faturas)',
  usuarios: 'Usuários e permissões',
};

// Usuário de empresa (users.company_id preenchido) só pode ter estes módulos; "administrador" da empresa = todos eles.
// Parâmetros, NCM, DCB, cobrança e as demais empresas ficam com os usuários da Plataforma (sem empresa).
export const COMPANY_MODULES = ['dashboard', 'produtos', 'atualizacao', 'empresas', 'usuarios'];
export const modulesFor = (companyId) => (companyId ? Object.fromEntries(COMPANY_MODULES.map((k) => [k, MODULES[k]])) : MODULES);

const SESSION_DAYS = 30;
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(pw, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

export async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.run(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+${SESSION_DAYS} days'))`, sha256(token), userId);
  await db.run("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", userId);
  await db.run("DELETE FROM sessions WHERE expires_at < datetime('now')");
  return token;
}

export const endSession = async token => await db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));

export function publicUser(u) {
  const companyId = u.company_id ? Number(u.company_id) : null;
  const mods = modulesFor(companyId);
  const perms = u.is_admin ? Object.keys(mods) : JSON.parse(u.permissions || '[]').filter((p) => p in mods);
  return { id: u.id, name: u.name, login: u.login, is_admin: !!u.is_admin, active: !!u.active, permissions: perms,
    master: !!u.master, created_at: u.created_at, last_login_at: u.last_login_at,
    // Sem empresa = Plataforma (vê e administra tudo); com empresa = vê os dados da empresa
    company_id: companyId, company_name: companyId ? (u.company_name ?? null) : null, platform: !companyId,
    // Ponto do link do Menor Preço: cidade da empresa do usuário (Curitiba se não houver)
    price_local: priceLocal(u.company_city, u.company_uf) };
}

const MASTER = { id: 0, name: 'Administrador (token)', login: '', is_admin: 1, active: 1, master: true };

// Token de celular vinculado (app-devices.js): vale como o login do usuário dono do aparelho
export const APP_TOKEN_PREFIX = 'app_';

async function authenticateDevice(token) {
  const h = sha256(token);
  const row = await db.get(`SELECT u.*, ${COMPANY_CITY_COLS}, d.id AS device_id FROM app_devices d JOIN users u ON u.id = d.user_id
    WHERE d.token_hash = ? AND d.revoked_at IS NULL AND u.active = 1`, h);
  if (!row) return null;
  await db.run("UPDATE app_devices SET last_seen = datetime('now') WHERE token_hash = ? AND last_seen < datetime('now', '-5 minutes')", h);
  return { ...publicUser(row), device_id: row.device_id };
}

// Token do header -> usuário (ou null)
export async function authenticate(token) {
  if (!token) return null;
  if (token.length === ADMIN_TOKEN.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(ADMIN_TOKEN))) {
    return publicUser(MASTER);
  }
  if (token.startsWith(APP_TOKEN_PREFIX)) return authenticateDevice(token);
  const row = await db.get(`SELECT u.*, ${COMPANY_CITY_COLS}, s.last_seen FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.active = 1`, sha256(token));
  if (!row) return null;
  // Atualiza "visto por último" no máximo a cada 5 minutos
  await db.run("UPDATE sessions SET last_seen = datetime('now') WHERE token_hash = ? AND last_seen < datetime('now', '-5 minutes')", sha256(token));
  return publicUser(row);
}

// Permissões exigidas por rota de /api/admin (a primeira regra que casar vale; null = qualquer usuário logado).
// Sem regra: só administrador da Plataforma.
const RULES = [
  [null, /^\/(check|me)(\/|$)/, null],
  [null, /^\/dashboard$/, ['dashboard']],
  [null, /^\/summary$/, ['produtos', 'dashboard']],
  [null, /^\/(merge|bulk|product-names)$/, ['produtos']],
  ['POST', /^\/field-values\/\w+\/rename$/, ['produtos']], // renomear vale para todos os produtos
  [null, /^\/dictionary(\/|$)/, ['produtos']], // dicionário de correções
  ['DELETE', /^\/products\/\d+$/, ['produtos']],
  [null, /^\/(lookup|import|autofill|xml-import|pmc)(\/|$)/, ['atualizacao']],
  ['GET', /^\/ai\/status$/, ['atualizacao', 'produtos']],
  [null, /^\/settings$/, ['parametros']],
  ['GET', /^\/(ncm|tax-classes|nbs)$/, ['ncm', 'produtos', 'atualizacao']], // o cadastro do produto escolhe NCM/NBS e classificação
  [null, /^\/(tax|nbs)\/resolve$/, ['ncm', 'produtos', 'atualizacao']],
  [null, /^\/(ncm|tax-classes|nbs)(\/|$)/, ['ncm']],
  ['GET', /^\/dcb$/, ['dcb', 'produtos', 'atualizacao']], // o cadastro do produto escolhe os princípios ativos
  [null, /^\/dcb(\/|$)/, ['dcb']],
  ['GET', /^\/plans$/, ['empresas', 'cobranca']],
  [null, /^\/(companies|cnpj)(\/|$)/, ['empresas']],
  [null, /^\/(plans|invoices|billing)(\/|$)/, ['cobranca']],
  [null, /^\/users(\/|$)/, ['usuarios']],
  [null, /^\/(products|barcodes|images|pending|product-ids|code|field-values)(\/|$)/, ['produtos', 'atualizacao']],
];

// Só da Plataforma, mesmo para o administrador de uma empresa (o usuário de empresa vê a própria empresa, sem alterar)
const PLATFORM_ONLY = [
  [null, /^\/(settings|text-cleanup|app-audit|cnpj|plans|invoices|billing)(\/|$)/],
  ['POST', /^\/companies(\/|$)/], ['PUT', /^\/companies(\/|$)/], ['DELETE', /^\/companies(\/|$)/],
];

export function allowed(user, method, path) {
  if (user.company_id) {
    if (PLATFORM_ONLY.some(([m, re]) => (!m || m === method) && re.test(path))) return false;
  } else if (user.is_admin) return true;
  for (const [m, re, perms] of RULES) {
    if (m && m !== method) continue;
    if (!re.test(path)) continue;
    return !perms || perms.some((p) => user.permissions.includes(p));
  }
  return false;
}

// Bloqueio simples contra tentativa de senha: 8 erros em 15 min por login+IP
const failures = new Map();
const WINDOW_MS = 15 * 60 * 1000;
export function loginBlocked(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > WINDOW_MS) { failures.delete(key); return false; }
  return f.count >= 8;
}
export function loginFailed(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > WINDOW_MS) failures.set(key, { first: Date.now(), count: 1 });
  else f.count++;
}
export const loginOk = (key) => failures.delete(key);
