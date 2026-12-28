/** Headless checks for FULL SEND: the endless course, the ride down it and the rules. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RunSim, type RunEvent } from '../src/game/run';
import { COURSE, LINE, LOCAL, halfWidth, profileY, slopeAt, useCourse } from '../src/physics/course';
import { PILOT_TRICKS, autopilot } from '../src/game/autopilot';
import { CALLS, HUCKS_PER_STAGE, LineGame, MAX_CHAIN, MAX_LIVES, stageAt } from '../src/game/line';
import { BOARDS } from '../src/data/gear';
import type { InputState } from '../src/input/input';
import type { RunScore } from '../src/scoring/scoring';

const near = (a: number, b: number, eps: number, what: string) => assert.ok(Math.abs(a - b) < eps, `${what}: ${a} vs ${b}`);
const input = () => ({ x: 0, y: 0, pop: false, grab: null, tweak: 0, switchStance: false, pause: false, retry: false, confirm: false, source: 'keys' }) as InputState;

/** Rides a line and returns what happened on each knuckle. */
function ride(board: (typeof BOARDS)[number], seconds: number, o: { mega?: boolean; slop?: number; idle?: boolean } = {}) {
  const sim = new RunSim(board.stats, 1, { wind: 0, snowSpeed: 1 }, true), inp = input();
  sim.drop();
  const log: RunEvent[] = [];
  let n = 0;
  for (let i = 0; i < 120 * seconds; i++) {
    if (!o.idle) autopilot(sim, PILOT_TRICKS[n % PILOT_TRICKS.length], inp, 0, o.slop);
    sim.phys.mega = !!o.mega;
    sim.step(1 / 120, inp);
    for (const e of sim.events.splice(0)) { log.push(e); if (e.type === 'land' || e.type === 'crash') n++; }
  }
  return { sim, log };
}

const score = (sig: string, o: { grade?: string; grabs?: string[]; spin?: number } = {}) => ({
  total: 1000, landing: { grade: o.grade ?? 'clean' },
  trick: { signature: sig, name: sig, spinDeg: o.spin ?? 180, flips: 0, flipDir: null, offAxis: false, late: false, maxTweak: 0, hop: null, grabs: (o.grabs ?? []).map(id => ({ id })) },
}) as unknown as RunScore;

test('the endless course repeats seamlessly and always runs downhill', () => {
  useCourse('line', 3);
  const drop = profileY(LINE.start) - profileY(LINE.start + LINE.period);
  assert.ok(drop > 20, `drop per knuckle ${drop}`);
  for (let z = LINE.start; z < LINE.start + LINE.period; z += 0.5) {
    near(profileY(z) - profileY(z + LINE.period), drop, 1e-3, `height at ${z}`);
    near(halfWidth(z), halfWidth(z + LINE.period), 1e-6, `width at ${z}`);
    near(profileY(z), profileY(z + 0.01), 0.02, `step at ${z}`);
  }
  const seam = LINE.start + LINE.period;
  near(slopeAt(seam - 0.01), slopeAt(seam + 0.01), 0.02, 'slope across the seam');
});

test('coming back to the jam restores its course', () => {
  useCourse('line', 5); useCourse('jam');
  assert.equal(COURSE.knuckleZ, LOCAL.knuckleZ);
  assert.equal(COURSE.offset, 0);
});

for (const board of BOARDS) test(`${board.id}: good hucks land clean on every knuckle, mega or not`, () => {
  for (const mega of [false, true]) for (const slop of [-2.5, 0, 2]) {
    const { log } = ride(board, 45, { mega, slop });
    const what = `${mega ? 'mega ' : ''}slop ${slop}`;
    const crash = log.find(e => e.type === 'crash');
    assert.ok(!crash, `${what}: ${JSON.stringify(crash)}`);
    const lands = log.flatMap(e => e.type === 'land' ? [e.landing.grade] : []);
    assert.ok(lands.length >= 3, `${what}: ${lands.length} landings`);
    assert.ok(lands.every(g => g === 'stomped' || g === 'clean'), `${what}: ${lands}`);
  }
});

