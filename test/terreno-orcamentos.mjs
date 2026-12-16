// test/terreno-orcamentos.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terreno-orcamentos.mjs
//
// OS QUATRO ORÇAMENTOS DO RECORTE 3D, E A RELAÇÃO ENTRE ELES. (25/09/2026)
//
// Relato: "o modelo 3D fica constantemente modificando e atualizando os tiles,
// deixando blocos sem definição e inconstantes". Medido com a câmera PARADA
// sobre São Paulo, o conjunto desenhado oscilava entre 2 e 28 tiles com
// período de ~2 s, indefinidamente.
//
// Três dos quatro orçamentos estavam em desacordo, e cada desacordo produzia
// uma forma de recuo forçado:
//
//   teto de ENTRADAS na GPU     32  <  maxDraw 40   -> upload lançava
//   teto de DESENHO             40  =  o que a vista queria -> recuo todo quadro
//   teto de PEDIDOS EM VOO       8  <<  ~60 desejados -> sempre faltava alguém
//
// Este arquivo não afirma valores: afirma as RELAÇÕES que precisam valer, e é
// por isso que ele existe -- um número sozinho não diz se o conjunto fecha.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RESOURCE_LIMITS, MAX_ENTRADAS_GPU, CUSTO_TIPICO_DO_TILE_GPU } from "../src/terrain/resources/memory.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const ler = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

const cena = ler("../src/terrain/adapters/tiledScene.ts");
const escalonador = ler("../src/terrain/pipeline/scheduler.ts");
const num = (re, txt) => Number(re.exec(txt)?.[1]);

const maxDraw = num(/maxDraw:LOW_MEMORY\?\d+:(\d+),maxPending/, cena);
const maxPending = num(/maxPending:(\d+)/, cena);
const concorrencia = num(/concurrency:\s*(\d+)/, escalonador);
const filaLimite = num(/queueLimit:\s*(\d+)/, escalonador);

console.log("\nas relações entre os orçamentos");

ok("A GPU COMPORTA UMA TRANSIÇÃO INTEIRA: cobertura velha e nova juntas", () => {
  // Enquanto a cobertura nova não fecha, a antiga continua desenhada. O pico é
  // 2·maxDraw, e era exatamente aí que o teto de 32 entradas estourava.
  assert.ok(Number.isFinite(maxDraw) && maxDraw > 0, "maxDraw sumiu de tiledScene.ts");
  assert.ok(MAX_ENTRADAS_GPU >= 2 * maxDraw,
    `${MAX_ENTRADAS_GPU} entradas não comportam a transição de ${maxDraw} tiles`);
});

ok("e comporta em BYTES, que é quem deveria mandar", () => {
  // Metade do orçamento para o terreno; a outra metade é a reserva que
  // fittingQuality já assume. Custo medido: 0,94 MiB por tile.
  const pico = 2 * maxDraw * CUSTO_TIPICO_DO_TILE_GPU;
  assert.ok(pico <= RESOURCE_LIMITS.gpuBytes / 2,
    `pico de ${(pico / 1048576).toFixed(0)} MiB passa da metade de ${(RESOURCE_LIMITS.gpuBytes / 1048576)} MiB`);
});

ok("o teto de entradas NÃO é o limite: quem limita é o byte", () => {
  // Um teto de contagem que barra antes dos bytes é um limite escondido, e foi
  // o que fez o upload lançar com 230 MiB livres.
  assert.ok(MAX_ENTRADAS_GPU * CUSTO_TIPICO_DO_TILE_GPU >= RESOURCE_LIMITS.gpuBytes,
    "a contagem de entradas voltou a barrar antes do orçamento de bytes");
});

ok("HÁ PEDIDO EM VOO SUFICIENTE para não deixar buraco permanente", () => {
  // Com 8 em voo contra ~60 desejados havia sempre um descendente faltando, e
  // o ancestral era desenhado sozinho. Medido: com 16 o conjunto para de
  // mudar (trocasDeNivel congelado) e chega aos 64 tiles do orçamento.
  assert.ok(maxPending > concorrencia,
    `${maxPending} em voo não cobre nem a concorrência de ${concorrencia}: a fila fica ociosa`);
  assert.ok(maxPending >= 2 * concorrencia,
    `${maxPending} em voo: um trabalho que termina não tem sucessor pronto`);
});

ok("e a fila do escalonador comporta o que o gerente despacha", () => {
  // Com queueLimit apertado o excesso virava 'Fila de terreno cheia', que o
  // gerente registra como FALHA com espera -- e a falha derruba o refinamento.
  assert.ok(filaLimite >= 4 * maxPending,
    `fila de ${filaLimite} contra ${maxPending} em voo por vista: transborda`);
});

ok("as três qualidades mudam o critério que DECIDE, e o teto cabe na GPU", () => {
  // Até 26/09/2026 este teste exigia medio == detalhe no teto e separava as
  // qualidades só pelo targetSSE. Mas o erro do Terrarium é constante entre
  // níveis (D2): o SSE não escolhe nível, quem escolhe é a pegada em pixels
  // (minFootprint). Com a pegada igual nos três, "Detalhe" e "Médio"
  // desenhavam o mesmo recorte -- e o teste protegia exatamente esse defeito.
  const tabela = cena.slice(cena.indexOf("const orcamento={leve:"));
  const campo = (q, nome) => num(new RegExp(`${q}:\\{[^}]*${nome}:(?:LOW_MEMORY\\?\\d+:)?(\\d+)`), tabela);
  const pegada = ["leve", "medio", "detalhe"].map((q) => campo(q, "minFootprint"));
  assert.ok(pegada[0] > pegada[1] && pegada[1] > pegada[2], `pegadas ${pegada}: não separam as qualidades`);
  const teto = ["leve", "medio", "detalhe"].map((q) => campo(q, "maxDraw"));
  assert.ok(teto[0] < teto[1] && teto[1] <= teto[2], `tetos ${teto}: leve deixou de ser o econômico`);
  // Pico de uma troca: cobertura antiga + nova residentes juntas (2·maxDraw),
  // e um quarto da GPU livre para análise, rampa e o resto.
  assert.ok(2 * teto[2] * CUSTO_TIPICO_DO_TILE_GPU <= RESOURCE_LIMITS.gpuBytes * 0.75,
    `detalhe com ${teto[2]} tiles passa de 3/4 da GPU no pico de troca`);
  assert.ok(teto[2] <= MAX_ENTRADAS_GPU / 2, "o teto da tabela passou do que a GPU comporta");
});

console.log(`\n  ${n} verificações dos orçamentos do recorte\n`);
