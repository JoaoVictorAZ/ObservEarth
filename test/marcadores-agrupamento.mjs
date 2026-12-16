// test/marcadores-agrupamento.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/marcadores-agrupamento.mjs
//
// OS MARCADORES PASSAM A SABER EM QUE ZOOM ESTÃO. (14/10/2026)
//
// Medido lendo o código: rótulos de lugar, focos de calor, tiles e vento
// recalculavam por zoom; os marcadores NÃO. `definir(lista)` recebia a lista
// inteira — 6.308 sismos no globo afastado, empilhados num borrão de onde não
// sai informação.
//
// Duas decisões diferentes, e por isso duas peças: AGRUPAR é sobre o dado
// (dez sismos vizinhos são "um lugar onde tremeu dez vezes"); DESENTULHAR é
// sobre a tela (dois fenômenos distintos no mesmo pixel não se somam, um tem
// que ceder).
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import {
  agrupar, desentulhar, marcadoresDaVista, nivelDaVista, tamanhoDoGrupo,
  prioridade, ehGrupo, RAIO_DE_AGRUPAMENTO, SEM_AGRUPAMENTO, FOLGA_POR_TIPO,
} from "../src/marcadores/agrupamento.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

/** Um marcador mínimo, com o tipo e a posição que o caso exige. */
const marca = (tipo, lat, lng, tamanhoPx = 20) => ({
  tipo, lat, lng, cor: [1, 0, 0], tamanhoPx, fase: 0, fracao: 0.5, rotulo: "x",
});
/** `n` marcadores do mesmo tipo espalhados num quadrado de `lado` graus. */
const nuvem = (tipo, n, lat, lng, lado) => Array.from({ length: n }, (_, i) => {
  const a = (i * 2.399963) % (Math.PI * 2), r = Math.sqrt(i / n) * lado;
  return marca(tipo, lat + Math.sin(a) * r, lng + Math.cos(a) * r, 18 + (i % 7));
});

console.log("\no nível da vista");

ok("o mundo inteiro é nível 0; uma cidade é nível alto", () => {
  assert.equal(nivelDaVista(360), 0);
  assert.ok(Math.abs(nivelDaVista(180) - 1) < 1e-9);
  assert.ok(Math.abs(nivelDaVista(0.35) - 10) < 0.1, `0,35° deu ${nivelDaVista(0.35)}`);
  // Entrada degenerada não derruba o desenho.
  assert.ok(Number.isFinite(nivelDaVista(0)) && Number.isFinite(nivelDaVista(-1)));
});

console.log("\nagrupar");

ok("NO GLOBO AFASTADO 500 focos viram um punhado de grupos", () => {
  const todos = nuvem("fogo", 500, -20, -45, 12);
  const saida = agrupar(todos, 360);
  assert.ok(saida.length < 60, `${saida.length} marcadores ainda na tela`);
  assert.ok(saida.some(ehGrupo), "nada foi agrupado");
  // E nenhum evento se perde: a soma das contagens fecha com a entrada.
  const soma = saida.reduce((t, m) => t + (ehGrupo(m) ? m.quantos : 1), 0);
  assert.equal(soma, todos.length, `a conta não fecha: ${soma} de ${todos.length}`);
});

ok("NO ZOOM FECHADO os mesmos eventos aparecem um a um", () => {
  const todos = nuvem("fogo", 500, -20, -45, 12);
  const perto = agrupar(todos, 0.2);
  assert.equal(perto.filter(ehGrupo).length, 0, "ainda agrupa num zoom de 0,2°");
  assert.equal(perto.length, todos.length);
});

// O SISMO SAIU DO AGRUPAMENTO. (14/10/2026)
//
// Pedido direto: "o pacote de sismos não é legal, eu gostava da visão de cada
// um". A bolha com "12 sismos" troca doze eventos -- cada um com magnitude,
// profundidade e lugar -- por um número. Para foco de calor essa troca é boa
// (dezenas de milhares de pontos equivalentes, e "quantos" é a leitura); para
// sismo não é, porque o que se quer ver é QUAL.
ok("SISMO NUNCA VIRA GRUPO, em nenhum zoom", () => {
  const todos = nuvem("sismo", 500, -20, -45, 12);
  for (const graus of [360, 90, 12, 1, 0.2]) {
    const saida = agrupar(todos, graus);
    assert.equal(saida.filter(ehGrupo).length, 0, `agrupou em ${graus}°`);
    assert.equal(saida.length, todos.length, `perdeu evento em ${graus}°`);
  }
  // E a lista inteira continua sendo a lista inteira: nenhum sismo se perde
  // no caminho do agrupamento, só no do desentulho (que é sobre a tela).
  assert.ok(SEM_AGRUPAMENTO.includes("sismo"));
});

