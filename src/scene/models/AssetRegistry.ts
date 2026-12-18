import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TrainKind } from '../../types';

/**
 * Modular Miniature 3D Asset Registry.
 * All procedural low-poly models are isolated here so any single asset
 * can later be swapped 1-for-1 with a Blender-authored .glb model.
 */

function colorizeGeometry(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo.clone();
  const count = nonIndexed.attributes.position.count;
  const color = new THREE.Color(hex);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  nonIndexed.deleteAttribute('uv');
  return nonIndexed;
}

function safeMerge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge miniature asset geometry.');
  }
  merged.computeVertexNormals();
  return merged;
}

export interface MiniatureGeometryKit {
  pineTree: THREE.BufferGeometry;
  ecoTree: THREE.BufferGeometry;
  palmTree: THREE.BufferGeometry;
  farm: THREE.BufferGeometry;
  village: THREE.BufferGeometry;
  town: THREE.BufferGeometry;
  city: THREE.BufferGeometry;
  factory: THREE.BufferGeometry;
  nightGlowDot: THREE.BufferGeometry;
}

export function createMiniatureGeometryKit(): MiniatureGeometryKit {
  // 1. Alpine Pine Tree (trunk + 2 crisp layered cones)
  const pineTrunk = new THREE.CylinderGeometry(0.018, 0.026, 0.1, 6);
  pineTrunk.translate(0, 0.05, 0);
  const pineLower = new THREE.ConeGeometry(0.095, 0.17, 6);
  pineLower.translate(0, 0.16, 0);
  const pineUpper = new THREE.ConeGeometry(0.068, 0.14, 6);
  pineUpper.translate(0, 0.26, 0);
  const pineTree = safeMerge([
    colorizeGeometry(pineTrunk, 0x6b4b32),
    colorizeGeometry(pineLower, 0x2d6b3f),
    colorizeGeometry(pineUpper, 0x3f8850),
  ]);

  // 2. Restorative Eco-Forest Broadleaf Grove (lush vibrant rounded canopy)
  const ecoTrunk = new THREE.CylinderGeometry(0.02, 0.03, 0.11, 6);
  ecoTrunk.translate(0, 0.055, 0);
  const ecoCrown1 = new THREE.DodecahedronGeometry(0.105, 0);
  ecoCrown1.translate(0, 0.18, 0);
  const ecoCrown2 = new THREE.DodecahedronGeometry(0.072, 0);
  ecoCrown2.translate(0.06, 0.14, 0.04);
  const ecoTree = safeMerge([
    colorizeGeometry(ecoTrunk, 0x735238),
    colorizeGeometry(ecoCrown1, 0x45b868),
    colorizeGeometry(ecoCrown2, 0x75d684),
  ]);

  // 3. Desert Oasis Palm Tree
  const palmTrunk = new THREE.CylinderGeometry(0.014, 0.024, 0.18, 5);
  palmTrunk.rotateZ(0.14);
  palmTrunk.translate(0.015, 0.09, 0);
  const frond1 = new THREE.ConeGeometry(0.085, 0.05, 5);
  frond1.scale(1.2, 0.65, 1.2);
  frond1.translate(0.025, 0.185, 0);
  const palmTree = safeMerge([
    colorizeGeometry(palmTrunk, 0x997349),
    colorizeGeometry(frond1, 0x5ea649),
  ]);

  // 4. Patchwork Miniature Farm (golden field patch + tiny red barn)
  const field1 = new THREE.BoxGeometry(0.24, 0.018, 0.15);
  field1.translate(0.02, 0.01, 0.03);
  const field2 = new THREE.BoxGeometry(0.16, 0.016, 0.14);
  field2.translate(-0.07, 0.009, -0.08);
  const barnBody = new THREE.BoxGeometry(0.085, 0.065, 0.07);
  barnBody.translate(-0.05, 0.045, 0.04);
  const barnRoof = new THREE.ConeGeometry(0.068, 0.048, 4);
  barnRoof.rotateY(Math.PI / 4);
  barnRoof.translate(-0.05, 0.1, 0.04);
  const farm = safeMerge([
    colorizeGeometry(field1, 0xd9b95b),
    colorizeGeometry(field2, 0x89b853),
    colorizeGeometry(barnBody, 0xc95a49),
    colorizeGeometry(barnRoof, 0x6b3a2e),
  ]);

  // 5. Cozy Railway Village (pair of pitched-roof cottages)
  const houseA = new THREE.BoxGeometry(0.095, 0.08, 0.085);
  houseA.translate(-0.055, 0.04, 0.02);
  const roofA = new THREE.ConeGeometry(0.08, 0.06, 4);
  roofA.rotateY(Math.PI / 4);
  roofA.translate(-0.055, 0.108, 0.02);

  const houseB = new THREE.BoxGeometry(0.075, 0.065, 0.075);
  houseB.translate(0.065, 0.032, -0.045);
  const roofB = new THREE.ConeGeometry(0.064, 0.05, 4);
  roofB.rotateY(Math.PI / 4);
  roofB.translate(0.065, 0.088, -0.045);

  const village = safeMerge([
    colorizeGeometry(houseA, 0xf3e8d2),
    colorizeGeometry(roofA, 0xc95d46),
    colorizeGeometry(houseB, 0xead8be),
    colorizeGeometry(roofB, 0xb86f43),
  ]);

  // 6. Illuminated Town (3 gabled townhouses + central clock tower)
  const tower = new THREE.BoxGeometry(0.07, 0.21, 0.07);
  tower.translate(0, 0.105, 0);
  const spire = new THREE.ConeGeometry(0.056, 0.085, 4);
  spire.rotateY(Math.PI / 4);
  spire.translate(0, 0.25, 0);

  const bldg1 = new THREE.BoxGeometry(0.09, 0.11, 0.08);
  bldg1.translate(-0.095, 0.055, 0.05);
  const bldg1Roof = new THREE.ConeGeometry(0.075, 0.055, 4);
  bldg1Roof.rotateY(Math.PI / 4);
  bldg1Roof.translate(-0.095, 0.135, 0.05);

  const bldg2 = new THREE.BoxGeometry(0.085, 0.095, 0.085);
  bldg2.translate(0.095, 0.048, -0.04);
  const bldg2Roof = new THREE.ConeGeometry(0.072, 0.052, 4);
  bldg2Roof.rotateY(Math.PI / 4);
  bldg2Roof.translate(0.095, 0.12, -0.04);

  const town = safeMerge([
    colorizeGeometry(tower, 0xf5ebda),
    colorizeGeometry(spire, 0x456b8c),
    colorizeGeometry(bldg1, 0xebd9be),
    colorizeGeometry(bldg1Roof, 0xc75c44),
    colorizeGeometry(bldg2, 0xf2dfc6),
    colorizeGeometry(bldg2Roof, 0xd47d4a),
  ]);

  // 7. Miniature Glowing City Cluster
  const c1 = new THREE.BoxGeometry(0.09, 0.28, 0.09);
  c1.translate(0, 0.14, 0);
  const c1Cap = new THREE.BoxGeometry(0.07, 0.035, 0.07);
  c1Cap.translate(0, 0.295, 0);
  const c2 = new THREE.BoxGeometry(0.08, 0.2, 0.08);
  c2.translate(0.1, 0.1, 0.04);
  const c3 = new THREE.BoxGeometry(0.085, 0.16, 0.075);
  c3.translate(-0.095, 0.08, -0.05);
  const c4 = new THREE.BoxGeometry(0.075, 0.12, 0.075);
  c4.translate(-0.03, 0.06, 0.1);
  const city = safeMerge([
    colorizeGeometry(c1, 0xe8e2d5),
    colorizeGeometry(c1Cap, 0x5b7c99),
    colorizeGeometry(c2, 0xd8d2c7),
    colorizeGeometry(c3, 0xede3cf),
    colorizeGeometry(c4, 0xd29c76),
  ]);

  // 8. Brick Industrial Factory with Smokestack
  const hall = new THREE.BoxGeometry(0.17, 0.09, 0.11);
  hall.translate(-0.02, 0.045, 0);
  const sawRoof = new THREE.BoxGeometry(0.175, 0.024, 0.115);
  sawRoof.translate(-0.02, 0.098, 0);
  const stack = new THREE.CylinderGeometry(0.018, 0.028, 0.24, 7);
  stack.translate(0.075, 0.12, -0.02);
  const factory = safeMerge([
    colorizeGeometry(hall, 0xa85542),
    colorizeGeometry(sawRoof, 0x5c646d),
    colorizeGeometry(stack, 0x454a52),
  ]);

  // 9. Warm Emissive Night Window/Lantern Cluster
  const g1 = new THREE.SphereGeometry(0.046, 6, 5);
  g1.translate(0, 0.085, 0);
  const g2 = new THREE.SphereGeometry(0.03, 6, 5);
  g2.translate(0.07, 0.055, 0.045);
  const g3 = new THREE.SphereGeometry(0.028, 6, 5);
  g3.translate(-0.065, 0.06, -0.04);
  const nightGlowDot = safeMerge([
    colorizeGeometry(g1, 0xffd36e),
    colorizeGeometry(g2, 0xffb347),
    colorizeGeometry(g3, 0xffe394),
  ]);

  return {
    pineTree,
    ecoTree,
    palmTree,
    farm,
    village,
    town,
    city,
    factory,
    nightGlowDot,
  };
}

