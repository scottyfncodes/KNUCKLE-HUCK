/**
 * The venue: an Aspen-inspired Big Air knuckle-huck setup. Everything is
 * generated procedurally at boot (terrain, mountains, scaffold, fences,
 * crowd, chairlift) so there are no asset downloads.
 */
import * as THREE from 'three';
import { COURSE, LINE, foldLine, groundY, halfWidth, profileY, useCourse } from '../physics/course';
import { archTexture, bannerTexture, corduroyTexture, dyeTexture, fenceTexture, rng, signTexture, snowTexture, toonRamp } from './textures';

// ---------- noise ----------
function hash(x: number, y: number) { const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return h - Math.floor(h); }
function vnoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}
function fbm(x: number, y: number, o = 4) { let s = 0, a = 1, f = 1, n = 0; for (let i = 0; i < o; i++) { s += vnoise(x * f, y * f) * a; n += a; a *= 0.5; f *= 2.03; } return s / n; }
function smooth(a: number, b: number, x: number) { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

/** Hillside noise. On the endless line it is blended over the last 40 m of each stretch so the stretches tile. */
function hillNoise(x: number, z: number) {
  const at = (zz: number) => fbm(x * 0.025, zz * 0.025) * 5 + fbm(x * 0.09, zz * 0.09, 2);
  if (COURSE.kind === 'jam') return at(z);
  const f = foldLine(z), w = smooth(LINE.start + LINE.period - 40, LINE.start + LINE.period, f);
  return w > 0 ? at(f) * (1 - w) + at(f - LINE.period) * w : at(f);
}

/** Visual terrain height — identical to physics near the feature, natural further out. */
export function visualY(x: number, z: number) {
  let y = groundY(x, z);
  const ax = Math.abs(x);
  const hw = halfWidth(z);
  const far = smooth(hw + 16, hw + 46, ax);
  if (far > 0) {
    // The line is carved out of one continuous hillside: away from the jumps the mountain just descends.
    if (COURSE.kind === 'line' && z > 60) {
      const hill = profileY(LINE.start) + 9 - (z - LINE.start) / LINE.period * LINE.drop;
      y += (hill - y) * far * smooth(60, 120, z);
    }
    y += hillNoise(x, z) * far;
    y += Math.max(0, ax - (hw + 42)) * 0.3 * far;
  }
  // the mountain the venue is carved into rises behind the start
  if (z < 4) y = Math.max(y, profileY(z) - 9 + Math.max(0, -z - 2) * 0.55) + (ax > hw + 2 ? Math.max(0, -z - 6) * 0.25 : 0);
  return y;
}

export interface Venue {
  group: THREE.Group;
  update(dt: number, t: number, excitement: number): void;
  crowdJump(amount: number): void;
}

const ramp = toonRamp();
const UPV = new THREE.Vector3(0, 1, 0);

/** Parts every jump is built from. Each call adds to `group`, following whichever course is active. */
export function buildKit(group: THREE.Group) {
  // ---------- terrain ----------
  const snowTex = snowTexture(); snowTex.repeat.set(1, 1);
  const cordTex = corduroyTexture();
  const D = [0.25, 0.6, 1.0, 1.5, 2.2, 3.0, 4.2, 5.8, 8, 11, 15, 20, 27, 36, 48, 64, 86, 115, 155, 210, 280];
  const FEAT = 12;

  const buildStrip = (zs: number[], cols: (z: number) => number[], material: THREE.Material, colorFn: (x: number, z: number, ny: number) => [number, number, number], uvScale: [number, number]) => {
    const pos: number[] = [], col: number[] = [], uv: number[] = [], idx: number[] = [];
    let ncol = 0;
    zs.forEach((z, r) => {
      const xs = cols(z);
      ncol = xs.length;
      for (const x of xs) {
        const y = visualY(x, z);
        pos.push(x, y, z);
        const e = 0.3;
        const dx = (visualY(x + e, z) - visualY(x - e, z)) / (2 * e);
        const dz = (visualY(x, z + e) - visualY(x, z - e)) / (2 * e);
        const ny = 1 / Math.hypot(dx, 1, dz);
        const c = colorFn(x, z, ny);
        col.push(c[0], c[1], c[2]);
        uv.push(x * uvScale[0], z * uvScale[1]);
      }
      if (r > 0) {
        const a0 = (r - 1) * ncol, b0 = r * ncol;
        for (let i = 0; i < ncol - 1; i++) idx.push(a0 + i, b0 + i, a0 + i + 1, a0 + i + 1, b0 + i, b0 + i + 1);
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, material);
    m.receiveShadow = true;
    group.add(m);
    return m;
  };

  const outerMat = new THREE.MeshLambertMaterial({ map: snowTex, vertexColors: true });
  const featMat = new THREE.MeshLambertMaterial({ map: cordTex, vertexColors: true });
  const terrain = (zs: number[], reach = Infinity) => {
  buildStrip(zs, z => { const hw = halfWidth(z); const xs: number[] = []; for (let i = 0; i <= FEAT; i++) xs.push(-hw + (i / FEAT) * 2 * hw); return xs; },
    featMat, (_x, z, ny) => { const k = 1 - ny; const t = z > COURSE.deckStartZ - 4 && z < COURSE.landingStartZ ? 0.97 : 1; return [t - k * 0.5, t - k * 0.3, t]; }, [0.55, 0.35]);
  for (const side of [-1, 1]) {
    buildStrip(zs, z => { const hw = halfWidth(z); const xs = [hw, ...D.filter(d => d <= reach).map(d => hw + d)].map(x => x * side); return side < 0 ? xs.reverse() : xs; },
      outerMat, (x, z, ny) => {
        const k = Math.max(0, 1 - ny) * 1.6; const n = fbm(x * 0.05, z * 0.05, 2) * 0.04;
        return [0.93 - k * 0.38 + n, 0.96 - k * 0.22 + n, 1.0];
      }, [0.08, 0.08]);
  }
  };

  // ---------- dye lines (blue lines painted on the snow) ----------
  const dyeTex = dyeTexture();
  const dyeMat = new THREE.MeshBasicMaterial({ map: dyeTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, color: '#ffffff' });
  const hopMat = dyeMat.clone(); hopMat.map = dyeTexture('255,96,24');
  const crossLine = (z: number, width: number, w = 0.45, mat: THREE.Material = dyeMat) => {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    const n = 24;
    for (let i = 0; i <= n; i++) {
      const x = -width + (i / n) * 2 * width;
      for (const dz of [-w / 2, w / 2]) { pos.push(x, groundY(x, z + dz) + 0.03, z + dz); uv.push(i / n * 4, dz > 0 ? 1 : 0); }
    }
    for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    const m = new THREE.Mesh(g, mat); m.renderOrder = 1; group.add(m);
  };
  const sideLine = (x0: (z: number) => number, z0: number, z1: number, w = 0.35) => {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    const n = Math.ceil((z1 - z0) / 1);
    for (let i = 0; i <= n; i++) {
      const z = z0 + (i / n) * (z1 - z0); const x = x0(z);
      for (const dx of [-w / 2, w / 2]) { pos.push(x + dx, groundY(x + dx, z) + 0.03, z); uv.push(i * 0.25, dx > 0 ? 1 : 0); }
    }
    for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    const m = new THREE.Mesh(g, dyeMat); m.renderOrder = 1; group.add(m);
  };
  // ---------- trees ----------
  const treeGeo = (() => {
    const parts: THREE.BufferGeometry[] = [];
    const trunk = new THREE.CylinderGeometry(0.18, 0.25, 1.6, 5); trunk.translate(0, 0.8, 0); parts.push(trunk);
    for (let i = 0; i < 4; i++) { const c = new THREE.ConeGeometry(2.1 - i * 0.42, 2.8, 7); c.translate(0, 1.9 + i * 1.5, 0); parts.push(c); }
    return mergeGeos(parts);
  })();
  const snowCapGeo = (() => {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) { const c = new THREE.ConeGeometry(1.5 - i * 0.32, 1.2, 7); c.translate(0, 2.75 + i * 1.5, 0); parts.push(c); }
    return mergeGeos(parts);
  })();
  const treeMat = new THREE.MeshLambertMaterial({ color: '#21443b', flatShading: true });
  const capMat = new THREE.MeshLambertMaterial({ color: '#f3f7fb', flatShading: true });
  const plantTrees = (z0: number, z1: number, want: number, seed: number, skip: (x: number, z: number) => boolean, spread = 200) => {
    const R = rng(seed);
    const trees: THREE.Matrix4[] = [];
    for (let i = 0; i < want * 3 && trees.length < want; i++) {
      const z = z0 + R() * (z1 - z0);
      const side = R() < 0.5 ? -1 : 1;
      const x = side * (halfWidth(z) + 26 + Math.pow(R(), 1.4) * spread);
      if (skip(x, z) || fbm(x * 0.02, z * 0.02, 2) < -0.15) continue; // keep some clearings
      const s = 0.7 + R() * 0.9;
      trees.push(new THREE.Matrix4().compose(new THREE.Vector3(x, visualY(x, z) - 0.3, z), new THREE.Quaternion().setFromAxisAngle(UPV, R() * 6), new THREE.Vector3(s, s * (0.9 + R() * 0.4), s)));
    }
    const treeIM = new THREE.InstancedMesh(treeGeo, treeMat, trees.length);
    const capIM = new THREE.InstancedMesh(snowCapGeo, capMat, trees.length);
    trees.forEach((m, i) => { treeIM.setMatrixAt(i, m); capIM.setMatrixAt(i, m); });
    group.add(treeIM, capIM);
  };

  // ---------- materials for props ----------
  const steel = new THREE.MeshLambertMaterial({ color: '#7d8794' });
  const darkSteel = new THREE.MeshLambertMaterial({ color: '#3a4049' });
  const orangeMat = new THREE.MeshLambertMaterial({ color: '#ff5a1f' });

  // ---------- start tower ----------
  const startTower = () => {
  const startY = profileY(0);
  const tower = new THREE.Group();
  const H = 11;
  const legGeo = new THREE.CylinderGeometry(0.09, 0.09, 1, 6);
  const addBar = (a: THREE.Vector3, b: THREE.Vector3, mat: THREE.Material = steel, r = 1) => {
    const m = new THREE.Mesh(legGeo, mat);
    const d = new THREE.Vector3().subVectors(b, a); const len = d.length();
    m.position.addVectors(a, b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    m.scale.set(r, len, r);
    tower.add(m);
  };
  const tw = 4, tz0 = -9, tz1 = 3;
  for (const x of [-tw, tw]) for (const z of [tz0, tz1]) addBar(new THREE.Vector3(x, startY - H, z), new THREE.Vector3(x, startY + 4.2, z));
  for (let lvl = 0; lvl <= 5; lvl++) {
    const y = startY - H + lvl * (H / 5);
    for (const x of [-tw, tw]) { addBar(new THREE.Vector3(x, y, tz0), new THREE.Vector3(x, y, tz1)); if (lvl < 5) addBar(new THREE.Vector3(x, y, tz0), new THREE.Vector3(x, y + H / 5, tz1)); }
    addBar(new THREE.Vector3(-tw, y, tz0), new THREE.Vector3(tw, y, tz0));
  }
  // roof + DROP IN banner
  const roof = new THREE.Mesh(new THREE.BoxGeometry(tw * 2 + 1, 0.3, tz1 - tz0 + 1), darkSteel);
  roof.position.set(0, startY + 4.3, (tz0 + tz1) / 2); tower.add(roof);
  const startBanner = new THREE.Mesh(new THREE.PlaneGeometry(tw * 2, 1.5), new THREE.MeshBasicMaterial({ map: archTexture('DROP IN', 'KNUCKLE HUCK · ASPEN-STYLE BIG AIR'), side: THREE.FrontSide }));
  startBanner.position.set(0, startY + 3.3, tz1 + 0.05); tower.add(startBanner);
  // tower side wraps
  for (const x of [-tw - 0.05, tw + 0.05]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(tz1 - tz0, 2.2), new THREE.MeshBasicMaterial({ map: bannerTexture(x < 0 ? 1 : 2), side: THREE.DoubleSide }));
    w.position.set(x, startY - 2.5, (tz0 + tz1) / 2); w.rotation.y = Math.PI / 2; tower.add(w);
  }
  group.add(tower);
  };

  // ---------- fences + banners ----------
  const fenceTex = fenceTexture();
  const fenceMat = new THREE.MeshLambertMaterial({ map: fenceTex, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide });
  const fence = (pts: [number, number][], h = 1.2) => {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    let acc = 0;
    pts.forEach(([x, z], i) => {
      if (i > 0) acc += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]);
      const y = visualY(x, z);
      pos.push(x, y, z, x, y + h, z); uv.push(acc / 2, 0, acc / 2, 1);
      if (i > 0) { const a = (i - 1) * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    group.add(new THREE.Mesh(g, fenceMat));
  };
  const bannerGeo = new THREE.PlaneGeometry(3.2, 0.85);
  const banner = (x: number, z: number, s: number, k: number) => {
    const b = new THREE.Mesh(bannerGeo, new THREE.MeshLambertMaterial({ map: bannerTexture(k), side: THREE.DoubleSide }));
    const dz = (visualY(x, z + 1.6) - visualY(x, z - 1.6)) / 3.2;
    b.position.set(x, visualY(x, z) + 0.55, z);
    b.rotation.set(0, s > 0 ? -Math.PI / 2 : Math.PI / 2, 0);
    b.rotateZ(s > 0 ? -Math.atan(dz) : Math.atan(dz));
    group.add(b);
  };

  // ---------- knuckle flags ----------
  const flagCloth: THREE.Mesh[] = [];
  const flag = (x: number, z: number, color: string, h = 4.2) => {
    const y = visualY(x, z);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, h, 6), darkSteel);
    pole.position.set(x, y + h / 2, z); group.add(pole);
    const cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 2.2, 6, 1), new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide }));
    cloth.geometry.translate(0.45, 0, 0);
    cloth.position.set(x, y + h - 1.15, z);
    group.add(cloth); flagCloth.push(cloth);
  };
  /** Inflatable arch across the run. */
  const arch = (z: number, w: number, title: string, sub: string, color = '#0f1c30') => {
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.8, 7, 12), new THREE.MeshLambertMaterial({ color }));
      p.position.set(s * w, visualY(s * w, z) + 3.5, z); group.add(p);
    }
    const top = new THREE.Mesh(new THREE.BoxGeometry(w * 2 + 1.6, 2.4, 1.2), new THREE.MeshLambertMaterial({ color }));
    top.position.set(0, profileY(z) + 7.6, z); group.add(top);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w * 2, 2.2), new THREE.MeshBasicMaterial({ map: archTexture(title, sub), side: THREE.DoubleSide }));
    face.position.set(0, profileY(z) + 7.6, z - 0.62); face.rotation.y = Math.PI; group.add(face);
    const back = face.clone(); back.position.z = z + 0.62; back.rotation.y = 0; group.add(back);
  };
  /** Orange hop line, blue knuckle line and the distance stripes on the landing. */
  const jumpLines = () => {
    crossLine(COURSE.knuckleZ, halfWidth(COURSE.knuckleZ) - 0.2, 0.7);       // THE knuckle line
    crossLine(COURSE.knuckleZ - 0.9, halfWidth(COURSE.knuckleZ) - 0.2, 0.25);
    crossLine(COURSE.hopZ, halfWidth(COURSE.hopZ) - 0.3, 0.6, hopMat);        // the hop line
    for (const d of [112, 124, 136]) { const z = d + COURSE.offset; crossLine(z, halfWidth(z) - 0.5, 0.22); }
    for (const s of [-1, 1]) {
      flag(s * (halfWidth(COURSE.knuckleZ) + 0.6), COURSE.knuckleZ, '#2b6cff', 4.6);
      flag(s * (halfWidth(COURSE.hopZ) + 0.6), COURSE.hopZ, '#ff5a1f', 3.6);
    }
  };

  return { terrain, sideLine, plantTrees, startTower, fence, banner, flag, flagCloth, arch, jumpLines, steel, darkSteel, orangeMat };
}

