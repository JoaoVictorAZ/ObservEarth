import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import {
  corpoBinario, aceitaGzip, enviarBinario,
  NIVEL_GZIP, MINIMO_GZIP, TETO_MEMO, TETO_MEMO_BYTES, tamanhoDoMemo, bytesDoMemo, limparMemo,
} from "../server/respostaBin.js";

let n = 0, mal = 0;
const ok = (nome, fn) => {
  try { fn(); n++; console.log("  ok  " + nome); }
  catch (e) { mal++; console.log("  X   " + nome + " :: " + e.message); }
};

/**
 * Um tile vetorial de mentira, com a MESMA estrutura do de verdade: coordenadas
 * quantizadas em inteiro de 16 bits, onde o byte alto quase nao varia dentro do
 * tile. E dessa estrutura que vem a compressao -- um buffer aleatorio nao
 * provaria nada, porque ele nao comprime (e ha um teste so para esse caso).
 */
function tileFalso(pontos) {
  const b = Buffer.alloc(pontos * 4);
  for (let i = 0; i < pontos; i++) {
    b.writeInt16LE(12000 + (i % 40), i * 4);
    b.writeInt16LE(-8000 + (i % 37), i * 4 + 2);
  }
  return b;
}

console.log("\no que decide comprimir");

ok("abaixo do piso passa direto -- o cabecalho do gzip custaria mais", () => {
  // Medido: o tile de fronteira vazio tem 50 bytes e sai com 74 comprimido.
  const pequeno = tileFalso(8);
  assert.ok(pequeno.length < MINIMO_GZIP);
  const { corpo, gzip } = corpoBinario(pequeno, { aceita: true });
  assert.equal(gzip, false);
  assert.equal(corpo, pequeno, "mexeu no buffer de um tile pequeno");
});

ok("quem nao aceita gzip recebe o original", () => {
  const b = tileFalso(20000);
  const { corpo, gzip } = corpoBinario(b, { aceita: false });
  assert.equal(gzip, false);
  assert.equal(corpo.length, b.length);
});

ok("TILE VETORIAL COMPRIME MUITO, e o resultado volta igual", () => {
  // A medicao que motivou isto: /api/estradas/11/1291/1517 caiu de 257.048
  // para 109.167 bytes, 58% menor. O formato e inteiro quantizado, e byte
  // vizinho e byte parecido -- a mesma razao do filtro Sub do PNG.
  const b = tileFalso(40000);
  const { corpo, gzip } = corpoBinario(b, { aceita: true });
  assert.equal(gzip, true, "nao comprimiu um tile de 160 kB");
  assert.ok(corpo.length < b.length * 0.6,
    `so caiu para ${(100 * corpo.length / b.length).toFixed(0)}%`);
  // O que o navegador vai ler tem que ser byte a byte o que entrou.
  assert.deepEqual(gunzipSync(corpo), b, "o tile voltou diferente");
});

ok("dado que nao comprime sai sem gzip", () => {
  // Nao faz sentido o cliente pagar a descompressao de algo que nao encolheu.
  // Um buffer aleatorio e o pior caso, e ele acontece de verdade: imagem JPEG
  // ou PNG servida por esta mesma funcao ja vem comprimida.
  const aleatorio = Buffer.alloc(MINIMO_GZIP * 4);
  for (let i = 0; i < aleatorio.length; i++) aleatorio[i] = (Math.random() * 256) | 0;
  const { corpo, gzip } = corpoBinario(aleatorio, { aceita: true });
  assert.equal(gzip, false, "comprimiu ruido e provavelmente aumentou");
  assert.equal(corpo.length, aleatorio.length);
});

ok("entrada degenerada nao derruba a rota", () => {
  for (const v of [null, undefined, "nao sou buffer", 42]) {
    const { gzip } = corpoBinario(v, { aceita: true });
    assert.equal(gzip, false);
  }
});

