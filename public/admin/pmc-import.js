// Atualização, aba "Importar PMC": PMC e preço de fábrica por estado, sempre com prévia antes de gravar.
// Usa $, api, esc, fmtN, setMsg e downloadCsv (ncm-import.js).
const pmcImp = { rows: null, plan: null, summary: null };
const PMC_LABELS = { create: 'Novo', update: 'Atualizar', unchanged: 'Sem mudança', skip: 'Ignorado', not_found: 'Produto não encontrado', error: 'Erro' };
const PMC_CHIP = { create: 'create', update: 'update', unchanged: '', skip: 'skip', not_found: 'skip', error: 'error' };
const PMC_PROBLEMS = ['error', 'not_found', 'skip'];
const pmcMoney = (v) => (v === null || v === undefined ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

function resetPmcPreview() {
  $('#pmc-preview').classList.add('hidden');
  setMsg('#pmc-msg', '');
}

async function previewPmcFile(file) {
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  setMsg('#pmc-msg', `Lendo ${file.name}…`, 'info');
  $('#pmc-preview').classList.add('hidden');
  try {
    const r = await api('POST', '/api/admin/pmc/import/preview', fd);
    Object.assign(pmcImp, { rows: r.rows, plan: r.plan, summary: r.summary });
    $('#pmc-title').textContent = `${r.file}: ${fmtN(r.summary.total)} linha(s)`;
    const actions = Object.keys(PMC_LABELS).filter((a) => r.summary[a]);
    $('#pmc-filter').innerHTML = '<option value="">Todas as linhas</option>' + actions.map((a) => `<option value="${a}">${PMC_LABELS[a]} (${fmtN(r.summary[a])})</option>`).join('');
    renderPmcPreview();
    $('#pmc-preview').classList.remove('hidden');
    setMsg('#pmc-msg', '');
  } catch (err) { setMsg('#pmc-msg', err.message, 'error'); }
}

function renderPmcPreview() {
  const S = pmcImp.summary;
  $('#pmc-summary').innerHTML = Object.keys(PMC_LABELS).filter((a) => S[a])
    .map((a) => `<span class="imp-chip ${PMC_CHIP[a]}">${PMC_LABELS[a]}: ${fmtN(S[a])}</span>`).join(' ');
  const filter = $('#pmc-filter').value;
  const list = filter ? pmcImp.plan.filter((p) => p.action === filter) : pmcImp.plan;
  $('#pmc-rows').innerHTML = list.slice(0, 300).map((p) => `<tr><td>${p.line}</td>
    <td><span class="imp-chip ${PMC_CHIP[p.action]}">${PMC_LABELS[p.action]}</span></td>
    <td>${esc(p.ref)}</td><td>${esc(p.description)}</td><td>${esc(p.name)}</td><td>${esc(p.uf)}</td>
    <td class="num">${pmcMoney(p.factory_price)}</td><td class="num">${pmcMoney(p.pmc)}</td><td class="num">${pmcMoney(p.old_pmc)}</td>
    <td class="small">${esc(p.error || p.warning || '')}</td></tr>`).join('');
  $('#pmc-more').textContent = list.length > 300 ? `Mostrando as 300 primeiras de ${fmtN(list.length)} linhas.` : '';
  $('#pmc-apply').disabled = !S.create && !S.update;
  $('#pmc-problems').classList.toggle('hidden', !PMC_PROBLEMS.some((a) => S[a]));
}

$('#pmc-filter').addEventListener('change', renderPmcPreview);
$('#pmc-file').addEventListener('change', (e) => { previewPmcFile(e.target.files[0]); e.target.value = ''; });
const pmcDrop = $('#pmc-drop');
pmcDrop.addEventListener('dragover', (e) => { e.preventDefault(); pmcDrop.classList.add('over'); });
pmcDrop.addEventListener('dragleave', () => pmcDrop.classList.remove('over'));
pmcDrop.addEventListener('drop', (e) => { e.preventDefault(); pmcDrop.classList.remove('over'); previewPmcFile(e.dataTransfer.files[0]); });
$('#pmc-cancel').addEventListener('click', resetPmcPreview);

$('#pmc-problems').addEventListener('click', () => {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = pmcImp.plan.filter((p) => PMC_PROBLEMS.includes(p.action))
    .map((p) => [p.line, PMC_LABELS[p.action], p.ref, p.uf, p.description, p.error || ''].map(cell).join(';'));
  downloadCsv('problemas-pmc.csv', ['linha;situacao;codigo;uf;descricao;motivo', ...lines].join('\r\n'));
});

$('#pmc-apply').addEventListener('click', async () => {
  const btn = $('#pmc-apply');
  btn.disabled = true;
  setMsg('#pmc-msg', 'Gravando…', 'info');
  try {
    const S = (await api('POST', '/api/admin/pmc/import/apply', { rows: pmcImp.rows })).summary;
    const parts = [`${fmtN(S.create)} PMC novo(s)`, `${fmtN(S.update)} atualizado(s)`, `${fmtN(S.unchanged)} sem mudança`];
    if (S.not_found) parts.push(`${fmtN(S.not_found)} produto(s) não encontrado(s)`);
    if (S.skip) parts.push(`${fmtN(S.skip)} ignorada(s)`);
    if (S.error) parts.push(`${fmtN(S.error)} com erro`);
    $('#pmc-preview').classList.add('hidden');
    setMsg('#pmc-msg', `Importação concluída: ${parts.join(', ')}.`);
  } catch (err) {
    setMsg('#pmc-msg', err.message, 'error');
    btn.disabled = false;
  }
});

$('#pmc-model').addEventListener('click', (e) => {
  e.preventDefault();
  downloadCsv('modelo-pmc.csv', 'barras;descricao;preco_fabrica;pmc;uf\r\n7891234567895;Dipirona 500 mg 20 comprimidos;10,50;14,52;PR\r\n7891234567895;Dipirona 500 mg 20 comprimidos;10,62;14,68;SP\r\n');
});
