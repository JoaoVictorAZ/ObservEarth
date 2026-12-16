// src/globo/camera.ts
// -----------------------------------------------------------------------------
// A CÂMERA DEIXA DE SER PRESA AO NÚCLEO DA TERRA
// -----------------------------------------------------------------------------
// Pedido de 14/10/2026: "o sistema de zoom e de como a câmera e o planeta estão
// nesse canvas devem ser melhorados para que possamos realizar movimentos mais
// livres e sem estarmos centrados no núcleo da Terra, ou darmos zoom e entrarmos
// dentro da camada da Terra".
//
// São dois problemas distintos, e misturá-los foi o que atrasou a correção
// anterior (23/09, que só mexeu em `minDistance`).
//
// 1. O ALVO DA ÓRBITA. O OrbitControls do globe.gl olha para a origem, sempre.
//    Com o alvo no centro do planeta, girar o mouse gira o planeta inteiro:
//    nunca se olha para o horizonte, nunca se inclina sobre um vale. A vista é
//    sempre de satélite, e a 1 km de altitude isso é inútil -- é justamente
//    onde se quer olhar a encosta de lado.
//
//    A correção é mover o alvo para a SUPERFÍCIE embaixo da câmera à medida
//    que ela desce. Longe, o alvo é o centro e tudo continua como era; perto,
//    o alvo é o chão e a órbita vira uma volta em torno do lugar.
//
// 2. A TRAVA DE ENTRAR NO PLANETA. `minDistance` limita a distância ao CENTRO,
//    e isso só basta enquanto o alvo é o centro. Assim que a órbita passa a ser
//    em torno de um ponto do chão, a câmera pode dar a volta por baixo dele
//    sem nunca violar `minDistance` -- e aparece por dentro da casca.
//
//    A trava que funciona em qualquer orientação é geométrica e não depende do
//    alvo: a câmera é empurrada para fora da esfera depois que os controles
//    terminam, todo quadro.
//
// As duas peças são puras de propósito: decisão que muda o que se vê tem que
// ser mensurável sem GPU. Ver test/camera.mjs.
// -----------------------------------------------------------------------------

import { CHAO_DA_CAMERA } from "./cascas.ts";

export interface Vetor3 { x: number; y: number; z: number }

const comprimento = (v: Vetor3) => Math.hypot(v.x, v.y, v.z);

// -----------------------------------------------------------------------------
// 1. O ALVO DA ÓRBITA
// -----------------------------------------------------------------------------

/**
 * Altitude (em raios) acima da qual o alvo é o centro do planeta.
 *
 * 0,25 raio = ~1.600 km. Dali para cima o planeta cabe inteiro no quadro e
 * orbitar o centro é o que se quer: é a vista de planeta. O valor não é
 * arbitrário -- é a altitude em que a calota visível ainda passa de 50° de
 * raio angular, ou seja, em que ainda se vê "um planeta" e não "um lugar".
 */
export const ALTITUDE_DO_CENTRO = 0.25;

/**
 * Altitude abaixo da qual o alvo é inteiramente a superfície.
 *
 * 0,02 raio = ~127 km. É a altitude em que o recorte de 60 km do bloco 3D
 * ocupa a tela toda, ou seja, em que a vista já é local por definição.
 */
export const ALTITUDE_DO_CHAO = 0.02;

/** Suavização de Hermite, a mesma do smoothstep do GLSL. */
const suave = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

/**
 * Quanto o alvo da órbita já desceu para o chão, de 0 (centro) a 1 (superfície).
 *
 * A transição é gradual porque o salto não é: trocar o alvo de uma vez faz a
 * imagem girar sozinha no quadro em que a troca acontece, e quem está
 * arrastando o mouse lê isso como a mão escorregando.
 */
export function fracaoNoChao(altitude: number): number {
  if (!(altitude > 0)) return 1;
  if (altitude >= ALTITUDE_DO_CENTRO) return 0;
  if (altitude <= ALTITUDE_DO_CHAO) return 1;
  // Em log da altitude: o olho lê zoom em escala multiplicativa, e uma
  // transição linear em altitude concentraria toda a mudança no fim.
  const a = Math.log(altitude), alto = Math.log(ALTITUDE_DO_CENTRO), baixo = Math.log(ALTITUDE_DO_CHAO);
  return suave((alto - a) / (alto - baixo));
}

/**
 * O alvo da órbita para esta posição de câmera.
 *
 * Longe: a origem. Perto: o ponto da superfície na vertical da câmera. Entre
 * os dois, a interpolação de `fracaoNoChao` ao longo do mesmo raio -- o alvo
 * nunca sai da linha que liga o centro à câmera, e por isso a imagem não gira
 * durante a transição.
 */
export function alvoDaOrbita(camera: Vetor3, raio: number, altitude: number): Vetor3 {
  const d = comprimento(camera);
  if (!(d > 0) || !(raio > 0)) return { x: 0, y: 0, z: 0 };
  const f = fracaoNoChao(altitude);
  const escala = (raio * f) / d;
  return { x: camera.x * escala, y: camera.y * escala, z: camera.z * escala };
}

