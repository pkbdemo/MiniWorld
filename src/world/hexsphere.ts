import { Vector3 } from 'three';

/**
 * 六角格星球（Goldberg 多面體）。
 *
 * 先把正二十面體每個面細分成 n×n 的小三角形並投影到單位球上，
 * 每個頂點就是一格「地塊」（12 個五邊形，其餘都是六邊形），
 * 每個小三角形的重心則是地塊的「角」。
 */
export interface HexTile {
  id: number;
  /** 單位球上的中心點 */
  center: Vector3;
  /** 依逆時針（從外側看）排列的角，單位球上 */
  corners: Vector3[];
  /** corners[i] 的全域角編號 */
  cornerIds: number[];
  /** neighbors[i] 是跨過邊 (corners[i], corners[i+1]) 的鄰格 */
  neighbors: number[];
}

export interface HexSphere {
  frequency: number;
  tiles: HexTile[];
  /** 全域角座標（單位球） */
  corners: Vector3[];
  /** 每個角相鄰的三個地塊 */
  cornerTiles: [number, number, number][];
}

const PHI = (1 + Math.sqrt(5)) / 2;

const ICO_VERTS: [number, number, number][] = [
  [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
  [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
  [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
];

const ICO_FACES: [number, number, number][] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

export function buildHexSphere(frequency: number): HexSphere {
  const n = Math.max(1, Math.floor(frequency));
  const verts: Vector3[] = ICO_VERTS.map(([x, y, z]) => new Vector3(x, y, z).normalize());

  // 每條二十面體的邊只建立一次內部點，確保相鄰面共用頂點。
  const edgeCache = new Map<string, number[]>();
  const edgePoint = (a: number, b: number, k: number): number => {
    if (k === 0) return a;
    if (k === n) return b;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}_${hi}`;
    let pts = edgeCache.get(key);
    if (!pts) {
      pts = [];
      for (let i = 1; i < n; i++) {
        const p = verts[lo].clone().lerp(verts[hi], i / n).normalize();
        pts.push(verts.push(p) - 1);
      }
      edgeCache.set(key, pts);
    }
    return a === lo ? pts[k - 1] : pts[n - k - 1];
  };

  const triangles: [number, number, number][] = [];
  for (const [A, B, C] of ICO_FACES) {
    const va = verts[A];
    const vb = verts[B];
    const vc = verts[C];
    const grid: number[][] = [];
    for (let i = 0; i <= n; i++) {
      grid[i] = [];
      for (let j = 0; j + i <= n; j++) {
        let idx: number;
        if (j === 0) idx = edgePoint(A, B, i);
        else if (i === 0) idx = edgePoint(A, C, j);
        else if (i + j === n) idx = edgePoint(B, C, j);
        else {
          const p = va
            .clone()
            .addScaledVector(vb.clone().sub(va), i / n)
            .addScaledVector(vc.clone().sub(va), j / n)
            .normalize();
          idx = verts.push(p) - 1;
        }
        grid[i][j] = idx;
      }
    }
    for (let i = 0; i < n; i++) {
      for (let j = 0; j + i < n; j++) {
        triangles.push([grid[i][j], grid[i + 1][j], grid[i][j + 1]]);
        if (i + j < n - 1) triangles.push([grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]);
      }
    }
  }

  // 確保三角形從外側看是逆時針
  for (const t of triangles) {
    const a = verts[t[0]];
    const ab = verts[t[1]].clone().sub(a);
    const ac = verts[t[2]].clone().sub(a);
    if (ab.cross(ac).dot(a) < 0) {
      const tmp = t[1];
      t[1] = t[2];
      t[2] = tmp;
    }
  }

  const corners = triangles.map(([a, b, c]) =>
    verts[a].clone().add(verts[b]).add(verts[c]).normalize()
  );

  const vertTris: number[][] = verts.map(() => []);
  triangles.forEach((t, ti) => t.forEach((v) => vertTris[v].push(ti)));

  const tiles: HexTile[] = verts.map((center, id) => {
    // 以切平面角度把周圍三角形排成逆時針
    const ref = Math.abs(center.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    const u = ref.clone().cross(center).normalize();
    const v = center.clone().cross(u).normalize();
    const tris = vertTris[id]
      .map((ti) => {
        const c = corners[ti];
        return { ti, ang: Math.atan2(c.dot(v), c.dot(u)) };
      })
      .sort((p, q) => p.ang - q.ang)
      .map((e) => e.ti);

    const neighbors: number[] = [];
    for (let k = 0; k < tris.length; k++) {
      const t1 = triangles[tris[k]];
      const t2 = triangles[tris[(k + 1) % tris.length]];
      const shared = t1.find((x) => x !== id && t2.includes(x));
      neighbors.push(shared ?? -1);
    }
    return {
      id,
      center,
      corners: tris.map((ti) => corners[ti]),
      cornerIds: tris,
      neighbors,
    };
  });

  return { frequency: n, tiles, corners, cornerTiles: triangles };
}

/** 地塊 tile 與鄰格 nb 共用邊的中點（單位球上）。 */
export function edgeMidpoint(tile: HexTile, nb: number, out = new Vector3()): Vector3 {
  const k = tile.neighbors.indexOf(nb);
  if (k < 0) throw new Error(`tile ${tile.id} 與 ${nb} 不相鄰`);
  const a = tile.corners[k];
  const b = tile.corners[(k + 1) % tile.corners.length];
  return out.copy(a).add(b).normalize();
}

/** 以中心點點積找出最接近某方向的地塊（球上暴力搜尋，數千格足夠快）。 */
export function nearestTile(sphere: HexSphere, dir: Vector3): number {
  let best = 0;
  let bestDot = -Infinity;
  const tiles = sphere.tiles;
  for (let i = 0; i < tiles.length; i++) {
    const c = tiles[i].center;
    const d = c.x * dir.x + c.y * dir.y + c.z * dir.z;
    if (d > bestDot) {
      bestDot = d;
      best = i;
    }
  }
  return best;
}
