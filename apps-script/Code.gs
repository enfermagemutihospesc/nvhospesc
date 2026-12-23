/**
 * BUSCA ATIVA NSP / CCIH – Hospital dos Pescadores
 * Backend Google Apps Script (Planilhas no Drive)
 *
 * O que faz:
 *  - nsp_visita    → grava/atualiza cada busca ativa NSP na aba BUSCA_ATIVA (uma linha por paciente/semana)
 *  - nsp_ronda     → grava/atualiza cada ronda CCIH na aba RONDA_CCIH (uma linha por paciente/dia)
 *  - nsp_movimento → registra admissões, saídas, transferências e bloqueios na aba MOVIMENTOS
 *  - nsp_censo     → lê a aba CENSO da planilha do NIR e devolve ao app (importação direta)
 *  - nsp_hm        → grava cada oportunidade da observação de higiene das mãos (HigieneMaos.gs)
 *  - nsp_notificacao → grava cada notificação como UMA LINHA na planilha de respostas do
 *                      formulário "Notificação - Núcleo de Segurança do Paciente"
 *
 * AUTOMÁTICO (gatilhos de horário, sem ninguém abrir o app):
  *  - 08h censoAutomatico()        → lê o censo do NIR e atualiza o painel: admissões,
 *                                   SAÍDAS, transferências, nomes corrigidos, bloqueios
 *  - 17h pacientesDiaAutomatico() → conta os pacientes do censo do NIR (pacientes-dia
 *                                   oficial, por setor) e grava no app e na aba PACIENTES_DIA
 *  A regra é a mesma do app: o script baixa config.js e censo-core.js do GitHub Pages
 *  (APP_URL). Para gravar no Firestore ele entra com uma conta "robô" do app.
 *
 * IMPORTANTE: a conta que publicar este script precisa ter acesso de EDIÇÃO à
 * planilha de notificações (e às demais planilhas configuradas).
 *
 * Segurança: toda chamada traz o ID Token do Firebase do usuário logado, conferido
 * aqui no Google antes de qualquer leitura ou gravação.
 *
 * Como publicar:
 *  1. script.google.com → Novo projeto → cole este arquivo.
 *  2. Preencha CFG abaixo (IDs das planilhas: o trecho entre /d/ e /edit na URL).
 *  3. Implantar → Nova implantação → Tipo "App da Web"
 *     Executar como: Eu · Quem pode acessar: Qualquer pessoa.
 *  4. Copie a URL /exec e cole em APPS_SCRIPT_URL no config.js do app.
 *  Em Configurações do projeto (⚙️), deixe o fuso horário em America/Fortaleza.
 *
 * Como ligar o automático (08h e 17h):
 *  a) No app, tela Usuários: crie o usuário robô (ex.: censo.automatico@hospesc.com.br,
 *     perfil Membro, função NSP) e anote a senha provisória.
 *  b) Aqui: ⚙️ Configurações do projeto → Propriedades do script → adicione
 *     ROBO_EMAIL e ROBO_SENHA com esses dados.
 *  c) Preencha APP_URL e CENSO_PLANILHA_ID abaixo.
 *  d) Rode testarCensoSemGravar() (menu ▶ Executar) e confira o registro de execução.
 *  e) Rode instalarGatilhos() UMA vez. Pronto.
 */

const CFG = {
  FIREBASE_API_KEY: '',      // chave PRÓPRIA do Apps Script (restrita a Identity Toolkit + Token Service, sem restrição de site). Antes era a do config.js
  PLANILHA_DESTINO_ID: '',   // planilha onde ficam as buscas ativas (PREENCHER)
  CENSO_PLANILHA_ID: '',     // planilha do censo do NIR (PREENCHER)
  CENSO_ABA: 'CENSO',
  // Planilha de respostas do formulário de notificação do NSP
  NOTIF_PLANILHA_ID: '1XHJbj3Tm2CjHznSeBfdOAQtLQKTpeFMttV3bxEIQdR4',
  NOTIF_ABA: '',             // vazio = acha sozinha a aba que começa com "Carimbo de data/hora"
  ABA_VISITAS: 'BUSCA_ATIVA',
  ABA_RONDAS: 'RONDA_CCIH',
  ABA_MOVIMENTOS: 'MOVIMENTOS',
  EMAILS_PERMITIDOS: [],     // vazio = qualquer usuário com login no Firebase deste sistema

  // ── Automático ──
  APP_URL: '',               // endereço do app no GitHub Pages (ex.: https://nvhospesc.github.io/buscaativa/)
  HORA_CENSO: 8,             // atualização do painel pelo censo (08h – o NIR às vezes só atualiza depois das 07h)
  HORA_PACIENTES_DIA: 17,    // contagem oficial de pacientes-dia (17h)
  ABA_PACIENTES_DIA: 'PACIENTES_DIA',
  EMAIL_AVISO: '',           // e-mail que recebe aviso se o automático falhar ou travar (vazio = sem e-mail)

  // ── LGPD ──
  MESES_IDENTIFICADO: 12     // depois disso, o nome do paciente vira iniciais + código (app e planilhas). Indicadores não mudam.
};

