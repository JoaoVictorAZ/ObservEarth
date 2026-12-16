// test/terrain-camadas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-camadas.mjs
//
// E7.4 e E7.5 — as camadas de análise sobre a malha, sem navegador.
//
// O navegador (tools/terrain-analise-probe.mjs) prova que o GLSL compila, que
// trocar de camada não cria malha e que a análise real chega ao fim. O que ele
// NÃO prova, e este arquivo prova:
//
//   1. a codificação em 8 bits não troca a CLASSE de um valor longe da fronteira
//      -- a cor diz "ondulado" só onde a análise disse ondulado;
//   2. o texel que o shader lê para um ponto é o texel onde a célula daquele
//      ponto foi escrita -- disposição e codificação concordam;
//   3. o GLSL é gerado das mesmas tabelas que a legenda mostra;
//   4. trocar de camada e mover o sol não passam por nada que reconstrua malha.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { CLASSES_DE_RELEVO, RUMOS, LIMITE_DA_ORIENTACAO_GRAUS, classeDeDeclividade, rumoDe,
  codificarTile, decodificar, layoutDoAtlas, texelEm, glslDasCamadas, ESTADO } from "../src/terrain/analysis/atlas.ts";
import { planejarAnalise } from "../src/terrain/analysis/plano.ts";
import { SyntheticSource } from "../src/terrain/sources/synthetic.ts";
import { tileEmMercator, WORLD_METERS, project } from "../src/terrain/core/spatial.ts";
import { GPUResourceManager } from "../src/terrain/resources/gpu.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const fonte = (c) => readFileSync(new URL(c, import.meta.url), "utf8");

/** Um tile com os valores pedidos, no formato que o atlas recebe. */
function tile(T, f) {
  const d = new Float32Array(T * T), o = new Float32Array(T * T), s = new Float32Array(T * T), v = new Uint8Array(T * T);
  for (let k = 0; k < T * T; k++) { const r = f(k); d[k] = r.d; o[k] = r.o; s[k] = r.s; v[k] = r.v ?? 1; }
  return { gradiente: { declividadeGraus: d, orientacaoGraus: o, valido: v }, sombreamento: s };
}
const texel = (buf, k) => [buf[k * 4], buf[k * 4 + 1], buf[k * 4 + 2], buf[k * 4 + 3]];

console.log("\ncodificação: a cor não troca a classe");

ok("as classes da EMBRAPA saem de atan(p/100), e a legenda e o shader usam as mesmas", () => {
  const esperado = [3, 8, 20, 45, 75].map(p => Math.atan(p / 100) * 180 / Math.PI);
  esperado.forEach((g, k) => assert.ok(Math.abs(CLASSES_DE_RELEVO[k].ateGraus - g) < 1e-12));
  const glsl = glslDasCamadas();
  for (const c of CLASSES_DE_RELEVO.slice(0, -1)) assert.ok(glsl.includes(c.ateGraus.toFixed(6)), `limite ${c.nome} fora do shader`);
  assert.ok(!glsl.includes("`"), "crase dentro do GLSL (regra 1 do CLAUDE.md)");
  // No RAMO DA ORIENTAÇÃO, e não só em algum lugar do texto: o limite é o
  // mesmo número do fim da classe Plano, que já aparece na função de
  // declividade -- procurar o número solto passaria sem o ramo existir.
  const ramo = glsl.slice(glsl.indexOf("if(camada<2.5){"), glsl.indexOf("corDoRumo(t.g*360.0)"));
  assert.ok(ramo.includes("90.0*t.r*t.r<" + LIMITE_DA_ORIENTACAO_GRAUS.toFixed(6)),
    "o ramo da orientação não aplica o limite da classe Plano");
});

