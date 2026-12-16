// test/referencias.mjs
// -----------------------------------------------------------------------------
// CADA REFERÊNCIA ESCONDE O QUE DIZ, E SÓ ISSO. (15/10/2026)
// -----------------------------------------------------------------------------
// Pedido de 15/10: opções de mostrar ou não cidades, países, estradas,
// reservas. Ver src/referencias.ts: a tabela de decisão é uma só para os dois
// motores, e é ela que este arquivo fixa -- mais a prova de que a camada de
// linhas de fato deixa de desenhar a classe escondida.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import {
  REFERENCIAS, REFERENCIAS_PADRAO, fronteirasOcultas, viasOcultas, areasOcultas,
  rotuloOculto, lerReferencias,
} from "../src/referencias.ts";
import { COSTA, PAIS, ESTADO } from "../src/fronteirasBin.ts";
import { VIA } from "../src/estradas.ts";
import { AREA } from "../src/areasBin.ts";
import { FronteirasGlobo } from "../src/fronteiras.ts";

let n = 0, mal = 0;
const ok = (nome, fn) => {
  try { fn(); n++; console.log("  ok  " + nome); }
  catch (e) { mal++; console.log("  X   " + nome + " :: " + e.message); }
};
const com = (mudancas) => ({ ...REFERENCIAS_PADRAO, ...mudancas });

console.log("\na tabela");

ok("o padrão é tudo ligado: a tela de antes, sem surpresa", () => {
  assert.ok(REFERENCIAS.length >= 10);
  for (const r of REFERENCIAS) assert.equal(REFERENCIAS_PADRAO[r.chave], true, r.chave);
  assert.equal(fronteirasOcultas(REFERENCIAS_PADRAO).size, 0);
  assert.equal(viasOcultas(REFERENCIAS_PADRAO).size, 0);
  for (const c of Object.values(AREA)) assert.equal(areasOcultas(REFERENCIAS_PADRAO)(c), false);
});

ok("países, estados e costa escondem a própria classe de linha", () => {
  assert.deepEqual([...fronteirasOcultas(com({ paises: false }))], [PAIS]);
  assert.deepEqual([...fronteirasOcultas(com({ estados: false }))], [ESTADO]);
  assert.deepEqual([...fronteirasOcultas(com({ costa: false }))], [COSTA]);
});

ok("ruas escondem a malha miúda e deixam as rodovias", () => {
  const s = viasOcultas(com({ ruas: false }));
  for (const v of [VIA.local, VIA.servico, VIA.terciaria, VIA.trilha, VIA.caminho]) assert.ok(s.has(v), `via ${v}`);
  for (const v of [VIA.rodovia, VIA.expressa, VIA.primaria, VIA.secundaria, VIA.ferrovia]) assert.ok(!s.has(v), `via ${v}`);
  assert.deepEqual([...viasOcultas(com({ ferrovias: false }))], [VIA.ferrovia]);
});

ok("toda classe de via e de área tem dono na tabela", () => {
  const tudoDesligado = Object.fromEntries(REFERENCIAS.map((r) => [r.chave, false]));
  const vias = viasOcultas(tudoDesligado);
  for (const v of Object.values(VIA)) assert.ok(vias.has(v), `a via ${v} não tem interruptor`);
  const area = areasOcultas(tudoDesligado);
  for (const c of Object.values(AREA)) assert.ok(area(c), `a classe de área ${c} não tem interruptor`);
});

ok("reservas: conservação e terra indígena são interruptores separados", () => {
  const sem = areasOcultas(com({ conservacao: false }));
  assert.ok(sem(AREA.PARQUE_NACIONAL) && sem(AREA.PROTECAO_INTEGRAL) && sem(AREA.USO_SUSTENTAVEL));
  assert.ok(!sem(AREA.TERRA_INDIGENA), "esconder conservação levou a terra indígena junto");
  assert.ok(areasOcultas(com({ indigenas: false }))(AREA.TERRA_INDIGENA));
  assert.ok(areasOcultas(com({ agua: false }))(AREA.RIO));
  assert.ok(areasOcultas(com({ cobertura: false }))(AREA.PREDIO));
});

