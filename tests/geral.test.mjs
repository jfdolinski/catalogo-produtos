// Passa por todas as áreas do sistema contra o PostgreSQL: cadastro, imagens, mesclagem, painel, API pública,
// usuários, empresas e cobrança, NCM e tributação, DCB e planilhas. Uso: node tests/geral.test.mjs
import crypto from 'node:crypto';
import { startStack, checker, gtin } from './helper.mjs';

const { ok, failures } = checker();
const st = await startStack();
const { api, upload, base, sql } = st;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const big = (b) => Buffer.concat([b, Buffer.alloc(200)]); // o servidor recusa arquivo com menos de 100 bytes

try {
  // ---- Produtos
  const A = gtin('789100000101'); const B = gtin('789100000102'); const C = gtin('789100000103');
  const p1 = await api('POST', '/api/admin/products', { name: 'Dipirona 500mg', brand: 'Marca X', sku: 'SKU-1', ncm: '3004.90.69', barcodes: [A], tax_origin: '0' });
  ok('cria produto', p1.s === 201 && p1.b.id && p1.b.ncm === '30049069' && p1.b.barcodes[0].code === A, p1.b.error ?? '');
  const p2 = await api('POST', '/api/admin/products', { name: 'Paracetamol 750mg', barcodes: [B] });
  ok('SKU repetido é recusado', (await api('POST', '/api/admin/products', { name: 'X', sku: 'SKU-1' })).s === 409);
  ok('código de outro produto é recusado', (await api('PUT', `/api/admin/products/${p2.b.id}`, { barcodes: [A] })).s === 409);
  ok('id inválido responde 400/404', [400, 404].includes((await api('GET', '/api/admin/products/abc')).s));
  ok('produto inexistente 404', (await api('GET', '/api/admin/products/999999')).s === 404);
  const upd = await api('PUT', `/api/admin/products/${p1.b.id}`, { name: 'Dipirona 500mg c/10', cbs_rate: '8,8', description: 'Linha 1\nLinha 2' });
  // Tributação não fica no produto: campo fiscal enviado é ignorado
  ok('atualiza produto', upd.s === 200 && upd.b.name === 'Dipirona 500mg C/10' && !('cbs_rate' in upd.b) && !('cest' in upd.b) && !!upd.b.field_dates.name, upd.b.error ?? '');
  const addBc = await api('POST', `/api/admin/products/${p1.b.id}/barcodes`, { code: C });
  ok('inclui código de barras', addBc.s === 201 && addBc.b.barcodes.length === 2);
  const delBc = await api('DELETE', `/api/admin/barcodes/${addBc.b.barcodes.find((b) => b.code === C).id}`);
  ok('exclui código de barras', delBc.s === 200 && delBc.b.barcodes.length === 1);

  // ---- Imagens
  const up = await upload(`/api/admin/products/${p1.b.id}/images`, [['images', 'a.png', big(PNG)], ['images', 'b.png', big(PNG)]]);
  ok('envia imagens', up.s === 201 && up.b.images.length === 2 && !up.b.images[0].placeholder, up.b.error ?? up.s);
  const ids = up.b.images.map((i) => i.id);
  const ord = await api('PUT', `/api/admin/products/${p1.b.id}/images/order`, { ids: [ids[1], ids[0]] });
  ok('reordena imagens', ord.s === 200 && ord.b.images[0].id === ids[1], ord.b.error ?? '');
  const img = await fetch(`${base}/img/${A}`, { redirect: 'manual' });
  ok('/img com foto vai para o arquivo', img.status === 302 && img.headers.get('location').startsWith('/files/'));
  const file = await fetch(base + img.headers.get('location'));
  ok('arquivo servido', file.ok && file.headers.get('content-type') === 'image/png');
  const noImg = await fetch(`${base}/img/${B}`, { redirect: 'manual' });
  ok('/img sem foto vai para a imagem padrão', noImg.status === 302 && noImg.headers.get('location').startsWith('/padrao/'));
  const delImg = await api('DELETE', `/api/admin/images/${ids[0]}`);
  ok('exclui imagem', delImg.s === 200 && delImg.b.images.length === 1, delImg.b.error ?? delImg.s);

  // ---- API pública e cadastro automático
  const pub = await (await fetch(`${base}/api/v1/barcodes/${A}`)).json();
  ok('consulta pública por código', pub.id === p1.b.id && pub.main_image?.includes('/files/'));
  const D = gtin('789100000104');
  const auto = await fetch(`${base}/api/v1/barcodes/${D}?origem=Empresa%20Teste`);
  const autoBody = await auto.json();
  ok('código desconhecido vira cadastro provisório', auto.ok && autoBody.name.startsWith('PRODUTO NÃO CADASTRADO') && autoBody.pending === true, autoBody);
  await fetch(`${base}/api/v1/barcodes/${D}?origem=Empresa%20Teste`);
  const pend = await api('GET', '/api/admin/pending');
  ok('lista de pendentes conta as consultas', pend.b.items.find((r) => r.code === D)?.request_count === 2, pend.b.items[0]);
  const list = await (await fetch(`${base}/api/v1/products?limit=2&page=1`)).json();
  ok('lista pública paginada', list.total === 3 && list.items.length === 2);
  const tax = await (await fetch(`${base}/api/v1/products/${p1.b.id}/tax?uf=SP`)).json();
  ok('tributação pública (NCM ainda sem cadastro)', tax.uf === 'SP' && tax.ncm.code === '30049069' && !tax.ncm.registered && tax.tax_origin === '0' && !Object.keys(tax.values).length, tax);
  const cons = await (await fetch(`${base}/api/consulta?q=dipirona`)).json();
  ok('consulta da tela pública (sem diferenciar maiúsculas)', cons.total === 1, cons);
  const cat = await fetch(`${base}/api/v1/catalog.json`, { headers: { 'Accept-Encoding': 'gzip' } });
  const catBody = await cat.json(); // o fetch já descomprime
  ok('catálogo completo', cat.ok && cat.headers.get('content-encoding') === 'gzip' && catBody.total === 3 && catBody.items[0].name.localeCompare(catBody.items[1].name, 'pt-BR', { sensitivity: 'base' }) <= 0);
  const csv = await (await fetch(`${base}/api/v1/catalog.csv`)).text();
  ok('catálogo CSV', csv.split('\r\n').length === 4);

  // ---- Painel
  const dash = await api('GET', '/api/admin/dashboard');
  ok('dashboard', dash.s === 200 && dash.b.products.total === 3 && dash.b.products.pending === 1 && dash.b.products.created_today === 3 && dash.b.lookups.today >= 3, dash.b.products);
  ok('dashboard: conexão do dia', dash.b.lookups.sources.some((s) => s.source === 'Empresa Teste' && s.today === 2), dash.b.lookups.sources);
  ok('dashboard por período', (await api('GET', '/api/admin/dashboard?de=2020-01-01&ate=2020-01-31')).b.lookups.sources.length === 0);
  ok('dashboard recusa data inválida', (await api('GET', '/api/admin/dashboard?de=2026-02-31')).s === 400);
  ok('resumo', (await api('GET', '/api/admin/summary')).b.total === 3);
  for (const f of ['pending', 'overdue', 'due_today', 'due_week', 'created_today', 'updated_today', 'no_image', 'inactive', 'no_ncm', 'ncm_unregistered', 'provisional']) {
    const r = await api('GET', `/api/admin/products?limit=5&${f}=1`);
    ok(`filtro ${f}`, r.s === 200 && typeof r.b.total === 'number', r.b.error ?? r.b.total);
  }
  ok('busca por texto', (await api('GET', '/api/admin/products?q=PARACETAMOL')).b.total === 1);
  ok('ids da fila', (await api('GET', '/api/admin/product-ids?pending=1&order=requests')).b.ids.length === 1);
  const names = await api('GET', '/api/admin/product-names?sort=code&dir=desc');
  ok('planilha de nomes', names.s === 200 && names.b.total === 3 && names.b.items[0].code === D, names.b.items?.[0]);
  const bulk = await api('POST', '/api/admin/bulk', { ids: [p1.b.id, p2.b.id], set: { brand: 'Nova Marca' } });
  ok('edição em massa', bulk.s === 200 && (await api('GET', `/api/admin/products/${p2.b.id}`)).b.brand === 'Nova Marca', bulk.b);
  const res = await api('POST', `/api/admin/products/${autoBody.id}/resolve`);
  ok('tira da lista de pendentes', res.s === 200 && !res.b.pending);

  // ---- Mesclagem
  const merge = await api('POST', '/api/admin/merge', { ids: [p1.b.id, p2.b.id] });
  ok('mescla produtos', merge.s === 200 && merge.b.product.barcodes.length === 2 && merge.b.merged[0] === p2.b.id, merge.b.error ?? '');
  ok('mesclado sai do catálogo', (await api('GET', `/api/admin/products/${p2.b.id}`)).s === 404);
  ok('histórico da mesclagem', (await api('GET', `/api/admin/products/${p1.b.id}`)).b.merges.length === 1);

  // ---- Parâmetros
  const setg = await api('PUT', '/api/admin/settings', { prazo_cadastro_dias: 90, cnpja_token: 'abc', imagem_padrao: 3 });
  ok('grava parâmetros', setg.s === 200 && setg.b.prazo_cadastro_dias === 90 && setg.b.cnpja_token_set === true && !('cnpja_token' in setg.b), setg.b);
  const noImg2 = await fetch(`${base}/img/${D}`, { redirect: 'manual' });
  ok('parâmetro vale na hora (imagem padrão 3)', noImg2.headers.get('location') === '/padrao/3.png', noImg2.headers.get('location'));

  // ---- Usuários e login
  const pwd = 'senha-de-teste-123';
  const u = await api('POST', '/api/admin/users', { name: 'Maria', login: 'Maria.Silva', password: pwd, permissions: ['ncm'] });
  ok('cria usuário (login em minúsculas)', u.s === 201 && u.b.login === 'maria.silva', u.b);
  ok('login repetido recusado', (await api('POST', '/api/admin/users', { name: 'X', login: 'maria.silva', password: pwd })).s === 409);
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'MARIA.SILVA', password: pwd }) });
  const { token } = await login.json();
  ok('login sem diferenciar maiúsculas', login.status === 200 && !!token);
  const as = (url) => fetch(base + url, { headers: { Authorization: `Bearer ${token}` } });
  ok('permissão concedida', (await as('/api/admin/ncm')).status === 200);
  ok('permissão negada', (await as('/api/admin/products')).status === 403);
  await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  ok('sair encerra a sessão', (await as('/api/admin/me')).status === 401);
  ok('senha errada', (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'maria.silva', password: 'errada' }) })).status === 401);

  // ---- Empresas, chave, consumo e cobrança
  const plan = await api('POST', '/api/admin/plans', { name: 'Básico', monthly: '99,90', included: 1, extra_price: '0,05' });
  ok('cria plano', plan.s === 201 && plan.b.monthly === 99.9, plan.b);
  const co = await api('POST', '/api/admin/companies', { cnpj: '33000167000101', razao_social: 'Empresa Teste SA', plan_id: plan.b.id });
  ok('cria empresa', co.s === 201 && co.b.plan?.name === 'Básico', co.b.error ?? '');
  // Link do Menor Preço na cidade da empresa do usuário logado
  const localDe = async () => {
    const t = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'maria.silva', password: pwd }) })).json()).token;
    return (await (await fetch(`${base}/api/admin/check`, { headers: { Authorization: `Bearer ${t}` } })).json()).user?.price_local;
  };
  ok('sem empresa: Menor Preço em Curitiba', (await localDe())?.local === '6gkzqf9vb');
  await sql(`UPDATE users SET company_id = ${co.b.id} WHERE login = 'maria.silva'`);
  await sql(`UPDATE companies SET municipio = 'SAO JOSE DOS PINHAIS', uf = 'PR' WHERE id = ${co.b.id}`);
  const sjp = await localDe();
  ok('empresa no Paraná: cidade dela', sjp?.city === 'São José dos Pinhais' && /^6g[0-9a-z]{7}$/.test(sjp.local) && sjp.local !== '6gkzqf9vb', sjp);
  await sql(`UPDATE companies SET municipio = 'Londrina' WHERE id = ${co.b.id}`);
  const lg = await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'maria.silva', password: pwd }) })).json();
  ok('login já traz a cidade', lg.user?.price_local?.city === 'Londrina', lg.user?.price_local);
  ok('outra cidade, outro ponto', (await localDe())?.city === 'Londrina' && (await localDe()).local !== sjp.local);
  await sql(`UPDATE companies SET municipio = 'São Paulo', uf = 'SP' WHERE id = ${co.b.id}`);
  ok('fora do Paraná: Curitiba', (await localDe())?.local === '6gkzqf9vb');
  ok('token de administração: Curitiba', (await api('GET', '/api/admin/check')).b.user?.price_local?.city === 'Curitiba');
  await sql(`UPDATE users SET company_id = NULL WHERE login = 'maria.silva'`);
  await sql(`UPDATE companies SET municipio = '', uf = '' WHERE id = ${co.b.id}`);
  const KEYS = `/api/admin/companies/${co.b.id}/api-keys`;
  const newKey = async (name) => (await api('POST', KEYS, { name })).b;
  const { api_key: key } = await newKey('PDV');
  const site = await newKey('Site');
  const siteId = site.company.api_keys.find((k) => k.name === 'Site').id;
  ok('chave sem nome recusada', (await api('POST', KEYS, {})).s === 400);
  ok('nome de chave repetido recusado', (await api('POST', KEYS, { name: 'pdv' })).s === 409);
  ok('hash da chave não aparece', !/hash/.test(JSON.stringify(site)), site);
  const useKey = async (k) => (await fetch(`${base}/api/v1/categories`, { headers: { 'X-Api-Key': k } })).status;
  ok('renomeia a chave', (await api('PUT', `${KEYS}/${siteId}`, { name: 'Loja virtual' })).b.api_keys[1].name === 'Loja virtual');
  // Chave do tempo em que havia uma só por empresa: continua valendo depois de atualizar, e revogada não volta
  const oldKey = 'cat_chave_antiga_de_teste';
  await sql(`UPDATE companies SET api_key_hash = '${crypto.createHash('sha256').update(oldKey).digest('hex')}', api_key_prefix = 'cat_chave_' WHERE id = ${co.b.id}`);
  await st.restart();
  const oldRow = (await api('GET', `/api/admin/companies/${co.b.id}`)).b.api_keys.find((k) => k.name === 'Chave principal');
  ok('chave antiga continua valendo', await useKey(oldKey) === 200 && !!oldRow, oldRow);
  await api('DELETE', `${KEYS}/${oldRow.id}`);
  await st.restart();
  ok('chave antiga revogada não volta', await useKey(oldKey) === 401);
  ok('chave de outra empresa não é alterada', (await api('DELETE', `/api/admin/companies/999999/api-keys/${siteId}`)).s === 404);
  ok('as duas chaves valem', await useKey(key) === 200 && await useKey(site.api_key) === 200);
  await api('DELETE', `${KEYS}/${siteId}`);
  ok('revogar uma não afeta a outra', await useKey(site.api_key) === 401 && await useKey(key) === 200);
  await sql(`DELETE FROM company_usage WHERE company_id = ${co.b.id}`);
  for (let i = 0; i < 3; i++) await fetch(`${base}/api/v1/barcodes/${A}?chave=${key}`);
  const co2 = (await api('GET', `/api/admin/companies/${co.b.id}`)).b;
  ok('consumo da empresa pela chave', co2.usage_today === 3 && co2.usage_month === 3 && co2.api_keys.length === 1 && co2.api_keys[0].hits === 5 && !!co2.api_keys[0].last_used_at, [co2.usage_today, co2.usage_month]);
  const period = new Date().toLocaleDateString('sv-SE').slice(0, 7);
  const gen = await api('POST', '/api/admin/invoices/generate', { period });
  const bill = (await api('GET', `/api/admin/billing?period=${period}`)).b;
  const inv = bill.items[0].invoice;
  ok('gera fatura com excedente', gen.b.created === 1 && inv.usage === 3 && inv.extra_usage === 2 && inv.total === 100, [gen.b, inv?.total]);
  const paid = await api('PUT', `/api/admin/invoices/${inv.id}`, { status: 'paga' });
  ok('baixa da fatura', paid.b.status === 'paga' && !!paid.b.paid_at);
  ok('fatura paga não exclui', (await api('DELETE', `/api/admin/invoices/${inv.id}`)).s === 409);
  ok('empresa com fatura não exclui', (await api('DELETE', `/api/admin/companies/${co.b.id}`)).s === 409);
  ok('conexão com nome da empresa', (await api('GET', '/api/admin/dashboard')).b.lookups.sources.some((s) => s.source === 'Empresa Teste SA'));

  // ---- Usuário de empresa: Dashboard e Atualização só com o que a empresa trouxe; o que altera vale para todos
  const coB = await api('POST', '/api/admin/companies', { cnpj: '11222333000181', razao_social: 'Outra Empresa Ltda' });
  const keyB = (await api('POST', `/api/admin/companies/${coB.b.id}/api-keys`, { name: 'PDV' })).b.api_key;
  const codeB = gtin('789100000119');
  const autoB = await (await fetch(`${base}/api/v1/barcodes/${codeB}?chave=${keyB}`)).json(); // a outra empresa cadastra um produto
  const loginAs = async (login) => (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login, password: pwd }) })).json()).token;
  const asUser = (tok) => async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { s: r.status, b: r.status === 204 ? null : await r.json().catch(() => null) };
  };
  const ana = await api('POST', '/api/admin/users', { name: 'Ana', login: 'ana.empresa', password: pwd, is_admin: true, company_id: co.b.id });
  ok('Plataforma cadastra usuário na empresa', ana.s === 201 && ana.b.company_id === co.b.id && ana.b.company_name === 'Empresa Teste SA', ana.b);
  ok('empresa inexistente recusada', (await api('POST', '/api/admin/users', { name: 'X', login: 'x.y', password: pwd, company_id: 999999 })).s === 400);
  const asAna = asUser(await loginAs('ana.empresa'));
  const me = (await asAna('GET', '/api/admin/check')).b.user;
  ok('administrador da empresa: só os módulos de empresa', me.company_id === co.b.id && !me.platform
    && [...me.permissions].sort().join() === 'atualizacao,dashboard,empresas,produtos,usuarios', me);
  const dashA = (await asAna('GET', '/api/admin/dashboard')).b;
  ok('dashboard da empresa: só os produtos dela', dashA.products.total === 1 && dashA.scope?.company_id === co.b.id, dashA.products);
  ok('dashboard da empresa: só as conexões dela', dashA.lookups.sources.length > 0 && dashA.lookups.sources.every((s) => s.source === 'Empresa Teste SA'), dashA.lookups.sources);
  const allTotal = (await api('GET', '/api/admin/summary')).b.total;
  ok('Plataforma continua vendo tudo', allTotal > 1 && (await api('GET', '/api/admin/dashboard')).b.products.total === allTotal, allTotal);
  ok('fila da empresa: só os produtos dela', JSON.stringify((await asAna('GET', '/api/admin/product-ids')).b.ids) === JSON.stringify([p1.b.id]));
  ok('pendentes da outra empresa não aparecem', (await asAna('GET', '/api/admin/product-ids?pending=1&order=requests')).b.ids.length === 0
    && (await asAna('GET', '/api/admin/pending')).b.items.length === 0);
  const asB = asUser(await (async () => {
    await api('POST', '/api/admin/users', { name: 'Beto', login: 'beto.outra', password: pwd, permissions: ['atualizacao', 'parametros'], company_id: coB.b.id });
    return loginAs('beto.outra');
  })());
  ok('a outra empresa vê o pendente dela', JSON.stringify((await asB('GET', '/api/admin/product-ids?pending=1&order=requests')).b.ids) === JSON.stringify([autoB.id]));
  ok('módulo da Plataforma não vale para usuário de empresa', (await asB('GET', '/api/admin/settings')).s === 403);
  const anaProd = await asAna('POST', '/api/admin/products', { name: 'Produto da Ana' });
  ok('cadastro da empresa entra na fila dela', anaProd.s === 201 && (await asAna('GET', '/api/admin/product-ids')).b.ids.includes(anaProd.b.id));
  const edited = await asAna('PUT', `/api/admin/products/${autoB.id}`, { name: 'Nome Dado Pela Ana' });
  ok('alteração da empresa vale para todos', edited.s === 200 && (await api('GET', `/api/admin/products/${autoB.id}`)).b.name === 'Nome Dado Pela Ana');
  ok('origem das consultas escondida da empresa', (await asAna('GET', `/api/admin/products/${autoB.id}`)).b.requests.every((r) => !('last_source' in r))
    && (await api('GET', `/api/admin/products/${autoB.id}`)).b.requests[0].last_source === 'Outra Empresa Ltda');
  ok('mesclagem leva a empresa junto', (await api('POST', '/api/admin/merge', { ids: [anaProd.b.id, autoB.id] })).s === 200
    && (await asB('GET', '/api/admin/product-ids')).b.ids.includes(anaProd.b.id));
  for (const [m, url, why] of [['GET', '/api/admin/settings', 'parâmetros'], ['GET', '/api/admin/plans', 'planos'], ['GET', '/api/admin/billing', 'cobrança'],
    ['GET', `/api/admin/invoices/${inv.id}`, 'fatura'], ['GET', '/api/admin/app-audit', 'auditoria'], ['GET', '/api/admin/text-cleanup', 'limpeza'],
    ['PUT', `/api/admin/companies/${co.b.id}`, 'alterar a própria empresa'], ['POST', `/api/admin/companies/${co.b.id}/api-keys`, 'criar chave'], ['GET', '/api/admin/cnpj/33000167000101', 'CNPJ']]) {
    ok(`empresa sem acesso: ${why}`, (await asAna(m, url, m === 'GET' ? undefined : { name: 'x' })).s === 403);
  }
  const coList = (await asAna('GET', '/api/admin/companies')).b.items;
  ok('empresa vê só a própria empresa', coList.length === 1 && coList[0].id === co.b.id && (await asAna('GET', `/api/admin/companies/${co.b.id}`)).s === 200);
  ok('empresa não abre outra empresa', (await asAna('GET', `/api/admin/companies/${coB.b.id}`)).s === 404);
  const usA = (await asAna('GET', '/api/admin/users')).b;
  ok('empresa vê só os próprios usuários', usA.items.length === 1 && usA.items[0].login === 'ana.empresa' && usA.companies.length === 0 && !('parametros' in usA.modules), usA.items.map((x) => x.login));
  const carla = await asAna('POST', '/api/admin/users', { name: 'Carla', login: 'carla.empresa', password: pwd, permissions: ['atualizacao', 'ncm'], company_id: coB.b.id });
  ok('empresa cadastra só na própria empresa e com módulos de empresa', carla.s === 201 && carla.b.company_id === co.b.id && carla.b.permissions.join() === 'atualizacao', carla.b);
  const maria = (await api('GET', '/api/admin/users')).b.items.find((x) => x.login === 'maria.silva');
  ok('empresa não altera usuário de fora', (await asAna('PUT', `/api/admin/users/${maria.id}`, { name: 'X' })).s === 404
    && (await asAna('DELETE', `/api/admin/users/${maria.id}`)).s === 404 && (await asAna('GET', `/api/admin/users/${maria.id}/devices`)).s === 404);
  ok('não troca a própria empresa', (await asAna('PUT', `/api/admin/users/${ana.b.id}`, { company_id: null })).b?.company_id === co.b.id);
  ok('empresa com usuários não exclui', (await api('DELETE', `/api/admin/companies/${coB.b.id}`)).s === 409);
  const moved = await api('PUT', `/api/admin/users/${carla.b.id}`, { company_id: null });
  ok('Plataforma passa usuário para a Plataforma', moved.s === 200 && moved.b.company_id === null, moved.b);
  ok('empresa vê a tributação na aba do produto', (await asAna('POST', '/api/admin/tax/resolve', { ncm: '30049069' })).s === 200);
  for (const login of ['ana.empresa', 'beto.outra', 'carla.empresa']) {
    const x = (await api('GET', '/api/admin/users')).b.items.find((y) => y.login === login);
    await api('DELETE', `/api/admin/users/${x.id}`);
  }
  await api('DELETE', `/api/admin/products/${anaProd.b.id}`);
  ok('empresa sem usuários exclui', (await api('DELETE', `/api/admin/companies/${coB.b.id}`)).s === 204);

  // ---- NCM e tributação por estado (o NCM não tem tributação própria)
  const ncm = await api('POST', '/api/admin/ncm', { code: '30049069', description: 'Medicamentos', cst_pis: '01', pis_rate: '1,65' });
  ok('cria NCM (sem tributação própria)', ncm.s === 201 && !('cst_pis' in ncm.b) && ncm.b.products === 1, ncm.b);
  ok('regra sem estado recusada', (await api('POST', `/api/admin/ncm/${ncm.b.id}/rules`, { ufs: [''], icms_rate: '18' })).s === 400);
  const rules = await api('POST', `/api/admin/ncm/${ncm.b.id}/rules`, { ufs: ['SP', 'RJ'], icms_rate: '18', cfop: '5102', cest: '13.001.00' });
  ok('preenche vários estados', rules.s === 201 && rules.b.rule_list.length === 2 && rules.b.rule_list[0].cest === '1300100', rules.b.error ?? rules.b);
  const all = await api('POST', `/api/admin/ncm/${ncm.b.id}/rules`, { ufs: ['*'], cst_pis: '01', pis_rate: '1,65' });
  ok('preenche os 27 sem apagar o resto', all.s === 201 && all.b.rule_list.length === 27 && all.b.rule_list.find((r) => r.uf === 'SP').icms_rate === '18'
    && all.b.rule_list.find((r) => r.uf === 'AC').icms_rate === '', all.b.error ?? '');
  const spRule = all.b.rule_list.find((r) => r.uf === 'SP');
  await api('PUT', `/api/admin/ncm/rules/${spRule.id}`, { icms_rate: '19,5' });
  const resolved = await api('POST', '/api/admin/tax/resolve', { ncm: '30049069', uf: 'SP' });
  ok('tributação do NCM no estado', resolved.b.values.icms_rate === '19.5' && resolved.b.values.pis_rate === '1.65' && resolved.b.values.cest === '1300100', resolved.b.values);
  const allStates = await api('POST', '/api/admin/tax/resolve', { ncm: '30049069' });
  ok('aba Tributação: todos os estados', allStates.b.states.length === 27 && allStates.b.missing_ufs.length === 0, allStates.b.missing_ufs);
  const ptax = await (await fetch(`${base}/api/v1/products/${p1.b.id}/tax?uf=SP`)).json();
  ok('tributação pública do produto vem do NCM', ptax.values.icms_rate === '19.5' && ptax.tax_origin === '0', ptax.values);
  const dl = await (await fetch(`${base}/api/v1/ncm`)).json();
  ok('ERP baixa NCM com as regras por estado', dl.items.find((n) => n.code === '30049069')?.states.SP.icms_rate === '19.5' && dl.fields.includes('cbs_rate'), dl.total);
  const dlSp = await (await fetch(`${base}/api/v1/ncm?uf=SP`)).json();
  ok('download de um estado', Object.keys(dlSp.items.find((n) => n.code === '30049069').states).join() === 'SP');
  const ncmCsvText = await (await fetch(`${base}/api/v1/ncm.csv`)).text();
  ok('download em CSV (uma linha por NCM e estado)', ncmCsvText.includes('"30049069";"Medicamentos";"SP";"1300100"') && ncmCsvText.split('\r\n').length > 27, ncmCsvText.slice(0, 200));
  ok('ERP baixa NBS', Array.isArray((await (await fetch(`${base}/api/v1/nbs`)).json()).items));
  const ncmList = await api('GET', '/api/admin/ncm?q=medic');
  ok('lista de NCM com contagens', ncmList.b.total === 1 && ncmList.b.items[0].rules === 27 && ncmList.b.items[0].products === 1, ncmList.b.items[0]);
  ok('NCM em uso não exclui', (await api('DELETE', `/api/admin/ncm/${ncm.b.id}`)).s === 409);

  // ---- DCB e princípios ativos
  const dcb = await api('POST', '/api/admin/dcb', { name: 'Dipirona monoidratada', code: '03121', cas: '5907-38-0' });
  ok('cria DCB', dcb.s === 201, dcb.b.error ?? '');
  ok('DCB repetida recusada', (await api('POST', '/api/admin/dcb', { name: 'DIPIRONA MONOIDRATADA' })).s === 409);
  const withDcb = await api('PUT', `/api/admin/products/${p1.b.id}`, { dcb: [{ id: dcb.b.id, concentration: '500 mg' }] });
  ok('vincula princípio ativo', withDcb.s === 200 && withDcb.b.actives[0].concentration === '500 mg', withDcb.b.error ?? withDcb.b.actives);
  ok('busca por princípio ativo', (await api('GET', '/api/admin/products?q=monoidratada')).b.total === 1);
  const dcbCsv = 'nome;numero;cas\nDipirona monoidratada;03121;5907-38-0\nIbuprofeno;04766;15687-27-1\nIbuprofeno;04766;15687-27-1\n';
  const dpv = await upload('/api/admin/dcb/import/preview', [['file', 'd.csv', dcbCsv]]);
  ok('prévia de DCB', dpv.s === 200 && dpv.b.summary.create === 1 && dpv.b.summary.unchanged === 2, dpv.b.summary ?? dpv.b);
  const dap = await api('POST', '/api/admin/dcb/import/apply', { rows: dpv.b.rows });
  ok('importa DCB', dap.s === 200 && (await api('GET', '/api/admin/dcb?q=ibupro')).b.total === 1, dap.b);

  // ---- Controle sanitário fica na DCB; o produto herda o mais restritivo dos princípios ativos
  const ibu = (await api('GET', '/api/admin/dcb?q=ibupro')).b.items[0];
  ok('controle inválido recusado', (await api('PUT', `/api/admin/dcb/${dcb.b.id}`, { controlled: 'Z9' })).s === 400);
  const ctl = await api('PUT', `/api/admin/dcb/${dcb.b.id}`, { controlled: 'B1', stripe: 'Tarja preta' });
  ok('DCB com controle', ctl.s === 200 && ctl.b.controlled === 'B1' && ctl.b.stripe === 'Tarja preta', ctl.b);
  await api('PUT', `/api/admin/dcb/${ibu.id}`, { stripe: 'Tarja vermelha' });
  ok('só controladas', (await api('GET', '/api/admin/dcb?controlled=1')).b.total === 2);
  const med = await api('PUT', `/api/admin/products/${p1.b.id}`, { is_medicine: true, med_controlled: 'A1', med_stripe: 'Sem tarja (isento de prescrição)',
    dcb: [{ id: ibu.id, concentration: '200 mg' }, { id: dcb.b.id, concentration: '500 mg' }] });
  ok('produto herda o controle da DCB (e ignora o enviado)', med.s === 200 && med.b.med_controlled === 'B1' && med.b.med_stripe === 'Tarja preta'
    && med.b.actives[1].controlled === 'B1' && !('med_type' in med.b), [med.b.error, med.b.med_controlled, med.b.med_stripe]);

  // Edição em massa: medicamento e princípios ativos
  const m1 = (await api('POST', '/api/admin/products', { name: 'Massa um', is_medicine: true, dcb: [{ id: dcb.b.id, concentration: '1 g' }] })).b.id;
  const m2 = (await api('POST', '/api/admin/products', { name: 'Massa dois' })).b.id;
  const get = async (id) => (await api('GET', `/api/admin/products/${id}`)).b;
  const activesText = (p) => p.actives.map((a) => `${a.id}:${a.concentration}`).join();
  const bm = await api('POST', '/api/admin/bulk', { ids: [m1, m2], set: { is_medicine: true, dcb: [{ id: dcb.b.id }, { id: ibu.id, concentration: '200 mg' }] } });
  const [b1, b2] = [await get(m1), await get(m2)];
  ok('em massa: medicamento e princípios ativos', bm.s === 200 && bm.b.changed === 2 && b2.is_medicine && b2.med_controlled === 'B1' && activesText(b2) === `${dcb.b.id}:,${ibu.id}:200 mg`, [bm.b, activesText(b2)]);
  ok('em massa: concentração em branco mantém a do produto', activesText(b1) === `${dcb.b.id}:1 g,${ibu.id}:200 mg`, activesText(b1));
  const bad = await api('POST', '/api/admin/bulk', { ids: [m1, m2], set: { is_medicine: false, dcb: [{ id: 999999 }] } });
  ok('em massa: DCB inexistente não altera nada', bad.s === 400 && (await get(m1)).is_medicine && activesText(await get(m1)) === activesText(b1), bad.b);
  ok('em massa: só DCB, já igual, não conta como alterado', (await api('POST', '/api/admin/bulk', { ids: [m1], set: { dcb: [{ id: dcb.b.id }, { id: ibu.id }] } })).b.changed === 0);
  await api('POST', '/api/admin/bulk', { ids: [m1, m2], set: { dcb: [] } });
  ok('em massa: lista vazia apaga', !(await get(m1)).actives.length && !(await get(m2)).actives.length && (await get(m1)).is_medicine);
  ok('em massa: deixa de ser medicamento', (await api('POST', '/api/admin/bulk', { ids: [m1], set: { is_medicine: false } })).b.changed === 1 && !(await get(m1)).is_medicine);
  for (const id of [m1, m2]) await api('DELETE', `/api/admin/products/${id}`);

  await api('PUT', `/api/admin/dcb/${dcb.b.id}`, { controlled: '', stripe: '' });
  const med2 = (await api('GET', `/api/admin/products/${p1.b.id}`)).b;
  ok('mudança na DCB vale para o produto', med2.med_controlled === '' && med2.med_stripe === 'Tarja vermelha', [med2.med_controlled, med2.med_stripe]);
  await api('POST', '/api/admin/dcb/import/apply', { rows: dpv.b.rows });
  ok('importação não apaga o controle', (await api('GET', `/api/admin/dcb?q=ibupro`)).b.items[0].stripe === 'Tarja vermelha');
  await api('PUT', `/api/admin/dcb/${ibu.id}`, { stripe: '' });
  await api('PUT', `/api/admin/products/${p1.b.id}`, { is_medicine: false, dcb: [{ id: dcb.b.id, concentration: '500 mg' }] });

  // ---- Planilhas
  const E = gtin('789100000105');
  const sheet = `codigo_barras;nome;marca\n${E};Produto da planilha;Marca P\n${A};Dipirona renomeada;\n`;
  const ipv = await upload('/api/admin/import/preview', [['file', 'p.csv', sheet]]);
  ok('prévia da planilha', ipv.s === 200 && ipv.b.summary.create === 1 && ipv.b.summary.update === 1, ipv.b.summary ?? ipv.b);
  const iap = await api('POST', '/api/admin/import/apply', { rows: ipv.b.rows, options: { create: true } });
  ok('importa planilha', iap.s === 200 && iap.b.summary.created === 1 && iap.b.summary.updated === 1, iap.b.summary ?? iap.b);
  const npv = await upload('/api/admin/ncm/import/preview', [['file', 'n.csv', 'ncm;descricao;uf;cst_cofins;cofins\n30049069;Medicamentos;PR;1;7,6\n30049069;Medicamentos;SC;1;7,6\n33049910;Cosméticos;;;\n33041000;Maquiagem;;01;3\n30;Capítulo;;;\n']]);
  ok('prévia de NCM (uma linha por estado)', npv.s === 200 && npv.b.summary.create === 2 && npv.b.summary.update === 2 && npv.b.summary.skip === 1, npv.b.summary);
  ok('importa NCM', (await api('POST', '/api/admin/ncm/import/apply', { rows: npv.b.rows })).s === 200 && (await api('GET', '/api/admin/ncm')).b.total === 3);
  const imported = (await api('POST', '/api/admin/tax/resolve', { ncm: '30049069', uf: 'PR' })).b.values;
  ok('planilha grava a regra do estado e mantém o resto', imported.cofins_rate === '7.6' && imported.pis_rate === '1.65', imported);
  ok('planilha sem estado preenche os 27', (await api('POST', '/api/admin/tax/resolve', { ncm: '33041000' })).b.states.length === 27);
  const lpv = await upload('/api/admin/ncm/link/preview', [['file', 'l.csv', `codigo_barras;ncm;origem\n${E};33049910;2\n`]]);
  ok('prévia de vínculo', lpv.s === 200 && lpv.b.summary.update === 1, lpv.b.summary ?? lpv.b);
  await api('POST', '/api/admin/ncm/link/apply', { rows: lpv.b.rows });
  const pe = (await (await fetch(`${base}/api/v1/barcodes/${E}`)).json());
  ok('vínculo gravado', pe.ncm === '33049910' && pe.tax_origin === '2', [pe.ncm, pe.tax_origin]);

  // ---- PMC por estado
  const pmcCsv = `Barras;Descrição;Preço Fábrica;PMC;UF\n${E};Prod;10,50;14,50;PR\n${E};Prod;10,50;14,52;PR\n${E};Prod;R$ 10,62;14,68;sp\n${E};Prod;;15,00;XX\n7890000000000;Nada;1;2;PR\n${E};Prod;1;0;RJ\n${E};Prod;0;;MG\n`;
  const mpv = await upload('/api/admin/pmc/import/preview', [['file', 'pmc.csv', pmcCsv]]);
  const ms = mpv.b.summary ?? {};
  ok('prévia de PMC', mpv.s === 200 && ms.create === 3 && ms.error === 1 && ms.not_found === 1 && ms.skip === 2, mpv.b.summary ?? mpv.b);
  ok('código repetido: vale a última linha', mpv.b.plan[0].action === 'skip' && mpv.b.plan[0].error === `Repetido: vale a linha ${mpv.b.plan[1].line}` && mpv.b.plan[1].action === 'create', mpv.b.plan.slice(0, 2));
  ok('PMC zerado entra com o preço de fábrica', mpv.b.plan[5].action === 'create' && mpv.b.plan[5].pmc === null && mpv.b.plan[5].factory_price === 1 && mpv.b.plan[6].action === 'skip', mpv.b.plan.slice(5));
  ok('grava PMC', (await api('POST', '/api/admin/pmc/import/apply', { rows: mpv.b.rows })).s === 200);
  const pid = (await api('GET', `/api/admin/barcodes/${E}`)).b?.id ?? pe.id;
  let pmcs = (await api('GET', `/api/admin/products/${pid}`)).b.pmc;
  ok('um PMC por UF', pmcs?.length === 3 && pmcs[0].uf === 'PR' && pmcs[0].pmc === 14.52 && pmcs[1].uf === 'RJ' && pmcs[1].pmc === null && pmcs[1].factory_price === 1 && pmcs[2].uf === 'SP' && pmcs[2].factory_price === 10.62, pmcs);
  const mpv2 = await upload('/api/admin/pmc/import/preview', [['file', 'pmc.csv', `barras;pmc;uf\n${E};16,10;PR\n${E};14,68;SP\n`]]);
  ok('reimportação atualiza só o que mudou', mpv2.b.summary?.update === 1 && mpv2.b.summary?.unchanged === 1 && mpv2.b.plan[0].old_pmc === 14.52, mpv2.b.summary);
  await api('POST', '/api/admin/pmc/import/apply', { rows: mpv2.b.rows });
  pmcs = (await api('GET', `/api/admin/products/${pid}`)).b.pmc;
  ok('substitui o PMC do estado e mantém o preço de fábrica', pmcs.length === 3 && pmcs[0].pmc === 16.1 && pmcs[0].factory_price === 10.5, pmcs);
  // PMC na API do ERP: no produto (por código de barras) e na tabela para baixar
  const pubP = await (await fetch(`${base}/api/v1/barcodes/${E}`)).json();
  ok('API do produto traz o PMC por estado', pubP.pmc?.length === 3 && pubP.pmc[0].uf === 'PR' && pubP.pmc[0].pmc === 16.1 && /T.*Z$/.test(pubP.pmc[0].updated_at), pubP.pmc);
  const tab = await (await fetch(`${base}/api/v1/pmc?uf=sp`)).json();
  ok('tabela de PMC por estado', tab.uf === 'SP' && tab.total === 1 && tab.items[0].product_id === pid && tab.items[0].barcodes.includes(E) && tab.items[0].pmc === 14.68, tab);
  const tabCsv = await (await fetch(`${base}/api/v1/pmc.csv`)).text();
  ok('tabela de PMC em CSV', tabCsv.includes('produto_id;codigos_barras;nome;uf;preco_fabrica;pmc;atualizado_em') && tabCsv.includes(`"${E}"`) && tabCsv.includes('"16.10"') && tabCsv.includes('"RJ";"1.00";""'), tabCsv.slice(0, 300));
  ok('tabela de PMC recusa UF inválida', (await fetch(`${base}/api/v1/pmc?uf=XX`)).status === 400);

  // ---- Preços da concorrência (JSON colado)
  const loja = (nome) => ({ codigo: nome, nm_fan: nome, nm_emp: `${nome} LTDA`, tp_logr: 'RUA', nm_logr: 'XV DE NOVEMBRO', nr_logr: '10', complemento: '', bairro: 'CENTRO', mun: 'CURITIBA', uf: 'PR' });
  const venda = (id, valor, tabela, desc, extra = {}) => ({ id, desc: 'COND TESTE 200ML', ncm: '33059000', valor_desconto: desc, valor_tabela: tabela, valor, datahora: '2026-12-03T14:37:54.380Z', distkm: '0.270', gtin: E, nrdoc: '0001', estabelecimento: loja(id), ...extra });
  const colado = JSON.stringify({ tempo: 62, produtos: [venda('a', '19.99', '19.99', '0.00'), venda('b', '20.42', '24.90', '4.48'), venda('c', '5.00', '5.00', '0.00', { gtin: '7891234567895' }), venda('d', '0.00', '0', '0')], total: 4 });
  const cp = await api('POST', `/api/admin/products/${pid}/competitor-prices`, { data: colado });
  ok('grava preços da concorrência', cp.s === 200 && cp.b.added === 2 && cp.b.ignored.length === 2 && cp.b.prices.length === 2, cp.b);
  ok('ignora outro código de barras e valor zerado', cp.b.ignored?.some((x) => /não é deste produto/.test(x.reason)) && cp.b.ignored?.some((x) => /zerado/.test(x.reason)), cp.b.ignored);
  const cpRow = cp.b.prices?.[1];
  ok('guarda colunas da venda', cpRow?.price === 20.42 && cpRow.list_price === 24.9 && cpRow.discount === 4.48 && cpRow.store_name === 'b' && cpRow.company_name === 'b LTDA'
    && cpRow.city === 'CURITIBA' && cpRow.address === 'RUA XV DE NOVEMBRO, 10' && cpRow.distance_km === 0.27 && cpRow.sold_at === '2026-12-03T14:37:54.380Z', cpRow);
  const cp2 = await api('POST', `/api/admin/products/${pid}/competitor-prices`, { data: colado });
  ok('colar de novo não duplica', cp2.b.added === 0 && cp2.b.existing === 2 && cp2.b.prices.length === 2, cp2.b);
  ok('JSON inválido', (await api('POST', `/api/admin/products/${pid}/competitor-prices`, { data: '{abc' })).s === 400);
  ok('nada aproveitado', (await api('POST', `/api/admin/products/${pid}/competitor-prices`, { data: JSON.stringify({ produtos: [venda('x', '1', '1', '0', { gtin: '7891234567895' })] }) })).s === 400);
  // API pública em lote: só com chave, pelo número ou pelo código de barras, sem cadastrar desconhecido
  const pubCp = (body, headers = { 'X-Api-Key': key }) => fetch(`${base}/api/v1/competitor-prices`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
    .then(async (r) => ({ s: r.status, b: await r.json().catch(() => null) }));
  ok('API pública de concorrência exige chave', (await pubCp({ items: [{ key: 'a', product_id: pid }] }, {})).s === 401);
  ok('API pública de concorrência exige a lista', (await pubCp({})).s === 400);
  const usageBefore = (await api('GET', `/api/admin/companies/${co.b.id}`)).b.usage_today;
  const unknownCode = gtin('789100000999');
  const pc = await pubCp({ items: [{ key: 'id', product_id: pid }, { key: 'cod', barcodes: ['', unknownCode, E] }, { key: 'nada', barcodes: [unknownCode] }] });
  const [byId, byCode, none] = pc.b?.items ?? [];
  ok('concorrência pelo número e pelo código', pc.s === 200 && byId.key === 'id' && byId.product_id === pid && byId.prices.length === 2
    && byCode.product_id === pid && byCode.prices.length === 2 && none.product_id === null && none.prices.length === 0, pc.b);
  ok('concorrência sem colunas internas', byId.prices[1].price === 20.42 && byId.prices[1].city === 'CURITIBA' && !('source_id' in byId.prices[1]) && !('id' in byId.prices[1]), byId.prices[1]);
  ok('concorrência não conta na cobrança', (await api('GET', `/api/admin/companies/${co.b.id}`)).b.usage_today === usageBefore, usageBefore);
  ok('código desconhecido não vira pendente', (await api('GET', `/api/admin/code/${unknownCode}`)).b.found === false);
  ok('API pública de concorrência limita a lista', (await pubCp({ items: Array.from({ length: 201 }, (_, i) => ({ key: String(i) })) })).s === 400);
  ok('preços no cadastro do produto', (await api('GET', `/api/admin/products/${pid}`)).b.competitor_prices?.length === 2);
  ok('produto com nome e NCM não muda', !Object.keys(cp.b.filled ?? { x: 1 }).length, cp.b.filled);
  // Produto sem nome e sem NCM: nome = descrição mais longa, NCM = o mais repetido
  const semNome = await api('POST', '/api/admin/products', { name: 'PRODUTO NÃO CADASTRADO 7908966527117', barcodes: ['7908966527117'] });
  const vSem = (id, desc, ncm) => ({ ...venda(id, '19.99', '19.99', '0', { gtin: '7908966527117' }), desc, ncm });
  const cpf = await api('POST', `/api/admin/products/${semNome.b.id}/competitor-prices`, { data: JSON.stringify({ produtos: [
    vSem('s1', 'COND ELSEVE COLLAGEN', '33059000'), vSem('s2', 'CONDICIONADOR ELSEVE COLLAGEN LIFTER 200ML', '33051000'),
    vSem('s3', 'ELSEVECDCOL LIFT 200', '33059000'), vSem('s4', 'COND ELSEVE 200ML', '00000000')] }) });
  const semDepois = (await api('GET', `/api/admin/products/${semNome.b.id}`)).b;
  ok('preenche nome e NCM pelas vendas', cpf.b.filled?.ncm === '33059000' && /^condicionador elseve collagen lifter 200ml$/i.test(cpf.b.filled?.name ?? '')
    && semDepois.name === cpf.b.filled.name && semDepois.ncm === '33059000', [cpf.b.filled, semDepois.name, semDepois.ncm]);
  await api('PUT', `/api/admin/products/${semNome.b.id}`, { name: 'Nome Escolhido' });
  const cpf2 = await api('POST', `/api/admin/products/${semNome.b.id}/competitor-prices`, { data: JSON.stringify({ produtos: [vSem('s5', 'DESCRICAO BEM MAIS LONGA DO QUE TODAS AS OUTRAS', '11111111')] }) });
  ok('nome já dado não é trocado', !Object.keys(cpf2.b.filled ?? { x: 1 }).length && (await api('GET', `/api/admin/products/${semNome.b.id}`)).b.name === 'Nome Escolhido', cpf2.b.filled);
  await api('DELETE', `/api/admin/products/${semNome.b.id}`);
  ok('apaga uma venda',(await api('DELETE', `/api/admin/products/${pid}/competitor-prices/${cp.b.prices[0].id}`)).s === 200
    && (await api('GET', `/api/admin/products/${pid}/competitor-prices`)).b.prices.length === 1);
  // Colagem inconsistente é descartada inteira
  const colar = (vendas) => api('POST', `/api/admin/products/${pid}/competitor-prices`, { data: JSON.stringify({ produtos: vendas }) });
  const emb = await colar([['e1', '0.31', '320054472'], ['e2', '16.02', '320008332'], ['e3', '18.50', '320005602'], ['e4', '73.94', '320053360']]
    .map(([id, v, ncm]) => ({ ...venda(id, v, v, '0'), ncm })));
  ok('descarta NCM fora do padrão e valores espalhados', emb.s === 400 && /descartada/.test(emb.b.error) && /NCM fora do padrão/.test(emb.b.error) && /valores variados/.test(emb.b.error), emb.b);
  const var1 = await colar([venda('v1', '5.00', '5', '0'), venda('v2', '20.00', '20', '0'), venda('v3', '21.00', '21', '0'), venda('v4', '22.00', '22', '0')]);
  ok('descarta valores muito variados', var1.s === 400 && /valores variados/.test(var1.b.error) && !/NCM/.test(var1.b.error), var1.b);
  const ncms = await colar(['33059000', '33051000', '34011190', '30049099', '33059000'].map((n, i) => ({ ...venda(`n${i}`, '20', '20', '0'), ncm: n })));
  ok('descarta NCMs diferentes demais', ncms.s === 400 && /NCMs diferentes demais/.test(ncms.b.error), ncms.b);
  ok('nada gravado das colagens descartadas', (await api('GET', `/api/admin/products/${pid}/competitor-prices`)).b.prices.length === 1);
  const boa = await colar([venda('ok1', '18.90', '18.90', '0'), venda('ok2', '24.90', '24.90', '0'), { ...venda('ok3', '21.00', '21', '0'), ncm: '33051000' }]);
  ok('variação normal é aceita', boa.s === 200 && boa.b.added === 3, boa.b);
  // ---- NBS (serviços) e alíquotas por município
  const nbsCsv = 'NBS;Descrição;Item LC 116;ISS;cClassTrib\n1.01;Seção de construção;;;\n1.0101.11.00;Serviços de construção de edificações;7.02;3;000001\n1.1403.10.00;Serviços de aplicação de vacinas;4.03;2,5;\n1.0101.11.00;Repetida;;;\n';
  const nbpv = await upload('/api/admin/nbs/import/nbs/preview', [['file', 'nbs.csv', nbsCsv]]);
  ok('prévia da lista de NBS', nbpv.s === 200 && nbpv.b.summary.create === 2 && nbpv.b.summary.skip === 1 && nbpv.b.summary.merged === 1 && nbpv.b.summary.error === 0, nbpv.b.summary ?? nbpv.b);
  ok('importa NBS', (await api('POST', '/api/admin/nbs/import/nbs/apply', { rows: nbpv.b.rows })).s === 200);
  const nbsList = (await api('GET', '/api/admin/nbs?q=vacina')).b;
  ok('busca NBS', nbsList.total === 1 && nbsList.items[0].code === '114031000' && nbsList.items[0].item_lc116 === '04.03' && nbsList.items[0].iss_rate === '2.5', nbsList.items);
  const munCsv = 'nbs;codigo_ibge;municipio;iss;ibs_municipal\n114031000;4106902;Curitiba;2;0,5\n114031000;3550308;São Paulo;5;\n114031000;9999999;Errado;1;\n999999999;4106902;Curitiba;1;\n';
  const rpv = await upload('/api/admin/nbs/import/rules/preview', [['file', 'm.csv', munCsv]]);
  ok('prévia das alíquotas por município', rpv.s === 200 && rpv.b.summary.create === 2 && rpv.b.summary.error === 2 && rpv.b.plan[0].uf === 'PR', rpv.b.summary ?? rpv.b);
  await api('POST', '/api/admin/nbs/import/rules/apply', { rows: rpv.b.rows });
  const vac = nbsList.items[0];
  ok('alíquota geral por município', (await api('POST', `/api/admin/nbs/${vac.id}/rules`, { ibges: [''], iss_rate: '3' })).s === 201);
  ok('município inválido recusado', (await api('POST', `/api/admin/nbs/${vac.id}/rules`, { ibges: ['123'], iss_rate: '3' })).s === 400);
  const svc = await api('POST', '/api/admin/products', { name: 'Aplicação de vacina', tax_type: 'service', nbs: '1.1403.10.00', cst_pis: '01' });
  ok('cria serviço com NBS', svc.s === 201 && svc.b.tax_type === 'service' && svc.b.nbs === '114031000', svc.b);
  ok('tipo inválido recusado', (await api('POST', '/api/admin/products', { name: 'X', tax_type: 'outro' })).s === 400);
  const tCwb = await (await fetch(`${base}/api/v1/products/${svc.b.id}/tax?municipio=4106902`)).json();
  ok('serviço usa a alíquota do município', tCwb.type === 'service' && tCwb.values.iss_rate === '2' && tCwb.values.ibs_mun_rate === '0.5'
    && tCwb.values.item_lc116 === '04.03' && tCwb.values.cst_pis === undefined && tCwb.municipality?.uf === 'PR' && tCwb.municipality?.name === 'Curitiba', tCwb);
  const tOutro = await (await fetch(`${base}/api/v1/products/${svc.b.id}/tax?municipio=3304557`)).json();
  ok('outro município usa a regra geral', tOutro.values.iss_rate === '3' && tOutro.sources.iss_rate === 'Regra de todos os municípios', tOutro);
  const tProd = await (await fetch(`${base}/api/v1/barcodes/${E}/tax?uf=PR`)).json();
  ok('produto continua no NCM', tProd.type === 'product' && tProd.ncm?.code === '33049910' && !tProd.nbs, tProd);
  ok('NBS em uso não exclui', (await api('DELETE', `/api/admin/nbs/${vac.id}`)).s === 409);
  const rsv = (await api('POST', '/api/admin/nbs/resolve', { nbs: '114031000', ibge: '3550308' })).b;
  ok('prévia do serviço no formulário', rsv.values?.iss_rate === '5' && rsv.municipality?.uf === 'SP', rsv);

  ok('PMC exige cabeçalho',(await upload('/api/admin/pmc/import/preview', [['file', 'x.csv', 'barras;preco\n1;2\n']])).s === 400);

  // ---- Prazos na fronteira (data local de São Paulo; prazo de dados em 90 dias, definido acima; imagens sem prazo)
  await api('PUT', '/api/admin/settings', { prazo_imagens_dias: 0 });
  const mk = async (name, ts) => (await sql(`INSERT INTO products (name, created_at, updated_at, data_updated_at) VALUES ($1, $2, $2, $2) RETURNING id`, name, ts))[0].id;
  // Meia-noite local de hoje em UTC, para montar datas exatas
  const [{ m }] = await sql(`SELECT sqlite_datetime('now', 'localtime', 'start of day', 'utc') AS m`);
  const at = (days, hours = 0) => new Date(Date.parse(`${m.replace(' ', 'T')}Z`) + (days * 24 + hours) * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  const venceHoje = await mk('vence hoje', at(-90, 1));
  const venceAmanha = await mk('vence amanhã', at(-89, 1));
  const venceuOntem = await mk('venceu ontem', at(-91, 1));
  const ultimoMinuto = await mk('revisado na meia-noite que vence amanhã', at(-89, 0));
  const idsOf = async (flt) => (await api('GET', `/api/admin/product-ids?${flt}=1`)).b.ids;
  const hoje = await idsOf('due_today');
  const semana = await idsOf('due_week');
  const vencidos = await idsOf('overdue');
  ok('vence hoje', hoje.includes(venceHoje) && !hoje.includes(venceAmanha) && !hoje.includes(venceuOntem), hoje);
  ok('vence na semana inclui hoje e amanhã', semana.includes(venceHoje) && semana.includes(venceAmanha) && !semana.includes(venceuOntem), semana);
  ok('vencido', vencidos.includes(venceuOntem) && !vencidos.includes(venceAmanha), vencidos);
  ok('meia-noite seguinte já é amanhã', !hoje.includes(ultimoMinuto) && semana.includes(ultimoMinuto));
  const ontemLocal = await mk('criado ontem', at(-1, 23));
  const created = await idsOf('created_today');
  ok('cadastrado hoje usa a data local', created.includes(venceHoje) === false && !created.includes(ontemLocal), created.length);
  for (const id of [venceHoje, venceAmanha, venceuOntem, ultimoMinuto, ontemLocal]) await api('DELETE', `/api/admin/products/${id}`);

  // ---- Exclusão e resumo da limpeza
  ok('exclui produto', (await api('DELETE', `/api/admin/products/${pe.id}`)).s === 204 && (await api('GET', `/api/admin/products/${pe.id}`)).s === 404);
  ok('resumo da limpeza de espaços', (await api('GET', '/api/admin/text-cleanup')).s === 200);

  // ---- Sem erro de banco no servidor
  const errs = st.logs().split('\n').filter((l) => /error|erro/i.test(l) && !/Token de/.test(l));
  ok('sem erro no servidor', !errs.length, errs.slice(0, 5).join(' | '));
  const rows = await sql('SELECT COUNT(*)::int AS n FROM products');
  // Restam a Dipirona (com o Paracetamol mesclado), o cadastro automático e o serviço; o da planilha foi excluído
  ok('consulta direta no banco de teste', rows[0].n === 3, rows[0].n);
} catch (e) {
  ok('execução', false, e.stack);
} finally {
  await st.stop();
  console.log(failures() ? `\n${failures()} falha(s)` : '\nTudo certo.');
  process.exit(failures() ? 1 : 0);
}
