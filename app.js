// ════════════════════════════════════════════════════════════════════════════
// BUSCA ATIVA NSP / CCIH – Hospital dos Pescadores (Natal/RN)
// Sistema independente: GitHub Pages + Firebase próprio (Auth/Firestore)
// + Apps Script (Drive). Sem dados clínicos além do modelo de busca ativa.
// ════════════════════════════════════════════════════════════════════════════
'use strict';

const CFG = window.NSP_CONFIG;

// ── ESTADO ──────────────────────────────────────────────────────────────────
let db = null, auth = null, modoLocal = false;
let usuarioEmail = '', perfil = null;
let dataRef = hojeISO();          // data da busca ativa exibida no painel
let setorAtivo = 'todos';
let mostrarVisitados = false;     // por padrão o painel esconde quem já foi visitado na semana

let LEITOS = {};                  // bedId → documento do leito (nsp_leitos)
let VISITAS = [];                 // buscas ativas NSP da SEMANA da dataRef (nsp_visitas)
let RONDAS = [];                  // rondas CCIH do DIA da dataRef (ccih_rondas)
let modoPainel = 'nsp';           // 'nsp' | 'ccih' | 'visita' (VISITA_UNICA: NSP + CCIH juntas)
let CENSO = null;                 // último censo importado (nsp_config/censo)

// ── ÍNDICE DE LEITOS (a partir do config.js) ────────────────────────────────
const BEDS = [];                  // lista ordenada
const BED = {};                   // bedId → { id, num, curto, setorId, setorNome, sigla, grupo, longo }
const SETOR = {};                 // setorId → setor do config

function construirIndices() {
  CFG.SETORES.forEach(s => {
    SETOR[s.id] = s;
    s.grupos.forEach(g => g.leitos.forEach(l => {
      const b = { id: l.id, num: l.num, curto: l.curto, setorId: s.id, setorNome: s.nome, sigla: s.sigla,
                  grupo: g.nome, nspDiario: !!(CFG.NSP_DIARIO || g.nspDiario), longo: `${s.sigla} · ${g.nome} · ${l.curto}`,
                  notifLeito: g.notif ? g.notif + pad2(l.num) : `${s.sigla} ${g.nome} ${l.curto}`.toUpperCase(),
                  notifSetor: s.notifSetor || s.nome };
      BEDS.push(b); BED[b.id] = b;
    }));
  });
}

