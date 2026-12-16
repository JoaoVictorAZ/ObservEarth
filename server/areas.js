// server/areas.js
// -----------------------------------------------------------------------------
// O PORTÃO DO POLÍGONO: ÁREA, E NÃO SÓ LINHA. (14/10/2026)
// -----------------------------------------------------------------------------
// O cano vetorial do projeto era de LINHA. `empacotarFronteiras` grava
// polilinha com um byte de classe, e `FronteirasGlobo` desenha `LineSegments`.
// Unidade de conservação, terra indígena, mancha urbana e cobertura do solo são
// ÁREA, e nenhuma delas entrava — é o item 4 do §7 do docs/PLANO-OSM.md, o que
// o plano chama de portão: "linha é barato, área é projeto novo".
//
// Esta rota é esse projeto. Mesma fonte das estradas (OpenFreeMap, tiles
// OpenMapTiles), mesmo índice de planeta, mesmo cache em disco, mesma grade
// WGS84 — o que muda é que a saída é malha triangulada, não traço.
//
// -----------------------------------------------------------------------------
// AS CLASSES SAEM DE UMA MEDIÇÃO, NÃO DO NOME DA CHAVE
// -----------------------------------------------------------------------------
// Medido em 14/10/2026 sobre cinco pontos do Brasil (Manaus, Corumbá, Serra do
// Mar, Brasília, Petrolina) nos níveis 6, 9 e 12 — 15 tiles, 1,76 MB. Três
// achados mudaram o desenho desta rota, e nenhum deles era adivinhável:
//
//   1. `landuse` de mancha urbana no Brasil é `suburb`, com 341 polígonos,
//      contra 15 de `residential`. Escolher `residential` — o nome óbvio —
//      teria pintado quase nada.
//
//   2. `park` com `class = nature_reserve` na Amazônia é TERRA INDÍGENA: os
//      nomes medidos são "Terra Indígena Nhamundá/Mapuera", "Trombetas/Mapuera",
//      "Waimiri-Atroari". Chamar isso de reserva natural seria errado — é outra
//      figura jurídica, com outro significado. Daí a classificação por NOME.
//
//   3. `park.class` traz o título de proteção brasileiro em texto livre, com
//      acentuação e caixa variadas: "estação ecológica", "Estação Ecológica",
//      "reserva biológica", "área de proteção ambiental", "floresta nacional".
//      Comparar com string crua perderia metade.
//
// Por isso a classificação segue o SNUC (Lei 9.985/2000), que é a divisão que
// um trabalho acadêmico brasileiro deve usar: PROTEÇÃO INTEGRAL (estação
// ecológica, reserva biológica, parque, refúgio de vida silvestre) contra USO
// SUSTENTÁVEL (APA, ARIE, floresta nacional, reserva extrativista, RPPN). As
// duas lêem diferente no mapa porque significam coisas diferentes no chão.
//
// -----------------------------------------------------------------------------
// POR QUE A TRIANGULACAO E CORTADA NUMA GRADE
// -----------------------------------------------------------------------------
// Um triangulo e PLANO e o planeta e redondo. Um triangulo com os vertices na
// esfera aproxima o pedaco esferico que ele cobre com um erro de ~R.theta^2/2
// no meio, onde theta e o raio angular dele. A questao e quanto desse erro
// cabe.
//
// A primeira versao deste comentario dizia que o erro fazia o preenchimento
// "afundar dentro do planeta e desaparecer". Esta ERRADO, e foi o teste da
// derivacao (test/areas.mjs §5) que mostrou: o preenchimento desenha com
// depthTest desligado, como todas as cascas de imagem do projeto. Ele nao e
// testado contra profundidade nenhuma, entao nao ha como desaparecer por
// afundar. Quem o esconde no outro lado do planeta e o descarte de face
// traseira, que nao depende de theta.
//
// O que o erro causa de fato sao duas coisas, e as duas sao reais:
//
//   DESLOCAMENTO. O erro aparece como horizontal quando se olha de vies: a
//   borda do parque fica deslocada da imagem embaixo. Com celula de 0,35 grau
//   o raio angular maximo de um triangulo e a meia-diagonal, 0,0043 rad, e
//   R.theta^2/2 da ~60 m -- menos que o pixel da imagem em qualquer nivel em
//   que esta camada aparece.
//
//   O PLANO QUE ATRAVESSA O PLANETA. Em nivel grosso o triangulo deixa de ser
//   "quase a esfera" e passa a ser uma fatia dela. No nivel 0, com 180 graus
//   de tile, um triangulo ligaria pontos em lados opostos do globo e o
//   preenchimento seria uma lamina cruzando o disco. E isto que fixa
//   NIVEL_MIN_AREAS, e nao a profundidade.
//
// Dai a grade: celulas de no maximo CELULA_GRAUS, cada uma triangulada
// sozinha, com o MESMO clipador do recorte de tile.
//
// O preco e que a grade cria arestas que nao existem no dado. Elas apareceriam
// como linhas atravessando o parque se o contorno fosse desenhado cru -- entao
// cada vertice carrega um BYTE dizendo se a aresta que sai dele e real ou e
// corte, e o cliente so desenha contorno onde ela e real. Ver recortarAnel.
// -----------------------------------------------------------------------------

import earcut from "earcut";
import polylabel from "polylabel";
import { tileEmDisco } from "./tilesEmDisco.js";
import { lerMVT, lerGeometria, POLIGONO } from "./mvt.js";
import { simplificar } from "./fronteiras.js";
import { lerIndiceOFM, pbfDoTileOFM } from "./estradas.js";

/** As camadas de polígono do OpenMapTiles que esta rota lê. */
export const CAMADAS_DE_AREA = ["park", "landuse", "landcover", "water", "building"];

