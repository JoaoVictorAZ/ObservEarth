// test/terrain-analise.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-analise.mjs
//
// E7.2 e E7.3 — a análise por tiles de ponta a ponta, sem navegador.
//
// A E7.1 provou a CONTA com halo montado à mão. O que faltava provar, e é o que
// este arquivo faz:
//
//   1. o halo montado a partir dos VIZINHOS LIDOS dá o mesmo que a região
//      inteira -- contra uma referência que não passa pelo código de montagem;
//   2. as bordas do mundo (antimeridiano, polos, cobertura) não inventam dado;
//   3. o nível da análise depende do recorte e de mais nada;
//   4. o cache recalcula só o que o parâmetro alterado afeta;
//   5. cancelar não deixa resíduo, e reservas voltam a zero.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { SyntheticSource } from "../src/terrain/sources/synthetic.ts";
import { derivadas, sombrear } from "../src/terrain/analysis/derivadas.ts";
import { planejarAnalise, montarEntrada, vizinhos, tilesDoRecorte, resumirRecorte, TETO_PADRAO }
  from "../src/terrain/analysis/plano.ts";
import { ServicoDeAnalise } from "../src/terrain/analysis/servico.ts";
import { PriorityScheduler, abortError } from "../src/terrain/pipeline/scheduler.ts";
import { ResourceCache, ByteBudget } from "../src/terrain/resources/memory.ts";
import { WORLD_METERS } from "../src/terrain/core/spatial.ts";

let n = 0;
const okA = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };
const MiB = 1024 ** 2;

/** Um serviço inteiro sobre a fonte sintética, com contadores de leitura. */
function montarServico(opcoesFonte = {}, { cacheBytes = 64 * MiB } = {}) {
  const fonte = new SyntheticSource({ tileSize: 16, maxLevel: 10, ...opcoesFonte });
  const escalonador = new PriorityScheduler({ concurrency: 2, perSource: 2, queueLimit: 64, byteLimit: 256 * MiB, attempts: 1 });
  const cache = new ResourceCache(new ByteBudget(cacheBytes), new ByteBudget(4 * MiB));
  const contagem = { leituras: 0 };
  const servico = new ServicoDeAnalise({
    info: fonte.info,
    ler: async (coord, signal) => {
      contagem.leituras++;
      const r = await fonte.read(coord, signal);
      if (r.kind === "cancelled") throw abortError();
      return { value: r, release() {} };
    },
    calcular: async (entrada) => derivadas(entrada),
    sombrear: async (g, o) => sombrear(g, o),
    escalonador, cache,
  });
  return { fonte, escalonador, cache, servico, contagem };
}

/** Deixa as microtarefas do escalonador assentarem. */
const assentar = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// -----------------------------------------------------------------------------
console.log("\nE7.2 · halo lido dos vizinhos: a costura some");
// -----------------------------------------------------------------------------

/**
 * A REFERÊNCIA: a fórmula da fonte sintética avaliada numa grade CONTÍNUA que
 * cobre vários tiles e a moldura em volta, sem passar por `montarEntrada`.
 *
 * A expressão é a MESMA da fonte, termo a termo, na mesma ordem -- é o que
 * garante o mesmo double e portanto o mesmo float32. Se a comparação final der
 * diferença, ela é da montagem do halo, e não de arredondamento.
 */
function referencia(fonte, z, x0, y0, ladoEmTiles) {
  const T = fonte.info.tileSize, N = 2 ** z, A = 1000;
  const W = ladoEmTiles * T + 2;
  const alturas = new Float32Array(W * W), valido = new Uint8Array(W * W).fill(1);
  for (let gj = 0; gj < W; gj++) for (let gi = 0; gi < W; gi++) {
    const X = x0 * T + gi - 1, Y = y0 * T + gj - 1;
    const tx = Math.floor(X / T), ty = Math.floor(Y / T), col = X - tx * T, row = Y - ty * T;
    const txc = ((tx % N) + N) % N;
    const u = (txc + (col + 0.5) / T) / N, v = (ty + (row + 0.5) / T) / N;
    alturas[gj * W + gi] = A * Math.sin(2 * Math.PI * u) * Math.cos(2 * Math.PI * v);
  }
  const passo = WORLD_METERS / (N * T);
  return derivadas({ largura: W, altura: W, halo: 1, alturas, valido, passoX: passo, passoY: passo,
    norteY: (0.5 - (y0 - 0.5 / T) / N) * WORLD_METERS });
}

