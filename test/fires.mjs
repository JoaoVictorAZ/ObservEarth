// test/fires.mjs
// -----------------------------------------------------------------------------
// EFEITO DOS FOCOS DE CALOR (VIIRS 375 m).
//
// Duas coisas aqui podem estar erradas sem gerar nenhum erro:
//
//   1. PALETA NAO MONOTONICA. Se o brilho nao cresce com o FRP, um foco fraco
//      parece mais forte que um intenso. O mapa fica bonito e mente. Foi
//      exatamente o defeito da especificacao original (amarelo no fim fraco da
//      escala), medido abaixo.
//
//   2. ESCALA LINEAR. O FRP varre quatro ordens de grandeza; em escala linear
//      tudo abaixo de 100 MW vira o mesmo ponto invisivel ao lado de um
//      megaincendio. E o padrao da regra 4 do CLAUDE.md: o raro rouba a faixa
//      do frequente.
//
// EM 23/09/2026 a paleta saiu de `src/globe.ts` para `src/marcadores/glifos.ts`,
// junto com o tamanho e a legenda -- uma tabela so para o globo, o mapa plano e
// a regua. Este teste passou a IMPORTAR o modulo em vez de ler o fonte: a
// regra agora e uma funcao pura, e testar a funcao e melhor que testar o texto
// que a descreve.
//
// O TETO DE ANEIS saiu junto: cada foco virou um glifo animado (um sprite), e
// nao ha mais malha de anel para limitar. O que sobrou de selecao -- o
// orcamento por altitude, que e o que impede a regiao aproximada de ficar
// vazia -- continua aqui embaixo.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { corDoFoco, BRASA, marcadorDeFoco } from "../src/marcadores/glifos.ts";

const raiz = dirname(dirname(fileURLToPath(import.meta.url)));
const fonte = readFileSync(join(raiz, "src", "globe.ts"), "utf8");

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };

console.log("\nfocos de calor");

function lerNumero(nome) {
  const m = new RegExp(`${nome}:\\s*([\\d.]+)`).exec(fonte);
  assert.ok(m, `não encontrei ${nome} em src/globe.ts`);
  return Number(m[1]);
}

/** luminância relativa WCAG — o que o olho lê como intensidade */
const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);

// ---------------------------------------------------------------------------
ok("a paleta vem do módulo compartilhado, e cobre quatro ordens de grandeza", () => {
  assert.ok(BRASA.length >= 3, `só ${BRASA.length} paradas`);
  assert.equal(BRASA[0][0], 1);                       // 1 MW: queimada pequena
  assert.ok(BRASA[BRASA.length - 1][0] >= 1000);      // megaincêndio
});

ok("BRILHO CRESCE COM O FRP — sem cair no meio da escala", () => {
  // Este é o teste que reprova a paleta "amarelo -> laranja -> vermelho".
  let anterior = -1, quedas = 0;
  for (let k = 0; k <= 200; k++) {
    const frp = 10 ** (k / 200 * 3.7);                // 1 MW a ~5.000 MW
    const l = lum(corDoFoco(frp));
    if (l < anterior - 1e-6) quedas++;
    anterior = l;
  }
  assert.equal(quedas, 0, `a luminância caiu em ${quedas} pontos da rampa`);
});

ok("foco extremo é claramente mais brilhante que foco fraco", () => {
  const fraco = lum(corDoFoco(3));       // 3 MW, queimada pequena
  const forte = lum(corDoFoco(900));     // 900 MW, megaincêndio
  assert.ok(forte > fraco * 2.5,
    `fraco ${fraco.toFixed(3)} vs forte ${forte.toFixed(3)} — diferença insuficiente`);
});

ok("a ordem da especificação original seria REPROVADA aqui", () => {
  // Guarda de regressão: se alguém reintroduzir amarelo no início da escala,
  // este teste explica por que não pode. Os valores são os da spec.
  const spec = [[0, [255, 224, 102]], [0.35, [255, 157, 60]],
                [0.7, [226, 59, 38]], [1, [255, 217, 232]]];
  let quedas = 0, ant = -1;
  for (let k = 0; k <= 100; k++) {
    const t = k / 100;
    let c = spec[spec.length - 1][1];
    for (let i = 1; i < spec.length; i++) {
      if (t > spec[i][0]) continue;
      const f = (t - spec[i - 1][0]) / (spec[i][0] - spec[i - 1][0]);
      c = [0, 1, 2].map((j) => spec[i - 1][1][j] + (spec[i][1][j] - spec[i - 1][1][j]) * f);
      break;
    }
    const l = lum(c.map((v) => v / 255));
    if (l < ant - 1e-6) quedas++;
    ant = l;
  }
  assert.ok(quedas > 20, `a ordem da spec deveria escurecer bastante, caiu em ${quedas}`);
});

