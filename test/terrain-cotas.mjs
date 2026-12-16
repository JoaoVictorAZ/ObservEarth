// test/terrain-cotas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-cotas.mjs
//
// E6.4 — "uma aquisição por chave simultânea; fechar uma vista não aborta
// recurso ainda necessário por outra" e "prioridade e orçamento globais com
// cotas justas entre vistas".
//
// São três afirmações e elas têm status diferentes, o que é a razão deste
// arquivo existir separado:
//
//   deduplicação por chave      já vinha da E2, e NUNCA foi verificada com
//                               duas vistas — só com dois pedidos da mesma;
//   fechar sem abortar          idem: o escalonador só solta o trabalho quando
//                               o último cliente sai, e ninguém tinha exercido
//                               o caso de clientes de vistas diferentes;
//   cota justa entre vistas     não existia. `pump` ordenava por prioridade, e
//                               uma vista perto do terreno produz prioridades
//                               altas o tempo todo: ela tomava a fila inteira
//                               e a outra esperava sem nunca ser a maior.
//
// O terceiro é o único que exigiu código. Os dois primeiros exigiram teste — e
// a diferença entre "está certo" e "está verificado" é exatamente o que uma
// etapa de aceite mede.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { PriorityScheduler } from "../src/terrain/pipeline/scheduler.ts";

let n = 0;
const ok = (nome, fn) => fn().then(() => { n++; console.log(`  ok  ${nome}`); });

const espera = () => new Promise(r => setTimeout(r, 0));
/** Trabalho que só termina quando o teste mandar. */
function represado() {
  let soltar;
  const pronto = new Promise(r => { soltar = r; });
  return { corpo: () => pronto, soltar: () => soltar("valor") };
}

console.log("\numa aquisição por chave, mesmo vindo de vistas diferentes");

await ok("duas vistas pedindo o mesmo tile produzem UM trabalho", async () => {
  const s = new PriorityScheduler({ concurrency: 4 });
  let execucoes = 0;
  const trabalho = represado();
  const corpo = () => { execucoes++; return trabalho.corpo(); };
  const a = s.request("tile:7/40/45", "terrarium", 10, 1, new AbortController().signal, corpo, () => 10, "globo");
  const b = s.request("tile:7/40/45", "terrarium", 10, 1, new AbortController().signal, corpo, () => 10, "bloco");
  await espera();
  assert.equal(execucoes, 1, `o mesmo tile rodou ${execucoes} vezes para duas vistas`);
  assert.equal(s.snapshot().deduplicated, 1);
  trabalho.soltar();
  const [la, lb] = await Promise.all([a.result, b.result]);
  assert.equal(la.value, lb.value, "as duas vistas receberam valores diferentes do mesmo trabalho");
  la.release(); lb.release();
  s.dispose();
});

await ok("fechar uma vista não aborta o que a outra ainda espera", async () => {
  // O caso que derruba um aplicativo de verdade: o usuário fecha o painel do
  // bloco enquanto o globo espera o MESMO tile. Se o cancelamento fosse por
  // pedido em vez de por último consumidor, o globo receberia um aborto que
  // ninguém pediu.
  const s = new PriorityScheduler({ concurrency: 4 });
  const trabalho = represado();
  let abortado = false;
  const corpo = (sinal) => { sinal.addEventListener("abort", () => { abortado = true; }); return trabalho.corpo(); };
  const fechando = new AbortController();
  const bloco = s.request("tile:x", "terrarium", 10, 1, fechando.signal, corpo, () => 10, "bloco");
  const globo = s.request("tile:x", "terrarium", 10, 1, new AbortController().signal, corpo, () => 10, "globo");
  await espera();

  bloco.result.catch(() => {});   // a vista que fecha recebe aborto, e tudo bem
  fechando.abort();
  await espera();
  assert.equal(abortado, false, "fechar uma vista abortou o trabalho da outra");

  trabalho.soltar();
  const lease = await globo.result;
  assert.equal(lease.value, "valor", "a vista que ficou não recebeu o resultado");
  lease.release();
  s.dispose();
});

console.log("\ncota justa: uma vista não toma a fila inteira");

