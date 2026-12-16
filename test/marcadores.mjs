// test/marcadores.mjs
// -----------------------------------------------------------------------------
//   node --experimental-strip-types test/marcadores.mjs
//
// OS MARCADORES DE OCORRÊNCIA: regra, glifo e legenda saem da MESMA tabela.
//
// O defeito que isto tranca não é um erro de cálculo: é a DIVERGÊNCIA. Antes,
// a cor do sismo era decidida no globo (vermelho ou laranja por magnitude), de
// novo no mapa plano, e o recorte 3D usava profundidade. Três telas, três
// significados para o mesmo ponto -- e nenhuma legenda dizendo qual valia.
// -----------------------------------------------------------------------------

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TIPOS, codigoDoTipo, marcadorDeSismo, marcadorDeAr, marcadorDeFoco, marcadorDeCiclone,
  marcadorDeEstacao, marcadorDeHospital, classeDoAr, classeDoCiclone, giroDoCiclone,
  CLASSES_DE_AR, CLASSES_DE_CICLONE, legendaDe,
} from "../src/marcadores/glifos.ts";
import { corDaProfundidade } from "../src/bloco/sismos.ts";

let n = 0;
const ok = (nome, fn) => { fn(); n++; console.log(`  ok  ${nome}`); };

console.log("\nmarcadores: a regra");

ok("O SISMO USA A MESMA COR DO RECORTE 3D — profundidade, não magnitude", () => {
  // É o ponto do arquivo: o mesmo evento, a mesma cor, nas três telas.
  const raso = marcadorDeSismo({ lat: 0, lng: 0, mag: 5, depth: 10 });
  const fundo = marcadorDeSismo({ lat: 0, lng: 0, mag: 5, depth: 300 });
  assert.deepEqual(raso.cor, corDaProfundidade(10));
  assert.deepEqual(fundo.cor, corDaProfundidade(300));
  assert.notDeepEqual(raso.cor, fundo.cor, "a profundidade tem que mudar a cor");
  // Mesma magnitude, mesmo tamanho: o tamanho é a magnitude, e só ela.
  assert.equal(raso.tamanhoPx, fundo.tamanhoPx);
});

ok("o tamanho do sismo cresce com a magnitude e satura", () => {
  const m4 = marcadorDeSismo({ lat: 0, lng: 0, mag: 4, depth: 10 });
  const m7 = marcadorDeSismo({ lat: 0, lng: 0, mag: 7, depth: 10 });
  const m95 = marcadorDeSismo({ lat: 0, lng: 0, mag: 9.5, depth: 10 });
  assert.ok(m7.tamanhoPx > m4.tamanhoPx * 3, "um M7 tem que dominar um M4");
  assert.equal(m95.tamanhoPx, 64, "o extremo satura (CLAUDE.md, regra 4)");
  assert.ok(m4.tamanhoPx >= 12, "um M4 não pode sumir");
});

ok("dado ausente não vira marcador inventado", () => {
  const m = marcadorDeSismo({ lat: 1, lng: 2, mag: NaN, depth: NaN });
  assert.ok(Number.isFinite(m.tamanhoPx) && Number.isFinite(m.fase) && Number.isFinite(m.fracao));
  assert.match(m.rotulo, /M 4,0|M 4\.0/);
});

ok("AR: as classes são os cortes do AQI da EPA, e o anel mede a posição", () => {
  assert.deepEqual(CLASSES_DE_AR.map((c) => c.ate), [50, 100, 150, 200, 300, Infinity]);
  assert.equal(classeDoAr(0), 0);
  assert.equal(classeDoAr(50), 0);
  assert.equal(classeDoAr(51), 1);
  assert.equal(classeDoAr(9999), 5);
  const bom = marcadorDeAr({ lat: 0, lng: 0, aqi: 20 });
  const ruim = marcadorDeAr({ lat: 0, lng: 0, aqi: 280 });
  assert.ok(ruim.fracao > bom.fracao, "o anel tem que encher com a gravidade");
  assert.ok(ruim.tamanhoPx > bom.tamanhoPx, "o ar ruim tem que puxar o olho");
  assert.ok(marcadorDeAr({ lat: 0, lng: 0, aqi: 5000 }).fracao <= 1, "a fração não pode passar de 1");
});

