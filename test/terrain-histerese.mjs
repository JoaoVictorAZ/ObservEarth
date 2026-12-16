// test/terrain-histerese.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-histerese.mjs
//
// E5.4 — "menos alternância entre níveis e menos pedidos descartados durante
// movimentos rápidos; medir quantidade de trocas por percurso".
//
// O guia pede uma MEDIÇÃO, e não uma opção ligada. É o tipo de melhoria que
// qualquer implementação parece ter: coloca-se um fator, a tela fica um pouco
// diferente, e ninguém consegue dizer se melhorou. Aqui o percurso de câmera é
// fixo, o critério é contado, e os dois números aparecem lado a lado.
//
// O percurso é escolhido para ser o caso ruim: a câmera atravessa a distância
// em que o critério de refinamento cruza o limiar, ida e volta, com passos
// pequenos. É exatamente onde um limiar único produz uma troca por quadro.
//
// O QUE ESTE TESTE NÃO AFIRMA: que a qualidade está calibrada. O erro
// geométrico declarado do Terrarium é constante entre níveis (D2), então quem
// decide o corte é a pegada horizontal, não o erro. A histerese vale sobre o
// critério que de fato decide — e dizer "24 pixels de erro" continuaria falso.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { SyntheticSource } from "../src/terrain/sources/synthetic.ts";
import { TerrainTree } from "../src/terrain/core/tree.ts";
import { selectTerrain } from "../src/terrain/core/selection.ts";
import { WORLD_METERS } from "../src/terrain/core/spatial.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

const fonte = new SyntheticSource({ maxLevel: 6 });

/** Câmera em perspectiva olhando o centro, a `altura` metros de distância. */
const vista = (altura) => ({
  viewId: "percurso", frame: 1, datasetGeneration: 0, origin: [0, 0, 0],
  cameraPosition: [0, 0, altura], cameraDirection: [0, 0, -1],
  viewport: [800, 600], projection: { kind: "perspective", fovYRadians: Math.PI / 4 },
  frustumPlanes: [], exaggeration: 1,
});

/**
 * Roda um percurso de câmera e conta quantas vezes o nível desenhado mudou.
 *
 * Todos os tiles estão prontos: o que se mede é a DECISÃO, sem a interferência
 * de carregamento. Um tile que ainda não chegou também produz troca de nível, e
 * misturar as duas causas tornaria o número inútil para comparar.
 */
function percurso(opcoes, alturas) {
  const arvore = new TerrainTree(fonte, 400);
  const pronto = () => "ready";
  let anterior = [], trocas = 0, nivelAnterior = -1;
  const niveis = [];
  for (const h of alturas) {
    const sel = selectTerrain(arvore, [vista(h)], pronto, anterior, opcoes);
    anterior = sel.draw;
    const nivel = sel.draw.reduce((z, t) => Math.max(z, t.id.z), 0);
    niveis.push(nivel);
    if (sel.draw.length && nivel !== nivelAnterior) { if (nivelAnterior >= 0) trocas++; nivelAnterior = nivel; }
  }
  return { trocas, niveis };
}

/**
 * O PERCURSO RUIM: vai e volta em torno de uma distância de transição.
 *
 * Oscilação de ±3% sobre a altura em que o critério troca de lado. É pequena de
 * propósito: é a ordem de grandeza do tremor de quem segura o mouse, e nenhum
 * usuário considera isso "mudar de posição".
 */
function vaiEVolta(centro, voltas = 12, passos = 8) {
  const saida = [];
  for (let v = 0; v < voltas; v++) {
    for (let k = 0; k < passos; k++) {
      saida.push(centro * (1 + 0.03 * Math.sin(2 * Math.PI * (v * passos + k) / passos)));
    }
  }
  return saida;
}

const BASE = { maxVisits: 400, maxDraw: 24, targetSSE: 24, minFootprint: 64 };

console.log("\na folga entre entrar e sair de um nível");

/**
 * A ALTURA EM QUE O CRITÉRIO TROCA DE LADO, achada por sondagem fina.
 *
 * Chutar uma altura "perto da transição" não serve: entre dois níveis há um
 * fator 2 de distância, e uma oscilação de 3% num ponto qualquer dessa faixa
 * não cruza nada. O percurso só mede alguma coisa EM CIMA da transição, então
 * ela é procurada antes, com um quadro por sondagem.
 */
function alturaDeTransicao() {
  let anterior = null;
  for (let e = 8; e <= 14; e += 0.02) {
    const h = WORLD_METERS / 2 ** e;
    const arvore = new TerrainTree(fonte, 400);
    const sel = selectTerrain(arvore, [vista(h)], () => "ready", [], { ...BASE, histerese: 1 });
    const nivel = sel.draw.reduce((z, t) => Math.max(z, t.id.z), 0);
    if (anterior !== null && nivel !== anterior.nivel) return { centro: (h + anterior.h) / 2, de: anterior.nivel, para: nivel, e };
    anterior = { h, nivel };
  }
  return null;
}

