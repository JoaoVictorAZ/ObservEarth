// test/areas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/areas.mjs
//
// O PORTÃO DO POLÍGONO. (14/10/2026)
//
// Esta camada tem quatro decisões que erram em SILÊNCIO — nenhuma delas quebra
// nada, todas fazem o desenho simplesmente não aparecer, ou aparecer errado de
// um jeito que parece "ainda carregando":
//
//   1. A ORIENTAÇÃO dos triângulos. Anel no sentido trocado dá normal apontando
//      para dentro do planeta, e o descarte de face traseira apaga a área
//      inteira. A tela fica igual a antes e não há erro em lugar nenhum.
//
//   2. O BYTE DE ARESTA. Se ele vier errado, o contorno ganha as linhas da
//      grade de recorte atravessando o parque — e isso parece uma divisão
//      administrativa de verdade. Erro que MENTE é pior que erro que quebra.
//
//   3. O ORÇAMENTO DE TINTA. Sem ele o tile de São Paulo tem 409 kB; com ele
//      errado, uma unidade de conservação pode perder a vaga para uma mancha
//      de bairro maior.
//
//   4. A IDA E A VOLTA DO BINÁRIO entre os dois lados. O servidor escreve em
//      `server/areas.js` e o navegador lê em `src/areasBin.ts`, e são dois
//      arquivos: um deslocamento errado num deles dá coordenada de lixo, que na
//      tela é um leque de cor saindo do nada.
//
// Por isso cada uma tem verificação aqui, e a nº 4 compara os DOIS leitores
// contra o mesmo buffer.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import {
  AREA, classeDaArea, normalizar, areaAssinada, agruparAneis, recortarAnel,
  triangular, celulasDaGrade, CELULA_GRAUS, areaKm2, caixaDoTile,
  empacotarAreas, desempacotarAreas, orcarFeicoes, PESO_NO_ORCAMENTO,
  TETO_VERTICES, NIVEL_MIN_AREAS, tilesMercatorDaCaixa,
  NIVEL_MIN_PREDIOS, TETO_VERTICES_PREDIOS, TETO_FEICOES_PREDIOS,
} from "../server/areas.js";
import { lerAreas, areaNoPonto, contarContorno, TINTA, NOME_DA_CLASSE, GRUPOS_DE_AREA } from "../src/areasBin.ts";
import { CASCA } from "../src/globo/cascas.ts";
import { ORDEM } from "../src/ordemDesenho.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };
const okAsync = async (nome, fn) => { await fn(); n++; console.log(`  ok  ${nome}`); };

// -----------------------------------------------------------------------------
console.log("\n1. as classes saem da medição, não do nome da chave");
// -----------------------------------------------------------------------------

ok("terra indígena NÃO é reserva natural, e vem pelo nome", () => {
  // Medido em 14/10/2026: os `park|nature_reserve` da Amazônia são Terras
  // Indígenas. Classificá-las como reserva apagaria a diferença que mais
  // importa neste mapa — são figuras jurídicas distintas.
  for (const nome of [
    "Terra Indígena Waimiri-Atroari", "Terra Indígena Nhamundá/Mapuera",
    "Reserva Indígena Cachoeirinha", "Território Indígena Chiquitano",
  ]) {
    assert.equal(classeDaArea("park", { class: "nature_reserve", name: nome }), AREA.TERRA_INDIGENA, nome);
  }
  // E uma reserva que NÃO é indígena continua sendo proteção integral.
  assert.equal(
    classeDaArea("park", { class: "nature_reserve", name: "Reserva Florestal Adolpho Ducke" }),
    AREA.PROTECAO_INTEGRAL,
  );
});

ok("o título de proteção brasileiro entra com acento e em qualquer caixa", () => {
  // Medido: a mesma figura chega como "estação ecológica" e "Estação Ecológica".
  const integral = ["estação ecológica", "Estação Ecológica", "reserva biológica",
    "reserva biológica estadual", "Reserva Estadual", "parque estadual", "wildlife_refuge"];
  for (const c of integral) {
    assert.equal(classeDaArea("park", { class: c, name: "x" }), AREA.PROTECAO_INTEGRAL, c);
  }
  const sustentavel = ["área de proteção ambiental", "floresta nacional", "conservation",
    "sustainable", "protected_area", "Wetlands of International Importance (Ramsar)"];
  for (const c of sustentavel) {
    assert.equal(classeDaArea("park", { class: c, name: "x" }), AREA.USO_SUSTENTAVEL, c);
  }
});

ok("a divisão é a do SNUC: integral acima de sustentável, e as duas separadas", () => {
  // Lei 9.985/2000. Não é gosto de cor: são dois regimes de uso diferentes, e
  // um mapa que os pinta igual afirma que são a mesma coisa.
  assert.notEqual(AREA.PROTECAO_INTEGRAL, AREA.USO_SUSTENTAVEL);
  assert.ok(PESO_NO_ORCAMENTO[AREA.PROTECAO_INTEGRAL] >= PESO_NO_ORCAMENTO[AREA.USO_SUSTENTAVEL]);
  // E a tinta tem que diferenciar: saturação do preenchimento acompanha o grau.
  assert.ok(TINTA[AREA.PROTECAO_INTEGRAL].preenche[3] > TINTA[AREA.USO_SUSTENTAVEL].preenche[3]);
});

