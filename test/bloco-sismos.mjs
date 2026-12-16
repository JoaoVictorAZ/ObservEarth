// test/bloco-sismos.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/bloco-sismos.mjs
//
// OS SISMOS DO RECORTE: catálogo, indicadores e posição no subsolo. (E9)
//
// Referência medida em 22/09/2026 no catálogo real: norte do Chile
// (-25,5..-21, -72..-67), M>=2,5 desde 1976 -- 6.544 eventos, 81% abaixo de
// 70 km, mediana 119 km, maior M 8,0 (Antofagasta, 1995). Recorte padrão de
// São Paulo: zero eventos.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { lerCsvDoUsgs, consultaDaCaixa, urlDosEventos } from "../server/sismos.js";
import { resumirSismos, leituraDoRecorte, corDaProfundidade, classeDaProfundidade, raioRelativo, mercator } from "../src/bloco/sismos.ts";
import { CamadaDeSismos, passoDoEixoKm } from "../src/terrain/adapters/camadaSismos.ts";
import * as THREE from "three";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

console.log("\ncatálogo do USGS");

const CSV = [
  "time,latitude,longitude,depth,mag,magType,nst,gap,dmin,rms,net,id,updated,place,type,horizontalError,depthError,magError,magNst,status,locationSource,magSource",
  '1995-07-30T05:11:23.630Z,-23.34,-70.294,45.6,8,mww,,,,1.1,us,usp000714t,2022-05-03T00:00:00Z,"36 km NNE of Antofagasta, Chile",earthquake,,,,,reviewed,us,hrv',
  '2001-01-01T00:00:00.000Z,-22.1,-68.2,,5.1,mb,,,,,us,semprof,2001-01-01T00:00:00Z,"sem profundidade",earthquake,,,,,reviewed,us,us',
  '2010-03-04T10:00:00.000Z,-22.5,-68.9,120.3,5.5,mb,,,,,us,x2,2010-03-04T00:00:00Z,,earthquake,,,,,reviewed,us,us',
].join("\n");

ok("lê o CSV pelo nome da coluna, com vírgula dentro do topônimo", () => {
  const e = lerCsvDoUsgs(CSV);
  assert.equal(e.length, 2, "o evento sem profundidade deveria ficar fora");
  assert.deepEqual(e[0], { id: "usp000714t", lat: -23.34, lng: -70.294, profKm: 45.6, mag: 8,
    lugar: "36 km NNE of Antofagasta, Chile", tempo: Date.parse("1995-07-30T05:11:23.630Z") });
  assert.equal(e[1].lugar, null);
});

ok("coluna que falta é erro, não evento em branco", () => {
  assert.throws(() => lerCsvDoUsgs("time,latitude\n2001,1"), /sem a coluna longitude/);
});

ok("a consulta arredonda a caixa (mesma região = mesma chave) e recusa caixa inválida", () => {
  const a = consultaDaCaixa({ s: -23.6000001, w: -46.7, n: -23.1, e: -46.2 });
  assert.equal(a, consultaDaCaixa({ s: "-23.6", w: "-46.7", n: "-23.1", e: "-46.2" }));
  assert.match(a, /minmagnitude=2\.5/); assert.match(a, /starttime=1976-01-01/);
  assert.match(urlDosEventos(a), /format=csv&orderby=magnitude&limit=5000/);
  assert.throws(() => consultaDaCaixa({ s: 1, w: 0, n: 0, e: 1 }), /latitudes/);
  assert.throws(() => consultaDaCaixa({ s: 0, w: 0, n: 1, e: 40 }), /longitudes/);
  assert.throws(() => consultaDaCaixa({ s: "x", w: 0, n: 1, e: 1 }), /caixa inválida/);
});

console.log("\nindicadores");

const ev = (id, profKm, mag, ano) => ({ id, lat: -22, lng: -69, profKm, mag, lugar: id, tempo: Date.UTC(ano, 0, 1) });

ok("classes de profundidade nos limites da sismologia: 70 e 300 km", () => {
  assert.equal(classeDaProfundidade(0), 0); assert.equal(classeDaProfundidade(70), 0);
  assert.equal(classeDaProfundidade(70.1), 1); assert.equal(classeDaProfundidade(300), 1);
  assert.equal(classeDaProfundidade(650), 2);
});

ok("resumo: contagens, maior, mais recente, mais profundo, mediana e corte do catálogo", () => {
  const c = { total: 12, desde: "1976-01-01", magnitudeMinima: 2.5, teto: 5000,
    eventos: [ev("a", 10, 4.2, 1990), ev("b", 120, 6.4, 2000), ev("c", 550, 5.1, 2020), ev("d", 30, 7.3, 1985)] };
  const r = resumirSismos(c, Date.UTC(2026, 0, 1));
  assert.equal(r.n, 4); assert.equal(r.total, 12); assert.ok(r.cortado);
  assert.deepEqual(r.porProfundidade, [2, 1, 1]);
  assert.deepEqual(r.porMagnitude, [0, 1, 1, 1, 1]);
  assert.equal(r.maior.id, "d"); assert.equal(r.maisRecente.id, "c"); assert.equal(r.maisProfundo.id, "c");
  assert.equal(r.profMedianaKm, 120);
  assert.equal(r.fracaoAbaixoDe70, 0.5);
  assert.ok(Math.abs(r.porAno - 12 / 50) < 0.01);
});