// ── HELPERS ─────────────────────────────────────────────────────────────────
function pad2(n) { return String(n).padStart(2, '0'); }
function isoDeData(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function hojeISO() { return isoDeData(new Date()); }
function agoraISO() { return new Date().toISOString(); }
function addDias(iso, n) { const [y, m, d] = iso.split('-').map(Number); return isoDeData(new Date(y, m - 1, d + n)); }
function fmtD(iso) { if (!iso) return '–'; const p = String(iso).slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : iso; }
function fmtDH(iso) { if (!iso) return '–'; const d = new Date(iso); return isNaN(d) ? iso : `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
// Dias desde uma data, contando o próprio dia como D1 (mesma conta do DI do censo)
function diasDesde(iso, ref) {
  if (!iso) return null;
  const a = new Date(iso + 'T00:00:00'), b = new Date((ref || hojeISO()) + 'T00:00:00');
  if (isNaN(a) || isNaN(b)) return null;
  const n = Math.round((b - a) / 86400000) + 1;
  return n > 0 ? n : null;
}
function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
// nv(): valor ou texto vazio (substitui o operador de coalescência, que celulares antigos não entendem)
function nv(v) { return v === null || v === undefined ? '' : v; }
function normTxt(s) {
  return String(nv(s)).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function gf(id) { const e = document.getElementById(id); return e ? e.value : ''; }
function sf(id, v) { const e = document.getElementById(id); if (e) e.value = nv(v); }
function gRadio(name) { const e = document.querySelector(`input[name="${name}"]:checked`); return e ? e.value : ''; }
function setRadio(name, val) {
  document.querySelectorAll(`input[name="${name}"]`).forEach(r => { r.checked = (val != null && r.value === val); });
}
function pct(x, n, casas = 0) { return n ? (100 * x / n).toFixed(casas).replace('.', ',') + '%' : '–'; }

function toast(msg, err = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), err ? 5000 : 3000);
}
function showLoading(msg) { document.getElementById('loading-msg').textContent = msg || 'Carregando...'; document.getElementById('loading-overlay').classList.add('show'); }
function hideLoading() { document.getElementById('loading-overlay').classList.remove('show'); }
function abrirModal(id) { document.getElementById(id).classList.add('show'); }
function fecharModal(id) { document.getElementById(id).classList.remove('show'); }

function _comTimeout(promessa, ms, msg) {
  return Promise.race([promessa, new Promise((_, rej) => setTimeout(() => rej(new Error(msg || 'timeout')), ms))]);
}

function msgErro(e) {
  const code = e && e.code;
  if (code === 'permission-denied') return 'Sem permissão no Firestore. Confira as regras (firestore.rules) e se seu usuário está ativo.';
  if (code === 'unavailable') return 'Servidor indisponível. Verifique a conexão.';
  return (e && (e.message || code)) || 'erro desconhecido';
}

// ── ARMAZENAMENTO (Firestore, com fallback "modo local" em localStorage) ─────
// Tudo fica numa coleção única (CFG.COLECAO, ex.: "busca_ativa_nsp").
// O tipo de registro vai como prefixo do ID do documento:
//   usuario__<email>   leito__<bedId>   visita__<data>_<internação>
//   ronda__<data>_<internação>  ocup__<data>   mov__<id>   config__censo
// As listagens usam faixa de ID (FieldPath.documentId), sem precisar de índice.
// Gravações com persistência offline: se a rede cair, a escrita fica na fila
// do aparelho e sincroniza depois; a espera é limitada (10 s) e o retorno
// indica 'ok' ou 'pendente'.
const TIPOS = {
  usuarios_nsp: 'usuario', nsp_leitos: 'leito', nsp_visitas: 'visita',
  nsp_movimentos: 'mov', nsp_config: 'config', ccih_rondas: 'ronda', nsp_ocupacao: 'ocup', nsp_pacdia: 'pdia',
  hm_sessoes: 'hm'
};
function _docId(col, id) { return TIPOS[col] + '__' + id; }
function _ref(col, id) { return db.collection(CFG.COLECAO).doc(_docId(col, id)); }
function _faixa(col, de, ate) {
  const FP = firebase.firestore.FieldPath.documentId();
  return db.collection(CFG.COLECAO).where(FP, '>=', TIPOS[col] + '__' + de).where(FP, '<=', TIPOS[col] + '__' + ate + '\uf8ff');
}
function _semPrefixo(col, docId) { return docId.slice(TIPOS[col].length + 2); }
function _comTipo(col, data) { return { ...JSON.parse(JSON.stringify(data)), _tipo: TIPOS[col] }; }
function _semTipo(d) { if (d && typeof d === 'object') delete d._tipo; return d; }

const Store = {
  _k: col => 'nsp_local__' + col,
  _load(col) { try { return JSON.parse(localStorage.getItem(this._k(col)) || '{}'); } catch (e) { return {}; } },
  _save(col, obj) { try { localStorage.setItem(this._k(col), JSON.stringify(obj)); return true; } catch (e) { console.warn('localStorage:', e); return false; } },

  async get(col, id) {
    if (modoLocal) return this._load(col)[id] || null;
    try {
      const s = await _ref(col, id).get(_fonte());
      return s.exists ? _semTipo(s.data()) : null;
    } catch (e) {
      if (!navigator.onLine) return null;   // documento ainda não está no cache do aparelho
      throw e;
    }
  },
  async list(col) {
    if (modoLocal) return this._load(col);
    const snap = await _faixa(col, '', '').get(_fonte());
    const out = {}; snap.forEach(d => { out[_semPrefixo(col, d.id)] = _semTipo(d.data()); });
    return out;
  },
  // Faixa de datas: os IDs de visitas, rondas e ocupação começam pela data (AAAA-MM-DD)
  async range(col, campo, de, ate) {
    if (modoLocal) return Object.values(this._load(col)).filter(x => x && x[campo] >= de && x[campo] <= ate);
    const snap = await _faixa(col, de, ate).get(_fonte());
    return snap.docs.map(d => _semTipo(d.data())).filter(x => x && x[campo] >= de && x[campo] <= ate);
  },
  async set(col, id, data) {
    const limpo = JSON.parse(JSON.stringify(data));
    if (modoLocal) {
      const all = this._load(col); all[id] = limpo;
      if (!this._save(col, all)) throw new Error('Armazenamento local cheio ou indisponível.');
      return 'ok';
    }
    return _escrever(_ref(col, id).set(_comTipo(col, limpo)));
  },
  async merge(col, id, data) {
    const limpo = JSON.parse(JSON.stringify(data));
    if (modoLocal) {
      const all = this._load(col); all[id] = { ...(all[id] || {}), ...limpo };
      if (!this._save(col, all)) throw new Error('Armazenamento local cheio ou indisponível.');
      return 'ok';
    }
    return _escrever(_ref(col, id).set(limpo, { merge: true }));
  },
  async add(col, data) { const id = (data.data || hojeISO()) + '_' + uid(); await this.set(col, id, { ...data, _id: id }); return id; },
  async del(col, id) {
    if (modoLocal) { const all = this._load(col); delete all[id]; this._save(col, all); return 'ok'; }
    return _escrever(_ref(col, id).delete());
  }
};
// Sem internet, a gravação já fica salva no aparelho (fila do Firestore) assim
// que é feita; não há o que esperar. Com internet, espera a confirmação do
// servidor por até 10 s.
function _fonte() { return navigator.onLine ? undefined : { source: 'cache' }; }
async function _escrever(promessa) {
  promessa.catch(e => console.warn('Firestore (gravação):', e));
  marcarSincPendente();
  if (!navigator.onLine) { await new Promise(r => setTimeout(r, 150)); return 'pendente'; }
  return Promise.race([
    promessa.then(() => 'ok'),
    new Promise(res => setTimeout(() => res('pendente'), 10000))
  ]);
}

// ── SINCRONIZAÇÃO (offline → online) ────────────────────────────────────────
// 1) Firestore: guarda as gravações no aparelho e envia sozinho ao reconectar.
//    waitForPendingWrites() avisa quando tudo chegou ao servidor.
// 2) Apps Script (planilhas): pedidos ficam numa fila no aparelho (OUTBOX) e são
//    reenviados ao reconectar, ao abrir o app e a cada 2 minutos.
let _sincPendente = false;
function marcarSincPendente() {
  if (modoLocal || !db || _sincPendente) return;
  _sincPendente = true;
  atualizarStatusConexao();
  db.waitForPendingWrites().then(() => {
    _sincPendente = false;
    atualizarStatusConexao();
    if (_avisarSinc) { _avisarSinc = false; toast('✓ Dados enviados ao servidor'); }
  }).catch(() => { _sincPendente = false; atualizarStatusConexao(); });
}
let _avisarSinc = false;

const OUTBOX_KEY = 'nsp_outbox';
function _outbox() { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); } catch (e) { return []; } }
function _salvarOutbox(lista) { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(lista)); } catch (e) { console.warn('outbox:', e); } }

// Coloca um envio para o Apps Script na fila e tenta enviar
function apsEnfileirar(payload) {
  if (!CFG.APPS_SCRIPT_URL || modoLocal) return;
  const lista = _outbox();
  lista.push({ id: uid(), payload, em: agoraISO() });
  _salvarOutbox(lista);
  atualizarStatusConexao();
  descarregarOutbox();
}

let _descarregando = false;
async function descarregarOutbox() {
  if (_descarregando || !navigator.onLine || !CFG.APPS_SCRIPT_URL || modoLocal) return;
  if (!auth || !auth.currentUser) return;
  _descarregando = true;
  try {
    for (const item of _outbox()) {
      try {
        const r = await apsFetch(item.payload);
        if (!r || r.status !== 'ok') { console.warn('Apps Script recusou:', r); if (r && /Sessão inválida/.test(r.msg || '')) break; }
        // enviado (ou recusado por erro de dados, que não adianta repetir): sai da fila
        _salvarOutbox(_outbox().filter(x => x.id !== item.id));
      } catch (e) { console.warn('Apps Script (fila):', e); break; }   // sem rede: tenta depois
    }
  } finally { _descarregando = false; atualizarStatusConexao(); }
}

async function aoFicarOnline() {
  atualizarStatusConexao();
  if (modoLocal) return;
  if (_sincPendente) _avisarSinc = true;
  await descarregarOutbox();
  await reenviarNotifsPendentes();
}

// Registro de movimentos (admissão, saída, transferência, bloqueio) — também
// enviado ao Apps Script, quando configurado.
async function registrarMovimento(mov) {
  const reg = { ...mov, por: usuarioEmail, porNome: perfil ? perfil.nome : '', em: agoraISO() };
  try { await Store.add('nsp_movimentos', reg); } catch (e) { console.warn('movimento:', e); }
  apsEnfileirar({ action: 'nsp_movimento', registro: { ...reg, leito: BED[reg.bedId] ? BED[reg.bedId].longo : reg.bedId } });
}

// ── APPS SCRIPT ─────────────────────────────────────────────────────────────
// Envia o ID Token do Firebase; o Code.gs confere o token antes de gravar/ler.
async function apsFetch(payload, fireAndForget = false) {
  if (!CFG.APPS_SCRIPT_URL || modoLocal) return null;
  let idToken = '';
  try { if (auth && auth.currentUser) idToken = await auth.currentUser.getIdToken(); } catch (_) {}
  const body = JSON.stringify({ ...payload, idToken });
  if (fireAndForget) {
    fetch(CFG.APPS_SCRIPT_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body })
      .catch(e => console.warn('Apps Script:', e));
    return null;
  }
  const resp = await fetch(CFG.APPS_SCRIPT_URL, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
  const txt = await resp.text();
  try { return JSON.parse(txt); } catch (e) { throw new Error('Resposta inválida do Apps Script: ' + txt.slice(0, 200)); }
}

// ── FIREBASE / LOGIN ────────────────────────────────────────────────────────
function firebaseConfigurado() {
  const f = CFG.FIREBASE || {};
  return !!(f.apiKey && f.projectId && !/COLE_AQUI|SEU-PROJETO/.test(f.apiKey + f.projectId));
}

function initFirebase() {
  try {
    if (typeof firebase === 'undefined') return false;
    if (!firebase.apps.length) firebase.initializeApp(CFG.FIREBASE);
    db = firebase.firestore();
    try { db.enablePersistence({ synchronizeTabs: true }).catch(e => console.warn('Persistência offline:', e && e.code)); } catch (_) {}
    auth = firebase.auth();
    return true;
  } catch (e) { console.error('Firebase:', e); return false; }
}

function _adminFixo(email) { return CFG.ADMIN_EMAILS.map(e => e.toLowerCase()).includes((email || '').toLowerCase()); }
function _isAdmin() { return modoLocal || _adminFixo(usuarioEmail) || !!(perfil && perfil.role === 'admin'); }

function _perfilCache(email, p) {
  const k = 'nsp_perfil__' + email;
  try { if (p) localStorage.setItem(k, JSON.stringify(p)); else return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; }
}

async function carregarPerfil(email) {
  try {
    const p = await _comTimeout(Store.get('usuarios_nsp', email), 8000);
    if (p) { _perfilCache(email, { email, ...p }); return { email, ...p }; }
    if (!navigator.onLine && _perfilCache(email)) return _perfilCache(email);
    if (_adminFixo(email)) {
      const novo = { nome: email.split('@')[0].toUpperCase(), funcao: 'NSP', role: 'admin', ativo: true, senhaTrocada: true, criadoEm: agoraISO() };
      Store.set('usuarios_nsp', email, novo).catch(e => console.warn('perfil admin:', e));
      return { email, ...novo };
    }
    return { email, ativo: false, semCadastro: true };
  } catch (e) {
    console.warn('Perfil:', e);
    const cache = _perfilCache(email);
    if (cache) return cache;
    if (_adminFixo(email)) return { email, nome: email.split('@')[0].toUpperCase(), role: 'admin', ativo: true, senhaTrocada: true };
    return { email, ativo: false, erroLeitura: true };
  }
}

async function fazerLogin() {
  const email = gf('li-email').trim().toLowerCase();
  const senha = gf('li-senha');
  const errEl = document.getElementById('login-err');
  const btn = document.getElementById('btn-entrar');
  errEl.textContent = '';
  if (!email || !senha) { errEl.textContent = 'Preencha e-mail e senha.'; return; }
  if (!auth) { errEl.textContent = 'Conexão com o servidor não iniciada. Recarregue a página.'; return; }
  btn.disabled = true; btn.textContent = 'Entrando...';
  try {
    // LOCAL: continua logado ao fechar o app, para poder abrir sem internet.
    try { await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL); } catch (_) {}
    await _comTimeout(auth.signInWithEmailAndPassword(email, senha), 15000, 'timeout_login');
  } catch (e) {
    const msgs = {
      'auth/user-not-found': 'Usuário não encontrado.', 'auth/wrong-password': 'Senha incorreta.',
      'auth/invalid-email': 'E-mail inválido.', 'auth/invalid-credential': 'E-mail ou senha incorretos.',
      'auth/too-many-requests': 'Muitas tentativas. Tente mais tarde.', 'auth/network-request-failed': 'Falha de conexão. Verifique a internet.'
    };
    errEl.textContent = e.message === 'timeout_login' ? 'O servidor demorou a responder. Tente de novo.' : (msgs[e.code] || 'Erro ao entrar: ' + (e.code || e.message));
  } finally {
    btn.disabled = false; btn.textContent = 'Entrar';
  }
}

async function aoMudarAuth(user) {
  if (!user) { perfil = null; usuarioEmail = ''; mostrarTela('t-login'); return; }
  usuarioEmail = (user.email || '').toLowerCase();
  showLoading('Verificando acesso...');
  perfil = await carregarPerfil(usuarioEmail);
  hideLoading();
  if (!perfil || perfil.ativo === false) {
    toast(perfil && perfil.semCadastro ? 'Este e-mail não tem acesso à busca ativa NSP/CCIH. Peça o cadastro ao NSP.'
        : perfil && perfil.erroLeitura ? 'Não foi possível verificar seu acesso. Confira a conexão e tente de novo.'
        : 'Seu acesso está desativado. Fale com o NSP.', true);
    await auth.signOut();
    return;
  }
  if (perfil.senhaTrocada === false) {
    document.getElementById('ts-sub').textContent = 'Primeiro acesso: defina uma senha pessoal para continuar.';
    document.getElementById('btn-cancelar-troca').style.display = 'none';
    mostrarTela('t-trocasenha');
    return;
  }
  irPainel();
}

// Sair = encerrar a sessão E apagar do aparelho tudo o que o app guardou (pacientes,
// visitas, fila de envio). Antes, tenta mandar o que estiver pendente.
async function fazerLogout() {
  if (!confirm('Sair do sistema?\n\nOs dados guardados neste aparelho serão apagados.')) return;
  if (modoLocal) { location.href = location.pathname; return; }
  if (!navigator.onLine) { toast('Sem internet: conecte-se para enviar o que falta antes de sair.', true); return; }
  showLoading('Enviando o que falta...');
  let pendente = false;
  try { await descarregarOutbox(); } catch (e) {}
  try { await Promise.race([db.waitForPendingWrites(), new Promise((_, n) => setTimeout(() => n(new Error('tempo')), 12000))]); } catch (e) { pendente = true; }
  let hmPend = 0; try { hmPend = JSON.parse(localStorage.getItem('nsp_hm_pend') || '[]').length; } catch (e) {}
  hideLoading();
  if ((pendente || _outbox().length || hmPend) &&
      !confirm('Ainda há registros que NÃO chegaram ao servidor. Se sair agora, eles serão PERDIDOS.\n\nSair mesmo assim?')) return;
  await apagarDadosLocais();
}

async function apagarDadosLocais() {
  showLoading('Saindo e apagando os dados deste aparelho...');
  try { if (auth) await auth.signOut(); } catch (e) {}
  try { if (db) { await db.terminate(); await db.clearPersistence(); } } catch (e) { console.warn('limpar cache:', e); }
  try { Object.keys(localStorage).forEach(k => { if (k.indexOf('nsp_') === 0 || k.indexOf('hm_') === 0) localStorage.removeItem(k); }); } catch (e) {}
  try { sessionStorage.clear(); } catch (e) {}
  location.replace(location.pathname);
}

function abrirTrocaSenha() {
  document.getElementById('ts-sub').textContent = 'Defina uma nova senha de acesso.';
  document.getElementById('btn-cancelar-troca').style.display = '';
  mostrarTela('t-trocasenha');
}

async function confirmarTrocaSenha() {
  const nova = gf('ts-nova'), conf = gf('ts-conf');
  const errEl = document.getElementById('ts-err'), btn = document.getElementById('btn-trocar-senha');
  errEl.textContent = '';
  if (!nova || nova.length < 6) { errEl.textContent = 'A senha deve ter ao menos 6 caracteres.'; return; }
  if (nova !== conf) { errEl.textContent = 'As senhas não coincidem.'; return; }
  btn.disabled = true; btn.textContent = 'Salvando...';
  try {
    const user = auth.currentUser;
    if (!user) throw new Error('Sessão expirada. Entre novamente.');
    await user.updatePassword(nova);
    await Store.merge('usuarios_nsp', usuarioEmail, { senhaTrocada: true }).catch(e => console.warn(e));
    if (perfil) perfil.senhaTrocada = true;
    sf('ts-nova', ''); sf('ts-conf', '');
    toast('✓ Senha alterada');
    irPainel();
  } catch (e) {
    errEl.textContent = e.code === 'auth/requires-recent-login' ? 'Por segurança, saia e entre novamente para trocar a senha.'
      : e.code === 'auth/weak-password' ? 'Senha muito fraca.' : (e.message || 'Erro ao trocar senha.');
  } finally { btn.disabled = false; btn.textContent = 'Salvar nova senha'; }
}

function usarModoLocal() {
  modoLocal = true;
  usuarioEmail = 'modo.local';
  perfil = { nome: 'MODO LOCAL (TESTE)', role: 'admin', ativo: true };
  irPainel();
}

// ── NAVEGAÇÃO ───────────────────────────────────────────────────────────────
function mostrarTela(id) {
  document.querySelectorAll('.tela').forEach(t => t.classList.remove('ativa'));
  const el = document.getElementById(id);
  if (el) el.classList.add('ativa');
  window.scrollTo(0, 0);
}

function irPainel() {
  let m = null;
  try { m = localStorage.getItem('nsp_modo'); } catch (e) {}
  modoPainel = CFG.VISITA_UNICA ? 'visita' : (m === 'nsp' || m === 'ccih') ? m : (perfil && perfil.funcao === 'CCIH' ? 'ccih' : 'nsp');
  mostrarTela('t-painel');
  atualizarCabecalhoUsuario();
  carregarPainel();
  if (navigator.onLine) descarregarOutbox();
  if (_outbox().length) atualizarStatusConexao();
}

function atualizarCabecalhoUsuario() {
  const nome = perfil && perfil.nome ? perfil.nome.split(/\s+/).slice(0, 2).join(' ') : usuarioEmail.split('@')[0];
  document.getElementById('badge-user').textContent = '👤 ' + nome + ' · Sair';
  document.getElementById('badge-local').style.display = modoLocal ? '' : 'none';
  document.querySelectorAll('.so-admin').forEach(el => { el.style.display = (_isAdmin() && !modoLocal) ? '' : 'none'; });
  document.querySelectorAll('.so-nuvem').forEach(el => { el.style.display = modoLocal ? 'none' : ''; });
  const bx = document.getElementById('btn-exp-notif'); if (bx) bx.style.display = _isAdmin() ? '' : 'none';
  atualizarStatusConexao();
}

function atualizarStatusConexao() {
  const dot = document.getElementById('sync-dot'), txt = document.getElementById('sync-txt');
  if (!dot) return;
  const fila = modoLocal ? 0 : _outbox().length;
  const pend = _sincPendente || fila > 0;
  if (modoLocal) { dot.className = 'sync-dot err'; txt.textContent = 'modo local – os dados ficam só neste aparelho'; }
  else if (navigator.onLine) {
    dot.className = 'sync-dot ' + (pend ? 'pend' : 'ok');
    txt.textContent = pend ? `conectado – enviando dados guardados no aparelho${fila ? ` (${fila} para as planilhas)` : ''}...` : 'conectado – dados sincronizados';
  } else {
    dot.className = 'sync-dot err';
    txt.textContent = 'sem internet – pode continuar trabalhando; tudo fica no aparelho e é enviado quando a conexão voltar' + (pend ? ' · há dados aguardando envio' : '');
  }
  const bar = document.getElementById('barra-offline');
  if (bar) bar.style.display = (!modoLocal && !navigator.onLine) ? '' : 'none';
}

// ════════════════════════════════════════════════════════════════════════════
// PAINEL DE LEITOS
// Dois modos: NSP (busca ativa SEMANAL) e CCIH (ronda DIÁRIA).
// ════════════════════════════════════════════════════════════════════════════
function leito(id) { return LEITOS[id] || { ocupado: false }; }

// ── Ciclo semanal do NSP: cada paciente recebe UMA busca ativa por semana ──
// Semana de segunda a domingo, dividida em CFG.VISITAS_POR_SEMANA dias de visita.
function semanaDe(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const desdeSeg = (dt.getDay() + 6) % 7;           // segunda = 0
  const ini = isoDeData(new Date(y, m - 1, d - desdeSeg));
  return { ini, fim: addDias(ini, 6) };
}
// Busca ativa NSP do paciente deste leito na semana da dataRef (ou null).
// Leitos com nspDiario (Sala Vermelha, Estabilização): só conta a visita do próprio dia.
function visitaDe(id) {
  const l = leito(id);
  if (!l.ocupado || !l.internacaoId) return null;
  const diario = BED[id] && BED[id].nspDiario;      // Sala Vermelha / Estabilização: NSP todo dia
  const vs = VISITAS.filter(v => v.internacaoId === l.internacaoId && (!diario || v.data === dataRef));
  return vs.sort((a, b) => b.data.localeCompare(a.data))[0] || null;
}
// Ronda CCIH do paciente deste leito no dia da dataRef (ou null)
function rondaDe(id) {
  const l = leito(id);
  if (!l.ocupado || !l.internacaoId) return null;
  return RONDAS.find(r => r.internacaoId === l.internacaoId) || null;
}
function feitoDe(id) {
  if (modoPainel === 'visita') { const v = visitaDe(id), r = rondaDe(id); return v && r ? v : null; }   // completa = NSP + CCIH
  return modoPainel === 'ccih' ? rondaDe(id) : visitaDe(id);
}

function mudarModo(m) {
  if (m !== 'nsp' && m !== 'ccih') return;
  modoPainel = m;
  try { localStorage.setItem('nsp_modo', m); } catch (e) {}
  renderPainel();
}

function mudarDataRef(v) {
  if (!v) { sf('p-data', dataRef); return; }
  if (v > hojeISO()) { toast('Não é possível registrar em data futura.', true); sf('p-data', dataRef); return; }
  dataRef = v;
  carregarPainel();
}

async function carregarPainel() {
  sf('p-data', dataRef);
  showLoading('Carregando leitos...');
  try {
    const sem = semanaDe(dataRef);
    const [leitos, visitas, rondas, censo] = await Promise.all([
      Store.list('nsp_leitos'),
      Store.range('nsp_visitas', 'data', sem.ini, sem.fim),
      Store.range('ccih_rondas', 'data', dataRef, dataRef),
      Store.get('nsp_config', 'censo')
    ]);
    LEITOS = leitos || {}; VISITAS = visitas || []; RONDAS = rondas || []; CENSO = censo;
  } catch (e) {
    console.error(e);
    toast('Erro ao carregar o painel: ' + msgErro(e), true);
  } finally { hideLoading(); }
  preencherDatalistEnfermeiros();
  renderPainel();
  registrarOcupacao();
  reenviarNotifsPendentes();
}

// ── Ocupação diária (base dos pacientes-dia) ────────────────────────────────
// Guarda, para cada dia, os pacientes presentes no painel (internação → setor).
// É atualizada ao abrir o painel, admitir, transferir e importar o censo; os
// pacientes do dia se acumulam (quem teve alta à tarde continua contando no dia).
let _ultOcup = '';
async function registrarOcupacao() {
  if (dataRef !== hojeISO()) return;            // só registra o dia de hoje
  const hoje = hojeISO(), pacientes = {};
  BEDS.forEach(b => { const l = leito(b.id); if (l.ocupado && !l.bloqueado && l.internacaoId) pacientes[l.internacaoId] = b.setorId; });
  const chave = hoje + JSON.stringify(pacientes);
  if (chave === _ultOcup) return;
  _ultOcup = chave;
  try {
    const atual = (await Store.get('nsp_ocupacao', hoje)) || {};
    const todos = { ...(atual.pacientes || {}), ...pacientes };
    if (atual.pacientes && Object.keys(todos).length === Object.keys(atual.pacientes).length &&
        Object.keys(pacientes).every(k => atual.pacientes[k] === pacientes[k])) return;   // nada novo
    await Store.set('nsp_ocupacao', hoje, { data: hoje, pacientes: todos, total: Object.keys(todos).length, atualizadoEm: agoraISO(), por: usuarioEmail });
  } catch (e) { console.warn('ocupação:', e); }
}

// Tenta reenviar notificações que ficaram pendentes (sem rede ou sem Apps Script)
let _reenviando = false;
async function reenviarNotifsPendentes() {
  if (_reenviando || !CFG.APPS_SCRIPT_URL || modoLocal || !navigator.onLine) return;
  const pend = VISITAS.concat(RONDAS).filter(v => ((v.notif && v.notif.itens) || []).some(n => !n.enviada));
  if (!pend.length) return;
  _reenviando = true;
  let total = 0;
  for (const v of pend) total += (await enviarNotifsPendentes(v)).enviadas;
  _reenviando = false;
  if (total) { toast(`✓ ${total} notificação(ões) pendente(s) enviada(s) ao NSP`); renderPainel(); }
}

function contagem(setorId) {
  const lista = BEDS.filter(b => setorId === 'todos' || b.setorId === setorId);
  const ativos = lista.filter(b => !leito(b.id).bloqueado);
  const ocup = ativos.filter(b => leito(b.id).ocupado);
  return {
    total: lista.length, ativos: ativos.length, ocupados: ocup.length,
    bloqueados: lista.length - ativos.length,
    visitados: ocup.filter(b => visitaDe(b.id)).length,
    visitadosHoje: ocup.filter(b => { const v = visitaDe(b.id); return v && v.data === dataRef; }).length,
    diarios: ocup.filter(b => b.nspDiario).length,
    diariosFeitos: ocup.filter(b => b.nspDiario && visitaDe(b.id)).length,
    rondas: ocup.filter(b => rondaDe(b.id)).length,
    completos: ocup.filter(b => visitaDe(b.id) && rondaDe(b.id)).length,
    disp: ocup.reduce((acc, b) => {
      const d = leito(b.id).disp || {};
      if (d.elim === 'SVD') acc.SVD++; if (d.cvc) acc.CVC++; if (d.o2 === 'TOT') acc.TOT++; if (d.o2 === 'TQT') acc.TQT++;
      return acc;
    }, { SVD: 0, CVC: 0, TOT: 0, TQT: 0 }),
    isol: ocup.filter(b => { const i = leito(b.id).isolamento; return i && i !== 'Não'; }).length
  };
}

function renderPainel() {
  const ccih = modoPainel === 'ccih', uni = modoPainel === 'visita';
  document.getElementById('modo-toggle').style.display = uni ? 'none' : '';
  document.querySelectorAll('#modo-toggle [data-modo]').forEach(b => {
    const on = b.dataset.modo === modoPainel;
    b.classList.toggle('ativo', on); b.setAttribute('aria-pressed', on);
  });
  document.getElementById('t-painel').dataset.modo = modoPainel;
  document.getElementById('lbl-mostrar').textContent = uni ? 'Mostrar também os já visitados neste dia' : ccih ? 'Mostrar também os que já têm ronda neste dia' : (CFG.NSP_DIARIO ? 'Mostrar também os já visitados neste dia' : 'Mostrar também os já visitados nesta semana');

  // Abas por setor (pendentes do modo atual)
  const tabs = [{ id: 'todos', sigla: 'Todos' }, ...CFG.SETORES];
  document.getElementById('setor-tabs').innerHTML = tabs.map(s => {
    const c = contagem(s.id);
    const pend = c.ocupados - (uni ? c.completos : ccih ? c.rondas : c.visitados);
    return `<button class="setor-tab${setorAtivo === s.id ? ' ativa' : ''}" data-setor="${s.id}">
      ${esc(s.sigla)} <span class="setor-tab-n">${pend} pend.</span></button>`;
  }).join('');

  // Resumo
  const c = contagem(setorAtivo);
  const chips = [];
  chips.push(`<span class="rchip">🛏 <b>${c.ocupados}</b> ocupados de ${c.ativos} ativos · ${pct(c.ocupados, c.ativos)}</span>`);
  if (uni) {
    const pend = c.ocupados - c.completos;
    chips.push(`<span class="rchip ${pend === 0 && c.ocupados ? 'rchip-ok' : ''}">🩺 Visita de ${fmtD(dataRef).slice(0, 5)}: <b>${c.completos}</b> de ${c.ocupados} pacientes · <b>${pend}</b> pendente${pend === 1 ? '' : 's'}</span>`);
    chips.push(`<span class="rchip rchip-sutil">Dispositivos agora: SVD ${c.disp.SVD} · CVC ${c.disp.CVC} · VM/TOT ${c.disp.TOT} · TQT ${c.disp.TQT} · 🦠 isolamento ${c.isol}</span>`);
  } else if (ccih) {
    const pend = c.ocupados - c.rondas;
    chips.push(`<span class="rchip ${pend === 0 && c.ocupados ? 'rchip-ok' : ''}">🧫 Ronda CCIH de ${fmtD(dataRef).slice(0, 5)}: <b>${c.rondas}</b> de ${c.ocupados} pacientes · <b>${pend}</b> pendente${pend === 1 ? '' : 's'}</span>`);
    chips.push(`<span class="rchip rchip-sutil">Dispositivos agora: SVD ${c.disp.SVD} · CVC ${c.disp.CVC} · VM/TOT ${c.disp.TOT} · TQT ${c.disp.TQT} · 🦠 isolamento ${c.isol}</span>`);
  } else {
    const sem = semanaDe(dataRef), pend = c.ocupados - c.visitados;
    if (CFG.NSP_DIARIO) {
      chips.push(`<span class="rchip ${pend === 0 && c.ocupados ? 'rchip-ok' : ''}">🛡 Busca ativa NSP de ${fmtD(dataRef).slice(0, 5)}: <b>${c.visitados}</b> de ${c.ocupados} pacientes · <b>${pend}</b> pendente${pend === 1 ? '' : 's'}</span>`);
    } else {
    const diasVisita = new Set(VISITAS.filter(v => v.frequencia !== 'diária').map(v => v.data)).size;   // dias da rotina semanal
    const semanais = c.ocupados - c.diarios, semFeitos = c.visitados - c.diariosFeitos, pendSem = semanais - semFeitos;
    const porVisita = Math.ceil(semanais / (CFG.VISITAS_POR_SEMANA || 3));
    chips.push(`<span class="rchip ${pend === 0 && c.ocupados ? 'rchip-ok' : ''}">🛡 NSP semana ${fmtD(sem.ini).slice(0, 5)} a ${fmtD(sem.fim).slice(0, 5)}: <b>${semFeitos}</b> de ${semanais} pacientes · <b>${pendSem}</b> pendente${pendSem === 1 ? '' : 's'}</span>`);
    if (c.diarios) chips.push(`<span class="rchip ${c.diariosFeitos === c.diarios ? 'rchip-ok' : ''}">🚨 NSP diário (S. Vermelha/Estabilização) de ${fmtD(dataRef).slice(0, 5)}: <b>${c.diariosFeitos}</b> de ${c.diarios} · <b>${c.diarios - c.diariosFeitos}</b> pendente${c.diarios - c.diariosFeitos === 1 ? '' : 's'}</span>`);
    chips.push(`<span class="rchip rchip-sutil">🩺 ${diasVisita} de ${CFG.VISITAS_POR_SEMANA || 3} visitas na semana · meta ≈ ${porVisita} pacientes por visita · ${c.visitadosHoje} hoje</span>`);
    }
  }
  if (_isAdmin() && c.bloqueados) chips.push(`<span class="rchip">🔒 ${c.bloqueados} bloqueados</span>`);
  if (CENSO && CENSO.importadoEm) chips.push(CENSO.alerta
    ? `<span class="rchip rchip-alerta" title="${esc(CENSO.alerta)}">⚠ Censo de ${fmtDH(CENSO.importadoEm)} não aplicado – veja 📥</span>`
    : `<span class="rchip rchip-sutil">📥 Censo de ${fmtDH(CENSO.importadoEm)}${CENSO.automatico ? ' (automático)' : ''}</span>`);
  document.getElementById('resumo-chips').innerHTML = chips.join('');

  // Grade
  const setores = setorAtivo === 'todos' ? CFG.SETORES : [SETOR[setorAtivo]];
  let html = '';
  setores.forEach(s => {
    let htmlSetor = '';
    s.grupos.forEach(g => {
      const cards = g.leitos.filter(lc => {
        const l = leito(lc.id);
        if (l.bloqueado && !_isAdmin()) return false;
        if (!mostrarVisitados && l.ocupado && feitoDe(lc.id)) return false;
        return true;
      }).map(lc => cardLeito(lc.id));
      if (!cards.length) return;
      const ocup = g.leitos.filter(lc => leito(lc.id).ocupado).length;
      htmlSetor += `<div class="grupo-t">${esc(g.nome)}${g.nspDiario && !CFG.NSP_DIARIO ? ' <span class="grupo-diario">NSP diário</span>' : ''} <span>${ocup}/${g.leitos.length} ocupados</span></div>
        <div class="leitos-grid">${cards.join('')}</div>`;
    });
    if (htmlSetor) html += (setorAtivo === 'todos' ? `<div class="setor-t">${esc(s.nome)}</div>` : '') + htmlSetor;
  });
  const todosFeitos = c.ocupados && (uni ? c.completos : ccih ? c.rondas : c.visitados) === c.ocupados;
  document.getElementById('painel-grid').innerHTML = html ||
    `<div class="ind-vazio">${todosFeitos ? (uni ? '✓ Todos os pacientes internados já têm a visita deste dia.' : ccih ? '✓ Todos os pacientes internados já têm a ronda CCIH deste dia.' : (CFG.NSP_DIARIO ? '✓ Todos os pacientes internados já têm a busca ativa NSP deste dia.' : '✓ Todos os pacientes internados já foram visitados pelo NSP nesta semana.')) : 'Nenhum leito para mostrar com os filtros atuais.'}</div>`;
}

function chipsDispositivos(disp) {
  const d = disp || {}, out = [];
  if (d.elim === 'SVD') out.push('SVD');
  if (d.cvc) out.push(d.cvcTipo ? d.cvcTipo.split(' ')[0] : 'CVC');
  if (d.avp) out.push('AVP');
  if (d.o2 === 'TOT') out.push('VM/TOT');
  else if (d.o2 && d.o2 !== 'AA') out.push(d.o2);
  return out;
}

function _notifsPendentes(docs) {
  return docs.reduce((s, d) => s + ((d && d.notif && d.notif.itens) || []).filter(n => !n.enviada).length, 0);
}

function cardLeito(id) {
  const b = BED[id], l = leito(id), v = visitaDe(id), r = rondaDe(id), feito = feitoDe(id);
  const cls = ['leito-card', l.bloqueado ? 'bloqueado' : l.ocupado ? 'ocupado' : 'vago', feito ? 'visitado' : ''].join(' ');
  const cab = `<div class="leito-num"><span>${esc(b.curto)}</span>${feito ? '<span title="Concluído">✓</span>' : ''}</div>`;

  if (l.bloqueado) {
    return `<div class="${cls}" data-bed="${id}">${cab}
      <div class="leito-info"><div class="leito-vazio leito-vazio--bloqueado">🔒 Bloqueado${l.bloqueadoDesde ? ' desde ' + fmtD(l.bloqueadoDesde) : ''}</div>
      ${l.bloqueadoMotivo ? `<div class="leito-diag">${esc(l.bloqueadoMotivo)}</div>` : ''}</div>
      ${_isAdmin() ? `<button class="leito-bloqueio-btn leito-bloqueio-btn--liberar" data-acao="liberar">🔓 LIBERAR LEITO</button>` : ''}</div>`;
  }

  if (!l.ocupado) {
    const ce = CENSO && CENSO.leitos && CENSO.leitos[id];
    return `<div class="${cls}" data-bed="${id}" role="button" tabindex="0" aria-label="${esc(b.longo)} vago – admitir paciente">${cab}
      <div class="leito-info"><div class="leito-vazio">Vago · toque para admitir</div>
      ${ce && ce.presente ? `<div class="leito-censo">📥 No censo: ${esc(ce.pac)}</div>` : ''}
      ${ce && ce.reserva ? `<div class="leito-censo">🔖 Reservado pelo NIR para ${esc(ce.pac)} (está em ${esc(BED[ce.reservaDe] ? BED[ce.reservaDe].curto : ce.reservaDe)})</div>` : ''}</div>
      ${_isAdmin() ? `<button class="leito-bloqueio-btn leito-bloqueio-btn--bloquear" data-acao="bloquear">🔒 BLOQUEAR LEITO</button>` : ''}</div>`;
  }

  const di = diasDesde(l.adm, dataRef);
  const badges = [];
  chipsDispositivos(l.disp).forEach(t => badges.push(`<span class="lb lb-disp">${esc(t)}</span>`));
  if (l.isolamento && l.isolamento !== 'Não') badges.push(`<span class="lb lb-isol">🦠 ${esc(l.isolamento)}</span>`);
  if (l.alergia === 'Sim') badges.push(`<span class="lb lb-high">⚠ Alergia</span>`);
  // Situação das duas rotinas (a do modo atual em destaque)
  const selo = (tipo, doc, txtOk, txtPend) => {
    const atual = modoPainel === tipo || modoPainel === 'visita';
    return `<span class="lb ${doc ? 'lb-ok' : 'lb-warn'}${atual ? '' : ' lb-sutil'}">${doc ? txtOk : txtPend}</span>`;
  };
  if (v && v.naoRealizada) badges.push(`<span class="lb lb-nr" title="${esc(v.motivoNaoRealizada || '')}">🚫 Não realizada</span>`);
  else badges.push(selo('nsp', v, `NSP ✓ ${v ? (b.nspDiario && v.data === hojeISO() ? 'hoje' : fmtD(v.data).slice(0, 5)) : ''}`, b.nspDiario && !CFG.NSP_DIARIO ? 'NSP diário pendente' : 'NSP pendente'));
  if (!(r && r.naoRealizada)) badges.push(selo('ccih', r, `CCIH ✓ ${dataRef === hojeISO() ? 'hoje' : fmtD(dataRef).slice(0, 5)}`, 'CCIH pendente'));
  const pend = _notifsPendentes([v, r]);
  if (pend) badges.push(`<span class="lb lb-warn">⚠ ${pend} notif. ⏳</span>`);
  if (v && v.scores && v.scores.nsp && v.scores.nsp.naoConformes) badges.push(`<span class="lb lb-high">${v.scores.nsp.naoConformes} NC NSP</span>`);

  const btn = modoPainel === 'visita'
    ? (v && v.naoRealizada ? '🚫 NÃO REALIZADA – FAZER AGORA' : v && r ? '✓ VISITA FEITA' : v || r ? '🩺 COMPLETAR VISITA (falta ' + (v ? 'CCIH' : 'NSP') + ')' : '🩺 VISITA DO DIA')
    : modoPainel === 'ccih'
    ? (r ? '✓ RONDA CCIH FEITA' : '🧫 RONDA CCIH')
    : (v ? '✓ NSP EM ' + fmtD(v.data).slice(0, 5) : '🛡 BUSCA ATIVA NSP');

  return `<div class="${cls}" data-bed="${id}" role="button" tabindex="0" aria-label="${esc(b.longo)} – ${esc(l.pac)}">${cab}
    <div class="leito-info"><div class="leito-pac">${esc(l.pac) || '–'}</div>
      <div class="leito-diag">${di ? 'DI ' + di : ''}${l.procedencia ? ' · ' + esc(l.procedencia) : ''}</div></div>
    <div class="leito-badge-row">${badges.join('')}</div>
    <button class="leito-iras-btn${feito ? ' leito-iras-btn--preenchido' : ''}${modoPainel === 'ccih' ? ' btn-ccih' : ''}" data-acao="visita">${btn}</button>
    <div class="leito-acoes-row">
      <button class="leito-alta-btn" data-acao="saida">SAÍDA</button>
      <button class="leito-transf-btn" data-acao="transf">↔ TRANSFERIR</button>
    </div></div>`;
}

function aoClicarGrade(ev) {
  const card = ev.target.closest('.leito-card');
  if (!card) return;
  const id = card.dataset.bed;
  const btn = ev.target.closest('[data-acao]');
  if (btn) {
    ev.stopPropagation();
    const a = btn.dataset.acao;
    if (a === 'visita') abrirFormulario(id, modoPainel);
    else if (a === 'saida') abrirSaida(id);
    else if (a === 'transf') abrirTransferencia(id);
    else if (a === 'bloquear') abrirBloqueio(id, 'bloquear');
    else if (a === 'liberar') abrirBloqueio(id, 'liberar');
    return;
  }
  const l = leito(id);
  if (l.bloqueado) return;
  if (l.ocupado) abrirFormulario(id, modoPainel); else abrirAdmissao(id);
}

function preencherDatalistEnfermeiros() {
  const nomes = [...new Set(VISITAS.concat(RONDAS).map(v => v.enfermeiro).filter(Boolean))].sort();
  document.getElementById('dl-enfermeiros').innerHTML = nomes.map(n => `<option value="${esc(n)}">`).join('');
}

// ════════════════════════════════════════════════════════════════════════════
// ADMISSÃO (pode vir preenchida pelo censo importado)
// ════════════════════════════════════════════════════════════════════════════
let admBedId = null, admDoCenso = false;

function abrirAdmissao(bedId) {
  const b = BED[bedId], l = leito(bedId);
  if (l.bloqueado) { toast('Leito bloqueado. Libere-o antes de admitir.', true); return; }
  admBedId = bedId; admDoCenso = false;
  const editando = !!l.ocupado;
  let src = editando ? l : null;
  const aviso = document.getElementById('adm-aviso-censo');
  aviso.style.display = 'none';
  if (!editando) {
    const ce = CENSO && CENSO.leitos && CENSO.leitos[bedId];
    if (ce && ce.presente) {
      src = { pac: ce.pac, adm: ce.adm, procedencia: ce.procedencia, isolamento: ce.isolamento || 'Não', disp: { o2: ce.o2 } };
      admDoCenso = true;
      aviso.innerHTML = `📥 Dados trazidos do censo importado em <b>${fmtDH(CENSO.importadoEm)}</b>${ce.situacao ? ' (situação: ' + esc(ce.situacao) + ')' : ''}. Confira antes de admitir.`;
      aviso.style.display = '';
    }
  }
  document.getElementById('adm-titulo').textContent = (editando ? 'Editar admissão – ' : 'Admissão – ') + b.longo;
  sf('m-pac', src ? src.pac : '');
  sf('m-adm', src && src.adm ? src.adm : dataRef);
  sf('m-proc', src ? src.procedencia : '');
  sf('m-alergia', src && src.alergia ? src.alergia : '');
  sf('m-isol', src && src.isolamento ? src.isolamento : 'Não');
  sf('m-o2', src && src.disp && src.disp.o2 ? src.disp.o2 : '');
  document.getElementById('btn-salvar-adm').textContent = editando ? 'Salvar alterações' : 'Admitir';
  abrirModal('modal-adm');
  setTimeout(() => document.getElementById('m-pac').focus(), 50);
}

function novoDocLeito(bedId, dados, fonte) {
  return {
    ocupado: true, setor: BED[bedId].setorId,
    pac: dados.pac, adm: dados.adm, procedencia: dados.procedencia || '', hd: '',
    alergia: dados.alergia || '', isolamento: dados.isolamento || 'Não',
    disp: { o2: dados.o2 || '' },
    internacaoId: uid(), admEm: agoraISO(), admPor: usuarioEmail, fonte: fonte || 'manual',
    bloqueado: false, bloqueadoMotivo: '', bloqueadoDesde: '', bloqueadoPor: ''
  };
}

async function salvarAdmissao() {
  const pac = gf('m-pac').trim().toUpperCase(), adm = gf('m-adm');
  if (!pac) { toast('Informe o nome do paciente.', true); return; }
  if (!adm) { toast('Informe a data de admissão.', true); return; }
  if (adm > hojeISO()) { toast('A data de admissão não pode ser futura.', true); return; }
  const bedId = admBedId;
  const btn = document.getElementById('btn-salvar-adm');
  btn.disabled = true;
  try {
    const atual = (await Store.get('nsp_leitos', bedId)) || {};
    const editando = !!(LEITOS[bedId] && LEITOS[bedId].ocupado);
    if (!editando && atual.ocupado) { toast('Este leito acabou de ser ocupado por outro usuário. O painel foi atualizado.', true); fecharModal('modal-adm'); carregarPainel(); return; }
    if (editando && atual.internacaoId && LEITOS[bedId].internacaoId !== atual.internacaoId) { toast('O paciente deste leito mudou em outro aparelho. O painel foi atualizado.', true); fecharModal('modal-adm'); carregarPainel(); return; }
    const dados = { pac, adm, procedencia: gf('m-proc').trim().toUpperCase(), hd: '',
                    alergia: gf('m-alergia'), isolamento: gf('m-isol') || 'Não', o2: gf('m-o2') };
    let doc;
    if (editando) {
      doc = { ...atual, pac: dados.pac, adm: dados.adm, procedencia: dados.procedencia, hd: '',
              alergia: dados.alergia, isolamento: dados.isolamento,
              disp: { ...(atual.disp || {}), o2: dados.o2 || (atual.disp || {}).o2 || '' },
              editadoEm: agoraISO(), editadoPor: usuarioEmail };
    } else {
      doc = novoDocLeito(bedId, dados, admDoCenso ? 'censo' : 'manual');
    }
    const r = await Store.set('nsp_leitos', bedId, doc);
    LEITOS[bedId] = doc;
    if (!editando) { registrarMovimento({ tipo: 'admissao', bedId, setor: doc.setor, pac: doc.pac, data: doc.adm, internacaoId: doc.internacaoId, fonte: doc.fonte }); registrarOcupacao(); }
    fecharModal('modal-adm');
    toast(r === 'pendente' ? 'Salvo no aparelho – sincroniza quando a conexão voltar' : (editando ? '✓ Admissão atualizada' : '✓ Paciente admitido'));
    if (document.getElementById('t-visita').classList.contains('ativa') && visitaBedId === bedId) {
      renderIdentVisita();
      setRadio('v-alergia', doc.alergia); setRadio('v-isol', doc.isolamento);
      onMudaContexto();
    } else {
      renderPainel();
    }
  } catch (e) { toast('Erro ao salvar: ' + msgErro(e), true); }
  finally { btn.disabled = false; }
}

// ── SAÍDA ───────────────────────────────────────────────────────────────────
let saidaBedId = null;
function abrirSaida(bedId) {
  const l = leito(bedId);
  if (!l.ocupado) return;
  saidaBedId = bedId;
  document.getElementById('saida-titulo').textContent = 'Saída – ' + BED[bedId].longo;
  document.getElementById('saida-pac').textContent = l.pac;
  sf('s-tipo', 'Alta'); sf('s-data', dataRef); sf('s-obs', '');
  abrirModal('modal-saida');
}

function docLeitoVazio(l, extra) {
  return { ocupado: false, setor: l.setor || '', bloqueado: !!l.bloqueado, bloqueadoMotivo: l.bloqueadoMotivo || '',
           bloqueadoDesde: l.bloqueadoDesde || '', bloqueadoPor: l.bloqueadoPor || '', ...(extra || {}) };
}

async function darSaida(bedId, subtipo, data, obs) {
  const l = leito(bedId);
  const vazio = docLeitoVazio(l, { ultimaSaida: { pac: l.pac, tipo: subtipo, data, em: agoraISO() } });
  vazio.setor = BED[bedId].setorId;
  const r = await Store.set('nsp_leitos', bedId, vazio);
  LEITOS[bedId] = vazio;
  registrarMovimento({ tipo: 'saida', subtipo, bedId, setor: BED[bedId].setorId, pac: l.pac, internacaoId: l.internacaoId || '', data, obs: obs || '' });
  return r;
}

async function confirmarSaida() {
  const bedId = saidaBedId, l = leito(bedId);
  const tipo = gf('s-tipo'), data = gf('s-data') || dataRef;
  if (!confirm(`Registrar "${tipo}" de ${l.pac} e liberar ${BED[bedId].longo}?`)) return;
  try {
    showLoading('Registrando saída...');
    const r = await darSaida(bedId, tipo, data, gf('s-obs').trim());
    fecharModal('modal-saida');
    toast(r === 'pendente' ? 'Saída salva no aparelho – sincroniza depois' : '✓ Saída registrada, leito liberado');
    renderPainel();
  } catch (e) { toast('Erro: ' + msgErro(e), true); }
  finally { hideLoading(); }
}

// ── TRANSFERÊNCIA INTERNA ───────────────────────────────────────────────────
let transfBedId = null;
function abrirTransferencia(bedId) {
  const l = leito(bedId);
  if (!l.ocupado) return;
  transfBedId = bedId;
  document.getElementById('transf-pac').textContent = `${l.pac} · hoje em ${BED[bedId].longo}`;
  const sel = document.getElementById('t-destino');
  sel.innerHTML = '<option value="">– selecione um leito vago –</option>' + CFG.SETORES.map(s => {
    const vagos = BEDS.filter(b => b.setorId === s.id && b.id !== bedId && !leito(b.id).ocupado && !leito(b.id).bloqueado);
    return vagos.length ? `<optgroup label="${esc(s.nome)}">${vagos.map(b => `<option value="${b.id}">${esc(b.grupo)} · ${esc(b.curto)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  abrirModal('modal-transf');
}

async function confirmarTransferencia() {
  const de = transfBedId, para = gf('t-destino');
  if (!para) { toast('Escolha o leito de destino.', true); return; }
  try {
    showLoading('Transferindo...');
    const destino = (await Store.get('nsp_leitos', para)) || {};
    if (destino.ocupado || destino.bloqueado) { toast('O leito de destino não está mais vago. Atualize o painel.', true); return; }
    const orig = leito(de);
    const novo = { ...orig, setor: BED[para].setorId, transferidoDe: de, transferidoEm: agoraISO(),
                   bloqueado: false, bloqueadoMotivo: '', bloqueadoDesde: '', bloqueadoPor: '' };
    delete novo.ultimaSaida;
    await Store.set('nsp_leitos', para, novo);
    const vazio = docLeitoVazio(orig, { ultimaSaida: { pac: orig.pac, tipo: 'Transferência interna → ' + BED[para].longo, data: dataRef, em: agoraISO() } });
    vazio.setor = BED[de].setorId;
    await Store.set('nsp_leitos', de, vazio);
    LEITOS[para] = novo; LEITOS[de] = vazio;
    registrarMovimento({ tipo: 'transferencia', bedId: para, de, para, setor: novo.setor, pac: orig.pac, internacaoId: orig.internacaoId || '', data: dataRef });
    fecharModal('modal-transf');
    toast('✓ Paciente transferido para ' + BED[para].longo);
    registrarOcupacao();
    renderPainel();
  } catch (e) { toast('Erro: ' + msgErro(e), true); }
  finally { hideLoading(); }
}

// ── BLOQUEIO / LIBERAÇÃO (admin) ────────────────────────────────────────────
let blBedId = null, blModo = null;
function abrirBloqueio(bedId, modo) {
  if (!_isAdmin()) { toast('Acesso restrito ao administrador.', true); return; }
  const l = leito(bedId);
  if (modo === 'bloquear' && l.ocupado) { toast('Leito ocupado não pode ser bloqueado.', true); return; }
  blBedId = bedId; blModo = modo;
  const bloq = modo === 'bloquear';
  document.getElementById('bl-titulo').textContent = (bloq ? '🔒 Bloquear ' : '🔓 Liberar ') + BED[bedId].longo;
  document.getElementById('bl-motivo-wrap').style.display = bloq ? '' : 'none';
  document.getElementById('bl-confirmar').textContent = bloq ? 'Bloquear' : 'Liberar';
  sf('bl-motivo', ''); sf('bl-data', dataRef);
  abrirModal('modal-bloqueio');
}

async function confirmarBloqueio() {
  const bedId = blBedId, modo = blModo, data = gf('bl-data') || dataRef, motivo = gf('bl-motivo').trim().toUpperCase();
  try {
    showLoading(modo === 'bloquear' ? 'Bloqueando...' : 'Liberando...');
    const atual = (await Store.get('nsp_leitos', bedId)) || {};
    if (modo === 'bloquear' && atual.ocupado) { toast('O leito foi ocupado em outro aparelho.', true); return; }
    const doc = modo === 'bloquear'
      ? { ...docLeitoVazio(atual), setor: BED[bedId].setorId, bloqueado: true, bloqueadoMotivo: motivo, bloqueadoDesde: data, bloqueadoPor: usuarioEmail }
      : { ...atual, setor: BED[bedId].setorId, bloqueado: false, bloqueadoMotivo: '', bloqueadoDesde: '', bloqueadoPor: '' };
    await Store.set('nsp_leitos', bedId, doc);
    LEITOS[bedId] = doc;
    registrarMovimento({ tipo: modo, bedId, setor: BED[bedId].setorId, data, motivo });
    fecharModal('modal-bloqueio');
    toast(modo === 'bloquear' ? '✓ Leito bloqueado' : '✓ Leito liberado');
    renderPainel();
  } catch (e) { toast('Erro: ' + msgErro(e), true); }
  finally { hideLoading(); }
}

// ════════════════════════════════════════════════════════════════════════════
// AVALIAÇÃO (compartilhada entre formulário e indicadores)
// ════════════════════════════════════════════════════════════════════════════
function nspVisiveis(ctx) {
  return CFG.NSP_ITENS.filter(it => !it.se || ctx[it.se]);
}
// C / NC / NA → conforme | nao_conforme | na
function avaliarNSP(itens, respostas) {
  let conformes = 0, naoConformes = 0, na = 0, pendentes = 0;
  itens.forEach(it => {
    const r = respostas[it.id];
    if (r === 'C') conformes++; else if (r === 'NC') naoConformes++; else if (r === 'NA') na++; else pendentes++;
  });
  const avaliados = conformes + naoConformes;
  return { conformes, naoConformes, na, pendentes, avaliados, pct: avaliados ? Math.round(100 * conformes / avaliados) : null };
}

// ════════════════════════════════════════════════════════════════════════════
// FORMULÁRIO DO LEITO – dois tipos na mesma tela:
//   'nsp'  → busca ativa NSP (semanal): alergia, itens de segurança, notificações
//   'ccih' → ronda CCIH (diária): isolamento, dispositivos, notificações
// ════════════════════════════════════════════════════════════════════════════
let visitaBedId = null, visitaExistente = null, visitaData = null, visitaSuja = false;
let formTipo = 'nsp';
const VIS = { nsp: {}, nspDet: {} };   // nspDet: texto dos itens com "detalhe" (ex.: qual equipo)

function colecaoDe(doc) { return doc && doc.tipo === 'ccih' ? 'ccih_rondas' : 'nsp_visitas'; }

function abrirVisita(bedId) { abrirFormulario(bedId, 'nsp'); }   // compatibilidade

function abrirFormulario(bedId, tipo) {
  const l = leito(bedId);
  if (!l.ocupado) { abrirAdmissao(bedId); return; }
  if (tipo === 'visita') { abrirVisitaUnica(bedId); return; }
  const ccih = tipo === 'ccih';
  const ex = ccih ? rondaDe(bedId) : visitaDe(bedId);
  if (ex) {
    const msg = ccih
      ? `${l.pac} já tem a ronda CCIH de ${fmtD(ex.data)} (por ${ex.autorNome || ex.autor}).\n\nAbrir essa ronda para consultar ou corrigir?`
      : `${l.pac} já recebeu a busca ativa NSP ${BED[bedId].nspDiario ? 'de hoje' : 'desta semana'} (${fmtD(ex.data)}, por ${ex.autorNome || ex.autor}).\n\nAbrir essa visita para consultar ou corrigir?`;
    if (!confirm(msg)) return;
  }
  formTipo = ccih ? 'ccih' : 'nsp';
  visitaBedId = bedId;
  visitaExistente = ex;
  visitaData = ex ? ex.data : dataRef;

  const tela = document.getElementById('t-visita');
  tela.dataset.tipo = formTipo;
  document.getElementById('v-titulo').textContent = (ccih ? 'Ronda CCIH – ' : 'Busca ativa NSP – ') + BED[bedId].curto;
  document.getElementById('v-sub').textContent = `${BED[bedId].setorNome} · ${BED[bedId].grupo} · ${fmtD(visitaData)}${ex ? (ccih || BED[bedId].nspDiario ? ' · corrigindo o registro do dia' : ' · corrigindo a visita da semana') : ''}`;
  document.getElementById('btn-salvar-visita').textContent = ccih ? '✓ Salvar ronda CCIH' : '✓ Salvar busca ativa';
  renderIdentVisita();

  // Registro novo herda tudo do último (ronda ou busca ativa) do paciente; o que mudou é só corrigir
  const ult = ccih ? l.ultimaRonda : l.ultimaVisita;
  sf('v-enf', ex ? ex.enfermeiro : ((ult && ult.enfermeiro) || ''));
  NOTIFS = JSON.parse(JSON.stringify((ex && ex.notif && ex.notif.itens) || []));
  renderNotifs();
  sf('v-obs', ex ? ex.obs : '');

  if (ccih) {
    const disp = ex ? (ex.disp || {}) : (l.disp || {});
    preencherDisp(disp);
    setRadio('v-isol', ex ? ex.isolamento : (l.isolamento || ''));
    renderSemAlteracoes(ex, l);
    onMudaDisp(true);
  } else {
    setRadio('v-alergia', ex ? ex.alergia : l.alergia);
    VIS.nsp = { ...((ex && ex.nsp) || (l.ultimaVisita && l.ultimaVisita.nsp) || {}) };
    VIS.nspDet = { ...((ex && ex.nsp ? ex.nspDet : (l.ultimaVisita && l.ultimaVisita.nspDet)) || {}) };
    limparRespostasNSP();
    renderIsolInfo();
    renderNSPItens();
    renderSemAlteracoesNSP(ex, l);
  }
  atualizarScore();
  visitaSuja = false;
  mostrarTela('t-visita');
}

// ── VISITA ÚNICA (CFG.VISITA_UNICA): NSP + CCIH no mesmo formulário ──────────
// Por baixo continuam dois registros (busca ativa NSP e ronda CCIH), para os
// indicadores e as planilhas não mudarem. As notificações ficam na busca ativa.
let visitaExRonda = null;
function abrirVisitaUnica(bedId) {
  const l = leito(bedId);
  const exN = visitaDe(bedId), exR = rondaDe(bedId);
  const exNR = !!(exN && exN.naoRealizada);
  if (exN && exR && !confirm(exNR
      ? `${l.pac}: visita de ${fmtD(exN.data)} registrada como NÃO REALIZADA (${exN.motivoNaoRealizada || ''}).\n\nFazer a visita agora?`
      : `${l.pac} já tem a visita de ${fmtD(exN.data)} (por ${exN.autorNome || exN.autor}).\n\nAbrir essa visita para consultar ou corrigir?`)) return;
  formTipo = 'visita';
  visitaBedId = bedId;
  visitaExistente = exN; visitaExRonda = exR;
  visitaData = exN ? exN.data : exR ? exR.data : dataRef;
  const tela = document.getElementById('t-visita');
  tela.dataset.tipo = 'visita';
  document.getElementById('v-titulo').textContent = 'Visita NSP/CCIH – ' + BED[bedId].curto;
  document.getElementById('v-sub').textContent = `${BED[bedId].setorNome} · ${BED[bedId].grupo} · ${fmtD(visitaData)}${exN || exR ? ' · ' + (exN && exR ? 'corrigindo a visita do dia' : 'completando a visita do dia') : ''}`;
  document.getElementById('btn-salvar-visita').textContent = '✓ Salvar visita';
  renderIdentVisita();
  const uN = l.ultimaVisita, uR = l.ultimaRonda;
  const ultEnf = [uN, uR].filter(x => x && x.enfermeiro).sort((a, b) => (b.data || '').localeCompare(a.data || ''))[0];
  sf('v-enf', (exN && exN.enfermeiro) || (exR && exR.enfermeiro) || (ultEnf ? ultEnf.enfermeiro : ''));
  NOTIFS = JSON.parse(JSON.stringify(((exN && exN.notif && exN.notif.itens) || []).concat((exR && exR.notif && exR.notif.itens) || [])));
  renderNotifs();
  sf('v-obs', (exN && exN.obs) || (exR && exR.obs) || '');
  // NSP
  setRadio('v-alergia', exN ? exN.alergia : l.alergia);
  const nReal = exN && !exNR ? exN : null, rReal = exR && !exR.naoRealizada ? exR : null;   // não realizada: herda da última real
  VIS.nsp = { ...((nReal && nReal.nsp) || (uN && uN.nsp) || {}) };
  VIS.nspDet = { ...((nReal ? nReal.nspDet : (uN && uN.nspDet)) || {}) };
  limparRespostasNSP();
  // CCIH
  preencherDisp(rReal ? (rReal.disp || {}) : (l.disp || {}));
  setRadio('v-isol', rReal ? rReal.isolamento : (l.isolamento || ''));
  sf('v-nr-motivo', exNR ? exN.motivoNaoRealizada : ''); abrirNaoRealizada(false);
  document.querySelectorAll('#t-visita .falta').forEach(e => e.classList.remove('falta'));
  renderIsolInfo();
  renderNSPItens();
  onMudaDisp(true);
  esconderSemAlt();
  // "Sem alterações" da visita inteira: só se já houve visita/ronda anterior e nada de hoje
  const box = document.getElementById('v-sem-alt-tudo'), txt = [];
  if ((!exN || exNR) && uN && uN.nsp && uN.data < visitaData) txt.push(`busca ativa NSP de ${fmtD(uN.data)}${uN.porNome ? ' (' + esc(uN.porNome) + ')' : ''}`);
  if ((!exR || exR.naoRealizada) && uR && uR.data && uR.data < visitaData) txt.push(`ronda CCIH de ${fmtD(uR.data)}${uR.porNome ? ' (' + esc(uR.porNome) + ')' : ''}`);
  if ((!exN || exNR) && (!exR || exR.naoRealizada) && txt.length === 2) {
    box.style.display = '';
    const mesma = uN.data === uR.data && (uN.porNome || '') === (uR.porNome || '');
    document.getElementById('v-sem-alt-tudo-txt').innerHTML = (mesma
      ? `Dados trazidos da <b>última visita (${fmtD(uN.data)}${uN.porNome ? ', ' + esc(uN.porNome) : ''})</b>.`
      : `Dados trazidos da última ${txt.join(' e da ')}.`) + ' Conferiu tudo no leito e nada mudou? Salve com um toque.';
  } else box.style.display = 'none';
  atualizarScore();
  visitaSuja = false;
  mostrarTela('t-visita');
}

async function salvarVisitaUnica(semAlteracoes) {
  const bedId = visitaBedId, l = leito(bedId), b = BED[bedId];
  if (!l.ocupado) { toast('Este leito não tem paciente.', true); return; }
  // NSP
  const visiveis = nspVisiveis(ctxVisitaUnica());
  const nsp = {}; visiveis.forEach(it => { if (VIS.nsp[it.id]) nsp[it.id] = VIS.nsp[it.id]; });
  const alergia = gRadio('v-alergia');
  const sc = avaliarNSP(visiveis, nsp);
  // Tudo é obrigatório: o que faltar fica marcado em vermelho e a visita não é salva
  const disp = dispAtual(), isolamento = gRadio('v-isol');
  const faltas = camposFaltandoVisita(nsp, alergia, isolamento, disp);
  const errosNotif = validarNotifs();
  if (errosNotif.length) { toast(errosNotif[0], true); document.getElementById('v-notifs').scrollIntoView({ behavior: 'smooth' }); return; }
  if (faltas.length) { marcarFaltas(faltas); return; }
  delete disp._tem;

  const parcial = false, id = visitaData + '_' + l.internacaoId;
  const docN = { id, tipo: 'nsp', semana: semanaDe(visitaData).ini, frequencia: b.nspDiario ? 'diária' : 'semanal', ..._baseDoc(l, b, visitaExistente),
                 alergia, isolamento: isolamento || l.isolamento || '', nsp, nspDet: nspDetSalvar(nsp), scores: { nsp: sc }, semAlteracoes: !!semAlteracoes, parcial };
  const docR = { id, tipo: 'ccih', ..._baseDoc(l, b, visitaExRonda), notif: { itens: [] }, isolamento, disp, semAlteracoes: !!semAlteracoes, parcial };
  const quem = { por: usuarioEmail, porNome: perfil ? perfil.nome : '', enfermeiro: docN.enfermeiro || '' };
  const novoLeito = { ...l };
  if (!l.ultimaVisita || visitaData >= l.ultimaVisita.data)
    Object.assign(novoLeito, { alergia, ultimaVisita: { data: visitaData, pctNSP: sc.pct, nc: sc.naoConformes, nsp, nspDet: docN.nspDet, ...quem } });
  if (!l.ultimaRonda || visitaData >= l.ultimaRonda.data)
    Object.assign(novoLeito, { isolamento, disp, ultimaRonda: { data: visitaData, ...quem } });
  await _gravarDocs([docN, docR], novoLeito, 'visita');
}

// Lista do que falta na visita única: [{ txt, el }] (el = elemento a marcar em vermelho)
function camposFaltandoVisita(nsp, alergia, isolamento, disp) {
  const f = [], el = id => document.getElementById(id);
  const grupo = nome => { const i = document.querySelector(`input[name="${nome}"]`); return i ? (i.closest('.linha-pergunta') || i.closest('.rg')) : null; };
  const blocoRadio = nome => { const i = document.querySelector(`input[name="${nome}"]`); return i ? i.closest('.rg') : null; };
  const data = (k, id, nome) => { if (disp._tem[k] && !disp[k] && (disp.nr || []).indexOf(k) < 0) f.push({ txt: nome + ' (ou "data não registrada")', el: el(id).closest('.fl') }); };
  if (!gf('v-enf').trim()) f.push({ txt: 'enfermeiro(a) do plantão', el: el('v-enf') });
  if (!isolamento) f.push({ txt: 'isolamento', el: blocoRadio('v-isol') });
  if (!disp.elim) f.push({ txt: 'eliminação/SVD', el: blocoRadio('v-elim') });
  if (disp.elim === 'SVD') {
    data('svdData', 'v-svd-data', 'data de instalação da SVD');
    if (!disp.svdCk) f.push({ txt: 'check-list de inserção da SVD', el: grupo('v-svd-ck') });
  }
  if (disp.cvc === null) f.push({ txt: 'cateter central (Sim/Não)', el: blocoRadio('v-cvc') });
  if (disp.cvc) {
    if (!disp.cvcTipo) f.push({ txt: 'tipo do cateter central', el: el('v-cvc-tipo').closest('.fl') });
    data('cvcData', 'v-cvc-data', 'data de instalação do cateter central');
    if (!disp.cvcCk) f.push({ txt: 'check-list de inserção do cateter central', el: grupo('v-cvc-ck') });
    data('cvcCurativo', 'v-cvc-curativo', 'data do curativo');
  }
  if (disp.avp === null) f.push({ txt: 'AVP (Sim/Não)', el: blocoRadio('v-avp') });
  if (disp.avp) data('avpData', 'v-avp-data', 'data da punção do AVP');
  if (!disp.o2) f.push({ txt: 'O₂ / VM', el: blocoRadio('v-o2') });
  if (disp.o2 === 'TOT' || disp.o2 === 'TQT') { data('vaData', 'v-va-data', 'data de instalação do TOT/TQT'); data('filtroData', 'v-filtro-data', 'data do filtro'); }
  if (!alergia) f.push({ txt: 'alergia', el: grupo('v-alergia') });
  nspVisiveis(ctxVisitaUnica()).forEach(it => {
    if (!nsp[it.id]) f.push({ txt: it.texto, el: document.querySelector(`#v-nsp-itens .iras-item[data-nsp="${it.id}"]`) });
  });
  CFG.NSP_ITENS.filter(it => it.detalhe && nsp[it.id] === 'NC' && !(VIS.nspDet[it.id] || '').trim())
    .forEach(it => f.push({ txt: it.falta || 'detalhe de "' + it.texto + '"', el: document.querySelector(`[data-det="${it.id}"]`) }));
  return f;
}
function marcarFaltas(faltas) {
  document.querySelectorAll('#t-visita .falta').forEach(e => e.classList.remove('falta'));
  faltas.forEach(x => { if (x.el) x.el.classList.add('falta'); });
  const prim = faltas.find(x => x.el);
  if (prim) { const y = prim.el.getBoundingClientRect().top + window.scrollY - 90; window.scrollTo({ top: y, behavior: 'smooth' }); }
  toast(`Falta preencher ${faltas.length} campo(s): ` + faltas.slice(0, 3).map(x => x.txt).join('; ') + (faltas.length > 3 ? '…' : ''), true);
}
// Respostas herdadas que o item não aceita mais (ex.: N/A retirado de Morse/Braden) são descartadas
function limparRespostasNSP() {
  CFG.NSP_ITENS.forEach(it => { if (VIS.nsp[it.id] === 'NA' && it.tipo !== 'cnc_na') delete VIS.nsp[it.id]; });
}

// ── Visita não realizada (paciente fora do leito, recusa…): registra o motivo ──
function abrirNaoRealizada(mostrar) {
  const box = document.getElementById('v-nr-box');
  const abrir = mostrar === undefined ? box.style.display === 'none' : mostrar;
  box.style.display = abrir ? '' : 'none';
  if (abrir) document.getElementById('v-nr-motivo').focus();
}
async function salvarNaoRealizada() {
  const bedId = visitaBedId, l = leito(bedId), b = BED[bedId];
  if (!l.ocupado) { toast('Este leito não tem paciente.', true); return; }
  const motivo = gf('v-nr-motivo').trim();
  if (motivo.length < 3) { toast('Escreva o motivo da visita não realizada.', true); document.getElementById('v-nr-motivo').classList.add('falta'); return; }
  const errosNotif = validarNotifs();
  if (errosNotif.length) { toast(errosNotif[0], true); return; }
  const id = visitaData + '_' + l.internacaoId;
  const extra = { naoRealizada: true, motivoNaoRealizada: motivo.toUpperCase(), parcial: false, semAlteracoes: false };
  const docN = { id, tipo: 'nsp', semana: semanaDe(visitaData).ini, frequencia: b.nspDiario ? 'diária' : 'semanal', ..._baseDoc(l, b, visitaExistente),
                 alergia: '', isolamento: l.isolamento || '', nsp: {}, nspDet: {}, scores: { nsp: avaliarNSP([], {}) }, ...extra };
  const docR = { id, tipo: 'ccih', ..._baseDoc(l, b, visitaExRonda), notif: { itens: [] }, isolamento: '', disp: {}, ...extra };
  // o leito NÃO guarda esta visita como "última": a próxima herda da última visita realizada
  await _gravarDocs([docN, docR], null, 'visita não realizada');
}

// Contexto dos itens NSP na visita única: o isolamento é o marcado agora (parte CCIH)
function ctxVisitaUnica() {
  const i = gRadio('v-isol');
  return { alergia: gRadio('v-alergia') === 'Sim', isolamento: !!i && i !== 'Não' };
}

function preencherDisp(disp) {
  setRadio('v-elim', disp.elim || '');
  sf('v-svd-data', disp.svdData); setRadio('v-svd-ck', disp.svdCk || '');
  setRadio('v-cvc', disp.cvc === true ? 'Sim' : disp.cvc === false ? 'Não' : '');
  sf('v-cvc-tipo', disp.cvcTipo); sf('v-cvc-data', disp.cvcData);
  setRadio('v-cvc-ck', disp.cvcCk || ''); sf('v-cvc-curativo', disp.cvcCurativo);
  setRadio('v-avp', disp.avp === true ? 'Sim' : disp.avp === false ? 'Não' : '');
  sf('v-avp-data', disp.avpData);
  setRadio('v-o2', disp.o2 || '');
  sf('v-va-data', disp.vaData); sf('v-filtro-data', disp.filtroData);
  const nr = disp.nr || [];
  DATAS_DISP.forEach(([k, id]) => { const c = document.getElementById(id + '-nr'); c.checked = nr.indexOf(k) >= 0; document.getElementById(id).disabled = c.checked; });
}

// Ronda nova de quem já teve ronda antes: oferece salvar "sem alterações"
function renderSemAlteracoes(ex, l) {
  const box = document.getElementById('v-sem-alt');
  const ult = l.ultimaRonda;
  if (ex || !ult || !ult.data || ult.data >= visitaData) { box.style.display = 'none'; return; }
  box.style.display = '';
  document.getElementById('v-sem-alt-txt').innerHTML =
    `Dados trazidos da <b>última ronda (${fmtD(ult.data)}${ult.porNome ? ', ' + esc(ult.porNome) : ''})</b>. Conferiu no leito e nada mudou? Salve com um toque.`;
}

function renderSemAlteracoesNSP(ex, l) {
  const box = document.getElementById('v-sem-alt-nsp');
  const ult = l.ultimaVisita;
  if (ex || !ult || !ult.nsp || !ult.data || ult.data >= visitaData) { box.style.display = 'none'; return; }
  box.style.display = '';
  document.getElementById('v-sem-alt-nsp-txt').innerHTML =
    `Respostas trazidas da <b>última busca ativa (${fmtD(ult.data)}${ult.porNome ? ', ' + esc(ult.porNome) : ''})</b>. Conferiu no leito e nada mudou? Salve com um toque.`;
}

function renderIsolInfo() {
  const i = leito(visitaBedId).isolamento;
  document.getElementById('v-isol-info').innerHTML = i && i !== 'Não'
    ? `🦠 Paciente em isolamento por <b>${esc(i)}</b> (registrado na ronda CCIH).`
    : `Isolamento: <b>${i ? 'Não' : 'não registrado'}</b> (vem da ronda CCIH).`;
}

function renderIdentVisita() {
  const l = leito(visitaBedId), di = diasDesde(l.adm, visitaData);
  document.getElementById('v-ident').innerHTML = `
    <div><span class="ident-l">Paciente</span><span class="ident-v">${esc(l.pac)}</span></div>
    <div><span class="ident-l">Admissão</span><span class="ident-v">${fmtD(l.adm)}${di ? ' · DI ' + di : ''}</span></div>
    <div><span class="ident-l">Procedência</span><span class="ident-v">${esc(l.procedencia) || '–'}</span></div>
`;
}

// Contexto dos itens NSP: alergia (marcada na visita) e isolamento (vem da ronda CCIH)
function ctxVisita() {
  if (formTipo === 'visita') return ctxVisitaUnica();
  const isol = leito(visitaBedId).isolamento;
  return { alergia: gRadio('v-alergia') === 'Sim', isolamento: !!isol && isol !== 'Não' };
}

function botoesResposta(opcoes, atual) {
  return opcoes.map(o => `<button type="button" class="iras-radio-btn ${o.cls}${atual === o.v ? ' ativo' : ''}" data-r="${o.v}" aria-pressed="${atual === o.v}">${o.t}</button>`).join('');
}

const OPC_CNC = [{ v: 'C', t: '✓ Conforme', cls: 'sim' }, { v: 'NC', t: '✗ Não conforme', cls: 'nao' }];
const OPC_NA = { v: 'NA', t: 'N/A', cls: 'na' };

function classeNSP(r) { return r === 'C' ? ' aderente' : r === 'NC' ? ' nao-aderente' : r === 'NA' ? ' item-na' : ''; }

function renderNSPItens() {
  const itens = nspVisiveis(ctxVisita());
  let html = '', grupo = '';
  itens.forEach(it => {
    if (it.grupo !== grupo) { grupo = it.grupo; html += `<div class="chk-grupo">${esc(grupo)}</div>`; }
    const r = VIS.nsp[it.id] || '';
    const opcoes = it.tipo === 'cnc_na' ? [...OPC_CNC, OPC_NA] : OPC_CNC;
    html += `<div class="iras-item${classeNSP(r)}" data-nsp="${it.id}">
      <div class="iras-item-texto">${esc(it.texto)}</div>
      <div class="iras-radios">${botoesResposta(opcoes, r)}${r === 'NC' ? `<button type="button" class="btn-mini btn-mini-nsp btn-notificar" data-notificar="${it.id}">⚠ Notificar</button>` : ''}</div>
      ${r === 'NC' && it.detalhe ? `<input type="text" class="nsp-det uc-live" data-det="${it.id}" placeholder="${esc(it.detalhe)}" value="${esc(VIS.nspDet[it.id] || '')}">` : ''}</div>`;
  });
  document.getElementById('v-nsp-itens').innerHTML = html;
}

// Texto dos itens com "detalhe" marcados como Não conforme (o resto é descartado)
function nspDetSalvar(nsp) {
  const out = {};
  CFG.NSP_ITENS.forEach(it => { if (it.detalhe && nsp[it.id] === 'NC' && (VIS.nspDet[it.id] || '').trim()) out[it.id] = VIS.nspDet[it.id].trim(); });
  return out;
}
function nspDetFaltando(nsp) {
  return CFG.NSP_ITENS.filter(it => it.detalhe && nsp[it.id] === 'NC' && !(VIS.nspDet[it.id] || '').trim()).map(it => it.falta || 'detalhe de "' + it.texto + '"');
}

function esconderSemAlt() {
  ['v-sem-alt', 'v-sem-alt-nsp', 'v-sem-alt-tudo'].forEach(id => { const e = document.getElementById(id); if (e) e.style.display = 'none'; });
}
function salvarSemAlteracoes() {
  return formTipo === 'visita' ? salvarVisitaUnica(true) : formTipo === 'ccih' ? salvarRonda(true) : salvarBuscaNSP(true);
}

function onMudaContexto() {
  visitaSuja = true;
  esconderSemAlt();
  renderNSPItens();
  atualizarScore();
}

// Datas dos dispositivos: campo do disp → id do campo na tela
const DATAS_DISP = [['svdData', 'v-svd-data'], ['cvcData', 'v-cvc-data'], ['cvcCurativo', 'v-cvc-curativo'],
                    ['avpData', 'v-avp-data'], ['vaData', 'v-va-data'], ['filtroData', 'v-filtro-data']];
const nrMarcado = id => { const c = document.getElementById(id + '-nr'); return !!(c && c.checked); };
function onMudaNR(cb) {
  const inp = document.getElementById(cb.id.replace(/-nr$/, ''));
  if (cb.checked) inp.value = '';
  inp.disabled = cb.checked;
  visitaSuja = true; esconderSemAlt(); atualizarDias(); atualizarScore();
}
function dispAtual() {
  const d = _dispAtual();
  // "data não registrada": lista dos campos de data marcados (só dos dispositivos presentes)
  const tem = { svdData: d.elim === 'SVD', cvcData: d.cvc === true, cvcCurativo: d.cvc === true, avpData: d.avp === true,
                vaData: d.o2 === 'TOT' || d.o2 === 'TQT', filtroData: d.o2 === 'TOT' || d.o2 === 'TQT' };
  d.nr = DATAS_DISP.filter(([k, id]) => tem[k] && d[k] === '' && nrMarcado(id)).map(([k]) => k);
  d._tem = tem;
  return d;
}
function _dispAtual() {
  const elim = gRadio('v-elim'), cvc = gRadio('v-cvc'), avp = gRadio('v-avp'), o2 = gRadio('v-o2');
  const via = o2 === 'TOT' || o2 === 'TQT';
  return {
    elim, svdData: elim === 'SVD' ? gf('v-svd-data') : '', svdCk: elim === 'SVD' ? gRadio('v-svd-ck') : '',
    cvc: cvc === 'Sim' ? true : cvc === 'Não' ? false : null,
    cvcTipo: cvc === 'Sim' ? gf('v-cvc-tipo') : '', cvcData: cvc === 'Sim' ? gf('v-cvc-data') : '',
    cvcCk: cvc === 'Sim' ? gRadio('v-cvc-ck') : '', cvcCurativo: cvc === 'Sim' ? gf('v-cvc-curativo') : '',
    avp: avp === 'Sim' ? true : avp === 'Não' ? false : null,
    avpData: avp === 'Sim' ? gf('v-avp-data') : '',
    o2, vaData: via ? gf('v-va-data') : '', filtroData: via ? gf('v-filtro-data') : ''
  };
}

function onMudaDisp(inicial) {
  if (!inicial) { visitaSuja = true; esconderSemAlt(); }
  if (formTipo === 'visita') renderNSPItens();     // isolamento marcado agora mostra/esconde a sinalização
  const d = dispAtual();
  document.getElementById('wrap-svd').style.display = d.elim === 'SVD' ? '' : 'none';
  document.getElementById('wrap-cvc').style.display = d.cvc ? '' : 'none';
  document.getElementById('wrap-avp').style.display = d.avp ? '' : 'none';
  document.getElementById('wrap-va').style.display = (d.o2 === 'TOT' || d.o2 === 'TQT') ? '' : 'none';
  atualizarDias();
  atualizarScore();
}

function atualizarDias() {
  [['v-svd-data', 'd-svd'], ['v-cvc-data', 'd-cvc'], ['v-cvc-curativo', 'd-cvc-curativo'], ['v-avp-data', 'd-avp'], ['v-va-data', 'd-va'], ['v-filtro-data', 'd-filtro']].forEach(([inp, tag]) => {
    const n = diasDesde(gf(inp), visitaData);
    const el = document.getElementById(tag);
    el.textContent = n ? 'D' + n : '';
    el.title = n ? `${n}º dia (contando a data informada como D1)` : '';
  });
}

function aoClicarResposta(ev) {
  const btn = ev.target.closest('.iras-radio-btn');
  if (!btn || btn.disabled) return;
  const item = btn.closest('.iras-item');
  if (!item) return;
  ev.preventDefault();
  visitaSuja = true;
  esconderSemAlt();
  const r = btn.dataset.r;
  item.querySelectorAll('.iras-radio-btn').forEach(x => { x.classList.remove('ativo'); x.setAttribute('aria-pressed', 'false'); });
  btn.classList.add('ativo'); btn.setAttribute('aria-pressed', 'true');
  item.classList.remove('aderente', 'nao-aderente', 'item-na');
  if (item.dataset.nsp) {
    VIS.nsp[item.dataset.nsp] = r;
    const c = classeNSP(r).trim(); if (c) item.classList.add(c);
    const radios = item.querySelector('.iras-radios'), bn = radios.querySelector('[data-notificar]');
    if (r === 'NC' && !bn) radios.insertAdjacentHTML('beforeend', `<button type="button" class="btn-mini btn-mini-nsp btn-notificar" data-notificar="${item.dataset.nsp}">⚠ Notificar</button>`);
    if (r !== 'NC' && bn) bn.remove();
    // item com "detalhe" (ex.: equipos): campo de texto só no Não conforme
    const it = CFG.NSP_ITENS.find(x => x.id === item.dataset.nsp), det = item.querySelector('[data-det]');
    if (it && it.detalhe) {
      if (r === 'NC' && !det) {
        item.insertAdjacentHTML('beforeend', `<input type="text" class="nsp-det uc-live" data-det="${it.id}" placeholder="${esc(it.detalhe)}" value="${esc(VIS.nspDet[it.id] || '')}">`);
        item.querySelector('[data-det]').focus();
      }
      if (r !== 'NC' && det) det.remove();
    }
  }
  atualizarScore();
}

// ── NOTIFICAÇÕES (uma linha por notificação na planilha do NSP) ─────────────
let NOTIFS = [];

function horaAgora() { const d = new Date(); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }

function addNotif(categoria, descricao) {
  const b = BED[visitaBedId];
  NOTIFS.push({ id: uid(), categoria: categoria || '', outros: '', data: visitaData, hora: horaAgora(),
                descricao: descricao || '', dano: 'Desconhecido', danoDesc: '', obs: '', comPaciente: 'Sim',
                leito: b.notifLeito, setor: b.notifSetor, enviada: false, criadaEm: agoraISO() });
  visitaSuja = true;
  renderNotifs();
  const cards = document.querySelectorAll('#v-notifs .notif-card');
  if (cards.length) cards[cards.length - 1].scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function statusNotif(n) {
  if (!n.enviada) return '⏳ Será enviada ao salvar';
  return n.enviadaManual ? '✓ Lançada manualmente na planilha do NSP em ' + fmtDH(n.enviadaEm) : '✓ Enviada à planilha do NSP em ' + fmtDH(n.enviadaEm);
}

function renderNotifs() {
  const cont = document.getElementById('v-notifs');
  if (!NOTIFS.length) { cont.innerHTML = '<div class="hint">Nenhuma notificação neste registro.</div>'; return; }
  const opt = (lista, v) => lista.map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('');
  const setores = [...new Set(CFG.SETORES.map(s => s.notifSetor).filter(Boolean))];
  cont.innerHTML = NOTIFS.map((n, i) => {
    const ro = n.enviada ? ' disabled' : '';
    return `<div class="notif-card${n.enviada ? ' enviada' : ''}" data-i="${i}">
      <div class="notif-cab"><b>Notificação ${i + 1}</b>
        <span class="notif-status">${statusNotif(n)}</span>
        ${n.enviada ? '' : `<button type="button" class="btn-mini btn-mini-nsp" data-rm="${i}">Remover</button>`}</div>
      <div class="fl"><label>Relacionada a</label><select data-f="categoria"${ro}><option value="">– selecione –</option>${opt(CFG.NOTIF_CATEGORIAS, n.categoria)}</select></div>
      <div class="fl" ${n.categoria === 'Outros' ? '' : 'hidden'}><label>Descreva "Outros"</label><input type="text" data-f="outros" value="${esc(n.outros)}"${ro}></div>
      <div class="fl"><label>Setor</label><select data-f="setor"${ro}>${opt(setores.includes(n.setor) ? setores : [n.setor, ...setores], n.setor)}</select></div>
      <div class="dc">
        <div class="fl"><label>Data em que ocorreu</label><input type="date" data-f="data" value="${esc(n.data)}" max="${hojeISO()}"${ro}></div>
        <div class="fl"><label>Horário</label><input type="time" data-f="hora" value="${esc(n.hora)}"${ro}></div>
      </div>
      <div class="fl"><label>Leito</label><input type="text" data-f="leito" value="${esc(n.leito)}"${ro}></div>
      <div class="fl notif-desc"><label>Descreva o incidente/evento</label><textarea data-f="descricao" rows="3"${ro}>${esc(n.descricao)}</textarea></div>
      <div class="dc">
        <div class="fl"><label>Houve dano ao paciente?</label><select data-f="dano"${ro}>${opt(['Desconhecido', 'Não', 'Sim'], n.dano)}</select></div>
        <div class="fl"><label>Evento com paciente?</label><select data-f="comPaciente"${ro}>${opt(['Sim', 'Não'], n.comPaciente)}</select></div>
      </div>
      <div class="fl" ${n.dano === 'Sim' ? '' : 'hidden'}><label>Descreva o dano</label><input type="text" data-f="danoDesc" value="${esc(n.danoDesc)}"${ro}></div>
      <div class="fl"><label>Outras observações</label><input type="text" data-f="obs" value="${esc(n.obs)}"${ro}></div>
    </div>`;
  }).join('');
}

function aoEditarNotif(ev) {
  const el = ev.target, card = el.closest('.notif-card');
  if (!card || !el.dataset.f) return;
  const n = NOTIFS[+card.dataset.i];
  if (!n || n.enviada) return;
  n[el.dataset.f] = el.value;
  visitaSuja = true;
  if (ev.type === 'change' && (el.dataset.f === 'categoria' || el.dataset.f === 'dano')) renderNotifs();
}

function validarNotifs() {
  const erros = [];
  NOTIFS.forEach((n, i) => {
    if (n.enviada) return;
    if (!n.categoria) erros.push(`Notificação ${i + 1}: escolha a que está relacionada`);
    if (n.categoria === 'Outros' && !n.outros.trim()) erros.push(`Notificação ${i + 1}: descreva o "Outros"`);
    if (!n.descricao.trim()) erros.push(`Notificação ${i + 1}: descreva o incidente`);
    if (!n.data) erros.push(`Notificação ${i + 1}: informe a data`);
  });
  return erros;
}

// Linha no formato da planilha de respostas do formulário do NSP
function linhaNotif(n, v) {
  const origem = v.tipo === 'ccih' ? 'ronda CCIH' : 'busca ativa NSP';
  return {
    id: n.id, categoria: n.categoria, outros: n.categoria === 'Outros' ? (n.outros || '').trim() : '',
    setor: n.setor, data: n.data, hora: n.hora || '', descricao: (n.descricao || '').trim(),
    dano: n.dano, danoDesc: n.dano === 'Sim' ? (n.danoDesc || '').trim() : '',
    obs: [(n.obs || '').trim(), `Registrada na ${origem} por ${v.autorNome || v.autor}`].filter(Boolean).join(' · '),
    comPaciente: n.comPaciente, leito: n.leito + (n.comPaciente === 'Sim' && v.pac ? ' - ' + v.pac : ''),
    criadaEm: n.criadaEm || v.salvoEm || ''
  };
}

// Envia à planilha as notificações ainda não enviadas de um registro salvo
async function enviarNotifsPendentes(v) {
  const pend = ((v.notif && v.notif.itens) || []).filter(n => !n.enviada);
  if (!pend.length || !CFG.APPS_SCRIPT_URL || modoLocal || !navigator.onLine) return { enviadas: 0, pendentes: pend.length };
  try {
    const r = await apsFetch({ action: 'nsp_notificacao', itens: pend.map(n => linhaNotif(n, v)) });
    if (!r || r.status !== 'ok') throw new Error((r && r.msg) || 'sem resposta');
    const ok = new Set(r.gravados || pend.map(n => n.id));
    const em = agoraISO();
    v.notif.itens.forEach(n => { if (ok.has(n.id)) { n.enviada = true; n.enviadaEm = em; } });
    await Store.set(colecaoDe(v), v.id, v);
    return { enviadas: ok.size, pendentes: pend.length - ok.size };
  } catch (e) {
    console.warn('Notificações:', e);
    return { enviadas: 0, pendentes: pend.length, erro: msgErro(e) };
  }
}

function atualizarScore() {
  const el = document.getElementById('v-score');
  let extra = '';
  if (formTipo === 'visita') {
    const nsp = avaliarNSP(nspVisiveis(ctxVisita()), VIS.nsp);
    const corNSP = nsp.pct === null ? '' : nsp.pct === 100 ? 'ok' : nsp.pct >= 80 ? 'medio' : 'ruim';
    extra = `<span class="score-chip ${corNSP}">NSP: ${nsp.conformes}/${nsp.avaliados}${nsp.pct !== null ? ' (' + nsp.pct + '%)' : ''}${nsp.pendentes ? ` · ${nsp.pendentes} pend.` : ''}</span>`;
  }
  if (formTipo === 'ccih' || formTipo === 'visita') {
    const d = dispAtual(), chips = [];
    const dia = (rot, data) => { const n = diasDesde(data, visitaData); return rot + (n ? ' D' + n : ''); };
    if (d.elim === 'SVD') chips.push(dia('SVD', d.svdData));
    if (d.cvc) chips.push(dia(d.cvcTipo ? d.cvcTipo.split(' ')[0] : 'CVC', d.cvcData));
    if (d.avp) chips.push(dia('AVP', d.avpData));
    if (d.o2 === 'TOT' || d.o2 === 'TQT') chips.push(dia(d.o2 === 'TOT' ? 'VM/TOT' : 'TQT', d.vaData));
    const isol = gRadio('v-isol');
    el.innerHTML = `<span class="score-chip ${chips.length ? 'medio' : 'ok'}">🧫 ${chips.length ? chips.join(' · ') : 'Sem dispositivo invasivo marcado'}</span>`
      + (isol && isol !== 'Não' ? `<span class="score-chip">🦠 ${esc(isol)}</span>` : '');
    if (extra) el.innerHTML = extra + el.innerHTML;
    return;
  }
  const nsp = avaliarNSP(nspVisiveis(ctxVisita()), VIS.nsp);
  const corNSP = nsp.pct === null ? '' : nsp.pct === 100 ? 'ok' : nsp.pct >= 80 ? 'medio' : 'ruim';
  el.innerHTML = `
    <span class="score-chip ${corNSP}">NSP: ${nsp.conformes}/${nsp.avaliados} conformes${nsp.pct !== null ? ' (' + nsp.pct + '%)' : ''}${nsp.pendentes ? ` · ${nsp.pendentes} pendente${nsp.pendentes > 1 ? 's' : ''}` : ''}</span>`;
}

function voltarPainel() {
  if (visitaSuja && !confirm('Sair sem salvar este registro?')) return;
  visitaSuja = false;
  mostrarTela('t-painel');
  renderPainel();
}

function salvarVisita() { return formTipo === 'visita' ? salvarVisitaUnica(false) : formTipo === 'ccih' ? salvarRonda(false) : salvarBuscaNSP(); }

function _baseDoc(l, b, ex) {
  if (ex === undefined) ex = visitaExistente;
  return {
    data: visitaData, bedId: visitaBedId, setor: b.setorId, grupo: b.grupo, leito: b.longo,
    internacaoId: l.internacaoId, pac: l.pac, adm: l.adm, procedencia: l.procedencia || '', hd: '',
    enfermeiro: gf('v-enf').trim().toUpperCase(),
    notif: { itens: JSON.parse(JSON.stringify(NOTIFS)) },
    obs: gf('v-obs').trim(),
    autor: usuarioEmail, autorNome: perfil ? perfil.nome : '',
    criadoEm: ex ? (ex.criadoEm || ex.salvoEm) : agoraISO(), salvoEm: agoraISO()
  };
}

async function salvarBuscaNSP(semAlteracoes) {
  const bedId = visitaBedId, l = leito(bedId), b = BED[bedId];
  if (!l.ocupado) { toast('Este leito não tem paciente.', true); return; }
  const visiveis = nspVisiveis(ctxVisita());
  const nsp = {}; visiveis.forEach(it => { if (VIS.nsp[it.id]) nsp[it.id] = VIS.nsp[it.id]; });
  const alergia = gRadio('v-alergia');
  const sc = avaliarNSP(visiveis, nsp);

  const faltando = [];
  if (!gf('v-enf').trim()) faltando.push('enfermeiro(a) do plantão');
  if (!alergia) faltando.push('alergia');
  if (sc.pendentes) faltando.push(`${sc.pendentes} item(ns) de segurança`);
  nspDetFaltando(nsp).forEach(x => faltando.push(x));
  const errosNotif = validarNotifs();
  if (errosNotif.length) { toast(errosNotif[0], true); document.getElementById('v-notifs').scrollIntoView({ behavior: 'smooth' }); return; }
  if (faltando.length && !confirm('Ainda falta preencher:\n• ' + faltando.join('\n• ') + '\n\nSalvar como visita PARCIAL?')) return;

  const id = visitaData + '_' + l.internacaoId;
  const doc = { id, tipo: 'nsp', semana: semanaDe(visitaData).ini, frequencia: b.nspDiario ? 'diária' : 'semanal', ..._baseDoc(l, b),
                alergia, isolamento: l.isolamento || '', nsp, nspDet: nspDetSalvar(nsp), scores: { nsp: sc }, semAlteracoes: !!semAlteracoes, parcial: faltando.length > 0 };
  const novoLeito = (!l.ultimaVisita || visitaData >= l.ultimaVisita.data)
    ? { ...l, alergia, ultimaVisita: { data: visitaData, pctNSP: sc.pct, nc: sc.naoConformes, nsp, nspDet: doc.nspDet, enfermeiro: doc.enfermeiro || '',
                                       por: usuarioEmail, porNome: perfil ? perfil.nome : '' } } : null;
  await _gravarRegistro(doc, novoLeito, 'busca ativa');
}

async function salvarRonda(semAlteracoes) {
  const bedId = visitaBedId, l = leito(bedId), b = BED[bedId];
  if (!l.ocupado) { toast('Este leito não tem paciente.', true); return; }
  const disp = dispAtual(), isolamento = gRadio('v-isol');
  const faltando = [];
  if (!isolamento) faltando.push('isolamento');
  if (!disp.elim) faltando.push('eliminação/SVD');
  if (disp.cvc === null) faltando.push('CVC');
  if (disp.avp === null) faltando.push('AVP');
  if (!disp.o2) faltando.push('O₂/VM');
  if (disp.elim === 'SVD' && !disp.svdCk) faltando.push('check-list de inserção da SVD');
  if (disp.cvc && !disp.cvcCk) faltando.push('check-list de inserção do CVC');
  const errosNotif = validarNotifs();
  if (errosNotif.length) { toast(errosNotif[0], true); document.getElementById('v-notifs').scrollIntoView({ behavior: 'smooth' }); return; }
  if (faltando.length && !confirm('Ainda falta preencher:\n• ' + faltando.join('\n• ') + '\n\nSalvar como ronda PARCIAL?')) return;

  const id = visitaData + '_' + l.internacaoId;
  const doc = { id, tipo: 'ccih', ..._baseDoc(l, b), isolamento, disp,
                semAlteracoes: !!semAlteracoes, parcial: faltando.length > 0 };
  const novoLeito = (!l.ultimaRonda || visitaData >= l.ultimaRonda.data)
    ? { ...l, isolamento, disp, ultimaRonda: { data: visitaData, por: usuarioEmail, porNome: perfil ? perfil.nome : '', enfermeiro: doc.enfermeiro || '' } } : null;
  await _gravarRegistro(doc, novoLeito, 'ronda CCIH');
}

async function _gravarRegistro(doc, novoLeito, nome) { return _gravarDocs([doc], novoLeito, nome); }

async function _gravarDocs(docs, novoLeito, nome) {
  const btn = document.getElementById('btn-salvar-visita');
  btn.disabled = true;
  showLoading('Salvando ' + nome + '...');
  try {
    let r = '';
    for (const doc of docs) {
      const x = await Store.set(colecaoDe(doc), doc.id, doc);
      if (x === 'pendente') r = 'pendente';
    }
    const bedId = docs[0].bedId;
    if (novoLeito) { await Store.set('nsp_leitos', bedId, novoLeito); LEITOS[bedId] = novoLeito; }
    docs.forEach(doc => {
      if (doc.tipo === 'ccih') { if (doc.data === dataRef) RONDAS = RONDAS.filter(v => v.id !== doc.id).concat([doc]); }
      else VISITAS = VISITAS.filter(v => v.id !== doc.id).concat([doc]);
      apsEnfileirar(doc.tipo === 'ccih' ? { action: 'nsp_ronda', registro: linhaRonda(doc) } : { action: 'nsp_visita', registro: linhaPlanilha(doc) });
    });
    visitaSuja = false;
    let msgNotif = '';
    for (const doc of docs) {
      if (!doc.notif.itens.some(n => !n.enviada)) continue;
      showLoading('Enviando notificações ao NSP...');
      const rn = await enviarNotifsPendentes(doc);
      if (rn.enviadas) msgNotif += ` · ${rn.enviadas} notificação(ões) enviada(s) ao NSP`;
      if (rn.pendentes) msgNotif += ` · ${rn.pendentes} notificação(ões) pendente(s)` + (!CFG.APPS_SCRIPT_URL || modoLocal ? ' (Apps Script não configurado)' : !navigator.onLine ? ' (sem internet: vão sozinhas quando a conexão voltar)' : ' (falha no envio; nova tentativa automática)');
    }
    toast((r === 'pendente' ? 'Salvo no aparelho – sincroniza quando a conexão voltar' : `✓ ${nome[0].toUpperCase() + nome.slice(1)} salva`) + msgNotif, /pendente/.test(msgNotif));
    preencherDatalistEnfermeiros();
    mostrarTela('t-painel');
    renderPainel();
  } catch (e) { toast('Erro ao salvar: ' + msgErro(e), true); }
  finally { hideLoading(); btn.disabled = false; }
}

// ── Linhas "achatadas" para planilha (Apps Script) e CSV ────────────────────
function _colsIdent(v) {
  return {
    id: v.id, data: fmtD(v.data), setor: SETOR[v.setor] ? SETOR[v.setor].nome : v.setor, leito: v.leito, paciente: v.pac,
    admissao: fmtD(v.adm), di: diasDesde(v.adm, v.data) || '', procedencia: v.procedencia, hd: '', enfermeiro_plantao: v.enfermeiro
  };
}
function _colsNotif(v) {
  const its = (v.notif && v.notif.itens) || [];
  return { notificacoes_qtd: its.length, notificacoes: its.map(n => n.categoria + (n.categoria === 'Outros' && n.outros ? ' (' + n.outros + ')' : '')).join(' | ') };
}

// Busca ativa NSP (aba BUSCA_ATIVA)
function linhaPlanilha(v) {
  const s = (v.scores && v.scores.nsp) || {};
  const L = { ..._colsIdent(v), semana: 'Semana de ' + fmtD(semanaDe(v.data).ini), frequencia: v.frequencia || 'semanal', alergia: v.alergia, isolamento_ccih: v.isolamento };
  CFG.NSP_ITENS.forEach(it => {
    L['nsp_' + it.id] = ({ C: 'Conforme', NC: 'Não conforme', NA: 'N/A' })[v.nsp && v.nsp[it.id]] || '';
    if (it.detalhe) L['nsp_' + it.id + '_qual'] = (v.nspDet && v.nspDet[it.id]) || '';
  });
  Object.assign(L, { nsp_conformes: nv(s.conformes), nsp_nao_conformes: nv(s.naoConformes), nsp_conformidade_pct: nv(s.pct) },
    _colsNotif(v), { observacoes: v.obs || '', nao_realizada: v.naoRealizada ? 'Sim' : 'Não', motivo_nao_realizada: v.motivoNaoRealizada || '', sem_alteracoes: v.semAlteracoes ? 'Sim' : 'Não', visita_parcial: v.parcial ? 'Sim' : 'Não', visitador: v.autorNome || v.autor, salvo_em: fmtDH(v.salvoEm) });
  return L;
}

// Ronda CCIH (aba RONDA_CCIH)
function linhaRonda(v) {
  const d = v.disp || {}, nr = d.nr || [];
    const dt = k => nr.indexOf(k) >= 0 ? 'não registrada' : fmtD(d[k]);
  const ck = x => x === 'Fora' ? 'Inserido fora do hospital' : (x || '');
  return {
    ..._colsIdent(v), isolamento: v.isolamento,
    eliminacao: d.elim || '', svd_instalacao: dt('svdData'), svd_dias: diasDesde(d.svdData, v.data) || '', svd_checklist: ck(d.svdCk),
    cvc: d.cvc === true ? 'Sim' : d.cvc === false ? 'Não' : '', cvc_tipo: d.cvcTipo || '', cvc_instalacao: dt('cvcData'), cvc_dias: diasDesde(d.cvcData, v.data) || '',
    cvc_checklist: ck(d.cvcCk), cvc_curativo: dt('cvcCurativo'),
    avp: d.avp === true ? 'Sim' : d.avp === false ? 'Não' : '', avp_puncao: dt('avpData'), avp_dias: diasDesde(d.avpData, v.data) || '',
    o2_vm: d.o2 || '', via_aerea_instalacao: dt('vaData'), via_aerea_dias: diasDesde(d.vaData, v.data) || '', filtro_data: dt('filtroData'),
    ..._colsNotif(v),
    observacoes: v.obs || '', nao_realizada: v.naoRealizada ? 'Sim' : 'Não', motivo_nao_realizada: v.motivoNaoRealizada || '', sem_alteracoes: v.semAlteracoes ? 'Sim' : 'Não', ronda_parcial: v.parcial ? 'Sim' : 'Não',
    responsavel: v.autorNome || v.autor, salvo_em: fmtDH(v.salvoEm)
  };
}

// ════════════════════════════════════════════════════════════════════════════
// CENSO DO NIR (arquivo .xlsx ou planilha do Drive via Apps Script)
// ════════════════════════════════════════════════════════════════════════════
let censoLido = null;

function abrirImportarCenso() {
  const drive = CFG.APPS_SCRIPT_URL && !modoLocal;
  document.getElementById('censo-corpo').innerHTML = `
    <p>O censo do NIR é aplicado <b>sozinho</b> todo dia às <b>08h</b> (Apps Script). Use esta tela só para atualizar fora desse horário.</p>
    <p class="hint">O painel fica igual ao censo: admite quem chegou, dá <b>saída</b> a quem não está mais no censo e <b>transfere</b> quem mudou de leito (mantendo a ronda e a busca ativa já feitas). Só são trazidos nome, admissão, procedência, HD e suporte de O₂.</p>
    <div class="censo-opcoes">
      <label class="btn btn-pri censo-arquivo-btn">📄 Escolher arquivo do censo (.xlsx)
        <input type="file" id="censo-arquivo" accept=".xlsx,.xls,.ods" onchange="lerCensoArquivo(this.files[0])" hidden>
      </label>
      ${drive ? `<button class="btn btn-ok" onclick="lerCensoDrive()">☁ Importar direto do Drive</button>` : `<span class="hint">Importação direta do Drive: disponível depois de configurar o Apps Script.</span>`}
    </div>
    ${CENSO && CENSO.importadoEm ? `<p class="hint">Último censo aplicado: ${fmtDH(CENSO.importadoEm)} (${esc(CENSO.fonte || '')})${CENSO.resumo ? ' – ' + esc(CENSO.resumo) : ''}.</p>` : ''}
    ${CENSO && CENSO.alerta ? `<div class="aviso-ind">⚠ Esse censo <b>não foi aplicado</b>: ${esc(CENSO.alerta)}</div>` : ''}`;
  abrirModal('modal-censo');
}

function _carregarSheetJS() {
  if (window.XLSX) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    s.onload = res;
    s.onerror = () => rej(new Error('Não foi possível carregar o leitor de planilhas. Verifique a internet.'));
    document.head.appendChild(s);
  });
}

