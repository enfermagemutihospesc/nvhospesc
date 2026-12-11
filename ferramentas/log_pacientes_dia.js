// LOG DE PACIENTES-DIA – colar no Console do navegador (F12) com o app aberto e logado.
// Outro mês: antes, rode  LOG_MES = '2026-10'
// Gera e baixa "log_pacientes_dia_AAAA-MM.json". Pacientes aparecem só com iniciais.
(async (MES) => {
  const de = MES + '-01', ate = addDias(addDias(MES + '-28', 4).slice(0, 7) + '-01', -1);
  const ini = s => String(s || '').trim().split(/\s+/).filter(w => w.length > 2 || w === w.toUpperCase()).map(w => w[0]).join('').toUpperCase();
  const N = s => CensoCore.norm(s);
  console.log('Lendo dados de ' + de + ' a ' + ate + '...');
  const [ocups, pdias, rondas, antes, visitas, movs] = await Promise.all([
    Store.range('nsp_ocupacao', 'data', de, ate), Store.range('nsp_pacdia', 'data', de, ate),
    Store.range('ccih_rondas', 'data', de, ate), Store.range('ccih_rondas', 'data', addDias(de, -60), addDias(de, -1)),
    Store.range('nsp_visitas', 'data', de, ate), Store.range('nsp_movimentos', 'data', addDias(de, -60), ate)
  ]);
  // nome e leito de cada internação (para detectar duplicados e conferir)
  const info = {};
  const guarda = (id, pac, bedId, data) => { if (!id) return; const x = info[id] = info[id] || { nome: '', leitos: {} }; if (pac) x.nome = pac; if (bedId) x.leitos[bedId] = data || 1; };
  antes.concat(rondas, visitas).forEach(r => guarda(r.internacaoId, r.pac, r.bedId, r.data));
  movs.forEach(m => guarda(m.internacaoId, m.pac, m.para || m.bedId, m.data));
  Object.entries(LEITOS || {}).forEach(([b, l]) => { if (l && l.internacaoId) guarda(l.internacaoId, l.pac, b); });
  const saidaDe = {}, admDe = {};
  movs.forEach(m => { if (m.tipo === 'saida' && m.internacaoId) saidaDe[m.internacaoId] = m.data; if (m.tipo === 'admissao' && m.internacaoId) admDe[m.internacaoId] = m.data; });

  const setores = CFG.SETORES.map(s => s.id), resumo = [], detalhes = {}, alertas = [];
  const visDia = {}; visitas.forEach(v => { (visDia[v.data] = visDia[v.data] || new Set()).add(v.internacaoId); });
  const todasRondas = antes.concat(rondas);
  const nomes = await _nomesInternacoes(de, ate);
  // mesmo cálculo da tela de indicadores (com duplicados descontados e fins de semana preenchidos)
  const T = _calcCCIH(rondas, ocups, pdias, de, ate, 'todos', antes, nomes);
  const TS = {}; setores.forEach(s => { TS[s] = _calcCCIH(rondas, ocups, pdias, de, ate, s, antes, nomes); });
  const vistoEm = {};   // id -> dias presentes
  for (let d = de; d <= ate && d <= hojeISO(); d = addDias(d, 1)) {
    const rD = rondas.filter(r => r.data === d);
    const D = T.porDia.find(x => x.data === d) || { pacDia: 0, herdados: 0, semInfo: 0, fonte: 'sem registro' };
    const porSetor = {}; setores.forEach(s => { const x = TS[s].porDia.find(y => y.data === d); porSetor[s] = x ? x.pacDia : 0; });
    const pd = pdias.find(p => p.data === d), oc = ocups.find(o => o.data === d);
    const painel = (oc && oc.pacientes) || {}, comRonda = {}; rD.forEach(r => { comRonda[r.internacaoId] = r.setor; });
    const ids = Array.from(new Set(Object.keys(pd && pd.pacientes ? pd.pacientes : painel).concat(pd && pd.pacientes ? [] : Object.keys(comRonda))));
    const lista = ids.map(id => {
      const nome = (info[id] && info[id].nome) || (id.indexOf('nc_') === 0 ? id.slice(3).replace(/_/g, ' ') : '');
      (vistoEm[id] = vistoEm[id] || []).push(d);
      return { id: id.indexOf('nc_') === 0 ? 'nc_' + ini(nome) : id, iniciais: ini(nome), setor: comRonda[id] || (pd && pd.pacientes ? pd.pacientes[id] : painel[id]),
               origem: [painel[id] ? 'painel' : '', pd && pd.pacientes && pd.pacientes[id] ? 'censo17h' : '', comRonda[id] ? 'ronda' : ''].filter(Boolean).join('+'),
               nsp: visDia[d] && visDia[d].has(id) ? 'sim' : '', _n: N(nome) };
    });
    // alertas do dia
    const porNome = {}; lista.forEach(p => { if (p._n) (porNome[p._n] = porNome[p._n] || []).push(p); });
    Object.values(porNome).forEach(g => { if (g.length > 1) alertas.push({ data: d, tipo: 'mesmo nome com 2+ internações', iniciais: g[0].iniciais, ids: g.map(x => x.id), setores: g.map(x => x.setor) }); });
    lista.forEach(p => {
      const s = saidaDe[p.id];
      if (s && s < d) alertas.push({ data: d, tipo: 'contado depois da saída', iniciais: p.iniciais, id: p.id, saida: s });
      if (!p.setor) alertas.push({ data: d, tipo: 'sem setor', iniciais: p.iniciais, id: p.id });
    });
    if (!ids.length) alertas.push({ data: d, tipo: 'dia sem nenhum registro (nem painel, nem ronda, nem censo 17h)' + (D.fonte === 'interpolado' ? ' – preenchido pelo app' : ' – NÃO contado') });
    resumo.push({ data: d, fonte: ({ oficial: 'censo 17h', oficial_contagem: 'censo 17h (só contagem)', estimado: 'estimado (painel+ronda)', interpolado: 'preenchido (antes/depois)' })[D.fonte] || 'SEM REGISTRO',
                  pacientes_dia: D.pacDia, ...porSetor, registros_brutos: ids.length, painel: Object.keys(painel).length, rondas: rD.length, buscas_nsp: visDia[d] ? visDia[d].size : 0,
                  herdados: D.herdados, sem_info: D.semInfo, censo17h_total: pd ? pd.total : '' });
    detalhes[d] = lista.map(({ _n, ...x }) => x);
  }
  // pacientes com "buracos" (some e volta)
  Object.entries(vistoEm).forEach(([id, dias]) => {
    for (let i = 1; i < dias.length; i++) if (addDias(dias[i - 1], 1) !== dias[i])
      alertas.push({ data: dias[i], tipo: 'paciente sumiu e voltou', iniciais: ini((info[id] && info[id].nome) || ''), id, ausente_de: addDias(dias[i - 1], 1), ate: addDias(dias[i], -1) });
  });
  const tot = T.pacDia;
  const out = { mes: MES, gerado_em: new Date().toISOString(), por: usuarioEmail, total_pacientes_dia: tot, dias: resumo.length,
                setores: CFG.SETORES.map(s => s.id + '=' + s.nome), resumo, alertas, detalhes };
  console.table(resumo);
  console.log('Total de pacientes-dia: ' + tot + ' · alertas: ' + alertas.length);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
  a.download = 'log_pacientes_dia_' + MES + '.json'; document.body.appendChild(a); a.click(); a.remove();
  return 'Arquivo log_pacientes_dia_' + MES + '.json baixado.';
})(window.LOG_MES || addDias(hojeISO().slice(0, 7) + '-01', -1).slice(0, 7));   // padrão: mês anterior
