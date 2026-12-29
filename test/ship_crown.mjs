/* SKYHOOK - the ship of the number one player, in a real browser.
 *
 * Leo: "when player is first on rank it should still be able to edit his ship
 * but only first on rank has gold color". test/ship.mjs proves the model; this
 * signs a player in against a stand-in board and does it with real clicks and
 * keys, on three sizes:
 *
 *   - #1 and never edited: gold everywhere, and gold is the ONE selected cell
 *   - a colour picked on a part is the colour that part flies, in the panel
 *     and in the game; gold can be put back; RESET is gold again
 *   - the keyboard reaches gold for the #1 and skips it for everybody else
 *   - somebody else takes #1 with the panel open: own colours at once, gold
 *     locked, the focus lands on a real cell
 *   - taking it back brings the same gold parts back, also after a reload
 *   - gold is never in anything sent to the account
 *   - the colour grid stays where it is when the "You are #1" line appears
 *
 * Run:  node test/ship_crown.mjs   [--headed]
 */
import fs from 'node:fs';
import path from 'node:path';
import { startStub, launch, openGame, ROOT } from './stub_backend.mjs';

const SHOTS = path.join(ROOT, 'test', 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  -> ' + detail : ''}`);
};

const TOUCH = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const SIZES = {
  '360x640': { viewport: { width: 360, height: 640 }, ...TOUCH },
  '390x844': { viewport: { width: 390, height: 844 }, ...TOUCH },
  '1440x900': { viewport: { width: 1440, height: 900 } }
};
const GOLD = '#ffc21a', CYAN = '#35e6ff', PINK = '#ff2bd6', MINT = '#1affb0';
const ALL_GOLD = { nose: GOLD, window: GOLD, body: GOLD, fire: GOLD };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const cell = (page, hex) => page.locator(`#sh-swatches .sh-swatch[data-hex="${hex}"]`);
const tab = (page, part) => page.locator(`#sh-parts .sh-part[data-part="${part}"]`);
const flown = page => page.evaluate(() => ({ ...window.SK.Ship.current() }));
const msg = page => page.textContent('#sh-msg');
const focused = page => page.evaluate(() => document.activeElement.getAttribute('data-hex'));

/* What the panel says, all of it, in one read. */
const panel = page => page.evaluate(() => {
  const rgb = s => '#' + (s.match(/\d+/g) || []).slice(0, 3).map(n => (+n).toString(16).padStart(2, '0')).join('');
  const all = [...document.querySelectorAll('#sh-swatches .sh-swatch')];
  const gold = all[all.length - 1], c = document.getElementById('sh-canvas');
  const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let yellow = 0, pink = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i] > 200 && px[i + 1] > 140 && px[i + 1] < 225 && px[i + 2] < 90) yellow++;
    if (px[i] > 200 && px[i + 1] < 90 && px[i + 2] > 150) pink++;
  }
  return {
    checked: all.filter(n => n.getAttribute('aria-checked') === 'true').map(n => n.dataset.hex),
    lit: all.filter(n => n.classList.contains('is-on')).map(n => n.dataset.hex),
    tabbable: all.filter(n => n.tabIndex === 0).map(n => n.dataset.hex),
    dots: [...document.querySelectorAll('#sh-parts .sh-dot')].map(n => rgb(getComputedStyle(n).backgroundColor)),
    locked: gold.classList.contains('is-locked'), disabled: gold.getAttribute('aria-disabled'),
    cap: gold.textContent, name: gold.getAttribute('aria-label'),
    crown: document.getElementById('sh-crown').hidden ? '' : document.getElementById('sh-crown').textContent,
    crownH: document.getElementById('sh-crown').offsetHeight,
    gridY: document.getElementById('sh-swatches').getBoundingClientRect().top,
    reset: document.getElementById('sh-reset').textContent,
    words: document.getElementById('sh').textContent, yellow, pink
  };
});

const signIn = async page => {
  await page.evaluate(() => { window.SK.Online.signIn('player@example.invalid', 'stub-password'); });
  await page.waitForFunction('window.__SKYHOOK.game.online.username === "testpilot"');
};
const crowned = (page, yes) => page.waitForFunction(y => window.SK.Ship.isCrowned() === y, yes);
const open = page => page.evaluate(() => { window.SK.UIShip.open(); });
const askBoard = page => page.evaluate(() => { window.SK.UIShip.refreshChampion(); });