async function lerCensoArquivo(file) {
  if (!file) return;
  showLoading('Lendo o censo...');
  try {
    await _carregarSheetJS();
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const aba = wb.SheetNames.find(n => normTxt(n) === 'CENSO') || wb.SheetNames[0];
    const linhas = XLSX.utils.sheet_to_json(wb.Sheets[aba], { header: 1, raw: true, defval: null, blankrows: true });
    await processarCenso(parseCenso(linhas, 'arquivo ' + file.name));
  } catch (e) { console.error(e); toast('Erro ao ler o censo: ' + msgErro(e), true); }
  finally { hideLoading(); }
}

async function lerCensoDrive() {
  if (!navigator.onLine) { toast('Sem internet. Use o arquivo .xlsx ou tente quando a conexão voltar.', true); return; }
  showLoading('Buscando o censo no Drive...');
  try {
    const r = await apsFetch({ action: 'nsp_censo' });
    if (!r || r.status !== 'ok') throw new Error((r && r.msg) || 'Apps Script não retornou o censo.');
    await processarCenso(parseCenso(r.linhas, 'Drive' + (r.nome ? ' – ' + r.nome : '')));
  } catch (e) { toast('Erro: ' + msgErro(e), true); }
  finally { hideLoading(); }
}

// A leitura do censo e a regra de atualização do painel ficam em censo-core.js,
// o mesmo arquivo que o Apps Script usa na importação automática das 08h.
function parseCenso(linhas, fonte) {
  const r = CensoCore.parse(linhas, CFG.SETORES);
  return { fonte, importadoEm: agoraISO(), importadoPor: usuarioEmail, leitos: r.leitos, naoMapeados: r.naoMapeados };
}

