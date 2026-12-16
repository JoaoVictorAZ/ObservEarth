// test/vento-janela.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/vento-janela.mjs
//
// O VENTO NO GLOBO, EM DOIS DEFEITOS DA MESMA CAPTURA. (23/09/2026)
//
//   1. A 0,35 raio a partícula virava um retângulo azul do tamanho de uma
//      cidade, e enterrava a imagem Sentinel-2. Causa: a textura de rastro
//      cobre 360×180 graus e a vista cobria 37 — cada texel ampliado 28 vezes.
//      O mapa plano já tinha a janela de simulação desde 22/09; o globo não, e
//      o comentário de `setJanela` ainda registrava isso como intencional.
//
//   2. Mais perto ainda, o rastro desenha detalhe que o dado NÃO TEM: o GFS
//      entrega 0,25 grau. Não é caso de janela — é caso de calar.
//
// As duas contas são pura trigonometria e moram fora do motor de propósito:
// decisão que muda o que se vê tem que ser mensurável sem GPU.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { janelaDaCalota, mudouBastante } from "../src/projecao.ts";
import { fatorDeResolucao, CELULAS_MINIMAS, CELULAS_CHEIAS } from "../src/globo/vento.ts";
import { calotaVisivel } from "../src/calota.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

/** A vista do globo nas condições da captura: fov 50, janela 1440×900. */
const vistaEm = (alt, lat = -23.55, lng = -46.63) =>
  calotaVisivel(lat, lng, alt, 50, 1440 / 900);
const janelaEm = (alt, lat, lng) => {
  const v = vistaEm(alt, lat, lng);
  return janelaDaCalota(v.latSul, v.latNorte, (v.lngOeste + v.lngLeste) / 2, v.larguraGraus);
};

console.log("\na janela de simulação no globo");

ok("LONGE a janela é o mundo inteiro: recortar não traria nada", () => {
  // A 1,6 raio a calota já é de 68 graus e a largura satura em 360 — abaixo
  // disso o recorte só acrescentaria conta e um limpar de rastro.
  const j = janelaEm(1.6);
  assert.equal(j.w, 1, "a janela deixou de cobrir o mundo em x no zoom afastado");
});

ok("PERTO a janela encolhe junto com a vista", () => {
  // Medido: a 0,35 raio a vista tem 37,4 graus. Com a folga de 15%, a janela
  // fica em 0,1196 do mundo em x — um ganho de 8,4x de resolução de rastro.
  const v = vistaEm(0.35);
  assert.ok(Math.abs(v.larguraGraus - 37.4) < 0.2, `largura ${v.larguraGraus}`);
  const j = janelaEm(0.35);
  assert.ok(Math.abs(1 / j.w - 8.4) < 0.2, `ganho ${(1 / j.w).toFixed(2)}x, esperado 8,4x`);
  // Em y o ganho e menor porque o fov do three e VERTICAL: a calota tem
  // 19,6 graus de altura contra 37,4 de largura. Medido: h = 0,1251.
  assert.ok(Math.abs(j.h - 0.1251) < 1e-3, `altura ${j.h}`);
});

ok("a janela CENTRA no que se olha, e não no equador", () => {
  // y global cresce para o sul: São Paulo (-23,55) fica abaixo da metade.
  const j = janelaEm(0.35);
  const centroY = j.y + j.h / 2;
  assert.ok(Math.abs(centroY - (90 + 23.55) / 180) < 1e-6, `centro em ${centroY}`);
});

ok("O ANTIMERIDIANO não parte a janela: ela dá a volta", () => {
  // Olhando Fiji (179,5 leste) a janela começa a leste de 180 e termina a
  // oeste. x é sempre trazido para [0,1) e quem costura é o fract do shader.
  const j = janelaEm(0.35, -17, 179.5);
  assert.ok(j.x >= 0 && j.x < 1, `x fora de [0,1): ${j.x}`);
  assert.ok(j.x + j.w > 1, "a janela de Fiji deveria atravessar a emenda");
});

ok("o polo não empurra a janela para fora do mundo", () => {
  // Sem a trava, uma vista sobre o polo pediria y negativo e a simulação
  // andaria fora da textura.
  for (const lat of [89.9, -89.9]) {
    const j = janelaEm(0.05, lat, 0);
    assert.ok(j.y >= 0 && j.y + j.h <= 1 + 1e-9, `lat ${lat}: y=${j.y} h=${j.h}`);
  }
});

ok("um passo de roda NÃO rejanela: rastro apagado é tela piscando", () => {
  // O limiar é o mesmo do mapa plano. Entre 0,35 e 0,34 de altitude a vista
  // muda 2% — longe dos 25% que justificam pagar o apagamento.
  assert.equal(mudouBastante(janelaEm(0.35), janelaEm(0.34)), false);
  assert.equal(mudouBastante(janelaEm(0.35), janelaEm(0.1)), true, "um zoom de verdade tem que rejanelar");
});