ok("sem agrupamento, quem limita a tela e o desentulho -- e sobram os FORTES", () => {
  // A substituição de política: o borrão não é evitado somando eventos num
  // número, é evitado deixando o maior ocupar o pixel disputado.
  const todos = nuvem("sismo", 500, -20, -45, 12);
  const naTela = marcadoresDaVista(todos, { lat: -20, lng: -45 }, 360, 1424);
  assert.ok(naTela.length < 40, `${naTela.length} sismos na tela do globo afastado`);
  assert.equal(naTela.filter(ehGrupo).length, 0, "voltou a agrupar");
  // Os que ficaram são os maiores: a mediana do que sobrou tem que estar
  // acima da mediana da entrada.
  const mediana = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)];
  assert.ok(mediana(naTela.map((m) => m.tamanhoPx)) >= mediana(todos.map((m) => m.tamanhoPx)),
    "o desentulho não priorizou a magnitude");
  // E aproximar revela mais: é isso que "visão de cada um" significa.
  const perto = marcadoresDaVista(todos, { lat: -20, lng: -45 }, 6, 1424);
  assert.ok(perto.length > naTela.length * 2,
    `aproximar deu ${perto.length} contra ${naTela.length}`);
});

ok("TIPOS DIFERENTES NÃO SE MISTURAM: ar com fogo não vira grupo", () => {
  // Um grupo que soma uma estação de ar e um foco de calor não quer dizer nada.
  const juntos = [...nuvem("ar", 40, 0, 0, 1), ...nuvem("fogo", 40, 0, 0, 1)];
  for (const g of agrupar(juntos, 360).filter(ehGrupo)) {
    assert.ok(g.dominante === "ar" || g.dominante === "fogo");
  }
  const soma = {};
  for (const m of agrupar(juntos, 360)) {
    const t = ehGrupo(m) ? m.dominante : m.tipo;
    soma[t] = (soma[t] ?? 0) + (ehGrupo(m) ? m.quantos : 1);
  }
  assert.deepEqual(soma, { ar: 40, fogo: 40 }, "um tipo vazou para o outro");
});

ok("a caixa de colisao do sismo e a do nucleo mais o anel, nao a do sprite", () => {
  // O sprite do sismo é quase todo onda de choque translúcida: duas ondas que
  // se cruzam continuam legíveis como dois eventos, dois núcleos no mesmo
  // pixel não. 0,64 sai da geometria do glifo (ver glifoSismo).
  assert.equal(FOLGA_POR_TIPO.sismo, 0.64);
  // Dois sismos encostados a uma distância que o padrão recusaria e a folga
  // do sismo aceita.
  // Duas caixas de lado `tamanhoPx * folga` colidem quando a distancia entre
  // os centros e menor que o lado. Para 30 px: 21,6 px com a folga padrao e
  // 19,2 px com a do sismo -- a distancia de teste fica no meio.
  const px = 1000, graus = 1;             // 1000 px por grau
  const d = ((0.72 + 0.64) / 2) * 30 / px;
  const a = marca("sismo", 0, 0, 30), b = marca("sismo", 0, d, 30);
  const comSismo = desentulhar([a, b], { lat: 0, lng: 0 }, graus, px);
  const comPadrao = desentulhar([a, b], { lat: 0, lng: 0 }, graus, px, 0.72, {});
  assert.equal(comSismo.length, 2, "a folga do sismo deveria aceitar o encosto");
  assert.equal(comPadrao.length, 1, "a folga padrao deveria recusar");
});

ok("poucos eventos passam direto: montar a árvore custaria mais", () => {
  const poucos = nuvem("ciclone", 5, 10, 10, 0.5);
  assert.equal(agrupar(poucos, 360).length, 5);
  assert.equal(agrupar(poucos, 360).filter(ehGrupo).length, 0);
});

ok("A ÁREA DO GRUPO É PROPORCIONAL À CONTAGEM, não o raio", () => {
  // Raio linear na contagem faria um grupo de 100 parecer 100 vezes maior que
  // um de 1; é a ÁREA que o olho lê como quantidade.
  const r = (q) => tamanhoDoGrupo(q) / 2;
  const area = (q) => Math.PI * r(q) ** 2;
  // Fora da saturação, dobrar a contagem deve aproximar de dobrar a área.
  const razao = (area(16) - area(0)) / (area(8) - area(0));
  assert.ok(razao > 1.6 && razao < 2.6, `razão de área ${razao.toFixed(2)}`);
  assert.ok(tamanhoDoGrupo(1) >= 22 && tamanhoDoGrupo(1e6) <= 58, "saiu da faixa");
});

