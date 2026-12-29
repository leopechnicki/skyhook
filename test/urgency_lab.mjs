/* SKYHOOK urgency, drawn: js/urgency_view.js and urgency-lab.html in a browser.
 *
 * The rules are tested in test/urgency.mjs. This is what a player sees, hears
 * and touches, measured on the real page:
 *   - the page talks to nobody, and its switch keeps the seed;
 *   - with urgency off, the page draws what index.html draws, and the alarm
 *     for a low ship is still there;
 *   - the star stays low, and stands still for reduced motion;
 *   - one stage fades into the next, no step and no dip;
 *   - one alarm at a time;
 *   - no gradient is built per frame.
 *
 * Run:  node test/urgency_lab.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff': 'font/woff', '.png': 'image/png' };

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  /* No backend for index.html either: this test is about the picture. */
  if (path.basename(file) === 'config.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(''); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }).end(buf);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

let browser;
try { browser = await chromium.launch({ channel: 'chrome' }); } catch (e) { browser = await chromium.launch(); }

const errors = [], outside = [];
async function open(url, { width = 390, height = 844, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
  await context.route(u => u.hostname !== '127.0.0.1', route => { outside.push(route.request().url()); route.abort(); });
  /* Two loads of one page must paint the same pixels. Sprites painted on the
     graphics card round differently from load to load, so every canvas here is
     painted on the CPU. */
  await context.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) { return get.call(this, type, { ...options, willReadFrequently: true }); };
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + url);
  await page.waitForFunction(() => window.__SKYHOOK);
  /* fonts.ready alone can resolve before a canvas has asked for the font. */
  await page.evaluate(() => Promise.all([...document.fonts].map(f => f.load())));
  /* The loop stands still; step() runs it by hand and shot() paints one frame
     into a canvas of the game's own size. */
  await page.evaluate(() => {
    const g = window.g = window.__SKYHOOK.game, update = g.update;
    g.update = () => {};
    window.step = seconds => { for (let i = 0; i < Math.round(seconds * 60); i++) update.call(g, 1 / 60); };
    const c = document.createElement('canvas');
    c.width = 480; c.height = 880;
    window.ctx = c.getContext('2d', { willReadFrequently: true });
    window.shot = (draw = () => g.render(ctx)) => {
      ctx.clearRect(0, 0, 480, 880);
      draw();
      return ctx.getImageData(0, 0, 480, 880).data;
    };
    window.differs = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++; return n; };
    g.skipTutorial(false);
  });
  return page;
}

