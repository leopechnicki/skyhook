/* SKYHOOK urgency rules (js/urgency.js), without a browser.
 *
 * What a player may count on, each as a check that can fail:
 *   - off runs like js/game.js on its own, tick for tick;
 *   - staying on one body ends, and never sooner than promised;
 *   - nothing happens in flight, in the tutorial, on an amber body, in pause;
 *   - one release stops it, and it is still an ordinary shot;
 *   - the same seed and the same taps give the same run at any frame rate, and
 *     on the server (supabase/functions/check-run).
 *
 * Run:  node test/urgency.mjs
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGame, play } from '../supabase/functions/check-run/replay.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STEP = 1 / 120;
const MODES = ['star', 'orbit', 'both'];

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

function fakeCanvas() {
  const ctx = new Proxy({}, {
    get: (t, k) => /^create.*Gradient$/.test(String(k)) ? () => ({ addColorStop() {} }) : () => {},
    set: () => true
  });
  return { width: 0, height: 0, getContext: () => ctx };
}

function load(files) {
  const sandbox = { Math: Object.create(Math), Date, console, JSON, Proxy };
  vm.createContext(sandbox);
  sandbox.window = sandbox;
  sandbox.document = { createElement: fakeCanvas };
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sandbox);
    if (f === 'utils.js') sandbox.SK.Audio = new Proxy({}, { get: () => () => {} });
  }
  return sandbox.SK;
}
const PLAIN = load(['utils.js', 'celestial.js', 'rocket.js', 'game.js']);
const SK = load(['utils.js', 'celestial.js', 'rocket.js', 'urgency.js', 'game.js']);
const T = SK.Urgency.T;

/* A run at a fixed frame rate. `tap(g)` is asked before every tick of the
   simulation, so what it does cannot depend on the frame rate. */
function run(lib, mode, seed, { hz = 60, cap = 60, tap = () => false, tick = () => {}, setup = () => {} } = {}) {
  const g = new lib.Game();
  g.urgency = mode;
  g.skipTutorial(false);
  g.start(seed);
  setup(g);
  let ticks = 0;
  const inner = g._tick;
  g._tick = function () {
    if (tap(g)) g.action();
    inner.call(g);
    ticks++;
    tick(g, ticks);
  };
  while (g.state === 'playing' && ticks < cap / STEP) g.update(1 / hz);
  return { g, ticks, seconds: ticks * STEP };
}

/* Lets go when the shot passes closest to the nearest body, after `wait`
   seconds on this one. */
function aimer(wait = 0) {
  let node = null, since = 0;
  return g => {
    const p = g.player;
    if (p.mode !== 'orbit') return false;
    if (p.node !== node) { node = p.node; since = 0; }
    since += STEP;
    if (since < wait) return false;
    let to = null, best = Infinity;
    for (const n of g.nodes) {
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      if (!n.spent && n !== p.node && d < best) { best = d; to = n; }
    }
    if (!to) return false;
    const miss = ang => {
      const x = p.node.x + Math.cos(ang) * p.r, y = p.node.y + Math.sin(ang) * p.r;
      const vx = -Math.sin(ang) * p.dir, vy = Math.cos(ang) * p.dir;
      const along = (to.x - x) * vx + (to.y - y) * vy;
      return along > 0 ? Math.abs((to.x - x) * vy - (to.y - y) * vx) : Infinity;
    };
    const now = miss(p.ang);
    return now < 60 && miss(p.ang + g.angRate(p) * STEP) >= now;
  };
}

const trace = (lib, mode, seed, opts = {}) => {
  const rows = [];
  const r = run(lib, mode, seed, { cap: 90, tap: aimer(), ...opts,
    tick: g => rows.push(`${g.player.x},${g.player.y},${g.player.r},${g.camY},${g.score}`) });
  return rows.join('|') + r.g.cause + r.g.state;
};

/* ---- off, and the star that only watches, change nothing --------------- */
{
  const seeds = [4242, 1, 99991, 777777];
  check('off plays exactly like js/game.js without the urgency file',
    seeds.every(s => trace(PLAIN, 'off', s) === trace(SK, 'off', s)));
  check('a player who keeps moving plays the same run in every mode',
    seeds.every(s => ['star-show', ...MODES].every(m => trace(SK, m, s) === trace(SK, 'off', s))));
}

