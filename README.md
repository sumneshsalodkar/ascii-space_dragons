# ascii-space_dragons

Dragons flying across the solar system, drawn in ASCII on a canvas.

## Status

This is the starting base: an unmodified copy of the
[stackedlol/ascii-sharks](https://github.com/stackedlol/ascii-sharks) engine
(commit `c521e24`). The ocean, sharks and fish will be replaced step by step
with space, planets and dragons.

## Run locally

```sh
npm install && npm run dev
```

To review a whole session quickly, `?ff=10` fast-forwards everything (dragons,
camera tour, travel and orbits) 10×, with a clock showing time into the
session: 15 minutes plays in 90 seconds.

Debug URL parameters: `?focus=saturn` starts the camera at a stop (any
planet, `mercury` to `neptune`; a session opens at `earth`), `?speed=200` runs
the clock faster, `?hold` keeps the camera on that stop, `?dwell=10` moves on
after 10 seconds instead of 5–10 minutes, `?look=mercury` holds the camera on
any planet, `?debug` exposes the engine to the console, `?bigsky=5` draws the background (not the dragons) in characters 5 screen pixels wide, `?sharks=`
hides the dragons, and `?silhouette` draws each dragon in one flat colour to
check its outline reads.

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
  even when they line up; sizes are
  compressed, moons sit much closer to their planets than they really do,
  spin is slowed 30× and other planets' moons orbit 20× slower, so nothing
  flickers or races.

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
