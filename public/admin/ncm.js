// NCM e a tributação de cada estado; no produto, a aba Tributação só mostra (o produto guarda só o NCM e a origem).
// Usa $, api, esc, fmtN, can, form, goProducts e fmtDay de app.js, e setMsg de update.js.
const NCM_UFS = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'];
const TAX_LABELS = [
  ['cest', 'CEST'], ['cfop', 'CFOP'], ['cst_icms', 'CST/CSOSN do ICMS'], ['icms_rate', 'ICMS', '%'], ['icms_reduction', 'Redução da base do ICMS', '%'],
  ['fcp_rate', 'FCP', '%'], ['mva', 'MVA', '%'], ['icms_st_rate', 'ICMS-ST', '%'], ['cst_ipi', 'CST do IPI'], ['ipi_rate', 'IPI', '%'],
  ['cst_pis', 'CST do PIS'], ['pis_rate', 'PIS', '%'], ['cst_cofins', 'CST da COFINS'], ['cofins_rate', 'COFINS', '%'],
  ['cst_ibs_cbs', 'CST do IBS/CBS'], ['c_class_trib', 'cClassTrib'], ['ibs_uf_rate', 'IBS estadual', '%'], ['ibs_uf_reduction', 'Redução do IBS estadual', '%'],
  ['ibs_mun_rate', 'IBS municipal', '%'], ['ibs_mun_reduction', 'Redução do IBS municipal', '%'], ['cbs_rate', 'CBS', '%'], ['cbs_reduction', 'Redução da CBS', '%'],
  ['cst_is', 'CST do IS'], ['c_class_trib_is', 'cClassTrib do IS'], ['is_rate', 'IS', '%'], ['is_specific', 'IS específico por unidade'],
];
const pct = (v) => (v === '' || v === undefined || v === null ? '—' : `${String(v).replace('.', ',')}%`);
const dash = (v) => (v ? esc(v) : '—');

// =================================================================== Tela NCM
const ncmList = { items: [], total: 0, page: 1, current: null, timer: null };
const ncmForm = $('#ncm-form');
const NCM_TEXT = ['code', 'description', 'notes'];

window.onNcmView = async () => {
  await loadNcm();
  // Vindo da aba Tributação do produto: abre o NCM dele
  const code = sessionStorage.getItem('openNcm');
  if (code) {
    sessionStorage.removeItem('openNcm');
    const d = await api('GET', `/api/admin/ncm?q=${code}&limit=1`);
    if (d.items[0]?.code === code) openNcm(d.items[0].id);
  }
};

document.querySelectorAll('.ncm-tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.ncm-tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('[data-npane]').forEach((p) => p.classList.toggle('hidden', p.dataset.npane !== b.dataset.ntab));
}));

