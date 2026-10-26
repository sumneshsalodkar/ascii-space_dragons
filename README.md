# ascii-space_dragons

An ASCII solar system with two dragons flying through it, drawn on a canvas.

## What it is

- The planets, Moon, asteroid belt and stars are drawn as a grid of ASCII
  characters, rendered with WebGL2 (`src/finesky.ts`) from a glyph atlas.
- Two dragons fly over the scene. Each is the white dragon from a photo
  (`src/assets/dragon-cutout.png`), posed as a simple 3D puppet
  (`src/puppet.ts`) with natural wingbeats, then converted to characters on a
  finer grid of its own.
- The camera tours the planets from Mercury to Neptune, starting at Earth. It
  dwells at each stop for 5–10 minutes, then travels to the next one. On a
  trip the dragons fly in formation with the view, and they arc around planets
  rather than through them (`src/world.ts`, `src/solar.ts`).
- Crossing the asteroid belt, rocks pass both behind and in front of the
  dragons (`src/beltfield.ts`). Every few minutes at a stop, a meteor shower
  streaks out from one corner of the sky (`src/events.ts`; `?event=meteors`
  shows one a few seconds in).

## Run locally

```sh
npm install && npm run dev
```

The dev server uses Vite's default port (5173); the repo sets no other.
`npm run build` builds the app and `npm run typecheck` runs `tsc --noEmit`.

To review a whole session quickly, `?ff=10` fast-forwards everything (dragons,
camera tour, travel and orbits) 10×, with a clock showing time into the
session: 15 minutes plays in 90 seconds.

URL parameters:

- `?focus=saturn` starts the camera at a stop (`mercury` to `neptune`; a
  session opens at `earth`).
- `?hold` keeps the camera on that stop.
- `?dwell=10` moves on after 10 seconds instead of 5–10 minutes.
- `?speed=200` runs the clock faster.
- `?look=mercury` holds the camera on any planet, including ones that aren't
  stops.
- `?bigsky=5` draws the background (not the dragons) in characters 5 screen
  pixels wide.
- `?sharks=` hides the dragons. `?sharks=crimson,emerald` picks which dragons
  fly (`crimson`, `emerald`, `violet`, `gold`); the first is the biggest.
- `?silhouette` draws each dragon in one flat colour to check its outline
  reads.
- `?debug` exposes the engine as `engine` in the console and loads the flight
  measurements. In the console, `await devsim.measure(600)` runs 600 seconds of
  simulation fast and reports U-turns on trips, off-screen time, overlap and
  turning smoothness.

## Running in T3 Code

The scene can also run behind the T3 Code (Nightly) chat window, dimmed so the
text stays readable (`t3/inject.ts`).

```sh
npm run t3
```

This command builds the scene, starts T3 Code if needed, and loads the scene.
No need to quit first: if T3 Code was opened normally, the command quits it
gracefully and restarts it with the debugging port (127.0.0.1:9333). It waits
up to 20 seconds for T3 Code to quit and never force-kills it. Run it again to
load an updated scene into T3 Code; `node t3/launch.mjs --inject` still works
as an alias.

Keep the command running so the scene returns whenever the window reloads.
Ctrl+C or quitting T3 Code stops the command. After Ctrl+C, the scene stays
until the window reloads. Quitting and opening T3 Code normally goes back to
the plain app.

Run `npm run t3:app` once to install "T3 Space" in `/Applications`, next to T3 Code.
Open it instead of T3 Code to load the scene without a terminal.
Rerun the command after moving the repo or updating Node.js. When T3 Code
updates itself it restarts without the scene: open T3 Space again.

To save power in T3 Code, the scene runs at 60 fps while T3 Code is in front,
30 fps behind other apps or on battery, and pauses when T3 Code has been in
the background for five minutes with no input, or while its window is hidden
or covered (`POWER` in `t3/inject.ts`).
The dragons move the same either way.

## What's real and what's scaled

- Real: planets follow Keplerian orbits from J2000 elements, so the scene
  opens on today's actual positions, and the Moon sits where it really is
  relative to the Sun. Spin axes keep their real tilts, apart from Saturn's.
- Fantasy: every body is lit by one soft key light from the viewer's upper
  left, so each shows a full disc with no night side or phases. Saturn's axis
  is fixed relative to the viewer so its rings always show open; its real axis
  leaves them near edge-on for years at a time, as they are now.
- Scaled for the screen: orbits are spaced evenly by order from the Sun
  (Mercury, Venus, Earth, Mars, the belt, Jupiter and so on, each one ring
  further out, the giants a little further apart), so neighbours never crowd
  even when they line up; sizes are compressed, moons sit much closer to their
  planets than they really do, spin is slowed 30× and other planets' moons
  orbit 20× slower, so nothing flickers or races.

## Credits

Planet shading and see-through rings follow
[cosmos.js](https://github.com/mattsaund/cosmos.js) by Matthew Saunders (MIT).
Directional edge glyphs and the warm/cool rim follow
[ASCII Forge](https://github.com/mokn/ascii-forge) (MIT). Dragon wing timing
first followed [agent-petrel](https://github.com/zuomeizuoyang/agent-petrel)
(MIT).

These have no license and are used here for personal use only, like the
engine itself: the rigid shoulder frame, wingbeat reach, upstroke sweep,
banking and wingtip trails follow
[ascii-birds](https://github.com/FP2003/ascii-birds); the oversized head and
the far/inside wing shading follow
[ascii-animation](https://github.com/kim-wing/ascii-animation); the eye glow
and blink follow [pretext-playground](https://github.com/jsnjfz/pretext-playground);
the offset rows of scales follow
[LongXingDaDa](https://github.com/bloomingbridges/LongXingDaDa).

## Source and license

The engine in `src/` comes from
[stackedlol/ascii-sharks](https://github.com/stackedlol/ascii-sharks), which
has no license file. This repository is private and for personal use only.
Don't publish or share it without the upstream author's permission.
