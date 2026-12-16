// src/terrain/analysis/atlas.ts
// -----------------------------------------------------------------------------
// OS PRODUTOS DA ANÁLISE COMO CAMADAS DA MESMA SUPERFÍCIE. (E7.4 / E7.5)
// -----------------------------------------------------------------------------
// A meta da E7.4 é "zero reconstruções da mesh ao alternar entre layers que
// usam a mesma superfície". O caminho para isso é o mesmo da E5.2 e da E5.3: a
// geometria não sabe o que está sendo mostrado. Quem sabe é um uniform
// (`uCamada`) e uma textura, e trocar de camada troca um número.
//
// -----------------------------------------------------------------------------
// UMA FATIA POR TILE DE ANÁLISE
// -----------------------------------------------------------------------------
// Os tiles DESENHADOS e os tiles ANALISADOS estão em níveis diferentes -- é a
// separação da E7.2. Com o zoom afastado, um tile visual cobre vários de
// análise; com o zoom fechado, um de análise cobre vários visuais. Por isso não
// dá para amarrar "uma textura por malha".
//
// A saída é uma textura em camadas (sampler2DArray) com UMA FATIA POR TILE DE
// ANÁLISE, dispostas na grade do plano. O fragmento acha a fatia pela sua
// própria posição projetada, e qualquer malha, de qualquer nível, lê a mesma
// textura.
//
// E há um motivo de orçamento para ser em fatias: a E3.4 limita a UNIDADE de
// upload a 2 MiB, e 16 tiles de 256² em RGBA8 somam 4 MiB. Uma textura única
// seria recusada pelo gerente de GPU, com razão. Em fatias, cada envio tem
// 256 KiB, e elas sobem à medida que a análise de cada tile termina.
//
// -----------------------------------------------------------------------------
// A CODIFICAÇÃO, E O QUE ELA CUSTA
// -----------------------------------------------------------------------------
// RGBA8, um byte por grandeza:
//
//   R  declividade, em RAIZ: código = 255 * sqrt(graus / 90). A raiz dá degraus
//      finos onde as classes de relevo são estreitas (plano vai até 1,72°) e
//      grossos onde não importam (acima de 37° tudo é escarpado).
//   G  orientação, linear: 360 / 255 = 1,41° por degrau.
//   B  sombreamento, linear: 1/255.
//   A  estado: 255 = com orientação; 128 = plano (orientação indefinida);
//      0 = SEM RESULTADO. Zero é também o que a textura contém onde nada foi
//      escrito -- de propósito: fatia que ainda não chegou lê "sem resultado",
//      e nunca "plano a 0°".
//
// Esta quantização é SÓ DA COR. Os números que a tela lê (resumo, legenda) vêm
// dos float32 da análise, não da textura.
//
// -----------------------------------------------------------------------------
// SEM CRASE NO GLSL
// -----------------------------------------------------------------------------
// O trecho de shader deste arquivo é montado por CONCATENAÇÃO de strings, e
// não por template literal. É a forma mais barata de obedecer à regra 1 do
// CLAUDE.md: sem template literal, não existe crase que possa fechar a string.
// E as constantes do shader saem dos MESMOS arrays que a legenda lê -- a cor
// da tela e a da legenda não têm como divergir.
// -----------------------------------------------------------------------------

import { sRGBparaLinear } from '../../malha/rampa.ts';
import type { Bounds, TileCoord } from '../core/contracts.ts';
import { tileEmMercator } from '../core/spatial.ts';
import type { PlanoDeAnalise } from './plano.ts';

export type Camada = 'elevacao' | 'declividade' | 'orientacao' | 'sombreamento';
export const CAMADAS: readonly Camada[] = ['elevacao', 'declividade', 'orientacao', 'sombreamento'];
/** O número que vai no uniform. */
export const INDICE_DA_CAMADA: Readonly<Record<Camada, number>> =
  { elevacao: 0, declividade: 1, orientacao: 2, sombreamento: 3 };

// -----------------------------------------------------------------------------
// Classes de declividade
// -----------------------------------------------------------------------------

/**
 * AS CLASSES DE RELEVO DA EMBRAPA, e não intervalos escolhidos olhando a tela.
 *
 * É a convenção que um leitor brasileiro de mapa de solo ou de aptidão agrícola
 * já conhece -- plano, suave ondulado, ondulado, forte ondulado, montanhoso,
 * escarpado --, e os limites são em PERCENTUAL de declive: 3, 8, 20, 45 e 75 %.
 * A análise calcula graus; a conversão é atan(p/100), e é ela que aparece no
 * shader. A legenda mostra as duas unidades.
 *
 * Paleta sequencial YlOrBr de seis classes (ColorBrewer), clara no plano e
 * escura no escarpado: a ordem das cores é a ordem do declive.
 */
