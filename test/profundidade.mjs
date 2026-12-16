// test/profundidade.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/profundidade.mjs
//
// "UMA CAMADA DE TILES QUE PISCA TODA VEZ QUE MOVO O GLOBO." (23/09/2026)
//
// Duas coisas separadas saíram desta queixa, e só a primeira era a causa.
//
//   1. GEOMETRIA (a causa). O tile é um setor de esfera e a esfera do globo é
//      outra esfera. Os vértices dos dois caem sobre a superfície exata; entre
//      eles, cada polígono afunda pela SUA sagita. O tile estava elevado 0,02
//      unidade e afundava até 0,21 — ou seja, ficava por dentro da esfera no
//      meio de cada quadrilátero, e o teste de profundidade o recusava ali.
//      O mosaico triangular que se via era isso, e mudava com a câmera porque
//      o que muda é qual polígono ganha cada pixel.
//
//   2. PRECISÃO (real, mas não era isto). O globe.gl deixa near em 0,05 e far
//      em 125.000 — razão de 2,5 milhões num buffer de 24 bits. Na vista de
//      abertura o menor degrau distinguível era MAIOR que a separação entre as
//      camadas. Não produzia as cunhas, mas deixava todo o resto no limite.
//
// O defeito 1 só se manifestou quando o tile passou a respeitar profundidade,
// no mesmo dia, para a malha 3D voltar a tapá-lo. Antes ele era desenhado por
// cima de tudo e a geometria não tinha como aparecer.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { segmentosDoSetor, sagitaDoSetor, folgaDoSetor } from "../src/piramideGlobo.ts";
import { planoDeCorte, degrauDeProfundidade, RAIOS_ATE_O_FUNDO } from "../src/globo/profundidade.ts";
import { CASCA, CHAO_DA_CAMERA } from "../src/globo/cascas.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

/** O globo tem raio 100 na cena do globe.gl, e a esfera dele tem 90x45. */
const RAIO = 100;
const SEG_DA_ESFERA = 360 / 90;   // 4 graus

/** As formas de tile que as fontes do projeto produzem, em graus. */
const FORMAS = [[180, 180], [90, 90], [45, 45], [22.5, 22.5], [11.25, 11.25], [2.8, 2.8], [0.35, 0.35]];

console.log("\na sagita do setor");

ok("O TILE NUNCA AFUNDA DENTRO DA ESFERA, em nenhum eixo", () => {
  // A garantia: o polígono da esfera nunca passa do raio verdadeiro -- ele só
  // afunda. Então basta o tile ficar acima do raio verdadeiro em todo ponto.
  for (const [lng, lat] of FORMAS) {
    const sag = Math.max(
      sagitaDoSetor(lng, segmentosDoSetor(lng)),
      sagitaDoSetor(lat, segmentosDoSetor(lat)),
    );
    const folga = folgaDoSetor(lng, lat);
    assert.ok(folga > sag, `tile ${lng}x${lat}: folga ${folga} nao cobre a sagita ${sag}`);
    assert.ok(folga >= sag * 1.9, `tile ${lng}x${lat}: margem de apenas ${(folga / sag).toFixed(2)}x`);
  }
});

ok("OS DOIS EIXOS, e este foi o furo da primeira tentativa", () => {
  // A contagem meridional saía de `segs / 2`, o que só vale se o tile for duas
  // vezes mais largo que alto. Num tile de 180x180 isso dava 36 segmentos em
  // latitude -- 5 graus, o dobro do de longitude -- e a sagita de 0,095
  // passava por cima da folga de 0,048. As cunhas escuras sobre o oceano
  // continuaram na tela até isto.
  const antigo = Math.max(4, Math.round(segmentosDoSetor(180) / 2));
  const sagAntiga = RAIO * sagitaDoSetor(180, antigo);
  assert.ok(Math.abs(sagAntiga - 0.0952) < 1e-3, `sagita meridional antiga ${sagAntiga}`);
  assert.ok(sagAntiga > RAIO * folgaDoSetor(180, 180), "a regra antiga deveria falhar aqui");
  assert.equal(segmentosDoSetor(180), 72, "o alvo de 2,5 grau mudou sem aviso");
});

ok("o segmento do tile é MAIS FINO que o da esfera do globo", () => {
  // Não é obrigatório para a garantia acima, mas é o que evita que o tile
  // pareça facetado ao lado de uma esfera lisa.
  for (const [lng, lat] of FORMAS) {
    for (const g of [lng, lat]) {
      const ang = g / segmentosDoSetor(g);
      assert.ok(ang <= SEG_DA_ESFERA, `segmento de ${ang.toFixed(2)} grau em ${g} grau de tile`);
    }
  }
});