function doGet() {
  return _json({ status: 'ok', app: 'busca-ativa-nsp', hora: new Date().toISOString() });
}

function doPost(e) {
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const email = _verificarToken(req.idToken);
    if (!email) return _json({ status: 'erro', msg: 'Sessão inválida. Entre novamente no app.' });
    // Só quem tem perfil ATIVO no app (não basta ter uma conta no Firebase)
    if (!_perfilAtivo(req.idToken, email)) return _json({ status: 'erro', msg: 'Acesso não autorizado. Peça o cadastro ao NSP.' });

    switch (req.action) {
      case 'nsp_visita':    return _json(_upsertVisita(req.registro, email, CFG.ABA_VISITAS));
      case 'nsp_ronda':     return _json(_upsertVisita(req.registro, email, CFG.ABA_RONDAS));
      case 'nsp_movimento': return _json(_registrarMovimento(req.registro, email));
      case 'nsp_censo':     return _json(_lerCenso());
      case 'nsp_notificacao': return _json(_gravarNotificacoes(req.itens || [], email));
      case 'nsp_hm':        return _json(_gravarHigieneMaos(req.itens || [], email));   // HigieneMaos.gs
      default:              return _json({ status: 'erro', msg: 'Ação desconhecida: ' + req.action });
    }
  } catch (err) {
    return _json({ status: 'erro', msg: String(err && err.message || err) });
  }
}

// ── Confere o ID Token do Firebase (Identity Toolkit) ─────────────────────────
function _verificarToken(idToken) {
  if (!idToken) return null;
  const cache = CacheService.getScriptCache();
  const chave = 'tk_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken)).slice(0, 40);
  const emCache = cache.get(chave);
  if (emCache) return emCache;
  const resp = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + CFG.FIREBASE_API_KEY, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) return null;
  const users = JSON.parse(resp.getContentText()).users || [];
  const email = users.length ? String(users[0].email || '').toLowerCase() : '';
  if (!email) return null;
  const permitidos = CFG.EMAILS_PERMITIDOS.map(function (x) { return String(x).toLowerCase(); });
  if (permitidos.length && permitidos.indexOf(email) < 0) return null;
  cache.put(chave, email, 600);
  return email;
}

// ── Gravação: uma linha por visita (id = data_internação); atualiza se já existir ──
function _upsertVisita(reg, email, nomeAba) {
  if (!reg || !reg.id) return { status: 'erro', msg: 'Registro sem id.' };
  if (!CFG.PLANILHA_DESTINO_ID) return { status: 'erro', msg: 'PLANILHA_DESTINO_ID não configurado no Apps Script.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const aba = _aba(nomeAba || CFG.ABA_VISITAS);
    const cab = _garantirColunas(aba, Object.keys(reg));
    const linha = cab.map(function (c) { return reg[c] !== undefined ? reg[c] : ''; });
    const achado = aba.getRange(1, 1, Math.max(aba.getLastRow(), 1), 1).createTextFinder(String(reg.id)).matchEntireCell(true).findNext();
    if (achado && achado.getRow() > 1) aba.getRange(achado.getRow(), 1, 1, cab.length).setValues([linha]);
    else aba.appendRow(linha);
    return { status: 'ok' };
  } finally { lock.releaseLock(); }
}

function _registrarMovimento(reg, email) {
  if (!reg) return { status: 'erro', msg: 'Registro vazio.' };
  if (!CFG.PLANILHA_DESTINO_ID) return { status: 'erro', msg: 'PLANILHA_DESTINO_ID não configurado no Apps Script.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const aba = _aba(CFG.ABA_MOVIMENTOS);
    const cab = _garantirColunas(aba, Object.keys(reg));
    aba.appendRow(cab.map(function (c) { return reg[c] !== undefined ? reg[c] : ''; }));
    return { status: 'ok' };
  } finally { lock.releaseLock(); }
}