async function loadNcm({ more = false } = {}) {
  ncmList.page = more ? ncmList.page + 1 : 1;
  const d = await api('GET', `/api/admin/ncm?q=${encodeURIComponent($('#ncm-q').value.trim())}&limit=100&page=${ncmList.page}`);
  ncmList.items = more ? [...ncmList.items, ...d.items] : d.items;
  ncmList.total = d.total;
  $('#ncm-count').textContent = `Mostrando ${fmtN(ncmList.items.length)} de ${fmtN(d.total)}`;
  renderNcmList();
  $('#ncm-more').classList.toggle('hidden', ncmList.items.length >= d.total);
  const links = [
    d.products_no_ncm && [`${fmtN(d.products_no_ncm)} produto(s) sem NCM`, 'no_ncm'],
    d.products_unregistered && [`${fmtN(d.products_unregistered)} produto(s) com NCM não cadastrado`, 'ncm_unregistered'],
  ].filter(Boolean);
  $('#ncm-links').innerHTML = links.map(([t, flt]) => (can('produtos') ? `<a href="#/produtos" data-flt="${flt}">${t}</a>` : `<span class="muted">${t}</span>`)).join('');
  $('#ncm-links').querySelectorAll('[data-flt]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); goProducts(a.dataset.flt); }));
}

function renderNcmList() {
  $('#ncm-list').innerHTML = ncmList.items.length ? ncmList.items.map((n) => `
    <li data-id="${n.id}" class="${ncmList.current?.id === n.id ? 'selected' : ''}">
      <div class="co-name">${esc(n.code.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3'))}${n.active ? '' : ' <span class="muted small">(inativo)</span>'}</div>
      <div class="small">${esc(n.description)}</div>
      <div class="muted small">${fmtN(n.rules)} de 27 estado(s) · ${fmtN(n.products)} produto(s)</div>
    </li>`).join('') : `<li class="muted small">${$('#ncm-q').value.trim() ? 'Nada encontrado.' : 'Nenhum NCM cadastrado.'}</li>`;
  $('#ncm-list').querySelectorAll('li[data-id]').forEach((li) => li.addEventListener('click', () => openNcm(Number(li.dataset.id))));
}

$('#ncm-q').addEventListener('input', () => { clearTimeout(ncmList.timer); ncmList.timer = setTimeout(loadNcm, 250); });
$('#ncm-more-btn').addEventListener('click', () => loadNcm({ more: true }));

function showNcm(n) {
  ncmList.current = n;
  ncmForm.reset();
  if (n) {
    for (const k of NCM_TEXT) ncmForm.elements[k].value = n[k];
    ncmForm.elements.active.checked = n.active;
  }
  $('#ncm-title').textContent = n ? `NCM ${n.code}` : 'Novo NCM';
  $('#ncm-meta').textContent = n ? `${fmtN(n.products)} produto(s) usam este NCM · alterado em ${fmtDay(n.updated_at)}` : '';
  $('#ncm-delete').classList.toggle('hidden', !n);
  $('#ncm-empty').classList.add('hidden');
  ncmForm.classList.remove('hidden');
  $('#ncm-rules-block').classList.toggle('hidden', !n);
  setMsg('#ncm-msg', '');
  if (n) renderRules(n.rule_list);
  renderNcmList();
}

async function openNcm(id) { showNcm(await api('GET', `/api/admin/ncm/${id}`)); }
$('#ncm-new').addEventListener('click', () => { showNcm(null); ncmForm.elements.code.focus(); });

ncmForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { active: ncmForm.elements.active.checked };
  for (const k of NCM_TEXT) body[k] = ncmForm.elements[k].value;
  try {
    const n = ncmList.current ? await api('PUT', `/api/admin/ncm/${ncmList.current.id}`, body) : await api('POST', '/api/admin/ncm', body);
    showNcm(n);
    setMsg('#ncm-msg', 'NCM salvo.');
    loadNcm();
  } catch (err) { setMsg('#ncm-msg', err.message, 'error'); }
});

$('#ncm-delete').addEventListener('click', async () => {
  const n = ncmList.current;
  if (!n || !confirm(`Excluir o NCM ${n.code} e todas as suas regras?`)) return;
  try {
    await api('DELETE', `/api/admin/ncm/${n.id}`);
    ncmList.current = null;
    ncmForm.classList.add('hidden');
    $('#ncm-rules-block').classList.add('hidden');
    $('#ncm-empty').classList.remove('hidden');
    loadNcm();
  } catch (err) { setMsg('#ncm-msg', err.message, 'error'); }
});

// ---- Tributação por estado (uma regra por estado)
const RULE_TEXT = ['cest', 'cfop', 'cst_icms', 'icms_rate', 'icms_reduction', 'fcp_rate', 'mva', 'icms_st_rate', 'cst_ipi', 'ipi_rate', 'cst_pis', 'pis_rate', 'cst_cofins', 'cofins_rate', ...REFORM_KEYS, 'notes'];
const ruleForm = $('#rule-form');
let currentRule = null;

const otherTaxes = (r) => {
  const out = [['IPI', r.ipi_rate], ['PIS', r.pis_rate], ['COFINS', r.cofins_rate], ['IBS UF', r.ibs_uf_rate], ['IBS mun.', r.ibs_mun_rate], ['CBS', r.cbs_rate], ['IS', r.is_rate]]
    .filter(([, v]) => v).map(([k, v]) => `${k} ${pct(v)}`);
  if (r.c_class_trib) out.push(`cClassTrib ${esc(r.c_class_trib)}`);
  return out.join(' · ') || '—';
};

