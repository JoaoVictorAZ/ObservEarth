// src/terrain/adapters/cenaPorTiles.ts
// -----------------------------------------------------------------------------
// O RECORTE 3D PADRÃO, SOBRE O TERRENO POR TILES. (passo 2 / E8.3)
// -----------------------------------------------------------------------------
// O painel que a pessoa conhece fala com `BlocoCena`: ele manda o relevo, o
// exagero, as curvas, o campo, a camada. Esta fachada responde aos MESMOS
// comandos e os entrega à `TiledScene`. O painel não muda -- muda o motor por
// baixo: o terreno passa a vir por partes, com o detalhe crescendo onde a
// câmera está, em vez de uma grade fixa baixada inteira.
//
// Dois comandos não se aplicam, e isso é declarado aqui e no painel:
//
//   definirRelevo   o terreno vem por streaming; não há grade para entregar.
//   definirLimiarMar a lâmina d'água usa a máscara da amostra do recorte, com
//                   limiar fixo; o painel esconde o controle neste modo.
//
// A análise (declividade, orientação, sombreamento) também não vem do store:
// a cena por tiles faz a sua, no nível do plano da E7.2.
// -----------------------------------------------------------------------------

import { TiledScene } from './tiledScene.ts';
import type { Caixa, Qualidade } from '../../bloco/relevoCalculo.ts';
import type { CampoEscalar } from '../../malha/campo.ts';
import type { EscalaCampo } from '../../bloco/campoShader.ts';
import type { Camada } from '../analysis/atlas.ts';
import type { Sismo } from '../../bloco/sismos.ts';
import type { PlacaDoRecorte } from './camadaSismos.ts';

export class CenaPorTiles {
  /** o painel testa isto para saber que precisa mandar o recorte, e não o relevo */
  readonly porTiles = true;
  readonly container: HTMLElement;
  onPreparation?: (loading: boolean, error: string | null) => void;
  private cena: TiledScene | null = null;
  private recorte: Caixa | null = null;

  // Os últimos valores de cada comando. A cena nasce só quando o recorte chega,
  // e tudo que o painel já tinha mandado antes é aplicado nela na criação.
  private s = {
    exagero: 14, paredes: true, curvas: true, agua: true, regua: true,
    estilo: { percentis: true, adaptativa: true, faixas: false, multiploCurvas: 1 },
    qualidade: 'medio' as Qualidade, camada: 'elevacao' as Camada, sol: 315,
    campo: null as CampoEscalar | null, escala: null as EscalaCampo | null,
    mostrarCampo: true, alturaCampo: 0, opacidadeCampo: 0.78, campoLocal: true,
    sismos: [] as Sismo[], mostrarSismos: true, placas: [] as PlacaDoRecorte[], mostrarPlaca: true,
  };
  /** clique num hipocentro (E9) */
  onSismo?: (s: Sismo | null) => void;

  constructor(container: HTMLElement) { this.container = container; }

  /** O recorte muda: a cena é reconfigurada, e não recriada -- o renderer e os caches ficam. */
  definirRecorte(cx: Caixa) {
    const extent = { west: cx.lngOeste, east: cx.lngLeste, south: cx.latSul, north: cx.latNorte };
    const mesmo = this.recorte && this.recorte.lngOeste === cx.lngOeste && this.recorte.lngLeste === cx.lngLeste
      && this.recorte.latSul === cx.latSul && this.recorte.latNorte === cx.latNorte;
    if (mesmo) return;
    this.recorte = cx;
    // A CENA NASCE AQUI, e não no efeito de criação do painel -- que é o que
    // tem o try/catch. Sem este try, uma falha de WebGL saía de dentro do
    // efeito que entrega o recorte e DESMONTAVA o painel inteiro: o mesmo
    // "nada ocorre" do começo, reintroduzido pela fachada. Pego pelo
    // test/bloco-painel.mjs, que monta o painel sem WebGL de propósito.
    try {
      if (!this.cena) this.cena = new TiledScene(this.container, { extent, exaggeration: this.s.exagero });
      else this.cena.configure({ extent, exaggeration: this.s.exagero });
      this.aplicarTudo();
    } catch (e) {
      this.recorte = null;
      this.onPreparation?.(false, 'Não foi possível criar a cena 3D nesta aba: '
        + (e instanceof Error ? e.message : String(e))
        + '. O navegador pode estar sem WebGL, ou com contextos 3D demais abertos.');
    }
  }

