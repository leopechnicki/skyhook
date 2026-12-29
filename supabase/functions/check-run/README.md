# check-run

Plays a saved run again and compares the result with the saved one.

A run in SKYHOOK is decided by its seed, by whether it began in the tutorial,
and by the ticks at which the player let go. `Game.replay()` in `js/game.js`
returns exactly that, and `replay.mjs` here plays it again without a screen.

There is one copy of the rules. `replay.mjs` loads `js/utils.js` and
`js/game.js`, the files the page loads, and holds no rule of its own.

## Why the game has its own sine

`Math.sin`, `cos`, `atan2`, `pow` and `hypot` may differ in the last bit from
one browser engine to the next. In this game a last bit grows into another
flight within a minute. `js/utils.js` therefore has its own versions, built
from `+ - * /` and `Math.sqrt`, which every engine must round the same way.
Use `SK.sin` and the others for anything a run depends on; `Math.sin` is fine
for drawing and particles. `test/replay.mjs` fails if one slips in.

## When the simulation changes

Any change that can end the same taps on the same seed differently is a new
simulation. `test/replay.mjs` fails when one of its recorded runs comes out
differently. They cover each way a run can end, the tutorial with and without a
miss, and hours of play, but not every line: think, do not only run the test.

1. Raise `SK.SIM` in `js/game.js`.
2. Record new runs: `npx playwright install firefox webkit`, then
   `node test/replay_live.mjs --record`.

A change to drawing, sound, particles, menus or text is not one.
