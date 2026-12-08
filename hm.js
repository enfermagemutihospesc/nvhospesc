// ════════════════════════════════════════════════════════════════════════════
// OBSERVAÇÃO DE HIGIENE DAS MÃOS (módulo 🧼) – Busca Ativa NSP/CCIH
// Sessão de observação direta (OMS/Anvisa): até 3 profissionais ao mesmo
// tempo, identificados só pela categoria. Cada oportunidade vira UMA LINHA na
// planilha de respostas da observação (Apps Script, ação nsp_hm).
//
// Offline: a sessão em andamento fica no aparelho (localStorage) e sobrevive a
// fechar o app. Ao encerrar, vai para o Firestore (hm__<data>_<id>) e para uma
// fila própria de envio à planilha, que só sai da fila quando a planilha confirma.
// Usa as funções gerais do app.js (Store, apsFetch, toast, esc, pct, ...).
// ════════════════════════════════════════════════════════════════════════════
'use strict';

const HM = CFG.HM;
const HM_KEY_SES = 'nsp_hm_sessao';     // sessão em andamento
const HM_KEY_PEND = 'nsp_hm_pend';      // sessões encerradas ainda não confirmadas pela planilha
const HM_LETRAS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

let hmSes = null;                       // sessão em andamento
let hmEscolha = { setor: '', turno: '' };
let hmRegLetra = '', hmRegMom = [];
let hmTimer = null;