ok("declividade: erro de codificação medido, e nenhuma troca de classe longe da fronteira", () => {
  // Varre 0..90° em passos finos; para cada valor mede o erro do vaivém e se a
  // classe mudou. Troca de classe só é aceitável DENTRO do meio-degrau local
  // da codificação em raiz -- e é essa folga que o teste mede e registra.
  let pior = 0, trocas = 0, piorDistancia = 0;
  const T = 1, buf = new Uint8Array(4);
  for (let g = 0; g <= 90; g += 0.001) {
    codificarTile(tile(T, () => ({ d: g, o: 45, s: 0.5 })), T, buf, 0);
    const dec = decodificar(...texel(buf, 0)).declividade;
    pior = Math.max(pior, Math.abs(dec - g));
    if (classeDeDeclividade(dec) !== classeDeDeclividade(g)) {
      trocas++;
      const dist = Math.min(...CLASSES_DE_RELEVO.slice(0, -1).map(c => Math.abs(c.ateGraus - g)));
      piorDistancia = Math.max(piorDistancia, dist);
    }
  }
  // Meio-degrau da raiz em g: 90 * sqrt(g/90) / 255. No maior limite (36,87°)
  // isso é 0,226°; no menor (1,72°), 0,049°.
  const meioDegrauMax = 90 * Math.sqrt(CLASSES_DE_RELEVO[4].ateGraus / 90) / 255;
  console.log(`      erro máximo ${pior.toFixed(3)}° · trocas de classe só a até ${piorDistancia.toFixed(3)}° da fronteira`
    + ` (meio-degrau no limite mais alto: ${meioDegrauMax.toFixed(3)}°)`);
  assert.ok(pior <= 90 / 255 + 1e-9, `erro de ${pior}° acima de um degrau`);
  assert.ok(piorDistancia <= meioDegrauMax + 1e-6, `classe trocada a ${piorDistancia}° da fronteira`);
});

ok("orientação: erro ≤ meio degrau, e o rumo de 8 classes só muda na fronteira", () => {
  const buf = new Uint8Array(4); let pior = 0;
  for (let a = 0; a < 360; a += 0.01) {
    codificarTile(tile(1, () => ({ d: 30, o: a, s: 0.5 })), 1, buf, 0);
    const dec = decodificar(...texel(buf, 0)).orientacao;
    const dif = Math.min(Math.abs(dec - a), 360 - Math.abs(dec - a));
    pior = Math.max(pior, dif);
  }
  assert.ok(pior <= 360 / 255 / 2 + 1e-9, `erro de ${pior}°`);
  // Norte envolve o zero: 350° e 10° são o MESMO rumo.
  assert.equal(rumoDe(350), rumoDe(10));
  assert.equal(RUMOS[rumoDe(180)].sigla, "S");
  assert.equal(RUMOS[rumoDe(90)].sigla, "L");
});

ok("estado: plano, sem resultado e fatia não escrita nunca se confundem com dado", () => {
  const T = 2, buf = new Uint8Array(T * T * 4).fill(123);
  codificarTile(tile(T, (k) => [
    { d: 0, o: NaN, s: 0.7 },            // plano exato: orientação indefinida
    { d: 12, o: 200, s: 0.3 },           // definido
    { d: 12, o: 200, s: 0.3, v: 0 },     // SEM RESULTADO
    { d: 1, o: 10, s: 0.5 },             // declive abaixo da classe Plano
  ][k]), T, buf, 0);
  // Linhas invertidas: a célula k=0 (linha 0, norte) está na linha T-1 da textura.
  const em = (i, j) => decodificar(...texel(buf, (T - 1 - j) * T + i));
  assert.equal(em(0, 0).estado, "plano");
  assert.equal(em(1, 0).estado, "definido");
  assert.equal(em(0, 1).estado, "sem-resultado");
  assert.equal(em(0, 1).declividade, null, "sem resultado ganhou declividade");
  assert.equal(em(1, 1).rumoVisivel, false, "rumo mostrado abaixo da classe Plano");
  assert.equal(em(1, 0).rumoVisivel, true);
  // A textura começa zerada: fatia que ainda não chegou lê SEM RESULTADO.
  assert.equal(decodificar(0, 0, 0, 0).estado, "sem-resultado");
  assert.equal(ESTADO.SEM_RESULTADO, 0);
});