ok("ESCALA LOG mantém legível a queimada pequena ao lado do megaincêndio", () => {
  // Em escala LINEAR, 5 MW contra 1500 MW daria 0,003 do tamanho: invisível.
  const p5 = marcadorDeFoco({ lat: 0, lng: 0, frp: 5 });
  const p1500 = marcadorDeFoco({ lat: 0, lng: 0, frp: 1500 });
  assert.ok(p5.tamanhoPx >= 12, `5 MW virou ${p5.tamanhoPx} px, pequeno demais para ser visto`);
  assert.ok(p1500.tamanhoPx > p5.tamanhoPx * 1.4, "a escala não separa os extremos");
  assert.ok(p1500.tamanhoPx <= 34, "o megaincêndio não pode tomar a tela (CLAUDE.md, regra 4)");
  assert.ok(p1500.fracao > p5.fracao);
});

ok("o marcador do foco é do tipo certo e carrega o número no rótulo", () => {
  const m = marcadorDeFoco({ lat: -10, lng: -50, frp: 240 });
  assert.equal(m.tipo, "fogo");
  assert.match(m.rotulo, /240 MW/);
  assert.ok(m.fase >= 0 && m.fase <= 1, "a fase tem que estar em 0..1 para o tremor não sincronizar");
});

ok("O GLIFO DO FOGO EXISTE no shader compartilhado", () => {
  // Sem ele, o tipo 2 cairia no glifo errado e um foco viraria outra coisa.
  const glsl = readFileSync(join(raiz, "src", "marcadores", "glsl.ts"), "utf8");
  assert.ok(glsl.includes("vec4 glifoFogo("), "o glifo do fogo sumiu");
  assert.ok(/tipo < 2\.5\) g = glifoFogo/.test(glsl), "o código do tipo não aponta mais para o fogo");
});

// ---------------------------------------------------------------------------
// ORÇAMENTO POR ALTITUDE: o que impede a região aproximada de ficar vazia.
// Lido do BLOCO do orçamento, e não por nome solto: `regional` e `local`
// também são degraus de LOD no mesmo arquivo, e a primeira ocorrência era a
// altitude (1,15), não a contagem de focos.
const bloco = /budget:\s*\{([^}]*)\}/.exec(fonte);
assert.ok(bloco, "não encontrei o orçamento de focos em src/globe.ts");
const budget = Object.fromEntries([...bloco[1].matchAll(/(\w+):\s*([\d.]+)/g)].map((m) => [m[1], Number(m[2])]));

ok("o orçamento de focos cresce ao aproximar", () => {
  assert.ok(budget.planetary < budget.regional, "regional tem que caber mais que planetário");
  assert.ok(budget.regional < budget.local, "local tem que caber mais que regional");
  assert.ok(budget.local >= 2000, `teto local de ${budget.local} é baixo para um dia de pico`);
});

ok("SELEÇÃO É LOCAL, e não os N maiores do planeta", () => {
  // O defeito que isto tranca: pegar os mais intensos do mundo deixa uma
  // região de focos pequenos vazia justamente ao aproximar — e a tela afirma
  // "não há queimada aqui", que é falso e crível.
  assert.ok(/selectFires/.test(fonte), "a seleção local sumiu do globo");
  assert.ok(/cameraDirection|dot|hemisf/i.test(fonte), "a seleção deixou de considerar a vista");
});

ok("fonte padrão não é o Suomi NPP (fim em 1º/11/2026) e a fonte é validada", () => {
  const f = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../server/fires.js"), "utf8");
  const padrao = /FONTE_FIRMS_PADRAO = "([A-Z0-9_]+)"/.exec(f)?.[1];
  assert.ok(padrao && !/SNPP/.test(padrao), `padrão ${padrao}`);
  const idx = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../server/index.js"), "utf8");
  assert.match(idx, /FONTES_FIRMS\.includes\(source\)/, "a rota voltou a aceitar qualquer fonte na URL");
});

console.log(`\n  ${n} verificacoes de focos\n`);
