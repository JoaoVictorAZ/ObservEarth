// src/mapaBase.ts
// -----------------------------------------------------------------------------
// O MAPA DE BASE, num lugar só: a mesma fonte para o globo e para o mapa plano.
// -----------------------------------------------------------------------------
// Antes, os dois modos usavam uma textura única do mundo com 4096 px -- 9,8 km
// por pixel, fixo. Aproximar numa cidade esticava esses texels até virar
// borrão. Agora a base é uma pirâmide de tiles do mosaico Sentinel-2 sem
// nuvens da EOX (2025), servida e guardada em disco pelo backend
// (/api/base/satelite). A grade é a WGS84 do projeto, e o nível 13 dá ~9,5 m
// por pixel -- a resolução nativa do Sentinel-2. Acima disso seria ampliar.
//
// Licença do mosaico: CC BY-NC-SA 4.0 (uso não comercial). A atribuição é
// obrigatória e vai na barra de status (ATRIBUICAO_BASE).
// -----------------------------------------------------------------------------

import * as THREE from "three";
import type { FonteDeTiles, Tile } from "./tiles.ts";

/**
 * O TETO DE TEXEIS DA BASE, que é o que faz o zoom valer a pena. (14/10/2026)
 *
 * A base é a única fonte do projeto que NÃO paga por vista: o backend baixa da
 * EOX uma vez e guarda em disco (server/tilesEmDisco.js). O que resta de custo
 * é memória de GPU, e é ela que este número orça.
 *
 * 12 milhões de texeis = 48 MB de RGBA, 64 MB com os mipmaps, e o dobro disso
 * com o mapa de normais que acompanha cada tile -- ~128 MB para a vista atual.
 * O precedente é a pirâmide de imagem do GIBS, que já pode ter 120 tiles de
 * 512 px vivos (126 MB sem mipmap).
 *
 * De onde vem a escolha, medida em 14/10/2026 sobre São Paulo: o nível certo
 * pede 45 tiles numa janela de 1440 px sem densidade dobrada, e entre 120 e
 * 264 numa de 1920 px com densidade 2. Doze milhões dão 183 tiles -- cobrem a
 * primeira janela inteira e todas as altitudes da segunda menos duas, que
 * ficam um nível macias em vez dos dois de antes. Ver `tilesMaxDa`.
 */
export const BASE_TETO_TEXELS = 12e6;

/**
 * `?orcamento=tile` devolve a base ao orçamento antigo, em contagem de tiles.
 *
 * Existe para COMPARAR os dois no mesmo build e na mesma janela -- foi assim
 * que o ganho foi medido -- e como rota de volta se a memória de GPU apertar
 * em alguma máquina. Mesmo papel de `?relevoTiles=0` logo abaixo.
 */
const ORCAMENTO_POR_TILE = typeof location !== 'undefined'
  && new URLSearchParams(location.search).get('orcamento') === 'tile';

export const BASE_FONTE: FonteDeTiles = {
  tilePx: 256, nivelMax: 13,
  ...(ORCAMENTO_POR_TILE ? {} : { tetoTexels: BASE_TETO_TEXELS }),
};

/**
 * Quantos tiles de base ficam vivos ao mesmo tempo.
 *
 * Derivado do orçamento, e não escolhido: a vista cabe em
 * `BASE_TETO_TEXELS / 256²` tiles, o nível anterior sobrevive durante a troca
 * e vale um quarto disso, e o nível 0 são dois tiles de piso. Era 160 fixo --
 * menos do que uma vista nítida pede, o que faria a pirâmide despejar tile que
 * ela acabou de pedir.
 */
export const BASE_TETO_VIVOS = Math.round((BASE_TETO_TEXELS / (256 * 256)) * 1.25) + 2;

export const urlDaBase = (t: Tile) => `/api/base/satelite/${t.z}/${t.y}/${t.x}`;

/**
 * O RELEVO DO TILE, como normal da superfície (server/relevoTiles.js). Vem do
 * mesmo dado de altitude do recorte 3D, a ~35 m, e substitui o gradiente da
 * textura global de topografia (2.048 px, 19,6 km por pixel).
 */
/**
 * `?relevoTiles=0` desliga o relevo por tile e devolve o sombreamento à
 * textura global de topografia. Existe para COMPARAR os dois na mesma vista --
 * foi assim que o ganho foi medido -- e como rota de volta se o relevo por
 * tile atrapalhar em alguma máquina.
 */
export const RELEVO_POR_TILE = typeof location === 'undefined'
  || new URLSearchParams(location.search).get('relevoTiles') !== '0';

/** Abaixo deste nível o tile é grande demais para a normal valer o custo. */
export const NIVEL_MINIMO_DA_NORMAL = 6;

export const urlDaNormal = (t: Tile) => `/api/base/normal/${t.z}/${t.y}/${t.x}`;

export const ATRIBUICAO_BASE =
  "Sentinel-2 cloudless 2025 — s2maps.eu, EOX IT Services GmbH (contém dados Copernicus Sentinel modificados)";

// -----------------------------------------------------------------------------
// A FILA DAS NORMAIS
// -----------------------------------------------------------------------------
// O relevo de um tile custa caro na PRIMEIRA vez: o servidor busca os tiles de
// altitude e calcula a normal (0,2 a 3 s). O navegador abre no máximo 6
// conexões por servidor, e sem fila essas requisições lentas tomavam todas --
// a IMAGEM parava de refinar e o globo ficava borrado (medido em 22/09/2026:
// 24 tiles de imagem em vez de 100).
//
// Duas por vez, e sempre depois da imagem: o relevo é melhoria, a imagem é o
// mapa. Um tile descartado enquanto espera sai da fila sem pedir nada.
const ESPERA: { url: string; vivo: () => boolean; pronto: (t: THREE.Texture) => void }[] = [];
let emVoo = 0;
const LIMITE = 2;

export function pedirNormal(t: Tile, vivo: () => boolean, pronto: (tex: THREE.Texture) => void) {
  if (!RELEVO_POR_TILE) return;
  ESPERA.push({ url: urlDaNormal(t), vivo, pronto });
  girar();
}

function girar() {
  while (emVoo < LIMITE) {
    const item = ESPERA.shift();
    if (!item) return;
    if (!item.vivo()) continue;
    emVoo++;
    new THREE.TextureLoader().load(item.url, (tex) => {
      emVoo--;
      if (!item.vivo()) { tex.dispose(); girar(); return; }
      // É VETOR, NÃO COR: nenhuma conversão de espaço de cor na leitura.
      tex.colorSpace = THREE.NoColorSpace;
      tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = true;
      item.pronto(tex);
      girar();
    }, undefined, () => { emVoo--; girar(); });
  }
}

/** quantos tiles ainda esperam relevo -- para diagnóstico */
export const normaisPendentes = () => ESPERA.length + emVoo;
