import { MinHeap } from '../core/heap';
import { CENTER, type RailGeometry, type RailNetwork } from '../world/rail';

export interface TrackPlan {
  tiles: number[];
  /** 需要新建的連線 */
  newLinks: [number, number][];
  cost: number;
  bridges: number;
  tunnels: number;
}

const MAX_EXPANSIONS = 60000;

/**
 * 鋪軌自動尋路（A*）：狀態為 (地塊, 來自哪一格)，確保路線沒有急轉彎。
 * 既有軌道可免費沿用；blocked 地塊與太陡的坡無法通過。
 */
export function planTrack(
  geo: RailGeometry,
  net: RailNetwork,
  start: number,
  target: number,
  isBlocked: (tile: number) => boolean = () => false
): TrackPlan | null {
  if (start === target) return null;
  if (geo.kind(start) === 'blocked' || geo.kind(target) === 'blocked') return null;
  const tiles = geo.sphere.tiles;
  const goal = tiles[target].center;
  const spacing = geo.tileSpacing / 10; // 單位球上的格距
  const heuristic = (t: number) => (tiles[t].center.angleTo(goal) / spacing) * 0.95;

  // 起點若是一條線的端點，延續它的方向（避免與既有軌道形成急轉）
  const startConns = net.connections(start);
  const startPrev = startConns.length === 1 ? startConns[0] : CENTER;

  const key = (t: number, p: number) => t * 65536 + (p + 1);
  const gScore = new Map<number, number>();
  const came = new Map<number, number>();
  const heap = new MinHeap<[number, number]>();
  const k0 = key(start, startPrev);
  gScore.set(k0, 0);
  heap.push([start, startPrev], heuristic(start));
  let expansions = 0;
  let endKey = -1;

  while (heap.size > 0 && expansions++ < MAX_EXPANSIONS) {
    const [t, p] = heap.pop()!;
    const k = key(t, p);
    if (t === target) {
      endKey = k;
      break;
    }
    const g = gScore.get(k)!;
    for (const n of tiles[t].neighbors) {
      if (n === p) continue;
      if (!geo.canConnect(t, n)) continue;
      if (p !== CENTER && !geo.canTurn(t, p, n)) continue;
      if (n !== target && isBlocked(n)) continue;
      const existing = net.isConnected(t, n);
      const step = existing ? 0.35 : stepCost(geo, t, n);
      const nk = key(n, t);
      const ng = g + step;
      if (ng < (gScore.get(nk) ?? Infinity)) {
        gScore.set(nk, ng);
        came.set(nk, k);
        heap.push([n, t], ng + heuristic(n));
      }
    }
  }
  if (endKey < 0) return null;

  const path: number[] = [];
  let k: number | undefined = endKey;
  while (k !== undefined) {
    path.push(Math.floor(k / 65536));
    k = came.get(k);
  }
  path.reverse();

  const newLinks: [number, number][] = [];
  let cost = 0;
  let bridges = 0;
  let tunnels = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    if (net.isConnected(a, b)) continue;
    newLinks.push([a, b]);
    cost += geo.tileCost(a, b);
    const kind = geo.kind(b);
    if (kind === 'bridge' && !net.hasTrack(b)) bridges++;
    if (kind === 'tunnel' && !net.hasTrack(b)) tunnels++;
  }
  return { tiles: path, newLinks, cost, bridges, tunnels };
}

function stepCost(geo: RailGeometry, a: number, b: number): number {
  const kind = geo.kind(b);
  if (kind === 'bridge') return 3.2;
  if (kind === 'tunnel') return 4.2;
  return geo.terrain[a].level === geo.terrain[b].level ? 1 : 1.5;
}

/**
 * 列車路徑搜尋（BFS，以行經地塊數為成本）：從「已進入 tile、來自 prev」的狀態出發，
 * 沿既有軌道找到任一目標地塊。回傳從 tile 起算的地塊序列。
 */
export function routeOnTrack(
  geo: RailGeometry,
  net: RailNetwork,
  tile: number,
  prev: number,
  goals: Set<number>
): number[] | null {
  const key = (t: number, p: number) => t * 65536 + (p + 1);
  const came = new Map<number, number>();
  const startKey = key(tile, prev);
  came.set(startKey, -1);
  const queue: [number, number][] = [[tile, prev]];
  let head = 0;
  while (head < queue.length) {
    const [t, p] = queue[head++];
    if (goals.has(t)) {
      const path: number[] = [];
      let k = key(t, p);
      while (k !== -1) {
        path.push(Math.floor(k / 65536));
        k = came.get(k)!;
      }
      return path.reverse();
    }
    for (const n of net.connections(t)) {
      if (n === p) continue;
      if (p !== CENTER && !geo.canTurn(t, p, n)) continue;
      const nk = key(n, t);
      if (came.has(nk)) continue;
      came.set(nk, key(t, p));
      queue.push([n, t]);
    }
  }
  return null;
}