await okA("2x2 tiles com halo LIDO dão, bit a bit, o mesmo que a região contínua", async () => {
  const { fonte, servico } = montarServico();
  const z = 6, x0 = 20, y0 = 22, T = fonte.info.tileSize;
  const ref = referencia(fonte, z, x0, y0, 2);
  const L = 2 * T;

  let comparadas = 0, diferentes = 0;
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const r = await servico.tile({ z, x: x0 + dx, y: y0 + dy }, {}, new AbortController().signal);
    assert.equal(r.kind, "data");
    const p = r.lease.value;
    for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
      const a = (dy * T + j) * L + (dx * T + i), b = j * T + i;
      assert.equal(p.gradiente.valido[b], ref.valido[a]);
      for (const [pa, pb] of [[p.gradiente.declividadeGraus, ref.declividadeGraus],
                              [p.gradiente.orientacaoGraus, ref.orientacaoGraus],
                              [p.sombreamento, ref.sombreamento]]) {
        if (!Object.is(pa[b], pb[a])) diferentes++;
      }
      comparadas++;
    }
    r.lease.release();
  }
  console.log(`      ${comparadas} células × 3 saídas comparadas · ${diferentes} diferentes`);
  assert.equal(diferentes, 0, "a costura entre tiles aparece: halo montado diferente da região contínua");
});

await okA("ANTIMERIDIANO: o vizinho a oeste de x = 0 é x = n − 1, e a borda tem dado", async () => {
  const { servico, fonte } = montarServico();
  const z = 4, T = fonte.info.tileSize;
  const v = vizinhos({ z, x: 0, y: 7 });
  assert.equal(v[3].x, 2 ** z - 1, "o oeste de x=0 não deu a volta ao mundo");

  const r = await servico.tile({ z, x: 0, y: 7 }, {}, new AbortController().signal);
  let colunaOesteValida = 0;
  for (let j = 0; j < T; j++) colunaOesteValida += r.lease.value.gradiente.valido[j * T];
  assert.equal(colunaOesteValida, T, `só ${colunaOesteValida}/${T} células válidas na coluna de 180°`);

  // E dá o mesmo número que a referência contínua, que atravessa 180° sozinha.
  const ref = referencia(fonte, z, 0, 7, 1);
  for (let k = 0; k < T * T; k++) assert.ok(Object.is(ref.declividadeGraus[k], r.lease.value.gradiente.declividadeGraus[k]));
  r.lease.release();
});

await okA("POLO DO MERCATOR: acima de y = 0 não há tile, e a fileira sai SEM resultado", async () => {
  // Repetir a borda inventaria declividade zero numa fileira inteira; espelhar
  // inventaria simetria. O certo é não saber.
  const { servico, fonte } = montarServico();
  const T = fonte.info.tileSize;
  assert.equal(vizinhos({ z: 3, x: 2, y: 0 })[1], null, "apareceu um tile acima do polo");
  const r = await servico.tile({ z: 3, x: 2, y: 0 }, {}, new AbortController().signal);
  const g = r.lease.value.gradiente;
  for (let i = 0; i < T; i++) assert.equal(g.valido[i], 0, `a célula ${i} da borda norte ganhou valor`);
  for (let i = 0; i < T; i++) assert.equal(g.valido[T + i], 1, "a segunda fileira perdeu dado que existe");
  assert.equal(g.semDado, T);
  r.lease.release();
});