const browser = await launch(process.argv.includes('--headed'));
const stubs = [];

try {
  for (const [size, options] of Object.entries(SIZES)) {
    console.log(`\n${size}`);
    const stub = await startStub({ top: true });
    stubs.push(stub);
    const context = await browser.newContext(options);
    const page = await openGame(context, stub.url);

    /* --- before anybody is known to be #1 --- */
    await open(page);
    let p = await panel(page);
    check('signed out: gold is on show and locked', p.locked && p.disabled === 'true' && p.cap === 'Reach #1' &&
      p.name === 'Champion Gold, locked. Only for the number one player', JSON.stringify(p));
    check('signed out: one cell is selected, and it is not gold', same(p.checked, [CYAN]), p.checked.join());
    const before = await flown(page), y0 = p.gridY;
    await cell(page, GOLD).click({ force: true });
    check('signed out: tapping gold changes nothing and says how to get it',
      same(await flown(page), before) && (await msg(page)) === 'Only the #1 on the leaderboard can fly gold. Right now that is testpilot.', await msg(page));
    await page.screenshot({ path: path.join(SHOTS, `ship_crown_${size}_locked.png`) });

    /* --- #1, never edited; the answer lands while the panel is open --- */
    await signIn(page);
    await crowned(page, true);
    p = await panel(page);
    check('#1, never edited: the ship is gold', same(await flown(page), ALL_GOLD));
    check('#1: gold is the one selected cell, open, and the way in for Tab',
      same(p.checked, [GOLD]) && same(p.lit, [GOLD]) && same(p.tabbable, [GOLD]) && !p.locked && p.disabled === null &&
      p.cap === 'Gold' && p.name === 'Champion Gold', JSON.stringify(p));
    check('#1: all four tab dots are gold', p.dots.every(d => d === GOLD), p.dots.join());
    check('#1: the preview is one gold ship', p.yellow > 40 && p.pink === 0 && !/YOURS|#1 GOLD/.test(p.words), `${p.yellow}/${p.pink}`);
    check('#1: one line says so, and the colours did not move',
      p.crown === 'You are #1. Gold is yours while you stay on top.' && p.crownH <= 32 && Math.abs(p.gridY - y0) <= 2,
      `${p.crown} ${p.crownH} ${y0} -> ${p.gridY}`);
    /* The account may answer a moment after the board does. */
    await page.waitForFunction(() => /account/.test(document.getElementById('sh-msg').textContent), null, { timeout: 5000 }).catch(() => {});
    check('#1: the line about reaching #1 is gone, and it says what is kept where',
      (await msg(page)) === 'Colours save to your account. Gold choices stay on this device.', await msg(page));
    check('#1: the header says every pick is saved', (await page.textContent('#sh-note')) === 'Saved as you pick', await page.textContent('#sh-note'));
    check('#1: the all-parts button says what it does here', p.reset === 'Paint all gold', p.reset);
    await page.screenshot({ path: path.join(SHOTS, `ship_crown_${size}_gold.png`) });

    /* --- the edit shows on the ship he flies --- */
    await cell(page, CYAN).click();
    p = await panel(page);
    check('#1 picks the colour he already owned: the body flies it',
      same(await flown(page), { ...ALL_GOLD, body: CYAN }) && same(p.checked, [CYAN]) && p.dots[2] === CYAN &&
      (await msg(page)) === 'Body: Cyan. Saved. Pick Gold to put it back.', await msg(page));
    await cell(page, GOLD).click();
    check('...and gold goes back on', same(await flown(page), ALL_GOLD) &&
      (await msg(page)) === 'Body: Gold. Your own Cyan is kept.', await msg(page));
    await cell(page, PINK).click();
    /* Before the reload below, which sends them again anyway. */
    for (let i = 0; i < 50 && !stub.paints.some(x => x.p_body === PINK); i++) await page.waitForTimeout(50);
    check('...and his own colour goes to the account at once', stub.paints.some(x => x.p_body === PINK), JSON.stringify(stub.paints));
    await tab(page, 'fire').click();
    await cell(page, MINT).click();
    p = await panel(page);
    const mix = { ...ALL_GOLD, body: PINK, fire: MINT };
    check('#1 mixes gold and colours part by part', same(await flown(page), mix), JSON.stringify(await flown(page)));
    check('...and the preview shows both', p.yellow > 10 && p.pink > 10, `${p.yellow}/${p.pink}`);
    await page.screenshot({ path: path.join(SHOTS, `ship_crown_${size}_mixed.png`) });
    const painted = await page.evaluate(() => {
      const c = window.SK.Rocket.resolve();
      return [c.trim, c.nose, c.fire].map(v => Array.from(v));
    });
    check('...and it is what the game paints', same(painted[0], [255, 43, 214]) && same(painted[1], [255, 194, 26]),
      JSON.stringify(painted));

    /* --- keys --- */
    await tab(page, 'nose').click();
    await cell(page, GOLD).focus();
    await page.keyboard.press('ArrowRight');
    check('#1: ArrowRight from gold goes round to Cyan', (await focused(page)) === CYAN && (await flown(page)).nose === CYAN,
      await focused(page));
    await page.keyboard.press('ArrowLeft');
    check('#1: ArrowLeft goes back to gold', (await focused(page)) === GOLD && (await flown(page)).nose === GOLD, await focused(page));

    /* --- somebody else takes the top spot, with the focus on gold --- */
    stub.overtake();
    await askBoard(page);
    await crowned(page, false);
    const own = { nose: CYAN, window: CYAN, body: PINK, fire: MINT };
    p = await panel(page);
    check('#1 is lost: his own colours, at once', same(await flown(page), own), JSON.stringify(await flown(page)));
    check('...and the header names the account, which has answered',
      (await page.textContent('#sh-note')) === 'Saved to your account', await page.textContent('#sh-note'));
    check('...gold is locked again and one real cell is selected', p.locked && same(p.checked, [CYAN]) && same(p.tabbable, [CYAN]),
      JSON.stringify(p));
    check('...the focus is on that cell, not lost', (await focused(page)) === CYAN, String(await focused(page)));
    check('...and he is told', (await msg(page)) === 'You are not #1 any more. Your own colours are back.', await msg(page));
    await page.keyboard.press('ArrowLeft');
    check('not #1: ArrowLeft from Cyan skips gold', (await focused(page)) === MINT, await focused(page));
    await cell(page, CYAN).click();

    /* --- and back, also after a reload --- */
    stub.giveBack();
    await askBoard(page);
    await crowned(page, true);
    const again = { nose: CYAN, window: GOLD, body: PINK, fire: MINT };
    /* The nose was painted while not #1, so it is under the gold again. */
    check('#1 again: the same gold parts', same(await flown(page), { ...again, nose: GOLD }), JSON.stringify(await flown(page)));
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction('!!(window.SK && window.SK.UIShip)');
    await crowned(page, true);
    check('...and after a reload', same(await flown(page), { ...again, nose: GOLD }), JSON.stringify(await flown(page)));

    /* --- reset --- */
    await open(page);
    await page.click('#sh-reset');
    check('RESET for the #1 is gold on every part', same(await flown(page), ALL_GOLD) &&
      (await msg(page)) === 'Gold on every part. Your own colours are kept.', await msg(page));
    check('...with his colours kept', (await page.evaluate(() => window.SK.Ship.saved().body)) === PINK);
    check('...and the button is dimmed: nothing left to do', (await page.getAttribute('#sh-reset', 'aria-disabled')) === 'true');
    await page.evaluate(() => document.getElementById('sh-reset').click());
    check('...and says so when there is nothing to do', (await msg(page)) === 'Already gold on every part.', await msg(page));

    /* --- where it is saved: only what is true --- */
    const note = () => page.textContent('#sh-note');
    check('#1: the header does not promise the account keeps the gold', (await note()) === 'Saved as you pick', await note());

    /* --- signing out is not losing --- */
    await page.evaluate(() => { window.SK.Online.signOut(); });
    await crowned(page, false);
    check('signing out: own colours, and no word about being beaten',
      same(await flown(page), own) && !/not #1/.test(await msg(page)), await msg(page));

    check('signed out: saved on this device', (await note()) === 'Saved on this device', await note());
    check('gold never did', !JSON.stringify(stub.paints).includes(GOLD), JSON.stringify(stub.paints));
    check('no page errors', page.errors.length === 0, page.errors.join(' | '));
    await context.close();
  }
} finally {
  await browser.close();
  stubs.forEach(s => s.close());
}

console.log(`\n${fails === 0 ? 'the number one player can edit the ship, and only that player has gold' : fails + ' FAILURE(S)'}`);
process.exit(fails === 0 ? 0 : 1);
