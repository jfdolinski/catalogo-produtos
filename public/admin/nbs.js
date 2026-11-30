// Tela NCM e NBS, aba "NBS (serviços)": cadastro da NBS e alíquotas por município (código IBGE).
// Usa $, api, esc, fmtN, fmtDay, REFORM_KEYS de app.js, setMsg de update.js e pct/dash de ncm.js.
const nbsState = { items: [], total: 0, page: 1, current: null, timer: null, rule: null };
const nbsForm = $('#nbs-form');
const NBS_TEXT = ['code', 'description', 'item_lc116', 'iss_rate', 'cst_pis', 'pis_rate', 'cst_cofins', 'cofins_rate', ...REFORM_KEYS, 'notes'];
const NBS_RULE_TEXT = ['municipality', 'iss_rate', 'ibs_mun_rate', 'ibs_mun_reduction', 'notes'];
const fmtNbsCode = (c) => String(c).replace(/^(\d)(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3.$4');

document.querySelector('.ncm-tabs button[data-ntab="nbs"]').addEventListener('click', () => loadNbs());

async function loadNbs({ more = false } = {}) {
  nbsState.page = more ? nbsState.page + 1 : 1;
  let d;
  try { d = await api('GET', `/api/admin/nbs?q=${encodeURIComponent($('#nbs-q').value.trim())}&limit=100&page=${nbsState.page}`); } catch (err) { setMsg('#nbs-msg', err.message, 'error'); return; }
  nbsState.items = more ? [...nbsState.items, ...d.items] : d.items;
  nbsState.total = d.total;
  $('#nbs-count').textContent = `Mostrando ${fmtN(nbsState.items.length)} de ${fmtN(d.total)}`;
  renderNbsList();
  $('#nbs-more').classList.toggle('hidden', nbsState.items.length >= d.total);
}

function renderNbsList() {
  $('#nbs-list').innerHTML = nbsState.items.length ? nbsState.items.map((n) => `
    <li data-id="${n.id}" class="${nbsState.current?.id === n.id ? 'selected' : ''}">
      <div class="co-name">${esc(fmtNbsCode(n.code))}${n.active ? '' : ' <span class="muted small">(inativa)</span>'}</div>
      <div class="small">${esc(n.description)}</div>
      <div class="muted small">${n.item_lc116 ? `LC 116: ${esc(n.item_lc116)} · ` : ''}${fmtN(n.rules)} município(s) · ${fmtN(n.products)} serviço(s)</div>
    </li>`).join('') : `<li class="muted small">${$('#nbs-q').value.trim() ? 'Nada encontrado.' : 'Nenhuma NBS cadastrada. Importe a lista na aba Importar planilha.'}</li>`;
  $('#nbs-list').querySelectorAll('li[data-id]').forEach((li) => li.addEventListener('click', () => openNbs(Number(li.dataset.id))));
}

$('#nbs-q').addEventListener('input', () => { clearTimeout(nbsState.timer); nbsState.timer = setTimeout(loadNbs, 250); });
$('#nbs-more-btn').addEventListener('click', () => loadNbs({ more: true }));

function showNbs(n) {
  nbsState.current = n;
  nbsForm.reset();
  if (n) {
    for (const k of NBS_TEXT) nbsForm.elements[k].value = n[k];
    nbsForm.elements.code.value = fmtNbsCode(n.code);
    nbsForm.elements.active.checked = n.active;
  }
  $('#nbs-title').textContent = n ? `NBS ${fmtNbsCode(n.code)}` : 'Nova NBS';
  $('#nbs-meta').textContent = n ? `${fmtN(n.products)} serviço(s) usam esta NBS · alterada em ${fmtDay(n.updated_at)}` : '';
  $('#nbs-delete').classList.toggle('hidden', !n);
  $('#nbs-empty').classList.add('hidden');
  nbsForm.classList.remove('hidden');
  $('#nbs-rules-block').classList.toggle('hidden', !n);
  setMsg('#nbs-msg', '');
  if (n) renderNbsRules(n.rule_list);
  renderNbsList();
}

async function openNbs(id) {
  try { showNbs(await api('GET', `/api/admin/nbs/${id}`)); } catch (err) { setMsg('#nbs-msg', err.message, 'error'); }
}
$('#nbs-new').addEventListener('click', () => { showNbs(null); nbsForm.elements.code.focus(); });

nbsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { active: nbsForm.elements.active.checked };
  for (const k of NBS_TEXT) body[k] = nbsForm.elements[k].value;
  try {
    const n = nbsState.current ? await api('PUT', `/api/admin/nbs/${nbsState.current.id}`, body) : await api('POST', '/api/admin/nbs', body);
    showNbs(n);
    setMsg('#nbs-msg', 'NBS salva.');
    loadNbs();
  } catch (err) { setMsg('#nbs-msg', err.message, 'error'); }
});

