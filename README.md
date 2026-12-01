# ascii-space_dragons

ascii art final boss: two dragons flying through a solar system, every pixel a character.

## what's in the sky

- **the solar system.** planets, moons, the asteroid belt and stars, all drawn as ascii on the GPU (`src/finesky.ts`).
- **the dragons.** one photo of a white dragon, turned into a 3D puppet with real wingbeats, then back into characters every frame (`src/puppet.ts`).
- **the tour.** the camera starts at Earth, hangs around each planet for 5–10 minutes, then flies to the next. on trips the dragons fly in formation and swerve around planets instead of through them (`src/world.ts`, `src/solar.ts`).
- **the belt.** crossing it, rocks fly past in front of and behind the dragons (`src/beltfield.ts`).
- **meteor showers.** every few minutes at a stop (`src/events.ts`).

## run it

```sh
npm install && npm run dev
```

open http://localhost:5173. `npm run build` builds it, `npm run typecheck` checks it.

### knobs (url params)

| param | what it does |
|---|---|
| `?ff=10` | fast-forward everything 10×, with a clock (15 min plays in 90 s) |
| `?focus=saturn` | start at a stop (`mercury` → `neptune`, default `earth`) |
| `?hold` | stay at that stop |
| `?dwell=10` | leave each stop after 10 s instead of 5–10 min |
| `?speed=200` | run the clock faster |
| `?look=mercury` | park the camera on any planet, stop or not |
| `?event=meteors` | meteor shower a few seconds in |
| `?bigsky=5` | chunkier background characters (5 px wide) |
| `?sharks=crimson,emerald` | pick the dragons (`crimson`, `emerald`, `violet`, `gold`; first is biggest). `?sharks=` hides them |
| `?silhouette` | flat-colour dragons, to check the outline |
| `?debug` | `engine` in the console, plus `await devsim.measure(600)` for flight stats |

## run it behind T3 Code

the scene lives behind the T3 Code (Nightly) chat, dimmed so you can still read (`t3/inject.ts`).

```sh
npm run t3
```

builds the scene, opens T3 Code (or quietly restarts it if it was opened normally), and loads the dragons in. keep it running and the scene comes back whenever the window reloads. Ctrl+C or quitting T3 stops it.

**no terminal version:** run `npm run t3:app` once to install **T3 Space** in `/Applications`, then just open that instead of T3 Code. rerun it if you move the repo or update Node. after a T3 update, open T3 Space again.

**easy on the battery:** 60 fps while T3 is in front, 30 fps behind other apps or on battery, paused when T3 is hidden or you've been away 5 minutes. the dragons move the same either way.

## real vs. made up

- **real:** planets sit where they actually are today (Keplerian orbits from J2000), the Moon too, and spin axes keep their real tilts.
- **made up:** one soft light from the top left, so no night sides or phases. Saturn's rings are always open (in real life they're nearly edge-on right now).
- **squished to fit:** orbits are evenly spaced so planets never crowd, sizes are compressed, moons hug their planets, spin is 30× slower and other planets' moons orbit 20× slower, so nothing flickers.
