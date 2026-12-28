/**
 * Sky, light, weather and the far horizon, shared by both venues. A mood sets
 * all of it at once and moods cross-fade, so the endless line can ride from a
 * bluebird morning into a night session without a cut.
 */
import * as THREE from 'three';
import type { MoodId } from '../game/line';
import { flakeTexture, rng } from './textures';

interface Mood {
  top: string; mid: string; hor: string; fog: string;
  sun: string; sunI: number; sunDir: [number, number, number];
  hemiSky: string; hemiGround: string; hemiI: number;
  stars: number; aurora: number; lamps: number;
  snow: number; wind: number;
  /** Multiplies fog distances: a storm closes in. */
  view: number;
}

const MOODS: Record<MoodId, Mood> = {
  day: { top: '#1559c2', mid: '#54a4ee', hor: '#cfeafc', fog: '#cfe6f8', sun: '#fff0d2', sunI: 2.3, sunDir: [-0.55, 0.72, -0.3], hemiSky: '#a6cdff', hemiGround: '#f4f8ff', hemiI: 1.75, stars: 0, aurora: 0, lamps: 0, snow: 0.5, wind: 0.3, view: 1 },
  gold: { top: '#3c5fb4', mid: '#f3a066', hor: '#ffdf9e', fog: '#ffcf98', sun: '#ffa95a', sunI: 4.2, sunDir: [0.38, 0.4, 0.83], hemiSky: '#b7b0ee', hemiGround: '#ffd9bb', hemiI: 1.45, stars: 0, aurora: 0, lamps: 0.15, snow: 0.35, wind: 0.2, view: 1 },
  dusk: { top: '#1b1a55', mid: '#a43c86', hor: '#ff8f66', fog: '#cf6f92', sun: '#ff7a6e', sunI: 2.6, sunDir: [-0.5, 0.36, 0.78], hemiSky: '#8d7cf0', hemiGround: '#e79cc4', hemiI: 1.7, stars: 0.35, aurora: 0, lamps: 0.7, snow: 0.35, wind: 0.2, view: 0.95 },
  night: { top: '#040920', mid: '#0c2152', hor: '#1d5583', fog: '#173b66', sun: '#d6e8ff', sunI: 2.1, sunDir: [-0.35, 0.86, -0.2], hemiSky: '#4d78dc', hemiGround: '#2c4a86', hemiI: 1.25, stars: 1, aurora: 1, lamps: 1, snow: 0.45, wind: 0.25, view: 0.95 },
  storm: { top: '#5d7088', mid: '#92a7ba', hor: '#ccd8e1', fog: '#c2cfda', sun: '#ffffff', sunI: 0.9, sunDir: [-0.3, 0.9, -0.2], hemiSky: '#dbe7f2', hemiGround: '#e9f0f6', hemiI: 2.0, stars: 0, aurora: 0, lamps: 0.6, snow: 1, wind: 5, view: 0.62 },
};

type Live = { colors: Record<'top' | 'mid' | 'hor' | 'fog' | 'sun' | 'hemiSky' | 'hemiGround', THREE.Color>; nums: Record<'sunI' | 'hemiI' | 'stars' | 'aurora' | 'lamps' | 'snow' | 'wind' | 'view', number>; dir: THREE.Vector3 };
const COLOR_KEYS = ['top', 'mid', 'hor', 'fog', 'sun', 'hemiSky', 'hemiGround'] as const;
const NUM_KEYS = ['sunI', 'hemiI', 'stars', 'aurora', 'lamps', 'snow', 'wind', 'view'] as const;

function live(m: Mood): Live {
  return {
    colors: Object.fromEntries(COLOR_KEYS.map(k => [k, new THREE.Color(m[k])])) as Live['colors'],
    nums: Object.fromEntries(NUM_KEYS.map(k => [k, m[k]])) as Live['nums'],
    dir: new THREE.Vector3(...m.sunDir).normalize(),
  };
}

const NOISE = `
  float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
    return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
  float fbm(vec2 p){ float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a * vn(p); p = p * 2.03 + 17.; a *= .5; } return s; }`;

