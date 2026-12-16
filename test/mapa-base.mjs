// test/mapa-base.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/mapa-base.mjs
//
// O MAPA DE BASE POR TILES: grade, ordem de desenho, cache em disco e a cor.
//
// A base era uma textura única de 4096 px -- 9,8 km por pixel, fixo, nos dois
// modos. Agora é pirâmide do mosaico Sentinel-2 (~9,5 m no nível 13). O que
// este arquivo tranca são os quatro jeitos de isso dar errado de novo.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync, rmSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nivelPara, planoDeTiles, grausPorPixel, tilesEm, tilesMaxDa, NIVEL_MAX, TILE_PX } from "../src/tiles.ts";
import { BASE_FONTE, BASE_TETO_VIVOS, urlDaBase, ATRIBUICAO_BASE } from "../src/mapaBase.ts";
import { ORDEM, ordemDoMapaBase, ordemDoTile } from "../src/ordemDesenho.ts";
import { ENTRADA_S, avancarEntrada } from "../src/piramideGlobo.ts";
import { tileEmDisco } from "../server/tilesEmDisco.js";
import { normalDoTile, nivelDoTerrenoPara, caixaDoTile, NIVEL_TERRENO_MAX } from "../server/relevoTiles.js";
import { encodePNG, decodePNG } from "../server/png.js";

let n = 0;
const ok = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };

console.log("\na grade da base");

await ok("a fonte da base é 256 px até o nível 13 (~9,5 m, o nativo do Sentinel-2)", () => {
  assert.equal(BASE_FONTE.tilePx, 256);
  assert.equal(BASE_FONTE.nivelMax, 13);
  const m = grausPorPixel(13, 256) * 111320;
  assert.ok(m > 9 && m < 10, `${m} m por pixel no nível 13`);
});

// O ORÇAMENTO DA BASE É EM TEXEIS, E NÃO EM CONTAGEM DE TILES. (14/10/2026)
//
// O relato foi "a qualidade do mapa não melhora quando eu aproximo". A base
// vem em 256 px, e 40 tiles dela são um QUARTO dos texeis que 40 tiles de
// 512 px do GIBS entregam -- ela nunca podia ficar nítida. Ver tilesMaxDa em
// src/tiles.ts e os testes em test/tiles.mjs.
await ok("a base tem teto de texeis proprio: ela nao paga cota, paga memoria", () => {
  assert.ok(BASE_FONTE.tetoTexels > 0, "a base voltou ao orçamento por contagem");
  // O teto é de memória de GPU: 12 milhões de texeis são 48 MB de RGBA, 64 com
  // mipmap, e o dobro com o mapa de normais que acompanha cada tile.
  const mb = (BASE_FONTE.tetoTexels * 4) / 1048576;
  assert.ok(mb > 24 && mb < 96, `${mb.toFixed(0)} MB de RGBA na vista atual`);
  // E o teto de vivos tem que caber mais que uma vista cheia, senão a pirâmide
  // despeja tile que acabou de pedir.
  assert.ok(BASE_TETO_VIVOS > BASE_FONTE.tetoTexels / (256 * 256));
});

await ok("sem fonte, nada muda: 512 px e nível 7, como o GIBS sempre foi", () => {
  assert.equal(grausPorPixel(3), grausPorPixel(3, TILE_PX));
  // Uma vista fechada continua parando no nível 7 quando a fonte não é dita.
  assert.equal(nivelPara(0.2, 1920, 1), NIVEL_MAX);
});

await ok("a base vai além do nível 7 na mesma vista, porque tem dado lá", () => {
  const z = nivelPara(0.2, 1920, 1, BASE_FONTE);
  assert.ok(z > NIVEL_MAX, `nível ${z}`);
  assert.equal(nivelPara(1e-6, 1920, 1, BASE_FONTE), 13, "passou do nível máximo da fonte");
});

await ok("a grade é a MESMA: o tile z/y/x da base cobre o mesmo pedaço do mundo", () => {
  // É isto que permite pedir ao EOX com o z/y/x do projeto, sem conversão.
  const a = tilesEm(-47.3, -23.9, -46.0, -23.2, 13);
  assert.ok(a.length > 0);
  for (const t of a) {
    assert.ok(Math.abs((t.leste - t.oeste) - 180 / 2 ** 13) < 1e-9);
    assert.match(urlDaBase(t), /^\/api\/base\/satelite\/13\/\d+\/\d+$/);
  }
});

