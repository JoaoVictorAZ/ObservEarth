// server/campoTiles.js
// -----------------------------------------------------------------------------
// O CAMPO DO GFS EM TILES QUE ACOMPANHAM O ZOOM. (15/10/2026)
// -----------------------------------------------------------------------------
// Relato de 15/10: "vejo as ruas de perto, mas a camada de tempo continua uma
// superposição global, sem acompanhar a área do zoom".
//
// O campo ia para o globo como UMA imagem de 1.440 x 721 pintada numa esfera
// de 128 x 64 segmentos, na casca CASCA.imagem. Duas coisas erradas de perto:
//
//   1. A ESFERA. Cada segmento tem 2,8 graus, e a corda de um segmento desse
//      tamanho afunda 1,9 km abaixo da esfera -- quatro vezes a altura da
//      própria casca. Com a câmera a poucos km, a imagem do campo está
//      fisicamente abaixo do chão, e a paralaxe a puxa para o centro da tela:
//      ao aproximar, ela parece encolher em vez de acompanhar.
//   2. A COR. Pintada por célula de 0,25 grau e esticada pela GPU, a borda de
//      uma classe (chuva, WBGT) vira uma escada borrada de 28 km por degrau.
//
// Aqui o campo vira uma pirâmide de tiles do MESMO dado: cada pixel do tile
// lê o valor por interpolação bicúbica da grade (Catmull-Rom, limitada ao
// intervalo dos vizinhos para não inventar extremo) e é PINTADO no próprio
// pixel, pela mesma regra do PNG global (pintarValor em fields.js). A borda
// de classe sai lisa na resolução da tela, e o tile é uma placa pequena, sem
// corda afundando.
//
// O QUE ISTO NÃO FAZ: não cria informação. O dado continua sendo 0,25 grau
// (~28 km). A interpolação decide como desenhar ENTRE os pontos medidos, e a
// legenda diz isso.
//
// Custo de rede: zero por tile. A grade é baixada uma vez por campo, data e
// hora (gradeDoCampo) e compartilhada com o PNG global.
// -----------------------------------------------------------------------------

import { extrairValores, pintarValor } from "./fields.js";
import { encodePNG } from "./png.js";

/**
 * Nível máximo: 16, ~1,2 m por pixel -- o mesmo da imagem de base de perto.
 *
 * Não é detalhe do DADO (ele tem 28 km); é a resolução em que a borda de
 * classe é DESENHADA. A primeira versão parava no 8 (~300 m por pixel), e a
 * bancada mostrou o efeito: a 38 km de altitude o tile já era ampliado 5x, e
 * a borda da faixa de chuva virava escada (cap/campo, 15/10/2026). Cada tile
 * custa o mesmo para pintar em qualquer nível, e a vista pede 20 a 40 deles.
 */
export const NIVEL_MAX_CAMPO = 16;
export const PX_CAMPO = 256;

// ---- a grade, uma vez por campo/data/hora ------------------------------------

const grades = new Map();          // chave -> Promise<grade>
const TETO_GRADES = 4;             // 4 MB cada (1440 x 721 em Float32)

/**
 * A grade do campo, compartilhada: todos os tiles de uma vista (e o PNG
 * global) pedem a mesma, e só o primeiro pedido vai ao GFS.
 */
export function gradeDoCampo(fetchImpl, id, dateStr, hour, now = new Date()) {
  const chave = `${id}|${dateStr}|${hour}`;
  if (grades.has(chave)) {
    const p = grades.get(chave);
    grades.delete(chave); grades.set(chave, p);     // LRU
    return p;
  }
  const p = extrairValores(fetchImpl, id, dateStr, hour, now);
  grades.set(chave, p);
  p.catch(() => { if (grades.get(chave) === p) grades.delete(chave); });
  while (grades.size > TETO_GRADES) grades.delete(grades.keys().next().value);
  return p;
}

/** Só para teste. */
export function esquecerGrades() { grades.clear(); }

// ---- a interpolação ---------------------------------------------------------

