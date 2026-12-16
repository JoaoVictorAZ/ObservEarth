// test/relevo-fonte.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/relevo-fonte.mjs
//
// A FONTE DE ALTITUDE PODE SER TROCADA. (14/10/2026)
//
// Três peças novas, e cada uma tem um modo de errar que não quebra nada:
//
//   PREDITOR 3 (ponto flutuante). Ele mexe nos BYTES da amostra. Trocar a
//   ordem dos planos não dá erro: dá float com expoente aleatório, ou seja
//   altitudes da ordem de 10³⁸. O leitor recusava o Copernicus inteiro por
//   falta dele.
//
//   O MEMBRO DE ZIP POR FAIXA. Ler o dado pelo tamanho de nome do DIRETÓRIO
//   CENTRAL em vez do CABEÇALHO LOCAL desloca o arquivo por alguns bytes. O
//   inflate falha às vezes — e às vezes não.
//
//   O NOME DO GRAU. `S10W070-S00W060` não existe: o canto nordeste usa `N00`
//   quando a latitude é zero. Um 404 por nome errado é indistinguível de
//   "aqui é oceano", e os dois caem no Terrarium em silêncio.
//
// Nada aqui toca a rede: o zip é montado em memória e servido por um `fetch`
// de mentira.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { deflateRawSync, crc32 } from "node:zlib";
import { readFileSync } from "node:fs";
import { desfazerPreditorFlutuante } from "../server/geotiff.js";
import { acharNoZipRemoto, membroDeZipRemoto } from "../server/zipRemoto.js";
import {
  urlCopernicus, zipFabdem, membroFabdem, grauDe, caixaMercator, DEM,
} from "../server/relevoFonte.js";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const okAsync = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };

// -----------------------------------------------------------------------------
console.log("\n1. o preditor de ponto flutuante");
// -----------------------------------------------------------------------------

/**
 * O CODIFICADOR, escrito aqui a partir da especificação (TIFF Technical Note
 * 3) e não copiado do decodificador.
 *
 * Importa que seja escrito na direção contrária: um teste que usa a mesma
 * função nos dois sentidos passa mesmo quando ela está errada por igual nas
 * duas pontas — que é exatamente o erro de ordem de bytes que se quer pegar.
 */
function aplicarPreditorFlutuante(amostras, largura, le) {
  const bpp = 4, porPlano = largura;
  const linhas = amostras.length / largura;
  const saida = Buffer.alloc(amostras.length * bpp);
  for (let y = 0; y < linhas; y++) {
    const ini = y * largura * bpp;
    const cru = Buffer.alloc(largura * bpp);
    for (let i = 0; i < largura; i++) {
      if (le) cru.writeFloatLE(amostras[y * largura + i], i * bpp);
      else cru.writeFloatBE(amostras[y * largura + i], i * bpp);
    }
    // 1. separa em planos, do byte MAIS significativo para o menos
    const planos = Buffer.alloc(largura * bpp);
    for (let c = 0; c < porPlano; c++) {
      for (let b = 0; b < bpp; b++) {
        // No arquivo little-endian o byte mais significativo é o último.
        const deOnde = le ? bpp - 1 - b : b;
        planos[b * porPlano + c] = cru[c * bpp + deOnde];
      }
    }
    // 2. diferença de byte vizinho, com passo = amostras por pixel (1)
    for (let i = planos.length - 1; i >= 1; i--) planos[i] = (planos[i] - planos[i - 1]) & 0xff;
    planos.copy(saida, ini);
  }
  return saida;
}

const relevo = new Float32Array(64 * 8);
for (let y = 0; y < 8; y++) {
  for (let x = 0; x < 64; x++) relevo[y * 64 + x] = 740 + x * 0.7 + Math.sin(x / 5) * 12 + y * 2.25;
}

for (const le of [true, false]) {
  ok(`ida e volta num arquivo ${le ? "little" : "big"}-endian`, () => {
    const comprimido = aplicarPreditorFlutuante(relevo, 64, le);
    const volta = desfazerPreditorFlutuante(comprimido, 64, 4, 1, le);
    for (let i = 0; i < relevo.length; i++) {
      const v = le ? volta.readFloatLE(i * 4) : volta.readFloatBE(i * 4);
      assert.ok(Math.abs(v - relevo[i]) < 1e-3, `amostra ${i}: ${v} != ${relevo[i]}`);
    }
  });
}

