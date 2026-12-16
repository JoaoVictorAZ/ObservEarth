// tools/osm-inventario.mjs
// -----------------------------------------------------------------------------
// O QUE O OPENFREEMAP ENTREGA DE FATO, medido em vez de suposto.
//
//   node tools/osm-inventario.mjs
//
// Baixa alguns tiles vetoriais sobre o Brasil e lista, por camada: quantas
// feicoes, de que tipo de geometria, e quais classes e atributos. E a conta
// que o docs/PLANO-OSM.md cita -- refaze-la e a forma de conferir se o
// tileset mudou.
//
// Os tiles ficam em node_modules/.cache/medicao/ofm e sao baixados UMA vez
// (CLAUDE.md: script que baixa guarda em disco e pula o que ja existe).
import { gunzipSync } from 'node:zlib';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { lerMVT, PONTO, LINHA, POLIGONO } from '../server/mvt.js';

const CACHE = 'node_modules/.cache/medicao/ofm';
mkdirSync(CACHE, { recursive: true });
const nomeTipo = { [PONTO]: 'ponto', [LINHA]: 'linha', [POLIGONO]: 'poligono' };

// O endereco do tile vem do indice TileJSON, com versao -- como em estradas.js.
const indice = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const MODELO = indice.tiles[0];
console.log('modelo de tile:', MODELO);
async function tile(z, x, y) {
  const p = `${CACHE}/${z}-${x}-${y}.pbf`;
  if (!existsSync(p)) {
    const url = MODELO.replace('{z}', z).replace('{x}', x).replace('{y}', y);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status} em ${z}/${x}/${y}`);
    let b = Buffer.from(await r.arrayBuffer());
    if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
    writeFileSync(p, b);
  }
  return readFileSync(p);
}
// lon/lat -> tile Mercator
const aTile = (lon, lat, z) => {
  const n = 2 ** z, r = Math.PI / 180;
  return [z, Math.floor(((lon + 180) / 360) * n),
    Math.floor(((1 - Math.log(Math.tan(lat * r) + 1 / Math.cos(lat * r)) / Math.PI) / 2) * n)];
};

const alvos = [
  ['Brasil regional', -46.6, -23.55, 6],
  ['Sao Paulo metro', -46.6, -23.55, 10],
  ['Sao Paulo centro', -46.63, -23.55, 14],
  ['Amazonia', -60.0, -3.1, 8],
];
for (const [rotulo, lon, lat, z] of alvos) {
  const [tz, tx, ty] = aTile(lon, lat, z);
  let buf; try { buf = await tile(tz, tx, ty); } catch (e) { console.log(rotulo, 'ERRO', e.message); continue; }
  const camadas = lerMVT(buf, null);
  console.log(`\n### ${rotulo} — z${tz} ${tx}/${ty} — ${(buf.length / 1024).toFixed(0)} kB`);
  for (const c of camadas) {
    const tipos = {}, classes = new Set(), chaves = new Set();
    for (const f of c.feicoes ?? c.features ?? []) {
      tipos[nomeTipo[f.tipo] ?? '?'] = (tipos[nomeTipo[f.tipo] ?? '?'] || 0) + 1;
      const a = f.props ?? {};
      for (const k of Object.keys(a)) chaves.add(k);
      if (a.class) classes.add(String(a.class));
      if (a.admin_level != null) classes.add('admin_level=' + a.admin_level);
    }
    const n = c.feicoes.length;
    console.log(`  ${String(c.nome).padEnd(16)} ${String(n).padStart(5)} feições  ${JSON.stringify(tipos)}`);
    if (classes.size) console.log(`      classes: ${[...classes].slice(0, 12).join(', ')}`);
    if (chaves.size) console.log(`      atributos: ${[...chaves].slice(0, 10).join(', ')}`);
  }
}
