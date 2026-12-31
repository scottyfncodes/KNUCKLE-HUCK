/**
 * Rules of FULL SEND, the endless line: lives, chain, stages, judges' calls and
 * what is standing on each approach. Pure logic with no rendering, so the
 * headless tests can play it.
 */
import { LINE } from '../physics/course';
import { rng } from '../render/textures';
import type { RunScore } from '../scoring/scoring';
import type { GrabId } from '../tricks/tricks';

export type MoodId = 'day' | 'gold' | 'dusk' | 'night' | 'storm';

export interface Stage {
  name: string; mood: MoodId;
  /** Time scale on the deck: the timing windows get faster every stage. */
  deck: number;
  /** Time scale everywhere else. */
  pace: number;
  /** Hardest tier of call the judges will make. */
  tier: number;
  /** Chance of a snowcat parked on an approach. */
  cats: number;
}

export const HUCKS_PER_STAGE = 4;
export const MAX_LIVES = 3;
export const MAX_CHAIN = 10;
/** Clean tricks it takes to show you can ride a stage's timing: until then the mountain waits. */
export const STAGE_TRICKS = 2;
/** The first calls in the list teach the controls. After this many misses in a row the judges offer a breather. */
const BASICS = 4, PATIENCE = 3;
/** How long the judges remember a rotation: seen in the last REPEAT it pays half, not seen in the last FRESH it pays extra. */
const REPEAT = 2, FRESH = 5;

const STAGES: Stage[] = [
  { name: 'Bluebird', mood: 'day', deck: 0.4, pace: 1.0, tier: 0, cats: 0 },
  { name: 'Golden Hour', mood: 'gold', deck: 0.48, pace: 1.05, tier: 1, cats: 0.5 },
  { name: 'Last Chair', mood: 'dusk', deck: 0.56, pace: 1.1, tier: 2, cats: 0.75 },
  { name: 'Night Session', mood: 'night', deck: 0.64, pace: 1.15, tier: 3, cats: 1 },
  { name: 'Whiteout', mood: 'storm', deck: 0.72, pace: 1.2, tier: 3, cats: 1 },
];

export function stageAt(huck: number): Stage & { index: number } {
  const index = Math.floor(huck / HUCKS_PER_STAGE);
  const s = STAGES[index % STAGES.length], lap = Math.floor(index / STAGES.length);
  if (!lap) return { ...s, index };
  // second time down the mountain everything is as hard as it gets, and a bit faster still
  return { ...s, index, name: `${s.name} ${'I'.repeat(Math.min(3, lap + 1))}`, tier: 3, cats: 1, deck: Math.min(0.9, 0.72 + lap * 0.06), pace: Math.min(1.35, 1.2 + lap * 0.05) };
}

export interface Call {
  id: string; label: string; tier: number;
  /** The easier version of the same thing, which the rider has to have landed first. */
  after?: string;
  /** How to do it, per control scheme. */
  touch: string; keys: string;
  test: (s: RunScore) => boolean;
}

const has = (s: RunScore, g: GrabId) => s.trick.grabs.some(x => x.id === g);
const grabs = (s: RunScore) => new Set(s.trick.grabs.map(g => g.id)).size;