// Aplica o censo direto no painel: admissões, saídas, transferências, nomes
// corrigidos e bloqueios, sem lista para marcar. Mostra o que foi feito.
async function processarCenso(c, forcar) {
  censoLido = c;
  showLoading('Atualizando o painel pelo censo...');
  let plano = null; const falhas = [];
  try {
    const atuais = modoLocal || navigator.onLine ? await Store.list('nsp_leitos') : LEITOS;
    LEITOS = atuais || {};
    plano = CensoCore.planejar(c.leitos, LEITOS, BEDS, { hoje: hojeISO(), agora: agoraISO(), por: usuarioEmail, uid, forcar: !!forcar,
                                                         nomeLeito: id => BED[id] ? BED[id].longo : id });
    if (!plano.alerta) {
      for (const bedId of Object.keys(plano.docs)) {
        try { await Store.set('nsp_leitos', bedId, plano.docs[bedId]); LEITOS[bedId] = plano.docs[bedId]; }
        catch (e) { falhas.push((BED[bedId] ? BED[bedId].longo : bedId) + ': ' + msgErro(e)); }
      }
      plano.movs.forEach(m => registrarMovimento(m));
    }
    const snap = { ...c, leitos: CensoCore.deduplicar(c.leitos, LEITOS, BEDS), resumo: CensoCore.textoResumo(plano.resumo), alerta: plano.alerta || '', automatico: false };
    try { await Store.set('nsp_config', 'censo', snap); CENSO = snap; } catch (e) { console.warn('snapshot censo:', e); }
  } catch (e) { console.error(e); toast('Erro ao aplicar o censo: ' + msgErro(e), true); hideLoading(); return; }
  hideLoading();
  renderResultadoCenso(plano, falhas);
  if (!plano.alerta) { registrarOcupacao(); carregarPainel(); }
}

