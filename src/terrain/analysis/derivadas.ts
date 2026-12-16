// src/terrain/analysis/derivadas.ts
// -----------------------------------------------------------------------------
// DECLIVIDADE, ORIENTAÇÃO E SOMBREAMENTO. (E7.1)
// -----------------------------------------------------------------------------
// Três produtos derivados da mesma conta: as duas derivadas parciais do terreno
// numa janela 3x3. Feitos aqui, em aritmética pura, porque é assim que dá para
// compará-los com superfícies analíticas de referência — que é exatamente o que
// o critério de aceite da etapa pede.
//
// -----------------------------------------------------------------------------
// POR QUE HORN, E NÃO A DIFERENÇA SIMPLES
// -----------------------------------------------------------------------------
// A derivada mais óbvia é a diferença entre os dois vizinhos: (leste − oeste) /
// 2h. Ela é correta e é ruidosa: usa duas das oito células e herda o ruído das
// duas inteiro. Num DEM de radar, onde o ruído vertical é de metros e a célula
// tem dezenas, o resultado fica picotado.
//
// Horn (1981) pesa as oito vizinhas, com peso 2 nas ortogonais e 1 nas
// diagonais. É o que GDAL e ArcGIS implementam, e a escolha aqui NÃO é de gosto:
// é o que permite comparar o número deste aplicativo com o de qualquer outro
// SIG sobre o mesmo raster. Um algoritmo próprio tornaria toda divergência
// indistinguível de defeito.
//
// -----------------------------------------------------------------------------
// O ESPAÇAMENTO É DE CHÃO, E MUDA A CADA LINHA
// -----------------------------------------------------------------------------
// A grade está em Mercator, onde um metro projetado vale menos que um metro de
// chão — e quanto mais longe do equador, menos vale. O fator é cos(latitude).
//
// Mercator é CONFORME, então o mesmo fator vale em x e em y. Isso não é
// detalhe: se valesse só em x, a declividade sairia anisotrópica e a orientação
// giraria com a latitude.
//
// E o fator é calculado POR LINHA, não por tile. Num tile de nível baixo a
// latitude varia dezenas de graus entre a primeira e a última linha; usar o
// cosseno do centro daria declividade errada nas bordas — errada de um jeito
// suave e plausível, que é o pior.
//
// -----------------------------------------------------------------------------
// O HALO É EXIGÊNCIA, NÃO ENFEITE
// -----------------------------------------------------------------------------
// Uma janela 3x3 na borda do tile precisa de uma fileira de fora. Sem ela, só
// há três saídas, e duas são erradas: repetir a borda (inventa declividade
// zero), espelhar (inventa simetria), ou declarar a célula inválida (perde uma
// fileira por tile, e as costuras aparecem como linhas sem dado).
//
// Esta função não sabe o que é tile: ela recebe a grade JÁ COM halo e devolve o
// interior. Montar o halo a partir dos vizinhos é problema de quem lê, e
// separar as duas coisas é o que torna a equivalência testável — calcular a
// região inteira de uma vez tem que dar o mesmo que calcular em pedaços com
// halo.
// -----------------------------------------------------------------------------

import { latDeMercY } from '../../tiles.ts';
import { WORLD_METERS, MERCATOR_RADIUS } from '../core/spatial.ts';

export interface OpcoesDeDerivadas {
  /**
   * Azimute do sol em graus de bússola (0 = norte, 90 = leste).
   *
   * 315 (noroeste) é a convenção cartográfica, e ela existe por causa de uma
   * ilusão: iluminado de baixo, o relevo INVERTE na percepção — vales viram
   * cristas. Quase todo atlas do mundo ocidental ilumina do canto superior
   * esquerdo, e mudar isso faz a serra parecer um vale sem que ninguém saiba
   * dizer por quê.
   */
  azimuteGraus: number;
  /** Altura do sol acima do horizonte, em graus. */
  elevacaoGraus: number;
  /**
   * Exagero vertical aplicado À ANÁLISE. Padrão 1, e é para continuar 1.
   *
   * O exagero do DESENHO é outra coisa e mora no shader (E5.2). Se ele vazasse
   * para cá, mexer no controle mudaria a declividade calculada — e uma encosta
   * de 30° viraria uma de 70° porque alguém arrastou um deslizador. É
   * exatamente a dependência silenciosa que a E7.2 existe para impedir.
   */
  fatorZ: number;
}