ok("mancha urbana no Brasil é `suburb`, e não `residential`", () => {
  // Medido: 341 polígonos de `suburb` contra 15 de `residential`. Escolher o
  // nome óbvio teria pintado quase nada.
  for (const c of ["suburb", "neighbourhood", "quarter", "residential"]) {
    assert.equal(classeDaArea("landuse", { class: c }), AREA.MANCHA_URBANA, c);
  }
});

ok("o oceano inteiro NÃO entra — ele apagaria o Sentinel-2", () => {
  assert.equal(classeDaArea("water", { class: "ocean" }), null);
  assert.equal(classeDaArea("water", { class: "swimming_pool" }), null);
  assert.equal(classeDaArea("water", { class: "lake" }), AREA.AGUA);
  assert.equal(classeDaArea("water", { class: "river" }), AREA.RIO);
});

ok("verde urbano não é campo natural", () => {
  assert.equal(classeDaArea("landcover", { class: "grass", subclass: "park" }), AREA.PARQUE_URBANO);
  assert.equal(classeDaArea("landcover", { class: "grass", subclass: "golf_course" }), AREA.PARQUE_URBANO);
  assert.equal(classeDaArea("landcover", { class: "grass", subclass: "scrub" }), AREA.CAMPO);
  assert.equal(classeDaArea("landcover", { class: "wood", subclass: "forest" }), AREA.FLORESTA);
});

ok("o que a medição não decidiu fica de fora, em vez de ser adivinhado", () => {
  // `park|political`: os nomes medidos ("Cachoeirinha", "Truká") parecem terra
  // indígena, mas a classe não afirma isso.
  assert.equal(classeDaArea("park", { class: "political", name: "Truká" }), null);
  assert.equal(classeDaArea("landuse", { class: "farmyard" }), null);
  assert.equal(classeDaArea("inventada", { class: "wood" }), null);
});

ok("normalizar tira acento e caixa, e nada mais", () => {
  assert.equal(normalizar("Estação Ecológica"), "estacao ecologica");
  assert.equal(normalizar("  ÁREA  "), "area");
  assert.equal(normalizar(null), "");
});

ok("toda classe tem tinta e nome — nenhuma cai no cinza de reserva", () => {
  for (const [chave, codigo] of Object.entries(AREA)) {
    assert.ok(TINTA[codigo], `sem tinta: ${chave}`);
    assert.ok(NOME_DA_CLASSE[codigo], `sem nome: ${chave}`);
    assert.ok(PESO_NO_ORCAMENTO[codigo], `sem peso: ${chave}`);
  }
  // E a legenda mostra todas: classe que existe e não aparece na legenda é cor
  // sem explicação na tela.
  const naLegenda = new Set(GRUPOS_DE_AREA.flatMap((g) => g.classes));
  for (const [chave, codigo] of Object.entries(AREA)) {
    assert.ok(naLegenda.has(codigo), `fora da legenda: ${chave}`);
  }
});

ok("os códigos não colidem com costa/país/estado nem com as vias", () => {
  // Os três formatos convivem no mesmo cliente; código repetido pintaria
  // rodovia de parque.
  for (const codigo of Object.values(AREA)) assert.ok(codigo >= 20, `${codigo} < 20`);
});

// -----------------------------------------------------------------------------
console.log("\n2. anel, sinal e furo");
// -----------------------------------------------------------------------------

const QUADRADO_CCW = [[0, 0], [10, 0], [10, 10], [0, 10]];
const QUADRADO_CW = [...QUADRADO_CCW].reverse();

ok("área assinada é positiva no sentido anti-horário", () => {
  assert.equal(areaAssinada(QUADRADO_CCW), 100);
  assert.equal(areaAssinada(QUADRADO_CW), -100);
});

ok("o sinal do externo é LIDO do primeiro anel, não assumido", () => {
  // A especificação do MVT manda o externo ser horário em coordenadas de tela,
  // e essa convenção já chegou invertida de geradores diferentes. As duas
  // formas têm que produzir o mesmo agrupamento.
  const furoCW = [[2, 2], [2, 8], [8, 8], [8, 2]];
  const furoCCW = [...furoCW].reverse();

  const a = agruparAneis([QUADRADO_CCW, furoCW]);
  assert.equal(a.length, 1);
  assert.equal(a[0].length, 2, "externo + furo");

  const b = agruparAneis([QUADRADO_CW, furoCCW]);
  assert.equal(b.length, 1);
  assert.equal(b[0].length, 2, "a convenção invertida dá o mesmo resultado");
});

ok("dois externos viram dois polígonos", () => {
  const outro = [[20, 0], [30, 0], [30, 10], [20, 10]];
  const g = agruparAneis([QUADRADO_CCW, outro]);
  assert.equal(g.length, 2);
});

