// server/geotiff.js
// -----------------------------------------------------------------------------
// LEITOR MÍNIMO DE GEOTIFF, POR JANELA, SEM CARREGAR O ARQUIVO. (27/09/2026)
// -----------------------------------------------------------------------------
// Para a batimetria do GEBCO (server/gebco.js). Um tile de 90°x90° do GEBCO
// tem 21.600 x 21.600 amostras Int16 -- ~0,9 GB --, e o servidor precisa de
// algumas centenas de pixels por pedido. Então: lê o cabeçalho e o diretório
// de tags uma vez, e a cada janela só as faixas (strips) ou blocos (tiles) que
// ela cruza, direto do disco, com um cache pequeno das últimas decodificadas.
//
// Cobre o que o GDAL escreve por padrão: TIFF clássico (não BigTIFF), ordem de
// bytes das duas, strips ou tiles, uma amostra por pixel, inteiro ou float,
// sem compressão / LZW / Deflate, com ou sem preditor horizontal. Fora disso,
// recusa com a razão -- nunca lê errado em silêncio.
//
// A georreferência sai de ModelTiepoint + ModelPixelScale, e o tipo de raster
// (GTRasterTypeGeoKey) decide se a amostra é a CÉLULA (PixelIsArea, o padrão)
// ou o PONTO no canto: é meio pixel -- 230 m no GEBCO --, e erro de meio pixel
// numa costa é um canal deslocado.
// -----------------------------------------------------------------------------

import { openSync, readSync, closeSync, fstatSync } from "node:fs";
import { inflateSync } from "node:zlib";

const TIPO_BYTES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

/**
 * De onde os bytes vêm. (14/10/2026)
 *
 * O leitor nasceu amarrado a um descritor de arquivo, e isso bastava para o
 * GEBCO, que mora em disco. O Copernicus DEM não: são 42 MB por grau quadrado,
 * ~29 GB só para o Brasil, e só se precisa da janela que está na tela. A fonte
 * virou uma peça trocável para que o MESMO decodificador sirva aos dois —
 * disco e faixa de HTTP. Ver server/cog.js.
 *
 * O contrato é deliberadamente SÍNCRONO: `ler` devolve bytes na hora. Quem lê
 * de rede resolve isso buscando ANTES (`garantir`), e não transformando o
 * decodificador inteiro em assíncrono — que mudaria toda a cadeia do GEBCO
 * para resolver um problema que é só da fonte nova.
 */
export class FonteLocal {
  constructor(caminho) {
    this.nome = caminho;
    this.fd = openSync(caminho, "r");
    this.tamanho = fstatSync(this.fd).size;
  }
  ler(pos, n) {
    const b = Buffer.alloc(n);
    const lidos = readSync(this.fd, b, 0, n, pos);
    if (lidos < n) throw new Error("GeoTIFF: leitura além do fim do arquivo");
    return b;
  }
  fechar() { try { closeSync(this.fd); } catch { /* já fechado */ } }
}

