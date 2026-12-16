// src/globo/arrastoDoChao.ts
// -----------------------------------------------------------------------------
// ARRASTAR DE PERTO É PEGAR O CHÃO E PUXAR. (15/10/2026)
// -----------------------------------------------------------------------------
// Relato de 15/10: "de perto, ao arrastar o mapa, ele pisca e volta para o
// mesmo tile, e não me deixa andar". Medido na bancada (cap/arrasto2), a 0,005
// raio sobre o Rio, com um arrasto de 300 px para a esquerda:
//
// 1. Desde 14/10 (src/globo/camera.ts) o alvo da órbita desce para o chão
//    abaixo de 0,25 raio, para permitir inclinar. Com o alvo no chão, o
//    arrasto do OrbitControls GIRA a câmera em volta daquele ponto: a câmera
//    andou 6,6 km de lado e o alvo NÃO SAIU do lugar (-22,9; -43,2). A vista
//    inclina e volta a olhar para o mesmo ponto -- o "volta para o tile".
//    Andar, que é o que o arrasto faz em qualquer mapa, deixou de existir.
// 2. O globe.gl reescreve rotateSpeed = altitude x 0,3 a cada movimento
//    (medido: 0,0015). Feito para girar o PLANETA, isso deixa a volta em torno
//    do alvo quase parada de perto: um arrasto da altura da tela gira 0,5 grau.
// 3. Na mesma bancada, a direção do olhar saltou 11,7 graus num único quadro
//    no fim do arrasto: o giro acumulado chega de uma vez. É o "pisca".
//
// Há ainda um conflito no código, não medido como sintoma: o mesmo ouvinte do
// globe.gl zera o alvo (target = origem) a cada movimento, e o laço do projeto
// o devolve ao chão no quadro seguinte. O ouvinte do projeto agora o devolve
// no mesmo evento, antes de qualquer update ler o alvo errado.
//
// A divisão de gestos passa a ser a de qualquer globo de mapa (Google Earth,
// Cesium): de perto, o botão esquerdo PEGA o ponto do chão sob o cursor e o
// mantém sob o cursor enquanto a mão anda; o direito (ou Ctrl/Shift + esquerdo)
// gira e inclina em volta do lugar, que era o pedido de 14/10.
//
// A conta de "pegar o chão" é uma rotação em torno do CENTRO da Terra: se o
// ponto P_agarrado está agora em P_cursor (o que o raio do cursor encontra),
// girar a câmera pela rotação que leva P_cursor em P_agarrado põe P_agarrado
// sob o cursor. Girar em torno do centro preserva a altitude e, aplicada
// também à âncora da órbita, preserva rumo e inclinação.
//
// Puro de propósito, como camera.ts: ver test/arrasto-do-chao.mjs.
// -----------------------------------------------------------------------------

import type { Vetor3 } from "./camera.ts";

/** Quatérnio unitário [x, y, z, w]. */
export type Quaternio = [number, number, number, number];

const dot = (a: Vetor3, b: Vetor3) => a.x * b.x + a.y * b.y + a.z * b.z;
const norma = (v: Vetor3) => Math.hypot(v.x, v.y, v.z);

/**
 * Onde um raio encontra a esfera de raio `raio` centrada na origem: o primeiro
 * encontro à frente da origem do raio, ou `null` se ele passa ao largo.
 */
export function intersecaoComEsfera(origem: Vetor3, direcao: Vetor3, raio: number): Vetor3 | null {
  const n = norma(direcao);
  if (!(n > 0)) return null;
  const d = { x: direcao.x / n, y: direcao.y / n, z: direcao.z / n };
  const b = dot(origem, d);
  const c = dot(origem, origem) - raio * raio;
  const disc = b * b - c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  // A menor raiz positiva: de fora da esfera é a entrada; de dentro, a saída.
  let t = -b - s;
  if (t < 0) t = -b + s;
  if (t < 0) return null;
  return { x: origem.x + d.x * t, y: origem.y + d.y * t, z: origem.z + d.z * t };
}