ok("remontar com uma ordem e LER com a outra produz lixo — e não erro", () => {
  // Este é o ponto, e a primeira versão deste teste errava o alvo: ela
  // invertia a remontagem E a leitura, e os dois erros se cancelavam (512 de
  // 512 amostras batiam). O defeito de verdade é assimétrico — o arquivo diz
  // little-endian, o leitor de amostra le little-endian, e so a remontagem
  // dos planos de byte sai trocada. Aí não há erro nenhum: há altitude de 10³⁸.
  const comprimido = aplicarPreditorFlutuante(relevo, 64, true);
  const errado = desfazerPreditorFlutuante(comprimido, 64, 4, 1, false);
  let plausiveis = 0;
  for (let i = 0; i < relevo.length; i++) {
    const v = errado.readFloatLE(i * 4);
    if (Number.isFinite(v) && Math.abs(v - relevo[i]) < 1) plausiveis++;
  }
  assert.ok(plausiveis < relevo.length / 4,
    `${plausiveis} de ${relevo.length} amostras continuaram certas com a remontagem trocada`);
});

ok("a soma acumulada respeita o estouro de byte", () => {
  // Os bytes são somados em aritmética de 8 bits. Sem a máscara, uma linha
  // longa acumula e sai do intervalo — e o Buffer trunca em silêncio.
  const forte = new Float32Array(32);
  for (let i = 0; i < 32; i++) forte[i] = i % 2 ? 9000 : -9000;
  const volta = desfazerPreditorFlutuante(aplicarPreditorFlutuante(forte, 32, true), 32, 4, 1, true);
  for (let i = 0; i < 32; i++) assert.equal(volta.readFloatLE(i * 4), forte[i]);
});

// -----------------------------------------------------------------------------
console.log("\n2. o nome do grau — um 404 é indistinguível de oceano");
// -----------------------------------------------------------------------------

ok("Copernicus: o grau vem do canto SUDOESTE", () => {
  assert.equal(grauDe(-22.5, -46.5).join(","), "-23,-47");
  assert.equal(grauDe(5.5, 12.5).join(","), "5,12");
  assert.ok(urlCopernicus(-23, -47).endsWith("Copernicus_DSM_COG_10_S23_00_W047_00_DEM.tif"));
  assert.ok(urlCopernicus(5, 12).endsWith("Copernicus_DSM_COG_10_N05_00_E012_00_DEM.tif"));
});

ok("FABDEM: o canto NORDESTE do zip usa N00, e não S00", () => {
  // Medido em 14/10/2026: `S10W070-S00W060_FABDEM_V1-2.zip` dá 404 e
  // `S10W070-N00W060_FABDEM_V1-2.zip` dá 200. É a regra do RÓTULO, não a do
  // sinal, e errar aqui faz a Amazônia inteira cair de volta no Terrarium sem
  // nenhuma mensagem.
  assert.ok(zipFabdem(-4, -61).endsWith("S10W070-N00W060_FABDEM_V1-2.zip"), zipFabdem(-4, -61));
  assert.ok(zipFabdem(-23, -47).endsWith("S30W050-S20W040_FABDEM_V1-2.zip"), zipFabdem(-23, -47));
  assert.equal(membroFabdem(-4, -61), "S04W061_FABDEM_V1-2.tif");
  assert.equal(membroFabdem(0, 0), "N00E000_FABDEM_V1-2.tif");
});

ok("a caixa do tile Mercator fecha com a do nível seguinte", () => {
  const [o, s, l, no] = caixaMercator(0, 0, 0);
  assert.ok(Math.abs(o + 180) < 1e-9 && Math.abs(l - 180) < 1e-9);
  assert.ok(Math.abs(no - 85.0511287798066) < 1e-6);
  // Dois tiles irmãos do nível 1 cobrem o pai sem buraco nem sobreposição.
  const a = caixaMercator(1, 0, 0), b = caixaMercator(1, 0, 1);
  assert.ok(Math.abs(a[1] - b[3]) < 1e-9, "o sul do de cima é o norte do de baixo");
});

ok("o padrão continua sendo o Terrarium", () => {
  // Trocar o padrão é decisão de produto, e a medição de 14/10/2026 não a
  // sustenta: em altitude de ponto as fontes empatam, e o FABDEM custa ~31 s
  // na primeira vista de cada grau. Se alguém mudar isto, que seja de
  // propósito.
  assert.equal(DEM, "terrarium");
});

// -----------------------------------------------------------------------------
console.log("\n3. o membro de zip por faixa");
// -----------------------------------------------------------------------------

