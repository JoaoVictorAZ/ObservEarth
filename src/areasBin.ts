// src/areasBin.ts
// -----------------------------------------------------------------------------
// O BINÁRIO DE ÁREA, do lado do navegador, e a DECISÃO DE PINTURA.
// -----------------------------------------------------------------------------
// O `docs/PLANO-OSM.md` fechou o item 4 do §7 com uma dependência que não era
// de código: "precisa de triangulação (earcut), de um formato binário novo e de
// uma DECISÃO DE PINTURA sobre o terreno (preenchimento translúcido? borda?
// padrão?)". Este arquivo é a decisão, e ela é: as três coisas.
//
//   PREENCHIMENTO TRANSLÚCIDO, e fraco. A pele da maquete é Sentinel-2 a 10 m,
//   e ela é o dado mais caro que está na tela. Uma área opaca a apagaria: o
//   usuário deixaria de ver a floresta para ver um retângulo verde dizendo
//   "floresta". O preenchimento TINGE o chão; não o substitui.
//
//   CONTORNO, mais forte que o preenchimento. É o contorno que faz um polígono
//   ser lido como limite, e não como mancha. Sem ele, duas unidades de
//   conservação vizinhas da mesma classe viram uma só.
//
//   NADA DE PADRÃO (hachura, pontilhado). Padrão em tela de globo precisa de
//   coordenada de textura estável sob zoom, e sob rotação ele cintila. A
//   distinção entre classes é feita por MATIZ, que é o canal que sobrevive à
//   translucidez.
//
// -----------------------------------------------------------------------------
// POR QUE O MATIZ É ESTE
// -----------------------------------------------------------------------------
// A escolha não é estética; é de convenção cartográfica, porque uma cor que
// contraria o que o leitor já espera custa uma legenda a cada olhada:
//
//   verde      conservação — e a SATURAÇÃO cresce com o grau de proteção, que
//              é a divisão do SNUC (proteção integral acima de uso sustentável)
//   âmbar/ocre terra indígena — é a cor das cartas da FUNAI e do IBGE
//   cinza-lilás mancha urbana — cidade lê como cinza em toda carta topográfica
//   azul       água, e mais opaca que o resto: água real é opaca
//   oliva/trigo campo e agricultura, as cores do que de fato se vê de cima
//   vermelho   militar e mineração: as duas áreas de restrição e impacto
//
// A OPACIDADE é o segundo canal, e ela carrega HIERARQUIA, não categoria: o que
// é assunto da camada (conservação, terra indígena) tinge mais que o que é
// fundo dela (cobertura do solo). Ver `TINTA`.
// -----------------------------------------------------------------------------

/** Os mesmos códigos de server/areas.js (AREA). */
export const AREA = {
  PARQUE_NACIONAL: 20,
  PROTECAO_INTEGRAL: 21,
  USO_SUSTENTAVEL: 22,
  TERRA_INDIGENA: 23,
  PARQUE_URBANO: 24,
  MANCHA_URBANA: 30,
  INDUSTRIA: 31,
  COMERCIO: 32,
  MILITAR: 33,
  MINERACAO: 34,
  INSTITUCIONAL: 35,
  FLORESTA: 40,
  CAMPO: 41,
  AGRICULTURA: 42,
  AREA_UMIDA: 43,
  AGUA: 50,
  RIO: 51,
  // Forma construída. Só existe no nível 13 -- ver NIVEL_MIN_PREDIOS em
  // server/areas.js, onde o número sai da medição e não da escolha.
  PREDIO: 60,
} as const;

export type CodigoDeArea = (typeof AREA)[keyof typeof AREA];

/** RGBA do preenchimento e do contorno de uma classe. Alfa de verdade, não pré-multiplicado. */
export interface Tinta {
  preenche: [number, number, number, number];
  traco: [number, number, number, number];
}