// ── Notificações: uma linha por notificação, no formato do formulário do NSP ──
// As colunas são localizadas pelo TEXTO do cabeçalho (não pela posição), então
// a gravação continua certa mesmo se o formulário ganhar/perder perguntas.
// Cada notificação tem um id; ids já gravados são ignorados (sem linha duplicada).
function _gravarNotificacoes(itens, email) {
  if (!itens.length) return { status: 'ok', gravados: [] };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.openById(CFG.NOTIF_PLANILHA_ID);
    const aba = CFG.NOTIF_ABA ? ss.getSheetByName(CFG.NOTIF_ABA) : ss.getSheets().filter(function (sh) {
      return _norm(sh.getRange(1, 1).getDisplayValue()).indexOf('CARIMBO') === 0;
    })[0];
    if (!aba) return { status: 'erro', msg: 'Aba de respostas do formulário não encontrada na planilha de notificações.' };

    const ncol = aba.getLastColumn();
    const cab = aba.getRange(1, 1, 1, ncol).getDisplayValues()[0].map(_norm);
    const col = function (prefixo) { for (var i = 0; i < cab.length; i++) if (cab[i].indexOf(prefixo) === 0) return i; return -1; };
    const C = {
      carimbo: col('CARIMBO'), categoria: col('NOTIFICACAO RELACIONADA'), outros: col('EM CASO DE RESPOSTA'),
      setor: col('SETOR OU CATEGORIA'), data: col('DATA EM QUE OCORREU'), hora: col('HORARIO'),
      descricao: col('DESCREVA O IN'), dano: col('HOUVE DANO'), danoDesc: col('SE HOUVE DANO'),
      obs: col('OUTRAS OBSERVACOES'), comPaciente: col('EVENTO COM PACIENTE'), leito: col('INFORME O LEITO')
    };
    if (C.categoria < 0 || C.descricao < 0) return { status: 'erro', msg: 'Cabeçalho da planilha de notificações diferente do esperado.' };

    const props = PropertiesService.getScriptProperties();
    const gravados = [];
    itens.forEach(function (n) {
      if (!n || !n.id) return;
      if (props.getProperty('notif_' + n.id)) { gravados.push(n.id); return; }   // já gravada antes
      const linha = new Array(ncol).fill('');
      const put = function (k, v) { if (C[k] >= 0) linha[C[k]] = v; };
      put('carimbo', new Date());
      put('categoria', n.categoria); put('outros', n.outros); put('setor', n.setor);
      put('data', _data(n.data)); put('hora', _hora(n.hora));
      put('descricao', n.descricao); put('dano', n.dano); put('danoDesc', n.danoDesc);
      put('obs', n.obs); put('comPaciente', n.comPaciente); put('leito', n.leito);
      const r = aba.getLastRow() + 1;
      aba.getRange(r, 1, 1, ncol).setValues([linha]);
      if (C.carimbo >= 0) aba.getRange(r, C.carimbo + 1).setNumberFormat('dd/MM/yyyy HH:mm:ss');
      if (C.data >= 0) aba.getRange(r, C.data + 1).setNumberFormat('dd/MM/yyyy');
      if (C.hora >= 0) aba.getRange(r, C.hora + 1).setNumberFormat('HH:mm:ss');
      props.setProperty('notif_' + n.id, new Date().toISOString() + ' ' + email);
      gravados.push(n.id);
    });
    return { status: 'ok', gravados: gravados };
  } finally { lock.releaseLock(); }
}

function _data(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : '';
}
function _hora(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] + ':00' : '';   // a planilha converte em hora
}
function _norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
}

// ── Leitura do censo do NIR (valores exibidos, como na tela) ──────────────────
function _lerCenso() {
  if (!CFG.CENSO_PLANILHA_ID) return { status: 'erro', msg: 'CENSO_PLANILHA_ID não configurado no Apps Script.' };
  const ss = SpreadsheetApp.openById(CFG.CENSO_PLANILHA_ID);
  const aba = ss.getSheetByName(CFG.CENSO_ABA) || ss.getSheets()[0];
  return { status: 'ok', nome: ss.getName(), linhas: aba.getDataRange().getDisplayValues() };
}

// ════════════════════════════════════════════════════════════════════════════
// AUTOMÁTICO: censo às 08h e pacientes-dia às 17h
// ════════════════════════════════════════════════════════════════════════════

