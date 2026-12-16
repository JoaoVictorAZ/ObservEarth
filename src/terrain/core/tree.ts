import type { TerrainTile, TileSource } from './contracts.ts';
import { integer, parentCoord, tileIdentity, tileKey } from './spatial.ts';

interface Entry { tile: TerrainTile; touched: number; parent: string | null }
/** Índice residente apenas de metadados. Não armazena DEM nem recursos gráficos. */
export class TerrainTree {
  private readonly source: TileSource;
  private readonly limit: number;
  private readonly entries = new Map<string, Entry>();
  private readonly rootKeys = new Set<string>();
  private protectedKeys = new Set<string>();
  private clock = 0;
  constructor(source: TileSource, maxNodes: number) {
    this.source = source; this.limit = integer(maxNodes, 1, 1000000, 'limite de nós');
    const roots = source.roots();
    if (!roots.length || roots.length > Math.min(16, maxNodes)) throw new RangeError('Raízes excedem o orçamento');
    for (const coord of roots) {
      const tile = source.describe(coord);
      this.entries.set(tile.key, { tile, parent: null, touched: ++this.clock }); this.rootKeys.add(tile.key);
    }
  }
  get size(): number { return this.entries.size; }
  get roots(): readonly TerrainTile[] { return [...this.rootKeys].map(k => this.entries.get(k)!.tile); }
  get(key: string): TerrainTile | undefined {
    const entry = this.entries.get(key);
    if (entry) entry.touched = ++this.clock;
    return entry?.tile;
  }
  /** Protege recursos usados/em trânsito e toda a ancestralidade; chamador atualiza a cada seleção. */
  protect(keys: readonly string[]): void {
    const next = new Set<string>();
    for (const key of keys) {
      if (!this.entries.has(key)) throw new Error('Só é possível proteger nó residente');
      let current: string | null = key;
      while (current) { next.add(current); current = this.entries.get(current)!.parent; }
    }
    this.protectedKeys = next;
  }
  private ancestors(key: string): Set<string> {
    const result = new Set<string>(); let current: string | null = key;
    while (current) { result.add(current); current = this.entries.get(current)?.parent ?? null; }
    return result;
  }
  private evictOne(protectedKeys: Set<string>): boolean {
    const parents = new Set([...this.entries.values()].map(e => e.parent));
    const candidate = [...this.entries.entries()]
      .filter(([key]) => !this.rootKeys.has(key) && !protectedKeys.has(key) && !parents.has(key))
      .sort((a, b) => a[1].touched - b[1].touched)[0];
    if (!candidate) return false;
    this.entries.delete(candidate[0]); return true;
  }
  /** Admissão dos filhos é atômica; orçamento cheio devolve estado explícito. */
  expand(key: string): { kind: 'children'; tiles: readonly TerrainTile[] } | { kind: 'budget' } {
    const parent = this.entries.get(key);
    if (!parent) throw new Error('Pai não residente');
    parent.touched = ++this.clock;
    if (parent.tile.terminal || parent.tile.availability === 'absent') return { kind: 'children', tiles: [] };
    const coords = this.source.children(parent.tile.id);
    if (coords.length > 4) throw new Error('Fonte excedeu quatro filhos');
    const children = coords.map(c => this.source.describe(c));
    if (new Set(children.map(c => c.key)).size !== children.length) throw new Error('Filhos duplicados');
    for (const child of children) {
      const p = parentCoord(child.id);
      if (!p || tileKey(tileIdentity(this.source.info.identity, p)) !== key) throw new Error('Filho de outro pai');
    }
    const needed = children.filter(t => !this.entries.has(t.key));
    const keep = new Set([...this.rootKeys, ...this.protectedKeys, ...this.ancestors(key), ...children.map(c => c.key)]);
    const residentKept = [...keep].filter(k => this.entries.has(k)).length;
    if (residentKept + needed.length > this.limit) return { kind: 'budget' };
    while (this.entries.size + needed.length > this.limit) {
      if (!this.evictOne(keep)) return { kind: 'budget' };
    }
    for (const tile of children) {
      this.entries.set(tile.key, { tile: this.entries.get(tile.key)?.tile ?? tile, parent: key, touched: ++this.clock });
    }
    return { kind: 'children', tiles: children.map(t => this.entries.get(t.key)!.tile) };
  }
  /** Remove folhas frias e depois ancestrais vazios, sem tocar raízes ou nós protegidos. */
  prune(targetNodes = this.rootKeys.size): number {
    integer(targetNodes, this.rootKeys.size, this.limit, 'alvo de poda');
    let removed = 0;
    while (this.entries.size > targetNodes && this.evictOne(this.protectedKeys)) removed++;
    return removed;
  }
}
