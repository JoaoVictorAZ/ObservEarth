import type { Bounds, GeoExtent, TileCoord, TileSource } from '../core/contracts.ts';
import { canonicalCoord, project, splitExtent, WORLD_METERS } from '../core/spatial.ts';

/** Raízes regionais limitadas, identidade canônica dos dados e uma cópia contínua do mundo. */
export function regionalSource(source:TileSource, extent:GeoExtent):TileSource & {region:Bounds} {
  const west=extent.west,east=extent.east>west?extent.east:extent.east+360;
  splitExtent(extent);
  if(east-west>=180)throw new RangeError('A prévia por tiles aceita recortes menores que 180° de longitude; reduza o lado ou use o bloco worker.');
  const low=project(west,extent.south),high=project(east,extent.north);
  const region:Bounds={space:'EPSG:3857+height',min:[low[0],low[1],-32768],max:[high[0],high[1],32768]};
  const span=Math.max(high[0]-low[0],high[1]-low[1]);
  let z=Math.max(0,Math.min(source.info.maxLevel,Math.floor(Math.log2(WORLD_METERS/span))));
  const crossesWorld=Math.floor((west+180)/360)!==Math.floor((east+180-1e-10)/360);
  if(z===0&&crossesWorld){if(source.info.maxLevel<1)throw new RangeError('Fonte sem nível necessário ao recorte no antimeridiano');z=1;}
  const n=2**z,roots:TileCoord[]=[];
  const x0=Math.floor((low[0]/WORLD_METERS+.5)*n),x1=Math.ceil((high[0]/WORLD_METERS+.5)*n)-1;
  const y0=Math.max(0,Math.floor((.5-high[1]/WORLD_METERS)*n)),y1=Math.min(n-1,Math.ceil((.5-low[1]/WORLD_METERS)*n)-1);
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)roots.push(canonicalCoord({z,x,y}));
  const center=(low[0]+high[0])/2;
  return {info:source.info,region,roots:()=>roots,children:c=>source.children(c),estimate:c=>source.estimate(c),read:(c,s)=>source.read(c,s),
    describe(c){const tile=source.describe(c),b=tile.bounds;
      const copy=Math.round((center-(b.min[0]+b.max[0])/2)/WORLD_METERS),shift=copy*WORLD_METERS;
      const min:[number,number,number]=[Math.max(low[0],b.min[0]+shift),Math.max(low[1],b.min[1]),b.min[2]];
      const max:[number,number,number]=[Math.min(high[0],b.max[0]+shift),Math.min(high[1],b.max[1]),b.max[2]];
      const outside=min[0]>=max[0]||min[1]>=max[1];
      return {...tile,bounds:{space:'EPSG:3857+height',min,max},availability:outside?'absent':tile.availability};
    }};
}