try {
  /* ---- the page ---------------------------------------------------------- */
  for (const [width, height] of [[360, 640], [390, 844], [1440, 900]]) {
    const page = await open('/urgency-lab.html?seed=7', { width, height });
    const r = await page.evaluate(() => {
      const box = s => document.querySelector(s).getBoundingClientRect(), a = box('#bar'), b = box('#game');
      return {
        apart: a.bottom <= b.top || a.right <= b.left,
        small: [...document.querySelectorAll('#bar button')].filter(e => e.offsetWidth < 44 || e.offsetHeight < 44).length,
        scrolls: document.documentElement.scrollHeight > innerHeight || document.documentElement.scrollWidth > innerWidth
      };
    });
    check(`${width}x${height}: the switch is beside the game, 44 px or more, nothing scrolls`, r.apart && !r.small && !r.scrolls, JSON.stringify(r));
    await page.context().close();
  }
  {
    const page = await open('/urgency-lab.html?seed=7');
    const seen = [];
    for (const key of ['1', '2', '3', '4']) {
      await page.keyboard.press(key);
      seen.push(await page.evaluate(() => `${g.urgency} ${g.runSeed} ${g.state} ${document.querySelector('[aria-pressed="true"]').dataset.mode}`));
    }
    await page.click('[data-mode="star"]');
    seen.push(await page.evaluate(() => `${g.urgency} ${g.runSeed} ${g.state} ${document.querySelector('[aria-pressed="true"]').dataset.mode}`));
    check('keys 1 to 4 and the buttons start a new run on the same seed',
      seen.join() === ['off', 'star', 'orbit', 'both', 'star'].map(m => `${m} 7 playing ${m}`).join(), seen.join(', '));
    await page.context().close();
  }

  /* ---- off is the page index.html serves ---------------------------------- */
  {
    const pages = [await open('/index.html?seed=7'), await open('/urgency-lab.html?seed=7&mode=off')];
    const frames = [];
    for (const page of pages) {
      frames.push(await page.evaluate(() => {
        /* Sparks and shake use Math.random: the same ones on both pages. */
        let s = 1; Math.random = () => (s = s * 16807 % 2147483647) / 2147483647;
        g.start(7);
        const out = [];
        for (let i = 0; i < 12; i++) { step(0.7); if (i % 3 === 1) g.action(); const d = shot(); let h = 0; for (let k = 0; k < d.length; k++) h = (h * 31 + d[k]) | 0; out.push(h); }
        return out.join();
      }));
      await page.context().close();
    }
    check('off: every pixel of 12 frames is what index.html draws', frames[0] === frames[1]);
  }
  /* Both pages above run this js/game.js, so a change to it for urgency's sake
     would hide there. The one place it differs is the alarm of a ship low on
     its orbit: the game sounds and glows, the prototype has its own. */
  for (const mode of ['off', 'star', 'orbit', 'both']) {
    const page = await open(`/urgency-lab.html?seed=7&mode=${mode}`);
    const r = await page.evaluate(() => {
      const out = { warn: 0, glow: 0, flare: 0 };
      g.start(7);
      SK.Audio.warn = () => { out.warn++; };
      const make = ctx.createLinearGradient;
      ctx.createLinearGradient = (x0, y0, x1, y1) => { if (y0 === 880) out.glow++; return make.call(ctx, x0, y0, x1, y1); };
      const ship = SK.Rocket.draw;
      SK.Rocket.draw = function (...a) { if (a[6].warn) out.flare++; return ship.apply(this, a); };
      g.camY = g.player.y - 780;                  // 100 px above the edge
      step(0.5); shot();
      SK.Rocket.draw = ship;
      return { ...out, mode: g.player.mode, state: g.state };
    });
    const all = r.warn > 0 && r.glow > 0 && r.flare > 0, none = !r.warn && !r.glow && !r.flare;
    check(`${mode}: a ship low on its orbit ${mode === 'off' ? 'sounds and glows, as in the game' : 'leaves the alarm to the prototype'}`,
      r.mode === 'orbit' && r.state === 'playing' && (mode === 'off' ? all : none), JSON.stringify(r));
    await page.context().close();
  }

  /* ---- the star ----------------------------------------------------------- */
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const calm = reducedMotion === 'reduce';
    const page = await open('/urgency-lab.html?seed=7&mode=star', { reducedMotion });
    const r = await page.evaluate(() => {
      const T = SK.Urgency.T, out = { top: 880, moved: 0, gradients: 0, still: [] };
      T.PULL = 0;
      const star = () => shot(() => g.urgView.behind(ctx));
      for (const d of [1, 0.7, 0.5, 0.3, 0.1, 0.01]) {
        g.start(7);
        g.player.y = -1e4;                        // no halo: the star alone
        g.urg.dist = d * T.DIST_MAX;
        for (let i = 0; i < 12 * 120; i++) g.urgView.tick(1 / 120);
        star();                                   // the first blit of a picture can round differently
        const first = star();
        for (let k = 0; k < 8; k++) {
          for (let i = 0; i < 53; i++) g.urgView.tick(1 / 120);
          const data = star();
          const px = data.findIndex((v, i) => i % 4 === 3 && v > 8);
          out.top = Math.min(out.top, Math.floor(px / 4 / 480));
          if (k === 7) out.still.push(differs(first, data));
        }
      }
      const make = ctx.createRadialGradient, line = ctx.createLinearGradient;
      ctx.createRadialGradient = ctx.createLinearGradient = () => { out.gradients++; return make.call(ctx, 0, 0, 0, 0, 0, 1); };
      star(); g.urgView.orbit(ctx); g.urgView.underGuide(ctx, 200, 0, 260, 900);
      ctx.createRadialGradient = make; ctx.createLinearGradient = line;
      return out;
    });
    const tag = calm ? 'reduced motion' : 'moving';
    check(`${tag}: no pixel of the star above y 550`, r.top >= 550, `highest ${r.top}`);
    check(`${tag}: ${calm ? 'two frames are the same' : 'every stage moves'}`, r.still.every(n => calm ? n === 0 : n > 200), r.still.join(', ') + ' px changed');
    check(`${tag}: no gradient is built per frame`, r.gradients === 0);
    await page.context().close();
  }

  /* ---- from one stage to the next ------------------------------------------ */
  {
    const page = await open('/urgency-lab.html?seed=7&mode=star');
    const r = await page.evaluate(() => {
      const T = SK.Urgency.T, out = [];
      T.PULL = 0;
      /* Mean light (0-255) of a band along the limb, from q0 to q1 px below it. */
      const band = (data, q0, q1) => {
        let sum = 0, n = 0;
        for (let x = 60; x <= 420; x += 6) for (let q = q0; q <= q1; q++) {
          const y = Math.round(g.urgView.top + 460 - Math.sqrt(460 * 460 - (x - 240) ** 2) + q), i = (y * 480 + x) * 4;
          if (y < 880) { sum += data[i] + data[i + 1] + data[i + 2]; n += 3; }
        }
        return sum / n;
      };
      for (const dim of [1, 0.45]) for (const [from, to] of [[0.66, 0.55], [0.44, 0.33], [0.38, 0.5], [0.58, 0.72]]) {
        g.start(7);
        g.player.y = -1e4;
        g.urg.dist = from * T.DIST_MAX; g.urgView = new SK.UrgencyView(g, () => false);
        g.urgView.age = 99; g.urg.dist = to * T.DIST_MAX; g.urgView.top = 780;
        const was = g.urgView.stage, glow = [], surface = [];
        while (g.urgView.stage === was) g.urgView.tick(1 / 60);
        for (let i = 0; i < 44; i++) {
          g.urgView.a = dim;
          const data = shot(() => { ctx.fillStyle = '#04050e'; ctx.fillRect(0, 0, 480, 880); g.urgView.behind(ctx); });
          glow.push(band(data, -22, -5)); surface.push(band(data, 3, 20));
          g.urgView.tick(1 / 60);
        }
        const step = v => Math.max(...v.slice(31).map((x, i) => Math.abs(x - v[30 + i])));
        out.push({ step: Math.max(step(glow), step(surface)), dip: Math.min(...surface) / Math.min(surface[0], surface[43]) });
      }
      return out;
    });
    check('no step in the light when a stage has faded out', r.every(x => x.step < 8), r.map(x => x.step.toFixed(1)).join(', '));
    check('the surface is never darker between two stages than at both ends', r.every(x => x.dip > 0.9), r.map(x => x.dip.toFixed(2)).join(', '));
    await page.context().close();
  }

  /* ---- one alarm at a time ------------------------------------------------ */
  {
    const page = await open('/urgency-lab.html?seed=7&mode=both');
    const r = await page.evaluate(() => {
      const heard = [];
      for (const k of ['warn', 'sink', 'scorch']) SK.Audio[k] = () => heard.push([k, g.time]);
      g.start(7);
      let hint = '', dim = 1, full = 0;
      while (g.state === 'playing' && g.time < 60) {
        step(1 / 60);
        const v = g.urgView;
        if (v.hinted) hint = v.hinted.s;
        if (v.ring && v.ring.full && v.sinkT > 0.4) { full++; dim = Math.min(dim, v.a); if (v.a > 0.5) full = NaN; }
      }
      return { heard: heard.map(h => h[0]), hint, dim, full, cause: g.cause };
    });
    check('both, never tapping: the falling note once, then the air, never the beep',
      r.heard[0] === 'sink' && r.heard.filter(k => k === 'sink').length === 1 && r.heard.filter(k => k === 'scorch').length > 8 && !r.heard.includes('warn'), r.heard.length + ' sounds');
    check('both: the star steps back while the orbit has the alarm', r.full > 100 && r.dim < 0.5 && r.cause === 'sank', JSON.stringify(r).slice(-60));
    check('the first fall says what to do', r.hint === 'SINKING - AIM, LET GO');

    const again = await page.evaluate(() => {
      const told = () => { g.start(7); step(10.5); return !!g.urgView.hinted; };
      step(0.1);
      const afterLoss = told();
      g.urgView.released();
      const second = told();
      return [afterLoss, second];
    });
    check('...again after a run was lost to it, else once', again[0] === true && again[1] === false, again.join());

    const hint = await page.evaluate(() => {
      const v = g.urgView, out = [];
      for (const key of ['sink', 'star']) for (const x of [40, 240, 440]) {
        SK.Store.set('skyhook.hint.' + key, '0'); v.hinted = null; v._say(key);
        v.hintAt = { x, y: 400, captureR: 90 }; v.hintT = 1;
        const data = shot(() => v.hint(ctx, (c, s, tx, ty) => { c.fillStyle = '#fff'; c.textAlign = 'center'; c.fillText(s, tx, ty); },
          (c, s, size, weight) => { c.font = weight + ' ' + size + 'px Oxanium'; return c.measureText(s).width; }));
        let lo = 480, hi = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 200) { const px = i / 4 % 480; lo = Math.min(lo, px); hi = Math.max(hi, px); }
        out.push([lo, hi]);
      }
      return out;
    });
    check('a hint is never cut at the edge', hint.every(([lo, hi]) => lo >= 6 && hi <= 473 && hi - lo > 100), JSON.stringify(hint));
    await page.context().close();
  }

  check('no request left this computer', outside.length === 0, outside.join(' '));
  check('no script error', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
