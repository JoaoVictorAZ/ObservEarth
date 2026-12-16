// src/globo/cascas.ts
// -----------------------------------------------------------------------------
// AS CASCAS DO GLOBO, NUM LUGAR SÓ, E TODAS ABAIXO DA CÂMERA. (27/09/2026)
// -----------------------------------------------------------------------------
// Cada camada do globo é desenhada numa casca esférica um pouco acima do
// planeta. Os raios estavam espalhados por globe.ts, piramideGlobo.ts e
// marcadores.ts, e ninguém conferia um contra o outro -- nem contra o CHÃO
// DA CÂMERA. Medido nos números de 26/09:
//
//     câmera pode descer até   1,00055 R   (~3,5 km)
//     imagem de satélite       1,001   R   (~6,4 km)   ACIMA da câmera
//     correntes                1,0012  R   (~7,6 km)   ACIMA
//     vento                    1,002   R   (~13 km)    ACIMA
//     fronteiras               1,0025  R   (~16 km)    ACIMA
//     marcadores               1,004   R   (~25 km)    ACIMA
//     isóbaras                 1,014   R   (~89 km)    ACIMA
//
// Com a câmera por baixo de uma casca, ela é vista pelo AVESSO e o descarte de
// face traseira a apaga: aproximar fazia sumir vento, imagem, fronteira e
// ocorrências -- o "o globo não renderiza camadas ao dar zoom" do relato.
//
// A ORDEM agora é declarada e testada (test/globo-cascas.mjs):
//
//     esfera < base < pirâmide < imagem < correntes < vento
//            < estradas < fronteiras < isóbaras < marcadores < chão da câmera
//
// e o chão desce para ~1 km, porque com os planos de corte que seguem a
// câmera (src/globo/profundidade.ts) as cascas podem ficar a dezenas de
// metros umas das outras sem disputar profundidade.
//
// A exceção são as LINHAS de nível grosso (fronteiras e estradas longe do
// chão): um segmento de linha é uma corda, e a corda de um trecho longo passa
// por DENTRO da esfera. Por isso a elevação delas cai com o nível do tile --
// ver elevacaoDeLinha --, e perto do chão, onde a câmera pode chegar, os
// segmentos já são curtos.
// -----------------------------------------------------------------------------

/** Raio 1 + isto: a câmera não desce abaixo. ~1,0 km com raio de 6.371 km. */
export const CHAO_DA_CAMERA = 0.00016;

/** Mapa de base (Sentinel-2): um fio por nível, o fino acima do grosso. */
export const elevacaoDaBase = (z: number) => 1 + 0.00002 + z * 0.000002;
/** Pirâmide de imagem (GIBS). A folga do setor ainda pode subir o tile grosso. */
export const elevacaoDaPiramide = (z: number) => 1 + 0.00005 + z * 0.000003;

export const CASCA = {
  imagem: 1.00008,
  /**
   * ÁREA (unidade de conservação, terra indígena, mancha urbana, cobertura).
   *
   * Entre a imagem e as correntes. O PREENCHIMENTO não precisa deste número —
   * ele desenha sem teste de profundidade, e quem o ordena é renderOrder
   * (ORDEM.AREAS) e quem o esconde do outro lado do planeta é o descarte de
   * face traseira. Quem precisa dele é o CONTORNO, que é linha: linha não tem
   * face, liga o teste de profundidade, e tem que ficar acima da esfera opaca
   * do globo para passar. 1,000095 R são ~600 m, e a corda do segmento de
   * contorno mais longo que a simplificação do servidor deixa passar (uma
   * célula de 0,35°) afunda 4,7·10⁻⁶ R ≈ 30 m — vinte vezes menos.
   *
   * Acima de toda a imagem, inclusive do tile mais fino da pirâmide, que chega
   * a 1,000089 em `elevacaoDaPiramide(13)`. Ver src/areasGlobo.ts.
   */
  areas: 1.000095,
  correntes: 1.00009,
  vento: 1.0001,
  estradas: 1.00011,
  fronteiras: 1.00012,
  isobaras: 1.00013,
  marcadores: 1.00014,
} as const;

/**
 * Elevação de uma camada de LINHAS no nível z do tile.
 *
 * No nível 0 o traço de 110m tem segmentos de graus, e a corda de um segmento
 * de θ radianos afunda θ²/8 do raio -- a 0,25% de folga de antes era isso.
 * Ela cai à metade por nível até a casca da camada; do nível 5 em diante os
 * segmentos são curtos e a casca basta. A câmera só desce abaixo de 0,0025 R
 * (~16 km) com a vista já no nível ~8, onde a linha está na casca baixa.
 */