ok("anel degenerado é descartado sem derrubar o resto", () => {
  assert.deepEqual(agruparAneis([[[0, 0], [1, 1]]]), []);
  assert.deepEqual(agruparAneis([]), []);
  // Área zero (anel colapsado numa linha) não é externo nem furo.
  const g = agruparAneis([QUADRADO_CCW, [[1, 1], [2, 1], [1, 1], [2, 1]]]);
  assert.equal(g.length, 1);
  assert.equal(g[0].length, 1);
});

// -----------------------------------------------------------------------------
console.log("\n3. o recorte, e o BYTE que diz qual aresta é real");
// -----------------------------------------------------------------------------

const comF = (anel) => anel.map((p) => [p[0], p[1], 1]);

ok("anel que engole a caixa sai com TODAS as arestas marcadas como corte", () => {
  // Nenhuma aresta do dado passa por dentro da célula: tudo que sobra é o
  // contorno da própria célula. Desenhar isso traçaria a grade na tela.
  const c = recortarAnel(comF(QUADRADO_CCW), [2, 2, 8, 8]);
  assert.equal(c.length, 4);
  assert.deepEqual(c.map((p) => p[2]), [0, 0, 0, 0]);
});

ok("aresta que atravessa a borda mantém o pedaço real e corta o resto", () => {
  // O triângulo entra pela esquerda e sai pela direita: as duas arestas
  // inclinadas são reais em parte, e a volta pela borda da caixa não é.
  const anel = comF([[-5, 5], [15, 0], [15, 10]]);
  const c = recortarAnel(anel, [0, 0, 10, 10]);
  assert.ok(c.length >= 4);
  const reais = c.filter((p) => p[2] === 1).length;
  assert.ok(reais >= 1 && reais < c.length,
    `esperava arestas reais E de corte na mesma saída, veio ${reais}/${c.length}`);
  // Nada sai da caixa.
  for (const [x, y] of c) {
    assert.ok(x >= -1e-9 && x <= 10 + 1e-9 && y >= -1e-9 && y <= 10 + 1e-9, `${x},${y}`);
  }
});

ok("anel inteiramente dentro sai intacto e todo real", () => {
  const dentro = comF([[3, 3], [7, 3], [7, 7], [3, 7]]);
  const c = recortarAnel(dentro, [0, 0, 10, 10]);
  assert.equal(c.length, 4);
  assert.deepEqual(c.map((p) => p[2]), [1, 1, 1, 1]);
  assert.equal(Math.abs(areaAssinada(c)), 16);
});

ok("anel inteiramente fora sai vazio", () => {
  assert.deepEqual(recortarAnel(comF([[20, 20], [30, 20], [30, 30]]), [0, 0, 10, 10]), []);
});

ok("o ponto de fechamento repetido não vira aresta de comprimento zero", () => {
  // Anel do MVT chega com o último ponto igual ao primeiro.
  const fechado = comF([...QUADRADO_CCW, [0, 0]]);
  const c = recortarAnel(fechado, [-1, -1, 11, 11]);
  assert.equal(c.length, 4, "o repetido foi removido");
});

ok("o recorte preserva a área quando a caixa contém o anel", () => {
  const c = recortarAnel(comF(QUADRADO_CCW), [-100, -100, 100, 100]);
  assert.equal(Math.abs(areaAssinada(c)), 100);
});

// -----------------------------------------------------------------------------
console.log("\n4. a triangulação, e a NORMAL APONTANDO PARA FORA");
// -----------------------------------------------------------------------------

/** A mesma conta de `paraCena` em src/areasGlobo.ts e src/fronteiras.ts. */
function paraCena(lng, lat, r = 1) {
  const la = (lat * Math.PI) / 180, lo = (lng * Math.PI) / 180;
  const c = Math.cos(la);
  return [r * c * Math.sin(lo), r * Math.sin(la), r * c * Math.cos(lo)];
}

function normalAponta(aneis, indices) {
  const pontos = aneis.flat();
  let piorDot = Infinity;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]].map((i) => paraCena(pontos[i][0], pontos[i][1]));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const mid = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    const dot = nrm[0] * mid[0] + nrm[1] * mid[1] + nrm[2] * mid[2];
    const mod = Math.hypot(...nrm) * Math.hypot(...mid);
    if (mod > 0) piorDot = Math.min(piorDot, dot / mod);
  }
  return piorDot;
}

ok("a normal aponta para FORA do planeta, qualquer que seja o sentido do dado", () => {
  // ESTA É A VERIFICAÇÃO QUE IMPEDE A CAMADA DE NÃO APARECER.
  //
  // O cliente desenha com descarte de face traseira (é o que esconde o outro
  // lado do planeta sem teste de profundidade). Anel no sentido trocado dá
  // normal para dentro, a placa apaga TUDO, e não há erro em lugar nenhum: a
  // tela fica exatamente igual a antes.
  for (const [nome, anel] of [["anti-horário", QUADRADO_CCW], ["horário", QUADRADO_CW]]) {
    // Num lugar de latitude e longitude não triviais, para o teste não passar
    // por acidente de simetria no equador e em Greenwich.
    const deslocado = anel.map(([x, y]) => [x * 0.1 - 46, y * 0.1 - 23, 1]);
    const m = triangular([deslocado]);
    assert.ok(m, nome);
    // Os indices se referem aos aneis NORMALIZADOS que a propria funcao
    // devolve -- usar o anel de entrada aqui foi o que revelou o defeito.
    const dot = normalAponta(m.aneis, m.indices);
    assert.ok(dot > 0.9, `${nome}: normal para dentro (dot = ${dot.toFixed(3)})`);
  }
});