/**
 * O NÍVEL EM QUE O PRÉDIO EXISTE. (15/10/2026)
 *
 * Não é escolha de estilo, é onde o dado começa. Medido no OpenFreeMap sobre
 * Manhattan, que é cobertura densa garantida:
 *
 *   mercator 12 -> 0 prédios
 *   mercator 13 -> 1 prédio   (ruído)
 *   mercator 14 -> 1.488
 *
 * O nível z do projeto lê o mercator z+1, então o prédio só existe no nível
 * 13 -- que é também o `nivelMax` da fonte. Pedir abaixo disso gasta decodificação
 * para não achar nada.
 *
 * E o tamanho confere com isso: no nível 13 o tile de 512 px dá ~9,5 m por
 * pixel, então um prédio de 20 m ocupa 2 px. Um nível acima ele teria 1 px e
 * seria confete.
 */
export const NIVEL_MIN_PREDIOS = 13;

/** Até onde a grade do projeto pede área. 13 ≈ 2,4 km de tile, como as estradas. */
export const NIVEL_MAX_AREAS = 13;
/**
 * Abaixo do nivel 6 a camada nao pede nada.
 *
 * E DERIVADO, e o teste refaz a conta: com o teto de celulas de
 * `celulasDaGrade`, o nivel 6 e o primeiro em que a celula cabe em
 * CELULA_GRAUS. No 5 o tile tem 5,625 graus e mesmo com 12 celulas por lado a
 * celula sai em 0,47 -- e a partir dai o triangulo comeca a virar fatia de
 * planeta em vez de pedaco de superficie.
 */
export const NIVEL_MIN_AREAS = 6;
const MERCATOR_MAX = 14;

// -----------------------------------------------------------------------------
// CLASSES
// -----------------------------------------------------------------------------

/**
 * O código de classe que viaja no binário.
 *
 * Começa em 20 para não colidir com costa/país/estado (0,1,2) nem com as vias
 * (10–19) — os três formatos convivem no mesmo cliente, e um código repetido
 * pintaria rodovia de parque.
 */
export const AREA = {
  // Unidade de conservação, pela divisão do SNUC.
  PARQUE_NACIONAL: 20,
  PROTECAO_INTEGRAL: 21,
  USO_SUSTENTAVEL: 22,
  TERRA_INDIGENA: 23,
  PARQUE_URBANO: 24,
  // Uso do solo.
  MANCHA_URBANA: 30,
  INDUSTRIA: 31,
  COMERCIO: 32,
  MILITAR: 33,
  MINERACAO: 34,
  INSTITUCIONAL: 35,
  // Cobertura do solo. NÃO é bioma — ver §3.2 do PLANO-OSM.
  FLORESTA: 40,
  CAMPO: 41,
  AGRICULTURA: 42,
  AREA_UMIDA: 43,
  // Hidrografia.
  AGUA: 50,
  RIO: 51,
  // Forma construída. Começa em 60 para deixar 52-59 livres para o resto da
  // hidrografia, que é onde a próxima classe de água entraria.
  PREDIO: 60,
};

/**
 * O PESO DE CADA CLASSE NO ORÇAMENTO DE TINTA.
 *
 * O `docs/BIBLIOTECAS-CANDIDATAS.md` listou isto como "função a escrever, não
 * biblioteca", e o primeiro tile real mostrou por quê: o nível 9 sobre São
 * Paulo saiu com 682 polígonos e 409 kB -- 394 deles manchas de bairro. Num
 * tile de 39 km, 394 manchas de bairro não são informação; são a poluição
 * visual que esta camada existe para não causar.
 *
 * A regra é de IMPORTÂNCIA, não de limiar de tamanho: importância = área do
 * polígono × peso da classe, e o tile gasta um orçamento de vértices nessa
 * ordem. Com limiar de tamanho só, uma unidade de conservação pequena cai e
 * uma mancha de bairro grande fica -- o que é exatamente a inversão errada.
 */
export const PESO_NO_ORCAMENTO = {
  [20]: 5, [21]: 5, [23]: 5, [22]: 4,   // conservação e terra indígena: a camada é sobre elas
  [33]: 3, [34]: 3,                      // militar e mineração: pouca área, muito significado
  [51]: 2.5, [50]: 2, [43]: 2,           // hidrografia e área úmida orientam a leitura do terreno
  [30]: 2,                               // mancha urbana
  [24]: 1.2,
  [40]: 1, [41]: 1, [42]: 1,             // cobertura: fundo, não assunto
  [31]: 1, [32]: 1, [35]: 1,
  [60]: 1,                               // prédio: ver RESERVA_PREDIOS
};

/**
 * O ORÇAMENTO DOS PRÉDIOS É SEPARADO, E TINHA QUE SER. (15/10/2026)
 *
 * `orcarFeicoes` ordena por importância = área × peso, e a área de um prédio é
 * ínfima perto de qualquer outra coisa nesta camada: um parque estadual tem
 * milhões de vezes a área de uma casa. Jogados na mesma fila, os prédios
 * ficariam SEMPRE no fim dela e nenhum apareceria -- o orçamento acabaria
 * muito antes. Não é um caso raro: é o resultado garantido.
 *
 * Então eles disputam entre si, num teto próprio, e a disputa continua sendo
 * por área -- o que mantém a regra certa dentro da classe (o quarteirão antes
 * da garagem).
 *
 * OS NÚMEROS SAEM DA MEDIÇÃO, no mercator 14:
 *
 *   Manhattan   1.488 prédios,  35.625 vértices crus
 *   São Paulo     199 prédios,  90.835 vértices crus (formas complexas)
 *   Tóquio        132 prédios,  10.473 vértices crus
 *
 * Depois da simplificação de um pixel a maioria vira retângulo de 5 pontos.
 * 8.000 vértices cobrem Manhattan inteira simplificada; 900 feições deixam a
 * contagem passar sem o teto de feições da camada (420) engolir o resto.
 */
export const TETO_VERTICES_PREDIOS = 8000;
export const TETO_FEICOES_PREDIOS = 900;