// -----------------------------------------------------------------------------
// 2. A TRAVA GEOMÉTRICA
// -----------------------------------------------------------------------------

/**
 * Folga mínima acima da superfície, em fração do raio.
 *
 * É o MESMO número que a pilha de cascas declara, e não uma cópia: duas
 * constantes para a mesma coisa divergem na primeira vez que uma delas muda.
 * Ver src/globo/cascas.ts, onde ele vive junto das camadas que precisam ficar
 * abaixo dele.
 */
export const FOLGA_DO_CHAO = CHAO_DA_CAMERA;

/**
 * Empurra a câmera para fora do planeta, se ela entrou.
 *
 * Devolve a posição corrigida e se houve correção. A direção é preservada: a
 * câmera sobe pela vertical do lugar onde estava, que é o movimento mínimo e o
 * único que não muda para onde ela olha.
 *
 * `tetoDoDado` é o raio da coisa mais alta desenhada ali -- a malha 3D com
 * exagero chega a 1,5 raio, e entrar por baixo dela mostra o avesso da
 * superfície de análise.
 */
export function empurrarParaFora(camera: Vetor3, raio: number, tetoDoDado = raio) {
  const piso = Math.max(raio, tetoDoDado) * (1 + FOLGA_DO_CHAO);
  const d = comprimento(camera);
  if (d >= piso) return { posicao: camera, corrigiu: false };
  // Câmera exatamente no centro não tem direção; sobe pelo eixo polar, que é
  // arbitrário mas determinístico (e este caso só acontece com dado corrompido).
  if (!(d > 0)) return { posicao: { x: 0, y: piso, z: 0 }, corrigiu: true };
  const k = piso / d;
  return { posicao: { x: camera.x * k, y: camera.y * k, z: camera.z * k }, corrigiu: true };
}

/**
 * O PISO ABSOLUTO: a menor distância ao centro que a câmera pode ocupar.
 *
 * `tetoDoDado` é o raio da coisa mais alta desenhada (a malha 3D com exagero);
 * a folga de 0,4% sobre ele é a que impede ver o avesso da casca de análise.
 */
export function pisoAbsoluto(raio: number, tetoDoDado = raio): number {
  const doChao = raio * (1 + FOLGA_DO_CHAO);
  return tetoDoDado > raio ? Math.max(doChao, tetoDoDado * 1.004) : doChao;
}

/**
 * OS LIMITES DE DOLLY SÃO MEDIDOS A PARTIR DO ALVO, e esquecer isso custou uma
 * rodada inteira (14/10/2026).
 *
 * `minDistance` e `maxDistance` do OrbitControls não limitam a distância ao
 * CENTRO -- limitam a distância ao alvo. Enquanto o alvo era a origem, dava na
 * mesma. No instante em que ele desce para a superfície, a distância
 * câmera–alvo despenca de 106 para 6, o controle a considera abaixo do mínimo
 * e EMPURRA a câmera para 100 + 100,02 = 200 do centro. Medido exatamente
 * assim: altitude pedida 0,01, altitude obtida 1,0002.
 *
 * Com o alvo no raio da câmera, a conversão é uma subtração. Fora disso (a
 * câmera inclinada, orbitando o lugar) a relação deixa de ser linear, e é por
 * isso que o limite de verdade não é este: é `empurrarParaFora`, que é
 * geométrico e não olha o alvo.
 */
export function limitesDeDolly(raioDoAlvo: number, piso: number, teto: number) {
  return {
    min: Math.max(1e-3, piso - raioDoAlvo),
    max: Math.max(1e-2, teto - raioDoAlvo),
  };
}

/**
 * O ponto para onde a câmera OLHA, em latitude e longitude.
 *
 * Com o alvo no centro, é o ponto na vertical da câmera -- e era por isso que
 * bastava a posição dela. Com o alvo no chão, a câmera pode estar inclinada e
 * olhar para um lugar a dezenas de quilômetros de onde está, e é esse lugar
 * que decide quais tiles pedir (`calotaVisivel`). Pedir pelos tiles de baixo
 * da câmera deixaria a frente da vista sem imagem.
 */
export function geoDoAlvo(alvo: Vetor3, camera: Vetor3): { lat: number; lng: number } {
  // Alvo na origem: quem manda é a câmera.
  const v = comprimento(alvo) > 1e-6 ? alvo : camera;
  const d = comprimento(v);
  if (!(d > 0)) return { lat: 0, lng: 0 };
  // A convenção da cena é a do globe.gl: y é o eixo polar, z aponta para o
  // meridiano de Greenwich.
  const lat = (Math.asin(Math.max(-1, Math.min(1, v.y / d))) * 180) / Math.PI;
  const lng = (Math.atan2(v.x, v.z) * 180) / Math.PI;
  return { lat, lng };
}