export const OPCOES_PADRAO: OpcoesDeDerivadas = { azimuteGraus: 315, elevacaoGraus: 45, fatorZ: 1 };

export interface EntradaDeDerivadas {
  /** largura e altura INCLUINDO o halo */
  largura: number;
  altura: number;
  /** células de halo em cada lado; 1 basta para a janela 3x3 */
  halo: number;
  /** altitudes em metros, linha a linha, de norte para sul */
  alturas: Float32Array;
  /** 1 = medido; 0 = ausente */
  valido: Uint8Array;
  /** passo entre amostras, em metros PROJETADOS de Mercator */
  passoX: number;
  passoY: number;
  /** y projetado do centro da primeira linha (a mais ao norte, já com halo) */
  norteY: number;
  /**
   * GRADE GEOGRÁFICA, em vez de Mercator. (recorte 3D padrão)
   *
   * O bloco por grade amostra a caixa com passo constante em latitude e
   * longitude, e não em metros projetados. Forçá-lo pela conversão Mercator
   * daria um passo de chão errado em cada linha. Com este campo, o chão vem
   * direto dos graus: x = Δλ·R·cos(φ) da linha, y = Δφ·R. `passoX`, `passoY`
   * e `norteY` são ignorados. R é o raio do WGS84 usado em todo o projeto --
   * aproximação esférica, a mesma do Mercator.
   */
  geografica?: { dLngGraus: number; dLatGraus: number; latNorte: number };
  opcoes?: Partial<OpcoesDeDerivadas>;
}

export interface Derivadas {
  largura: number;
  altura: number;
  /** declividade em GRAUS, de 0 (plano) a 90 (parede) */
  declividadeGraus: Float32Array;
  /** orientação em graus de bússola; NaN onde é indefinida */
  orientacaoGraus: Float32Array;
  /** sombreamento de 0 (sombra) a 1 (luz de frente) */
  sombreamento: Float32Array;
  /** 1 = a célula tem resultado */
  valido: Uint8Array;
  /** células planas, onde a orientação é indefinida e não é norte */
  planas: number;
  /** células sem resultado por ausência de dado na janela */
  semDado: number;
  /** o que de fato foi usado, para quem precisa declarar na tela */
  opcoes: OpcoesDeDerivadas;
}

const GRAU = 180 / Math.PI;

/**
 * O sol, pré-calculado. `zenite` é o complemento da elevação: é ele que entra
 * na conta, e trocar um pelo outro produz um sombreamento invertido que parece
 * apenas "estranho".
 */
interface Sol { cosZ: number; sinZ: number; azimuteGraus: number }
function sol(o: OpcoesDeDerivadas): Sol {
  const zenite = (90 - o.elevacaoGraus) / GRAU;
  return { cosZ: Math.cos(zenite), sinZ: Math.sin(zenite), azimuteGraus: o.azimuteGraus };
}

/**
 * Sombreamento de Horn/ESRI numa célula. UMA definição só.
 *
 * Ela é chamada de dois lugares: do cálculo completo, logo depois do
 * gradiente, e de `sombrear`, que refaz a luz a partir de um gradiente já
 * guardado (E7.3). Se as duas tivessem cópias da fórmula, trocar o sol daria
 * uma sombra diferente da que se obtém recalculando tudo -- e a diferença
 * apareceria como uma costura entre tiles recalculados e tiles em cache.
 *
 * Azimute e orientação NA MESMA convenção (bússola). Manter as duas assim
 * dispensa a conversão para azimute matemático que as referências fazem: a
 * diferença entre dois ângulos é a mesma nas duas convenções a menos do sinal,
 * e o cosseno é par.
 *
 * Máximo quando a encosta olha para o sol; em célula plana o termo some e
 * sobra cos(zênite), que é o certo -- superfície horizontal recebe luz
 * proporcional à altura do sol.
 */
