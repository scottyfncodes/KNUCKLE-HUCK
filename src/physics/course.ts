/**
 * The venue's jump profile. Pure math, no rendering.
 *
 * World axes: +Z is downhill (the direction of travel), +Y is up, X is lateral.
 * The course is described by a slope function dh/dz built from key points that
 * are interpolated smoothly, then integrated into a height table. Because the
 * slope is continuous, curvature is finite everywhere — which is what lets the
 * knuckle act as a real, physical rollover instead of a scripted launch line.
 */

export interface SlopeKey { z: number; s: number }

// Slope key points (z in metres, s = dh/dz). Tuned with scripts/sim.ts.
export const SLOPE_KEYS: SlopeKey[] = [
  { z: -20, s: 0 },
  { z: 2, s: 0 },      // start deck on the tower
  { z: 9, s: -0.34 },  // drop-in
  { z: 50, s: -0.34 }, // in-run
  { z: 68, s: 0.03 },  // takeoff transition (concave) into the deck
  { z: 79, s: 0.0 },   // the deck / table
  { z: 84, s: -0.06 }, // knuckle crest begins
  { z: 97, s: -0.72 }, // rounded knuckle rollover (convex)
  { z: 140, s: -0.72 },// landing
  { z: 160, s: 0.0 },  // landing transition (concave)
  { z: 235, s: 0.0 },  // outrun
  { z: 275, s: 0.1 },  // run-out berm
  { z: 320, s: 0.2 },
];

/**
 * The endless line. Knuckle 0 is the stadium jump with a longer landing; from
 * z = 170 on, one 160 m stretch (approach, deck, knuckle, landing) repeats.
 */
const LINE_KEYS: SlopeKey[] = [
  ...SLOPE_KEYS.filter(k => k.z <= 97),
  { z: 150, s: -0.72 },
  { z: 170, s: 0 },
  { z: 183, s: -0.17 }, // rolling approach
  { z: 212, s: -0.17 },
  { z: 228, s: 0.03 },
  { z: 239, s: 0 },
  { z: 244, s: -0.06 },
  { z: 257, s: -0.72 },
  { z: 310, s: -0.72 },
  { z: 330, s: 0 },
];

/** Which mountain the physics is running on: the stadium jump, or the endless line of knuckles. */
export type CourseKind = 'jam' | 'line';

/**
 * Key positions of one jump, in that jump's own coordinates. The endless line
 * repeats the same jump every LINE.period metres.
 */
const local = {
  /** Ideal pop point: the top of the knuckle where the deck starts rolling over. */
  knuckleZ: 86.5,
  /** Ideal spot for the setup hop on the deck (orange line). */
  hopZ: 71,
  /** Past this a POP press loads the huck instead of hopping. */
  hopEndZ: 75,
  /** Knuckle time (slow motion) starts here. */
  slowStartZ: 63,
  deckStartZ: 70,
  landingStartZ: 97,
  landingEndZ: 146,
  outrunZ: 162,
  /** Where the run ends if you just ride out. */
  finishZ: 215,
};
export const LOCAL: Readonly<typeof local> = Object.freeze(local);

/** The endless line: past `start`, the mountain repeats every `period` metres and `drop` metres lower. */
export const LINE = { start: 170, period: 160, drop: 0 };

/** The jump the rider is on right now. useCourse() moves it down the hill. */
export const COURSE = {
  zMin: -20,
  zMax: 320,
  startZ: 1.5,
  kind: 'jam' as CourseKind,
  /** Index of the current knuckle (always 0 in the stadium). */
  feature: 0,
  /** Metres from LOCAL to world for the current knuckle. */
  offset: 0,
  ...LOCAL,
};

export function useCourse(kind: CourseKind, feature = 0) {
  if (COURSE.kind === kind && COURSE.feature === feature) return;
  const off = feature * LINE.period;
  COURSE.kind = kind; COURSE.feature = feature; COURSE.offset = off;
  for (const k of Object.keys(LOCAL) as (keyof typeof LOCAL)[]) COURSE[k] = LOCAL[k] + off;
  if (kind === 'line') { COURSE.landingEndZ = 154 + off; COURSE.finishZ = Infinity; }
}

/** Which knuckle on the endless line a world z belongs to. */
export function featureAt(z: number) { return z < LINE.start ? 0 : Math.floor((z - LINE.start) / LINE.period) + 1; }

const RES = 0.1;
const LINE_MAX = LINE.start + LINE.period;

function smoothstep(t: number) { return t * t * (3 - 2 * t); }

function slopeFrom(k: SlopeKey[], z: number): number {
  if (z <= k[0].z) return k[0].s;
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (z <= b.z) {
      const t = (z - a.z) / (b.z - a.z);
      return a.s + (b.s - a.s) * smoothstep(t);
    }
  }
  return k[k.length - 1].s;
}

/** Integrates slope keys into a height table over [zMin, z1]. */
function integrate(keys: SlopeKey[], z1: number, zeroAt: number) {
  const n = Math.ceil((z1 - COURSE.zMin) / RES) + 1;
  const t = new Float32Array(n);
  let h = 0;
  for (let i = 1; i < n; i++) {
    h += slopeFrom(keys, COURSE.zMin + (i - 1) * RES + RES * 0.5) * RES;
    t[i] = h;
  }
  const off = t[Math.round((zeroAt - COURSE.zMin) / RES)];
  for (let i = 0; i < n; i++) t[i] -= off;
  return t;
}
function sample(t: Float32Array, z: number) {
  const f = Math.max(0, Math.min(t.length - 1.001, (z - COURSE.zMin) / RES));
  const i = Math.floor(f);
  return t[i] + (t[i + 1] - t[i]) * (f - i);
}

