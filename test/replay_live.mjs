/* SKYHOOK - runs recorded in a real browser, replayed in Node.
 *
 * test/replay.mjs replays recordings that were made once and committed. This
 * one makes new ones, with the page as it is now: index.html in a real
 * browser, two window sizes, frame rates from 24 to 144 a second, uneven
 * frames, stalls and pauses; then in each window one run on the page's own
 * live loop and one played with real clicks. Every run must come out of supabase/functions/check-run/
 * replay.mjs exactly as the browser saw it.
 *
 * Run:      node test/replay_live.mjs            Chromium only (CI)
 * Record:   node test/replay_live.mjs --record   Chromium, Firefox and WebKit,
 *                                                rewrites fixtures/replays.json
 *           (needs `npx playwright install firefox webkit`; only together with
 *           a new SK.SIM, see js/game.js)
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pw from 'playwright';
import { loadGame, checkRun } from '../supabase/functions/check-run/replay.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'test/fixtures/replays.json');
const RECORD = process.argv.includes('--record');
const VIEWS = [{ width: 390, height: 844 }, { width: 1280, height: 900 }];

let fails = 0;
let total = 0;
function check(name, ok, detail = '') {
  total++;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, name === '/' ? 'index.html' : name);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

/* Runs in the page. One run of the page's own game, driven frame by frame, or
   with `live` by the page's own loop in real time (30 s, then blind taps).
   The player aims at the nearest body and misses the best moment by a random
   amount (sd, in ticks); everything random here comes from `seed`. */
function playInPage(o) {
  const game = window.__SKYHOOK.game;
  let s = (o.seed * 31 + 7) >>> 0;
  const rand = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(6.283185 * rand());

  let ended = null;
  game.onUi = (event, payload) => { if (event === 'runEnded') ended = payload; };
  game.tutorialDone = !o.tut;
  game.state = 'title';
  game.start(o.seed);

  /* A steady player could go on for ever, and an orbit lasts until somebody
     taps: after five minutes they tap without looking, and the run ends. */
  const stop = o.live ? 30 * 60 : 300 * o.fps;
  let node = null, plan = null, frames = 0;
  function think() {
    const p = game.player;
    if (p.mode !== 'orbit') node = null;
    else if (frames >= stop) { if (rand() < 0.03) game.action(); }
    else {
      if (node !== p.node) { node = p.node; plan = { early: Math.round(gauss() * o.sd), done: false }; }
      let target = null, far = Infinity;
      for (const n of game.nodes) {
        if (n.spent || n === p.node) continue;
        const d = (p.x - n.x) ** 2 + (p.y - n.y) ** 2;
        if (d < far) { far = d; target = n; }
      }
      if (game.tutHold) game.action();
      else if (target && !plan.done) {
        const w = game.angRate(p) / 120, tol = 70 * (target.captureR / 92);
        let best = null, bestOff = Infinity;
        for (let k = 0; k < 300; k++) {
          const a = p.ang + w * k, c = Math.cos(a), n = Math.sin(a);
          const tx = target.x - (p.node.x + c * p.r), ty = target.y - (p.node.y + n * p.r);
          const vx = -n * p.dir, vy = c * p.dir, off = Math.abs(tx * vy - ty * vx);
          if (tx * vx + ty * vy > 0 && off < tol) { if (off < bestOff) { bestOff = off; best = k; } else break; }
          else if (best !== null) break;
        }
        if (best !== null && best <= Math.max(1, plan.early)) { game.action(); plan.done = rand() < 0.9; }
      }
    }
    frames++;
  }

  if (o.live) {
    const update = game.update;
    game.update = function (dt) { if (!ended) think(); return update.call(this, dt); };
    return new Promise(ok => { const id = setInterval(() => { if (ended) { clearInterval(id); ok(ended); } }, 50); });
  }
  while (!ended && frames < 200000) {
    think();
    let dt = 1 / o.fps;
    if (o.uneven) {
      dt *= 0.4 + rand() * 1.4;
      const x = rand();
      if (x < 0.002) dt = 0.6;                              // a stall
      else if (x < 0.004) { game.pause(); game.update(dt); game.resume(); }
    }
    game.update(dt);
  }
  return ended;
}

const scripts = {
  utils: new Function('window', 'document', 'navigator', 'Math', fs.readFileSync(path.join(ROOT, 'js/utils.js'), 'utf8')),
  game: new Function('window', 'document', 'navigator', 'Math', fs.readFileSync(path.join(ROOT, 'js/game.js'), 'utf8'))
};
const SK = loadGame(scripts);
const gameFor = sim => (sim === SK.SIM ? SK : null);