console.log("\naté onde o campo ainda tem o que dizer");

ok("o limite é de AMOSTRAGEM, e não de gosto", () => {
  assert.equal(CELULAS_MINIMAS, 2, "Nyquist: menos de duas células é gradiente, não estrutura");
  assert.equal(CELULAS_CHEIAS, 8, "oito células dão quatro estruturas, o mínimo para ler um padrão");
});

ok("o GFS 0,25 grau se apaga entre 2,0 e 0,5 grau de vista", () => {
  const f = (g) => fatorDeResolucao(g, 1440);
  assert.equal(f(2.0), 1, "em 2 graus ainda há 8 células: é daqui para baixo que apaga");
  assert.ok(f(1.9) < 1, "abaixo de 2 graus tem que começar a apagar");
  assert.equal(f(0.5), 0, "em 0,5 grau restam 2 células: acabou");
  assert.ok(f(1.0) > 0 && f(1.0) < 1, `no meio tem que estar no meio: ${f(1.0)}`);
  assert.equal(f(37.4), 1, "a 0,35 raio o campo tem 150 células e não se apaga nada");
});

ok("A GRADE É LIDA, não suposta: o recuo de 3 graus cala antes", () => {
  // Quando o servidor cai para 3 graus a grade tem 120 colunas, e a mesma
  // contagem de células acontece numa vista 12x mais larga.
  assert.ok(fatorDeResolucao(12, 120) < fatorDeResolucao(12, 1440),
    "grade grossa tem que se apagar antes que grade fina");
  assert.equal(fatorDeResolucao(24, 120), 1, "8 células de 3 graus são 24 graus de vista: ainda inteiro");
  assert.equal(fatorDeResolucao(6, 120), 0, "2 células de 3 graus são 6 graus de vista: acabou");
});

ok("as altitudes medidas do globo, para não voltar a discutir de memória", () => {
  // Busca binária sobre calotaVisivel, fov 50, aspecto 16/10.
  const alt = (alvo) => { let lo = 1e-4, hi = 1;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (vistaEm(m).larguraGraus > alvo) hi = m; else lo = m; }
    return (lo + hi) / 2; };
  assert.ok(Math.abs(alt(2.0) - 0.0213) < 5e-4, `2 graus em ${alt(2.0).toFixed(4)}`);
  assert.ok(Math.abs(alt(0.5) - 0.0054) < 5e-4, `0,5 grau em ${alt(0.5).toFixed(4)}`);
});

ok("sem campo o fator não inventa: fica inteiro", () => {
  // nx = 0 é "ainda não chegou". Apagar o vento aí seria indistinguível de um
  // defeito para quem acabou de ligar a camada.
  assert.equal(fatorDeResolucao(1, 0), 1);
  assert.equal(fatorDeResolucao(0, 1440), 1);
});

console.log("\nprecisao da posicao da particula");

/** O menor passo representavel perto de x, com m bits de mantissa. */
const ulp = (x, m) => 2 ** (Math.floor(Math.log2(Math.abs(x))) - m);

/**
 * O deslocamento de UM QUADRO em UV global, na mesma conta do moveRK2.
 *
 * `uSpeed` 0,12 e o padrao do windGPU; `dt` vai de 1/60 (60 Hz) a 0,05, que e
 * o teto que o step() impoe. `janelaW` e a largura da janela de simulacao.
 */
const passoPorQuadro = (vms, janelaW, dt = 1 / 60, uSpeed = 0.12, lat = 23.5) =>
  ((vms * uSpeed * dt) / (360 * Math.cos((lat * Math.PI) / 180))) * janelaW;

ok("HALF-FLOAT CONGELAVA O CAMPO INTEIRO, e ja congelava antes da janela", () => {
  // 10 bits de mantissa: perto de 0,35 o menor passo representavel e 2,44e-4.
  // Com a velocidade padrao, a 60 Hz e no MUNDO INTEIRO, nem o maximo da
  // escala do campo (40 m/s) chega la: 2,42e-4. Ou seja, o escoamento no globo
  // afastado so existia porque o renderizador estava LENTO -- com dt no teto
  // de 0,05 o jato anda 7,3e-4 e passa. A 60 Hz nao andava nada.
  const meio = ulp(0.35, 10);
  assert.ok(Math.abs(meio - 2.441e-4) < 1e-7, `ULP ${meio}`);
  assert.ok(passoPorQuadro(40, 1) < meio, "a 60 Hz nem 40 m/s devia se mexer em half-float");
  assert.ok(passoPorQuadro(40, 1, 0.05) > meio, "a 20 Hz o jato andava, e era so ele");
  // E com a janela de 0,1 raio (0,0307) some de vez: medido, 2,23e-5 para o
  // jato no quadro mais longo -- 11 vezes abaixo do menor passo representavel.
  assert.ok(meio / passoPorQuadro(40, 0.0307, 0.05) > 10,
    "a janela deveria deixar ate o jato uma ordem de grandeza abaixo do representavel");
});