export function buildVenue(scene: THREE.Scene): Venue {
  useCourse('jam');
  const group = new THREE.Group();
  scene.add(group);
  const R = rng(42);
  const { terrain, sideLine, plantTrees, startTower, fence, banner, flag, flagCloth, arch, jumpLines, steel, darkSteel, orangeMat } = buildKit(group);

  const zs: number[] = [];
  for (let z = -70; z < -10; z += 3) zs.push(z);
  for (let z = -10; z < 60; z += 1) zs.push(z);
  for (let z = 60; z < 170; z += 0.5) zs.push(z);
  for (let z = 170; z <= 420; z += 2) zs.push(z);
  terrain(zs);
  jumpLines();
  // clear of the lift line and the crowd
  plantTrees(-60, 410, 520, 42, (x, z) => Math.abs(x + 70) < 8 || (z > 160 && Math.abs(x) < 62));
  startTower();

  for (const s of [-1, 1]) {
    sideLine(z => s * (halfWidth(z) - 0.5), 8, COURSE.outrunZ + 6);
  }

  for (const s of [-1, 1]) {
    const pts: [number, number][] = [];
    for (let z = 4; z <= 240; z += 2) pts.push([s * (halfWidth(z) + (z > 150 ? 3.5 : 1.3)), z]);
    fence(pts);
  }
  fence(Array.from({ length: 31 }, (_, i) => [-32 + i * (64 / 30), 238] as [number, number]), 1.3);

  for (const s of [-1, 1]) {
    let k = s > 0 ? 0 : 3;
    for (let z = 74; z <= 225; z += 7) {
      const off = z > 150 ? 3.0 : 1.0;
      banner(s * (halfWidth(z) + off), z, s, k++);
    }
  }

  for (const s of [-1, 1]) {
    flag(s * (halfWidth(COURSE.landingEndZ) + 1.2), COURSE.landingEndZ, '#d8f34a', 3.6);
  }

  // ---------- judges tower ----------
  {
    const jx = halfWidth(118) + 12, jz = 116;
    const jy = visualY(jx, jz);
    const legs = new THREE.Group();
    for (const dx of [-2, 2]) for (const dz of [-2, 2]) {
      const l = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 9, 6), steel); l.position.set(jx + dx, jy + 4.5, jz + dz); legs.add(l);
    }
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(5.4, 3, 5.4), new THREE.MeshLambertMaterial({ color: '#e9eef5' }));
    cabin.position.set(jx, jy + 10.5, jz);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(5.5, 1.2, 5.5), new THREE.MeshPhongMaterial({ color: '#203a5a', shininess: 90 }));
    glass.position.set(jx, jy + 10.8, jz);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(4, 1.3), new THREE.MeshBasicMaterial({ map: signTexture('JUDGES', '#0f1c30', '#ffffff') }));
    sign.position.set(jx - 2.76, jy + 12.7, jz); sign.rotation.y = -Math.PI / 2;
    const roofJ = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.35, 6.4), orangeMat); roofJ.position.set(jx, jy + 12.1, jz);
    group.add(legs, cabin, glass, sign, roofJ);
  }

  arch(204, halfWidth(204) + 2, 'KNUCKLE HUCK', 'PRESENTED BY HAVEANAPP · FROSTBYTE · SUMMIT SODA');

  // ---------- DJ booth + speakers ----------
  {
    const bx = -halfWidth(186) - 9, bz = 186, by = visualY(bx, bz);
    const booth = new THREE.Mesh(new THREE.BoxGeometry(5, 2, 3), new THREE.MeshLambertMaterial({ color: '#1b1d21' }));
    booth.position.set(bx, by + 1, bz); group.add(booth);
    const front = new THREE.Mesh(new THREE.PlaneGeometry(5, 1.4), new THREE.MeshBasicMaterial({ map: bannerTexture(6) }));
    front.position.set(bx + 1.51, by + 1, bz); front.rotation.y = Math.PI / 2; group.add(front);
    for (const dz of [-3.5, 3.5]) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(1.4, 3.2, 1.4), new THREE.MeshLambertMaterial({ color: '#111216' }));
      sp.position.set(bx, by + 1.6, bz + dz); group.add(sp);
    }
  }

  // ---------- crowd ----------
  const crowdPos: { x: number; y: number; z: number; ph: number; rate: number }[] = [];
  for (let i = 0; i < 2000 && crowdPos.length < 620; i++) {
    let x: number, z: number;
    const k = R();
    if (k < 0.72) { const s = R() < 0.5 ? -1 : 1; z = 160 + R() * 76; x = s * (halfWidth(z) + 4.6 + R() * 13); }
    else { z = 239.5 + R() * 9; x = -34 + R() * 68; }
    // spectators also line the landing
    if (R() < 0.12) { const s = R() < 0.5 ? -1 : 1; z = 120 + R() * 40; x = s * (halfWidth(z) + 2.6 + R() * 4); }
    crowdPos.push({ x, y: visualY(x, z), z, ph: R() * 10, rate: 2 + R() * 3 });
  }
  const bodyGeo = new THREE.CylinderGeometry(0.24, 0.3, 1.25, 6); bodyGeo.translate(0, 0.62, 0);
  const headGeo = new THREE.IcosahedronGeometry(0.19, 0); headGeo.translate(0, 1.42, 0);
  const crowdBodyMat = new THREE.MeshToonMaterial({ gradientMap: ramp });
  const crowdHeadMat = new THREE.MeshToonMaterial({ gradientMap: ramp });
  const bodies = new THREE.InstancedMesh(bodyGeo, crowdBodyMat, crowdPos.length);
  const heads = new THREE.InstancedMesh(headGeo, crowdHeadMat, crowdPos.length);
  const palette = ['#ff5a1f', '#2f6fb5', '#d8f34a', '#1b1d21', '#e9eef5', '#ff3e7f', '#1ba39c', '#6b3fa0', '#ffd23f', '#c0392b', '#34383f', '#7fd3ff'];
  const hats = ['#1b1d21', '#e9eef5', '#ff5a1f', '#2bc4ff', '#c0392b', '#d8f34a', '#e0b48f'];
  const col = new THREE.Color();
  crowdPos.forEach((c, i) => {
    bodies.setColorAt(i, col.set(palette[Math.floor(R() * palette.length)]));
    heads.setColorAt(i, col.set(hats[Math.floor(R() * hats.length)]));
  });
  group.add(bodies, heads);
  const cm = new THREE.Matrix4(), cq = new THREE.Quaternion(), cs = new THREE.Vector3(1, 1, 1), cp = new THREE.Vector3();
  let jump = 0;

  // ---------- chairlift ----------
  const liftX = -70;
  const liftPts: THREE.Vector3[] = [];
  for (let z = 330; z >= -70; z -= 50) liftPts.push(new THREE.Vector3(liftX, visualY(liftX, z), z));
  const towerH = 11;
  for (const p of liftPts) {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, towerH, 8), steel); t.position.set(p.x, p.y + towerH / 2, p.z); group.add(t);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(5, 0.35, 0.35), darkSteel); arm.position.set(p.x, p.y + towerH, p.z); group.add(arm);
  }
  const cableUp = new THREE.CatmullRomCurve3(liftPts.map(p => new THREE.Vector3(p.x + 2.2, p.y + towerH - 0.3, p.z)));
  const cableDown = new THREE.CatmullRomCurve3(liftPts.slice().reverse().map(p => new THREE.Vector3(p.x - 2.2, p.y + towerH - 0.3, p.z)));
  const cableMat = new THREE.LineBasicMaterial({ color: '#30353d' });
  group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(cableUp.getPoints(120)), cableMat));
  group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(cableDown.getPoints(120)), cableMat));
  const chairGeo = (() => {
    const parts: THREE.BufferGeometry[] = [];
    const hang = new THREE.CylinderGeometry(0.04, 0.04, 2.2, 4); hang.translate(0, -1.1, 0); parts.push(hang);
    const seat = new THREE.BoxGeometry(1.6, 0.12, 0.6); seat.translate(0, -2.2, 0); parts.push(seat);
    const back = new THREE.BoxGeometry(1.6, 0.7, 0.08); back.translate(0, -1.85, -0.3); parts.push(back);
    return mergeGeos(parts);
  })();
  const nChairs = 24;
  const chairs = new THREE.InstancedMesh(chairGeo, darkSteel, nChairs * 2);
  group.add(chairs);

  return {
    group,
    crowdJump(a: number) { jump = Math.max(jump, a); },
    update(dt, t, excitement) {
      // flags
      for (const [i, f] of flagCloth.entries()) f.rotation.y = Math.sin(t * 2.3 + i) * 0.35 + 0.4;
      // crowd
      jump = Math.max(0, jump - dt * 0.35);
      const ex = Math.min(1, excitement * 0.6 + jump);
      for (let i = 0; i < crowdPos.length; i++) {
        const c = crowdPos[i];
        const bounce = Math.max(0, Math.sin(t * c.rate * (1 + ex) + c.ph)) * (0.04 + ex * 0.45);
        cp.set(c.x, c.y + bounce, c.z);
        cq.setFromAxisAngle(UPV, Math.atan2(-c.x, 0) + Math.sin(t * 0.5 + c.ph) * 0.2);
        cm.compose(cp, cq, cs);
        bodies.setMatrixAt(i, cm); heads.setMatrixAt(i, cm);
      }
      bodies.instanceMatrix.needsUpdate = true; heads.instanceMatrix.needsUpdate = true;
      // chairlift
      for (let i = 0; i < nChairs; i++) {
        const u = ((i / nChairs) + t * 0.006) % 1;
        const pu = cableUp.getPointAt(u), pd = cableDown.getPointAt(u);
        cm.compose(pu, cq.setFromAxisAngle(UPV, 0), cs); chairs.setMatrixAt(i, cm);
        cm.compose(pd, cq.setFromAxisAngle(UPV, Math.PI), cs); chairs.setMatrixAt(i + nChairs, cm);
      }
      chairs.instanceMatrix.needsUpdate = true;
    },
  };
}

export function mergeGeos(geos: THREE.BufferGeometry[]) {
  // Minimal merge for non-indexed + indexed geometries with position/normal only
  const pos: number[] = [], nor: number[] = [];
  for (const g0 of geos) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    const p = g.attributes.position.array, n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i++) { pos.push(p[i]); nor.push(n[i]); }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
