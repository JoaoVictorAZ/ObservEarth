// test/proxy-keepalive.mjs
// -----------------------------------------------------------------------------
//   node test/proxy-keepalive.mjs
//
// O PROXY DO VITE FALA COM O BACKEND EM KEEP-ALIVE.
//
// O defeito (22/09/2026): sem agente, o http-proxy do Vite manda
// "connection: close" ao backend. O Node 22 no Windows, fechando o socket
// depois de uma resposta grande, perde o fim dela -- a transferência para a
// poucos KB do fim e fica pendurada. /api/wind (41 MB) nunca terminava pelo
// Vite; /api/sismos (690 KB) falhava às vezes, e o painel de sismos ficava em
// "Consultando o catálogo" para sempre. Direto no backend, tudo chegava.
//
// O teste de comportamento abaixo documenta a CAUSA: se a plataforma um dia
// deixar de truncar, ele diz isso, e o agente pode ser revisto. O teste de
// configuração é a trava: o agente não pode sumir do vite.config.ts.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";

let n = 0;
const ok = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };

console.log("\nproxy do Vite em keep-alive");

await ok("o vite.config.ts dá ao proxy /api um agente com keepAlive", () => {
  const cfg = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.ok(cfg.includes('"/api"'), "a regra de proxy /api sumiu");
  // A regra deixou de caber numa linha quando o agente ganhou os tempos da
  // corrida do socket ocioso; o que importa continua sendo o keepAlive.
  assert.match(cfg, /agent:\s*new http\.Agent\(\{\s*keepAlive:\s*true/, "o proxy voltou a ficar sem agente (connection: close)");
});

/** Baixa `bytes` de um servidor local, com ou sem keep-alive; resolve com o que chegou. */
function baixar(porta, agent, limiteMs) {
  return new Promise((resolve) => {
    let recebidos = 0, fim = false;
    const pronto = (completo) => { if (!fim) { fim = true; clearTimeout(t); req.destroy(); resolve({ recebidos, completo }); } };
    const t = setTimeout(() => pronto(false), limiteMs);
    const req = http.get({ host: "127.0.0.1", port: porta, path: "/", agent, headers: agent ? {} : { connection: "close" } }, (res) => {
      res.on("data", (c) => { recebidos += c.length; });
      res.on("end", () => pronto(true));
      res.on("error", () => pronto(false));
    });
    req.on("error", () => pronto(false));
  });
}

await ok("com keep-alive, 40 MB chegam inteiros (o caminho que o proxy usa agora)", async () => {
  const corpo = Buffer.alloc(40e6, 97);
  const srv = http.createServer((req, res) => { res.writeHead(200, { "content-length": corpo.length }); res.end(corpo); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const agente = new http.Agent({ keepAlive: true });
  try {
    const r = await baixar(srv.address().port, agente, 20000);
    assert.ok(r.completo && r.recebidos === corpo.length, `chegaram ${r.recebidos} de ${corpo.length}`);
  } finally { agente.destroy(); srv.closeAllConnections(); srv.close(); }
});

await ok("com connection: close, registra se a plataforma ainda trunca (informativo)", async () => {
  const corpo = Buffer.alloc(40e6, 97);
  const srv = http.createServer((req, res) => { res.writeHead(200, { "content-length": corpo.length }); res.end(corpo); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const r = await baixar(srv.address().port, null, 8000);
    console.log(`       ${process.platform}, Node ${process.version}: ${r.completo ? "chegou inteiro" : `TRUNCOU em ${r.recebidos} de ${corpo.length} B`} com connection: close`);
  } finally { srv.closeAllConnections(); srv.close(); }
});

await ok("A CORRIDA DO SOCKET OCIOSO: registra o que acontece ao reusar socket morto", async () => {
  // Reprodução do 500 de 23/09/2026. keepAliveTimeout de 50 ms no servidor e
  // uma pausa de 250 ms entre duas requisições pelo MESMO agente: a segunda
  // sai por um socket que o servidor já fechou.
  //
  // O ECONNRESET não é garantido -- depende de o FIN chegar antes do write --
  // então este caso REGISTRA em vez de exigir. O que se exige está logo
  // abaixo: a ordem entre os dois relógios, que é o que tira a corrida.
  const srv = http.createServer((req, res) => res.end("ok"));
  srv.keepAliveTimeout = 50;
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const porta = srv.address().port;
  const agente = new http.Agent({ keepAlive: true });
  const pedir = () => new Promise((pronto) => {
    const req = http.get({ port: porta, path: "/", agent: agente }, (res) => {
      res.resume(); res.on("end", () => pronto("ok"));
    });
    req.on("error", (e) => pronto(e.code ?? "erro"));
  });
  try {
    assert.equal(await pedir(), "ok");
    await new Promise((r) => setTimeout(r, 250));
    console.log(`       segunda requisição pelo socket ocioso: ${await pedir()}`);
  } finally { agente.destroy(); srv.closeAllConnections(); srv.close(); }
});

await ok("QUEM FECHA É O CLIENTE: o agente desiste antes do servidor", async () => {
  // A regra que tira a corrida do mapa. Os dois números moram em arquivos
  // diferentes e é a RELAÇÃO entre eles que importa -- por isso o teste lê os
  // dois em vez de repetir um deles.
  const vite = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  const servidor = readFileSync(new URL("../server/index.js", import.meta.url), "utf8");
  const num = (re, txt) => Number((re.exec(txt)?.[1] ?? "0").replace(/_/g, ""));

  const doAgente = num(/timeout:\s*([\d_]+)/, vite);
  const doServidor = num(/keepAliveTimeout\s*=\s*([\d_]+)/, servidor);
  const cabecalho = num(/headersTimeout\s*=\s*([\d_]+)/, servidor);

  assert.ok(doAgente > 0, "o agente do proxy perdeu o timeout de socket ocioso");
  assert.ok(doServidor > doAgente,
    `servidor ${doServidor} ms tem que segurar mais que o agente ${doAgente} ms`);
  // Com FOLGA: os dois relógios não partem do mesmo instante, e uma margem
  // apertada devolve a corrida em outra forma.
  assert.ok(doServidor >= doAgente * 2, `folga de apenas ${(doServidor / doAgente).toFixed(1)}x`);
  assert.ok(cabecalho > doServidor,
    "headersTimeout abaixo de keepAliveTimeout corta requisição lenta no meio do cabeçalho");
});


console.log(`\n  ${n} verificações do proxy\n`);