export const CALLS: Call[] = [
  { id: 'grab', label: 'Any grab', tier: 0, touch: 'Hold anywhere on the grab wheel', keys: 'Hold J in the air', test: s => grabs(s) >= 1 },
  { id: 'spin360', label: 'Spin a 360', tier: 0, touch: 'Stick left or right in the air', keys: 'Hold ← or → in the air', test: s => s.trick.spinDeg >= 360 },
  { id: 'method', label: 'Method', tier: 0, touch: 'Grab wheel: right side', keys: 'Hold P in the air', test: s => has(s, 'method') },
  { id: 'backflip', label: 'Backflip', tier: 0, touch: 'Pull the stick down in the air', keys: 'Hold ↓ in the air', test: s => s.trick.flips >= 1 && s.trick.flipDir === 'back' },
  { id: 'nose', label: 'Nose grab', tier: 0, touch: 'Grab wheel: top', keys: 'Hold I in the air', test: s => has(s, 'nose') },
  { id: 'spin720', label: '720 or bigger', tier: 1, touch: 'Hold the stick sideways longer', keys: 'Hold ← or → longer', test: s => s.trick.spinDeg >= 720 },
  { id: 'twograbs', label: 'Two grabs', tier: 1, touch: 'Slide around the grab wheel', keys: 'J, then K', test: s => grabs(s) >= 2 },
  { id: 'hop180', label: 'Hop 180', tier: 1, touch: 'Stick sideways as you hop', keys: 'Hold ← or → as you hop', test: s => s.trick.hop?.spin === 180 },
  { id: 'tail', label: 'Tail grab', tier: 1, touch: 'Grab wheel: bottom', keys: 'Hold K in the air', test: s => has(s, 'tail') },
  { id: 'stomp', label: 'Stomp it', tier: 1, touch: 'Let go of everything early', keys: 'Let go of everything early', test: s => s.landing.grade === 'stomped' },
  { id: 'cork', label: 'Go off-axis', tier: 2, touch: 'Push the stick diagonally', keys: '← or → with ↑ or ↓', test: s => s.trick.offAxis },
  { id: 'tweak', label: 'Tweak it', tier: 2, touch: 'Drag past the wheel’s rim', keys: 'Grab with Shift held', test: s => s.trick.maxTweak > 0.65 },
  { id: 'late', label: 'Late spin', tier: 2, touch: 'Wait for the top, then spin', keys: 'Wait for the top, then spin', test: s => s.trick.late },
  { id: 'front', label: 'Frontflip + grab', tier: 2, touch: 'Stick up, hold the wheel', keys: '↑, then J', test: s => s.trick.flipDir === 'front' && grabs(s) >= 1 },
  { id: 'spin1080', label: '1080 or bigger', tier: 3, after: 'spin720', touch: 'Spin right off the knuckle', keys: 'Spin right off the knuckle', test: s => s.trick.spinDeg >= 1080 },
  { id: 'double', label: 'Double flip', tier: 3, touch: 'Hold the stick down off the knuckle', keys: 'Hold ↓ off the knuckle', test: s => s.trick.flips >= 2 },
  { id: 'three', label: 'Three grabs', tier: 3, after: 'twograbs', touch: 'Slide right around the wheel', keys: 'J, then K, then L', test: s => grabs(s) >= 3 },
  { id: 'corkgrab', label: 'Cork 540 + grab', tier: 3, after: 'cork', touch: 'Diagonal stick, hold the wheel', keys: '← and ↓, then J', test: s => s.trick.offAxis && s.trick.spinDeg >= 540 && grabs(s) >= 1 },
];

export type PickupKind = 'letter' | 'snowman' | 'cat';
export interface Pickup { kind: PickupKind; x: number; z: number; letter?: number; taken: boolean }

export const WORD = 'HUCK';
const LANES = [-5, 0, 5];

export interface Landed {
  points: number; chainUsed: number; chain: number; callHit: boolean; repeat: boolean; fresh: boolean; stageUp: boolean;
}

export class LineGame {
  lives = MAX_LIVES;
  chain = 1; bestChain = 1;
  score = 0;
  hucks = 0;          // tricks landed
  attempts = 0;       // knuckles used up, landed or not
  snowmen = 0; calls = 0;
  letters = [false, false, false, false];
  best: { name: string; points: number } | null = null;
  call: Call;
  pickups: Pickup[] = [];
  private recent: string[] = [];
  private asked: string[] = [];
  /** Every call the rider has shown they can do this run, asked for or not. */
  private shown = new Set<string>();
  /** Knuckles that counted towards the stages, and the clean tricks landed in this one. */
  private climb = 0;
  private proven = 0;
  private R: () => number;

  constructor(seed: number) {
    this.R = rng(seed);
    this.call = CALLS[0];
    this.asked.push(this.call.id);
  }

  get stage() { return stageAt(this.climb); }
  /** The judges have asked for this before and are still waiting: time to say how it is done. */
  get coaching() { return !this.shown.has(this.call.id) && this.asked.indexOf(this.call.id) < this.asked.length - 1; }
  get over() { return this.lives <= 0; }

  /** What stands on the approach to knuckle n (n >= 1). */
  spawn(n: number, riderZ = -Infinity): Pickup[] {
    const R = this.R, z0 = LINE.start + (n - 1) * LINE.period;
    const out: Pickup[] = [];
    const lane = Math.floor(R() * 3);
    const next = this.letters.findIndex((got, i) => !got && !this.pickups.some(p => !p.taken && p.z > riderZ && p.letter === i));
    if (next >= 0) out.push({ kind: 'letter', x: LANES[lane], z: z0 + 36, letter: next, taken: false });
    if (R() < this.stage.cats) {
      // never in the letter's lane: there is always a clean line through
      const other = LANES.filter((_, i) => i !== lane);
      out.push({ kind: 'cat', x: other[Math.floor(R() * other.length)], z: z0 + 33, taken: false });
    }
    const men = 1 + Math.floor(R() * 3);
    const men0 = LANES[Math.floor(R() * 3)];
    for (let i = 0; i < men; i++) out.push({ kind: 'snowman', x: men0 + (i - (men - 1) / 2) * 1.7, z: z0 + 20 + i * 1.6, taken: false });
    this.pickups = this.pickups.filter(p => p.z > z0 - LINE.period).concat(out);
    return out;
  }