ok("os nomes: país, estado, cidade e área, cada um no seu interruptor", () => {
  const e = com({ cidades: false, paises: false });
  assert.ok(rotuloOculto(e, "city"));
  assert.ok(rotuloOculto(e, "country") && rotuloOculto(e, "country-dim"));
  assert.ok(!rotuloOculto(e, "state") && !rotuloOculto(e, "area"));
  assert.ok(rotuloOculto(com({ nomesDeAreas: false }), "area"));
  // isóbaras não são referência: nenhum interruptor daqui as esconde
  assert.ok(!rotuloOculto(Object.fromEntries(REFERENCIAS.map((r) => [r.chave, false])), "iso-low"));
});

ok("o que veio do armazenamento é lido com tolerância", () => {
  assert.deepEqual(lerReferencias(null), REFERENCIAS_PADRAO);
  assert.deepEqual(lerReferencias("{quebrado"), REFERENCIAS_PADRAO);
  const e = lerReferencias(JSON.stringify({ ruas: false, inventada: false, paises: "não" }));
  assert.equal(e.ruas, false);
  assert.equal(e.paises, true, "valor que não é booleano não pode desligar nada");
  assert.ok(!("inventada" in e));
});

console.log("\na camada de linhas obedece");

ok("esconder PAÍS tira os segmentos de país e deixa os de costa", () => {
  const cena = new THREE.Scene();
  const f = new FronteirasGlobo(cena, { raio: 100 });
  // duas polilinhas: costa com 3 pontos (2 segmentos), país com 4 (3 segmentos)
  const fr = {
    linhas: 2, pontos: 7, meta: {},
    comprimentos: new Uint32Array([3, 4]),
    classes: new Uint8Array([COSTA, PAIS]),
    coordenadas: new Float32Array([-43, -23, -42.9, -23.1, -42.8, -23.1, -44, -22, -44.1, -22.1, -44.2, -22.2, -44.3, -22.3]),
  };
  const item = { z: 5, linha: null, fr, vivo: true, pronto: true };
  f.tiles.set("5/0/0", item);
  f.montarGlobo(5, item, fr);
  assert.equal(item.linha.geometry.getAttribute("position").count, (2 + 3) * 2);
  f.definirClassesOcultas(new Set([PAIS]));
  assert.equal(item.linha.geometry.getAttribute("position").count, 2 * 2, "o país continuou desenhado");
  f.definirClassesOcultas(new Set([PAIS, COSTA]));
  assert.equal(item.linha, null, "tile sem nada visível ainda tem geometria");
  f.definirClassesOcultas(new Set());
  assert.equal(item.linha.geometry.getAttribute("position").count, 10, "voltar a mostrar não refez tudo");
});

const globo = readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");

ok("os dois motores aplicam as três tabelas", () => {
  for (const [nome, fonte] of [["globo", globo], ["mapa plano", mapa]]) {
    assert.match(fonte, /fronteiras\?\.definirClassesOcultas\(fronteirasOcultas\(e\)\)/, `${nome}: fronteiras`);
    assert.match(fonte, /estradas\?\.definirClassesOcultas\(viasOcultas\(e\)\)/, `${nome}: vias`);
    assert.match(fonte, /areas\?\.definirClassesOcultas\(areasOcultas\(e\)\)/, `${nome}: áreas`);
  }
  assert.match(globo, /rotuloOculto\(this\.referencias, tier\)/, "o globo não filtra os nomes");
});

console.log(mal ? `\n  ${mal} FALHA(S)\n` : `\n  ${n} verificacoes\n`);
process.exit(mal ? 1 : 0);
