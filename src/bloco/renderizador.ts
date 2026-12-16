// src/bloco/renderizador.ts
// -----------------------------------------------------------------------------
// O renderer do bloco mora agora em `src/render/contextos.ts`. (E6.1)
// -----------------------------------------------------------------------------
// Este arquivo nasceu resolvendo o problema para UMA superfície: o bloco criava
// um contexto WebGL por abertura, e o navegador negava o sétimo. A saída foi um
// renderer permanente.
//
// A E6.1 descobriu que o bloco não era o único — `mapa2d` criava um por
// montagem e o globe.gl outro por construção, e trocar entre globo e mapa
// algumas vezes consumia o orçamento da aba. A solução passou a valer para as
// três superfícies, e por isso mudou de lugar.
//
// O arquivo continua aqui porque o nome descreve o que o bloco precisa, e
// porque reescrever os pontos de chamada não acrescentaria nada.
// -----------------------------------------------------------------------------

export { tomarRenderizador, devolverRenderizador } from '../render/contextos.ts';
