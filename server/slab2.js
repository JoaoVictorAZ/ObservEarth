// server/slab2.js
// -----------------------------------------------------------------------------
// A PLACA QUE MERGULHA: O MODELO SLAB2 DA USGS. (27/09/2026)
// -----------------------------------------------------------------------------
// Hayes, G., 2018, Slab2 - A Comprehensive Subduction Zone Geometry Model:
// U.S. Geological Survey data release, https://doi.org/10.5066/F7PV6JNV.
//
// A superfície do topo da placa em subducção, em grade de 0,05°, por região
// (sam = América do Sul, etc.). É o que falta ao subsolo do recorte: os
// hipocentros mostram ONDE a Terra quebra; a placa mostra O QUE está quebrando.
//
// O ARQUIVO É O .xyz, e não o .grd. O .grd do ScienceBase é HDF5 (netCDF-4),
// que pediria uma biblioteca inteira; o .xyz é texto `lon,lat,prof` e cabe
// num laço. Conferido no arquivo real da América do Sul (27/09): 744.261
// linhas = 581 longitudes x 1.281 latitudes, longitude em 0..360 (274 a 303),
// latitude de 15 a −49 (norte para o sul), profundidade em km NEGATIVA
// (−4,98 a −674,4) e `NaN` fora da placa (206.451 células com valor).
//
// Os arquivos NÃO são baixados por aqui: o ScienceBase fica atrás de uma
// verificação contra robôs, e um servidor não passa por ela. Quem baixa é a
// pessoa, uma vez por região, para data/slab2/. Na primeira leitura o .xyz vira
// um .bin ao lado (Int16 em décimos de km, ~1,5 MB), que carrega em milésimos.
// -----------------------------------------------------------------------------

import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";

export const DIR_SLAB2 = () => resolve(process.env.OBS_SLAB2_DIR || join("data", "slab2"));
export const CITACAO = "Hayes, G., 2018, Slab2 - A Comprehensive Subduction Zone Geometry Model: U.S. Geological Survey data release, https://doi.org/10.5066/F7PV6JNV.";

/** Nome das regiões do Slab2 que o projeto conhece; as outras aparecem pelo código. */
export const REGIOES = {
  sam: "América do Sul", cam: "América Central", car: "Caribe (Pequenas Antilhas)", mue: "Fossa de Muertos",
  sco: "Scotia", alu: "Aleutas", cas: "Cascádia", kur: "Kurilas-Japão", izu: "Izu-Bonin", ryu: "Ryukyu",
  man: "Manila", phi: "Filipinas", sul: "Sulawesi", hal: "Halmahera", sum: "Sumatra-Java", van: "Vanuatu",
  sol: "Salomão", png: "Nova Guiné", ker: "Kermadec-Tonga", puy: "Puysegur", hin: "Hindu Kush", pam: "Pamir",
  him: "Himalaia", mak: "Makran", cot: "Cotabato", hel: "Hellenic", cal: "Calábria", cau: "Cáucaso",
};

const PADRAO = /^([a-z]{3})_slab2_dep_([\d.]+)\.(xyz|bin)$/;
const MAGICA = 0x4c53454f;   // "OESL"
const CABECALHO = 40;   // assinatura, versão, nx, ny, oeste, norte, passo
const SEM = -32768;

/**
 * Lê o .xyz e devolve a grade. Genérico quanto ao passo e à ordem, mas recusa
 * o que não for grade regular: uma superfície interpolada entre pontos soltos
 * seria dado que ninguém mediu.
 */
export function lerXyz(texto) {
  const lons = new Map(), lats = new Map(), pontos = [];
  let ini = 0;
  while (ini < texto.length) {
    let fim = texto.indexOf("\n", ini); if (fim < 0) fim = texto.length;
    const linha = texto.slice(ini, fim).trim(); ini = fim + 1;
    if (!linha) continue;
    const [a, b, c] = linha.split(/[,\s]+/);
    let lon = Number(a); const lat = Number(b), prof = Number(c);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error(`Slab2: linha inválida: ${linha.slice(0, 60)}`);
    if (lon > 180) lon -= 360;
    lons.set(lon.toFixed(4), lon); lats.set(lat.toFixed(4), lat);
    pontos.push(lon, lat, prof);
  }
  const xs = [...lons.values()].sort((p, q) => p - q), ys = [...lats.values()].sort((p, q) => q - p);
  const nx = xs.length, ny = ys.length;
  if (nx < 2 || ny < 2 || nx * ny !== pontos.length / 3) throw new Error(`Slab2: não é grade regular (${nx}x${ny} contra ${pontos.length / 3} pontos)`);
  const passo = (xs[nx - 1] - xs[0]) / (nx - 1);
  if (Math.abs((ys[0] - ys[ny - 1]) / (ny - 1) - passo) > 1e-6) throw new Error("Slab2: passo diferente em lon e lat");
  const oeste = xs[0], norte = ys[0];
  const prof = new Float32Array(nx * ny).fill(NaN);
  for (let k = 0; k < pontos.length; k += 3) {
    const i = Math.round((pontos[k] - oeste) / passo), j = Math.round((norte - pontos[k + 1]) / passo);
    // Profundidade para BAIXO e positiva, como a dos hipocentros do USGS.
    prof[j * nx + i] = Number.isFinite(pontos[k + 2]) ? -pontos[k + 2] : NaN;
  }
  return { oeste, norte, passo, nx, ny, prof };
}

