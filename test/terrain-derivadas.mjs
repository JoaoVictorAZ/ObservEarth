// test/terrain-derivadas.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/terrain-derivadas.mjs
//
// E7.1 — "erros dentro das tolerâncias do algoritmo em planos e superfícies
// analíticas; bordas equivalentes ao cálculo da mesma região sem divisão em
// tiles".
//
// O critério cita SUPERFÍCIE ANALÍTICA de propósito, e é a única forma honesta
// de testar isto: um plano inclinado tem declividade conhecida em todo ponto,
// então a comparação é contra a matemática e não contra uma execução anterior
// do próprio código. Teste que compara um resultado com ele mesmo congela o
// erro junto.
//
// A segunda metade do critério é sobre COSTURA. Calcular a região inteira de
// uma vez e calcular em pedaços com halo tem que dar o mesmo número, célula a
// célula. Se não der, a diferença aparece na tela como uma grade de linhas
// exatamente onde os tiles se encontram — e ninguém associa isso a derivada.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { derivadas, OPCOES_PADRAO } from "../src/terrain/analysis/derivadas.ts";
import { WORLD_METERS } from "../src/terrain/core/spatial.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

/** Passo projetado que dá ~100 m de chão no equador. */
const PASSO = 100;

/**
 * Grade de teste NO EQUADOR, onde metro projetado é metro de chão.
 *
 * A linha do equador é `y = 0` em Mercator; centrar a grade ali torna
 * `cos(lat) ≈ 1` e permite comparar a declividade com o ângulo analítico sem
 * carregar o fator de escala na conta. A latitude entra no seu próprio caso.
 */
function grade(W, H, f, mascara = null, passo = PASSO) {
  const alturas = new Float32Array(W * H), valido = new Uint8Array(W * H).fill(1);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    alturas[j * W + i] = f(i, j);
    if (mascara && mascara(i, j)) valido[j * W + i] = 0;
  }
  return { largura: W, altura: H, halo: 1, alturas, valido,
    passoX: passo, passoY: passo, norteY: (H / 2) * passo };
}

console.log("\nplano inclinado: a declividade é a do cálculo");

ok("rampa de 100 m por 100 m dá 45 graus", () => {
  // z = -x * passo  →  descida constante de 1:1 para leste.
  const d = derivadas(grade(6, 6, (i) => -i * PASSO));
  for (let k = 0; k < d.valido.length; k++) {
    assert.equal(d.valido[k], 1);
    assert.ok(Math.abs(d.declividadeGraus[k] - 45) < 1e-3,
      `declividade ${d.declividadeGraus[k]} em vez de 45`);
  }
});

ok("a declividade acompanha o arco-tangente em várias rampas", () => {
  // O teste anterior passaria com qualquer fórmula que acertasse um ponto.
  for (const queda of [0, 10, 50, 100, 500, 2000]) {
    const esperado = Math.atan(queda / PASSO) * 180 / Math.PI;
    const d = derivadas(grade(5, 5, (i) => -i * queda));
    const meio = d.declividadeGraus[Math.floor(d.valido.length / 2)];
    assert.ok(Math.abs(meio - esperado) < 1e-3,
      `queda de ${queda} m: ${meio.toFixed(4)}° contra ${esperado.toFixed(4)}° do cálculo`);
  }
});

console.log("\norientação: a bússola aponta ladeira abaixo");

ok("as quatro direções cardeais saem certas", () => {
  // O sinal da derivada é onde esta conta sai plausível e errada, então as
  // quatro são conferidas — um erro de sinal acerta duas e inverte as outras.
  const casos = [
    ["desce para LESTE", (i) => -i, 90],
    ["desce para OESTE", (i) => i, 270],
    ["desce para SUL", (_i, j) => -j, 180],   // j cresce para o sul
    ["desce para NORTE", (_i, j) => j, 0],
  ];
  for (const [nome, f, esperado] of casos) {
    const d = derivadas(grade(5, 5, (i, j) => f(i, j) * PASSO));
    const meio = d.orientacaoGraus[Math.floor(d.valido.length / 2)];
    const erro = Math.min(Math.abs(meio - esperado), 360 - Math.abs(meio - esperado));
    assert.ok(erro < 1e-3, `${nome}: bússola ${meio}° em vez de ${esperado}°`);
  }
});

ok("a diagonal fica entre as duas cardeais", () => {
  // Desce para leste E para o sul ao mesmo tempo: sudeste, 135°.
  const d = derivadas(grade(5, 5, (i, j) => -(i + j) * PASSO));
  const meio = d.orientacaoGraus[Math.floor(d.valido.length / 2)];
  assert.ok(Math.abs(meio - 135) < 1e-3, `bússola ${meio}° em vez de 135°`);
});

