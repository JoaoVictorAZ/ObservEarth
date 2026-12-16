// test/terrain-estatistica.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-estatistica.mjs
//
// E5.6 — "a paleta não muda arbitrariamente a cada chegada de tile; percentis
// aproximados são identificados como tal".
//
// O critério tem duas metades e só uma delas é aritmética. A primeira é uma
// propriedade temporal: o número, depois de existir, NÃO MUDA — por mais tiles
// que cheguem depois. Testar isso exige exercitar a máquina de estado, e é o
// que os casos do fim fazem, contando transições.
//
// A segunda metade é o recorte à região, e é onde mora o erro silencioso: uma
// raiz cobre muito mais chão que o recorte pedido. Se a estatística sair da
// raiz inteira, os percentis descrevem um terreno que o usuário não está vendo
// — e a rampa estica sobre uma faixa que não existe na tela, sem erro nenhum e
// sem ninguém perceber.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { amostrarRecorte, AmostraDeRaizes, AMOSTRA_VAZIA, guardarAmostra, amostraEmCache, limparAmostras,
  recortesLembrados, RECORTES_LEMBRADOS } from "../src/terrain/core/estatistica.ts";
import { mascaraDoMar, LIMIAR_MAR_M } from "../src/terrain/core/mar.ts";
import { WORLD_METERS, tileEmMercator } from "../src/terrain/core/spatial.ts";
import { makePayload } from "../src/terrain/sources/implicit.ts";
import { calcularEstilo, HIPSO } from "../src/bloco/estilo.ts";
import { readFileSync } from "node:fs";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

/** A região exata de um tile, para recortes que coincidem com ele. */
function caixaDoTile(z, x, y) {
  const span = WORLD_METERS / 2 ** z;
  const w = (x / 2 ** z - 0.5) * WORLD_METERS, nt = (0.5 - y / 2 ** z) * WORLD_METERS;
  return { space: "EPSG:3857+height", min: [w, nt - span, -32768], max: [w + span, nt, 32768] };
}

/** Carga de lado `S` com altura dada por `f(col,row)`; `m(col,row)` marca NoData. */
function carga(z, x, y, S, f, m = null) {
  const hs = new Float32Array(S * S), v = new Uint8Array(S * S).fill(1);
  for (let r = 0; r < S; r++) for (let c = 0; c < S; c++) {
    hs[r * S + c] = f(c, r);
    if (m && m(c, r)) v[r * S + c] = 0;
  }
  return makePayload(`${z}/${x}/${y}`, S, hs, v);
}

console.log("\na amostra é do RECORTE, não do tile");

ok("pixel fora da região não entra na conta", () => {
  const z = 4, x = 8, y = 6, S = 16;
  // Metade oeste do tile com terreno absurdo; a região cobre só a metade leste.
  const p = carga(z, x, y, S, (c) => (c < S / 2 ? -9000 : 100 + c));
  const cheia = caixaDoTile(z, x, y);
  const meio = (cheia.min[0] + cheia.max[0]) / 2;
  const leste = { ...cheia, min: [meio, cheia.min[1], cheia.min[2]] };

  const tudo = amostrarRecorte([{ payload: p, coord: { z, x, y } }], cheia);
  const so = amostrarRecorte([{ payload: p, coord: { z, x, y } }], leste);

  assert.equal(tudo.minimo, -9000, "o caso de controle devia enxergar o absurdo");
  assert.ok(so.minimo > 0, `a fossa da metade oeste vazou para o recorte leste: ${so.minimo}`);
  assert.equal(so.amostras, tudo.amostras / 2, "o recorte devia cortar exatamente metade");
});

