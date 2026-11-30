// Tela NCM, aba "Importar planilha": cadastro de NCM e vínculo dos produtos, sempre com prévia antes de gravar.
// Usa $, api, esc, fmtN, setMsg e as funções de ncm.js (loadNcm, loadTaxClasses, renderClasses).
const ti = { kind: 'ncm', rows: null, plan: null, summary: null };
const TI_LABELS = { create: 'Novo', update: 'Atualizar', unchanged: 'Sem mudança', merged: 'Juntada (mesma NBS)', skip: 'Ignorado', not_found: 'Produto não encontrado', error: 'Erro' };
const TI_CHIP = { create: 'create', update: 'update', unchanged: '', merged: '', skip: 'skip', not_found: 'skip', error: 'error' };
const TI_PROBLEMS = ['error', 'not_found', 'skip'];
// Rota de cada tipo de importação (prévia e aplicação)
const TI_PATH = { ncm: '/api/admin/ncm/import', link: '/api/admin/ncm/link', nbs: '/api/admin/nbs/import/nbs', 'nbs-rules': '/api/admin/nbs/import/rules' };
const TI_HEAD = {
  ncm: '<tr><th>Linha</th><th>Ação</th><th>NCM</th><th>Descrição</th><th>Observação</th></tr>',
  link: '<tr><th>Linha</th><th>Ação</th><th>Código</th><th>Produto</th><th>NCM</th><th>Classificação</th><th>Origem</th><th>Observação</th></tr>',
  nbs: '<tr><th>Linha</th><th>Ação</th><th>NBS</th><th>Descrição</th><th>Item LC 116</th><th>ISS</th><th>Observação</th></tr>',
  'nbs-rules': '<tr><th>Linha</th><th>Ação</th><th>NBS</th><th>Código IBGE</th><th>Município</th><th>UF</th><th>ISS</th><th>IBS municipal</th><th>Observação</th></tr>',
};