await okA("vizinho FORA DA COBERTURA vira halo ausente; o tile ainda é analisado", async () => {
  // Cobertura só até a longitude exata da borda leste do tile x=9 em z=4.
  const leste = (10 / 16) * 360 - 180;
  const { servico, fonte } = montarServico({ coverage: { west: -180, east: leste, south: -85, north: 85 } });
  const T = fonte.info.tileSize;
  const r = await servico.tile({ z: 4, x: 9, y: 7 }, {}, new AbortController().signal);
  assert.equal(r.kind, "data");
  const g = r.lease.value.gradiente;
  for (let j = 0; j < T; j++) {
    assert.equal(g.valido[j * T + T - 1], 0, "a coluna leste inventou derivada sem o vizinho");
    assert.equal(g.valido[j * T + T - 2], 1, "a penúltima coluna perdeu resultado");
  }
  r.lease.release();
});

await okA("tile central sem dado devolve AUSÊNCIA, e não uma análise vazia", async () => {
  const { servico } = montarServico({ coverage: { west: 0, east: 10, south: 0, north: 10 } });
  const r = await servico.tile({ z: 4, x: 1, y: 3 }, {}, new AbortController().signal);
  assert.equal(r.kind, "absent");
});

// -----------------------------------------------------------------------------
console.log("\nE7.2 · o nível da análise é do recorte, não da câmera");
// -----------------------------------------------------------------------------

await okA("o plano é função do recorte e do teto: repetido, é idêntico", async () => {
  // A garantia principal é ESTRUTURAL: `planejarAnalise` recebe (fonte,
  // recorte, teto) e nenhum estado de câmera -- o LOD visual não tem por onde
  // entrar. O que se testa aqui é o resto: determinismo e o teto respeitado.
  const { fonte } = montarServico();
  const extent = { west: -47.2, east: -46.1, south: -24.1, north: -23.0 };
  const a = planejarAnalise(fonte.info, { extent }), b = planejarAnalise(fonte.info, { extent });
  assert.deepEqual(a, b);
  assert.ok(a.tiles.length <= TETO_PADRAO, `${a.tiles.length} tiles para um teto de ${TETO_PADRAO}`);
  // O nível seguinte já não caberia -- senão o teto não é o que limitou.
  if (a.declaracao.limitadoPor === "teto") {
    assert.ok(tilesDoRecorte(extent, a.nivel + 1).length > TETO_PADRAO, "havia um nível mais fino que cabia");
  }
});

await okA("teto maior → nível mais fino, e a declaração diz que mudou", async () => {
  const { fonte } = montarServico();
  const extent = { west: 10, east: 14, south: 44, north: 47 };
  const pouco = planejarAnalise(fonte.info, { extent, teto: 4 });
  const muito = planejarAnalise(fonte.info, { extent, teto: 64 });
  assert.ok(muito.nivel > pouco.nivel);
  assert.ok(muito.declaracao.resolucaoChaoM < pouco.declaracao.resolucaoChaoM);
  assert.ok(pouco.declaracao.ressalvas.some(r => /teto/.test(r)), "o limite pelo teto não foi declarado");
});

await okA("recorte que ATRAVESSA 180° planeja tiles dos dois lados", async () => {
  const { fonte } = montarServico();
  const p = planejarAnalise(fonte.info, { extent: { west: 178, east: -178, south: -18, north: -16 }, teto: 16 });
  const n = 2 ** p.nivel;
  assert.ok(p.tiles.some(t => t.x === n - 1) && p.tiles.some(t => t.x === 0),
    "um dos lados do antimeridiano ficou de fora");
});

await okA("halo de um bloco 2x2 são os 12 tiles da moldura, e nenhum interior", async () => {
  const { fonte } = montarServico();
  // Recorte que cai exatamente sobre 2x2 tiles de z=6.
  const n = 64, lng = (x) => x / n * 360 - 180;
  const extent = { west: lng(20) + 0.01, east: lng(22) - 0.01, south: -10, north: 10 };
  const p = planejarAnalise(fonte.info, { extent, teto: 4 });
  const interior = new Set(p.tiles.map(t => `${t.z}/${t.x}/${t.y}`));
  assert.ok(p.halo.every(t => !interior.has(`${t.z}/${t.x}/${t.y}`)), "tile interior repetido no halo");
  if (p.tiles.length === 4) assert.equal(p.halo.length, 12);
});