export class GeoTiff {
  /** `origem` é um caminho em disco ou uma fonte com `ler(pos, n)` síncrono. */
  constructor(origem) {
    this.fonte = typeof origem === "string" ? new FonteLocal(origem) : origem;
    this.caminho = this.fonte.nome;
    this.tamanho = this.fonte.tamanho;
    this.cache = new Map();
    const h = this.ler(0, 8);
    const ordem = h.toString("latin1", 0, 2);
    if (ordem !== "II" && ordem !== "MM") throw new Error("GeoTIFF: assinatura inválida");
    this.le = ordem === "II";
    const magico = this.u16(h, 2);
    if (magico === 43) throw new Error("GeoTIFF: BigTIFF ainda não suportado");
    if (magico !== 42) throw new Error("GeoTIFF: não é TIFF");
    this.tags = this.lerIfd(this.u32(h, 4));
    const t = this.tags;
    const um = (k, pad) => (t.has(k) ? t.get(k)[0] : pad);
    this.largura = um(256); this.altura = um(257);
    this.bits = um(258, 1); this.compressao = um(259, 1); this.amostras = um(277, 1);
    this.preditor = um(317, 1); this.formato = um(339, 1);
    if (this.amostras !== 1) throw new Error(`GeoTIFF: ${this.amostras} amostras por pixel (só 1)`);
    if (![1, 5, 8, 32946].includes(this.compressao)) throw new Error(`GeoTIFF: compressão ${this.compressao} não suportada`);
    if (![1, 2, 3].includes(this.preditor)) throw new Error(`GeoTIFF: preditor ${this.preditor} não suportado`);
    if (t.has(322)) {
      this.blocoL = um(322); this.blocoA = um(323);
      this.offsets = t.get(324); this.contagens = t.get(325);
    } else {
      this.blocoL = this.largura; this.blocoA = Math.min(um(278, this.altura), this.altura);
      this.offsets = t.get(273); this.contagens = t.get(279);
    }
    this.blocosX = Math.ceil(this.largura / this.blocoL);
    const escala = t.get(33550), amarra = t.get(33922);
    if (!escala || !amarra) throw new Error("GeoTIFF: sem georreferência (ModelPixelScale/ModelTiepoint)");
    // GeoKeyDirectory: [versão, rev, menor, n, (chave, local, contagem, valor)...]
    let tipoRaster = 1;
    const gk = t.get(34735);
    if (gk) for (let i = 4; i + 3 < gk.length; i += 4) if (gk[i] === 1025) tipoRaster = gk[i + 3];
    this.dx = escala[0]; this.dy = escala[1];
    // Canto noroeste da CÉLULA (0,0). Em PixelIsPoint o tiepoint é o centro.
    const meio = tipoRaster === 2 ? 0.5 : 0;
    this.oeste = amarra[3] - (amarra[0] + meio) * this.dx;
    this.norte = amarra[4] + (amarra[1] + meio) * this.dy;
    const nd = t.get(42113);
    this.semDado = nd != null ? Number(String(nd).replace(/\0/g, "").trim()) : null;
  }

  fechar() { this.fonte.fechar?.(); }

  ler(pos, n) { return this.fonte.ler(pos, n); }
  u16(b, o) { return this.le ? b.readUInt16LE(o) : b.readUInt16BE(o); }
  u32(b, o) { return this.le ? b.readUInt32LE(o) : b.readUInt32BE(o); }

  lerIfd(pos) {
    const n = this.u16(this.ler(pos, 2), 0);
    const e = this.ler(pos + 2, n * 12);
    const tags = new Map();
    for (let k = 0; k < n; k++) {
      const o = k * 12, tag = this.u16(e, o), tipo = this.u16(e, o + 2), cont = this.u32(e, o + 4);
      const tb = TIPO_BYTES[tipo]; if (!tb) continue;
      const bytes = tb * cont;
      const dado = bytes <= 4 ? e.subarray(o + 8, o + 12) : this.ler(this.u32(e, o + 8), bytes);
      tags.set(tag, this.valores(dado, tipo, cont));
    }
    return tags;
  }

  valores(b, tipo, n) {
    if (tipo === 2) return b.toString("latin1", 0, n);
    const out = new Array(n), le = this.le;
    for (let i = 0; i < n; i++) {
      switch (tipo) {
        case 1: case 7: out[i] = b[i]; break;
        case 6: out[i] = b.readInt8(i); break;
        case 3: out[i] = le ? b.readUInt16LE(i * 2) : b.readUInt16BE(i * 2); break;
        case 8: out[i] = le ? b.readInt16LE(i * 2) : b.readInt16BE(i * 2); break;
        case 4: out[i] = le ? b.readUInt32LE(i * 4) : b.readUInt32BE(i * 4); break;
        case 9: out[i] = le ? b.readInt32LE(i * 4) : b.readInt32BE(i * 4); break;
        case 11: out[i] = le ? b.readFloatLE(i * 4) : b.readFloatBE(i * 4); break;
        case 12: out[i] = le ? b.readDoubleLE(i * 8) : b.readDoubleBE(i * 8); break;
        case 5: out[i] = (le ? b.readUInt32LE(i * 8) : b.readUInt32BE(i * 8)) / (le ? b.readUInt32LE(i * 8 + 4) : b.readUInt32BE(i * 8 + 4)); break;
        case 10: out[i] = (le ? b.readInt32LE(i * 8) : b.readInt32BE(i * 8)) / (le ? b.readInt32LE(i * 8 + 4) : b.readInt32BE(i * 8 + 4)); break;
      }
    }
    return out;
  }

