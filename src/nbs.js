// Serviços: cadastro de NBS, alíquotas por município (código IBGE) e importação da lista.
// Produto do tipo "serviço" usa a NBS no lugar do NCM. Cada campo vem da camada mais específica que o preenche:
// NBS -> classificação -> regra de todos os municípios -> regra do município -> exceção do produto.
import { db, mapSeries, REFORM_FIELDS } from './db.js';
import { HttpError, tx, iso } from './business.js';
import { searchText } from './dcb.js';
import { fiscalValue } from './tax.js';
import { readGrid } from './importer.js';
import { parseSheet } from './tax-import.js';

const clean = (s, max = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export const NBS_FIELDS = ['item_lc116', 'iss_rate', 'cst_pis', 'pis_rate', 'cst_cofins', 'cofins_rate', ...REFORM_FIELDS];
export const NBS_RULE_FIELDS = ['iss_rate', 'ibs_mun_rate', 'ibs_mun_reduction'];
const SERVICE_OVERRIDES = ['cst_pis', 'pis_rate', 'cst_cofins', 'cofins_rate', ...REFORM_FIELDS];

// Os dois primeiros dígitos do código IBGE do município são o código do estado
const IBGE_UF = { 11: 'RO', 12: 'AC', 13: 'AM', 14: 'RR', 15: 'PA', 16: 'AP', 17: 'TO', 21: 'MA', 22: 'PI', 23: 'CE', 24: 'RN', 25: 'PB',
  26: 'PE', 27: 'AL', 28: 'SE', 29: 'BA', 31: 'MG', 32: 'ES', 33: 'RJ', 35: 'SP', 41: 'PR', 42: 'SC', 43: 'RS', 50: 'MS', 51: 'MT', 52: 'GO', 53: 'DF' };
export const ibgeUf = (code) => IBGE_UF[String(code).slice(0, 2)] ?? '';

// NBS: 9 dígitos (ex.: 1.0101.11.00 -> 101011100)
export function cleanNbsCode(raw) {
  const c = String(raw ?? '').replace(/\D/g, '');
  if (c.length !== 9) throw new HttpError(400, `NBS inválida (${clean(raw)}): informe 9 dígitos, como 1.0101.11.00`);
  return c;
}
export const formatNbs = (c) => String(c).replace(/^(\d)(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3.$4');

// Município pelo código IBGE: 7 dígitos, começando pelo código de um estado
export function checkIbge(raw) {
  const c = String(raw ?? '').replace(/\D/g, '');
  if (!c) return '';
  if (c.length !== 7 || !ibgeUf(c)) throw new HttpError(400, `Código IBGE do município inválido (${clean(raw)}): informe os 7 dígitos, como 4106902`);
  return c;
}

function rate(label, raw) {
  const v = clean(raw, 40).replace(/\s*%$/, '').replace(',', '.');
  if (!v) return '';
  if (!/^\d+(\.\d+)?$/.test(v) || Number(v) > 100) throw new HttpError(400, `${label}: valor inválido (${raw})`);
  return v;
}

// Item da lista de serviços da LC 116 (ex.: 17.01), com o desdobramento nacional opcional (ex.: 99.02.01);
// "1701" vira "17.01"
function itemLc116(raw) {
  const v = clean(raw, 20);
  if (!v) return '';
  const m = v.match(/^(\d{1,2})[.,]?(\d{2})(?:[.,]?(\d{2}))?$/);
  if (!m) throw new HttpError(400, `Item da LC 116 inválido (${v}): use o formato 17.01 (ou 17.01.01 com o desdobramento)`);
  return `${m[1].padStart(2, '0')}.${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

function nbsField(f, raw) {
  if (f === 'item_lc116') return itemLc116(raw);
  if (f === 'iss_rate') return rate('Alíquota do ISS', raw);
  if (f === 'ibs_mun_rate') return rate('IBS municipal', raw);
  if (f === 'ibs_mun_reduction') return rate('Redução do IBS municipal', raw);
  return fiscalValue(f, raw);
}

// ---- Cálculo --------------------------------------------------------------------

export async function resolveServiceTax({ nbs, taxClassId, ibge = '', product = null }) {
  const code = String(nbs ?? '').replace(/\D/g, '');
  const row = code ? await db.prepare('SELECT * FROM nbs WHERE code = ?').get(code) : null;
  const cls = taxClassId ? await db.prepare('SELECT * FROM tax_classes WHERE id = ?').get(Number(taxClassId)) : null;
  const values = {};
  const sources = {};
  const notes = [];
  const apply = (fields, data, label) => {
    for (const f of fields) if (data[f] !== '' && data[f] !== undefined && data[f] !== null) { values[f] = data[f]; sources[f] = label; }
  };
  let municipality = ibge ? { code: ibge, uf: ibgeUf(ibge), name: '' } : null;
  if (row) {
    apply(NBS_FIELDS, row, `NBS ${formatNbs(row.code)}`);
    if (row.notes) notes.push(row.notes);
  }
  if (cls) apply(REFORM_FIELDS, cls, `Classificação ${cls.name}`);
  if (row) {
    const rules = await db.prepare("SELECT * FROM nbs_rules WHERE nbs_id = ? AND ibge IN (?, '') ORDER BY ibge <> ''").all(row.id, ibge);
    for (const r of rules) {
      if (r.ibge && r.municipality) municipality.name = r.municipality;
      apply(NBS_RULE_FIELDS, r, r.ibge ? `Município ${r.municipality || r.ibge}` : 'Regra de todos os municípios');
      if (r.notes) notes.push(r.notes);
    }
  }
  if (product) apply(SERVICE_OVERRIDES, product, 'Exceção do produto');
  return {
    type: 'service',
    ibge,
    municipality,
    nbs: code ? { code, description: row?.description ?? '', registered: !!row, active: row ? !!row.active : false } : null,
    tax_class: cls ? { id: cls.id, code: cls.code, name: cls.name } : null,
    values,
    sources,
    notes,
  };
}

// O produto de serviço guarda só a NBS: a tributação vem da NBS e do município
export const productServiceTax = async (p, ibge) => resolveServiceTax({ nbs: p.nbs, ibge });

// Tabela inteira para o ERP: cada NBS com os valores dela e as regras por município (código IBGE; '' = todos os municípios)
export async function nbsTable() {
  const rows = await db.prepare('SELECT * FROM nbs WHERE active = 1 ORDER BY code').all();
  const rules = await db.prepare('SELECT * FROM nbs_rules ORDER BY nbs_id, ibge').all();
  const byNbs = new Map();
  for (const r of rules) {
    if (!byNbs.has(r.nbs_id)) byNbs.set(r.nbs_id, []);
    byNbs.get(r.nbs_id).push({ ibge: r.ibge, uf: r.ibge ? ibgeUf(r.ibge) : '', municipality: r.municipality,
      ...Object.fromEntries(NBS_RULE_FIELDS.map((f) => [f, r[f]])), notes: r.notes, updated_at: iso(r.updated_at) });
  }
  return rows.map((n) => ({ code: n.code, description: n.description, ...Object.fromEntries(NBS_FIELDS.map((f) => [f, n[f]])), notes: n.notes,
    updated_at: iso(n.updated_at), municipalities: byNbs.get(n.id) ?? [] }));
}

// ---- Cadastro -------------------------------------------------------------------

const nbsOut = (n) => ({ ...n, search: undefined, active: !!n.active, created_at: iso(n.created_at), updated_at: iso(n.updated_at) });
const buildSearch = (code, description) => searchText(`${code} ${formatNbs(code)} ${description}`);

function cleanNbs(b, partial) {
  const out = {};
  if (b.code !== undefined) out.code = cleanNbsCode(b.code);
  else if (!partial) throw new HttpError(400, 'Informe a NBS (9 dígitos)');
  if (b.description !== undefined) out.description = clean(b.description, 500);
  if (!partial && !out.description) throw new HttpError(400, 'Informe a descrição da NBS');
  if ('description' in out && !out.description) throw new HttpError(400, 'A descrição da NBS é obrigatória');
  for (const f of NBS_FIELDS) if (b[f] !== undefined) out[f] = nbsField(f, b[f]);
  if (b.notes !== undefined) out.notes = clean(b.notes, 2000);
  if (b.active !== undefined) out.active = b.active ? 1 : 0;
  return out;
}

function cleanRule(b) {
  const out = {};
  for (const f of NBS_RULE_FIELDS) if (b[f] !== undefined) out[f] = nbsField(f, b[f]);
  if (b.municipality !== undefined) out.municipality = clean(b.municipality, 120);
  if (b.notes !== undefined) out.notes = clean(b.notes, 1000);
  return out;
}

const getNbs = async (id) => {
  const n = await db.prepare('SELECT * FROM nbs WHERE id = ?').get(Number(id));
  if (!n) throw new HttpError(404, 'NBS não encontrada');
  return n;
};
const rulesOf = async (nbsId) => (await db.prepare("SELECT * FROM nbs_rules WHERE nbs_id = ? ORDER BY ibge <> '', municipality, ibge").all(nbsId))
  .map((r) => ({ ...r, uf: ibgeUf(r.ibge) }));
const servicesWith = async (code) => (await db.prepare("SELECT COUNT(*) AS n FROM products WHERE nbs = ? AND tax_type = 'service'").get(code)).n;

// ---- Importação -----------------------------------------------------------------

const MAX_ROWS = 50000;
const NBS_COL = ['nbs', 'codigo_nbs', 'cod_nbs', 'nbs_codigo', 'c_nbs'];
const RATE_COLS = {
  iss_rate: ['iss', 'aliquota_iss', 'iss_aliquota', 'aliquota_do_iss'],
  ibs_mun_rate: ['ibs_municipal', 'ibs_mun', 'aliquota_ibs_municipal'],
  ibs_mun_reduction: ['reducao_ibs_municipal', 'reducao_ibs_mun'],
};
const IMPORT_COLS = {
  code: [...NBS_COL, 'codigo'],
  description: ['descricao', 'descricao_nbs', 'denominacao', 'nome'],
  item_lc116: ['item_lc116', 'item_lc_116', 'lc116', 'lc_116', 'item_lista_servico', 'item_da_lista', 'subitem_lc116', 'item_da_lista_de_servicos'],
  iss_rate: RATE_COLS.iss_rate,
  cst_pis: ['cst_pis'], pis_rate: ['pis', 'aliquota_pis'],
  cst_cofins: ['cst_cofins'], cofins_rate: ['cofins', 'aliquota_cofins'],
  cst_ibs_cbs: ['cst_ibs_cbs'], c_class_trib: ['c_class_trib', 'cclasstrib', 'classtrib'],
  notes: ['observacoes', 'observacao', 'obs'],
};
const RULE_IMPORT_COLS = {
  code: NBS_COL,
  ibge: ['ibge', 'codigo_ibge', 'cod_ibge', 'municipio_ibge', 'codigo_municipio', 'cod_municipio', 'c_mun', 'codigo_do_municipio'],
  municipality: ['municipio', 'nome_municipio', 'cidade', 'nome_do_municipio'],
  ...RATE_COLS,
  notes: ['observacoes', 'observacao', 'obs'],
};
const IMPORT_FIELDS = NBS_FIELDS.filter((f) => IMPORT_COLS[f]);

const countPlan = (plan) => {
  const out = { total: plan.length, create: 0, update: 0, unchanged: 0, skip: 0, error: 0, merged: 0 };
  for (const p of plan) out[p.action]++;
  return out;
};

// A tabela oficial de correlação (Anexo VIII da NFS-e) tem uma linha por item da LC 116 x NBS x cClassTrib:
// a mesma NBS aparece várias vezes. As linhas são juntadas numa NBS só; campo com valores diferentes fica vazio
// e as opções vão para as observações.
const MERGE_FIELDS = { item_lc116: 'Itens da LC 116', c_class_trib: 'cClassTrib' };
function mergeRepeated(rows) {
  const groups = new Map();
  for (const row of rows) {
    const code = clean(row.code).replace(/\D/g, '');
    if (code.length !== 9) continue;
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(row);
  }
  const merged = new Map(); // linha da primeira ocorrência -> { row, others: [linhas], warning }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const row = { ...list[0] };
    const notes = [];
    for (const [f, label] of Object.entries(MERGE_FIELDS)) {
      const values = [...new Set(list.map((r) => clean(r[f])).filter(Boolean))];
      if (values.length > 1) { row[f] = ''; notes.push(`${label}: ${values.join(', ')}`); }
    }
    if (notes.length && !clean(row.notes)) row.notes = `Tabela oficial — ${notes.join(' · ')}`;
    merged.set(list[0].line, { row, others: list.slice(1).map((r) => r.line), warning: notes.length ? `Vários valores: ${notes.join(' · ')}` : '' });
    for (const r of list.slice(1)) merged.set(r.line, { duplicateOf: list[0].line });
  }
  return merged;
}

async function planNbs(rows, { updateExisting = true } = {}) {
  const byCode = db.prepare('SELECT * FROM nbs WHERE code = ?');
  const merged = mergeRepeated(rows);
  return mapSeries(rows, async (original) => {
    const m = merged.get(original.line);
    const row = m?.row ?? original;
    const raw = clean(row.code);
    const item = { line: row.line, code: raw, description: clean(row.description, 500), action: 'create', id: null, data: {}, warning: m?.warning ?? '' };
    // A tabela oficial traz seções e grupos (ex.: 1.01, 1.0101) antes dos códigos completos
    if (raw.replace(/\D/g, '').length < 9) return { ...item, action: 'skip', error: raw ? 'não é uma NBS de 9 dígitos (seção ou grupo)' : 'sem código' };
    if (m?.duplicateOf) return { ...item, code: raw.replace(/\D/g, ''), action: 'merged', warning: `Juntada com a linha ${m.duplicateOf} (mesma NBS)` };
    try {
      item.code = cleanNbsCode(raw);
      for (const f of IMPORT_FIELDS) {
        const v = nbsField(f, row[f]);
        if (v) item.data[f] = v;
      }
      if (item.description) item.data.description = item.description;
      if (row.notes) item.data.notes = clean(row.notes, 2000);
      const found = await byCode.get(item.code);
      if (!found) {
        if (!item.description) throw new HttpError(400, 'NBS nova sem descrição');
        return item;
      }
      item.id = found.id;
      const changed = Object.entries(item.data).some(([k, v]) => String(found[k] ?? '') !== v);
      item.action = changed && updateExisting ? 'update' : 'unchanged';
      item.description = item.description || found.description;
      return item;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { ...item, action: 'error', error: e.message };
    }
  });
}

async function planRules(rows) {
  const byCode = db.prepare('SELECT id FROM nbs WHERE code = ?');
  const current = db.prepare('SELECT * FROM nbs_rules WHERE nbs_id = ? AND ibge = ?');
  const seen = new Map();
  return mapSeries(rows, async (row) => {
    const item = { line: row.line, code: clean(row.code), ibge: clean(row.ibge), uf: '', municipality: clean(row.municipality, 120), action: 'create', nbs_id: null, id: null, data: {} };
    try {
      item.code = cleanNbsCode(row.code);
      item.ibge = checkIbge(row.ibge);
      if (!item.ibge) throw new HttpError(400, 'sem código IBGE do município');
      item.uf = ibgeUf(item.ibge);
      for (const f of NBS_RULE_FIELDS) {
        const v = nbsField(f, row[f]);
        if (v) item.data[f] = v;
      }
      if (item.municipality) item.data.municipality = item.municipality;
      if (row.notes) item.data.notes = clean(row.notes, 1000);
      if (!NBS_RULE_FIELDS.some((f) => item.data[f])) return { ...item, action: 'skip', error: 'nenhuma alíquota nesta linha' };
      const key = `${item.code}|${item.ibge}`;
      if (seen.has(key)) throw new HttpError(400, `Mesma NBS e município da linha ${seen.get(key)}`);
      seen.set(key, row.line);
      const n = await byCode.get(item.code);
      if (!n) throw new HttpError(400, `NBS ${formatNbs(item.code)} não cadastrada`);
      item.nbs_id = n.id;
      const r = await current.get(n.id, item.ibge);
      if (r) {
        item.id = r.id;
        item.action = Object.entries(item.data).some(([k, v]) => String(r[k] ?? '') !== v) ? 'update' : 'unchanged';
      }
      return item;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { ...item, action: 'error', error: e.message };
    }
  });
}

// ---- Rotas ----------------------------------------------------------------------

export function mountNbs(admin, sheetUpload) {
  admin.get('/nbs', async (req, res) => {
    const where = [];
    const params = [];
    const raw = String(req.query.q ?? '').trim();
    const q = /^[\d.\s-]+$/.test(raw) ? raw.replace(/\D/g, '') : searchText(raw);
    if (q) { where.push('n.search LIKE ?'); params.push(`%${q}%`); }
    if (req.query.active === '1') where.push('n.active = 1');
    const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const page = Math.max(Number(req.query.page) || 1, 1);
    const total = (await db.prepare(`SELECT COUNT(*) AS n FROM nbs n ${sql}`).get(...params)).n;
    const rows = await db.prepare(`SELECT n.*, (SELECT COUNT(*) FROM nbs_rules r WHERE r.nbs_id = n.id) AS rules,
        (SELECT COUNT(*) FROM products p WHERE p.nbs = n.code AND p.tax_type = 'service') AS products
      FROM nbs n ${sql} ORDER BY n.code LIMIT ? OFFSET ?`).all(...params, limit, (page - 1) * limit);
    res.json({ total, page, limit, items: rows.map(nbsOut) });
  });

  admin.get('/nbs/:id', async (req, res) => {
    const n = await getNbs(req.params.id);
    res.json({ ...nbsOut(n), products: await servicesWith(n.code), rule_list: await rulesOf(n.id) });
  });

  admin.post('/nbs', async (req, res) => {
    const data = cleanNbs(req.body, false);
    if (await db.prepare('SELECT 1 FROM nbs WHERE code = ?').get(data.code)) throw new HttpError(409, `A NBS ${formatNbs(data.code)} já está cadastrada`);
    data.search = buildSearch(data.code, data.description);
    const cols = Object.keys(data);
    const id = (await db.prepare(`INSERT INTO nbs (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(data))).lastInsertRowid;
    res.status(201).json({ ...nbsOut(await getNbs(id)), products: await servicesWith(data.code), rule_list: [] });
  });

  admin.put('/nbs/:id', async (req, res) => {
    const old = await getNbs(req.params.id);
    const data = cleanNbs(req.body, true);
    if (data.code && data.code !== old.code) {
      if (await db.prepare('SELECT 1 FROM nbs WHERE code = ?').get(data.code)) throw new HttpError(409, `A NBS ${formatNbs(data.code)} já está cadastrada`);
      const used = await servicesWith(old.code);
      if (used) throw new HttpError(409, `O código não pode mudar: ${used} serviço(s) usam a NBS ${formatNbs(old.code)}`);
    }
    data.search = buildSearch(data.code ?? old.code, data.description ?? old.description);
    const cols = Object.keys(data);
    await db.prepare(`UPDATE nbs SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(data), old.id);
    const n = await getNbs(old.id);
    res.json({ ...nbsOut(n), products: await servicesWith(n.code), rule_list: await rulesOf(n.id) });
  });

  admin.delete('/nbs/:id', async (req, res) => {
    const n = await getNbs(req.params.id);
    const used = await servicesWith(n.code);
    if (used) throw new HttpError(409, `Em uso por ${used} serviço(s); para tirar das opções, desative em vez de excluir`);
    await db.prepare('DELETE FROM nbs WHERE id = ?').run(n.id);
    res.status(204).end();
  });

  // Alíquotas por município: um ou vários códigos IBGE de uma vez. ibges: [''] = todos os municípios
  admin.post('/nbs/:id/rules', async (req, res) => {
    const n = await getNbs(req.params.id);
    const ibges = Array.isArray(req.body.ibges) ? [...new Set(req.body.ibges.map((c) => (c === '' ? '' : checkIbge(c) || null)))] : [];
    if (!ibges.length || ibges.includes(null)) throw new HttpError(400, 'Informe o código IBGE do município (ou escolha todos os municípios)');
    const data = cleanRule(req.body);
    if (!NBS_RULE_FIELDS.some((f) => data[f])) throw new HttpError(400, 'Preencha ao menos uma alíquota');
    const taken = [];
    for (const c of ibges) if (await db.prepare('SELECT 1 FROM nbs_rules WHERE nbs_id = ? AND ibge = ?').get(n.id, c)) taken.push(c || 'todos os municípios');
    if (taken.length) throw new HttpError(409, `Já existe alíquota para: ${taken.join(', ')}. Edite a existente.`);
    const cols = Object.keys(data);
    const ins = db.prepare(`INSERT INTO nbs_rules (nbs_id, ibge${cols.map((c) => `, ${c}`).join('')}) VALUES (?, ?${cols.map(() => ', ?').join('')})`);
    await tx(async () => { for (const c of ibges) await ins.run(n.id, c, ...Object.values(data)); });
    res.status(201).json({ created: ibges.length, rule_list: await rulesOf(n.id) });
  });

  admin.put('/nbs/rules/:ruleId', async (req, res) => {
    const r = await db.prepare('SELECT * FROM nbs_rules WHERE id = ?').get(Number(req.params.ruleId));
    if (!r) throw new HttpError(404, 'Alíquota não encontrada');
    const data = cleanRule(req.body);
    if (!NBS_RULE_FIELDS.some((f) => ({ ...r, ...data })[f])) throw new HttpError(400, 'Preencha ao menos uma alíquota');
    const cols = Object.keys(data);
    if (cols.length) await db.prepare(`UPDATE nbs_rules SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(data), r.id);
    res.json({ rule_list: await rulesOf(r.nbs_id) });
  });

  admin.delete('/nbs/rules/:ruleId', async (req, res) => {
    const r = await db.prepare('SELECT nbs_id FROM nbs_rules WHERE id = ?').get(Number(req.params.ruleId));
    if (!r) throw new HttpError(404, 'Alíquota não encontrada');
    await db.prepare('DELETE FROM nbs_rules WHERE id = ?').run(Number(req.params.ruleId));
    res.json({ rule_list: await rulesOf(r.nbs_id) });
  });

  // Tributação do serviço no formulário do produto (valores ainda não salvos)
  admin.post('/nbs/resolve', async (req, res) => {
    res.json(await resolveServiceTax({ nbs: req.body.nbs, taxClassId: req.body.tax_class_id || null, ibge: checkIbge(req.body.ibge), product: req.body.overrides || null }));
  });

  // Importação: cadastro da NBS (kind=nbs) ou alíquotas por município (kind=rules)
  const KINDS = {
    nbs: { cols: IMPORT_COLS, isHeader: (m) => m.code !== undefined, error: 'Não encontrei a coluna da NBS. O cabeçalho precisa ter "NBS" (e "Descrição" para as novas)' },
    rules: { cols: RULE_IMPORT_COLS, isHeader: (m) => m.code !== undefined && m.ibge !== undefined, error: 'O cabeçalho precisa ter as colunas "NBS" e "Código IBGE" (do município), mais as alíquotas: "ISS", "IBS municipal"' },
  };
  const kindOf = (k) => {
    if (!KINDS[k]) throw new HttpError(400, 'Tipo de importação inválido');
    return KINDS[k];
  };
  const checkRows = (rows) => {
    if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, 'Nenhuma linha para importar');
    if (rows.length > MAX_ROWS) throw new HttpError(400, `Máximo de ${MAX_ROWS} linhas por importação`);
  };

  admin.post('/nbs/import/:kind/preview', sheetUpload.single('file'), async (req, res) => {
    const k = kindOf(req.params.kind);
    if (!req.file) throw new HttpError(400, 'Envie o arquivo no campo "file"');
    let s;
    try { s = parseSheet((await readGrid(req.file.buffer, req.file.originalname)).grid, k.cols, k.isHeader, k.error); } catch (e) { throw new HttpError(400, e.message); }
    const plan = req.params.kind === 'nbs' ? await planNbs(s.rows) : await planRules(s.rows);
    res.json({ file: req.file.originalname, columns: s.columns, rows: s.rows, summary: countPlan(plan), plan });
  });

  admin.post('/nbs/import/:kind/apply', async (req, res) => {
    kindOf(req.params.kind);
    checkRows(req.body.rows);
    if (req.params.kind === 'nbs') {
      const plan = await planNbs(req.body.rows, { updateExisting: req.body.update_existing !== false });
      await tx(async () => {
        for (const p of plan) {
          if (p.action === 'create') {
            const data = { code: p.code, ...p.data, search: buildSearch(p.code, p.description) };
            const cols = Object.keys(data);
            await db.prepare(`INSERT INTO nbs (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(data));
          } else if (p.action === 'update') {
            const data = { ...p.data, search: buildSearch(p.code, p.description) };
            const cols = Object.keys(data);
            await db.prepare(`UPDATE nbs SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(data), p.id);
          }
        }
      });
      return res.json({ summary: countPlan(plan) });
    }
    const plan = await planRules(req.body.rows);
    await tx(async () => {
      for (const p of plan) {
        const cols = Object.keys(p.data);
        if (p.action === 'create') {
          await db.prepare(`INSERT INTO nbs_rules (nbs_id, ibge${cols.map((c) => `, ${c}`).join('')}) VALUES (?, ?${cols.map(() => ', ?').join('')})`).run(p.nbs_id, p.ibge, ...Object.values(p.data));
        } else if (p.action === 'update') {
          await db.prepare(`UPDATE nbs_rules SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(p.data), p.id);
        }
      }
    });
    res.json({ summary: countPlan(plan) });
  });
}