// Rode UMA vez (▶ Executar). Recria os dois gatilhos diários.
function instalarGatilhos() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['censoAutomatico', 'pacientesDiaAutomatico'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('censoAutomatico').timeBased().everyDays(1).atHour(CFG.HORA_CENSO).nearMinute(0).create();
  ScriptApp.newTrigger('pacientesDiaAutomatico').timeBased().everyDays(1).atHour(CFG.HORA_PACIENTES_DIA).nearMinute(0).create();
  Logger.log('Gatilhos criados: censo às ' + CFG.HORA_CENSO + 'h e pacientes-dia às ' + CFG.HORA_PACIENTES_DIA + 'h (' + Session.getScriptTimeZone() + ').');
}

// Mostra no registro o que o censo de agora faria, SEM gravar nada.
function testarCensoSemGravar() { return censoAutomatico(true); }

// 08h – atualiza o painel pelo censo do NIR
function censoAutomatico(soSimular) {
  const simular = soSimular === true;
  let A = null;
  try {
    A = _auto();
    const lido = _lerCenso();
    if (lido.status !== 'ok') throw new Error(lido.msg);
    const p = A.core.parse(lido.linhas, A.cfg.SETORES);
    const atuais = _fsLer(A, A.beds.map(function (b) { return 'leito__' + b.id; }));
    const leitosApp = {};
    A.beds.forEach(function (b) { if (atuais['leito__' + b.id]) leitosApp[b.id] = atuais['leito__' + b.id]; });
    const plano = A.core.planejar(p.leitos, leitosApp, A.beds, {
      hoje: A.hoje, agora: A.agora, por: A.email, uid: _uid, nomeLeito: function (id) { return A.longo[id] || id; }
    });
    const resumo = A.core.textoResumo(plano.resumo);
    Logger.log((simular ? '[SIMULAÇÃO] ' : '') + 'Censo: ' + resumo + (plano.alerta ? ' · TRAVADO: ' + plano.alerta : ''));
    plano.movs.forEach(function (m) { Logger.log('  ' + m.tipo + ' ' + (A.longo[m.bedId] || m.bedId) + (m.de ? ' (de ' + (A.longo[m.de] || m.de) + ')' : '') + (m.pac ? ' – ' + m.pac : '')); });
    if (simular) return plano;

    const docs = {};
    Object.keys(plano.docs).forEach(function (id) { docs['leito__' + id] = _comTipo(plano.docs[id], 'leito'); });
    const movs = plano.movs.map(function (m) {
      const id = A.hoje + '_' + _uid();
      const reg = Object.assign({}, m, { por: A.email, porNome: 'Censo automático (NIR)', em: A.agora, _id: id });
      docs['mov__' + id] = _comTipo(reg, 'mov');
      return reg;
    });
    docs['config__censo'] = _comTipo({
      fonte: 'Drive – automático ' + Utilities.formatDate(new Date(), A.tz, 'HH:mm') + (lido.nome ? ' – ' + lido.nome : ''),
      importadoEm: A.agora, importadoPor: A.email, leitos: A.core.deduplicar(p.leitos, leitosApp, A.beds), naoMapeados: p.naoMapeados,
      resumo: resumo, alerta: plano.alerta || '', automatico: true
    }, 'config');
    _fsGravar(A, docs);
    movs.forEach(function (m) {
      try { _registrarMovimento(Object.assign({}, m, { leito: A.longo[m.bedId] || m.bedId }), A.email); } catch (e) { Logger.log('Planilha MOVIMENTOS: ' + e); }
    });
    if (plano.alerta) _avisar('Censo automático NÃO aplicado', plano.alerta + '\n\nConfira o censo do NIR. No app, um administrador pode aplicar pelo botão 📥.');
    return plano;
  } catch (e) {
    Logger.log('ERRO censo automático: ' + (e && e.stack || e));
    if (!simular) _avisar('Erro no censo automático', String(e && e.message || e));
    throw e;
  }
}

