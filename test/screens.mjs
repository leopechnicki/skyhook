/* SKYHOOK - the still screens and the two panels, measured on three sizes.
 *
 * What a small phone gets wrong first is size: a button too low to hit, a
 * caption too small to read, a panel whose last button is off the screen.
 * This measures it in a real browser, in CSS px, at 360x640, 390x844 and
 * 1280x900:
 *
 *   CANVAS   every button at least 44x44, none overlapping, none under the
 *            thumb's retry area; every word at least 11 px and inside the
 *            column; phone words on a phone and key names on a keyboard
 *   PANELS   every control at least 44x44, every word at least 11 px, no cut
 *            labels, title and X apart, DONE always on screen
 *   OPENING  the late click of the tap that opened a panel does nothing; the
 *            panel takes the focus, and Tab stays inside it
 *
 * Run:  node test/screens.mjs   [--headed]
 */
import { startStub, launch, openGame, tapAt, finishRun } from './stub_backend.mjs';

let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  -> ' + detail : ''}`);
};

const TOUCH = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const SIZES = {
  '360x640': { viewport: { width: 360, height: 640 }, ...TOUCH },
  '390x844': { viewport: { width: 390, height: 844 }, ...TOUCH },
  '1280x900': { viewport: { width: 1280, height: 900 } }
};
const MIN_TAP = 44, MIN_TEXT = 11, COLUMN = 440;

/* Runs in the page. One frame of the screen that is up: its buttons in CSS px
   and every string the canvas was asked to draw. */
function readScreen() {
  const g = window.__SKYHOOK.game, canvas = window.__SKYHOOK.canvas;
  const scale = canvas.getBoundingClientRect().height / window.SK.Game.H;
  const buttons = { mute: g.muteHit };
  if (g.state === 'playing') buttons.pause = g.pauseHit;
  if (g.state === 'title' || g.state === 'over') {
    buttons.primary = g.retryRect;
    if (g.online.ready) buttons.board = g.state === 'title' ? g.boardRect : g.boardRectOver;
  }
  if (g.state === 'paused') buttons.primary = g.resumeRect;
  if (g._shipRectNow()) buttons.ship = g._shipRectNow();
  if (g._signInRectNow()) buttons.signIn = g._signInRectNow();

  const ctx = canvas.getContext('2d'), texts = [], fill = ctx.fillText;
  ctx.fillText = function (s, x, y) {
    /* The transform counts too: a string drawn inside a scale() is not the
       size its font says. */
    const m = ctx.getTransform(), dpr = canvas.width / canvas.getBoundingClientRect().width;
    const px = parseFloat(/([\d.]+)px/.exec(ctx.font)[1]);
    texts.push({ s: String(s), y, px: px * m.a / dpr, width: ctx.measureText(s).width * m.a / dpr / scale });
    return fill.apply(this, arguments);
  };
  try { g.render(ctx); } finally { delete ctx.fillText; }
  return { state: g.state, scale, buttons, texts };
}

function judge(name, screen, opts = {}) {
  const { scale, texts } = screen;
  const list = Object.entries(screen.buttons);
  const small = list.filter(([, r]) => r.w * scale < MIN_TAP || r.h * scale < MIN_TAP
    || r.x < 0 || r.y < 0 || r.x + r.w > 480 || r.y + r.h > 880);
  check(`${name}: every button is ${MIN_TAP} px or more and on the screen`, small.length === 0, JSON.stringify(small));
  const close = [];
  list.forEach(([a, p], i) => list.slice(i + 1).forEach(([b, q]) => {
    const dx = Math.max(p.x - (q.x + q.w), q.x - (p.x + p.w)), dy = Math.max(p.y - (q.y + q.h), q.y - (p.y + p.h));
    if (Math.max(dx, dy) * scale < 8) close.push(`${a}/${b} ${(Math.max(dx, dy) * scale).toFixed(1)}`);
  }));
  check(`${name}: buttons are 8 px apart`, close.length === 0, close.join(', '));
  const tiny = texts.filter(t => t.s.trim() && t.px < MIN_TEXT);
  check(`${name}: every word is ${MIN_TEXT} px or more`, tiny.length === 0, JSON.stringify(tiny));
  const wide = texts.filter(t => t.width > COLUMN);
  check(`${name}: every line fits the column`, wide.length === 0, JSON.stringify(wide));
  if (opts.band) {
    const inBand = list.filter(([k, r]) => k !== 'mute' && r.y < 640);
    check(`${name}: nothing but "tap anywhere" above the big button`, inBand.length === 0, JSON.stringify(inBand));
  }
  return texts.map(t => t.s);
}