await okA("a declaração traz dataset, versão, algoritmo, resolução e unidades", async () => {
  const { fonte } = montarServico();
  const d = planejarAnalise(fonte.info, { extent: { west: 0, east: 1, south: 0, north: 1 } }).declaracao;
  for (const k of ["dataset", "versao", "algoritmo", "versaoDoAlgoritmo", "nivel", "resolucaoChaoM", "unidades", "ressalvas"]) {
    assert.ok(d[k] !== undefined && d[k] !== "", `a declaração não tem ${k}`);
  }
  assert.equal(d.algoritmo, "horn-1981");
  assert.match(d.unidades.orientacao, /indefinida/);
});

// -----------------------------------------------------------------------------
console.log("\nE7.2 · o resumo do recorte");
// -----------------------------------------------------------------------------

await okA("rampa analítica: média ponderada é o ângulo do cálculo", async () => {
  const T = 16, decl = new Float32Array(T * T).fill(30), orient = new Float32Array(T * T).fill(90);
  const valido = new Uint8Array(T * T).fill(1);
  const r = resumirRecorte([{ coord: { z: 4, x: 8, y: 8 }, largura: T, declividadeGraus: decl, orientacaoGraus: orient, valido }],
    { west: -180, east: 180, south: -85, north: 85 });
  assert.equal(r.celulas, T * T);
  assert.ok(Math.abs(r.declividadeMedia - 30) < 1e-9);
  assert.ok(Math.abs(r.declividadeP50 - 30) <= r.resolucaoDosQuantis / 2 + 1e-9);
});

await okA("só conta as células DENTRO do recorte", async () => {
  // Metade oeste do tile a 10°, metade leste a 50°. O recorte pega só a oeste:
  // se o tile inteiro entrasse, a média sairia 30°.
  const T = 16, z = 4, x = 8, y = 8, n = 2 ** z;
  const decl = new Float32Array(T * T), orient = new Float32Array(T * T).fill(90), valido = new Uint8Array(T * T).fill(1);
  for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) decl[j * T + i] = i < T / 2 ? 10 : 50;
  const oeste = x / n * 360 - 180, meio = (x + 0.5) / n * 360 - 180;
  const r = resumirRecorte([{ coord: { z, x, y }, largura: T, declividadeGraus: decl, orientacaoGraus: orient, valido }],
    { west: oeste, east: meio, south: -85, north: 85 });
  assert.equal(r.celulas, T * T / 2);
  assert.ok(Math.abs(r.declividadeMedia - 10) < 1e-9, `média ${r.declividadeMedia} — o recorte vazou`);
});

await okA("PONDERADO por área: a célula do lado do polo vota menos", async () => {
  // Dois tiles empilhados em z=2: o de cima (mais ao norte) a 60°, o de baixo
  // a 0°. Sem peso a média seria 30°; com cos²(lat) ela tem que cair.
  const T = 8, mk = (v) => ({ decl: new Float32Array(T * T).fill(v), orient: new Float32Array(T * T).fill(90), val: new Uint8Array(T * T).fill(1) });
  const norte = mk(60), baixo = mk(0);
  const r = resumirRecorte([
    { coord: { z: 2, x: 1, y: 0 }, largura: T, declividadeGraus: norte.decl, orientacaoGraus: norte.orient, valido: norte.val },
    { coord: { z: 2, x: 1, y: 1 }, largura: T, declividadeGraus: baixo.decl, orientacaoGraus: baixo.orient, valido: baixo.val },
  ], { west: -180, east: 180, south: -85, north: 85 });
  assert.ok(r.declividadeMedia < 30, `média ${r.declividadeMedia.toFixed(2)}° — o polo está votando como o equador`);
});

