// ════════════════════════════════════════════════════════════════════════════
// BUSCA ATIVA NSP / CCIH – NÚCLEO DO CENSO (compartilhado)
// Usado pelo app (navegador) e pelo Apps Script (importação automática das 08h
// e contagem de pacientes-dia das 17h). O Apps Script baixa ESTE arquivo do
// GitHub Pages, então qualquer correção aqui vale para os dois lados.
// Só funções puras: nada de tela, Firestore ou planilha aqui dentro.
// (Sem ?. e ?? para funcionar nos celulares antigos.)
// ════════════════════════════════════════════════════════════════════════════
var CensoCore = (function () {
  function nv(v) { return v === null || v === undefined ? '' : v; }
  function norm(s) {
    return String(nv(s)).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
  }
  function pad2(n) { return ('0' + n).slice(-2); }

  // Lista plana de leitos a partir do config: [{ id, setorId, grupo, num, censo }]
  function leitosDoConfig(SETORES) {
    var out = [];
    SETORES.forEach(function (s) {
      s.grupos.forEach(function (g) {
        g.leitos.forEach(function (l) { out.push({ id: l.id, setorId: s.id, grupo: g.nome, num: l.num, censo: g.censo, curto: l.curto }); });
      });
    });
    return out;
  }

  function dataDoCenso(v) {
    if (v === null || v === undefined || v === '') return '';
    var iso = '';
    if (typeof v === 'number') {
      if (v < 30000 || v > 80000) return '';
      var d = new Date(Math.round((v - 25569) * 86400000));
      iso = d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    } else if (Object.prototype.toString.call(v) === '[object Date]') {
      iso = v.getFullYear() + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
    } else {
      var s = String(v).trim(), m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
      if (m) { var y = m[3].length === 2 ? '20' + m[3] : m[3]; iso = y + '-' + pad2(m[2]) + '-' + pad2(m[1]); }
      else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) iso = m[1] + '-' + m[2] + '-' + m[3];
    }
    var ano = +iso.slice(0, 4);
    return ano >= 2000 && ano <= 2100 ? iso : '';
  }

  function o2DoCenso(v) {
    var s = norm(v);
    if (!s) return '';
    if (s.indexOf('IOT') === 0 || s.indexOf('TOT') === 0) return 'TOT';
    if (s.indexOf('TQT') === 0) return 'TQT';
    var ks = ['MNR', 'CN', 'MV', 'AA'];
    for (var i = 0; i < ks.length; i++) { var k = ks[i]; if (s === k || s.indexOf(k + ' ') === 0 || s.indexOf(k + '/') === 0) return k; }
    return '';
  }

  // Rótulo da seção (coluna B do censo) + número do leito → id do leito no app.
  // A chave mais específica vence ("SUTURA (ISO)" vence "SUTURA"); entre grupos
  // com a mesma chave (várias "ENFERMARIA"), vale o que contém o número.
  function bedIdDoCenso(SETORES, secao, num) {
    var s = norm(secao);
    if (!s) return null;
    var grupos = [];
    SETORES.forEach(function (st) { st.grupos.forEach(function (g) { var k = norm(g.censo); if (k && s.indexOf(k) >= 0) grupos.push({ k: k, g: g }); }); });
    if (!grupos.length) return null;
    var maior = Math.max.apply(null, grupos.map(function (x) { return x.k.length; }));
    for (var i = 0; i < grupos.length; i++) {
      if (grupos[i].k.length !== maior) continue;
      var l = grupos[i].g.leitos.filter(function (x) { return x.num === num; })[0];
      if (l) return l.id;
    }
    return null;
  }

  // Lê as linhas da aba CENSO → { leitos: { bedId: {...} }, naoMapeados: [] }
  function parse(linhas, SETORES) {
    if (!Array.isArray(linhas) || !linhas.length) throw new Error('A aba do censo está vazia.');
    var h = -1, i;
    for (i = 0; i < Math.min(linhas.length, 40); i++) {
      var r0 = (linhas[i] || []).map(norm);
      if (r0.indexOf('LEITO') >= 0 && r0.some(function (c) { return c.indexOf('SITUACAO') === 0; })) { h = i; break; }
    }
    if (h < 0) throw new Error('Não encontrei o cabeçalho "LEITO / SITUAÇÃO" na aba CENSO.');
    var H = linhas[h].map(norm);
    var col = function (f) { for (var j = 0; j < H.length; j++) if (f(H[j])) return j; return -1; };
    var cLeito = col(function (x) { return x === 'LEITO'; }), cSit = col(function (x) { return x.indexOf('SITUACAO') === 0; }),
        cNome = col(function (x) { return x.indexOf('NOME') >= 0; }), cDiag = col(function (x) { return x.indexOf('DIAGNOSTICO') === 0; }),
        cOrig = col(function (x) { return x.indexOf('ORIGEM') === 0; }), cO2 = col(function (x) { return x.indexOf('RESPIRATORIA ATUAL') >= 0; }),
        cAdm = col(function (x) { return x.indexOf('DATA ADMISS') === 0; });
    var cSec = cLeito - 1;
    var leitos = {}, naoMapeados = [], secao = '';
    var txt = function (r, c) { return (c >= 0 && r[c] !== null && r[c] !== undefined) ? String(r[c]).trim() : ''; };
    for (i = h + 1; i < linhas.length; i++) {
      var r = linhas[i] || [];
      if (r.some(function (c) { return norm(c).indexOf('TABELA DO CENSO') >= 0; })) break;
      if (cSec >= 0 && txt(r, cSec)) secao = txt(r, cSec);
      var lv = txt(r, cLeito), num = parseInt(lv, 10);
      if (!lv || isNaN(num)) continue;
      var bedId = bedIdDoCenso(SETORES, secao, num);
      if (!bedId) { if (norm(secao).indexOf('UTI') !== 0) naoMapeados.push(secao.trim() + ' ' + lv); continue; }
      var sit = norm(txt(r, cSit)), nome = txt(r, cNome);
      var bloqueado = sit.indexOf('BLOQUEAD') === 0;
      var presente = !!nome && /[A-Za-zÀ-ú]{2}/.test(nome) &&
        !['LIVRE', 'BLOQUEAD', 'EM REGULACAO', 'ALTA', 'OBITO'].some(function (x) { return sit.indexOf(x) === 0; });
      // O NIR às vezes anota o isolamento junto ao nome (ex.: "FULANA ISO-CONTATO")
      var pac = presente ? nome.toUpperCase().replace(/\s+/g, ' ') : '', isolamento = '';
      var mi = pac.match(/\s*[-–(]*\s*ISO(?:LAMENTO)?\s*[-–:]?\s*(CONTATO|RESPIRAT\S*|GOT[IÍ]CULA\S*|AEROSS\S*|VIGIL\S*)\)?\s*$/);
      if (mi) { pac = pac.slice(0, mi.index).trim(); isolamento = /^VIGIL/.test(mi[1]) ? 'Vigilância' : /^CONTATO/.test(mi[1]) ? 'Contato' : 'Respiratório'; }
      leitos[bedId] = {
        situacao: txt(r, cSit), presente: presente, bloqueado: bloqueado, motivo: bloqueado ? nome.toUpperCase() : '',
        pac: pac, isolamento: isolamento,
        adm: presente ? dataDoCenso(cAdm >= 0 ? r[cAdm] : '') : '',
        procedencia: presente ? txt(r, cOrig).toUpperCase() : '',
        hd: '',   // hipótese diagnóstica NÃO é guardada (LGPD: dado sensível sem uso nos indicadores)
        o2: presente ? o2DoCenso(txt(r, cO2)) : '', o2Censo: presente ? txt(r, cO2) : ''
      };
    }
    if (!Object.keys(leitos).length) throw new Error('Nenhum leito do PS/CM foi reconhecido no censo.');
    var vistos = {};
    return { leitos: leitos, naoMapeados: naoMapeados.filter(function (x) { if (vistos[x]) return false; vistos[x] = 1; return true; }) };
  }

  // ── Paciente em dois leitos (o NIR "reserva" o leito de destino) ─────────
  // Mesmo nome (e mesma admissão, quando as duas têm data) em mais de um leito:
  // fica UM só. Vale o leito onde o paciente já está no app com a visita mais
  // recente; sem isso, o que estiver no app; sem isso, o primeiro do censo.
  // Os outros viram "reserva": sem paciente (não contam nem são admitidos).
  function ultimaVisitaDe(l) {
    if (!l) return '';
    var a = (l.ultimaRonda && l.ultimaRonda.data) || '', b = (l.ultimaVisita && l.ultimaVisita.data) || '';
    return a > b ? a : b;
  }
  function deduplicar(censoLeitos, leitosApp, beds) {
    var A = leitosApp || {}, out = {}, grupos = {}, ordem = {};
    beds.forEach(function (b, i) { ordem[b.id] = i; });
    Object.keys(censoLeitos).forEach(function (id) {
      out[id] = censoLeitos[id];
      var ce = censoLeitos[id];
      if (!ce || !ce.presente || !norm(ce.pac)) return;
      var k = norm(ce.pac);
      (grupos[k] = grupos[k] || []).push(id);
    });
    Object.keys(grupos).forEach(function (k) {
      var ids = grupos[k];
      if (ids.length < 2) return;
      // datas de admissão diferentes → pessoas diferentes com o mesmo nome
      var adms = ids.map(function (id) { return censoLeitos[id].adm; }).filter(Boolean);
      if (adms.length === ids.length && adms.some(function (a) { return a !== adms[0]; })) return;
      var nota = function (id) {
        var l = A[id], noApp = l && l.ocupado && norm(l.pac) === k;
        return [noApp ? 1 : 0, noApp ? ultimaVisitaDe(l) : '', -(ordem[id] === undefined ? 999 : ordem[id])];
      };
      var fica = ids.slice().sort(function (x, y) {
        var a = nota(x), b = nota(y);
        if (a[0] !== b[0]) return b[0] - a[0];
        if (a[1] !== b[1]) return a[1] < b[1] ? 1 : -1;
        return b[2] - a[2];
      })[0];
      ids.forEach(function (id) {
        if (id === fica) return;
        var ce = censoLeitos[id], r = {};
        for (var c in ce) r[c] = ce[c];
        r.presente = false; r.reserva = true; r.reservaDe = fica;
        r.situacao = 'RESERVA – paciente também no leito ' + fica;
        out[id] = r;
      });
    });
    return out;
  }

  // ── Pacientes-dia: pacientes presentes no censo, por setor ────────────────
  function contar(censoLeitos, beds, leitosApp) {
    censoLeitos = deduplicar(censoLeitos, leitosApp, beds);
    var porSetor = {}, leitos = [], total = 0;
    beds.forEach(function (b) {
      var ce = censoLeitos[b.id];
      if (!ce || !ce.presente) return;
      porSetor[b.setorId] = (porSetor[b.setorId] || 0) + 1;
      leitos.push(b.id); total++;
    });
    return { total: total, porSetor: porSetor, leitos: leitos };
  }

  // Pacientes do censo → { internacaoId: setorId }, ligando cada um à internação do app
  // (mesmo leito e mesmo nome/admissão, ou mesmo nome em outro leito). Quem ainda não
  // está no app entra como "nc_<NOME>" (conta como paciente-dia, sem histórico de ronda).
  function pacientesDoCenso(censoLeitos, leitosApp, beds) {
    censoLeitos = deduplicar(censoLeitos, leitosApp, beds);
    var A = leitosApp || {}, out = {}, usados = {};
    var app = [];
    beds.forEach(function (b) { var l = A[b.id]; if (l && l.ocupado && l.internacaoId) app.push({ bedId: b.id, nome: norm(l.pac), adm: l.adm, id: l.internacaoId }); });
    var pendentes = [];
    beds.forEach(function (b) {
      var ce = censoLeitos[b.id]; if (!ce || !ce.presente) return;
      var m = app.filter(function (p) { return p.bedId === b.id && !usados[p.id] && (p.nome === norm(ce.pac) || (ce.adm && p.adm === ce.adm)); })[0];
      if (m) { usados[m.id] = 1; out[m.id] = b.setorId; } else pendentes.push({ b: b, ce: ce });
    });
    pendentes.forEach(function (x) {
      var m = app.filter(function (p) { return !usados[p.id] && p.nome === norm(x.ce.pac); })[0];
      if (m) { usados[m.id] = 1; out[m.id] = x.b.setorId; } else out['nc_' + norm(x.ce.pac).replace(/[^A-Z0-9]+/g, '_')] = x.b.setorId;
    });
    return out;
  }

  // ── Plano de atualização do painel pelo censo (aplicado sem perguntar) ────
  // censoLeitos: resultado de parse().leitos · leitosApp: { bedId: doc do leito }
  // beds: leitosDoConfig() · o: { hoje, agora, por, uid(), nomeLeito(bedId), forcar }
  //
  // Regras:
  //  · mesmo leito e mesmo nome (ou mesma data de admissão) → mesmo paciente;
  //    se o NIR corrigiu o nome, só o nome é atualizado
  //  · paciente do app que aparece no censo em OUTRO leito → transferência interna
  //    (mantém a internação: ronda/busca ativa já feitas continuam valendo)
  //  · paciente do app que sumiu do censo → saída automática
  //  · paciente do censo que não está no app → admissão
  //  · leito sem linha no censo → não é tocado
  //  · trava: se o censo parecer incompleto, nada é aplicado (alerta)
  function planejar(censoLeitos, leitosApp, beds, o) {
    var C = deduplicar(censoLeitos || {}, leitosApp, beds), A = leitosApp || {};
    var setorDe = {}; beds.forEach(function (b) { setorDe[b.id] = b.setorId; });
    var nomeLeito = o.nomeLeito || function (id) { return id; };
    var appPac = [];
    beds.forEach(function (b) { var l = A[b.id]; if (l && l.ocupado) appPac.push({ bedId: b.id, doc: l, nome: norm(l.pac), usado: false, destino: '' }); });

    var final = {};
    // 1) mesmo leito
    beds.forEach(function (b) {
      var ce = C[b.id]; if (!ce || !ce.presente) return;
      var ap = appPac.filter(function (p) { return p.bedId === b.id && !p.usado; })[0];
      if (ap && (ap.nome === norm(ce.pac) || (ce.adm && ap.doc.adm === ce.adm))) {
        ap.usado = true; ap.destino = b.id;
        final[b.id] = { tipo: ap.nome === norm(ce.pac) ? 'manter' : 'renomear', ap: ap, ce: ce };
      }
    });
    // 2) transferência (mesmo nome em outro leito) ou admissão
    beds.forEach(function (b) {
      var ce = C[b.id]; if (!ce || !ce.presente || final[b.id]) return;
      var ap = appPac.filter(function (p) { return !p.usado && p.nome === norm(ce.pac) && p.bedId !== b.id; })[0];
      if (ap) { ap.usado = true; ap.destino = b.id; final[b.id] = { tipo: 'transf', ap: ap, ce: ce }; }
      else final[b.id] = { tipo: 'admitir', ce: ce };
    });

    var docs = {}, movs = { saida: [], transferencia: [], bloqueio: [], admissao: [] };
    var resumo = { admissoes: 0, saidas: 0, transferencias: 0, renomeados: 0, bloqueados: 0, liberados: 0, mantidos: 0 };
    var semBloq = { bloqueado: false, bloqueadoMotivo: '', bloqueadoDesde: '', bloqueadoPor: '' };
    var copia = function (x) { return JSON.parse(JSON.stringify(x)); };
    var vazio = function (l, bedId, extra) {
      var d = { ocupado: false, setor: setorDe[bedId] || l.setor || '', bloqueado: !!l.bloqueado, bloqueadoMotivo: l.bloqueadoMotivo || '',
                bloqueadoDesde: l.bloqueadoDesde || '', bloqueadoPor: l.bloqueadoPor || '' };
      for (var k in (extra || {})) d[k] = extra[k];
      return d;
    };

    beds.forEach(function (b) {
      var ce = C[b.id], old = A[b.id] || { ocupado: false }, f = final[b.id];
      var ocupante = old.ocupado ? appPac.filter(function (p) { return p.bedId === b.id; })[0] : null;
      // ocupante antigo que não ficou neste leito: saiu (se não foi transferido)
      var saiu = ocupante && !(f && f.ap === ocupante) && (ce || ocupante.usado);
      if (saiu && !ocupante.usado) {
        movs.saida.push({ tipo: 'saida', subtipo: ce && ce.reserva ? 'Duplicado no censo (reserva de leito) – mantido em ' + nomeLeito(ce.reservaDe)
            : 'Atualização pelo censo' + (ce && ce.situacao ? ' (' + ce.situacao + ')' : ''),
          bedId: b.id, setor: b.setorId, pac: old.pac, internacaoId: old.internacaoId || '', data: o.hoje, fonte: 'censo' });
        resumo.saidas++;
      }
      var doc = null;
      if (f && f.tipo === 'manter') { resumo.mantidos++; return; }
      if (f && f.tipo === 'renomear') {
        doc = copia(old); doc.pac = f.ce.pac; doc.editadoEm = o.agora; doc.editadoPor = o.por + ' (nome corrigido pelo censo)';
        resumo.renomeados++;
      } else if (f && f.tipo === 'transf') {
        doc = copia(f.ap.doc); doc.setor = b.setorId; doc.transferidoDe = f.ap.bedId; doc.transferidoEm = o.agora;
        for (var k in semBloq) doc[k] = semBloq[k];
        delete doc.ultimaSaida;
        if (f.ce.pac && norm(f.ce.pac) !== norm(doc.pac)) doc.pac = f.ce.pac;
        movs.transferencia.push({ tipo: 'transferencia', bedId: b.id, de: f.ap.bedId, para: b.id, setor: b.setorId, pac: doc.pac,
          internacaoId: doc.internacaoId || '', data: o.hoje, fonte: 'censo' });
        resumo.transferencias++;
      } else if (f && f.tipo === 'admitir') {
        var ce2 = f.ce;
        doc = { ocupado: true, setor: b.setorId, pac: ce2.pac, adm: ce2.adm || o.hoje, procedencia: ce2.procedencia || '', hd: ce2.hd || '',
                alergia: '', isolamento: ce2.isolamento || 'Não', disp: { o2: ce2.o2 || '' },
                internacaoId: o.uid(), admEm: o.agora, admPor: o.por, fonte: 'censo' };
        for (var k2 in semBloq) doc[k2] = semBloq[k2];
        movs.admissao.push({ tipo: 'admissao', bedId: b.id, setor: b.setorId, pac: doc.pac, data: doc.adm, internacaoId: doc.internacaoId, fonte: 'censo' });
        resumo.admissoes++;
      } else if (ce || (ocupante && ocupante.usado)) {
        // leito fica vago (sem paciente no censo, ou o paciente foi para outro leito)
        var mudaBloq = ce && (ce.bloqueado ? !old.bloqueado : !!old.bloqueado);
        if (!old.ocupado && !mudaBloq) return;          // já vago e sem mudança de bloqueio
        var extra = {};
        if (ocupante) extra.ultimaSaida = { pac: old.pac, data: o.hoje, em: o.agora,
          tipo: ocupante.usado ? 'Transferência interna → ' + nomeLeito(ocupante.destino) : (ce && ce.reserva ? 'Duplicado no censo (reserva de leito)' : 'Atualização pelo censo' + (ce && ce.situacao ? ' (' + ce.situacao + ')' : '')) };
        else if (old.ultimaSaida) extra.ultimaSaida = old.ultimaSaida;
        doc = vazio(old, b.id, extra);
        if (ce && ce.bloqueado && !old.bloqueado) {
          doc.bloqueado = true; doc.bloqueadoMotivo = ce.motivo || ''; doc.bloqueadoDesde = o.hoje; doc.bloqueadoPor = o.por;
          movs.bloqueio.push({ tipo: 'bloquear', bedId: b.id, setor: b.setorId, data: o.hoje, motivo: doc.bloqueadoMotivo, fonte: 'censo' });
          resumo.bloqueados++;
        } else if (ce && !ce.bloqueado && old.bloqueado) {
          for (var k3 in semBloq) doc[k3] = semBloq[k3];
          movs.bloqueio.push({ tipo: 'liberar', bedId: b.id, setor: b.setorId, data: o.hoje, fonte: 'censo' });
          resumo.liberados++;
        }
      }
      if (doc) docs[b.id] = doc;
    });

    var listaMovs = movs.saida.concat(movs.transferencia, movs.bloqueio, movs.admissao);
    var plano = { docs: docs, movs: listaMovs, resumo: resumo, alerta: '' };

    // Trava de segurança: censo incompleto ou saída em massa → não aplica nada
    var reconhecidos = beds.filter(function (b) { return C[b.id]; }).length;
    if (!o.forcar) {
      if (reconhecidos < beds.length * 0.5)
        plano.alerta = 'O censo reconheceu só ' + reconhecidos + ' de ' + beds.length + ' leitos. Pode estar incompleto ou em edição.';
      else if (appPac.length >= 6 && resumo.saidas > appPac.length * 0.5)
        plano.alerta = 'O censo daria saída a ' + resumo.saidas + ' de ' + appPac.length + ' pacientes de uma vez. Pode estar incompleto ou em edição.';
    }
    if (plano.alerta) { plano.docs = {}; plano.movs = []; }
    return plano;
  }

  function textoResumo(r) {
    var p = [];
    if (r.admissoes) p.push(r.admissoes + ' admissão(ões)');
    if (r.saidas) p.push(r.saidas + ' saída(s)');
    if (r.transferencias) p.push(r.transferencias + ' transferência(s)');
    if (r.renomeados) p.push(r.renomeados + ' nome(s) corrigido(s)');
    if (r.bloqueados) p.push(r.bloqueados + ' leito(s) bloqueado(s)');
    if (r.liberados) p.push(r.liberados + ' leito(s) liberado(s)');
    return p.length ? p.join(', ') : 'nenhuma alteração (painel igual ao censo)';
  }

  return { norm: norm, leitosDoConfig: leitosDoConfig, dataDoCenso: dataDoCenso, o2DoCenso: o2DoCenso, bedIdDoCenso: bedIdDoCenso,
           parse: parse, deduplicar: deduplicar, contar: contar, pacientesDoCenso: pacientesDoCenso, planejar: planejar, textoResumo: textoResumo };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CensoCore;