await ok("vista fechada: dentro do orcamento, e agora casando com a tela", () => {
  // O TETO DEIXOU DE SER 40 TILES. Ele era 40 porque o GIBS paga por
  // requisição; a base é baixada uma vez e guardada em disco, e o que ela paga
  // é memória de GPU. Com o teto antigo esta vista caía um nível -- era o
  // relato de 14/10/2026, "a qualidade não melhora quando eu aproximo".
  const lng0 = -46.7, lat0 = -23.6, lng1 = -46.5, lat1 = -23.5, gw = 0.2, w = 1920, dpr = 1;
  const p = planoDeTiles(lng0, lat0, lng1, lat1, gw, w, dpr, BASE_FONTE);
  const alturaPx = w * ((lat1 - lat0) / gw);
  assert.ok(p.lista.length <= tilesMaxDa(BASE_FONTE, w, alturaPx, dpr),
    `${p.lista.length} tiles passou do orçamento`);
  assert.equal(p.z, nivelPara(gw, w, dpr, BASE_FONTE), "deixou de casar com a tela");
  assert.ok(p.z >= 10, `nível ${p.z}`);
  // E o orçamento antigo derrubava o nível nesta MESMA vista.
  const antes = planoDeTiles(lng0, lat0, lng1, lat1, gw, w, dpr, { tilePx: 256, nivelMax: 13 });
  assert.ok(antes.z < p.z, `o teto antigo daria ${antes.z}, o novo da ${p.z}`);
});

console.log("\na ordem de desenho");

await ok("a base fica ACIMA da esfera e ABAIXO de toda camada de dado", () => {
  for (let z = 0; z <= 13; z++) {
    assert.ok(ordemDoMapaBase(z) > ORDEM.BASE, `nível ${z} abaixo da esfera`);
    assert.ok(ordemDoMapaBase(z) < ORDEM.IMAGEM, `nível ${z} acima da imagem de satélite`);
    assert.ok(ordemDoMapaBase(z) < ordemDoTile(0), `nível ${z} acima da pirâmide de imagem`);
  }
  for (let z = 1; z <= 13; z++) {
    assert.ok(ordemDoMapaBase(z) > ordemDoMapaBase(z - 1), "nível fino precisa desenhar por cima do grosso");
  }
});

console.log("\no tile em disco");

await ok("baixa uma vez, lê do disco depois, e grava no caminho do tile", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "obs-tiles-"));
  try {
    let baixou = 0;
    const baixar = async () => { baixou++; return Buffer.from("imagem"); };
    const a = await tileEmDisco("s2-2025/13/5167/6069.jpg", baixar, raiz);
    const b = await tileEmDisco("s2-2025/13/5167/6069.jpg", baixar, raiz);
    assert.equal(baixou, 1, "baixou de novo o que já estava em disco");
    assert.equal(a.toString(), "imagem"); assert.equal(b.toString(), "imagem");
    assert.equal(readFileSync(join(raiz, "s2-2025/13/5167/6069.jpg"), "utf8"), "imagem");
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

await ok("dois pedidos ao mesmo tempo baixam UMA vez", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "obs-tiles-"));
  try {
    let baixou = 0;
    const baixar = async () => { baixou++; await new Promise((r) => setTimeout(r, 30)); return Buffer.from("x"); };
    await Promise.all([tileEmDisco("a/1.jpg", baixar, raiz), tileEmDisco("a/1.jpg", baixar, raiz)]);
    assert.equal(baixou, 1);
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

await ok("caminho para fora da raiz é recusado, e tile vazio não vira arquivo", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "obs-tiles-"));
  try {
    await assert.rejects(() => tileEmDisco("../fora.jpg", async () => Buffer.from("x"), raiz), /inválido/);
    await assert.rejects(() => tileEmDisco("b/2.jpg", async () => Buffer.alloc(0), raiz), /vazio/);
    assert.ok(!existsSync(join(raiz, "b/2.jpg")));
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

console.log("\na cor da imagem");

await ok("O SHADER DE IMAGEM DO MAPA PLANO CONVERTE A SAÍDA PARA sRGB", () => {
  // O defeito: a textura é marcada sRGB (a GPU decodifica na leitura) e o
  // ShaderMaterial não encodifica de volta sozinho. A mesma cena saía de 2,3 a
  // 3,2 vezes mais escura no mapa do que no globo (medido em 22/09/2026).
  const fonte = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  const raster = fonte.slice(fonte.indexOf("const RASTER_FRAG"), fonte.indexOf("const NOITE_FRAG"));
  assert.ok(raster.includes("#include <colorspace_fragment>"),
    "a imagem do mapa plano voltou a sair em espaço linear numa tela sRGB");
});

await ok("a atribuição do mosaico existe e nomeia a fonte e a licença", () => {
  assert.match(ATRIBUICAO_BASE, /Sentinel-2/);
  assert.match(ATRIBUICAO_BASE, /EOX/);
  const barra = readFileSync(new URL("../src/components/instrument/StatusBar.tsx", import.meta.url), "utf8");
  assert.ok(barra.includes("ATRIBUICAO_BASE"), "a barra de status parou de creditar a base");
});

console.log("\no relevo por tile");

await ok("o teto do dado de elevação é o MESMO no cliente e no servidor", () => {
  // Duas datas, dois defeitos:
  //   22/09 -- pedir 14 devolvia tile nenhum e a normal saía vazia;
  //   23/09 -- o recorte 3D pedia 13 e o servidor recusava acima de 12, com
  //            400 em rajada. Teto desalinhado é sempre isto: um lado pede o
  //            que o outro nega, e o sintoma aparece longe da causa.
  assert.equal(NIVEL_TERRENO_MAX, 13);
  assert.equal(nivelDoTerrenoPara(14, -23.5), 13, "o teto do mapa de normais parou de valer");
  const servidor = readFileSync(new URL("../server/tiles.js", import.meta.url), "utf8");
  assert.match(servidor, /nz > 13\) return false/, "o servidor voltou a recusar o que o cliente pede");
  const fonte = readFileSync(new URL("../src/terrain/sources/terrarium.ts", import.meta.url), "utf8");
  assert.match(fonte, /options\.maxLevel \?\? 13/, "o cliente voltou a pedir além do teto do servidor");
  assert.ok(nivelDoTerrenoPara(8, 0) > nivelDoTerrenoPara(6, 0), "o nível tem que subir com o zoom");
});

