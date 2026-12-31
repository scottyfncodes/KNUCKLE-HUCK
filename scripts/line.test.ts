/** Headless checks for FULL SEND: the endless course, the ride down it and the rules. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { RunSim, type RunEvent } from '../src/game/run';
import { COURSE, LINE, LOCAL, halfWidth, profileY, slopeAt, useCourse } from '../src/physics/course';
import { PILOT_TRICKS, autopilot, type PilotTrick } from '../src/game/autopilot';
import { CALLS, HUCKS_PER_STAGE, LineGame, MAX_CHAIN, MAX_LIVES, stageAt } from '../src/game/line';
import { BOARDS } from '../src/data/gear';
import type { InputState } from '../src/input/input';
import { commitToMemory, newSessionMemory, scoreRun, type RunScore } from '../src/scoring/scoring';
import type { GrabId } from '../src/tricks/tricks';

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

/** Rides `knuckles` of FULL SEND with a scripted trick list through the real physics and scoring. The rider never bails, so this shows what the rules reward. */
function send(tricks: PilotTrick[], seed = 1, knuckles = 20) {
  useCourse('line', seed);
  const sim = new RunSim(BOARDS[0].stats, 1, { wind: 0, snowSpeed: 1 }, true), inp = input(), g = new LineGame(seed), mem = newSessionMemory();
  let repeats = 0;
  sim.drop();
  for (let i = 0; i < 120 * 600 && g.attempts < knuckles; i++) {
    autopilot(sim, tricks[g.attempts % tricks.length], inp);
    sim.step(1 / 120, inp);
    for (const e of sim.events.splice(0)) {
      assert.notEqual(e.type, 'crash');
      if (e.type !== 'land') continue;
      const s = scoreRun(sim.result.trick!, sim.result.landing!, sim.result.pop, sim.result.height, mem, 0);
      if (g.land(s).repeat) repeats++;
      commitToMemory(mem, s);
    }
  }
  return { score: g.score, repeats, chain: g.bestChain, calls: g.calls };
}
const T = (spin: number, flip: number, grab: GrabId | null): PilotTrick => ({ spin, flip, grab });

const score = (sig: string, o: { grade?: string; grabs?: string[]; spin?: number; flips?: number } = {}) => ({
  total: 1000, landing: { grade: o.grade ?? 'clean' },
  trick: { signature: sig, rotation: sig, name: sig, spinDeg: o.spin ?? 180, flips: o.flips ?? 0, flipDir: o.flips ? 'back' : null, offAxis: false, late: false, maxTweak: 0, hop: null, grabs: (o.grabs ?? []).map(id => ({ id })) },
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
  assert.equal(g.land(score('a')).points, 1500);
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
  assert.ok(r.callHit); assert.equal(r.points, 3000); assert.equal(g.chain, 3);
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
  let cats = 0;
  for (let seed = 1; seed < 40; seed++) {
    const g = new LineGame(seed);
    for (let n = 1; n < 40; n++) {
      g.land(score(`t${n}`));
      const list = g.spawn(n), letter = list.find(p => p.kind === 'letter'), cat = list.find(p => p.kind === 'cat');
      if (letter && cat) assert.ok(Math.abs(letter.x - cat.x) >= 5);
      if (cat) cats++;
      if (letter) assert.deepEqual(g.touch(letter.x, letter.z, 0).map(p => p.kind).filter(k => k === 'cat'), []);
    }
  }
  assert.ok(cats > 100, `${cats} snowcats`);
});

test('every stage is at least as hard as the one before', () => {
  for (let i = 1; i < 16; i++) {
    const a = stageAt((i - 1) * HUCKS_PER_STAGE), b = stageAt(i * HUCKS_PER_STAGE);
    assert.ok(b.deck >= a.deck && b.pace >= a.pace && b.tier >= a.tier && b.cats >= a.cats, `stage ${i + 1}`);
    assert.ok(b.deck < 1);
  }
});

test('the judges go by rotation: grab, direction and stance do not make it a new trick', () => {
  const g = new LineGame(1);
  const seen: string[] = [];
  for (const [spin, grab] of [[540, 'melon'], [-540, 'indy'], [540, null], [360, 'melon'], [720, 'melon'], [540, 'melon']] as const) {
    const sim = new RunSim(BOARDS[0].stats, 1, { wind: 0, snowSpeed: 1 }, true), inp = input();
    useCourse('line', 1); sim.drop();
    while (!sim.events.some(e => e.type === 'land')) { autopilot(sim, T(spin, 0, grab), inp); sim.step(1 / 120, inp); }
    const s = scoreRun(sim.result.trick!, sim.result.landing!, sim.result.pop, sim.result.height, newSessionMemory(), 0);
    const r = g.land(s);
    seen.push(r.repeat ? 'repeat' : r.fresh ? 'fresh' : 'known');
  }
  assert.deepEqual(seen, ['fresh', 'repeat', 'repeat', 'fresh', 'fresh', 'known']);
});

