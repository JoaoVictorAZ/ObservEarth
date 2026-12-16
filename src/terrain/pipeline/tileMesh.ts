import type { Bounds, TerrainPayload, TileCoord, Vec3 } from '../core/contracts.ts';
import { tileEmMercator } from '../core/spatial.ts';
import type { PreparedMesh } from './tasks.ts';

export interface TileMeshInput { payload:TerrainPayload; coord:TileCoord; region:Bounds; origin:Vec3; samples:number }

/**
 * PISO E FATOR DA SAIA DE LOD. (E5.1)
 *
 * A saia é uma cortina vertical pendurada na borda do tile, para tapar a fresta
 * que aparece quando o vizinho está em outro nível.
 *
 * O FATOR É 1 PORQUE A AMPLITUDE DO TILE JÁ É UM LIMITE SUPERIOR, e não porque
 * 1 ficou bonito. Os dois lados da borda são interpolações lineares do mesmo
 * terreno, uma com o dobro do espaçamento da outra; a diferença entre elas não
 * pode passar do relevo local, e o relevo do tile inteiro é maior que o relevo
 * local. Um fator ajustado por tentativa seria um número sem argumento — este
 * tem um, e a medição serve para confirmá-lo, não para produzi-lo.
 *
 * MEDIDO em 1.200 pares de referência pai/filho sobre um campo de sete oitavas
 * (2.000 km a 600 m de comprimento de onda), em quatro densidades de amostra:
 * a pior fresta foi 0,34 da amplitude do tile mais alto — margem de ~3x. Em
 * `samples=33`, que é o valor de produção, a pior foi 0,14. Ver
 * `test/terrain-bordas.mjs`.
 *
 * O piso existe para terreno plano, onde a amplitude é quase zero mas a fresta
 * ainda pode existir por quantização e por meio pixel de deslocamento entre
 * tiles vizinhos do MESMO nível — ver a nota sobre halo abaixo.
 */
export const SAIA_PISO_M = 20;
export const SAIA_FATOR = 1;

/**
 * O TILE SAI EM METROS REAIS, sem exagero vertical. (E5.2)
 *
 * O exagero era multiplicado em `z` aqui dentro e entrava na chave de cache do
 * backend. A consequência é a que se vê arrastando o controle: cada valor novo
 * produzia uma chave nova, todo tile residente virava lixo e o recorte inteiro
 * era baixado e remalhado de novo — para mostrar exatamente o mesmo relevo com
 * outra altura.
 *
 * Agora `z` é altitude em metros e o exagero é `uExagero` no vértice. O mesmo
 * buffer serve a qualquer exagero, que é o critério de aceite da E5.2: zero
 * downloads e zero reconstruções ao alterar apenas o exagero.
 *
 * As NORMAIS também saem sem exagero, e por isso o shader NÃO pode usá-las
 * direto: sob a escala diag(1,1,k) a normal se transforma pela inversa
 * transposta, diag(1,1,1/k). Aplicar a escala na posição e esquecer a normal
 * deixaria a iluminação achatada enquanto o relevo cresce — um erro que não
 * dispara teste nenhum, só parece "sem contraste".
 *
 * ---------------------------------------------------------------------------
 * A SAIA DE LOD NÃO É A PAREDE DO BLOCO. (E5.1)
 * ---------------------------------------------------------------------------
 * São dois objetos com o mesmo formato e propósitos opostos, e o guia pede
 * explicitamente que não se confundam:
 *
 *   `saiaDoBloco`  é CARTOGRAFIA. É a parede externa do diagrama de bloco, com
 *                  gradiente de rocha e estratos, feita para ser vista e lida.
 *   a saia daqui   é REMENDO. Existe para não ser vista: tapa a fresta entre
 *                  níveis adjacentes e copia a cor e a normal do vértice de
 *                  cima justamente para desaparecer.
 *
 * Por isso os lados que coincidem com a borda do recorte não recebem saia: ali
 * não há vizinho e não há fresta. Recebem PAREDE (E5.5), que é o mesmo formato
 * com outra função, outra cor e outro destino vertical — ela desce até o piso
 * do recorte, não até o alcance da fresta.
 *
 * O piso é o mesmo para o recorte inteiro e vem da estatística (E5.6), que
 * chega DEPOIS dos primeiros tiles. Por isso ele não entra na geometria: o
 * vértice de baixo da parede é marcado no atributo `saia` e o shader o coloca
 * em `uPiso`. Assar o piso aqui repetiria, com outra roupa, o erro que a E5.2
 * consertou — um número de recorte dentro da chave de cache do tile.
 *
 * ---------------------------------------------------------------------------
 * O QUE A SAIA NÃO RESOLVE: o halo.
 * ---------------------------------------------------------------------------
 * Dois tiles do MESMO nível também discordam na borda comum. Cada um amostra o
 * próprio PNG, e os pixels de borda dos dois são amostras de chão diferentes,
 * meio pixel para cada lado — a diferença é a declividade real naquele meio
 * pixel. Resolver isso exige um halo: ler a coluna de borda do vizinho. Não é
 * feito aqui, é coberto pela saia, e está medido em `test/terrain-bordas.mjs`.
 */