ok("célula sem dado não vira altitude zero", () => {
  const z = 4, x = 8, y = 6, S = 8;
  // Tudo a 700 m, metade marcada como ausente. Se a máscara fosse ignorada, o
  // mínimo viraria zero -- e num recorte de planalto isso inventaria um vale.
  const p = carga(z, x, y, S, () => 700, (c) => c < S / 2);
  const a = amostrarRecorte([{ payload: p, coord: { z, x, y } }], caixaDoTile(z, x, y));
  assert.equal(a.minimo, 700);
  assert.equal(a.maximo, 700);
  assert.equal(a.amostras, S * S / 2, "a máscara não foi respeitada");
});

ok("recorte inteiramente sem dado devolve a amostra vazia", () => {
  const z = 4, x = 8, y = 6, S = 8;
  const p = carga(z, x, y, S, () => 10, () => true);
  const a = amostrarRecorte([{ payload: p, coord: { z, x, y } }], caixaDoTile(z, x, y));
  assert.equal(a.minimo, null);
  assert.equal(a.p98, null);
  assert.equal(a.amostras, 0);
  assert.equal(a.aproximada, true, "mesmo vazia, continua declarada como aproximada");
});

console.log("\nos percentis são os do posto mais próximo");

ok("p2, mediana e p98 seguem a mesma regra do bloco por grade", () => {
  const z = 4, x = 8, y = 6, S = 10;   // 100 amostras: 0, 1, ... 99
  const p = carga(z, x, y, S, (c, r) => r * S + c);
  const a = amostrarRecorte([{ payload: p, coord: { z, x, y } }], caixaDoTile(z, x, y));
  assert.equal(a.amostras, 100);
  // posto = round(p * (n-1)); com n=100: 0,02*99 = 1,98 -> 2
  assert.equal(a.p2, 2, `p2 saiu ${a.p2}`);
  assert.equal(a.mediana, 50, `mediana saiu ${a.mediana}`);   // round(0,5*99)=50
  assert.equal(a.p98, 97, `p98 saiu ${a.p98}`);               // round(0,98*99)=97
  assert.equal(a.minimo, 0);
  assert.equal(a.maximo, 99);
});

ok("o extremo raro não desloca o percentil", () => {
  // O defeito que os percentis existem para evitar: um pico isolado que rouba
  // a faixa de cor do terreno inteiro.
  const z = 4, x = 8, y = 6, S = 10;
  const p = carga(z, x, y, S, (c, r) => (c === 0 && r === 0 ? 8000 : 100));
  const a = amostrarRecorte([{ payload: p, coord: { z, x, y } }], caixaDoTile(z, x, y));
  assert.equal(a.maximo, 8000, "o máximo tem que continuar sendo o pico");
  assert.equal(a.p98, 100, "o p98 foi arrastado pelo pico — a cor renderia sobre nada");
});

console.log("\na resolução declarada é de CHÃO, e não de projeção");

ok("o mesmo nível declara resolução menor longe do equador", () => {
  const S = 64, z = 6;
  const medir = (y) => {
    const x = 32;
    const p = carga(z, x, y, S, () => 100);
    return amostrarRecorte([{ payload: p, coord: { z, x, y } }], caixaDoTile(z, x, y)).resolucaoM;
  };
  const equador = medir(32);            // centro da grade: latitude ~0
  const norte = medir(8);               // bem mais ao norte
  assert.ok(norte < equador * 0.8,
    `Mercator não foi compensado: ${norte.toFixed(0)} m contra ${equador.toFixed(0)} m no equador`);
  // Ordem de grandeza: z=6 com tile de 64 px dá ~9,8 km por amostra no equador.
  assert.ok(equador > 5000 && equador < 15000, `resolução fora da ordem: ${equador}`);
});

console.log("\na paleta muda UMA vez: a política de atualização");

