// tools/terrain-comparacao-resumo.mjs
// -----------------------------------------------------------------------------
// Tabela da E8.2 a partir dos relatórios do laboratório.
//
//   node tools/terrain-comparacao-resumo.mjs docs/evidencias/etapa8/comparacao-*.json
//
// Mesma convenção da seção 12.3 do plano: cada célula é a FAIXA mínimo–máximo
// entre as três passagens de um cenário, e cada extremo é o percentil daquela
// passagem -- não um percentil agregado. Média de FPS não aparece: ela sozinha
// não aprova nada (seção 8.2).
// -----------------------------------------------------------------------------

import fs from 'node:fs';

const resumo = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const faixa = (xs, casas = 1) => {
  const v = xs.filter(x => x != null && Number.isFinite(x));
  if (!v.length) return '—';
  const [a, b] = [Math.min(...v), Math.max(...v)].map(x => x.toFixed(casas).replace('.', ','));
  return a === b ? a : `${a}–${b}`;
};
const cobertura = (r) => r.path === 'tiled' ? r.relief?.firstCoverageMs : r.measurements?.loads?.[0]?.firstCoverageMs;

const linhas = [], agregado = {};
for (const [caminho, info] of Object.entries(resumo.caminhos)) {
  if (!info.arquivo) { linhas.push(`${caminho}: sem relatório (${info.status})`); continue; }
  const rel = JSON.parse(fs.readFileSync(info.arquivo, 'utf8'));
  const medidos = rel.results.filter(r => r.status === 'measured');
  agregado[caminho] = { passagens: medidos.length, falhas: rel.results.length - medidos.length,
    visibilidadeValida: medidos.every(r => r.validVisibility) };
  for (const id of [...new Set(medidos.map(r => r.scenario.id))]) {
    const rs = medidos.filter(r => r.scenario.id === id);
    const m = k => rs.map(r => r.measurements.metrics[k]);
    linhas.push({ caminho, cenario: id,
      coberturaMs: faixa(rs.map(cobertura), 0),
      intervaloP95: faixa(m('frameIntervalMs').map(x => x?.p95)),
      intervaloP99: faixa(m('frameIntervalMs').map(x => x?.p99)),
      intervaloMax: faixa(m('frameIntervalMs').map(x => x?.max), 0),
      interacaoP95: faixa(m('interactionFrameIntervalMs').map(x => x?.p95)),
      gpuP95: faixa(m('gpuBlockMs').map(x => x?.p95), 2),
      submitP95: faixa(m('renderSubmitMs').map(x => x?.p95), 2),
      selecaoP95: faixa(m('selectionMs').map(x => x?.p95), 2),
      uploadP95: faixa(m('uploadDispatchMs').map(x => x?.p95), 2),
      tarefaLongaMax: faixa(m('pageLongTaskMs').map(x => x?.max), 0),
      triangulosP50: faixa(m('drawTriangles').map(x => x?.p50), 0),
    });
  }
}
console.log(`GPU: ${resumo.gpu}\n`);
console.log(JSON.stringify(agregado, null, 1));
const col = ['caminho', 'cenario', 'coberturaMs', 'intervaloP95', 'intervaloP99', 'intervaloMax', 'interacaoP95',
  'gpuP95', 'submitP95', 'selecaoP95', 'uploadP95', 'tarefaLongaMax', 'triangulosP50'];
console.log('\n| ' + col.join(' | ') + ' |\n|' + col.map(() => '---').join('|') + '|');
for (const l of linhas) console.log(typeof l === 'string' ? l : '| ' + col.map(c => l[c]).join(' | ') + ' |');