/* Runs in the page. Everything visible inside an open panel. */
function readPanel(id) {
  const root = document.getElementById(id), out = { controls: [], text: [], cut: [] };
  const seen = n => n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
  for (const n of root.querySelectorAll('button, input')) {
    if (!seen(n)) continue;
    const r = n.getBoundingClientRect();
    out.controls.push({ id: n.id || n.className, w: r.width, h: r.height });
    if (n.tagName === 'BUTTON' && n.scrollWidth > n.clientWidth) out.cut.push(n.textContent);
    if (n.tagName === 'INPUT') out.text.push({ s: n.id, px: parseFloat(getComputedStyle(n).fontSize) });
  }
  /* A label has to clear its own cell, not only fit the button around it. */
  for (const n of root.querySelectorAll('.sh-cap, .sh-part .sh-dot')) {
    const r = n.getBoundingClientRect(), b = n.closest('button').getBoundingClientRect();
    if (r.width > 0 && (r.left < b.left + 1 || r.right > b.right - 1)) out.cut.push(n.textContent || 'dot');
  }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const n = walk.currentNode;
    if (n.nodeValue.trim() && seen(n.parentElement)) {
      out.text.push({ s: n.nodeValue.trim(), px: parseFloat(getComputedStyle(n.parentElement).fontSize) });
    }
  }
  const box = q => { const r = root.querySelector(q).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
  out.panel = box('.ol-panel'); out.title = box('.ol-title'); out.x = box('.ol-close');
  out.view = { w: innerWidth, h: innerHeight };
  out.pageScrolls = document.documentElement.scrollWidth > innerWidth;
  return out;
}

async function judgePanel(name, page, id) {
  const p = await page.evaluate(readPanel, id);
  const small = p.controls.filter(c => c.w < MIN_TAP || c.h < MIN_TAP);
  check(`${name}: every control is ${MIN_TAP} px or more`, p.controls.length > 0 && small.length === 0, JSON.stringify(small));
  const tiny = p.text.filter(t => t.px < MIN_TEXT);
  check(`${name}: every word is ${MIN_TEXT} px or more`, p.text.length > 0 && tiny.length === 0, JSON.stringify(tiny));
  check(`${name}: no label is cut`, p.cut.length === 0, p.cut.join(', '));
  check(`${name}: the title and the X do not touch`, p.title.r <= p.x.l, `${p.title.r} / ${p.x.l}`);
  check(`${name}: the panel is inside the window`,
    p.panel.l >= 0 && p.panel.t >= 0 && p.panel.r <= p.view.w && p.panel.b <= p.view.h && !p.pageScrolls, JSON.stringify(p.panel));
}

/* DONE is on the screen, inside the panel and really the thing under a finger
   there, with the body scrolled to either end. */
const doneVisible = page => page.evaluate(() => {
  const body = document.querySelector('.sh-body'), done = document.getElementById('sh-done');
  const panel = document.querySelector('.sh-panel').getBoundingClientRect();
  return [0, body.scrollHeight].every(top => {
    body.scrollTop = top;
    const r = done.getBoundingClientRect();
    return r.bottom <= Math.min(innerHeight, panel.bottom) && r.top >= panel.top &&
      document.elementFromPoint((r.left + r.right) / 2, r.bottom - 2) === done;
  });
});
const scrolls = page => page.evaluate(() => {
  const b = document.querySelector('.sh-body'); return b.scrollHeight - b.clientHeight;
});
const state = page => page.evaluate(() => window.__SKYHOOK.game.state);
const act = (page, fn, arg) => page.evaluate(fn, arg);
const settled = page => page.waitForFunction('window.__SKYHOOK.game.online.canSignIn === true', null, { timeout: 5000 });
const signIn = async page => {
  await act(page, () => window.SK.Online.signIn('player@example.invalid', 'stub-password'));
  await page.waitForFunction('window.__SKYHOOK.game.online.signedIn === true && window.__SKYHOOK.game.online.username === "testpilot"');
};
const has = (words, re) => words.some(w => re.test(w));