  /** Um bloco (strip ou tile) decodificado, como Float32Array de blocoL x blocoA. */
  bloco(k) {
    const achado = this.cache.get(k);
    if (achado) { this.cache.delete(k); this.cache.set(k, achado); return achado; }
    let bruto = this.ler(this.offsets[k], this.contagens[k]);
    if (this.compressao === 8 || this.compressao === 32946) bruto = inflateSync(bruto);
    else if (this.compressao === 5) bruto = lzw(bruto);
    const L = this.blocoL, A = this.blocoA, bpp = this.bits / 8, n = L * A;
    // O PREDITOR 3 MEXE NOS BYTES, e por isso é desfeito ANTES da leitura da
    // amostra -- o 2, que é aritmético, é desfeito depois.
    if (this.preditor === 3) bruto = desfazerPreditorFlutuante(bruto, L, bpp, this.amostras, this.le);
    const out = new Float32Array(n).fill(NaN);
    const ler = leitorDeAmostra(this.bits, this.formato, this.le);
    const disp = Math.min(n, Math.floor(bruto.length / bpp));
    for (let i = 0; i < disp; i++) out[i] = ler(bruto, i * bpp);
    if (this.preditor === 2) {
      // Diferença horizontal, na aritmética do tipo inteiro (com estouro).
      const modulo = 2 ** this.bits, assinado = this.formato === 2;
      for (let y = 0; y < A; y++) for (let x = 1; x < L; x++) {
        let v = (out[y * L + x] + out[y * L + x - 1]) % modulo;
        if (v < 0) v += modulo;
        if (assinado && v >= modulo / 2) v -= modulo;
        out[y * L + x] = v;
      }
    }
    if (this.semDado != null && Number.isFinite(this.semDado)) for (let i = 0; i < n; i++) if (out[i] === this.semDado) out[i] = NaN;
    this.cache.set(k, out);
    if (this.cache.size > 48) this.cache.delete(this.cache.keys().next().value);
    return out;
  }

  /** Os blocos que uma janela toca, como [bx, by]. */
  blocosDaJanela(x0, y0, w, h) {
    const bx0 = Math.max(0, Math.floor(x0 / this.blocoL)), bx1 = Math.min(this.blocosX - 1, Math.floor((x0 + w - 1) / this.blocoL));
    const by0 = Math.max(0, Math.floor(y0 / this.blocoA)), by1 = Math.min(Math.ceil(this.altura / this.blocoA) - 1, Math.floor((y0 + h - 1) / this.blocoA));
    const fora = [];
    for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) fora.push([bx, by]);
    return fora;
  }

  /**
   * Garante que os bytes da janela estão à mão, se a fonte precisar buscá-los.
   *
   * Chamar isto antes de `janela` é o que permite uma fonte de rede: ela busca
   * em lote, e a decodificação segue síncrona. Numa fonte de disco é um no-op.
   */
  async prepararJanela(x0, y0, w, h) {
    if (!this.fonte.garantir) return;
    const faixas = this.blocosDaJanela(x0, y0, w, h)
      .map(([bx, by]) => by * this.blocosX + bx)
      .filter((k) => !this.cache.has(k))
      .map((k) => [this.offsets[k], this.contagens[k]]);
    if (faixas.length) await this.fonte.garantir(faixas);
  }

  /** Janela [x0, x0+w) x [y0, y0+h) em pixels; fora do raster sai NaN. */
  janela(x0, y0, w, h) {
    const out = new Float32Array(w * h).fill(NaN);
    for (const [bx, by] of this.blocosDaJanela(x0, y0, w, h)) {
      const b = this.bloco(by * this.blocosX + bx);
      const ox = bx * this.blocoL, oy = by * this.blocoA;
      const ya = Math.max(y0, oy), yb = Math.min(y0 + h, oy + this.blocoA, this.altura);
      const xa = Math.max(x0, ox), xb = Math.min(x0 + w, ox + this.blocoL, this.largura);
      for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++)
        out[(y - y0) * w + (x - x0)] = b[(y - oy) * this.blocoL + (x - ox)];
    }
    return out;
  }

  /** Pixel (coluna, linha) de uma coordenada geográfica. Fracionário. */
  pixelDe(lng, lat) {
    return [(lng - this.oeste) / this.dx, (this.norte - lat) / this.dy];
  }

  /** Extensão geográfica: [oeste, sul, leste, norte]. */
  get caixa() { return [this.oeste, this.norte - this.altura * this.dy, this.oeste + this.largura * this.dx, this.norte]; }
}

