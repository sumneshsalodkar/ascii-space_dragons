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

Debug URL parameters: `?focus=saturn` starts the camera at a stop (`earth`,
`mars`, `belt`, `jupiter`, `saturn`, `uranus`, `neptune`), `?speed=200` runs
the clock faster, `?hold` keeps the camera on that stop, and `?sharks=` hides
the sharks.

## What's real and what's scaled

- Real: planets follow Keplerian orbits from J2000 elements, so the scene
  opens on today's actual positions, and the Moon sits where it really is
  relative to the Sun. Spin axes keep their real tilts, apart from Saturn's.
- Fantasy: every body is lit by one soft key light from the viewer's upper
  left, so each shows a full disc with no night side or phases. Saturn's axis
  is fixed relative to the viewer so its rings always show open; its real axis
  leaves them near edge-on for years at a time, as they are now.
- Scaled for the screen: distance from the Sun is logarithmic, sizes are
  compressed, the Moon sits much closer to Earth than it really does, and
  spin is slowed 30× so fast rotators don't flicker.

## Source and license

The engine in `src/` comes from
[stackedlol/ascii-sharks](https://github.com/stackedlol/ascii-sharks), which
has no license file. This repository is private and for personal use only.
Don't publish or share it without the upstream author's permission.