export const CLASSES_DE_RELEVO = Object.freeze([
  { nome: 'Plano', ateP: 3, cor: '#ffffd4' },
  { nome: 'Suave ondulado', ateP: 8, cor: '#fee391' },
  { nome: 'Ondulado', ateP: 20, cor: '#fec44f' },
  { nome: 'Forte ondulado', ateP: 45, cor: '#fe9929' },
  { nome: 'Montanhoso', ateP: 75, cor: '#d95f0e' },
  { nome: 'Escarpado', ateP: Infinity, cor: '#993404' },
].map(c => Object.freeze({ ...c, ateGraus: Number.isFinite(c.ateP) ? Math.atan(c.ateP / 100) * 180 / Math.PI : 90 })));

export function classeDeDeclividade(graus: number): number {
  for (let k = 0; k < CLASSES_DE_RELEVO.length - 1; k++) if (graus < CLASSES_DE_RELEVO[k].ateGraus) return k;
  return CLASSES_DE_RELEVO.length - 1;
}

/**
 * OITO RUMOS, na paleta de orientação do ArcGIS.
 *
 * A mesma razão que levou a Horn na E7.1: o leitor que compara com outro SIG
 * deve ver a mesma cor para o mesmo rumo. Cada classe é centrada no rumo, com
 * 45° de largura -- o norte vai de 337,5° a 22,5°.
 */
export const RUMOS = Object.freeze([
  { sigla: 'N', nome: 'Norte', cor: '#ff0000' },
  { sigla: 'NE', nome: 'Nordeste', cor: '#ffa600' },
  { sigla: 'L', nome: 'Leste', cor: '#ffff00' },
  { sigla: 'SE', nome: 'Sudeste', cor: '#00ff00' },
  { sigla: 'S', nome: 'Sul', cor: '#00ffff' },
  { sigla: 'SO', nome: 'Sudoeste', cor: '#00a6ff' },
  { sigla: 'O', nome: 'Oeste', cor: '#0000ff' },
  { sigla: 'NO', nome: 'Noroeste', cor: '#ff00ff' },
].map(r => Object.freeze(r)));

export function rumoDe(graus: number): number {
  return Math.floor((((graus + 22.5) % 360) + 360) % 360 / 45) % 8;
}

/**
 * ABAIXO DISTO, A ORIENTAÇÃO NÃO É MOSTRADA COMO RUMO.
 *
 * O limite é o da classe "Plano" da EMBRAPA (3 %, 1,72°), e não um número
 * escolhido olhando a tela. O motivo é medido: na primeira execução sobre
 * Terrarium real (Serra do Mar, 21/09), a camada de orientação saiu como
 * confete no planalto e na baixada. O DEM guarda altitude em metros inteiros;
 * em terreno quase plano a janela 3x3 vê degraus de 1 m, e o rumo passa a ser
 * o do degrau, não o da encosta. A 70 m por célula, um degrau de 1 m entre
 * colunas extremas da janela vale ~0,4° -- o mesmo tamanho do declive real ali.
 *
 * O cálculo NÃO muda: a análise continua devolvendo o rumo exato (e NaN só no
 * declive zero). Muda o que a cor afirma. A legenda diz o limite.
 */
export const LIMITE_DA_ORIENTACAO_GRAUS = CLASSES_DE_RELEVO[0].ateGraus;

/** Cinza neutro: não pertence a nenhuma rampa, e não se confunde com um rumo. */
export const COR_PLANA = '#9e9e9e';
/**
 * "Sem resultado" é LISTRADO, e não uma cor. Uma cor lisa se leria como mais
 * uma classe; listras se leem como ausência em qualquer paleta.
 */
export const LISTRAS_SEM_RESULTADO = Object.freeze(['#2e3338', '#454c55']);

// -----------------------------------------------------------------------------
// Codificação
// -----------------------------------------------------------------------------

export const ESTADO = Object.freeze({ SEM_RESULTADO: 0, PLANO: 128, DEFINIDO: 255 });

export interface ProdutoParaAtlas {
  gradiente: { declividadeGraus: Float32Array; orientacaoGraus: Float32Array; valido: Uint8Array };
  sombreamento: Float32Array;
}

