// test/cobertura.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/cobertura.mjs
//
// "QUANDO ENTRO NA ABA 3D O MAPA E OUTROS MODAIS SOMEM." (26/09/2026)
//
// Não sumiam: paravam. A superfície de trás era suspensa toda vez que o
// recorte 3D abria, com a justificativa escrita no código de que "o painel
// cobre a vista inteira". Medido no navegador, janela de 1440×900: o painel
// ocupa 740×499, ou 28% da área -- e os outros 72% ficavam congelados,
// `quadros: 0`, sem responder a hora, camada ou giro, até fechar o recorte.
//
// A premissa não era absurda; ela só nunca tinha sido medida.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fracaoCoberta, tapaAVista, LIMIAR_DE_COBERTURA } from "../src/render/cobertura.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

console.log("\nquanto o painel tapa de verdade");

ok("A JANELA MEDIDA NA QUEIXA tapa 28% e NÃO justifica parar o fundo", () => {
  const painel = { x: 313, y: 120, w: 740, h: 499 };
  const f = fracaoCoberta(painel, 1440, 900);
  assert.ok(Math.abs(f - 0.285) < 0.005, `fração ${f.toFixed(3)}`);
  assert.equal(tapaAVista(painel, 1440, 900), false, "voltou a parar o mapa que está à vista");
});

ok("tapando a vista inteira, ceder a placa continua certo", () => {
  assert.equal(tapaAVista({ x: 0, y: 0, w: 1440, h: 900 }, 1440, 900), true);
  // A franja da borda arredondada não conta: 99% ainda é "não há o que ver".
  assert.equal(tapaAVista({ x: 0, y: 0, w: 1436, h: 898 }, 1440, 900), true);
});

ok("SÓ A INTERSEÇÃO CONTA: janela arrastada para fora não tapa o que não cobre", () => {
  // Uma janela de tela cheia arrastada meio para fora cobre metade.
  const f = fracaoCoberta({ x: 720, y: 0, w: 1440, h: 900 }, 1440, 900);
  assert.ok(Math.abs(f - 0.5) < 1e-9, `fração ${f}`);
  assert.equal(tapaAVista({ x: 720, y: 0, w: 1440, h: 900 }, 1440, 900), false);
  // E negativa nos dois eixos, idem.
  assert.equal(fracaoCoberta({ x: -1440, y: 0, w: 1440, h: 900 }, 1440, 900), 0);
});

ok("sem janela, sem cobertura; vista degenerada não divide por zero", () => {
  assert.equal(tapaAVista(null, 1440, 900), false);
  assert.equal(fracaoCoberta({ x: 0, y: 0, w: 10, h: 10 }, 0, 0), 0);
  assert.ok(Number.isFinite(fracaoCoberta({ x: 0, y: 0, w: 10, h: 10 }, -5, 900)));
});

ok("o limiar é folga de borda, não meia tela", () => {
  assert.ok(LIMIAR_DE_COBERTURA > 0.9 && LIMIAR_DE_COBERTURA <= 1,
    `limiar ${LIMIAR_DE_COBERTURA} deixou de ser folga de borda`);
});

console.log("\no empilhamento do palco");

ok("O PALCO DO GLOBO CRIA CONTEXTO, e os rótulos param de vazar", () => {
  // Os rótulos de lugar são HTML (three-globe, `htmlElementsData`) dentro de
  // `.scene-container`, que é `position: relative` com `z-index: auto` -- não
  // cria contexto. O z-index deles competia direto com o das janelas, e
  // "ILHAS MALVINAS" saía escrito por cima do painel do recorte 3D.
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const bloco = css.slice(css.indexOf(".stage {"), css.indexOf(".stage-tela"));
  assert.ok(/position:\s*absolute/.test(bloco), "o palco deixou de ser posicionado");
  assert.ok(/z-index:\s*0/.test(bloco), "o palco voltou a não criar contexto de empilhamento");
});

ok("e as janelas continuam acima dele", () => {
  const bloco = readFileSync(new URL("../src/css/bloco.css", import.meta.url), "utf8");
  const z = Number(/z-index:\s*(\d+)/.exec(bloco.slice(bloco.indexOf(".bloco")))?.[1]);
  assert.ok(z >= 1, `a janela do recorte ficou em z-index ${z}, dentro da faixa do palco`);
});

console.log(`\n  ${n} verificações de cobertura e empilhamento\n`);