test('variety beats a specialist, a specialist beats one trick on repeat, and a grab is always worth doing', () => {
  const grabs: GrabId[] = ['melon', 'indy', 'mute', 'stalefish'];
  const swap = send(grabs.map(g => T(540, -1, g))), bare = send([T(540, -1, null)]), one = send([T(540, -1, 'melon')]);
  const sides = send([T(540, -1, 'melon'), T(540, -1, 'melon'), T(-540, -1, 'indy'), T(-540, -1, 'indy')]);
  const two = send([T(540, -1, 'melon'), T(720, 0, 'mute')]);
  const learner = send([T(360, 0, 'indy'), T(0, -1, 'melon'), T(0, 0, 'method')]), rut = send([T(360, 0, 'indy')]);
  const spins = send([T(360, 0, 'indy'), T(540, 0, 'melon'), T(720, 0, 'mute'), T(900, 0, 'indy')]);
  const corks = send([T(360, -1, 'mute'), T(540, -1, 'melon'), T(720, -1, 'indy')]);
  const styler = send([T(0, 0, 'method'), T(0, 0, 'nose'), T(0, 0, 'indy'), T(0, 0, 'tail')]);
  const varied = send([T(540, -1, 'melon'), T(720, 0, 'mute'), T(360, -1, 'indy'), T(900, 0, 'melon'), T(720, -1, 'stalefish'), T(0, -2, 'indy')]);
  const own = send(PILOT_TRICKS);
  const table = JSON.stringify({ swap, bare, one, sides, two, learner, rut, spins, corks, styler, varied, own });
  // the same rotation is a repeat however it is dressed up, and so is swapping between two
  for (const r of [swap, one, sides]) assert.equal(r.repeats, 19, table);
  assert.equal(two.repeats, 18, table);
  // three rotations are enough to never be told off, and no honest style is
  for (const r of [learner, spins, corks, styler, varied, own]) assert.equal(r.repeats, 0, table);
  for (const r of [spins, corks, own]) assert.ok(r.score > 1.5 * Math.max(swap.score, one.score, sides.score, two.score), table);
  // easy tricks mixed up beat the one hard trick, so trying things is never the losing choice
  assert.ok(learner.score > swap.score && learner.score > 2.5 * rut.score, table);
  assert.ok(varied.score > 1.15 * corks.score, table);
  // grabs: a big part of the score, and a new one is worth more than the same one
  assert.ok(one.score > 1.3 * bare.score && swap.score > one.score, table);
});

test('the judges hold a basic until it is landed, and never step up from one that is missed', () => {
  for (let seed = 1; seed < 20; seed++) {
    const g = new LineGame(seed);
    for (let i = 0; i < 12; i++) { assert.equal(g.call.id, 'grab'); assert.equal(g.coaching, i > 0); g.land(score('', { spin: 0 })); }
    assert.equal(g.stage.index, 0, 'the mountain waits too');
    g.land(score('x', { spin: 0, grabs: ['indy'] }));
    const asked: string[] = [];
    for (let i = 0; i < 12; i++) { asked.push(g.call.id); g.land(score(`y${i}`, { spin: 180, grabs: ['indy'] })); }
    // held, with a breather every fourth knuckle that is something this rider has already landed
    assert.deepEqual(asked, asked.map((_, i) => i % 4 === 3 ? 'grab' : 'spin360'));
  }
});

test('a rider who already has the basics is not walked through them', () => {
  for (let seed = 1; seed < 20; seed++) {
    const g = new LineGame(seed);
    g.land(score('cork 540', { spin: 540, flips: 1, grabs: ['method'] }));
    const first = g.call.id;
    assert.equal(g.coaching, false);
    g.land(score('straight', { spin: 0, grade: 'sketchy' }));
    assert.notEqual(g.call.id, first, 'nothing is being held');
  }
});

test('the bigger version of a trick is only called after the smaller one has been landed', () => {
  const steps: Record<string, string> = { spin1080: 'spin720', three: 'twograbs', corkgrab: 'cork' };
  for (let seed = 1; seed < 40; seed++) {
    const g = new LineGame(seed);
    g.land(score('a', { spin: 360, flips: 0, grabs: ['method'] }));
    g.land(score('b', { spin: 0, flips: 1 }));
    // this rider never lands a 720, a cork or a second grab
    for (let i = 0; i < 40; i++) { assert.ok(!(g.call.id in steps), `${g.call.id} at knuckle ${i + 3}`); g.land(score(`c${i}`, { spin: 180 })); }
    assert.ok(g.stage.index >= 8);
  }
});

test('stages keep their pace for a rider who lands tricks, and wait for one who does not', () => {
  const able = new LineGame(1), lost = new LineGame(1);
  for (let i = 1; i <= 12; i++) {
    able.land(score(`t${i}`)); lost.pass(i);
    assert.equal(able.stage.index, Math.floor(i / HUCKS_PER_STAGE));
    assert.equal(lost.stage.index, 0);
  }
  lost.land(score('a')); assert.equal(lost.stage.index, 0);
  assert.ok(lost.land(score('b')).stageUp);
});