ok("a conta não fecha antes de todas as raízes se resolverem", () => {
  const raizes = [{ z: 4, x: 8, y: 6 }, { z: 4, x: 9, y: 6 }];
  const regiao = {
    space: "EPSG:3857+height",
    min: [caixaDoTile(4, 8, 6).min[0], caixaDoTile(4, 8, 6).min[1], -32768],
    max: [caixaDoTile(4, 9, 6).max[0], caixaDoTile(4, 9, 6).max[1], 32768],
  };
  const coletor = new AmostraDeRaizes(raizes, regiao);
  assert.equal(coletor.pronta, null);
  assert.equal(coletor.faltam, 2);
  coletor.registrar(raizes[0], carga(4, 8, 6, 8, () => 100));
  assert.equal(coletor.pronta, null, "fechou com uma raiz só — a paleta mudaria duas vezes");
  assert.equal(coletor.faltam, 1);
  coletor.registrar(raizes[1], carga(4, 9, 6, 8, () => 300));
  assert.ok(coletor.pronta, "não fechou com todas as raízes resolvidas");
  assert.equal(coletor.pronta.minimo, 100);
  assert.equal(coletor.pronta.maximo, 300);
});

ok("raiz que falhou ou não tem dado ainda fecha a conta", () => {
  // Sem isto, um recorte onde a fonte não cobre tudo esperaria para sempre e a
  // paleta ficaria na absoluta sem ninguém saber por quê.
  const raizes = [{ z: 4, x: 8, y: 6 }, { z: 4, x: 9, y: 6 }];
  const coletor = new AmostraDeRaizes(raizes, caixaDoTile(4, 8, 6));
  coletor.registrar(raizes[0], carga(4, 8, 6, 8, () => 42));
  coletor.registrar(raizes[1], null);
  assert.ok(coletor.pronta, "uma raiz ausente travou a estatística");
  assert.equal(coletor.pronta.maximo, 42);
});

ok("depois de pronta, tile nenhum muda o número — este é o critério", () => {
  const raizes = [{ z: 4, x: 8, y: 6 }];
  const coletor = new AmostraDeRaizes(raizes, caixaDoTile(4, 8, 6));
  let transicoes = 0, anterior = null;
  const observar = () => { if (coletor.pronta !== anterior) { transicoes++; anterior = coletor.pronta; } };

  observar();
  coletor.registrar(raizes[0], carga(4, 8, 6, 8, () => 500));
  observar();
  const congelada = { ...coletor.pronta };

  // Chegam tiles finos, inclusive um com relevo completamente diferente, e
  // inclusive a própria raiz de novo.
  for (let k = 0; k < 20; k++) {
    coletor.registrar({ z: 8, x: 128 + k, y: 96 }, carga(8, 128 + k, 96, 8, () => -4000));
    coletor.registrar(raizes[0], carga(4, 8, 6, 8, () => 9000));
    observar();
  }
  assert.equal(transicoes, 1, `a paleta mudaria ${transicoes} vezes; o critério é uma`);
  assert.deepEqual({ ...coletor.pronta }, congelada, "o número se mexeu depois de pronto");
});

ok("a regra de cópia do mundo é a mesma da malha", () => {
  // A estatística e `buildTileMesh` leem o mesmo tile; se discordarem sobre em
  // que cópia do mundo ele está, o recorte perto de 180° fica vazio de um lado
  // e cheio do outro, sem erro nenhum.
  const z = 4, x = 0, y = 6;
  const regiao = caixaDoTile(z, 2 ** z - 1, y);   // do outro lado do antimeridiano
  const t = tileEmMercator({ z, x, y }, regiao);
  assert.ok(Math.abs(t.west - regiao.max[0]) < 1,
    "o tile não foi trazido para a cópia vizinha do recorte");
});

console.log("\na paleta que sai da amostra");

ok("sem amostra, vale a rampa absoluta do atlas", () => {
  // Não é valor de espera arbitrário: é a convenção cartográfica, comparável
  // entre recortes. O que ela não faz é render num recorte estreito.
  const e = calcularEstilo({ minimo: null, maximo: null, p2: null, p98: null },
    { percentis: false, adaptativa: false, faixas: false, multiploCurvas: 1 });
  assert.equal(e.lo, -8000);
  assert.equal(e.hi, 6000);
  assert.deepEqual(e.rampa, HIPSO, "a rampa de espera tem que ser a do atlas");
});

