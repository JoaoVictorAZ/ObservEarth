// test/paridade-motores.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/paridade-motores.mjs
//
// O QUE O GLOBO FAZ, O MAPA PLANO TAMBÉM FAZ.
//
// O relato foi: "todos os efeitos e filtros devem ser funcionais tanto para 3D
// quanto 2D plano". O defeito não era visível: o painel oferecia o mesmo
// controle nos dois modos, e no mapa plano ele simplesmente não chegava a
// lugar nenhum -- um interruptor que não faz nada é pior que um ausente,
// porque afirma uma capacidade.
//
// Este teste compara a API PÚBLICA dos dois motores. Ele falha quando alguém
// acrescenta uma capacidade ao globo e esquece o mapa -- que foi exatamente
// como as diferenças apareceram.
//
// AS EXCEÇÕES SÃO DECLARADAS, e cada uma tem motivo geométrico: o que depende
// de uma superfície levantada acima da esfera não existe num plano.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { marcadorDeExtremo, CORES_DO_EXTREMO, legendaDe, codigoDoTipo } from "../src/marcadores/glifos.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

const globo = readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
const glsl = readFileSync(new URL("../src/marcadores/glsl.ts", import.meta.url), "utf8");

/** Métodos públicos `setAlgo(` declarados na classe do motor. */
const setters = (fonte) =>
  new Set([...fonte.matchAll(/^ {2}(set[A-Z][A-Za-z]*)\(/gm)].map((m) => m[1]));

/**
 * O QUE SÓ EXISTE NO GLOBO, e por quê.
 *
 * A malha 3D é uma superfície LEVANTADA acima da esfera: exagero vertical,
 * arame e opacidade são propriedades dela. Num mapa plano não há terceira
 * dimensão onde levantar, e fingir que há seria pior que não ter.
 *
 * `setAutoRotate` existe nos dois (o mapa gira em longitude), então não entra
 * aqui. `setQuality` é do degrau de desempenho do globo, que tem laço próprio.
 */
const SO_NO_GLOBO = new Set([
  "setMalha", "setMalhaArame", "setMalhaExagero", "setMalhaOpacidade", "setMalhaVisivel",
  "setQuality",
]);

/** O que só existe no mapa plano: o relevo sombreado é do plano. */
const SO_NO_MAPA = new Set(["setRelevo"]);

console.log("\nparidade entre o globo e o mapa plano");

ok("TODA CAPACIDADE DO GLOBO EXISTE NO MAPA PLANO (menos as declaradas)", () => {
  const g = setters(globo), m = setters(mapa);
  const faltando = [...g].filter((k) => !m.has(k) && !SO_NO_GLOBO.has(k)).sort();
  assert.deepEqual(faltando, [],
    `o mapa plano não tem: ${faltando.join(", ")} — acrescente lá ou declare a exceção com o motivo`);
});

ok("e o que o mapa tem a mais é declarado também", () => {
  const g = setters(globo), m = setters(mapa);
  const sobrando = [...m].filter((k) => !g.has(k) && !SO_NO_MAPA.has(k)).sort();
  assert.deepEqual(sobrando, [], `o globo não tem: ${sobrando.join(", ")}`);
});

ok("as três que faltavam em 23/09/2026 estão lá, e chegam a algum lugar", () => {
  for (const nome of ["setExtremos", "setThermalOverlay", "setWindOpacity", "setWindSpeed",
                      "setWindTrail", "setWindMix", "setWindFrames"]) {
    assert.ok(setters(mapa).has(nome), `${nome} sumiu do mapa plano`);
  }
  // Não basta existir: tem que MEXER em alguma coisa. Um método vazio passaria
  // no teste acima e continuaria não fazendo nada -- que era o defeito.
  const corpo = (nome) => {
    const i = mapa.indexOf(`  ${nome}(`);
    assert.ok(i > 0, `${nome} não encontrado`);
    return mapa.slice(i, i + 700);
  };
  assert.match(corpo("setThermalOverlay"), /setImagery\(/);
  assert.match(corpo("setWindOpacity"), /uOpacity/);
  assert.match(corpo("setWindSpeed"), /windGPU/);
  assert.match(corpo("setWindTrail"), /windGPU/);
  assert.match(corpo("setWindFrames"), /setFrames/);
  assert.match(corpo("setExtremos"), /rawExtremos/);
});

console.log("\nos extremos do campo, no plano");

ok("o marcador do extremo usa a MESMA cor do pino da malha 3D", () => {
  const max = marcadorDeExtremo({ lat: 0, lng: 0, tipo: "maximo", valor: 1020 });
  const min = marcadorDeExtremo({ lat: 0, lng: 0, tipo: "minimo", valor: 980 });
  const sela = marcadorDeExtremo({ lat: 0, lng: 0, tipo: "sela" });
  const hex = (c) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  assert.equal(hex(max.cor), CORES_DO_EXTREMO.maximo);
  assert.equal(hex(min.cor), CORES_DO_EXTREMO.minimo);
  assert.equal(hex(sela.cor), CORES_DO_EXTREMO.sela);
  // E a malha 3D lê a mesma tabela, em vez de ter a sua.
  const malha3d = readFileSync(new URL("../src/malha/malha3d.ts", import.meta.url), "utf8");
  assert.ok(malha3d.includes("CORES_DO_EXTREMO"), "a malha 3D voltou a ter cores próprias");
  assert.ok(!/maximo:\s*0xff5a3c/.test(malha3d), "sobrou cor cravada na malha 3D");
});

ok("A FORMA DIZ O TIPO, sem depender de cor", () => {
  // Triângulo para cima é máximo, para baixo é mínimo, X é sela: a convenção
  // da carta sinótica. Quem não distingue vermelho de azul ainda lê.
  assert.equal(marcadorDeExtremo({ lat: 0, lng: 0, tipo: "maximo" }).fracao, 0);
  assert.equal(marcadorDeExtremo({ lat: 0, lng: 0, tipo: "sela" }).fracao, 0.5);
  assert.equal(marcadorDeExtremo({ lat: 0, lng: 0, tipo: "minimo" }).fracao, 1);
  assert.ok(/fracao < 0\.25 \|\| fracao > 0\.75/.test(glsl), "o shader parou de escolher a forma pela fração");
  assert.ok(glsl.includes("vec4 glifoExtremo("), "o glifo do extremo sumiu");
  // O extremo deixou de ser o ultimo em 14/10/2026: o grupo entrou depois
  // dele (ver src/marcadores/agrupamento.ts), e o despacho dele virou faixa.
  assert.ok(/tipo < 6\.5\)/.test(glsl) && /tipo < 7\.5\)\s*g = glifoExtremo/.test(glsl),
    "o despacho do tipo não chega ao extremo");
  assert.equal(codigoDoTipo("extremo"), 7);
});

ok("tipo desconhecido não vira marcador inventado: cai em degenerado", () => {
  const m = marcadorDeExtremo({ lat: 0, lng: 0, tipo: "coisa-nova" });
  const hex = (c) => "#" + c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
  assert.equal(hex(m.cor), CORES_DO_EXTREMO.degenerado);
  assert.equal(m.tamanhoPx, 22, "o tamanho é fixo: o valor do extremo não é escala de tamanho");
});

ok("a legenda dos extremos existe e nomeia as três formas", () => {
  const l = legendaDe("extremo");
  assert.equal(l.classes.length, 3);
  assert.deepEqual(l.classes.map((c) => c.rotulo), ["máximo", "mínimo", "sela"]);
  assert.match(l.nota, /triângulo/);
  // E o componente sabe que os extremos vêm de OUTRO store (a malha), e não
  // das camadas de ocorrência -- foi por isso que o bloco não aparecia.
  const comp = readFileSync(new URL("../src/components/instrument/LegendaDeMarcadores.tsx", import.meta.url), "utf8");
  assert.ok(comp.includes("useMalhaStore"), "a legenda parou de olhar o store da malha");
});

console.log(`\n  ${n} verificações de paridade\n`);
