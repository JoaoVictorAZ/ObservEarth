// test/arrasto-do-chao.mjs
// -----------------------------------------------------------------------------
// DE PERTO, ARRASTAR É PEGAR O CHÃO E PUXAR. (15/10/2026)
// -----------------------------------------------------------------------------
// Ver src/globo/arrastoDoChao.ts. A propriedade que importa: depois do giro,
// o ponto agarrado está de novo sob o cursor -- e a altitude, o rumo e a
// inclinação não mudaram.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  intersecaoComEsfera, quaternioEntre, girar, eixoEAngulo, deEixoEAngulo, TAU_INERCIA_S,
} from "../src/globo/arrastoDoChao.ts";

let n = 0, mal = 0;
const ok = (nome, fn) => {
  try { fn(); n++; console.log("  ok  " + nome); }
  catch (e) { mal++; console.log("  X   " + nome + " :: " + e.message); }
};
const perto = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} contra ${b}`);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const norma = (v) => Math.hypot(v.x, v.y, v.z);
const R = 100;

console.log("\na geometria");

ok("o raio vertical encontra a esfera no ponto de baixo", () => {
  const p = intersecaoComEsfera({ x: 0, y: 0, z: 105 }, { x: 0, y: 0, z: -1 }, R);
  perto(p.z, 100, 1e-9, "z");
});

ok("o raio que passa ao largo devolve null", () => {
  assert.equal(intersecaoComEsfera({ x: 0, y: 0, z: 105 }, { x: 1, y: 0, z: 0 }, R), null);
});

ok("a rotação de menor arco leva a em b", () => {
  const a = { x: 3, y: 1, z: 99 }, b = { x: -2, y: 4, z: 98 };
  const q = quaternioEntre(a, b);
  const r = girar(q, a);
  const s = norma(a) / norma(b);
  perto(r.x, b.x * s, 1e-9, "x"); perto(r.y, b.y * s, 1e-9, "y"); perto(r.z, b.z * s, 1e-9, "z");
});

ok("vetores opostos dão uma meia-volta válida, não NaN", () => {
  const q = quaternioEntre({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 });
  const r = girar(q, { x: 0, y: 0, z: 1 });
  assert.ok(q.every(Number.isFinite));
  perto(r.z, -1, 1e-9, "z");
});

ok("eixo e ângulo vão e voltam", () => {
  const eixo = { x: 0.6, y: 0, z: 0.8 };
  const { eixo: e, angulo } = eixoEAngulo(deEixoEAngulo(eixo, 0.3));
  perto(angulo, 0.3, 1e-12, "ângulo"); perto(e.x, 0.6, 1e-12, "x"); perto(e.z, 0.8, 1e-12, "z");
});

console.log("\npegar o chão e puxar");

// Uma câmera a 32 km (0,005 raio) sobre um ponto, INCLINADA: a direção de
// olhar não é a vertical. O raio do cursor sai dela numa direção qualquer.
const C0 = girar(quaternioEntre({ x: 0, y: 0, z: 1 }, { x: 0.3, y: -0.4, z: 0.866 }), { x: 0, y: 0, z: R * 1.005 });
// A âncora NÃO está na vertical da câmera: a vista está inclinada, que é o
// caso em que um giro errado apareceria (rumo ou inclinação mudando).
const nadir0 = { x: C0.x / 1.005, y: C0.y / 1.005, z: C0.z / 1.005 };
const ancora0 = girar(deEixoEAngulo({ x: 0, y: 1, z: 0 }, 0.004), nadir0);
const raioDoCursor = (cam, ancora, dx, dy) => {
  // direção: do olho para a âncora, desviada por (dx, dy) no plano da tela
  const f = { x: ancora.x - cam.x, y: ancora.y - cam.y, z: ancora.z - cam.z };
  const up = { x: 0, y: 1, z: 0 };
  const dir = { x: f.y * up.z - f.z * up.y, y: f.z * up.x - f.x * up.z, z: f.x * up.y - f.y * up.x };
  const nd = norma(dir), nf = norma(f);
  return { x: f.x / nf + dx * dir.x / nd, y: f.y / nf + dx * dir.y / nd + dy, z: f.z / nf + dx * dir.z / nd };
};

ok("depois do giro, o ponto agarrado está de novo sob o cursor", () => {
  // agarra no cursor (0,1; 0) e o cursor anda para (-0,2; 0,05)
  const agarrado = intersecaoComEsfera(C0, raioDoCursor(C0, ancora0, 0.1, 0), R);
  const agora = intersecaoComEsfera(C0, raioDoCursor(C0, ancora0, -0.2, 0.05), R);
  const q = quaternioEntre(agora, agarrado);
  // a câmera e a âncora giram juntas; o raio do cursor, que é relativo a
  // elas, gira junto
  const C1 = girar(q, C0), A1 = girar(q, ancora0);
  const sob = intersecaoComEsfera(C1, girar(q, raioDoCursor(C0, ancora0, -0.2, 0.05)), R);
  assert.ok(dist(sob, agarrado) < 1e-9, `ficou a ${dist(sob, agarrado)} do ponto agarrado`);
  // e a vista andou: o centro da tela (a âncora) mudou de lugar
  assert.ok(dist(A1, ancora0) > 0.1, "a âncora não andou: a vista voltaria para o mesmo lugar");
});

ok("o giro preserva a altitude e a inclinação", () => {
  const q = quaternioEntre({ x: 1, y: 2, z: 99 }, { x: -3, y: 1, z: 99 });
  const C1 = girar(q, C0), A1 = girar(q, ancora0);
  perto(norma(C1), norma(C0), 1e-9, "altitude");
  // inclinação: ângulo entre a vertical da âncora e o vetor âncora -> câmera
  const incl = (c, a) => {
    const v = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
    return Math.acos((v.x * a.x + v.y * a.y + v.z * a.z) / (norma(v) * norma(a)));
  };
  assert.ok(incl(C0, ancora0) > 0.2, "a câmera do teste não está inclinada");
  perto(incl(C1, A1), incl(C0, ancora0), 1e-7, "inclinação");
  perto(dist(C1, A1), dist(C0, ancora0), 1e-9, "distância à âncora");
});

ok("a inércia cai a 1/e em TAU e some em ~1 s", () => {
  assert.ok(TAU_INERCIA_S > 0.1 && TAU_INERCIA_S < 0.5, `TAU ${TAU_INERCIA_S}`);
  assert.ok(Math.exp(-1 / TAU_INERCIA_S) < 0.05, "em 1 s ainda sobra mais de 5% da velocidade");
});

console.log("\no motor do globo usa a divisão de gestos");

const globeTs = readFileSync(fileURLToPath(new URL("../src/globe.ts", import.meta.url)), "utf8");

ok("de perto, o esquerdo dos controles vira PAN desligado (o esquerdo é nosso) e o direito gira", () => {
  assert.match(globeTs, /mouseButtons\.LEFT\s*=\s*local\s*\?\s*THREE\.MOUSE\.PAN/, "o esquerdo dos controles continua girando de perto");
  assert.match(globeTs, /mouseButtons\.RIGHT\s*=\s*local\s*\?\s*THREE\.MOUSE\.ROTATE/, "o direito não gira em volta do lugar");
});

ok("o ouvinte de 'change' do projeto devolve o alvo e a velocidade de giro", () => {
  const ini = globeTs.indexOf('c.addEventListener("change"');
  const bloco = globeTs.slice(ini, globeTs.indexOf("});", ini));
  assert.match(bloco, /restaurarAlvo/, "o alvo zerado pelo globe.gl não é devolvido no mesmo evento");
});

console.log(mal ? `\n  ${mal} FALHA(S)\n` : `\n  ${n} verificacoes\n`);
process.exit(mal ? 1 : 0);
