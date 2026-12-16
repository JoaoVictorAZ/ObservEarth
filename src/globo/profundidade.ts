// src/globo/profundidade.ts
// -----------------------------------------------------------------------------
// OS PLANOS DE CORTE, E POR QUE ELES PISCAVAM O PLANETA INTEIRO
// -----------------------------------------------------------------------------
// Relato de 23/09/2026: "a camada de tiles pisca toda vez que movo o globo,
// mesmo sem filtro nenhum". Medido no navegador, com o globo de raio 100:
//
//     near = 0,05      far = 125.000      razao = 2.500.000
//
// O buffer de profundidade tem 24 bits e nao e logaritmico (medido:
// DEPTH_BITS 24, logarithmicDepthBuffer false). Com esses planos, o menor
// degrau de profundidade que ele distingue a uma distancia z do olho e
//
//     dz = z^2 * (far - near) / (far * near * 2^bits)
//
// e o tile do mapa de base flutua apenas 0,02 a 0,033 unidade acima da esfera
// (elevacao 1 + 0,0002 + z*0,00001, com raio 100). Comparando:
//
//     altitude 4,0   z = 400   dz = 0,191   -> 8x MAIOR que a separacao
//     altitude 1,6   z = 160   dz = 0,031   -> 1,3x maior  (a vista de abertura)
//     altitude 0,6   z =  60   dz = 0,0043  -> resolve, com folga de 5,6x
//
// Ou seja: da vista de abertura para tras, a esfera e o tile eram o MESMO
// numero para o buffer, e qual dos dois ganhava cada pixel mudava a cada
// movimento da camera. E exatamente o que se ve como cintilacao.
//
// O `near` fixo em 0,05 e o culpado, e ele e fixo por um motivo legitimo: a
// camera precisa poder encostar no chao para a base de 10 m valer a pena.
// So que "poder encostar" nao obriga a manter o plano colado quando a camera
// esta a 400 unidades de distancia.
//
// A CORRECAO e fazer o plano acompanhar a camera: ele so precisa ficar aquem
// da coisa mais proxima que se pode ver. Isso NAO e recorte de cena -- nada
// deixa de ser desenhado; o que muda e a distribuicao da precisao.
// -----------------------------------------------------------------------------

/** Bits do buffer de profundidade, medidos no contexto do navegador. */
export const BITS_DE_PROFUNDIDADE = 24;

/**
 * O menor degrau de profundidade distinguivel a uma distancia z do olho.
 *
 * Sai da derivada da profundidade em espaco de janela: o mapeamento e
 * hiperbolico, entao a precisao cai com o QUADRADO da distancia e cresce
 * linearmente com `near`.
 */
export function degrauDeProfundidade(
  z: number, near: number, far: number, bits = BITS_DE_PROFUNDIDADE,
): number {
  return (z * z * (far - near)) / (far * near * 2 ** bits);
}

/**
 * Onde o fundo da cena acaba, em raios do globo.
 *
 * Medido percorrendo a cena: a esfera de estrelas do three-globe tem 500
 * raios. O `far` precisa alcanca-la a partir da camera, e nada alem disso.
 */
export const RAIOS_ATE_O_FUNDO = 510;

/**
 * Os planos de corte para esta camera.
 *
 * `teto` e a coisa mais proxima que a camera pode enxergar: a casca da
 * atmosfera (1,08 raio) ou, com a malha 3D levantada, o teto dela -- o que
 * for maior. O `near` fica na METADE do vao entre a camera e esse teto, o que
 * deixa margem para qualquer coisa que se aproxime sem cortar nada.
 *
 * Quando a camera esta DENTRO do teto (encostada no chao, com a atmosfera em
 * volta), o vao e negativo e o plano volta a ser colado -- e ali ele pode
 * ser, porque a distancia ao chao tambem e pequena e a precisao sobra.
 */
export function planoDeCorte(dist: number, raio: number, teto: number, topoDasCascas = raio) {
  const vao = dist - teto;
  // PERTO DO CHÃO O PISO DO NEAR CORTAVA AS CASCAS. (27/09/2026) O piso era
  // 1e-4 raio (64 m) e, com o chão da câmera a ~1 km e as cascas a ~900 m
  // (globo/cascas.ts), a camada logo abaixo da câmera ficava ANTES do near:
  // as estradas sob a câmera sumiam, medido na bancada (câmera a 0,02,
  // estradas a 0,011 acima da esfera, near 0,01). O piso agora é metade do
  // vão até a casca mais alta, com 1e-6 raio (6 m) de mínimo.
  const vaoCascas = dist - topoDasCascas;
  const near = vao > 0 ? Math.max(raio * 1e-4, vao * 0.5) : Math.max(raio * 1e-6, vaoCascas * 0.5);
  return { near, far: dist + raio * RAIOS_ATE_O_FUNDO };
}