  private aplicarTudo() {
    const c = this.cena; if (!c) return;
    c.setExaggeration(this.s.exagero); c.definirParedes(this.s.paredes); c.definirCurvas(this.s.curvas);
    c.definirAgua(this.s.agua); c.definirRegua(this.s.regua); c.definirEstilo(this.s.estilo);
    c.definirQualidade(this.s.qualidade); c.definirCamada(this.s.camada); c.definirSol(this.s.sol);
    c.definirOpacidadeCampo(this.s.opacidadeCampo); c.definirMostrarCampo(this.s.mostrarCampo);
    c.definirCampoLocal(this.s.campoLocal); c.definirAlturaCampo(this.s.alturaCampo);
    c.definirCampo(this.s.campo, this.s.escala);
    c.definirSismos(this.s.sismos); c.definirMostrarSismos(this.s.mostrarSismos);
    c.definirPlaca(this.s.placas); c.definirMostrarPlaca(this.s.mostrarPlaca);
    c.onSismo = (x) => this.onSismo?.(x);
  }

  // ---- os comandos do painel -------------------------------------------------
  definirExagero(x: number) { this.s.exagero = x; this.cena?.setExaggeration(x); }
  definirMostrarParedes(on: boolean) { this.s.paredes = on; this.cena?.definirParedes(on); }
  definirCurvas(on: boolean) { this.s.curvas = on; this.cena?.definirCurvas(on); }
  definirAgua(on: boolean) { this.s.agua = on; this.cena?.definirAgua(on); }
  definirRegua(on: boolean) { this.s.regua = on; this.cena?.definirRegua(on); }
  definirRampaAdaptativa(on: boolean) { this.estilo({ adaptativa: on }); }
  definirPercentis(on: boolean) { this.estilo({ percentis: on }); }
  definirFaixas(on: boolean) { this.estilo({ faixas: on }); }
  definirMultiploCurvas(m: number) { this.estilo({ multiploCurvas: m }); }
  private estilo(p: Partial<CenaPorTiles['s']['estilo']>) { this.s.estilo = { ...this.s.estilo, ...p }; this.cena?.definirEstilo(p); }
  definirQualidade(q: Qualidade) { this.s.qualidade = q; this.cena?.definirQualidade(q); }
  definirCamada(c: Camada) { this.s.camada = c; this.cena?.definirCamada(c); }
  definirSol(az: number) { this.s.sol = az; this.cena?.definirSol(az); }
  definirCampo(campo: CampoEscalar | null, escala: EscalaCampo | null) { this.s.campo = campo; this.s.escala = escala; this.cena?.definirCampo(campo, escala); }
  definirMostrarCampo(on: boolean) { this.s.mostrarCampo = on; this.cena?.definirMostrarCampo(on); }
  definirAlturaCampo(km: number) { this.s.alturaCampo = km; this.cena?.definirAlturaCampo(km); }
  definirOpacidadeCampo(o: number) { this.s.opacidadeCampo = o; this.cena?.definirOpacidadeCampo(o); }
  definirCampoLocal(on: boolean) { this.s.campoLocal = on; this.cena?.definirCampoLocal(on); }

  // Sismos (E9): só existem neste motor; o bloco por grade não tem subsolo desenhado.
  definirSismos(lista: Sismo[]) { this.s.sismos = lista; this.cena?.definirSismos(lista); }
  definirMostrarSismos(on: boolean) { this.s.mostrarSismos = on; this.cena?.definirMostrarSismos(on); }
  definirPlaca(p: PlacaDoRecorte[]) { this.s.placas = p; this.cena?.definirPlaca(p); }
  definirMostrarPlaca(on: boolean) { this.s.mostrarPlaca = on; this.cena?.definirMostrarPlaca(on); }
  selecionarSismo(id: string | null) { this.cena?.selecionarSismo(id); }
  verSubsoloDeLado() { this.cena?.verSubsoloDeLado(); }
  voltarAVista() { this.cena?.home(); }
  get sismosDesenhados() { return this.cena?.eventosDesenhados.length ?? 0; }

  // Não se aplicam neste modo -- ver o cabeçalho.
  definirRelevo(_r: unknown) { /* o terreno vem por streaming */ }
  definirAnalise(_a: unknown) { /* a cena por tiles faz a sua análise */ }
  definirLimiarMar(_m: number) { /* limiar fixo neste modo; o painel esconde o controle */ }

  redimensionar() { this.cena?.resize(); }
  get estado() { return this.cena?.estadoDoBloco() ?? null; }
  diagnostico() { return this.cena?.diagnostico() ?? null; }
  /** níveis desenhados agora, para medir a troca de detalhe (sondas) */
  niveisDesenhados() { return this.cena?.niveisDesenhados() ?? null; }
  snapshot() { return this.cena?.snapshot() ?? null; }
  estadoDaAnalise() { return this.cena?.estadoDaAnalise() ?? null; }
  dispose() { this.cena?.dispose(); this.cena = null; }
}
