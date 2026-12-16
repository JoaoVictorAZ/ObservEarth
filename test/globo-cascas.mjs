// test/globo-cascas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/globo-cascas.mjs
//
// A ordem das cascas do globo e o chão da câmera (src/globo/cascas.ts). Até
// 26/09 vento, imagem, correntes, fronteiras, marcadores e isóbaras ficavam
// ACIMA do chão da câmera: aproximar as apagava pelo avesso.
// -----------------------------------------------------------------------------
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CASCA, CHAO_DA_CAMERA, elevacaoDaBase, elevacaoDaPiramide, elevacaoDeLinha,
  fatorDeCasca, raioComprimido, alturaDoRotulo, ALTITUDE_DA_COMPRESSAO,
} from "../src/globo/cascas.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const chao = 1 + CHAO_DA_CAMERA;
console.log("\ncascas do globo");

ok("a ordem declarada: base < pirâmide < imagem < correntes < vento < estradas < fronteiras < isóbaras < marcadores < chão", () => {
  const seq = [1, elevacaoDaBase(13), elevacaoDaPiramide(0), CASCA.imagem, CASCA.correntes, CASCA.vento,
    CASCA.estradas, CASCA.fronteiras, CASCA.isobaras, CASCA.marcadores, chao];
  for (let i = 1; i < seq.length; i++) assert.ok(seq[i] > seq[i - 1], `posição ${i}: ${seq[i]} <= ${seq[i - 1]}`);
  // A pirâmide de imagem inteira (até o nível 7 do GIBS) acima da base inteira.
  assert.ok(elevacaoDaPiramide(0) > elevacaoDaBase(13));
  assert.ok(elevacaoDaPiramide(7) < CASCA.imagem);
});
ok("o chão da câmera fica perto: ~1 km, e acima de toda casca de camada", () => {
  const km = CHAO_DA_CAMERA * 6371;
  assert.ok(km > 0.5 && km < 1.5, `${km.toFixed(2)} km`);
  for (const [nome, r] of Object.entries(CASCA)) assert.ok(r < chao, `${nome} acima do chão da câmera`);
});
ok("linhas: 0,25% no nível 0 (segmentos longos), na casca baixa perto do chão", () => {
  assert.equal(elevacaoDeLinha(CASCA.fronteiras, 0), 1.0025);
  assert.ok(elevacaoDeLinha(CASCA.fronteiras, 8) < chao, "no nível 8 a linha ainda está acima da câmera");
  // A corda de um segmento de θ afunda θ²/8, e o segmento típico cai à
  // metade por nível (a simplificação é por pixel do tile): a corda cai a um
  // QUARTO por nível. A elevação cai à metade -- nunca protege menos que os
  // 0,25% do nível 0 protegiam, em proporção.
  for (let z = 0; z <= 13; z++) {
    assert.ok(elevacaoDeLinha(CASCA.fronteiras, z) - 1 >= 0.0025 / 4 ** z - 1e-12, `nível ${z}`);
  }
});
ok("nenhum raio de casca cravado de volta nos motores", () => {
  const g = readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
  assert.doesNotMatch(g, /getGlobeRadius\(\) \* 1\.0\d+/, "raio cravado em globe.ts");
  assert.doesNotMatch(g, /raio \* 1\.00055/, "o chão antigo voltou");
  const m = readFileSync(new URL("../src/globo/marcadores.ts", import.meta.url), "utf8");
  assert.match(m, /CASCA\.marcadores/);
  const p = readFileSync(new URL("../src/piramideGlobo.ts", import.meta.url), "utf8");
  assert.match(p, /elevacaoDaPiramide\(t\.z\)/);
});

console.log("\na compressão perto do chão (15/10/2026)");
const R_M = 6371000;
// Um ponto a h acima da imagem, visto de H acima dela, aparece H/(H-h) vezes
// mais longe do centro da tela do que o chão que marca.
const paralaxe = (hCamera, hPonto, eBase) => {
  const H = (hCamera - (eBase - 1)), h = (hPonto - (eBase - 1));
  return H / (H - h);
};
ok("longe nada muda: acima de 0,02 R o fator é 1", () => {
  for (const a of [ALTITUDE_DA_COMPRESSAO, 0.05, 0.3, 2.5]) assert.equal(fatorDeCasca(a), 1);
  assert.equal(raioComprimido(CASCA.fronteiras, elevacaoDaBase(13), 1), CASCA.fronteiras);
});
ok("perto, a ordem entre as cascas se mantém e a menor folga passa de 1 m", () => {
  const eBase = elevacaoDaBase(16);
  for (const alt of [CHAO_DA_CAMERA, 0.0003, 0.003, 0.01]) {
    const k = fatorDeCasca(alt);
    const seq = [eBase, CASCA.imagem, CASCA.correntes, CASCA.vento, CASCA.estradas, CASCA.fronteiras, CASCA.isobaras, CASCA.marcadores]
      .map((e) => raioComprimido(e, eBase, k));
    for (let i = 1; i < seq.length; i++) {
      const folgaM = (seq[i] - seq[i - 1]) * R_M;
      assert.ok(folgaM >= 1, `altitude ${alt}: folga ${folgaM.toFixed(2)} m na posição ${i}`);
    }
  }
});
ok("a costa desenhada fica sobre a costa da imagem: paralaxe abaixo de 2% em qualquer altitude local", () => {
  const eBase = elevacaoDaBase(13);
  for (const alt of [CHAO_DA_CAMERA, 0.0003, 0.003, 0.0199]) {
    const r = raioComprimido(CASCA.fronteiras, eBase, fatorDeCasca(alt)) - 1;
    const p = paralaxe(alt, r, eBase);
    assert.ok(p < 1.02, `altitude ${alt}: ${p.toFixed(3)}`);
  }
  // E o defeito que isto corrige, para constar: sem compressão, no chão da câmera.
  assert.ok(paralaxe(CHAO_DA_CAMERA, CASCA.fronteiras - 1, eBase) > 2.5);
});
ok("rótulo: no planeta inteiro a altura de antes; perto, sobre a imagem", () => {
  const eBase = elevacaoDaBase(13);
  // planeta inteiro (2,5 R): a cidade continua a 0,004 R acima da imagem
  assert.ok(Math.abs(alturaDoRotulo(0.004, 2.5, eBase) - (eBase - 1 + 0.004)) < 1e-12);
  for (const alt of [CHAO_DA_CAMERA, 0.003, 0.05]) {
    const h = alturaDoRotulo(0.008, alt, eBase);
    assert.ok(h < alt, `rótulo acima da câmera a ${alt}`);
    assert.ok(paralaxe(alt, h, eBase) < 1.02, `altitude ${alt}: ${paralaxe(alt, h, eBase).toFixed(3)}`);
  }
});
console.log(`\n  ${n} verificações das cascas\n`);