ok("o furo não é preenchido", () => {
  const ext = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const furo = [[3, 3], [3, 7], [7, 7], [7, 3]];
  const m = triangular([ext, furo]);
  assert.ok(m);
  // A soma das áreas dos triângulos tem que ser a do externo MENOS o furo.
  const pontos = m.aneis.flat();
  const idx = m.indices;
  let soma = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [pontos[idx[t]], pontos[idx[t + 1]], pontos[idx[t + 2]]];
    soma += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  assert.ok(Math.abs(soma - (100 - 16)) < 1e-6, `área triangulada ${soma}, esperada 84`);
});

ok("polígono degenerado é RECUSADO, não publicado torto", () => {
  assert.equal(triangular([[[0, 0], [1, 1]]]), null);
  assert.equal(triangular([]), null);
});

// -----------------------------------------------------------------------------
console.log("\n5. a grade de recorte e o afundamento da corda");
// -----------------------------------------------------------------------------

ok("a célula da grade cabe em 0,35° a partir do nível mínimo", () => {
  for (let z = NIVEL_MIN_AREAS; z <= 13; z++) {
    const celula = 180 / 2 ** z / celulasDaGrade(z);
    assert.ok(celula <= CELULA_GRAUS + 1e-9, `z${z}: célula de ${celula.toFixed(3)}°`);
  }
});

ok("o nível mínimo é DERIVADO: um nível abaixo, a célula não cabe mais", () => {
  // Não é escolha: é onde o teto de células da grade para de dar conta. Se
  // alguém baixar NIVEL_MIN_AREAS sem mexer no teto, isto falha.
  const celulaEm = (z) => 180 / 2 ** z / celulasDaGrade(z);
  assert.ok(celulaEm(NIVEL_MIN_AREAS) <= CELULA_GRAUS);
  assert.ok(celulaEm(NIVEL_MIN_AREAS - 1) > CELULA_GRAUS,
    `no nível ${NIVEL_MIN_AREAS - 1} a célula já caberia (${celulaEm(NIVEL_MIN_AREAS - 1).toFixed(3)}°) — o mínimo está alto demais`);
});

ok("o desvio do triângulo plano fica abaixo de 100 m em todo nível servido", () => {
  // R·θ²/2, com θ = meia-diagonal da célula. É o DESLOCAMENTO da borda da área
  // em relação à imagem embaixo quando se olha de viés — e tem que ficar
  // abaixo do pixel da imagem no nível em que a área aparece.
  const R_KM = 6371;
  for (let z = NIVEL_MIN_AREAS; z <= 13; z++) {
    const celula = 180 / 2 ** z / celulasDaGrade(z);
    const theta = ((celula * Math.SQRT2 / 2) * Math.PI) / 180;
    const desvio = R_KM * 1000 * (theta ** 2) / 2;
    assert.ok(desvio < 100, `z${z}: ${desvio.toFixed(0)} m`);
  }
});

ok("a casca de área sobra para a corda do contorno — e esta é a conta que importa", () => {
  // O CONTORNO é linha, liga o teste de profundidade, e tem que ficar acima da
  // esfera opaca do globo. A corda de um segmento de θ radianos afunda θ²/8 do
  // raio. O segmento mais longo que a simplificação deixa passar é do tamanho
  // de uma célula.
  const theta = ((CELULA_GRAUS) * Math.PI) / 180;
  const afunda = theta ** 2 / 8;
  const altura = CASCA.areas - 1;
  assert.ok(afunda < altura / 10,
    `a corda afunda ${afunda.toExponential(1)} e a casca só tem ${altura.toExponential(1)}`);
  // E a casca fica acima da imagem mais fina da pirâmide.
  assert.ok(CASCA.areas > 1.000089);
});

ok("a área fica abaixo das linhas na ordem de desenho", () => {
  // Preenchimento translúcido por cima tingiria a costa e a rodovia da cor do
  // parque que elas atravessam.
  assert.ok(ORDEM.AREAS < ORDEM.FRONTEIRAS);
  // E acima de todo tile de imagem.
  assert.ok(ORDEM.AREAS > ORDEM.TILE_BASE + 7 * ORDEM.TILE_PASSO);
  // Os treze níveis cabem entre as duas.
  assert.ok(ORDEM.AREAS + 13 * ORDEM.AREAS_PASSO + 0.03 < ORDEM.FRONTEIRAS);
});

