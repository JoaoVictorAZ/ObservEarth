// test/camera.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/camera.mjs
//
// A CÂMERA SOLTA DO NÚCLEO. (14/10/2026)
//
// Pedido: "movimentos mais livres e sem estarmos centrados no núcleo da Terra,
// ou darmos zoom e entrarmos dentro da camada da Terra".
//
// Dois problemas que pareciam um. O alvo da órbita no centro é o que prende a
// vista ao satélite -- nunca se olha para o horizonte. E `minDistance` só
// trava a distância ao CENTRO, o que basta enquanto o alvo é o centro e deixa
// de bastar no instante em que ele sai de lá.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import {
  alvoDaOrbita, fracaoNoChao, empurrarParaFora, geoDoAlvo,
  ALTITUDE_DO_CENTRO, ALTITUDE_DO_CHAO, FOLGA_DO_CHAO,
} from "../src/globo/camera.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const R = 100;
const comp = (v) => Math.hypot(v.x, v.y, v.z);
/** Câmera sobre o equador, no meridiano de Greenwich, a uma altitude. */
const camEm = (alt) => ({ x: 0, y: 0, z: R * (1 + alt) });

console.log("\no alvo da órbita");

ok("LONGE o alvo é o centro: a vista de planeta não muda", () => {
  for (const alt of [4, 1.6, 0.5, ALTITUDE_DO_CENTRO]) {
    const a = alvoDaOrbita(camEm(alt), R, alt);
    assert.ok(comp(a) < 1e-9, `alt ${alt}: alvo saiu do centro (${comp(a)})`);
  }
});

ok("PERTO o alvo é o chão: dá para orbitar o lugar e olhar a encosta", () => {
  const a = alvoDaOrbita(camEm(ALTITUDE_DO_CHAO / 2), R, ALTITUDE_DO_CHAO / 2);
  assert.ok(Math.abs(comp(a) - R) < 1e-9, `alvo em ${comp(a)}, esperado na superfície (${R})`);
});

ok("a transição é GRADUAL e monótona: o quadro não gira sozinho", () => {
  // Trocar o alvo de uma vez faz a imagem saltar no quadro da troca, e quem
  // está arrastando lê isso como a mão escorregando.
  let ant = -1;
  for (let k = 0; k <= 60; k++) {
    const alt = ALTITUDE_DO_CENTRO * Math.pow(ALTITUDE_DO_CHAO / ALTITUDE_DO_CENTRO, k / 60);
    const f = fracaoNoChao(alt);
    assert.ok(f >= ant - 1e-12, `a fração recuou em alt ${alt}`);
    ant = f;
  }
  assert.equal(fracaoNoChao(ALTITUDE_DO_CENTRO), 0);
  assert.equal(fracaoNoChao(ALTITUDE_DO_CHAO), 1);
  // No meio geométrico, metade do caminho -- é a escala em que o olho lê zoom.
  const meio = Math.sqrt(ALTITUDE_DO_CENTRO * ALTITUDE_DO_CHAO);
  assert.ok(Math.abs(fracaoNoChao(meio) - 0.5) < 0.02, `meio em ${fracaoNoChao(meio)}`);
});

ok("o alvo NUNCA sai da linha centro–câmera", () => {
  // É o que garante que a transição não gira a imagem: o alvo só desliza ao
  // longo do raio onde a câmera já está.
  const cam = { x: 30, y: 40, z: 120 };
  for (const alt of [2, 0.2, 0.08, 0.01]) {
    const a = alvoDaOrbita(cam, R, alt);
    if (comp(a) < 1e-9) continue;
    const cos = (a.x * cam.x + a.y * cam.y + a.z * cam.z) / (comp(a) * comp(cam));
    assert.ok(Math.abs(cos - 1) < 1e-9, `alt ${alt}: alvo fora do raio (cos ${cos})`);
  }
});

console.log("\na trava de entrar no planeta");