function renderRules(rules) {
  ncmList.current.rule_list = rules;
  $('#rule-count').textContent = `${rules.length} de 27 estados`;
  $('#rule-rows').innerHTML = rules.length ? rules.map((r) => `<tr>
      <td><strong>${esc(r.uf)}</strong></td><td>${dash(r.cest)}</td>
      <td>${dash(r.cfop)}</td><td>${dash(r.cst_icms)}</td>
      <td class="num">${pct(r.icms_rate)}</td><td class="num">${pct(r.icms_reduction)}</td><td class="num">${pct(r.fcp_rate)}</td>
      <td class="num">${pct(r.mva)}</td><td class="num">${pct(r.icms_st_rate)}</td>
      <td class="small">${otherTaxes(r)}</td>
      <td><button type="button" data-rule="${r.id}">Editar</button></td></tr>`).join('')
    : '<tr><td colspan="11" class="muted small">Nenhum estado preenchido. Use "Preencher estados" e marque os estados (ou os 27).</td></tr>';
  $('#rule-rows').querySelectorAll('[data-rule]').forEach((b) => b.addEventListener('click', () => openRule(rules.find((r) => r.id === Number(b.dataset.rule)))));
}

$('#rule-ufs').innerHTML = NCM_UFS.map((u) => `<label><input type="checkbox" value="${u}"> ${u}</label>`).join('');
$('#rule-mark-all').addEventListener('click', () => $('#rule-ufs').querySelectorAll('input').forEach((i) => { i.checked = true; }));
$('#rule-mark-none').addEventListener('click', () => $('#rule-ufs').querySelectorAll('input').forEach((i) => { i.checked = false; }));

function openRule(r) {
  currentRule = r || null;
  ruleForm.reset();
  $('#rule-title').textContent = r ? `NCM ${ncmList.current.code} em ${r.uf}` : `Preencher estados do NCM ${ncmList.current.code}`;
  // Ao editar, o estado fica fixo; para tirar o estado, exclua
  $('#rule-ufs-box').classList.toggle('hidden', !!r);
  $('#rule-uf-fixed').classList.toggle('hidden', !r);
  $('#rule-uf-fixed').innerHTML = r ? `Estado: <strong>${esc(r.uf)}</strong>` : '';
  $('#rule-delete').classList.toggle('hidden', !r);
  if (r) for (const k of RULE_TEXT) ruleForm.elements[k].value = r[k];
  ruleForm.querySelector('details').open = !r || ['cst_ipi', 'ipi_rate', 'cst_pis', 'pis_rate', 'cst_cofins', 'cofins_rate', ...REFORM_KEYS].some((k) => r[k]);
  setMsg('#rule-msg', '');
  $('#rule-dialog').showModal();
}
$('#rule-new').addEventListener('click', () => openRule());

ruleForm.addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'ok') return;
  e.preventDefault();
  const body = {};
  try {
    let r;
    if (currentRule) {
      for (const k of RULE_TEXT) body[k] = ruleForm.elements[k].value;
      r = await api('PUT', `/api/admin/ncm/rules/${currentRule.id}`, body);
    } else {
      // Vários estados de uma vez: só os campos preenchidos, para não apagar o que cada estado já tem
      for (const k of RULE_TEXT) if (ruleForm.elements[k].value.trim()) body[k] = ruleForm.elements[k].value;
      body.ufs = [...$('#rule-ufs').querySelectorAll('input:checked')].map((i) => i.value);
      if (!body.ufs.length) throw new Error('Marque ao menos um estado');
      r = await api('POST', `/api/admin/ncm/${ncmList.current.id}/rules`, body);
    }
    $('#rule-dialog').close();
    renderRules(r.rule_list);
    loadNcm();
  } catch (err) { setMsg('#rule-msg', err.message, 'error'); }
});

