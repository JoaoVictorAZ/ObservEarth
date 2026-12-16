// test/terra.mjs
// -----------------------------------------------------------------------------
// O QUE DA SUPERFICIE DA TERRA DA PARA TESTAR SEM UMA GPU
// -----------------------------------------------------------------------------
// O shader em si nao roda aqui. O que roda e a REGRA que ele aplica -- onde
// acaba o dia, onde comeca a noite, quanto dura o crepusculo -- e essa regra
// existe duas vezes: em GLSL, dentro do fragmento, e em JavaScript, para a tela
// poder rotular um ponto. Duas copias da mesma conta com numeros diferentes e
// como um rotulo passa a discordar do pixel.
//
// Este arquivo verifica a copia em JavaScript e, no fim, LE O GLSL para
// confirmar que os dois usam o mesmo uniforme e a mesma funcao.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fracaoDiurna, momentoDe, CREPUSCULO } from "../src/globo/terra.ts";
import { vetorSolar } from "../src/globo/sol.ts";
import { tilesEm } from "../src/tiles.ts";

let n = 0, mal = 0;
const ok = (nome, fn) => {
  try { fn(); n++; console.log("  ok  " + nome); }
  catch (e) { mal++; console.log("  X   " + nome + " :: " + e.message); }
};

console.log("\na banda do crepusculo");

ok("meio-dia e meia-noite sao os extremos exatos", () => {
  assert.equal(fracaoDiurna(1), 1);
  assert.equal(fracaoDiurna(-1), 0);
});

ok("o horizonte geometrico e exatamente meio termo", () => {
  assert.ok(Math.abs(fracaoDiurna(0) - 0.5) < 1e-12, "deu " + fracaoDiurna(0));
});

ok("a transicao e suave, nao um degrau", () => {
  // um degrau daria 0 ou 1 nos dois lados; a borda dura e o defeito que este
  // material existe para eliminar
  const a = fracaoDiurna(CREPUSCULO * 0.5);
  const b = fracaoDiurna(-CREPUSCULO * 0.5);
  assert.ok(a > 0.5 && a < 1, "lado claro deu " + a);
  assert.ok(b > 0 && b < 0.5, "lado escuro deu " + b);
});

ok("a funcao e monotona: mais Sol nunca escurece", () => {
  let ant = -1;
  for (let c = -1; c <= 1.0001; c += 0.01) {
    const v = fracaoDiurna(c);
    assert.ok(v >= ant - 1e-12, "caiu em cos=" + c.toFixed(2));
    ant = v;
  }
});

ok("nunca sai de 0..1", () => {
  for (const c of [-99, -1, 0, 1, 99]) {
    const v = fracaoDiurna(c);
    assert.ok(v >= 0 && v <= 1, `cos ${c} deu ${v}`);
  }
});

console.log("\nrotulos");

ok("os tres momentos caem nos limites declarados", () => {
  assert.equal(momentoDe(0.9), "dia");
  assert.equal(momentoDe(-0.9), "noite");
  assert.equal(momentoDe(0), "crepúsculo");
  assert.equal(momentoDe(CREPUSCULO * 0.99), "crepúsculo");
  assert.equal(momentoDe(CREPUSCULO * 1.01), "dia");
});

// 9 graus abaixo do horizonte fica entre o crepusculo civil (6) e o nautico
// (12), que e onde o ceu de fato passa de claro a escuro.
ok("a largura declarada corresponde a ~9 graus de altura solar", () => {
  const graus = (Math.asin(CREPUSCULO) * 180) / Math.PI;
  assert.ok(graus > 8 && graus < 10, "deu " + graus.toFixed(2) + " grau");
});

console.log("\nligacao com a posicao do Sol");

ok("ao meio-dia UTC no equador e dia; do lado oposto e noite", () => {
  const [sx, sy, sz] = vetorSolar(new Date(Date.UTC(2026, 2, 20, 12)));
  // ponto na superficie: lat 0, lng 0 -> normal (0,0,1)
  assert.equal(momentoDe(0 * sx + 0 * sy + 1 * sz), "dia");
  assert.equal(momentoDe(0 * sx + 0 * sy + -1 * sz), "noite");
});

