/**
 * Game orchestrator: owns the renderer and all systems, runs the fixed-step
 * simulation, and drives modes (Jam, Score Attack, Challenges, Free Ride,
 * Daily Huck, and FULL SEND, the endless line), results, replays and persistence.
 */
import * as THREE from 'three';
import { COURSE, LOCAL, groundY, profileY, useCourse } from '../physics/course';
import { RunSim, sampleFrames, PHASE_FROM_CODE, type Frame } from './run';
import { RiderModel, defaultPose } from '../render/riderModel';
import { buildVenue, type Venue } from '../render/environment';
import { LineVenue } from '../render/lineVenue';
import { Atmosphere } from '../render/atmosphere';
import { CameraRig, REPLAY_ANGLES, type CamMode } from '../render/camera';
import { LandingMarker, Particles, Ribbon } from '../render/effects';
import { Input, type InputState } from '../input/input';
import { AudioEngine, LINES, pick } from '../audio/audio';
import { Hud } from '../ui/hud';
import { Screens, fmt, ordinal } from '../ui/screens';
import { commitToMemory, newSessionMemory, scoreRun, sickTier, type RunScore, type SessionMemory } from '../scoring/scoring';
import { BOARDS, effectiveStats, levelForXp, type Loadout } from '../data/gear';
import { CHALLENGES, RIVALS, SCORE_ATTACK, challengeById } from '../data/challenges';
import { loadSave, newlyUnlocked, writeSave, defaultSave, type SaveData } from '../state/save';
import { GRAB_NAME, type GrabId } from '../tricks/tricks';
import { rng } from '../render/textures';
import type { Conditions } from '../physics/rider';
import { LineGame, type MoodId } from './line';
import { PILOT_TRICKS, autopilot } from './autopilot';

type Mode = 'line' | 'jam' | 'attack' | 'challenge' | 'free' | 'daily';
type State = 'menu' | 'garage' | 'run' | 'results' | 'replay' | 'summary' | 'paused';

interface Session {
  mode: Mode;
  attempts: number;
  attempt: number;
  results: (RunScore | null)[];
  totals: number[];
  mem: SessionMemory;
  level?: number;
  challengeId?: string;
  cond: Conditions;
  boardOverride?: string;
  bonusGrab?: GrabId;
  rivals?: { name: string; score: number }[];
  /** FULL SEND only */
  line?: LineGame;
  /** Things earned mid-run, shown when it ends. */
  news: string[];
  xp: number;
  bestClip?: Clip;
}

/** A stretch of recorded run to replay. */
interface Clip { frames: Frame[]; landing: THREE.Vector3; knuckle: number; endless: boolean }

const SIM_DT = 1 / 120;
/** Time scale on the deck ("knuckle time") and on the in-run. */
const DECK_TIME = 0.4, INRUN_TIME = 1.22;
const ATTACK_MOODS: MoodId[] = ['day', 'day', 'gold', 'dusk', 'night', 'night'];
/** Board trail colour by Sick Meter tier. */
const TRAIL = ['#2b8cff', '#a6d400', '#ff5a1f', '#ff2f86'];

export class Game {
  renderer!: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  rig = new CameraRig();
  venue!: Venue;
  line!: LineVenue;
  sky!: Atmosphere;
  private trailNose!: Ribbon; private trailTail!: Ribbon; private track!: Ribbon;
  private marker!: LandingMarker;
  rider!: RiderModel;
  particles!: Particles;
  input: Input;
  audio = new AudioEngine();
  hud: Hud;
  screens: Screens;
  save: SaveData;
  state: State = 'menu';
  session: Session | null = null;
  run: RunSim | null = null;
  sick = 0;
  private acc = 0;
  private timeScale = 1;
  private slowTimer = 0;
  private deckSlow = false;
  private huckKick = 0;
  private last = performance.now();
  private t = 0;
  private demo: { run: RunSim; inp: InputState; n: number; acc: number } | null = null;
  private pendingScore: RunScore | null = null;
  /** A full Sick Meter is waiting for the next pop. */
  private megaReady = false;
  private wiped = false;
  private pilotX = 0;
  /** ?beat=SCORE&by=NAME: a friend's score to chase. */
  readonly rival = readRival();
  private clip: Clip | null = null;
  private replay = { t: 0, end: 0, slow: true, angle: 0, ui: null as null | { setLabel(l: string): void } };
  private lastResults: (() => void) | null = null;
  private frameTimes: number[] = [];
  private pixelRatio = 1;
  private touch = false;
  private hopFx = 0;
  private lastSpinWhoosh = 0;
  private dropAnnounced = false;
  private totalFill: HTMLElement | null = null;
  private garageReturn: State = 'menu';
  private fallbackPos = new THREE.Vector3();
  /** ?bot=N drives runs with a scripted rider (used for automated visual testing). */
  private bot: number | null = (() => { const v = new URLSearchParams(location.search).get('bot'); return v === null ? null : Number(v) % PILOT_TRICKS.length; })();

  constructor() {
    this.save = loadSave();
    this.input = new Input(document.getElementById('touch')!);
    this.hud = new Hud(document.getElementById('hud')!);
    this.screens = new Screens(document.getElementById('ui')!, this.makeHost());
    this.touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    document.body.classList.toggle('no-touch', !this.touch);
    this.hud.setTouch(this.touch);
    this.audio.onCaption = t => this.hud.say(t);
    this.input.onAnyInput = () => this.audio.unlock();
  }

