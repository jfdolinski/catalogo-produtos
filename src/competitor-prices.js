// Preços da concorrência por produto: o usuário cola o JSON de uma consulta de preços (lista "produtos",
// cada um com valor, desconto, data da venda e estabelecimento) e as vendas ficam guardadas no produto.
// A mesma venda colada de novo (mesmo "id") não duplica.
import { db, mapSeries } from './db.js';
import { HttpError, tx } from './business.js';

const MAX_ITEMS = 2000;
const clean = (s, max = 300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

// "19.95", 19.95 ou "19,95"; vazio = null
function money(raw, label) {
  if (raw === null || raw === undefined || raw === '') return null;
  const s = String(raw).trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(s)) throw new Error(`${label} inválido (${raw})`);
  return Math.round(Number(s) * 100) / 100;
}

function soldAt(raw) {
  const s = clean(raw, 40);
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`data inválida (${raw})`);
  return d.toISOString();
}

// Aceita o objeto inteiro ({"produtos": [...]}), só a lista, ou o texto colado
export function competitorItems(input) {
  let data = input;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { throw new HttpError(400, 'O texto colado não é um JSON válido'); }
  }
  const list = Array.isArray(data) ? data : data?.produtos;
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Nenhum preço encontrado: o JSON precisa ter a lista "produtos"');
  if (list.length > MAX_ITEMS) throw new HttpError(400, `Máximo de ${MAX_ITEMS} preços por vez`);
  return list;
}

function normalize(it) {
  const e = it?.estabelecimento || {};
  const address = [clean(e.tp_logr), clean(e.nm_logr)].filter(Boolean).join(' ')
    + (clean(e.nr_logr) ? `, ${clean(e.nr_logr)}` : '') + (clean(e.complemento) ? ` - ${clean(e.complemento)}` : '');
  const row = {
    source_id: clean(it?.id, 300),
    gtin: clean(it?.gtin, 20).replace(/\D/g, ''),
    description: clean(it?.desc, 300),
    ncm: clean(it?.ncm, 10).replace(/\D/g, ''),
    list_price: money(it?.valor_tabela, 'Valor de tabela'),
    discount: money(it?.valor_desconto, 'Desconto'),
    price: money(it?.valor, 'Valor'),
    sold_at: soldAt(it?.datahora),
    distance_km: money(it?.distkm, 'Distância'),
    doc_number: clean(it?.nrdoc, 20),
    store_code: clean(e.codigo, 100),
    store_name: clean(e.nm_fan, 200),
    company_name: clean(e.nm_emp, 200),
    address: clean(address, 300),
    district: clean(e.bairro, 100),
    city: clean(e.mun, 100),
    uf: clean(e.uf, 2).toUpperCase(),
  };
  if (row.price === null) throw new Error('sem valor');
  if (row.price <= 0) throw new Error('valor zerado');
  // Sem "id": identifica a venda pelo estabelecimento, nota e data
  if (!row.source_id) row.source_id = [row.store_code, row.doc_number, row.sold_at, row.price].join('|');
  return row;
}

export async function productCompetitorPrices(productId) {
  return (await db.prepare(`SELECT id, gtin, description, ncm, list_price, discount, price, sold_at, distance_km, doc_number,
      store_name, company_name, address, district, city, uf, created_at
    FROM product_competitor_prices WHERE product_id = ? ORDER BY price, sold_at DESC, id`).all(Number(productId)))
    .map((r) => ({ ...r, list_price: num(r.list_price), discount: num(r.discount), price: num(r.price), distance_km: num(r.distance_km) }));
}

async function productOr404(id) {
  const p = await db.prepare('SELECT id FROM products WHERE id = ?').get(Number(id));
  if (!p) throw new HttpError(404, 'Produto não encontrado');
  return p.id;
}

// Produto sem nome (cadastro automático) ou sem NCM: usa as vendas guardadas.
// Nome = a descrição mais longa; NCM = o mais repetido (empate: o da venda mais recente).
export function pickFromPrices(prices) {
  const name = prices.map((r) => clean(r.description)).filter(Boolean)
    .reduce((best, d) => (d.length > best.length ? d : best), '');
  const votes = new Map();
  for (const r of prices) {
    if (!/^\d{8}$/.test(r.ncm || '') || /^0+$/.test(r.ncm)) continue;
    const v = votes.get(r.ncm) || { n: 0, at: '' };
    v.n++;
    if ((r.sold_at || '') > v.at) v.at = r.sold_at || '';
    votes.set(r.ncm, v);
  }
  const ncm = [...votes].sort((a, b) => b[1].n - a[1].n || (b[1].at > a[1].at ? 1 : -1))[0]?.[0] ?? '';
  return { name, ncm };
}

