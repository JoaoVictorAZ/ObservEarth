// src/ouvintes.ts
// -----------------------------------------------------------------------------
// OUVINTES QUE MORREM COM O MOTOR. (26/09/2026)
// -----------------------------------------------------------------------------
// Desde a E6.1 o canvas do mapa é PERMANENTE (render/contextos.ts): o mesmo
// elemento volta a cada montagem. E `ligarGestos` pendurava nele sete
// ouvintes por montagem, sem nunca tirá-los. Alternar globo e mapa cinco vezes
// deixava cinco motores mortos respondendo a cada movimento do mouse -- cada
// um chamando o `onHover` que o painel lê, com a vista velha dele. O globo
// fazia o mesmo no contêiner do palco, que também é reaproveitado.
//
// Um AbortController por motor resolve de uma vez: todo ouvinte nasce com o
// sinal dele, e `abort()` no descarte tira todos, inclusive os que alguém
// acrescentar depois sem lembrar de tirar.
// -----------------------------------------------------------------------------

export type Ouvir = <K extends keyof HTMLElementEventMap>(
  tipo: K, fn: (e: HTMLElementEventMap[K]) => void, opc?: AddEventListenerOptions) => void;

export function ouvinteCom(el: HTMLElement, sinal: AbortSignal): Ouvir {
  return (tipo, fn, opc = {}) => el.addEventListener(tipo, fn as EventListener, { ...opc, signal: sinal });
}
