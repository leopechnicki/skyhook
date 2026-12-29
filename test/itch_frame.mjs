/* SKYHOOK - the itch.io copy, run the way itch.io runs it.
 *
 * On itch.io the game is a folder on one site shown in a frame on another. So
 * the package tools/itch.mjs builds is served from /html/7/ on 127.0.0.1 and
 * framed, 960x640 like the real page, by a page on localhost (another site to
 * the browser). In that frame:
 *
 *   every file loads, a click starts a run, the sign-in panel opens and fits,
 *   the parked run is sent with its telemetry, and the best score and the
 *   sign-in survive a reload - or, where the browser gives a framed site no
 *   storage, the game still plays and signs in
 *
 * Run:  node test/itch_frame.mjs   [--headed]
 */
import http from 'node:http';
import { startStub, launch, finishRun } from './stub_backend.mjs';
import { buildPackage } from '../tools/itch.mjs';

let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
};

const browser = await launch(process.argv.includes('--headed'));
const files = buildPackage(null);
const open = [];

/* Open the outer page and hand back the game's frame, ready to play. */
async function framed(context, game) {
  const outer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!DOCTYPE html><title>outer</title><h1>SKYHOOK by leopechnicki</h1><iframe id="game_drop" src="${game}"
      width="960" height="640" frameborder="0" scrolling="no" allowfullscreen allow="autoplay; fullscreen *; gamepad"></iframe>`);
  });
  await new Promise(done => outer.listen(0, 'localhost', done));
  open.push(() => { outer.closeAllConnections(); outer.close(); });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.location().url)) page.errors.push(m.text()); });
  await page.goto(`http://localhost:${outer.address().port}/`);
  return { page, frame: await ready(page) };
}
async function ready(page) {
  const frame = await (await page.waitForSelector('#game_drop')).contentFrame();
  await frame.waitForFunction('!!(window.__SKYHOOK && window.SK && window.SK.UIShip)');
  return frame;
}
/* A real click at a logical 480x880 game coordinate, through the outer page. */
async function click(page, frame, lx, ly) {
  const box = await (await page.$('#game_drop')).boundingBox();
  const at = await frame.evaluate(([x, y]) => {
    const b = window.__SKYHOOK.canvas.getBoundingClientRect();
    return [b.left + x / window.SK.Game.W * b.width, b.top + y / window.SK.Game.H * b.height];
  }, [lx, ly]);
  await page.mouse.click(box.x + at[0], box.y + at[1]);
}

try {
  for (const storage of [true, false]) {
    console.log(`\n${storage ? 'storage allowed' : 'storage refused to framed sites'}`);
    const s = await startStub({ at: '/html/7/', files });
    open.push(s.close);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    if (!storage) await context.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } });
    });
    let { page, frame } = await framed(context, s.url.replace('?', 'index.html?'));
    check('it is really framed by another site', await frame.evaluate(() => {
      try { return !window.parent.document; } catch { return true; }
    }));
    check('the test really controls storage', await frame.evaluate(() => window.SK.Store.persistent) === storage);

    await frame.evaluate(() => window.__SKYHOOK.game.skipTutorial());   // the first-tap lesson has its own tests
    await click(page, frame, 240, 440);
    await frame.waitForFunction('window.__SKYHOOK.game.state === "playing"', null, { timeout: 5000 });
    check('a click in the frame starts a run', true);
    await finishRun(frame);

    await frame.waitForFunction('!!window.__SKYHOOK.game._signInRectNow()', null, { timeout: 5000 });
    const r = await frame.evaluate(() => window.__SKYHOOK.game._signInRectNow());
    await click(page, frame, r.x + r.w / 2, r.y + r.h / 2);
    check('the sign-in button opens the panel', await frame.locator('#ol-auth').isVisible());
    const box = await frame.locator('#ol-submit').evaluate(el => { el.scrollIntoView({ block: 'nearest' }); const b = el.getBoundingClientRect(); return [b.top, b.bottom, innerHeight]; });
    check('...and its send button can be reached in 640 px', box[0] >= 0 && box[1] <= box[2], box.map(Math.round).join(', '));
    await frame.fill('#ol-email', 'player@example.invalid');
    await frame.fill('#ol-password', 'stub-password');
    await frame.click('#ol-submit');
    await frame.waitForFunction('window.__SKYHOOK.game.online.signedIn === true && !window.SK.Online.pendingRun()', null, { timeout: 5000 });
    check('signing in sends the parked run, telemetry with it',
      s.posted.length === 1 && s.posted[0].score === 1840 && !!s.posted[0].telemetry, JSON.stringify(s.posted.map(p => Object.keys(p))));

    await frame.evaluate(() => window.SK.UI.open('board'));
    await frame.waitForFunction('document.querySelectorAll("#ol-list li").length > 5', null, { timeout: 5000 });
    check('the leaderboard fills', true);

    if (storage) {
      await page.reload();
      frame = await ready(page);
      await frame.waitForFunction('window.__SKYHOOK.game.online.signedIn === true', null, { timeout: 5000 });
      check('after a reload the player is still signed in, with the best score',
        await frame.evaluate(() => window.__SKYHOOK.game.best) === 1840);
    }
    check('no file was missing', s.missing.length === 0, s.missing.join(', '));
    check('no errors in the console', page.errors.length === 0, page.errors.join(' | '));
    await context.close();
  }
} catch (e) {
  check('the test ran to its end', false, e.message.split('\n')[0]);
} finally {
  await browser.close();
  open.forEach(close => close());
}

console.log(fails ? `\n${fails} FAILED` : '\nthe itch.io copy works in a frame');
process.exit(fails ? 1 : 0);
