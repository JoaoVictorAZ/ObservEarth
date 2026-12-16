// test/render-contextos.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/render-contextos.mjs
//
// E6.1 — "um contexto WebGL2 gerido para essas superfícies simultâneas;
// reabrir painéis não cria contextos adicionais".
// E6.2/E6.6 — superfície coberta não desenha; diagnóstico agregado num lugar.
//
// O teste central é de CONTAGEM, e a contagem é a única forma de afirmar o
// critério: "um contexto por superfície" não é uma propriedade que se veja
// olhando a tela. O defeito que ela pega é assintomático até o décimo sexto
// empréstimo, quando o navegador simplesmente nega — e aí o sintoma é
// `Cannot read properties of null (reading 'precision')`, que não menciona
// contexto nem superfície.
//
// Não há WebGL aqui: o que se verifica é o REGISTRO, que é quem promete o
// número. O renderer de verdade depende de navegador e está fora do alcance
// desta suíte; a parte que dá para provar sem GPU é provada sem GPU.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

// O módulo de contextos toca `document` ao criar canvas; o de quadros não toca
// em nada. São testados de formas diferentes por isso, e não por descuido.
const { inscreverSuperficie, deveDesenhar, contarQuadro, suspenderSuperficie,
  definirAbaOculta, instantaneoDeQuadros, esquecerSuperficies } =
  await import("../src/render/quadro.ts");

const fonte = (caminho) => readFileSync(new URL(caminho, import.meta.url), "utf8");

console.log("\nsuperfície coberta não desenha");

ok("o padrão é desenhar", () => {
  esquecerSuperficies();
  const baixa = inscreverSuperficie("mapa");
  assert.equal(deveDesenhar("mapa"), true);
  contarQuadro("mapa", 4);
  assert.equal(instantaneoDeQuadros().superficies[0].quadros, 1);
  baixa();
});

ok("suspensa por cobertura, o laço pula e o motivo fica registrado", () => {
  // O motivo não é enfeite: "suspensa" sem causa é indistinguível de travada, e
  // a pergunta do diagnóstico é sempre "por que o mapa parou?".
  esquecerSuperficies();
  const baixa = inscreverSuperficie("mapa");
  suspenderSuperficie("mapa", true, "o painel do bloco 3D está por cima");
  assert.equal(deveDesenhar("mapa"), false);
  assert.equal(deveDesenhar("mapa"), false);
  const s = instantaneoDeQuadros().superficies[0];
  assert.equal(s.pulados, 2);
  assert.equal(s.quadros, 0, "desenhou coberta");
  assert.match(s.motivo, /bloco/);
  suspenderSuperficie("mapa", false);
  assert.equal(deveDesenhar("mapa"), true);
  assert.equal(instantaneoDeQuadros().superficies[0].motivo, "", "o motivo ficou pendurado");
  baixa();
});

ok("a aba oculta suspende todas de uma vez", () => {
  esquecerSuperficies();
  const a = inscreverSuperficie("globo"), b = inscreverSuperficie("bloco");
  definirAbaOculta(true);
  assert.equal(deveDesenhar("globo"), false);
  assert.equal(deveDesenhar("bloco"), false);
  definirAbaOculta(false);
  assert.equal(deveDesenhar("globo"), true);
  a(); b();
});

ok("superfície não inscrita ainda obedece à aba", () => {
  // O caminho que uma superfície percorre antes de se inscrever, e depois de
  // dar baixa. Desenhar numa aba oculta ali seria trabalho puro igual.
  esquecerSuperficies();
  definirAbaOculta(true);
  assert.equal(deveDesenhar("bloco-tiles"), false);
  definirAbaOculta(false);
  assert.equal(deveDesenhar("bloco-tiles"), true);
});

console.log("\num contexto por superfície, e ele não é recriado");

ok("as quatro superfícies perguntam antes de desenhar", () => {
  // Verificação de fonte, e é a única possível sem navegador: o laço de cada
  // superfície é o que tem que fazer a pergunta, e nenhum teste sem GPU chega
  // até ele. Frágil contra reescrita, forte contra o que de fato acontece —
  // alguém acrescentar uma superfície nova e esquecer.
  const casos = [
    ["../src/mapa2d.ts", "mapa"],
    ["../src/bloco/cena.ts", "bloco"],
    ["../src/terrain/adapters/tiledScene.ts", "bloco-tiles"],
  ];
  for (const [caminho, nome] of casos) {
    const texto = fonte(caminho);
    assert.ok(texto.includes(`deveDesenhar('${nome}')`) || texto.includes(`deveDesenhar("${nome}")`),
      `${caminho} não pergunta se deve desenhar`);
  }
  // O globo é o caso diferente: o laço é do globe.gl e não é nosso (D1), então
  // a suspensão passa por `pauseAnimation` em vez de uma pergunta no laço.
  const viewport = fonte("../src/components/globe/GlobeViewport.tsx");
  // A CONDIÇÃO FICOU MAIS ESTREITA em 26/09/2026, e de propósito: era
  // `blocoAberto` puro, que parava o globo mesmo com 72% do mapa à vista
  // (medido: painel de 740×499 numa janela de 1440×900). Agora só para quando
  // a janela de fato tapa -- ver src/render/cobertura.ts e test/cobertura.mjs.
  assert.ok(/const ceder = blocoAberto && blocoTapa/.test(viewport),
    "a decisão de ceder a placa deixou de medir a cobertura");
  assert.ok(/setPausado\(gpuOcupada \|\| ceder\)/.test(viewport),
    "o globo não é pausado quando o bloco cobre a vista");
  assert.ok(/suspenderSuperficie\([^)]*ceder/.test(viewport),
    "a superfície voltou a ser suspensa sem medir a cobertura");
});