/* ---- a player who never taps ------------------------------------------- */
{
  const r = run(SK, 'off', 7, { cap: 300 });
  check('off: an orbit is still safe forever', r.g.state === 'playing', `${r.seconds.toFixed(0)} s`);
}
for (const mode of MODES) {
  const { g, seconds } = run(SK, mode, 7, { cap: 300 });
  check(`${mode}: a new player who never taps gets 10 to 45 s`, g.state !== 'playing' && seconds > 10 && seconds < 45,
    `${seconds.toFixed(1)} s, ${g.cause}`);
  check(`${mode}: the death is the one they were shown`, g.cause === (g.urg.voice === 'star' ? 'nova' : 'sank'));

  const later = run(SK, mode, 7, { cap: 300, setup: x => { x.hooks = 20; x.urg.dist = 0; } });
  check(`${mode}: later in a run, with the star at its nearest, a stay still gets 8 s`,
    later.seconds >= 8 - STEP && later.seconds < 45, `${later.seconds.toFixed(1)} s`);
}

/* ---- the fall itself ---------------------------------------------------- */
{
  let start = 0, lastR = Infinity, rose = false, fastest = 0, q = 0;
  const { g, ticks } = run(SK, 'orbit', 7, { tick: (x, t) => {
    if (!x.urg.sinking) return;
    if (!start) { start = t; x.restRate = x.angRate(x.player); }
    rose = rose || x.player.r > lastR; lastR = x.player.r;
    fastest = Math.max(fastest, x.angRate(x.player) / x.restRate); q = x.urg.q;
  } });
  check('the fall takes FALL seconds', Math.abs((ticks - start) * STEP - T.FALL) < 0.1, `${((ticks - start) * STEP).toFixed(2)} s`);
  check('it only ever goes down, and ends at the surface', !rose && q > 0.99);
  check('a sinking ship turns faster, never more than 1.5 times', Math.abs(fastest) > 1.3 && Math.abs(fastest) < 1.51, fastest.toFixed(2));
  check('the ship touches the body, not thin air', g.player.r - g.player.node.radius <= T.SURFACE + 0.5);
}
check('the last twentieth of the way of the star takes 2.5 s', 0.05 * T.DIST_MAX / T.PULL >= 2.5 - 1e-9);

/* ---- where nothing may happen ------------------------------------------ */
{
  const g = new SK.Game();
  g.urgency = 'both';
  g.start(7);
  for (let i = 0; i < 120 * 60; i++) g.update(1 / 60);
  check('the tutorial has no urgency', g.tutorial && g.state === 'playing' && g.urg.dist === T.DIST_START && g.urg.stay === 0);
}
{
  let sank = false;
  run(SK, 'both', 7, { cap: 3, setup: g => { g.player.node.type = 'decay'; g.urg.stay = 30; g.urg.dist = T.DIST_MAX; },
    tick: g => { if (g.player.mode === 'orbit') sank = sank || g.urg.sinking; } });
  check('an amber body keeps its own timer and never sinks', !sank);
}
{
  let was = null, drained = false, counted = false, flights = 0;
  for (const seed of [4242, 1, 99991]) {
    run(SK, 'both', seed, { cap: 60, tap: aimer(1), tick: g => {
      if (g.player.mode === 'fly') {
        flights++;
        if (was !== null && g.urg.dist < was) drained = true;
        if (g.urg.stay || g.urg.sinking) counted = true;
        was = g.urg.dist;
      } else was = null;
    } });
  }
  check('in flight the star gains nothing and no time counts', flights > 500 && !drained && !counted, `${flights} ticks of flight`);
}
{
  const { g } = run(SK, 'both', 7, { cap: 12 });
  const before = JSON.stringify([g.urg.stay, g.urg.dist, g.player.r]);
  g.state = 'paused';
  for (let i = 0; i < 600; i++) g.update(1 / 60);
  check('pause stops both', g.urg.sinking && JSON.stringify([g.urg.stay, g.urg.dist, g.player.r]) === before);
}
{
  const { g } = run(SK, 'star', 4242, { cap: 60, tap: aimer() });
  check('climbing puts distance back, up to the maximum', g.urg.dist > T.DIST_START && g.urg.dist <= T.DIST_MAX, `${Math.round(g.urg.dist)} px`);
}

/* ---- letting go stops it ------------------------------------------------ */
/* Every angle of the orbit, at a share `q` of the fall: how many of them are a
   shot that lands? */
