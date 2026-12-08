// Migração única da tributação para NCM × estado, com dados no formato antigo (roda na subida do servidor: não pode falhar).
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ROOT } from './helper.mjs';

let fails = 0;
const ok = (name, cond, info = '') => { console.log(`${cond ? 'OK   ' : 'FALHA'} ${name}${cond ? '' : ` — ${typeof info === 'string' ? info : JSON.stringify(info)}`}`); if (!cond) fails++; };
const schema = fs.readFileSync(path.join(ROOT, 'src', 'schema.sql'), 'utf8');
const db = await PGlite.create();
const q = async (sql, params) => (await db.query(sql, params)).rows;

await db.exec(schema); // banco novo: marca a migração sem fazer nada
ok('banco novo marca a migração', (await q("SELECT 1 FROM settings WHERE key = 'migracao_tributacao_ncm_uf'")).length === 1);

// Dados como estavam antes: tributação no NCM, regra geral (uf vazio), CEST no produto e exceções por produto
await db.exec(`
  DELETE FROM settings WHERE key = 'migracao_tributacao_ncm_uf';
  INSERT INTO ncm (id, code, description, cst_pis, pis_rate, cest, cbs_rate) VALUES (1, '30049069', 'Medicamentos', '01', '1.65', '', '0.9');
  INSERT INTO ncm (id, code, description) VALUES (2, '33049910', 'Cosméticos');
  INSERT INTO ncm (id, code, description) VALUES (3, '22021000', 'Sem nada');
  INSERT INTO ncm_rules (ncm_id, uf, class_id, icms_rate, cfop) VALUES (1, '', 0, '17', '5102');
  INSERT INTO ncm_rules (ncm_id, uf, class_id, icms_rate, pis_rate) VALUES (1, 'SP', 0, '18', '2');
  INSERT INTO products (id, name, ncm, cest) VALUES (1, 'A', '30049069', '1300100'), (2, 'B', '30049069', '1300100'), (3, 'C', '30049069', '1300200'),
    (4, 'D', '33049910', ''), (5, 'E', '33049910', '');
  INSERT INTO product_tax_uf (product_id, uf, cst_icms, icms_rate) VALUES (4, 'PR', '60', '0'), (5, 'PR', '60', ''), (1, 'SP', '40', '');
`);
await db.exec(schema);
const rules = await q('SELECT n.code, r.* FROM ncm_rules r JOIN ncm n ON n.id = r.ncm_id ORDER BY n.code, r.uf');
const r = (code, uf) => rules.find((x) => x.code === code && x.uf === uf);
ok('NCM com dados ganha os 27 estados', rules.filter((x) => x.code === '30049069').length === 27, rules.filter((x) => x.code === '30049069').length);
ok('regra "todos os estados" sai', !rules.some((x) => x.uf === ''));
ok('estado sem regra recebe a regra geral e o NCM', r('30049069', 'AC').icms_rate === '17' && r('30049069', 'AC').cfop === '5102' && r('30049069', 'AC').pis_rate === '1.65' && r('30049069', 'AC').cbs_rate === '0.9', r('30049069', 'AC'));
ok('regra do estado continua valendo', r('30049069', 'SP').icms_rate === '18' && r('30049069', 'SP').pis_rate === '2' && r('30049069', 'SP').cst_pis === '01', r('30049069', 'SP'));
ok('CEST mais comum dos produtos', r('30049069', 'RS').cest === '1300100', r('30049069', 'RS').cest);
ok('exceção vira valor do estado só onde estava vazio', r('30049069', 'SP').cst_icms === '40' && r('33049910', 'PR').cst_icms === '60' && r('33049910', 'PR').icms_rate === '0', [r('30049069', 'SP').cst_icms, r('33049910', 'PR')]);
ok('estado sem nenhum valor não fica', !r('33049910', 'SP') && rules.filter((x) => x.code === '33049910').length === 1, rules.filter((x) => x.code === '33049910').map((x) => x.uf));
ok('NCM sem dados não ganha regra', !rules.some((x) => x.code === '22021000'));
ok('dados antigos ficam guardados', (await q("SELECT cest FROM products WHERE id = 3"))[0].cest === '1300200' && (await q('SELECT COUNT(*)::int AS n FROM product_tax_uf'))[0].n === 3);

// Roda de novo (cada subida): não refaz, mesmo se alguém apagou um valor
await db.exec("UPDATE ncm_rules SET cest = '' WHERE uf = 'RS'");
await db.exec(schema);
ok('não roda de novo', (await q("SELECT r.cest FROM ncm_rules r JOIN ncm n ON n.id = r.ncm_id WHERE n.code = '30049069' AND r.uf = 'RS'"))[0].cest === '');

await db.close();
console.log(fails ? `\n${fails} falha(s)` : '\nTudo certo.');
process.exit(fails ? 1 : 0);