$('#rule-delete').addEventListener('click', async () => {
  if (!confirm(`Tirar a tributação deste NCM em ${currentRule.uf}?`)) return;
  try {
    const r = await api('DELETE', `/api/admin/ncm/rules/${currentRule.id}`);
    $('#rule-dialog').close();
    renderRules(r.rule_list);
    loadNcm();
  } catch (err) { setMsg('#rule-msg', err.message, 'error'); }
});

// =================================================================== Produto: aba Tributação (só leitura) e edição em massa
let taxSeq = 0;
let taxTimer = null;

// Todos os estados numa tabela; só as colunas que têm valor em algum estado
window.renderTaxPreview = async () => {
  const seq = ++taxSeq;
  if (form.elements.tax_type.value === 'service') return renderServicePreview(seq);
  const ncm = form.elements.ncm.value.trim();
  let r;
  try {
    r = await api('POST', '/api/admin/tax/resolve', { ncm });
  } catch (err) {
    if (seq === taxSeq) $('#p-tax-result').innerHTML = `<p class="msg error">${esc(err.message)}</p>`;
    return;
  }
  if (seq !== taxSeq) return; // resposta de uma edição antiga
  $('#p-ncm-desc').textContent = r.ncm?.description || '';
  // Editar leva à tela NCM, para quem tem acesso a ela
  $('#p-tax-edit').classList.toggle('hidden', !can('ncm') || !r.ncm?.registered);
  $('#p-tax-edit').dataset.code = r.ncm?.code || '';
  const warn = !ncm ? 'Produto sem NCM: escolha um NCM para receber a tributação.'
    : !r.ncm?.registered ? `O NCM ${r.ncm?.code || ncm} não está cadastrado: cadastre-o na tela NCM para configurar a tributação.`
    : !r.ncm.active ? 'Este NCM está inativo.'
    : !r.states.length ? 'Este NCM ainda não tem tributação em nenhum estado.' : '';
  const cols = TAX_LABELS.filter(([k]) => r.states.some((st) => st.values[k] !== undefined));
  const missing = r.ncm?.registered && r.states.length && r.missing_ufs.length
    ? `<p class="muted small">Sem tributação em: ${r.missing_ufs.join(', ')}.</p>` : '';
  $('#p-tax-result').innerHTML = (warn ? `<p class="tax-warn">${esc(warn)}</p>` : '')
    + (r.states.length ? `<div class="imp-table-wrap"><table class="dash-table tax-states">
        <thead><tr><th>UF</th>${cols.map(([, label]) => `<th>${label}</th>`).join('')}</tr></thead><tbody>
        ${r.states.map((st) => `<tr><td><strong>${esc(st.uf)}</strong></td>${cols.map(([k, , unit]) => `<td>${st.values[k] === undefined ? '—' : unit ? pct(st.values[k]) : esc(st.values[k])}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>` : '')
    + missing
    + (r.ncm?.notes ? `<p class="muted small">${esc(r.ncm.notes)}</p>` : '');
};
$('#p-tax-edit').addEventListener('click', () => { try { sessionStorage.setItem('openNcm', $('#p-tax-edit').dataset.code); } catch { /* abre só a tela */ } });

const queueTaxPreview = () => { clearTimeout(taxTimer); taxTimer = setTimeout(renderTaxPreview, 300); };
form.elements.ncm.addEventListener('input', queueTaxPreview);

// Sugestões de NCM (produto e edição em massa): código e descrição
let ncmOptTimer = null;
async function fillNcmOptions(input) {
  const q = input.value.trim();
  if (q.length < 2) return;
  let d;
  try { d = await api('GET', `/api/admin/ncm?q=${encodeURIComponent(q)}&active=1&limit=20`); } catch { return; }
  $('#ncm-options').innerHTML = d.items.map((n) => `<option value="${n.code}">${esc(n.description)}</option>`).join('');
}
for (const el of [form.elements.ncm, $('#bulk-form').elements.ncm]) {
  el.addEventListener('input', () => { clearTimeout(ncmOptTimer); ncmOptTimer = setTimeout(() => fillNcmOptions(el), 200); });
}

// =================================================================== Produto do tipo Serviço: NBS e município (código IBGE)
const SERVICE_TAX_LABELS = [['item_lc116', 'Item da LC 116'], ['iss_rate', 'ISS', '%'],
  ...TAX_LABELS.filter(([k]) => ['cst_pis', 'pis_rate', 'cst_cofins', 'cofins_rate'].includes(k) || REFORM_KEYS.includes(k))];
try { $('#p-tax-ibge').value = localStorage.getItem('taxIbge') || ''; } catch { /* sem armazenamento */ }

// Mostra os campos do tipo escolhido; os valores do outro tipo continuam guardados
window.syncTaxType = () => {
  form.querySelector('.prod-pane[data-pane="tax"]').classList.toggle('is-service', form.elements.tax_type.value === 'service');
};

async function renderServicePreview(seq) {
  const nbs = form.elements.nbs.value.trim();
  const ibge = $('#p-tax-ibge').value.trim();
  let r;
  try {
    r = await api('POST', '/api/admin/nbs/resolve', { nbs, ibge });
  } catch (err) {
    if (seq === taxSeq) $('#p-tax-result').innerHTML = `<p class="msg error">${esc(err.message)}</p>`;
    return;
  }
  if (seq !== taxSeq) return;
  $('#p-nbs-desc').textContent = r.nbs?.description || '';
  const warn = !nbs ? 'Serviço sem NBS: escolha uma NBS para receber a tributação.'
    : !r.nbs?.registered ? `A NBS ${nbs} não está cadastrada: cadastre-a na tela NCM e NBS, aba NBS.`
    : !r.nbs.active ? 'Esta NBS está inativa.'
    : !ibge ? 'Informe o código IBGE do município para ver a alíquota dele; sem município, valem a NBS e a regra de todos os municípios.' : '';
  const where = r.municipality ? `<p class="muted small">Município ${esc(r.municipality.name || r.municipality.code)} (${esc(r.municipality.uf)})</p>` : '';
  const rows = SERVICE_TAX_LABELS.filter(([k]) => r.values[k] !== undefined);
  $('#p-tax-result').innerHTML = (warn ? `<p class="tax-warn">${esc(warn)}</p>` : '') + where
    + (rows.length ? `<table class="dash-table tax-result"><thead><tr><th>Campo</th><th>Valor</th><th>Vem de</th></tr></thead><tbody>
        ${rows.map(([k, label, unit]) => `<tr><td>${label}</td><td><strong>${unit ? pct(r.values[k]) : esc(r.values[k])}</strong></td><td>${esc(r.sources[k])}</td></tr>`).join('')}
      </tbody></table>` : (r.nbs?.registered ? '<p class="muted small">Nenhum valor configurado para esta NBS neste município.</p>' : ''))
    + (r.notes.length ? `<p class="muted small">${r.notes.map(esc).join(' · ')}</p>` : '');
}

form.elements.tax_type.addEventListener('change', () => { syncTaxType(); renderTaxPreview(); });
form.elements.nbs.addEventListener('input', queueTaxPreview);
$('#p-tax-ibge').addEventListener('input', () => {
  try { localStorage.setItem('taxIbge', $('#p-tax-ibge').value.trim()); } catch { /* preferência não essencial */ }
  queueTaxPreview();
});

// Sugestões de NBS: código e descrição
let nbsOptTimer = null;
form.elements.nbs.addEventListener('input', () => {
  clearTimeout(nbsOptTimer);
  nbsOptTimer = setTimeout(async () => {
    const q = form.elements.nbs.value.trim();
    if (q.length < 2) return;
    let d;
    try { d = await api('GET', `/api/admin/nbs?q=${encodeURIComponent(q)}&active=1&limit=20`); } catch { return; }
    $('#nbs-options').innerHTML = d.items.map((n) => `<option value="${n.code}">${esc(n.description)}</option>`).join('');
  }, 200);
});
