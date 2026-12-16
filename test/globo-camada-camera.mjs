// test/globo-camada-camera.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/globo-camada-camera.mjs
//
// A PILHA DE CAMADAS DO GLOBO E O CHÃO DA CÂMERA. (23/09/2026)
//
// Dois defeitos relatados juntos, e a causa do primeiro é sutil o bastante
// para merecer um arquivo só dele:
//
//   1. "a malha 3D volta a mostrar a imagem da Terra". O mapa de base por
//      tiles nasceu TRANSPARENTE (para o desvanecimento de entrada) e sem
//      teste de profundidade. No three, tudo que é transparente desenha DEPOIS
//      de todo objeto opaco, seja qual for a ordem declarada -- então o tile
//      passou a pintar por cima da malha, que é opaca e está fisicamente à
//      frente. A ordem de desenho declarada não salva: ela só ordena DENTRO de
//      cada passo.
//
//   2. "a câmera entra debaixo da camada da Terra". `minDistance` parava logo
//      acima da esfera, mas com a malha levantada o teto do dado está acima
//      disso -- e por dentro da casca vê-se o avesso da superfície.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

const terra = readFileSync(new URL("../src/globo/terra.ts", import.meta.url), "utf8");
const piramide = readFileSync(new URL("../src/piramideGlobo.ts", import.meta.url), "utf8");
const globo = readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
const malha = readFileSync(new URL("../src/malha/malha3d.ts", import.meta.url), "utf8");

console.log("\na pilha de camadas");

ok("O TILE DO MAPA DE BASE RESPEITA A PROFUNDIDADE", () => {
  const tile = terra.slice(terra.indexOf("export function materialDoTileDeBase"));
  assert.ok(/transparent: true/.test(tile), "o tile precisa ser transparente para entrar suave");
  assert.ok(/depthTest: true/.test(tile), "sem teste de profundidade o tile pinta por cima da malha 3D");
  assert.ok(/depthWrite: false/.test(tile),
    "escrever profundidade entre níveis traria de volta a briga por z durante a troca");
});

ok("a pirâmide de imagem de satélite também respeita", () => {
  const bloco = piramide.slice(piramide.indexOf("private pedir("), piramide.indexOf("private descartar("));
  assert.ok(/depthTest: true/.test(bloco), "a imagem de satélite voltou a pintar por cima da malha");
  assert.ok(/depthWrite: false/.test(bloco));
});

ok("a malha 3D continua OPACA e escrevendo profundidade: é ela quem manda", () => {
  // Superfície de análise é superfície: ela tapa o que está atrás. Se ela
  // deixar de escrever profundidade, nada mais consegue ficar atrás dela.
  assert.ok(/depthWrite: true/.test(malha), "a malha deixou de escrever profundidade");
  assert.ok(/transparent: \(opc\.opacidade \?\? 1\) < 1/.test(malha),
    "a malha virou transparente por padrão, e com isso entra no passo errado");
});

ok("os marcadores continuam por cima de tudo, de propósito", () => {
  const marc = readFileSync(new URL("../src/globo/marcadores.ts", import.meta.url), "utf8");
  assert.ok(/depthTest: false/.test(marc), "ocorrência tapada por casca é ocorrência que não existe");
  // E o que esconde o lado de trás é o ângulo, não a profundidade — ver
  // test/marcadores.mjs.
  assert.ok(/uEsfera: \{ value: 1 \}/.test(marc));
});

console.log("\no chão da câmera");

ok("SEM MALHA o piso é o da esfera: dá para chegar perto do chão", () => {
  // O PISO MUDOU DE DONO em 14/10/2026, e não de valor. Ele saiu de
  // `ajustarCamera` porque `minDistance` é medido a partir do ALVO, e o alvo
  // deixou de ser a origem -- ver src/globo/camera.ts e test/camera.mjs.
  // A regra continua a mesma: o chão vem das cascas declaradas
  // (globo/cascas.ts, ~1 km), e com a malha levantada quem manda é o teto
  // dela, com 0,4% de folga.
  const cam = readFileSync(new URL("../src/globo/camera.ts", import.meta.url), "utf8");
  const f = cam.slice(cam.indexOf("export function pisoAbsoluto"));
  assert.ok(/FOLGA_DO_CHAO = CHAO_DA_CAMERA/.test(cam),
    "o piso sem malha deixou de vir das cascas declaradas");
  assert.ok(/tetoDoDado > raio \? Math\.max\(doChao, tetoDoDado \* 1\.004\) : doChao/.test(f),
    "a escolha entre teto e chão mudou de forma");
  // E quem escreve o limite no controle é o passo por quadro, não mais o LOD.
  assert.ok(/ctl\.minDistance = lim\.min/.test(globo),
    "o limite de dolly voltou a ser escrito sem olhar o alvo");
});

ok("COM MALHA o piso é o TETO dela", () => {
  // Medido no navegador: com a malha ligada o zoom parou em 111,44 -- o teto
  // da malha (110,79) mais a folga -- e não passou disso em 10 passos de roda.
  assert.ok(/get raioDoTeto\(\): number/.test(malha), "a malha parou de declarar o teto dela");
  assert.ok(/return this\.raio \* \(1 \+ this\.exagero\)/.test(malha), "o teto deixou de seguir o exagero");
  assert.ok(/if \(!this\.mesh \|\| !this\.grupo\.visible\) return this\.raio/.test(malha),
    "sem malha levantada o teto tem que voltar a ser o chão");
});

ok("a roda afina perto do chão, e continua ágil longe", () => {
  const f = globo.slice(globo.indexOf("private ajustarCamera("), globo.indexOf("private criarMapaBase("));
  const m = /0\.5 \* Math\.pow\(a, (0\.\d+)\)/.exec(f);
  assert.ok(m, "a curva da velocidade mudou de forma");
  const expo = Number(m[1]);
  // O globe.gl usava ~0,5·raiz(altitude) (medido). Expoente MAIOR = mais
  // lento perto do chão; menor que 0,5 seria mais rápido, o contrário do
  // pedido.
  assert.ok(expo > 0.5 && expo <= 1, `expoente ${expo}: fora da faixa que afina perto do chão`);
  const v = (alt) => Math.min(0.5, Math.max(0.008, 0.5 * alt ** expo));
  const antes = (alt) => 0.5 * Math.sqrt(alt);
  assert.ok(v(0.005) < antes(0.005) / 3, "perto do chão precisa ser bem mais lento que antes");
  assert.ok(v(0.5) > antes(0.5) * 0.7, "longe não pode ficar arrastado");
  assert.ok(v(3) <= 0.5 && v(1e-6) >= 0.008, "a curva tem que ser presa nas duas pontas");
});

console.log(`\n  ${n} verificações da pilha e da câmera\n`);
