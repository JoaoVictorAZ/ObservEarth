import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { FrameState, GeoExtent, Vec3 } from '../core/contracts.ts';
import { TerrainManager } from '../core/manager.ts';
import { regionalSource } from '../sources/regional.ts';
import { TerrariumSource } from '../sources/terrarium.ts';
import { SyntheticSource, type SyntheticOptions } from '../sources/synthetic.ts';
import { TiledBackend } from './tiledBackend.ts';
import { gpuResources, type GPUAsset } from '../resources/gpu.ts';
import { cpuResources, LOW_MEMORY } from '../resources/memory.ts';
import { terrainPipeline, terrainAnalysis } from '../pipeline/service.ts';
import { planejarAnalise, type DeclaracaoDaAnalise, type ResumoDoRecorte } from '../analysis/plano.ts';
import { CamadaDeSismos, type PlacaDoRecorte } from './camadaSismos.ts';
import { montarAgua, type AguaDoRecorte } from './aguaDoRecorte.ts';
import { planosDaCamera } from './planos.ts';
import type { Sismo } from '../../bloco/sismos.ts';
import { glslDasCamadas, layoutDoAtlas, codificarTile, INDICE_DA_CAMADA,
  type Camada, type LayoutDoAtlas } from '../analysis/atlas.ts';
import { tomarRenderizador, devolverRenderizador } from '../../bloco/renderizador.ts';
import { WORLD_METERS } from '../core/spatial.ts';
import { inscreverSuperficie, deveDesenhar, contarQuadro, instantaneoDeQuadros } from '../../render/quadro.ts';
import { instantaneoDeContextos } from '../../render/contextos.ts';
import { Samples, terrainMetrics } from '../../diagnostics/terrainMetrics.ts';
import { TerrainGpuTimer, observeTerrainPage } from '../../diagnostics/terrainBrowser.ts';
import { calcularEstilo, texelsDaRampa, TEXELS_DA_RAMPA } from '../../bloco/estilo.ts';
import { faixaDoCampo, pisoDoRecorte } from '../../bloco/geometria.ts';
import { materialDoCampo, geometriaDoCampo, type EscalaCampo } from '../../bloco/campoShader.ts';
import { latDaLinhaDoBloco, lngDaColunaDoBloco, type Qualidade } from '../../bloco/relevoCalculo.ts';
import type { CampoEscalar } from '../../malha/campo.ts';
import type { EstadoBloco } from '../../bloco/cena.ts';
import { LIMIAR_MAR_M } from '../core/mar.ts';
import { project } from '../core/spatial.ts';
import { AmostraDeRaizes, amostraEmCache, chaveDaAmostra, guardarAmostra,
  type AmostraDoRecorte } from '../core/estatistica.ts';
import type { MascaraDoMar } from '../core/mar.ts';

/**
 * Folga da histerese e teto da qualidade temporária. (E5.4)
 *
 * O 1,5 é MEDIDO, e o valor óbvio — 2 — está errado por um motivo que só
 * aparece medindo. Como o erro geométrico do Terrarium é constante entre
 * níveis (D2), o refinamento não é gradual: a árvore inteira passa do nível 0
 * ao máximo de uma vez. Então um fator grande demais não "reduz um pouco o
 * detalhe" durante o movimento — ele derruba o recorte inteiro para o nível 0,
 * e o relevo some enquanto a câmera anda.
 *
 * Varrido de 2^9 a 2^13 de distância, com a histerese ativa: 1,5 não derruba
 * em ponto nenhum; 2 derruba na distância de transição; 3 derruba em duas.
 * Ver `test/terrain-histerese.mjs`.
 */
// 23/09/2026: a penalidade de movimento caiu de 1,5 para 1,15 e a histerese
// subiu de 1,6 para 2,0. O motivo é o relato "o detalhe muda para muitos
// níveis": com 1,5, um passo de zoom soltava o que já estava fino e o recorte
// voltava ao nível 10 antes de refinar de novo (medido: 14 trocas de nível em
// 8 passos de roda). A penalidade existe para NÃO PEDIR tiles novos durante o
// movimento, não para jogar fora os que já chegaram -- e é a histerese que
// segura os que chegaram.
const HISTERESE=2.0,QUALIDADE_EM_MOVIMENTO=1.15;

/**
 * As funções de camada da análise, geradas UMA vez. (E7.4)
 *
 * Vêm de `analysis/atlas.ts`, montadas por concatenação -- sem template
 * literal, sem crase. As cores saem dos mesmos arrays que a legenda do painel
 * lê, então a tela e a legenda não têm como divergir.
 */
const GLSL_CAMADAS=glslDasCamadas();

/** O que o painel lê para dizer em que pé está a análise. (E7.5) */
export interface EstadoDaAnalise {
  estado:'ociosa'|'calculando'|'pronta'|'indisponivel'|'erro';
  prontos:number;total:number;ausentes:number;
  mensagem?:string;
  declaracao?:DeclaracaoDaAnalise;
  resumo?:ResumoDoRecorte;
  sol?:{azimuteGraus:number;elevacaoGraus:number};
}

