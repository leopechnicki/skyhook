# check-run

Plays a saved run again and compares the result with the saved one.

A run in SKYHOOK is decided by its seed, by whether it began in the tutorial,
and by the ticks at which the player let go. `Game.replay()` in `js/game.js`
returns exactly that, and `replay.mjs` here plays it again without a screen.

There is one copy of the rules. `replay.mjs` loads `js/utils.js`,
`js/urgency.js` and `js/game.js`, and holds no rule of its own. The page does
not load `js/urgency.js` while `SK.URGENCY` is `'off'`: without it and with it
switched off, every run is the same.

| file | |
|---|---|
| `replay.mjs` | plays a recorded run on the game's own code |
| `handler.mjs` | the web service: takes open runs from the database, plays them, writes down the result |
| `sims.json` | older simulations and the commit each one was in |

The database half is section 3d of `supabase/schema.sql`: the seeds, the table
`run_checks` with one state per run (listed there), and the two functions this
one may call. `test/check_run_db.mjs` runs both halves together.

## Build and deploy

`node scripts/build-check-run.mjs` writes `dist/check-run/index.ts`, one file
without imports. Commit first: the build number names the commit.

Apply `supabase/schema.sql` before the function, and the function before a
game that needs it. In the Supabase dashboard: **Edge Functions**, the function
`check-run`, tab **Code**, paste the file, **Deploy**. **Verify JWT** is off:
the caller only names a run and learns nothing about it. It needs no secret of
its own; the project's keys are in its environment.

To see that it works, look at the newest checks and their build:

    select score_id, state, build, browser, settled_at
      from public.run_checks order by score_id desc limit 20;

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
3. In `sims.json`, name the last commit that had the old one, as
   `"1": "<commit>"`. The build takes its `js/utils.js`, `js/game.js` and,
   where there is one, `js/urgency.js` from git, so runs from pages and apps
   that are still on it can be checked. Keep a line for as long as such runs
   may come in.
4. Deploy the function before the game. A run that comes too early for it gets
   the state `unknown_sim` and is checked by the first function that knows it.

A change to drawing, sound, particles, menus or text is not one.

`js/urgency.js` is a prototype and off, so it is not one either, yet. Another
value of `SK.URGENCY` is: then do the four steps, load the file in
`index.html`, and add the new ends `sank` and `nova` to the list in
`test/replay.mjs`. A run in any other mode than `SK.URGENCY` has no recording.