ok("no equinocio o polo esta no crepusculo, nao no dia nem na noite", () => {
  const [, sy] = vetorSolar(new Date(Date.UTC(2026, 2, 20, 12)));
  // normal do polo norte = (0,1,0)
  assert.equal(momentoDe(sy), "crepúsculo", "cos no polo = " + sy.toFixed(4));
});

console.log("\no GLSL e a copia em JavaScript falam do mesmo numero");

const glsl = readFileSync(fileURLToPath(new URL("../src/globo/terra.ts", import.meta.url)), "utf8");

ok("o shader usa o uniforme do crepusculo, e nao um valor cravado", () => {
  assert.match(glsl, /smoothstep\(-uCrepusculo,\s*uCrepusculo,/,
    "o GLSL deixou de usar uCrepusculo: as duas copias da regra divergiram");
  assert.match(glsl, /uCrepusculo:\s*\{\s*value:\s*CREPUSCULO\s*\}/,
    "o uniforme nao esta mais amarrado a constante exportada");
});

// O terminador tem que vir da normal GEOMETRICA. Usando a do relevo, ele
// serrilha em cima de cada cordilheira -- e a linha e astronomica, nao
// topografica.
ok("a mistura dia/noite usa a normal geometrica, nao a do relevo", () => {
  assert.match(glsl, /dia01\s*=\s*smoothstep\(-uCrepusculo,\s*uCrepusculo,\s*dot\(N,\s*L\)\)/,
    "a mistura passou a usar Nr (relevo) e o terminador vai serrilhar");
});

ok("as luzes de cidade so aparecem no lado noturno", () => {
  assert.match(glsl, /luzes\s*\*\s*\(1\.0\s*-\s*dia01\)/,
    "as luzes deixaram de ser multiplicadas pela fracao NOTURNA");
});

ok("o glint e so na agua e so de dia", () => {
  // A mascara pode entrar mais de uma vez: em 23/09/2026 ela passou a entrar
  // AO QUADRADO, porque com 1.600 px (25 km por texel) o valor intermediario
  // da costa deixava o reflexo vazar para terra -- uma mancha branca sobre a
  // America Central. O que o teste protege e o mesmo: o brilho so existe na
  // agua e so do lado iluminado.
  assert.match(glsl, /pow\(max\(dot\(N,\s*H\),\s*0\.0\),\s*[\d.]+\)\s*\*\s*(?:agua\s*\*\s*)+dia01/,
    "o reflexo especular escapou da mascara de agua ou do lado diurno");
});

ok("e o glint reflete pela normal GEOMETRICA, nunca pela do relevo", () => {
  // O defeito de 23/09/2026, e ele e de fisica antes de ser de shader: Nr
  // carrega o gradiente da topografia, que sobre o mar e BATIMETRIA. O fundo
  // do oceano nao inclina a superficie da agua. Refletir por Nr e fazer o
  // leito do oceano servir de espelho.
  //
  // O sintoma vinha do expoente: 3.500 cai a metade em 2,2 graus de normal,
  // praticamente uma funcao degrau. O relevo perturbava a normal em GRAUS,
  // entao o lobulo saia picotado no formato das feicoes do fundo -- e como H
  // depende da camera, o desenho das manchas mudava a cada movimento.
  const linha = /float esp = [^;]+;/.exec(glsl);
  assert.ok(linha, "nao achei a linha do glint");
  assert.ok(!/\bNr\b/.test(linha[0]),
    `o glint voltou a usar a normal do relevo: ${linha[0]}`);
});

ok("O LOBULO DO GLINT E ESTREITO: reflexo largo vira mancha", () => {
  // Medido em 23/09/2026: com expoente 900 e intensidade 1,10 o reflexo
  // saturava e cobria ~2.400 km (captura lupa-branco-limpo.png). O expoente
  // define o tamanho do lobulo; a intensidade, quanto dele estoura para
  // branco -- e era a intensidade que espalhava a mancha.
  const m = /pow\(max\(dot\(N,\s*H\),\s*0\.0\),\s*([\d.]+)\)/.exec(glsl);
  assert.ok(m, "nao achei o expoente do glint");
  assert.ok(Number(m[1]) >= 2000, `expoente ${m[1]}: o lobulo voltou a ser largo`);
  const i = /esp\s*\*\s*([\d.]+)\s*\*\s*\(1\.0 - uAtenuar\)/.exec(glsl);
  assert.ok(i, "nao achei a intensidade do glint");
  assert.ok(Number(i[1]) <= 0.7, `intensidade ${i[1]}: o reflexo volta a saturar`);
});

console.log("\ncom e sem ciclo são dois planetas diferentes");

ok("SEM CICLO não há Sol: a luz vem da câmera, e o disco inteiro fica aceso", () => {
  // O defeito medido em 21/09: desligar o ciclo só trocava a textura noturna,
  // e o Lambert continuava vindo do Sol -- metade do planeta em penumbra, e as
  // duas capturas praticamente iguais.
  const bloco = glsl.slice(glsl.indexOf("SEM CICLO: o planeta"), glsl.indexOf("vec3 cor = mix(semCiclo"));
  assert.ok(bloco.length > 0, "o bloco sem ciclo sumiu");
  assert.ok(!/\bL\b|uSol/.test(bloco.replace(/\/\/.*$/gm, "")), "o planeta sem ciclo voltou a depender do Sol");
  assert.match(bloco, /dot\(Nr,\s*V\)/, "a luz sem ciclo deixou de vir da câmera");
  assert.match(glsl, /vec3 cor = mix\(semCiclo,\s*comCiclo,\s*uCiclo\)/);
});

ok("as luzes de cidade medem o VERMELHO: o véu ao luar não acende, o núcleo urbano chega a ~1", () => {
  // Medido em public/texturas/earth-night.jpg em 15/10/2026, em LINEAR
  // (a textura chega linearizada ao shader). O véu é a noite ao luar, azul
  // puro; a luz elétrica é branca. Em luminância as duas populações se
  // misturavam: o gelo do Ártico (0,043 no p99,9), a Groenlândia (0,040), a
  // Antártida (0,041) e o Saara (0,050) passavam do limiar de 0,030 e
  // acendiam como cidade -- o disco bege no polo norte de 15/10.
  const m = glsl.match(/vec3 luzes = vec3\(clamp\(\(noite\.r\s*-\s*([\d.]+)\)\s*\/\s*([\d.]+)/);
  assert.ok(m, "a luz de cidade deixou de ser medida no canal VERMELHO — o gelo e a areia ao luar voltam a acender");
  const [veu, faixa] = [Number(m[1]), Number(m[2])];
  const luz = (r) => Math.min(1.6, Math.max(0, (r - veu) / faixa));
  // vermelho p99,9 do véu: gelo >80N 0,0137; Groenlândia 0,0075; Antártida
  // 0,0097; Saara 0,0176; Amazônia 0,0194; Pacífico 0,0018.
  for (const [onde, r] of [["gelo do Ártico", 0.0137], ["Saara", 0.0176], ["Amazônia", 0.0194], ["Antártida", 0.0097]]) {
    assert.equal(luz(r), 0, `o véu ao luar acende em ${onde}`);
  }
  // pico do núcleo (janela de 7x7 texels): São Paulo 0,153, Paris 0,191.
  assert.ok(luz(0.153) > 0.9 && luz(0.153) < 1.2, `o núcleo de São Paulo dá ${luz(0.153).toFixed(2)}`);
  // cidades médias: Cuiabá 0,141, Murmansk 0,133 -- acesas, abaixo do núcleo.
  assert.ok(luz(0.133) > 0.6 && luz(0.133) < luz(0.153), "cidade média apagada ou fora de ordem");
});

ok("o halo também mede o vermelho, no nível 3 do mipmap, e não acende o véu", () => {
  const m = glsl.match(/vec3 halo = vec3\(clamp\(\(texture2D\(uNoite,\s*vUv,\s*3\.0\)\.r\s*-\s*([\d.]+)\)\s*\/\s*([\d.]+)/);
  assert.ok(m, "o halo deixou de medir o vermelho no nível 3");
  const [veu, faixa] = [Number(m[1]), Number(m[2])];
  const halo = (r) => Math.min(1, Math.max(0, (r - veu) / faixa));
  // vermelho no nível 3 (média 8x8, linear): véu no máximo 0,0085 (Saara);
  // São Paulo 0,077, Paris 0,094, Brasília 0,030.
  assert.equal(halo(0.0085), 0, "o halo acende o véu");
  assert.ok(halo(0.077) > 0.4 && halo(0.077) < 0.9, `o halo de São Paulo dá ${halo(0.077).toFixed(2)}`);
  assert.ok(halo(0.030) > 0 && halo(0.030) < halo(0.077), "o halo de Brasília some ou passa São Paulo");
});

ok("nenhuma luz é medida pela LUMINÂNCIA da textura noturna", () => {
  // A conta que deixou o gelo acender: dot(noite, LUMA) ou equivalente.
  assert.ok(!/dot\(\s*noite\s*,/.test(glsl), "a luminância da textura noturna voltou a medir a luz");
  assert.ok(!/dot\(\s*texture2D\(uNoite/.test(glsl), "o halo voltou a usar a luminância");
});

ok("o reflexo no mar morre com o Sol rasante", () => {
  assert.match(glsl, /esp \*= smoothstep\([\d.]+,\s*[\d.]+,\s*cosSol\)/,
    "sem isto o glint vira uma mancha leitosa colada no terminador");
});

ok("o crepúsculo tinge a LUZ, e não é tinta somada por cima do mar", () => {
  assert.match(glsl, /dia \* corDaLuz \*/, "a cor do Sol baixo deixou de multiplicar a superfície");
  assert.ok(!/cor \+= vec3\(1\.0, 0\.45, 0\.18\)/.test(glsl), "a faixa laranja somada voltou");
});

console.log("\nas texturas globais repetem em longitude");

const globeTs = readFileSync(fileURLToPath(new URL("../src/globe.ts", import.meta.url)), "utf8");

ok("o tile que atravessa o antimeridiano é desenhado FORA de -180..180", () => {
  // É de propósito (tiles.ts): o tile a leste de 179 é desenhado em 181 para
  // não abrir rasgo. Por isso a coordenada global dele sai de 0..1.
  const ts = tilesEm(150, 30, 210, 50, 2);
  assert.ok(ts.some((t) => t.leste > 180), "nenhum tile passou de 180: o motivo da repetição sumiu?");
});

ok("noite, água e relevo repetem em u -- e só em u", () => {
  // Com a borda esticada (padrão do three), esses tiles liam a coluna de 180
  // graus: o Japão ficava sem luz de cidade com a câmera do outro lado da
  // linha (bancada, 15/10/2026). Repetir em v poria a Antártida acima do
  // polo norte.
  const ini = globeTs.indexOf("private applySuperficie()");
  const bloco = globeTs.slice(ini, globeTs.indexOf("Promise.all(", ini));
  assert.ok(ini > 0 && bloco.length > 0, "não achei o carregador das texturas globais");
  assert.match(bloco, /tex\.wrapS\s*=\s*THREE\.RepeatWrapping/, "as texturas globais voltaram a esticar a borda em u");
  assert.ok(!/tex\.wrapT\s*=\s*THREE\.RepeatWrapping/.test(bloco), "repetir em v cola o polo sul no polo norte");
});

console.log(mal ? `\n  ${mal} FALHA(S)\n` : `\n  ${n} verificacoes\n`);
process.exit(mal ? 1 : 0);
