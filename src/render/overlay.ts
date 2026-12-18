import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import type { World } from '../sim/world';
import { PLANET_RADIUS } from '../world/constants';
import { tileSurfaceHeight } from './planet';

/** 游標所在地塊的外框 */
export class TileHighlight {
  readonly mesh: Mesh;
  private mat = new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85, depthWrite: false, side: DoubleSide });
  private tile = -1;
  private stateKey = '';

  constructor(public world: World) {
    this.mesh = new Mesh(new BufferGeometry(), this.mat);
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
  }

  set(tile: number | null, color = '#ffffff', extraLift = 0, opacity = 0.85): void {
    if (tile === null) {
      this.mesh.visible = false;
      this.tile = -1;
      return;
    }
    this.mat.color.set(color);
    this.mat.opacity = opacity;
    const key = `${tile}:${extraLift}`;
    if (key !== this.stateKey) {
      this.stateKey = key;
      this.tile = tile;
      const t = this.world.sphere.tiles[tile];
      const terr = this.world.terrain[tile];
      const h = Math.max(0, tileSurfaceHeight(terr)) + 0.02 + extraLift;
      const r = PLANET_RADIUS + h;
      const outer = t.corners.map((c) => t.center.clone().lerp(c, 0.97).normalize().multiplyScalar(r));
      const inner = t.corners.map((c) => t.center.clone().lerp(c, 0.84).normalize().multiplyScalar(r));
      const pos: number[] = [];
      const n = outer.length;
      const push = (v: Vector3) => pos.push(v.x, v.y, v.z);
      for (let k = 0; k < n; k++) {
        const k2 = (k + 1) % n;
        push(outer[k]);
        push(outer[k2]);
        push(inner[k2]);
        push(outer[k]);
        push(inner[k2]);
        push(inner[k]);
      }
      this.mesh.geometry.dispose();
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      this.mesh.geometry = g;
    }
    this.mesh.visible = true;
  }

  get current(): number {
    return this.tile;
  }
}

export const HIGHLIGHT = {
  ok: new Color('#fff3c8').getStyle(),
  bad: new Color('#ff6a55').getStyle(),
  neutral: new Color('#ffffff').getStyle(),
  info: new Color('#9fe3ff').getStyle(),
};
