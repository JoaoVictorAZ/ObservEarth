// test/bloco-camadas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/bloco-camadas.mjs
//
// AS CAMADAS DE ANÁLISE NO RECORTE 3D PADRÃO (passo 1).
//
// A E7 fez declividade, orientação e sombreamento só no caminho por tiles, que
// abre com um parâmetro na URL -- quem usa o aplicativo nunca as viu. Este
// arquivo tranca a versão do recorte padrão:
//
//   1. a conta na grade GEOGRÁFICA do bloco dá o ângulo do cálculo;
//   2. o formato de 2 bytes não confunde "sem resultado" nem "plano" com dado;
//   3. a borda do recorte fica sem resultado, e o resumo por classe soma 1;
//   4. trocar camada e sol não passam por nada que reconstrua o bloco.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { derivadas } from "../src/terrain/analysis/derivadas.ts";
import { MERCATOR_RADIUS } from "../src/terrain/core/spatial.ts";
import { codificarBloco, decodificarBloco, CODIGO_PLANO, CODIGO_SEM_RESULTADO, CLASSES_DE_RELEVO,
  classeDeDeclividade, glslCoresDasCamadas, LIMITE_DA_ORIENTACAO_GRAUS } from "../src/terrain/analysis/atlas.ts";
import { analisarBloco, entradaDoBloco } from "../src/bloco/analise.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const fonte = (c) => readFileSync(new URL(c, import.meta.url), "utf8");
const GRAU = Math.PI / 180;

/** Um relevo de bloco de mentira: caixa geográfica, grade nx x ny, altura f(i, j). */
function relevo({ nx = 21, ny = 21, lat = 45, ladoGraus = 0.2, f, valido }) {
  const valores = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) valores[j * nx + i] = f(i, j);
  return {
    campo: { nx, ny, valores, valido },
    caixa: { latSul: lat - ladoGraus / 2, latNorte: lat + ladoGraus / 2, lngOeste: 10, lngLeste: 10 + ladoGraus },
    resolucaoM: 1000, nivel: 9,
  };
}

console.log("\na conta na grade geográfica do bloco");

ok("rampa leste-oeste a 45°N dá o ângulo do cálculo, com o chão de Δλ·R·cos φ", () => {
  // Grade de 0,2° de lado: o passo de longitude, em metros de chão, depende da
  // latitude da LINHA. A queda por coluna é escolhida para dar 30° no centro.
  const nx = 21, ny = 21, lado = 0.2, dLng = lado / (nx - 1), lat = 45;
  const chaoX = dLng * GRAU * MERCATOR_RADIUS * Math.cos(lat * GRAU);
  const queda = chaoX * Math.tan(30 * GRAU);
  const r = relevo({ nx, ny, lat, ladoGraus: lado, f: (i) => -i * queda });
  const d = derivadas(entradaDoBloco(r));
  const meio = d.declividadeGraus[Math.floor(d.altura / 2) * d.largura + Math.floor(d.largura / 2)];
  assert.ok(Math.abs(meio - 30) < 0.05, `deu ${meio.toFixed(3)}° em vez de 30°`);
  // E desce para LESTE: orientação 90°.
  const rumo = d.orientacaoGraus[Math.floor(d.altura / 2) * d.largura + Math.floor(d.largura / 2)];
  assert.ok(Math.abs(rumo - 90) < 1e-6, `rumo ${rumo}`);
});

ok("a mesma queda em graus dá declividade MAIOR mais perto do polo (o chão encolhe)", () => {
  const f = (i) => -i * 50;
  const eq = derivadas(entradaDoBloco(relevo({ lat: 0, f })));
  const alto = derivadas(entradaDoBloco(relevo({ lat: 60, f })));
  const c = (d) => d.declividadeGraus[Math.floor(d.altura / 2) * d.largura + Math.floor(d.largura / 2)];
  assert.ok(c(alto) > c(eq), `60°N ${c(alto)} não é maior que o equador ${c(eq)}`);
});

console.log("\no formato de 2 bytes");

ok("sem resultado e plano têm códigos próprios; rumo e declividade voltam dentro do degrau", () => {
  const decl = Float32Array.from([10, 0, 30, 45]), orient = Float32Array.from([200, NaN, 359.9, 90]);
  const valido = Uint8Array.from([1, 1, 1, 0]), dados = new Uint8Array(8);
  codificarBloco(decl, orient, valido, dados);
  const t = (k) => decodificarBloco(dados[2 * k], dados[2 * k + 1]);
  assert.equal(t(0).estado, "definido");
  assert.ok(Math.abs(t(0).orientacao - 200) <= 360 / 253 / 2 + 1e-9);
  assert.equal(t(1).estado, "plano"); assert.equal(dados[3], CODIGO_PLANO);
  assert.ok(t(2).orientacao < 1.5, "359,9° não deu a volta para o norte");
  assert.equal(t(3).estado, "sem-resultado"); assert.equal(dados[7], CODIGO_SEM_RESULTADO);
});