$('#nbs-delete').addEventListener('click', async () => {
  const n = nbsState.current;
  if (!n || !confirm(`Excluir a NBS ${fmtNbsCode(n.code)} e as alíquotas por município?`)) return;
  try {
    await api('DELETE', `/api/admin/nbs/${n.id}`);
    nbsState.current = null;
    nbsForm.classList.add('hidden');
    $('#nbs-rules-block').classList.add('hidden');
    $('#nbs-empty').classList.remove('hidden');
    loadNbs();
  } catch (err) { setMsg('#nbs-msg', err.message, 'error'); }
});

// ---- Alíquotas por município
const nbsRuleForm = $('#nbs-rule-form');

function renderNbsRules(rules) {
  nbsState.current.rule_list = rules;
  $('#nbs-rule-rows').innerHTML = rules.length ? rules.map((r) => `<tr>
      <td><strong>${r.ibge ? dash(r.municipality) : 'Todos os municípios'}</strong></td><td>${r.ibge ? esc(r.ibge) : '—'}</td><td>${dash(r.uf)}</td>
      <td class="num">${pct(r.iss_rate)}</td><td class="num">${pct(r.ibs_mun_rate)}</td><td class="num">${pct(r.ibs_mun_reduction)}</td>
      <td><button type="button" data-nbs-rule="${r.id}">Editar</button></td></tr>`).join('')
    : '<tr><td colspan="7" class="muted small">Nenhuma alíquota por município. Sem elas, vale o ISS padrão da NBS.</td></tr>';
  $('#nbs-rule-rows').querySelectorAll('[data-nbs-rule]').forEach((b) => b.addEventListener('click', () => openNbsRule(rules.find((r) => r.id === Number(b.dataset.nbsRule)))));
}

const syncNbsRuleAll = () => {
  const all = $('#nbs-rule-all').checked;
  for (const k of ['ibge', 'municipality']) { nbsRuleForm.elements[k].disabled = all; if (all) nbsRuleForm.elements[k].value = ''; }
};
$('#nbs-rule-all').addEventListener('change', syncNbsRuleAll);

function openNbsRule(r) {
  nbsState.rule = r || null;
  nbsRuleForm.reset();
  $('#nbs-rule-title').textContent = r ? 'Editar alíquota' : `Nova alíquota da NBS ${fmtNbsCode(nbsState.current.code)}`;
  // Ao editar, o município fica fixo (só o nome muda); para trocar, exclua e crie outra
  $('#nbs-rule-where').classList.toggle('hidden', !!r);
  $('#nbs-rule-fixed').classList.toggle('hidden', !r);
  $('#nbs-rule-fixed').innerHTML = r ? (r.ibge ? `Município: <strong>${esc(r.ibge)}</strong> (${esc(r.uf)})` : '<strong>Todos os municípios</strong>') : '';
  $('#nbs-rule-delete').classList.toggle('hidden', !r);
  if (r) for (const k of NBS_RULE_TEXT) nbsRuleForm.elements[k].value = r[k];
  if (r) nbsRuleForm.elements.municipality.disabled = false;
  syncNbsRuleAll();
  setMsg('#nbs-rule-msg', '');
  $('#nbs-rule-dialog').showModal();
}
$('#nbs-rule-new').addEventListener('click', () => openNbsRule());

nbsRuleForm.addEventListener('submit', async (e) => {
  if (e.submitter?.value !== 'ok') return;
  e.preventDefault();
  const body = {};
  for (const k of NBS_RULE_TEXT) body[k] = nbsRuleForm.elements[k].value;
  try {
    let r;
    if (nbsState.rule) r = await api('PUT', `/api/admin/nbs/rules/${nbsState.rule.id}`, body);
    else {
      body.ibges = $('#nbs-rule-all').checked ? [''] : nbsRuleForm.elements.ibge.value.split(/[,;\s]+/).filter(Boolean);
      r = await api('POST', `/api/admin/nbs/${nbsState.current.id}/rules`, body);
    }
    $('#nbs-rule-dialog').close();
    renderNbsRules(r.rule_list);
    loadNbs();
  } catch (err) { setMsg('#nbs-rule-msg', err.message, 'error'); }
});

$('#nbs-rule-delete').addEventListener('click', async () => {
  if (!confirm('Excluir esta alíquota?')) return;
  try {
    const r = await api('DELETE', `/api/admin/nbs/rules/${nbsState.rule.id}`);
    $('#nbs-rule-dialog').close();
    renderNbsRules(r.rule_list);
    loadNbs();
  } catch (err) { setMsg('#nbs-rule-msg', err.message, 'error'); }
});