function downloadCsv(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`﻿${text}`], { type: 'text/csv' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function resetTiPreview() {
  $('#ti-preview').classList.add('hidden');
  setMsg('#ti-msg', '');
}

$('#ti-kind').addEventListener('change', () => {
  ti.kind = $('#ti-kind').value;
  document.querySelectorAll('[data-ti]').forEach((el) => el.classList.toggle('hidden', el.dataset.ti !== ti.kind));
  resetTiPreview();
});

// A prévia mostra o resultado com as opções escolhidas: mudou a opção, precisa de nova prévia
for (const sel of ['#ti-unregistered', '#ti-create-classes']) {
  $(sel).addEventListener('change', () => {
    if ($('#ti-preview').classList.contains('hidden')) return;
    $('#ti-preview').classList.add('hidden');
    setMsg('#ti-msg', 'A opção mudou: envie o arquivo de novo para ver a nova prévia.', 'info');
  });
}

async function previewTaxFile(file) {
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  if (ti.kind === 'link') {
    fd.append('create_classes', String($('#ti-create-classes').checked));
    fd.append('link_unregistered', String($('#ti-unregistered').checked));
  }
  setMsg('#ti-msg', `Lendo ${file.name}…`, 'info');
  $('#ti-preview').classList.add('hidden');
  try {
    const r = await api('POST', `${TI_PATH[ti.kind]}/preview`, fd);
    Object.assign(ti, { rows: r.rows, plan: r.plan, summary: r.summary });
    $('#ti-title').textContent = `${r.file}: ${fmtN(r.summary.total)} linha(s)`;
    $('#ti-update-box').classList.toggle('hidden', !['ncm', 'nbs'].includes(ti.kind));
    const actions = Object.keys(TI_LABELS).filter((a) => r.summary[a]);
    $('#ti-filter').innerHTML = '<option value="">Todas as linhas</option>' + actions.map((a) => `<option value="${a}">${TI_LABELS[a]} (${fmtN(r.summary[a])})</option>`).join('');
    $('#ti-head').innerHTML = TI_HEAD[ti.kind];
    renderTiPreview();
    $('#ti-preview').classList.remove('hidden');
    setMsg('#ti-msg', '');
  } catch (err) { setMsg('#ti-msg', err.message, 'error'); }
}

function renderTiPreview() {
  const S = ti.summary;
  $('#ti-summary').innerHTML = Object.keys(TI_LABELS).filter((a) => S[a])
    .map((a) => `<span class="imp-chip ${TI_CHIP[a]}">${TI_LABELS[a]}: ${fmtN(S[a])}</span>`).join(' ');
  const filter = $('#ti-filter').value;
  const list = filter ? ti.plan.filter((p) => p.action === filter) : ti.plan;
  const chip = (p) => `<span class="imp-chip ${TI_CHIP[p.action]}">${TI_LABELS[p.action]}</span>`;
  const obs = (p) => esc(p.error || p.warning || (p.new_class ? `cria a classificação ${p.new_class}` : ''));
  const pctv = (v) => (v ? `${String(v).replace('.', ',')}%` : '');
  const ROW = {
    ncm: (p) => [esc(p.code), esc(p.description)],
    link: (p) => [esc(p.ref), esc(p.name), esc(p.ncm), esc(p.tax_class), esc(p.tax_origin)],
    nbs: (p) => [esc(fmtNbsCode(p.code)), esc(p.description), esc(p.data?.item_lc116 ?? ''), pctv(p.data?.iss_rate)],
    'nbs-rules': (p) => [esc(fmtNbsCode(p.code)), esc(p.ibge), esc(p.municipality), esc(p.uf), pctv(p.data?.iss_rate), pctv(p.data?.ibs_mun_rate)],
  };
  $('#ti-rows').innerHTML = list.slice(0, 300).map((p) => `<tr><td>${p.line}</td><td>${chip(p)}</td>${ROW[ti.kind](p).map((c) => `<td>${c}</td>`).join('')}<td class="small">${obs(p)}</td></tr>`).join('');
  $('#ti-more').textContent = list.length > 300 ? `Mostrando as 300 primeiras de ${fmtN(list.length)} linhas.` : '';
  $('#ti-apply').disabled = !S.create && !S.update;
  $('#ti-problems').classList.toggle('hidden', !TI_PROBLEMS.some((a) => S[a]));
}

$('#ti-filter').addEventListener('change', renderTiPreview);
$('#ti-file').addEventListener('change', (e) => { previewTaxFile(e.target.files[0]); e.target.value = ''; });
const tiDrop = $('#ti-drop');
tiDrop.addEventListener('dragover', (e) => { e.preventDefault(); tiDrop.classList.add('over'); });
tiDrop.addEventListener('dragleave', () => tiDrop.classList.remove('over'));
tiDrop.addEventListener('drop', (e) => { e.preventDefault(); tiDrop.classList.remove('over'); previewTaxFile(e.dataTransfer.files[0]); });
$('#ti-cancel').addEventListener('click', resetTiPreview);

$('#ti-problems').addEventListener('click', () => {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ti.plan.filter((p) => TI_PROBLEMS.includes(p.action))
    .map((p) => [p.line, TI_LABELS[p.action], p.ref ?? p.code, p.error || ''].map(cell).join(';'));
  downloadCsv(`problemas-${ti.kind}.csv`, ['linha;situacao;codigo;motivo', ...lines].join('\r\n'));
});

$('#ti-apply').addEventListener('click', async () => {
  const btn = $('#ti-apply');
  btn.disabled = true;
  setMsg('#ti-msg', 'Gravando…', 'info');
  try {
    const body = { rows: ti.rows };
    if (ti.kind === 'ncm' || ti.kind === 'nbs') body.update_existing = $('#ti-update').checked;
    if (ti.kind === 'link') Object.assign(body, { create_classes: $('#ti-create-classes').checked, link_unregistered: $('#ti-unregistered').checked });
    const r = await api('POST', `${TI_PATH[ti.kind]}/apply`, body);
    const S = r.summary;
    const parts = {
      ncm: [`${fmtN(S.create)} novo(s)`, `${fmtN(S.update)} atualizado(s)`],
      link: [`${fmtN(S.update)} produto(s) vinculado(s)`],
      nbs: [`${fmtN(S.create)} NBS nova(s)`, `${fmtN(S.update)} atualizada(s)`],
      'nbs-rules': [`${fmtN(S.create)} alíquota(s) nova(s)`, `${fmtN(S.update)} atualizada(s)`],
    }[ti.kind];
    parts.push(`${fmtN(S.unchanged)} sem mudança`);
    if (S.merged) parts.push(`${fmtN(S.merged)} linha(s) juntada(s) na mesma NBS`);
    if (S.not_found) parts.push(`${fmtN(S.not_found)} produto(s) não encontrado(s)`);
    if (S.skip) parts.push(`${fmtN(S.skip)} ignorada(s)`);
    if (S.error) parts.push(`${fmtN(S.error)} com erro`);
    if (r.classes_created?.length) parts.push(`classificações criadas: ${r.classes_created.join(', ')}`);
    $('#ti-preview').classList.add('hidden');
    setMsg('#ti-msg', `Importação concluída: ${parts.join(', ')}.`);
    if (ti.kind.startsWith('nbs')) loadNbs(); else loadNcm();
    await loadTaxClasses();
    renderClasses();
  } catch (err) {
    setMsg('#ti-msg', err.message, 'error');
    btn.disabled = false;
  }
});

$('#ti-model-ncm').addEventListener('click', (e) => {
  e.preventDefault();
  downloadCsv('modelo-ncm.csv', 'ncm;descricao;cest;cst_ipi;ipi;cst_pis;pis;cst_cofins;cofins;observacoes\r\n30049069;Outros medicamentos;1300100;53;0;01;2,1;01;9,9;\r\n');
});
$('#ti-model-link').addEventListener('click', (e) => {
  e.preventDefault();
  downloadCsv('modelo-vinculo.csv', 'codigo_barras;ncm;classificacao;origem\r\n7891234567895;30049069;Lista positiva;0\r\n');
});
$('#ti-model-nbs').addEventListener('click', (e) => {
  e.preventDefault();
  downloadCsv('modelo-nbs.csv', 'nbs;descricao;item_lc116;iss;cst_pis;pis;cst_cofins;cofins;cclasstrib;observacoes\r\n1.1403.10.00;Serviços de aplicação de vacinas;4.03;2;01;0,65;01;3;;\r\n');
});
$('#ti-model-nbs-rules').addEventListener('click', (e) => {
  e.preventDefault();
  downloadCsv('modelo-nbs-municipios.csv', 'nbs;codigo_ibge;municipio;iss;ibs_municipal\r\n1.1403.10.00;4106902;Curitiba;2;\r\n');
});