/**
 * Teto de vertices por tile.
 *
 * MEDIDO em 14/10/2026 nos cinco pontos da sonda. Sem teto, o nivel 9 sobre
 * Sao Paulo saia com 682 poligonos e 409 kB. Com 10.000 vertices o mesmo tile
 * da 66 poligonos e 107 kB, e o pior caso medido (nivel 6 sobre Manaus, com
 * terra indigena e rio de area enorme) fica em 123 kB. O que sai sao as
 * manchas de bairro de menor area; as unidades de conservacao, as terras
 * indigenas, os rios e o grosso da mancha urbana ficam.
 *
 * O tamanho em bytes sai de 9 por vertice (coordenada f32 x2 e o byte de
 * aresta) mais ~12 por triangulo.
 */
export const TETO_VERTICES = 10000;
/** Teto de feições por tile, antes do corte na grade. */
export const TETO_FEICOES = 420;

/**
 * Escolhe as feições que cabem no tile, por importância.
 *
 * Recebe e devolve FEIÇÕES, não pedaços: o corte na grade parte um parque em
 * até 64 células, e gastar o orçamento por pedaço deixaria metade de um parque
 * na tela. Meio parque é pior que nenhum -- ele afirma uma fronteira que não
 * existe.
 */
export function orcarFeicoes(feicoes, tetoVertices = TETO_VERTICES, tetoFeicoes = TETO_FEICOES) {
  // DUAS FILAS, E SEM RECURSÃO. Ver TETO_VERTICES_PREDIOS: prédio e parque na
  // mesma fila de importância-por-área é o mesmo que não ter prédio nenhum.
  //
  // A primeira versão disto chamava a si mesma com a fila dos prédios -- que
  // volta a ser uma fila só de prédios, e portanto volta a se dividir. Pilha
  // estourada, 502 em todo tile do nível 13. O laço de verdade mora em
  // `porImportancia`, e as duas filas só o chamam.
  const predios = [], resto = [];
  for (const f of feicoes) (f.classe === AREA.PREDIO ? predios : resto).push(f);
  if (!predios.length) return porImportancia(resto, tetoVertices, tetoFeicoes);
  return [
    ...porImportancia(resto, tetoVertices, tetoFeicoes),
    ...porImportancia(predios, TETO_VERTICES_PREDIOS, TETO_FEICOES_PREDIOS),
  ];
}

/** Escolhe por importância = área × peso, até um dos dois tetos acabar. */
function porImportancia(feicoes, tetoVertices, tetoFeicoes) {
  const comPeso = feicoes.map((f) => {
    let v = 0;
    for (const a of f.aneis) v += a.length;
    return { f, v, imp: Math.abs(areaAssinada(f.aneis[0])) * (PESO_NO_ORCAMENTO[f.classe] ?? 1) };
  });
  comPeso.sort((a, b) => b.imp - a.imp);
  const saida = [];
  let gasto = 0;
  for (const c of comPeso) {
    if (saida.length >= tetoFeicoes) break;
    // Quem não cabe é pulado, e não interrompe: a próxima feição pode ser
    // pequena e ainda caber, e ela é mais importante que as seguintes.
    if (gasto + c.v > tetoVertices && saida.length > 0) continue;
    saida.push(c.f);
    gasto += c.v;
  }
  return saida;
}

/** Sem acento e em minúscula: o título de proteção brasileiro vem das duas formas. */
export const normalizar = (s) =>
  String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/**
 * A classe de uma feição de área, ou `null` se ela não entra.
 *
 * `null` é uma resposta legítima e frequente: piscina, oceano inteiro, e as
 * feições cuja natureza a medição não conseguiu decidir. Pintar o que não se
 * sabe o que é seria exatamente a poluição visual que esta camada existe para
 * evitar.
 */
export function classeDaArea(camada, props) {
  const cls = normalizar(props?.class);
  const sub = normalizar(props?.subclass);
  const nome = normalizar(props?.name);

  // PRÉDIO: a camada inteira é uma classe só, e isso é deliberado.
  // O OpenFreeMap traz `render_height` e `render_min_height`, não o uso do
  // edifício -- não há como distinguir casa de hospital aqui sem inventar.
  // Uma classe honesta vale mais que seis adivinhadas.
  if (camada === "building") return AREA.PREDIO;

  if (camada === "park") {
    // TERRA INDÍGENA vem primeiro porque ela chega disfarçada de
    // `nature_reserve` (achado nº 2 do cabeçalho). O nome é o único sinal.
    if (/\b(terra|territorio|reserva)s? indigena/.test(nome) || /indigena/.test(cls)) return AREA.TERRA_INDIGENA;
    if (/parque nacional|^national_park$/.test(cls) || /^parque nacional/.test(nome)) return AREA.PARQUE_NACIONAL;
    // Proteção integral do SNUC. "parque estadual" e "parque natural municipal"
    // são proteção integral; "parque ecológico" não é unidade de conservação e
    // cai em parque urbano, mais abaixo.
    if (/estacao ecologica|reserva biologica|monumento natural|vida silvestre|wildlife_refuge|nature_reserve|^reserva estadual$|parque estadual|parque natural/.test(cls)) return AREA.PROTECAO_INTEGRAL;
    // Uso sustentável do SNUC.
    if (/area de protecao ambiental|^apa$|relevante interesse|floresta nacional|floresta estadual|reserva extrativista|desenvolvimento sustentavel|patrimonio natural|^rppn$|conservation|sustainable|protected_area|forest_reserve|ramsar/.test(cls)) return AREA.USO_SUSTENTAVEL;
    if (/parque ecologico|estrada-parque|estacao experimental|^park$/.test(cls)) return AREA.PARQUE_URBANO;
    // `political` ficou de fora de propósito: os três nomes medidos
    // ("Cachoeirinha", "Cacique Fontoura", "Truká") parecem terra indígena mas
    // a classe não afirma isso, e adivinhar aqui erraria em algum lugar.
    return null;
  }

  if (camada === "landuse") {
    // `suburb`/`neighbourhood`/`quarter` são o polígono de LUGAR, e no Brasil
    // são eles que desenham a mancha urbana (achado nº 1). `residential` entra
    // no mesmo balde porque é a mesma leitura: "aqui mora gente".
    if (/^(suburb|neighbourhood|quarter|residential)$/.test(cls)) return AREA.MANCHA_URBANA;
    if (/^(industrial|railway|garages)$/.test(cls)) return AREA.INDUSTRIA;
    if (/^(commercial|retail)$/.test(cls)) return AREA.COMERCIO;
    if (cls === "military") return AREA.MILITAR;
    if (cls === "quarry") return AREA.MINERACAO;
    if (/^(hospital|school|university|college|education|cemetery|stadium|playground)$/.test(cls)) return AREA.INSTITUCIONAL;
    return null;
  }

  if (camada === "landcover") {
    if (cls === "wood") return AREA.FLORESTA;
    if (cls === "farmland") return AREA.AGRICULTURA;
    if (cls === "wetland") return AREA.AREA_UMIDA;
    if (cls === "ice") return null;
    if (cls === "grass") {
      // Jardim, praça e campo de golfe são verde urbano, não campo natural.
      if (/^(park|garden|village_green|golf_course|pitch|playground)$/.test(sub)) return AREA.PARQUE_URBANO;
      return AREA.CAMPO;
    }
    return null;
  }

  if (camada === "water") {
    // O oceano é um polígono só e cobre o planeta: ele é a imagem de base, e
    // pintá-lo apagaria o Sentinel-2 inteiro.
    if (cls === "ocean" || cls === "swimming_pool" || cls === "dock") return null;
    if (cls === "river") return AREA.RIO;
    return AREA.AGUA;
  }

  return null;
}