ok("a casca de área fica entre a imagem e o que se move", () => {
  assert.ok(CASCA.areas > CASCA.imagem);
  assert.ok(CASCA.areas < CASCA.vento);
  assert.ok(CASCA.areas < CASCA.fronteiras);
});

ok("a caixa do tile e os tiles Mercator que a cobrem", () => {
  assert.equal(caixaDoTile(14, 0, 0), null, "acima do nível máximo");
  assert.equal(caixaDoTile(6, 999, 0), null, "linha fora da grade");
  const c = caixaDoTile(6, 33, 42);
  assert.deepEqual(c.map((v) => +v.toFixed(4)), [-5.625, -61.875, -2.8125, -59.0625]);
  const ts = tilesMercatorDaCaixa(c, 7);
  assert.ok(ts.length >= 1);
  for (const t of ts) assert.equal(t.z, 7);
});

ok("a área em km² encolhe com o cosseno da latitude", () => {
  const umGrau = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const noEquador = areaKm2(umGrau);
  const em60 = areaKm2(umGrau.map(([x, y]) => [x, y + 60]));
  assert.ok(Math.abs(noEquador - 111.32 ** 2) < 1);
  // cos(60,5°) ≈ 0,492
  assert.ok(em60 / noEquador > 0.45 && em60 / noEquador < 0.52, `${(em60 / noEquador).toFixed(3)}`);
});

// -----------------------------------------------------------------------------
console.log("\n6. o orçamento de tinta");
// -----------------------------------------------------------------------------

const feicao = (classe, nVert, escala = 1) => ({
  classe,
  aneis: [Array.from({ length: nVert }, (_, i) => {
    const a = (i / nVert) * 2 * Math.PI;
    return [Math.cos(a) * escala, Math.sin(a) * escala, 1];
  })],
});

ok("o teto de vértices é respeitado", () => {
  const muitas = Array.from({ length: 200 }, () => feicao(AREA.FLORESTA, 100));
  const fora = orcarFeicoes(muitas);
  let v = 0;
  for (const f of fora) for (const a of f.aneis) v += a.length;
  assert.ok(v <= TETO_VERTICES, `gastou ${v} de ${TETO_VERTICES}`);
  assert.ok(fora.length > 0);
});

ok("uma unidade de conservação pequena ganha de uma cobertura maior", () => {
  // É a inversão que um limiar de tamanho produziria, e o motivo de o critério
  // ser importância e não área.
  const uc = feicao(AREA.PARQUE_NACIONAL, 20, 1);      // área ~3,1 × peso 5
  const mato = feicao(AREA.FLORESTA, 20, 1.9);         // área ~11,3 × peso 1
  const fora = orcarFeicoes([mato, uc], 40, 1);
  assert.equal(fora.length, 1);
  assert.equal(fora[0].classe, AREA.PARQUE_NACIONAL);
});

ok("quem não cabe é PULADO, e não interrompe o gasto", () => {
  // A próxima feição pode ser pequena e ainda caber, e ela é mais importante
  // que as seguintes. Interromper no primeiro que não cabe deixaria de fora
  // tudo que viesse depois de um único polígono detalhado.
  const uc = feicao(AREA.PARQUE_NACIONAL, 10, 1);     // imp ~14,7 — entra
  const gorda = feicao(AREA.FLORESTA, 100, 2);        // imp ~11,8 — não cabe
  const magra = feicao(AREA.FLORESTA, 5, 1.5);        // imp  ~6,6 — cabe
  const fora = orcarFeicoes([gorda, magra, uc], 50, 10);
  assert.deepEqual(fora.map((f) => f.aneis[0].length), [10, 5],
    "a gorda não cabia; a magra tinha que entrar mesmo assim");
});

ok("uma feição sozinha SEMPRE entra, mesmo acima do teto", () => {
  // Um tile com um único polígono enorme não pode sair vazio: vazio lê como
  // "não há nada aqui", que é uma afirmação falsa.
  const enorme = feicao(AREA.TERRA_INDIGENA, 500);
  assert.equal(orcarFeicoes([enorme], 10, 10).length, 1);
});

ok("lista vazia sai vazia", () => assert.deepEqual(orcarFeicoes([]), []));

// -----------------------------------------------------------------------------
console.log("\n7. o binário: o servidor escreve, o NAVEGADOR lê");
// -----------------------------------------------------------------------------

/** Dois polígonos: um com furo, um aninhado dentro do furo. */
function tileDeTeste() {
  const ext = [[-47, -24, 1], [-46, -24, 1], [-46, -23, 0], [-47, -23, 1]];
  const furo = [[-46.8, -23.8, 1], [-46.8, -23.2, 1], [-46.2, -23.2, 1], [-46.2, -23.8, 1]];
  const dentro = [[-46.6, -23.6, 1], [-46.4, -23.6, 1], [-46.4, -23.4, 1], [-46.6, -23.4, 1]];
  const m1 = triangular([ext, furo]), m2 = triangular([dentro]);
  const p1 = { classe: AREA.USO_SUSTENTAVEL, aneis: m1.aneis, indices: m1.indices, ancora: [-46.9, -23.9], area: 9000 };
  const p2 = { classe: AREA.PARQUE_URBANO, aneis: m2.aneis, indices: m2.indices, ancora: [-46.5, -23.5], area: 400 };
  return empacotarAreas([p1, p2], {
    z: 9, celulas: 2, rotulos: [[0, "APA Capivari-Monos"], [1, "Parque do Pedroso"]],
    fonte: "teste",
  });
}