function landing(q) {
  let hit = 0, all = 0;
  for (let seed = 1; seed <= 40; seed++) {
    for (let k = 0; k < 48; k++) {
      const g = new SK.Game();
      g.urgency = 'orbit';
      g.skipTutorial(false);
      g.start(seed * 101);
      const p = g.player, u = g.urg;
      if (q) {
        u._startFall(p);
        p.r = p.targetR = u.rest - (u.rest - u.surface) * q;
      }
      p.ang = k / 48 * Math.PI * 2;
      const from = p.node;
      g._release();
      for (let i = 0; i < 600 && g.state === 'playing' && p.mode === 'fly'; i++) g._tick();
      all++;
      if (p.mode === 'orbit' && p.node !== from) hit++;
    }
  }
  return hit / all;
}
{
  const rest = landing(0);
  for (const [q, least] of [[0.25, 0.8], [0.5, 0.8], [0.75, 0.6]]) {
    const share = landing(q) / rest;
    check(`${q * 100}% down, the way out is still there`, share >= least, `${(share * 100).toFixed(0)}% of the shots of a resting orbit`);
  }
}
{
  let jump = 0, last = null, let_go = false;
  const { g } = run(SK, 'orbit', 7, { cap: 14, tap: x => {
    if (let_go || x.urg.q < 0.5) return false;
    let_go = true; return true;
  }, tick: x => {
    const p = x.player;
    if (last && let_go) jump = Math.max(jump, Math.hypot(p.x - last.x, p.y - last.y));
    last = { x: p.x, y: p.y };
  } });
  check('a release while sinking stops the fall without a jump', let_go && !g.urg.sinking && jump < 8, `${jump.toFixed(1)} px in the biggest tick`);
}

/* ---- the same run at any frame rate -------------------------------------- */
for (const mode of MODES) {
  const runs = [30, 60, 144, 240].map(hz => trace(SK, mode, 4242, { hz, tap: aimer(7) }));
  check(`${mode}: 30, 60, 144 and 240 Hz play the same run`, new Set(runs).size === 1);
}

/* ---- the server plays it again ------------------------------------------- */
{
  const script = f => new Function('window', 'document', 'navigator', 'Math', fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'));
  const scripts = { utils: script('utils.js'), urgency: script('urgency.js'), game: script('game.js') };
  /* An engine with other trigonometry: the rules must not use it. */
  const other = Object.create(Math);
  for (const f of ['sin', 'cos', 'atan2', 'pow', 'hypot']) other[f] = (...a) => Math[f](...a) * 0.6 + 0.3;
  const servers = [loadGame(scripts), loadGame(scripts, other)];
  const seen = g => JSON.stringify([g.cause, g.score, g.hooks, g.altitude, Math.round(g.time * 1000)]);
  const ends = { star: 'nova', orbit: 'sank', both: 'sank' };
  for (const mode of MODES) {
    let same = 0, all = 0;
    for (const seed of [4242, 1, 99991]) for (const hz of [60, 144]) {
      const aim = aimer(2);
      const { g } = run(SK, mode, seed, { hz, cap: 300, tap: x => x.hooks < 4 && aim(x) });
      const rec = { v: 1, sim: SK.SIM, s: g.runSeed, tut: 0, n: g.ticks, r: g.relGaps.slice() };
      for (const S of servers) {
        const again = new S.Game();
        again.urgency = mode;
        all++;
        if (g.cause === ends[mode] && play(S, rec, again) && seen(again) === seen(g)) same++;
      }
    }
    check(`${mode}: the server's replay ends the same, by '${ends[mode]}'`, same === all, `${same} of ${all}`);
  }

  const kept = m => run(SK, m, 7, { cap: 1 }).g.replay() !== null;
  check('only a run in the mode of the game itself is recorded', ['off', ...MODES].every(m => kept(m) === (m === SK.URGENCY)));

  /* A game that has a mode of its own: nobody sets game.urgency, on neither side. */
  const own = mode => ({ ...scripts, game: (...a) => { scripts.game(...a); a[0].SK.URGENCY = mode; } });
  const plain = loadGame(own('off'));
  for (const mode of MODES) {
    const client = loadGame(own(mode)), server = loadGame(own(mode));
    const aim = aimer(2), g = new client.Game();
    g.skipTutorial(false);
    g.start(4242);
    while (g.state === 'playing' && g.ticks < 300 / STEP) { if (g.hooks < 4 && aim(g)) g.action(); g._tick(); }
    const rec = g.replay(), again = new server.Game();
    check(`${mode} as the game's own mode: recorded, replayed the same, no run at all by the old rules`,
      rec !== null && g.cause === ends[mode] && play(server, rec, again) && seen(again) === seen(g) && play(plain, rec) === null);
  }

  let refused = '';
  try { loadGame({ ...own('both'), urgency: undefined }); } catch (e) { refused = e.message; }
  check('a server without the rules says so', /urgency\.js is missing/.test(refused) && !!loadGame(own('both')));
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