// -----------------------------------------------------------------------------
// GEOMETRIA
// -----------------------------------------------------------------------------

/** Caixa [sul, oeste, norte, leste] do tile (z,y,x) da grade WGS84 do projeto. */
export function caixaDoTile(z, y, x) {
  const nz = Number(z), ny = Number(y), nx = Number(x);
  if (![nz, ny, nx].every(Number.isInteger)) return null;
  if (nz < 0 || nz > NIVEL_MAX_AREAS) return null;
  if (ny < 0 || ny >= 2 ** nz || nx < 0 || nx >= 2 ** (nz + 1)) return null;
  const lado = 180 / 2 ** nz;
  const norte = 90 - ny * lado;
  const oeste = nx * lado - 180;
  return [norte - lado, oeste, norte, oeste + lado];
}

const LAT_MERC = 85.0511287798066;
const yMerc = (lat, n) => {
  const l = Math.max(-LAT_MERC, Math.min(LAT_MERC, lat)) * Math.PI / 180;
  return (1 - Math.log(Math.tan(l) + 1 / Math.cos(l)) / Math.PI) / 2 * n;
};
const latDeY = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;

/** Os tiles Mercator de nível m que cobrem a caixa, como em server/estradas.js. */
export function tilesMercatorDaCaixa([sul, oeste, norte, leste], m) {
  const n = 2 ** m, fora = [];
  if (sul >= LAT_MERC || norte <= -LAT_MERC) return fora;
  const x0 = Math.floor((oeste + 180) / 360 * n), x1 = Math.ceil((leste + 180) / 360 * n) - 1;
  const y0 = Math.floor(yMerc(norte, n)), y1 = Math.min(n - 1, Math.ceil(yMerc(sul, n)) - 1);
  for (let y = Math.max(0, y0); y <= y1; y++) {
    for (let x = x0; x <= x1; x++) fora.push({ z: m, x: ((x % n) + n) % n, y });
  }
  return fora;
}

/**
 * Área assinada de um anel, pela fórmula do laço (shoelace).
 *
 * O SINAL é o que separa anel externo de furo, e é por isso que ele não é
 * descartado: no MVT o furo tem orientação oposta à do externo.
 */
export function areaAssinada(anel) {
  let s = 0;
  for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
    s += (anel[j][0] - anel[i][0]) * (anel[j][1] + anel[i][1]);
  }
  return s / 2;
}

/**
 * Agrupa os anéis de uma feição em polígonos com furos.
 *
 * A regra é de SINAL, e o sinal do externo é lido do primeiro anel em vez de
 * assumido: a especificação do MVT manda o externo ser horário em coordenadas
 * de tela, mas o eixo Y aponta para baixo e essa convenção já chegou invertida
 * de geradores diferentes. Lendo do primeiro anel, as duas funcionam.
 */
export function agruparAneis(aneis) {
  const uteis = aneis.filter((a) => a.length >= 4);
  if (!uteis.length) return [];
  const sinal = Math.sign(areaAssinada(uteis[0])) || 1;
  const saida = [];
  for (const anel of uteis) {
    const a = areaAssinada(anel);
    if (a === 0) continue;
    if (Math.sign(a) === sinal) saida.push([anel]);
    else if (saida.length) saida[saida.length - 1].push(anel);
    // Furo antes de qualquer externo é dado quebrado; descarta em silêncio
    // porque ele não tem a quem pertencer.
  }
  return saida;
}

/**
 * Recorta um anel contra uma caixa alinhada aos eixos (Sutherland–Hodgman),
 * PRESERVANDO a informação de qual aresta é real.
 *
 * Cada vértice é `[x, y, f]`, em que `f` diz se a aresta que SAI dele existe no
 * dado (1) ou foi criada pelo corte (0). Sem esse byte, o contorno do parque
 * ganharia as linhas da grade de recorte atravessando o meio dele — e o mapa
 * mostraria uma divisão que não existe no mundo.
 *
 * A região de corte é convexa, então cada anel de entrada sai como UM anel: é
 * a propriedade que torna este clipador suficiente aqui, e a razão de não
 * precisarmos de um recortador de polígono geral.
 */