/**
 * Desfaz o PREDITOR DE PONTO FLUTUANTE (TIFF, preditor 3).
 *
 * Ele é o que faltava para o projeto ler o Copernicus DEM GLO-30, que é o
 * degrau seguinte do §3.1 do docs/PLANO-OSM.md. O GDAL escreve Float32 com ele
 * por padrão (`PREDICTOR=3`), e sem isto o leitor recusava o arquivo inteiro —
 * corretamente, que é o que esta classe faz de melhor: nunca lê errado em
 * silêncio.
 *
 * O QUE ELE FAZ, e por que é em duas etapas. Deflate comprime bem sequências
 * de bytes parecidos, e dois floats vizinhos de um terreno suave têm expoente
 * e byte alto quase iguais mas byte baixo totalmente diferente. Então o
 * codificador primeiro SEPARA os bytes da linha em planos por significância
 * (todos os bytes mais significativos, depois todos os segundos, ...) e só
 * então tira a diferença de byte vizinho a byte vizinho. A primeira etapa é
 * que dá o ganho; a segunda é a mesma do preditor 2.
 *
 * Desfazer é inverter na ordem oposta: somar as diferenças, e depois remontar
 * cada amostra a partir dos planos. A ORDEM DOS BYTES da amostra remontada é a
 * do ARQUIVO -- os planos são sempre do mais significativo para o menos (TIFF
 * Technical Note 3), então num arquivo little-endian o byte 0 da amostra vem
 * do ÚLTIMO plano. Trocar isso dá float com expoente aleatório, ou seja
 * altitudes da ordem de 10³⁸, e não um erro.
 *
 * O passo da diferença é o número de AMOSTRAS POR PIXEL, como no libtiff.
 */
export function desfazerPreditorFlutuante(bruto, largura, bpp, amostras, le) {
  const porLinha = largura * bpp * amostras;
  const porPlano = largura * amostras;
  const out = Buffer.alloc(bruto.length);
  const tmp = Buffer.alloc(porLinha);
  for (let ini = 0; ini < bruto.length; ini += porLinha) {
    const n = Math.min(porLinha, bruto.length - ini);
    bruto.copy(tmp, 0, ini, ini + n);
    for (let i = amostras; i < n; i++) tmp[i] = (tmp[i] + tmp[i - amostras]) & 0xff;
    for (let c = 0; c < porPlano; c++) {
      for (let b = 0; b < bpp; b++) {
        const plano = le ? bpp - 1 - b : b;
        const de = plano * porPlano + c;
        if (de < n) out[ini + bpp * c + b] = tmp[de];
      }
    }
  }
  return out;
}

function leitorDeAmostra(bits, formato, le) {
  if (formato === 3 && bits === 32) return (b, o) => (le ? b.readFloatLE(o) : b.readFloatBE(o));
  if (formato === 3 && bits === 64) return (b, o) => (le ? b.readDoubleLE(o) : b.readDoubleBE(o));
  if (formato === 2 && bits === 16) return (b, o) => (le ? b.readInt16LE(o) : b.readInt16BE(o));
  if (formato === 2 && bits === 32) return (b, o) => (le ? b.readInt32LE(o) : b.readInt32BE(o));
  if (formato === 2 && bits === 8) return (b, o) => b.readInt8(o);
  if (formato === 1 && bits === 16) return (b, o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  if (formato === 1 && bits === 32) return (b, o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  if (formato === 1 && bits === 8) return (b, o) => b[o];
  throw new Error(`GeoTIFF: amostra de ${bits} bits no formato ${formato} não suportada`);
}

/** LZW do TIFF (MSB primeiro, códigos de 9 a 12 bits, troca antecipada). */
export function lzw(entrada) {
  const saida = [];
  let dic = [], bits = 9, pos = 0, anterior = null;
  const reiniciar = () => { dic = []; for (let i = 0; i < 256; i++) dic.push([i]); dic.push(null, null); bits = 9; };
  const ler = () => {
    let v = 0;
    for (let i = 0; i < bits; i++) {
      const byte = entrada[(pos + i) >> 3];
      if (byte === undefined) return 257;
      v = (v << 1) | ((byte >> (7 - ((pos + i) & 7))) & 1);
    }
    pos += bits;
    return v;
  };
  reiniciar();
  for (;;) {
    const c = ler();
    if (c === 257) break;
    if (c === 256) { reiniciar(); anterior = null; continue; }
    let seq;
    if (c < dic.length && dic[c]) seq = dic[c];
    else if (anterior) seq = [...anterior, anterior[0]];
    else throw new Error("GeoTIFF: LZW corrompido");
    for (const v of seq) saida.push(v);
    if (anterior) dic.push([...anterior, seq[0]]);
    anterior = seq;
    if (dic.length + 1 >= 1 << bits && bits < 12) bits++;
  }
  return Buffer.from(saida);
}