ok("nenhuma superfície constrói o próprio WebGLRenderer", () => {
  // O defeito da E6.1 em uma linha: cada `new THREE.WebGLRenderer` fora do
  // registro é um contexto que o navegador conta e que ninguém devolve.
  // POR LINHA, PULANDO COMENTÁRIO. A varredura do arquivo inteiro acusa a
  // própria nota que explica a regra — foi assim que a checagem de parameter
  // property nasceu ruidosa, e ensinar a ignorar o aviso é pior que não tê-lo.
  for (const caminho of ["../src/mapa2d.ts", "../src/globe.ts", "../src/bloco/cena.ts",
    "../src/terrain/adapters/tiledScene.ts"]) {
    const culpadas = fonte(caminho).split("\n")
      .filter(l => !l.trimStart().startsWith("//") && !l.trimStart().startsWith("*"))
      .filter(l => /new\s+THREE\.WebGLRenderer/.test(l));
    assert.deepEqual(culpadas, [],
      `${caminho} voltou a criar o próprio renderer — um contexto por montagem`);
  }
  const contextos = fonte("../src/render/contextos.ts");
  assert.ok(/new THREE\.WebGLRenderer\(\{\s*canvas: telaDaSuperficie/.test(contextos.replace(/\s+/g, " ")),
    "o registro precisa construir sobre o canvas permanente");
});

ok("o globo recebe o canvas permanente, que é quem guarda o contexto", () => {
  // A D1 apurou que `rendererConfig` não é injeção de renderer, e continua
  // certa. Mas quem é dono do contexto é o canvas: um canvas tem no máximo um,
  // `getContext` repetido devolve o mesmo, e `canvas` é opção aceita pelo
  // construtor do renderer — para onde `rendererConfig` é repassado inteiro.
  const globo = fonte("../src/globe.ts");
  assert.ok(/rendererConfig:\s*\{\s*canvas:\s*telaDaSuperficie\('globo'\)/.test(globo),
    "o globe.gl voltou a criar contexto próprio a cada montagem");
  const trob = "../node_modules/three-render-objects/dist/three-render-objects.mjs";
  let lib = "";
  try { lib = fonte(trob); } catch { lib = ""; }
  if (lib) {
    // A premissa que sustenta a reutilização: a biblioteca descarta o renderer
    // e NÃO força a perda do contexto. Se uma versão nova passar a forçar, o
    // canvas permanente deixa de ajudar — e é melhor saber aqui.
    const destrutor = lib.slice(lib.indexOf("_destructor:"), lib.indexOf("_destructor:") + 600);
    assert.ok(!/forceContextLoss/.test(destrutor),
      "three-render-objects passou a forçar perda de contexto; o canvas permanente não basta mais");
  }
});

console.log("\nestado de empréstimo: o renderer compartilhado não carrega sobra");

ok("cada tomador declara a própria densidade de pixels", () => {
  // O bloco por grade e o bloco por tiles tomam o MESMO renderer permanente, e
  // densidade é estado do renderer. O de tiles desenha em 1 por decisão de
  // orçamento; se ele cravasse isso por fora, o próximo tomador herdaria a
  // sobra e apareceria borrado -- sem nada no código dele explicando por quê.
  const cena = fonte("../src/terrain/adapters/tiledScene.ts");
  assert.ok(/tomarRenderizador\(this,'bloco',\{pixelRatio:1/.test(cena.replace(/\s+/g, "")),
    "o bloco por tiles não declara a densidade no empréstimo");
  const soltos = cena.split("\n")
    .filter(l => !l.trimStart().startsWith("//"))
    .filter(l => /renderer\.setPixelRatio/.test(l));
  assert.deepEqual(soltos, [], "sobrou setPixelRatio fora do empréstimo");

  const registro = fonte("../src/render/contextos.ts");
  assert.ok(/r\.setPixelRatio\(opcoes\.pixelRatio \?\?/.test(registro),
    "o registro precisa reaplicar a densidade a cada empréstimo, e não só na criação");
});

console.log(`\n  ${n} verificacoes de contexto e quadro\n`);