ok("a leitura distingue subducção, sismicidade rasa e recorte sem eventos", () => {
  const base = { desde: "1976-01-01", magnitudeMinima: 2.5, teto: 5000 };
  const fundo = Array.from({ length: 20 }, (_, i) => ev(`f${i}`, i < 15 ? 120 : 20, 4.5, 2000));
  const raso = Array.from({ length: 20 }, (_, i) => ev(`r${i}`, 12, 4.5, 2000));
  assert.match(leituraDoRecorte(resumirSismos({ ...base, total: 20, eventos: fundo })), /75% dos eventos estão abaixo de 70 km/);
  assert.match(leituraDoRecorte(resumirSismos({ ...base, total: 20, eventos: raso })), /rasa \(100% acima de 70 km\)/);
  assert.match(leituraDoRecorte(resumirSismos({ ...base, total: 0, eventos: [] })), /Nenhum sismo/);
});

ok("cor da profundidade: contínua, e presa nas pontas", () => {
  const a = corDaProfundidade(-5), b = corDaProfundidade(0), c = corDaProfundidade(900), d = corDaProfundidade(700);
  assert.deepEqual(a, b); assert.deepEqual(c, d);
  const m = corDaProfundidade(225), l = corDaProfundidade(150), h = corDaProfundidade(300);
  for (let k = 0; k < 3; k++) assert.ok(Math.min(l[k], h[k]) - 1e-9 <= m[k] && m[k] <= Math.max(l[k], h[k]) + 1e-9);
});

ok("tamanho pela magnitude: M4 = 1, saturado nas pontas", () => {
  assert.equal(raioRelativo(4), 1);
  assert.ok(raioRelativo(7) > 3.9 && raioRelativo(7) < 4.2);
  assert.equal(raioRelativo(9.5), 5); assert.equal(raioRelativo(1), 0.45);
});

console.log("\nposição no subsolo");

ok("PROFUNDIDADE EM ESCALA REAL, a partir do fundo do bloco, com o fator de Mercator", () => {
  const [ox, oy] = mercator(-69, -23);
  const regiao = { min: [ox - 3e5, oy - 3e5], max: [ox + 3e5, oy + 3e5] };
  const comp = 1 / Math.cos(23 * Math.PI / 180);
  const c = new CamadaDeSismos();
  c.construir([{ ...ev("p", 100, 6, 2000), lat: -23, lng: -69 }, { ...ev("fora", 10, 5, 2000), lat: 10, lng: 10 }], [ox, oy, 0], regiao, comp);
  assert.equal(c.eventos.length, 1, "o evento fora da região deveria ser descartado");
  c.posicionar(-5000, 20000);
  const inst = c.grupo.children.find((o) => o.isInstancedMesh);
  const m = new THREE.Matrix4(); inst.getMatrixAt(0, m);
  const p = new THREE.Vector3().setFromMatrixPosition(m);
  assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y) < 1, "o hipocentro não caiu no centro");
  assert.ok(Math.abs(p.z + 100e3 * comp) < 1, `profundidade local ${p.z}`);
  assert.equal(c.grupo.position.z, -5000, "o zero da profundidade é o fundo do bloco");
  // o eixo vai até a próxima marca inteira abaixo do mais profundo
  assert.equal(passoDoEixoKm(100), 10);
  assert.ok(Math.abs(c.fundoLocal + 100e3 * comp) < 1);
});

ok("o raio escolhe o hipocentro e o destaque sobe até acima do terreno", () => {
  const c = new CamadaDeSismos();
  const regiao = { min: [-1e5, -1e5], max: [1e5, 1e5] };
  const [x, y] = mercator(0.1, 0.1);
  c.construir([{ ...ev("q", 50, 6, 2000), lat: 0.1, lng: 0.1 }], [0, 0, 0], regiao, 1);
  c.posicionar(0, 3000);
  const raio = new THREE.Raycaster(new THREE.Vector3(x, y, 1e6), new THREE.Vector3(0, 0, -1));
  c.grupo.updateMatrixWorld(true);
  assert.equal(c.escolher(raio), 0);
  c.destacar(0);
  const linha = c.grupo.children.at(-1);
  const z = linha.geometry.getAttribute("position").array;
  assert.ok(Math.abs(z[2] + 50e3) < 1 && z[5] > 3000, `linha de ${z[2]} a ${z[5]}`);
  c.grupo.visible = false;
  assert.equal(c.escolher(raio), -1, "camada escondida não pode ser escolhida");
});

console.log(`\n  ${n} verificações dos sismos do recorte\n`);