await okA("custo do resumo na linha principal, 16 tiles de 256×256", async () => {
  // Medido e registrado, não afirmado. O plano (8.2) pede nenhuma tarefa acima
  // de 50 ms na linha principal.
  const T = 256, produtos = [];
  for (let k = 0; k < 16; k++) {
    const decl = new Float32Array(T * T), orient = new Float32Array(T * T), valido = new Uint8Array(T * T).fill(1);
    for (let i = 0; i < decl.length; i++) { decl[i] = (i * 7919) % 900 / 10; orient[i] = i % 360; }
    produtos.push({ coord: { z: 10, x: 400 + (k % 4), y: 500 + Math.floor(k / 4) }, largura: T, declividadeGraus: decl, orientacaoGraus: orient, valido });
  }
  const extent = { west: -180, east: 180, south: -85, north: 85 };
  resumirRecorte(produtos, extent); // aquecimento
  const t0 = performance.now(), passadas = 5;
  for (let i = 0; i < passadas; i++) resumirRecorte(produtos, extent);
  const ms = (performance.now() - t0) / passadas;
  console.log(`      ${(16 * T * T).toLocaleString("pt-BR")} células em ${ms.toFixed(1)} ms por resumo`);
  assert.ok(ms < 1000, "resumo absurdamente lento");
});

// -----------------------------------------------------------------------------
console.log("\nE7.3 · o cache recalcula só o que o parâmetro afeta");
// -----------------------------------------------------------------------------

const TILE = { z: 6, x: 21, y: 23 };
const sinal = () => new AbortController().signal;

await okA("o MESMO pedido duas vezes: um cálculo, um acerto, zero releituras", async () => {
  const { servico, contagem } = montarServico();
  (await servico.tile(TILE, {}, sinal())).lease.release();
  const lidos = contagem.leituras;
  (await servico.tile(TILE, {}, sinal())).lease.release();
  const e = servico.estatisticas();
  assert.equal(e.calculosDeGradiente, 1);
  assert.equal(e.acertos, 1);
  assert.equal(contagem.leituras, lidos, "a segunda vez releu DEM");
  assert.equal(lidos, 9, "a primeira leitura não foi de nove tiles (centro + halo)");
});

await okA("MOVER O SOL refaz só a sombra: nenhum DEM, nenhum Horn", async () => {
  const { servico, contagem } = montarServico();
  (await servico.tile(TILE, { azimuteGraus: 315 }, sinal())).lease.release();
  const lidos = contagem.leituras;
  const r = await servico.tile(TILE, { azimuteGraus: 45, elevacaoGraus: 30 }, sinal());
  const e = servico.estatisticas();
  assert.equal(e.calculosDeGradiente, 1, "o gradiente foi recalculado por causa do sol");
  assert.equal(e.calculosDeSombra, 1);
  assert.equal(contagem.leituras, lidos, "mover o sol releu DEM");

  // E a sombra refeita bate com a de um cálculo completo com esse sol.
  const limpo = montarServico();
  const cheio = await limpo.servico.tile(TILE, { azimuteGraus: 45, elevacaoGraus: 30 }, sinal());
  let pior = 0;
  for (let k = 0; k < r.lease.value.sombreamento.length; k++) {
    pior = Math.max(pior, Math.abs(r.lease.value.sombreamento[k] - cheio.lease.value.sombreamento[k]));
  }
  console.log(`      sombra refeita × cálculo completo: pior diferença ${pior.toExponential(1)}`);
  assert.ok(pior < 1e-6, `a sombra refeita diverge em ${pior}`);
  r.lease.release(); cheio.lease.release();
});

await okA("MUDAR O FATOR Z invalida os dois produtos", async () => {
  const { servico } = montarServico();
  (await servico.tile(TILE, { fatorZ: 1 }, sinal())).lease.release();
  (await servico.tile(TILE, { fatorZ: 2 }, sinal())).lease.release();
  assert.equal(servico.estatisticas().calculosDeGradiente, 2);
});

await okA("pedidos SIMULTÂNEOS da mesma chave viram um cálculo só", async () => {
  const { servico } = montarServico({ delayMs: 5 });
  const rs = await Promise.all([1, 2, 3, 4].map(() => servico.tile(TILE, {}, sinal())));
  assert.equal(servico.estatisticas().calculosDeGradiente, 1);
  rs.forEach(r => r.lease.release());
});