test('hands off the controls the rider still flows to the next knuckle', () => {
  const { sim, log } = ride(BOARDS[0], 60, { idle: true });
  assert.ok(sim.knuckle >= 3, `reached knuckle ${sim.knuckle}`);
  assert.ok(!log.some(e => e.type === 'crash'));
});

test('a slam respawns the rider, and the last one ends the run', () => {
  const { sim } = ride(BOARDS[0], 2, { idle: true }), inp = input();
  const run = (s: number) => { for (let i = 0; i < s * 120; i++) sim.step(1 / 120, inp); return sim.events.splice(0).map(e => e.type); };
  sim.slam('test');
  const first = run(2);
  assert.ok(first.includes('respawn') && !first.includes('done'), first.join());
  assert.equal(sim.phase, 'ride');
  sim.lastLife = true;
  sim.slam('test');
  const last = run(4);
  assert.ok(last.includes('done') && !last.includes('respawn'), last.join());
});

test('fresh clean tricks grow the chain; sketchy and repeated ones do not', () => {
  const g = new LineGame(1);
  g.call = CALLS.find(c => c.id === 'spin1080')!;
  assert.equal(g.land(score('a')).points, 1000);
  assert.equal(g.chain, 2);
  g.call = CALLS.find(c => c.id === 'spin1080')!;
  const again = g.land(score('a'));
  assert.ok(again.repeat); assert.equal(again.points, 1000); assert.equal(g.chain, 2);
  g.call = CALLS.find(c => c.id === 'spin1080')!;
  g.land(score('b', { grade: 'sketchy' }));
  assert.equal(g.chain, 2);
});

test('hitting the judges’ call doubles the points and adds a link', () => {
  const g = new LineGame(1);
  const r = g.land(score('grab', { grabs: ['indy'] }));
  assert.ok(r.callHit); assert.equal(r.points, 2000); assert.equal(g.chain, 3);
});

test('the chain is capped', () => {
  const g = new LineGame(1);
  for (let i = 0; i < 30; i++) g.land(score(`t${i}`));
  assert.equal(g.chain, MAX_CHAIN);
});

test('three bails end the line, and each one drops the chain', () => {
  const g = new LineGame(1);
  g.land(score('a')); g.bail(true);
  assert.equal(g.chain, 1); assert.equal(g.over, false);
  g.bail(false); g.bail(false);
  assert.ok(g.over);
});

test('rolling over a knuckle without a huck costs the chain, once', () => {
  const g = new LineGame(1);
  g.land(score('a'));
  assert.equal(g.pass(1).rolled, false);
  const r = g.pass(2);
  assert.ok(r.rolled); assert.equal(r.chainLost, 2); assert.equal(g.chain, 1);
  assert.equal(g.pass(2).rolled, false);
});

test('spelling HUCK gives a life back, or points when lives are full', () => {
  const g = new LineGame(1);
  const spell = () => [0, 1, 2, 3].map(i => g.collect(i))[3];
  assert.ok(!spell().life);
  g.bail(false);
  assert.ok(spell().life);
  assert.equal(g.lives, MAX_LIVES);
  assert.deepEqual(g.letters, [false, false, false, false]);
});

test('a snowcat never blocks the letter, and a letter is always reachable', () => {
  for (let seed = 1; seed < 40; seed++) {
    const g = new LineGame(seed);
    for (let n = 1; n < 40; n++) {
      const list = g.spawn(n), letter = list.find(p => p.kind === 'letter'), cat = list.find(p => p.kind === 'cat');
      if (letter && cat) assert.ok(Math.abs(letter.x - cat.x) >= 5);
      if (letter) assert.deepEqual(g.touch(letter.x, letter.z, 0).map(p => p.kind).filter(k => k === 'cat'), []);
    }
  }
});

test('every stage is at least as hard as the one before', () => {
  for (let i = 1; i < 16; i++) {
    const a = stageAt((i - 1) * HUCKS_PER_STAGE), b = stageAt(i * HUCKS_PER_STAGE);
    assert.ok(b.deck >= a.deck && b.pace >= a.pace && b.tier >= a.tier && b.cats >= a.cats, `stage ${i + 1}`);
    assert.ok(b.deck < 1);
  }
});
