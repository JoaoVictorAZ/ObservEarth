// src/globo/zoomSuave.ts
// -----------------------------------------------------------------------------
// A RODA DO MOUSE NO GLOBO: PASSO PROPORCIONAL À ALTITUDE, E COM FREIO. (26/09/2026)
// -----------------------------------------------------------------------------
// O relato: "o zoom não tem um ease off conforme vou me aproximando".
//
// A causa estava em node_modules/globe.gl: a cada 'change' dos controles ele
// REESCREVE `zoomSpeed = 0,5·√altitude`. O ajuste nosso (ajustarCamera em
// src/globe.ts) era sobrescrito no quadro seguinte -- os dois brigavam, e
// quem ganhava era o do globe.gl. E o dolly do OrbitControls multiplica a
// DISTÂNCIA AO CENTRO da Terra, não a altitude. Perto do chão as duas coisas
// divergem: a 0,001 raio (6,4 km) um clique da roda andava 0,0008 raio
// (5,2 km) -- 80% da altitude num passo só, e sem animação nenhuma.
//
// Aqui a roda é tratada no espaço do LOGARITMO da altitude: cada clique
// multiplica a altitude-alvo pelo mesmo fator, a 6.000 km ou a 3 km. A
// câmera persegue o alvo com decaimento exponencial (~120 ms), que é o
// "freio": ela chega devagar, e cliques seguidos se somam ao alvo em vez de
// saltar. O ponto sob o cursor fica parado, como em qualquer mapa.
// -----------------------------------------------------------------------------

/** Quanto um clique de roda (100 px de deltaY) muda a altitude: ~16%. */
export const FATOR_POR_100PX = 0.15;
/** Constante de tempo da perseguição, em segundos. */
export const TAU_S = 0.12;
/** Um evento sozinho não muda mais que isto em log (trackpad com inércia). */
const LOG_MAX_POR_EVENTO = 0.6;

/** deltaY em pixels, qualquer que seja o `deltaMode` do navegador. */
export function deltaEmPixels(deltaY: number, deltaMode: number): number {
  return deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
}

/** Novo alvo de altitude para um evento de roda. Positivo = afastar. */
export function alvoDaRoda(alvoAtual: number, deltaPx: number, min: number, max: number): number {
  const passo = Math.max(-LOG_MAX_POR_EVENTO, Math.min(LOG_MAX_POR_EVENTO, (deltaPx / 100) * FATOR_POR_100PX));
  return Math.max(min, Math.min(max, alvoAtual * Math.exp(passo)));
}

/**
 * Um passo da perseguição: aproxima `alt` de `alvo` no espaço do log.
 * Devolve `null` quando chegou (diferença abaixo de 0,1%).
 */
export function passoDoZoom(alt: number, alvo: number, dt: number): number | null {
  const la = Math.log(alt), lb = Math.log(alvo);
  if (Math.abs(lb - la) < 1e-3) return null;
  const k = 1 - Math.exp(-Math.max(0, dt) / TAU_S);
  return Math.exp(la + (lb - la) * k);
}

/**
 * O PONTO SOB O CURSOR FICA PARADO.
 *
 * Com a altitude multiplicada por `fator` (novo/antigo), o centro anda na
 * direção do ponto do cursor a fração (1 − fator) do caminho -- a mesma conta
 * de um zoom plano, que numa vista local do globo é a aproximação certa.
 * Longitude pelo caminho curto, atravessando o antimeridiano.
 */
export function puxarParaOCursor(lat: number, lng: number, latC: number, lngC: number, fator: number) {
  const f = 1 - fator;
  let dl = lngC - lng;
  if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
  let novoLng = lng + dl * f;
  if (novoLng > 180) novoLng -= 360; else if (novoLng < -180) novoLng += 360;
  return { lat: Math.max(-89.9, Math.min(89.9, lat + (latC - lat) * f)), lng: novoLng };
}
