// server/mvt.js
// -----------------------------------------------------------------------------
// LEITOR MÍNIMO DE MAPBOX VECTOR TILE (MVT 2.1), sem dependência.
// -----------------------------------------------------------------------------
// Serve às estradas do OpenStreetMap (server/estradas.js). É o suficiente para
// ler camadas, atributos e geometria de LINHA -- o que as estradas pedem -- e
// nada além. Mesma escolha do leitor de GRIB2 do projeto: um formato estável,
// descrito numa página de especificação, não justifica uma dependência.
//
// Conferido contra o leitor de referência (@mapbox/vector-tile) nos tiles
// reais de Bangkok do pacote @mapbox/mvt-fixtures, em 27/09/2026: 13.003
// feições, zero diferenças -- depois de corrigir o int64 negativo. Mesmas
// camadas, mesmas feições, mesmos atributos e mesmas coordenadas em todos.
// Ver test/estradas.mjs para o teste que roda sem esses pacotes.
//
// Especificação: https://github.com/mapbox/vector-tile-spec/tree/master/2.1
// -----------------------------------------------------------------------------

/** Leitor de protobuf: só os tipos de fio que o MVT usa (varint, 64, len, 32). */
class Leitor {
  constructor(buf, ini = 0, fim = buf.length) { this.buf = buf; this.pos = ini; this.fim = fim; }
  get acabou() { return this.pos >= this.fim; }
  varint() {
    let r = 0, mult = 1, b;
    do {
      if (this.pos >= this.fim) throw new Error("MVT: varint truncado");
      b = this.buf[this.pos++];
      r += (b & 0x7f) * mult;
      mult *= 128;
    } while (b & 0x80);
    return r;
  }
  /**
   * int64 COM SINAL. Negativo no protobuf é complemento de dois em 10 bytes:
   * lido como número comum vira 2^64 − n, que em double arredonda para 2^64 e
   * perde o valor (achado na conferência: "ele" de −50 lido como 1,8e19).
   */
  int64() {
    let r = 0n, desloc = 0n, b;
    do {
      if (this.pos >= this.fim) throw new Error("MVT: varint truncado");
      b = this.buf[this.pos++];
      r |= BigInt(b & 0x7f) << desloc;
      desloc += 7n;
    } while (b & 0x80);
    return Number(BigInt.asIntN(64, r));
  }
  /** Cabeçalho do campo: [número, tipo de fio]. */
  campo() { const v = this.varint(); return [Math.floor(v / 8), v & 7]; }
  bytes() { const n = this.varint(); const ini = this.pos; this.pos += n; if (this.pos > this.fim) throw new Error("MVT: campo truncado"); return [ini, this.pos]; }
  texto() { const [a, b] = this.bytes(); return this.buf.toString("utf8", a, b); }
  pular(tipo) {
    if (tipo === 0) this.varint();
    else if (tipo === 1) this.pos += 8;
    else if (tipo === 2) this.bytes();
    else if (tipo === 5) this.pos += 4;
    else throw new Error(`MVT: tipo de fio ${tipo} desconhecido`);
  }
  /** Varints empacotados (tags, geometria). */
  empacotados() {
    const [a, b] = this.bytes();
    const sub = new Leitor(this.buf, a, b), out = [];
    while (!sub.acabou) out.push(sub.varint());
    return out;
  }
}

const zigzag = (n) => (n % 2 === 0 ? n / 2 : -(n + 1) / 2);

function lerValor(l, a, b) {
  const s = new Leitor(l.buf, a, b);
  let v = null;
  while (!s.acabou) {
    const [n, t] = s.campo();
    if (n === 1 && t === 2) v = s.texto();
    else if (n === 2 && t === 5) { v = s.buf.readFloatLE(s.pos); s.pos += 4; }
    else if (n === 3 && t === 1) { v = s.buf.readDoubleLE(s.pos); s.pos += 8; }
    else if (n === 4 && t === 0) v = s.int64();
    else if (n === 5 && t === 0) v = s.varint();   // uint64
    else if (n === 6 && t === 0) v = zigzag(s.varint());
    else if (n === 7 && t === 0) v = s.varint() !== 0;
    else s.pular(t);
  }
  return v;
}

/**
 * Geometria em coordenadas do tile (0..extent). Devolve uma lista de anéis ou
 * linhas: cada MoveTo abre uma nova.
 */
export function lerGeometria(cmds) {
  const partes = [];
  let x = 0, y = 0, atual = null, i = 0;
  while (i < cmds.length) {
    const c = cmds[i++], id = c & 7, n = c >> 3;
    if (id === 1 || id === 2) {
      for (let k = 0; k < n; k++) {
        x += zigzag(cmds[i++]); y += zigzag(cmds[i++]);
        if (id === 1) { atual = [[x, y]]; partes.push(atual); }
        else if (atual) atual.push([x, y]);
      }
    } else if (id === 7) {
      if (atual && atual.length) atual.push([atual[0][0], atual[0][1]]);
    } else throw new Error(`MVT: comando ${id} desconhecido`);
  }
  return partes;
}

/**
 * Lê o tile inteiro. `so` restringe às camadas pedidas (as outras são puladas
 * sem decodificar as feições -- a de estradas é uma entre ~20).
 *
 * @returns {{ nome: string, extent: number, feicoes: { tipo: number, props: Record<string, unknown>, geometria: number[] }[] }[]}
 */
export function lerMVT(buf, so = null) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const l = new Leitor(b);
  const camadas = [];
  while (!l.acabou) {
    const [n, t] = l.campo();
    if (n !== 3 || t !== 2) { l.pular(t); continue; }
    const [a, z] = l.bytes();
    const c = lerCamada(b, a, z, so);
    if (c) camadas.push(c);
  }
  return camadas;
}

function lerCamada(buf, a, z, so) {
  const l = new Leitor(buf, a, z);
  let nome = "", extent = 4096;
  const chaves = [], valores = [], brutas = [];
  while (!l.acabou) {
    const [n, t] = l.campo();
    if (n === 1 && t === 2) {
      nome = l.texto();
      // O nome vem primeiro nos tiles bem formados; se não interessa, pula.
      if (so && !so.includes(nome)) return null;
    }
    else if (n === 2 && t === 2) brutas.push(l.bytes());
    else if (n === 3 && t === 2) chaves.push(l.texto());
    else if (n === 4 && t === 2) { const [va, vb] = l.bytes(); valores.push(lerValor(l, va, vb)); }
    else if (n === 5 && t === 0) extent = l.varint();
    else l.pular(t);
  }
  if (so && !so.includes(nome)) return null;
  const feicoes = brutas.map(([fa, fb]) => {
    const f = new Leitor(buf, fa, fb);
    let tipo = 0, tags = [], geometria = [];
    while (!f.acabou) {
      const [n, t] = f.campo();
      if (n === 2 && t === 2) tags = f.empacotados();
      else if (n === 3 && t === 0) tipo = f.varint();
      else if (n === 4 && t === 2) geometria = f.empacotados();
      else f.pular(t);
    }
    const props = {};
    for (let i = 0; i + 1 < tags.length; i += 2) props[chaves[tags[i]]] = valores[tags[i + 1]];
    return { tipo, props, geometria };
  });
  return { nome, extent, feicoes };
}

/** Tipos de geometria do MVT. */
export const PONTO = 1, LINHA = 2, POLIGONO = 3;