export interface TiledSceneOptions { extent:GeoExtent; source?:'terrarium'|'synthetic'; exaggeration?:number; delayMs?:number; fault?:'error'|'absent' }
// O EXAGERO É UNIFORM, e o `z` do buffer é altitude em metros. (E5.2)
//
// `heightM` continua vindo do atributo `alt`, que nunca foi exagerado: a cor
// mede altitude de verdade, e por isso a paleta não se mexe quando o relevo
// cresce. Quem cresce é só a geometria.
//
// A COR VEM DA MESMA RAMPA DO BLOCO POR GRADE. (E5.3 no caminho por tiles)
//
// Aqui havia três `mix` encadeados com cores cravadas no fragmento — uma
// segunda hipsometria, parecida com a do bloco e diferente o bastante para que
// o mesmo morro mudasse de cor ao trocar de modo. Agora as duas leem
// `bloco/estilo.ts`: a rampa é a mesma textura 1D de 256 texels, as faixas são
// o mesmo passo e as curvas usam a mesma equidistância.
const material=(rampa:THREE.Texture)=>new THREE.ShaderMaterial({side:THREE.DoubleSide,
  uniforms:{uLOD:{value:0},uLevel:{value:0},uExagero:{value:1},
    uRampa:{value:rampa},uLo:{value:-8000},uHi:{value:6000},
    uPasso:{value:500},uPassoFaixa:{value:0},uCurvas:{value:1},uParedes:{value:1},
    uPiso:{value:-1000},uAlto:{value:2000},
    // A camada e o atlas da análise (E7.4). O atlas é UMA textura para todas
    // as malhas: trocar de camada muda uCamada e nada mais.
    uCamada:{value:0},uAnalise:{value:null},uTemAnalise:{value:0},uAnalisePronta:{value:0},uAguaFundo:{value:0},
    uDesloc:{value:new THREE.Vector2()},uVao:{value:1},uGrade:{value:new THREE.Vector2()},
    uCaixa:{value:new THREE.Vector4(-1e9,-1e9,1e9,1e9)}},
  vertexShader:`uniform float uExagero; uniform float uPiso;
    attribute float alt; attribute float saia;
    varying float heightM; varying vec3 n; varying float vParede;
    varying vec2 vXY; varying vec3 vMundo;
    void main(){
      // Posicao LOCAL, antes do exagero: e ela que acha a fatia da analise.
      // Local e nao absoluta porque o absoluto passa de 1e7 m, e em float32
      // isso ja come o metro.
      vXY=position.xy;
      // A PAREDE DESCE ATE uPiso, E ISSO E DECIDIDO AQUI. (E5.5)
      //
      // O piso e do RECORTE e chega com a estatistica, depois dos primeiros
      // tiles. Assa-lo na geometria colocaria um numero de recorte dentro da
      // chave de cache do tile -- o mesmo erro que a E5.2 consertou, com outra
      // roupa. Como uniform, a parede acha o piso certo sem remalhar nada.
      vParede=saia;
      float base=step(2.5,saia);
      // A BASE DA PAREDE NUNCA SOBE ACIMA DO TERRENO. Com o piso atrasado ou
      // parcial, mix(alt,uPiso,base) levava a base PARA CIMA onde o terreno era
      // mais fundo que o piso: espinhos claros na borda e o bloco gigante das
      // capturas de 26/09. O piso certo e responsabilidade da cena
      // (atualizarPiso); isto e so a garantia de que o erro nao vira parede.
      float fundo=min(uPiso,alt);
      heightM=mix(alt,fundo,base);
      // A normal NÃO acompanha a escala: sob diag(1,1,k) ela se transforma pela
      // inversa transposta, diag(1,1,1/k). Escalar a posição e esquecer a normal
      // deixa o sombreado achatado enquanto o relevo sobe -- e isso não quebra
      // teste nenhum, só parece "sem contraste".
      n=normalize(normalMatrix*normalize(vec3(normal.xy,normal.z/max(uExagero,1e-6))));
      // A SAIA NAO PASSA DO PISO. Ela desce uma profundidade assada na
      // geometria, e sob uma fossa (Atacama, ~7.000 m) isso a levava para
      // baixo do fundo do bloco: colunas escuras penduradas no subsolo, vistas
      // assim que os sismos deram motivo para olhar o bloco de lado.
      float z=mix(position.z,fundo,base);
      if(saia>0.5&&saia<1.5)z=max(z,min(uPiso,alt));
      vec4 mundo=modelMatrix*vec4(position.xy,z*uExagero,1.);
      vMundo=mundo.xyz;
      gl_Position=projectionMatrix*viewMatrix*mundo;
    }`,
  fragmentShader:`varying float heightM;varying vec3 n;varying float vParede;
    uniform float uLOD;uniform float uLevel;
    uniform sampler2D uRampa;uniform float uLo;uniform float uHi;
    uniform float uPasso;uniform float uPassoFaixa;uniform float uCurvas;uniform float uParedes;
    uniform float uPiso;uniform float uAlto;
    uniform highp sampler2DArray uAnalise;uniform float uCamada;uniform float uTemAnalise;uniform float uAnalisePronta;uniform float uAguaFundo;
    uniform vec2 uDesloc;uniform float uVao;uniform vec2 uGrade;
    varying vec2 vXY;varying vec3 vMundo;
    uniform vec4 uCaixa;
    ${GLSL_CAMADAS}
    void main(){
      // PAREDE INTERNA NAO E ROCHA. As cortinas oeste e sul dos tiles de borda
      // descem ate o piso por dentro do bloco (ver pipeline/tileMesh.ts), e so
      // se veem por uma fresta de T entre dois niveis -- onde a rocha, com o
      // estrato claro, aparecia como risco luminoso seguindo a costura dos
      // tiles (captura rasante de Revillagigedo, 26/09). Longe da borda do
      // recorte ela e pintada como o terreno, o que uma saia faria.
      bool externa=vXY.x<uCaixa.x+1.0||vXY.y<uCaixa.y+1.0||vXY.x>uCaixa.z-1.0||vXY.y>uCaixa.w-1.0;
      float parede=externa?vParede:0.0;
      // A PAREDE EXTERNA DO RECORTE: rocha, estratos e a linha d'água.
      //
      // É o mesmo desenho do bloco por grade, e tem que ser: as duas são a
      // mesma figura cartográfica, o diagrama de bloco. O gradiente é relativo
      // ao recorte (uPiso a uAlto) e não a uma faixa fixa -- com faixa fixa,
      // um recorte oceânico a −4.700 m satura em zero e a parede vira um
      // retângulo preto, que foi o defeito medido no bloco em 16/09.
      // Paredes desligadas (passo 2): a mesma escolha do bloco por grade.
      if(parede>1.5&&uParedes<0.5)discard;
      if(parede>1.5){
        float faixa=max(1.0,uAlto-uPiso);
        float t=clamp((heightM-uPiso)/faixa,0.0,1.0);
        vec3 rocha=mix(vec3(0.13,0.14,0.17),vec3(0.42,0.38,0.34),t);
        // CADA FACE COM A SUA LUZ. A normal guardada no vertice da parede e a
        // do terreno (copiada de proposito, ver pipeline/tileMesh.ts), entao a
        // da face sai das derivadas da posicao. Sem isto as quatro paredes
        // tinham o mesmo brilho e o bloco lia como recorte de papel.
        vec3 nf=normalize(cross(dFdx(vMundo),dFdy(vMundo)));
        rocha*=0.78+0.30*abs(dot(normalize(nf.xy+1e-6),normalize(vec2(0.4,0.7))));
        // ESTRATOS QUE SOMEM QUANDO NAO CABEM. A linha fina era desenhada com
        // qualquer espessura em pixel, e num recorte de 30 km com exagero 14
        // (estrato de 20 m, parede de 6 km na tela) virava listrado denso --
        // moire, e nao leitura. Mesma regra das curvas: some antes de virar
        // subpixel. A mestra (5 estratos) fica, mais forte, e e a que se le.
        float s=heightM/uPasso,f=fract(s),dS=fwidth(s);
        float linha=(1.0-smoothstep(0.0,dS*1.2,min(f,1.0-f)))*(1.0-smoothstep(0.18,0.40,dS));
        float sm=s/5.0,fm=fract(sm),dM=fwidth(sm);
        float mestra=(1.0-smoothstep(0.0,dM*1.5,min(fm,1.0-fm)))*(1.0-smoothstep(0.22,0.48,dM));
        rocha=mix(rocha,rocha*1.5+0.03,linha*0.35);
        rocha=mix(rocha,rocha*1.9+0.05,mestra*0.60);
        // O nível do mar não é um estrato qualquer: a batimetria entra no
        // mesmo raster, e sem esta linha não se sabe onde a água começa.
        float mar=1.0-smoothstep(0.0,fwidth(heightM)*2.0+8.0,abs(heightM));
        rocha=mix(rocha,vec3(0.36,0.72,0.92),mar*0.85);
        gl_FragColor=vec4(sRGBTransferEOTF(vec4(rocha,1.)).rgb,1.);
        #include <colorspace_fragment>
        return;
      }
      float light=.45+.55*abs(dot(normalize(n),normalize(vec3(.4,.7,1.))));
      vec3 c;
      // Elevacao: a rampa hipsometrica, iluminada. Serve a camada de elevacao
      // E ao tile de analise que ainda nao chegou (abaixo).
      float aElev=heightM;
      if(uPassoFaixa>0.5)aElev=(floor(heightM/uPassoFaixa)+0.5)*uPassoFaixa;
      vec3 corElevacao=texture2D(uRampa,vec2(clamp((aElev-uLo)/max(1.0,uHi-uLo),0.0,1.0),0.5)).rgb*light;
      if(uCamada>0.5&&uLOD<0.5){
        // CAMADA DE ANALISE (E7.4). A cor vem do atlas, lido pela posicao.
        //
        // Sem resultado e LISTRADO, nunca a rampa de elevacao: mostrar a
        // altitude por baixo de um rotulo de declividade seria o pior engano
        // possivel, porque parece dado.
        //
        // A luz da cena entra FRACA (30 por cento) em declividade e orientacao:
        // o bastante para o relevo continuar legivel, pouco para uma classe
        // na sombra ser lida como a vizinha. No sombreamento nao entra -- ele
        // ja e a luz, e multiplicar uma pela outra dobraria o efeito.
        vec4 ca=uTemAnalise>0.5?corDaAnalise(lerAnalise(vXY),uCamada):vec4(0.0);
        // ENQUANTO A ANALISE CALCULA, o tile que ainda nao chegou mostra a
        // ELEVACAO, e nao listras. Listra quer dizer "sem dado"; durante o
        // calculo isso nao e verdade -- o dado so nao chegou. Na captura do
        // passo 2 o recorte ficou quase todo listrado por mais de um minuto e
        // parecia quebrado. Terminada a analise, o que continuar vazio e sem
        // resultado de verdade, e ai sim listra.
        if(ca.a<0.5)c=uAnalisePronta>0.5?corSemResultado(gl_FragCoord.xy):corElevacao;
        else if(uCamada<2.5)c=ca.rgb*mix(1.0,light,0.3);
        else c=ca.rgb;
      }else{
        // A textura ja vem LINEAR (montada com sRGBparaLinear no lado do JS),
        // entao iluminar aqui e' correto; a volta e' do chunk no fim.
        float a=heightM;
        if(uPassoFaixa>0.5)a=(floor(heightM/uPassoFaixa)+0.5)*uPassoFaixa;
        float t=clamp((a-uLo)/max(1.0,uHi-uLo),0.0,1.0);
        c=texture2D(uRampa,vec2(t,0.5)).rgb;
        if(uLOD>.5)c=sRGBTransferEOTF(vec4(.5+.5*cos(vec3(0.,2.,4.)+uLevel*1.4),1.)).rgb;
        c*=light;
        // A COLUNA D'AGUA, pela profundidade -- a mesma regra do bloco por
        // grade (Beer-Lambert: raso quase transparente, fundo azul). Antes a
        // agua aqui era so' uma lamina de cor unica, e na baixada ela virava
        // manchas azul-escuras que pareciam buracos (captura do passo 2).
        // 1 m de folga: o SRTM erra metros na costa, e -0,5 m nao e' mar.
        if(uAguaFundo>0.5&&heightM<-1.0&&uLOD<0.5){
          float tAgua=1.0-exp(-(-heightM)/30.0);
          vec3 corAgua=sRGBTransferEOTF(vec4(mix(vec3(0.38,0.76,0.86),vec3(0.03,0.13,0.30),tAgua),1.)).rgb;
          c=mix(c,corAgua,mix(0.18,0.94,tAgua));
        }
      }
      if(uCurvas>0.5&&uLOD<0.5){
        // Mesma regra do bloco: fwidth segura a espessura em qualquer zoom, e o
        // segundo smoothstep apaga a curva onde ela ficaria sub-pixel, em vez
        // de virar moire.
        float f=fract(heightM/uPasso),larg=fwidth(heightM/uPasso);
        // Nas camadas de ANALISE a espessura e so em pixels, sem piso em
        // altitude. O piso de 0,035 intervalo fazia, em terreno quase plano
        // junto de uma cota -- o nivel do mar e uma --, a linha virar uma AREA
        // escura. Sobre a elevacao isso se confunde com agua funda; sobre a
        // declividade se le como outra classe. Medido nas capturas da E7.
        float pisoLinha=uCamada>0.5?1e-6:0.035;
        float esp=max(larg*1.2,pisoLinha);
        float linha=(1.0-smoothstep(0.0,esp,min(f,1.0-f)))*(1.0-smoothstep(0.22,0.48,larg));
        c=mix(c,c*0.28,linha*0.9);
        float fm=fract(heightM/(uPasso*5.0)),largm=fwidth(heightM/(uPasso*5.0));
        float espm=max(largm*1.6,uCamada>0.5?1e-6:0.012);
        float mestra=(1.0-smoothstep(0.0,espm,min(fm,1.0-fm)))*(1.0-smoothstep(0.22,0.48,largm));
        c=mix(c,c*0.12,mestra*0.95);
      }
      gl_FragColor=vec4(c,1.);
      #include <colorspace_fragment>
    }`});

/** Vista experimental E4; usa o renderer emprestado do bloco e os budgets E2/E3. */
export class TiledScene {
  readonly renderer:THREE.WebGLRenderer;
  readonly scene=new THREE.Scene();
  readonly camera=new THREE.PerspectiveCamera(45,1,1,1e10);
  readonly controls:OrbitControls;
  readonly gpu;
  private manager!:TerrainManager<GPUAsset>;
  private backend!:TiledBackend;
  private origin:Vec3=[0,0,0];
  private meshes=new Map<string,THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>>();
  private bounds=new Map<string,THREE.Box3Helper>();
  private raf=0;private frame=0;private disposed=false;private span=1;private exaggeration=1;
  private compensacao=1;private exageroAplicado=0;

  // A ESTATÍSTICA DO RECORTE E A PALETA QUE SAI DELA. (E5.6 / E5.3)
  private coletor:AmostraDeRaizes|null=null;
  private abortRaizes:AbortController|null=null;
  private ultimoDraw:ReturnType<TerrainManager<GPUAsset>['update']>=[];private selecaoFalhou=0;
  private chaveAmostra='';
  private amostra:AmostraDoRecorte|null=null;
  private mar:MascaraDoMar|null=null;
  private readonly reguaGrupo=new THREE.Group();
  private reguaLigada=true;
  /** o nível mais fino de fato desenhado no último quadro */
  private nivelDesenhado=0;
  private baixaDaSuperficie:(()=>void)|null=null;
  private camAnterior=new THREE.Vector3();private alvoAnterior=new THREE.Vector3();
  private qualidade=1;private trocasDeNivel=0;private nivelAnterior=-1;
  private agua:AguaDoRecorte|null=null;
  /** quantas vezes a paleta mudou desde a abertura — o número da E5.6 */
  private paletasAplicadas=0;