ok("CICLONE: a escala é Saffir-Simpson em nós, e o giro segue o hemisfério", () => {
  assert.deepEqual(CLASSES_DE_CICLONE.map((c) => c.ate), [33, 63, 82, 95, 112, 136, Infinity]);
  assert.equal(classeDoCiclone(30), 0);   // depressão
  assert.equal(classeDoCiclone(64), 2);   // furacão 1
  assert.equal(classeDoCiclone(140), 6);  // categoria 5
  // Coriolis: anti-horário no norte, horário no sul. Um símbolo girando ao
  // contrário do hemisfério seria uma afirmação falsa sobre a física.
  assert.equal(giroDoCiclone(15), 1);
  assert.equal(giroDoCiclone(-15), -1);
  const cat4 = marcadorDeCiclone({ lat: 15, lng: -100, ventoNos: 130, nome: "Polo" });
  assert.match(cat4.rotulo, /Polo/);
  assert.match(cat4.rotulo, /130 nós/);
  assert.ok(cat4.tamanhoPx > marcadorDeCiclone({ lat: 15, lng: -100, ventoNos: 40 }).tamanhoPx);
  assert.ok(cat4.tamanhoPx <= 72, "nem o categoria 5 pode tomar a tela");
});

ok("LUGARES não ganham escala de tamanho: estação e hospital são fixos", () => {
  // Variar o tamanho aqui inventaria uma grandeza que o dado não tem.
  const a = marcadorDeEstacao({ lat: 0, lng: 0, nome: "A" });
  const b = marcadorDeEstacao({ lat: 40, lng: 30, nome: "B" });
  assert.equal(a.tamanhoPx, b.tamanhoPx);
  assert.equal(marcadorDeHospital({ lat: 0, lng: 0 }).tipo, "hospital");
});

ok("a fase é estável no lugar e espalhada entre lugares", () => {
  // Estável: o mesmo evento pulsa sempre igual entre quadros. Espalhada: se
  // todos pulsassem juntos, o mapa piscaria inteiro.
  const a = marcadorDeSismo({ lat: -23.5, lng: -46.6, mag: 5, depth: 10 });
  const b = marcadorDeSismo({ lat: -23.5, lng: -46.6, mag: 5, depth: 10 });
  const c = marcadorDeSismo({ lat: 35.6, lng: 139.7, mag: 5, depth: 10 });
  assert.equal(a.fase, b.fase);
  assert.notEqual(a.fase, c.fase);
  assert.ok(a.fase >= 0 && a.fase < 1);
});

console.log("\nmarcadores: o glifo e a legenda");

ok("cada tipo tem código próprio, e o shader tem um glifo para cada", () => {
  const glsl = readFileSync(new URL("../src/marcadores/glsl.ts", import.meta.url), "utf8");
  const nomes = { sismo: "glifoSismo", ar: "glifoAr", fogo: "glifoFogo", ciclone: "glifoCiclone",
    estacao: "glifoEstacao", hospital: "glifoHospital", aviso: "glifoAviso", extremo: "glifoExtremo",
    // `grupo` entrou em 14/10/2026 com o agrupamento por zoom; ele é a forma
    // agregada dos outros. Ver src/marcadores/agrupamento.ts.
    grupo: "glifoGrupo" };
  TIPOS.forEach((t, i) => {
    assert.equal(codigoDoTipo(t), i, `o código de ${t} mudou de lugar`);
    assert.ok(glsl.includes(`vec4 ${nomes[t]}(`), `falta o glifo de ${t}`);
  });
  // O despacho por código: se a ordem de TIPOS mudar sem mexer no shader, um
  // fenômeno passa a ser desenhado como outro -- sem erro nenhum.
  assert.ok(/tipo < 0\.5\)\s*g = glifoSismo/.test(glsl));
  assert.ok(/tipo < 7\.5\)\s*g = glifoExtremo/.test(glsl));
  assert.ok(/else\s*g = glifoGrupo/.test(glsl));
});