const jamHeights = integrate(SLOPE_KEYS, COURSE.zMax, LOCAL.outrunZ + 10);
const lineHeights = integrate(LINE_KEYS, LINE_MAX, LINE.start);
LINE.drop = sample(lineHeights, LINE.start) - sample(lineHeights, LINE_MAX - 0.001);

/** Folds a z on the endless line back into the one stretch the tables describe. */
export function foldLine(z: number) { return z < LINE_MAX ? z : LINE.start + ((z - LINE.start) % LINE.period); }

export function slopeAt(z: number): number {
  return COURSE.kind === 'line' ? slopeFrom(LINE_KEYS, foldLine(z)) : slopeFrom(SLOPE_KEYS, z);
}

/** Height of the course centreline profile at z. */
export function profileY(z: number): number {
  if (COURSE.kind === 'line') {
    const laps = z < LINE_MAX ? 0 : Math.floor((z - LINE.start) / LINE.period);
    return sample(lineHeights, foldLine(z)) - laps * LINE.drop;
  }
  if (z >= COURSE.zMax) return jamHeights[jamHeights.length - 1] + (z - COURSE.zMax) * SLOPE_KEYS[SLOPE_KEYS.length - 1].s;
  return sample(jamHeights, z);
}

function lerpKeys(keys: [number, number][], z: number): number {
  if (z <= keys[0][0]) return keys[0][1];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (z <= b[0]) {
      const t = (z - a[0]) / (b[0] - a[0]);
      return a[1] + (b[1] - a[1]) * smoothstep(t);
    }
  }
  return keys[keys.length - 1][1];
}

// Half-width of the groomed, rideable feature.
const HALF_W: [number, number][] = [
  [-20, 3.2], [3, 3.2], [12, 4.5], [50, 5.5], [70, 9], [80, 10.5], [97, 12], [146, 14], [166, 24], [320, 30],
];
// How far the side terrain sits below the feature (the jump is built up out of snow).
const SIDE_DEPTH: [number, number][] = [
  [-20, 9], [3, 9], [14, 4], [48, 2.5], [70, 6], [84, 8], [100, 6], [130, 3], [152, 1], [166, 0], [320, 0],
];

const LINE_HALF_W: [number, number][] = [
  ...HALF_W.filter(k => k[0] <= 97), [148, 14], [170, 10], [182, 9], [222, 9], [230, 9.5], [240, 10.5], [257, 12], [308, 14], [330, 10],
];
const LINE_SIDE_DEPTH: [number, number][] = [
  ...SIDE_DEPTH.filter(k => k[0] <= 100), [150, 4], [170, 3], [214, 3], [230, 6], [244, 8], [260, 6], [310, 4], [330, 3],
];

export function halfWidth(z: number) { return COURSE.kind === 'line' ? lerpKeys(LINE_HALF_W, foldLine(z)) : lerpKeys(HALF_W, z); }
export function sideDepth(z: number) { return COURSE.kind === 'line' ? lerpKeys(LINE_SIDE_DEPTH, foldLine(z)) : lerpKeys(SIDE_DEPTH, z); }

/** Snow height anywhere in the venue. */
export function groundY(x: number, z: number): number {
  const h = profileY(z);
  const hw = halfWidth(z);
  const ax = Math.abs(x);
  if (ax <= hw) return h;
  const over = ax - hw;
  // Rounded shoulder, then a steep built-up wall down to the natural terrain.
  const shoulder = over < 1.2 ? (over * over) / 2.4 * 0.9 : 0.54 + (over - 1.2) * 1.35;
  const wall = h - shoulder;
  const floor = h - sideDepth(z) - Math.max(0, over - 14) * 0.05;
  let y = Math.max(wall, floor);
  // Outrun spectator banks rise up on the sides.
  if (z > 152 && COURSE.kind === 'jam') {
    const bank = Math.max(0, ax - 32) * 0.35 * Math.min(1, (z - 152) / 20);
    y = Math.max(y, h + bank);
  }
  return y;
}

/** Surface normal (not normalised by callers — returned unit length). */
export function groundNormal(x: number, z: number, out: { x: number; y: number; z: number }) {
  const e = 0.15;
  const dx = (groundY(x + e, z) - groundY(x - e, z)) / (2 * e);
  const dz = (groundY(x, z + e) - groundY(x, z - e)) / (2 * e);
  const l = Math.hypot(dx, 1, dz);
  out.x = -dx / l; out.y = 1 / l; out.z = -dz / l;
  return out;
}

export function isOnFeature(x: number, z: number) {
  return Math.abs(x) <= halfWidth(z) + 0.6;
}

export type Zone = 'inrun' | 'deck' | 'knuckle' | 'landing' | 'flat' | 'side';
export function zoneAt(x: number, z: number): Zone {
  if (!isOnFeature(x, z)) return 'side';
  if (z < COURSE.deckStartZ) return 'inrun';
  if (z < COURSE.knuckleZ - 1) return 'deck';
  if (z < COURSE.landingStartZ + 2) return 'knuckle';
  if (z < COURSE.landingEndZ + 4) return 'landing';
  return 'flat';
}