export function recortarAnel(anel, [x0, y0, x1, y1]) {
  let atual = anel.map((p) => [p[0], p[1], p.length > 2 ? p[2] : 1]);
  // Anel fechado chega com o último ponto igual ao primeiro; o clipador
  // trabalha com a lista cíclica, e o ponto repetido viraria aresta de
  // comprimento zero a cada passada.
  if (atual.length > 1) {
    const a = atual[0], b = atual[atual.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) atual = atual.slice(0, -1);
  }

  const lados = [
    { dentro: (p) => p[0] >= x0, corte: (a, b) => cortarX(a, b, x0) },
    { dentro: (p) => p[0] <= x1, corte: (a, b) => cortarX(a, b, x1) },
    { dentro: (p) => p[1] >= y0, corte: (a, b) => cortarY(a, b, y0) },
    { dentro: (p) => p[1] <= y1, corte: (a, b) => cortarY(a, b, y1) },
  ];

  for (const lado of lados) {
    if (!atual.length) return [];
    const saida = [];
    for (let i = 0; i < atual.length; i++) {
      const cur = atual[i], prox = atual[(i + 1) % atual.length];
      const cd = lado.dentro(cur), pd = lado.dentro(prox);
      if (cd && pd) {
        saida.push(prox);
      } else if (cd && !pd) {
        // Saindo: o ponto de corte abre uma aresta que CORRE pela borda da
        // caixa até o ponto de volta. Ela não é real.
        const x = lado.corte(cur, prox); x[2] = 0; saida.push(x);
      } else if (!cd && pd) {
        // Entrando: a aresta corte→prox é o pedaço sobrevivente da aresta real
        // cur→prox, e herda o byte dela.
        const x = lado.corte(cur, prox); x[2] = cur[2]; saida.push(x);
        saida.push(prox);
      }
    }
    atual = saida;
  }
  return atual.length >= 3 ? atual : [];
}

function cortarX(a, b, x) {
  const t = (x - a[0]) / (b[0] - a[0]);
  return [x, a[1] + t * (b[1] - a[1]), 1];
}
function cortarY(a, b, y) {
  const t = (y - a[1]) / (b[1] - a[1]);
  return [a[0] + t * (b[0] - a[0]), y, 1];
}

/**
 * Quantas celulas por lado a grade de recorte tem, no nivel z.
 *
 * O alvo e CELULA_GRAUS; o teto de 12 por lado existe porque acima disso o
 * custo de recorte (144 celulas contra os poligonos de um tile) passa o ganho,
 * e porque abaixo do nivel 6 nem 12 resolvem -- o que e justamente o que fixa
 * NIVEL_MIN_AREAS.
 *
 * 0,35 grau: um triangulo dentro de uma celula desse tamanho tem raio angular
 * de no maximo 0,0043 rad (a meia-diagonal), e R.theta^2/2 da ~60 m de desvio
 * da esfera.
 */
export const CELULA_GRAUS = 0.35;
export function celulasDaGrade(z) {
  const lado = 180 / 2 ** Number(z);
  return Math.max(1, Math.min(12, Math.ceil(lado / CELULA_GRAUS)));
}

/** Caixa de um anel: [oeste, sul, leste, norte]. */
function caixaDoAnel(anel) {
  let o = Infinity, s = Infinity, l = -Infinity, n = -Infinity;
  for (const p of anel) {
    if (p[0] < o) o = p[0]; if (p[0] > l) l = p[0];
    if (p[1] < s) s = p[1]; if (p[1] > n) n = p[1];
  }
  return [o, s, l, n];
}

/**
 * Área aproximada em km², para o critério de "pequeno demais" e para o rótulo.
 *
 * Equirretangular escalada pelo cosseno da latitude média. Não é área
 * geodésica, e não precisa ser: ela decide se o polígono vale um rótulo e
 * aparece no texto do rótulo, onde um erro de 1% não muda nada. Area geodésica
 * exigiria o elipsoide, e isso é conta para o dia em que o número for medida.
 */
export function areaKm2(anel) {
  const g = Math.abs(areaAssinada(anel));
  let lat = 0;
  for (const p of anel) lat += p[1];
  lat /= Math.max(1, anel.length);
  return g * 111.32 * 111.32 * Math.cos((lat * Math.PI) / 180);
}

// -----------------------------------------------------------------------------
// O BINÁRIO: areas-v1
// -----------------------------------------------------------------------------
// Formato próprio, e não o das fronteiras: triângulo precisa de índice, e
// índice não cabe num formato de polilinha. Mesmo espírito, porém — cabeçalho
// de tamanho fixo, meta em JSON, e o resto em vetores tipados alinhados para o
// cliente montar `BufferAttribute` sem copiar.
//
//   0  u32  assinatura 'AREA'
//   4  u16  versão
//   6  u16  (reservado, zero)
//   8  u32  bytes de meta (múltiplo de 4)
//  12  u32  polígonos
//  16  u32  vértices
//  20  u32  índices
//  24  meta JSON
//      tabela de polígonos: 6 u32 cada — vertIni, vertN, idxIni, idxN, anelIni, anelN
//      anéis:    u32 por anel, o comprimento dele em vértices
//      classes:  u8 por polígono
//      arestas:  u8 por vértice — 1 se a aresta que sai dele é real
//      âncoras:  2 f32 por polígono (lng, lat do polo de inacessibilidade)
//      áreas:    f32 por polígono (km²)
//      vértices: 2 f32 cada (lng, lat)
//      índices:  u32 cada, já GLOBAIS no tile
//
// `metaLen` é u32 (as fronteiras usam u16) porque aqui a meta carrega os NOMES
// dos polígonos grandes, e 65 kB de nome é pouco num tile de Amazônia.
// -----------------------------------------------------------------------------

export const MAGICA_AREAS = 0x41455241; // 'AREA' em little-endian
export const VERSAO_AREAS = 1;
const CABECALHO = 24;
const al4 = (n) => (n + 3) & ~3;