const BUF = tileDeTeste();

ok("ida e volta no servidor", () => {
  const d = desempacotarAreas(BUF);
  assert.equal(d.poligonos, 2);
  assert.equal(d.vertices, 4 + 4 + 4);
  assert.equal(d.classes[0], AREA.USO_SUSTENTAVEL);
  assert.equal(d.classes[1], AREA.PARQUE_URBANO);
  assert.equal(d.meta.z, 9);
  assert.deepEqual(d.meta.rotulos[0], [0, "APA Capivari-Monos"]);
  // A tabela: 2 anéis no primeiro polígono, 1 no segundo.
  assert.equal(d.tabela[5], 2);
  assert.equal(d.tabela[11], 1);
});

ok("o NAVEGADOR lê exatamente o mesmo buffer", () => {
  // Dois arquivos, dois leitores. Um deslocamento errado em qualquer um deles
  // dá coordenada de lixo — que na tela é um leque de cor saindo do nada.
  const ab = BUF.buffer.slice(BUF.byteOffset, BUF.byteOffset + BUF.byteLength);
  const c = lerAreas(ab);
  const s = desempacotarAreas(BUF);
  assert.equal(c.poligonos, s.poligonos);
  assert.equal(c.vertices, s.vertices);
  assert.deepEqual([...c.classes], [...s.classes]);
  assert.deepEqual([...c.arestas], [...s.arestas]);
  assert.deepEqual([...c.indices], [...s.indices]);
  assert.deepEqual([...c.tabela], [...s.tabela]);
  assert.deepEqual([...c.aneis], [...s.aneis]);
  for (let i = 0; i < c.coordenadas.length; i++) {
    assert.ok(Math.abs(c.coordenadas[i] - s.coordenadas[i]) < 1e-9, `coord ${i}`);
  }
  assert.deepEqual(c.meta, s.meta);
});

ok("os índices saem GLOBAIS: um tile é uma chamada de desenho", () => {
  const d = desempacotarAreas(BUF);
  // Os índices do segundo polígono apontam para os vértices dele, que começam
  // em 8 — e não para os do primeiro.
  const idxIni = d.tabela[8], idxN = d.tabela[9], vertIni = d.tabela[6];
  for (let i = idxIni; i < idxIni + idxN; i++) {
    assert.ok(d.indices[i] >= vertIni, `índice ${d.indices[i]} < ${vertIni}`);
  }
  for (const i of d.indices) assert.ok(i < d.vertices, `índice ${i} fora do tile`);
});

ok("inverter um anel leva o BYTE DE ARESTA com ele", () => {
  // Sem reindexar os bytes, quais arestas viram contorno muda -- e o parque
  // apareceria com as linhas da grade de recorte no lugar do limite.
  //
  // Anel horário com só a primeira aresta real: ao normalizar para
  // anti-horário, essa aresta tem que continuar sendo a MESMA aresta
  // geométrica, agora saindo do outro vértice dela.
  const horario = [[0, 0, 1], [0, 10, 0], [10, 10, 0], [10, 0, 0]];
  const m = triangular([horario]);
  assert.ok(m);
  const inv = m.aneis[0];
  assert.equal(inv.length, 4);
  // A única aresta real do original liga (0,0) a (0,10). No invertido ela sai
  // de (0,10).
  const real = inv.filter((p) => p[2] === 1);
  assert.equal(real.length, 1, "continua tendo exatamente uma aresta real");
  assert.deepEqual([real[0][0], real[0][1]], [0, 10]);
});

ok("o byte de aresta sobrevive à ida e à volta", () => {
  const d = desempacotarAreas(BUF);
  // O terceiro vértice do primeiro anel foi marcado como corte.
  assert.equal(d.arestas[2], 0);
  assert.equal(d.arestas[0], 1);
  // E o contorno só conta as reais.
  const ab = BUF.buffer.slice(BUF.byteOffset, BUF.byteOffset + BUF.byteLength);
  assert.equal(contarContorno(lerAreas(ab)), 11, "12 vértices, um deles de corte");
});

ok("assinatura e versão são conferidas antes de qualquer deslocamento", () => {
  const ruim = Buffer.from(BUF);
  ruim.writeUInt32LE(0xdeadbeef, 0);
  assert.throws(() => desempacotarAreas(ruim), /assinatura/);
  const velho = Buffer.from(BUF);
  velho.writeUInt16LE(99, 4);
  assert.throws(() => desempacotarAreas(velho), /versão 99/);
  assert.throws(() => desempacotarAreas(Buffer.alloc(4)), /curto/);
});