function luz(declRad: number, bussola: number, s: Sol): number {
  const paraLuz = Number.isNaN(bussola) ? 0 : bussola;
  const v = s.cosZ * Math.cos(declRad)
    + s.sinZ * Math.sin(declRad) * Math.cos((s.azimuteGraus - paraLuz) / GRAU);
  return Math.min(1, Math.max(0, v));
}

/**
 * As três derivadas, sobre a grade com halo. Devolve só o interior.
 */
export function derivadas(entrada: EntradaDeDerivadas): Derivadas {
  const { largura: W, altura: H, halo: k, alturas, valido, passoX, passoY, norteY } = entrada;
  const o: OpcoesDeDerivadas = { ...OPCOES_PADRAO, ...entrada.opcoes };
  if (!Number.isInteger(k) || k < 1) throw new Error('A janela 3x3 exige pelo menos uma célula de halo');
  if (W < 2 * k + 1 || H < 2 * k + 1) throw new Error('Grade menor que o halo pedido');
  const geo = entrada.geografica;
  if (geo) {
    if (!(geo.dLngGraus > 0) || !(geo.dLatGraus > 0) || !Number.isFinite(geo.latNorte)) throw new Error('Passo geográfico inválido');
  } else if (!(passoX > 0) || !(passoY > 0)) throw new Error('Passo projetado inválido');
  if (alturas.length !== W * H || valido.length !== W * H) throw new Error('Dimensões incompatíveis');
  if (!(o.fatorZ > 0)) throw new Error('Fator Z inválido');

  const w = W - 2 * k, h = H - 2 * k;
  const decl = new Float32Array(w * h);
  const orient = new Float32Array(w * h);
  const sombra = new Float32Array(w * h);
  const ok = new Uint8Array(w * h);
  let planas = 0, semDado = 0;

  const s = sol(o);

  for (let j = 0; j < h; j++) {
    const linha = j + k;

    // COSSENO DA LATITUDE DESTA LINHA. Ver a nota do cabeçalho: por linha, e
    // não por tile, e o mesmo fator em x e em y porque Mercator é conforme.
    let chaoX: number, chaoY: number;
    if (geo) {
      const lat = geo.latNorte - geo.dLatGraus * linha;
      chaoX = geo.dLngGraus / GRAU * MERCATOR_RADIUS * Math.max(1e-6, Math.cos(lat / GRAU));
      chaoY = geo.dLatGraus / GRAU * MERCATOR_RADIUS;
    } else {
      const y = norteY - passoY * linha;
      const lat = latDeMercY(0.5 - y / WORLD_METERS);
      const cosLat = Math.max(1e-6, Math.cos(lat / GRAU));
      chaoX = passoX * cosLat; chaoY = passoY * cosLat;
    }

    for (let i = 0; i < w; i++) {
      const col = i + k;
      const saida = j * w + i;

      // A janela, em índices da grade com halo.
      const c = linha * W + col;
      const idx = [
        c - W - 1, c - W, c - W + 1,
        c - 1, c, c + 1,
        c + W - 1, c + W, c + W + 1,
      ];
      // UMA célula ausente na janela invalida a saída.
      //
      // A alternativa -- calcular com as que existem -- devolveria um número
      // que parece medido e não é: a derivada de um buraco tem o valor que a
      // vizinhança escolheu, não o que o terreno tem.
      let temTudo = true;
      for (const t of idx) if (!valido[t] || !Number.isFinite(alturas[t])) { temTudo = false; break; }
      if (!temTudo) { semDado++; orient[saida] = NaN; continue; }

      const [a, b, cN, d, , f, g, hS, iSE] = idx.map(t => alturas[t] * o.fatorZ);

      // Horn (1981). Pesos 1-2-1; o 8 no denominador é a soma dos pesos de um
      // lado (1+2+1) vezes os dois passos entre as colunas extremas.
      //
      // ATENÇÃO AO SINAL, que é onde esta conta costuma sair plausível e
      // errada. Como está escrito -- oeste menos leste, sul menos norte -- o
      // resultado é o gradiente NEGATIVO, ou seja o vetor que aponta LADEIRA
      // ABAIXO, com componentes (leste, norte). É exatamente o que a orientação
      // precisa, e por isso não há troca de sinal depois.
      const desceLeste = ((a + 2 * d + g) - (cN + 2 * f + iSE)) / (8 * chaoX);
      const desceNorte = ((g + 2 * hS + iSE) - (a + 2 * b + cN)) / (8 * chaoY);

      const declive = Math.hypot(desceLeste, desceNorte);
      const declRad = Math.atan(declive);
      decl[saida] = declRad * GRAU;
      ok[saida] = 1;

      // ORIENTAÇÃO INDEFINIDA EM ÁREA PLANA, e não "norte".
      //
      // Com gradiente nulo, `atan2(0, 0)` devolve 0 -- que lido como bússola é
      // norte. Uma planície inteira sairia apontando para o mesmo lado, e a
      // camada mostraria uma estrutura que não existe. Aqui vira NaN, e a
      // interface tem que dizer "indefinida" (E7.5).
      let bussola = NaN;
      if (declive === 0) { orient[saida] = NaN; planas++; }
      else {
        // Rumo de bússola: zero no norte, crescendo no sentido horário. É
        // `atan2(componente leste, componente norte)` -- e não o `atan2(y, x)`
        // da matemática, que mede de leste no anti-horário.
        bussola = Math.atan2(desceLeste, desceNorte) * GRAU;
        if (bussola < 0) bussola += 360;
        orient[saida] = bussola;
      }

      sombra[saida] = luz(declRad, bussola, s);
    }
  }

  return { largura: w, altura: h, declividadeGraus: decl, orientacaoGraus: orient,
    sombreamento: sombra, valido: ok, planas, semDado, opcoes: o };
}