ok("a histerese reduz as trocas no percurso de referência", () => {
  const t = alturaDeTransicao();
  assert.ok(t, "não achei transição de nível na faixa varrida — o teste não mediria nada");

  const caminho = vaiEVolta(t.centro);
  const sem = percurso({ ...BASE, histerese: 1 }, caminho);
  const com = percurso({ ...BASE, histerese: 1.6 }, caminho);
  console.log(`      transição nível ${t.de}→${t.para} em 2^${t.e.toFixed(2)}`
    + ` · ${caminho.length} quadros: ${sem.trocas} trocas sem histerese, ${com.trocas} com`);
  assert.ok(sem.trocas > 0, "o percurso não provocou troca nenhuma nem sem histerese");
  assert.ok(com.trocas < sem.trocas,
    `a histerese não reduziu as trocas: ${com.trocas} contra ${sem.trocas}`);
});

ok("a folga não impede a troca quando a câmera realmente se move", () => {
  // O risco do outro lado: uma histerese generosa demais congela o nível e o
  // relevo deixa de refinar ao aproximar de verdade. Aqui a câmera desce uma
  // ordem de grandeza, e o nível TEM que acompanhar.
  const alturas = [];
  for (let k = 0; k <= 40; k++) alturas.push(WORLD_METERS / 2 ** (8 + 6 * k / 40));
  const com = percurso({ ...BASE, histerese: 1.6 }, alturas);
  const primeiro = com.niveis[0], ultimo = com.niveis[com.niveis.length - 1];
  assert.ok(ultimo > primeiro,
    `o nível não acompanhou a aproximação: ${primeiro} → ${ultimo}`);
});

console.log("\nqualidade temporária durante o movimento");

ok("qualidade acima de 1 pede menos detalhe na mesma posição", () => {
  const altura = WORLD_METERS / 2 ** 11;
  const normal = percurso({ ...BASE, qualidade: 1 }, [altura, altura]);
  const movendo = percurso({ ...BASE, qualidade: 4 }, [altura, altura]);
  const nivelNormal = normal.niveis[normal.niveis.length - 1];
  const nivelMovendo = movendo.niveis[movendo.niveis.length - 1];
  console.log(`      parada: nível ${nivelNormal} · em movimento: nível ${nivelMovendo}`);
  assert.ok(nivelMovendo <= nivelNormal,
    `em movimento pediu MAIS detalhe: ${nivelMovendo} contra ${nivelNormal}`);
});

ok("qualidade 1 é o padrão, e ausente não muda nada", () => {
  // Os testes de seleção anteriores à E5.4 medem o comportamento sem folga
  // nenhuma. Mudar o padrão mudaria em silêncio o que eles afirmam.
  const altura = WORLD_METERS / 2 ** 11;
  const semCampo = percurso({ ...BASE }, [altura, altura, altura]);
  const comUm = percurso({ ...BASE, histerese: 1, qualidade: 1 }, [altura, altura, altura]);
  assert.deepEqual(semCampo.niveis, comUm.niveis, "o padrão deixou de ser neutro");
});

ok("valor abaixo de 1 não inverte a regra", () => {
  // Um fator menor que 1 significaria "refine mais cedo e pare mais tarde", que
  // é o oposto de histerese e produziria oscilação pior que a original.
  const altura = WORLD_METERS / 2 ** 11;
  const absurdo = percurso({ ...BASE, histerese: 0.1, qualidade: 0.01 }, [altura, altura]);
  const neutro = percurso({ ...BASE, histerese: 1, qualidade: 1 }, [altura, altura]);
  assert.deepEqual(absurdo.niveis, neutro.niveis, "um fator inválido passou a ter efeito");
});

ok("com histerese, a qualidade de produção não derruba quem já estava refinado", () => {
  // O RISCO QUE SÓ APARECE MEDINDO.
  //
  // Como o erro geométrico é constante entre níveis (D2), o refinamento não é
  // gradual: a árvore passa do nível 0 ao máximo de uma vez. Um fator grande
  // demais não reduz "um pouco" o detalhe durante o movimento — ele apaga o
  // relevo inteiro enquanto a câmera anda, que é pior que a oscilação que a
  // etapa veio corrigir.
  // O movimento SEMPRE começa de uma vista assentada: é esse o estado que a
  // folga tem que preservar. Medir a partir do zero mediria outra coisa — se a
  // qualidade reduzida deixa REFINAR do nada, que não é a pergunta.
  const QUALIDADE = 1.5;   // o valor de produção, em `tiledScene.ts`
  const quedas = [];
  for (let e = 9.5; e <= 13; e += 0.5) {
    const altura = WORLD_METERS / 2 ** e;
    const arvore = new TerrainTree(fonte, 400);
    const pronto = () => "ready";
    const parado = selectTerrain(arvore, [vista(altura)], pronto, [], { ...BASE, histerese: 1.6, qualidade: 1 });
    const movendo = selectTerrain(arvore, [vista(altura)], pronto, parado.draw, { ...BASE, histerese: 1.6, qualidade: QUALIDADE });
    const a = parado.draw.reduce((z, t) => Math.max(z, t.id.z), 0);
    const b = movendo.draw.reduce((z, t) => Math.max(z, t.id.z), 0);
    if (a > 0 && b === 0) quedas.push(`2^${e}`);
  }
  assert.deepEqual(quedas, [],
    `em ${quedas.join(", ")} a qualidade ${QUALIDADE} apagou o relevo em vez de reduzi-lo`);
});

console.log(`\n  ${n} verificacoes de histerese\n`);
