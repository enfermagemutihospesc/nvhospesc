/**
 * BUSCA ATIVA NSP / CCIH – módulo de OBSERVAÇÃO DE HIGIENE DAS MÃOS
 * Arquivo separado do Code.gs (no editor do Apps Script: ＋ → Script → "HigieneMaos").
 *
 * Ação nsp_hm: cada oportunidade observada no app vira UMA LINHA na aba de
 * respostas da planilha "Observação de Higiene de Mãos - CM (respostas)",
 * nas mesmas colunas do Google Forms (Carimbo, Categoria, Oportunidades,
 * Material, Setor, Turno). As colunas extras do app (ID, sessão, observador...)
 * são criadas sozinhas no fim do cabeçalho, se ainda não existirem.
 * Uma oportunidade nunca é gravada duas vezes (confere a coluna "ID da oportunidade").
 *
 * No Code.gs, dentro do switch do doPost, precisa existir a linha:
 *   case 'nsp_hm': return _json(_gravarHigieneMaos(req.itens || [], email));
 */

const HM_CFG = {
  PLANILHA_ID: '1rgweqGu9-kAHuvf6SCJkB0Vuf-VfkXGbW9-cem6zJ6g',
  ABA: 'Respostas ao formulário 1'   // aba ligada ao Google Forms
};

// Colunas do formulário (começo do título, sem acento e em maiúsculas)
const HM_COLS_FORM = {
  carimbo: 'CARIMBO', categoria: 'CATEGORIA PROFISSIONAL', momentos: 'OPORTUNIDADES OBSERVADAS',
  acao: 'MATERIAL UTILIZADO', setor: 'SETOR', turno: 'TURNO'
};
// Colunas extras do app (criadas se faltarem)
const HM_COLS_APP = {
  id: 'ID da oportunidade', sessao: 'ID da sessão', profissional: 'Profissional na sessão',
  observador: 'Observador', inicio: 'Início da sessão', fim: 'Fim da sessão', origem: 'Origem'
};

function _gravarHigieneMaos(itens, email) {
  if (!itens.length) return { status: 'ok', gravados: 0 };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.openById(HM_CFG.PLANILHA_ID);
    const aba = ss.getSheetByName(HM_CFG.ABA);
    if (!aba) return { status: 'erro', msg: 'Aba "' + HM_CFG.ABA + '" não encontrada na planilha de higiene das mãos.' };

    // Garante as colunas extras do app no fim do cabeçalho
    let ncol = aba.getLastColumn();
    let cab = aba.getRange(1, 1, 1, ncol).getDisplayValues()[0];
    const faltam = Object.keys(HM_COLS_APP).map(function (k) { return HM_COLS_APP[k]; })
      .filter(function (t) { return cab.indexOf(t) < 0; });
    if (faltam.length) {
      aba.getRange(1, ncol + 1, 1, faltam.length).setValues([faltam]);
      ncol += faltam.length;
      cab = aba.getRange(1, 1, 1, ncol).getDisplayValues()[0];
    }
    const cabN = cab.map(_norm);
    const C = {};
    Object.keys(HM_COLS_FORM).forEach(function (k) {
      C[k] = -1;
      for (var i = 0; i < cabN.length; i++) if (cabN[i].indexOf(HM_COLS_FORM[k]) === 0) { C[k] = i; break; }
    });
    Object.keys(HM_COLS_APP).forEach(function (k) { C[k] = cab.indexOf(HM_COLS_APP[k]); });
    if (C.carimbo < 0 || C.categoria < 0 || C.momentos < 0 || C.acao < 0) {
      return { status: 'erro', msg: 'Cabeçalho da planilha de higiene das mãos diferente do esperado.' };
    }

    // IDs já gravados (não duplica se o app reenviar)
    const nl = aba.getLastRow();
    const jaTem = {};
    if (nl > 1) aba.getRange(2, C.id + 1, nl - 1, 1).getValues().forEach(function (r) { if (r[0]) jaTem[String(r[0])] = true; });

    const linhas = [];
    itens.forEach(function (o) {
      if (!o || !o.id || jaTem[o.id]) return;
      jaTem[o.id] = true;
      const l = new Array(ncol).fill('');
      const put = function (k, v) { if (C[k] >= 0) l[C[k]] = v; };
      put('carimbo', o.carimbo ? new Date(o.carimbo) : new Date());
      put('categoria', o.categoria); put('momentos', o.momentos); put('acao', o.acao);
      put('setor', o.setor); put('turno', o.turno);
      put('id', o.id); put('sessao', o.sessao); put('profissional', o.profissional);
      put('observador', o.observador);
      put('inicio', o.inicio ? new Date(o.inicio) : ''); put('fim', o.fim ? new Date(o.fim) : '');
      put('origem', 'App busca ativa (' + email + ')');
      linhas.push(l);
    });
    if (linhas.length) {
      const r = aba.getLastRow() + 1;
      aba.getRange(r, 1, linhas.length, ncol).setValues(linhas);
      ['carimbo', 'inicio', 'fim'].forEach(function (k) {
        if (C[k] >= 0) aba.getRange(r, C[k] + 1, linhas.length, 1).setNumberFormat('dd/MM/yyyy HH:mm:ss');
      });
    }
    return { status: 'ok', gravados: linhas.length };
  } finally { lock.releaseLock(); }
}