await ok("a vista faminta ganha slot mesmo contra prioridades altas", async () => {
  // A vista "perto" produz prioridade 1000 em tudo; a "longe", prioridade 1.
  // Sem cota, `pump` ordena por prioridade e a segunda nunca é a maior.
  const s = new PriorityScheduler({ concurrency: 4, perSource: 4, queueLimit: 200 });
  const presos = [], iniciados = [];
  const pedir = (chave, prioridade, vista) => {
    const t = represado(); presos.push(t);
    const bilhete = s.request(chave, "terrarium", 1, prioridade, new AbortController().signal,
      () => { iniciados.push(chave); return t.corpo(); }, () => 1, vista);
    bilhete.result.catch(() => {});
    return bilhete;
  };
  for (let i = 0; i < 40; i++) pedir(`perto:${i}`, 1000, "bloco");
  const longe = [];
  for (let i = 0; i < 4; i++) longe.push({ chave: `longe:${i}`, bilhete: pedir(`longe:${i}`, 1, "globo") });
  await espera();

  const st = s.snapshot();
  assert.equal(st.vistas, 2, `o escalonador viu ${st.vistas} vista(s)`);
  assert.equal(st.cotaPorVista, 2, `cota saiu ${st.cotaPorVista} com 2 vistas e concorrência 4`);
  console.log(`      ${st.active} ativos · cota ${st.cotaPorVista} por vista · ${st.adiadosPorCota} adiados pela cota`);
  assert.ok(st.adiadosPorCota > 0,
    "nenhum trabalho foi adiado pela cota — a vista faminta continuaria faminta");
  assert.ok(st.active <= 4, "a concorrência global foi ultrapassada");

  // A AFIRMAÇÃO QUE IMPORTA, e que a contagem sozinha não faz: a vista de
  // prioridade baixa ESTÁ rodando. Sem isto o teste aceitaria uma cota que
  // apenas adia trabalho sem nunca dar vez a quem estava faminto.
  const doLonge = iniciados.filter(k => k.startsWith("longe:"));
  assert.equal(doLonge.length, 2,
    `a vista de prioridade baixa começou ${doLonge.length} de 2 trabalhos previstos pela cota`);

  for (const t of presos) t.soltar();
  s.dispose();
});

await ok("com uma vista só, a cota é a concorrência inteira", async () => {
  // O comportamento anterior à E6.4 é o caso particular de uma vista, e tem que
  // continuar sendo: os testes de pipeline medem exatamente isso.
  const s = new PriorityScheduler({ concurrency: 4, queueLimit: 50 });
  const presos = [];
  for (let i = 0; i < 10; i++) {
    const t = represado(); presos.push(t);
    s.request(`k:${i}`, "terrarium", 1, 1, new AbortController().signal, () => t.corpo(), () => 1, "bloco")
      .result.catch(() => {});
  }
  await espera();
  const st = s.snapshot();
  assert.equal(st.cotaPorVista, 4, `cota saiu ${st.cotaPorVista} com uma vista`);
  assert.equal(st.adiadosPorCota, 0, "adiou por cota havendo uma vista só");
  assert.equal(st.active, 4, `deviam correr 4 em paralelo, correram ${st.active}`);
  for (const t of presos) t.soltar();
  s.dispose();
});

await ok("muitas vistas ainda garantem um slot a cada uma", async () => {
  // O piso de 1 é o que torna a cota uma garantia em vez de uma proporção: com
  // sete vistas e concorrência 4, `floor` daria zero e NENHUMA andaria.
  const s = new PriorityScheduler({ concurrency: 4, perSource: 8, queueLimit: 100 });
  const presos = [];
  for (let v = 0; v < 7; v++) {
    for (let i = 0; i < 3; i++) {
      const t = represado(); presos.push(t);
      s.request(`v${v}:k${i}`, "terrarium", 1, 10 - v, new AbortController().signal, () => t.corpo(), () => 1, `vista${v}`)
        .result.catch(() => {});
    }
  }
  await espera();
  const st = s.snapshot();
  assert.equal(st.cotaPorVista, 1, `cota saiu ${st.cotaPorVista}; o piso de 1 não valeu`);
  assert.ok(st.active > 0, "nenhuma vista andou — a cota zerou a fila");
  for (const t of presos) t.soltar();
  s.dispose();
});

console.log(`\n  ${n} verificacoes de cota entre vistas\n`);
