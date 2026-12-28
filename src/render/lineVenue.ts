/**
 * The endless mountain for FULL SEND. One 160 m stretch (approach, deck,
 * knuckle, landing) is built once, cloned a few times and leapfrogged down the
 * hill ahead of the rider. Also owns what stands on the approaches.
 */
import * as THREE from 'three';
import { COURSE, LINE, featureAt, groundY, halfWidth, slopeAt, useCourse } from '../physics/course';
import { WORD, type Pickup } from '../game/line';
import { buildKit, mergeGeos, visualY } from './environment';
import { flakeTexture, rng, toonRamp } from './textures';

const COPIES = 4;
const range = (a: number, b: number, step: number) => { const o: number[] = []; for (let z = a; z < b - 1e-6; z += step) o.push(z); return o; };

export class LineVenue {
  readonly group = new THREE.Group();
  private start = new THREE.Group();
  private copies: { g: THREE.Group; n: number; cloth: THREE.Object3D[] }[] = [];
  private lampMats: THREE.SpriteMaterial[] = [];
  private headMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  private crowdU = { t: { value: 0 }, ex: { value: 0 } };
  private jump = 0;
  private props = new Map<Pickup, THREE.Object3D>();
  private kitLetters: THREE.Texture[] = [];
  private snowmanProto: THREE.Group; private catProto: THREE.Group;
  private beacons: THREE.Object3D[] = [];

  constructor(scene: THREE.Scene) {
    const kind = COURSE.kind, feature = COURSE.feature;
    scene.add(this.group);
    this.group.add(this.start);

    // Knuckle 0, under the start tower
    useCourse('line', 0);
    const a = buildKit(this.start);
    a.terrain([...range(-70, -10, 3), ...range(-10, 60, 1), ...range(60, 110, 0.5), ...range(110, LINE.start, 1), LINE.start], 210);
    a.startTower();
    this.dress(a, this.start, 4, LINE.start, 7);
    a.plantTrees(-60, LINE.start, 170, 42, () => false, 150);

    // Every knuckle after that
    useCourse('line', 1);
    const proto = new THREE.Group();
    const k = buildKit(proto);
    const z0 = LINE.start, z1 = LINE.start + LINE.period;
    k.terrain([...range(z0, z0 + 50, 1), ...range(z0 + 50, z0 + 100, 0.5), ...range(z0 + 100, z1, 1), z1 - 0.01], 210);
    this.dress(k, proto, z0, z1, 21);
    k.arch(z0 + 45, halfWidth(z0 + 45) + 1.6, 'FULL SEND', 'KEEP IT ROLLING · HAVEANAPP');
    k.plantTrees(z0, z1, 130, 77, () => false, 150);
    for (let i = 0; i < COPIES; i++) {
      const g = i ? proto.clone(true) : proto;
      const cloth: THREE.Object3D[] = [];
      g.traverse(o => { if (o.name === 'cloth') cloth.push(o); });
      this.group.add(g);
      this.copies.push({ g, n: -1, cloth });
    }

    for (const c of WORD) this.kitLetters.push(letterTexture(c));
    this.snowmanProto = snowman();
    this.catProto = snowcat();
    useCourse(kind, feature);
    this.place(0);
  }

  private dress(k: ReturnType<typeof buildKit>, g: THREE.Group, z0: number, z1: number, seed: number) {
    const deck = COURSE.deckStartZ, crest = COURSE.knuckleZ;
    k.jumpLines();
    for (const f of k.flagCloth) f.name = 'cloth';
    for (const s of [-1, 1]) {
      k.sideLine(z => s * (halfWidth(z) - 0.5), Math.max(8, z0), z1);
      const pts: [number, number][] = [];
      for (let z = z0; z <= z1; z += 2) pts.push([s * (halfWidth(z) + 1.3), Math.min(z, z1)]);
      k.fence(pts);
      for (let i = 0; i < 4; i++) k.banner(s * (halfWidth(deck + 4 + i * 6) + 1), deck + 4 + i * 6, s, i * 2 + (s > 0 ? 0 : 1));
      // floodlights either side of the knuckle and on the landing
      for (const z of [crest + 3, crest + 44]) this.floodlight(k, g, s * (halfWidth(z) + 6), z, s);
    }
    this.crowd(g, deck - 4, crest + 30, seed);
  }