await ok("a caixa do tile é a mesma da grade do projeto", () => {
  assert.deepEqual(caixaDoTile(0, 0, 0), { oeste: -180, leste: 0, norte: 90, sul: -90 });
  const c = caixaDoTile(13, 5167, 6069);
  assert.ok(Math.abs(c.oeste + 46.64794921875) < 1e-9 && Math.abs(c.norte + 23.53271484375) < 1e-9);
});

/** Tile terrarium falso: rampa que sobe `porPixel` metros por pixel para LESTE. */
function tileRampa(porPixel) {
  const w = 256, rgba = Buffer.alloc(w * w * 4);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    const v = 32768 + 1000 + i * porPixel;
    const k = (j * w + i) * 4;
    rgba[k] = Math.floor(v / 256); rgba[k + 1] = Math.floor(v) % 256; rgba[k + 2] = 0; rgba[k + 3] = 255;
  }
  return encodePNG(rgba, w, w);
}

await ok("RAMPA PARA LESTE vira normal inclinada para OESTE, no passo métrico certo", async () => {
  const z = 10, y = 500, x = 700;
  const { png, nivelTerreno, fracaoComDado } = await normalDoTile(z, y, x, async () => tileRampa(4));
  assert.equal(fracaoComDado, 1);
  const { rgba } = decodePNG(png);
  const nx = (rgba[(128 * 256 + 128) * 4] / 255) * 2 - 1;
  const nz = (rgba[(128 * 256 + 128) * 4 + 2] / 255) * 2 - 1;
  assert.ok(nx < -0.05, `componente leste ${nx}: a rampa não inclinou a normal`);
  assert.ok(nz > 0.5, "a normal virou para baixo");
  // A inclinação lida tem que ser a do dado: 4 m por pixel do terreno.
  const c = caixaDoTile(z, y, x);
  const passoTerreno = 40075016.686 * Math.cos(((c.norte + c.sul) / 2) * Math.PI / 180) / (2 ** nivelTerreno * 256);
  const esperado = 4 / passoTerreno, medido = -nx / nz;
  assert.ok(Math.abs(medido - esperado) / esperado < 0.15, `inclinação ${medido} contra ${esperado} esperada`);
});

await ok("sem cobertura, o pixel sai como SEM DADO (alfa 0), e não como plano", async () => {
  const { png, fracaoComDado } = await normalDoTile(9, 200, 300, async () => null);
  assert.equal(fracaoComDado, 0);
  const { rgba } = decodePNG(png);
  assert.equal(rgba[3], 0);
  assert.equal(rgba[(100 * 256 + 100) * 4 + 3], 0);
});

