// test/terrain-exagero.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types --test test/terrain-exagero.mjs
//
// E5.2 — "zero downloads e zero reconstruções integrais do terreno ao alterar
// apenas exagero; verificar consistência geométrica em valores mínimo/máximo".
//
// O critério é sobre o que NÃO acontece, e é justamente isso que nenhum teste
// pegava. O exagero entrava em três lugares, cada um com um custo diferente:
//
//   1. multiplicado no `z` do tile, dentro do worker de malha;
//   2. dentro da chave de cache do backend — cada valor, um conjunto de tiles;
//   3. na lista de dependências do efeito do painel — cada passo do controle,
//      uma `TiledScene` nova, com download do recorte inteiro.
//
// O (3) é o que se via: arrastar o controle apagava o relevo e recomeçava o
// carregamento. Os três são verificados aqui, e dois deles só podem ser
// verificados LENDO O FONTE, porque a alternativa exigiria WebGL. Um teste de
// fonte é fraco contra reescrita e forte contra o que de fato acontece: alguém
// reintroduzir o parâmetro por conveniência, meses depois, sem que nada falhe.
//
// O quarto caso é aritmético e pode ser provado de verdade: a regra da normal
// sob escala vertical. Aqui ela é conferida contra a normal geométrica do
// triângulo já escalado, e não contra uma repetição da própria fórmula.
// -----------------------------------------------------------------------------

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildTileMesh } from '../src/terrain/pipeline/tileMesh.ts';
import { SyntheticSource } from '../src/terrain/sources/synthetic.ts';

const fonte = (caminho) => readFileSync(new URL(caminho, import.meta.url), 'utf8');

/** Um tile 8x8 com as altitudes que se pedir, malhado em `n` amostras. */
async function malhaCom(alturas, n = 5) {
  const s = new SyntheticSource({ maxLevel: 0, tileSize: 8, amplitude: 0 });
  const coord = { z: 0, x: 0, y: 0 };
  const data = await s.read(coord, new AbortController().signal);
  alturas(data.payload.heights, data.payload);
  return buildTileMesh({
    payload: data.payload, coord, region: s.describe(coord).bounds,
    origin: [0, 0, 0], samples: n,
  });
}

test('a malha do tile sai em metros reais, do mínimo ao máximo', async () => {
  // Rampa de -2.000 a +3.000 m. Se sobrasse exagero em algum ponto do caminho,
  // os extremos sairiam multiplicados -- e é exatamente nos extremos que a
  // E5.2 pede consistência.
  const mesh = await malhaCom((h, p) => {
    for (let i = 0; i < h.length; i++) {
      h[i] = -2000 + 5000 * (i % p.width) / (p.width - 1);
    }
  });
  // Só os vértices do TERRENO: os últimos 8n são as tiras de borda (E5.1/E5.5),
  // que não têm `z === alt` por construção.
  const vTerreno = mesh.terrain.vertices - 8 * 5;
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < vTerreno; i++) {
    const z = mesh.terrain.posicao[i * 3 + 2];
    assert.ok(Number.isFinite(z), `z não finito no vértice ${i}`);
    // O `z` do buffer e a altitude do atributo são a MESMA grandeza: é isso
    // que permite colorir por altitude real com a geometria esticada.
    assert.ok(Math.abs(z - mesh.terrain.altitude[i]) < 1e-3,
      `z ${z} divergiu da altitude ${mesh.terrain.altitude[i]}`);
    min = Math.min(min, z); max = Math.max(max, z);
  }
  assert.ok(Math.abs(min - -2000) < 1, `mínimo saiu ${min}, esperado -2000`);
  assert.ok(Math.abs(max - 3000) < 1, `máximo saiu ${max}, esperado 3000`);

  // As tiras de borda também saem em metros: são escaladas pelo mesmo
  // `uExagero` no vértice, então guardá-las já multiplicadas aplicaria o
  // exagero duas vezes justamente na peça que existe para tapar fresta.
  for (let i = vTerreno; i < mesh.terrain.vertices; i++) {
    const papel = mesh.terrain.saia[i];
    const queda = mesh.terrain.altitude[i] - mesh.terrain.posicao[i * 3 + 2];
    // 2 = topo de parede, que fica exatamente na altura do terreno.
    const esperado = papel === 2 ? 0 : mesh.skirt.profundidadeM;
    assert.ok(Math.abs(queda - esperado) < 1e-2,
      `tira de papel ${papel} caiu ${queda}, esperado ${esperado}`);
  }
});

