// src/render/cobertura.ts
// -----------------------------------------------------------------------------
// O PAINEL COBRE MESMO O QUE ESTÁ ATRÁS?
// -----------------------------------------------------------------------------
// Relato de 26/09/2026: "quando entro na aba 3D o mapa e outros modais somem".
//
// Não somem: PARAM. Ao abrir o recorte 3D, a superfície de trás era suspensa
// inteira, com a justificativa escrita no código de que "o painel cobre a
// vista inteira". Medido no navegador, com a janela em 1440x900: o painel do
// recorte ocupa 740x499, ou seja 28% da área. Os outros 72% continuavam à
// vista e paravam de existir — `quadros: 0`, medido em `instantaneoDeQuadros`.
// Mudar a hora, ligar uma camada, girar o globo: nada respondia até fechar o
// recorte.
//
// Ceder a GPU continua certo QUANDO a premissa vale. Então ela passa a ser
// verificada em vez de suposta.
// -----------------------------------------------------------------------------

export interface Retangulo { x: number; y: number; w: number; h: number }

/**
 * A fração da vista que um retângulo cobre, de 0 a 1.
 *
 * Só a interseção conta: uma janela arrastada para fora da tela cobre menos do
 * que o tamanho dela sugere, e era justamente esse o caso que faltava.
 */
export function fracaoCoberta(r: Retangulo, largura: number, altura: number): number {
  const area = Math.max(0, largura) * Math.max(0, altura);
  if (!(area > 0)) return 0;
  const w = Math.max(0, Math.min(r.x + r.w, largura) - Math.max(r.x, 0));
  const h = Math.max(0, Math.min(r.y + r.h, altura) - Math.max(r.y, 0));
  return (w * h) / area;
}

/**
 * Acima disto não há o que ver atrás, e vale ceder a placa.
 *
 * 0,98 e não 1: a borda arredondada da janela e o meio pixel de um monitor com
 * escala deixam uma franja que não é vista por ninguém. Abaixo disso há mapa
 * de verdade na tela, e mapa na tela tem que continuar vivo.
 */
export const LIMIAR_DE_COBERTURA = 0.98;

/** O retângulo tapa a vista a ponto de o que está atrás poder parar? */
export function tapaAVista(r: Retangulo | null, largura: number, altura: number): boolean {
  if (!r) return false;
  return fracaoCoberta(r, largura, altura) >= LIMIAR_DE_COBERTURA;
}