/**
 * @param {{classe:number, aneis:number[][][], indices:number[], ancora:[number,number], area:number}[]} poligonos
 */
export function empacotarAreas(poligonos, meta = {}) {
  const nPol = poligonos.length;
  let nVert = 0, nIdx = 0, nAnel = 0;
  for (const p of poligonos) {
    for (const a of p.aneis) nVert += a.length;
    nAnel += p.aneis.length;
    nIdx += p.indices.length;
  }

  const metaBuf = Buffer.from(JSON.stringify(meta), "utf8");
  const metaAl = al4(metaBuf.length);
  const tabAl = nPol * 24;
  const anelAl = nAnel * 4;
  const classeAl = al4(nPol);
  const arestaAl = al4(nVert);
  const ancoraAl = nPol * 8;
  const areaAl = nPol * 4;

  const bytes = CABECALHO + metaAl + tabAl + anelAl + classeAl + arestaAl + ancoraAl + areaAl + nVert * 8 + nIdx * 4;
  const buf = Buffer.alloc(bytes);
  buf.writeUInt32LE(MAGICA_AREAS, 0);
  buf.writeUInt16LE(VERSAO_AREAS, 4);
  buf.writeUInt32LE(metaAl, 8);
  buf.writeUInt32LE(nPol, 12);
  buf.writeUInt32LE(nVert, 16);
  buf.writeUInt32LE(nIdx, 20);
  metaBuf.copy(buf, CABECALHO);

  let off = CABECALHO + metaAl;
  const tabela = new Uint32Array(buf.buffer, buf.byteOffset + off, nPol * 6); off += tabAl;
  const aneis = new Uint32Array(buf.buffer, buf.byteOffset + off, nAnel); off += anelAl;
  const classes = new Uint8Array(buf.buffer, buf.byteOffset + off, nPol); off += classeAl;
  const arestas = new Uint8Array(buf.buffer, buf.byteOffset + off, nVert); off += arestaAl;
  const ancoras = new Float32Array(buf.buffer, buf.byteOffset + off, nPol * 2); off += ancoraAl;
  const areas = new Float32Array(buf.buffer, buf.byteOffset + off, nPol); off += areaAl;
  const coords = new Float32Array(buf.buffer, buf.byteOffset + off, nVert * 2); off += nVert * 8;
  const indices = new Uint32Array(buf.buffer, buf.byteOffset + off, nIdx);

  let v = 0, iq = 0, aq = 0;
  for (let i = 0; i < nPol; i++) {
    const p = poligonos[i];
    const vertIni = v, idxIni = iq, anelIni = aq;
    let vertN = 0;
    for (const anel of p.aneis) {
      aneis[aq++] = anel.length;
      for (const pt of anel) {
        coords[v * 2] = pt[0];
        coords[v * 2 + 1] = pt[1];
        arestas[v] = pt.length > 2 && pt[2] ? 1 : 0;
        v++; vertN++;
      }
    }
    // Os índices chegam relativos ao polígono (é o que o earcut devolve) e
    // saem GLOBAIS: assim o tile inteiro é um único `index` e uma única
    // chamada de desenho, que é a mesma economia das fronteiras.
    for (const k of p.indices) indices[iq++] = vertIni + k;
    tabela[i * 6] = vertIni;
    tabela[i * 6 + 1] = vertN;
    tabela[i * 6 + 2] = idxIni;
    tabela[i * 6 + 3] = iq - idxIni;
    tabela[i * 6 + 4] = anelIni;
    tabela[i * 6 + 5] = p.aneis.length;
    classes[i] = p.classe;
    ancoras[i * 2] = p.ancora[0];
    ancoras[i * 2 + 1] = p.ancora[1];
    areas[i] = p.area;
  }
  return buf;
}

/** Existe para o TESTE conferir a ida e a volta; o cliente tem a sua versão. */
export function desempacotarAreas(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.byteLength < CABECALHO) throw new Error("buffer curto demais");
  if (b.readUInt32LE(0) !== MAGICA_AREAS) throw new Error("assinatura não confere");
  const versao = b.readUInt16LE(4);
  if (versao !== VERSAO_AREAS) throw new Error(`versão ${versao} desconhecida`);
  const metaAl = b.readUInt32LE(8);
  const nPol = b.readUInt32LE(12), nVert = b.readUInt32LE(16), nIdx = b.readUInt32LE(20);
  const meta = JSON.parse(b.toString("utf8", CABECALHO, CABECALHO + metaAl).replace(/\0+$/, "") || "{}");

  let off = CABECALHO + metaAl;
  const tabela = new Uint32Array(b.buffer, b.byteOffset + off, nPol * 6); off += nPol * 24;
  let nAnel = 0;
  for (let i = 0; i < nPol; i++) nAnel += tabela[i * 6 + 5];
  const aneis = new Uint32Array(b.buffer, b.byteOffset + off, nAnel); off += nAnel * 4;
  const classes = new Uint8Array(b.buffer, b.byteOffset + off, nPol); off += al4(nPol);
  const arestas = new Uint8Array(b.buffer, b.byteOffset + off, nVert); off += al4(nVert);
  const ancoras = new Float32Array(b.buffer, b.byteOffset + off, nPol * 2); off += nPol * 8;
  const areas = new Float32Array(b.buffer, b.byteOffset + off, nPol); off += nPol * 4;
  const coordenadas = new Float32Array(b.buffer, b.byteOffset + off, nVert * 2); off += nVert * 8;
  const indices = new Uint32Array(b.buffer, b.byteOffset + off, nIdx);
  return { meta, poligonos: nPol, vertices: nVert, tabela, aneis, classes, arestas, ancoras, areas, coordenadas, indices };
}

// -----------------------------------------------------------------------------
// A CONSTRUÇÃO DO TILE
// -----------------------------------------------------------------------------