function renderResultadoCenso(plano, falhas) {
  const c = censoLido, vals = Object.values(c.leitos);
  const nomeMov = { saida: '⬅ Saída', transferencia: '↔ Transferência', admissao: '➕ Admissão', bloquear: '🔒 Bloqueio', liberar: '🔓 Liberação' };
  const linhaMov = m => `<div class="censo-acao"><span class="censo-leito">${esc(nomeMov[m.tipo] || m.tipo)}</span><span class="censo-txt">
      ${esc(BED[m.bedId] ? BED[m.bedId].longo : m.bedId)}${m.de ? ' <small>(veio de ' + esc(BED[m.de] ? BED[m.de].longo : m.de) + ')</small>' : ''}
      ${m.pac ? ' · <b>' + esc(m.pac) + '</b>' : ''}${m.motivo ? ' · ' + esc(m.motivo) : ''}</span></div>`;
  let corpo = `<div class="censo-resumo">
    <span class="rchip"><b>${vals.length}</b> leitos reconhecidos</span>
    <span class="rchip"><b>${vals.filter(x => x.presente).length}</b> com paciente</span>
    <span class="rchip"><b>${vals.filter(x => x.bloqueado).length}</b> bloqueados</span>
    <span class="rchip rchip-sutil">${esc(c.fonte)}</span></div>`;
  if (plano.alerta) {
    corpo += `<div class="aviso-ind">⚠ <b>Nada foi alterado.</b> ${esc(plano.alerta)} Confira o censo do NIR.</div>
      <div class="btn-row"><button class="btn btn-sec" onclick="fecharModal('modal-censo')">Fechar</button>
      ${_isAdmin() ? `<button class="btn btn-imp" onclick="if(confirm('Aplicar mesmo assim? Os pacientes que não estão no censo receberão saída.'))processarCenso(censoLido,true)">Aplicar mesmo assim</button>` : ''}</div>`;
  } else {
    corpo += `<p><b>✓ Painel atualizado:</b> ${esc(CensoCore.textoResumo(plano.resumo))}.</p>` +
      (plano.movs.length ? `<div class="censo-grupo">${plano.movs.map(linhaMov).join('')}</div>` : '') +
      (falhas.length ? `<div class="aviso-ind">Não aplicado: ${falhas.map(esc).join('; ')}</div>` : '') +
      `<p class="hint">Pacientes transferidos mantêm a ronda CCIH e a busca ativa NSP já feitas. Se algo estiver errado, corrija pelo cartão do leito.</p>
      <div class="btn-row"><button class="btn btn-ok" onclick="fecharModal('modal-censo')">OK</button></div>`;
  }
  if (c.naoMapeados.length) corpo += `<p class="hint">Linhas do censo não reconhecidas (ignoradas): ${c.naoMapeados.map(esc).join(', ')}.</p>`;
  document.getElementById('censo-corpo').innerHTML = corpo;
  abrirModal('modal-censo');
}