/**
 * Escreve um tile na sua fatia, com as linhas INVERTIDAS.
 *
 * A análise vem de norte para sul; a textura tem v = 0 embaixo. Inverter aqui
 * deixa o shader com uma conta só -- v cresce para o norte, como y projetado.
 */
export function codificarTile(p: ProdutoParaAtlas, T: number, destino: Uint8Array, fatia: number): void {
  const n = T * T;
  if (p.gradiente.valido.length !== n) throw new Error('Tile de análise com outro tamanho');
  const base = fatia * n * 4;
  if (base + n * 4 > destino.length) throw new Error('Fatia fora do atlas');
  const { declividadeGraus: d, orientacaoGraus: o, valido: v } = p.gradiente, s = p.sombreamento;
  for (let j = 0; j < T; j++) {
    const linha = base + (T - 1 - j) * T * 4;
    for (let i = 0; i < T; i++) {
      const k = j * T + i, q = linha + i * 4;
      if (!v[k]) { destino[q] = destino[q + 1] = destino[q + 2] = destino[q + 3] = 0; continue; }
      destino[q] = Math.round(255 * Math.sqrt(Math.min(90, Math.max(0, d[k])) / 90));
      const plano = Number.isNaN(o[k]);
      destino[q + 1] = plano ? 0 : Math.round(o[k] * 255 / 360) % 256;
      destino[q + 2] = Math.round(255 * Math.min(1, Math.max(0, s[k])));
      destino[q + 3] = plano ? ESTADO.PLANO : ESTADO.DEFINIDO;
    }
  }
}

/** O espelho do que o shader faz com um texel. Existe para o teste. */
export function decodificar(r: number, g: number, b: number, a: number) {
  if (a < 64) return { estado: 'sem-resultado' as const, declividade: null, orientacao: null, sombra: null, rumoVisivel: false };
  const declividade = 90 * (r / 255) ** 2;
  return {
    estado: a < 192 ? 'plano' as const : 'definido' as const,
    declividade,
    orientacao: a < 192 ? null : g * 360 / 255,
    /** o que a CAMADA mostra: rumo só com declive acima da classe Plano */
    rumoVisivel: a >= 192 && declividade >= LIMITE_DA_ORIENTACAO_GRAUS,
    sombra: b / 255,
  };
}

// -----------------------------------------------------------------------------
// Disposição das fatias
// -----------------------------------------------------------------------------

export interface LayoutDoAtlas {
  colunas: number;
  linhas: number;
  /** lado do tile de análise, em texels */
  lado: number;
  /** lado do tile, em metros projetados */
  vao: number;
  /** borda oeste e norte do atlas, em metros projetados, na cópia do mundo do recorte */
  oeste: number;
  norte: number;
  /** fatia de cada tile do plano, por "z/x/y" */
  fatias: Map<string, number>;
}

const chave = (c: TileCoord) => `${c.z}/${c.x}/${c.y}`;

/**
 * A grade do plano em metros projetados, na MESMA cópia do mundo que as malhas.
 *
 * `tileEmMercator` é a função que o backend usa para posicionar cada malha; se
 * o atlas usasse outra conta, um recorte sobre 180° teria a análise de um lado
 * desenhada sobre o terreno do outro.
 */
export function layoutDoAtlas(plano: PlanoDeAnalise, regiao: Bounds, lado: number): LayoutDoAtlas {
  if (!plano.tiles.length) throw new Error('Plano sem tiles');
  const caixas = plano.tiles.map(t => ({ t, m: tileEmMercator(t, regiao) }));
  const vao = caixas[0].m.span;
  const oeste = Math.min(...caixas.map(c => c.m.west));
  const norte = Math.max(...caixas.map(c => c.m.north));
  const colunas = Math.round((Math.max(...caixas.map(c => c.m.west + vao)) - oeste) / vao);
  const linhas = Math.round((norte - Math.min(...caixas.map(c => c.m.north - vao))) / vao);
  const fatias = new Map<string, number>();
  for (const { t, m } of caixas) {
    const col = Math.round((m.west - oeste) / vao), lin = Math.round((norte - m.north) / vao);
    fatias.set(chave(t), lin * colunas + col);
  }
  return { colunas, linhas, lado, vao, oeste, norte, fatias };
}

/**
 * O espelho, em JavaScript, da busca que o shader faz (`lerAnalise`).
 *
 * `x` e `y` em metros projetados absolutos. Devolve a fatia e o texel, ou null
 * fora do atlas. O teste usa isto para provar que o ponto no centro de uma
 * célula cai no texel onde `codificarTile` escreveu aquela célula.
 */
