// tools/nitidez.mjs
// -----------------------------------------------------------------------------
// QUANTO DE DETALHE TEM UMA CAPTURA -- para comparar duas sem olhar e achar.
// -----------------------------------------------------------------------------
// "Mudou" nao e a pergunta certa: duas capturas do mesmo lugar sempre mudam um
// pouco. A pergunta e se a imagem ficou mais NITIDA, e isso se mede pela
// energia de alta frequencia -- o |laplaciano| medio da luminancia, a mesma
// medida que o projeto usou para comparar fontes de altitude.
//
//   node tools/nitidez.mjs a.png b.png
//
// Imprime, para cada arquivo, o |laplaciano| medio; e entre os dois, a razao e
// a fracao de pixels que mudaram.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { decodePNG } from '../server/png.js';

const lum = (p) => {
  // decodePNG devolve o campo como `rgba`; o nome `data` e de outra
  // biblioteca e foi o primeiro erro deste arquivo.
  const { width: w, height: h, rgba: data } = p;
  const y = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    y[i] = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
  }
  return { w, h, y };
};

/** |laplaciano| medio, ignorando a borda de 1 px. */
function nitidez({ w, h, y }) {
  let soma = 0, n = 0;
  for (let j = 1; j < h - 1; j++) {
    for (let i = 1; i < w - 1; i++) {
      const k = j * w + i;
      soma += Math.abs(4 * y[k] - y[k - 1] - y[k + 1] - y[k - w] - y[k + w]);
      n++;
    }
  }
  return soma / Math.max(1, n);
}

const [a, b] = process.argv.slice(2);
const la = lum(decodePNG(readFileSync(a)));
const na = nitidez(la);
console.log(`${a}\t|laplaciano| medio ${na.toFixed(3)}`);
if (!b) process.exit(0);

const lb = lum(decodePNG(readFileSync(b)));
const nb = nitidez(lb);
console.log(`${b}\t|laplaciano| medio ${nb.toFixed(3)}`);
console.log(`razao ${(nb / na).toFixed(3)}x`);

if (la.w === lb.w && la.h === lb.h) {
  let mudaram = 0, delta = 0;
  for (let i = 0; i < la.y.length; i++) {
    const d = Math.abs(la.y[i] - lb.y[i]);
    if (d > 4) mudaram++;
    delta += d;
  }
  console.log(`pixels mudaram ${(100 * mudaram / la.y.length).toFixed(2)}%  delta medio ${(delta / la.y.length).toFixed(2)}/255`);
}