ok("tile vazio é um tile válido, e não um erro", () => {
  // Oceano aberto e deserto: não há área, e isso é uma resposta.
  const vazio = empacotarAreas([], { z: 6 });
  const d = desempacotarAreas(vazio);
  assert.equal(d.poligonos, 0);
  assert.equal(d.vertices, 0);
  const ab = vazio.buffer.slice(vazio.byteOffset, vazio.byteOffset + vazio.byteLength);
  assert.equal(lerAreas(ab).poligonos, 0);
});

// -----------------------------------------------------------------------------
console.log("\n8. a sonda: o que existe neste ponto");
// -----------------------------------------------------------------------------

const AR = lerAreas(BUF.buffer.slice(BUF.byteOffset, BUF.byteOffset + BUF.byteLength));

ok("ponto dentro do polígono é encontrado", () => {
  const a = areaNoPonto(AR, -46.95, -23.95);
  assert.ok(a);
  assert.equal(a.classe, AREA.USO_SUSTENTAVEL);
});

ok("ponto DENTRO DO FURO não pertence ao polígono", () => {
  // O furo é onde a APA não está. Responder que está seria afirmar um regime
  // jurídico onde não há.
  const a = areaNoPonto(AR, -46.7, -23.7);
  assert.ok(!a || a.classe !== AREA.USO_SUSTENTAVEL,
    "o furo não pode responder a classe do externo");
});

ok("entre aninhados ganha o de MENOR área — a resposta mais específica", () => {
  const a = areaNoPonto(AR, -46.5, -23.5);
  assert.ok(a);
  assert.equal(a.classe, AREA.PARQUE_URBANO);
  assert.equal(a.area, 400);
});

ok("ponto fora de tudo devolve nada", () => {
  assert.equal(areaNoPonto(AR, 0, 0), null);
});


// -----------------------------------------------------------------------------
console.log("\n9. a camada no globo: um nome por feição, no maior pedaço");
// -----------------------------------------------------------------------------

const THREE = await import("three");
const { AreasGlobo } = await import("../src/areasGlobo.ts");

/** Um tile com UMA feição nomeada, de área controlada. */
function tileNomeado(nome, km2, lng, lat) {
  const d = 0.05;
  const anel = [[lng, lat, 1], [lng + d, lat, 1], [lng + d, lat + d, 1], [lng, lat + d, 1]];
  const m = triangular([anel]);
  return empacotarAreas(
    [{ classe: AREA.PARQUE_NACIONAL, aneis: m.aneis, indices: m.indices, ancora: [lng + d / 2, lat + d / 2], area: km2 }],
    { z: 7, rotulos: [[0, nome]] },
  );
}

await okAsync("o mesmo parque em dois tiles vira UM rótulo, o do maior pedaço", async () => {
  // O servidor escolhe o maior pedaço DENTRO de cada tile, e isso não basta: o
  // Parque Estadual da Serra do Mar atravessa vários, e cada tile publicava o
  // nome do seu. Medido na captura de 14/10/2026: "Núcleo São Sebastião" e
  // "Arquipélago de Alcatrazes" saíram duas vezes, perto demais para o olho
  // ler como dois lugares e longe demais para a separação de topônimos recusar.
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const x = Number(String(url).split("/").pop());
    const buf = x % 2 === 0
      ? tileNomeado("Parque Estadual da Serra do Mar", 900, -46.5, -23.9)
      : tileNomeado("Parque Estadual da Serra do Mar", 1500, -46.2, -23.9);
    return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  };
  try {
    const camada = new AreasGlobo(new THREE.Scene(), { raio: 100, elevacao: 1.0001 });
    camada.atualizar(
      { lngOeste: -47, lngLeste: -45.5, latSul: -24.4, latNorte: -23.4, larguraGraus: 3.9 },
      1440, 1,
    );
    // Os tiles chegam por promessa; espera o nível fechar.
    for (let i = 0; i < 200 && camada.nivel < 0; i++) await new Promise((r) => setTimeout(r, 5));

    const d = camada.diagnostico();
    assert.ok(d.vivos > 1, `esperava mais de um tile, veio ${d.vivos}`);
    assert.equal(d.prontos, d.vivos);
    assert.ok(d.tilesVisiveis > 0, "nenhum tile foi para a tela");
    assert.ok(d.poligonos > 0 && d.triangulos > 0);

    const r = camada.rotulos();
    assert.equal(r.length, 1, `esperava 1 rótulo, veio ${r.length}: ${r.map((x) => x.name).join(" | ")}`);
    assert.equal(r[0].name, "Parque Estadual da Serra do Mar");
    assert.equal(r[0].km2, 1500, "ficou com o pedaço menor");
    camada.dispose();
  } finally {
    globalThis.fetch = original;
  }
});

await okAsync("desligar a camada esconde o grupo, e o diagnóstico diz isso", async () => {
  const camada = new AreasGlobo(new THREE.Scene(), { raio: 100, elevacao: 1.0001 });
  assert.equal(camada.diagnostico().grupoVisivel, true);
  camada.definirVisivel(false);
  assert.equal(camada.diagnostico().grupoVisivel, false);
  camada.dispose();
});