// 17h – pacientes-dia oficial (censo do NIR naquele horário)
function pacientesDiaAutomatico() {
  try {
    const A = _auto();
    const lido = _lerCenso();
    if (lido.status !== 'ok') throw new Error(lido.msg);
    const p = A.core.parse(lido.linhas, A.cfg.SETORES);
    const atuais = _fsLer(A, A.beds.map(function (b) { return 'leito__' + b.id; }));
    const leitosApp = {};
    A.beds.forEach(function (b) { if (atuais['leito__' + b.id]) leitosApp[b.id] = atuais['leito__' + b.id]; });
    // paciente em dois leitos (reserva do NIR) conta uma vez só, no leito onde está no app
    const c = A.core.contar(p.leitos, A.beds, leitosApp);
    const hora = Utilities.formatDate(new Date(), A.tz, 'HH:mm');
    // pacientes: quem estava internado às 17h (por internação) – o app usa para herdar os
    // dispositivos da última ronda de quem ficou sem ronda no dia
    const doc = { data: A.hoje, hora: hora, total: c.total, porSetor: c.porSetor, leitos: c.leitos,
                  pacientes: A.core.pacientesDoCenso(p.leitos, leitosApp, A.beds),
                  fonte: 'Censo NIR' + (lido.nome ? ' – ' + lido.nome : ''), em: A.agora, por: A.email };
    const docs = {}; docs['pdia__' + A.hoje] = _comTipo(doc, 'pdia');
    _fsGravar(A, docs);
    Logger.log('Pacientes-dia ' + A.hoje + ' ' + hora + ': ' + c.total + ' ' + JSON.stringify(c.porSetor));
    if (CFG.PLANILHA_DESTINO_ID) {
      const linha = { data: A.hoje, hora: hora, total: c.total };
      A.cfg.SETORES.forEach(function (s) { linha[s.sigla] = c.porSetor[s.id] || 0; });
      _upsertVisita(Object.assign({ id: A.hoje }, linha), A.email, CFG.ABA_PACIENTES_DIA);
    }
    return c;
  } catch (e) {
    Logger.log('ERRO pacientes-dia: ' + (e && e.stack || e));
    _avisar('Erro na contagem de pacientes-dia (17h)', String(e && e.message || e));
    throw e;
  }
}

// Contexto: config e regra do app (baixados do GitHub Pages), login do robô, datas
function _auto() {
  const tz = Session.getScriptTimeZone() || 'America/Fortaleza';
  const cfgTxt = _baixarApp('config.js'), coreTxt = _baixarApp('censo-core.js');
  const win = {};
  (new Function('window', cfgTxt))(win);
  const cfg = win.NSP_CONFIG;
  if (!cfg || !cfg.SETORES) throw new Error('config.js do app não pôde ser lido.');
  const core = (new Function(coreTxt + '\nreturn CensoCore;'))();
  const props = PropertiesService.getScriptProperties();
  const email = props.getProperty('ROBO_EMAIL'), senha = props.getProperty('ROBO_SENHA');
  if (!email || !senha) throw new Error('Defina ROBO_EMAIL e ROBO_SENHA em Configurações do projeto → Propriedades do script.');
  const apiKey = CFG.FIREBASE_API_KEY || (cfg.FIREBASE && cfg.FIREBASE.apiKey);
  const r = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + apiKey, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ email: email, password: senha, returnSecureToken: true })
  });
  if (r.getResponseCode() !== 200) throw new Error('Login do robô recusado pelo Firebase: ' + r.getContentText().slice(0, 300));
  const longo = {};
  cfg.SETORES.forEach(function (s) { s.grupos.forEach(function (g) { g.leitos.forEach(function (l) { longo[l.id] = s.sigla + ' · ' + g.nome + ' · ' + l.curto; }); }); });
  return {
    cfg: cfg, core: core, beds: core.leitosDoConfig(cfg.SETORES), longo: longo, tz: tz,
    token: JSON.parse(r.getContentText()).idToken, email: email.toLowerCase(),
    base: 'projects/' + cfg.FIREBASE.projectId + '/databases/(default)/documents',
    colecao: cfg.COLECAO || 'busca_ativa_nsp',
    hoje: Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'), agora: new Date().toISOString()
  };
}

// Baixa um arquivo do app; se falhar, usa a última cópia boa (guardada em partes)
function _baixarApp(nome) {
  const props = PropertiesService.getScriptProperties();
  const chave = 'app_' + nome.replace(/\W/g, '_');
  try {
    if (!CFG.APP_URL) throw new Error('APP_URL vazio');
    const url = CFG.APP_URL.replace(/\/?$/, '/') + nome + '?t=' + Date.now();
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode() + ' em ' + url);
    const txt = r.getContentText('UTF-8');
    const partes = Math.ceil(txt.length / 8000), obj = {};
    obj[chave + '_n'] = String(partes);
    for (var i = 0; i < partes; i++) obj[chave + '_' + i] = txt.slice(i * 8000, (i + 1) * 8000);
    props.setProperties(obj);
    return txt;
  } catch (e) {
    const n = +props.getProperty(chave + '_n');
    if (!n) throw new Error('Não consegui baixar ' + nome + ' do app (' + e.message + '). Confira APP_URL.');
    Logger.log('Aviso: usando cópia guardada de ' + nome + ' (' + e.message + ')');
    var txt2 = ''; for (var j = 0; j < n; j++) txt2 += props.getProperty(chave + '_' + j) || '';
    return txt2;
  }
}