function _hmLer(k, padrao) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : padrao; } catch (e) { return padrao; } }
function _hmGravar(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { console.warn('hm:', e); } }
function _hmSalvarSes() { _hmGravar(HM_KEY_SES, hmSes); }
function _hmNomeObs() { return perfil && perfil.nome ? perfil.nome : usuarioEmail; }
function _hmFez(op) { return op.acao !== 'Não realizada'; }
function _hmIdxAcao(a) { return Math.max(0, HM.ACOES.indexOf(a)); }
function _hmMMSS(ms) { const s = Math.max(0, Math.floor(ms / 1000)); return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60); }
function _hmHora(iso) { const d = new Date(iso); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
function _hmPl(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }
function _hmTurnoAgora() { const h = new Date().getHours(); return h >= 7 && h < 19 ? 'Diurno' : 'Noturno'; }

// ── NAVEGAÇÃO ───────────────────────────────────────────────────────────────
function irHM() {
  hmSes = _hmLer(HM_KEY_SES, null);
  mostrarTela('t-hm');
  if (hmSes) hmMostrarSessao(); else hmMostrarInicio();
  hmReenviar();
}
function sairHM() { _hmPararTimer(); irPainel(); }
function hmNova() { hmMostrarInicio(); }
function _hmView(id) {
  document.querySelectorAll('#t-hm .hm-view').forEach(v => { v.style.display = v.id === id ? '' : 'none'; });
  window.scrollTo(0, 0);
}

// ── 1. NOVA SESSÃO ──────────────────────────────────────────────────────────
function hmMostrarInicio() {
  _hmPararTimer();
  if (!hmEscolha.turno) hmEscolha.turno = _hmTurnoAgora();
  try { hmEscolha.setor = hmEscolha.setor || localStorage.getItem('nsp_hm_setor') || ''; } catch (e) {}
  document.getElementById('hm-titulo').textContent = '🧼 Observação de higiene das mãos';
  document.getElementById('hm-sub').textContent = 'Nova sessão';
  document.getElementById('hm-observador').textContent = _hmNomeObs();
  _hmOpcoes('hm-setores', HM.SETORES, hmEscolha.setor, 'setor');
  _hmOpcoes('hm-turnos', HM.TURNOS, hmEscolha.turno, 'turno');
  _hmMostrarPendentes();
  _hmView('hm-v-ini');
}
function _hmOpcoes(alvo, lista, sel, campo) {
  document.getElementById(alvo).innerHTML = lista.map(x =>
    `<button type="button" class="hm-op" data-campo="${campo}" data-v="${esc(x)}" aria-pressed="${x === sel}">${esc(x)}</button>`).join('');
}
function _hmAoEscolher(ev) {
  const b = ev.target.closest('.hm-op[data-campo]');
  if (!b) return;
  hmEscolha[b.dataset.campo] = b.dataset.v;
  b.parentNode.querySelectorAll('.hm-op').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
}
function _hmMostrarPendentes() {
  const n = _hmLer(HM_KEY_PEND, []).length;
  document.getElementById('hm-pend').innerHTML = n
    ? `<div class="hm-aviso pend">⏳ ${_hmPl(n, 'sessão aguardando', 'sessões aguardando')} envio para a planilha. Elas são enviadas sozinhas quando houver internet.</div>` : '';
}

function hmIniciar() {
  if (!hmEscolha.setor) { toast('Escolha o setor', true); return; }
  if (!hmEscolha.turno) { toast('Escolha o turno', true); return; }
  try { localStorage.setItem('nsp_hm_setor', hmEscolha.setor); } catch (e) {}
  hmSes = {
    id: uid(), data: hojeISO(), setor: hmEscolha.setor, turno: hmEscolha.turno,
    observador: _hmNomeObs(), observadorEmail: usuarioEmail,
    inicio: agoraISO(), profs: [], ops: []
  };
  _hmSalvarSes();
  hmMostrarSessao();
  abrirModal('modal-hm-prof');
}

// ── 2. SESSÃO EM ANDAMENTO ──────────────────────────────────────────────────
function hmMostrarSessao() {
  document.getElementById('hm-titulo').textContent = 'Sessão em andamento';
  document.getElementById('hm-sub').textContent = hmSes.setor + ' · ' + hmSes.turno;
  document.getElementById('hm-dur').textContent = pad2(HM.DURACAO_MIN) + ':00';
  _hmView('hm-v-ses');
  hmRenderSessao();
  _hmPararTimer();
  _hmTick();
  hmTimer = setInterval(_hmTick, 1000);
}
function _hmPararTimer() { if (hmTimer) { clearInterval(hmTimer); hmTimer = null; } }
function _hmTick() {
  if (!hmSes) return _hmPararTimer();
  const ms = Date.now() - new Date(hmSes.inicio).getTime(), lim = HM.DURACAO_MIN * 60000;
  document.getElementById('hm-tempo').textContent = _hmMMSS(ms);
  document.getElementById('hm-barra-fill').style.width = Math.min(100, 100 * ms / lim) + '%';
  document.querySelector('.hm-tempo-l').classList.toggle('passou', ms >= lim);
}

function _hmAtivos() { return hmSes.profs.filter(p => p.ativo); }
function hmRenderSessao() {
  const ops = hmSes.ops, fez = ops.filter(_hmFez).length;
  document.getElementById('hm-cont-op').textContent = _hmPl(ops.length, 'oportunidade', 'oportunidades');
  document.getElementById('hm-cont-hm').textContent = fez + ' com higiene';
  const ativos = _hmAtivos();
  document.getElementById('hm-profs').innerHTML = ativos.length ? ativos.map(p => {
    const dele = ops.filter(o => o.prof === p.letra);
    const tags = dele.slice(-4).map(o => `<span class="hm-tag hm-a${_hmIdxAcao(o.acao)}">${esc(o.acao)}</span>`).join('');
    return `<div class="hm-prof">
      <div class="hm-prof-cab">
        <span class="hm-letra">${p.letra}</span>
        <div><b>${esc(p.cat)}</b><small>${_hmPl(dele.length, 'oportunidade', 'oportunidades')} · ${dele.filter(_hmFez).length} com higiene</small></div>
        <button type="button" class="hm-x" data-hm="tirar" data-l="${p.letra}" aria-label="Parar de observar ${esc(p.cat)}">✕</button>
      </div>
      ${tags ? `<div class="hm-tags">${tags}</div>` : ''}
      <button type="button" class="hm-mais" data-hm="op" data-l="${p.letra}">+ Oportunidade</button>
    </div>`;
  }).join('') : '<p class="hint" style="text-align:center;padding:14px 0;">Adicione o(s) profissional(is) que você vai observar.</p>';
  document.getElementById('hm-btn-add').style.display = ativos.length >= HM.MAX_PROFISSIONAIS ? 'none' : '';
}

function _hmAoClicarProfs(ev) {
  const b = ev.target.closest('[data-hm]');
  if (!b) return;
  const letra = b.dataset.l;
  if (b.dataset.hm === 'op') hmAbrirRegistro(letra);
  else if (b.dataset.hm === 'tirar') hmTirarProf(letra);
}

function hmAddProf(cat) {
  if (!hmSes) return;
  if (_hmAtivos().length >= HM.MAX_PROFISSIONAIS) { toast(`No máximo ${HM.MAX_PROFISSIONAIS} profissionais ao mesmo tempo`, true); return; }
  const letra = HM_LETRAS[hmSes.profs.length] || String(hmSes.profs.length + 1);
  hmSes.profs.push({ letra, cat, ativo: true });
  _hmSalvarSes();
  fecharModal('modal-hm-prof');
  hmRenderSessao();
}
// Tirar da tela: quem já tem oportunidades continua nos dados (libera a vaga
// para observar outro profissional); quem não tem nenhuma é apagado.
function hmTirarProf(letra) {
  const p = hmSes.profs.find(x => x.letra === letra);
  if (!p) return;
  const temOps = hmSes.ops.some(o => o.prof === letra);
  if (temOps && !confirm(`Parar de observar ${p.letra} · ${p.cat}? As oportunidades já registradas continuam na sessão.`)) return;
  if (temOps) p.ativo = false; else hmSes.profs = hmSes.profs.filter(x => x.letra !== letra);
  _hmSalvarSes();
  hmRenderSessao();
}

// ── 3. REGISTRAR OPORTUNIDADE ───────────────────────────────────────────────
function hmAbrirRegistro(letra) {
  const p = hmSes.profs.find(x => x.letra === letra);
  if (!p) return;
  hmRegLetra = letra; hmRegMom = [];
  const n = hmSes.ops.filter(o => o.prof === letra).length + 1;
  document.getElementById('hm-reg-tit').textContent = `${p.letra} · ${p.cat} · oportunidade ${n}`;
  document.getElementById('hm-momentos').innerHTML = HM.MOMENTOS.map((m, i) =>
    `<button type="button" class="hm-mom" data-m="${i}" aria-pressed="false"><span>${i + 1}</span>${esc(m)}</button>`).join('');
  document.getElementById('hm-acoes').innerHTML = HM.ACOES.map((a, i) =>
    `<button type="button" class="hm-acao a${i}" data-a="${esc(a)}">${esc(a)}</button>`).join('');
  abrirModal('modal-hm-reg');
}
function _hmAoClicarRegistro(ev) {
  const m = ev.target.closest('.hm-mom');
  if (m) {
    const i = Number(m.dataset.m), on = m.getAttribute('aria-pressed') !== 'true';
    m.setAttribute('aria-pressed', String(on));
    hmRegMom = on ? hmRegMom.concat(i) : hmRegMom.filter(x => x !== i);
    return;
  }
  const a = ev.target.closest('.hm-acao');
  if (!a) return;
  if (!hmRegMom.length) { toast('Marque pelo menos um momento', true); return; }
  const p = hmSes.profs.find(x => x.letra === hmRegLetra);
  hmSes.ops.push({
    id: hmSes.id + '-' + (hmSes.ops.length + 1) + '-' + uid().slice(-4),
    prof: p.letra, cat: p.cat,
    momentos: hmRegMom.slice().sort().map(i => HM.MOMENTOS[i]),
    acao: a.dataset.a, em: agoraISO()
  });
  _hmSalvarSes();
  fecharModal('modal-hm-reg');
  hmRenderSessao();
  toast('✓ ' + p.letra + ' · ' + a.dataset.a);
}

function hmDesfazer() {
  if (!hmSes || !hmSes.ops.length) { toast('Nada para desfazer'); return; }
  const o = hmSes.ops.pop();
  _hmSalvarSes();
  hmRenderSessao();
  toast('↶ Desfeito: ' + o.prof + ' · ' + o.acao);
}

// ── 4. ENCERRAR E ENVIAR ────────────────────────────────────────────────────
async function hmEncerrar() {
  if (!hmSes) return;
  if (!hmSes.ops.length) {
    if (!confirm('Nenhuma oportunidade registrada. Descartar esta sessão?')) return;
    hmSes = null; _hmGravar(HM_KEY_SES, null); hmMostrarInicio(); return;
  }
  if (!confirm(`Encerrar a sessão com ${_hmPl(hmSes.ops.length, 'oportunidade', 'oportunidades')}?`)) return;
  const s = hmSes;
  s.fim = agoraISO();
  s.profs = s.profs.filter(p => s.ops.some(o => o.prof === p.letra)).map(p => ({ letra: p.letra, cat: p.cat }));
  s.total = s.ops.length;
  s.comHigiene = s.ops.filter(_hmFez).length;
  s.enviadaPlanilha = false;

  // 1) Firestore (painel do app). Offline: fica na fila do próprio Firebase.
  try { await Store.set('hm_sessoes', s.data + '_' + s.id, s); }
  catch (e) { console.error(e); toast('Erro ao salvar a sessão: ' + msgErro(e) + '. Ela continua guardada no aparelho.', true); return; }

  // 2) Planilha (Apps Script): fila própria, só sai quando a planilha confirma
  const pend = _hmLer(HM_KEY_PEND, []);
  pend.push(s);
  _hmGravar(HM_KEY_PEND, pend);
  hmSes = null;
  _hmGravar(HM_KEY_SES, null);
  _hmPararTimer();
  hmMostrarResumo(s, 'enviando');
  const r = await hmReenviar();
  hmMostrarResumo(s, r.falhou ? 'pend' : r.enviadas.indexOf(s.id) >= 0 ? 'ok' : 'pend');
}

function _hmLinhasParaPlanilha(s) {
  return s.ops.map(o => ({
    id: o.id, carimbo: o.em, categoria: o.cat, momentos: o.momentos.join('; '), acao: o.acao,
    setor: s.setor, turno: s.turno, sessao: s.id, profissional: o.prof,
    observador: s.observador, inicio: s.inicio, fim: s.fim
  }));
}

let _hmEnviando = false;
async function hmReenviar() {
  const res = { enviadas: [], falhou: false };
  if (_hmEnviando || modoLocal || !CFG.APPS_SCRIPT_URL || !navigator.onLine) { res.falhou = true; return res; }
  if (!auth || !auth.currentUser) { res.falhou = true; return res; }
  _hmEnviando = true;
  try {
    for (const s of _hmLer(HM_KEY_PEND, [])) {
      let r = null;
      try { r = await apsFetch({ action: 'nsp_hm', sessao: s.id, itens: _hmLinhasParaPlanilha(s) }); }
      catch (e) { console.warn('HM (planilha):', e); res.falhou = true; break; }   // sem rede: tenta depois
      if (!r || r.status !== 'ok') { console.warn('HM: planilha recusou', r); res.falhou = true; break; }
      _hmGravar(HM_KEY_PEND, _hmLer(HM_KEY_PEND, []).filter(x => x.id !== s.id));
      res.enviadas.push(s.id);
      Store.merge('hm_sessoes', s.data + '_' + s.id, { enviadaPlanilha: true }).catch(() => {});
    }
  } finally { _hmEnviando = false; }
  const ini = document.getElementById('hm-v-ini');
  if (ini && ini.style.display !== 'none') _hmMostrarPendentes();
  return res;
}

function hmMostrarResumo(s, estado) {
  document.getElementById('hm-titulo').textContent = 'Sessão encerrada';
  document.getElementById('hm-sub').textContent =
    `${s.setor} · ${s.turno} · ${_hmHora(s.inicio)} a ${_hmHora(s.fim)} (${Math.round((new Date(s.fim) - new Date(s.inicio)) / 60000)} min)`;
  const porProf = s.profs.map(p => {
    const d = s.ops.filter(o => o.prof === p.letra);
    return `<tr><td>${p.letra} · ${esc(p.cat)}</td><td style="text-align:right;"><b>${d.filter(_hmFez).length}/${d.length}</b></td></tr>`;
  }).join('');
  const acoes = HM.ACOES.map((a, i) => {
    const n = s.ops.filter(o => o.acao === a).length;
    return n ? `<span class="hm-tag hm-a${i}">${esc(a)} ${n}</span>` : '';
  }).join('');
  const aviso = estado === 'ok'
    ? `<div class="hm-aviso ok">✓ <b>Enviado para a planilha</b> · ${_hmPl(s.ops.length, 'linha', 'linhas')}, uma por oportunidade</div>`
    : estado === 'enviando'
      ? '<div class="hm-aviso pend">⏳ Enviando para a planilha…</div>'
      : '<div class="hm-aviso pend">⏳ <b>Salvo no aparelho.</b> Vai para a planilha sozinho quando houver internet.</div>';
  document.getElementById('hm-resumo').innerHTML = `
    <div class="ind-grid">
      <div class="ind-card verde"><span class="ind-card-l">Adesão nesta sessão</span><span class="ind-card-v">${pct(s.comHigiene, s.total, 1)}</span><span class="ind-card-s">${s.comHigiene} de ${s.total} oportunidades com higiene</span></div>
    </div>
    <div class="secao"><div class="secao-t">Por profissional</div><div class="secao-c"><table class="tab-simples">${porProf}</table></div></div>
    <div class="secao"><div class="secao-t">Ação</div><div class="secao-c"><div class="hm-tags">${acoes}</div></div></div>
    ${aviso}`;
  _hmView('hm-v-res');
}

// ── 5. PAINEL ───────────────────────────────────────────────────────────────
function irHMPainel() { _hmPararTimer(); mostrarTela('t-hm-painel'); renderHMPainel(); }

function _hmPeriodo(v) {
  const h = new Date(), y = h.getFullYear(), m = h.getMonth();
  const mesIso = (yy, mm) => isoDeData(new Date(yy, mm, 1));
  const fimIso = (yy, mm) => isoDeData(new Date(yy, mm + 1, 0));
  const nomes = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  if (v === 'mes_ant') { const d = new Date(y, m - 1, 1); return { de: mesIso(d.getFullYear(), d.getMonth()), ate: fimIso(d.getFullYear(), d.getMonth()), nome: nomes[d.getMonth()] + '/' + d.getFullYear() }; }
  if (v === 'tri') { const t = Math.floor(m / 3) * 3; return { de: mesIso(y, t), ate: fimIso(y, t + 2), nome: (t / 3 + 1) + 'º trimestre/' + y }; }
  return { de: mesIso(y, m), ate: fimIso(y, m), nome: nomes[m] + '/' + y };
}

async function renderHMPainel() {
  const el = document.getElementById('hmp-conteudo');
  const per = _hmPeriodo(gf('hmp-periodo') || 'mes');
  el.innerHTML = '<div class="ind-vazio">Carregando…</div>';
  let sessoes = [];
  try { sessoes = await Store.range('hm_sessoes', 'data', per.de, per.ate); }
  catch (e) { el.innerHTML = `<div class="ind-vazio">Erro ao carregar: ${esc(msgErro(e))}</div>`; return; }
  const ops = [];
  sessoes.forEach(s => (s.ops || []).forEach(o => ops.push({ ...o, setor: s.setor })));
  if (!ops.length) { el.innerHTML = `<div class="ind-vazio">Nenhuma observação registrada pelo app em ${esc(per.nome)}.</div>`; return; }

  const fez = ops.filter(_hmFez).length;
  const grupo = (chave, lista) => {
    const g = {};
    ops.forEach(o => [].concat(o[chave]).forEach(k => { (g[k] = g[k] || { n: 0, f: 0 }); g[k].n++; if (_hmFez(o)) g[k].f++; }));
    return (lista || Object.keys(g)).filter(k => g[k]).map(k => ({ k, n: g[k].n, f: g[k].f }));
  };
  const linhaAdesao = r => r.n < 10
    ? `<tr><td>${esc(r.k)}</td><td style="text-align:right;">${r.f}/${r.n}</td><td class="laranja" style="text-align:right;">amostra pequena</td></tr>`
    : `<tr><td>${esc(r.k)}</td><td style="text-align:right;">${r.f}/${r.n}</td><td style="text-align:right;"><b>${pct(r.f, r.n, 1)}</b></td></tr>`;
  const meta = HM.META_POR_SETOR;
  const setores = HM.SETORES.map(k => { const r = grupo('setor').find(x => x.k === k) || { k, n: 0, f: 0 }; return r; })
    .filter(r => r.n || r.k !== 'Outro');
  const barras = setores.map(r => `
    <div class="ind-bar"><span class="ind-bar-l">${esc(r.k)}</span>
      <span class="ind-bar-bg"><span class="ind-bar-fill" style="display:block;width:${Math.min(100, 100 * r.n / meta)}%;${r.n >= meta ? 'background:var(--verde);' : ''}"></span></span>
      <span class="ind-bar-n">${r.n}</span></div>`).join('');
  const porSetor = setores.filter(r => r.n).map(linhaAdesao).join('');
  const acoes = HM.ACOES.map(a => { const n = ops.filter(o => o.acao === a).length; return `<tr><td>${esc(a)}</td><td style="text-align:right;">${n}</td><td style="text-align:right;">${pct(n, ops.length, 1)}</td></tr>`; }).join('');

  el.innerHTML = `
    <p class="hint">${esc(per.nome)} · ${_hmPl(sessoes.length, 'sessão', 'sessões')} registradas pelo app. Observações feitas no Google Forms não entram aqui (estão só na planilha).</p>
    <div class="ind-grid">
      <div class="ind-card verde"><span class="ind-card-l">Adesão geral</span><span class="ind-card-v">${pct(fez, ops.length, 1)}</span><span class="ind-card-s">${fez} de ${ops.length} oportunidades</span></div>
      <div class="ind-card"><span class="ind-card-l">Oportunidades</span><span class="ind-card-v">${ops.length}</span><span class="ind-card-s">meta: ${meta} por setor e período</span></div>
    </div>
    <div class="secao"><div class="secao-t">Meta de amostra por setor (${meta} oportunidades)</div><div class="secao-c ind-bar-wrap">${barras}</div></div>
    ${porSetor ? `<div class="secao"><div class="secao-t">Adesão por setor</div><div class="secao-c"><table class="tab-simples">${porSetor}</table></div></div>` : ''}
    <div class="secao"><div class="secao-t">Adesão por categoria</div><div class="secao-c"><table class="tab-simples">${grupo('cat', HM.CATEGORIAS).map(linhaAdesao).join('')}</table>
      <p class="hint">Categorias com menos de 10 observações aparecem como "amostra pequena".</p></div></div>
    <div class="secao"><div class="secao-t">Adesão pelos 5 momentos</div><div class="secao-c"><table class="tab-simples">${grupo('momentos', HM.MOMENTOS).map(linhaAdesao).join('')}</table>
      <p class="hint">Uma oportunidade com mais de um momento conta em cada um deles.</p></div></div>
    <div class="secao"><div class="secao-t">Ação</div><div class="secao-c"><table class="tab-simples">${acoes}</table></div></div>`;
}

// ── EVENTOS ─────────────────────────────────────────────────────────────────
window.addEventListener('load', () => {
  document.getElementById('hm-categorias').innerHTML = HM.CATEGORIAS.map(c =>
    `<button type="button" class="hm-op" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  document.getElementById('hm-categorias').addEventListener('click', ev => {
    const b = ev.target.closest('[data-cat]'); if (b) hmAddProf(b.dataset.cat);
  });
  document.getElementById('hm-v-ini').addEventListener('click', _hmAoEscolher);
  document.getElementById('hm-profs').addEventListener('click', _hmAoClicarProfs);
  document.getElementById('modal-hm-reg').addEventListener('click', _hmAoClicarRegistro);
  window.addEventListener('online', () => { hmReenviar(); });
  setInterval(() => { if (navigator.onLine && _hmLer(HM_KEY_PEND, []).length) hmReenviar(); }, 120000);
});