await ok("os tiles de elevação são pedidos TODOS DE UMA VEZ, não um a um", async () => {
  // Serial, um tile de normal levava de 6 a 14 s e a imagem de base parava de
  // refinar no navegador, porque as duas coisas disputam as mesmas conexões.
  let emVoo = 0, pico = 0;
  const ler = async () => {
    emVoo++; pico = Math.max(pico, emVoo);
    await new Promise((r) => setTimeout(r, 20));
    emVoo--; return tileRampa(2);
  };
  const { tilesLidos } = await normalDoTile(8, 160, 191, ler);
  assert.ok(tilesLidos > 1, "o caso não exercita mais de um tile");
  assert.equal(pico, tilesLidos, `pico de ${pico} pedidos ao mesmo tempo para ${tilesLidos} tiles`);
});

await ok("o shader do globo e o do mapa plano usam a normal do tile", () => {
  const terra = readFileSync(new URL("../src/globo/terra.ts", import.meta.url), "utf8");
  assert.ok(terra.includes("uTemNormalTile") && terra.includes("texture2D(uNormalTile, vUvDia)"),
    "o globo voltou a sombrear só pela textura global de topografia");
  const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  assert.ok(mapa.includes("BASE_RELEVO_FRAG") && mapa.includes("uTemNormal"),
    "o mapa plano perdeu o relevo do tile");
});

console.log("\na entrada suave das camadas");

await ok("um tile entra em ENTRADA_S segundos, e não num quadro só", () => {
  assert.ok(ENTRADA_S >= 0.15 && ENTRADA_S <= 0.4, `${ENTRADA_S} s está fora da faixa que o olho lê como transição`);
  // A 60 quadros por segundo, a entrada leva vários quadros -- é isso que
  // separa "a imagem ficou nítida" de "peças se encaixando".
  let e = 0, quadros = 0;
  while (e < 1 && quadros < 1000) { e = avancarEntrada(e, 1 / 60); quadros++; }
  assert.ok(quadros >= 8, `entrou em ${quadros} quadros`);
  assert.equal(e, 1);
});

await ok("a entrada é monótona, presa entre 0 e 1, e aguenta dt zero ou negativo", () => {
  assert.equal(avancarEntrada(0, 0), 0);
  assert.equal(avancarEntrada(0.5, -1), 0.5);
  assert.equal(avancarEntrada(0.9, 10), 1);
  assert.equal(avancarEntrada(-3, 0.1), 0 + 0.1 / ENTRADA_S);
  let a = 0;
  for (let i = 0; i < 50; i++) { const b = avancarEntrada(a, 1 / 120); assert.ok(b >= a); a = b; }
});

await ok("O NÍVEL GROSSO SÓ SAI DEPOIS QUE O FINO ENTROU", () => {
  // Era o outro lado do defeito: o nível de baixo era descartado assim que o
  // novo era PEDIDO, e durante o zoom a tela ficava borrada até o novo chegar.
  // Medido nas sequências de zoom: a nitidez do quadro mais fechado subiu 84%.
  const p = readFileSync(new URL("../src/piramideGlobo.ts", import.meta.url), "utf8");
  assert.ok(/novoPronto[\s\S]{0,400}entrada >= 1/.test(p),
    "a pirâmide do globo voltou a descartar o nível grosso antes da hora");
  assert.ok(/if \(!novoPronto && item\.z < z\) continue;/.test(p));
  const m = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  assert.ok(/novoPronto[\s\S]{0,400}entrada \?\? 0\) >= 1/.test(m),
    "o mapa plano voltou a descartar o nível grosso antes da hora");
});

await ok("os tiles que entram são transparentes: sem isso a mistura não existe", () => {
  const terra = readFileSync(new URL("../src/globo/terra.ts", import.meta.url), "utf8");
  const tile = terra.slice(terra.indexOf("export function materialDoTileDeBase"));
  assert.ok(tile.includes("transparent: true"), "o tile do globo voltou a ser opaco");
  assert.ok(tile.includes("uOpacidadeTile: { value: 0 }"), "o tile do globo nasce opaco de novo");
  assert.ok(terra.includes("gl_FragColor = vec4(cor, uOpacidadeTile);"),
    "o shader da superfície parou de respeitar a entrada do tile");
  const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  assert.ok(/uFade: { value: 0 },\s*\n\s*uNormal/.test(mapa), "o tile de base do mapa plano nasce opaco");
  assert.ok(mapa.includes("this.entrarTiles(dt);"), "o laço do mapa plano parou de animar a entrada");
});

console.log(`\n  ${n} verificações do mapa de base\n`);