export function texelEm(l: LayoutDoAtlas, x: number, y: number) {
  const fx = (x - l.oeste) / l.vao, fy = (l.norte - y) / l.vao;
  const col = Math.floor(fx), lin = Math.floor(fy);
  if (col < 0 || lin < 0 || col >= l.colunas || lin >= l.linhas) return null;
  const u = fx - col, v = 1 - (fy - lin);
  return { fatia: lin * l.colunas + col,
    i: Math.min(l.lado - 1, Math.floor(u * l.lado)), jTextura: Math.min(l.lado - 1, Math.floor(v * l.lado)) };
}

// -----------------------------------------------------------------------------
// O trecho de GLSL
// -----------------------------------------------------------------------------

/** Cor sRGB em hexadecimal para vec3 em espaço LINEAR -- o shader do terreno trabalha em linear. */
function vec3Linear(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => sRGBparaLinear(v).toFixed(6));
  return 'vec3(' + c.join(',') + ')';
}
const f = (v: number) => v.toFixed(6);

/**
 * As funções de COR das camadas -- as mesmas nos dois painéis.
 *
 * O bloco por grade (o recorte 3D padrão) e o bloco por tiles pintam com estas
 * funções. Sem isso, a mesma encosta sairia "ondulado" num e "forte ondulado"
 * no outro, e ninguém saberia qual está certo.
 */
export function glslCoresDasCamadas(): string {
  const L: string[] = [];
  // Declividade por classe.
  L.push('vec3 corDaDeclividade(float g){');
  CLASSES_DE_RELEVO.forEach((c, k) => {
    if (k < CLASSES_DE_RELEVO.length - 1) L.push('  if(g<' + f(c.ateGraus) + ')return ' + vec3Linear(c.cor) + ';');
    else L.push('  return ' + vec3Linear(c.cor) + ';');
  });
  L.push('}');
  // Orientação por rumo.
  L.push('vec3 corDoRumo(float a){');
  L.push('  float k=mod(floor((a+22.5)/45.0),8.0);');
  RUMOS.forEach((r, k) => {
    if (k < RUMOS.length - 1) L.push('  if(k<' + f(k + 0.5) + ')return ' + vec3Linear(r.cor) + ';');
    else L.push('  return ' + vec3Linear(r.cor) + ';');
  });
  L.push('}');
  L.push('vec3 corSemResultado(vec2 frag){');
  L.push('  float s=step(0.5,fract((frag.x+frag.y)/10.0));');
  L.push('  return mix(' + vec3Linear(LISTRAS_SEM_RESULTADO[0]) + ',' + vec3Linear(LISTRAS_SEM_RESULTADO[1]) + ',s);');
  L.push('}');
  // Cinza de exibicao para linear -- o sombreamento e brilho, nao cor.
  L.push('vec3 cinzaLinear(float s){return vec3(s<=0.04045?s/12.92:pow((s+0.055)/1.055,2.4));}');
  // A luz de Horn/ESRI, a MESMA conta de derivadas.ts (funcao luz). O rumo
  // negativo e orientacao indefinida: o termo do azimute some.
  L.push('float luzDoRelevo(float declGraus,float rumoGraus,float azimute,float elevacao){');
  L.push('  float z=radians(90.0-elevacao),d=radians(declGraus);');
  L.push('  float r=rumoGraus<0.0?0.0:rumoGraus;');
  L.push('  return clamp(cos(z)*cos(d)+sin(z)*sin(d)*cos(radians(azimute-r)),0.0,1.0);');
  L.push('}');
  // O BLOCO PADRAO: RG8. R = declividade em raiz; G = rumo (0..252), 253 =
  // plano, 255 = sem resultado. A luz vem daqui, com o sol dos uniforms.
  L.push('vec4 corDaAnaliseDoBloco(vec2 t,float camada,float azimute,float elevacao){');
  L.push('  float g=floor(t.g*255.0+0.5);');
  L.push('  if(g>254.0)return vec4(0.0);');
  L.push('  float decl=90.0*t.r*t.r;');
  L.push('  bool plano=g>252.5;');
  L.push('  float rumo=plano?-1.0:g*360.0/253.0;');
  L.push('  if(camada<1.5)return vec4(corDaDeclividade(decl),1.0);');
  L.push('  if(camada<2.5){');
  L.push('    if(plano||decl<' + f(LIMITE_DA_ORIENTACAO_GRAUS) + ')return vec4(' + vec3Linear(COR_PLANA) + ',1.0);');
  L.push('    return vec4(corDoRumo(rumo),1.0);');
  L.push('  }');
  L.push('  return vec4(cinzaLinear(luzDoRelevo(decl,rumo,azimute,elevacao)),1.0);');
  L.push('}');
  return L.join('\n');
}