const asRow = r => ({ score: r.score, hooks: r.hooks, altitude: r.altitude, duration_ms: r.durationMs, replay: r.replay });

function same(run) {
  const { result, got } = checkRun(gameFor, asRow(run));
  const t = run.telemetry;
  return result === 'match' && got.rel === t.rel && got.miss === t.miss && got.forced === t.forced &&
    JSON.stringify(got.off) === JSON.stringify(t.off);
}

async function launch(name) {
  if (name !== 'chromium') return pw[name].launch();
  try { return await pw.chromium.launch({ channel: 'chrome' }); } catch (e) { return pw.chromium.launch(); }
}

async function openGame(browser, view, frozen) {
  const page = await browser.newPage({ viewport: view });
  await page.route('**/*', r => (r.request().url().startsWith(origin) ? r.continue() : r.abort()));
  /* `frozen`: the page's own loop never runs, so the frames are ours. */
  if (frozen) await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
  await page.goto(origin + '/index.html');
  await page.waitForFunction(() => !!window.__SKYHOOK);
  return page;
}

await new Promise(ok => server.listen(0, '127.0.0.1', ok));
const origin = 'http://127.0.0.1:' + server.address().port;
const kept = [];

for (const [b, name] of (RECORD ? ['chromium', 'firefox', 'webkit'] : ['chromium']).entries()) {
  const browser = await launch(name);
  const runs = [];
  for (const [v, view] of VIEWS.entries()) {
    const page = await openGame(browser, view, true);
    for (let i = 0; i < (RECORD ? 8 : 40); i++) {
      const job = { seed: 7000 + b * 2000 + v * 700 + i * 13, sd: [1, 2, 3, 5][i % 4], tut: i % 5 === 4,
        fps: [60, 144, 24, 90][(i >> 1) % 4], uneven: i % 3 !== 0 };
      const run = await page.evaluate(playInPage, job);
      if (run) runs.push(run);
    }
    await page.close();
  }
  const ticks = runs.reduce((a, r) => a + r.replay.n, 0);
  check(`${name} ${browser.version()}: every run ended and was recorded`, runs.length === VIEWS.length * (RECORD ? 8 : 40),
    `${runs.length} runs, ${ticks} ticks, up to ${Math.max(...runs.map(r => r.hooks))} hooks`);
  check(`${name}: each one replays to the same score, hooks, altitude, time and releases`,
    runs.every(same), `${runs.filter(r => !same(r)).length} differ`);
  for (const r of runs) kept.push({ from: name, ...asRow(r), telemetry: r.telemetry });

  if (!RECORD) {
    for (const view of VIEWS) {
      const page = await openGame(browser, view, false);
      const live = await page.evaluate(playInPage, { seed: 11, sd: 2, live: true });
      check(`a run on the page's own loop at ${view.width}x${view.height} replays the same`,
        live.replay.r.length > 0 && same(live), `${live.hooks} hooks, ${live.replay.r.length} releases, ${live.durationMs} ms`);
      await page.reload();
      await page.waitForFunction(() => !!window.__SKYHOOK);
      await page.evaluate(() => {
        const g = window.__SKYHOOK.game;
        window.__SKYHOOK.skipTutorial(false);
        g.onUi = (event, payload) => { if (event === 'runEnded') window.__ended = payload; };
      });
      const x = view.width / 2, y = view.height / 2;
      for (let i = 0; i < 200 && !(await page.evaluate(() => !!window.__ended)); i++) {
        await page.mouse.click(x, y);
        await page.waitForTimeout(170 + (i % 7) * 60);
      }
      const run = await page.evaluate(() => window.__ended || null);
      check(`a run played with real clicks at ${view.width}x${view.height} replays the same`,
        !!run && run.telemetry.syn === 0 && run.replay.r.length > 0 && same(run),
        run ? `${run.hooks} hooks, ${run.replay.r.length} releases, ${run.durationMs} ms` : 'the run did not end');
      await page.close();
    }
  }
  await browser.close();
}
server.close();

if (RECORD && !fails) {
  fs.writeFileSync(FIXTURE, '[\n' + kept.map(r => JSON.stringify(r)).join(',\n') + '\n]\n');
  console.log(`recorded ${kept.length} runs, simulation ${SK.SIM} -> ${path.relative(ROOT, FIXTURE)}`);
}
console.log(`\n${total - fails}/${total} checks passed`);
process.exit(fails ? 1 : 0);