ok("TODO GLIFO TEM HALO: é o que o faz sobreviver sobre a imagem de satélite", () => {
  const glsl = readFileSync(new URL("../src/marcadores/glsl.ts", import.meta.url), "utf8");
  assert.ok(/float halo = smoothstep/.test(glsl), "o halo sumiu do marcador");
  assert.ok(/vec3\(0\.02, 0\.03, 0\.05\)/.test(glsl), "o halo deixou de ser escuro");
});

ok("a legenda sai da MESMA tabela: cor da classe e tamanho da série", () => {
  const ar = legendaDe("ar");
  assert.equal(ar.classes.length, CLASSES_DE_AR.length);
  assert.deepEqual(ar.classes.map((c) => c.cor), CLASSES_DE_AR.map((c) => c.cor));
  const ciclone = legendaDe("ciclone");
  assert.deepEqual(ciclone.classes.map((c) => c.rotulo), CLASSES_DE_CICLONE.map((c) => c.nome));
  const sismo = legendaDe("sismo");
  assert.equal(sismo.tamanhos[0].tamanho, marcadorDeSismo({ lat: 0, lng: 0, mag: 4, depth: 10 }).tamanhoPx);
  assert.equal(sismo.tamanhos.at(-1).tamanho, marcadorDeSismo({ lat: 0, lng: 0, mag: 7, depth: 10 }).tamanhoPx);
  for (const t of TIPOS) {
    const l = legendaDe(t);
    assert.ok(l.titulo && l.nota, `a legenda de ${t} está incompleta`);
    assert.ok(l.classes.length > 0, `a legenda de ${t} não diz o que a cor significa`);
  }
});

ok("OS DOIS MOTORES desenham a mesma coisa: o mesmo shader e a mesma regra", () => {
  const globo = readFileSync(new URL("../src/globo/marcadores.ts", import.meta.url), "utf8");
  const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  for (const fonte of [globo, mapa]) {
    assert.ok(/MARCA_VERT/.test(fonte) && /MARCA_FRAG/.test(fonte), "um motor parou de usar o shader comum");
    assert.ok(/codigoDoTipo/.test(fonte) && /giroDoCiclone/.test(fonte), "um motor parou de usar a regra comum");
  }
  // E o mapa plano não pode voltar a ter regra própria de cor de sismo.
  assert.ok(!/239, 68, 68|249, 115, 22/.test(mapa), "a cor de sismo cravada voltou ao mapa plano");
});

console.log("\no lado de trás do planeta");

ok("O MARCADOR SOME POR ÂNGULO, e não por teste de profundidade", () => {
  // O defeito (23/09/2026): o sprite é um quadrado virado para a câmera, e com
  // teste de profundidade ligado a própria esfera passava à frente de metade
  // dele perto da borda do disco -- o símbolo parecia entrar no chão e sumir
  // em pedaços ao girar o globo.
  const globo = readFileSync(new URL("../src/globo/marcadores.ts", import.meta.url), "utf8");
  assert.ok(/depthTest: false/.test(globo), "o teste de profundidade voltou, e com ele o corte");
  assert.ok(!/depthTest: true/.test(globo));

  const glsl = readFileSync(new URL("../src/marcadores/glsl.ts", import.meta.url), "utf8");
  // A normal do ponto na esfera é a própria posição; o cosseno com a direção
  // da câmera diz se a ocorrência está do lado de cá.
  assert.ok(/vec3 nrm = normalize\(position\)/.test(glsl), "a normal do ponto sumiu do vértice");
  assert.ok(/paraCamera = normalize\(cameraPosition - position\)/.test(glsl));
  assert.ok(/vFrente = smoothstep\(-0\.02, 0\.18, dot\(nrm, paraCamera\)\)/.test(glsl),
    "a faixa de desvanecimento mudou sem explicação");
});

ok("a saída é gradual: opacidade E tamanho caem juntos", () => {
  // Sumir só de opacidade lê como "apagou"; encolher junto lê como "virou para
  // o outro lado", que é o que de fato acontece.
  const glsl = readFileSync(new URL("../src/marcadores/glsl.ts", import.meta.url), "utf8");
  assert.ok(/gl_PointSize = aTam \* uEscala \* mix\(0\.55, 1\.0, vFrente\)/.test(glsl),
    "o sprite parou de encolher na borda");
  assert.ok(/gl_FragColor = vec4\(c\.rgb, c\.a \* vFrente\)/.test(glsl),
    "a opacidade parou de acompanhar o ângulo");
  assert.ok(/if \(vFrente < 0\.01\) discard/.test(glsl), "o lado de trás voltou a ser desenhado");
});