// ════════════════════════════════════════════════════════════════════════════
// INDICADORES (abas NSP e CCIH)
// ════════════════════════════════════════════════════════════════════════════
let IND = null;
let indTipo = 'nsp';

function irIndicadores() {
  const sel = document.getElementById('ind-setor');
  if (!sel.options.length) sel.innerHTML = '<option value="todos">Todos</option>' + CFG.SETORES.map(s => `<option value="${s.id}">${esc(s.nome)}</option>`).join('');
  if (!gf('ind-de')) { sf('ind-de', addDias(hojeISO(), -29)); sf('ind-ate', hojeISO()); }
  indTipo = modoPainel === 'ccih' ? 'ccih' : 'nsp';
  mostrarTela('t-indicadores');
  renderIndicadores();
}

function mudarIndTipo(t) { indTipo = t; renderIndicadores(); }

function periodoInd() {
  const v = gf('ind-periodo');
  if (v === 'custom') return { de: gf('ind-de'), ate: gf('ind-ate') };
  const n = +v;
  return { de: addDias(hojeISO(), n === 0 ? 0 : -(n - 1)), ate: hojeISO() };
}

// Intervalo de confiança de Wilson (95%)
function wilson(x, n, z = 1.96) {
  if (!n) return null;
  const p = x / n, z2 = z * z, den = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / den, h = z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / den;
  return { p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}
function fmtIC(x, n) {
  const w = wilson(x, n);
  return w ? `${(w.lo * 100).toFixed(0)}–${(w.hi * 100).toFixed(0)}%` : '–';
}
function cardInd(label, valor, sub, cls) {
  return `<div class="ind-card ${cls || ''}"><div class="ind-card-l">${label}</div><div class="ind-card-v">${valor}</div><div class="ind-card-s">${sub || ''}</div></div>`;
}
function corPct(x, n) { if (!n) return ''; const p = x / n; return p >= 0.95 ? 'verde' : p >= 0.8 ? 'laranja' : 'vermelho'; }
function barra(p) { return `<div class="ind-bar-bg"><div class="ind-bar-fill" style="width:${Math.round(Math.min(1, p) * 100)}%"></div></div>`; }
function media(arr) { return arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1).replace('.', ',') : '–'; }

function _blocoNotifs(docs) {
  const eventos = {}; let total = 0, enviadas = 0;
  docs.forEach(v => ((v.notif && v.notif.itens) || []).forEach(nt => { total++; if (nt.enviada) enviadas++; eventos[nt.categoria] = (eventos[nt.categoria] || 0) + 1; }));
  const html = Object.keys(eventos).length ? `<div class="ind-grupo"><div class="ind-grupo-t">⚠ Notificações por categoria</div><div class="ind-bar-wrap">
      ${Object.entries(eventos).sort((a, b) => b[1] - a[1]).map(([e, q]) => `<div class="ind-bar"><span class="ind-bar-l">${esc(e)}</span>${barra(q / total)}<span class="ind-bar-n">${q}</span></div>`).join('')}
    </div></div>` : '';
  return { total, enviadas, html };
}

async function renderIndicadores() {
  document.querySelectorAll('#ind-tabs [data-t]').forEach(b => b.classList.toggle('ativa', b.dataset.t === indTipo));
  const { de, ate } = periodoInd();
  if (!de || !ate || de > ate) { toast('Período inválido.', true); return; }
  const setor = gf('ind-setor') || 'todos';
  const cont = document.getElementById('ind-conteudo');
  showLoading('Calculando indicadores...');
  try {
    if (indTipo === 'ccih') await renderIndCCIH(de, ate, setor, cont);
    else await renderIndNSP(de, ate, setor, cont);
  } catch (e) { console.error(e); toast('Erro: ' + msgErro(e), true); }
  finally { hideLoading(); }
}

async function renderIndNSP(de, ate, setor, cont) {
  let vis = await Store.range('nsp_visitas', 'data', de, ate);
  if (setor !== 'todos') vis = vis.filter(v => v.setor === setor);
  vis.sort((a, b) => (a.data + a.bedId).localeCompare(b.data + b.bedId));
  IND = { tipo: 'nsp', docs: vis.slice(), de, ate, setor };
  const nNaoReal = vis.filter(v => v.naoRealizada).length;
  vis = vis.filter(v => !v.naoRealizada);          // não realizada não entra na conformidade
  if (!vis.length) { cont.innerHTML = `<div class="ind-vazio">Nenhuma busca ativa NSP registrada entre ${fmtD(de)} e ${fmtD(ate)}.</div>`; return; }

  const n = vis.length;
  const pacientes = new Set(vis.map(v => v.internacaoId)).size;
  const dias = new Set(vis.map(v => v.data)).size;
  const semanas = {};
  vis.forEach(v => { const w = semanaDe(v.data).ini; (semanas[w] = semanas[w] || new Set()).add(v.internacaoId); });
  const nSem = Object.keys(semanas).length;
  const mediaSem = nSem ? (Object.values(semanas).reduce((t, x) => t + x.size, 0) / nSem).toFixed(1).replace('.', ',') : '–';
  // Rotina diária: cobertura = buscas ativas ÷ pacientes-dia (mesmo denominador da CCIH)
  let cardRotina = cardInd('Semanas com busca ativa', nSem, `média de ${mediaSem} pacientes visitados por semana`);
  if (CFG.NSP_DIARIO) {
    const [ron, ocups, pdias, nomes] = await Promise.all([Store.range('ccih_rondas', 'data', de, ate), Store.range('nsp_ocupacao', 'data', de, ate), Store.range('nsp_pacdia', 'data', de, ate), _nomesInternacoes(de, ate)]);
    const pd = _calcCCIH(ron, ocups, pdias, de, ate, setor, [], nomes).pacInternados;
    const nDia = new Set(vis.map(v => v.data + '|' + v.internacaoId)).size;
    cardRotina = cardInd('Cobertura da busca ativa', pct(nDia, pd), `${nDia} de ${pd} pacientes-dia`, corPct(nDia, pd));
  }

  let C = 0, NC = 0, vis100 = 0, visAval = 0;
  const porItem = {};
  CFG.NSP_ITENS.forEach(it => { porItem[it.id] = { c: 0, nc: 0, na: 0 }; });
  vis.forEach(v => {
    let c = 0, nc = 0;
    Object.entries(v.nsp || {}).forEach(([k, r]) => {
      if (!porItem[k]) return;
      if (r === 'C') { porItem[k].c++; c++; } else if (r === 'NC') { porItem[k].nc++; nc++; } else if (r === 'NA') porItem[k].na++;
    });
    C += c; NC += nc;
    if (c + nc) { visAval++; if (!nc) vis100++; }
  });
  const nt = _blocoNotifs(vis);

  const porSetor = CFG.SETORES.map(s => {
    const vs = vis.filter(v => v.setor === s.id);
    let c = 0, nc = 0;
    vs.forEach(v => { Object.values(v.nsp || {}).forEach(r => { if (r === 'C') c++; else if (r === 'NC') nc++; }); });
    return { s, n: vs.length, c, nc };
  }).filter(x => x.n);

  const linhasNSP = CFG.NSP_ITENS.map(it => {
    const p = porItem[it.id], tot = p.c + p.nc;
    if (!tot && !p.na) return '';
    return `<tr><td>${esc(it.texto)}<div class="hint">${esc(it.grupo)}</div></td><td>${tot}</td><td>${p.c}</td>
      <td class="${corPct(p.c, tot)}"><b>${pct(p.c, tot)}</b>${tot ? barra(p.c / tot) : ''}</td><td>${fmtIC(p.c, tot)}</td></tr>`;
  }).join('');

  cont.innerHTML = `
    ${nNaoReal ? `<p class="hint">🚫 ${nNaoReal} visita(s) não realizada(s) no período (fora da conformidade; motivo na planilha e no CSV).</p>` : ''}
    <p class="hint">Busca ativa NSP (${CFG.NSP_DIARIO ? 'diária' : 'semanal'}) · ${fmtD(de)} a ${fmtD(ate)}${setor !== 'todos' ? ' · ' + esc(SETOR[setor].nome) : ''}. IC 95% pelo método de Wilson.</p>
    <div class="ind-grid">
      ${cardInd('Buscas ativas NSP', n, `${pacientes} pacientes · ${dias} dia(s)`)}
      ${cardRotina}
      ${cardInd('Conformidade NSP (itens)', pct(C, C + NC), `${C}/${C + NC} · IC95% ${fmtIC(C, C + NC)}`, corPct(C, C + NC))}
      ${cardInd('Visitas 100% conformes', pct(vis100, visAval), `${vis100} de ${visAval} visitas`, corPct(vis100, visAval))}
      ${cardInd('Notificações (NSP)', nt.total, nt.total ? `${nt.enviadas} na planilha do NSP (${pct(nt.enviadas, nt.total)})` : 'nenhuma notificação', nt.total && nt.enviadas < nt.total ? 'laranja' : '')}
    </div>
    <div class="ind-grupo"><div class="ind-grupo-t">🛡 Segurança do paciente – conformidade por item</div>
      <div class="tab-wrap"><table class="tab-simples"><thead><tr><th>Item</th><th>Avaliados</th><th>Conformes</th><th>%</th><th>IC 95%</th></tr></thead><tbody>${linhasNSP}</tbody></table></div></div>
    ${nt.html}
    ${setor === 'todos' && porSetor.length ? `<div class="ind-grupo"><div class="ind-grupo-t">🏥 Por setor</div>
      <div class="tab-wrap"><table class="tab-simples"><thead><tr><th>Setor</th><th>Buscas</th><th>Conformidade NSP</th></tr></thead><tbody>
      ${porSetor.map(x => `<tr><td>${esc(x.s.nome)}</td><td>${x.n}</td><td class="${corPct(x.c, x.c + x.nc)}">${pct(x.c, x.c + x.nc)}</td></tr>`).join('')}
      </tbody></table></div></div>` : ''}`;
}