ok("área plana tem orientação INDEFINIDA, e não norte", () => {
  // O defeito clássico: `atan2(0, 0)` devolve zero, que lido como bússola é
  // norte. Uma planície inteira apontaria para o mesmo lado e a camada
  // mostraria uma estrutura que não existe.
  const d = derivadas(grade(5, 5, () => 700));
  assert.equal(d.planas, d.valido.length, "alguma célula plana ganhou orientação");
  for (const v of d.orientacaoGraus) assert.ok(Number.isNaN(v), `plano devolveu ${v}`);
  for (const v of d.declividadeGraus) assert.equal(v, 0);
});

console.log("\nespaçamento de chão: a latitude não é decoração");

ok("a mesma grade projetada é mais íngreme longe do equador", () => {
  // Em Mercator um metro projetado vale cos(lat) metros de chão. A mesma queda
  // sobre uma distância de chão MENOR é uma encosta mais íngreme -- e ignorar
  // isso subestimaria a declividade em toda parte fora do equador.
  const QUEDA = 20;                       // metros de altitude por célula
  const base = grade(5, 5, (i) => -i * QUEDA);     // passo projetado = PASSO
  const norteY = WORLD_METERS * 0.25;              // ~66° N
  const a = derivadas(base).declividadeGraus[4];   // centro do 3x3 de saída
  const b = derivadas({ ...base, norteY }).declividadeGraus[4];
  // A comparação qualitativa é só a triagem; quem afirma o número é a conta
  // logo abaixo. Um limiar multiplicativo chutado aqui seria mais um número
  // sem argumento.
  assert.ok(b > a, `latitude alta deu ${b.toFixed(2)}° contra ${a.toFixed(2)}° no equador`);

  // E o número tem que BATER com a conta, não só ser maior.
  const y = norteY - PASSO * 2;                    // linha do meio, já com halo
  const v = 0.5 - y / WORLD_METERS;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * v)));
  const chao = PASSO * Math.cos(lat * Math.PI / 180);
  const esperado = Math.atan(QUEDA / chao) * 180 / Math.PI;
  console.log(`      a ${lat.toFixed(1)}°N o chão encolhe para ${chao.toFixed(1)} m`
    + ` e a encosta passa de ${a.toFixed(2)}° para ${b.toFixed(2)}°`);
  assert.ok(Math.abs(b - esperado) < 0.01, `${b.toFixed(4)}° contra ${esperado.toFixed(4)}° do cálculo`);
});

console.log("\nausência de dado não vira número");

ok("um buraco invalida a janela 3x3 inteira, e não a célula só", () => {
  // Calcular com as células que existem devolveria um número que parece medido
  // e não é: a derivada de um buraco tem o valor que a vizinhança escolheu.
  const d = derivadas(grade(7, 7, (i) => -i * 50, (i, j) => i === 3 && j === 3));
  const w = d.largura;
  // A célula central do buraco está em (3,3) da grade com halo → (2,2) da saída.
  for (let j = 1; j <= 3; j++) for (let i = 1; i <= 3; i++) {
    assert.equal(d.valido[j * w + i], 0, `célula (${i},${j}) vizinha do buraco ficou válida`);
  }
  assert.equal(d.semDado, 9, `invalidou ${d.semDado} células em vez das 9 da janela`);
  assert.equal(d.valido[0], 1, "invalidou longe demais");
});

console.log("\nsombreamento: os parâmetros são explícitos");

ok("sol a pino deixa o plano no máximo e a encosta mais escura", () => {
  const aPino = { azimuteGraus: 315, elevacaoGraus: 90, fatorZ: 1 };
  const plano = derivadas({ ...grade(5, 5, () => 100), opcoes: aPino });
  assert.ok(Math.abs(plano.sombreamento[4] - 1) < 1e-6,
    `plano sob sol a pino deu ${plano.sombreamento[4]} em vez de 1`);
  const encosta = derivadas({ ...grade(5, 5, (i) => -i * PASSO), opcoes: aPino });
  assert.ok(encosta.sombreamento[4] < plano.sombreamento[4],
    "encosta sob sol a pino não ficou mais escura que o plano");
});

ok("a encosta que olha para o sol é a mais clara", () => {
  // O azimute é a direção DE ONDE vem a luz; o máximo acontece quando a encosta
  // olha para lá. Com o padrão 315 (noroeste), a encosta que desce para
  // noroeste é a mais iluminada e a que desce para sudeste é a mais escura.
  // Descer para noroeste significa z MAIOR a leste e MAIOR ao sul -- e `j`
  // cresce para o sul. Daí `i + j`, e não `i - j`: com a diagonal trocada as
  // duas encostas caem em sudoeste e nordeste, que estão a 90° do sol e
  // recebem exatamente a MESMA luz. O teste passaria a comparar dois números
  // iguais e não acusaria nada.
  const medir = (f) => derivadas(grade(5, 5, f)).sombreamento[4];
  const noroeste = medir((i, j) => (i + j) * PASSO * 0.5);    // desce a NO
  const sudeste = medir((i, j) => -(i + j) * PASSO * 0.5);    // desce a SE
  assert.ok(noroeste > sudeste,
    `noroeste ${noroeste.toFixed(3)} não ficou mais claro que sudeste ${sudeste.toFixed(3)}`);
  assert.equal(OPCOES_PADRAO.azimuteGraus, 315, "o padrão cartográfico mudou sem aviso");
});

