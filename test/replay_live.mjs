/* SKYHOOK - runs recorded in a real browser, replayed in Node.
 *
 * test/replay.mjs replays recordings that were made once and committed. This
 * one makes new ones, with the page as it is now: index.html in a real
 * browser, two window sizes, frame rates from 24 to 144 a second, uneven
 * frames, stalls and pauses; then in each window one run on the page's own
 * live loop and some played with real clicks. Every run must come out of
 * supabase/functions/check-run/replay.mjs exactly as the browser saw it.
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
import { playInPage } from './player.mjs';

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

const scripts = {
  utils: new Function('window', 'document', 'navigator', 'Math', fs.readFileSync(path.join(ROOT, 'js/utils.js'), 'utf8')),
  urgency: new Function('window', 'document', 'navigator', 'Math', fs.readFileSync(path.join(ROOT, 'js/urgency.js'), 'utf8')),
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
        slips: i % 5 === 4 && v ? 2 : 0, fps: [60, 144, 24, 90][(i >> 1) % 4], uneven: i % 3 !== 0 };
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

      /* Real clicks, each while the path the game predicts is closing in on a
         body, since a click may land a frame or two after it was asked for.
         Right after a catch the prediction is still the one that led there, to
         the body now being orbited: no aim to go by. From ten bodies on, or
         after eight seconds round the same one, they click without looking, so
         the run ends. */
      const clicked = [];
      for (let k = 0; k < 20 && !clicked.some(r => r.hooks >= 3); k++) {
        await page.reload();
        await page.waitForFunction(() => !!window.__SKYHOOK);
        await page.evaluate(() => {
          const g = window.__SKYHOOK.game;
          window.__SKYHOOK.skipTutorial(false);
          g.onUi = (event, payload) => { if (event === 'runEnded') window.__ended = payload; };
        });
        await page.mouse.click(view.width / 2, view.height / 2);
        for (let i = 0; i < 100 && !(await page.evaluate(() => !!window.__ended)); i++) {
          await page.waitForFunction(() => {
            const g = window.__SKYHOOK.game;
            const aim = g.player.mode === 'orbit' && g.predict.node && g.predict.node !== g.player.node;
            const d = aim ? g.predict.d : NaN;
            const closing = d < window.__d;
            window.__d = d;
            if (window.__round !== g.player.node) { window.__round = g.player.node; window.__from = g.time; }
            return window.__ended || (g.player.mode === 'orbit' &&
              (g.hooks >= 10 || g.time - window.__from > 8 || (closing && d < 45)));
          }, null, { timeout: 60000, polling: 'raf' });
          await page.mouse.click(view.width / 2, view.height / 2);
          await page.waitForTimeout(60);
        }
        const run = await page.evaluate(() => window.__ended || null);
        if (run) clicked.push(run);
      }
      check(`runs played with real clicks at ${view.width}x${view.height} replay the same`,
        clicked.some(r => r.hooks >= 3) && clicked.every(r => r.telemetry.syn === 0 && same(r)),
        clicked.map(r => `${r.hooks} hooks, ${r.replay.r.length} releases, ${r.durationMs} ms`).join('; '));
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
