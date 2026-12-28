/** A scripted rider for the endless line: the menu's attract mode, ?bot= visual tests and the headless checks. */
import { LOCAL, COURSE } from '../physics/course';
import type { InputState } from '../input/input';
import type { GrabId } from '../tricks/tricks';
import type { RunSim } from './run';

export interface PilotTrick { spin: number; flip: number; grab: GrabId | null; tweak?: boolean; hopSpin?: boolean; late?: boolean }

export const PILOT_TRICKS: PilotTrick[] = [
  { spin: -540, flip: 0, grab: 'melon' },
  { spin: 360, flip: -1, grab: 'indy' },
  { spin: 0, flip: 0, grab: 'method', tweak: true },
  { spin: 720, flip: 0, grab: 'mute', hopSpin: true },
  { spin: 0, flip: -1, grab: 'stalefish' },
  { spin: 180, flip: 0, grab: 'nose', late: true },
];

/** Writes the pilot's inputs for this tick into `inp`. `slop` shifts the huck release in metres. */
export function autopilot(run: RunSim, trick: PilotTrick, inp: InputState, targetX = 0, slop = 0) {
  const z = run.phys.pos.z - COURSE.offset;
  inp.x = inp.y = inp.tweak = 0; inp.grab = null; inp.pop = false;
  if (run.hopAir) { inp.x = trick.hopSpin ? -1 : 0; return; }
  if (run.phase === 'ride') {
    if (z < LOCAL.deckStartZ) {
      const want = Math.max(-0.45, Math.min(0.45, (targetX - run.phys.pos.x) * 0.12));
      inp.x = Math.max(-1, Math.min(1, -(want - run.phys.heading) * 4));
      if (Math.abs(inp.x) < 0.05) inp.x = 0;
    }
    inp.pop = (z > LOCAL.hopZ - 0.4 && z < LOCAL.hopZ + 0.6) || (z > 79.5 && z < LOCAL.knuckleZ + slop);
    return;
  }
  if (!run.airborne) return;
  const t = run.tricks.airTime, tr = run.tricks;
  const start = trick.late ? 1.7 : 0;
  if (t >= start && trick.spin && Math.abs(tr.spin) < Math.abs(trick.spin) - 130) inp.x = -Math.sign(trick.spin);
  if (t >= start && trick.flip && Math.abs(tr.flip) < Math.abs(trick.flip) * 360 - 170) inp.y = Math.sign(trick.flip);
  const letGo = run.phys.vel.y < 0 && run.phys.pos.y - run.landingPoint.y < 9;
  if (trick.grab && t > 0.3 && !letGo) { inp.grab = trick.grab; inp.tweak = trick.tweak && t > 0.6 ? 1 : 0; }
}