ok("a MESMA regra vale no ponteiro: não se aponta o que está do outro lado", () => {
  // Com o teste de profundidade desligado, a geometria do lado de lá continua
  // no buffer e o raio a atravessa: sem esta conta, o mouse sobre o Atlântico
  // mostrava o rótulo de um sismo na Ásia.
  const globo = readFileSync(new URL("../src/globo/marcadores.ts", import.meta.url), "utf8");
  assert.ok(/nrm\.dot\(paraCamera\) < 0\.02/.test(globo), "o acerto voltou a ignorar o hemisfério");
  assert.ok(/for \(const hit of raio\.intersectObject/.test(globo),
    "voltou a olhar só o primeiro acerto, que pode estar do outro lado");
});

ok("no MAPA PLANO não há lado de trás, e a regra fica desligada", () => {
  const mapa = readFileSync(new URL("../src/mapa2d.ts", import.meta.url), "utf8");
  assert.ok(/uEsfera: \{ value: 0 \}/.test(mapa), "o mapa plano passou a esconder por ângulo");
  const globo = readFileSync(new URL("../src/globo/marcadores.ts", import.meta.url), "utf8");
  assert.ok(/uEsfera: \{ value: 1 \}/.test(globo), "o globo deixou de esconder o lado de trás");
});

/** A mesma conta do shader, para medir a curva sem GPU. */
const frenteDe = (cosseno) => {
  const t = Math.max(0, Math.min(1, (cosseno + 0.02) / 0.2));
  return t * t * (3 - 2 * t);
};

ok("a curva é monótona e acaba ANTES da borda geométrica", () => {
  // No limbo exato (cosseno 0) o símbolo está de perfil: mantê-lo inteiro ali
  // é o que produzia a sensação de atravessar o terreno.
  let ant = -1;
  for (let k = 0; k <= 100; k++) {
    const v = frenteDe(-0.2 + (k / 100) * 1.2);
    assert.ok(v >= ant - 1e-9, "a visibilidade caiu no meio da curva");
    ant = v;
  }
  assert.equal(frenteDe(-0.1), 0, "atrás do limbo tem que ser zero");
  assert.ok(frenteDe(0) < 0.05, `no limbo o marcador ainda aparece com ${frenteDe(0).toFixed(2)}`);
  assert.ok(frenteDe(0.3) > 0.99, "de frente o marcador tem que estar inteiro");
});

console.log("\na legenda não pode atrapalhar");

ok("A LEGENDA NÃO ENCOSTA NA COLUNA DE CAMADAS", () => {
  // O defeito (23/09/2026): a legenda nasceu em `left: 12px` e ficou POR CIMA
  // do painel onde se escolhem os efeitos que ela explica. A régua já havia
  // resolvido isso do outro lado, começando depois de `--panel-w`.
  // Medido no navegador depois da correção: a caixa fica em x=1225 e o painel
  // vai de 0 a 296 -- sem cruzamento.
  const css = readFileSync(new URL("../src/css/regua.css", import.meta.url), "utf8");
  const bloco = css.slice(css.indexOf(".legmarca {"), css.indexOf(".legmarca-chips"));
  assert.ok(/right:\s*12px/.test(bloco), "a legenda deixou de se ancorar no canto livre");
  assert.ok(!/\bleft:\s*(?!calc)/.test(bloco), "a legenda voltou a se ancorar à esquerda, onde está o painel");
  // A régua continua sendo a dona do canto esquerdo, e depois do painel.
  const regua = css.slice(css.indexOf(".regua {"), css.indexOf(".regua-topo"));
  assert.ok(/left:\s*calc\(var\(--panel-w\)/.test(regua), "a régua saiu de trás do painel");
});

ok("FECHADA POR PADRÃO: legenda é consulta, não moldura", () => {
  // Três camadas ligadas viravam três blocos de texto permanentes. Agora são
  // três botões de ~21 px de altura no total, e o cartão só abre no clique.
  const comp = readFileSync(new URL("../src/components/instrument/LegendaDeMarcadores.tsx", import.meta.url), "utf8");
  assert.ok(/useState<TipoMarcador \| null>\(null\)/.test(comp), "a legenda voltou a nascer aberta");
  assert.ok(/aria-pressed=\{ligado\}/.test(comp), "o botão parou de declarar o estado para leitor de tela");
  assert.ok(/onClick=\{\(\) => setAberto\(ligado \? null : t\)\}/.test(comp),
    "clicar de novo deixou de fechar");
  // UMA de cada vez: duas abertas empilhariam de novo o que se acabou de tirar.
  assert.ok(/const atual = aberto && tipos\.includes\(aberto\)/.test(comp),
    "o cartão deixou de seguir a camada que o abriu");
});

ok("camada desligada leva o cartão dela junto", () => {
  // Explicação aberta sobre o que não está mais na tela é pior que explicação
  // nenhuma: ela afirma que há algo ali.
  const comp = readFileSync(new URL("../src/components/instrument/LegendaDeMarcadores.tsx", import.meta.url), "utf8");
  assert.ok(/tipos\.includes\(aberto\) \? aberto : null/.test(comp));
});

// A ONDA DE CHOQUE DO SISMO, E O LIMIAR QUE A LIGA. (14/10/2026)
//
// Com o sismo FORA do agrupamento (ver SEM_AGRUPAMENTO em
// src/marcadores/agrupamento.ts), são centenas deles na tela ao mesmo tempo em
// vez de poucos sobreviventes. A versão anterior do glifo punha onda animada em
// todos, inclusive nos M3, e isso é confete -- borrão com mais passos.
//
// O limiar mora no SHADER e a fração vem do marcador. Duas contas em arquivos
// diferentes que precisam casar é exatamente o tipo de divergência que este
// arquivo existe para trancar.
ok("A ONDA DE CHOQUE SÓ LIGA DO EVENTO MÉDIO PARA CIMA", () => {
  const glsl = readFileSync(new URL("../src/marcadores/glsl.ts", import.meta.url), "utf8");
  const corpo = glsl.slice(glsl.indexOf("vec4 glifoSismo("), glsl.indexOf("vec4 glifoAr("));
  const m = /float onda = smoothstep\(([\d.]+), ([\d.]+), f\)/.exec(corpo);
  assert.ok(m, "o glifo do sismo nao tem mais o limiar da onda");
  const [lo, hi] = [Number(m[1]), Number(m[2])];
  assert.ok(lo < hi, `limiar invertido: ${lo} a ${hi}`);

  const fr = (mag) => marcadorDeSismo({ lat: 0, lng: 0, mag, depth: 10 }).fracao;
  assert.ok(fr(3) < lo, `um M3 acenderia a onda (fracao ${fr(3)} contra ${lo})`);
  assert.ok(fr(4) <= lo, `um M4 acenderia a onda (fracao ${fr(4)} contra ${lo})`);
  assert.ok(fr(5) > lo, `um M5 NAO acenderia a onda (fracao ${fr(5)} contra ${lo})`);
  assert.ok(fr(6.5) >= hi, "um M6,5 tem que ter a onda inteira");

  // E o anel de magnitude e ESTATICO: a espessura sai de f, o raio nao. Fixar
  // o raio e o que permite comparar dois sismos lado a lado sem medir.
  const anel = /float esp = ([\d.]+) \+ ([\d.]+) \* f;[\s\S]*?anelSuave\(r, ([\d.]+), esp\)/.exec(corpo);
  assert.ok(anel, "o anel de magnitude estatico saiu do glifo");
  assert.ok(Number(anel[2]) > 0, "a espessura do anel tem que depender da magnitude");
  assert.ok(!/anelSuave\(r, [\d.]+ \+ [\d.]*\s*\*?\s*f/.test(corpo),
    "o RAIO do anel passou a depender da magnitude, e ele tem que ser fixo");
});

console.log(`\n  ${n} verificações dos marcadores\n`);
