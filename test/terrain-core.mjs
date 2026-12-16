import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LAT_MERC, mercY, latDeMercY } from '../src/tiles.ts';
import { tileIdentity, tileKey, derivedKey, canonicalCoord, tileExtent, childCoords, parentCoord,
  splitExtent, intersects, project, samplePosition, localPoint, localBounds, WORLD_METERS } from '../src/terrain/core/spatial.ts';
import { TerrainTree } from '../src/terrain/core/tree.ts';
import { TileLifecycle } from '../src/terrain/core/lifecycle.ts';
import { SyntheticSource } from '../src/terrain/sources/synthetic.ts';
import { TerrariumSource } from '../src/terrain/sources/terrarium.ts';
import { acquireTile, validatePngSize } from '../src/terrain/sources/browserIO.ts';
import { borrowPausedGlobe } from '../src/terrain/adapters/globeBridge.ts';

let count = 0;
const test = async (name, run) => { await run(); count++; console.log(`PASS ${name}`); };
const close = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const signal = () => new AbortController().signal;
const root = { z: 0, x: 0, y: 0 };
const source = new SyntheticSource();
const id = tileIdentity(source.info.identity, root);

await test('identidade separa revisão, dataset, produto e cópia do mundo', () => {
  assert.notEqual(tileKey(id), tileKey({ ...id, version: 'outra' }));
  assert.notEqual(tileKey(id), tileKey({ ...id, dataset: 'outro' }));
  assert.equal(tileKey({ ...id, z: 2, x: -1 }), tileKey({ ...id, z: 2, x: 3 }));
  assert.notEqual(derivedKey(id, 'slope', '1', [1]), derivedKey(id, 'slope', '1', [14]));
  assert.notEqual(derivedKey(id, 'slope', '1', [1]), derivedKey(id, 'slope', '2', [1]));
  assert.notEqual(tileKey({ ...id, dataset: 'a/b', version: 'c' }), tileKey({ ...id, dataset: 'a', version: 'b/c' }));
});
await test('coordenadas inválidas são rejeitadas sem clamp ou wrap vertical', () => {
  for (const c of [{ z: -1, x: 0, y: 0 }, { z: 31, x: 0, y: 0 }, { z: 1, x: 0, y: 2 }, { z: 1, x: NaN, y: 0 }]) assert.throws(() => canonicalCoord(c));
  assert.throws(() => tileIdentity({ ...id, version: '' }, root));
  assert.throws(() => project(0, 90));
});
await test('hierarquia cobre o pai em quatro filhos com y para sul', () => {
  const children = childCoords(root, 2); assert.equal(children.length, 4);
  for (const c of children) assert.deepEqual(parentCoord(c), root);
  assert.equal(tileExtent(children[0]).north, LAT_MERC);
  assert.equal(tileExtent(children[0]).south, 0);
  assert.equal(tileExtent(children[3]).west, 0);
  assert.equal(childCoords({ z: 2, x: 0, y: 0 }, 2).length, 0);
  assert.equal(parentCoord(root), null);
});
await test('antimeridiano preserva duas áreas e não atravessa Greenwich', () => {
  const a = { west: 179, east: -179, south: -1, north: 1 };
  assert.deepEqual(splitExtent(a), splitExtent({ ...a, east: 181 }));
  assert.equal(splitExtent(a).length, 2);
  assert.equal(intersects(a, { west: -180, east: -179.5, south: 0, north: 2 }), true);
  assert.equal(intersects(a, { west: -1, east: 1, south: 0, north: 2 }), false);
  assert.throws(() => splitExtent({ ...a, east: 179 }));
});
await test('centro de pixel usa meia célula e reutiliza Mercator existente', () => {
  const p = samplePosition(root, 0, 0, 256);
  close(p[0], (-0.5 + 0.5 / 256) * WORLD_METERS);
  close(p[1], (0.5 - 0.5 / 256) * WORLD_METERS);
  close(project(0, latDeMercY(0.25))[1], WORLD_METERS / 4);
  close(mercY(LAT_MERC), 0); close(mercY(-LAT_MERC), 1);
});
await test('bounds conservadores contêm extremos e exagero usa a mesma origem', () => {
  // O TETO DA FONTE desceu de 14 para 13 em 23/09/2026: o servidor recusava
  // acima de 12 e o cliente pedia 14, e o recorte 3D se enchia de 400. Os dois
  // passaram a declarar 13. Aqui o nivel so precisa ser o terminal -- os bounds
  // e o erro geometrico nao dependem dele (x=0 e a mesma borda oeste em
  // qualquer z). Ver server/tiles.js e src/terrain/sources/terrarium.ts.
  const tile = new TerrariumSource().describe({ z: 13, x: 0, y: 0 });
  assert.equal(tile.bounds.min[2], -32768); assert.equal(tile.bounds.max[2], 32767.99609375);
  assert.equal(tile.geometricError.meters, 65535.99609375);
  assert.equal(tile.terminal, true);
  const origin = [100, 200, 30], point = [105, 203, 50];
  assert.deepEqual(localPoint(point, origin, 14), [5, 3, 280]);
  const bounds = localBounds(tile.bounds, origin, 14, 1);
  close(bounds.min[0], tile.bounds.min[0] + WORLD_METERS - 100);
  close(bounds.max[2], (tile.bounds.max[2] - 30) * 14);
  assert.throws(() => localPoint(point, origin, -1));
});
await test('árvore com mais de um milhão de folhas lógicas materializa só uma raiz', () => {
  const s = new SyntheticSource({ maxLevel: 10 }); // 4^10 = 1.048.576 folhas
  let descriptions = 0;
  const describe = s.describe.bind(s); s.describe = c => { descriptions++; return describe(c); };
  const tree = new TerrainTree(s, 64);
  assert.equal(tree.size, 1); assert.equal(descriptions, 1);
  let key = tree.roots[0].key;
  for (let level = 0; level < 10; level++) { const result = tree.expand(key); assert.equal(result.kind, 'children'); key = result.tiles[0].key; }
  assert.equal(tree.size, 41); assert.equal(tree.get(key).terminal, true);
  assert.equal(tree.prune(), 40); assert.equal(tree.size, 1);
});
await test('pressão de metadados nunca supera o teto nem remove ancestrais protegidos', () => {
  const tree = new TerrainTree(source, 9), r = tree.roots[0].key;
  const first = tree.expand(r).tiles;
  const grandchild = tree.expand(first[0].key).tiles[0];
  tree.protect([grandchild.key]);
  assert.equal(tree.expand(first[1].key).kind, 'children');
  assert.ok(tree.size <= 9); assert.ok(tree.get(grandchild.key)); assert.ok(tree.get(first[0].key));
  tree.prune(); assert.equal(tree.size, 3);
  tree.protect([]); tree.prune(); assert.equal(tree.size, 1);
});
await test('orçamento insuficiente recusa refinamento sem lista parcial', () => {
  const tree = new TerrainTree(source, 4); assert.equal(tree.expand(tree.roots[0].key).kind, 'budget'); assert.equal(tree.size, 1);
  assert.throws(() => new TerrainTree(source, 0)); assert.throws(() => tree.protect(['ausente']));
});
await test('fonte regional exclui tiles fora da cobertura e mascara pixels da borda', async () => {
  const s = new SyntheticSource({ coverage: { west: 179, east: -179, south: -10, north: 10 }, tileSize: 256 });
  assert.equal(s.describe({ z: 3, x: 3, y: 3 }).availability, 'absent');
  assert.equal((await s.read({ z: 3, x: 3, y: 3 }, signal())).kind, 'absent');
  const result = await s.read(root, signal()); assert.equal(result.kind, 'data');
  const valid = result.payload.valid.reduce((a, b) => a + b, 0); assert.ok(valid > 0 && valid < 256 ** 2);
});
await test('fonte sintética é determinística e não confunde zero com NoData', async () => {
  const s = new SyntheticSource({ amplitude: 0, noDataEvery: 3 });
  const a = await s.read(root, signal()), b = await s.read(root, signal());
  assert.equal(a.kind, 'data'); assert.deepEqual(a.payload.heights, b.payload.heights);
  close(a.payload.minHeight, 0); assert.equal(a.payload.valid[0], 0); assert.ok(Number.isNaN(a.payload.heights[0]));
  assert.equal(a.payload.valid[1], 1); close(a.payload.heights[1], 0);
  assert.equal(a.payload.bytes, 16 * 16 * 5); assert.notEqual(a.payload.heights.buffer, b.payload.heights.buffer);
});
await test('cancelamento interrompe atraso e classifica falhas sintéticas', async () => {
  const c = new AbortController(), s = new SyntheticSource({ delayMs: 10000 });
  const read = s.read(root, c.signal); c.abort(); assert.equal((await read).kind, 'cancelled');
  assert.equal((await s.read(root, c.signal)).kind, 'cancelled');
  assert.equal((await new SyntheticSource({ outcome: 'transient-error' }).read(root, signal())).retryable, true);
  assert.equal((await new SyntheticSource({ outcome: 'permanent-error' }).read(root, signal())).retryable, false);
  assert.equal((await new SyntheticSource({ noDataEvery: 1 }).read(root, signal())).reason, 'no-data');
});
const pixels = () => { const rgba = new Uint8ClampedArray(256 * 256 * 4); for (let i = 0; i < rgba.length; i += 4) { rgba[i] = 128; rgba[i + 3] = 255; } return { width: 256, height: 256, rgba }; };
const fixtureIO = (overrides = {}) => ({ acquire: async () => ({ status: 200, bytes: new Uint8Array(1) }), decode: async () => pixels(), ...overrides });
await test('Terrarium reutiliza rota z/y/x e decodifica profundidade, fração e máscara', async () => {
  let url; const p = pixels(); p.rgba.set([127, 255, 128, 255], 0); p.rgba.set([255, 255, 255, 255], 4); p.rgba[11] = 0;
  const s = new TerrariumSource({ io: fixtureIO({ acquire: async u => { url = u; return { status: 200, bytes: new Uint8Array() }; }, decode: async () => p }) });
  const result = await s.read({ z: 3, x: -1, y: 2 }, signal());
  assert.equal(url, '/api/terrain/3/2/7?b=2'); assert.equal(result.kind, 'data');
  assert.equal(result.payload.heights[0], -0.5);
  // Um pixel isolado a +32768 m entre zeros É uma agulha, e a fonte a remove
  // (core/agulhas.ts). A decodificação do valor máximo é conferida abaixo,
  // num tile uniforme, onde não há vizinho de quem destoar.
  assert.equal(result.payload.heights[1], 0);
  const cheio = pixels(); for (let i = 0; i < cheio.rgba.length; i += 4) cheio.rgba.set([255, 255, 255, 255], i);
  const maximo = await new TerrariumSource({ io: fixtureIO({ decode: async () => cheio }) }).read({ z: 3, x: 1, y: 2 }, signal());
  assert.equal(maximo.payload.heights[1], 32767.99609375);
  assert.equal(result.payload.valid[2], 0); assert.ok(Number.isNaN(result.payload.heights[2]));
  assert.equal(result.payload.heights[3], 0); assert.equal(result.payload.bytes, 327680);
});
await test('Terrarium distingue HTTP ausente, permanente e transitório sem retry oculto', async () => {
  for (const [status, kind, retryable] of [[404, 'absent', undefined], [403, 'error', false], [429, 'error', true], [503, 'error', true]]) {
    const s = new TerrariumSource({ io: fixtureIO({ acquire: async () => ({ status, bytes: new Uint8Array() }), decode: () => { throw new Error('decode indevido'); } }) });
    const result = await s.read(root, signal()); assert.equal(result.kind, kind); assert.equal(result.retryable, retryable);
  }
});
await test('Terrarium rejeita decode inválido, excesso de bytes e NoData integral', async () => {
  const bad = new TerrariumSource({ io: fixtureIO({ decode: async () => ({ ...pixels(), width: 512 }) }) });
  assert.equal((await bad.read(root, signal())).retryable, false);
  const large = new TerrariumSource({ io: fixtureIO({ acquire: async () => ({ status: 200, bytes: new Uint8Array(1024 * 1024 + 1) }) }) });
  assert.equal((await large.read(root, signal())).retryable, false);
  const empty = new TerrariumSource({ io: fixtureIO({ decode: async () => ({ ...pixels(), rgba: new Uint8ClampedArray(256 * 256 * 4) }) }) });
  assert.equal((await empty.read(root, signal())).reason, 'no-data');
});
await test('resposta que ignora AbortSignal nunca publica payload após cancelamento', async () => {
  for (const phase of ['acquire', 'decode']) {
    const c = new AbortController(); const io = fixtureIO(); const original = io[phase];
    io[phase] = async (...args) => { const result = await original(...args); c.abort(); return result; };
    assert.equal((await new TerrariumSource({ io }).read(root, c.signal)).kind, 'cancelled');
  }
});
await test('transporte aplica teto mesmo sem Content-Length e cancela o stream', async () => {
  const original = globalThis.fetch; let cancelled = false;
  try {
    globalThis.fetch = async () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(8)); }, cancel() { cancelled = true; } }));
    await assert.rejects(acquireTile('/fixture', signal(), 12), /limite/); assert.equal(cancelled, true);
    globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]));
    assert.deepEqual((await acquireTile('/fixture', signal(), 12)).bytes, new Uint8Array([1, 2, 3]));
  } finally { globalThis.fetch = original; }
});
await test('dimensões PNG são verificadas antes de alocar bitmap', () => {
  const bytes = new Uint8Array(33); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]); const d = new DataView(bytes.buffer);
  d.setUint32(8, 13); d.setUint32(12, 0x49484452); d.setUint32(16, 256); d.setUint32(20, 256);
  validatePngSize(bytes, 256); d.setUint32(16, 100000); assert.throws(() => validatePngSize(bytes, 256));
  assert.throws(() => validatePngSize(new Uint8Array(), 256));
});
await test('geração e tentativa impedem publicação obsoleta e finalização duplicada', async () => {
  const data = await source.read(root, signal()), life = new TileLifecycle(data.payload.key);
  const a = life.begin(1), b = life.begin(2);
  assert.equal(life.finish(a, data), false); assert.equal(life.finish(b, data), true); assert.equal(life.finish(b, data), false);
  assert.equal(life.snapshot().cpu, 'ready'); assert.throws(() => life.begin(3));
  life.evictCPU(); assert.throws(() => life.begin(1));
  const c = life.begin(2); assert.equal(life.cancel(c), true); assert.equal(life.finish(c, data), false);
});
await test('CPU e GPU têm residências independentes e upload não implica drawable', async () => {
  const data = await source.read(root, signal()), life = new TileLifecycle(data.payload.key);
  life.finish(life.begin(0), data); const upload = life.beginUpload(1);
  assert.throws(() => life.evictCPU()); assert.equal(life.drawable(upload), false);
  const handle = { key: data.payload.key, backend: 'fixture', resourceId: '1', contextGeneration: 1, bytesEstimate: 100 };
  assert.equal(life.submitted(upload, handle), true); assert.equal(life.snapshot().gpu, 'submitted');
  life.evictCPU(); assert.equal(life.drawable(upload), true); assert.equal(life.snapshot().cpu, 'missing');
  assert.deepEqual(life.evictGPU(), handle); assert.equal(life.snapshot().gpu, 'missing'); assert.equal(life.evictGPU(), null);
});
await test('contexto perdido invalida uploads antigos e mantém DEM residente', async () => {
  const data = await source.read(root, signal()), life = new TileLifecycle(data.payload.key);
  life.finish(life.begin(0), data); const old = life.beginUpload(1); life.evictGPU(); const next = life.beginUpload(2);
  const handle = { key: data.payload.key, backend: 'fixture', resourceId: '1', contextGeneration: 1, bytesEstimate: 100 };
  assert.equal(life.submitted(old, handle), false); assert.throws(() => life.submitted(next, handle));
  assert.equal(life.snapshot().cpu, 'ready');
});
await test('falha e ausência não são sucesso nem apagam residência GPU independente', async () => {
  const life = new TileLifecycle('key');
  life.finish(life.begin(0), { kind: 'error', retryable: true, message: 'x' }); assert.equal(life.snapshot().request, 'failed');
  life.finish(life.begin(1), { kind: 'absent', reason: 'not-found' }); assert.equal(life.snapshot().request, 'absent');
  assert.equal(life.snapshot().cpuBytes, 0);
});
await test('ponte do globo empresta handles, pausa e devolve sem descartar recursos', () => {
  const events = [], scene = {}, camera = {}, renderer = { render: (s, c) => { assert.equal(s, scene); assert.equal(c, camera); events.push('render'); } };
  const globe = { scene: () => scene, camera: () => camera, renderer: () => renderer, controls: () => ({ update: () => events.push('controls') }),
    pauseAnimation: () => events.push('pause'), resumeAnimation: () => events.push('resume') };
  const bridge = borrowPausedGlobe(globe); bridge.renderFrame(); bridge.release(true); bridge.release(true);
  assert.deepEqual(events, ['pause', 'controls', 'render', 'resume']); assert.throws(() => bridge.renderFrame());
});
await test('núcleo não importa renderer, DOM ou parser PNG', () => {
  for (const file of fs.readdirSync('src/terrain/core')) {
    const code = fs.readFileSync(`src/terrain/core/${file}`, 'utf8');
    assert.equal(/from ['"].*(three|globe|sources|adapters)/.test(code), false);
    assert.equal(/\b(document|window|WebGLRenderingContext|HTMLCanvasElement)\b/.test(code), false);
  }
});
console.log(`${count} testes do núcleo passaram.`);