const FLAKES = 1400;

export class Atmosphere {
  readonly group = new THREE.Group();
  readonly sun = new THREE.DirectionalLight('#ffffff', 2);
  /** 0..1: how bright floodlights should be. */
  lamps = 0;
  private hemi = new THREE.HemisphereLight('#ffffff', '#ffffff', 1);
  private fog = new THREE.Fog('#ffffff', 160, 1500);
  private now: Live = live(MOODS.day);
  private goal: Live = live(MOODS.day);
  private rate = 1;
  private u = {
    top: { value: this.now.colors.top }, mid: { value: this.now.colors.mid }, hor: { value: this.now.colors.hor }, fogC: { value: this.now.colors.fog },
    sunC: { value: this.now.colors.sun }, sunDir: { value: this.now.dir }, stars: { value: 0 }, aurora: { value: 0 }, t: { value: 0 },
  };
  private sky: THREE.Mesh; private peaks: THREE.Group; private clouds: THREE.Mesh;
  private flakes: THREE.Points; private flakePos = new Float32Array(FLAKES * 3);
  private range: [number, number] = [160, 1500];

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
    scene.fog = this.fog;
    this.sky = this.buildSky();
    this.peaks = this.buildPeaks();
    this.clouds = this.buildClouds();
    this.flakes = this.buildFlakes();
    const sun = this.sun;
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    const sc = sun.shadow.camera as THREE.OrthographicCamera;
    sc.left = -6; sc.right = 6; sc.top = 6; sc.bottom = -6; sc.near = 1; sc.far = 300;
    sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.02;
    this.group.add(this.sky, this.peaks, this.clouds, this.flakes, this.hemi, sun, sun.target);
    this.apply();
  }

  /** `seconds` 0 cuts straight to the mood. */
  setMood(id: MoodId, seconds = 0) {
    this.goal = live(MOODS[id]);
    this.rate = seconds ? 3 / seconds : Infinity;
    if (!seconds) { this.blend(1); this.apply(); }
  }

  /** The endless line sits above a sea of cloud that also hides the mountain still to come. */
  setVenue(line: boolean) {
    this.clouds.visible = line;
    this.range = line ? [110, 330] : [160, 1500];
  }

  private blend(k: number) {
    for (const key of COLOR_KEYS) this.now.colors[key].lerp(this.goal.colors[key], k);
    for (const key of NUM_KEYS) this.now.nums[key] += (this.goal.nums[key] - this.now.nums[key]) * k;
    this.now.dir.lerp(this.goal.dir, k).normalize();
  }

  private apply() {
    const { colors: c, nums: n } = this.now;
    this.fog.color.copy(c.fog);
    this.fog.near = this.range[0] * n.view * n.view; this.fog.far = this.range[1] * n.view;
    this.hemi.color.copy(c.hemiSky); this.hemi.groundColor.copy(c.hemiGround); this.hemi.intensity = n.hemiI;
    this.sun.color.copy(c.sun); this.sun.intensity = n.sunI;
    this.u.stars.value = n.stars; this.u.aurora.value = n.aurora;
    this.lamps = n.lamps;
    (this.flakes.material as THREE.PointsMaterial).opacity = 0.45 + n.snow * 0.5;
    this.flakes.geometry.setDrawRange(0, Math.round(FLAKES * n.snow));
  }

  update(dt: number, t: number, cam: THREE.Camera, focus: THREE.Vector3) {
    if (this.rate !== Infinity) this.blend(1 - Math.exp(-dt * this.rate));
    this.apply();
    this.u.t.value = t;
    this.sky.position.copy(cam.position);
    this.peaks.position.set(cam.position.x, cam.position.y, cam.position.z);
    this.clouds.position.set(cam.position.x, cam.position.y - 74, cam.position.z);
    // the shadow camera follows the rider
    this.sun.position.copy(focus).addScaledVector(this.now.dir, 70);
    this.sun.target.position.copy(focus);
    // snowfall wraps around the camera
    const a = this.flakePos, o = cam.position, wind = this.now.nums.wind;
    const n = Math.round(FLAKES * this.now.nums.snow);
    for (let i = 0; i < n; i++) {
      let x = a[i * 3], y = a[i * 3 + 1], z = a[i * 3 + 2];
      y -= dt * (1.2 + (i % 7) * 0.12 + wind * 0.5);
      x += Math.sin(t * 0.7 + i) * dt * 0.4 + dt * wind;
      x -= Math.round((x - o.x) / 60) * 60; y -= Math.round((y - o.y - 5) / 30) * 30; z -= Math.round((z - o.z) / 60) * 60;
      a[i * 3] = x; a[i * 3 + 1] = y; a[i * 3 + 2] = z;
    }
    this.flakes.geometry.attributes.position.needsUpdate = true;
  }

  private buildSky() {
    const m = new THREE.ShaderMaterial({
      uniforms: this.u, side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 d; uniform vec3 top, mid, hor, sunC, sunDir; uniform float stars, aurora, t; ${NOISE}
        void main(){
          vec3 n = normalize(d); float e = n.y;
          vec3 c = mix(hor, mid, smoothstep(0.0, 0.17, e)); c = mix(c, top, smoothstep(0.1, 0.62, e));
          float s = max(0., dot(n, normalize(sunDir)));
          float up = 1. - stars * .9;
          c += sunC * (pow(s, 7.) * .22 + pow(s, 60.) * .4) * up;
          c = mix(c, vec3(1.,.98,.92), smoothstep(.9986, .9992, s) * up);
          // high thin cloud
          vec2 cp = n.xz / (e + .16);
          float cl = smoothstep(.5, .85, fbm(cp * vec2(1.1, 2.6) + t * .008));
          c = mix(c, mix(hor, vec3(1.), .5), cl * .5 * smoothstep(.02, .2, e) * (1. - stars * .7));
          if (stars > .01) {
            vec2 g = vec2(atan(n.x, n.z) * 60., e * 95.); vec2 id = floor(g);
            float r = h21(id); vec2 q = fract(g) - .5 - (vec2(h21(id + 3.), h21(id + 7.)) - .5) * .6;
            float st = smoothstep(.09, .0, length(q)) * step(.86, r) * (.6 + .4 * sin(t * 2. + r * 50.));
            c += st * stars * smoothstep(.06, .3, e);
          }
          if (aurora > .01) {
            float az = atan(n.x, n.z);
            float w = fbm(vec2(az * 2.2 + t * .03, t * .05));
            float band = smoothstep(.12 + w * .3, .2 + w * .3, e) * smoothstep(.75 + w * .2, .2 + w * .3, e);
            float rays = .55 + .45 * vn(vec2(az * 42. + w * 9., t * .35));
            vec3 ac = mix(vec3(.1, .95, .55), vec3(.55, .25, .95), smoothstep(.25, .6, e));
            c += ac * band * rays * aurora * .5;
          }
          gl_FragColor = vec4(c, 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 48, 24), m);
    sky.renderOrder = -10; sky.frustumCulled = false;
    return sky;
  }

  /** Two rings of jagged peaks that fade into the horizon haze. */
  private buildPeaks() {
    const g = new THREE.Group();
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u, side: THREE.DoubleSide, fog: false,
      vertexShader: 'attribute float h; attribute float far; varying float vH, vF; varying vec3 vN, vP; void main(){ vH = h; vF = far; vN = normal; vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying float vH, vF; varying vec3 vN, vP; uniform vec3 top, mid, hor, fogC, sunC, sunDir; uniform float stars; ${NOISE}
        void main(){
          vec3 n = normalize(cross(dFdx(vP), dFdy(vP))); if (dot(n, vP) > 0.) n = -n;
          float l = clamp(dot(n, normalize(sunDir)) * .8 + .45, 0., 1.);
          vec3 rock = mix(top, mid, .35) * .75;
          vec3 snowy = mix(rock * 1.25 + .1, mix(sunC, vec3(1.), .55) * mix(1., .5, stars), l);
          float cap = smoothstep(.28, .62, vH + (fbm(vP.xz * .02 + vP.y * .02) - .5) * .5);
          vec3 c = mix(rock, snowy, cap);
          c = mix(c, mix(hor, fogC, .5), clamp(mix(.38, .62, vF) + (1. - smoothstep(.0, .55, vH)) * .62, 0., 1.));
          gl_FragColor = vec4(c, 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const R = rng(91);
    for (const [radius, base, peak, far, count] of [[2300, -160, 560, 1, 22], [1500, -160, 300, 0, 17]] as const) {
      const segs = 220, rows = 7;
      const tops = Array.from({ length: count }, (_, i) => ({ a: (i + R() * 0.7) / count * Math.PI * 2, h: 0.45 + R() * 0.55, w: 0.13 + R() * 0.16 }));
      const crest = (a: number) => {
        let m = 0.22;
        for (const p of tops) { const d = Math.abs(Math.atan2(Math.sin(a - p.a), Math.cos(a - p.a))) / p.w; if (d < 1) m = Math.max(m, p.h * (1 - Math.pow(d, 0.85)) + 0.12); }
        return m;
      };
      const pos: number[] = [], h: number[] = [], idx: number[] = [], fr: number[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i % segs) / segs * Math.PI * 2;
        const c = crest(a) + (R() - 0.5) * 0.05;
        for (let j = 0; j <= rows; j++) {
          const t = j / rows, w = (t > 0 && t < 1 ? (R() - 0.5) * 0.05 : 0);
          const rr = radius * (1 - (1 - t) * 0.16 + w);
          pos.push(Math.sin(a) * rr, base + (peak - base) * c * t, Math.cos(a) * rr);
          h.push(c * t); fr.push(far);
        }
      }
      // close the ring exactly
      for (let j = 0; j <= rows; j++) for (let k = 0; k < 3; k++) pos[(segs * (rows + 1) + j) * 3 + k] = pos[j * 3 + k];
      for (let i = 0; i < segs; i++) for (let j = 0; j < rows; j++) { const p = i * (rows + 1) + j, q = p + rows + 1; idx.push(p, q, p + 1, p + 1, q, q + 1); }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('h', new THREE.Float32BufferAttribute(h, 1));
      geo.setAttribute('far', new THREE.Float32BufferAttribute(fr, 1));
      geo.setIndex(idx); geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = -9 + (1 - far);
      g.add(m);
    }
    return g;
  }

  private buildClouds() {
    const m = new THREE.ShaderMaterial({
      uniforms: this.u, fog: false, side: THREE.DoubleSide,
      vertexShader: 'varying vec2 w; varying vec2 l; void main(){ l = position.xz; vec4 p = modelMatrix * vec4(position, 1.0); w = p.xz; gl_Position = projectionMatrix * viewMatrix * p; }',
      fragmentShader: `varying vec2 w, l; uniform vec3 hor, fogC, sunC, mid; uniform float t; ${NOISE}
        void main(){
          float n = fbm(w * .006 + t * .004), m = fbm(w * .021 - t * .006);
          float d = length(l);
          vec3 c = mix(mix(fogC, mid, .28), mix(fogC, sunC, .3), smoothstep(.3, .7, n * .7 + m * .3));
          c = mix(c, fogC, smoothstep(700., 90., d) * .85);
          c = mix(c, mix(hor, fogC, .5), smoothstep(700., 1500., d));
          gl_FragColor = vec4(c, 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const g = new THREE.CircleGeometry(1480, 48); g.rotateX(-Math.PI / 2);
    const c = new THREE.Mesh(g, m); c.frustumCulled = false; c.visible = false;
    return c;
  }

  private buildFlakes() {
    const R = rng(5);
    for (let i = 0; i < FLAKES; i++) { this.flakePos[i * 3] = (R() - 0.5) * 60; this.flakePos[i * 3 + 1] = R() * 30; this.flakePos[i * 3 + 2] = (R() - 0.5) * 60; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.flakePos, 3));
    const p = new THREE.Points(g, new THREE.PointsMaterial({ map: flakeTexture(), size: 0.16, transparent: true, depthWrite: false, fog: false }));
    p.frustumCulled = false;
    return p;
  }
}