export const TINTA: Record<number, Tinta> = {
  // --- conservação: verde SATURADO, saturando com o grau de proteção -------
  // Duas correções de 14/10/2026, as duas medidas na tela e não no olho:
  //
  //   1. A tinta é declarada em sRGB e convertida para linear na hora de
  //      montar o vértice (ver tintaLinear em src/areasGlobo.ts). Sem isso a
  //      paleta inteira saiu esbranquiçada e as APAs ficaram com a mesma cor
  //      da mancha urbana.
  //
  //   2. O globo desenha com tone mapping ACES, que comprime o claro em
  //      direção ao branco. Então a distinção entre classes mora na CROMA, e
  //      não na luminância: o verde desceu de 0,42 0,90 0,60 para 0,30 0,80
  //      0,46 -- mais escuro e mais verde, porque é o verde que sobrevive.
  // Medido em 14/10/2026 sobre o Cerrado: a primeira paleta usava o verde
  // "natural" (0,16 0,82 0,46 a 0,26) e ele SUMIA. A imagem de base já é verde
  // escuro, e verde translúcido sobre verde escuro não é lido como camada — é
  // lido como uma variação da própria vegetação. A correção não é mais alfa
  // (isso apaga o Sentinel-2); é mais LUMINÂNCIA e um desvio para o ciano, que
  // a paisagem não tem.
  [AREA.PARQUE_NACIONAL]:   { preenche: [0.14, 0.92, 0.48, 0.30], traco: [0.34, 1.00, 0.62, 0.95] },
  [AREA.PROTECAO_INTEGRAL]: { preenche: [0.18, 0.86, 0.46, 0.24], traco: [0.32, 0.96, 0.60, 0.88] },
  [AREA.USO_SUSTENTAVEL]:   { preenche: [0.30, 0.80, 0.46, 0.15], traco: [0.44, 0.92, 0.58, 0.70] },
  // Terra indígena: âmbar. Nunca verde — ela não é unidade de conservação, e
  // pintá-la de verde apagaria a diferença que mais importa neste mapa.
  [AREA.TERRA_INDIGENA]:    { preenche: [1.00, 0.56, 0.12, 0.26], traco: [1.00, 0.72, 0.26, 0.95] },
  [AREA.PARQUE_URBANO]:     { preenche: [0.36, 0.94, 0.50, 0.20], traco: [0.52, 1.00, 0.64, 0.62] },

  // --- uso do solo ---------------------------------------------------------
  [AREA.MANCHA_URBANA]:     { preenche: [0.80, 0.80, 0.96, 0.16], traco: [0.90, 0.90, 1.00, 0.45] },
  [AREA.INDUSTRIA]:         { preenche: [0.78, 0.60, 0.96, 0.17], traco: [0.88, 0.74, 1.00, 0.50] },
  [AREA.COMERCIO]:          { preenche: [0.58, 0.76, 1.00, 0.14], traco: [0.72, 0.86, 1.00, 0.42] },
  [AREA.MILITAR]:           { preenche: [1.00, 0.38, 0.38, 0.18], traco: [1.00, 0.60, 0.56, 0.72] },
  [AREA.MINERACAO]:         { preenche: [0.94, 0.48, 0.24, 0.22], traco: [1.00, 0.66, 0.40, 0.78] },
  [AREA.INSTITUCIONAL]:     { preenche: [0.50, 0.92, 0.96, 0.13], traco: [0.66, 0.98, 1.00, 0.40] },

  // --- cobertura do solo: FUNDO, e o fundo tem que recuar ------------------
  // NÃO É BIOMA. Ver §3.2 do PLANO-OSM: `landcover` é cobertura, e grosseira.
  //
  // O alfa aqui é quase nada, e isso é a decisão central da paleta. Floresta,
  // campo e agricultura são as classes MAIS numerosas (medido: 333 polígonos
  // de `grass|scrub` contra 78 de parque nacional nos mesmos tiles). Com peso
  // visual comparável, elas tingem a tela inteira e afogam justamente o que a
  // camada existe para mostrar. Elas ficam como TEXTURA: dizem que há uma
  // divisão ali, sem disputar a leitura.
  [AREA.FLORESTA]:          { preenche: [0.20, 0.70, 0.36, 0.07], traco: [0.34, 0.80, 0.46, 0.12] },
  [AREA.CAMPO]:             { preenche: [0.76, 0.80, 0.40, 0.06], traco: [0.84, 0.88, 0.50, 0.11] },
  [AREA.AGRICULTURA]:       { preenche: [0.92, 0.80, 0.46, 0.07], traco: [0.96, 0.88, 0.58, 0.13] },
  [AREA.AREA_UMIDA]:        { preenche: [0.32, 0.82, 0.80, 0.12], traco: [0.46, 0.92, 0.90, 0.30] },

  // --- hidrografia: a mais opaca, porque água real é opaca -----------------
  [AREA.AGUA]:              { preenche: [0.26, 0.56, 0.92, 0.34], traco: [0.48, 0.74, 1.00, 0.55] },
  [AREA.RIO]:               { preenche: [0.28, 0.60, 0.96, 0.36], traco: [0.50, 0.78, 1.00, 0.58] },

  // --- forma construída ----------------------------------------------------
  // O PRÉDIO É O ÚNICO DESTA PALETA QUE É QUASE SÓ TRAÇO. (15/10/2026)
  //
  // Ele aparece só no nível 13, onde há centenas na tela ao mesmo tempo. Com
  // preenchimento forte, um quarteirão vira um bloco opaco e a imagem de base
  // some embaixo -- que é o oposto do que se quer num aplicativo de observação
  // da Terra. O que o olho precisa é do CONTORNO: a silhueta diz a forma
  // urbana (quadra fechada, torre isolada, galpão) sem apagar o que está sob
  // ela. O preenchimento entra só para o prédio não virar fio de arame.
  //
  // Cinza quente, e não branco: o branco satura no tone mapping ACES do globo
  // e vira a coisa mais clara da tela, roubando a vez dos marcadores.
  [AREA.PREDIO]:            { preenche: [0.88, 0.86, 0.80, 0.20], traco: [0.96, 0.93, 0.86, 0.70] },
};