ok("com amostra, a rampa estica para a faixa do recorte", () => {
  const z = 4, x = 8, y = 6, S = 10;
  // Recorte oceânico: de −4.695 a 165 m, o caso que motivou a rampa adaptada.
  const p = carga(z, x, y, S, (c, r) => -4695 + 4860 * (r * S + c) / (S * S - 1));
  const a = amostrarRecorte([{ payload: p, coord: { z, x, y } }], caixaDoTile(z, x, y));
  const e = calcularEstilo(a, { percentis: true, adaptativa: true, faixas: false, multiploCurvas: 1 });
  assert.ok(e.lo > -4695 && e.lo < -4000, `lo saiu ${e.lo}: devia ser o p2, não o mínimo`);
  assert.ok(e.hi < 165, `hi saiu ${e.hi}: devia ser o p98, não o máximo`);
  assert.notDeepEqual(e.rampa, HIPSO, "a rampa não esticou — dois azuis quase pretos cobririam tudo");
  // O zero continua no zero: esticar as duas metades juntas inventaria costa.
  const emTerra = e.rampa.filter(([v]) => v >= 0);
  assert.ok(emTerra.length > 0, "a metade emersa sumiu da rampa");
});

console.log("\no caminho por tiles usa a MESMA rampa do bloco");