// O TETO DE BYTES, que a grade de vento obrigou a existir. (15/10/2026)
//
// 240 entradas foi pensado para tile vetorial, de dezenas de kB. A grade de
// vento comprimida tem 3,9 MB: 240 delas seriam quase um gigabyte de memoria
// do processo, e o teto de ENTRADAS nao veria problema nenhum.
ok("um payload gigante nao estoura a memoria do processo", () => {
  limparMemo();
  const grande = tileFalso(520000);           // ~2 MB brutos, comprime bem
  for (let i = 0; i < 10; i++) corpoBinario(grande, { aceita: true, chave: "grade" + i });
  assert.ok(bytesDoMemo() <= TETO_MEMO_BYTES,
    `${(bytesDoMemo() / 1048576).toFixed(1)} MB passou de ${(TETO_MEMO_BYTES / 1048576).toFixed(0)} MB`);
  limparMemo();
  assert.equal(bytesDoMemo(), 0, "limpar deixou a conta de bytes para tras");
});

console.log("\na memoria do que ja foi comprimido");

ok("o mesmo tile nao e comprimido duas vezes", () => {
  limparMemo();
  const b = tileFalso(30000);
  const a1 = corpoBinario(b, { aceita: true, chave: "estradas:11/1/2" });
  const a2 = corpoBinario(b, { aceita: true, chave: "estradas:11/1/2" });
  assert.equal(a1.corpo, a2.corpo, "recomprimiu em vez de lembrar");
  assert.equal(tamanhoDoMemo(), 1);
});

ok("sem chave, comprime e nao lembra", () => {
  limparMemo();
  corpoBinario(tileFalso(30000), { aceita: true });
  assert.equal(tamanhoDoMemo(), 0, "guardou sem chave");
});

ok("o teto da memoria e respeitado, e o mais antigo sai primeiro", () => {
  limparMemo();
  const b = tileFalso(2000);
  for (let i = 0; i < TETO_MEMO + 30; i++) corpoBinario(b, { aceita: true, chave: "t" + i });
  assert.ok(tamanhoDoMemo() <= TETO_MEMO, `${tamanhoDoMemo()} passou de ${TETO_MEMO}`);
  limparMemo();
});

console.log("\no cabecalho");

ok("le o accept-encoding do cliente", () => {
  assert.equal(aceitaGzip({ headers: { "accept-encoding": "gzip, deflate, br" } }), true);
  assert.equal(aceitaGzip({ headers: { "accept-encoding": "identity" } }), false);
  assert.equal(aceitaGzip({ headers: {} }), false);
  assert.equal(aceitaGzip(undefined), false);
});

ok("VARY SEMPRE, senao um proxy serve gzip para quem nao pediu", () => {
  // Sem Vary, um intermediario pode guardar a resposta comprimida e entregar
  // a um cliente que pediu identity -- e o leitor binario receberia bytes de
  // gzip achando que sao coordenadas.
  const vistos = {};
  const res = {
    set: (k, v) => { vistos[k] = v; return res; },
    end: (c) => { vistos.corpo = c; return res; },
  };
  const b = tileFalso(30000);
  enviarBinario({ headers: { "accept-encoding": "gzip" } }, res, b, { chave: null });
  assert.equal(vistos.Vary, "Accept-Encoding");
  assert.equal(vistos["Content-Encoding"], "gzip");
  assert.equal(vistos["Content-Type"], "application/octet-stream");
  assert.ok(String(vistos["Cache-Control"]).includes("max-age="));
  assert.deepEqual(gunzipSync(vistos.corpo), b);
});

ok("sem gzip, nenhum Content-Encoding e anunciado", () => {
  const vistos = {};
  const res = {
    set: (k, v) => { vistos[k] = v; return res; },
    end: (c) => { vistos.corpo = c; return res; },
  };
  enviarBinario({ headers: {} }, res, tileFalso(30000), {});
  assert.equal(vistos["Content-Encoding"], undefined, "anunciou gzip sem comprimir");
  assert.equal(vistos.Vary, "Accept-Encoding", "Vary vale para os dois lados");
});

ok("o nivel escolhido e o 4, e isso foi medido", () => {
  // Medido no tile de 257 kB: nivel 9 entrega 0,4% menos byte e custa 17,1 ms
  // contra 5,9 ms. Numa vista de quinze tiles seriam 170 ms por um kilobyte.
  assert.equal(NIVEL_GZIP, 4);
});

console.log(mal ? `\n  ${mal} FALHA(S)\n` : `\n  ${n} verificacoes de resposta binaria\n`);
process.exit(mal ? 1 : 0);