ok("a folga antiga (0,0002 + z/100000) não bastava nos níveis da abertura", () => {
  // Medido: z=0 afundava 0,194 dentro da esfera, z=1 0,032, z=2 0,002. Do
  // nível 4 em diante sobrava -- por isso o zoom fechado nunca mostrou nada.
  const antiga = (z) => 0.0002 + z * 0.00001;
  for (const [z, lng, lat] of [[0, 360, 180], [1, 180, 90], [2, 90, 45], [3, 45, 22.5]]) {
    assert.ok(antiga(z) < folgaDoSetor(lng, lat),
      `a folga antiga do nivel ${z} bastaria, e nao deveria`);
  }
});

console.log("\nos planos de corte");

ok("o degrau do buffer cai ORDENS DE GRANDEZA abaixo da separação", () => {
  const teto = RAIO * 1.08;  // a casca da atmosfera
  for (const alt of [4, 1.6, 0.6, 0.1, 0.02]) {
    const dist = RAIO * (1 + alt);
    const { near, far } = planoDeCorte(dist, RAIO, teto);
    const degrau = degrauDeProfundidade(dist - RAIO, near, far);
    const separacao = RAIO * folgaDoSetor(45, 45);
    assert.ok(separacao / degrau > 100,
      `alt ${alt}: folga de apenas ${(separacao / degrau).toFixed(1)}x`);
  }
});

ok("E COM OS PLANOS DO globe.gl a folga ANTIGA ficava abaixo do degrau", () => {
  const antes = degrauDeProfundidade(160, 0.05, 125000);   // alt 1,6
  assert.ok(Math.abs(antes - 0.0305) < 1e-3, `degrau antigo ${antes}`);
  assert.ok(0.02 / antes < 1, "a folga antiga ficava abaixo do degrau antigo");
  assert.ok(0.02 / degrauDeProfundidade(400, 0.05, 125000) < 0.15, "a 4 raios era um decimo");
});

ok("o near NUNCA passa da coisa mais próxima: nada é cortado", () => {
  const teto = RAIO * 1.08;
  for (const alt of [4, 1.6, 0.6, 0.1, 0.02, 0.001]) {
    const dist = RAIO * (1 + alt);
    const { near, far } = planoDeCorte(dist, RAIO, teto);
    assert.ok(near > 0, `near ${near} em alt ${alt}`);
    if (dist > teto) assert.ok(near < dist - teto + 1e-9, `near ${near} cortaria a casca em alt ${alt}`);
    assert.ok(far > dist + RAIO, `far ${far} nao alcanca o outro lado do planeta`);
  }
});

ok("NO CHÃO DA CÂMERA o near fica aquém da casca mais alta (27/09/2026)", () => {
  // Medido na bancada: câmera a 0,02 sobre a esfera, estradas a 0,011, near
  // antigo 0,01 -- as estradas sob a câmera eram cortadas pelo near.
  const topo = RAIO * CASCA.marcadores;
  for (const alt of [CHAO_DA_CAMERA, 0.0002, 0.001, 0.01]) {
    const dist = RAIO * (1 + alt);
    const { near } = planoDeCorte(dist, RAIO, RAIO * 1.08, topo);
    assert.ok(near < dist - topo, `alt ${alt}: near ${near} corta a casca a ${(dist - topo).toFixed(5)}`);
    // e a precisão no horizonte continua separando cascas de 6 m (1e-5 raio)
    const horizonte = Math.sqrt(2 * RAIO * (dist - RAIO));
    assert.ok(degrauDeProfundidade(horizonte, near, dist + RAIO * RAIOS_ATE_O_FUNDO) < RAIO * 1e-5,
      `alt ${alt}: degrau no horizonte maior que a separação das cascas`);
  }
});

ok("o far alcança o fundo da cena, medido em 500 raios", () => {
  assert.ok(RAIOS_ATE_O_FUNDO > 500, "a esfera de estrelas ficaria fora do far");
  const { far } = planoDeCorte(RAIO * 5, RAIO, RAIO * 1.08);
  assert.ok(far >= RAIO * 5 + RAIO * 500, `far ${far}`);
});

ok("o piso da câmera NÃO segue o near, que agora se mexe", () => {
  // O piso saía de `camera.near`, e com o near variável ele subiria junto:
  // quanto mais longe a câmera, menos perto se poderia chegar depois.
  const src = readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
  const f = src.slice(src.indexOf("private ajustarCamera("), src.indexOf("private ajustarProfundidade("));
  // Constante declarada em globo/cascas.ts desde 27/09 (e não mais 1,00055), e
  // desde 14/10 o piso é calculado em globo/camera.ts -- porque `minDistance`
  // é medido a partir do alvo da órbita, que deixou de ser a origem.
  const cam = readFileSync(new URL("../src/globo/camera.ts", import.meta.url), "utf8");
  assert.ok(/FOLGA_DO_CHAO = CHAO_DA_CAMERA/.test(cam), "o piso deixou de vir das cascas");
  assert.ok(!/camera\(\)\.near|cam\.near/.test(f.slice(0, f.indexOf("pisoDoChao") + 60)), "o piso voltou a ler o near");
  assert.ok(!/camera\?\.\(\)\?\.near/.test(f), "o near voltou a entrar na conta do piso");
});

console.log(`\n  ${n} verificações de profundidade e sagita\n`);
