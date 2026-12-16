// test/cor-saida.mjs
// -----------------------------------------------------------------------------
// TODO SHADER QUE PRODUZ COR TEM QUE DECLARAR O QUE FAZ NA SAÍDA.
// -----------------------------------------------------------------------------
//   node test/cor-saida.mjs
//
// O projeto converte as paradas das rampas de sRGB para LINEAR antes de mandar
// para a GPU (`sRGBparaLinear`, em src/malha/rampa.ts). Isso está certo:
// iluminação e interpolação só fazem sentido em espaço linear.
//
// A volta é que é fácil de esquecer. O framebuffer é sRGB, e quem converte
// linear→sRGB na saída é o chunk `<colorspace_fragment>`. Materiais embutidos
// do three recebem o chunk automaticamente; **ShaderMaterial não recebe**.
//
// MEDIDO EM 16/09/2026: `src/globo/terra.ts` e `src/globo/atmosfera.ts`
// incluíam o chunk; os quatro shaders de `src/bloco/cena.ts` não. O terreno do
// Recorte 3D saía com o valor linear escrito como se fosse sRGB — verde de
// planície [92,138,84] aparecendo como [27,66,22] — e o bloco inteiro era lido
// como "cinza espinhoso, sem textura".
//
// Ninguém percebe isso olhando um shader isolado: cada um está internamente
// coerente. Só a COMPARAÇÃO entre eles denuncia, e é essa comparação que este
// teste automatiza.
//
// -----------------------------------------------------------------------------
// E A SAÍDA QUE NÃO É COR
// -----------------------------------------------------------------------------
// Nem todo `gl_FragColor` é cor. A simulação de vento escreve POSIÇÃO e
// VELOCIDADE em texturas de float, e converter esses números destruiria o dado
// — é o mesmo motivo pelo qual máscara de dado precisa de `NoColorSpace`.
//
// -----------------------------------------------------------------------------
// E A COR QUE JÁ ESTÁ NO ESPAÇO DE EXIBIÇÃO
// -----------------------------------------------------------------------------
// Há um terceiro caso, e ignorá-lo foi o que manteve onze shaders numa lista de
// dívida por dias.
//
// O chunk desfaz uma ida ao espaço linear. Ele só é necessário onde essa ida
// ACONTECEU. `sRGBparaLinear` existe em exatamente dois arquivos do projeto —
// `bloco/cena.ts` e `malha/malha3d.ts` — e era nesses dois que faltava a volta.
//
// Os demais shaders repassam textura ou usam cores literais escolhidas olhando
// a tela. Eles nunca saíram do espaço de exibição, e incluir o chunk neles os
// CLAREARIA indevidamente. Escrever cru ali é a decisão certa.
//
// Então são três declarações possíveis, e o teste exige uma delas:
//
//   <colorspace_fragment>   o shader trabalha em LINEAR e precisa da volta
//   // saida: dado          não é cor: posição, velocidade, máscara
//   // saida: direta        é cor, e já está no espaço de exibição
//
// O que não se aceita é o silêncio, porque foi o silêncio que escondeu o
// defeito.
// -----------------------------------------------------------------------------

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(RAIZ, "src");

let n = 0;
const falhas = [];
const avisos = [];

function arquivos(dir) {
  const saida = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) saida.push(...arquivos(p));
    else if (/\.(ts|tsx)$/.test(f)) saida.push(p);
  }
  return saida;
}

/**
 * Os blocos de shader de um arquivo.
 *
 * O projeto marca todos com `/* glsl *\/` antes do template literal — é o que
 * dá realce de sintaxe no editor, e serve de âncora aqui. Um shader sem a marca
 * também é encontrado, porque a busca real é por `gl_FragColor`.
 */
function blocosDeShader(texto) {
  const blocos = [];
  const re = /`([^`]*gl_FragColor[^`]*)`/g;
  let m;
  while ((m = re.exec(texto)) !== null) {
    blocos.push({ corpo: m[1], em: texto.slice(0, m.index).split("\n").length });
  }
  return blocos;
}

/**
 * A CATRACA, AGORA VAZIA — e como ela esvaziou.
 *
 * Por dias esta lista teve três arquivos e onze shaders, com a justificativa de
 * que eu não os tinha examinado e não incluiria o chunk no escuro. A prudência
 * estava certa; o que faltava era o critério que dispensa o exame caso a caso.
 *
 * Ele é simples: **o chunk desfaz uma ida ao espaço linear, e só é preciso onde
 * essa ida aconteceu.** `sRGBparaLinear` aparece em exatamente dois arquivos do
 * projeto, e eram os dois que estavam errados. Os onze restantes nunca
 * converteram nada — repassam textura ou usam cor literal — e escrever cru
 * neles é coerente.
 *
 * Uma pergunta respondível sobre o código valeu mais que onze inspeções
 * visuais. Mantenho a estrutura da lista: arquivo novo continua tendo que
 * decidir, e a lista pode voltar a ter nome se alguém precisar de prazo.
 */
