/* SKYHOOK - play a recorded run again, without a screen.
 *
 * There is ONE copy of the game's rules: js/utils.js, js/urgency.js and
 * js/game.js. This file holds none of them. It gives those scripts just enough
 * of a page to load (no canvas, no sound, no particles), feeds a recorded run
 * through the game's own action() and _tick(), and reads the result off the
 * game.
 *
 * Plain JavaScript with no imports, so the same file runs in Node (test/
 * replay.mjs) and in the function that scripts/build-check-run.mjs builds.
 *
 * A recorded run is what Game.replay() in js/game.js returns:
 *   { v, sim, t, s, tut, n, r }
 */

/* 4,000 releases and one hour. The longest real run so far is under eleven
   minutes; the limits keep the work of one replay small and known. */
export const MAX_RELEASES = 4000;
export const MAX_TICKS = 432000;

function noop() {}

function fakeCanvas() {
  const ctx = new Proxy({}, {
    get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient')
      ? () => ({ addColorStop: noop }) : noop,
    set: () => true
  });
  return { width: 0, height: 0, getContext: () => ctx };
}

/* scripts: { utils, urgency, game }, each a function (window, document,
   navigator, Math) whose body is the text of that script. Simulations from before
   js/urgency.js come without it. `maths` is there for the test
   that proves the simulation does not use the engine's trigonometry. */
export function loadGame(scripts, maths = Math) {
  const win = {};
  const doc = { createElement: fakeCanvas };
  scripts.utils(win, doc, undefined, maths);
  const SK = win.SK;

  /* What the game calls and no rule depends on. */
  SK.Audio = {
    init: noop, resume: noop, setMuted: noop, hook: noop, shard: noop, warn: noop,
    snap: noop, death: noop, start: noop, best: noop, ui: noop
  };
  SK.Celestial = { signalCol: () => [0, 0, 0], accentCol: () => [0, 0, 0] };
  SK.Rocket = { heading: () => 0, turn: () => 0, nozzle: () => ({ x: 0, y: 0 }), FLAME_BURN: [0, 0, 0] };
  SK.Particles = function () {};
  SK.Particles.prototype = { spawn: noop, update: noop, clear: noop, draw: noop };

  if (scripts.urgency) scripts.urgency(win, doc, undefined, maths);
  scripts.game(win, doc, undefined, maths);
  /* The game runs without that file, by other rules. Here that is an error. */
  if (SK.URGENCY && SK.URGENCY !== 'off' && !SK.Urgency) throw new Error('js/urgency.js is missing');
  return SK;
}

const whole = (v, lo, hi) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/* '' when `rec` is a recorded run this file can read, else why not. */
export function badReplay(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return 'malformed';
  if (rec.v !== 1 || !whole(rec.sim, 1, 1e6) || !whole(rec.s, 0, 4294967295)) return 'malformed';
  if (rec.tut !== 0 && rec.tut !== 1) return 'malformed';
  if (!Array.isArray(rec.r) || !whole(rec.n, 1, Number.MAX_SAFE_INTEGER)) return 'malformed';
  if (rec.n > MAX_TICKS || rec.r.length > MAX_RELEASES) return 'too_long';
  let at = 0;
  for (const gap of rec.r) {
    if (!whole(gap, 0, MAX_TICKS)) return 'malformed';
    at += gap;
  }
  return rec.r.length && at >= rec.n ? 'malformed' : '';
}

/* Play it. Returns what the game says at the end, or null when the recording
   does not end the way a run ends: exactly at tick n, with every release used and
   logged again at the tick it came from. `g` is there for a test that wants to
   look at the game afterwards. */
export function play(SK, rec, g = new SK.Game()) {
  g.tutorialDone = !rec.tut;
  g.start(rec.s);

  let next = 0;
  let at = rec.r.length ? rec.r[0] : -1;
  for (let t = 0; t < rec.n; t++) {
    if (g.state !== 'playing') return null;
    if (t === at) {
      g.action();
      next++;
      at = next < rec.r.length ? t + rec.r[next] : -1;
    }
    g._tick();
  }
  if (g.state === 'playing' || g.relGaps.length !== rec.r.length || g.relGaps.some((gap, i) => gap !== rec.r[i])) return null;

  const t = g.telemetry();
  return {
    score: g.score, hooks: g.hooks, altitude: g.altitude,
    duration_ms: Math.round(g.time * 1000),
    rel: t.rel, miss: t.miss, forced: t.forced, off: t.off
  };
}

/* One saved run: { score, hooks, altitude, duration_ms, replay }.
   `gameFor(sim)` returns the loaded game of that version, or null.
   -> { result, got }, result one of
      match, mismatch, malformed, too_long, unknown_sim */
export function checkRun(gameFor, row) {
  const rec = row.replay;
  const bad = badReplay(rec);
  if (bad) return { result: bad, got: null };
  const SK = gameFor(rec.sim);
  if (!SK) return { result: 'unknown_sim', got: null };
  const got = play(SK, rec);
  const same = !!got && got.score === row.score && got.hooks === row.hooks &&
    got.altitude === row.altitude && got.duration_ms === row.duration_ms;
  return { result: same ? 'match' : 'mismatch', got };
}