  /** Anything the rider just rode through. */
  touch(x: number, z: number, height: number): Pickup[] {
    const hit: Pickup[] = [];
    for (const p of this.pickups) {
      if (p.taken || Math.abs(p.z - z) > (p.kind === 'cat' ? 2.6 : 1.3)) continue;
      const reach = p.kind === 'letter' ? 2.1 : p.kind === 'cat' ? 1.7 : 1.15;
      if (Math.abs(p.x - x) > reach || height > (p.kind === 'cat' ? 2.4 : 3)) continue;
      p.taken = true; hit.push(p);
    }
    return hit;
  }

  /** Returns true when the word is complete. The reward is a life, or points when lives are full. */
  collect(letter: number): { word: boolean; life: boolean; points: number } {
    this.letters[letter] = true;
    if (!this.letters.every(Boolean)) { this.score += 500; return { word: false, life: false, points: 500 }; }
    this.letters = [false, false, false, false];
    const life = this.lives < MAX_LIVES;
    if (life) this.lives++;
    const points = life ? 0 : 15000;
    this.score += points;
    return { word: true, life, points };
  }

  smash() { this.snowmen++; const pts = 250 * this.chain; this.score += pts; return pts; }

  /** What the judges make of a rotation right now. A different grab does not make it a different trick. */
  seen(rotation: string): 'repeat' | 'fresh' | null {
    if (!rotation) return null;
    return this.recent.slice(-REPEAT).includes(rotation) ? 'repeat' : this.recent.slice(-FRESH).includes(rotation) ? null : 'fresh';
  }

  land(s: RunScore): Landed {
    const trick = s.trick, sketchy = s.landing.grade === 'sketchy';
    const plain = !trick.rotation, seen = this.seen(trick.rotation);
    const repeat = seen === 'repeat', fresh = seen === 'fresh';
    const callHit = this.call.test(s);
    const chainUsed = this.chain;
    const points = Math.round(s.total * chainUsed * (callHit ? 2 : 1) * (repeat ? 0.5 : fresh ? 1.5 : 1));
    this.score += points;
    this.recent.push(trick.rotation);
    for (const c of CALLS) if (c.test(s)) this.shown.add(c.id);
    if (!sketchy && !plain) this.proven++;
    if (!this.best || points > this.best.points) this.best = { name: trick.name, points };
    // the chain grows on clean, fresh tricks; hitting the call is worth an extra link
    if (!sketchy && !plain && !repeat) this.chain++;
    if (callHit) { this.chain++; this.calls++; }
    this.chain = Math.min(MAX_CHAIN, this.chain);
    this.bestChain = Math.max(this.bestChain, this.chain);
    this.hucks++;
    return { points, chainUsed, chain: this.chain, callHit, repeat, fresh, stageUp: this.advance() };
  }

  /** A bail: a life and the chain are gone. `onKnuckle`: the bail used up a knuckle. */
  bail(onKnuckle: boolean): { stageUp: boolean } {
    this.lives--; this.chain = 1;
    return { stageUp: onKnuckle ? this.advance() : false };
  }

  /** Knuckle n is behind the rider. Rolling over it without a huck uses it up and drops the chain. */
  pass(n: number): { rolled: boolean; chainLost: number; stageUp: boolean } {
    if (this.attempts >= n) return { rolled: false, chainLost: 0, stageUp: false };
    const chainLost = this.chain;
    this.chain = 1;
    return { rolled: true, chainLost, stageUp: this.advance() };
  }

  private advance() {
    const before = this.stage.index;
    this.attempts++;
    // the last knuckle of a stage repeats until the rider has shown they can ride at this speed
    if ((this.climb + 1) % HUCKS_PER_STAGE || this.proven >= STAGE_TRICKS) this.climb++;
    const stageUp = this.stage.index !== before;
    if (stageUp) this.proven = 0;
    this.nextCall();
    return stageUp;
  }

  private nextCall() {
    const top = this.stage.tier, R = this.R, draw = (from: Call[]) => from[Math.floor(R() * from.length)];
    // new riders are walked through grab, spin, method, flip, and each one stays up until it has been landed
    const basic = CALLS.slice(0, BASICS).find(c => !this.shown.has(c.id));
    if (basic) {
      const known = CALLS.filter(c => c.tier <= top && this.shown.has(c.id));
      // stuck on it: a breather with something they can already do, then back to it
      const stuck = this.asked.length >= PATIENCE && this.asked.slice(-PATIENCE).every(id => id === basic.id);
      this.call = stuck && known.length ? draw(known) : basic;
    } else this.call = draw(CALLS.filter(c => c.tier <= top && c.tier >= top - 1 && (!c.after || this.shown.has(c.after)) && !this.asked.slice(-4).includes(c.id)));
    this.asked.push(this.call.id);
  }
}
