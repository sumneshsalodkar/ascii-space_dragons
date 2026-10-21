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

- Planets follow Keplerian orbits from J2000 elements, so the scene opens on
  today's actual positions, and the Moon's phase matches the real date.
- Sunlight is a Lambert term from the Sun's true direction, so phases,
  terminators, Saturn's ring shadow and the planet's shadow on its rings come
  from the geometry. Spin axes keep their real tilts.
- Scaled for the screen: distance from the Sun is logarithmic, sizes are
  square-root, the Moon sits much closer to Earth than it really does, and
  spin is slowed 30× so fast rotators don't flicker.

## Source and license

The engine in `src/` comes from
[stackedlol/ascii-sharks](https://github.com/stackedlol/ascii-sharks), which
has no license file. This repository is private and for personal use only.
Don't publish or share it without the upstream author's permission.
