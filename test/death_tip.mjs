/* SKYHOOK death-tip gate  -  the correction has to match what just happened.
 *
 * Leaving the column sideways used to print one line whatever the ship had
 * let go of: "Stars sling you far...". Most side exits in ordinary play are
 * launches off a planet, so most players were corrected for a star they had
 * not touched. The tip now follows the body the ship LEFT.
 *
 * Everything is asserted on the text the game-over screen DRAWS, not on an
 * internal field: seeded runs are played by a clumsy pilot on the real game
 * logic, every side exit is collected, and the canvas text is read back.
 *
 * Pure Node, no browser, a few seconds.
 *
 * Run:  node test/death_tip.mjs
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
};

/* A canvas that draws nothing and remembers every string it was given. */
function recordingCtx() {
  const said = [];
  const ctx = new Proxy({ said }, {
    get: (t, k) => {
      if (k === 'said') return said;
      if (k === 'fillText') return (s) => { said.push(String(s)); };
      if (k === 'measureText') return (s) => ({ width: String(s).length * 7 });
      if (k === 'createRadialGradient' || k === 'createLinearGradient') return () => ({ addColorStop() {} });
      return () => {};
    },
    set: () => true
  });
  return ctx;
}

function mulberry32(seed) {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sandMath = Object.create(Math);
let source = Math.random;
sandMath.random = () => source();
const sandbox = { Math: sandMath, Date, console, JSON, Proxy };
vm.createContext(sandbox);
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.document = { createElement: () => ({ width: 0, height: 0, getContext: () => recordingCtx() }) };
const load = (f) => vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox);
load('js/utils.js');
const noop = () => {};
sandbox.SK.Audio = {
  muted: true, ready: false, ctx: null,
  init: noop, resume: noop, setMuted: noop,
  hook: noop, shard: noop, warn: noop, snap: noop, death: noop, start: noop, best: noop, ui: noop
};
load('js/celestial.js');
load('js/rocket.js');
load('js/game.js');
const SK = sandbox.SK;

function newRun(seed) {
  source = mulberry32(seed ^ 0x5eed);
  const g = new SK.Game();
  g.skipTutorial(false);
  g.start(seed);
  return g;
}

/* What the game-over screen says, once its fade-in has finished. Joined with
   spaces so a tip that wraps onto two lines still reads as one sentence. */
function overText(g) {
  for (let i = 0; i < 60; i++) g.update(1 / 60);
  const ctx = recordingCtx();
  g.render(ctx);
  return ctx.said.join(' ');
}

/* A pilot who aims at the nearest body and often misses the moment. */
function wantsOut(g, rnd) {
  const p = g.player;
  if (p.mode !== 'orbit' || !p.node) return false;
  if (rnd() < 0.10 / 60) return true;
  let target = null, bd = Infinity;
  for (const n of g.nodes) {
    if (n.spent || n === p.node) continue;
    const d = Math.hypot(p.x - n.x, p.y - n.y);
    if (d < bd) { bd = d; target = n; }
  }
  if (!target) return false;
  const vx = -Math.sin(p.ang) * p.dir, vy = Math.cos(p.ang) * p.dir;
  const tx = target.x - p.x, ty = target.y - p.y;
  if (tx * vx + ty * vy <= 0) return false;
  if (Math.abs(tx * vy - ty * vx) > 66 * ((target.captureR || 92) / 92)) return false;
  return rnd() >= 0.25;
}

const STAR_TIP = /stars? sling/i;
const PLANET_TIP = /sideways/i;
const AMBER_TIP = /Amber anchors release you/;

const seen = { planet: [], star: [], amber: [] };
for (let s = 1; s <= 400; s++) {
  const g = newRun(s * 31);
  const rnd = mulberry32(s * 77);
  let left = null;
  const release = g._release;
  g._release = function (forced) {
    if (this.player.node) left = forced ? 'amber' : this.player.node.kind;
    return release.apply(this, arguments);
  };
  for (let f = 0; f < 60 * 240 && g.state === 'playing'; f++) {
    if (wantsOut(g, rnd)) g.action();
    g.update(1 / 60);
  }
  if (g.state !== 'playing' && g.cause === 'edge') seen[left].push({ seed: s * 31, text: overText(g) });
}

console.log(`      side exits collected: ${seen.planet.length} off a planet, ${seen.star.length} off a star, ${seen.amber.length} thrown off by an amber body\n`);
check('the sample holds side exits off both kinds of body',
  seen.planet.length >= 20 && seen.star.length >= 20,
  `${seen.planet.length} planet, ${seen.star.length} star`);

const bad = (list, want, never) => list.filter((d) => !want.test(d.text) || never.test(d.text));
const badPlanet = bad(seen.planet, PLANET_TIP, STAR_TIP);
const badStar = bad(seen.star, STAR_TIP, PLANET_TIP);
check('a launch off a planet never gets the star tip', badPlanet.length === 0,
  badPlanet.length ? `${badPlanet.length} of ${seen.planet.length}, e.g. seed ${badPlanet[0].seed}` : `${seen.planet.length} runs`);
check('a launch off a star still gets the star tip', badStar.length === 0,
  badStar.length ? `${badStar.length} of ${seen.star.length}, e.g. seed ${badStar[0].seed}` : `${seen.star.length} runs`);

/* An amber body lets go of the ship by itself. A tip about when to let go
   would correct a choice the player never made. */
for (const cause of ['edge', 'fell']) {
  for (const kind of ['planet', 'star']) {
    const g = newRun(4242);
    for (let i = 0; i < 40; i++) g.update(1 / 120);
    g.player.node.kind = kind;
    g._release(true);
    g.die(cause);
    const text = overText(g);
    check(`"${cause}" after an amber ${kind} ran out explains the amber body`,
      AMBER_TIP.test(text) && !STAR_TIP.test(text) && !PLANET_TIP.test(text));
  }
}
const badAmber = bad(seen.amber, AMBER_TIP, /sideways|sling/i);
check('...and so does every one of those side exits in the sample', badAmber.length === 0, `${seen.amber.length} runs`);

/* The other two endings keep their own line, whatever the ship left. */
for (const kind of ['planet', 'star']) {
  for (const [cause, tip] of [['fell', /on the way UP/], ['meteor', /Meteoroids drift/]]) {
    const g = newRun(4242);
    for (let i = 0; i < 40; i++) g.update(1 / 120);
    g.player.node.kind = kind;
    g._release(false);
    g.die(cause);
    const text = overText(g);
    check(`"${cause}" after a ${kind} keeps its own tip`,
      tip.test(text) && !STAR_TIP.test(text) && !PLANET_TIP.test(text));
  }
}

/* One run's launch must not leak into the next one's game over. */
{
  const g = newRun(4242);
  for (let i = 0; i < 40; i++) g.update(1 / 120);
  g.player.node.kind = 'star';
  g._release(false);
  g.die('edge');
  overText(g);
  g.start(4242);
  for (let i = 0; i < 40; i++) g.update(1 / 120);
  g._release(false);
  g.die('edge');
  const text = overText(g);
  check('the next run starts clean: a star launch before it does not stick',
    PLANET_TIP.test(text) && !STAR_TIP.test(text));
}

console.log(fails ? `\ndeath tip gate FAIL (${fails})` : '\ndeath tip gate PASS');
process.exit(fails ? 1 : 0);
