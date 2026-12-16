// test/slab2.mjs
// -----------------------------------------------------------------------------
//   node test/slab2.mjs
//
// A placa em subducção (server/slab2.js). Um .xyz sintético no formato real
// do lançamento -- `lon,lat,prof`, lon em 0..360, norte para o sul, profundidade
// negativa e NaN fora da placa -- e, se o arquivo da América do Sul estiver em
// data/slab2/, as medidas dele conferidas.
// -----------------------------------------------------------------------------
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lerXyz, escreverBin, lerBin, regioesLocais, placaNaCaixa } from "../server/slab2.js";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
console.log("\nSlab2");

// 3 x 2 células, passo 0,05, lon 290..290,1 (= −70..−69,9), lat −20..−20,05.
const XYZ = [
  "290,-20,-50", "290.05,-20,-60", "290.1,-20,NaN",
  "290,-20.05,-55", "290.05,-20.05,-65.25", "290.1,-20.05,-80",
].join("\n") + "\n";

ok("lê a grade: lon trazida para −180..180, profundidade positiva para baixo, NaN preservado", () => {
  const g = lerXyz(XYZ);
  assert.equal(g.nx, 3); assert.equal(g.ny, 2);
  assert.ok(Math.abs(g.oeste - -70) < 1e-9 && Math.abs(g.norte - -20) < 1e-9 && Math.abs(g.passo - 0.05) < 1e-9);
  assert.deepEqual([...g.prof].map((v) => (Number.isNaN(v) ? null : v)), [50, 60, null, 55, 65.25, 80]);
});
ok("recusa o que não é grade regular", () => {
  assert.throws(() => lerXyz("290,-20,-1\n290.05,-20,-2\n290,-20.05,-3\n"), /grade regular/);
});
ok(".bin: ida e volta com décimo de km", () => {
  const g = lerXyz(XYZ), b = lerBin(escreverBin(g));
  assert.equal(b.nx, 3); assert.equal(b.passo, g.passo);
  assert.deepEqual([...b.prof].map((v) => (Number.isNaN(v) ? null : Math.round(v * 10) / 10)), [50, 60, null, 55, 65.3, 80]);
});
ok("recorte da caixa: margem de uma célula, e o .bin nasce ao lado do .xyz", () => {
  const dir = mkdtempSync(join(tmpdir(), "obs-slab2-"));
  writeFileSync(join(dir, "sam_slab2_dep_02.23.18.xyz"), XYZ);
  const r = placaNaCaixa({ sul: -20.04, oeste: -69.99, norte: -20.01, leste: -69.96 }, dir);
  assert.equal(r.length, 1);
  assert.equal(r[0].regiao, "sam"); assert.equal(r[0].nome, "América do Sul");
  assert.equal(r[0].celulas, 5);
  assert.equal(r[0].profMinKm, 50); assert.equal(r[0].profMaxKm, 80);
  assert.ok(existsSync(join(dir, "sam_slab2_dep_02.23.18.bin")), "o .bin não foi escrito");
  assert.deepEqual(placaNaCaixa({ sul: 10, oeste: 10, norte: 11, leste: 11 }, dir), [], "caixa fora devolve vazio");
  rmSync(dir, { recursive: true, force: true });
});

const REAL = join(fileURLToPath(new URL("..", import.meta.url)), "data", "slab2");
if (existsSync(REAL) && readdirSync(REAL).some((f) => f.startsWith("sam_slab2_dep_"))) {
  ok("o arquivo real da América do Sul: 581 x 1.281, de −86 a −57 e de 15 a −49", () => {
    const sam = regioesLocais(REAL).find((r) => r.regiao === "sam");
    const g = sam.grade;
    assert.equal(g.nx, 581); assert.equal(g.ny, 1281);
    assert.equal(g.oeste, -86); assert.equal(g.norte, 15);
    let validos = 0, max = 0;
    for (const v of g.prof) if (Number.isFinite(v)) { validos++; if (v > max) max = v; }
    assert.equal(validos, 206451);
    assert.ok(Math.abs(max - 674.4) < 0.1, `máxima ${max}`);
  });
  ok("sob o norte do Chile a placa está onde a sismologia a põe: rasa na costa, ~100 km sob o arco", () => {
    const [p] = placaNaCaixa({ sul: -22.05, oeste: -70.3, norte: -21.95, leste: -70.2 }, REAL);
    const [q] = placaNaCaixa({ sul: -22.05, oeste: -68.3, norte: -21.95, leste: -68.2 }, REAL);
    assert.ok(p.profMaxKm < 60, `costa: ${p.profMaxKm} km`);
    assert.ok(q.profMinKm > 80 && q.profMaxKm < 160, `arco vulcânico: ${q.profMinKm}–${q.profMaxKm} km`);
  });
} else console.log("  --  arquivo real ausente em data/slab2: verificações do dado real puladas");

console.log(`\n  ${n} verificações do Slab2\n`);