/**
 * A leitura do atlas em camadas do caminho por tiles. Espera os uniforms
 * uAnalise (sampler2DArray), uDesloc (vec2), uVao (float) e uGrade (vec2).
 */
export function glslLeituraDoAtlas(): string {
  const L: string[] = [];
  // A busca: posição local mais deslocamento, grade de fatias, texel.
  // Espelho em texelEm, acima.
  L.push('vec4 lerAnalise(vec2 xy){');
  L.push('  vec2 p=xy+uDesloc;');
  L.push('  float fx=p.x/uVao, fy=-p.y/uVao;');
  L.push('  float col=floor(fx), lin=floor(fy);');
  L.push('  if(col<0.0||lin<0.0||col>=uGrade.x||lin>=uGrade.y)return vec4(0.0);');
  L.push('  vec2 uv=vec2(fx-col,1.0-(fy-lin));');
  L.push('  return texture(uAnalise,vec3(uv,lin*uGrade.x+col));');
  L.push('}');
  // O texel vira cor. alfa 0 no resultado = sem resultado.
  L.push('vec4 corDaAnalise(vec4 t,float camada){');
  L.push('  float estado=t.a*255.0;');
  L.push('  if(estado<64.0)return vec4(0.0);');
  L.push('  if(camada<1.5)return vec4(corDaDeclividade(90.0*t.r*t.r),1.0);');
  L.push('  if(camada<2.5){');
  L.push('    if(estado<192.0||90.0*t.r*t.r<' + f(LIMITE_DA_ORIENTACAO_GRAUS) + ')return vec4(' + vec3Linear(COR_PLANA) + ',1.0);');
  L.push('    return vec4(corDoRumo(t.g*360.0),1.0);');
  L.push('  }');
  // O sombreamento é um BRILHO de exibição, como o cinza de qualquer SIG: vai
  // para linear antes, e o chunk de saída o devolve igual.
  L.push('  return vec4(cinzaLinear(t.b),1.0);');
  L.push('}');
  return L.join('\n');
}

/** As duas partes, na ordem: o caminho por tiles usa o conjunto inteiro. */
export function glslDasCamadas(): string {
  return glslCoresDasCamadas() + '\n' + glslLeituraDoAtlas();
}

// -----------------------------------------------------------------------------
// O formato do BLOCO PADRÃO (grade geográfica, uma textura só)
// -----------------------------------------------------------------------------

/** Rumo em 253 códigos (1,42° por degrau); 253 = plano; 255 = sem resultado. */
export const CODIGO_PLANO = 253, CODIGO_SEM_RESULTADO = 255;

/**
 * Declividade e orientação em RG8, linha 0 = NORTE.
 *
 * Dois bytes, e não quatro: o sombreamento sai no shader a partir destes dois
 * e do sol. Assim a textura do maior bloco (768 x 768) tem 1,18 MB -- dentro
 * da unidade de upload de 2 MiB da E3.4 -- e mover o sol não recalcula nada.
 */
export function codificarBloco(decl: Float32Array, orient: Float32Array, valido: Uint8Array, destino: Uint8Array): void {
  const n = valido.length;
  if (decl.length !== n || orient.length !== n || destino.length !== n * 2) throw new Error('Dimensões incompatíveis');
  for (let k = 0; k < n; k++) {
    const q = k * 2;
    if (!valido[k]) { destino[q] = 0; destino[q + 1] = CODIGO_SEM_RESULTADO; continue; }
    destino[q] = Math.round(255 * Math.sqrt(Math.min(90, Math.max(0, decl[k])) / 90));
    destino[q + 1] = Number.isNaN(orient[k]) ? CODIGO_PLANO : Math.round(orient[k] * 253 / 360) % 253;
  }
}

/** O espelho do que o shader faz com um texel do bloco. Existe para o teste. */
export function decodificarBloco(r: number, g: number) {
  if (g === CODIGO_SEM_RESULTADO) return { estado: 'sem-resultado' as const, declividade: null, orientacao: null };
  const declividade = 90 * (r / 255) ** 2;
  if (g === CODIGO_PLANO) return { estado: 'plano' as const, declividade, orientacao: null };
  return { estado: 'definido' as const, declividade, orientacao: g * 360 / 253 };
}