  // AS CAMADAS DA ANÁLISE. (E7.4)
  private camada:Camada='elevacao';
  /** trocas de camada pedidas -- o denominador da meta "zero reconstruções" */
  private trocasDeCamada=0;
  /** malhas de terreno criadas desde a abertura -- o numerador da mesma meta */
  private malhasCriadas=0;
  private texAnalise:THREE.DataArrayTexture|null=null;
  private soltarAnalise:(()=>void)|null=null;
  private layout:LayoutDoAtlas|null=null;
  private abortAnalise:AbortController|null=null;
  private sol={azimuteGraus:315,elevacaoGraus:45};
  private analise:EstadoDaAnalise={estado:'ociosa',prontos:0,total:0,ausentes:0};

  // PARIDADE COM O BLOCO POR GRADE (passo 2): os controles do painel padrão.
  private opcoesDeEstilo={percentis:true,adaptativa:true,faixas:false,multiploCurvas:1};
  private curvasLigadas=true;private paredesLigadas=true;private aguaLigada=true;
  private qualidadeDoBloco:Qualidade='medio';
  private campo:CampoEscalar|null=null;private escalaCampo:EscalaCampo|null=null;
  private campoLocal=true;private mostrarCampo=true;private alturaCampoKm=0;
  private readonly matCampo=materialDoCampo();
  private campoMesh:THREE.Mesh|null=null;
  private faixaDoCampoAtual:{lo:number;hi:number}|null=null;