ok("DE QUALQUER DIREÇÃO a câmera é empurrada para fora", () => {
  // `minDistance` do globe.gl trava a distância ao centro, o que só serve
  // enquanto o alvo é o centro. Esta trava é geométrica e não olha o alvo.
  const piso = R * (1 + FOLGA_DO_CHAO);
  for (const dir of [[1,0,0],[0,1,0],[0,0,1],[-1,-1,-1],[0.3,-0.9,0.2]]) {
    const d = Math.hypot(...dir);
    const dentro = { x: (dir[0] / d) * R * 0.4, y: (dir[1] / d) * R * 0.4, z: (dir[2] / d) * R * 0.4 };
    const { posicao, corrigiu } = empurrarParaFora(dentro, R);
    assert.equal(corrigiu, true, `direção ${dir}: não corrigiu`);
    assert.ok(Math.abs(comp(posicao) - piso) < 1e-9, `ficou a ${comp(posicao)}, piso ${piso}`);
    // A direção é preservada: a câmera sobe pela vertical do lugar.
    const cos = (posicao.x * dentro.x + posicao.y * dentro.y + posicao.z * dentro.z) / (comp(posicao) * comp(dentro));
    assert.ok(Math.abs(cos - 1) < 1e-9, "a câmera foi empurrada de lado, e não para cima");
  }
});

ok("fora do planeta ela NÃO é tocada: a trava não rouba o zoom de perto", () => {
  const fora = camEm(0.001);
  const { posicao, corrigiu } = empurrarParaFora(fora, R);
  assert.equal(corrigiu, false);
  assert.equal(posicao, fora, "a trava copiou a posição sem precisar");
  // 0,055% do raio são ~3,5 km: o piso continua baixo o bastante para a
  // imagem de 10 m valer a pena (ver test/globo-camada-camera.mjs).
  assert.ok(FOLGA_DO_CHAO * 6371 < 5, "o piso passou de 5 km");
});

ok("com a MALHA 3D levantada o piso sobe junto", () => {
  // Por dentro da casca vê-se o avesso da superfície de análise.
  const teto = R * 1.11;
  const { posicao, corrigiu } = empurrarParaFora(camEm(0.05), R, teto);
  assert.equal(corrigiu, true);
  assert.ok(comp(posicao) > teto, `ficou em ${comp(posicao)}, teto ${teto}`);
});

ok("o centro exato não divide por zero", () => {
  const { posicao, corrigiu } = empurrarParaFora({ x: 0, y: 0, z: 0 }, R);
  assert.equal(corrigiu, true);
  assert.ok(Number.isFinite(comp(posicao)) && comp(posicao) > R);
});

console.log("\npara onde a câmera olha");

ok("com o alvo no centro, olhar é a vertical da câmera", () => {
  // Backward-compatível: enquanto o alvo era a origem, os dois coincidiam.
  const g = geoDoAlvo({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 150 });
  assert.ok(Math.abs(g.lat) < 1e-9 && Math.abs(g.lng) < 1e-9, JSON.stringify(g));
});

ok("com o alvo no chão, olhar é O ALVO — senão a frente da vista fica sem tile", () => {
  // Câmera inclinada: ela está sobre Greenwich e olha para 30° leste.
  const rad = Math.PI / 180;
  const alvo = { x: R * Math.sin(30 * rad), y: 0, z: R * Math.cos(30 * rad) };
  const g = geoDoAlvo(alvo, { x: 0, y: 0, z: 160 });
  assert.ok(Math.abs(g.lng - 30) < 1e-6, `longitude ${g.lng}`);
  assert.ok(Math.abs(g.lat) < 1e-6, `latitude ${g.lat}`);
});

ok("e os polos não estouram o arco-seno", () => {
  for (const y of [R, -R, R * 1.0000001]) {
    const g = geoDoAlvo({ x: 0, y, z: 0 }, { x: 0, y: 0, z: 150 });
    assert.ok(Number.isFinite(g.lat) && Math.abs(g.lat) <= 90.0001, `lat ${g.lat}`);
  }
});

console.log(`\n  ${n} verificações da câmera\n`);