  private floodlight(k: ReturnType<typeof buildKit>, g: THREE.Group, x: number, z: number, s: number) {
    const y = visualY(x, z), h = 13;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, h, 6), k.steel); pole.position.set(x, y + h / 2, z);
    const rig = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.5, 0.3), k.darkSteel); rig.position.set(x, y + h, z); rig.rotation.y = -s * 0.9;
    const lamps = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 1.2), this.headMat); lamps.position.set(x - s * 0.13, y + h, z + 0.12); lamps.rotation.y = -s * 0.9; lamps.position.addScaledVector(new THREE.Vector3(-s * Math.sin(0.9), 0, Math.cos(0.9)), 0.1);
    (lamps.material as THREE.MeshBasicMaterial).side = THREE.DoubleSide;
    const m = new THREE.SpriteMaterial({ map: flakeTexture(), color: '#dcecff', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    const glow = new THREE.Sprite(m); glow.position.copy(lamps.position); glow.scale.setScalar(9);
    this.lampMats.push(m);
    g.add(pole, rig, lamps, glow);
  }

  /** Spectators packed along the fence, bouncing on the GPU. */
  private crowd(g: THREE.Group, z0: number, z1: number, seed: number) {
    const R = rng(seed), n = 130;
    const palette = ['#ff5a1f', '#2f6fb5', '#d8f34a', '#1b1d21', '#e9eef5', '#ff3e7f', '#1ba39c', '#6b3fa0', '#ffd23f', '#c0392b'];
    const body = new THREE.CylinderGeometry(0.24, 0.3, 1.25, 6); body.translate(0, 0.62, 0);
    const arms = [-1, 1].map(s => { const a = new THREE.CylinderGeometry(0.07, 0.07, 0.7, 5); a.rotateZ(-s * 0.5); a.translate(s * 0.36, 1.35, 0); return a; });
    const head = new THREE.IcosahedronGeometry(0.19, 0); head.translate(0, 1.45, 0);
    const mat = () => {
      const m = new THREE.MeshToonMaterial({ gradientMap: toonRamp() });
      m.onBeforeCompile = sh => {
        sh.uniforms.uT = this.crowdU.t; sh.uniforms.uEx = this.crowdU.ex;
        sh.vertexShader = 'uniform float uT; uniform float uEx;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
          float ph = instanceMatrix[3][0] * 7.3 + instanceMatrix[3][2] * 3.1;
          transformed.y += max(0., sin(uT * (3. + fract(ph) * 3.) * (1. + uEx * .6) + ph)) * (.05 + uEx * .6);`);
      };
      return m;
    };
    const B = new THREE.InstancedMesh(mergeGeos([body, ...arms]), mat(), n), H = new THREE.InstancedMesh(head, mat(), n);
    const m = new THREE.Matrix4(), c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const s = R() < 0.5 ? -1 : 1, z = z0 + R() * (z1 - z0), x = s * (halfWidth(z) + 2 + R() * 3.4);
      m.makeRotationY(s > 0 ? -Math.PI / 2 : Math.PI / 2).setPosition(x, visualY(x, z), z);
      B.setMatrixAt(i, m); H.setMatrixAt(i, m);
      B.setColorAt(i, c.set(palette[Math.floor(R() * palette.length)])); H.setColorAt(i, c.set(palette[Math.floor(R() * palette.length)]));
    }
    B.frustumCulled = H.frustumCulled = false;
    g.add(B, H);
  }

  /** Lays the copies out around knuckle n. */
  private place(n: number) {
    this.start.visible = n <= 1;
    const first = Math.max(1, n - 1);
    for (let i = first; i < first + COPIES; i++) {
      const c = this.copies[i % COPIES];
      if (c.n === i) continue;
      c.n = i;
      c.g.position.set(0, -(i - 1) * LINE.drop, (i - 1) * LINE.period);
    }
  }

  crowdJump(a: number) { this.jump = Math.max(this.jump, a); }

  spawn(list: Pickup[]) {
    for (const p of list) {
      let o: THREE.Object3D;
      if (p.kind === 'letter') {
        o = new THREE.Group();
        const face = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.9), new THREE.MeshBasicMaterial({ map: this.kitLetters[p.letter!], transparent: true, side: THREE.DoubleSide, fog: false }));
        face.name = 'face'; o.add(face);
        const ring = new THREE.Mesh(new THREE.RingGeometry(1.1, 1.35, 32), new THREE.MeshBasicMaterial({ color: '#d8f34a', transparent: true, opacity: 0.7, depthWrite: false, side: THREE.DoubleSide }));
        ring.rotation.x = -Math.PI / 2 + Math.atan(-slopeAt(p.z)); ring.position.y = 0.08; o.add(ring);
      } else o = (p.kind === 'cat' ? this.catProto : this.snowmanProto).clone(true);
      o.position.set(p.x, groundY(p.x, p.z), p.z);
      if (p.kind === 'cat') { o.rotation.x = Math.atan(-slopeAt(p.z)); o.traverse(b => { if (b.name === 'beacon') this.beacons.push(b); }); }
      if (p.kind === 'snowman') o.rotation.y = Math.PI + (p.x % 1) * 0.6;
      this.group.add(o); this.props.set(p, o);
    }
  }
  remove(p: Pickup) { const o = this.props.get(p); if (o) { this.group.remove(o); this.props.delete(p); } }
  clearProps() { for (const p of [...this.props.keys()]) this.remove(p); this.beacons.length = 0; }

  update(dt: number, t: number, riderZ: number, lamps: number, excitement: number) {
    this.place(featureAt(riderZ));
    this.jump = Math.max(0, this.jump - dt * 0.4);
    this.crowdU.t.value = t; this.crowdU.ex.value = Math.min(1, excitement * 0.4 + this.jump);
    for (const m of this.lampMats) m.opacity = lamps * 0.85;
    this.headMat.color.setScalar(0.35 + lamps * 0.65);
    for (const c of this.copies) c.cloth.forEach((f, i) => { f.rotation.y = Math.sin(t * 2.3 + i) * 0.35 + 0.4; });
    for (const [p, o] of this.props) {
      if (p.z < riderZ - 25) { this.remove(p); continue; }
      if (p.kind === 'letter') { const f = o.children[0]; f.position.y = 1.7 + Math.sin(t * 3) * 0.18; f.rotation.y = Math.PI + Math.sin(t * 1.8) * 0.45; }
    }
    for (const b of this.beacons) b.visible = (t * 2.2) % 1 < 0.55;
  }
}

function letterTexture(ch: string) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.translate(128, 128); g.transform(1, 0, -0.18, 1, 0, 0);
  g.fillStyle = '#0f1c30'; g.fillRect(-92, -96, 200, 208);
  g.fillStyle = '#d8f34a'; g.fillRect(-104, -108, 200, 208);
  g.fillStyle = '#0f1c30'; g.font = '190px Anton, Impact, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(ch, -4, 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

function snowman() {
  const g = new THREE.Group(), ramp = toonRamp();
  const snow = new THREE.MeshToonMaterial({ color: '#ffffff', gradientMap: ramp }), coal = new THREE.MeshToonMaterial({ color: '#1b1d21', gradientMap: ramp });
  const carrot = new THREE.MeshToonMaterial({ color: '#ff7a1f', gradientMap: ramp }), scarf = new THREE.MeshToonMaterial({ color: '#ff3e7f', gradientMap: ramp });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); g.add(o); return o; };
  add(new THREE.SphereGeometry(0.62, 14, 10), snow, 0, 0.45, 0); add(new THREE.SphereGeometry(0.44, 14, 10), snow, 0, 1.22, 0); add(new THREE.SphereGeometry(0.32, 14, 10), snow, 0, 1.8, 0);
  const s = add(new THREE.TorusGeometry(0.29, 0.09, 8, 18), scarf, 0, 1.54, 0); s.rotation.x = Math.PI / 2;
  const n = add(new THREE.ConeGeometry(0.07, 0.42, 7), carrot, 0, 1.8, 0.48); n.rotation.x = Math.PI / 2;
  for (const x of [-0.12, 0.12]) add(new THREE.SphereGeometry(0.05, 6, 5), coal, x, 1.92, 0.28);
  for (const y of [1.05, 1.25, 1.42]) add(new THREE.SphereGeometry(0.05, 6, 5), coal, 0, y, 0.42);
  add(new THREE.CylinderGeometry(0.34, 0.34, 0.05, 14), coal, 0, 2.06, 0); add(new THREE.CylinderGeometry(0.22, 0.24, 0.32, 14), coal, 0, 2.22, 0);
  for (const x of [-1, 1]) { const a = add(new THREE.CylinderGeometry(0.03, 0.04, 0.8, 5), coal, x * 0.68, 1.42, 0); a.rotation.z = -x * 1.05; }
  return g;
}

/** A parked snowcat. The one thing on the mountain that does not move for you. */
function snowcat() {
  const g = new THREE.Group(), ramp = toonRamp();
  const red = new THREE.MeshToonMaterial({ color: '#e2261c', gradientMap: ramp }), dark = new THREE.MeshToonMaterial({ color: '#17191e', gradientMap: ramp });
  const glass = new THREE.MeshPhongMaterial({ color: '#24425f', shininess: 90 }), yellow = new THREE.MeshBasicMaterial({ color: '#ffd23f' });
  const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); g.add(o); return o; };
  for (const s of [-1, 1]) { box(0.7, 0.75, 4, dark, s * 1.05, 0.45, 0); for (let i = 0; i < 8; i++) box(0.76, 0.08, 0.12, yellow, s * 1.05, 0.84, -1.75 + i * 0.5); }
  box(2, 0.7, 3, red, 0, 1.05, -0.2); box(1.7, 1.15, 1.5, red, 0, 1.95, 0.35); box(1.74, 0.62, 1.54, glass, 0, 2.1, 0.35);
  box(1.9, 0.12, 1.7, dark, 0, 2.58, 0.35);
  // tiller faces uphill, toward the rider: striped so it reads as "do not hit"
  for (let i = 0; i < 6; i++) box(0.5, 0.62, 0.16, i % 2 ? dark : yellow, -1.25 + i * 0.5, 0.7, -2.15);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: flakeTexture(), color: '#ffa31f', transparent: true, depthWrite: false }));
  glow.name = 'beacon'; glow.scale.setScalar(2.2); glow.position.set(0, 2.9, 0.2); g.add(glow);
  return g;
}