/** Monta um zip de verdade em memória, com dois membros. */
function montarZip(membros) {
  const locais = [], central = [];
  let desloc = 0;
  for (const [nome, conteudo] of membros) {
    const nomeBuf = Buffer.from(nome, "latin1");
    const comp = deflateRawSync(conteudo);
    const crc = crc32(conteudo);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(conteudo.length, 22);
    lfh.writeUInt16LE(nomeBuf.length, 26);
    // Extra no cabeçalho LOCAL e não no central: é a diferença que pega quem
    // calcula o salto com o tamanho errado.
    const extra = Buffer.from([0x99, 0x99, 0x04, 0x00, 1, 2, 3, 4]);
    lfh.writeUInt16LE(extra.length, 28);
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); cdh.writeUInt16LE(20, 6); cdh.writeUInt16LE(8, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(comp.length, 20);
    cdh.writeUInt32LE(conteudo.length, 24);
    cdh.writeUInt16LE(nomeBuf.length, 28);
    cdh.writeUInt32LE(desloc, 42);
    locais.push(lfh, nomeBuf, extra, comp);
    central.push(cdh, nomeBuf);
    desloc += lfh.length + nomeBuf.length + extra.length + comp.length;
  }
  const corpo = Buffer.concat(locais);
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(membros.length, 8);
  eocd.writeUInt16LE(membros.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(corpo.length, 16);
  return Buffer.concat([corpo, cd, eocd]);
}

const RECHEIO = Buffer.from("S04W061 nao e este".repeat(400));
const ALVO = Buffer.from(Array.from({ length: 4096 }, (_, i) => i % 251));
const ZIP = montarZip([["S03W061_FABDEM_V1-2.tif", RECHEIO], ["S04W061_FABDEM_V1-2.tif", ALVO]]);

let pedidos = [];
const fetchFalso = async (url, opc) => {
  const m = /bytes=(\d+)-(\d+)/.exec(opc.headers.Range);
  const ini = Number(m[1]), fim = Math.min(Number(m[2]), ZIP.length - 1);
  pedidos.push([ini, fim - ini + 1]);
  return {
    status: 206,
    headers: { get: (k) => (k === "content-range" ? `bytes ${ini}-${fim}/${ZIP.length}` : null) },
    arrayBuffer: async () => ZIP.subarray(ini, fim + 1),
  };
};

await okAsync("acha o membro no diretório central", async () => {
  pedidos = [];
  const e = await acharNoZipRemoto("http://x/z.zip", "S04W061", { fetchImpl: fetchFalso });
  assert.ok(e);
  assert.equal(e.nome, "S04W061_FABDEM_V1-2.tif");
  assert.equal(e.cru, ALVO.length);
  assert.ok(pedidos.length <= 3, `${pedidos.length} requisições para achar o índice`);
});

await okAsync("membro ausente devolve null em vez de lançar", async () => {
  assert.equal(await acharNoZipRemoto("http://x/z.zip", "N40E010", { fetchImpl: fetchFalso }), null);
});

await okAsync("extrai o membro EXATO, com o salto do cabeçalho local", async () => {
  pedidos = [];
  const caminho = await membroDeZipRemoto("http://x/z.zip", "S04W061", {
    fetchImpl: fetchFalso,
    raiz: process.env.TEMP ? `${process.env.TEMP}/obs-teste-zip-${process.pid}` : `/tmp/obs-teste-zip-${process.pid}`,
  });
  assert.deepEqual(readFileSync(caminho), ALVO);
  // E A PROVA DE QUE SÓ O MEMBRO VEIO: existe uma requisição com EXATAMENTE o
  // tamanho comprimido dele. Um byte a mais seria o salto do cabeçalho local
  // calculado errado; muitos a mais seria o corpo do zip inteiro.
  const comprimidoAlvo = deflateRawSync(ALVO).length;
  assert.ok(pedidos.some(([, n]) => n === comprimidoAlvo),
    `nenhuma requisição de ${comprimidoAlvo} bytes em ${JSON.stringify(pedidos)}`);
  assert.ok(pedidos.length <= 5, `${pedidos.length} requisições`);
  // O recheio do primeiro membro nunca é pedido: ele está antes do alvo no
  // corpo, e é o que um leitor ingênuo arrastaria junto.
  assert.ok(!pedidos.some(([ini, n]) => ini === 0 && n > 1000), "leu o corpo do zip desde o começo");
});

await okAsync("ZIP64 é RECUSADO com a razão, e não lido torto", async () => {
  const z64 = Buffer.from(ZIP);
  z64.writeUInt32LE(0xffffffff, z64.length - 22 + 16);
  const falso64 = async (url, opc) => {
    const m = /bytes=(\d+)-(\d+)/.exec(opc.headers.Range);
    const ini = Number(m[1]), fim = Math.min(Number(m[2]), z64.length - 1);
    return { status: 206, headers: { get: () => `bytes ${ini}-${fim}/${z64.length}` },
      arrayBuffer: async () => z64.subarray(ini, fim + 1) };
  };
  await assert.rejects(() => acharNoZipRemoto("http://x/z.zip", "S04W061", { fetchImpl: falso64 }), /ZIP64/);
});

await okAsync("servidor que ignora Range é recusado", async () => {
  // 200 em vez de 206 significa "aqui está o arquivo inteiro". Seguir em
  // frente leria 2,1 GB achando que são 66 kB.
  const semRange = async () => ({ status: 200, headers: { get: () => null }, arrayBuffer: async () => ZIP });
  await assert.rejects(() => acharNoZipRemoto("http://x/z.zip", "S04W061", { fetchImpl: semRange }), /Range/);
});

console.log(`\n  ${n} verificacoes\n`);