/** Os polígonos de área de um tile Mercator, em lng/lat, por classe. */
export function areasDoTileMercator(pbf, t) {
  const n = 2 ** t.z;
  const camadas = lerMVT(pbf, CAMADAS_DE_AREA);
  const fora = [];
  for (const c of camadas) {
    for (const f of c.feicoes) {
      if (f.tipo !== POLIGONO) continue;
      const classe = classeDaArea(c.nome, f.props);
      if (classe == null) continue;
      const nome = typeof f.props.name === "string" ? f.props.name : null;
      const aneis = lerGeometria(f.geometria).map((anel) => anel.map(([gx, gy]) => [
        (t.x + gx / c.extent) / n * 360 - 180,
        latDeY(t.y + gy / c.extent, n),
      ]));
      for (const grupo of agruparAneis(aneis)) fora.push({ classe, nome, aneis: grupo });
    }
  }
  return fora;
}

/**
 * Inverte o sentido de um anel, LEVANDO O BYTE DE ARESTA com ele.
 *
 * O byte diz se a aresta que SAI do vértice é real. Ao inverter, a aresta que
 * sai de um vértice passa a ser a que CHEGAVA nele: o vértice j do anel
 * invertido é o n-1-j do original, e a aresta dele é a do n-2-j. Inverter os
 * pontos sem reindexar os bytes trocaria quais arestas viram contorno, e o
 * parque apareceria com as linhas da grade de recorte no lugar do limite.
 */
function inverterAnel(anel) {
  const n = anel.length, fora = [];
  for (let j = 0; j < n; j++) {
    const ponto = anel[n - 1 - j];
    const vizinho = anel[(((n - 2 - j) % n) + n) % n];
    fora.push([ponto[0], ponto[1], vizinho.length > 2 ? vizinho[2] : 1]);
  }
  return fora;
}

/**
 * Triangula um polígono já recortado.
 *
 * Devolve os anéis JÁ NORMALIZADOS junto com os índices, e não só os índices —
 * e isso não é conveniência, é correção. O earcut devolve índices relativos à
 * ordem que RECEBEU, e a normalização de sentido muda essa ordem. Na primeira
 * versão esta função normalizava por dentro e devolvia só os índices; quem
 * chamava guardava o anel ORIGINAL, e os triângulos passavam a apontar para os
 * vértices errados. O teste da normal (test/areas.mjs §4) pegou isso.
 *
 * `null` quando o earcut não consegue — anel degenerado depois do corte, ou
 * furo que virou fio. Recusar é melhor que publicar triângulo invertido, que
 * na tela aparece como um leque de cor saindo do nada.
 */
export function triangular(aneis) {
  const planos = [];
  const furos = [];
  const normais = [];
  for (let i = 0; i < aneis.length; i++) {
    // A ORIENTACAO E NORMALIZADA AQUI, e isso decide se a area aparece.
    //
    // O cliente desenha com descarte de face traseira (src/areasGlobo.ts):
    // anel no sentido errado da normal apontando para DENTRO do planeta, e a
    // placa apaga o preenchimento inteiro -- o que na tela aparece como a
    // camada nao ter carregado, sem erro em lugar nenhum. Externo
    // anti-horario (area positiva em lng/lat) da normal para fora na
    // convencao do globe.gl; furo ao contrario.
    const a = areaAssinada(aneis[i]);
    const anel = (i === 0 ? a < 0 : a > 0) ? inverterAnel(aneis[i]) : aneis[i];
    normais.push(anel);
    if (i > 0) furos.push(planos.length / 2);
    for (const q of anel) planos.push(q[0], q[1]);
  }
  if (planos.length < 6) return null;
  const idx = earcut(planos, furos.length ? furos : null, 2);
  return idx.length >= 3 ? { aneis: normais, indices: idx } : null;
}

/**
 * O tile pronto, em `areas-v1`.
 *
 * `medir` embrulha cada pedido de rede no medidor de cota (budget.js), como
 * nas estradas: o tile Mercator baixado aqui é o MESMO arquivo em disco que a
 * rota de estradas usa, então ligar as duas camadas não dobra o tráfego.
 */
