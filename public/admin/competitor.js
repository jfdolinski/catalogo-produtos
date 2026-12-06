// Preços da concorrência: o JSON colado (consulta de preços) vira uma tabela com médias.
// Usado na Fila de atualização e na aba "Preços Concorrência" do cadastro. Usa $, api, esc, fmtN, fmtDate e setMsg.
const cpMoney = (v) => (v === null || v === undefined ? '' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const cpAvg = (list, key) => {
  const vals = list.map((r) => r[key]).filter((v) => v !== null && v !== undefined);
  return vals.length ? vals.reduce((a, v) => a + Number(v), 0) / vals.length : null;
};
const cpDate = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

// Parece o JSON da consulta de preços? (para a cola fora da caixa de texto)
function looksLikeCompetitorJson(text) {
  const t = text.trim();
  return t.startsWith('{') && t.includes('"produtos"') && t.includes('"valor"');
}

function renderCompetitorTable(box, prices, onDelete) {
  if (!prices.length) { box.innerHTML = '<p class="muted small">Nenhum preço da concorrência guardado para este produto.</p>'; return; }
  const prs = prices.map((r) => r.price);
  const min = Math.min(...prs);
  const max = Math.max(...prs);
  const avg = cpAvg(prices, 'price');
  const ufs = [...new Set(prices.map((r) => [r.city, r.uf].filter(Boolean).join('/')).filter(Boolean))].join(', ');
  box.innerHTML = `
    <div class="cp-summary">
      <span><strong>${fmtN(prices.length)}</strong> venda(s)${ufs ? ` em ${esc(ufs)}` : ''}</span>
      <span>Menor <strong>${cpMoney(min)}</strong></span>
      <span>Média <strong>${cpMoney(avg)}</strong></span>
      <span>Maior <strong>${cpMoney(max)}</strong></span>
      ${onDelete ? '<button type="button" class="link small danger" data-cp-clear>Apagar todos</button>' : ''}
    </div>
    <div class="dash-table-wrap cp-wrap">
    <table class="dash-table cp-table">
      <thead><tr><th>Data</th><th>Estabelecimento</th><th>Endereço</th><th>Descrição na nota</th><th>NCM</th><th>Nº doc.</th>
        <th class="num">Distância</th><th class="num">Preço tabela</th><th class="num">Desconto</th><th class="num">Preço pago</th>${onDelete ? '<th></th>' : ''}</tr></thead>
      <tbody>${prices.map((r) => `<tr>
        <td class="small nowrap">${cpDate(r.sold_at)}</td>
        <td>${esc(r.store_name || r.company_name)}${r.store_name && r.company_name ? `<br><small class="muted">${esc(r.company_name)}</small>` : ''}</td>
        <td class="small">${esc(r.address)}${r.district ? `<br><span class="muted">${esc(r.district)}${r.city ? ` · ${esc(r.city)}/${esc(r.uf)}` : ''}</span>` : ''}</td>
        <td class="small">${esc(r.description)}</td>
        <td class="small">${esc(r.ncm)}</td>
        <td class="small">${esc(r.doc_number)}</td>
        <td class="num small">${r.distance_km === null ? '' : `${String(r.distance_km).replace('.', ',')} km`}</td>
        <td class="num">${cpMoney(r.list_price)}</td>
        <td class="num">${r.discount ? cpMoney(r.discount) : ''}</td>
        <td class="num"><strong>${cpMoney(r.price)}</strong></td>
        ${onDelete ? `<td><button type="button" class="link small danger" data-cp-del="${r.id}" title="Apagar esta venda">✕</button></td>` : ''}
      </tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="6">Média</th>
        <th class="num">${(() => { const d = cpAvg(prices, 'distance_km'); return d === null ? '' : `${d.toFixed(2).replace('.', ',')} km`; })()}</th>
        <th class="num">${cpMoney(cpAvg(prices, 'list_price'))}</th>
        <th class="num">${cpMoney(cpAvg(prices, 'discount'))}</th>
        <th class="num">${cpMoney(avg)}</th>${onDelete ? '<th></th>' : ''}</tr></tfoot>
    </table></div>`;
  if (!onDelete) return;
  box.querySelector('[data-cp-clear]').addEventListener('click', () => {
    if (confirm(`Apagar os ${prices.length} preços da concorrência deste produto?`)) onDelete(null);
  });
  box.querySelectorAll('[data-cp-del]').forEach((b) => b.addEventListener('click', () => onDelete(Number(b.dataset.cpDel))));
}

// Liga uma caixa de colar + tabela a um produto. getId devolve o id do produto aberto.
// onFilled recebe { name, ncm } quando o servidor preencheu o produto sem nome ou sem NCM.
function competitorWidget({ paste, msg, table, count, getId, onFilled }) {
  const show = (prices) => {
    renderCompetitorTable($(table), prices, remove);
    if (count) $(count).textContent = prices.length || '';
  };
  async function remove(priceId) {
    const id = getId();
    try {
      await api('DELETE', `/api/admin/products/${id}/competitor-prices${priceId ? `/${priceId}` : ''}`);
      const r = await api('GET', `/api/admin/products/${id}/competitor-prices`);
      show(r.prices);
      setMsg(msg, priceId ? 'Venda apagada.' : 'Preços apagados.');
    } catch (err) { setMsg(msg, err.message, 'error'); }
  }
  async function save(text) {
    const id = getId();
    if (!id || !text.trim()) return;
    setMsg(msg, 'Gravando preços…', 'info');
    try {
      const r = await api('POST', `/api/admin/products/${id}/competitor-prices`, { data: text });
      $(paste).value = '';
      show(r.prices);
      const parts = [`${fmtN(r.added)} venda(s) nova(s)`];
      if (r.filled?.name) parts.push(`nome preenchido: ${r.filled.name}`);
      if (r.filled?.ncm) parts.push(`NCM preenchido: ${r.filled.ncm}`);
      if (r.filled && Object.keys(r.filled).length) onFilled?.(r.filled);
      if (r.existing) parts.push(`${fmtN(r.existing)} já estava(m) guardada(s)`);
      if (r.ignored.length) parts.push(`${fmtN(r.ignored.length)} ignorada(s): ${[...new Set(r.ignored.map((x) => x.reason))].slice(0, 3).join('; ')}`);
      setMsg(msg, `${parts.join(', ')}.`, r.ignored.length ? 'info' : 'ok');
    } catch (err) { setMsg(msg, err.message, 'error'); }
  }
  // Grava logo depois de colar; digitar à mão e sair da caixa também grava
  $(paste).addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') || '';
    if (!text.trim()) return;
    e.preventDefault();
    e.stopPropagation();
    save(text);
  });
  $(paste).addEventListener('change', () => save($(paste).value));
  return {
    show: (prices) => { $(paste).value = ''; setMsg(msg, ''); show(prices || []); },
    save,
  };
}