// ── Firestore (REST, com o login do robô: valem as regras do firestore.rules) ──
function _fsUrl(A, sufixo) { return 'https://firestore.googleapis.com/v1/' + A.base + sufixo; }
function _fsNome(A, id) { return A.base + '/' + A.colecao + '/' + id; }

function _fsLer(A, ids) {
  const r = UrlFetchApp.fetch(_fsUrl(A, ':batchGet'), {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + A.token },
    payload: JSON.stringify({ documents: ids.map(function (id) { return _fsNome(A, id); }) })
  });
  if (r.getResponseCode() !== 200) throw new Error('Firestore (leitura): ' + r.getContentText().slice(0, 300));
  const out = {};
  JSON.parse(r.getContentText()).forEach(function (x) {
    if (x.found) out[x.found.name.split('/').pop()] = _deFsCampos(x.found.fields || {});
  });
  return out;
}

function _fsGravar(A, docs) {
  const ids = Object.keys(docs);
  for (var i = 0; i < ids.length; i += 400) {
    const writes = ids.slice(i, i + 400).map(function (id) { return { update: { name: _fsNome(A, id), fields: _fsCampos(docs[id]) } }; });
    const r = UrlFetchApp.fetch(_fsUrl(A, ':commit'), {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + A.token }, payload: JSON.stringify({ writes: writes })
    });
    if (r.getResponseCode() !== 200) throw new Error('Firestore (gravação): ' + r.getContentText().slice(0, 300));
  }
}

function _comTipo(o, tipo) { const d = JSON.parse(JSON.stringify(o)); d._tipo = tipo; return d; }
function _fsVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(_fsVal) } };
  if (typeof v === 'object') return { mapValue: { fields: _fsCampos(v) } };
  return { stringValue: String(v) };
}
function _fsCampos(o) { const f = {}; Object.keys(o).forEach(function (k) { if (o[k] !== undefined) f[k] = _fsVal(o[k]); }); return f; }
function _deFs(v) {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(_deFs);
  if ('mapValue' in v) return _deFsCampos(v.mapValue.fields || {});
  return null;
}
function _deFsCampos(f) { const o = {}; Object.keys(f).forEach(function (k) { o[k] = _deFs(f[k]); }); return o; }

function _uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function _avisar(assunto, texto) {
  if (!CFG.EMAIL_AVISO) return;
  try { MailApp.sendEmail(CFG.EMAIL_AVISO, '[Busca Ativa NSP] ' + assunto, texto); } catch (e) { Logger.log('E-mail: ' + e); }
}

// ════════════════════════════════════════════════════════════════════════════
// SEGURANÇA E LGPD
// ════════════════════════════════════════════════════════════════════════════

// Perfil ativo no app: lê usuario__<email> no Firestore com o login de quem chamou
// (as regras deixam cada um ler o próprio perfil). Guardado 10 min em cache.
function _perfilAtivo(idToken, email) {
  const cache = CacheService.getScriptCache(), chave = 'pf_' + Utilities.base64EncodeWebSafe(email).slice(0, 60);
  const c = cache.get(chave);
  if (c) return c === '1';
  let ok = false;
  try {
    const cfg = _cfgApp();
    if ((cfg.ADMIN_EMAILS || []).map(function (x) { return String(x).toLowerCase(); }).indexOf(email) >= 0) ok = true;
    else {
      const url = 'https://firestore.googleapis.com/v1/projects/' + cfg.FIREBASE.projectId + '/databases/(default)/documents/' +
                  (cfg.COLECAO || 'busca_ativa_nsp') + '/' + encodeURIComponent('usuario__' + email);
      const r = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + idToken }, muteHttpExceptions: true });
      if (r.getResponseCode() === 200) {
        const d = _deFsCampos(JSON.parse(r.getContentText()).fields || {});
        ok = d.ativo === true;
      }
    }
  } catch (e) { Logger.log('perfil: ' + e); return false; }
  cache.put(chave, ok ? '1' : '0', 600);
  return ok;
}
function _cfgApp() {
  const win = {};
  (new Function('window', _baixarApp('config.js')))(win);
  if (!win.NSP_CONFIG) throw new Error('config.js do app não pôde ser lido.');
  return win.NSP_CONFIG;
}