test('a regra da normal sob escala vertical é a inversa transposta', () => {
  // Um triângulo inclinado qualquer, em coordenadas locais (z = altitude).
  const a = [0, 0, 0], b = [100, 0, 40], c = [0, 100, -25];
  const cruz = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const unit = (v) => { const m = Math.hypot(...v); return v.map(x => x / m); };

  const n = unit(cruz(sub(b, a), sub(c, a)));          // normal SEM exagero
  for (const k of [1, 2, 8, 37.5]) {
    const esc = (p) => [p[0], p[1], p[2] * k];
    // A normal de verdade do triângulo já escalado.
    const real = unit(cruz(sub(esc(b), esc(a)), sub(esc(c), esc(a))));
    // A que o shader calcula: diag(1, 1, 1/k) aplicada à normal original.
    const shader = unit([n[0], n[1], n[2] / k]);
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(real[i] - shader[i]) < 1e-9,
        `exagero ${k}: componente ${i} deu ${shader[i]}, real ${real[i]}`);
    }
  }
});

test('o exagero não entra na malha nem na chave de cache do tile', () => {
  const malha = fonte('../src/terrain/pipeline/tileMesh.ts');
  const corpo = malha.split('\n').filter(l => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('//')).join('\n');
  assert.ok(!/exaggeration|exagero/.test(corpo),
    'o exagero voltou para dentro de buildTileMesh — cada valor vira uma malha nova');

  const backend = fonte('../src/terrain/adapters/tiledBackend.ts');
  const prefixo = backend.match(/this\.prefix=JSON\.stringify\(\[[^\]]*\]/)?.[0];
  assert.ok(prefixo, 'não achei o prefixo de cache do backend');
  assert.ok(!/exagg|exagero/i.test(prefixo),
    `o exagero voltou para a chave de cache: ${prefixo}`);
  assert.ok(prefixo.includes('tiled-mesh-v2'),
    'a versão do prefixo precisa mudar quando a semântica de z muda');
});

test('o shader de tiles aplica o exagero e corrige a normal', () => {
  const cena = fonte('../src/terrain/adapters/tiledScene.ts');
  const vert = cena.match(/vertexShader:`[\s\S]*?`/)?.[0] ?? '';
  // `mix(position.z, uPiso, base)` porque a base da parede vai para o piso do
  // recorte (E5.5); o que importa aqui é que o resultado seja multiplicado.
  // Desde a E9 a altura passa por z (a saia é presa no piso antes do exagero).
  const v = vert.replace(/\s+/g, '');
  // Desde 26/09 a base vai a min(uPiso, alt): nunca acima do terreno (ver
  // test/terrain-recorte-3d.mjs).
  assert.ok(/floatfundo=min\(uPiso,alt\);/.test(v) && /floatz=mix\(position\.z,fundo,base\);/.test(v)
    && /vec4\(position\.xy,z\*uExagero,1\.\)/.test(v),
    'o vértice não aplica uExagero na altura final');
  assert.ok(/if\(saia>0\.5&&saia<1\.5\)z=max\(z,min\(uPiso,alt\)\);/.test(v),
    'a saia voltou a descer abaixo do piso do bloco');
  assert.ok(/normal\.z\s*\/\s*max\(uExagero/.test(vert),
    'a normal não é corrigida pela inversa transposta — o sombreado achata');
  // A cor sai de `alt`, nunca de `position.z`: o atributo é altitude medida em
  // metros e não acompanha o exagero. (Na base da parede sai de `uPiso`, que
  // também é metro real.)
  const compacto = vert.replace(/\s+/g, '');
  assert.ok(/heightM=mix\(alt,fundo,base\)/.test(compacto)&&/floatfundo=min\(uPiso,alt\)/.test(compacto),
    'a cor precisa continuar vindo da altitude real, não da posição esticada');
  assert.ok(!/heightM=[^;]*position\.z/.test(compacto),
    'a cor passou a sair da posição esticada — ela mudaria com o exagero');
});

test('mudar o exagero não recria a cena por tiles', () => {
  // Desde o passo 2 o recorte padrão roda sobre os tiles pela fachada
  // CenaPorTiles; o painel separado da E4 foi retirado. A garantia é a mesma:
  // o efeito que CONSTRÓI a cena não depende do exagero, e o exagero chega à
  // cena por uniform (setExaggeration), não por reconstrução.
  const painel = fonte('../src/components/bloco/BlocoPanel.tsx');
  assert.match(painel, /\}, \[aberto, jan\.minimizada\]\);/, 'a cena passou a depender de mais que abrir e minimizar');
  assert.match(painel, /cena\?\.definirExagero\(exagero\)/);
  const fachada = fonte('../src/terrain/adapters/cenaPorTiles.ts');
  assert.match(fachada, /definirExagero\(x: number\) \{ this\.s\.exagero = x; this\.cena\?\.setExaggeration\(x\); \}/,
    'a fachada deixou de mandar o exagero por uniform');
});