/** O nome de uma classe, para legenda e para a sonda. */
export const NOME_DA_CLASSE: Record<number, string> = {
  [AREA.PARQUE_NACIONAL]: "parque nacional",
  [AREA.PROTECAO_INTEGRAL]: "proteção integral",
  [AREA.USO_SUSTENTAVEL]: "uso sustentável",
  [AREA.TERRA_INDIGENA]: "terra indígena",
  [AREA.PARQUE_URBANO]: "parque urbano",
  [AREA.MANCHA_URBANA]: "mancha urbana",
  [AREA.INDUSTRIA]: "industrial",
  [AREA.COMERCIO]: "comercial",
  [AREA.MILITAR]: "área militar",
  [AREA.MINERACAO]: "mineração",
  [AREA.INSTITUCIONAL]: "institucional",
  [AREA.FLORESTA]: "floresta",
  [AREA.CAMPO]: "campo",
  [AREA.AGRICULTURA]: "agricultura",
  [AREA.AREA_UMIDA]: "área úmida",
  [AREA.AGUA]: "água",
  [AREA.RIO]: "rio",
  [AREA.PREDIO]: "prédio",
};

/**
 * As classes agrupadas, na ordem em que a legenda deve mostrá-las.
 *
 * A ordem é de SIGNIFICADO, não alfabética: o que a camada afirma primeiro
 * (quem protege o quê) vem antes do que ela só descreve (o que cresce ali).
 */
export const GRUPOS_DE_AREA: { titulo: string; classes: number[] }[] = [
  { titulo: "Conservação e território", classes: [AREA.PARQUE_NACIONAL, AREA.PROTECAO_INTEGRAL, AREA.USO_SUSTENTAVEL, AREA.TERRA_INDIGENA] },
  { titulo: "Uso do solo", classes: [AREA.MANCHA_URBANA, AREA.INDUSTRIA, AREA.COMERCIO, AREA.MILITAR, AREA.MINERACAO, AREA.INSTITUCIONAL, AREA.PARQUE_URBANO] },
  { titulo: "Cobertura e água", classes: [AREA.FLORESTA, AREA.CAMPO, AREA.AGRICULTURA, AREA.AREA_UMIDA, AREA.AGUA, AREA.RIO] },
  // Sozinho num grupo: ele não é uso do solo nem cobertura, é o que foi
  // construído em cima dos dois. E só existe no zoom mais fechado.
  { titulo: "Forma construída", classes: [AREA.PREDIO] },
];

// -----------------------------------------------------------------------------
// DECODIFICAÇÃO
// -----------------------------------------------------------------------------

export const MAGICA_AREAS = 0x41455241;
export const VERSAO_AREAS = 1;
const CABECALHO = 24;
const al4 = (n: number) => (n + 3) & ~3;

export interface Areas {
  meta: {
    z?: number;
    poligonos?: number;
    vertices?: number;
    triangulos?: number;
    celulas?: number;
    versao?: string;
    fonte?: string;
    feicoesNaFonte?: number;
    feicoesNoTile?: number;
    /** [índice do polígono, nome] — só para o pedaço MAIOR de cada feição nomeada */
    rotulos?: [number, string][];
  };
  poligonos: number;
  vertices: number;
  /** 6 u32 por polígono: vertIni, vertN, idxIni, idxN, anelIni, anelN */
  tabela: Uint32Array;
  /** comprimento de cada anel, em vértices */
  aneis: Uint32Array;
  classes: Uint8Array;
  /** 1 se a aresta que SAI deste vértice existe no dado; 0 se é corte de grade */
  arestas: Uint8Array;
  /** lng, lat do polo de inacessibilidade de cada polígono */
  ancoras: Float32Array;
  /** km² de cada polígono */
  areas: Float32Array;
  coordenadas: Float32Array;
  indices: Uint32Array;
}

