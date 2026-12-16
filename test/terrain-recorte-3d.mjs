// test/terrain-recorte-3d.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-recorte-3d.mjs
//
// Os defeitos do recorte 3D medidos na bancada em 26/09/2026, cada um com o
// número que o impede de voltar (regra 5 do CLAUDE.md: lição vira teste).
//
//   1. pisca-pisca e espinhos: near 1 m / far 1e10 m davam 7 km de resolução
//      de profundidade a 344 km da câmera;
//   2. "bloco gigante" e paredes subindo: piso acima do terreno quando a
//      estatística das raízes faltava, era parcial ou grosseira;
//   3. "plano cinza flutuante": a lâmina sem faces laterais, e uma coluna de
//      3,5 km de água sobre 0,3 km de relevo;
//   4. lâmina parando uma célula antes da borda leste e sul.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import fs from "node:fs";
import { planosDaCamera, resolucaoDaProfundidade } from "../src/terrain/adapters/planos.ts";
import { pisoDoRecorte, profundidadeM } from "../src/bloco/geometria.ts";
import { corridasDoMar, bordasMolhadas, topoDaAgua } from "../src/terrain/adapters/aguaDoRecorte.ts";
import { buildTileMesh } from "../src/terrain/pipeline/tileMesh.ts";
import { makePayload } from "../src/terrain/sources/implicit.ts";
import { WORLD_METERS } from "../src/terrain/core/spatial.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

console.log("\nprofundidade: near e far pela caixa da cena");
// A cena de Revillagigedo, 250 km, exagero 7: câmera e caixa medidas na bancada.
const caixa = { hx: 158e3, hy: 158e3, zMin: -6000 * 7.36, zMax: 700 * 7.36 * 1.1 };
ok("a 344 km do alvo a resolução cai de quilômetros para centímetros", () => {
  const cam = [163e3, -223e3, 205e3], d = Math.hypot(...cam);
  const { near, far } = planosDaCamera(cam, caixa);
  assert.ok(resolucaoDaProfundidade(d, 1) > 5000, "o near antigo, de 1 m, dava km");
  assert.ok(resolucaoDaProfundidade(d, near) < 0.5, `resolução ${resolucaoDaProfundidade(d, near)} m`);
  assert.ok(far > d && far < 1e7);
});
ok("far cobre o canto mais distante e near não corta nada da caixa", () => {
  for (const cam of [[0, 0, 1e6], [3e5, 3e5, 1e4], [-2e5, 1e5, -2e5]]) {
    const { near, far } = planosDaCamera(cam, caixa);
    for (const x of [-caixa.hx, caixa.hx]) for (const y of [-caixa.hy, caixa.hy]) for (const z of [caixa.zMin, caixa.zMax]) {
      const d = Math.hypot(cam[0] - x, cam[1] - y, cam[2] - z);
      assert.ok(d <= far && d >= near, `canto a ${d} fora de [${near}, ${far}]`);
    }
  }
});
ok("câmera DENTRO da caixa (aproximada no relevo): near pequeno e positivo", () => {
  const { near, far } = planosDaCamera([1000, 2000, 3000], caixa);
  assert.ok(near >= 1 && near <= far * 1e-4 + 1, `near ${near}`);
  // A 2 km da câmera, ~5 cm: bem abaixo do metro que separa terreno e saia.
  assert.ok(resolucaoDaProfundidade(2000, near) < 0.1, `${resolucaoDaProfundidade(2000, near)} m`);
});

console.log("\no piso nunca fica acima de terreno conhecido");
ok("sem amostra (raiz que falhou) o piso vem dos tiles desenhados", () => {
  // O caso da captura de 30 km: fundo a −3.805 m. O padrão antigo dava −150 m.
  const { piso } = pisoDoRecorte([Infinity, -3805], [-Infinity, -3511], 20);
  assert.ok(piso <= -3805 - 150, `piso ${piso}`);
});
ok("amostra parcial ou grosseira: vale o mínimo mais fundo das duas origens", () => {
  const { piso } = pisoDoRecorte([-4232, -4600], [630, 500], 100);
  assert.ok(piso <= -4600, `piso ${piso}`);
  assert.equal(Math.abs(piso % 100), 0, "em degraus de um estrato");
});
ok("só desce: acrescentar um tile nunca sobe o piso", () => {
  let mins = [-3000], maxs = [200], antes = pisoDoRecorte(mins, maxs, 50).piso;
  for (const [a, b] of [[-2900, 250], [-3100, 180], [-2500, 900], [-3050, 300]]) {
    mins.push(a); maxs.push(b);
    const agora = pisoDoRecorte(mins, maxs, 50).piso;
    assert.ok(agora <= antes, `${agora} > ${antes}`); antes = agora;
  }
});
ok("sem faixa nenhuma: planície com o vão mínimo, e não NaN", () => {
  const { piso, alto } = pisoDoRecorte([Infinity], [-Infinity], NaN);
  assert.equal(alto, 0); assert.equal(piso, -profundidadeM(0));
});