console.log("\ndisposição: o texel lido é o texel escrito");

function conferirDisposicao(extent) {
  const fonteS = new SyntheticSource({ tileSize: 8, maxLevel: 10 });
  const plano = planejarAnalise(fonteS.info, { extent, teto: 16 });
  const oeste = project(extent.west, extent.south), leste = project(extent.east > extent.west ? extent.east : extent.east + 360, extent.north);
  const regiao = { space: "EPSG:3857+height", min: [oeste[0], oeste[1], 0], max: [leste[0], leste[1], 0] };
  const T = 8, l = layoutDoAtlas(plano, regiao, T);
  assert.equal(l.colunas * l.linhas, plano.tiles.length, "o plano não é um retângulo de fatias");
  let conferidos = 0;
  for (const t of plano.tiles) {
    const m = tileEmMercator(t, regiao), fatia = l.fatias.get(`${t.z}/${t.x}/${t.y}`);
    for (const [i, j] of [[0, 0], [T - 1, 0], [0, T - 1], [T - 1, T - 1], [3, 5]]) {
      const x = m.west + (i + 0.5) * l.vao / T, y = m.north - (j + 0.5) * l.vao / T;
      const r = texelEm(l, x, y);
      assert.deepEqual(r, { fatia, i, jTextura: T - 1 - j }, `tile ${t.x}/${t.y} célula ${i},${j}`);
      conferidos++;
    }
  }
  return { plano, l, regiao, conferidos };
}

ok("centro de cada célula cai na fatia e no texel onde codificarTile a escreveu", () => {
  const { conferidos, l } = conferirDisposicao({ west: 20, east: 40, south: -10, north: 10 });
  console.log(`      ${conferidos} células conferidas em ${l.colunas}×${l.linhas} fatias`);
});

ok("ANTIMERIDIANO: fatias dos dois lados de 180° lado a lado, sem buraco", () => {
  const { plano, l } = conferirDisposicao({ west: 178, east: -178, south: -18, north: -16 });
  const n = 2 ** plano.nivel;
  assert.ok(plano.tiles.some(t => t.x === n - 1) && plano.tiles.some(t => t.x === 0));
  assert.equal(new Set(l.fatias.values()).size, plano.tiles.length, "duas fatias no mesmo lugar");
});

ok("a convenção do uDesloc no shader é a mesma do espelho em JavaScript", () => {
  // O shader faz p = vXY + uDesloc, com uDesloc = origem - (oeste, norte), e
  // fx = p.x / vao, fy = -p.y / vao. Refeito aqui a partir da posição LOCAL
  // e comparado com `texelEm`, que parte da posição absoluta: se o sinal de
  // uma das duas estivesse trocado, o atlas sairia espelhado no eixo norte-sul.
  const { l, regiao } = conferirDisposicao({ west: 20, east: 40, south: -10, north: 10 });
  const origem = [(regiao.min[0] + regiao.max[0]) / 2, (regiao.min[1] + regiao.max[1]) / 2];
  const desloc = [origem[0] - l.oeste, origem[1] - l.norte];
  for (let k = 0; k < 200; k++) {
    const x = regiao.min[0] + (regiao.max[0] - regiao.min[0]) * ((k * 0.618) % 1);
    const y = regiao.min[1] + (regiao.max[1] - regiao.min[1]) * ((k * 0.382) % 1);
    const px = (x - origem[0]) + desloc[0], py = (y - origem[1]) + desloc[1];
    const fx = px / l.vao, fy = -py / l.vao;
    const esperado = texelEm(l, x, y);
    if (!esperado) continue;
    assert.equal(Math.floor(fy) * l.colunas + Math.floor(fx), esperado.fatia);
  }
  const cena = fonte("../src/terrain/adapters/tiledScene.ts");
  assert.match(cena, /uDesloc\.value as THREE\.Vector2\)\.set\(this\.origin\[0\]-l\.oeste,this\.origin\[1\]-l\.norte\)/,
    "tiledScene deixou de definir uDesloc como origem menos (oeste, norte)");
  assert.ok(glslDasCamadas().includes("fy=-p.y/uVao"));
});