/**
 * A rotação de menor arco que leva a direção de `a` à de `b`.
 *
 * Para vetores (quase) opostos o eixo é indeterminado; isso não acontece num
 * arrasto -- os dois pontos estão a poucos graus um do outro --, mas a função
 * devolve uma meia-volta válida em vez de NaN.
 */
export function quaternioEntre(a: Vetor3, b: Vetor3): Quaternio {
  const na = norma(a), nb = norma(b);
  if (!(na > 0) || !(nb > 0)) return [0, 0, 0, 1];
  const ua = { x: a.x / na, y: a.y / na, z: a.z / na };
  const ub = { x: b.x / nb, y: b.y / nb, z: b.z / nb };
  const c = dot(ua, ub);
  if (c < -0.999999) {
    // Meia-volta em torno de qualquer eixo perpendicular a `a`.
    const eixo = Math.abs(ua.x) < 0.9 ? { x: 0, y: -ua.z, z: ua.y } : { x: ua.z, y: 0, z: -ua.x };
    const ne = norma(eixo);
    return [eixo.x / ne, eixo.y / ne, eixo.z / ne, 0];
  }
  const x = ua.y * ub.z - ua.z * ub.y;
  const y = ua.z * ub.x - ua.x * ub.z;
  const z = ua.x * ub.y - ua.y * ub.x;
  const w = 1 + c;
  const n = Math.hypot(x, y, z, w);
  return [x / n, y / n, z / n, w / n];
}

/** Aplica o quatérnio a um vetor. */
export function girar(q: Quaternio, v: Vetor3): Vetor3 {
  const [qx, qy, qz, qw] = q;
  // t = 2 * (q.xyz x v); v' = v + w*t + q.xyz x t
  const tx = 2 * (qy * v.z - qz * v.y);
  const ty = 2 * (qz * v.x - qx * v.z);
  const tz = 2 * (qx * v.y - qy * v.x);
  return {
    x: v.x + qw * tx + (qy * tz - qz * ty),
    y: v.y + qw * ty + (qz * tx - qx * tz),
    z: v.z + qw * tz + (qx * ty - qy * tx),
  };
}

/** Ângulo (rad) e eixo unitário do quatérnio. Eixo arbitrário para a identidade. */
export function eixoEAngulo(q: Quaternio): { eixo: Vetor3; angulo: number } {
  const [x, y, z, w] = q;
  const s = Math.hypot(x, y, z);
  if (s < 1e-12) return { eixo: { x: 0, y: 1, z: 0 }, angulo: 0 };
  return { eixo: { x: x / s, y: y / s, z: z / s }, angulo: 2 * Math.atan2(s, w) };
}

/** Quatérnio de rotação de `angulo` rad em torno de `eixo` (unitário). */
export function deEixoEAngulo(eixo: Vetor3, angulo: number): Quaternio {
  const h = angulo / 2, s = Math.sin(h);
  return [eixo.x * s, eixo.y * s, eixo.z * s, Math.cos(h)];
}

/**
 * Constante de tempo da inércia ao soltar, em segundos.
 *
 * 0,25 s: a velocidade cai a 1/e em um quarto de segundo e some em ~1 s. É a
 * mesma sensação do amortecimento que os controles já davam à vista de
 * planeta (dampingFactor 0,1 a 60 quadros por segundo dá ~0,16 s), um pouco
 * mais longa porque de perto o deslocamento por quadro é menor.
 */
export const TAU_INERCIA_S = 0.25;

/**
 * Velocidade de giro dos controles EM VOLTA DO LUGAR (botão direito, de perto).
 *
 * 0,5: arrastar a altura da tela gira meia volta (o OrbitControls gira
 * 2*pi*dy/altura*rotateSpeed). O globe.gl põe altitude x 0,3, feito para o
 * planeta: a 0,005 raio dá 0,0015, e a mesma mão girava meio grau.
 */
export const ROTACAO_LOCAL = 0.5;

/**
 * Altitude (em raios) abaixo da qual o esquerdo pega o chão. É a mesma de
 * camera.ts acima da qual o alvo é o centro: lá em cima, girar o planeta pelo
 * centro já é andar, e o comportamento antigo continua.
 */
export { ALTITUDE_DO_CENTRO as ALTITUDE_DO_ARRASTO_NO_CHAO } from "./camera.ts";