// ── CCIH: pacientes-dia, dispositivos-dia e taxa de utilização ──────────────
// Pacientes-dia = Σ por dia dos pacientes presentes (registro diário de ocupação
// do painel/censo + quem teve ronda no dia). Dispositivo-dia = Σ rondas em que
// o paciente tinha o dispositivo. Taxa de utilização = dispositivo-dia ÷ pacientes-dia.
const DISP_CCIH = [
  { k: 'SVD', nome: 'Sonda vesical de demora (SVD)', tem: d => d.elim === 'SVD', data: d => d.svdData },
  { k: 'CVC', nome: 'Cateter venoso central (CVC/CDL/PICC)', tem: d => !!d.cvc, data: d => d.cvcData },
  { k: 'TOT', nome: 'Ventilação mecânica (VM/TOT)', tem: d => d.o2 === 'TOT', data: d => d.vaData },
  { k: 'TQT', nome: 'Traqueostomia (TQT)', tem: d => d.o2 === 'TQT', data: d => d.vaData },
  { k: 'AVP', nome: 'Acesso venoso periférico (AVP)', tem: d => !!d.avp, data: d => d.avpData }
];

// Pacientes-dia de cada dia:
//  1) censo OFICIAL do NIR às 17h (pdia__<data>, gravado pelo Apps Script), com a
//     lista de pacientes (internações) presentes;
//  2) sem censo das 17h naquele dia (dias anteriores à automação, ou falha):
//     estimativa do app = pacientes vistos no painel + pacientes com ronda,
//     cada paciente contado UMA vez e num só setor (o da ronda; sem ronda, o do painel).
// Dispositivos de cada paciente-dia:
//  · com ronda no dia → o que a ronda registrou;
//  · SEM ronda no dia → HERDA a última ronda do paciente (isolamento e dispositivos),
//    como se fosse a ronda daquele dia. Sem nenhuma ronda anterior → sem informação.
// Só contam dispositivos de pacientes que estão nos pacientes-dia daquele dia.
// rondasAntes: rondas anteriores ao período (para herdar no começo dele).
function _calcCCIH(rondas, ocups, pdias, de, ate, setorId, rondasAntes, nomes) {
  // visita não realizada não é ronda: o dia herda da última ronda feita
  const naoRealizadas = rondas.filter(r => r.naoRealizada && (setorId === 'todos' || r.setor === setorId)).length;
  rondas = rondas.filter(r => !r.naoRealizada); rondasAntes = (rondasAntes || []).filter(r => !r.naoRealizada);
  const fim = ate < hojeISO() ? ate : hojeISO();
  const noSetor = s => setorId === 'todos' || s === setorId;
  const ocupDia = {}; ocups.forEach(o => { ocupDia[o.data] = o.pacientes || {}; });
  const pdiaDia = {}; (pdias || []).forEach(p => { pdiaDia[p.data] = p; });
  const rondaDia = {}; rondas.forEach(r => { (rondaDia[r.data] = rondaDia[r.data] || []).push(r); });
  const ultima = {};
  (rondasAntes || []).slice().sort((a, b) => a.data.localeCompare(b.data)).forEach(r => { ultima[r.internacaoId] = r; });
  // nome de cada internação: acha o mesmo paciente com duas internações no mesmo dia
  // (reserva de leito do NIR, ou transferência antiga que virou "saída + admissão")
  const chaveNome = s => 'nc_' + CensoCore.norm(s).replace(/[^A-Z0-9]+/g, '_');
  const nomeDe = {};
  Object.entries(nomes || {}).forEach(([id, p]) => { if (p) nomeDe[id] = chaveNome(p); });
  (rondasAntes || []).concat(rondas).forEach(r => { if (r.pac) nomeDe[r.internacaoId] = chaveNome(r.pac); });
  const dedupNome = (pres, obs) => {
    const fica = {};
    Object.keys(pres).forEach(id => {
      const k = id.indexOf('nc_') === 0 ? id : (nomeDe[id] || id);
      const atual = fica[k];
      // fica a internação com ronda no dia; depois, a que já estava; nc_ (só no censo) perde
      if (!atual || (obs[id] && !obs[atual]) || (atual.indexOf('nc_') === 0 && id.indexOf('nc_') !== 0)) fica[k] = id;
    });
    const out = {}; Object.values(fica).forEach(id => { out[id] = pres[id]; });
    return out;
  };
  // 1) quem estava internado em cada dia
  const dias = [], pres = {}, fonte = {};
  for (let d = de; d <= fim; d = addDias(d, 1)) {
    dias.push(d);
    const doDia = rondaDia[d] || [];
    const obs = {}; doDia.forEach(r => { obs[r.internacaoId] = r; });
    const pd = pdiaDia[d];
    let p = null;
    if (pd && pd.pacientes) { p = { ...pd.pacientes }; fonte[d] = 'oficial'; }
    else if (pd) { p = {}; Object.entries(ocupDia[d] || {}).forEach(([id, st]) => { p[id] = st; }); fonte[d] = 'oficial_contagem'; }
    else if (Object.keys(ocupDia[d] || {}).length || doDia.length) { p = { ...(ocupDia[d] || {}) }; fonte[d] = 'estimado'; }
    if (p) {
      doDia.forEach(r => { if (fonte[d] === 'estimado' || p[r.internacaoId]) p[r.internacaoId] = r.setor; });   // setor do dia = o da ronda
      p = dedupNome(p, obs);
    }
    pres[d] = p;
  }
  // 2) dias sem nenhum registro (ex.: fim de semana sem ninguém abrir o app), entre dois
  //    dias com registro, até 4 dias: conta quem estava internado ANTES e DEPOIS do buraco
  for (let i = 0; i < dias.length; i++) {
    if (pres[dias[i]]) continue;
    let a = i - 1; while (a >= 0 && !pres[dias[a]]) a--;
    let b = i + 1; while (b < dias.length && !pres[dias[b]]) b++;
    if (a < 0 || b >= dias.length || b - a - 1 > 4) continue;
    // quem estava antes E depois conta todos os dias; quem só estava antes (saiu no
    // buraco) conta na 1ª metade; quem só estava depois (chegou no buraco), na 2ª metade
    const antesP = pres[dias[a]], depoisP = pres[dias[b]], g = b - a - 1;
    for (let k = a + 1; k < b; k++) {
      const j = k - a, p = {};
      Object.keys(antesP).forEach(id => { if (depoisP[id] || j <= Math.floor(g / 2)) p[id] = antesP[id]; });
      if (j > Math.floor(g / 2)) Object.keys(depoisP).forEach(id => { if (!antesP[id]) p[id] = depoisP[id]; });
      pres[dias[k]] = p; fonte[dias[k]] = 'interpolado';
    }
  }
  // 3) contagem
  // PACIENTES-DIA = pacientes que RECEBERAM VISITA (ronda) no dia. Dia sem visita não entra:
  // numerador (dispositivos) e denominador vêm dos mesmos pacientes avaliados.
  // "Internados" (censo 17h ou estimativa acima) serve só para a COBERTURA das visitas.
  let pacInternados = 0, pacDia = 0, nRondas = 0, diasSemReg = 0, diasOficial = 0, diasEstimados = 0, diasInterpolados = 0, herdados = 0, semInfo = 0;
  const regs = [], porDia = [];
  dias.forEach(d => {
    const doDia = rondaDia[d] || [];
    const obs = {}; doDia.forEach(r => { obs[r.internacaoId] = r; });
    const p = pres[d], pd = pdiaDia[d];
    const dia = { data: d, fonte: fonte[d] || 'sem registro', internados: 0, pacDia: 0, rondas: 0, herdados: 0, semInfo: 0 };
    if (!p) diasSemReg++;
    else {
      const ids = Object.keys(p).filter(id => noSetor(p[id]));
      if (fonte[d] === 'oficial_contagem') dia.internados = setorId === 'todos' ? (pd.total || 0) : ((pd.porSetor || {})[setorId] || 0);
      else dia.internados = ids.length;
      if (fonte[d].indexOf('oficial') === 0) diasOficial++; else if (fonte[d] === 'interpolado') diasInterpolados++; else diasEstimados++;
      ids.forEach(id => { if (!obs[id]) dia.semInfo++; });            // internados sem visita no dia
    }
    // visitados: toda ronda real do dia no setor (uma por paciente, mesmo nome conta uma vez)
    const vistos = {};
    doDia.forEach(r => { if (!noSetor(r.setor)) return; const k = nomeDe[r.internacaoId] || r.internacaoId; if (!vistos[k]) { vistos[k] = 1; regs.push(r); dia.rondas++; } });
    dia.pacDia = dia.rondas;
    pacInternados += dia.internados; pacDia += dia.pacDia; nRondas += dia.rondas; semInfo += dia.semInfo;
    porDia.push(dia);
    doDia.forEach(r => { ultima[r.internacaoId] = r; });
  });
  const nDias = dias.length;
  const rs = rondas.filter(r => noSetor(r.setor));
  const dev = {}; DISP_CCIH.forEach(x => { dev[x.k] = { dia: 0, dias: [] }; });
  const isol = {};
  regs.forEach(r => {
    const d = r.disp || {};
    DISP_CCIH.forEach(x => { if (x.tem(d)) { dev[x.k].dia++; const n = diasDesde(x.data(d), r.data); if (n) dev[x.k].dias.push(n); } });
    if (r.isolamento && r.isolamento !== 'Não') isol[r.isolamento] = (isol[r.isolamento] || 0) + 1;
  });
  // Check-list de inserção: conta por DISPOSITIVO (internação + data de instalação), não por dia
  const ep = { SVD: {}, CVC: {} };
  rs.slice().sort((a, b) => a.data.localeCompare(b.data)).forEach(r => {
    const d = r.disp || {};
    if (d.elim === 'SVD' && d.svdCk) ep.SVD[r.internacaoId + '|' + (d.svdData || '')] = d.svdCk;
    if (d.cvc && d.cvcCk) ep.CVC[r.internacaoId + '|' + (d.cvcData || '')] = d.cvcCk;
  });
  const ck = {};
  // "Inserido fora do hospital" não entra na adesão ao check-list
  Object.keys(ep).forEach(k => { const v = Object.values(ep[k]).filter(x => x !== 'Fora'); ck[k] = { s: v.filter(x => x === 'Sim').length, n: v.length }; });
  return { pacDia, pacInternados, nRondas, diasSemReg, nDias, diasOficial, diasEstimados, diasInterpolados, herdados, semInfo, dev, isol, ck, rs, porDia, naoRealizadas };
}

function fmtTaxa(x, n) { return n ? (100 * x / n).toFixed(1).replace('.', ',') + '%' : '–'; }

// Nome de cada internação (admissões, buscas ativas e leitos atuais) – para achar duplicados
async function _nomesInternacoes(de, ate) {
  const [movs, vis] = await Promise.all([Store.range('nsp_movimentos', 'data', addDias(de, -90), ate), Store.range('nsp_visitas', 'data', addDias(de, -30), ate)]);
  const n = {};
  movs.concat(vis).forEach(x => { if (x.internacaoId && x.pac) n[x.internacaoId] = x.pac; });
  Object.values(LEITOS || {}).forEach(l => { if (l && l.internacaoId && l.pac) n[l.internacaoId] = l.pac; });
  return n;
}

async function renderIndCCIH(de, ate, setor, cont) {
  const [rondas, ocups, pdias, antes, nomes] = await Promise.all([Store.range('ccih_rondas', 'data', de, ate), Store.range('nsp_ocupacao', 'data', de, ate),
                                                    Store.range('nsp_pacdia', 'data', de, ate), Store.range('ccih_rondas', 'data', addDias(de, -60), addDias(de, -1)),
                                                    _nomesInternacoes(de, ate)]);
  const R = _calcCCIH(rondas, ocups, pdias, de, ate, setor, antes, nomes);
  R.rs.sort((a, b) => (a.data + a.bedId).localeCompare(b.data + b.bedId));
  IND = { tipo: 'ccih', docs: R.rs, de, ate, setor };
  if (!R.rs.length && !R.pacDia) { cont.innerHTML = `<div class="ind-vazio">Nenhuma ronda CCIH registrada entre ${fmtD(de)} e ${fmtD(ate)}.</div>`; return; }

  const cob = R.pacInternados ? R.nRondas / R.pacInternados : 0;
  const avisoCob = R.pacInternados && cob < 0.95
    ? `<div class="aviso-ind">⚠ As visitas cobriram <b>${pct(R.nRondas, R.pacInternados)}</b> dos pacientes internados (${R.nRondas} de ${R.pacInternados} pacientes-dia). Os indicadores abaixo consideram <b>só os pacientes visitados</b>.</div>` : '';
  const avisoReg = R.diasSemReg ? `<div class="aviso-ind">⚠ ${R.diasSemReg} de ${R.nDias} dia(s) do período sem registro de internados (sem censo das 17h, ninguém abriu o painel nem fez visita): a cobertura desses dias não pôde ser calculada.</div>` : '';
  const fontePD = `<p class="hint"><b>Pacientes-dia = pacientes que receberam visita no dia</b> (dia sem visita não entra). Internados, para a cobertura: <b>censo oficial do NIR às 17h</b> em ${R.diasOficial} dia(s)${R.diasEstimados ? `; <b>estimado pelo app</b> em ${R.diasEstimados} dia(s) sem censo das 17h (pacientes no painel + rondas, cada um contado uma vez)` : ''}${R.diasInterpolados ? `; <b>preenchido</b> em ${R.diasInterpolados} dia(s) sem nenhum registro (ex.: fim de semana), com os pacientes internados antes e depois` : ''}.${R.naoRealizadas ? ` 🚫 ${R.naoRealizadas} visita(s) não realizada(s) no período (não entram nos pacientes-dia).` : ''}</p>`;
  const nt = _blocoNotifs(R.rs);
  const ckS = R.ck.SVD.s + R.ck.CVC.s, ckN = R.ck.SVD.n + R.ck.CVC.n;

  const linhasDisp = DISP_CCIH.map(x => {
    const v = R.dev[x.k], ck = R.ck[x.k];
    return `<tr><td><b>${esc(x.nome)}</b></td><td>${v.dia}</td><td>${R.pacDia}</td>
      <td><b>${fmtTaxa(v.dia, R.pacDia)}</b>${R.pacDia ? barra(v.dia / R.pacDia) : ''}</td><td>${media(v.dias)}</td>
      <td${ck ? ` class="${corPct(ck.s, ck.n)}"` : ''}>${ck ? (ck.n ? `${pct(ck.s, ck.n)} (${ck.s}/${ck.n})` : '–') : ''}</td></tr>`;
  }).join('');

  const porSetor = setor === 'todos' ? CFG.SETORES.map(s => ({ s, c: _calcCCIH(rondas, ocups, pdias, de, ate, s.id, antes, nomes) })).filter(x => x.c.pacDia || x.c.rs.length) : [];
  const isolTot = Object.values(R.isol).reduce((a, b) => a + b, 0);

  cont.innerHTML = `
    <p class="hint">Ronda CCIH (diária) · ${fmtD(de)} a ${fmtD(ate)}${setor !== 'todos' ? ' · ' + esc(SETOR[setor].nome) : ''}. Taxa de utilização = dispositivo-dia ÷ pacientes-dia × 100.</p>
    ${avisoCob}${avisoReg}${fontePD}
    <div class="ind-grid">
      ${cardInd('Pacientes-dia (visitados)', R.pacDia, `${R.nDias} dia(s) no período`)}
      ${cardInd('Cobertura das visitas', pct(R.nRondas, R.pacInternados), `${R.nRondas} de ${R.pacInternados} pacientes-dia internados`, corPct(R.nRondas, R.pacInternados))}
      ${cardInd('Utilização de SVD', fmtTaxa(R.dev.SVD.dia, R.pacDia), `${R.dev.SVD.dia} SVD-dia`)}
      ${cardInd('Utilização de CVC', fmtTaxa(R.dev.CVC.dia, R.pacDia), `${R.dev.CVC.dia} CVC-dia`)}
      ${cardInd('Utilização de VM', fmtTaxa(R.dev.TOT.dia, R.pacDia), `${R.dev.TOT.dia} VM-dia (TOT)`)}
      ${cardInd('Check-list de inserção', pct(ckS, ckN), ckN ? `${ckS} de ${ckN} SVD/CVC (por dispositivo)` : 'nenhum SVD/CVC avaliado', corPct(ckS, ckN))}
    </div>
    <div class="ind-grupo"><div class="ind-grupo-t">🧫 Dispositivos – taxa de utilização</div>
      <div class="tab-wrap"><table class="tab-simples"><thead><tr><th>Dispositivo</th><th>Dispositivo-dia</th><th>Pacientes-dia</th><th>Taxa de utilização</th><th>Média de dias do dispositivo</th><th>Com check-list de inserção</th></tr></thead><tbody>${linhasDisp}</tbody></table></div>
      <p class="hint">Check-list de inserção contado uma vez por dispositivo (paciente + data de instalação), não por dia.</p></div>
    <div class="ind-grupo"><div class="ind-grupo-t">🦠 Precauções / isolamento</div>
      <div class="tab-wrap"><table class="tab-simples"><thead><tr><th>Tipo</th><th>Pacientes-dia em isolamento</th><th>% dos pacientes-dia</th></tr></thead><tbody>
      ${Object.keys(R.isol).length ? Object.entries(R.isol).map(([t, q]) => `<tr><td>${esc(t)}</td><td>${q}</td><td>${fmtTaxa(q, R.pacDia)}</td></tr>`).join('') + `<tr><td><b>Total</b></td><td><b>${isolTot}</b></td><td><b>${fmtTaxa(isolTot, R.pacDia)}</b></td></tr>` : '<tr><td colspan="3">Nenhum paciente em isolamento nas rondas do período.</td></tr>'}
      </tbody></table></div></div>
    ${cardIndNotif(nt)}
    ${nt.html}
    ${porSetor.length ? `<div class="ind-grupo"><div class="ind-grupo-t">🏥 Por setor</div>
      <div class="tab-wrap"><table class="tab-simples"><thead><tr><th>Setor</th><th>Pacientes-dia</th><th>Cobertura da ronda</th><th>SVD</th><th>CVC</th><th>VM</th></tr></thead><tbody>
      ${porSetor.map(x => `<tr><td>${esc(x.s.nome)}</td><td>${x.c.pacDia}</td><td class="${corPct(x.c.nRondas, x.c.pacInternados)}">${pct(x.c.nRondas, x.c.pacInternados)}</td>
        <td>${fmtTaxa(x.c.dev.SVD.dia, x.c.pacDia)}</td><td>${fmtTaxa(x.c.dev.CVC.dia, x.c.pacDia)}</td><td>${fmtTaxa(x.c.dev.TOT.dia, x.c.pacDia)}</td></tr>`).join('')}
      </tbody></table></div><p class="hint">Valores das colunas SVD, CVC e VM = taxa de utilização no setor.</p></div>` : ''}`;
}
function cardIndNotif(nt) {
  return nt.total ? `<p class="hint" style="margin-top:8px;">Notificações registradas nas rondas: <b>${nt.total}</b> · ${nt.enviadas} já na planilha do NSP (${pct(nt.enviadas, nt.total)}).</p>` : '';
}