console.log("\no shader prende a base da parede ao terreno");
const cena = fs.readFileSync(new URL("../src/terrain/adapters/tiledScene.ts", import.meta.url), "utf8");
ok("a base da parede é min(uPiso, alt), e a saia nunca passa do piso", () => {
  assert.match(cena, /float fundo=min\(uPiso,alt\);/);
  assert.match(cena, /z=mix\(position\.z,fundo,base\)/);
  assert.doesNotMatch(cena, /heightM=mix\(alt,uPiso,base\)/, "a forma antiga subia a parede");
});
ok("a câmera não usa mais planos fixos: ajustarPlanos roda a cada quadro", () => {
  assert.match(cena, /this\.controls\.update\(\);\s*this\.ajustarPlanos\(\);/);
});

console.log("\nmalha: a faixa do tile viaja com ela");
ok("alturas = mínimo e máximo das amostras válidas do tile", () => {
  const S = 64, hs = new Float32Array(S * S), v = new Uint8Array(S * S).fill(1);
  for (let i = 0; i < S * S; i++) hs[i] = -4000 + (i % S) * 10;
  v[5] = 0;   // um buraco não entra na faixa
  hs[5] = -99999;
  const mundo = { space: "EPSG:3857+height", min: [-WORLD_METERS, -WORLD_METERS, -32768], max: [WORLD_METERS, WORLD_METERS, 32768] };
  const m = buildTileMesh({ payload: makePayload("7/20/50", S, hs, v), coord: { z: 7, x: 20, y: 50 }, region: mundo, origin: [0, 0, 0], samples: 33 });
  assert.ok(m.alturas, "sem alturas a cena não acha o piso");
  assert.ok(m.alturas.minimoM >= -4000 - 1e-3 && m.alturas.minimoM < -3900);
  assert.ok(m.alturas.maximoM > -3400 && m.alturas.maximoM <= -4000 + 63 * 10 + 1e-3);
});

console.log("\nágua: corpo, e não folha");
const mascara = (nx, ny, f) => {
  const mar = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) mar[j * nx + i] = f(i, j) ? 1 : 0;
  return { nx, ny, mar, valido: new Uint8Array(nx * ny).fill(1), celulas: mar.reduce((a, b) => a + b, 0) };
};
ok("oceano aberto: UMA corrida por linha, e a última chega à borda leste", () => {
  const m = mascara(128, 128, () => true);
  const c = corridasDoMar(m);
  assert.equal(c.length, 128);
  assert.ok(c.every((r) => r.i0 === 0 && r.i1 === 128), "a lâmina parava na coluna 127");
  assert.equal(c[c.length - 1].j, 127, "e na linha 127, ao sul");
});
ok("as faces laterais saem só onde a borda é mar", () => {
  // Mar na metade oeste; ilha no meio não conta (não toca a borda).
  const m = mascara(10, 10, (i) => i < 5);
  const t = bordasMolhadas(m);
  const por = (l) => t.filter((x) => x.lado === l);
  assert.deepEqual(por("oeste").map((x) => [x.de, x.ate]), [[0, 1]]);
  assert.deepEqual(por("leste"), []);
  assert.deepEqual(por("norte").map((x) => [x.de, x.ate]), [[0, 0.5]]);
  assert.deepEqual(por("sul").map((x) => [x.de, x.ate]), [[0, 0.5]]);
});
ok("costa: a coluna vai inteira até o zero", () => {
  assert.equal(topoDaAgua(-450, 900), 0);
  assert.equal(topoDaAgua(-4232 - 1700, 630), 0);   // Revillagigedo 250 km, com ilhas
});
ok("fundo oceânico sem ilha: a coluna é interrompida acima do relevo", () => {
  // Revillagigedo 30 km: piso −3.960, topo −3.511 → 3,5 km de água sobre 0,45 km.
  const topo = topoDaAgua(-3960, -3511);
  assert.ok(topo < 0, "não pode subir até o zero");
  assert.ok(topo > -3511, "tem que passar do topo do relevo");
  assert.ok((topo - -3960) <= 2 * (-3511 - -3960), "e no máximo o dobro da altura do bloco");
});

console.log(`\n  ${n} verificações do recorte 3D\n`);