await okA("simultâneos com sóis diferentes: um gradiente, e a sombra refeita só para quem precisa", async () => {
  const { servico } = montarServico({ delayMs: 5 });
  const [a, b] = await Promise.all([
    servico.tile(TILE, { azimuteGraus: 315 }, sinal()),
    servico.tile(TILE, { azimuteGraus: 90 }, sinal()),
  ]);
  const e = servico.estatisticas();
  assert.equal(e.calculosDeGradiente, 1);
  assert.equal(e.calculosDeSombra, 1);
  assert.notDeepEqual(a.lease.value.sombreamento, b.lease.value.sombreamento, "os dois sóis deram a mesma sombra");
  a.lease.release(); b.lease.release();
});

await okA("outra VERSÃO do dataset é outra chave", async () => {
  const a = montarServico({ amplitude: 1000 }), b = montarServico({ amplitude: 1200 });
  const o = { azimuteGraus: 315, elevacaoGraus: 45, fatorZ: 1 };
  assert.notEqual(a.servico.chaves(TILE, o).gradiente, b.servico.chaves(TILE, o).gradiente);
  // E a chave da sombra difere da do gradiente só pelo que a sombra usa a mais.
  assert.notEqual(a.servico.chaves(TILE, o).sombra, a.servico.chaves(TILE, { ...o, azimuteGraus: 0 }).sombra);
  assert.equal(a.servico.chaves(TILE, o).gradiente, a.servico.chaves(TILE, { ...o, azimuteGraus: 0 }).gradiente);
});

// -----------------------------------------------------------------------------
console.log("\nE7.3 · cancelamento e orçamento");
// -----------------------------------------------------------------------------

await okA("CANCELAR durante a leitura: nada no cache, nada calculado, reserva zerada", async () => {
  const { servico, escalonador, cache } = montarServico({ delayMs: 50 });
  const c = new AbortController();
  const p = servico.tile(TILE, {}, c.signal);
  await assentar();
  c.abort();
  await assert.rejects(p, (e) => e.name === "AbortError");
  await new Promise(r => setTimeout(r, 80));
  assert.equal(servico.estatisticas().calculosDeGradiente, 0, "calculou para ninguém");
  assert.equal(cache.snapshot().entries, 0, "ficou resíduo no cache");
  assert.equal(escalonador.snapshot().reservedBytes, 0, "a reserva do estágio não voltou");
  assert.equal(escalonador.snapshot().active, 0);
});

await okA("depois de soltar tudo, o estágio não retém byte nenhum", async () => {
  const { servico, escalonador, cache } = montarServico();
  const rs = [];
  for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) rs.push(await servico.tile({ z: 6, x: 21 + dx, y: 23 + dy }, {}, sinal()));
  assert.ok(cache.snapshot().protectedEntries > 0, "resultado em uso sem proteção contra despejo");
  rs.forEach(r => r.lease.release());
  await assentar();
  assert.equal(escalonador.snapshot().reservedBytes, 0);
  assert.equal(cache.snapshot().protectedEntries, 0, "lease vazado");
  const b = cache.snapshot().bytes;
  assert.ok(b.used <= b.limit);
  console.log(`      pico reservado no estágio: ${(escalonador.snapshot().peakBytes / 1024).toFixed(0)} KiB · residente: ${(b.resident / 1024).toFixed(0)} KiB para 4 tiles`);
});

await okA("sem orçamento de cache: o resultado é entregue e a estatística diz que não ficou", async () => {
  // 512 bytes: menos que a sombra de um tile de 16x16 (1.024) e que o
  // gradiente (2.304). Nenhum dos dois cabe.
  const { servico, cache } = montarServico({}, { cacheBytes: 512 });
  const r = await servico.tile(TILE, {}, sinal());
  assert.equal(r.kind, "data");
  assert.ok(servico.estatisticas().semResidencia >= 1);
  assert.equal(cache.snapshot().entries, 0);
  r.lease.release();
});

// -----------------------------------------------------------------------------
console.log("\nE7.2 · o recorte inteiro sob as condições reais do estágio");
// -----------------------------------------------------------------------------