// -----------------------------------------------------------------------------
// PRÉDIOS (15/10/2026)
// -----------------------------------------------------------------------------
// Pedido: "a imagem base é custosa demais e mesmo assim não traz o detalhamento
// que eu vejo em sites com OpenStreetMap". O detalhe ESTAVA sendo baixado e
// descartado: um tile de 82 kB já no disco traz 15 camadas, e o projeto lia 2.

ok("PRÉDIO É UMA CLASSE, e vem da camada building", () => {
  assert.equal(classeDaArea("building", {}), AREA.PREDIO);
  // Sem inventar uso: o OpenFreeMap traz altura, não função do edifício.
  assert.equal(classeDaArea("building", { class: "hospital" }), AREA.PREDIO);
  // E o código não colide com nenhum outro: 60 fica acima de toda a faixa usada.
  const usados = Object.values(AREA).filter((c) => c !== AREA.PREDIO);
  assert.ok(usados.every((c) => c < AREA.PREDIO), "PREDIO colidiu com outra classe");
});

ok("O NÍVEL MÍNIMO SAI DA MEDIÇÃO, e é o mais fechado", () => {
  // Medido no OpenFreeMap sobre Manhattan: mercator 12 traz 0 prédios,
  // mercator 13 traz 1 (ruído), mercator 14 traz 1.488. O nível z do projeto
  // lê o mercator z+1.
  assert.equal(NIVEL_MIN_PREDIOS, 13);
  assert.ok(NIVEL_MIN_PREDIOS > NIVEL_MIN_AREAS,
    "prédio não pode aparecer tão longe quanto unidade de conservação");
});

ok("O PRÉDIO TEM ORÇAMENTO PRÓPRIO, senão nenhum apareceria", () => {
  // A importância é área × peso, e a área de um prédio é ínfima perto de um
  // parque: na mesma fila eles ficam SEMPRE no fim. Não é caso raro, é o
  // resultado garantido -- este teste existe para travar isso.
  const anel = (n) => [Array.from({ length: n }, (_, i) => [i * 0.01, (i % 3) * 0.01])];
  const parqueEnorme = { classe: AREA.PARQUE_NACIONAL, aneis: anel(TETO_VERTICES) };
  const predios = Array.from({ length: 50 }, () => ({ classe: AREA.PREDIO, aneis: anel(5) }));

  const saida = orcarFeicoes([parqueEnorme, ...predios]);
  const quantosPredios = saida.filter((f) => f.classe === AREA.PREDIO).length;
  assert.ok(quantosPredios >= 50, `só ${quantosPredios} prédios sobreviveram ao parque`);

  // E a fila dos prédios tem teto: ela não pode crescer sem limite.
  const muitos = Array.from({ length: TETO_FEICOES_PREDIOS + 400 }, () => ({ classe: AREA.PREDIO, aneis: anel(5) }));
  const cortados = orcarFeicoes(muitos).filter((f) => f.classe === AREA.PREDIO);
  assert.ok(cortados.length <= TETO_FEICOES_PREDIOS, `${cortados.length} passou do teto`);
  let verts = 0;
  for (const f of cortados) for (const a of f.aneis) verts += a.length;
  assert.ok(verts <= TETO_VERTICES_PREDIOS, `${verts} vértices passou do teto`);
});

ok("a fila dos prédios NÃO rouba o orçamento do resto", () => {
  // O teto dos prédios é somado ao da camada, não subtraído dele: ligar
  // prédios não pode fazer uma unidade de conservação desaparecer.
  const anel = (n) => [Array.from({ length: n }, (_, i) => [i * 0.01, (i % 3) * 0.01])];
  const semPredio = [{ classe: AREA.PARQUE_NACIONAL, aneis: anel(400) },
                     { classe: AREA.TERRA_INDIGENA, aneis: anel(400) }];
  const comPredio = [...semPredio, ...Array.from({ length: 80 }, () => ({ classe: AREA.PREDIO, aneis: anel(5) }))];
  const a = orcarFeicoes(semPredio).filter((f) => f.classe !== AREA.PREDIO).length;
  const b = orcarFeicoes(comPredio).filter((f) => f.classe !== AREA.PREDIO).length;
  assert.equal(a, b, "o resto da camada encolheu quando os prédios entraram");
});

ok("o prédio tem tinta, nome e lugar na legenda", () => {
  assert.ok(TINTA[AREA.PREDIO], "sem tinta o polígono sai preto");
  assert.equal(NOME_DA_CLASSE[AREA.PREDIO], "prédio");
  assert.ok(GRUPOS_DE_AREA.some((g) => g.classes.includes(AREA.PREDIO)),
    "classe fora da legenda é classe que ninguém sabe ler");
  // Quase só traço: com preenchimento forte o quarteirão vira bloco opaco e a
  // imagem de base some embaixo.
  const t = TINTA[AREA.PREDIO];
  assert.ok(t.traco[3] > t.preenche[3] * 2, "o prédio tem que ser mais contorno que mancha");
});

console.log(`\n  ${n} verificacoes (total)\n`);