ok("a cor do grupo é a do evento MAIS FORTE, e não a média", () => {
  // Média de cor dá cinza e esconde o extremo, que é o que se quer ver de longe.
  const lista = nuvem("fogo", 40, 0, 0, 0.3);
  lista[7] = { ...lista[7], tamanhoPx: 64, cor: [0, 1, 0] };
  const g = agrupar(lista, 360).find(ehGrupo);
  assert.ok(g, "não agrupou");
  assert.deepEqual(g.cor, [0, 1, 0], "a cor do extremo se perdeu");
});

console.log("\ndesentulhar");

ok("DOIS NO MESMO PIXEL: um fica, e é o mais forte", () => {
  const a = marca("sismo", 0, 0, 30), b = marca("fogo", 0.001, 0.001, 18);
  const saida = desentulhar([a, b], { lat: 0, lng: 0 }, 1, 1000);
  assert.equal(saida.length, 1);
  assert.equal(saida[0].tamanhoPx, 30, "ficou o mais fraco");
});

ok("longe um do outro, os dois ficam", () => {
  const a = marca("sismo", 0, 0, 30), b = marca("fogo", 0, 0.4, 18);
  assert.equal(desentulhar([a, b], { lat: 0, lng: 0 }, 1, 1000).length, 2);
});

ok("GRUPO GANHA DE SOLTO: ele já representa vários", () => {
  const solto = marca("sismo", 0, 0, 58);
  const grupo = { ...marca("grupo", 0.0005, 0.0005, 24), quantos: 12, dominante: "sismo" };
  assert.ok(prioridade(grupo) > prioridade(solto), "o solto ganharia do grupo");
  const saida = desentulhar([solto, grupo], { lat: 0, lng: 0 }, 1, 1000);
  assert.equal(saida.length, 1);
  assert.ok(ehGrupo(saida[0]));
});

ok("O ANTIMERIDIANO É ATRAVESSADO, e não contornado pelo outro lado", () => {
  const a = marca("sismo", 0, 179.9, 20), b = marca("sismo", 0, -179.9, 20);
  // Eles estão a 0,2° um do outro. SEM a volta do mundo, a conta daria 359,8°
  // -- distantes demais para colidir em qualquer zoom, e o par apareceria
  // sempre duplicado em cima da emenda.
  // Numa vista de 90° em 1000 px, 0,2° são 2,2 px: tem que colidir.
  assert.equal(desentulhar([a, b], { lat: 0, lng: 180 }, 90, 1000).length, 1,
    "a emenda voltou a ser contornada pelo caminho longo");
  // Numa vista de 1° eles estão a 200 px: são dois lugares, e ficam os dois.
  assert.equal(desentulhar([a, b], { lat: 0, lng: 180 }, 1, 1000).length, 2);
});

console.log("\no caminho inteiro");

ok("AGRUPA ANTES DE DESENTULHAR: a contagem não pode se perder", () => {
  // Desentulhar primeiro jogaria fora eventos que o agrupamento teria somado
  // num grupo legível -- e a contagem é a informação que sobrevive ao zoom.
  // Com foco de calor, que continua agrupando: o sismo saiu do agrupamento
  // por pedido (ver SEM_AGRUPAMENTO) e nao serve mais de exemplo aqui.
  const todos = nuvem("fogo", 400, -15, -50, 8);
  const vista = marcadoresDaVista(todos, { lat: -15, lng: -50 }, 360, 1440);
  assert.ok(vista.length < 40, `${vista.length} na tela no globo afastado`);
  assert.ok(vista.some(ehGrupo), "nada agrupado: o desentulho comeu tudo");
  // Nenhum marcador sobreposto sobrou.
  for (let i = 0; i < vista.length; i++) for (let j = i + 1; j < vista.length; j++) {
    const d = Math.hypot(vista[i].lat - vista[j].lat, vista[i].lng - vista[j].lng);
    assert.ok(d > 0, "dois marcadores exatamente no mesmo ponto");
  }
});

ok("lista vazia e lista de um não quebram", () => {
  assert.deepEqual(marcadoresDaVista([], { lat: 0, lng: 0 }, 360, 1440), []);
  assert.equal(marcadoresDaVista([marca("sismo", 1, 1)], { lat: 0, lng: 0 }, 360, 1440).length, 1);
});

ok("o raio de agrupamento é da ordem do marcador, e não do dobro", () => {
  assert.ok(RAIO_DE_AGRUPAMENTO >= 36 && RAIO_DE_AGRUPAMENTO <= 56,
    `raio ${RAIO_DE_AGRUPAMENTO}: fora da faixa em que o olho ainda separa dois pontos`);
});

console.log(`\n  ${n} verificações de agrupamento e desentulho\n`);