/** O serviço sobre um escalonador com os limites do ESTÁGIO de produção. */
function servicoComEstagio(opcoesFonte = {}, aoLer = () => {}) {
  const base = montarServico(opcoesFonte);
  let leituras = 0;
  const estagio = new PriorityScheduler({ concurrency: 2, perSource: 2, queueLimit: 4, byteLimit: 384 * MiB, attempts: 1 });
  const servico = new ServicoDeAnalise({
    info: base.fonte.info,
    ler: async (coord, signal) => {
      aoLer(++leituras);
      const r = await base.fonte.read(coord, signal);
      if (r.kind === "cancelled") throw abortError();
      return { value: r, release() {} };
    },
    calcular: async (e) => derivadas(e), sombrear: async (g, o) => sombrear(g, o),
    escalonador: estagio, cache: base.cache,
  });
  return { ...base, estagio, servico };
}

await okA("mais tiles que a fila de 4: nenhum recusado, e o resumo sai do nível do plano", async () => {
  const { fonte, servico, estagio, cache } = servicoComEstagio();
  const extent = { west: 20, east: 40, south: -10, north: 10 };
  const plano = planejarAnalise(fonte.info, { extent, teto: 16 });
  assert.ok(plano.tiles.length > 4, `só ${plano.tiles.length} tiles: não exercita a fila`);

  const r = await servico.recorte(plano, extent, {}, sinal());
  assert.equal(r.produtos.length + r.ausentes.length, plano.tiles.length);
  assert.equal(estagio.snapshot().rejected, 0, "a fila do estágio recusou tiles");
  assert.ok(estagio.snapshot().peakActive <= 2);
  assert.ok(r.resumo.celulas > 0 && r.resumo.declividadeMedia !== null);
  assert.equal(r.declaracao.nivel, plano.nivel);
  console.log(`      ${plano.tiles.length} tiles no nível ${plano.nivel} · halo de ${plano.halo.length} · `
    + `declividade média ${r.resumo.declividadeMedia.toFixed(3)}° (p90 ${r.resumo.declividadeP90.toFixed(1)}°)`);

  // Repetido com tudo em cache: o MESMO resumo, sem cálculo novo.
  const antes = servico.estatisticas().calculosDeGradiente;
  const r2 = await servico.recorte(plano, extent, {}, sinal());
  assert.equal(servico.estatisticas().calculosDeGradiente, antes, "a segunda passada recalculou");
  assert.deepEqual(r2.resumo, r.resumo);

  for (const p of [...r.produtos, ...r2.produtos]) p.release();
  await assentar();
  assert.equal(cache.snapshot().protectedEntries, 0);
});

await okA("CANCELAR no meio do recorte solta tudo que já tinha chegado", async () => {
  // O gatilho é uma CONTAGEM, não um relógio. Os dois primeiros tiles correm
  // juntos e leem 9 cada; a 19ª leitura só começa quando um deles terminou --
  // então, ao abortar ali, há pelo menos um produto entregue e com lease, que
  // é exatamente o que precisa ser solto. Com `setTimeout` o teste passava
  // isolado e falhava na suíte cheia, onde tudo terminava antes do prazo.
  const c = new AbortController();
  let entregues = 0;
  const { fonte, servico, estagio, cache } = servicoComEstagio({ delayMs: 5 }, (k) => {
    if (k === 19) { entregues = cache.snapshot().protectedEntries; c.abort(); }
  });
  const extent = { west: 20, east: 40, south: -10, north: 10 };
  const plano = planejarAnalise(fonte.info, { extent, teto: 16 });
  assert.ok(plano.tiles.length >= 3, "o plano não tem um terceiro tile para interromper");
  const p = servico.recorte(plano, extent, {}, c.signal);
  await assert.rejects(p, (e) => e.name === "AbortError");
  await new Promise(r => setTimeout(r, 100));
  assert.ok(entregues > 0, "o aborto veio antes de qualquer entrega: o teste não exercita a soltura");
  assert.equal(cache.snapshot().protectedEntries, 0, "produto entregue ficou preso depois do cancelamento");
  assert.equal(estagio.snapshot().reservedBytes, 0, "reserva do estágio não voltou");
  assert.equal(estagio.snapshot().active, 0);
});

console.log(`\n  ${n} verificações da análise por tiles\n`);
