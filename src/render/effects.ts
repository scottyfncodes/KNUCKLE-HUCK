/** Snow spray, landing bursts and celebration flares — one pooled particle system. */
import * as THREE from 'three';
import { groundNormal, groundY } from '../physics/course';
import { flakeTexture } from './textures';

const MAX = 1600;

export class Particles {
  points: THREE.Points;
  private pos = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  private life = new Float32Array(MAX);
  private maxLife = new Float32Array(MAX);
  private size = new Float32Array(MAX);
  private alpha = new Float32Array(MAX);
  private color = new Float32Array(MAX * 3);
  private drag = new Float32Array(MAX);
  private grav = new Float32Array(MAX);
  private head = 0;
  scale = 1;

  constructor(scene: THREE.Scene) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3));
    const m = new THREE.ShaderMaterial({
      uniforms: { map: { value: flakeTexture() }, pr: { value: Math.min(2, window.devicePixelRatio) } },
      vertexShader: `
        attribute float aSize; attribute float aAlpha; attribute vec3 aColor;
        varying float vA; varying vec3 vC; uniform float pr;
        void main(){ vA = aAlpha; vC = aColor; vec4 mv = modelViewMatrix * vec4(position,1.0);
          gl_PointSize = min(aSize * pr * 210.0 / max(1.0, -mv.z), 90.0 * pr); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform sampler2D map; varying float vA; varying vec3 vC;
        void main(){ vec4 t = texture2D(map, gl_PointCoord); if (t.a * vA < 0.01) discard; gl_FragColor = vec4(vC, t.a * vA); }`,
      transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  emit(p: THREE.Vector3, v: THREE.Vector3, spread: number, n: number, opts: { life?: number; size?: number; color?: [number, number, number]; drag?: number; grav?: number; up?: number } = {}) {
    n = Math.round(n * this.scale);
    for (let k = 0; k < n; k++) {
      const i = this.head; this.head = (this.head + 1) % MAX;
      this.pos[i * 3] = p.x + (Math.random() - 0.5) * 0.3;
      this.pos[i * 3 + 1] = p.y + Math.random() * 0.1;
      this.pos[i * 3 + 2] = p.z + (Math.random() - 0.5) * 0.3;
      this.vel[i * 3] = v.x + (Math.random() - 0.5) * spread;
      this.vel[i * 3 + 1] = v.y + Math.random() * spread * 0.6 + (opts.up ?? 0);
      this.vel[i * 3 + 2] = v.z + (Math.random() - 0.5) * spread;
      const life = (opts.life ?? 0.8) * (0.6 + Math.random() * 0.8);
      this.life[i] = life; this.maxLife[i] = life;
      this.size[i] = (opts.size ?? 0.35) * (0.6 + Math.random() * 0.9);
      const c = opts.color ?? [1, 1, 1];
      this.color[i * 3] = c[0]; this.color[i * 3 + 1] = c[1]; this.color[i * 3 + 2] = c[2];
      this.drag[i] = opts.drag ?? 2.2;
      this.grav[i] = opts.grav ?? 6;
    }
  }

  update(dt: number) {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= dt;
      const d = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= d; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * d - this.grav[i] * dt; this.vel[i * 3 + 2] *= d;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = this.life[i] / this.maxLife[i];
      this.alpha[i] = Math.min(1, t * 2.2) * 0.9;
      this.size[i] *= 1 + dt * 0.5;
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.aAlpha.needsUpdate = true; g.attributes.aSize.needsUpdate = true; g.attributes.aColor.needsUpdate = true;
  }

  clear() { this.life.fill(0); this.alpha.fill(0); }
}


/** A strip that follows two moving points: board trails in the air, the carved track on the snow. */
export class Ribbon {
  private mesh: THREE.Mesh; private pos: Float32Array; private alpha: Float32Array;
  private pts: { a: THREE.Vector3; b: THREE.Vector3; age: number; cut: boolean }[] = [];
  readonly color: THREE.Color;
  private broken = true;

  /** life: seconds a point lasts. gap: metres between points. */
  constructor(scene: THREE.Scene, private n: number, private life: number, private gap: number, color: string, private opacity: number, onSnow = false) {
    this.color = new THREE.Color(color);
    this.pos = new Float32Array(n * 6); this.alpha = new Float32Array(n * 2);
    const g = new THREE.BufferGeometry(), idx: number[] = [];
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('al', new THREE.BufferAttribute(this.alpha, 1));
    for (let i = 0; i < n - 1; i++) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3); }
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      uniforms: { c: { value: this.color } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: onSnow, polygonOffsetFactor: -3,
      vertexShader: 'attribute float al; varying float a; void main(){ a = al; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform vec3 c; varying float a; void main(){ gl_FragColor = vec4(c, a);\n#include <colorspace_fragment>\n}',
    });
    this.mesh = new THREE.Mesh(g, m); this.mesh.frustumCulled = false; this.mesh.renderOrder = onSnow ? 2 : 3;
    scene.add(this.mesh);
  }
  /** Stop drawing; the next point starts a new strip. */
  lift() { this.broken = true; }
  clear() { this.pts.length = 0; this.broken = true; this.alpha.fill(0); this.mesh.geometry.attributes.al.needsUpdate = true; }
  add(a: THREE.Vector3, b: THREE.Vector3) {
    const last = this.pts[this.pts.length - 1];
    if (!this.broken && last && last.a.distanceToSquared(a) < this.gap * this.gap) return;
    this.pts.push({ a: a.clone(), b: b.clone(), age: 0, cut: this.broken });
    this.broken = false;
    if (this.pts.length > this.n) this.pts.shift();
  }
  update(dt: number) {
    for (const p of this.pts) p.age += dt;
    while (this.pts.length && this.pts[0].age > this.life) this.pts.shift();
    this.mesh.visible = this.pts.length > 1;
    if (!this.mesh.visible) return;
    this.alpha.fill(0);
    const last = this.pts.length - 1;
    for (let i = 0; i < this.n; i++) {
      const p = this.pts[Math.min(i, last)];
      p.a.toArray(this.pos, i * 6); p.b.toArray(this.pos, i * 6 + 3);
      const next = this.pts[i + 1];
      const al = i > last || p.cut || next?.cut ? 0 : Math.min(1, (1 - p.age / this.life) * 1.4) * this.opacity;
      this.alpha[i * 2] = this.alpha[i * 2 + 1] = al;
    }
    this.mesh.geometry.attributes.position.needsUpdate = true; this.mesh.geometry.attributes.al.needsUpdate = true;
  }
}

