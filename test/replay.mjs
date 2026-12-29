/* SKYHOOK - a recorded run, played again without a screen, gives the same run.
 *
 * test/fixtures/replays.json holds 48 runs recorded in Chromium, Firefox and
 * WebKit (test/replay_live.mjs --record): first runs with the tutorial, with
 * and without a miss in it, each way a run can end, runs
 * of three seconds and of several minutes, 24 to 144 frames a second, uneven
 * frames, stalls and pauses, a phone window and a desktop one. Each must come
 * out exactly: score, hooks, altitude, time and every release.
 *
 * If this fails after a change to js/game.js or js/utils.js, the change moved
 * the simulation. When that is what you want, read the note at SK.SIM in
 * js/game.js: a new number, and new recordings.
 *
 * Run: node test/replay.mjs   (plain Node, a few seconds)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGame, checkRun, play, badReplay, MAX_RELEASES, MAX_TICKS } from '../supabase/functions/check-run/replay.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const text = f => fs.readFileSync(path.join(HERE, '..', f), 'utf8');
const runs = JSON.parse(text('test/fixtures/replays.json'));

let fails = 0;
let total = 0;
function check(name, ok, detail = '') {
  total++;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

const script = f => new Function('window', 'document', 'navigator', 'Math', text(f));
const scripts = { utils: script('js/utils.js'), urgency: script('js/urgency.js'), game: script('js/game.js') };
const SK = loadGame(scripts);
const gameFor = sim => (sim === SK.SIM ? SK : null);
const result = row => checkRun(gameFor, row).result;
const copy = r => JSON.parse(JSON.stringify(r));

/* ---------------------------------------------------- the same run comes out */

const from = [...new Set(runs.map(r => r.from))].sort().join(', ');
check('recordings from three browser engines', from === 'chromium, firefox, webkit' && runs.length === 48, `${runs.length} from ${from}`);
check('they are of the simulation the page runs now', runs.every(r => r.replay.sim === SK.SIM), `SK.SIM is ${SK.SIM}`);

const t0 = performance.now();
const wrong = [];
for (const [i, r] of runs.entries()) {
  const { result, got } = checkRun(gameFor, r);
  const t = r.telemetry;
  if (result !== 'match' || got.rel !== t.rel || got.miss !== t.miss || got.forced !== t.forced ||
      JSON.stringify(got.off) !== JSON.stringify(t.off)) wrong.push(i);
}
const ms = performance.now() - t0;
const ticks = runs.reduce((a, r) => a + r.replay.n, 0);
check('every recording gives the same score, hooks, altitude, time and releases', !wrong.length,
  wrong.length ? 'not runs ' + wrong.join(' ') : `${ticks} ticks in ${Math.round(ms)} ms`);

/* What the recordings run into. A change to a rule that none of them meets
   would pass here unseen. */
const ends = {}, tut = { missed: 0, clean: 0, none: 0 };
for (const r of runs) {
  const g = new SK.Game();
  play(SK, r.replay, g);
  ends[g.cause] = (ends[g.cause] || 0) + 1;
  tut[!r.replay.tut ? 'none' : g.tutMisses ? 'missed' : 'clean']++;
}
check('every way a run can end', ['edge', 'fell', 'meteor'].every(c => ends[c] > 0) && Object.keys(ends).length === 3, JSON.stringify(ends));
check('without the tutorial, with it, and with a miss in it', tut.none > 0 && tut.clean > 0 && tut.missed > 0, JSON.stringify(tut));
check('short and long', Math.min(...runs.map(r => r.duration_ms)) < 10000 && Math.max(...runs.map(r => r.duration_ms)) > 240000);

/* Two engines may differ in the last bits of sin, cos, atan2, pow and hypot.
   The simulation does its own; prove it with an engine that is far off, so
   that one use anywhere in the simulation shows. */
const off = Object.create(Math);
let used = 0;
for (const f of ['sin', 'cos', 'tan', 'atan', 'atan2', 'pow', 'exp', 'log', 'hypot'])
  off[f] = (...a) => { used++; return Math[f](...a) * 0.6 + 0.3; };
const SKoff = loadGame(scripts, off);
check('an engine with other trigonometry gives the same runs',
  runs.every(r => checkRun(() => SKoff, r).result === 'match'), `${used} calls outside the simulation`);

/* The answer must not depend on what was played before in the same process. */
check('the order does not matter', [...runs].reverse().every(r => result(r) === 'match'));

/* ------------------------------------------------------ anything else does not */

const changed = (name, edit, want = 'mismatch') => {
  const bad = runs.filter(r => { const c = copy(r); edit(c); return result(c) !== want; });
  check(name, !bad.length, bad.length ? `${bad.length} of ${runs.length} did not` : want);
};
changed('one point more', r => { r.score += 1; });
changed('one point less', r => { r.score -= 1; });
changed('one hook more', r => { r.hooks += 1; });
changed('one metre more', r => { r.altitude += 1; });
changed('one millisecond more', r => { r.duration_ms += 1; });
changed('the next seed', r => { r.replay.s = (r.replay.s + 1) >>> 0; });
changed('one tick more', r => { r.replay.n += 1; });
changed('one tick less', r => { r.replay.n -= 1; });
changed('the last release left out', r => { r.replay.r.pop(); });
changed('a simulation nobody knows', r => { r.replay.sim = 999; }, 'unknown_sim');