ok("a declividade codificada só troca de classe EMBRAPA junto da fronteira", () => {
  const dados = new Uint8Array(2); let pior = 0;
  for (let g = 0; g <= 90; g += 0.001) {
    codificarBloco(Float32Array.of(g), Float32Array.of(45), Uint8Array.of(1), dados);
    const dec = decodificarBloco(dados[0], dados[1]).declividade;
    if (classeDeDeclividade(dec) !== classeDeDeclividade(g)) {
      pior = Math.max(pior, Math.min(...CLASSES_DE_RELEVO.slice(0, -1).map(c => Math.abs(c.ateGraus - g))));
    }
  }
  assert.ok(pior <= 0.23, `classe trocada a ${pior}° da fronteira`);
});

ok("o shader do bloco aplica o limite da classe Plano à orientação, e não tem crase", () => {
  const g = glslCoresDasCamadas();
  const ramo = g.slice(g.indexOf("vec4 corDaAnaliseDoBloco"));
  assert.ok(ramo.includes("decl<" + LIMITE_DA_ORIENTACAO_GRAUS.toFixed(6)), "orientação sem o limite da classe Plano");
  assert.ok(!g.includes("`"), "crase dentro do GLSL (regra 1 do CLAUDE.md)");
  assert.match(ramo, /luzDoRelevo\(decl,rumo,azimute,elevacao\)/, "o sombreamento deixou de sair do sol dos uniforms");
});

console.log("\na análise do recorte inteiro");

ok("a borda do recorte fica SEM RESULTADO; o interior tem resultado", () => {
  const r = relevo({ f: (i, j) => 100 * Math.sin(i / 3) + 50 * j });
  const a = analisarBloco(r), { nx, ny } = a;
  const g = (i, j) => a.dados[2 * (j * nx + i) + 1];
  for (let i = 0; i < nx; i++) { assert.equal(g(i, 0), CODIGO_SEM_RESULTADO); assert.equal(g(i, ny - 1), CODIGO_SEM_RESULTADO); }
  for (let j = 0; j < ny; j++) { assert.equal(g(0, j), CODIGO_SEM_RESULTADO); assert.equal(g(nx - 1, j), CODIGO_SEM_RESULTADO); }
  assert.notEqual(g(5, 5), CODIGO_SEM_RESULTADO);
  assert.equal(a.resumo.comResultado, (nx - 2) * (ny - 2));
});

ok("o resumo por classe soma 1, e uma rampa uniforme cai inteira numa classe só", () => {
  const nx = 21, lado = 0.2, lat = 45, dLng = lado / (nx - 1);
  const chaoX = dLng * GRAU * MERCATOR_RADIUS * Math.cos(lat * GRAU);
  // 15° fica no meio de "Forte ondulado" (11,3–24,2°).
  const a = analisarBloco(relevo({ nx, lat, ladoGraus: lado, f: (i) => -i * chaoX * Math.tan(15 * GRAU) }));
  const soma = a.resumo.fracaoPorClasse.reduce((x, y) => x + y, 0);
  assert.ok(Math.abs(soma - 1) < 1e-9, `soma ${soma}`);
  const k = classeDeDeclividade(15);
  assert.ok(a.resumo.fracaoPorClasse[k] > 0.99, `só ${a.resumo.fracaoPorClasse[k]} em ${CLASSES_DE_RELEVO[k].nome}`);
  assert.ok(Math.abs(a.resumo.declividadeMedia - 15) < 0.2);
});

ok("a declaração diz a resolução e o nível de onde a grade veio", () => {
  const a = analisarBloco(relevo({ f: (i) => i }));
  assert.equal(a.declaracao.algoritmo, "Horn (1981)");
  assert.ok(a.declaracao.ressalvas.some(r => /1000 m por célula/.test(r) && /nível 9/.test(r)));
});

console.log("\ntrocar de camada não reconstrói o bloco");

/** O corpo de um método da classe, lido do fonte. */
function corpo(src, nome) {
  const i = src.indexOf(`\n  ${nome}(`);
  assert.ok(i >= 0, `${nome} sumiu`);
  let k = src.indexOf("{", i), prof = 0, j = k;
  for (; j < src.length; j++) { if (src[j] === "{") prof++; else if (src[j] === "}" && --prof === 0) break; }
  return src.slice(k, j + 1);
}

ok("definirCamada, definirSol e definirAnalise não reconstroem nem reenquadram", () => {
  // Reenquadrar é o defeito que quase entrou: no bloco, `pendingFrame` não é
  // "redesenhe", é "reposicione a câmera" -- trocar de camada jogaria fora o
  // zoom que a pessoa tinha feito.
  const cena = fonte("../src/bloco/cena.ts");
  for (const nome of ["definirCamada", "definirSol", "definirAnalise"]) {
    const c = corpo(cena, nome);
    for (const proibido of ["reconstruir(", "limparMalhas(", "definirRelevo(", "enquadrar(", "pendingFrame"]) {
      assert.ok(!c.includes(proibido), `${nome} chama ${proibido}`);
    }
  }
});

ok("o painel entrega camada e sol à cena sem recriá-la", () => {
  const painel = fonte("../src/components/bloco/BlocoPanel.tsx");
  assert.match(painel, /cena\?\.definirCamada\(camada\); \}, \[cena, camada\]\)/);
  assert.match(painel, /cena\?\.definirSol\(azimute\); \}, \[cena, azimute\]\)/);
  // O efeito que CONSTRÓI a cena depende de aberto e minimização, e só.
  assert.match(painel, /\}, \[aberto, jan\.minimizada\]\);/);
});

console.log(`\n  ${n} verificações das camadas no recorte padrão\n`);