function _baixarCSV(linhas, nome, cabecalho) {
  const cols = cabecalho || Object.keys(linhas[0] || {});
  const cel = v => { const s = String(nv(v)); return /[;"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const corpo = linhas.map(l => Array.isArray(l) ? l.map(cel).join(';') : cols.map(c => cel(l[c])).join(';'));
  const csv = '﻿' + [cols.join(';'), ...corpo].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// Relatório em PDF: monta uma página limpa com os indicadores já calculados na
// tela e abre a impressão do navegador ("Salvar como PDF"). Sem bibliotecas.
function gerarPDFIndicadores() {
  const cont = document.getElementById('ind-conteudo');
  if (!IND || !cont || cont.querySelector('.ind-vazio')) { toast('Atualize os indicadores com um período que tenha registros.', true); return; }
  const ccih = IND.tipo === 'ccih';
  const setorNome = IND.setor === 'todos' ? 'Todos os setores' : (SETOR[IND.setor] ? SETOR[IND.setor].nome : IND.setor);
  const agora = new Date();
  const gerado = fmtD(hojeISO()) + ' ' + pad2(agora.getHours()) + ':' + pad2(agora.getMinutes());
  let rel = document.getElementById('relatorio-print');
  if (!rel) { rel = document.createElement('div'); rel.id = 'relatorio-print'; document.body.appendChild(rel); }
  rel.innerHTML = `
    <div class="rp-cab">
      <img src="logo.png" alt="">
      <div class="rp-tit">
        <div class="rp-sup">Núcleo de Segurança do Paciente · CCIH</div>
        <h1>Relatório de indicadores – ${ccih ? 'Ronda CCIH' : 'Busca ativa NSP'}</h1>
        <div class="rp-meta"><b>Período:</b> ${fmtD(IND.de)} a ${fmtD(IND.ate)} &nbsp;·&nbsp; <b>Setor:</b> ${esc(setorNome)}</div>
      </div>
    </div>
    <div class="rp-corpo">${cont.innerHTML}</div>
    <div class="rp-rodape">Gerado em ${gerado} por ${esc(perfil && perfil.nome ? perfil.nome : usuarioEmail || '')} · App Busca Ativa NSP/CCIH · Hospital dos Pescadores</div>`;
  const tituloAntes = document.title;
  document.title = `Indicadores_${ccih ? 'CCIH' : 'NSP'}_${IND.de}_a_${IND.ate}${IND.setor === 'todos' ? '' : '_' + IND.setor}`;
  const limpar = () => { document.body.classList.remove('imprimindo'); document.title = tituloAntes; window.removeEventListener('afterprint', limpar); };
  window.addEventListener('afterprint', limpar);
  document.body.classList.add('imprimindo');
  const img = rel.querySelector('img');
  const imprimir = () => { try { window.print(); } catch (e) { toast('Este aparelho não abriu a impressão. Tente pelo navegador do computador.', true); } setTimeout(limpar, 60000); };
  if (img && !img.complete) { img.onload = img.onerror = imprimir; } else imprimir();
}

function exportarCSV() {
  if (!IND || !IND.docs.length) { toast('Atualize os indicadores com um período que tenha registros.', true); return; }
  const ccih = IND.tipo === 'ccih';
  const linhas = IND.docs.map(ccih ? linhaRonda : linhaPlanilha);
  // Une as colunas de todas as linhas (itens podem variar)
  const cols = []; linhas.forEach(l => Object.keys(l).forEach(k => { if (!cols.includes(k)) cols.push(k); }));
  _baixarCSV(linhas, `${ccih ? 'ronda_ccih' : 'busca_ativa_nsp'}_${IND.de}_a_${IND.ate}.csv`, cols);
}

// ════════════════════════════════════════════════════════════════════════════
// EXPORTAR NOTIFICAÇÕES (admin) – para lançar à mão na planilha do NSP
// enquanto o Apps Script não está rodando. Sai no formato e na ordem das
// colunas da planilha de respostas do formulário.
// ════════════════════════════════════════════════════════════════════════════
const NOTIF_CABECALHO = ['Carimbo de data/hora', 'Notificação relacionada a:', 'Em caso de resposta na opção "outros", descreva:',
  'Setor ou categoria envolvidos na falha:', 'Data em que ocorreu:', 'Horário:', 'Descreva o inciente/ evento notificado:',
  'Houve dano ao paciente?', 'Se houve dano ao paciente, descreva:', 'Outras observações:', 'Evento com paciente?',
  'Informe o leito do paciente', 'Leito', 'Coluna 10', 'Status'];
let NOTIF_EXP = [];

function fmtCarimbo(iso) {
  const d = new Date(iso || Date.now());
  if (isNaN(d)) return '';
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function abrirExportNotif() {
  if (!_isAdmin()) { toast('Acesso restrito ao administrador.', true); return; }
  if (!gf('xn-de')) { sf('xn-de', addDias(hojeISO(), -29)); sf('xn-ate', hojeISO()); }
  document.getElementById('xn-resultado').innerHTML = '';
  abrirModal('modal-notif-exp');
  buscarNotifsExport();
}

async function buscarNotifsExport() {
  const de = gf('xn-de'), ate = gf('xn-ate'), soPend = document.getElementById('xn-pend').checked;
  if (!de || !ate || de > ate) { toast('Período inválido.', true); return; }
  showLoading('Buscando notificações...');
  try {
    const [vis, ron] = await Promise.all([Store.range('nsp_visitas', 'data', de, ate), Store.range('ccih_rondas', 'data', de, ate)]);
    NOTIF_EXP = [];
    vis.concat(ron).forEach(doc => ((doc.notif && doc.notif.itens) || []).forEach(n => {
      if (soPend && n.enviada) return;
      NOTIF_EXP.push({ doc, n, L: linhaNotif(n, doc) });
    }));
    NOTIF_EXP.sort((a, b) => (a.n.data + a.n.hora).localeCompare(b.n.data + b.n.hora));
    renderNotifsExport();
  } catch (e) { toast('Erro: ' + msgErro(e), true); }
  finally { hideLoading(); }
}

// Valores na ordem exata das colunas da planilha
function _valoresPlanilhaNSP(x) {
  const L = x.L;
  return [fmtCarimbo(L.criadaEm), L.categoria, L.outros, L.setor, fmtD(L.data), L.hora ? L.hora.slice(0, 5) + ':00' : '',
          L.descricao, L.dano, L.danoDesc, L.obs, L.comPaciente, L.leito, '', '', ''];
}

function renderNotifsExport() {
  const el = document.getElementById('xn-resultado');
  if (!NOTIF_EXP.length) { el.innerHTML = '<div class="ind-vazio">Nenhuma notificação encontrada com esses filtros.</div>'; return; }
  const pend = NOTIF_EXP.filter(x => !x.n.enviada).length;
  el.innerHTML = `
    <p><b>${NOTIF_EXP.length}</b> notificação(ões)${pend ? ` · <b>${pend}</b> ainda não lançada(s) na planilha` : ''}.</p>
    <div class="tab-wrap" style="max-height:38vh;overflow:auto;"><table class="tab-simples"><thead><tr><th>Data</th><th>Relacionada a</th><th>Leito</th><th>Origem</th><th>Situação</th></tr></thead><tbody>
      ${NOTIF_EXP.map(x => `<tr><td>${fmtD(x.n.data)} ${esc(x.n.hora || '')}</td><td>${esc(x.n.categoria)}</td><td>${esc(x.n.leito)}</td>
        <td>${x.doc.tipo === 'ccih' ? 'Ronda CCIH' : 'Busca NSP'}</td><td>${x.n.enviada ? (x.n.enviadaManual ? '✓ lançada' : '✓ enviada') : '⏳ pendente'}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="xn-passos">
      <b>Como lançar na planilha:</b> abra a planilha de respostas do NSP, clique na <b>coluna A da primeira linha vazia</b> e cole (Ctrl+V). Cada notificação ocupa uma linha, já na ordem das colunas.
    </div>
    <div class="btn-row">
      <button class="btn btn-pri" onclick="copiarNotifsExport()">📋 Copiar linhas para colar</button>
      <button class="btn btn-sec" onclick="baixarNotifsExport()">⬇ Baixar CSV</button>
      ${pend ? `<button class="btn btn-ok" onclick="marcarNotifsLancadas()">✓ Marcar ${pend} como lançada(s)</button>` : ''}
    </div>
    <p class="hint">Depois de colar na planilha, toque em <b>Marcar como lançadas</b>. Assim elas não são enviadas de novo quando o Apps Script começar a funcionar.</p>`;
}

async function copiarNotifsExport() {
  const tsv = NOTIF_EXP.map(x => _valoresPlanilhaNSP(x).map(v => String(nv(v)).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
  let ok = false;
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(tsv); ok = true; } } catch (e) {}
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = tsv; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }
  toast(ok ? `✓ ${NOTIF_EXP.length} linha(s) copiada(s). Cole na coluna A da primeira linha vazia da planilha.` : 'Não foi possível copiar neste aparelho. Use "Baixar CSV".', !ok);
}

function baixarNotifsExport() {
  _baixarCSV(NOTIF_EXP.map(_valoresPlanilhaNSP), `notificacoes_nsp_${gf('xn-de')}_a_${gf('xn-ate')}.csv`, NOTIF_CABECALHO);
}

async function marcarNotifsLancadas() {
  const pend = NOTIF_EXP.filter(x => !x.n.enviada);
  if (!pend.length) return;
  if (!confirm(`Confirma que as ${pend.length} notificação(ões) já foram coladas na planilha do NSP?\n\nElas ficam marcadas como lançadas e não serão enviadas de novo pelo Apps Script.`)) return;
  showLoading('Marcando como lançadas...');
  const em = agoraISO();
  const docs = new Map();
  pend.forEach(x => { x.n.enviada = true; x.n.enviadaManual = true; x.n.enviadaEm = em; x.n.lancadaPor = usuarioEmail; docs.set(colecaoDe(x.doc) + '|' + x.doc.id, x.doc); });
  let erros = 0;
  for (const doc of docs.values()) {
    try {
      await Store.set(colecaoDe(doc), doc.id, doc);
      const lista = doc.tipo === 'ccih' ? RONDAS : VISITAS;
      const i = lista.findIndex(v => v.id === doc.id); if (i >= 0) lista[i] = doc;
    } catch (e) { erros++; console.warn(e); }
  }
  hideLoading();
  toast(erros ? `Algumas não foram marcadas (${erros} erro[s]). Tente de novo.` : `✓ ${pend.length} notificação(ões) marcada(s) como lançada(s)`, !!erros);
  renderNotifsExport();
  renderPainel();
}

// ════════════════════════════════════════════════════════════════════════════
// USUÁRIOS (admin)
// ════════════════════════════════════════════════════════════════════════════
async function abrirUsuarios() {
  sf('u-senha', senhaAleatoria()); const sc = document.getElementById('u-senha-criada'); if (sc) sc.innerHTML = '';
  if (!_isAdmin() || modoLocal) { toast('Acesso restrito ao administrador.', true); return; }
  mostrarTela('t-usuarios');
  await renderUsuarios();
}

async function renderUsuarios() {
  const wrap = document.getElementById('usuarios-lista');
  wrap.innerHTML = '<p class="hint">Carregando...</p>';
  let todos = {};
  try { todos = await Store.list('usuarios_nsp'); } catch (e) { wrap.innerHTML = `<p class="login-err">Erro: ${esc(msgErro(e))}</p>`; return; }
  const lista = Object.entries(todos).map(([email, u]) => ({ email, ...u })).sort((a, b) => (a.nome || '').localeCompare(b.nome || ''));
  if (!lista.length) { wrap.innerHTML = '<p class="hint">Nenhum usuário cadastrado.</p>'; return; }
  wrap.innerHTML = lista.map(u => {
    const fixo = _adminFixo(u.email), eu = u.email === usuarioEmail, ativo = u.ativo !== false, adm = fixo || u.role === 'admin';
    return `<div class="usr-linha${ativo ? '' : ' inativo'}">
      <div class="usr-info"><div class="usr-nome">${esc(u.nome || '(sem nome)')} ${adm ? '<span class="tag-admin">ADMIN</span>' : ''}${ativo ? '' : '<span class="tag-inativo">INATIVO</span>'}</div>
      <div class="usr-mail">${esc(u.email)}${u.funcao ? ' · ' + esc(u.funcao) : ''}</div></div>
      <div class="usr-acoes">
        <button class="btn btn-sm btn-sec" data-u="${esc(u.email)}" data-acao="ativo" ${fixo || eu ? 'disabled' : ''}>${ativo ? 'Desativar' : 'Reativar'}</button>
        <button class="btn btn-sm btn-sec" data-u="${esc(u.email)}" data-acao="admin" ${fixo || eu ? 'disabled' : ''}>${u.role === 'admin' ? 'Tirar admin' : 'Tornar admin'}</button>
        <button class="btn btn-sm btn-rem-u" data-u="${esc(u.email)}" data-acao="remover" ${fixo || eu ? 'disabled' : ''} title="Remove o acesso a este app">🗑</button>
      </div></div>`;
  }).join('');
}

async function aoClicarUsuario(ev) {
  const btn = ev.target.closest('button[data-u]');
  if (!btn || btn.disabled) return;
  const email = btn.dataset.u, acao = btn.dataset.acao;
  try {
    const u = (await Store.get('usuarios_nsp', email)) || {};
    if (acao === 'ativo') await Store.merge('usuarios_nsp', email, { ativo: u.ativo === false });
    else if (acao === 'admin') await Store.merge('usuarios_nsp', email, { role: u.role === 'admin' ? 'membro' : 'admin' });
    else if (acao === 'remover') {
      if (!confirm(`Remover o acesso de ${email} à busca ativa?\n\nA conta de login continua no Firebase (dá para reativar cadastrando de novo; para apagar de vez, use o console do Firebase → Authentication).`)) return;
      await Store.del('usuarios_nsp', email);
    }
    toast('✓ Usuário atualizado');
    renderUsuarios();
  } catch (e) { toast('Erro: ' + msgErro(e), true); }
}

// Senha provisória aleatória (nada fixo no código, que é público)
function senhaAleatoria() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const n = new Uint32Array(10); crypto.getRandomValues(n);
  return Array.from(n, x => letras[x % letras.length]).join('');
}

async function adicionarUsuario() {
  if (!navigator.onLine) { document.getElementById('u-err').textContent = 'Cadastrar usuário precisa de internet.'; return; }
  const nome = gf('u-nome').trim().toUpperCase(), email = gf('u-email').trim().toLowerCase();
  const funcao = gf('u-funcao'), role = gf('u-role'), senha = gf('u-senha').trim();
  const errEl = document.getElementById('u-err'), btn = document.getElementById('btn-add-user');
  errEl.textContent = '';
  if (!nome || !email) { errEl.textContent = 'Preencha nome e e-mail.'; return; }
  if (!/^\S+@\S+\.\S+$/.test(email)) { errEl.textContent = 'E-mail inválido.'; return; }
  if (senha.length < 8) { errEl.textContent = 'A senha provisória precisa de ao menos 8 caracteres (use ↻ para gerar uma).'; return; }
  btn.disabled = true; btn.textContent = 'Criando...';
  try {
    // Cria a conta numa instância secundária do Firebase, para não deslogar o admin.
    let jaExistia = false;
    const sec = firebase.apps.find(a => a.name === 'cadastro') || firebase.initializeApp(CFG.FIREBASE, 'cadastro');
    try {
      await sec.auth().createUserWithEmailAndPassword(email, senha);
      await sec.auth().signOut();
    } catch (e) {
      if (e.code === 'auth/email-already-in-use') jaExistia = true; else throw e; // reativação de quem já foi cadastrado
    }
    await Store.set('usuarios_nsp', email, { nome, funcao, role, ativo: true, senhaTrocada: jaExistia, criadoEm: agoraISO(), criadoPor: usuarioEmail });
    toast(jaExistia ? '✓ Acesso reativado (o login já existia: a pessoa usa a senha que já tinha)' : '✓ Usuário criado. No 1º acesso a pessoa define a senha.');
    ['u-nome', 'u-email'].forEach(id => sf(id, ''));
    document.getElementById('u-senha-criada').innerHTML = jaExistia ? '' :
      `Senha provisória de <b>${esc(nome)}</b>: <b style="font-family:monospace;font-size:1.05em">${esc(senha)}</b> – anote e entregue só a essa pessoa. Ela troca no 1º acesso.`;
    sf('u-senha', senhaAleatoria());
    renderUsuarios();
  } catch (e) {
    errEl.textContent = e.code === 'auth/weak-password' ? 'Senha provisória fraca.' : msgErro(e);
  } finally { btn.disabled = false; btn.textContent = '+ Criar acesso'; }
}

function abrirFormularioNSP() {
  if (confirm('Abrir o formulário de notificação do NÚCLEO DE SEGURANÇA DO PACIENTE (fora deste sistema)?')) window.open(CFG.NSP_FORM_URL, '_blank', 'noopener');
}

// ════════════════════════════════════════════════════════════════════════════
// INICIALIZAÇÃO
// ════════════════════════════════════════════════════════════════════════════
function ligarEventos() {
  document.getElementById('painel-grid').addEventListener('click', aoClicarGrade);
  document.getElementById('painel-grid').addEventListener('keydown', ev => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('leito-card')) { ev.preventDefault(); ev.target.click(); }
  });
  document.getElementById('modo-toggle').addEventListener('click', ev => {
    const b = ev.target.closest('[data-modo]'); if (b) mudarModo(b.dataset.modo);
  });
  document.getElementById('ind-tabs').addEventListener('click', ev => {
    const b = ev.target.closest('[data-t]'); if (b) mudarIndTipo(b.dataset.t);
  });
  document.getElementById('setor-tabs').addEventListener('click', ev => {
    const b = ev.target.closest('[data-setor]'); if (!b) return;
    setorAtivo = b.dataset.setor; renderPainel();
  });
  document.getElementById('v-nsp-itens').addEventListener('click', aoClicarResposta);
  ['change', 'click', 'input'].forEach(t => document.getElementById('t-visita').addEventListener(t, ev => {
    const f = ev.target.closest && ev.target.closest('.falta'); if (f) f.classList.remove('falta');
  }));
  document.getElementById('v-nsp-itens').addEventListener('input', ev => {
    const el = ev.target.closest('[data-det]'); if (!el) return;
    VIS.nspDet[el.dataset.det] = el.value; visitaSuja = true; esconderSemAlt();
  });
  const vn = document.getElementById('v-notifs');
  vn.addEventListener('input', aoEditarNotif);
  vn.addEventListener('change', aoEditarNotif);
  vn.addEventListener('click', ev => {
    const b = ev.target.closest('[data-rm]'); if (!b) return;
    if (confirm('Remover esta notificação?')) { NOTIFS.splice(+b.dataset.rm, 1); visitaSuja = true; renderNotifs(); }
  });
  document.getElementById('v-nsp-itens').addEventListener('click', ev => {
    const b = ev.target.closest('[data-notificar]'); if (!b) return;
    const it = CFG.NSP_ITENS.find(x => x.id === b.dataset.notificar);
    addNotif(it.notif || '', `Não conformidade identificada na busca ativa: ${it.texto}.`);
  });
  document.getElementById('t-visita').addEventListener('input', () => { visitaSuja = true; });
  document.getElementById('usuarios-lista').addEventListener('click', aoClicarUsuario);

  // Maiúsculas ao sair do campo (preserva o autocompletar do teclado no celular)
  document.addEventListener('focusout', ev => {
    const el = ev.target;
    if (el && el.classList && el.classList.contains('uc-live') && el.value) el.value = el.value.toUpperCase();
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') document.querySelectorAll('.overlay.show').forEach(o => o.classList.remove('show'));
  });
  window.addEventListener('online', aoFicarOnline);
  window.addEventListener('offline', atualizarStatusConexao);
  setInterval(() => { if (navigator.onLine) { descarregarOutbox(); reenviarNotifsPendentes(); } }, 120000);
  window.addEventListener('beforeunload', ev => { if (visitaSuja) { ev.preventDefault(); ev.returnValue = ''; } });
}

window.addEventListener('load', () => {
  construirIndices();
  document.getElementById('dl-procedencias').innerHTML = CFG.PROCEDENCIAS.map(p => `<option value="${esc(p)}">`).join('');
  document.querySelectorAll('.logo-slot').forEach(el => {
    el.innerHTML = '<img src="logo.png" alt="HOSPESC – Hospital dos Pescadores" class="logo-img" onerror="this.remove()">';
  });
  sf('p-data', dataRef);
  document.getElementById('p-data').max = hojeISO();
  ligarEventos();

  // Service worker: guarda as telas no aparelho para abrir sem internet
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service worker:', e));
  }

  if (new URLSearchParams(location.search).get('local') === '1') { usarModoLocal(); return; }
  if (!firebaseConfigurado()) {
    document.getElementById('cfg-titulo').textContent = '⚙️ Firebase ainda não configurado';
    document.getElementById('cfg-texto').innerHTML = 'Crie o projeto Firebase deste sistema e cole as chaves em <code>config.js</code> (passo a passo no README).';
    mostrarTela('t-config'); return;
  }
  if (!initFirebase()) { mostrarTela('t-config'); return; }
  mostrarTela('t-login');
  if (!navigator.onLine) document.getElementById('login-err').textContent = 'Sem internet. Se você já entrou neste aparelho antes, aguarde: o app abre com os dados guardados.';
  auth.onAuthStateChanged(user => { aoMudarAuth(user).catch(e => { console.error(e); hideLoading(); toast('Erro no login: ' + msgErro(e), true); }); });
});