/* One release moved by one tick is another flight. It can end in the same
   score only by chance, so count instead of asking for every run. */
let moved = 0;
for (const r of runs) {
  const c = copy(r);
  c.replay.r[c.replay.r.length >> 1] += 1;
  if (result(c) === 'mismatch') moved++;
}
check('one release moved by a hundred-and-twentieth of a second', moved === runs.length, `${moved} of ${runs.length} no longer match`);

/* ------------------------------------------------------- recordings it refuses */

const good = runs[0].replay;
const refuse = (name, rec, want) => check(name, badReplay(rec) === want && result({ ...runs[0], replay: rec }) === want, want);
refuse('no recording', null, 'malformed');
refuse('a list', [], 'malformed');
refuse('text', 'x', 'malformed');
refuse('an unknown format', { ...good, v: 2 }, 'malformed');
refuse('a seed that is not a whole number', { ...good, s: 1.5 }, 'malformed');
refuse('a seed above 32 bits', { ...good, s: 4294967296 }, 'malformed');
refuse('no ticks', { ...good, n: 0 }, 'malformed');
refuse('releases that are not a list', { ...good, r: { length: 1 } }, 'malformed');
refuse('a release before the last one', { ...good, r: [100, -1] }, 'malformed');
refuse('a release that is text', { ...good, r: ['100'] }, 'malformed');
refuse('a release after the end', { ...good, r: [good.n] }, 'malformed');
refuse('more than an hour', { ...good, n: MAX_TICKS + 1 }, 'too_long');
refuse('too many releases', { ...good, r: Array(MAX_RELEASES + 1).fill(1) }, 'too_long');

/* The longest run it accepts, so the cost of one check is a known number. */
const idle = { ...good, n: MAX_TICKS, r: [] };
const t1 = performance.now();
check('an hour in orbit is played to the end and has no result', result({ ...runs[0], replay: idle }) === 'mismatch',
  `${Math.round(performance.now() - t1)} ms`);

/* ------------------------------------------------------------ what a run keeps */

const g = new SK.Game();
g.tutorialDone = true;
g.start(5);
check('a run on a named seed is recorded under that seed', g.replay().s === 5 && g.replay().t === null && g.replay().tut === 0);
g.drawSeed = () => ({ seed: 77, ticket: 'u.9', owner: 'me' });
g.state = 'title';
g.start();
check('a run started without a seed uses the one it was given', g.seed === 77 && g.replay().t === 'u.9' && g.replay().s === 77);
g.state = 'title';
g.start(5);
check('a named seed wins and carries no ticket', g.seed === 5 && g.replay().t === null);
g.drawSeed = () => null;
g.state = 'title';
g.start();
check('none to give: the run starts anyway, with a seed of its own', g.state === 'playing' && g.replay().t === null);

/* A new run starts from nothing, also when the last one ended close to a body. */
const second = new SK.Game();
second.tutorialDone = true;
second.start(5);
for (let i = 0; i < 20000 && !second.predict.node; i++) second._tick();
const near = !!second.predict.node;
second.state = 'title';
second.start(5);
second.action();
second._tick();
const fresh = new SK.Game();
fresh.tutorialDone = true;
fresh.start(5);
fresh.action();
fresh._tick();
check('a tap before the first tick is graded the same in a first and in a second run',
  near && JSON.stringify(second.telemetry()) === JSON.stringify(fresh.telemetry()), JSON.stringify(second.telemetry()));

/* The game's own maths: right to the last few bits, and never stuck. */
const unlike = [];
const agree = (name, got, want) => { if (!(Object.is(got, want) || Math.abs(got - want) <= 1e-14 * Math.max(1, Math.abs(want)))) unlike.push(`${name}: ${got} for ${want}`); };
for (let i = -4000; i <= 4000; i++) {
  const x = i * 0.0317;
  agree(`sin ${x}`, SK.sin(x), Math.sin(x));
  agree(`cos ${x}`, SK.cos(x), Math.cos(x));
  agree(`atan2 ${x}`, SK.atan2(x, 7 - i % 15), Math.atan2(x, 7 - i % 15));
  agree(`pow ${x}`, SK.pow(2, x / 10), Math.pow(2, x / 10));
}
for (const b of [0, -1, Infinity, -Infinity, NaN]) agree(`pow of ${b}`, SK.pow(b, 0.5), Math.pow(b, 0.5));
check('sine, cosine, angle and power agree with the built-in ones', unlike.length === 0, unlike.slice(0, 3).join('; '));

/* Two taps closer than this are one. No recording has a pair that close. */
const tap = after => { second.lastActionT = 1; second.time = 1 + after; second.queuedAction = false; second.action(); return second.queuedAction; };
check('the second of two taps counts from 40 ms on', !tap(0.0399) && tap(0.0401));
g.relGaps = Array(MAX_RELEASES + 1).fill(1);
check('a recording that grew too long is left out', g.replay() === null);

console.log(`\n${total - fails}/${total} checks passed`);
process.exit(fails ? 1 : 0);
