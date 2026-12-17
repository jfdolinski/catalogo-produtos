// Importação de PMC (preço máximo ao consumidor) e preço de fábrica por estado.
// Arquivo com código de barras, descrição, preço de fábrica, PMC e UF; grava um PMC por produto e estado.
// Prévia (não grava) e aplicação; produto não encontrado não é criado.
import { db, mapSeries } from './db.js';
import { HttpError, tx, iso } from './business.js';
import { readGrid } from './importer.js';
import { parseSheet, productFinder, SCI } from './tax-import.js';
import { UFS } from './tax.js';

const MAX_ROWS = 50000;
const clean = (s, max = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const COLS = {
  barcode: ['codigo_barras', 'codigo_de_barras', 'cod_barras', 'barras', 'ean', 'ean13', 'gtin', 'barcode', 'codigo_barra'],
  description: ['descricao', 'descricao_produto', 'produto', 'nome', 'apresentacao'],
  factory_price: ['preco_fabrica', 'preco_de_fabrica', 'preco_fab', 'pf', 'valor_fabrica'],
  pmc: ['pmc', 'preco_maximo', 'preco_maximo_consumidor', 'preco_maximo_ao_consumidor', 'preco_consumidor'],
  uf: ['uf', 'estado', 'sigla_uf', 'uf_destino'],
};

// "12,34", "1.234,56", "R$ 12,34" ou número do Excel ("12.34"); vazio = null
export function parsePrice(raw, label) {
  const s = clean(raw).replace(/^R\$\s*/i, '').replace(/\s/g, '');
  if (!s) return null;
  let v = s;
  if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.'); // formato brasileiro
  else if (/^\d{1,3}(\.\d{3}){2,}$/.test(v)) v = v.replace(/\./g, ''); // 1.234.567 sem centavos
  if (!/^\d+(\.\d+)?$/.test(v)) throw new HttpError(400, `${label} inválido (${raw})`);
  return Math.round(Number(v) * 100) / 100;
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

async function planPmc(rows) {
  const find = productFinder();
  const product = db.prepare('SELECT id, name FROM products WHERE id = ?');
  const current = db.prepare('SELECT pmc, factory_price FROM product_pmc WHERE product_id = ? AND uf = ?');
  const seen = new Map();
  const plan = await mapSeries(rows, async (row) => {
    const barcode = clean(row.barcode);
    const item = { line: row.line, ref: barcode, description: clean(row.description, 300), uf: clean(row.uf).toUpperCase(),
      pmc: null, factory_price: null, old_pmc: null, id: null, name: '', action: 'create', warning: '' };
    try {
      if (!barcode) throw new HttpError(400, 'sem código de barras');
      if (SCI.test(barcode)) throw new HttpError(400, `Código de barras em notação científica (${barcode}): o Excel perdeu os dígitos; formate a coluna como texto e exporte de novo`);
      if (!item.uf) throw new HttpError(400, 'sem UF');
      if (!UFS.includes(item.uf)) throw new HttpError(400, `UF inválida (${row.uf})`);
      item.pmc = parsePrice(row.pmc, 'PMC');
      item.factory_price = parsePrice(row.factory_price, 'Preço de fábrica');
      // PMC zerado vale como "sem PMC": a linha entra se tiver o preço de fábrica
      if (item.pmc !== null && item.pmc <= 0) item.pmc = null;
      if (item.factory_price !== null && item.factory_price <= 0) item.factory_price = null;
      if (item.pmc === null && item.factory_price === null) return { ...item, action: 'skip', error: 'sem PMC e sem preço de fábrica' };
      if (item.pmc === null) item.warning = 'Sem PMC: grava só o preço de fábrica';
      else if (item.factory_price !== null && item.factory_price > item.pmc) item.warning = 'Preço de fábrica maior que o PMC';

      const id = await find(barcode, '');
      if (!id) return { ...item, action: 'not_found', error: 'produto não encontrado' };
      item.id = id;
      item.name = (await product.get(id)).name;

      const old = await current.get(id, item.uf);
      if (old) {
        item.old_pmc = num(old.pmc);
        const samePf = item.factory_price === null || item.factory_price === num(old.factory_price);
        item.action = item.pmc === item.old_pmc && samePf ? 'unchanged' : 'update';
      }
      seen.set(`${id}|${item.uf}`, row.line);
      return item;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { ...item, action: 'error', error: e.message };
    }
  });
  // O mesmo produto e estado mais de uma vez (código repetido ou dois códigos do mesmo produto): vale a última linha
  for (const p of plan) {
    const last = p.id && seen.get(`${p.id}|${p.uf}`);
    if (last && last !== p.line) Object.assign(p, { action: 'skip', error: `Repetido: vale a linha ${last}` });
  }
  return plan;
}

const countPlan = (plan) => {
  const out = { total: plan.length, create: 0, update: 0, unchanged: 0, skip: 0, not_found: 0, error: 0 };
  for (const p of plan) out[p.action]++;
  return out;
};

// Um PMC de produto e estado como sai na API (produto, catálogo e tabela de PMC)
export const pmcItem = (r) => ({ uf: r.uf, pmc: num(r.pmc), factory_price: num(r.factory_price), updated_at: iso(r.updated_at) });

// Tabela de PMC para o ERP: só produtos ativos, com os códigos de barras para relacionar; ?uf= só um estado
export async function pmcTable({ uf = '' } = {}) {
  const rows = await db.prepare(`SELECT m.product_id, p.name, m.uf, m.pmc, m.factory_price, m.updated_at
    FROM product_pmc m JOIN products p ON p.id = m.product_id
    WHERE p.active = 1 ${uf ? 'AND m.uf = ?' : ''} ORDER BY m.product_id, m.uf`).all(...(uf ? [uf] : []));
  const codes = new Map();
  for (const b of await db.prepare(`SELECT b.product_id, b.code FROM barcodes b
    WHERE b.product_id IN (SELECT m.product_id FROM product_pmc m ${uf ? 'WHERE m.uf = ?' : ''}) ORDER BY b.id`).all(...(uf ? [uf] : []))) {
    if (!codes.has(b.product_id)) codes.set(b.product_id, []);
    codes.get(b.product_id).push(b.code);
  }
  return rows.map((r) => ({ product_id: r.product_id, name: r.name, barcodes: codes.get(r.product_id) || [], ...pmcItem(r) }));
}

const PMC_CSV_HEADER = ['produto_id', 'codigos_barras', 'nome', 'uf', 'preco_fabrica', 'pmc', 'atualizado_em'];
export function pmcCsv(items) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [PMC_CSV_HEADER.join(';')];
  for (const r of items) lines.push([r.product_id, r.barcodes.join('|'), r.name, r.uf, r.factory_price?.toFixed(2), r.pmc?.toFixed(2), r.updated_at].map(cell).join(';'));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function mountPmcImport(admin, sheetUpload) {
  admin.post('/pmc/import/preview', sheetUpload.single('file'), async (req, res) => {
    if (!req.file) throw new HttpError(400, 'Envie o arquivo no campo "file"');
    let s;
    try {
      s = parseSheet((await readGrid(req.file.buffer, req.file.originalname)).grid, COLS,
        (m) => m.barcode !== undefined && m.pmc !== undefined && m.uf !== undefined,
        'O cabeçalho precisa ter as colunas "Barras" (ou EAN), "PMC" e "UF"; "Descrição" e "Preço Fábrica" são opcionais');
    } catch (e) { throw new HttpError(400, e.message); }
    const plan = await planPmc(s.rows);
    res.json({ file: req.file.originalname, columns: s.columns, rows: s.rows, summary: countPlan(plan), plan });
  });

  admin.post('/pmc/import/apply', async (req, res) => {
    const rows = req.body.rows;
    if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, 'Nenhuma linha para importar');
    if (rows.length > MAX_ROWS) throw new HttpError(400, `Máximo de ${MAX_ROWS} linhas por importação`);
    const plan = await planPmc(rows);
    await tx(async () => {
      for (const p of plan) {
        if (p.action !== 'create' && p.action !== 'update') continue;
        await db.prepare(`INSERT INTO product_pmc (product_id, uf, pmc, factory_price) VALUES (?, ?, ?, ?)
          ON CONFLICT(product_id, uf) DO UPDATE SET pmc = excluded.pmc,
            factory_price = COALESCE(excluded.factory_price, product_pmc.factory_price), updated_at = datetime('now')`)
          .run(p.id, p.uf, p.pmc, p.factory_price);
      }
    });
    res.json({ summary: countPlan(plan) });
  });
}