/** Where you are going to come down: a ring on the landing that closes in, and a shadow right under the rider. */
export class LandingMarker {
  private ring: THREE.Mesh; private inner: THREE.Mesh; private blob: THREE.Mesh;
  private n = { x: 0, y: 1, z: 0 };
  constructor(scene: THREE.Scene) {
    const flat = (g: THREE.BufferGeometry) => { g.rotateX(-Math.PI / 2); return g; };
    const mat = (color: string, opacity: number, map?: THREE.Texture) => new THREE.MeshBasicMaterial({ color, map: map ?? null, transparent: true, opacity, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -6 });
    this.ring = new THREE.Mesh(flat(new THREE.RingGeometry(0.88, 1, 40)), mat('#ffffff', 0.9));
    this.inner = new THREE.Mesh(flat(new THREE.CircleGeometry(1, 32)), mat('#ffffff', 0.25));
    this.blob = new THREE.Mesh(flat(new THREE.PlaneGeometry(2.4, 2.4)), mat('#14233c', 0.5, flakeTexture()));
    for (const m of [this.ring, this.inner, this.blob]) { m.renderOrder = 2; m.visible = false; scene.add(m); }
  }
  private lay(m: THREE.Mesh, x: number, z: number) {
    groundNormal(x, z, this.n);
    m.position.set(x, groundY(x, z) + 0.06, z);
    m.quaternion.setFromUnitVectors(UP, new THREE.Vector3(this.n.x, this.n.y, this.n.z));
  }
  update(show: boolean, rider: THREE.Vector3, landing: THREE.Vector3, height: number, ready: boolean) {
    this.ring.visible = this.inner.visible = this.blob.visible = show;
    if (!show) return;
    this.lay(this.ring, landing.x, landing.z); this.lay(this.inner, landing.x, landing.z); this.lay(this.blob, rider.x, rider.z);
    this.ring.scale.setScalar(1.5 + Math.min(14, height) * 0.32); this.inner.scale.setScalar(1.5);
    const c = ready ? '#2ee59d' : '#ff5a1f';
    (this.ring.material as THREE.MeshBasicMaterial).color.set(c); (this.inner.material as THREE.MeshBasicMaterial).color.set(c);
    (this.blob.material as THREE.MeshBasicMaterial).opacity = 0.6 / (1 + height * 0.09);
    this.blob.scale.setScalar(1 + height * 0.05);
  }
}
const UP = new THREE.Vector3(0, 1, 0);