const A_EXAMINAR = new Map([]);

for (const caminho of arquivos(SRC)) {
  const texto = readFileSync(caminho, "utf8");
  if (!texto.includes("gl_FragColor")) continue;

  const rel = relative(RAIZ, caminho).replace(/\\/g, "/");
  const isento = A_EXAMINAR.get(rel);

  for (const { corpo, em } of blocosDeShader(texto)) {
    n++;
    const onde = `${rel}:${em}`;

    const converte = corpo.includes("<colorspace_fragment>");
    const declaraDado = /\/\/\s*saida:\s*dado/.test(corpo);
    const declaraDireta = /\/\/\s*saida:\s*direta/.test(corpo);
    const declaracoes = [converte, declaraDado, declaraDireta].filter(Boolean).length;

    if (declaracoes > 1) {
      falhas.push(`${onde}: mais de uma declaração de saída ao mesmo tempo — ` +
                  "escolha uma. Dado convertido deixa de ser dado, e cor já " +
                  "exibível convertida de novo sai clara demais.");
    } else if (declaracoes === 0) {
      if (isento) { avisos.push(`${onde} — ${isento}`); continue; }
      falhas.push(`${onde}: escreve gl_FragColor sem declarar o que produz.\n` +
                  "        <colorspace_fragment>  cor calculada em LINEAR " +
                  "(veio de sRGBparaLinear ou de iluminação em linear)\n" +
                  "        // saida: dado        posição, velocidade, máscara — " +
                  "converter destruiria o número\n" +
                  "        // saida: direta      cor que já está no espaço de " +
                  "exibição: textura repassada ou literal");
    }
  }
}

// A lista não pode ter nome que já não precisa estar nela: dívida quitada tem
// que sair do registro, senão o registro deixa de significar alguma coisa.
for (const [arq] of A_EXAMINAR) {
  if (!avisos.some((a) => a.startsWith(arq + ":"))) {
    falhas.push(`${arq} está em A_EXAMINAR e já não tem shader pendente — ` +
                "remova-o da lista");
  }
}

// A convenção não vale só para o bloco: estes dois são a referência de que ela
// já existia no projeto antes de alguém esquecê-la.
for (const [arq, porque] of [
  ["src/globo/terra.ts", "a esfera do planeta"],
  ["src/globo/atmosfera.ts", "o rim de atmosfera"],
]) {
  n++;
  const t = readFileSync(join(RAIZ, arq), "utf8");
  if (!t.includes("<colorspace_fragment>")) {
    falhas.push(`${arq}: perdeu o <colorspace_fragment> — ${porque} é a ` +
                "referência da convenção; sem ela o teste acima fica sem âncora");
  }
}

// ---------------------------------------------------------------------------
// CRASE DENTRO DE SHADER, QUE JÁ QUEBROU O BUILD DUAS VEZES NUM DIA SÓ.
//
// O hábito de escrever `identificador` em comentário vem do markdown, e dentro
// de um template literal a crase ENCERRA A STRING. O que vem depois passa a ser
// lido como TypeScript, e o erro aparece dezenas de linhas adiante, apontando
// para uma palavra inocente:
//
//     ERROR: Expected ";" but found "fwidth"
//
// Quem lê isso procura um erro de GLSL. Não há erro de GLSL.
//
// A verificação é sintática e grosseira: qualquer crase entre a abertura e o
// fechamento de um bloco de shader é suspeita. `${}` é interpolação legítima e
// não usa crase, então não há falso positivo a tratar.
//
// A OITAVA OCORRÊNCIA PASSOU POR AQUI SEM SER VISTA, em 21/09/2026.
//
// A varredura só olhava blocos marcados com /* glsl */. Os shaders do terreno
// por tiles são escritos como `vertexShader:` e `fragmentShader:` direto no
// objeto do material, sem o marcador — e ficavam fora do alcance do teste
// inteiro, inclusive da checagem de espaço de cor.
//
// A lição não é "marcar todo shader": é que um verificador com lista de
// inscritos protege quem se inscreveu. Agora ele reconhece as duas formas.
console.log("");
for (const caminho of arquivos(SRC)) {
  const texto = readFileSync(caminho, "utf8");
  const rel = relative(RAIZ, caminho).replace(/\\/g, "/");
  // Duas formas de escrever shader no projeto: o bloco marcado com /* glsl */
  // e o campo do material. A abertura é o que se procura; o fim, NÃO.
  //
  // UMA EXPRESSÃO NÃO-GULOSA ATÉ A PRÓXIMA CRASE NÃO SERVE, e foi assim que a
  // oitava ocorrência passou: a crase intrusa vira o fechamento do bloco, o
  // conteúdo capturado fica limpo e o teste aprova exatamente o arquivo que
  // não compila.
  //
  // A regra certa é sobre a PRIMEIRA crase depois da abertura: ou ela fecha o
  // literal — e então vem seguida de `,`, `;`, `)` ou `}` — ou é intrusa. Não
  // há terceira possibilidade, porque um shader não contém crase legítima.
  const re = /(?:\/\* glsl \*\/\s*|(?:vertex|fragment)Shader\s*:\s*)`/g;
  let m;
  while ((m = re.exec(texto)) !== null) {
    n++;
    const abre = m.index + m[0].length;
    const fim = texto.indexOf("`", abre);
    if (fim < 0) continue;
    if (/^\s*[,;)}]/.test(texto.slice(fim + 1))) { re.lastIndex = fim + 1; continue; }

    // A LINHA EXATA, e não a do começo do shader.
    //
    // A primeira versão apontava para a abertura do bloco, o que reproduzia em
    // menor escala o problema que este teste existe para resolver: uma
    // mensagem que manda a pessoa procurar no lugar errado. Um verificador que
    // aponta mal é pior que nenhum, porque tem autoridade.
    const exata = texto.slice(0, fim).split("\n").length;
    const trecho = texto.split("\n")[exata - 1].trim();
    falhas.push(`${rel}:${exata}: crase dentro do shader —\n` +
                `          ${trecho.slice(0, 76)}\n` +
                "        Em comentário GLSL, escreva o identificador sem crase: " +
                "ela encerra o template literal, e o erro do esbuild aparece " +
                "dezenas de linhas adiante, apontando para uma palavra inocente.");
    re.lastIndex = fim + 1;
  }
}