export function escreverBin(g) {
  const buf = Buffer.alloc(CABECALHO + g.nx * g.ny * 2);
  buf.writeUInt32LE(MAGICA, 0); buf.writeUInt16LE(1, 4);
  buf.writeUInt32LE(g.nx, 8); buf.writeUInt32LE(g.ny, 12);
  buf.writeDoubleLE(g.oeste, 16); buf.writeDoubleLE(g.norte, 24); buf.writeDoubleLE(g.passo, 32);
  // Décimos de km em Int16: até 3.276 km, e a placa mais funda do Slab2 fica
  // abaixo de 700. O dado original tem mais casas, mas a incerteza do próprio
  // modelo é de quilômetros (arquivo _unc do mesmo lançamento).
  for (let k = 0; k < g.nx * g.ny; k++)
    buf.writeInt16LE(Number.isFinite(g.prof[k]) ? Math.round(g.prof[k] * 10) : SEM, CABECALHO + 2 * k);
  return buf;
}

export function lerBin(buf) {
  if (buf.readUInt32LE(0) !== MAGICA) throw new Error("Slab2: .bin com assinatura errada");
  const nx = buf.readUInt32LE(8), ny = buf.readUInt32LE(12);
  const oeste = buf.readDoubleLE(16), norte = buf.readDoubleLE(24), passo = buf.readDoubleLE(32);
  if (buf.length !== CABECALHO + nx * ny * 2) throw new Error("Slab2: .bin truncado");
  const prof = new Float32Array(nx * ny);
  for (let k = 0; k < nx * ny; k++) { const v = buf.readInt16LE(CABECALHO + 2 * k); prof[k] = v === SEM ? NaN : v / 10; }
  return { oeste, norte, passo, nx, ny, prof };
}

const cache = new Map();   // arquivo -> grade

/** As regiões presentes em disco, com a grade carregada (e o .bin criado se faltar). */
export function regioesLocais(dir = DIR_SLAB2()) {
  if (!existsSync(dir)) return [];
  const porRegiao = new Map();
  for (const nome of readdirSync(dir)) {
    const m = PADRAO.exec(nome); if (!m) continue;
    const [, reg, versao, ext] = m;
    const atual = porRegiao.get(reg);
    // Com os dois, o .bin; entre versões, a mais nova (ordem do nome).
    if (!atual || versao > atual.versao || (versao === atual.versao && ext === "bin")) porRegiao.set(reg, { reg, versao, ext, nome });
  }
  const fora = [];
  for (const r of porRegiao.values()) {
    const caminho = join(dir, r.nome);
    let g = cache.get(caminho);
    if (!g) {
      if (r.ext === "bin") g = lerBin(readFileSync(caminho));
      else {
        g = lerXyz(readFileSync(caminho, "utf8"));
        const bin = join(dir, `${r.reg}_slab2_dep_${r.versao}.bin`);
        try { writeFileSync(`${bin}.tmp`, escreverBin(g)); renameSync(`${bin}.tmp`, bin); } catch { /* sem escrita, segue do .xyz */ }
      }
      cache.set(caminho, g);
    }
    fora.push({ regiao: r.reg, nome: REGIOES[r.reg] ?? r.reg, versao: r.versao, grade: g });
  }
  return fora;
}

/**
 * O pedaço de cada região que cai na caixa, com uma célula de margem (a
 * superfície precisa do vizinho para fechar na borda do recorte).
 * Profundidade em km para baixo, com 0,1 km; `null` fora da placa.
 */
export function placaNaCaixa({ sul, oeste, norte, leste }, dir = DIR_SLAB2()) {
  const fora = [];
  for (const r of regioesLocais(dir)) {
    const g = r.grade;
    const i0 = Math.max(0, Math.floor((oeste - g.oeste) / g.passo) - 1);
    const i1 = Math.min(g.nx - 1, Math.ceil((leste - g.oeste) / g.passo) + 1);
    const j0 = Math.max(0, Math.floor((g.norte - norte) / g.passo) - 1);
    const j1 = Math.min(g.ny - 1, Math.ceil((g.norte - sul) / g.passo) + 1);
    if (i0 > i1 || j0 > j1) continue;
    const nx = i1 - i0 + 1, ny = j1 - j0 + 1, prof = new Array(nx * ny);
    let validos = 0, min = Infinity, max = -Infinity;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const v = g.prof[(j0 + j) * g.nx + (i0 + i)];
      if (Number.isFinite(v)) { prof[j * nx + i] = Math.round(v * 10) / 10; validos++; if (v < min) min = v; if (v > max) max = v; }
      else prof[j * nx + i] = null;
    }
    if (!validos) continue;
    fora.push({ regiao: r.regiao, nome: r.nome, versao: r.versao,
      oeste: g.oeste + i0 * g.passo, norte: g.norte - j0 * g.passo, passo: g.passo, nx, ny, prof,
      profMinKm: Math.round(min * 10) / 10, profMaxKm: Math.round(max * 10) / 10, celulas: validos });
  }
  return fora;
}