  async init(progress: (p: number, msg: string) => void) {
    const canvas = document.getElementById('gl') as HTMLCanvasElement;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    } catch {
      throw new Error('WebGL unavailable');
    }
    const r = this.renderer;
    r.outputColorSpace = THREE.SRGBColorSpace;
    // Neutral keeps snow white and jackets saturated where ACES greys both
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, this.save.settings.quality === 'low' ? 1 : 2);
    progress(0.3, 'Sculpting the knuckle…');
    await nextFrame();
    this.sky = new Atmosphere(this.scene);
    this.venue = buildVenue(this.scene);
    progress(0.45, 'Stacking knuckles…');
    await nextFrame();
    this.line = new LineVenue(this.scene);
    progress(0.6, 'Waxing boards…');
    await nextFrame();
    this.rider = new RiderModel(this.save.loadout);
    this.scene.add(this.rider.root);
    this.particles = new Particles(this.scene);
    this.trailNose = new Ribbon(this.scene, 70, 0.55, 0.1, TRAIL[0], 0.85);
    this.trailTail = new Ribbon(this.scene, 70, 0.55, 0.1, TRAIL[0], 0.85);
    this.track = new Ribbon(this.scene, 260, 7, 0.45, '#7fa0cc', 0.42, true);
    this.marker = new LandingMarker(this.scene);
    this.particles.scale = this.save.settings.quality === 'low' ? 0.5 : 1;
    progress(0.8, 'Warming up the crowd…');
    await nextFrame();
    this.computeSpeedBand();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 200));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this.audio.suspend(); if (this.state === 'run') this.pause(); }
      else this.audio.resume();
    });
    // unlock audio on any gesture anywhere (iOS)
    const unlock = () => { this.audio.unlock(); this.audio.applySettingsFrom(this.save.settings); this.audio.playMusic(this.state === 'run' ? 'run' : 'menu'); };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);
    window.addEventListener('touchend', unlock, { passive: true });
    this.applySettings();
    // warm up shaders
    this.rig.update(0.016, this.rider.root.position, new THREE.Vector3());
    this.venue.group.visible = this.line.group.visible = true;
    r.compile(this.scene, this.rig.cam);
    progress(1, 'Drop in!');
    this.toMenu();
    requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------------ host for screens
  private makeHost() {
    const g = this;
    return {
      get save() { return g.save; },
      get rival() { return g.rival; },
      tap: (k: 'tap' | 'back' = 'tap') => { g.audio.unlock(); g.audio.ui(k); },
      startMode: (m: Mode, arg?: number | string) => g.startSession(m, arg),
      openGarage: () => g.openGarage(),
      closeGarage: () => g.closeGarage(),
      previewLoadout: (l: Loadout) => g.rider.applyLoadout(l),
      commitLoadout: (l: Loadout) => { g.save.loadout = { ...l }; g.persist(); },
      applySettings: () => g.applySettings(),
      resetProgress: () => { const s = defaultSave(); g.save = s; g.persist(); g.rider.applyLoadout(s.loadout); },
      menu: () => g.toMenu(),
      dailyInfo: () => g.dailyInfo(),
    };
  }

  private persist() { writeSave(this.save); }

  applySettings() {
    const s = this.save.settings;
    this.audio.applySettingsFrom(s);
    this.input.leftHanded = s.leftHanded;
    (document.getElementById('touch')!).dataset.lefty = s.leftHanded ? '1' : '0';
    if (this.renderer) {
      const maxPR = s.quality === 'low' ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      this.pixelRatio = Math.min(this.pixelRatio, maxPR);
      if (s.quality === 'high') this.pixelRatio = maxPR;
      if (s.quality === 'low') this.pixelRatio = 1;
      // through the light, not the renderer: a disabled renderer leaves the last shadow stuck on the snow
      this.sky.sun.castShadow = s.quality !== 'low';
      this.particles.scale = s.quality === 'low' ? 0.5 : 1;
      this.resize();
    }
    this.persist();
  }

  private resize() {
    if (!this.renderer) return;
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.rig.resize(w, h);
  }

  // ------------------------------------------------------------------ helpers
  private stats(boardOverride?: string) {
    const l = { ...this.save.loadout };
    if (boardOverride) l.board = boardOverride;
    return effectiveStats(l);
  }

  dailyInfo() {
    const d = new Date();
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    let h = 0; for (const c of date) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const R = rng(h);
    const grabs: GrabId[] = ['indy', 'mute', 'melon', 'method', 'stalefish', 'nose', 'tail'];
    const bonusGrab = grabs[Math.floor(R() * grabs.length)];
    const wind = Math.round((R() - 0.5) * 2.4 * 10) / 10;
    const snowSpeed = Math.round((0.85 + R() * 0.3) * 100) / 100;
    const board = ['stock', 'twig', 'gun', 'grid', 'split'][Math.floor(R() * 5)];
    const windTxt = Math.abs(wind) < 0.3 ? 'calm' : `${Math.abs(wind) > 0.8 ? 'gusty ' : ''}${wind > 0 ? 'left' : 'right'}-to-${wind > 0 ? 'right' : 'left'} wind`;
    const snowTxt = snowSpeed < 0.95 ? 'fast snow' : snowSpeed > 1.05 ? 'sticky snow' : 'chalky snow';
    const rivals = RIVALS.slice(0, 5).map(r => ({ name: r.name, score: Math.round((7000 + R() * 16000) / 10) * 10 }));
    return {
      date, wind, snowSpeed, board, bonusGrab,
      title: `${GRAB_NAME[bonusGrab]} ×2 · ${snowTxt}`,
      desc: `Loaner board: ${BOARDS.find(b => b.id === board)!.name}. ${windTxt}, ${snowTxt}. ${GRAB_NAME[bonusGrab]} grabs score double style. 3 attempts, best counts.`,
      mood: (['day', 'gold', 'dusk', 'night'] as const)[h % 4],
      best: this.save.daily[date] ?? 0,
      rivals,
    };
  }

  /** Ideal approach speed band shown on the speedo, found by simulating perfect pops. */
  private computeSpeedBand() {
    const stats = this.stats();
    const okSpeeds: number[] = [];
    for (let tuck = -1; tuck <= 1.001; tuck += 0.25) {
      const sim = new RunSim(stats.board, stats.response, { wind: 0, snowSpeed: 1 });
      sim.drop();
      let deckSpeed = 0;
      const inp = blankInput();
      for (let i = 0; i < 120 * 20 && sim.phase !== 'done'; i++) {
        const z = sim.phys.pos.z;
        inp.y = z < COURSE.deckStartZ - 6 ? tuck : 0;
        inp.pop = z > COURSE.knuckleZ - 6 && z < COURSE.knuckleZ;
        if (!deckSpeed && z > COURSE.deckStartZ - 6) deckSpeed = sim.phys.speed;
        sim.step(SIM_DT, inp);
        if ((sim.phase as string) !== 'ride' && (sim.phase as string) !== 'air' && (sim.phase as string) !== 'ready') break;
      }
      const res = sim.result;
      if (res.landing && (res.landing.grade === 'clean' || res.landing.grade === 'stomped') && res.landing.zone === 'sweet') okSpeeds.push(deckSpeed * 3.6);
    }
    if (okSpeeds.length) this.hud.setBand(Math.min(...okSpeeds) - 2, Math.max(...okSpeeds) + 2);
  }

  /** Swaps between the stadium jump and the endless mountain. */
  private setVenue(kind: 'jam' | 'line', mood: MoodId, fade = 0) {
    this.venue.group.visible = kind === 'jam';
    this.line.group.visible = kind === 'line';
    this.sky.setVenue(kind === 'line');
    this.sky.setMood(mood, fade);
  }

  private clearFx() {
    this.particles.clear(); this.trailNose.clear(); this.trailTail.clear(); this.track.clear();
    this.line.clearProps();
    this.marker.update(false, this.fallbackPos, this.fallbackPos, 0, false);
  }

  // ------------------------------------------------------------------ state changes
  toMenu() {
    this.state = 'menu';
    this.session = null; this.run = null;
    this.input.setMode('off');
    this.hud.show(false);
    this.hud.clearTransient();
    this.clearFx();
    this.startDemo();
    this.screens.menu();
    this.audio.playMusic('menu');
    this.audio.musicIntensity(0.3);
    this.audio.stopRide();
  }

  openGarage() {
    this.garageReturn = this.state === 'garage' ? this.garageReturn : this.state;
    this.state = 'garage';
    this.clearFx();
    this.setVenue('jam', 'day');
    useCourse('jam');
    this.rig.frame(0, 0);
    this.rider.applyLoadout(this.save.loadout);
    this.rig.setMode('garage');
    this.screens.garage(this.save.loadout);
  }
  closeGarage() {
    this.persist();
    this.computeSpeedBand();
    this.toMenu();
  }

  startSession(mode: Mode, arg?: number | string) {
    this.audio.unlock();
    const lvl = levelForXp(this.save.xp).level;
    const s: Session = {
      mode, attempts: Infinity, attempt: 0, results: [], totals: [], mem: newSessionMemory(this.save.signatures),
      cond: { wind: 0, snowSpeed: 1 }, news: [], xp: 0,
    };
    if (mode === 'line') s.line = new LineGame(this.bot !== null ? 7 : Date.now() >>> 0);
    else if (mode === 'jam') {
      s.attempts = 4;
      const R = rng(Date.now() & 0xffff);
      const base = 7000 + Math.min(14, lvl) * 1500;
      s.rivals = RIVALS.map(r => ({ name: `${r.name} · ${r.country}`, score: Math.round(base * (0.55 + R() * 0.95) / 10) * 10 }));
    } else if (mode === 'attack') {
      s.level = typeof arg === 'number' ? arg : this.save.attackLevel;
      s.attempts = SCORE_ATTACK[s.level - 1].attempts;
    } else if (mode === 'challenge') {
      s.challengeId = String(arg ?? CHALLENGES[0].id);
    } else if (mode === 'daily') {
      const d = this.dailyInfo();
      s.attempts = 3; s.cond = { wind: d.wind, snowSpeed: d.snowSpeed }; s.boardOverride = d.board; s.bonusGrab = d.bonusGrab;
      s.rivals = d.rivals;
    }
    this.session = s;
    this.sick = mode === 'free' ? 20 : 10;
    this.rig.frame(0, 0);
    this.demo = null;
    this.clearFx();
    if (mode === 'line') this.setVenue('line', s.line!.stage.mood);
    else this.setVenue('jam', mode === 'jam' ? 'night' : mode === 'attack' ? ATTACK_MOODS[s.level! - 1] : mode === 'daily' ? this.dailyInfo().mood : 'day');
    this.screens.clear();
    this.startAttempt();
  }

  private startAttempt() {
    const s = this.session!;
    s.attempt++;
    const st = this.stats(s.boardOverride);
    const run = new RunSim(st.board, st.response, s.cond, !!s.line);
    this.run = run;
    this.state = 'run';
    this.pendingScore = null;
    this.dropAnnounced = false;
    this.screens.clear();
    this.hud.show(true);
    this.hud.inResults(false);
    this.hud.clearTransient();
    this.hud.setLegend(!this.touch);
    this.input.reset();
    this.input.setMode('ground');
    const loadoutRide = { ...this.save.loadout };
    if (s.boardOverride) loadoutRide.board = s.boardOverride;
    this.rider.applyLoadout(loadoutRide);
    this.clearFx();
    this.megaReady = false; this.wiped = false;
    this.rig.setMode('follow', true);
    this.timeScale = 1; this.slowTimer = 0; this.deckSlow = false; this.huckKick = 0; this.hud.slowMo(false);
    this.hud.setMode(this.modeName(), this.modeSub());
    const total = Number.isFinite(s.attempts) ? `ATTEMPT ${s.attempt} / ${s.attempts}` : `RUN ${s.attempt}`;
    let sub = 'Hop on orange · huck on blue';
    this.hud.setLine(!!s.line);
    this.hud.mega(false);
    if (s.mode === 'challenge') sub = challengeById(s.challengeId!)!.desc;
    if (s.mode === 'daily') sub = this.dailyInfo().desc;
    if (s.mode === 'attack') { const L = SCORE_ATTACK[s.level! - 1]; sub = `Target ${fmt(L.target)} · ${fmt(sum(s.totals))} so far`; }
    if (s.line) {
      this.hud.readyBanner(this.rival ? `Beat ${this.rival.name}: ${fmt(this.rival.score)}` : '3 lives · endless knuckles', 'FULL SEND', sub);
      this.showCall();
      this.line.spawn(s.line.spawn(1));
      this.audio.musicStage(0);
    } else this.hud.readyBanner(total, 'DROP IN', sub);
    this.audio.playMusic('run');
    this.audio.musicIntensity(0.4 + this.sick / 200);
    this.hud.sickMeter(this.sick);
  }

  private modeName() {
    const s = this.session!;
    return { line: 'FULL SEND', jam: 'BIG AIR JAM', attack: `SCORE ATTACK ${s.level ?? ''}`, challenge: 'CHALLENGE', free: 'FREE RIDE', daily: 'DAILY HUCK' }[s.mode];
  }
  private modeSub() {
    const s = this.session!;
    if (s.line) { const g = s.line.stage; return `Stage ${g.index + 1} · ${g.name}`; }
    if (s.mode === 'jam') return `Run ${s.attempt}/${s.attempts} · ${fmt(this.jamTotal(s))}`;
    if (s.mode === 'attack') { const L = SCORE_ATTACK[s.level! - 1]; return `Run ${s.attempt}/${s.attempts} · ${fmt(sum(s.totals))} / ${fmt(L.target)}`; }
    if (s.mode === 'challenge') return challengeById(s.challengeId!)!.name;
    if (s.mode === 'daily') return `Run ${s.attempt}/${s.attempts} · best ${fmt(Math.max(0, ...s.totals))}`;
    return `Run ${s.attempt} · best ${fmt(Math.max(0, ...s.totals))}`;
  }

  private jamTotal(s: Session) {
    const scored = s.results.map((r, i) => ({ r, v: s.totals[i] ?? 0 })).filter(x => x.r).sort((a, b) => b.v - a.v);
    if (!scored.length) return 0;
    const first = scored[0];
    const second = scored.find(x => x !== first && x.r!.trick.rotation !== first.r!.trick.rotation);
    const dupe = scored.find(x => x !== first);
    return first.v + (second ? second.v : dupe ? Math.round(dupe.v * 0.5) : 0);
  }

  pause() {
    if (this.state !== 'run') return;
    this.state = 'paused';
    this.input.setMode('off');
    this.audio.stopRide();
    this.screens.pause(
      () => { this.screens.clear(); this.state = 'run'; this.input.reset(); this.input.setMode(this.run?.airborne ? 'air' : 'ground'); this.last = performance.now(); },
      () => { if (this.session!.line) this.startSession('line'); else { this.session!.attempt--; this.startAttempt(); } },
      () => this.toMenu(),
    );
  }

  // ------------------------------------------------------------------ main loop
  private frame = (now: number) => {
    requestAnimationFrame(this.frame);
    let dt = (now - this.last) / 1000;
    this.last = now;
    if (dt > 0.1) dt = 0.1;
    this.t += dt;
    this.trackPerf(dt);
    const inp = this.input.update();

    if (inp.pause && (this.state === 'run')) this.pause();
    else if (inp.pause && this.state === 'paused') { this.screens.clear(); this.state = 'run'; this.input.setMode('ground'); }

    switch (this.state) {
      case 'run': this.updateRun(dt, inp); break;
      case 'menu': this.updateDemo(dt); break;
      case 'garage': this.updateGarage(dt); break;
      case 'results': case 'summary':
        this.updateIdleRider(dt);
        if (inp.confirm || inp.retry) (document.querySelector('[data-next], [data-again]') as HTMLElement | null)?.click();
        break;
      case 'replay': this.updateReplay(dt, inp); break;
      case 'paused': break;
    }
    this.particles.update(dt);
    this.trailNose.update(dt); this.trailTail.update(dt); this.track.update(dt);
    const rp = this.rider.root.position;
    if (this.venue.group.visible) this.venue.update(dt, this.t, this.sick / 100);
    if (this.line.group.visible) this.line.update(dt, this.t, rp.z, this.sky.lamps, this.sick / 100);
    this.sky.update(dt, this.t, this.rig.cam, rp);
    this.renderer.render(this.scene, this.rig.cam);
    // test hook: freeze on a condition so automated screenshots can catch exact moments
    const w = window as unknown as { __freeze?: (r: RunSim) => boolean; __frozen?: boolean };
    if (w.__freeze && this.state === 'run' && this.run && w.__freeze(this.run)) { w.__freeze = undefined; w.__frozen = true; this.state = 'paused'; }
  };

  private trackPerf(dt: number) {
    if (this.save.settings.quality !== 'auto') return;
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 90) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes.length = 0;
    const maxPR = Math.min(window.devicePixelRatio || 1, 2);
    if (avg > 0.024 && this.pixelRatio > 1) { this.pixelRatio = Math.max(1, this.pixelRatio - 0.25); this.resize(); }
    else if (avg > 0.03 && this.pixelRatio <= 1 && this.sky.sun.castShadow) { this.sky.sun.castShadow = false; this.particles.scale = 0.5; }
    else if (avg < 0.0135 && this.pixelRatio < maxPR) { this.pixelRatio = Math.min(maxPR, this.pixelRatio + 0.25); this.resize(); }
  }

  private updateRun(dt: number, inp: InputState) {
    const run = this.run!;
    if (this.bot !== null) {
      inp = { ...inp };
      autopilot(run, PILOT_TRICKS[(this.bot + run.knuckle) % PILOT_TRICKS.length], inp, this.pilotX);
    }
    const L = this.session!.line, stage = L?.stage;
    const pace = stage?.pace ?? 1, deckTime = stage?.deck ?? DECK_TIME;
    // Knuckle time: the deck (hop, load, huck) plays in slow motion, then snaps back at takeoff.
    const z0 = run.phys.pos.z;
    const deckSlow = (run.phase === 'ride' || run.hopAir) && z0 > COURSE.slowStartZ && z0 < COURSE.landingStartZ && run.phys.speed > 6;
    if (deckSlow !== this.deckSlow) { this.deckSlow = deckSlow; this.hud.slowMo(deckSlow); this.audio.slowMo(deckSlow); }
    if (this.slowTimer > 0) { this.slowTimer -= dt; this.timeScale += (0.4 - this.timeScale) * Math.min(1, dt * 12); }
    else if (deckSlow) this.timeScale += (deckTime - this.timeScale) * Math.min(1, dt * 7);
    else {
      // the long in-run plays a touch fast so the wait for the knuckle stays short
      const cruise = run.phase === 'ride' && z0 < LOCAL.slowStartZ ? INRUN_TIME : pace;
      this.timeScale += (cruise - this.timeScale) * Math.min(1, dt * (this.timeScale < cruise ? 9 : 4));
    }
    // a loaded pop with a full meter goes off as a MEGA HUCK
    if (run.phase === 'ride') run.phys.mega = this.megaReady && run.phys.loading;
    this.acc += dt * this.timeScale;
    // Slow motion shrinks the step instead of skipping steps, so it stays smooth at any frame rate.
    const stepDt = SIM_DT * Math.min(1, Math.max(0.2, this.timeScale));
    let first = true;
    while (this.acc >= stepDt) {
      this.acc -= stepDt;
      const stepInp = first ? inp : { ...inp, switchStance: false };
      first = false;
      run.step(stepDt, stepInp);
      this.handleEvents();
      if (this.state !== 'run') return;
    }
    if (L) this.rideThrough(run, L);
    if (run.endless && run.phase === 'crash' && !run.lastLife && run.phaseT > 0.95 && !this.wiped) { this.wiped = true; this.hud.wipe(); }
    this.input.setMode(run.airborne ? 'air' : run.phase === 'ride' || run.phase === 'ready' || run.hopAir ? 'ground' : 'off');
    this.syncRider(run.pos, run.quat, run.pose);
    this.runFx(dt, run);
    // camera
    const mode: CamMode = run.airborne ? 'air' : this.deckSlow ? 'deck' : run.phase === 'landed' || run.phase === 'done' ? 'land' : run.phase === 'crash' ? 'crash' : 'follow';
    if (this.rig.mode !== mode) this.rig.setMode(mode);
    this.huckKick *= Math.exp(-dt * 3.2);
    this.rig.kick = this.huckKick;
    this.rig.update(dt, run.pos, run.vel, { landing: run.landingPoint, airTime: run.tricks.airTime, speed: run.speed });
    this.updateHud(run, inp);
    const fast = run.phase === 'ride' || run.airborne ? Math.max(0, (run.speed - 9) / 12) : 0;
    this.hud.speedLines(Math.min(1, fast * (this.deckSlow ? 0.25 : 0.7) + this.huckKick));
    // audio
    const ph = run.phys;
    this.audio.ride(run.speed, ph.grounded && run.phase !== 'crash', Math.abs(ph.turnRate) * 0.5 + (ph.loading ? 0.3 : 0), run.speed);
    if (run.airborne && Math.abs(run.tricks.spinRate) > 300 && this.t - this.lastSpinWhoosh > 0.45) { this.lastSpinWhoosh = this.t; this.audio.spinWhoosh(Math.abs(run.tricks.spinRate)); }
    this.audio.crowd(Math.min(1, this.sick / 100 + (run.airborne ? 0.3 : 0)));
  }

  private syncRider(pos: THREE.Vector3, quat: THREE.Quaternion, pose: typeof this.rider.pose) {
    this.rider.root.position.copy(pos);
    this.rider.root.quaternion.copy(quat);
    Object.assign(this.rider.pose, pose);
    this.rider.update();
  }

  private runFx(dt: number, run: RunSim) {
    const ph = run.phys;
    this.airTrail(run);
    const hag = ph.pos.y - groundY(ph.pos.x, ph.pos.z);
    const { yawErr, flipErr } = run.tricks.landingErrors();
    this.marker.update(run.airborne, run.pos, run.landingPoint, hag, run.tricks.neutralTime > 0.12 && yawErr < 20 && flipErr < 25);
    if (!ph.grounded || run.phase === 'ready' || run.phase === 'crash') { this.track.lift(); return; }
    const sp = ph.speed;
    this.groundTrack(run);
    const turn = Math.abs(ph.turnRate);
    const rate = (turn * sp * 3 + sp * 0.4 + (ph.loading ? 10 : 0)) * dt;
    this.hopFx += rate;
    if (this.hopFx >= 1) {
      const n = Math.floor(this.hopFx); this.hopFx -= n;
      const p = new THREE.Vector3(ph.pos.x, ph.pos.y + 0.05, ph.pos.z);
      const side = Math.sign(ph.turnRate || 1);
      const v = new THREE.Vector3(ph.vel.x * 0.3 - Math.cos(ph.heading) * side * turn * 2.4, 1.2, ph.vel.z * 0.3 + Math.sin(ph.heading) * side * turn * 2.4);
      this.particles.emit(p, v, 1.6, n, { life: 0.7, size: 0.32, grav: 4 });
    }
  }

  /** Two ribbons off the tips of the board: the shape of the spin, drawn in the air. */
  private airTrail(run: RunSim) {
    if (!run.airborne) { this.trailNose.lift(); this.trailTail.lift(); return; }
    const c = TRAIL[run.phys.mega ? 3 : sickTier(this.sick).tier];
    const b = this.rider.boardGroup, at = (x: number) => b.localToWorld(new THREE.Vector3(x, 0, 0));
    this.trailNose.color.set(c); this.trailTail.color.set(c);
    const wide = run.phys.mega ? 0.42 : 0.6;
    this.trailNose.add(at(0.78), at(wide)); this.trailTail.add(at(-0.78), at(-wide));
  }

  private groundTrack(run: RunSim) {
    const p = run.phys.pos, h = run.phys.heading, w = 0.08 + Math.min(0.2, Math.abs(run.phys.turnRate) * 0.1);
    const at = (s: number) => { const x = p.x + Math.cos(h) * w * s, z = p.z - Math.sin(h) * w * s; return new THREE.Vector3(x, groundY(x, z) + 0.035, z); };
    this.track.add(at(-1), at(1));
  }

  // ------------------------------------------------------------------ FULL SEND
  private showCall() {
    const c = this.session!.line!.call;
    this.hud.call(c.label, this.touch ? c.touch : c.keys, this.session!.line!.coaching);
  }

  /** Letters, snowmen and snowcats on the approach. */
  private rideThrough(run: RunSim, L: LineGame) {
    this.pilotX = L.pickups.find(p => p.kind === 'letter' && !p.taken && p.z > run.pos.z)?.x ?? 0;
    if (run.phase !== 'ride' && run.phase !== 'landed') return;
    const at = run.phys.pos;
    for (const p of L.touch(at.x, at.z, at.y - groundY(at.x, at.z))) {
      const pos = new THREE.Vector3(p.x, groundY(p.x, p.z) + 1, p.z), fwd = new THREE.Vector3(0, 3, run.phys.vel.z * 0.9);
      this.line.remove(p);
      if (p.kind === 'cat') { run.slam('Met the snowcat'); this.particles.emit(pos, fwd, 7, 60, { life: 1, size: 0.5 }); return; }
      if (p.kind === 'snowman') {
        const pts = L.smash();
        this.audio.smash(); this.haptic(15); this.rig.shake(0.18);
        this.particles.emit(pos, fwd, 7, 46, { life: 0.9, size: 0.5, grav: 9 });
        this.particles.emit(pos, fwd, 6, 5, { life: 1, size: 0.3, grav: 9, color: [1, 0.48, 0.12] });
        this.hud.bonus(`+${fmt(pts)}`);
      } else {
        const r = L.collect(p.letter!);
        this.audio.letter(p.letter!); this.haptic(12);
        this.particles.emit(pos, fwd, 4, 26, { life: 0.8, size: 0.34, color: [0.85, 0.95, 0.29], grav: 3 });
        if (r.word) {
          this.audio.stage(); this.hud.doFlash();
          this.hud.stamp('H-U-C-K!', 'perfect', r.life ? 'extra life' : `+${fmt(r.points)}`);
        } else this.hud.bonus(`+${fmt(r.points)}`);
      }
    }
  }

  private landOnLine(score: RunScore, L: LineGame, run: RunSim, where: string) {
    const before = this.sick, mega = run.phys.mega;
    const r = L.land(score);
    commitToMemory(this.session!.mem, score);
    this.session!.results.push(score);
    this.book(score);
    // the meter fills slower here than in a jam: it has to be earned over a few knuckles
    this.sick = mega ? 40 : Math.max(0, Math.min(100, before + Math.round(score.sickDelta * 0.55)));
    run.phys.mega = false;
    const notes: string[] = [];
    if (where) notes.push(where);
    if (r.chainUsed > 1) notes.push(`×${r.chainUsed} chain`);
    if (r.callHit) notes.push('×2 judges’ call');
    if (r.repeat) notes.push(`Same ${score.trick.spinDeg || score.trick.flips ? 'rotation' : 'grab'}: half points`);
    if (r.fresh) notes.push('×1.5 fresh');
    this.hud.scorePop(`+${fmt(r.points)}`, [score.trick.name, notes.join(' · ')].filter(Boolean));
    if (r.callHit) { this.hud.callHit(); this.audio.callHit(); this.audio.announce(pick(LINES.call), true); }
    else if (r.chain > r.chainUsed) this.audio.chain(r.chain);
    if (L.best?.points === r.points) this.wantClip = run.t;
    this.refreshMeter();
    if (this.sick >= 100 && !this.megaReady) { this.megaReady = true; this.audio.megaReady(); }
    this.hud.mega(this.megaReady);
    if (r.stageUp) this.nextStage(L);
  }

  private wantClip = -1;
  /** Keep the best huck of the run for the replay on the last screen. */
  private keepClip(run: RunSim) {
    if (this.wantClip < 0) return;
    const t1 = this.wantClip; this.wantClip = -1;
    const frames = run.frames.filter(f => f.t > t1 - 6.5 && f.t < t1 + 1.4);
    if (!frames.length) return;
    let land = frames[frames.length - 1];
    for (const f of frames) if (f.t <= t1) land = f;
    this.session!.bestClip = { frames, landing: new THREE.Vector3(land.x, land.y, land.z), knuckle: this.clipKnuckle, endless: true };
  }
  private clipKnuckle = 0;

  private nextStage(L: LineGame) {
    const g = L.stage;
    this.sky.setMood(g.mood, 3);
    this.audio.stage(); this.audio.musicStage(g.index);
    // let the landing have its moment first
    setTimeout(() => { if (this.state === 'run' && this.session?.line === L) this.hud.stageCard(g.index + 1, g.name); }, 1500);
  }

  private refreshMeter() {
    this.hud.sickMeter(this.sick);
    this.audio.musicIntensity(0.5 + this.sick / 200);
  }

  private finishLine() {
    const s = this.session!, L = s.line!;
    this.keepClip(this.run!);
    const isBest = L.score > this.save.best.line;
    if (isBest) this.save.best.line = L.score;
    this.persist();
    this.audio.stopRide(); this.audio.gameOver(); this.audio.musicIntensity(0.3);
    this.audio.announce(pick(LINES.over), true);
    this.input.setMode('off');
    this.hud.clearTransient(); this.hud.setLegend(false);
    const g = L.stage;
    this.lastResults = () => {
      this.state = 'summary';
      useCourse('line', this.run!.knuckle);
      this.rig.setMode('crash', true);
      this.hud.show(false);
      this.totalFill = this.screens.gameOver({
        score: L.score, best: this.save.best.line, isBest: isBest && L.score > 0, stage: `Stage ${g.index + 1}, ${g.name}`,
        hucks: L.hucks, chain: L.bestChain, calls: L.calls, snowmen: L.snowmen, bestHuck: L.best, xp: s.xp, news: s.news, rival: this.rival,
        onAgain: () => this.startSession('line'),
        onReplay: s.bestClip ? () => this.startReplay(s.bestClip!) : null,
        onShare: () => this.share(L.score),
        onMenu: () => this.toMenu(),
      });
      this.countUp(L.score);
    };
    this.lastResults();
  }

  /** Sends a link that puts this score up as the one to beat. Returns what the button should say. */
  private async share(score: number): Promise<string> {
    const url = new URL(location.origin + location.pathname);
    url.searchParams.set('beat', String(score));
    if (this.save.name !== 'YOU') url.searchParams.set('by', this.save.name);
    const text = `I put down ${fmt(score)} on KNUCKLE HUCK. Beat it.`;
    try {
      if (navigator.share) { await navigator.share({ title: 'KNUCKLE HUCK', text, url: url.href }); return ''; }
      await navigator.clipboard.writeText(`${text} ${url.href}`);
      return 'Link copied';
    } catch (e) { return (e as Error).name === 'AbortError' ? '' : 'Could not share'; }
  }

  private handleEvents() {
    const run = this.run!;
    const ev = run.events.splice(0);
    for (const e of ev) {
      const p = new THREE.Vector3(run.phys.pos.x, run.phys.pos.y, run.phys.pos.z);
      switch (e.type) {
        case 'drop':
          this.hud.readyBanner('', '', '');
          if (!this.dropAnnounced) { this.dropAnnounced = true; this.audio.announce(pick(LINES.drop)); }
          this.audio.musicIntensity(0.5 + this.sick / 200);
          break;
        case 'load': this.audio.load(); break;
        case 'knuckle': {
          const L = this.session!.line!;
          this.keepClip(run);
          const p = L.pass(e.n);
          if (p.rolled) {
            this.hud.stamp('NO HUCK', 'bad', p.chainLost > 1 ? `×${p.chainLost} chain lost` : '');
            this.audio.announce(pick(LINES.noPop));
            if (p.chainLost > 1) this.audio.chainLost();
          }
          if (p.stageUp) this.nextStage(L);
          this.line.spawn(L.spawn(e.n + 1, run.pos.z));
          this.showCall();
          break;
        }
        case 'respawn':
          this.wiped = false;
          this.rig.setMode('follow', true);
          this.track.clear();
          break;
        case 'butter': this.hud.toast('BUTTER', 'pressed into the pop'); break;
        case 'switch':
          this.audio.ui('tap');
          this.hud.stamp(e.toSwitch ? 'SWITCH' : 'REGULAR', 'good');
          this.particles.emit(p, new THREE.Vector3(0, 1, 0), 3, 14, { life: 0.6 });
          break;
        case 'pop': {
          const q = e.pop.timing;
          this.audio.pop(e.pop.quality);
          const label: Record<string, [string, string]> = {
            perfect: ['PERFECT POP', 'perfect'], good: ['GOOD POP', 'good'], early: ['EARLY', 'bad'], late: ['LATE', 'bad'],
            'way-early': ['WAY EARLY', 'bad'], 'way-late': ['WAY LATE', 'bad'], none: ['OLLIE', 'good'],
          };
          const [txt, cls] = label[q];
          // near-miss feedback: say how far off the line it was, so the next attempt can correct
          const miss = q !== 'perfect' && q !== 'none' ? `${Math.abs(e.pop.offset).toFixed(1)} m ${e.pop.offset < 0 ? 'early' : 'late'}` : '';
          this.hud.stamp(txt, cls, e.pop.press === 'nose' ? 'nollie!' : e.pop.press === 'tail' ? 'tail-loaded ollie' : miss);
          const onKnuckle = q !== 'none';
          if (run.phys.mega) {
            this.megaReady = false; this.hud.mega(false);
            this.audio.mega(); this.audio.announce(pick(LINES.mega), true);
            this.hud.stamp('MEGA HUCK', 'mega'); this.hud.doFlash(); this.rig.shake(0.5);
            this.huckKick = 1; this.slowTimer = 0.25;
            this.particles.emit(p, new THREE.Vector3(0, 3, run.phys.vel.z * 0.4), 9, 90, { life: 1.2, size: 0.5, color: [1, 0.35, 0.12] });
            this.haptic(60);
            break;
          }
          if (onKnuckle) { this.huckKick = 0.35 + e.pop.quality * 0.45; this.rig.shake(0.12 + e.pop.quality * 0.14); }
          if (q === 'perfect') { this.slowTimer = 0.22; this.audio.announce(pick(LINES.perfectPop)); this.hud.doFlash(); }
          else if (q === 'early' || q === 'way-early') this.audio.announce(pick(LINES.early));
          else if (q === 'late' || q === 'way-late') this.audio.announce(pick(LINES.late));
          this.particles.emit(p, new THREE.Vector3(run.phys.vel.x * 0.2, 0.5, run.phys.vel.z * 0.2), 3.5, 28, { life: 0.8, size: 0.38 });
          this.haptic(18);
          break;
        }
        case 'takeoff':
          if (!e.popped && run.phys.pos.z > COURSE.deckStartZ) { this.hud.stamp('NO POP', 'bad', 'scraped the knuckle'); this.audio.announce(pick(LINES.noPop)); }
          this.input.setMode('air');
          this.audio.musicIntensity(0.75 + this.sick / 300);
          break;
        case 'grab': this.audio.grab(); this.haptic(8); break;
        case 'hopoff': {
          const h = e.hop;
          this.audio.hop(h.rebound);
          this.particles.emit(p, new THREE.Vector3(run.phys.vel.x * 0.15, 0.6, run.phys.vel.z * 0.15), 2.4, 14, { life: 0.6, size: 0.3 });
          if (h.timing !== 'none') {
            const lbl: Record<string, [string, string]> = { perfect: ['PERFECT HOP', 'perfect'], good: ['GOOD HOP', 'good'], early: ['EARLY HOP', 'bad'], late: ['LATE HOP', 'bad'] };
            this.hud.stamp(lbl[h.timing][0], lbl[h.timing][1], h.timing === 'perfect' ? '' : `${Math.abs(h.offset).toFixed(1)} m ${h.offset < 0 ? 'early' : 'late'}`);
          }
          this.haptic(10);
          break;
        }
        case 'hop': {
          this.particles.emit(p, new THREE.Vector3(run.phys.vel.x * 0.2, 1, run.phys.vel.z * 0.2), 2.6, 22, { life: 0.6, size: 0.34 });
          this.audio.land(2.5, e.clean);
          if (e.hop) {
            this.rig.shake(0.08);
            if (!e.clean) this.hud.stamp('SKETCHY HOP', 'bad', 'lost the rebound');
            else if (e.spin) this.hud.stamp('HOP 180', 'perfect', run.switchStance ? 'riding switch' : 'back to regular');
            else if (e.hop.rebound >= 0.6) this.hud.stamp('REBOUND', e.hop.rebound >= 1 ? 'perfect' : 'good', 'board is loaded');
            this.haptic(14);
          }
          break;
        }
        case 'land': {
          const L = e.landing;
          this.audio.land(L.impact, L.grade !== 'sketchy');
          this.rig.shake(Math.min(0.5, L.impact * 0.03));
          this.particles.emit(p, new THREE.Vector3(run.phys.vel.x * 0.35, 2, run.phys.vel.z * 0.35), 5, 45 + L.impact * 2.5, { life: 0.9, size: 0.42 });
          const score = this.scoreCurrent();
          this.pendingScore = score;
          const line = this.session!.line;
          const label = { stomped: ['STOMPED!', 'stomped'], clean: ['CLEAN!', 'perfect'], sketchy: ['SKETCHY', 'bad'], crash: ['BAIL', 'crash'] }[L.grade];
          const where = L.zone === 'deck' ? 'Knuckled' : L.zone === 'flat' ? 'Overshot' : '';
          this.hud.stamp(label[0], label[1], score ? '' : where, true);
          const lines = L.grade === 'stomped' ? LINES.stomped : L.grade === 'clean' ? LINES.clean : L.zone === 'deck' ? LINES.knuckled : L.zone === 'flat' ? LINES.flat : LINES.sketchy;
          this.audio.announce(pick(lines), true);
          if (score && line) { this.clipKnuckle = run.knuckle; this.landOnLine(score, line, run, where); }
          else if (score) this.hud.scorePop(`+${fmt(score.total)}`, where ? [where] : []);
          const hype = score ? Math.min(1, 0.25 + score.total / 30000 + (L.grade === 'stomped' ? 0.3 : 0)) : 0.2;
          this.venue.crowdJump(hype); this.line.crowdJump(hype);
          this.audio.cheer(hype);
          if (!line && sickTier(this.sick + (score?.sickDelta ?? 0)).tier >= 3) {
            this.hud.doFlash();
            for (const s of [-1, 1]) this.particles.emit(new THREE.Vector3(s * 26, profileY(190) + 1, 190), new THREE.Vector3(0, 14, 0), 4, 80, { life: 2.2, size: 0.6, color: s > 0 ? [1, 0.35, 0.12] : [0.85, 0.95, 0.3], grav: 5, drag: 0.6 });
          }
          if (L.grade === 'stomped') this.slowTimer = 0.14; // a beat of hit-stop sells the stomp
          this.haptic(L.grade === 'sketchy' ? 40 : 25);
          break;
        }
        case 'crash': {
          this.audio.crash();
          this.audio.groan();
          this.rig.shake(0.6);
          this.particles.emit(p, new THREE.Vector3(run.phys.vel.x * 0.3, 2.5, run.phys.vel.z * 0.3), 6, 70, { life: 1.0, size: 0.45 });
          this.hud.stamp('BAIL!', 'crash', e.reason);
          this.audio.announce(pick(LINES.crash), true);
          this.pendingScore = run.result.trick ? this.scoreCurrent() : null;
          this.haptic(60);
          this.input.setMode('off');
          const line = this.session!.line;
          if (line) {
            const lost = line.chain;
            const { stageUp } = line.bail(run.pos.z > COURSE.slowStartZ);
            run.lastLife = line.over;
            if (lost > 2) this.audio.chainLost();
            this.sick = Math.max(0, this.sick - 15); this.megaReady = false; run.phys.mega = false;
            this.hud.mega(false); this.refreshMeter();
            if (stageUp && !line.over) this.nextStage(line);
            this.save.totalRuns++;
          }
          break;
        }
        case 'done': if (this.session!.line) this.finishLine(); else this.finishAttempt(); return;
      }
    }
  }

  private haptic(ms: number) { if (this.save.settings.haptics && navigator.vibrate) try { navigator.vibrate(ms); } catch { /* */ } }

  private scoreCurrent(): RunScore | null {
    const r = this.run!.result, s = this.session!;
    if (!r.trick || !r.landing) return null;
    const bonus = s.bonusGrab ? { grab: s.bonusGrab, mult: 2 } : undefined;
    return scoreRun(r.trick, r.landing, r.pop, r.height, s.mem, this.run!.phys.mega ? 100 : this.sick, bonus);
  }

  private updateHud(run: RunSim, inp: InputState) {
    const ph = run.phys;
    const z = ph.pos.z - COURSE.offset, line = this.session!.line;
    this.hud.speed(run.speed, z, run.phase === 'ride' || run.phase === 'ready');
    this.input.setSwitchAllowed(z < LOCAL.deckStartZ - 3);
    const onDeck = (run.phase === 'ride' || run.hopAir) && z > LOCAL.hopZ - 9 && z < LOCAL.knuckleZ + 6;
    const beat: 'hop' | 'huck' = run.canHop ? 'hop' : 'huck';
    this.hud.timingMeter(z, ph.loading ? ph.charge : 0, onDeck, beat);
    this.input.setPopLabel(beat === 'hop' && z > LOCAL.slowStartZ - 12 ? 'HOP' : 'HUCK', beat === 'hop' && z > LOCAL.slowStartZ - 12 ? 'tap on orange' : 'hold · release');
    if (onDeck) {
      const d = z - (beat === 'hop' ? LOCAL.hopZ : LOCAL.knuckleZ), ad = Math.abs(d);
      const [pw, gw] = beat === 'hop' ? [1.5, 3.2] : [1.6, 3.6];
      this.input.setPopFeedback(ph.loading ? ph.charge : 0, ad <= pw ? 'perfect' : ad <= gw ? 'good' : d > gw ? 'late' : 'early');
    } else this.input.setPopFeedback(ph.loading ? ph.charge : 0, 'none');
    if (run.airborne) {
      const sum = run.tricks.summary();
      const chips: string[] = [];
      if (sum.switchTakeoff) chips.push('switch');
      if (sum.pressPop === 'nose') chips.push('nollie');
      if (sum.butter) chips.push('butter');
      if (sum.hop) chips.push(sum.hop.spin ? 'hop 180' : 'hop');
      if (sum.late) chips.push('late');
      if (sum.offAxis) chips.push('off-axis');
      if (run.tricks.grab && run.tricks.tweak > 0.6) chips.push('tweak!');
      const elements = (sum.spinDeg >= 180 ? 1 : 0) + (sum.flips ? 1 : 0) + (sum.offAxis ? 1 : 0) + sum.grabs.length + (sum.maxTweak > 0.65 ? 1 : 0) + (sum.switchTakeoff ? 1 : 0) + (sum.late ? 1 : 0) + (sum.pressPop !== 'none' ? 1 : 0) + (sum.butter ? 1 : 0) + (sum.hop ? 1 : 0);
      const live = run.tricks.grab ? `${sum.name}${sum.grabs.length === 0 ? ' ' + GRAB_NAME[run.tricks.grab] : ''}` : sum.name;
      this.hud.trickLive(live === 'Straight Air' && run.tricks.airTime < 0.4 ? '' : live, chips, 1 + Math.max(0, elements - 1) * 0.2, true, line?.seen(sum.rotation) === 'repeat');
      // landing indicator
      const gy = groundY(ph.pos.x, ph.pos.z);
      const hag = ph.pos.y - gy;
      const falling = ph.vel.y < 0;
      const prepared = run.tricks.neutralTime > 0.12;
      const { yawErr, flipErr } = run.tricks.landingErrors();
      const ok = prepared && yawErr < 20 && flipErr < 25;
      const v = run.pos.clone().project(this.rig.cam);
      const sx = (v.x * 0.5 + 0.5) * window.innerWidth, sy = (-v.y * 0.5 + 0.5) * window.innerHeight;
      this.hud.landIndicator(sx, sy, falling && hag < 7, ok, ok ? 'READY' : run.tricks.grab ? 'LET GO!' : 'LAND IT!');
    } else {
      this.hud.trickLive('', [], 1, false);
      this.hud.landIndicator(0, 0, false, true, '');
    }
    this.hud.setMode(line ? fmt(line.score) : this.modeName(), this.modeSub());
    if (line) this.hud.lineState(line);
    // contextual hints for new riders, and for anyone the judges are still waiting on
    const coach = line?.coaching && run.airborne && run.tricks.airTime < 1.6 ? `<b>${line.call.label}:</b> ${this.touch ? line.call.touch : line.call.keys}` : '';
    if (this.save.settings.showTutorialHints && this.save.totalRuns < 6) {
      let h = '';
      const keys = !this.touch;
      if (run.phase === 'ride' && z < 40 && !run.knuckle) h = keys ? '<b>← →</b> steer · <b>↑</b> tuck for speed' : 'Drag the <b>left side</b> to steer · up to tuck';
      else if (run.canHop && z > LOCAL.slowStartZ - 6) h = keys ? '<b>TAP SPACE</b> on the orange line to hop' : '<b>TAP</b> on the orange line to hop';
      else if (run.hopAir) h = keys ? 'Now <b>HOLD SPACE</b>…' : 'Now <b>HOLD</b>…';
      else if (run.phase === 'ride' && z >= LOCAL.hopEndZ && !ph.loading && z < LOCAL.knuckleZ - 1) h = keys ? '<b>HOLD SPACE</b> to load the huck' : '<b>HOLD</b> to load the huck';
      else if (run.phase === 'ride' && ph.loading && z > LOCAL.knuckleZ - 5) h = '<b>RELEASE</b> on the blue line!';
      else if (coach) h = coach;
      else if (run.airborne && run.tricks.airTime < 1.2) h = keys ? '<b>Arrows</b> spin/flip · <b>J U O P L I K</b> grab' : '<b>Stick</b> = spin/flip · <b>wheel</b> = grab';
      else if (run.airborne && ph.vel.y < 0 && run.tricks.neutralTime < 0.1) h = '<b>LET GO</b> of everything to land';
      this.hud.setHint(h);
      void inp;
    } else this.hud.setHint(this.save.settings.showTutorialHints ? coach : '');
  }

  // ------------------------------------------------------------------ end of attempt
  /** Everything one huck does to the save: counts, personal best, XP, challenges and unlocks. */
  private book(score: RunScore | null) {
    const s = this.session!, total = score?.total ?? 0;
    const before = JSON.parse(JSON.stringify(this.save)) as SaveData;
    this.save.totalRuns++;
    if (score && score.landing.grade !== 'crash') {
      this.save.totalLanded++;
      if (!this.save.signatures.includes(score.trick.signature)) this.save.signatures.push(score.trick.signature);
    }
    const pb = !!score && total > 0 && (!this.save.bestTrick || total > this.save.bestTrick.score);
    if (pb) this.save.bestTrick = { name: score!.trick.name, score: total };
    const xpGain = Math.round(total / 8) + 60;
    this.save.xp += xpGain;
    const newly: string[] = [];
    if (score) {
      const hist = s.results.slice(0, -1).filter(Boolean) as RunScore[];
      for (const c of CHALLENGES) {
        if (this.save.challengesDone.includes(c.id) || !c.test(score, hist)) continue;
        this.save.challengesDone.push(c.id); newly.push(c.name);
        const xp = /XP \+(\d+)/.exec(c.reward); if (xp) this.save.xp += Number(xp[1]);
      }
    }
    this.persist();
    const toasts: [string, string][] = newly.map(n => ['CHALLENGE', n]);
    const lv = levelForXp(this.save.xp).level;
    if (lv > levelForXp(before.xp).level) toasts.push(['LEVEL UP', `Level ${lv}`]);
    for (const u of newlyUnlocked(before, this.save).slice(0, 4)) toasts.push(['UNLOCKED', u]);
    s.xp += this.save.xp - before.xp;
    s.news.push(...toasts.map(t => t[0] === 'UNLOCKED' ? t[1] : `${t[0] === 'CHALLENGE' ? 'Challenge: ' : ''}${t[1]}`));
    return { newly, pb, xpGain, toasts };
  }

  private finishAttempt() {
    const s = this.session!, run = this.run!;
    const score = this.pendingScore;
    const total = score ? score.total : 0;
    s.results.push(score);
    s.totals.push(total);
    // Sick meter
    if (score) this.sick = Math.max(0, Math.min(100, this.sick + score.sickDelta));
    else this.sick = Math.max(0, this.sick - 6);
    if (this.sick >= 100 && !this.save.achievements.includes('unreal')) this.save.achievements.push('unreal');
    if (score) commitToMemory(s.mem, score);
    if (s.mode === 'free' && total > this.save.best.free) this.save.best.free = total;
    const { newly, pb, xpGain, toasts } = this.book(score);
    for (const [t, x] of toasts) this.hud.toast(t, x);
    if (newly.length) this.audio.ui('unlock');

    this.audio.stopRide();
    this.audio.musicIntensity(0.35);
    this.input.setMode('off');
    this.hud.clearTransient();
    this.hud.setLegend(false);
    this.hud.sickMeter(this.sick);

    // Session completion?
    let isLast = Number.isFinite(s.attempts) && s.attempt >= s.attempts;
    let extra = `+${fmt(xpGain)} XP`;
    let challengeDone = false;
    if (s.mode === 'attack') {
      const L = SCORE_ATTACK[s.level! - 1];
      const tot = sum(s.totals);
      extra += ` · ${fmt(tot)} / ${fmt(L.target)}`;
      if (tot >= L.target) isLast = true;
    }
    if (s.mode === 'challenge' && this.save.challengesDone.includes(s.challengeId!) && newly.includes(challengeById(s.challengeId!)!.name)) { isLast = true; challengeDone = true; }
    if (s.mode === 'jam') extra += ` · Jam total ${fmt(this.jamTotal(s))}`;
    if (newly.length) extra += ` · Challenge: ${newly.join(', ')}`;
    const missedReason = run.result.reason;
    this.state = 'results';
    this.rig.setMode('results');
    this.lastResults = () => {
      this.state = 'results';
      this.rig.setMode('results');
      this.hud.show(true);
      this.hud.inResults(true);
      this.hud.clearTransient();
      this.totalFill = this.screens.results({
        score, missedReason, attempt: s.attempt, attempts: s.attempts, sessionScores: s.totals, pb,
        modeLine: `${this.modeName()} · ${Number.isFinite(s.attempts) ? `attempt ${s.attempt} of ${s.attempts}` : `run ${s.attempt}`}`,
        isLast, extra,
        onNext: () => { if (isLast) this.endSession(challengeDone); else this.startAttempt(); },
        onReplay: () => this.startReplay(),
        onMenu: () => this.toMenu(),
      });
      this.countUp(total);
    };
    this.lastResults();
  }

  private countUp(total: number) {
    const el = this.totalFill; if (!el) return;
    const start = performance.now(), dur = Math.min(1400, 500 + total / 20);
    let lastTick = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(total * e);
      if (now - lastTick > 60 && k < 1) { lastTick = now; this.audio.ui('tick'); }
      if (k < 1) requestAnimationFrame(step); else if (total > 0) this.audio.ui('score');
    };
    requestAnimationFrame(step);
  }

  private endSession(challengeDone: boolean) {
    const s = this.session!;
    this.state = 'summary';
    this.hud.show(false);
    const notes: string[] = [];
    let title = 'SESSION OVER', total = 0, rows: { name: string; score: number; me?: boolean }[] | undefined;
    const sub = this.modeName();
    if (s.mode === 'jam') {
      total = this.jamTotal(s);
      rows = [...s.rivals!, { name: `${this.save.name} (you)`, score: total, me: true }].sort((a, b) => b.score - a.score);
      const place = rows.findIndex(r => r.me) + 1;
      title = place === 1 ? 'YOU WON THE JAM!' : place <= 3 ? `PODIUM — ${ordinal(place)}!` : `${ordinal(place)} PLACE`;
      notes.push('Best two runs with different tricks count. Repeats count half.');
      this.save.jamHistory.push({ date: new Date().toISOString().slice(0, 10), score: total, place });
      if (total > this.save.best.jam) { this.save.best.jam = total; notes.push('New best jam!'); }
      if (place === 1 && !this.save.achievements.includes('jamwin')) { this.save.achievements.push('jamwin'); notes.push('Unlocked: Podium Gold jacket'); }
      this.audio.cheer(place === 1 ? 1 : 0.5);
      if (place === 1) this.audio.announce('And that takes the win! What a session!', true);
    } else if (s.mode === 'attack') {
      const L = SCORE_ATTACK[s.level! - 1];
      total = sum(s.totals);
      const passed = total >= L.target;
      title = passed ? 'TARGET SMASHED' : 'SO CLOSE';
      notes.push(`${L.name}: ${fmt(total)} / ${fmt(L.target)}`);
      if (passed && this.save.attackLevel === L.id && L.id < SCORE_ATTACK.length) { this.save.attackLevel = L.id + 1; notes.push(`Unlocked level ${L.id + 1}: ${SCORE_ATTACK[L.id].name}`); }
      if (total > this.save.best.attack) this.save.best.attack = total;
    } else if (s.mode === 'daily') {
      const d = this.dailyInfo();
      total = Math.max(0, ...s.totals);
      const prev = this.save.daily[d.date] ?? 0;
      if (total > prev) { this.save.daily[d.date] = total; notes.push('New daily best!'); }
      rows = [...d.rivals, { name: `${this.save.name} (you)`, score: Math.max(total, prev), me: true }].sort((a, b) => b.score - a.score);
      title = `DAILY HUCK · ${ordinal(rows.findIndex(r => r.me) + 1)}`;
      notes.push(d.title);
    } else if (s.mode === 'challenge') {
      const c = challengeById(s.challengeId!)!;
      title = challengeDone ? 'CHALLENGE COMPLETE' : c.name;
      total = Math.max(0, ...s.totals);
      notes.push(c.desc, `Reward: ${c.reward}`);
    }
    this.persist();
    this.screens.summary({
      title, sub, total, rows, notes,
      onAgain: () => {
        if (s.mode === 'challenge' && challengeDone) { this.toMenu(); this.screens.challenges(); return; }
        this.startSession(s.mode, s.mode === 'attack' ? Math.min(this.save.attackLevel, s.level! + (total >= SCORE_ATTACK[s.level! - 1].target ? 1 : 0)) : s.challengeId);
      },
      onMenu: () => this.toMenu(),
    });
  }

  // ------------------------------------------------------------------ replay
  private startReplay(clip: Clip = { frames: this.run!.frames, landing: this.run!.landingPoint, knuckle: 0, endless: false }) {
    if (!clip.frames.length) return;
    this.clip = clip;
    useCourse(clip.endless ? 'line' : 'jam', clip.knuckle);
    this.clearFx();
    this.state = 'replay';
    this.hud.show(false);
    this.replay.t = this.replayStart(clip);
    this.replay.end = clip.frames[clip.frames.length - 1].t;
    this.replay.angle = 0;
    this.rig.setMode(REPLAY_ANGLES[0].mode, true);
    this.replay.ui = this.screens.replayControls(REPLAY_ANGLES[0].label, this.replay.slow,
      () => { this.replay.angle = (this.replay.angle + 1) % REPLAY_ANGLES.length; const a = REPLAY_ANGLES[this.replay.angle]; this.rig.setMode(a.mode, true); this.replay.ui?.setLabel(a.label); },
      () => { this.replay.slow = !this.replay.slow; },
      () => this.lastResults?.(),
    );
  }
  private replayStart(c: Clip) { return c.frames[0].t + (c.endless ? 0 : 0.5); }

  private updateReplay(dt: number, inp: InputState) {
    const clip = this.clip!;
    const pose = defaultPose();
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), vel = new THREE.Vector3();
    const f = sampleFrames(clip.frames, this.replay.t, pose, pos, quat, vel);
    const phase = PHASE_FROM_CODE[f.phase];
    const rate = !this.replay.slow ? 1 : phase === 'air' && f.z > COURSE.knuckleZ - 4 ? 0.35 : f.z > COURSE.slowStartZ && f.z < COURSE.landingStartZ ? 0.5 : 1;
    this.replay.t += dt * rate;
    this.syncRider(pos, quat, pose);
    this.rig.update(dt * rate, pos, vel, { landing: clip.landing, airTime: 1, speed: f.speed });
    if (inp.confirm || inp.pause) { this.lastResults?.(); return; }
    if (this.replay.t > this.replay.end + 0.3) {
      // loop to the next angle automatically
      this.replay.t = this.replayStart(clip);
      this.replay.angle = (this.replay.angle + 1) % REPLAY_ANGLES.length;
      const a = REPLAY_ANGLES[this.replay.angle];
      this.rig.setMode(a.mode, true);
      this.replay.ui?.setLabel(a.label);
    }
  }

  // ------------------------------------------------------------------ menu demo / garage
  /** Behind the menu a scripted rider laps the endless line. */
  private startDemo() {
    const st = this.stats();
    this.demo = { run: new RunSim(st.board, st.response, { wind: 0, snowSpeed: 1 }, true), inp: blankInput(), n: 0, acc: 0 };
    this.setVenue('line', 'gold');
    this.rig.setMode('follow', true);
    const wide = window.innerWidth > window.innerHeight;
    this.rig.frame(wide ? 0.2 : 0.1, wide ? 0 : -0.25);
  }

  private updateDemo(dt: number) {
    const D = this.demo!;
    const run = D.run, onDeck = run.phase === 'ride' && run.pos.z > COURSE.slowStartZ && run.pos.z < COURSE.landingStartZ;
    D.acc = Math.min(0.1, D.acc + dt * (onDeck ? 0.6 : 1));
    while (D.acc >= SIM_DT) {
      D.acc -= SIM_DT;
      autopilot(run, PILOT_TRICKS[D.n % PILOT_TRICKS.length], D.inp);
      run.step(SIM_DT, D.inp);
      for (const e of run.events.splice(0)) if (e.type === 'knuckle') {
        D.n++;
        if (D.n % 2 === 0) this.sky.setMood((['gold', 'dusk', 'night', 'day'] as const)[(D.n / 2) % 4], 4);
      }
    }
    this.syncRider(run.pos, run.quat, run.pose);
    this.runFx(dt, run);
    this.marker.update(false, run.pos, run.landingPoint, 0, false);
    const mode: CamMode = run.airborne ? 'air' : onDeck ? 'deck' : run.phase === 'landed' ? 'land' : 'follow';
    if (this.rig.mode !== mode) this.rig.setMode(mode);
    this.rig.update(dt, run.pos, run.vel, { landing: run.landingPoint, airTime: run.tricks.airTime, speed: run.speed });
  }

  private updateGarage(dt: number) {
    const z = COURSE.deckStartZ + 4, x = -3;
    this.fallbackPos.set(x, groundY(x, z) + 0.87, z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -0.35 + Math.sin(this.t * 0.4) * 0.55);
    const pose = defaultPose(); pose.time = this.t; pose.crouch = 0.12; pose.armsOut = 0.15; pose.look = 0.5 + Math.sin(this.t * 0.7) * 0.5;
    this.syncRider(this.fallbackPos, q, pose);
    this.rig.update(dt, this.fallbackPos, new THREE.Vector3(0, 0, 1));
  }

  private updateIdleRider(dt: number) {
    const run = this.run;
    if (!run) return;
    if (run.endless) run.lastLife = true;
    // keep the rider standing where they stopped, celebrating or lying in the snow
    run.step(dt, blankInput());
    this.syncRider(run.pos, run.quat, run.pose);
    this.rig.update(dt, run.pos, run.vel, {});
  }
}

function blankInput(): InputState {
  return { x: 0, y: 0, pop: false, grab: null, tweak: 0, switchStance: false, pause: false, retry: false, confirm: false, source: 'keys' };
}
/** Reads a challenge link. Anything malformed is ignored. */
function readRival() {
  const q = new URLSearchParams(location.search), score = Math.floor(Number(q.get('beat')));
  if (!Number.isFinite(score) || score <= 0 || score > 1e9) return null;
  const name = (q.get('by') ?? '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 12).toUpperCase();
  return { name: name || 'A FRIEND', score };
}
function sum(a: number[]) { return a.reduce((x, y) => x + y, 0); }
function nextFrame() { return new Promise<void>(r => requestAnimationFrame(() => r())); }

