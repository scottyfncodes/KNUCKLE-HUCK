# KNUCKLE HUCK

An arcade snowboarding game about one thing: hitting the knuckle of a massive Big Air jump and doing something spectacular with it. Mobile-first web game (iPhone Safari + desktop), by **HaveAnApp**.

## Play

- **The launch is two beats, in slow motion.** The deck plays in "knuckle time": **tap POP on the orange line to hop**, land it and the board rebounds, then **hold POP and release on the blue knuckle line to huck**. A well-timed hop adds pop and scores as Setup; push the stick sideways during the hop for a hop 180 and hit the knuckle switch. Time snaps back to full speed the moment you leave the snow.
- **Touch:** drag the left side to steer (up = tuck, down = check speed; on the deck up/down = nose/tail press). POP is on the right. In the air the stick spins (left/right) and flips (up/down), and the POP button becomes a **grab wheel** laid out like your board: nose up, tail down, toe edge left, heel edge right. Drag past the rim to tweak. Let go of everything before touchdown.
- **Keyboard:** arrows/WASD, tap `Space` to hop, hold & release `Space` to huck, `E` switch stance, grabs `J` indy · `U` mute · `O` melon · `P` method · `L` stalefish · `I` nose · `K` tail, `Shift` tweak, `Esc` pause, `Enter`/`R` next run.
- **Gamepad:** left stick, `A` pop; in the air `X/Y/B/A/LB/RB/LT` grab, `RT` tweak.

### Full Send

The headline mode: one endless line, knuckle after knuckle, three lives.

- **Chain:** every clean trick you have not just done adds a link and multiplies the next score, up to ×10. A bail or rolling a knuckle without hucking drops it to ×1.
- **Variety:** the judges go by rotation. One they have not seen in your last five tricks pays ×1.5; one from your last two pays half and adds no link, whatever the grab, direction or stance. Grabs still earn style, creativity and most of the calls, and on a straight air the grab *is* the trick.
- **Judges' call:** each knuckle they ask for something. Land it for double points and an extra link. They start with the basics (grab, 360, Method, backflip) and hold each one until you have landed it; a bigger version is only asked for after the smaller one.
- **On the approach:** smash snowmen for points, collect H-U-C-K for a life, stay out of the snowcat's way.
- **MEGA HUCK:** fill the Sick Meter and the next pop goes much bigger, at the top score multiplier.
- **Stages:** every four knuckles, once you have landed two clean tricks at the current speed, the light changes (Bluebird, Golden Hour, Last Chair, Night Session, Whiteout), the slow motion gets shorter and the judges get pickier.
- **Challenge a friend:** the end screen shares a link (`?beat=SCORE&by=NAME`) that sets your score as their target. Scores in links are not verified.

Other modes: **Big Air Jam** (4 attempts, best two different tricks count, vs. a field of rivals), **Score Attack** (6 levels), **Trick Challenges** (15), **Free Ride**, **Daily Huck** (date-seeded setup: loaner board, wind, snow speed, bonus grab).

## Develop

```bash
npm install
npm run dev      # vite dev server
npm test         # headless checks of the endless line: course, ride and rules
npm run build    # type-check + production build to dist/ (includes offline service worker)
```

Automated visual testing: `?bot=0|1|2` drives runs with a scripted rider.

## Architecture

Vite + TypeScript + Three.js. No image or audio assets — textures, venue, rider, sound effects and music are all generated at runtime, so the game works offline and installs to the iPhone Home Screen.

| System | File | Notes |
| --- | --- | --- |
| Course / knuckle geometry | `src/physics/course.ts` | Slope key points → integrated height profile with continuous curvature. Deck, rounded knuckle, landing, landing transition, side walls. |
| Rider physics | `src/physics/rider.ts` | Grounded carving with gravity, friction, scrub and drag; a ballistic test each step lets the convex knuckle launch you on its own; pop impulse along the surface normal scaled by charge and timing. |
| Trick controller | `src/tricks/tricks.ts` | Integrated spin/flip with arcade "commit" assist, grab chains, tweaks, late detection, switch, nollie, naming (Cab, Rodeo, Cork, Misty, Double…). |
| Scoring + Sick Meter | `src/scoring/scoring.ts` | Amplitude, Difficulty, Style, Creativity, Progression × Execution × Combo × Sick. Landing evaluation (impact, rotation error, prep, zone). |
| Full Send rules | `src/game/line.ts` | Lives, chain, judges' calls, stages, pickups. Pure logic, covered by `npm test`. |
| Scripted rider | `src/game/autopilot.ts` | Rides the line behind the menu, for `?bot=` and in the tests. |
| Run state machine | `src/game/run.ts` | One attempt: ready → ride → air → landed/crash. On the endless line it rolls on to the next knuckle or respawns. Produces rider transform + pose, records replay frames. Pure simulation, no rendering. |
| Orchestration / modes | `src/game/game.ts` | Fixed 120 Hz sim, events → audio/HUD/FX, sessions, persistence, replays, menu demo, adaptive quality. |
| Rider | `src/render/riderModel.ts` | Procedural puppet with 2-bone IK legs/arms; grabs move hands to real points on the board, tweaks rotate the board about the centre of mass. |
| Camera | `src/render/camera.ts` | Approach, launch, air, landing, crash, and 4 replay angles. |
| Venue | `src/render/environment.ts` | Aspen-inspired Big Air venue: terrain, dye lines, mountains, trees, start tower, fences, banners, judges tower, crowd, chairlift. |
| Endless mountain | `src/render/lineVenue.ts` | One 160 m segment cloned four times and leapfrogged ahead of the rider, plus the pickups. |
| Sky and light | `src/render/atmosphere.ts` | Five moods that cross-fade: sky, sun, fog, stars, aurora, snowfall, floodlights. |
| Input | `src/input/input.ts` | Touch (floating stick, pop button, grab wheel), keyboard, gamepad → one state. |
| Audio | `src/audio/audio.ts` | WebAudio synthesis for snow, pops, landings, crowd; generative soundtrack; Web Speech announcer with captions. |
| UI | `src/ui/*` | HUD and screens in plain DOM/CSS. |
| Save | `src/state/save.ts` | localStorage progress, loadout, unlocks, personal bests. |

Tuning helpers: `scripts/sim.ts` and `scripts/runsim.ts` run the physics headless (`runsim` sweeps approach speed × hop timing × huck timing and fails loudly if any clean input crashes) (`npx esbuild scripts/runsim.ts --bundle --platform=node --format=esm --outfile=/tmp/runsim.mjs && node /tmp/runsim.mjs`).