ok("em float de 32 bits sobra ate no PIOR caso", () => {
  // Pior caso: brisa de 2 m/s, janela mais fechada, quadro mais curto.
  const meio = ulp(0.35, 23);
  const pior = passoPorQuadro(2, 0.0307);
  assert.ok(pior / meio > 10, `sobra de apenas ${(pior / meio).toFixed(0)}x`);
  // E a taxa de quadros deixa de decidir se o vento existe.
  assert.ok(passoPorQuadro(2, 0.0307, 1 / 60) > meio && passoPorQuadro(2, 1, 0.05) > meio);
});

ok("e o alvo de posicao declara float, com recuo registrado", () => {
  const src = readFileSync(new URL("../src/windGPU.ts", import.meta.url), "utf8");
  const bloco = src.slice(src.indexOf("const podeFloat"), src.indexOf("this.pos = ["));
  assert.ok(/EXT_color_buffer_float/.test(bloco), "a verificacao da extensao sumiu");
  assert.ok(/type: podeFloat \? THREE\.FloatType : THREE\.HalfFloatType/.test(bloco),
    "a posicao voltou a ser guardada em half-float");
  assert.ok(/console\.warn/.test(bloco), "o recuo para half-float voltou a ser silencioso");
});


console.log("\nquem exibe o rastro tem que saber da janela");

ok("O PLANO DO VENTO NO MAPA 2D nao pode esticar a textura pelo mundo", () => {
  // O defeito irmao (23/09/2026): criarRaster faz um PlaneGeometry do mundo
  // inteiro (MUNDO_W x MUNDO_H) e VENTO_FRAG lia uMap direto do uv dele. Desde
  // 22/09 a textura de rastro so cobre a janela -- entao ela vinha sendo
  // ampliada 32x a 6,1 graus de vista, e cada particula virava uma mancha azul
  // de ~50 px POR CIMA da imagem de 10 m. E no lugar errado, o que e pior.
  const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  const frag = mapa.slice(mapa.indexOf("const VENTO_FRAG"), mapa.indexOf("export ", mapa.indexOf("const VENTO_FRAG")));
  assert.ok(/uniform vec4 uJanela/.test(frag), "o shader do vento 2D voltou a ignorar a janela");
  assert.ok(/fract\(uvMundo\.x - uJanela\.x\) \/ uJanela\.z/.test(frag),
    "a costura do antimeridiano saiu da conta");
  assert.ok(/discard/.test(frag.slice(frag.indexOf("uJanela.w"))), "o fora-da-janela voltou a ser desenhado");
});

