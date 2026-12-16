// src/ordemDesenho.ts
// -----------------------------------------------------------------------------
// A PILHA DE DESENHO DO GLOBO, num lugar só.
// -----------------------------------------------------------------------------
// Quase todas as camadas do globo desenham sobre a MESMA esfera, com
// `depthTest: false`. Isso é deliberado — elas são cascas concêntricas a
// milésimos de raio de distância, e deixar o teste de profundidade decidir
// produziria cintilação (z-fighting) em vez de sobreposição. O preço é que a
// ORDEM DE DESENHO passa a ser a única coisa que decide quem fica na frente.
//
// Com os números espalhados por três arquivos, a ordem virou acidente. Aqui
// eles ficam juntos, e `test/ordem-desenho.mjs` afirma as relações que
// importam — não os valores, que podem mudar, mas o fato de imagem ficar
// abaixo de vento e vento abaixo da análise.
//
// -----------------------------------------------------------------------------
// A ARMADILHA DO `renderOrder` NUM `Group`
// -----------------------------------------------------------------------------
// `renderOrder` num objeto comum ordena aquele objeto. `renderOrder` num
// `Group` NÃO é herdado pelos filhos: ele vira `groupOrder`, e o comparador do
// three.js é
//
//     groupOrder primeiro; só em caso de empate, renderOrder
//
// Ou seja, um grupo com `renderOrder = 3` põe TUDO que está dentro dele acima
// de TUDO que está fora e não pertence a grupo nenhum — inclusive de um objeto
// solto com `renderOrder = 5`.
//
// Foi exatamente o que aconteceu quando a pirâmide de tiles nasceu: o grupo
// dela ficou com 3, e os tiles de satélite passaram a ser desenhados POR CIMA
// das partículas de vento, que estão soltas na cena com 5. O vento sumia atrás
// da imagem ao ligar as duas camadas — e nada no código parecia errado, porque
// 5 é maior que 3.
//
// A regra que segue daqui: GRUPO só recebe ordem quando a intenção é
// justamente "tudo isto acima de tudo aquilo". Para a malha 3D é o caso, e por
// isso `MALHA` é declarado como ordem de GRUPO. Para a pirâmide não é: os
// tiles precisam se ordenar ENTRE SI e ficar no mesmo balde que as outras
// cascas, então o grupo dela fica em zero e quem carrega a ordem é cada tile.
// -----------------------------------------------------------------------------

export const ORDEM = {
  /**
   * O LIMBO da atmosfera. Ver src/globo/atmosfera.ts.
   *
   * Negativo porque ele é a única casca que fica ATRÁS de todas as outras: é
   * uma esfera maior que o planeta, desenhada pelas faces de trás, e o que se
   * vê dela é só o anel que sobra ao redor do disco. Ela é o único objeto desta
   * pilha que respeita o teste de profundidade contra o globo — é assim que a
   * metade da frente some por trás do planeta opaco.
   */
  ATMOSFERA: -1,

  /** a esfera do globe.gl, com teste de profundidade de verdade */
  BASE: 0,

  /**
   * O MAPA DE BASE POR TILES (Sentinel-2 ou OpenStreetMap), nível a nível.
   * Acima da esfera e ABAIXO de qualquer camada de dado: a base é o chão, e a
   * imagem de satélite do dia escolhida pelo usuário continua por cima dela.
   * Treze níveis a 0,1 cabem entre BASE (0) e IMAGEM (2).
   */
  MAPA_BASE: 0.5,
  MAPA_BASE_PASSO: 0.1,

  /** a textura única do mundo inteiro — o piso da imagem */
  IMAGEM: 2,

  /**
   * Os tiles da pirâmide, empilhados por nível: o mais fino desenha por cima
   * do mais grosso. O passo é pequeno de propósito, para os sete níveis
   * caberem inteiros entre IMAGEM e ISOBARAS.
   */
  TILE_BASE: 2.1,
  TILE_PASSO: 0.05,

  /**
   * ÁREA: unidade de conservação, terra indígena, mancha urbana, cobertura.
   *
   * Acima de todo tile de imagem -- `ordemDoTile(NIVEL_MAX = 7)` dá 2,45 -- e
   * ABAIXO das linhas. A ordem entre as duas não é indiferente: o preenchimento
   * de área é translúcido, e com ele por cima a costa e a rodovia ficariam
   * tingidas de verde ou de âmbar dentro de um parque. Linha é referência, e
   * referência não muda de cor por causa do que ela atravessa.
   *
   * O passo por nível é pequeno (0,002) para os treze níveis caberem entre
   * AREAS e FRONTEIRAS: 2,5 + 13 × 0,002 = 2,526 < 2,6.
   */
  AREAS: 2.5,
  AREAS_PASSO: 0.002,

  /**
   * FRONTEIRAS: costa, limites internacionais e divisas estaduais.
   *
   * Acima de todos os tiles de imagem e abaixo das isóbaras. A camada anterior
   * não tinha lugar nesta pilha — ela era desenhada pelo three-globe como
   * polígono, fora do controle deste arquivo. Ver src/fronteiras.ts.
   */
  FRONTEIRAS: 2.6,

  /** linhas de contorno: acima da imagem, abaixo do que se move */
  ISOBARAS: 3,

  CORRENTES: 4,
  VENTO: 5,

  /**
   * A MALHA 3D é ordem de GRUPO, e é a única que é.
   *
   * Ela não é uma casca sobre a esfera: é uma superfície levantada acima dela,
   * e desenha com teste de profundidade LIGADO. Tem que vir depois de todo o
   * resto — se uma casca com `depthTest: false` for desenhada depois, ela pinta
   * por cima de um relevo que está fisicamente na frente.
   */
  MALHA: 6,
} as const;

/** Ordem de um tile do nível `z`. Mais fino, mais na frente. */
export function ordemDoMapaBase(z: number): number {
  return ORDEM.MAPA_BASE + Math.max(0, z) * ORDEM.MAPA_BASE_PASSO;
}

export function ordemDoTile(z: number): number {
  return ORDEM.TILE_BASE + Math.max(0, z) * ORDEM.TILE_PASSO;
}
