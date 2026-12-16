// test/globo-zoom.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/globo-zoom.mjs
//
// A roda do globo em espaço de log (src/globo/zoomSuave.ts). O relato: perto
// do chão um clique andava 80% da altitude e sem freio nenhum.
// -----------------------------------------------------------------------------
import assert from "node:assert/strict";
import fs from "node:fs";
import { alvoDaRoda, passoDoZoom, puxarParaOCursor, deltaEmPixels } from "../src/globo/zoomSuave.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
console.log("\nzoom do globo");

ok("o mesmo clique muda a altitude pela MESMA fração, a 6.000 km ou a 3 km", () => {
  for (const alt of [1, 0.1, 0.01, 0.001]) {
    const alvo = alvoDaRoda(alt, -100, 1e-5, 12);
    const fracao = 1 - alvo / alt;
    assert.ok(fracao > 0.1 && fracao < 0.2, `a ${alt} raio: ${(fracao * 100).toFixed(1)}%`);
  }
});
ok("o antigo (dolly pela distância ao centro) andava ~80% da altitude a 0,001 raio", () => {
  // zoomSpeed do globe.gl = 0,5·√alt; o OrbitControls escala a distância por 0,95^zoomSpeed.
  const alt = 0.001, zs = 0.5 * Math.sqrt(alt), d = 1 + alt;
  const passo = d * (1 - 0.95 ** zs);
  assert.ok(passo / alt > 0.75, "a premissa do conserto");
});
ok("respeita o chão e o teto", () => {
  assert.equal(alvoDaRoda(0.0006, -5000, 0.00055, 12), 0.00055);
  assert.equal(alvoDaRoda(11, 5000, 0.00055, 12), 12);
});
ok("a perseguição freia: passos decrescentes, e chega", () => {
  let alt = 1, anterior = Infinity, quadros = 0;
  for (;;) {
    const p = passoDoZoom(alt, 0.5, 1 / 60);
    if (p == null) break;
    const d = alt - p;
    assert.ok(d > 0 && d < anterior, "cada passo menor que o anterior");
    anterior = d; alt = p; quadros++;
    assert.ok(quadros < 120, "chega em menos de 2 s");
  }
  assert.ok(Math.abs(alt / 0.5 - 1) < 2e-3);
});
ok("o ponto sob o cursor fica parado (vista local)", () => {
  // Centro (0,0), cursor em (1,2): dividindo a altitude por 2, o centro anda metade.
  const p = puxarParaOCursor(0, 0, 1, 2, 0.5);
  assert.deepEqual([p.lat, p.lng], [0.5, 1]);
  // Pelo antimeridiano, pelo caminho curto.
  const q = puxarParaOCursor(0, 179, 0, -179, 0.5);
  assert.ok(Math.abs(Math.abs(q.lng) - 180) < 1e-9);
});
ok("deltaMode de linha e de página viram pixels", () => {
  assert.equal(deltaEmPixels(3, 1), 48);
  assert.equal(deltaEmPixels(1, 2), 400);
});
ok("o globo trata a roda ele mesmo, e desliga o ouvinte ao descartar", () => {
  const g = fs.readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
  assert.match(g, /ouvir\("wheel", naRoda, \{ capture: true, passive: false \}\)/);
  assert.match(g, /this\.ouvintes\.abort\(\)/);
});
ok("nenhum ouvinte de motor fica pendurado no canvas/palco reaproveitado", () => {
  // O canvas do mapa e o palco do globo sobrevivem ao motor (E6.1). Todo
  // addEventListener neles tem que passar pelo sinal do motor.
  for (const f of ["../src/globe.ts", "../src/mapa2d.ts"]) {
    const t = fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(t, /\b(el|container)\.addEventListener\(/, `${f}: ouvinte sem sinal`);
    assert.match(t, /this\.ouvintes\.abort\(\)/, `${f}: o descarte não tira os ouvintes`);
  }
});
ok("as texturas da Terra não vêm mais de CDN de terceiros", () => {
  for (const f of ["../src/globe.ts", "../src/mapa2d.ts"]) {
    const t = fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(t, /"https:\/\/unpkg\.com/, f);
  }
});
console.log(`\n  ${n} verificações do zoom do globo\n`);