export function buildTileMesh({payload:p,coord,region,origin,samples:n}:TileMeshInput):PreparedMesh {
  // O TETO É O PRÓPRIO TILE: mais vértices por lado que pixels + 1 é só
  // interpolação. Era 65 fixo -- o lado do tile SINTÉTICO -- e barrava em
  // silêncio os 129 do Terrarium (256 px): o gerente desistia depois de três
  // falhas e o recorte ficava em "montando o terreno" para sempre (passo 2).
  if(!Number.isInteger(n)||n<3||n>p.width+1)throw new Error(`Parâmetros da malha inválidos: ${n} vértices por lado num tile de ${p.width} px`);
  const {span,west,north,left,right,bottom,top,vazio}=tileEmMercator(coord,region);
  if(vazio)throw new Error('Tile fora do recorte');

  // Quatro lados de `n` vértices cada, e não um anel de 4n−4: os cantos
  // duplicados custam quatro vértices e poupam a contabilidade de "a que lado
  // pertence este segmento", que é o que decide se a cortina sai ou não.
  // Quatro lados com DUAS tiras de `n` vértices cada: uma de baixo, sempre, e
  // uma de cima usada só quando o lado é parede.
  //
  // A tira de cima parece desperdício — o terreno já tem aqueles vértices — e
  // é o que torna a decisão "isto é parede" verificável no fragmento. Sem ela,
  // o quadrilátero da parede teria topo marcado como terreno e base como
  // parede, e a marca interpolaria de 0 a 2 pelo caminho: a faixa de cima da
  // parede sairia pintada de hipsometria. Com as duas tiras, a marca é 2 no
  // topo e 3 na base, e o teste `> 1,5` vale no quadrilátero inteiro.
  const vTerreno=n*n,total=vTerreno+8*n;
  const posicao=new Float32Array(total*3),altitude=new Float32Array(total),valid=new Uint8Array(vTerreno);
  for(let row=0;row<n;row++)for(let col=0;col<n;col++){
    const i=row*n+col,x=left+(right-left)*col/(n-1),y=top-(top-bottom)*row/(n-1);
    const px=Math.max(0,Math.min(p.width-1,(x-west)/span*p.width-.5));
    const py=Math.max(0,Math.min(p.height-1,(north-y)/span*p.height-.5));
    const x0=Math.floor(px),y0=Math.floor(py),x1=Math.min(p.width-1,x0+1),y1=Math.min(p.height-1,y0+1),dx=px-x0,dy=py-y0;
    const ids=[y0*p.width+x0,y0*p.width+x1,y1*p.width+x0,y1*p.width+x1],weights=[(1-dx)*(1-dy),dx*(1-dy),(1-dx)*dy,dx*dy];
    let h=0,ok=true;for(let j=0;j<4;j++)if(weights[j]>1e-12){if(!p.valid[ids[j]]||!Number.isFinite(p.heights[ids[j]]))ok=false;else h+=p.heights[ids[j]]*weights[j];}
    valid[i]=ok?1:0;altitude[i]=ok?h:0;
    posicao[i*3]=x-origin[0];posicao[i*3+1]=y-origin[1];posicao[i*3+2]=ok?h-origin[2]:0;
  }

  // Índices do terreno primeiro: as normais têm que sair SÓ dele. Acumular as
  // faces da cortina junto puxaria a normal de toda a borda para a horizontal,
  // e a borda de cada tile ganharia um anel escuro — visível justamente onde a
  // saia existe para não se ver nada.
  const maxIndices=(n-1)**2*6+(n-1)*6*4;
  const indices=new Uint32Array(maxIndices);let count=0;
  for(let row=0;row<n-1;row++)for(let col=0;col<n-1;col++){
    const a=row*n+col,b=a+1,c=a+n,d=c+1;
    if(valid[a]&&valid[c]&&valid[b]){indices[count++]=a;indices[count++]=c;indices[count++]=b;}
    if(valid[b]&&valid[c]&&valid[d]){indices[count++]=b;indices[count++]=c;indices[count++]=d;}
  }
  const triangulosTerreno=count/3;
  const normals=new Float32Array(posicao.length);
  for(let j=0;j<count;j+=3){const a=indices[j]*3,b=indices[j+1]*3,c=indices[j+2]*3;
    const ux=posicao[b]-posicao[a],uy=posicao[b+1]-posicao[a+1],uz=posicao[b+2]-posicao[a+2];
    const vx=posicao[c]-posicao[a],vy=posicao[c+1]-posicao[a+1],vz=posicao[c+2]-posicao[a+2];
    for(const k of [a,b,c]){normals[k]+=uy*vz-uz*vy;normals[k+1]+=uz*vx-ux*vz;normals[k+2]+=ux*vy-uy*vx;}
  }
  for(let i=0;i<vTerreno*3;i+=3){const length=Math.hypot(normals[i],normals[i+1],normals[i+2]);if(length){normals[i]/=length;normals[i+1]/=length;normals[i+2]/=length;}else normals[i+2]=1;}

  // Amplitude do tile, sobre amostras VÁLIDAS. Começar em zero, como estava,
  // faz um tile inteiramente acima do nível do mar declarar amplitude igual à
  // sua altitude máxima — e um tile de planalto a 3.000 m ganharia uma saia de
  // 1.500 m sem ter 1.500 m de relevo.
  let minZ=Infinity,maxZ=-Infinity;
  for(let i=0;i<vTerreno;i++)if(valid[i]){minZ=Math.min(minZ,posicao[i*3+2]);maxZ=Math.max(maxZ,posicao[i*3+2]);}
  if(!Number.isFinite(minZ)){minZ=0;maxZ=0;}
  const profundidadeM=Math.max(SAIA_PISO_M,(maxZ-minZ)*SAIA_FATOR);

  // Os lados, em índices do terreno. A ordem de cada um é irrelevante para a
  // cortina; o que importa é que cada lado seja contíguo.
  const norte=[...Array(n)].map((_,c)=>c);                    // row 0
  const sul=[...Array(n)].map((_,c)=>(n-1)*n+c);              // row n-1
  const oeste=[...Array(n)].map((_,r)=>r*n);                  // col 0
  const leste=[...Array(n)].map((_,r)=>r*n+(n-1));            // col n-1

  // Tolerância de um milímetro projetado: `left`/`right` saem de `Math.max` e
  // `Math.min` contra a própria borda do recorte, então a igualdade é exata na
  // prática — mas comparar float com `===` aqui seria confiar em sorte.
  const EPS=1e-3;
  const lados:{indices:number[];borda:boolean;parede:boolean}[]=[
    {indices:norte,borda:Math.abs(top-region.max[1])<EPS,parede:false},
    {indices:sul,borda:Math.abs(bottom-region.min[1])<EPS,parede:false},
    {indices:oeste,borda:Math.abs(left-region.min[0])<EPS,parede:false},
    {indices:leste,borda:Math.abs(right-region.max[0])<EPS,parede:false},
  ];

  // A FRESTA DA PAREDE, e por que a saia não a tapava.
  //
  // A saia desce a amplitude do tile; a parede do recorte desce até o piso.
  // Onde dois tiles VIZINHOS se encontram EM CIMA da borda do recorte, as duas
  // paredes têm topos diferentes (níveis diferentes amostram o mesmo ponto de
  // formas diferentes) e o vão entre elas ia do terreno até o piso -- muito
  // além do alcance da saia. Na tela: uma fenda vertical atravessando a parede
  // inteira, vista em 23/09/2026 em `lupa-fenda.png`.
  //
  // Correção: num tile que toca a borda, as cortinas INTERNAS também descem
  // até o piso. Elas ficam dentro do bloco, escondidas pelas paredes de fora,
  // e só aparecem exatamente onde havia fresta.
  //
  // Só OESTE e SUL emitem, e isso não é arbitrário: cada junção entre dois
  // tiles é o lado oeste (ou sul) de um deles, então a cortina existe UMA vez
  // por junção. Emitir dos dois lados poria duas superfícies no mesmo plano,
  // disputando profundidade -- e o pisca-pisca disso é pior que a fresta.
  const tocaBorda=lados.some(l=>l.borda);
  for(const lado of lados)lado.parede=lado.borda;
  if(tocaBorda){
    if(!lados[2].borda)lados[2].parede=true;   // oeste interno
    if(!lados[1].borda)lados[1].parede=true;   // sul interno
  }

  // O ATRIBUTO QUE SEPARA TERRENO, SAIA E PAREDE.
  //
  // 0 = terreno · 1 = base de saia de LOD · 2 = topo de parede · 3 = base de
  // parede. Quatro papéis no mesmo buffer, porque são o mesmo desenho: uma
  // cortina por borda não justifica uma segunda chamada de desenho por tile.
  const saia=new Float32Array(total);

  let proximo=vTerreno,verticesSaia=0,verticesParede=0,triangulosParede=0;
  for(const lado of lados){
    // As duas tiras existem mesmo no lado que não emite nada: manter o buffer
    // com tamanho previsível é o que permite ao pool da GPU reaproveitar VBOs
    // entre tiles de borda e de interior do mesmo `samples`.
    const baixo0=proximo;proximo+=n;
    const cima0=proximo;proximo+=n;
    for(let k=0;k<n;k++){
      const cima=lado.indices[k],b=baixo0+k,c=cima0+k;
      // A base: mesmo x e y, z mais fundo. Quando é saia, desce a profundidade
      // medida; quando é parede, o shader a leva até `uPiso`, e o z daqui não
      // é usado.
      posicao[b*3]=posicao[cima*3];posicao[b*3+1]=posicao[cima*3+1];
      posicao[b*3+2]=posicao[cima*3+2]-profundidadeM;
      // Cor e sombreado copiados do vértice de cima: a cortina é a continuação
      // visual da superfície, não uma faixa nova. Dar altitude própria ao
      // vértice de baixo pintaria um degrau de hipsometria na borda de cada
      // tile — o contrário do que a saia existe para fazer.
      altitude[b]=altitude[cima];
      normals[b*3]=normals[cima*3];normals[b*3+1]=normals[cima*3+1];normals[b*3+2]=normals[cima*3+2];
      // A cópia do topo, para a parede.
      posicao[c*3]=posicao[cima*3];posicao[c*3+1]=posicao[cima*3+1];posicao[c*3+2]=posicao[cima*3+2];
      altitude[c]=altitude[cima];
      normals[c*3]=normals[cima*3];normals[c*3+1]=normals[cima*3+1];normals[c*3+2]=normals[cima*3+2];
      saia[b]=lado.parede?3:1;
      saia[c]=2;
    }
    if(lado.parede)verticesParede+=2*n;else verticesSaia+=n;
    const antes=count;
    for(let k=0;k<n-1;k++){
      const a=lado.indices[k],b=lado.indices[k+1];
      // Buraco no DEM não ganha cortina NEM parede: uma parede pendurada sobre
      // ausência afirma que ali existe rocha medida.
      if(!valid[a]||!valid[b])continue;
      // Topo do quadrilátero: o próprio terreno quando é saia, a cópia marcada
      // quando é parede.
      const t0=lado.parede?cima0+k:a,t1=lado.parede?cima0+k+1:b;
      const d0=baixo0+k,d1=baixo0+k+1;
      indices[count++]=t0;indices[count++]=d0;indices[count++]=t1;
      indices[count++]=t1;indices[count++]=d0;indices[count++]=d1;
    }
    if(lado.parede)triangulosParede+=(count-antes)/3;
  }

  const indice=indices.slice(0,count);
  // A ESFERA CONTÉM A SAIA, MAS O CENTRO É O DO TERRENO.
  //
  // São duas exigências diferentes e a primeira versão atendeu só uma. Centrar
  // a esfera no conjunto com a saia baixa o centro em metade da profundidade —
  // e `TiledScene` usa justamente `boundingSphere.center.z` para apontar a
  // câmera ao chegar o primeiro tile. O alvo afundaria meia amplitude, vezes o
  // exagero: com 2.000 m de relevo e exagero 8, oito quilômetros abaixo do
  // terreno. O bound continua honesto porque o raio cresce em vez do centro.
  const center:[number,number,number]=[(left+right)/2-origin[0],(bottom+top)/2-origin[1],(minZ+maxZ)/2];
  const sphere={center,radius:Math.hypot((right-left)/2,(top-bottom)/2,(maxZ-minZ)/2+profundidadeM)};
  return {terrain:{posicao,altitude,indice,saia,vertices:total,triangulos:count/3},normals,terrainSphere:sphere,
    skirt:{profundidadeM,vertices:verticesSaia,triangulos:count/3-triangulosTerreno-triangulosParede},
    wall:{vertices:verticesParede,triangulos:triangulosParede},
    // A faixa de altitude do TILE, em metros, sobre amostras válidas. A cena
    // usa para que o piso do recorte nunca fique acima de terreno já desenhado
    // -- com a estatística atrasada ou parcial, a parede subia (ver
    // `pisoEfetivo` em adapters/tiledScene.ts).
    alturas:{minimoM:minZ,maximoM:maxZ},
    walls:{posicao:new Float32Array(),altitude:new Float32Array(),pisoM:0,pisoY:0,triangulos:0},wallsSphere:{center:[0,0,0],radius:0},water:null,waterSphere:null};
}