export interface ArticulatedTrainVisual {
  group: THREE.Group;
  cars: THREE.Group[]; // [locomotive, coach1, coach2]
  smokeOriginLocal: THREE.Vector3;
}

/**
 * Builds an articulated 3-car stylized miniature train (locomotive + 2 passenger coaches).
 * Oriented with +Z as forward and +Y as up along planet surface normal.
 */
export function createTrainVisual(kind: TrainKind, trainId: string): ArticulatedTrainVisual {
  const root = new THREE.Group();
  root.userData.trainId = trainId;
  const cars: THREE.Group[] = [];

  const windowMat = new THREE.MeshBasicMaterial({ color: 0xffdf80 });
  const headlightMat = new THREE.MeshBasicMaterial({ color: 0xfff5c0 });
  const darkIronMat = new THREE.MeshStandardMaterial({ color: 0x2a2f36, roughness: 0.7 });

  const loco = new THREE.Group();
  loco.userData.trainId = trainId;

  let smokeOriginLocal = new THREE.Vector3(0, 0.16, 0.08);

  if (kind === 'steam') {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xc94d38, roughness: 0.55, metalness: 0.15 });
    const brassMat = new THREE.MeshStandardMaterial({ color: 0xe3b95c, roughness: 0.35, metalness: 0.55 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x363b42, roughness: 0.7 });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.036, 0.25), darkIronMat);
    chassis.position.set(0, 0.026, 0);
    loco.add(chassis);

    const boiler = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.16, 10), bodyMat);
    boiler.rotation.x = Math.PI / 2;
    boiler.position.set(0, 0.075, 0.035);
    loco.add(boiler);

    const cab = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.09, 0.09), bodyMat);
    cab.position.set(0, 0.086, -0.075);
    loco.add(cab);

    const cabRoof = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.016, 0.11), roofMat);
    cabRoof.position.set(0, 0.136, -0.075);
    loco.add(cabRoof);

    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.014, 0.068, 8), darkIronMat);
    funnel.position.set(0, 0.128, 0.085);
    loco.add(funnel);

    const brassBand = new THREE.Mesh(new THREE.TorusGeometry(0.043, 0.006, 6, 12), brassMat);
    brassBand.position.set(0, 0.075, 0.055);
    loco.add(brassBand);

    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.017, 8, 8), headlightMat);
    lamp.position.set(0, 0.08, 0.122);
    loco.add(lamp);

    // Subtle warm headlight cone
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffe89e,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.34, 10, 1, true), beamMat);
    beam.rotation.x = -Math.PI / 2;
    beam.position.set(0, 0.065, 0.29);
    loco.add(beam);

    smokeOriginLocal = new THREE.Vector3(0, 0.165, 0.085);
  } else if (kind === 'electric') {
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf4efe3, roughness: 0.42 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0x35966b, roughness: 0.45 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x627380, roughness: 0.6 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(0.096, 0.092, 0.26), bodyMat);
    body.position.set(0, 0.066, 0);
    loco.add(body);

    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.101, 0.024, 0.264), stripeMat);
    stripe.position.set(0, 0.045, 0);
    loco.add(stripe);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.016, 0.24), roofMat);
    roof.position.set(0, 0.118, 0);
    loco.add(roof);

    const pantograph = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.028, 0.04), darkIronMat);
    pantograph.position.set(0, 0.136, -0.02);
    loco.add(pantograph);

    const win = new THREE.Mesh(new THREE.BoxGeometry(0.101, 0.028, 0.18), windowMat);
    win.position.set(0, 0.082, 0.01);
    loco.add(win);

    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.018, 0.012), headlightMat);
    lamp.position.set(0, 0.052, 0.132);
    loco.add(lamp);
  } else {
    // Eco Maglev: sleek pearlescent nose + luminous aqua levitation glow
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf5f9fc, roughness: 0.28, metalness: 0.15 });
    const glowMat = new THREE.MeshBasicMaterial({ color: 0x6ef0d6 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(0.096, 0.082, 0.24), bodyMat);
    body.position.set(0, 0.072, -0.01);
    loco.add(body);

    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.056, 0.12, 4), bodyMat);
    nose.rotation.x = Math.PI / 2;
    nose.rotation.z = Math.PI / 4;
    nose.scale.set(1.2, 1.0, 0.9);
    nose.position.set(0, 0.068, 0.155);
    loco.add(nose);

    const levStrip = new THREE.Mesh(new THREE.BoxGeometry(0.104, 0.016, 0.28), glowMat);
    levStrip.position.set(0, 0.028, 0.01);
    loco.add(levStrip);

    const win = new THREE.Mesh(new THREE.BoxGeometry(0.102, 0.026, 0.17), windowMat);
    win.position.set(0, 0.084, 0.0);
    loco.add(win);
  }

  // Mark all children with trainId for raycast clicking
  loco.traverse((obj) => {
    obj.userData.trainId = trainId;
    if ((obj as THREE.Mesh).isMesh) {
      obj.castShadow = true;
    }
  });
  cars.push(loco);
  root.add(loco);

  // Add 2 articulated passenger coaches
  const coachColor =
    kind === 'steam' ? 0xe8d4b0 : kind === 'electric' ? 0xf2eee4 : 0xedf6fa;
  const accentColor =
    kind === 'steam' ? 0x9c4632 : kind === 'electric' ? 0x35966b : 0x52d1c4;
  const coachBodyMat = new THREE.MeshStandardMaterial({ color: coachColor, roughness: 0.5 });
  const coachRoofMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.55 });

  for (let c = 0; c < 2; c++) {
    const coach = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.08, 0.2), coachBodyMat);
    box.position.set(0, 0.06, 0);
    coach.add(box);

    const roof = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.016, 0.21), coachRoofMat);
    roof.position.set(0, 0.105, 0);
    coach.add(roof);

    const windows = new THREE.Mesh(new THREE.BoxGeometry(0.093, 0.026, 0.15), windowMat);
    windows.position.set(0, 0.072, 0);
    coach.add(windows);

    if (kind === 'maglev') {
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(0.094, 0.012, 0.205),
        new THREE.MeshBasicMaterial({ color: 0x6ef0d6 })
      );
      strip.position.set(0, 0.024, 0);
      coach.add(strip);
    }

    coach.traverse((obj) => {
      obj.userData.trainId = trainId;
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
      }
    });
    cars.push(coach);
    root.add(coach);
  }

  return { group: root, cars, smokeOriginLocal };
}