ok("mudar o azimute inverte quem está claro", () => {
  const medir = (f, az) => derivadas({ ...grade(5, 5, f), opcoes: { azimuteGraus: az } }).sombreamento[4];
  const desceSE = (i, j) => -(i + j) * PASSO * 0.5;
  assert.ok(medir(desceSE, 135) > medir(desceSE, 315),
    "a encosta sudeste não clareou com o sol a sudeste");
});

console.log("\nbordas equivalentes: o critério da etapa");

ok("calcular em pedaços com halo dá o MESMO que calcular a região inteira", () => {
  // O teste central da E7.1. Sem halo, cada tile calcularia a borda com dados
  // que não tem -- e a costura apareceria como uma grade de linhas na tela,
  // exatamente onde os tiles se encontram.
  const campo = (i, j) =>
    900 * Math.sin(i / 7) * Math.cos(j / 5) + 200 * Math.sin((i + j) / 3) + 40 * Math.sin(i / 1.7);

  // Região de 16x16 células úteis, calculada de uma vez (com halo de 1 em volta).
  const inteira = derivadas(grade(18, 18, campo));

  // A mesma região em quatro tiles de 8x8, cada um lido COM a sua fileira de
  // halo tirada do mesmo campo — que é o que o backend faz ao ler os vizinhos.
  let piorDecl = 0, piorSombra = 0, piorOrient = 0, comparadas = 0;
  for (const [ox, oy] of [[0, 0], [8, 0], [0, 8], [8, 8]]) {
    const pedaco = derivadas({
      ...grade(10, 10, (i, j) => campo(i + ox, j + oy)),
      // O `norteY` do pedaço tem que ser o da sua PRIMEIRA linha na região, e
      // não o do seu centro: é o que alinha a latitude de cada linha.
      norteY: (18 / 2) * PASSO - oy * PASSO,
    });
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
      const a = (j + oy) * 16 + (i + ox), b = j * 8 + i;
      assert.equal(inteira.valido[a], pedaco.valido[b]);
      piorDecl = Math.max(piorDecl, Math.abs(inteira.declividadeGraus[a] - pedaco.declividadeGraus[b]));
      piorSombra = Math.max(piorSombra, Math.abs(inteira.sombreamento[a] - pedaco.sombreamento[b]));
      const da = inteira.orientacaoGraus[a], db = pedaco.orientacaoGraus[b];
      if (!Number.isNaN(da) || !Number.isNaN(db)) {
        const dif = Math.abs(da - db);
        piorOrient = Math.max(piorOrient, Math.min(dif, 360 - dif));
      }
      comparadas++;
    }
  }
  console.log(`      ${comparadas} células · pior diferença: ${piorDecl.toExponential(1)}° de declividade,`
    + ` ${piorOrient.toExponential(1)}° de orientação, ${piorSombra.toExponential(1)} de sombra`);
  // Tolerância de float32: os dois caminhos fazem as MESMAS contas, então a
  // diferença que sobra é só arredondamento de armazenamento.
  assert.ok(piorDecl < 1e-4, `a costura difere em ${piorDecl}° de declividade`);
  assert.ok(piorOrient < 1e-3, `a costura difere em ${piorOrient}° de orientação`);
  assert.ok(piorSombra < 1e-6, `a costura difere em ${piorSombra} de sombreamento`);
});

console.log("\no exagero do desenho não entra na análise");

ok("fatorZ é 1 por padrão e a declividade não depende do controle de exagero", () => {
  // Se o exagero do desenho vazasse para cá, uma encosta de 30° viraria uma de
  // 70° porque alguém arrastou um deslizador. É a dependência silenciosa que a
  // E7.2 existe para impedir, e o piso dela é este padrão.
  assert.equal(OPCOES_PADRAO.fatorZ, 1);
  const base = derivadas(grade(5, 5, (i) => -i * 50)).declividadeGraus[4];
  const comZ = derivadas({ ...grade(5, 5, (i) => -i * 50), opcoes: { fatorZ: 8 } }).declividadeGraus[4];
  assert.ok(comZ > base, "o fator Z explícito deixou de ter efeito");
  const esperado = Math.atan(8 * 50 / PASSO) * 180 / Math.PI;
  assert.ok(Math.abs(comZ - esperado) < 1e-3, `${comZ}° contra ${esperado}° do cálculo`);
});

console.log(`\n  ${n} verificacoes de derivadas\n`);