const browser = await launch(process.argv.includes('--headed'));
const stubs = [];
const stub = async opts => { const s = await startStub(opts); stubs.push(s); return s; };

try {
  for (const [size, options] of Object.entries(SIZES)) {
    const phone = !!options.hasTouch;
    console.log(`\n${size}: the canvas`);
    const s = await stub({ google: true });
    const context = await browser.newContext(options);
    const page = await openGame(context, s.url, { 'skyhook.best': '4210' });
    await settled(page);

    let words = judge('title, signed out', await page.evaluate(readScreen), { band: true });
    check('title: ' + (phone ? 'phone words' : 'keyboard words'), phone
      ? has(words, /^Tap to fire/) && !has(words, /SPACE|click|M mutes/)
      : has(words, /SPACE/) && has(words, /M mutes/), words.join(' | '));
    check('title: the best score is shown', has(words, /^BEST$/));

    /* A run with everything the HUD can show. */
    await act(page, () => { const g = window.__SKYHOOK.game; g.start(4242); });
    await page.waitForTimeout(300);
    judge('run', await page.evaluate(readScreen));
    await act(page, () => window.__SKYHOOK.game.pause());
    judge('pause', await page.evaluate(readScreen));
    await act(page, () => window.__SKYHOOK.game.resume());

    await finishRun(page);
    words = judge('game over, run parked', await page.evaluate(readScreen), { band: true });
    check('game over: the sign-in button is offered', has(words, /^SIGN IN TO GET ON THE BOARD$/));

    /* Every tip, then every line the board can answer with. */
    for (const [cause, left, forced] of [['fell', '', false], ['meteor', '', false], ['edge', 'star', false],
      ['edge', 'planet', false], ['edge', 'planet', true]]) {
      await act(page, ([c, l, f]) => { const g = window.__SKYHOOK.game; g.cause = c; g.lastLeft = l; g.lastForced = f; }, [cause, left, forced]);
      const seen = judge(`game over, ${cause} ${left}${forced ? ' forced' : ''}`, await page.evaluate(readScreen));
      const tip = await act(page, () => window.__SKYHOOK.game._tipLines());
      check('...both lines of the tip are drawn', tip.every(t => t && seen.includes(t)), tip.join(' / '));
    }
    await signIn(page);
    for (const status of ['RANK #12 WORLDWIDE', 'saving score...', 'earlier run uploaded',
      'saved - held for review, not on the board yet']) {
      await act(page, t => { const o = window.__SKYHOOK.game; o.online.status = t; o.score = 9999999; }, status);
      judge(`game over, "${status}"`, await page.evaluate(readScreen), { band: true });
    }
    await act(page, () => { window.__SKYHOOK.game.state = 'title'; });
    words = judge('title, signed in', await page.evaluate(readScreen), { band: true });
    check('title, signed in: no sign-in button', !has(words, /SIGN IN/));

    console.log(`\n${size}: the panels`);
    await act(page, () => window.SK.UI.open('board'));
    await page.waitForSelector('#ol-list .ol-row');
    await judgePanel('leaderboard, signed in', page, 'ol');
    await page.click('#ol-delete-account');
    await judgePanel('delete account question', page, 'ol');
    await page.click('#ol-delete-keep');
    await page.click('#ol-signout');
    await page.waitForFunction('window.__SKYHOOK.game.online.signedIn === false');
    await judgePanel('leaderboard, signed out', page, 'ol');
    const row = await page.evaluate(() => {
      const r = document.querySelector('#ol-list .ol-row').getBoundingClientRect(); return r.height;
    });
    check('leaderboard: a row is 44 px high', row >= 44, String(row));
    await page.click('#ol-signin');
    await judgePanel('sign in', page, 'ol');
    const fits = () => page.evaluate(() => {
      const v = document.getElementById('ol-auth'); return v.scrollHeight - v.clientHeight;
    });
    check('sign in fits without scrolling', (await fits()) <= 0, String(await fits()));
    await page.click('#ol-toggle');
    await judgePanel('create account', page, 'ol');
    check('create account fits without scrolling', (await fits()) <= 0, String(await fits()));
    await page.click('#ol-close');

    await act(page, () => window.SK.UIShip.open());
    await judgePanel('ship', page, 'sh');
    check('ship: everything fits without scrolling', (await scrolls(page)) <= 0, String(await scrolls(page)));
    check('ship: DONE is on the screen', await doneVisible(page));
    const cells = await page.evaluate(() => [...new Set([...document.querySelectorAll('.sh-swatch')].map(n => n.offsetHeight))]);
    check('ship: every colour cell has the same height', cells.length === 1, cells.join(', '));
    const sharp = await page.evaluate(() => {
      const c = document.getElementById('sh-canvas'); return c.width / c.clientWidth;
    });
    check('ship: the preview is as sharp as the screen', Math.abs(sharp - (options.deviceScaleFactor || 1)) < 0.02, String(sharp));
    await page.click('#sh-close');
    check('no page errors', page.errors.length === 0, page.errors.join(' | '));
    await context.close();

    /* #1 on the board: the longest version of the ship panel. An admin: the
       longest version of a leaderboard row. */
    const top = await stub({ top: true, admin: true });
    const crowned = await browser.newContext(options);
    const champion = await openGame(crowned, top.url);
    await signIn(champion);
    await champion.waitForFunction('window.SK.Ship.isChampion()');
    await act(champion, () => window.SK.UIShip.open());
    await judgePanel('ship, crowned', champion, 'sh');
    check('ship, crowned: everything fits without scrolling', (await scrolls(champion)) <= 0, String(await scrolls(champion)));
    check('ship, crowned: DONE is on the screen', await doneVisible(champion));
    await champion.click('#sh-done');
    await act(champion, () => window.SK.UI.open('board'));
    await champion.waitForSelector('#ol-list .ol-mod');
    await judgePanel('leaderboard, admin', champion, 'ol');
    await crowned.close();

    const off = await stub({ online: false });
    const offline = await browser.newContext(options);
    const alone = await openGame(offline, off.url);
    words = judge('title, no backend, first visit', await alone.evaluate(readScreen), { band: true });
    check('no backend: nothing about a board or signing in', !has(words, /LEADERBOARD|SIGN IN/i), words.join(' | '));
    check('first visit: no "BEST 0"', !has(words, /BEST/));
    await finishRun(alone, 0);
    words = judge('game over, no backend', await alone.evaluate(readScreen), { band: true });
    check('game over with no best yet: no "BEST 0"', !has(words, /BEST/), words.join(' | '));
    await offline.close();
  }

  console.log('\na phone held sideways');
  {
    const s = await stub();
    const context = await browser.newContext({ viewport: { width: 390, height: 360 }, ...TOUCH });
    const page = await openGame(context, s.url);
    await act(page, () => window.SK.UIShip.open());
    check('ship: DONE is on the screen at 390x360', await doneVisible(page));
    await page.click('#sh-done');
    await act(page, () => window.SK.UI.open('board'));
    await page.waitForSelector('#ol-list .ol-row');
    const button = await page.evaluate(() => {
      const r = document.getElementById('ol-signin').getBoundingClientRect();
      return document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2) === document.getElementById('ol-signin');
    });
    check('leaderboard: its button is on the screen at 390x360', button);
    await context.close();
  }

  console.log('\nthe words follow the last input');
  {
    const s = await stub();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
    const page = await openGame(context, s.url);
    const title = () => page.evaluate(() => {
      const g = window.__SKYHOOK.game; g.state = 'title';
      return { hint: g.inputHint, rects: JSON.stringify([g.retryRect, g.shipRect, g.boardRect, g.signInRect]) };
    });
    const send = type => act(page, t => window.__SKYHOOK.stage.dispatchEvent(
      new PointerEvent('pointerdown', { pointerType: t, isPrimary: true, button: 0, bubbles: true, cancelable: true, clientX: 640, clientY: 300 })), type);
    const start = await title();
    await send('touch');
    const touched = await title();
    await page.keyboard.press('KeyM');
    const typed = await title();
    await send('touch'); await send('pen');
    const pen = await title();
    await send('mouse');
    const mouse = await title();
    check('touch, then a key, then a pen, then the mouse',
      touched.hint === 'touch' && typed.hint === 'keys' && pen.hint === 'touch' && mouse.hint === 'keys',
      [start, touched, typed, pen, mouse].map(t => t.hint).join(' '));
    check('...and no button moves', [touched, typed, pen, mouse].every(t => t.rects === start.rects));
    await context.close();
  }

  console.log('\nopening a panel');
  {
    const s = await stub();
    const context = await browser.newContext(SIZES['360x640']);
    const page = await openGame(context, s.url);
    await settled(page);
    const ghost = id => act(page, i => document.getElementById(i).dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })), id);
    /* Only the press: the browser's own click is what is being imitated. */
    const press = (x, y) => act(page, ([lx, ly]) => window.__SKYHOOK.game.pointerDown(lx, ly), [x, y]);

    await act(page, () => window.SK.Ship.set('body', '#ff2bd6'));
    const paint = () => act(page, () => JSON.stringify(window.SK.Ship.saved()));
    const before = await paint();
    await press(130, 761);
    check('CUSTOMISE SHIP opens the panel', await page.locator('#sh').isVisible());
    await ghost('sh-reset'); await ghost('sh-done');
    check('the late click of that tap neither resets the paint nor closes it',
      (await paint()) === before && await page.locator('#sh').isVisible());
    await act(page, () => document.getElementById('sh-done').click());
    check('a keyboard press on DONE needs no tap first', !(await page.locator('#sh').isVisible()));
    await press(130, 761);
    await page.tap('#sh-reset');
    check('a real tap on RESET works', (await paint()) !== before);
    await page.tap('#sh-done');
    check('a real tap on DONE works', !(await page.locator('#sh').isVisible()));

    await press(240, 835);
    check('SIGN IN opens the form', await page.locator('#ol-auth').isVisible());
    await ghost('ol-submit'); await ghost('ol-toggle'); await ghost('ol-close');
    check('the late click of that tap does nothing in the form', await page.evaluate(() =>
      document.getElementById('ol-title').textContent === 'SIGN IN' && document.getElementById('ol-auth-msg').textContent === ''
      && !document.getElementById('ol').hidden));
    check('on a phone the form does not open the keyboard by itself',
      await page.evaluate(() => document.activeElement === document.querySelector('#ol .ol-panel')));
    await page.tap('#ol-close');
    await context.close();

    const desk = await browser.newContext(SIZES['1280x900']);
    const d = await openGame(desk, s.url);
    await settled(d);
    const where = () => d.evaluate(() => document.activeElement.id || document.activeElement.className);
    for (const [name, open, first, last, id] of [
      ['ship', () => window.SK.UIShip.open(), 'sh-close', 'sh-done', '#sh'],
      ['leaderboard', () => window.SK.UI.open('board'), 'ol-close', 'ol-signin', '#ol']]) {
      await d.evaluate(open);
      if (id === '#ol') await d.waitForSelector('#ol-list .ol-row');
      const at = await d.evaluate(q => {
        const p = document.querySelector(q + ' .ol-panel');
        return document.activeElement === p && getComputedStyle(p).outlineStyle === 'none';
      }, id);
      check(`${name}: the panel has the focus and no ring`, at, await where());
      await d.keyboard.press('Tab');
      check(`${name}: Tab goes to the first control`, (await where()) === first, await where());
      await d.evaluate(q => document.querySelector(q + ' .ol-panel').focus(), id);
      await d.keyboard.press('Shift+Tab');
      check(`${name}: Shift+Tab goes to the last`, (await where()) === last, await where());
      await d.keyboard.press('Tab');
      check(`${name}: ...and Tab from there comes back to the first`, (await where()) === first, await where());
      await d.keyboard.press('Escape');
      check(`${name}: Escape closes it`, !(await d.locator(id).isVisible()) && (await state(d)) === 'title');
    }
    await tapAt(d, 240, 835);
    check('with a keyboard the form starts on its first field', (await where()) === 'ol-email', await where());
    await desk.close();
  }
} finally {
  await browser.close();
  stubs.forEach(s => s.close());
}

console.log(fails ? `\nscreens FAIL (${fails})` : '\nscreens PASS');
process.exit(fails ? 1 : 0);