ok("o fragmento por tiles lê a textura, e não cores cravadas", () => {
  // Havia uma segunda hipsometria escrita à mão no shader dos tiles: parecida
  // com a do bloco, diferente o bastante para o mesmo morro mudar de cor ao
  // trocar de modo.
  const cena = readFileSync(new URL("../src/terrain/adapters/tiledScene.ts", import.meta.url), "utf8");
  const frag = cena.match(/fragmentShader:`[\s\S]*?`\}\)/)?.[0] ?? "";
  assert.ok(/texture2D\(uRampa/.test(frag), "o fragmento não amostra a rampa");
  assert.ok(/uPasso/.test(frag), "sem equidistância, as curvas discordariam das do bloco");
  assert.ok(!/mix\(vec3\(\.18/.test(frag), "sobrou a hipsometria cravada no shader");
  assert.ok(/texelsDaRampa/.test(cena) && /calcularEstilo/.test(cena),
    "a cena precisa montar a rampa por `bloco/estilo.ts`, e não por conta própria");
});

console.log("\no mar é ligado à borda, e a bacia fechada não é mar");

const entrada = (z, x, y, S, f, m) => [{ payload: carga(z, x, y, S, f, m), coord: { z, x, y } }];

ok("oceano ligado à borda vira lâmina", () => {
  const z = 4, x = 8, y = 6, S = 32;
  const m = mascaraDoMar(entrada(z, x, y, S, () => -500), caixaDoTile(z, x, y));
  assert.ok(m.celulas > m.nx * m.ny * 0.9, `só ${m.celulas} de ${m.nx * m.ny} células viraram mar`);
});

ok("uma bacia no meio do recorte, cercada de terra, fica seca", () => {
  // O Mar Morto, o Vale da Morte, o Qattara. Estão abaixo do nível do mar e
  // não têm oceano dentro; enchê-los seria inventar geografia.
  const z = 4, x = 8, y = 6, S = 32;
  const m = mascaraDoMar(entrada(z, x, y, S, (c, r) => {
    const meio = Math.abs(c - S / 2) < S / 6 && Math.abs(r - S / 2) < S / 6;
    return meio ? -400 : 900;
  }), caixaDoTile(z, x, y));
  assert.equal(m.celulas, 0, "encheu uma depressão fechada de água");
});

ok("a mesma bacia, aberta na borda, vira mar", () => {
  const z = 4, x = 8, y = 6, S = 32;
  const m = mascaraDoMar(entrada(z, x, y, S, (c, r) => {
    const canal = Math.abs(r - S / 2) < S / 6 && c < S * 0.75;
    return canal ? -400 : 900;
  }), caixaDoTile(z, x, y));
  assert.ok(m.celulas > 0, "não reconheceu água ligada à borda");
});

ok("costa rasa oscilando em torno de zero não vira Veneza", () => {
  // A acurácia vertical do SRTM é de metros: −1 m é indistinguível de +1 m.
  const z = 4, x = 8, y = 6, S = 32;
  const oscila = (c, r) => ((c + r) % 2 ? -1 : -2);
  const comLimiar = mascaraDoMar(entrada(z, x, y, S, oscila), caixaDoTile(z, x, y));
  const semLimiar = mascaraDoMar(entrada(z, x, y, S, oscila), caixaDoTile(z, x, y), 0);
  assert.equal(comLimiar.celulas, 0, `${LIMIAR_MAR_M} m de limiar deviam deixar a restinga seca`);
  assert.ok(semLimiar.celulas > 0, "o caso de controle sem limiar devia alagar");
});

ok("buraco do DEM não vira oceano", () => {
  // Célula sem dado tem altitude zero no buffer; sem a máscara, todo buraco
  // viraria mar.
  const z = 4, x = 8, y = 6, S = 32;
  const m = mascaraDoMar(entrada(z, x, y, S, () => -800, () => true), caixaDoTile(z, x, y));
  assert.equal(m.celulas, 0, "desenhou água sobre ausência de dado");
});

ok("a máscara fecha junto com a amostra, e vem do mesmo passe", () => {
  const raizes = [{ z: 4, x: 8, y: 6 }];
  const coletor = new AmostraDeRaizes(raizes, caixaDoTile(4, 8, 6));
  assert.equal(coletor.mar, null, "a máscara existiu antes da amostra");
  coletor.registrar(raizes[0], carga(4, 8, 6, 32, () => -900));
  assert.ok(coletor.pronta && coletor.mar, "as duas leituras tinham que fechar juntas");
  assert.ok(coletor.mar.celulas > 0);
});

console.log("\no cache por recorte tem teto (E8.4)");

ok("visitar mais recortes que o teto não faz o cache crescer além dele", () => {
  // O defeito medido na E8.4: um Map sem limite, ~32 KiB por recorte visitado,
  // fora do orçamento de CPU. 50 recortes novos subiram o heap em 1,59 MiB.
  limparAmostras();
  const resumo = { amostra: { ...AMOSTRA_VAZIA, amostras: 10 }, mar: null };
  for (let i = 0; i < RECORTES_LEMBRADOS * 3; i++) guardarAmostra(`r${i}`, resumo);
  assert.equal(recortesLembrados(), RECORTES_LEMBRADOS);
  assert.equal(amostraEmCache("r0"), null, "o mais antigo não saiu");
  assert.ok(amostraEmCache(`r${RECORTES_LEMBRADOS * 3 - 1}`), "o mais recente saiu");
});

ok("reabrir um recorte o protege do despejo — LRU, e não FIFO", () => {
  limparAmostras();
  const resumo = { amostra: { ...AMOSTRA_VAZIA, amostras: 10 }, mar: null };
  for (let i = 0; i < RECORTES_LEMBRADOS; i++) guardarAmostra(`r${i}`, resumo);
  assert.ok(amostraEmCache("r0"), "r0 tinha que estar lá");    // reaberto: vira o mais recente
  guardarAmostra("novo", resumo);                              // força um despejo
  assert.ok(amostraEmCache("r0"), "o recorte reaberto foi despejado como se fosse o mais antigo");
  assert.equal(amostraEmCache("r1"), null, "o despejado devia ser o mais antigo NÃO reaberto");
  limparAmostras();
});

console.log(`\n  ${n} verificacoes de estatistica\n`);