export function createStationMesh(trainKind: TrainKind): THREE.Group {
  const g = new THREE.Group();

  const platform = new THREE.Mesh(
    new THREE.BoxGeometry(0.26, 0.032, 0.18),
    new THREE.MeshStandardMaterial({ color: 0xb9b2a4, roughness: 0.85 })
  );
  platform.position.set(0, 0.016, 0);
  platform.receiveShadow = true;
  g.add(platform);

  const hall = new THREE.Mesh(
    new THREE.BoxGeometry(0.16, 0.095, 0.11),
    new THREE.MeshStandardMaterial({ color: 0xf4ead8, roughness: 0.7 })
  );
  hall.position.set(-0.02, 0.075, -0.025);
  hall.castShadow = true;
  g.add(hall);

  const roofColor =
    trainKind === 'steam' ? 0xc45640 : trainKind === 'electric' ? 0x3b8c68 : 0x4b93bf;
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(0.13, 0.075, 4),
    new THREE.MeshStandardMaterial({ color: roofColor, roughness: 0.65 })
  );
  roof.rotation.y = Math.PI / 4;
  roof.position.set(-0.02, 0.155, -0.025);
  roof.castShadow = true;
  g.add(roof);

  // Warm glowing miniature station lantern
  const lampPost = new THREE.Mesh(
    new THREE.CylinderGeometry(0.008, 0.008, 0.11, 5),
    new THREE.MeshStandardMaterial({ color: 0x3b4048 })
  );
  lampPost.position.set(0.095, 0.075, 0.055);
  g.add(lampPost);

  const lantern = new THREE.Mesh(
    new THREE.SphereGeometry(0.024, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xffd978 })
  );
  lantern.position.set(0.095, 0.135, 0.055);
  g.add(lantern);

  return g;
}

export function createTunnelPortalMesh(): THREE.Group {
  const g = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8e8a81, roughness: 0.9 });
  const darkMat = new THREE.MeshBasicMaterial({ color: 0x0b0f18 });

  const leftPillar = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.18, 0.14), stoneMat);
  leftPillar.position.set(-0.082, 0.09, 0);
  g.add(leftPillar);

  const rightPillar = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.18, 0.14), stoneMat);
  rightPillar.position.set(0.082, 0.09, 0);
  g.add(rightPillar);

  const lintel = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.065, 0.155), stoneMat);
  lintel.position.set(0, 0.185, 0);
  g.add(lintel);

  const archDark = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.145, 0.145), darkMat);
  archDark.position.set(0, 0.075, 0.005);
  g.add(archDark);

  g.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  return g;
}