// Confere se as vendas de uma colagem são do mesmo produto. Devolve os motivos para descartar
// a colagem inteira (lista vazia = ok). Consultas com NCM fora do padrão, um NCM por venda ou
// preços muito espalhados indicam dados trocados ou embaralhados.
export const AUDIT = { badNcmShare: 0.2, minNcmShare: 0.6, priceFactor: 3 };
const brl = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',')}`;
export function auditPrices(rows) {
  const reasons = [];
  const withNcm = rows.filter((r) => r.ncm && !/^0+$/.test(r.ncm));
  const badNcm = withNcm.filter((r) => !/^\d{8}$/.test(r.ncm));
  if (badNcm.length && badNcm.length >= rows.length * AUDIT.badNcmShare) {
    reasons.push(`NCM fora do padrão (sem 8 dígitos) em ${badNcm.length} de ${rows.length} vendas`);
  }
  const counts = new Map();
  withNcm.filter((r) => /^\d{8}$/.test(r.ncm)).forEach((r) => counts.set(r.ncm, (counts.get(r.ncm) || 0) + 1));
  const valid = [...counts.values()].reduce((a, n) => a + n, 0);
  const top = Math.max(0, ...counts.values());
  if (counts.size >= 3 && top < valid * AUDIT.minNcmShare) {
    reasons.push(`NCMs diferentes demais (${counts.size} NCMs; o mais comum aparece em só ${top} de ${valid} vendas)`);
  }
  if (rows.length >= 2) {
    const prices = rows.map((r) => Number(r.price)).sort((a, b) => a - b);
    const mid = prices.length / 2;
    const median = prices.length % 2 ? prices[Math.floor(mid)] : (prices[mid - 1] + prices[mid]) / 2;
    const out = prices.filter((p) => p > median * AUDIT.priceFactor || p < median / AUDIT.priceFactor).length;
    if (out) {
      reasons.push(`valores variados demais (de ${brl(prices[0])} a ${brl(prices[prices.length - 1])}, mediana ${brl(median)}; `
        + `${out} venda(s) com mais de ${AUDIT.priceFactor}x de diferença)`);
    }
  }
  return reasons;
}

async function fillMissing(id, prices, { applyFields, AUTO_NAME }) {
  const p = await db.prepare('SELECT name, ncm FROM products WHERE id = ?').get(id);
  const pick = pickFromPrices(prices);
  const data = {};
  if ((!p.name || p.name.startsWith(AUTO_NAME)) && pick.name) data.name = pick.name;
  if (!p.ncm && pick.ncm) data.ncm = pick.ncm;
  if (!Object.keys(data).length) return {};
  await applyFields(id, data, { group: null, renew: false });
  const after = await db.prepare('SELECT name, ncm FROM products WHERE id = ?').get(id);
  return Object.fromEntries(Object.keys(data).map((k) => [k, after[k]]));
}

export function mountCompetitorPrices(admin, deps) {
  admin.get('/products/:id/competitor-prices', async (req, res) => {
    const id = await productOr404(req.params.id);
    res.json({ prices: await productCompetitorPrices(id) });
  });

  // Grava as vendas coladas; as de outro código de barras ficam de fora (provável cola no produto errado)
  admin.post('/products/:id/competitor-prices', async (req, res) => {
    const id = await productOr404(req.params.id);
    const list = competitorItems(req.body.data ?? req.body);
    const codes = new Set((await db.prepare('SELECT code FROM barcodes WHERE product_id = ?').all(id)).map((b) => b.code.replace(/^0+/, '')));
    const ignored = [];
    const rows = [];
    list.forEach((it, i) => {
      try {
        const row = normalize(it);
        if (row.gtin && codes.size && !codes.has(row.gtin.replace(/^0+/, ''))) throw new Error(`código ${row.gtin} não é deste produto`);
        rows.push(row);
      } catch (e) { ignored.push({ item: i + 1, reason: e.message }); }
    });
    if (!rows.length) {
      const why = [...new Set(ignored.map((x) => x.reason))].slice(0, 3).join('; ');
      throw new HttpError(400, `Nenhum preço aproveitado: ${why}`);
    }
    const problems = auditPrices(rows);
    if (problems.length) throw new HttpError(400, `Importação descartada, os dados parecem inconsistentes: ${problems.join('; ')}. Nada foi gravado.`);
    let added = 0;
    let existing = 0;
    await tx(async () => {
      await mapSeries(rows, async (r) => {
        const out = await db.prepare(`INSERT INTO product_competitor_prices (product_id, source_id, gtin, description, ncm, list_price, discount, price,
            sold_at, distance_km, doc_number, store_code, store_name, company_name, address, district, city, uf)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (product_id, source_id) DO NOTHING`)
          .run(id, r.source_id, r.gtin, r.description, r.ncm, r.list_price, r.discount, r.price, r.sold_at, r.distance_km,
            r.doc_number, r.store_code, r.store_name, r.company_name, r.address, r.district, r.city, r.uf);
        if (out.changes) added++; else existing++;
      });
    });
    const prices = await productCompetitorPrices(id);
    const filled = await fillMissing(id, prices, deps);
    res.json({ added, existing, ignored, filled, prices });
  });

  admin.delete('/products/:id/competitor-prices', async (req, res) => {
    const id = await productOr404(req.params.id);
    const out = await db.prepare('DELETE FROM product_competitor_prices WHERE product_id = ?').run(id);
    res.json({ deleted: out.changes });
  });

  admin.delete('/products/:id/competitor-prices/:priceId', async (req, res) => {
    const id = await productOr404(req.params.id);
    const out = await db.prepare('DELETE FROM product_competitor_prices WHERE product_id = ? AND id = ?').run(id, Number(req.params.priceId));
    if (!out.changes) throw new HttpError(404, 'Preço não encontrado');
    res.json({ ok: true });
  });
}

// ---------------------------------------------------------------------------
// API pública (outros sistemas, com a chave da empresa): preços da concorrência de vários produtos numa
// chamada só (conta uma consulta). Cada item vem pelo número do produto no Catálogo ou pelos códigos de
// barras; código desconhecido não cria cadastro pendente. Sempre exige a chave: são dados comerciais.
// ---------------------------------------------------------------------------

export const MAX_PUBLIC_ITEMS = 200;

const publicPrice = (r) => ({
  sold_at: r.sold_at, store_name: r.store_name, company_name: r.company_name, address: r.address, district: r.district,
  city: r.city, uf: r.uf, description: r.description, ncm: r.ncm, doc_number: r.doc_number, distance_km: r.distance_km,
  list_price: r.list_price, discount: r.discount, price: r.price,
});

async function activeProduct(item) {
  const id = Number(item?.product_id);
  if (Number.isInteger(id) && id > 0) {
    const p = await db.prepare('SELECT id FROM products WHERE id = ? AND active = 1').get(id);
    if (p) return p.id;
  }
  const codes = (Array.isArray(item?.barcodes) ? item.barcodes : []).map((c) => clean(c, 20).replace(/\D/g, '')).filter(Boolean).slice(0, 20);
  for (const code of codes) {
    const p = await db.prepare('SELECT p.id FROM products p JOIN barcodes b ON b.product_id = p.id WHERE b.code = ? AND p.active = 1').get(code);
    if (p) return p.id;
  }
  return null;
}

export function mountPublicCompetitorPrices(pub) {
  pub.post('/api/v1/competitor-prices', async (req, res) => {
    if (!req.company) throw new HttpError(401, 'Informe a chave de acesso da empresa (header X-Api-Key)');
    const list = req.body?.items;
    if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Informe a lista "items"');
    if (list.length > MAX_PUBLIC_ITEMS) throw new HttpError(400, `Máximo de ${MAX_PUBLIC_ITEMS} itens por vez`);
    const items = await mapSeries(list, async (item) => {
      const productId = await activeProduct(item);
      return {
        key: clean(item?.key, 100),
        product_id: productId,
        prices: productId ? (await productCompetitorPrices(productId)).map(publicPrice) : [],
      };
    });
    res.json({ items });
  });
}