// ---------------------------------------------------------------------------
// PARAMETER PROPERTY, QUE JÁ DERRUBOU TESTE TRÊS VEZES NESTE PROJETO.
//
// `constructor(private x: T)` é açúcar que GERA código. O modo de remoção de
// tipos do Node — `--experimental-strip-types`, que metade da suíte usa — apaga
// anotações sem transformar nada, e por isso REJEITA essa forma. O módulo
// inteiro deixa de carregar.
//
// O estrago nunca fica onde o açúcar está. `bloco/cena.ts` derrubou
// `test/bloco-rampa.mjs`, que só importa uma função de cor do mesmo arquivo e
// não tem nada a ver com cenas. As notas em `src/pausa.ts` e
// `src/forecastPlayer.ts` registram as duas ocorrências anteriores, e mesmo
// assim o padrão voltou em dois módulos novos do terreno por tiles.
//
// Uma lição escrita em comentário não impede a terceira vez. Um teste impede.
// A PRIMEIRA VERSÃO DESTA CHECAGEM ACUSOU OS PRÓPRIOS COMENTÁRIOS.
//
// Ela varria o arquivo inteiro com uma expressão regular, e as quatro
// ocorrências que encontrou eram as NOTAS que explicam a regra — inclusive
// esta. Um verificador que reprova a documentação da regra que ele verifica
// não é rigoroso, é ruidoso, e ensina a ignorar o aviso.
//
// A varredura agora é por linha e pula as de comentário. Uma parameter
// property real está sempre numa linha de código que abre `constructor(`.
console.log("");
for (const caminho of arquivos(SRC)) {
  const texto = readFileSync(caminho, "utf8");
  const rel = relative(RAIZ, caminho).replace(/\\/g, "/");
  const linhas = texto.split("\n");
  for (let i = 0; i < linhas.length; i++) {
    const bruta = linhas[i].trim();
    if (bruta.startsWith("//") || bruta.startsWith("*") || bruta.startsWith("/*")) continue;
    const m = /constructor\s*\(\s*(private|public|protected|readonly)\b/.exec(linhas[i]);
    if (!m) continue;
    n++;
    falhas.push(`${rel}:${i + 1}: parameter property no construtor (${m[1]}) —\n` +
                `          ${bruta.slice(0, 76)}\n` +
                "        Declare o campo e atribua no corpo: " +
                "`--experimental-strip-types` recusa esta forma e derruba o " +
                "módulo inteiro em teste.");
  }
}

if (falhas.length) {
  // O rótulo é genérico porque este arquivo já verifica três coisas: conversão
  // de cor na saída do shader, crase dentro de template literal e parameter
  // property. "shader(s) sem decisão declarada" mandava procurar no lugar
  // errado nas duas últimas.
  console.log(`\n  ${falhas.length} problema(s) de código a corrigir:\n`);
  for (const f of falhas) console.log(`    X  ${f}`);
  console.log("");
  process.exit(1);
}
console.log(`  ok  ${n} verificações de shader, crase e construtor`);
if (avisos.length) {
  console.log(`  --  ${avisos.length} pendente(s) de exame, em A_EXAMINAR:`);
  for (const a of avisos) console.log(`        ${a}`);
}
