// Revisa os preços da concorrência já gravados com as mesmas regras da importação (auditPrices):
// cada colagem (produto + horário da gravação) inconsistente é apagada inteira.
// Uso (no servidor, com DATABASE_URL):
//   node scripts/limpar-precos-concorrencia.mjs            só mostra o que seria apagado
//   node scripts/limpar-precos-concorrencia.mjs --aplicar  apaga e guarda uma cópia em DATA_DIR
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, tx } from '../src/db.js';
import { auditPrices } from '../src/competitor-prices.js';

const apply = process.argv.includes('--aplicar');
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

const rows = await db.prepare(`SELECT c.*, p.name AS product_name, p.ncm AS product_ncm
  FROM product_competitor_prices c JOIN products p ON p.id = c.product_id ORDER BY c.product_id, c.created_at, c.id`).all();
const batches = new Map();
for (const r of rows) {
  const k = `${r.product_id}|${r.created_at}`;
  if (!batches.has(k)) batches.set(k, []);
  batches.get(k).push(r);
}

const bad = [];
for (const list of batches.values()) {
  const reasons = auditPrices(list);
  if (reasons.length) bad.push({ list, reasons });
}
const toDelete = bad.flatMap((b) => b.list);
const products = new Set(toDelete.map((r) => r.product_id));
console.log(`${rows.length} vendas em ${batches.size} colagem(ns); inconsistentes: ${bad.length} colagem(ns), ${toDelete.length} vendas de ${products.size} produto(s).`);
for (const b of bad.slice(0, 15)) console.log(`  #${b.list[0].product_id} ${b.list[0].product_name} (${b.list.length} vendas): ${b.reasons.join('; ')}`);
if (bad.length > 15) console.log(`  … e mais ${bad.length - 15}`);

// Nome ou NCM do produto que veio dessas vendas (preenchimento automático) precisa ser conferido
const review = [];
for (const b of bad) {
  const p = b.list[0];
  const fromName = b.list.some((r) => r.description && norm(r.description) === norm(p.product_name));
  const fromNcm = p.product_ncm && b.list.some((r) => r.ncm === p.product_ncm);
  if (fromName || fromNcm) review.push(`  #${p.product_id} ${p.product_name} / NCM ${p.product_ncm || '-'}${fromName ? ' (nome veio das vendas)' : ''}${fromNcm ? ' (NCM veio das vendas)' : ''}`);
}
console.log(`Produtos com nome/NCM vindos dessas vendas (conferir): ${review.length}`);
review.forEach((l) => console.log(l));

if (!apply) {
  console.log('Simulação: nada foi apagado. Rode com --aplicar para apagar.');
} else if (toDelete.length) {
  const file = path.join(DATA_DIR, `backup-precos-concorrencia-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(toDelete));
  let deleted = 0;
  await tx(async () => {
    for (let i = 0; i < toDelete.length; i += 500) {
      const ids = toDelete.slice(i, i + 500).map((r) => Number(r.id));
      deleted += (await db.prepare(`DELETE FROM product_competitor_prices WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids)).changes;
    }
  });
  console.log(`Apagadas ${deleted} vendas. Cópia: ${file}`);
}
process.exit(0);