ok("e os dois campos do mapa 2D recebem a janela, nao so o vento", () => {
  // As correntes usam O MESMO VENTO_FRAG. Sem o uniforme elas herdariam a
  // conta nova com a janela zerada e sumiriam da tela.
  const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  const laco = mapa.slice(mapa.indexOf("private atualizarJanelaVento"), mapa.indexOf("flyTo(lat"));
  assert.ok(/\[this\.windGPU, this\.vento\]/.test(laco) && /\[this\.currentGPU, this\.correntes\]/.test(laco),
    "o laco deixou de cobrir os dois campos");
  assert.ok(/uJanela/.test(laco), "a janela parou de chegar ao material que exibe");
  assert.equal((mapa.match(/uJanela: \{ value: new THREE\.Vector4/g) ?? []).length, 2,
    "os dois materiais precisam nascer com a janela em vigor");
});

ok("no GLOBO a mesma regra, e nos dois campos", () => {
  const globo = readFileSync(new URL("../src/globe.ts", import.meta.url), "utf8");
  const laco = globo.slice(globo.indexOf("private atualizarJanelaDoVento"), globo.indexOf("private tickImagery"));
  assert.ok(/\[this\.windGPU, this\.windMat\]/.test(laco) && /\[this\.currentGPU, this\.currentMat\]/.test(laco),
    "o globo deixou de cobrir os dois campos");
  // A GUARDA MUDOU EM 23/09/2026, e o motivo esta em test/vento-calota.mjs.
  //
  // Era `mudouBastante`, herdado do mapa plano: "o centro andou 35% da
  // janela". Numa esfera dava para girar 59 graus antes de disparar, e metade
  // do planeta ficava sem vento. Agora a decisao inteira mora em
  // globo/janelaVento.ts e devolve a MESMA REFERENCIA quando nao ha o que
  // trocar -- o que este teste passa a exigir.
  assert.ok(/janelaDeSimulacao\(/.test(laco),
    "o globo deixou de usar a decisao de globo/janelaVento.ts");
  assert.ok(/if \(nova === this\.janelaVento\) return;/.test(laco),
    "o globo voltou a rejanelar em todo quadro, e o rastro pisca");
});



console.log("\na semente do sorteio das partículas");

ok("O RELÓGIO NÃO ENTRA MAIS NO HASH, e essa era a causa da deriva", () => {
  // Relato de 25/09/2026: "quanto mais tempo com a camada de vento aberta,
  // mais juntas as partículas ficam, deixando lacunas de polo a polo em
  // linhas". Medido no navegador, pelo pior desvio de uma coluna de longitude
  // em relação à média, com o relógio da simulação:
  //
  //     13 s -> 18%     134 s -> 52%     255 s -> 69%     617 s -> 134%
  //
  // A partícula vive de 2,7 a 4,5 s e renasce sorteada: o equilíbrio deveria
  // chegar em segundos. O que mudava sem parar era a ENTRADA do sorteio -- o
  // relógio ia direto para dentro do hash, e aos 617 s o argumento do seno
  // passava de 4,6e5 radianos, faixa em que a redução de argumento da GPU
  // perde precisão. Hash correlacionado em longitude é uma risca de polo a polo.
  const src = readFileSync(new URL("../src/windGPU.ts", import.meta.url), "utf8");
  const atualiza = src.slice(src.indexOf("float hash(vec2 p)"), src.indexOf("const FADE_FRAG"));
  assert.ok(!/uTime/.test(atualiza), "o relógio voltou para dentro do sorteio");
  assert.ok(!/\bsin\s*\(/.test(atualiza.slice(0, atualiza.indexOf("void main"))),
    "o hash voltou a depender de sin() de um número grande");
  assert.ok(/uSemente/.test(atualiza), "a semente por quadro sumiu");
});

ok("a semente é limitada por construção, e o argumento do hash com ela", () => {
  const src = readFileSync(new URL("../src/windGPU.ts", import.meta.url), "utf8");
  assert.ok(/this\.semente = \(this\.semente \* 1103515245 \+ 12345\) % 2147483648/.test(src),
    "o gerador congruente linear mudou de forma");
  assert.ok(/uSemente\.value = this\.semente \/ 2147483648/.test(src),
    "a semente deixou de ser normalizada para [0,1)");
  // Com a semente em [0,1), o maior argumento que o hash recebe é a soma dos
  // coeficientes: 71,9 (vUv) + 41 (semente) + 3,7·5 (tentativa) = 131,4.
  const coefs = [...src.matchAll(/hash\(vUv \* ([\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(coefs.length >= 3 && Math.max(...coefs) < 100, `coeficiente de vUv alto: ${coefs}`);
  const sementes = [...src.matchAll(/uSemente \* ([\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(sementes.length >= 4 && Math.max(...sementes) < 100, `coeficiente de semente alto: ${sementes}`);
});

/** O mesmo hash sem seno do shader, para medir a uniformidade sem GPU. */
const hashSemSeno = (x, y) => {
  const f = (v) => v - Math.floor(v);
  let p = [f(x * 0.1031), f(y * 0.1031), f(x * 0.1031)];
  const d = p[0] * (p[1] + 33.33) + p[1] * (p[2] + 33.33) + p[2] * (p[0] + 33.33);
  p = [p[0] + d, p[1] + d, p[2] + d];
  return f((p[0] + p[1]) * p[2]);
};

ok("e ele continua uniforme para QUALQUER semente da faixa", () => {
  // O defeito antigo aparecia com o tempo; este teste percorre a faixa inteira
  // de semente de uma vez, em vez de esperar dez minutos.
  for (const semente of [0, 0.1, 0.37, 0.5, 0.9999]) {
    const caixas = new Array(20).fill(0);
    let n = 0;
    for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) {
      const v = hashSemSeno((i / 64) * 13.3 + semente * 29, (j / 64) * 71.9 - semente * 41);
      caixas[Math.min(19, Math.floor(v * 20))]++; n++;
    }
    const media = n / 20;
    const pior = Math.max(...caixas.map((c) => Math.abs(c - media) / media));
    assert.ok(pior < 0.35, `semente ${semente}: pior caixa a ${(pior * 100).toFixed(0)}% da média`);
  }
});

console.log(`\n  ${n} verificações da janela e do limite do vento\n`);