/**
 * Lê o tile. Os vetores apontam PARA DENTRO do buffer recebido, sem copiar —
 * é a mesma escolha de `lerFronteiras`, e o que permite mandar as coordenadas
 * direto para um `BufferAttribute`.
 */
export function lerAreas(buf: ArrayBuffer): Areas {
  if (buf.byteLength < CABECALHO) throw new Error("buffer curto demais");
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== MAGICA_AREAS) throw new Error("assinatura não confere");
  const versao = dv.getUint16(4, true);
  if (versao !== VERSAO_AREAS) throw new Error(`versão ${versao} desconhecida`);

  const metaAl = dv.getUint32(8, true);
  const nPol = dv.getUint32(12, true);
  const nVert = dv.getUint32(16, true);
  const nIdx = dv.getUint32(20, true);

  const meta = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buf, CABECALHO, metaAl)).replace(/\0+$/, "") || "{}",
  );

  let off = CABECALHO + metaAl;
  const tabela = new Uint32Array(buf, off, nPol * 6); off += nPol * 24;
  let nAnel = 0;
  for (let i = 0; i < nPol; i++) nAnel += tabela[i * 6 + 5];
  const aneis = new Uint32Array(buf, off, nAnel); off += nAnel * 4;
  const classes = new Uint8Array(buf, off, nPol); off += al4(nPol);
  const arestas = new Uint8Array(buf, off, nVert); off += al4(nVert);
  const ancoras = new Float32Array(buf, off, nPol * 2); off += nPol * 8;
  const areas = new Float32Array(buf, off, nPol); off += nPol * 4;
  const coordenadas = new Float32Array(buf, off, nVert * 2); off += nVert * 8;
  const indices = new Uint32Array(buf, off, nIdx);

  return { meta, poligonos: nPol, vertices: nVert, tabela, aneis, classes, arestas, ancoras, areas, coordenadas, indices };
}

export async function buscarAreas(url: string): Promise<Areas> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return lerAreas(await r.arrayBuffer());
}

/**
 * Quantos segmentos de CONTORNO o tile tem.
 *
 * Só as arestas reais contam. É a diferença entre desenhar o limite do parque e
 * desenhar também as linhas da grade de recorte atravessando o meio dele — ver
 * o cabeçalho de server/areas.js.
 */
export function contarContorno(a: Areas): number {
  let n = 0;
  for (let i = 0; i < a.vertices; i++) if (a.arestas[i]) n++;
  return n;
}

/**
 * O polígono que contém o ponto, ou `null`.
 *
 * Devolve o de MENOR área entre os que contêm: áreas se aninham (um parque
 * urbano dentro de uma APA dentro de uma mancha urbana), e a resposta útil para
 * "o que é isto aqui" é sempre a mais específica.
 *
 * Teste de cruzamento de raio, anel por anel, com o furo invertendo a resposta —
 * que é o mesmo resultado de `@turf/boolean-point-in-polygon` sem a dependência.
 */
export function areaNoPonto(a: Areas, lng: number, lat: number): { i: number; classe: number; area: number } | null {
  let melhor: { i: number; classe: number; area: number } | null = null;
  for (let i = 0; i < a.poligonos; i++) {
    if (melhor && a.areas[i] >= melhor.area) continue;
    const anelIni = a.tabela[i * 6 + 4], anelN = a.tabela[i * 6 + 5];
    let v = a.tabela[i * 6];
    let dentro = false;
    for (let k = 0; k < anelN; k++) {
      const n = a.aneis[anelIni + k];
      if (cruzaAnel(a.coordenadas, v, n, lng, lat)) dentro = !dentro;
      v += n;
    }
    if (dentro) melhor = { i, classe: a.classes[i], area: a.areas[i] };
  }
  return melhor;
}

function cruzaAnel(c: Float32Array, ini: number, n: number, x: number, y: number): boolean {
  let dentro = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = c[(ini + i) * 2], yi = c[(ini + i) * 2 + 1];
    const xj = c[(ini + j) * 2], yj = c[(ini + j) * 2 + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}