// Pseudônimo: iniciais + código de 4 letras. "MARIA DA SILVA" → "MDS-3F9A".
// O mesmo nome dá sempre o mesmo código (a contagem de pacientes-dia que junta
// duplicados do NIR continua igual), e o código não permite voltar ao nome
// (usa uma chave secreta guardada só nas Propriedades do script).
function _chaveNomeTxt(nome, core) { return core.norm(String(nome || '')).replace(/[^A-Z0-9]+/g, ' ').trim(); }
function _pseudo(nome, core) {
  const t = _chaveNomeTxt(nome, core);
  if (!t || _jaPseudo(nome)) return String(nome || '');
  const props = PropertiesService.getScriptProperties();
  let sal = props.getProperty('LGPD_SAL');
  if (!sal) { sal = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('LGPD_SAL', sal); }
  const h = Utilities.computeHmacSha256Signature(t, sal).slice(0, 2)
    .map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('').toUpperCase();
  return t.split(' ').map(function (w) { return w[0]; }).join('') + '-' + h;
}
function _jaPseudo(v) { return /^[A-Z0-9]{0,12}-[0-9A-F]{4}$/.test(String(v || '')); }

// Rode UMA vez (▶ Executar): cria o gatilho diário (03h) da anonimização.
function instalarGatilhoLGPD() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'anonimizarAntigos') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('anonimizarAntigos').timeBased().everyDays(1).atHour(3).nearMinute(0).create();
  Logger.log('Gatilho da anonimização criado (todo dia às 03h). Prazo: ' + CFG.MESES_IDENTIFICADO + ' meses.');
}

// Todo dia: registros com mais de MESES_IDENTIFICADO meses ficam só com o pseudônimo (iniciais + código).
function anonimizarAntigos() {
  const A = _auto();
  const corte = Utilities.formatDate(new Date(new Date().setMonth(new Date().getMonth() - CFG.MESES_IDENTIFICADO)), A.tz, 'yyyy-MM-dd');
  let n = 0;
  ['visita__', 'ronda__', 'mov__'].forEach(function (pref) {
    const docs = _fsListar(A, pref, pref + corte);
    const upd = {};
    Object.keys(docs).forEach(function (id) {
      const d = docs[id];
      if (d.pac && !d.anonimizado) upd[id] = { pac: _pseudo(d.pac, A.core), hd: '', anonimizado: true };
    });
    n += _fsAtualizarCampos(A, upd);
  });
  // pacientes-dia: chaves "nc_NOME" (quem só estava no censo) viram "nc_<pseudônimo>"
  const pd = _fsListar(A, 'pdia__', 'pdia__' + corte), updPd = {};
  Object.keys(pd).forEach(function (id) {
    const p = pd[id].pacientes || {}, novo = {}; let mudou = false;
    Object.keys(p).forEach(function (k) {
      if (k.indexOf('nc_') === 0 && !/^nc_[A-Z0-9]{0,12}_[0-9A-F]{4}$/.test(k)) {
        novo['nc_' + _pseudo(k.slice(3).replace(/_/g, ' '), A.core).replace(/[^A-Z0-9]+/g, '_')] = p[k]; mudou = true;
      } else novo[k] = p[k];
    });
    if (mudou) updPd[id] = { pacientes: novo };
  });
  n += _fsAtualizarCampos(A, updPd);
  const linhas = _anonimizarPlanilha(corte, false, A.core);
  Logger.log('Anonimização (antes de ' + corte + '): ' + n + ' registro(s) no app, ' + linhas + ' linha(s) nas planilhas.');
}

// Rode UMA vez: apaga a hipótese diagnóstica (HD) de TODOS os registros já gravados.
function limparHDAgora() {
  const A = _auto();
  let n = 0;
  ['visita__', 'ronda__', 'mov__', 'leito__'].forEach(function (pref) {
    const docs = _fsListar(A, pref, pref + '\uf8ff'), upd = {};
    Object.keys(docs).forEach(function (id) { if (docs[id].hd) upd[id] = { hd: '' }; });
    n += _fsAtualizarCampos(A, upd);
  });
  const c = _fsLer(A, ['config__censo'])['config__censo'];
  if (c && c.leitos) {
    let mudou = false;
    Object.keys(c.leitos).forEach(function (b) { if (c.leitos[b].hd) { c.leitos[b].hd = ''; mudou = true; } });
    if (mudou) n += _fsAtualizarCampos(A, { 'config__censo': { leitos: c.leitos } });
  }
  const linhas = _anonimizarPlanilha('', true, A.core);
  Logger.log('HD apagado: ' + n + ' registro(s) no app, ' + linhas + ' célula(s) nas planilhas.');
}