export function elevacaoDeLinha(casca: number, z: number): number {
  return Math.max(casca, 1 + 0.0025 / 2 ** Math.max(0, z));
}

// -----------------------------------------------------------------------------
// A COMPRESSÃO DAS CASCAS PERTO DO CHÃO. (15/10/2026)
// -----------------------------------------------------------------------------
// Relato de 15/10: "as divisões ficam longe da representação do globo, com um
// efeito estranho de paralaxe". As cascas acima são frações FIXAS do raio, e
// isso só é certo longe: a fronteira a 1,00012 R está 765 m acima da esfera, e
// a imagem de base (nível 13) a 293 m. Um ponto a h acima da imagem, visto de
// H acima dela, aparece H/(H-h) vezes mais longe do centro da tela do que o
// chão que ele marca. Câmera a 2 km da esfera: 1,38 -- a costa desenhada 38%
// mais longe do centro do que a costa da imagem. No chão da câmera (1 km),
// 2,9. E os rótulos eram piores: cidade a 0,004 R (25 km), país a 0,008 R
// (51 km) -- ACIMA da câmera em qualquer vista local.
//
// As cascas existem por dois motivos, e nenhum deles precisa de centenas de
// metros perto do chão: (1) a ordem de desenho com teste de profundidade -- e
// com os planos de corte que seguem a câmera (profundidade.ts) a 2 km de
// altitude o buffer resolve frações de milímetro; (2) a corda de segmento
// longo, que já cai com o nível (elevacaoDeLinha) e perto do chão é de metros.
//
// Então, abaixo de ALTITUDE_DA_COMPRESSAO, a distância de cada casca até a
// imagem de base é multiplicada por fatorDeCasca: a ordem entre as cascas se
// mantém (é uma escala), e a separação mínima entre vizinhas (10^-5 R = 64 m)
// nunca cai abaixo de ~1,3 m. Acima dela nada muda.
//
// MEDIDO na bancada (cap/paralaxe2, Rio, tela de 1.500 x 950): o maior
// desvio entre um vértice de estrada e o ponto da imagem que ele marca caiu
// de 113,7 px para 2,9 px a 3,2 km de altitude, e de 17,1 px para 2,5 px a
// 19 km.
// -----------------------------------------------------------------------------

/** Altitude da câmera (em raios) abaixo da qual as cascas descem. 0,02 R = ~127 km. */
export const ALTITUDE_DA_COMPRESSAO = 0.02;
/** O menor fator: a separação de 64 m entre cascas vizinhas fica em ~1,3 m. */
export const FATOR_MINIMO_DA_COMPRESSAO = 0.02;

/** Quanto da distância casca–base sobra para a câmera a `altitude` raios. */
export function fatorDeCasca(altitude: number): number {
  if (!(altitude > 0)) return FATOR_MINIMO_DA_COMPRESSAO;
  return Math.max(FATOR_MINIMO_DA_COMPRESSAO, Math.min(1, altitude / ALTITUDE_DA_COMPRESSAO));
}

/** O raio relativo da casca comprimida em direção à base. Abaixo da base, não mexe. */
export function raioComprimido(eCamada: number, eBase: number, k: number): number {
  return eCamada <= eBase ? eCamada : eBase + (eCamada - eBase) * k;
}

/**
 * Fração da altitude da câmera que um RÓTULO pode ficar acima da imagem.
 *
 * Rótulo é HTML sobre a tela: ele não disputa profundidade com nada, e a
 * altura dele só serve para o teste de horizonte do globe.gl não o esconder
 * no limbo. 0,5% da altitude: no planeta inteiro (2,5 R) são 0,0125 R, mais
 * que os 0,004-0,008 de antes, que continuam valendo; a 19 km, 96 m.
 */
export const ROTULO_POR_ALTITUDE = 0.005;

/** A altura do rótulo acima da esfera, em raios: na imagem de base, mais um fio. */
export function alturaDoRotulo(alturaPedida: number, altitude: number, eBase: number): number {
  return Math.max(0, eBase - 1) + Math.min(alturaPedida, ROTULO_POR_ALTITUDE * Math.max(0, altitude));
}
