/* SKYHOOK - "sign in" on the title and game-over screens is a button.
 *
 * Both used to be a line of text. A tap on it was a tap anywhere: it started
 * a run. Proven here with real clicks and taps on the canvas:
 *
 *   TITLE      the button opens the sign-in form; no run starts
 *   GAME OVER  the same, and the results screen stays where it is
 *   THE RUN    the run parked while signed out is sent after signing in, and
 *              is not offered again after signing out
 *   ELSEWHERE  a tap anywhere else still retries at once
 *   SEEDS      a run starts on a seed from the server's list, and is sent with it
 *   CHECKED    a run that is held says so, also one that waited on this device
 *   NO OFFER   no button where signing in would not help: already signed in,
 *              nothing parked, read-only scores, no backend, before RETRY_LOCK
 *
 * Run:  node test/signin_button.mjs   [--headed]
 */
import { startStub, launch, openGame, tapAt, finishRun } from './stub_backend.mjs';

let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
};

const SIZES = {
  'phone 390x844': { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  'desktop 1280x900': { viewport: { width: 1280, height: 900 } }
};
const BUTTON = [240, 835];

const state = page => page.evaluate(() => window.__SKYHOOK.game.state);
const runs = page => page.evaluate(() => window.__runs);
const formOpen = page => page.locator('#ol-auth').isVisible();
const button = page => page.evaluate(() => window.__SKYHOOK.game._signInRectNow());
/* Counts runs, so "no run started" is measured and not inferred from state. */
const countRuns = page => page.evaluate(() => {
  const g = window.__SKYHOOK.game, start = g.start;
  window.__runs = 0;
  g.start = function () { window.__runs++; return start.apply(this, arguments); };
});
const settled = page => page.waitForFunction('window.__SKYHOOK.game.online.canSignIn === true', null, { timeout: 5000 });
async function signIn(page) {
  await page.fill('#ol-email', 'player@example.invalid');
  await page.fill('#ol-password', 'stub-password');
  await page.click('#ol-submit');
  await page.waitForFunction('window.__SKYHOOK.game.online.signedIn === true', null, { timeout: 5000 });
}

const browser = await launch(process.argv.includes('--headed'));
const stubs = [];
const stub = async opts => { const s = await startStub(opts); stubs.push(s); return s; };

try {
  for (const [size, options] of Object.entries(SIZES)) {
    console.log(`\n${size}`);
    const s = await stub();
    const context = await browser.newContext(options);
    const page = await openGame(context, s.url);
    await settled(page);
    await countRuns(page);

    await tapAt(page, ...BUTTON);
    check('title: the sign-in button opens the sign-in form', await formOpen(page));
    check('title: ...and no run starts', (await state(page)) === 'title' && (await runs(page)) === 0,
      `state=${await state(page)}`);
    await page.click('#ol-close');

    await finishRun(page);
    const before = await runs(page);
    check('game over: the run is parked on this device', await page.evaluate(
      () => window.SK.Online.pendingRun().score === 1840 && window.__SKYHOOK.game.online.runWaiting));
    await tapAt(page, ...BUTTON);
    check('game over: the sign-in button opens the sign-in form', await formOpen(page));
    check('game over: ...and no run starts',
      (await state(page)) === 'over' && (await runs(page)) === before, `state=${await state(page)}`);

    await signIn(page);
    await page.waitForFunction('!window.SK.Online.pendingRun()', null, { timeout: 5000 });
    await page.waitForFunction('window.__SKYHOOK.game.online.status === "earlier run uploaded"', null, { timeout: 5000 });
    check('the parked run is sent after signing in, once', s.posted.length === 1 && s.posted[0].score === 1840,
      JSON.stringify(s.posted.map(r => r.score)));
    check('...and the button is gone', (await button(page)) === null);
    if (await page.locator('#ol').isVisible()) await page.click('#ol-close');

    await page.evaluate(() => window.SK.UI.open('board'));
    await page.click('#ol-signout');
    await page.waitForFunction('window.__SKYHOOK.game.online.signedIn === false', null, { timeout: 5000 });
    await page.click('#ol-close');
    check('signed out again on the same screen: the sent run is not offered twice', (await button(page)) === null);

    await tapAt(page, ...BUTTON);
    check('a tap where the button was retries', (await state(page)) === 'playing');

    check('no page errors', page.errors.length === 0, page.errors.join(' | '));
    await context.close();
  }

  console.log('\na tap anywhere else');
  {
    const s = await stub();
    const context = await browser.newContext(SIZES['phone 390x844']);
    const page = await openGame(context, s.url);
    await settled(page);
    for (const spot of [[240, 100], [30, 300], [450, 500], [240, 620], [240, 674], [240, 719], [240, 798], [240, 873]]) {
      await finishRun(page);
      await tapAt(page, ...spot);
      check(`game over: a tap at ${spot} retries at once`, (await state(page)) === 'playing');
    }
    await finishRun(page);
    await page.touchscreen.tap(195, 20);                 // the letterbox above the canvas
    check('game over: a tap in the letterbox retries at once', (await state(page)) === 'playing');

    await page.evaluate(() => {
      const g = window.__SKYHOOK.game;
      g.die('fell');
      g.state = 'over'; g.overT = 0.19;
      g.online.runWaiting = true;
    });
    const early = await page.evaluate(([x, y]) => {
      const g = window.__SKYHOOK.game;
      g.overT = 0.19; g.pointerDown(x, y);
      const locked = g.state === 'over' && document.getElementById('ol').hidden;
      g.overT = 0.21; g.pointerDown(x, 100);
      return { locked, started: g.state === 'playing' };
    }, BUTTON);
    check('the 0.20 s retry lock is unchanged, and covers the button too', early.locked && early.started, JSON.stringify(early));
    await context.close();
  }

  console.log('\na run and its check');
  {
    const status = page => page.evaluate(() => window.__SKYHOOK.game.online.status);
    const says = async (page, re) => { await page.waitForFunction(x => new RegExp(x).test(window.__SKYHOOK.game.online.status), re, { timeout: 5000 }).catch(() => {}); return new RegExp(re).test(await status(page)); };
    const seedsHere = (page, who) => page.waitForFunction(w => ((JSON.parse(localStorage.getItem('skyhook.seeds') || '{}')[w] || {}).list || []).length > 0, who, { timeout: 5000 });
    const HELD = '^Saved\\. Held for review, not on the board yet\\.$';
    const start = page => page.evaluate(() => { const g = window.__SKYHOOK.game; g.start(); return { t: g.replay() && g.replay().t, seed: g.seed }; });

    const s = await stub({ held: true });
    const context = await browser.newContext(SIZES['desktop 1280x900']);
    const page = await openGame(context, s.url.replace(/\?.*/, ''));
    await settled(page);
    await seedsHere(page, 'guest');
    const guest = await start(page);
    check("a guest's run starts on a seed from the list", /^g\.\d+\.\d+$/.test(guest.t || ''), JSON.stringify(guest));
    await finishRun(page);
    await tapAt(page, ...BUTTON);
    await signIn(page);
    check('a run that waited on this device and is held says so', await says(page, HELD), await status(page));
    check('...it was sent with its seed', s.posted.length === 1 && s.posted[0].replay.t === guest.t);
    if (await page.locator('#ol').isVisible()) await page.click('#ol-close');
    await seedsHere(page, 'u1');
    const own = await start(page);
    check("an account's run starts on one of its own seeds", /^u\.\d+$/.test(own.t || ''), JSON.stringify(own));
    await finishRun(page);
    check('a run that stays held says so', await says(page, HELD) && s.posted.length === 2 && s.posted[1].replay.t === own.t, await status(page));

    /* Nothing said late about an older run replaces what the newest one said. */
    const late = await page.evaluate(async held => {
      const g = window.__SKYHOOK.game, O = window.SK.Online, answers = [], tick = () => new Promise(r => setTimeout(r, 20));
      O.submitRun = () => new Promise(r => answers.push(r));
      localStorage.setItem('skyhook.pendingRun', JSON.stringify({ score: 9, hooks: 1, altitude: 1, durationMs: 9000 }));
      O.flushPending();
      g.onUi('runEnded', { score: 1 }); g.onUi('runEnded', { score: 2 });
      answers[2]({ submitted: true, flagged: true }); await tick();
      const first = g.online.status;
      answers[1]({ submitted: true, flagged: false }); answers[0]({ submitted: true, flagged: false }); await tick();
      return [first, g.online.status, answers.length].join('|');
    });
    check('a late answer about an earlier run does not replace the newest one', late === 'Saved. Held for review, not on the board yet.|Saved. Held for review, not on the board yet.|3', late);
    check('no page errors', page.errors.length === 0, page.errors.join(' | '));
    await context.close();

    const r = await stub({ held: true, released: true });
    const again = await browser.newContext(SIZES['desktop 1280x900']);
    const p2 = await openGame(again, r.url);
    await settled(p2);
    await tapAt(p2, ...BUTTON);
    await signIn(p2);
    if (await p2.locator('#ol').isVisible()) await p2.click('#ol-close');
    await finishRun(p2);
    check('a run its check lets go gets its rank', await says(p2, '^RANK #\\d+ GLOBAL$'), await status(p2));
    await again.close();
  }

  console.log('\nno offer where signing in would not help');
  {
    const run = async (name, opts, expectTitle, prepare) => {
      const s = await stub(opts);
      const context = await browser.newContext(SIZES['desktop 1280x900']);
      const page = await openGame(context, s.url);
      await page.waitForTimeout(400);
      check(`${name}: title button ${expectTitle ? 'shown' : 'absent'}`, ((await button(page)) !== null) === expectTitle);
      if (prepare) await prepare(page);
      await finishRun(page);
      if (prepare) await prepare(page);
      check(`${name}: no button on game over`, (await button(page)) === null);
      await tapAt(page, ...BUTTON);
      check(`${name}: a tap there retries`, (await state(page)) === 'playing' && !(await page.locator('#ol').isVisible()));
      await context.close();
    };
    await run('read-only scores', { readOnly: true }, false);
    await run('no backend', { online: false }, false);
    /* A run the client itself refuses is never parked. */
    await run('nothing parked', {}, true, page => page.evaluate(() => {
      window.SK.Online.submitRun = () => Promise.resolve({ submitted: false, queued: false });
    }));

    const s = await stub();
    const context = await browser.newContext(SIZES['desktop 1280x900']);
    await context.route('**/js/ui_online.js', async route => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: 'SK.Online.init = () => new Promise(r => { window.__settle = r; });\n' + await res.text() });
    });
    const page = await openGame(context, s.url);
    check('before the saved session is checked: no button', (await button(page)) === null);
    await page.evaluate(() => window.__settle(null));
    await settled(page);
    check('...and it appears once it is known nobody is signed in', (await button(page)) !== null);

    /* Two runs end close together; the first answer comes last. */
    const late = await page.evaluate(async () => {
      const g = window.__SKYHOOK.game, answers = [];
      window.SK.Online.submitRun = () => new Promise(r => answers.push(r));
      g.onUi('runEnded', { score: 1 }); g.onUi('runEnded', { score: 2 });
      answers[1]({ queued: false }); await 0;
      answers[0]({ queued: true }); await 0; await 0;
      return g.online.runWaiting;
    });
    check('a late answer does not speak for a newer run', late === false);
    await context.close();
  }
} finally {
  await browser.close();
  stubs.forEach(s => s.close());
}

console.log(fails ? `\nsign-in button FAIL (${fails})` : '\nsign-in button PASS');
process.exit(fails ? 1 : 0);