  // OS SISMOS DO RECORTE (E9). A lista vem do painel; a camada desenha e escolhe.
  private readonly sismos=new CamadaDeSismos();
  private listaDeSismos:Sismo[]=[];
  /** clique num hipocentro: o sismo, ou null quando o clique não pegou nenhum */
  onSismo?:(s:Sismo|null)=>void;
  private cliqueEm:{x:number;y:number}|null=null;
  private apertou=(e:PointerEvent)=>{this.cliqueEm={x:e.clientX,y:e.clientY};};
  private soltou=(e:PointerEvent)=>{
    const c=this.cliqueEm;this.cliqueEm=null;
    // Arrastar é girar a câmera, não escolher: só conta clique parado.
    if(!c||Math.hypot(e.clientX-c.x,e.clientY-c.y)>5||!this.sismos.eventos.length)return;
    const r=this.renderer.domElement.getBoundingClientRect();
    const ndc=new THREE.Vector2((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1);
    const raio=new THREE.Raycaster();raio.setFromCamera(ndc,this.camera);
    const i=this.sismos.escolher(raio);
    this.sismos.destacar(i);
    this.onSismo?.(i>=0?this.sismos.eventos[i]:null);
  };

  // O LABORATÓRIO DA E8.2. Mesmos nomes de métrica que o bloco antigo usa em
  // `bloco/cena.ts`, para os dois relatórios serem comparáveis campo a campo.
  private gpuTimer:TerrainGpuTimer|null=null;
  private pararDeObservar:(()=>void)|null=null;
  private diagBase:{position:THREE.Vector3;target:THREE.Vector3}|null=null;
  private diagAnterior=0;
  private readonly texRampa=(()=>{
    // RGBA, e NÃO RGB: `THREE.RGBFormat` foi removido do three e passá-lo
    // entrega `undefined` como formato. A textura para de funcionar sem erro,
    // sem aviso e sem cor -- o defeito já custou uma sessão inteira no bloco.
    const t=new THREE.DataTexture(new Uint8Array(TEXELS_DA_RAMPA*4),TEXELS_DA_RAMPA,1,THREE.RGBAFormat);
    t.minFilter=THREE.LinearFilter;t.magFilter=THREE.LinearFilter;t.needsUpdate=true;return t;})();
  private soltarTextura:(()=>void)|null=null;
  private started=0;private firstCoverageMs:number|null=null;private firstDrawMs:number|null=null;
  private lod=false;private showBounds=false;private autoTarget=true;
  private cpuFrames=new Samples(2000);private selectionTimes=new Samples(2000);
  private previousTime=0;private intervals=new Samples(2000);
  private config:TiledSceneOptions;
  private restored=()=>this.configure(this.config);
  onFrame?:()=>void;

  // Campo explícito: o modo de remoção de tipos do Node rejeita parameter
  // property, e E5 vai precisar importar este módulo em teste. Ver a nota
  // longa em `adapters/tiledBackend.ts`.
  readonly container:HTMLElement;

  constructor(container:HTMLElement,options:TiledSceneOptions){
    this.container=container;
    this.config=options;
    // Densidade 1 é decisão de ORÇAMENTO desta superfície, e por isso viaja no
    // empréstimo: o renderer é compartilhado e deixá-la cravada aqui a passaria
    // para o próximo tomador. Ver `pixelRatio` em render/contextos.ts.
    this.renderer=tomarRenderizador(this,'bloco',{pixelRatio:1,corDeFundo:0x0b141d});
    this.gpu=gpuResources(this.renderer);
    this.baixaDaSuperficie=inscreverSuperficie('bloco-tiles');
    // A textura da rampa é recurso de GPU e tem que pesar no orçamento como
    // qualquer outro. Ficar de fora seria memória que o diagnóstico da E3 não
    // enxerga -- pequena, mas invisível é pior que grande.
    this.soltarTextura=this.gpu.retainTexture(this.texRampa);
    container.appendChild(this.renderer.domElement);
    this.camera.up.set(0,0,1);this.controls=new OrbitControls(this.camera,this.renderer.domElement);
    this.controls.enableDamping=true;this.controls.maxPolarAngle=Math.PI*.49;this.controls.minDistance=100;
    this.renderer.domElement.addEventListener('webglcontextrestored',this.restored);
    // No CONTAINER e não no canvas: o canvas é emprestado (render/contextos.ts)
    // e o próximo tomador herdaria o ouvinte.
    container.addEventListener('pointerdown',this.apertou);container.addEventListener('pointerup',this.soltou);
    if(terrainMetrics.enabled){
      this.gpuTimer=new TerrainGpuTimer(this.renderer.getContext() as WebGL2RenderingContext);
      this.pararDeObservar=observeTerrainPage();
    }
    try{this.configure(options);this.resize();this.loop();}
    catch(error){this.controls.dispose();this.renderer.domElement.removeEventListener('webglcontextrestored',this.restored);devolverRenderizador(this);throw error;}
  }
  configure(options:TiledSceneOptions){
    this.manager?.dispose();this.clearMeshes();this.pararAnalise();this.config=options;this.ultimoDraw=[];
    const synthetic:SyntheticOptions={maxLevel:20,tileSize:64,amplitude:8000};
    const source=options.source==='synthetic'?new SyntheticSource(synthetic):new TerrariumSource({version:'unversioned-contract-v1-legacy-alpha'});
    const regional=regionalSource(source,options.extent),b=regional.region;
    this.origin=[(b.min[0]+b.max[0])/2,(b.min[1]+b.max[1])/2,0];
    // Mercator horizontal está em metros projetados; compensação local mantém o exagero físico declarado.
    this.compensacao=1/Math.max(.08,Math.cos((options.extent.south+options.extent.north)/2*Math.PI/180));
    this.exaggeration=(options.exaggeration??8)*this.compensacao;
    this.span=Math.max(b.max[0]-b.min[0],b.max[1]-b.min[1]);
    // A estatística é por RECORTE E VERSÃO. Reabrir o mesmo lugar reaproveita o
    // número, e nesse caso a paleta certa já está valendo no primeiro quadro --
    // zero trocas em vez de uma.
    this.chaveAmostra=chaveDaAmostra(source.info.identity,b);
    const emCache=amostraEmCache(this.chaveAmostra);
    this.amostra=emCache?.amostra??null;this.mar=emCache?.mar??null;this.paletasAplicadas=0;
    this.coletor=emCache?null:new AmostraDeRaizes(regional.roots(),b);
    this.minVisto=Infinity;this.maxVisto=-Infinity;
    this.aplicarEstilo();
    this.backend=new TiledBackend(source,this.gpu,b,this.origin,{samples:this.amostrasPorTile(),synthetic:options.source==='synthetic'?synthetic:undefined,
      delayMs:options.delayMs,fault:options.fault,faultLevel:regional.roots()[0].z+1,coletor:this.coletor??undefined});
    // A estatística busca as próprias raízes (ver carregarRaizes em
    // tiledBackend.ts): o caminho do desenho sozinho deixava a amostra
    // esperando para sempre ou fechando com buraco.
    this.abortRaizes?.abort();this.abortRaizes=null;
    if(this.coletor){const ctl=new AbortController();this.abortRaizes=ctl;
      void this.backend.carregarRaizes(regional.roots().map(c=>regional.describe(c)),ctl.signal);}
    this.removerCampo();
    this.manager=new TerrainManager(regional,this.backend,{maxVisits:256,maxDraw:LOW_MEMORY?12:64,maxPending:16,maxNodes:512,
      targetSSE:24,minFootprint:64,histerese:HISTERESE,qualidade:1});
    this.started=performance.now();this.firstCoverageMs=null;this.firstDrawMs=null;this.autoTarget=true;
    this.cpuFrames=new Samples(2000);this.selectionTimes=new Samples(2000);this.intervals=new Samples(2000);this.previousTime=0;
    // Reabrir o mesmo recorte traz a máscara do cache junto com a amostra: a
    // lâmina já existe no primeiro quadro, sem esperar raiz nenhuma.
    this.construirMar();
    if(!this.reguaGrupo.parent)this.scene.add(this.reguaGrupo);
    this.construirRegua();
    if(!this.sismos.grupo.parent)this.scene.add(this.sismos.grupo);
    this.construirSismos();
    this.home();
    // Recorte novo, análise nova: o plano depende do recorte (E7.2).
    if(this.camada!=='elevacao')this.iniciarAnalise();
    this.aplicarQualidade();
  }
  /**
   * Troca o exagero SEM tocar em tile nenhum. (E5.2)
   *
   * Antes isto não existia: o painel recriava a `TiledScene` inteira a cada
   * passo do controle, o que descartava o manager, a cena e todos os tiles
   * residentes -- e recomeçava o download. Aqui só três uniforms mudam.
   *
   * As caixas de diagnóstico são as únicas coisas que precisam ser refeitas,
   * porque são geometria de verdade e carregam o exagero nos vértices.
   */
  setExaggeration(declarado:number){
    const alvo=Math.max(1,Math.min(60,declarado))*this.compensacao;
    if(alvo===this.exaggeration)return;
    this.exaggeration=alvo;this.config={...this.config,exaggeration:Math.max(1,Math.min(60,declarado))};this.exageroAplicado++;
    for(const mesh of this.meshes.values())mesh.material.uniforms.uExagero.value=alvo;
    // A régua é geometria em metros: o exagero é escala do grupo, e trocá-lo
    // não reconstrói uma linha sequer.
    this.reguaGrupo.scale.z=alvo;
    this.ajustarAgua();
    this.posicionarSismos();
    this.reconstruirCampo();
    for(const box of this.bounds.values()){this.scene.remove(box);box.geometry.dispose();(box.material as THREE.Material).dispose();}
    this.bounds.clear();
  }
  /**
   * Escreve a rampa, as faixas e a equidistância nos uniforms. (E5.3/E5.6)
   *
   * Sem amostra, vale a rampa ABSOLUTA do atlas — de −8.000 a +6.000 m. Não é
   * um valor de espera arbitrário: é a mesma convenção cartográfica que o bloco
   * usa quando o usuário desliga a rampa adaptada, e é comparável entre
   * recortes. O que ela não faz é render num recorte estreito, e é exatamente
   * por isso que a amostra existe.
   */
  private aplicarEstilo(){
    const a=this.amostra;
    const e=calcularEstilo(
      {minimo:a?.minimo??null,maximo:a?.maximo??null,p2:a?.p2??null,p98:a?.p98??null},
      // As escolhas do painel (passo 2). Percentis e rampa adaptada dependem
      // da amostra do recorte: sem ela, vale a rampa absoluta do atlas.
      {percentis:!!a&&this.opcoesDeEstilo.percentis,adaptativa:!!a&&this.opcoesDeEstilo.adaptativa,
        faixas:this.opcoesDeEstilo.faixas,multiploCurvas:this.opcoesDeEstilo.multiploCurvas});
    texelsDaRampa(e.rampa,e.lo,e.hi,this.texRampa.image.data as Uint8Array);
    this.texRampa.needsUpdate=true;

    // O PISO DA PAREDE É DO RECORTE INTEIRO, e por isso sai da estatística.
    //
    // Se cada tile de borda escolhesse o próprio piso, as paredes do norte e do
    // sul terminariam em profundidades diferentes e o bloco deixaria de ser um
    // bloco. `profundidadeM` é a mesma regra do bloco por grade: um vão
    // proporcional à amplitude, com piso de 150 m para que a planície ainda
    // tenha parede visível.
    this.estilo=e;this.paletasAplicadas++;
    this.atualizarPiso();
    for(const mesh of this.meshes.values())this.uniformesDoEstilo(mesh.material);
    this.construirRegua();
  }
  private estilo=calcularEstilo({minimo:null,maximo:null,p2:null,p98:null},
    {percentis:false,adaptativa:false,faixas:false,multiploCurvas:1});
  private piso=-1000;private alto=2000;
  /** a faixa de altitude de TUDO que já foi desenhado neste recorte, em metros */
  private minVisto=Infinity;private maxVisto=-Infinity;

  /**
   * O PISO NUNCA FICA ACIMA DE TERRENO JÁ DESENHADO. (26/09/2026)
   *
   * Vinha só da amostra das raízes, e isso falhava de três jeitos, os três
   * vistos nas capturas: (1) sem amostra -- raiz que falhou por cota --, o piso
   * ficava no padrão de −150 m, e num fundo a −3.800 m a parede SUBIA 3,6 km
   * vezes o exagero: o "bloco gigante" do recorte de 30 km; (2) com amostra
   * parcial, a metade não amostrada podia ser mais funda que o mínimo; (3) a
   * amostra é da resolução da raiz, e um tile fino acha fossas que ela não viu.
   * Nos três, a parede ia para cima do terreno e aparecia como espinhos e
   * degraus claros na borda de trás.
   *
   * Agora o piso é a união da amostra com a faixa de cada tile que chega --
   * só pode DESCER dentro de um recorte, e desce em degraus de um estrato,
   * para a base da parede não tremer a cada tile novo. O shader ainda prende a
   * base da parede ao terreno (ver o vertex shader), mas isso é o cinto: o
   * suspensório é este número estar certo.
   */
  private atualizarPiso(){
    const a=this.amostra;
    const {piso,alto:mx}=pisoDoRecorte([a?.minimo??Infinity,this.minVisto],[a?.maximo??-Infinity,this.maxVisto],this.estilo?.estratoM??10);
    if(piso===this.piso&&mx===this.alto)return false;
    this.piso=piso;this.alto=mx;
    this.posicionarSismos();this.ajustarAgua();
    return true;
  }

  /** Um lugar só para os uniforms de estilo — eram quatro linhas repetidas. */
  private uniformesDoEstilo(m:THREE.ShaderMaterial){
    m.uniforms.uLo.value=this.estilo.lo;m.uniforms.uHi.value=this.estilo.hi;
    m.uniforms.uPasso.value=this.estilo.estratoM;m.uniforms.uPassoFaixa.value=this.estilo.passoFaixaM;
    m.uniforms.uPiso.value=this.piso;m.uniforms.uAlto.value=this.alto;
    m.uniforms.uCurvas.value=this.curvasLigadas?1:0;m.uniforms.uParedes.value=this.paredesLigadas?1:0;
    // Com a coluna interrompida (recorte todo submerso e fundo), o tom de
    // profundidade saturava o recorte inteiro no mesmo azul-marinho e apagava a
    // rampa -- que ali É a leitura da batimetria. Ver topoDaAgua.
    m.uniforms.uAguaFundo.value=this.aguaLigada&&!!this.agua&&!!this.agua.superficie.userData.inteira?1:0;
  }

  /**
   * QUALIDADE TEMPORÁRIA DURANTE O MOVIMENTO, E VOLTA GRADUAL. (E5.4)
   *
   * Sobe rápido e desce devagar, de propósito. Subir rápido é o que evita
   * pedir detalhe que vai ficar obsoleto antes de chegar; descer devagar é o
   * que impede o contrário do problema — um solavanco de refinamento a cada
   * micro-parada do mouse, que é tão piscante quanto a oscilação original.
   *
   * O que ela NÃO é: uma calibração de qualidade. O erro geométrico declarado
   * do Terrarium é constante entre níveis (D2 no plano de migração), então o
   * SSE não discrimina nível e quem decide o corte é a pegada horizontal.
   * A histerese e esta folga valem sobre o critério que de fato decide; afirmar
   * "24 pixels de erro" continuaria sendo falso, e continua não sendo afirmado.
   */
  private ajustarQualidade(){
    const cam=this.camera.position,alvo=this.controls.target;
    const andou=cam.distanceTo(this.camAnterior)+alvo.distanceTo(this.alvoAnterior);
    this.camAnterior.copy(cam);this.alvoAnterior.copy(alvo);
    // Normalizado pelo tamanho da cena: um passo de 1 km é movimento num
    // recorte de 10 km e é imperceptível num de 1.000.
    const relativo=andou/Math.max(1,this.span);
    const desejado=relativo>1e-4?QUALIDADE_EM_MOVIMENTO:1;
    this.qualidade=desejado>this.qualidade
      ? desejado                                   // sobe de uma vez
      : this.qualidade+(desejado-this.qualidade)*0.06;   // desce em ~40 quadros
    if(this.qualidade<1.02)this.qualidade=1;
    this.manager.options.qualidade=this.qualidade;
  }

  /**
   * A RÉGUA VERTICAL DO RECORTE. (E5.5)
   *
   * Ela marca METROS REAIS, e é o que impede o exagero de virar mentira: sem
   * uma escala ao lado, um relevo esticado oito vezes é lido como relevo. As
   * marcas usam a MESMA equidistância das curvas de nível e dos estratos da
   * parede -- três leituras da mesma régua, que é o ponto do diagrama de bloco.
   *
   * A geometria é construída em metros e o exagero entra como `scale.z` do
   * grupo. É o mesmo princípio da E5.2 aplicado a um acessório: mexer no
   * controle não reconstrói nada, só muda um número de escala. O bloco por
   * grade ainda reconstrói a régua dele; aqui não precisa.
   */
  private construirRegua(){
    const g=this.reguaGrupo;
    for(const filho of [...g.children]){g.remove(filho);
      (filho as THREE.Line).geometry.dispose();((filho as THREE.Line).material as THREE.Material).dispose();}
    const passo=this.estilo.estratoM;
    if(!(passo>0)||!(this.alto>this.piso))return;

    const b=this.backend?.region;if(!b)return;
    // No canto sudoeste, para fora do recorte: dentro, ela atravessaria o
    // terreno e as marcas sumiriam atrás do relevo.
    const x=b.min[0]-this.origin[0], y=b.min[1]-this.origin[1];
    const longo=Math.max(this.span*0.012,1);

    const eixo:number[]=[x,y,this.piso, x,y,this.alto];
    const finas:number[]=[],mestras:number[]=[];
    const primeiro=Math.ceil(this.piso/passo)*passo;
    for(let m=primeiro;m<=this.alto;m+=passo){
      const mestra=Math.abs(m/(passo*5)-Math.round(m/(passo*5)))<1e-6;
      (mestra?mestras:finas).push(x,y,m, x+longo*(mestra?2:1),y+longo*(mestra?1:0.5),m);
    }
    const linha=(pts:number[],op:number)=>{
      if(!pts.length)return;
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.BufferAttribute(Float32Array.from(pts),3));
      g.add(new THREE.LineSegments(geo,new THREE.LineBasicMaterial({color:0x9fc7e8,transparent:true,opacity:op})));
    };
    linha(eixo,0.35);linha(finas,0.30);linha(mestras,0.62);

    // O ZERO ganha cor própria: é a única altura do bloco que não é escolha
    // nossa, e sem ela não se sabe onde a batimetria começa.
    if(this.piso<0&&this.alto>0){
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.BufferAttribute(
        Float32Array.from([x,y,0, x+longo*3,y+longo*1.5,0]),3));
      g.add(new THREE.LineSegments(geo,new THREE.LineBasicMaterial({color:0x5cb8ea,transparent:true,opacity:0.8})));
    }
    g.scale.z=this.exaggeration;
    g.visible=this.reguaLigada;
  }
  definirRegua(on:boolean){this.reguaLigada=on;this.reguaGrupo.visible=on;}

  // ---- sismos (E9) ------------------------------------------------------------
  definirSismos(lista:Sismo[]){this.listaDeSismos=lista;this.construirSismos();}
  definirMostrarSismos(on:boolean){this.mostrarPontos=on;this.sismos.definirVisibilidade(on,this.mostrarPlaca);}
  /** A placa em subducção do recorte (Slab2); ver camadaSismos.ts. */
  definirPlaca(p:PlacaDoRecorte[]){this.placas=p;this.construirSismos();}
  definirMostrarPlaca(on:boolean){this.mostrarPlaca=on;this.sismos.definirVisibilidade(this.mostrarPontos,on);}
  private placas:PlacaDoRecorte[]=[];private mostrarPontos=true;private mostrarPlaca=true;
  /** destaca o sismo pelo id do catálogo; null tira o destaque */
  selecionarSismo(id:string|null){
    const i=id==null?-1:this.sismos.eventos.findIndex(s=>s.id===id);
    this.sismos.destacar(i);
  }
  get eventosDesenhados(){return this.sismos.eventos;}
  private construirSismos(){
    const b=this.backend?.region;if(!b)return;
    this.sismos.construir(this.listaDeSismos,this.origin,b,this.compensacao,this.placas);
    this.sismos.definirVisibilidade(this.mostrarPontos,this.mostrarPlaca);
    this.posicionarSismos();
  }
  private posicionarSismos(){this.sismos.posicionar(this.piso*this.exaggeration,this.alto*this.exaggeration);}
  /**
   * DE LADO, olhando do sul para o volume dos hipocentros. É a vista em que o
   * mergulho da placa aparece: de cima, os pontos se sobrepõem e a
   * profundidade some. Pedida por botão, nunca automática -- a câmera que se
   * move sozinha desorienta.
   */
  verSubsoloDeLado(){
    const fundo=this.piso*this.exaggeration+this.sismos.fundoLocal,topo=this.alto*this.exaggeration;
    const meio=(fundo+topo)/2,altura=topo-fundo;
    // 1,25 cortava os rótulos do eixo, que ficam fora do bloco (captura do
    // norte do Chile, 22/09/2026). 1,7 cabe bloco, eixo e rótulos com fov 45.
    const dist=Math.max(this.span,altura)*1.7;
    this.controls.target.set(0,0,meio);
    // A câmera fica NA ALTURA DO FUNDO DO BLOCO: o fundo vira uma linha. Um
    // pouco abaixo dele, via-se o avesso do terreno pela base aberta do bloco
    // (faixas azuis e manchas na captura do Chile).
    this.camera.position.set(0,-dist,this.piso*this.exaggeration);
    this.controls.update();
  }

  /**
   * A LÂMINA D'ÁGUA DO RECORTE, no nível do mar. (E5.5)
   *
   * Um plano só, e não geometria por tile. A razão é a mesma que faz a máscara
   * existir: "isto é oceano" depende de conexão com a borda da região, e um
   * tile não tem como responder. Um plano de região responde de uma vez, e o
   * recorte não precisa remontar água quando o detalhe muda.
   *
   * Quem desenha a linha de costa é o BUFFER DE PROFUNDIDADE: a lâmina está no
   * zero, o terreno acima do zero ocupa o mesmo espaço e a esconde. Por isso a
   * máscara grosseira não estraga a costa -- ela só decide bacia contra
   * oceano, que é feição de dezenas de quilômetros.
   */
  private construirMar(){
    this.agua?.descartar();this.agua=null;
    const m=this.mar;if(!m||!m.celulas||!this.backend)return;
    // Superfície, faces laterais e linha d'água: ver adapters/aguaDoRecorte.ts,
    // que explica por que a lâmina sozinha virou "plano cinza flutuante".
    this.agua=montarAgua(m,this.backend.region,this.origin);
    if(!this.agua)return;
    this.ajustarAgua();
    this.agua.grupo.visible=this.aguaLigada;
    if(this.agua.paredes)this.agua.paredes.visible=this.paredesLigadas;
    this.scene.add(this.agua.grupo);
  }
  /** A coluna d'água vai do zero ao piso; muda com o piso e com o exagero. */
  private ajustarAgua(){
    const a=this.agua;if(!a)return;
    a.ajustar(this.piso,this.alto,this.exaggeration);
    // A SUPERFÍCIE SÓ NA ELEVAÇÃO E SÓ COM A COLUNA INTEIRA. Sobre uma camada
    // de análise, o véu azul da lâmina mudava a cor das classes -- a mesma
    // razão por que a luz entra fraca nelas. Com a coluna interrompida, ver
    // topoDaAgua em aguaDoRecorte.ts.
    a.superficie.visible=!!a.superficie.userData.inteira&&this.camada==='elevacao';
  }

  /**
   * O QUE É MEDIDO E O QUE É INTERPOLADO. (E5.5)
   *
   * O critério da etapa é que "leituras científicas não passem a depender
   * silenciosamente do LOD de exibição". A parte silenciosa é a que importa:
   * ninguém acha que o relevo na tela é medido ponto a ponto, mas todo mundo
   * supõe que ele fica melhor ao aproximar — e num nível acima do máximo da
   * fonte ele só fica mais liso.
   *
   * `fonteM` é o teto do que existe ali; `malhaM` é o que está sendo desenhado.
   * Os dois juntos respondem a única pergunta que importa ao aproximar: isto é
   * mais dado, ou é o mesmo dado esticado?
   */
  procedencia(){
    const nivel=this.nivelDesenhado;
    const lat=(this.config.extent.south+this.config.extent.north)/2;
    const cos=Math.cos(lat*Math.PI/180);
    const lado=this.config.source==='synthetic'?64:256;
    const fonteM=WORLD_METERS/(2**nivel*lado)*cos;
    const malhaM=WORLD_METERS/(2**nivel*(this.backend.samples-1))*cos;
    return {nivel,fonteM,malhaM,esticado:malhaM<fonteM};
  }

  /**
   * TROCA A CAMADA SEM TOCAR EM MALHA NENHUMA. (E7.4)
   *
   * Só um uniform muda. Não há `configure`, não há pedido ao backend, não há
   * geometria nova -- é o que a meta "zero reconstruções da mesh ao alternar
   * entre layers" exige, e `test/terrain-camadas.mjs` lê este corpo para
   * garantir que continue assim.
   *
   * A análise é PREGUIÇOSA: só começa na primeira vez que alguém pede uma
   * camada que precisa dela. Quem só olha a elevação não paga Horn nenhum.
   */
  definirCamada(c:Camada){
    if(c===this.camada)return;
    this.camada=c;this.trocasDeCamada++;
    for(const mesh of this.meshes.values())mesh.material.uniforms.uCamada.value=INDICE_DA_CAMADA[c];
    this.ajustarAgua();
    if(c!=='elevacao'&&this.analise.estado==='ociosa')this.iniciarAnalise();
  }

  /**
   * Move o sol. Pela E7.3, isto NÃO relê DEM nem refaz Horn: o gradiente está
   * em cache e só a luz é recalculada. A textura é a mesma; as fatias são
   * reescritas à medida que a sombra nova chega.
   */
  definirSol(azimuteGraus:number,elevacaoGraus=this.sol.elevacaoGraus){
    const az=((azimuteGraus%360)+360)%360,el=Math.max(1,Math.min(90,elevacaoGraus));
    if(az===this.sol.azimuteGraus&&el===this.sol.elevacaoGraus)return;
    this.sol={azimuteGraus:az,elevacaoGraus:el};
    if(this.analise.estado!=='ociosa'&&this.analise.estado!=='indisponivel')this.iniciarAnalise();
  }

  /** O estado da análise, para o painel declarar. (E7.5) */
  estadoDaAnalise():EstadoDaAnalise{return {...this.analise};}

  private uniformesDaAnalise(m:THREE.ShaderMaterial){
    const u=m.uniforms,l=this.layout;
    u.uCamada.value=INDICE_DA_CAMADA[this.camada];
    u.uTemAnalise.value=l&&this.texAnalise?1:0;
    u.uAnalisePronta.value=this.analise.estado==='pronta'?1:0;
    u.uAnalise.value=this.texAnalise;
    const b=this.backend?.region;
    if(b)(u.uCaixa.value as THREE.Vector4).set(b.min[0]-this.origin[0],b.min[1]-this.origin[1],b.max[0]-this.origin[0],b.max[1]-this.origin[1]);
    // Deslocamento calculado aqui, em float64: origem e borda do atlas passam
    // de 1e7 m, e a diferença entre elas é pequena. No shader só a diferença.
    if(l){(u.uDesloc.value as THREE.Vector2).set(this.origin[0]-l.oeste,this.origin[1]-l.norte);
      u.uVao.value=l.vao;(u.uGrade.value as THREE.Vector2).set(l.colunas,l.linhas);}
  }

  private pararAnalise(){
    this.abortAnalise?.abort();this.abortAnalise=null;
    this.soltarAnalise?.();this.soltarAnalise=null;
    this.texAnalise=null;this.layout=null;
    this.analise={estado:'ociosa',prontos:0,total:0,ausentes:0};
    for(const mesh of this.meshes.values())this.uniformesDaAnalise(mesh.material);
  }

  /**
   * Planeja, pede e empacota a análise do recorte. (E7.2 → E7.4)
   *
   * O plano sai do RECORTE, não da câmera. As fatias sobem uma a uma, à medida
   * que cada tile fica pronto: a pessoa vê a análise se completando, e cada
   * envio tem 256 KiB, dentro da unidade de upload da E3.4.
   */
  private iniciarAnalise(){
    this.abortAnalise?.abort();
    if(this.config.source==='synthetic'){
      this.analise={estado:'indisponivel',prontos:0,total:0,ausentes:0,
        mensagem:'A análise de terreno usa a fonte Terrarium; a fonte sintética do laboratório não é analisada.'};
      return;
    }
    let servico;
    try{servico=terrainAnalysis();}
    catch(e){this.analise={estado:'indisponivel',prontos:0,total:0,ausentes:0,mensagem:e instanceof Error?e.message:String(e)};return;}
    const plano=planejarAnalise(servico.info,{extent:this.config.extent});
    const T=servico.info.tileSize;

    // A textura é do RECORTE: sobrevive a uma troca de sol, morre com ele.
    if(!this.texAnalise||!this.layout){
      const layout=layoutDoAtlas(plano,this.backend.region,T);
      const fatias=layout.colunas*layout.linhas;
      const tex=new THREE.DataArrayTexture(new Uint8Array(T*T*4*fatias),T,T,fatias);
      tex.format=THREE.RGBAFormat;tex.type=THREE.UnsignedByteType;
      // NEAREST, e não linear. Interpolar orientação atravessando 0/360 daria
      // sul no meio de uma encosta norte; interpolar o estado inventaria meia
      // validade. E mostrar a célula da análise como ela é é a forma honesta
      // de exibir a resolução da análise (E7.2).
      tex.minFilter=THREE.NearestFilter;tex.magFilter=THREE.NearestFilter;tex.generateMipmaps=false;
      tex.colorSpace=THREE.NoColorSpace;   // é dado codificado, não cor
      try{this.soltarAnalise=this.gpu.retainTexture(tex,T*T*4);}
      catch(e){this.analise={estado:'erro',prontos:0,total:plano.tiles.length,ausentes:0,
        mensagem:'Sem orçamento de GPU para a textura da análise: '+(e instanceof Error?e.message:String(e))};return;}
      this.texAnalise=tex;this.layout=layout;
    }
    const layout=this.layout,tex=this.texAnalise,dados=tex.image.data as Uint8Array;
    const controle=new AbortController();this.abortAnalise=controle;
    const sol={...this.sol};
    this.analise={estado:'calculando',prontos:0,total:plano.tiles.length,ausentes:0,declaracao:plano.declaracao,sol};
    for(const mesh of this.meshes.values())this.uniformesDaAnalise(mesh.material);

    void servico.recorte(plano,this.config.extent,sol,controle.signal,'tiled-block',(coord,produto)=>{
      if(controle.signal.aborted)return;
      const fatia=layout.fatias.get(`${coord.z}/${coord.x}/${coord.y}`);
      if(fatia===undefined)return;
      if(produto)codificarTile(produto,T,dados,fatia);
      else{dados.fill(0,fatia*T*T*4,(fatia+1)*T*T*4);this.analise.ausentes++;}
      tex.addLayerUpdate(fatia);tex.needsUpdate=true;
      this.analise.prontos++;
    }).then(r=>{
      // Os float32 voltam a ser só cache: a textura já tem o que a tela mostra,
      // e o resumo já tem o que a tela lê.
      for(const p of r.produtos)p.release();
      if(controle.signal.aborted)return;
      this.analise={...this.analise,estado:'pronta',resumo:r.resumo};
    },e=>{
      if(controle.signal.aborted||(e instanceof Error&&e.name==='AbortError'))return;
      this.analise={...this.analise,estado:'erro',mensagem:e instanceof Error?e.message:String(e)};
    });
  }

  /**
   * O ROTEIRO DE CÂMERA DO LABORATÓRIO, idêntico ao do bloco antigo. (E8.2)
   *
   * `bloco/cena.ts` tem a versão original, e a comparação só vale se as duas
   * câmeras fizerem o mesmo percurso relativo ao enquadramento: 0–10 s parada,
   * 10–20 aproximação/afastamento, 20–30 uma volta, 30–40 pan, 40–50
   * movimento rápido, 50–60 parada. A ÚNICA diferença é o eixo vertical: lá é
   * Y, aqui é Z -- a rotação é em volta da vertical nos dois casos.
   */
  prepararDiagnostico(){
    if(!terrainMetrics.enabled)throw new Error('Ative terrainDiagnostics=1');
    // 42 graus, como o protocolo da E0 fixa e o bloco antigo usa. A cena por
    // tiles trabalha com 45; no laboratório os dois caminhos veem igual.
    this.camera.fov=42;this.camera.updateProjectionMatrix();
    this.resize();
    this.controls.enableDamping=false;this.controls.enabled=false;
    this.diagAnterior=0;
    this.diagBase={position:this.camera.position.clone(),target:this.controls.target.clone()};
  }
  percorrerDiagnostico(seconds:number){
    const base=this.diagBase;if(!base)return;
    const p=Math.max(0,Math.min(60,seconds));
    terrainMetrics.phase=p<10||p>=50?'stationary':'interaction';
    const offset=base.position.clone().sub(base.target);
    let zoom=1,angle=0,pan=0;
    if(p>=10&&p<20)zoom=1-.65*Math.sin((p-10)/10*Math.PI);
    if(p>=20&&p<30)angle=(p-20)/10*Math.PI*2;
    if(p>=30&&p<40)pan=Math.sin((p-30)/10*Math.PI*2)*offset.length()*.2;
    if(p>=40&&p<50){angle=(p-40)*2;zoom=.65+.25*Math.cos((p-40)*3);}
    offset.multiplyScalar(zoom).applyAxisAngle(new THREE.Vector3(0,0,1),angle);
    this.controls.target.copy(base.target).add(new THREE.Vector3(pan,0,0));
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
  }
  diagnostico(){
    const gl=this.renderer.getContext();
    const size=this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return {viewportPhysical:{width:size.x,height:size.y},dpr:this.renderer.getPixelRatio(),
      fov:this.camera.fov,camera:this.camera.position.toArray(),target:this.controls.target.toArray(),
      gpuTimerSupported:this.gpuTimer?.supported??false,
      webglVersion:gl.getParameter(gl.VERSION),renderer:gl.getParameter(gl.RENDERER),
      managedResources:this.gpu.snapshot(),
      scope:'Cena por tiles: terreno, saias, parede, água e régua. Exclui globo, mapa e campo meteorológico no laboratório.'};
  }

  // -------------------------------------------------------------------------
  // PARIDADE COM O BLOCO POR GRADE (passo 2)
  // -------------------------------------------------------------------------
  // Cada comando do painel padrão tem aqui o seu equivalente. Nenhum reconstrói
  // tile: estilo e curvas são uniform e textura, paredes e água são
  // visibilidade, e o campo é uma malha própria, que não toca no terreno.

  definirEstilo(parcial:Partial<{percentis:boolean;adaptativa:boolean;faixas:boolean;multiploCurvas:number}>){
    this.opcoesDeEstilo={...this.opcoesDeEstilo,...parcial};this.aplicarEstilo();
  }
  definirCurvas(on:boolean){this.curvasLigadas=on;for(const m of this.meshes.values())m.material.uniforms.uCurvas.value=on?1:0;}
  definirParedes(on:boolean){this.paredesLigadas=on;for(const m of this.meshes.values())m.material.uniforms.uParedes.value=on?1:0;
    // Sem a rocha na frente, a face da água desceria visível até o piso.
    if(this.agua?.paredes)this.agua.paredes.visible=on;}
  definirAgua(on:boolean){this.aguaLigada=on;if(this.agua)this.agua.grupo.visible=on;}

  /**
   * "Leve / Médio / Detalhe" viram ORÇAMENTO de detalhe, e não uma grade fixa.
   *
   * No bloco por grade a qualidade é o lado da grade: 192, 384 ou 768 amostras,
   * iguais em todo o recorte. Aqui o detalhe já cresce onde a câmera está; o
   * que a escolha muda é quanto ele pode crescer -- o limiar de erro em pixels
   * (menor = mais fino) e quantos tiles podem estar desenhados ao mesmo tempo.
   * No perfil de baixa memória o teto de tiles continua 8.
   */
  definirQualidade(q:Qualidade){
    this.qualidadeDoBloco=q;
    // A densidade da malha é da construção do backend: mudá-la exige recarregar
    // os tiles, como o bloco por grade já fazia ao trocar de qualidade.
    if(this.backend&&this.backend.samples!==this.amostrasPorTile()){this.configure(this.config);return;}
    this.aplicarQualidade();
  }
  /**
   * VÉRTICES POR LADO DE TILE -- a densidade real do que se desenha.
   *
   * Era 33 fixo desde a E4, e a captura do passo 2 mostrou o custo: no nível 12
   * a fonte tem 35 m, mas 33 vértices por tile desenham 280 m entre vértices --
   * MAIS GROSSO que os 156 m da grade antiga, e o painel ainda anunciava os 35.
   * Com 129, o mesmo nível desenha 70 m. Os totais ficam na ordem do bloco por
   * grade: médio, 12 tiles × 129² ≈ 200 mil vértices (a grade média tinha 147
   * mil); detalhe, 24 × 129² ≈ 400 mil (a grade detalhe, 590 mil).
   */
  private amostrasPorTile(){
    const t=LOW_MEMORY?{leve:33,medio:65,detalhe:65}:{leve:65,medio:129,detalhe:129};
    return t[this.qualidadeDoBloco];
  }
  private aplicarQualidade(){
    if(!this.manager)return;
    // O TETO DE TILES DESENHADOS É O QUE DECIDE SE O RECORTE FICA REMENDADO.
    //
    // Com 12, o recorte de 60 km ficava com três níveis na tela ao mesmo tempo
    // (medido em 23/09/2026: 10:3 11:2 12:8 DENTRO do frustum) e aproximar não
    // melhorava -- o que travava era o teto, não a câmera. A prova está no
    // motivo que a própria seleção registra: `draw-budget` nos tiles do fundo.
    //
    // O CUSTO REAL FOI MEDIDO em 25/09/2026, e é um terço do que estava escrito
    // aqui: 44 entradas residentes ocupavam 41 MiB no recorte de São Paulo, ou
    // 0,94 MiB por tile. Os ~2,9 MB de antes eram o teto teórico de um tile de
    // 129² amostras, que na prática quase nenhum atinge.
    //
    // O TETO SAI DAÍ. Durante uma troca a cobertura anterior e a nova ficam
    // residentes juntas, então o pico é 2·maxDraw. Reservando metade do
    // orçamento de 256 MiB para o terreno (a outra metade é a reserva que
    // `fittingQuality` já assume), cabe maxDraw ≤ 128 / (2 · 0,94) = 68.
    //
    // 64 é esse teto arredondado, e `detalhe` já rodava com ele. `medio` subiu
    // de 40 porque 40 era o que PRENDIA: com a câmera parada sobre São Paulo o
    // `peakDraw` batia exatamente em 40 e a seleção recuava todo quadro, o que
    // se via como o recorte trocando de nível sem parar (25/09/2026).
    //
    // A qualidade continua sendo o `targetSSE`; o teto de desenho é limite de
    // MEMÓRIA, e não botão de qualidade -- por isso `medio` e `detalhe` agora
    // compartilham o mesmo.
    //
    // "DETALHE" E "MÉDIO" DESENHAVAM A MESMA COISA (relato de 26/09/2026), e
    // a razão estava escrita acima sem ninguém tirar a consequência: o erro
    // do Terrarium é constante entre níveis (D2), então targetSSE não decide
    // nível nenhum -- quem decide é a pegada `minFootprint`, que era 64 nos
    // três. Mudar só o SSE era mudar um número que a seleção não usa. Agora a
    // pegada muda (128/64/40 px) e o Detalhe ganha teto de 96: pico de
    // 2·96·0,94 = 180 MiB de 256, com as camadas de análise (4 MiB) e a rampa
    // dentro da sobra. As vagas vão primeiro para o que está grande na tela
    // (ver o plano de orçamento em core/selection.ts).
    const orcamento={leve:{targetSSE:48,minFootprint:128,maxDraw:LOW_MEMORY?8:32},
      medio:{targetSSE:24,minFootprint:64,maxDraw:LOW_MEMORY?12:64},
      detalhe:{targetSSE:12,minFootprint:40,maxDraw:LOW_MEMORY?16:96}}[this.qualidadeDoBloco];
    Object.assign(this.manager.options,orcamento);
  }

  /** A superfície do campo meteorológico, com a mesma montagem do bloco por grade. */
  definirCampo(campo:CampoEscalar|null,escala:EscalaCampo|null){this.campo=campo;this.escalaCampo=escala;this.reconstruirCampo();}
  definirMostrarCampo(on:boolean){this.mostrarCampo=on;if(this.campoMesh)this.campoMesh.visible=on;}
  definirAlturaCampo(km:number){this.alturaCampoKm=Math.max(0,km);this.reconstruirCampo();}
  definirOpacidadeCampo(o:number){this.matCampo.uniforms.uOpacidade.value=Math.max(0.1,Math.min(1,o));}
  definirCampoLocal(on:boolean){this.campoLocal=on;this.reconstruirCampo();}
  private removerCampo(){this.faixaDoCampoAtual=null;this.topoDoCampo=0;if(this.campoMesh){this.scene.remove(this.campoMesh);this.campoMesh.geometry.dispose();this.campoMesh=null;}}
  /**
   * O campo flutua acima do relevo, como no bloco por grade.
   *
   * `faixaDoCampo` trabalha em km de cena com Y para cima; aqui a unidade é o
   * metro, com Z para cima, e o exagero já está aplicado (o terreno sobe no
   * shader pelo mesmo fator). A conversão é só ×1000 -- a proporção entre o
   * vão, a espessura e o relevo é a mesma nos dois blocos.
   */
  private reconstruirCampo(){
    this.removerCampo();
    const c=this.campo,e=this.escalaCampo;if(!c||!e||!this.backend)return;
    const ext=this.config.extent;
    const caixa={latSul:ext.south,latNorte:ext.north,lngOeste:ext.west,lngLeste:ext.east<ext.west?ext.east+360:ext.east};
    const mn=this.amostra?.minimo??0,mx=this.amostra?.maximo??0;
    const {base,espessura}=faixaDoCampo(mx,this.exaggeration,this.span/1000,this.alturaCampoKm,mn);
    const montado=geometriaDoCampo(c,e,this.campoLocal,(i,j,t)=>{
      const lat=latDaLinhaDoBloco(j,c.ny,caixa),lng=lngDaColunaDoBloco(i,c.nx,caixa);
      const [x,y]=project(lng,Math.max(-85,Math.min(85,lat)));
      return [x-this.origin[0],y-this.origin[1],(base+t*espessura)*1000];
    });
    if(!montado)return;
    this.faixaDoCampoAtual=montado.faixa;
    montado.geo.computeBoundingBox();this.topoDoCampo=Math.max(0,montado.geo.boundingBox?.max.z??0);
    this.campoMesh=new THREE.Mesh(montado.geo,this.matCampo);
    this.campoMesh.frustumCulled=false;this.campoMesh.renderOrder=3;this.campoMesh.visible=this.mostrarCampo;
    this.scene.add(this.campoMesh);
  }

  /**
   * O MESMO `EstadoBloco` do bloco por grade -- o tipo é importado dele, então
   * o compilador acusa qualquer campo que o painel leia e este lado não dê.
   * Largura e altura são do recorte pedido; "saturado" não é medido aqui (a
   * amostra é grosseira), e sai zero declarado.
   */
  /**
   * Os níveis desenhados AGORA, e quantos tiles em cada um. É o número que
   * responde "o detalhe está trocando demais?" -- de olho não dá para saber.
   */
  niveisDesenhados(){
    const por=new Map<number,number>();
    // Quantos estão DENTRO da vista: é o que a pessoa vê. Um tile grosso atrás
    // da câmera não é remendo na tela, e contá-lo confunde a medição.
    const frustum=new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix,this.camera.matrixWorldInverse));
    const naVista=new Map<number,number>();
    // A chave é JSON: [dataset, versão, esquema, z, x, y]. Ver core/spatial.ts.
    for(const key of this.meshes.keys()){const z=JSON.parse(key)[3] as number;por.set(z,(por.get(z)??0)+1);}
    for(const [key,mesh] of this.meshes){
      const esfera=mesh.geometry.boundingSphere;if(!esfera)continue;
      const e=esfera.clone();e.center.z*=this.exaggeration;e.radius*=Math.max(1,this.exaggeration);
      if(!frustum.intersectsSphere(e))continue;
      const z=JSON.parse(key)[3] as number;naVista.set(z,(naVista.get(z)??0)+1);
    }
    const niveis=[...por.entries()].sort((a,b)=>a[0]-b[0]).map(([z,n])=>({z,n}));
    const visiveis=[...naVista.entries()].sort((a,b)=>a[0]-b[0]).map(([z,n])=>({z,n}));
    // Por que os grossos não refinaram: a razão vem da própria decisão da
    // seleção, e não de palpite. Só as dos tiles desenhados abaixo do teto.
    const zMax=niveis.length?niveis[niveis.length-1].z:0;
    const motivos=new Map<string,number>();
    for(const d of this.manager.snapshot().selection?.decisions??[]){
      if(d.level>=zMax||d.state!=='ready')continue;
      motivos.set(`${d.level}:${d.reason}`,(motivos.get(`${d.level}:${d.reason}`)??0)+1);
    }
    return {motivos:[...motivos.entries()].map(([k,n])=>`${k}x${n}`),
      niveis,visiveis,espalhamentoNaVista:visiveis.length?visiveis[visiveis.length-1].z-visiveis[0].z:0,
      espalhamento:niveis.length?niveis[niveis.length-1].z-niveis[0].z:0,
      trocasDeNivel:this.trocasDeNivel,desenhados:this.meshes.size};
  }

  estadoDoBloco():EstadoBloco{
    const a=this.amostra,e=this.estilo,ext=this.config.extent;
    const larguraKm=Math.abs((ext.east<ext.west?ext.east+360:ext.east)-ext.west)*111.32*Math.cos((ext.south+ext.north)/2*Math.PI/180);
    return {minimoM:a?.minimo??null,maximoM:a?.maximo??null,larguraKm,alturaKm:(ext.north-ext.south)*111.32,
      estratoM:e.estratoM,rampaDe:e.lo,rampaAte:e.hi,rampaAdaptativa:!!a&&this.opcoesDeEstilo.adaptativa,
      percentis:!!a&&this.opcoesDeEstilo.percentis,saturadoPct:0,estiloAplicado:this.paletasAplicadas,
      exageroAplicado:this.exageroAplicado,curvas:this.curvasLigadas,faixas:this.opcoesDeEstilo.faixas,
      niveis:e.passoFaixaM>0?Math.max(0,Math.round((e.hi-e.lo)/e.passoFaixaM)):0,passoFaixaM:e.passoFaixaM,
      campoLocal:this.campoLocal,campoDe:this.faixaDoCampoAtual?.lo??null,campoAte:this.faixaDoCampoAtual?.hi??null,
      temAgua:!!this.agua,limiarMarM:LIMIAR_MAR_M};
  }

  /** A estatística usada pela paleta, para a interface declarar o que ela é. */
  estatistica(){return this.amostra;}

  // ENQUADRAMENTO do bloco por grade (passo 2). Era (1,1; −1,5; 1,6)·lado, a
  // ~2,5 lados de distância: o bloco aparecia pequeno no meio da janela, e a
  // mesma rolagem de zoom que na grade chegava à escarpa aqui ficava longe. A
  // ~1,3 lado, com FOV de 45°, o recorte ocupa a vista como no bloco antigo.
  home(){this.controls.target.set(0,0,0);this.camera.position.set(this.span*0.62,-this.span*0.85,this.span*0.78);this.controls.update();}
  zoom(factor:number){this.autoTarget=false;this.camera.position.sub(this.controls.target).multiplyScalar(factor).add(this.controls.target);this.controls.update();}
  pan(factor:number){this.autoTarget=false;const shift=this.span*factor;this.controls.target.x+=shift;this.camera.position.x+=shift;this.controls.update();}
  lookAway(){this.autoTarget=false;this.controls.target.copy(this.camera.position).add(new THREE.Vector3(this.span*10,0,this.span*2));this.controls.update();}
  diagnostics(lod:boolean,bounds:boolean){this.lod=lod;this.showBounds=bounds;}
  resize(){const w=Math.max(1,this.container.clientWidth),h=Math.max(1,this.container.clientHeight);this.renderer.setSize(w,h);this.camera.aspect=w/h;this.camera.updateProjectionMatrix();}
  /**
   * NEAR E FAR PELA CENA, A CADA QUADRO. (26/09/2026)
   *
   * A câmera nasceu com near 1 m e far 1e10 m e nunca mais mudou. A resolução
   * do buffer de profundidade a uma distância d é ~d²/(near·2²⁴): medido na
   * bancada, duas superfícies a menos de 0,6 km (100 km de distância) e de
   * 5,4 km (300 km) caíam no mesmo valor de profundidade. É o pisca-pisca dos
   * tiles, as frestas claras entre eles e os "espinhos" da parede de trás
   * atravessando o terreno -- três sintomas, uma causa.
   *
   * Agora o far é o canto mais distante da caixa da cena (terreno, parede,
   * subsolo dos sismos, campo), e o near é a distância até essa caixa -- ou,
   * com a câmera dentro dela, uma fração do far. Medido na bancada (250 km,
   * exagero 7): a resolução no alvo foi de 7.064 m para 0,04 m. Com a câmera
   * dentro da caixa (near = far·2e−5), a 2 km dela fica em ~5 cm -- abaixo do
   * metro que separa terreno de saia. Ver test/terrain-recorte-3d.mjs.
   */
  private ajustarPlanos(){
    const b=this.backend?.region;if(!b)return;
    // Margem para a régua e os rótulos, que ficam fora do recorte.
    const {near,far}=planosDaCamera(this.camera.position.toArray() as [number,number,number],{
      hx:(b.max[0]-b.min[0])/2*1.2,hy:(b.max[1]-b.min[1])/2*1.2,
      zMin:Math.min(this.piso,0)*this.exaggeration+Math.min(0,this.sismos.fundoLocal),
      zMax:Math.max(this.alto,0)*this.exaggeration*1.1+this.topoDoCampo});
    if(Math.abs(near-this.camera.near)>this.camera.near*0.01||Math.abs(far-this.camera.far)>this.camera.far*0.01){
      this.camera.near=near;this.camera.far=far;this.camera.updateProjectionMatrix();
    }
  }
  /** topo do campo meteorológico acima do zero, em unidades da cena */
  private topoDoCampo=0;
  private view():FrameState {
    this.camera.updateMatrixWorld();
    const frustum=new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix,this.camera.matrixWorldInverse));
    const size=this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return {viewId:'tiled-block',frame:this.frame,datasetGeneration:0,origin:this.origin,cameraPosition:this.camera.position.toArray() as [number,number,number],
      cameraDirection:this.camera.getWorldDirection(new THREE.Vector3()).toArray() as [number,number,number],
      viewport:[size.x,size.y],projection:{kind:'perspective',fovYRadians:this.camera.fov*Math.PI/180},exaggeration:this.exaggeration,
      frustumPlanes:frustum.planes.map(p=>[p.normal.x,p.normal.y,p.normal.z,p.constant])};
  }
  private clearMeshes(){for(const mesh of this.meshes.values()){this.scene.remove(mesh);mesh.material.dispose();}this.meshes.clear();
    this.agua?.descartar();this.agua=null;
    for(const box of this.bounds.values()){this.scene.remove(box);box.geometry.dispose();(box.material as THREE.Material).dispose();}this.bounds.clear();}
  private loop=(agora=performance.now())=>{
    if(this.disposed)return;
    // A aba oculta não mostra nada; desenhar nela é trabalho puro. (E6.6)
    if(!deveDesenhar('bloco-tiles')){this.raf=requestAnimationFrame(this.loop);return;}
    const start=performance.now();this.frame++;
    // Intervalo pelo carimbo do rAF, como no bloco antigo: é o que o navegador
    // entrega à tela, e não o que o JavaScript gastou.
    if(terrainMetrics.enabled&&this.diagAnterior){
      terrainMetrics.sample('frameIntervalMs',agora-this.diagAnterior);
      terrainMetrics.sample(`${terrainMetrics.phase}FrameIntervalMs`,agora-this.diagAnterior);
    }
    this.diagAnterior=agora;
    if(this.previousTime)this.intervals.add(start-this.previousTime);this.previousTime=start;
    // A paleta fecha UMA vez, quando todas as raízes se resolveram.
    if(this.coletor?.pronta){const a=this.coletor.pronta,mar=this.coletor.mar;this.coletor=null;
      if(a.amostras>0){this.amostra=a;this.mar=mar;guardarAmostra(this.chaveAmostra,{amostra:a,mar});
        this.aplicarEstilo();this.construirMar();this.reconstruirCampo();}}
    const cameraInicio=terrainMetrics.start();
    this.controls.update();
    this.ajustarPlanos();
    terrainMetrics.end('cameraUpdateMs',cameraInicio);
    this.ajustarQualidade();
    const uploadInicio=terrainMetrics.start();
    this.gpu.tick();
    terrainMetrics.end('uploadDispatchMs',uploadInicio);
    const selectionStart=performance.now();
    // UMA SELEÇÃO QUE LANÇA NÃO PODE MATAR O LAÇO. Uma exceção aqui saía do
    // requestAnimationFrame e o recorte congelava para sempre ("Pai não
    // residente", console de 26/09). O erro vai para o console, alto, e o
    // quadro reaproveita o conjunto anterior; o próximo quadro tenta de novo.
    let draw:ReturnType<TerrainManager<GPUAsset>['update']>;
    try{draw=this.manager.update([this.view()]);this.ultimoDraw=draw;}
    catch(erro){if(!this.selecaoFalhou)console.error('[recorte 3D] a seleção de tiles falhou; mantendo o quadro anterior',erro);
      this.selecaoFalhou++;draw=this.ultimoDraw;}
    const selecao=performance.now()-selectionStart;this.selectionTimes.add(selecao);
    if(terrainMetrics.enabled)terrainMetrics.sample('selectionMs',selecao);
    const keys=new Set(draw.map(d=>d.tile.key));
    const nivel=draw.reduce((z,d)=>Math.max(z,d.tile.id.z),0);
    // UM NÍVEL DE DIFERENÇA NA TELA, no máximo. O piso sai do quadro anterior:
    // uma iteração por quadro, sem uma segunda seleção no mesmo quadro. Ver
    // `nivelMinimo` em core/selection.ts.
    this.manager.options.nivelMinimo=Math.max(0,nivel-1);
    if(draw.length&&nivel!==this.nivelAnterior){if(this.nivelAnterior>=0)this.trocasDeNivel++;this.nivelAnterior=nivel;}
    this.nivelDesenhado=nivel;
    for(const [key,mesh] of this.meshes)if(!keys.has(key)){this.scene.remove(mesh);mesh.material.dispose();this.meshes.delete(key);}
    for(const [key,box] of this.bounds)if(!keys.has(key)||!this.showBounds){this.scene.remove(box);box.geometry.dispose();(box.material as THREE.Material).dispose();this.bounds.delete(key);}
    for(const {tile,resource} of draw){
      let mesh=this.meshes.get(tile.key);if(!mesh){this.malhasCriadas++;mesh=new THREE.Mesh(resource.terrain,material(this.texRampa));mesh.frustumCulled=false;this.meshes.set(tile.key,mesh);this.scene.add(mesh);}
      mesh.geometry=resource.terrain;mesh.material.uniforms.uLOD.value=this.lod?1:0;mesh.material.uniforms.uLevel.value=tile.id.z;mesh.material.uniforms.uExagero.value=this.exaggeration;
      this.uniformesDoEstilo(mesh.material);this.uniformesDaAnalise(mesh.material);
      if(this.showBounds&&!this.bounds.has(tile.key)){
        const b=tile.bounds;const box=new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(b.min[0]-this.origin[0],b.min[1]-this.origin[1],b.min[2]*this.exaggeration),
          new THREE.Vector3(b.max[0]-this.origin[0],b.max[1]-this.origin[1],b.max[2]*this.exaggeration)),0x66ddff);this.bounds.set(tile.key,box);this.scene.add(box);
      }
    }
    // A faixa do que chegou alimenta o piso (ver atualizarPiso).
    let faixaMudou=false;
    for(const {resource} of draw){const h=resource.alturas;if(!h)continue;
      if(h.minimoM<this.minVisto){this.minVisto=h.minimoM;faixaMudou=true;}
      if(h.maximoM>this.maxVisto){this.maxVisto=h.maximoM;faixaMudou=true;}}
    if(faixaMudou&&this.atualizarPiso()){for(const m of this.meshes.values())this.uniformesDoEstilo(m.material);this.construirRegua();}
    if(this.autoTarget&&draw.length){const z=draw.reduce((n,d)=>n+d.resource.terrain.boundingSphere!.center.z,0)/draw.length*this.exaggeration;
      this.camera.position.z+=z;this.controls.target.z=z;this.controls.update();this.autoTarget=false;}
    this.gpuTimer?.begin();
    const desenhoInicio=terrainMetrics.start();
    this.renderer.render(this.scene,this.camera);
    terrainMetrics.end('renderSubmitMs',desenhoInicio);
    this.gpuTimer?.end();
    if(terrainMetrics.enabled){
      terrainMetrics.sample('drawCalls',this.renderer.info.render.calls);
      terrainMetrics.sample('drawTriangles',this.renderer.info.render.triangles);
    }
    if(draw.length){this.firstDrawMs??=performance.now()-this.started;
      if(this.manager.selection?.complete&&!this.manager.selection.absent&&draw.every(d=>d.resource.triangulosTerreno===(this.backend.samples-1)**2*2))this.firstCoverageMs??=performance.now()-this.started;}
    // Terreno completo = (n−1)² quadrados × 2 triângulos, SEM contar saia e
    // parede. Comparar o índice inteiro com (n−1)²·6 deixou esta métrica morta
    // da E5.1 até a E8.2 -- ver GPUAsset.triangulosTerreno.
    const gasto=performance.now()-start;this.cpuFrames.add(gasto);contarQuadro('bloco-tiles',gasto);
    if(terrainMetrics.enabled)terrainMetrics.sample('frameCpuMs',gasto);
    this.onFrame?.();this.raf=requestAnimationFrame(this.loop);
  };
  snapshot(){const manager=this.manager.snapshot();return {source:this.config.source??'terrarium',firstDrawMs:this.firstDrawMs,firstCoverageMs:this.firstCoverageMs,
    manager,gpu:this.gpu.snapshot(),cpu:cpuResources.snapshot(),pipeline:terrainPipeline().snapshot(),frameCpuMs:this.cpuFrames.summary(),
    selectionMs:this.selectionTimes.summary(),frameIntervalMs:this.intervals.summary(),drawCalls:this.renderer.info.render.calls,
    triangles:this.renderer.info.render.triangles,viewport:[this.renderer.domElement.width,this.renderer.domElement.height],
    draw:[...this.meshes].map(([key,mesh])=>({key,vertices:mesh.geometry.getAttribute('position').count,triangles:(mesh.geometry.index?.count??0)/3})),
    exaggeration:this.exaggeration,exageroAplicado:this.exageroAplicado,paletasAplicadas:this.paletasAplicadas,
    amostra:this.amostra,mar:this.mar?{celulas:this.mar.celulas,nx:this.mar.nx,ny:this.mar.ny}:null,
    piso:this.piso,selecaoFalhou:this.selecaoFalhou,procedencia:this.procedencia(),qualidade:this.qualidade,trocasDeNivel:this.trocasDeNivel,
    camada:this.camada,trocasDeCamada:this.trocasDeCamada,malhasCriadas:this.malhasCriadas,analise:{...this.analise},
    contextos:instantaneoDeContextos(),quadros:instantaneoDeQuadros(),limits:this.manager.options,settled:manager.pending===0&&this.manager.selection?.requests.size===0};}
  dispose(){if(this.disposed)return;this.disposed=true;this.abortRaizes?.abort();this.sismos.limpar();this.container.removeEventListener('pointerdown',this.apertou);this.container.removeEventListener('pointerup',this.soltou);this.pararAnalise();this.removerCampo();this.matCampo.dispose();this.gpuTimer?.dispose();this.pararDeObservar?.();this.baixaDaSuperficie?.();cancelAnimationFrame(this.raf);this.manager.dispose();this.clearMeshes();this.controls.dispose();
    this.renderer.domElement.removeEventListener('webglcontextrestored',this.restored);
    if(this.soltarTextura)this.soltarTextura();else this.texRampa.dispose();devolverRenderizador(this);}
}