/** O que `sombrear` precisa: o gradiente, sem as altitudes. */
export interface GradienteGuardado {
  declividadeGraus: Float32Array;
  orientacaoGraus: Float32Array;
  valido: Uint8Array;
}

/**
 * REFAZ SÓ A LUZ, a partir de um gradiente já calculado. (E7.3)
 *
 * Mover o sol não muda o terreno. Declividade e orientação dependem das
 * altitudes e do fator Z; o sombreamento depende delas E do sol. Separar as
 * duas é o que faz "uma alteração de parâmetro invalidar somente os produtos
 * afetados": trocar o azimute não relê DEM, não monta halo e não refaz Horn --
 * só esta conta, que é uma passada de trigonometria por célula.
 *
 * A igualdade bit a bit com o cálculo completo NÃO é garantida, e é bom
 * saber por quê: lá a luz usa a declividade em float64, recém-calculada; aqui
 * ela volta do float32 guardado. Medido em `test/terrain-analise.mjs`, a
 * diferença saiu zero depois do arredondamento da saída para float32 -- mas o
 * teste exige só < 1e-6, que é o que se pode prometer.
 */
export function sombrear(g: GradienteGuardado, opcoes?: Partial<OpcoesDeDerivadas>): Float32Array {
  const o: OpcoesDeDerivadas = { ...OPCOES_PADRAO, ...opcoes };
  const n = g.valido.length;
  if (g.declividadeGraus.length !== n || g.orientacaoGraus.length !== n) throw new Error('Dimensões incompatíveis');
  const s = sol(o), saida = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    if (!g.valido[k]) continue;
    saida[k] = luz(g.declividadeGraus[k] / GRAU, g.orientacaoGraus[k], s);
  }
  return saida;
}