// Planilhas BUSCA_ATIVA, RONDA_CCIH e MOVIMENTOS: nome → pseudônimo (linhas antes do corte) e/ou HD apagado
function _anonimizarPlanilha(corte, soHD, core) {
  if (!CFG.PLANILHA_DESTINO_ID) return 0;
  const ss = SpreadsheetApp.openById(CFG.PLANILHA_DESTINO_ID);
  let n = 0;
  [CFG.ABA_VISITAS, CFG.ABA_RONDAS, CFG.ABA_MOVIMENTOS].forEach(function (nome) {
    const aba = ss.getSheetByName(nome);
    if (!aba || aba.getLastRow() < 2) return;
    const dados = aba.getDataRange().getValues(), cab = dados[0].map(String);
    const cPac = cab.indexOf('paciente') >= 0 ? cab.indexOf('paciente') : cab.indexOf('pac'), cHd = cab.indexOf('hd'), cData = cab.indexOf('data');
    let mudou = false;
    for (var i = 1; i < dados.length; i++) {
      if (cHd >= 0 && dados[i][cHd] !== '') { dados[i][cHd] = ''; mudou = true; n++; }
      if (soHD || cPac < 0 || cData < 0) continue;
      const v = dados[i][cData];
      let iso = '';
      if (Object.prototype.toString.call(v) === '[object Date]') iso = Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
      else { const m = String(v).match(/^(\d{2})\/(\d{2})\/(\d{4})/); iso = m ? m[3] + '-' + m[2] + '-' + m[1] : String(v).slice(0, 10); }
      const pac = String(dados[i][cPac] || '');
      if (iso && iso < corte && pac && !_jaPseudo(pac)) { dados[i][cPac] = _pseudo(pac, core); mudou = true; n++; }
    }
    if (mudou) aba.getRange(1, 1, dados.length, cab.length).setValues(dados);
  });
  return n;
}

// Firestore: lista os documentos cujo ID começa no intervalo [de, ate)
function _fsListar(A, de, ate) {
  const nome = function (id) { return _fsNome(A, id); };
  const r = UrlFetchApp.fetch(_fsUrl(A, ':runQuery'), {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + A.token },
    payload: JSON.stringify({ structuredQuery: { from: [{ collectionId: A.colecao }], where: { compositeFilter: { op: 'AND', filters: [
      { fieldFilter: { field: { fieldPath: '__name__' }, op: 'GREATER_THAN_OR_EQUAL', value: { referenceValue: nome(de) } } },
      { fieldFilter: { field: { fieldPath: '__name__' }, op: 'LESS_THAN', value: { referenceValue: nome(ate) } } }] } } } })
  });
  if (r.getResponseCode() !== 200) throw new Error('Firestore (consulta): ' + r.getContentText().slice(0, 300));
  const out = {};
  JSON.parse(r.getContentText()).forEach(function (x) { if (x.document) out[x.document.name.split('/').pop()] = _deFsCampos(x.document.fields || {}); });
  return out;
}
// Firestore: altera só os campos informados de cada documento ({ id: { campo: valor } })
function _fsAtualizarCampos(A, docs) {
  const ids = Object.keys(docs);
  for (var i = 0; i < ids.length; i += 400) {
    const writes = ids.slice(i, i + 400).map(function (id) {
      return { update: { name: _fsNome(A, id), fields: _fsCampos(docs[id]) }, updateMask: { fieldPaths: Object.keys(docs[id]) } };
    });
    const r = UrlFetchApp.fetch(_fsUrl(A, ':commit'), { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + A.token }, payload: JSON.stringify({ writes: writes }) });
    if (r.getResponseCode() !== 200) throw new Error('Firestore (gravação): ' + r.getContentText().slice(0, 300));
  }
  return ids.length;
}

// ── utilitários ───────────────────────────────────────────────────────────────
function _aba(nome) {
  const ss = SpreadsheetApp.openById(CFG.PLANILHA_DESTINO_ID);
  return ss.getSheetByName(nome) || ss.insertSheet(nome);
}

// Garante que todas as chaves existam como colunas (novas colunas vão para o fim)
function _garantirColunas(aba, chaves) {
  let cab = aba.getLastRow() ? aba.getRange(1, 1, 1, Math.max(aba.getLastColumn(), 1)).getValues()[0].filter(String) : [];
  const novas = chaves.filter(function (k) { return cab.indexOf(k) < 0; });
  if (novas.length) {
    cab = cab.concat(novas);
    aba.getRange(1, 1, 1, cab.length).setValues([cab]).setFontWeight('bold');
    aba.setFrozenRows(1);
  }
  return cab;
}

function _json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