console.log("\norçamento: a unidade de upload é a fatia");

ok("16 fatias de 256² (4 MiB) passam declarando a unidade; sem declarar, são recusadas", () => {
  const gpu = new GPUResourceManager({ getContext: () => ({}), resetState() {}, initTexture() {} },
    { byteLimit: 64 * 1024 ** 2, chunkBytes: 2 * 1024 ** 2, frameBytes: 4 * 1024 ** 2 });
  const T = 256, fatias = 16;
  const tex = new THREE.DataArrayTexture(new Uint8Array(T * T * 4 * fatias), T, T, fatias);
  assert.throws(() => gpu.retainTexture(tex), /unidade de upload/, "a regra da E3.4 deixou de valer");
  const soltar = gpu.retainTexture(tex, T * T * 4);
  const usados = gpu.snapshot().bytes?.resident ?? gpu.budget.snapshot().resident;
  assert.ok(usados >= T * T * 4 * fatias, `residência contada como ${usados}, e não pelo tamanho total`);
  soltar();
  assert.equal(gpu.budget.snapshot().resident, 0);
});

console.log("\ntrocar de camada não reconstrói nada");

/** O corpo de um método da classe, lido do fonte. */
function corpo(src, nome) {
  const i = src.indexOf(`\n  ${nome}(`);
  assert.ok(i >= 0, `${nome} sumiu`);
  let k = src.indexOf("{", i), prof = 0, j = k;
  for (; j < src.length; j++) { if (src[j] === "{") prof++; else if (src[j] === "}" && --prof === 0) break; }
  return src.slice(k, j + 1);
}

ok("definirCamada e definirSol não tocam em malha, backend, manager nem configure", () => {
  // Teste de FONTE, como o da E5.2: a alternativa exigiria WebGL. Ele é fraco
  // contra reescrita e forte contra o que de fato acontece -- alguém chamar
  // configure() "para garantir", meses depois, sem que nada falhe.
  const cena = fonte("../src/terrain/adapters/tiledScene.ts");
  for (const nome of ["definirCamada", "definirSol"]) {
    const c = corpo(cena, nome);
    for (const proibido of ["configure(", "clearMeshes(", "new THREE.Mesh", "this.backend", "this.manager", "Geometry"]) {
      assert.ok(!c.includes(proibido), `${nome} chama ${proibido}`);
    }
  }
  // E a malha só é criada num lugar, contado.
  assert.equal((cena.match(/new THREE\.Mesh\(resource\.terrain/g) ?? []).length, 1);
  assert.match(cena, /this\.malhasCriadas\+\+;mesh=new THREE\.Mesh\(resource\.terrain/);
});

ok("a fachada do recorte padrão entrega camada e sol à cena por tiles sem reconfigurá-la", () => {
  // O painel separado por tiles foi retirado no passo 2; quem fala com a
  // TiledScene agora é a fachada CenaPorTiles, a partir do painel padrão.
  const fachada = fonte("../src/terrain/adapters/cenaPorTiles.ts");
  assert.match(fachada, /definirCamada\(c: Camada\) \{ this\.s\.camada = c; this\.cena\?\.definirCamada\(c\); \}/);
  assert.match(fachada, /definirSol\(az: number\) \{ this\.s\.sol = az; this\.cena\?\.definirSol\(az\); \}/);
  const painel = fonte("../src/components/bloco/BlocoPanel.tsx");
  assert.match(painel, /\}, \[aberto, jan\.minimizada\]\);/, "a cena passou a depender de mais que abrir e minimizar");
});

console.log(`\n  ${n} verificações das camadas de análise\n`);