export async function construirTileDeAreas(fetchImpl, medir, z, y, x) {
  const caixa = caixaDoTile(z, y, x);
  if (!caixa) throw Object.assign(new Error("tile fora da grade"), { status: 400 });
  if (Number(z) < NIVEL_MIN_AREAS) throw Object.assign(new Error(`área só a partir do nível ${NIVEL_MIN_AREAS}`), { status: 400 });
  const idx = await lerIndiceOFM(fetchImpl, medir);
  return tileEmDisco(`areas-v1/${idx.versao}/${z}/${y}/${x}.bin`, async () => {
    const [sul, oeste, norte, leste] = caixa;
    const m = Math.max(0, Math.min(MERCATOR_MAX, Number(z) + 1));
    const lado = leste - oeste;

    // 1. LER. Cada tile Mercator é recortado na caixa DELE antes de qualquer
    //    coisa: o MVT entrega as feições com uma margem além da borda, e sem
    //    esse corte o polígono que atravessa a emenda viria DUAS vezes — e
    //    preenchimento translúcido desenhado duas vezes fica mais escuro, o
    //    que na tela aparece como uma faixa na emenda dos tiles.
    const brutos = [];
    for (const t of tilesMercatorDaCaixa(caixa, m)) {
      const pbf = await pbfDoTileOFM(fetchImpl, medir, idx, t);
      if (!pbf) continue;
      const nM = 2 ** t.z;
      const caixaM = [
        Math.max(oeste, t.x / nM * 360 - 180),
        Math.max(sul, latDeY(t.y + 1, nM)),
        Math.min(leste, (t.x + 1) / nM * 360 - 180),
        Math.min(norte, latDeY(t.y, nM)),
      ];
      // O PRÉDIO SÓ ENTRA NO NÍVEL EM QUE ELE EXISTE. Ver NIVEL_MIN_PREDIOS:
      // abaixo do 13 o OpenFreeMap não traz prédio nenhum, e no 13 o tile de
      // 512 px dá 9,5 m por pixel -- é onde um prédio de 20 m vira 2 px em vez
      // de confete.
      const predioVale = Number(z) >= NIVEL_MIN_PREDIOS;
      for (const p of areasDoTileMercator(pbf, t)) {
        if (p.classe === AREA.PREDIO && !predioVale) continue;
        brutos.push({ ...p, caixaM });
      }
    }

    // 2. SIMPLIFICAR, e só então recortar. Na ordem inversa o
    //    Douglas–Peucker comeria os vértices que o corte pôs exatamente sobre
    //    a borda da célula, e as células deixariam de encaixar — apareceriam
    //    fendas de fundo entre elas.
    //
    //    A tolerância é de UM pixel do tile de 512, e não meio como nas
    //    estradas: o olho segue o traço de uma rodovia e perdoa menos nele que
    //    no contorno de uma mancha de vegetação, e aqui o vértice custa o
    //    dobro (ele entra na malha e no contorno).
    const tol = lado / 512;
    const minArea = (3 * lado / 512) ** 2;   // três pixels de lado, em graus²
    const celulas = celulasDaGrade(z);
    const passo = lado / celulas;

    const simplificados = [];
    for (const bruto of brutos) {
      const simples = bruto.aneis
        .map((anel) => simplificar(anel, tol))
        .filter((anel) => anel.length >= 4 && Math.abs(areaAssinada(anel)) > minArea);
      // O externo some, os furos vão com ele: furo sem externo não é nada.
      if (!simples.length) continue;
      simplificados.push({ ...bruto, aneis: simples });
    }

    // 3. ORÇAR. Ver orcarFeicoes: é aqui que o tile deixa de encher só porque
    //    o dado existe.
    const escolhidos = orcarFeicoes(simplificados);

    const poligonos = [];
    const nomeados = new Map();   // classe|nome -> { area, i }
    for (const bruto of escolhidos) {
      const simples = bruto.aneis;
      const [bo, bs, bl, bn] = caixaDoAnel(simples[0]);
      const i0 = Math.max(0, Math.floor((Math.max(bo, bruto.caixaM[0]) - oeste) / passo));
      const i1 = Math.min(celulas - 1, Math.floor((Math.min(bl, bruto.caixaM[2]) - oeste) / passo));
      const j0 = Math.max(0, Math.floor((Math.max(bs, bruto.caixaM[1]) - sul) / passo));
      const j1 = Math.min(celulas - 1, Math.floor((Math.min(bn, bruto.caixaM[3]) - sul) / passo));

      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const cx0 = Math.max(bruto.caixaM[0], oeste + i * passo);
          const cx1 = Math.min(bruto.caixaM[2], oeste + (i + 1) * passo);
          const cy0 = Math.max(bruto.caixaM[1], sul + j * passo);
          const cy1 = Math.min(bruto.caixaM[3], sul + (j + 1) * passo);
          if (!(cx1 > cx0 && cy1 > cy0)) continue;
          const celula = [cx0, cy0, cx1, cy1];

          const cortados = [];
          for (const anel of simples) {
            const c = recortarAnel(anel, celula);
            // O externo sumiu: nada deste polígono entra nesta célula.
            if (!c.length && cortados.length === 0) break;
            if (c.length >= 3) cortados.push(c);
          }
          if (!cortados.length) continue;
          // Um pedaço de célula pode ser uma lasca: ele não some do dado, mas
          // não vale um triângulo. O limiar é mais frouxo que o da feição
          // inteira porque a lasca pertence a algo que já foi julgado grande.
          if (Math.abs(areaAssinada(cortados[0])) <= minArea * 0.1) continue;

          const malha = triangular(cortados);
          if (!malha) continue;
          // Os anéis que vão para o binário são os NORMALIZADOS, os mesmos a
          // que os índices se referem. Ver triangular().
          const area = areaKm2(malha.aneis[0]);
          const ancora = polylabel(malha.aneis.map((a) => a.map((q) => [q[0], q[1]])), passo / 64);
          const i_ = poligonos.length;
          poligonos.push({ classe: bruto.classe, aneis: malha.aneis, indices: malha.indices, area, ancora: [ancora[0], ancora[1]] });

          // O RÓTULO VAI NO MAIOR PEDAÇO, e só nele. O parque atravessa a
          // grade e sai em até 64 pedaços; nomear cada um escreveria "Parque
          // Nacional do Jaú" sessenta e quatro vezes em cima de si mesmo.
          if (bruto.nome) {
            const k = `${bruto.classe}|${bruto.nome}`;
            const antes = nomeados.get(k);
            if (!antes || area > antes.area) nomeados.set(k, { area, i: i_, nome: bruto.nome });
          }
        }
      }
    }

    // Rótulo só para o que ocupa uma fatia visível do tile: abaixo de 0,15% da
    // área dele o nome é maior que a mancha, e vira ruído.
    const areaDoTile = lado * lado * 111.32 * 111.32 * Math.cos(((sul + norte) / 2 * Math.PI) / 180);
    const rotulos = [...nomeados.values()]
      .filter((r) => r.area > areaDoTile * 0.0015)
      .sort((a, b) => b.area - a.area)
      .slice(0, 48)
      .map((r) => [r.i, r.nome]);

    let vertices = 0, triangulos = 0;
    for (const p of poligonos) {
      for (const a of p.aneis) vertices += a.length;
      triangulos += p.indices.length / 3;
    }
    return empacotarAreas(poligonos, {
      z: Number(z), poligonos: poligonos.length, vertices, triangulos,
      celulas, mercator: m, rotulos,
      // Quantas feições a fonte tinha, contra quantas couberam: é o número que
      // diz se o orçamento está apertado demais num lugar real.
      feicoesNaFonte: simplificados.length, feicoesNoTile: escolhidos.length,
      versao: idx.versao, fonte: "OpenStreetMap via OpenFreeMap (OpenMapTiles)",
    });
  });
}