/** Catmull-Rom em t ∈ [0,1] entre p1 e p2. */
function cr(p0, p1, p2, p3, t) {
  return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

/**
 * O valor da grade (ni x nj; coluna 0 em -180, linha 0 em 90; passo 360/ni)
 * no ponto (lng, lat), por bicúbica LIMITADA.
 *
 * Limitada ao mínimo e máximo dos quatro vizinhos imediatos: a Catmull-Rom
 * passa um pouco do intervalo perto de degraus, e isso desenharia, por
 * exemplo, 103% de nuvem ou uma faixa de chuva que não existe em volta de
 * uma célula forte. Com NaN na vizinhança, cai para a bilinear e depois para
 * o vizinho mais próximo -- nunca pinta onde o dado falta.
 */
export function amostrar(values, ni, nj, lng, lat) {
  const passo = 360 / ni;
  const gx = (((lng + 180) % 360) + 360) % 360 / passo;
  const gy = Math.max(0, Math.min(nj - 1, (90 - lat) / passo));
  const x1 = Math.floor(gx), y1 = Math.min(nj - 2, Math.floor(gy));
  const tx = gx - x1, ty = gy - y1;
  const col = (i) => ((i % ni) + ni) % ni;
  const lin = (j) => Math.max(0, Math.min(nj - 1, j));
  const v = (i, j) => values[lin(j) * ni + col(i)];

  const a = v(x1, y1), b = v(x1 + 1, y1), c = v(x1, y1 + 1), d = v(x1 + 1, y1 + 1);
  const quatro = [a, b, c, d];
  const finitos = quatro.filter(Number.isFinite);
  if (finitos.length < 4) {
    if (!finitos.length) return NaN;
    // vizinho mais próximo entre os que existem
    const perto = (tx < 0.5 ? 0 : 1) + (ty < 0.5 ? 0 : 2);
    return Number.isFinite(quatro[perto]) ? quatro[perto] : NaN;
  }
  const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);

  const linhas = [];
  for (let k = -1; k <= 2; k++) {
    const p0 = v(x1 - 1, y1 + k), p1 = v(x1, y1 + k), p2 = v(x1 + 1, y1 + k), p3 = v(x1 + 2, y1 + k);
    if (![p0, p1, p2, p3].every(Number.isFinite)) {
      // borda de dado faltando: bilinear, que só usa os quatro de dentro
      return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
    linhas.push(cr(p0, p1, p2, p3, tx));
  }
  const r = cr(linhas[0], linhas[1], linhas[2], linhas[3], ty);
  return Math.max(lo, Math.min(hi, r));
}

// ---- o tile -----------------------------------------------------------------

/** Caixa do tile (z, y, x) da grade do projeto: nível 0 = dois tiles de 180 graus. */
export function caixaDoTileDoCampo(z, y, x) {
  const lado = 180 / 2 ** z;
  return { oeste: -180 + x * lado, norte: 90 - y * lado, lado };
}

/**
 * O PNG do tile. Pixel no CENTRO: (i + 0,5) e (j + 0,5) -- a mesma convenção
 * dos tiles de base, para o campo não escorregar meio pixel em relação a eles.
 */
export function renderizarTileDoCampo(spec, grade, z, y, x, px = PX_CAMPO) {
  const { values, ni, nj } = grade;
  const { oeste, norte, lado } = caixaDoTileDoCampo(z, y, x);
  const rgba = new Uint8Array(px * px * 4);
  let comDado = 0;
  for (let j = 0; j < px; j++) {
    const lat = norte - ((j + 0.5) / px) * lado;
    for (let i = 0; i < px; i++) {
      const lng = oeste + ((i + 0.5) / px) * lado;
      if (pintarValor(spec, amostrar(values, ni, nj, lng, lat), rgba, (j * px + i) * 4)) comDado++;
    }
  }
  return {
    png: encodePNG(rgba, px, px, {
      text: { Comment: "GFS 0,25 grau interpolado (bicubica limitada); o dado nao tem mais detalhe que isso" },
    }),
    comDado,
  };
}

/** O tile está dentro da grade do projeto? */
export function tileDoCampoValido(z, y, x) {
  return Number.isInteger(z) && Number.isInteger(y) && Number.isInteger(x)
    && z >= 0 && z <= NIVEL_MAX_CAMPO && y >= 0 && y < 2 ** z && x >= 0 && x < 2 ** (z + 1);
}
