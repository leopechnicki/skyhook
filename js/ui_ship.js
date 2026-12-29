/* SKYHOOK - the ship customiser.
 *
 * The form half of js/ship.js: four part tabs (nose / window / body / fire),
 * one swatch grid for whichever part is selected, a live preview of the real
 * rocket, and the crown. Real DOM rather than canvas for the same reason the
 * account panel is - a canvas-drawn control has no focus ring, no screen
 * reader, no keyboard and no tap target the platform understands.
 *
 * WHAT THIS FILE IS NOT ALLOWED TO DECIDE
 * ---------------------------------------
 *   - which colours exist          -> SK.Ship.SWATCHES
 *   - which parts exist            -> SK.Ship.PARTS
 *   - whether a pick is legal      -> SK.Ship.why(part, hex): '' or the reason
 *   - who is wearing the crown     -> SK.Ship.isChampion()
 *
 * A swatch that would make the ship unreadable - a pale window on a pale
 * hull, say - is shown GREYED with the reason as its label, and tapping it
 * says why instead of painting it. The grey is only the explanation: the
 * click routes through SK.Ship.set(), which asks the same why() and refuses,
 * so deleting the aria-disabled attribute in devtools changes nothing. The
 * gold cell is the same machine: the twelfth colour, LOCKED for everybody but
 * the #1, and refused by set() until the leaderboard says otherwise.
 *
 * Everything on screen - the preview, the tab dots, the selected cell - shows
 * SK.Ship.current(), the ship being flown. For a #1 that is their own paint
 * with gold over the parts they have not repainted.
 *
 * THE RESIDUAL GAP, STATED PLAINLY
 * --------------------------------
 * "Am I #1?" is answered from the PUBLIC leaderboard read, in the client. A
 * player with devtools can call SK.Ship.forceChampion(true) and paint their
 * own rocket gold. Nothing stops that and nothing here pretends otherwise.
 * It is cosmetic and local: SKYHOOK renders one ship, the player's own, and
 * no other player ever sees it. There is no server-side claim to forge
 * because gold is never transmitted; which parts a #1 keeps gold is a note
 * in their own browser and means nothing without the top spot.
 * If ships ever become visible to other players, the crown must move to a
 * signed claim from the server and this note is the place that says so.
 *
 * ONE PANEL, THREE DOORS
 * ----------------------
 * js/game.js emits 'openShip' from the title, the PAUSED screen and game
 * over; this file answers all three with the same panel. Nothing here knows
 * or cares which screen asked, and that is the point: opening it never
 * touches the game's state, so a paused run is still paused, to the tick,
 * when the panel closes, and the new paint is on the frozen rocket already
 * (js/rocket.js asks SK.Ship.current() on every draw). While it is open,
 * js/main.js keeps the keyboard away from the game - on PAUSED, space
 * would otherwise mean "resume" - and Esc closes the panel without
 * resuming anything.
 *
 * ?gold=1 is deliberate, not an oversight: it is how the gold ship and its
 * editor can be LOOKED at - in review, in a screenshot - without first
 * climbing to the top of a live board. It works on a developer's machine and
 * on staging and nowhere else (PREVIEW_HOSTS), it says "Preview" on screen so
 * it can never be mistaken for the real thing, and nothing picked in it is
 * saved.
 */
(function (global) {
  'use strict';

  var SK = global.SK;
  if (!SK) return;
  var doc = global.document;
  if (!doc) return;

  var el = {};
  var IDS = ['sh', 'sh-close', 'sh-title', 'sh-note', 'sh-canvas', 'sh-crown', 'sh-parts',
             'sh-swatches', 'sh-msg', 'sh-done', 'sh-reset'];

  var game = null;
  var open = false;
  var wired = false;
  /* Backdrop-dismiss guard (see the click wiring); reset on open/close so a
     pointerdown that never got its click cannot arm the next open. */
  var downOnBackdrop = false;
  /* False from the moment the panel opens until a press lands inside it: a
     click before that belongs to the tap that opened the panel. */
  var pressed = false;
  var lastFocus = null;
  var part = 'body';         // the part the swatch grid is currently painting
  var tabs = [];             // one per part
  var cells = [];            // one per swatch, plus the gold cell
  var goldCell = null;       // locked unless this player is #1
  var wasCrowned = false;    // was the crown real at the last repaint?
  var synced = false;        // did the account last answer about the ship?
  var resting = true;        // is the line under the grid the one nobody asked for?

  /* Exact names: a substring test would let any host that contains one in. */
  var PREVIEW_HOSTS = ['localhost', '127.0.0.1', 'skyhook-staging.fly.dev'];

  function collect() {
    for (var i = 0; i < IDS.length; i++) {
      var node = doc.getElementById(IDS[i]);
      if (!node) return false;         // markup absent: no customiser at all
      el[IDS[i]] = node;
    }
    el.panel = el.sh.querySelector('.ol-panel');
    return !!el.panel;
  }

  function label(p) { return SK.Ship.PART_INFO[p].label; }

  /* ------------------------------------------------------------ preview */

  /* A still, not an animation. A requestAnimationFrame loop in here would run
     alongside the game's own, on a screen where nothing is moving, to flicker
     a flame nobody is looking at - and it would have to be torn down on every
     exit path or it would outlive the panel. One repaint per change is enough
     to answer the only question the preview is asked: what will my ship look
     like. `t` is fixed, so the plume flicker is the same every time and a
     screenshot of this panel is reproducible. */
  var PREVIEW_T = 0.0;
  /* No tap burn: it whitens the flame, and here the picked fire colour is the
     thing to look at. Full thrust instead, for the length. */
  var PREVIEW_BURN = 0;
  var PREVIEW_THRUST = 1;
  /* Nose up and to the right, the way the ship leaves an orbit. */
  var PREVIEW_ANG = -0.32;
  /* Star positions as fractions of the box, so every width gets the same sky. */
  var PREVIEW_STARS = [[0.05, 0.22], [0.13, 0.80], [0.22, 0.12], [0.31, 0.90],
    [0.44, 0.10], [0.52, 0.86], [0.70, 0.14], [0.76, 0.78], [0.88, 0.26], [0.95, 0.64]];

  function drawPreview() {
    var c = el['sh-canvas'];
    var ctx;
    try { ctx = c.getContext('2d'); } catch (e) { return; }
    if (!ctx || !SK.Rocket) return;

    /* The CSS owns the size of the box and this owns its pixels: as many as
       the screen really has, up to 2x like the game canvas, or the ship is
       soft on a phone. Nothing to draw into while the panel is hidden. */
    var w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (c.width !== bw) c.width = bw;
    if (c.height !== bh) c.height = bh;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    /* The starfield the ship is actually seen against. Without it the panel
       judges a colour on a flat dark rectangle, and the whole point of the
       readability rule in js/ship.js is how these read against THIS. */
    var bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0a0d22');
    bg.addColorStop(1, '#05060f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(200,225,245,0.45)';
    for (var i = 0; i < PREVIEW_STARS.length; i++) {
      ctx.fillRect(PREVIEW_STARS[i][0] * w, PREVIEW_STARS[i][1] * h, 1.5, 1.5);
    }

    /* One ship, the one being flown, gold parts included: every pick changes
       it at once, which is the whole proof that the pick did something. Past
       this size the plume runs out of the box before the ship does. */
    SK.Rocket.draw(ctx, w * 0.64, h * 0.46, PREVIEW_ANG, 17 * Math.min(h / 120, 1.15), PREVIEW_T,
      { burn: PREVIEW_BURN, thrust: PREVIEW_THRUST, paint: SK.Ship.current(), live: true });
  }

  /* ------------------------------------------------------------ part tabs */

  function buildTabs() {
    var bar = el['sh-parts'];
    while (bar.firstChild) bar.removeChild(bar.firstChild);
    tabs = [];
    var parts = SK.Ship.PARTS;
    for (var i = 0; i < parts.length; i++) {
      (function (p) {
        var b = doc.createElement('button');
        b.type = 'button';
        b.className = 'sh-part';
        b.setAttribute('role', 'tab');
        b.setAttribute('data-part', p);
        b.setAttribute('aria-controls', 'sh-swatches');
        var dot = doc.createElement('span');
        dot.className = 'sh-dot';
        b.appendChild(dot);
        var cap = doc.createElement('span');
        cap.className = 'sh-cap';
        cap.textContent = label(p);
        b.appendChild(cap);
        b.addEventListener('click', function () { choosePart(p); });
        tabs.push({ node: b, part: p, dot: dot });
        bar.appendChild(b);
      }(parts[i]));
    }
  }

  function syncTabs() {
    var flown = SK.Ship.current();
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i], on = t.part === part;
      t.node.setAttribute('aria-selected', on ? 'true' : 'false');
      t.node.tabIndex = on ? 0 : -1;
      /* Each tab carries its part's current colour, so the four choices can
         be read at a glance without opening each one. */
      t.dot.style.background = flown[t.part];
      t.node.setAttribute('aria-label', label(t.part) + ': ' + SK.Ship.nameOf(flown[t.part]));
      if (on) t.node.classList.add('is-on'); else t.node.classList.remove('is-on');
    }
    el['sh-swatches'].setAttribute('aria-label', label(part) + ' colour');
  }

  function choosePart(p) {
    if (!SK.Ship.PART_INFO[p] || p === part) return;
    part = p;
    message('');
    refresh();
  }

  /* -------------------------------------------------------------- swatches */

  function makeCell(hex, name) {
    var b = doc.createElement('button');
    b.type = 'button';
    b.className = 'sh-swatch';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.setAttribute('data-hex', hex);
    b.title = name;

    var dot = doc.createElement('span');
    dot.className = 'sh-dot';
    dot.style.background = hex;
    b.appendChild(dot);

    var cap = doc.createElement('span');
    cap.className = 'sh-cap';
    cap.textContent = name;
    b.appendChild(cap);

    var cell = { node: b, cap: cap, hex: hex, name: name, locked: false, blocked: '' };
    b.addEventListener('click', function () { pick(cell); });
    return cell;
  }

  function buildSwatches() {
    var grid = el['sh-swatches'];
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    cells = [];

    var list = SK.Ship.SWATCHES, i, cell;
    for (i = 0; i < list.length; i++) {
      cell = makeCell(list[i].hex, list[i].name);
      cells.push(cell);
      grid.appendChild(cell.node);
    }

    /* Gold, shown to everybody and takeable by the #1.
     *
     * Hiding it from players who have not earned it was the first version and
     * it was worse: a reward nobody knows exists motivates nobody, and the
     * first time it appeared it would read as a rendering bug. Shown-but-
     * locked states the rule in one cell - this colour exists, it is the #1
     * spot's, here is what it looks like. For the #1 it is one more swatch. */
    goldCell = makeCell(SK.Ship.GOLD, SK.Ship.nameOf(SK.Ship.GOLD));
    goldCell.node.classList.add('is-gold');
    cells.push(goldCell);
    grid.appendChild(goldCell.node);
  }

  function setClass(node, name, on) {
    if (on) node.classList.add(name); else node.classList.remove(name);
  }

  function syncSwatches() {
    var flown = SK.Ship.current()[part];
    goldCell.locked = !SK.Ship.isChampion();
    goldCell.cap.textContent = goldCell.locked ? 'Reach #1' : 'Gold';
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var on = c.hex === flown;
      /* Re-asked on every sync, not cached: whether Ice is a legal WINDOW
         depends on what the BODY is right now. */
      c.blocked = (c.locked || on) ? '' : SK.Ship.why(part, c.hex);
      c.node.setAttribute('aria-checked', on ? 'true' : 'false');
      /* The accessible name is the colour's name, not its hex. "Magenta" is
         the thing a screen-reader user can act on; "#ff7edb" is not. A
         refused colour says why in the same breath. */
      c.node.setAttribute('aria-label', c.locked ? (c.name + ', locked. Only for the number one player')
        : (c.blocked ? (c.name + ' - unavailable: ' + c.blocked) : c.name));
      if (c.locked || c.blocked) c.node.setAttribute('aria-disabled', 'true');
      else c.node.removeAttribute('aria-disabled');
      setClass(c.node, 'is-locked', c.locked);
      setClass(c.node, 'is-blocked', !!c.blocked);
      c.node.title = c.locked ? (c.name + ' - top the leaderboard')
        : (c.blocked ? (c.name + ' - ' + c.blocked) : c.name);
      /* Only one cell is in the tab order, the way a radio group works: Tab
         reaches the group, arrows move within it. For a gold part that is the
         gold cell. */
      c.node.tabIndex = on ? 0 : -1;
      setClass(c.node, 'is-on', on);
    }
  }

  /* ---------------------------------------------------------------- state */

  /* `kind` is only the look: 'ok' for a pick that took, 'lock' for gold that is
     not theirs. */
  function message(s, kind) {
    resting = !s;
    el['sh-msg'].setAttribute('data-kind', kind || '');
    /* The gold cell lights up while the line is about it. */
    setClass(goldCell.node, 'is-told', kind === 'lock');
    el['sh-msg'].textContent = s || restingLine();
  }

  /* The #1 has two things to keep and they go to two places, so the line says
     which goes where - but only while both are true. */
  function restingLine() {
    return SK.Ship.isCrowned() && synced && lasts()
      ? 'Colours save to your account. Gold choices stay on this device.'
      : 'Pick a part, then its colour.';
  }
  function preview() { return SK.Ship.isChampion() && !SK.Ship.isCrowned(); }

  function syncCrown() {
    var note = el['sh-crown'];
    el['sh-note'].textContent = savedWhere();
    /* The label says how far it reaches: every part, not the selected one. */
    el['sh-reset'].textContent = SK.Ship.isChampion() ? 'Paint all gold' : 'Paint all cyan';
    if (!SK.Ship.isChampion()) { note.hidden = true; note.textContent = ''; return; }
    note.hidden = false;
    /* Two different true sentences. A player who really is #1 is told what
       they hold and for how long; a player previewing the ship via ?gold=1 is
       told it is a preview, because the alternative is a panel that
       congratulates them on a rank they do not have. One line each: the
       preview above gives up exactly the height of one line for it, so the
       grid does not move when the leaderboard answers. */
    note.textContent = SK.Ship.isCrowned()
      ? 'You are #1. Gold is yours while you stay on top.'
      : 'Preview of the #1 ship. Nothing here is saved.';
  }

  /* A browser that blocks storage still paints the ship, until it is closed. */
  function lasts() { return !preview() && !(SK.Store && SK.Store.persistent === false); }

  /* DONE only closes: every pick is saved as it is made, so the header says so.
     "To your account" only once the account has answered, and not for the #1,
     whose gold stays in this browser: restingLine() tells them the rest. */
  function savedWhere() {
    if (preview()) return 'Not saved';
    if (synced && nameOfPlayer() && !SK.Ship.isCrowned()) return 'Saved to your account';
    if (!lasts()) return 'This browser blocks saving';
    return SK.Ship.isCrowned() ? 'Saved as you pick' : 'Saved on this device';
  }

  function nameOfPlayer() {
    var s = SK.Online && SK.Online.state ? SK.Online.state() : null;
    return (s && s.username) || '';
  }

  /* Nothing to repaint: the button is dimmed, and still answers a tap. */
  function syncReset() {
    var p = SK.Ship.current(), to = SK.Ship.isChampion() ? SK.Ship.GOLD : SK.Ship.DEFAULT;
    var done = SK.Ship.PARTS.every(function (k) { return p[k] === to; });
    el['sh-reset'].setAttribute('aria-disabled', done ? 'true' : 'false');
  }

  function refresh() {
    wasCrowned = SK.Ship.isCrowned();
    syncReset();
    syncTabs();
    syncSwatches();
    syncCrown();
    drawPreview();
  }

  function pick(cell) {
    if (cell.locked) {
      var top = SK.Ship.championName();
      message('Only the #1 on the leaderboard can fly gold.' + (top ? ' Right now that is ' + top + '.' : ''), 'lock');
      return;
    }
    var wasGold = SK.Ship.current()[part] === SK.Ship.GOLD;
    var own = ownPaint();
    if (!SK.Ship.set(part, cell.hex)) {
      /* Refused or already set. why() tells the two apart. */
      message(SK.Ship.why(part, cell.hex));
      return;
    }
    if (cell === goldCell) {
      /* In the preview nothing is kept, so it does not say so. */
      message(label(part) + ': Gold.' + (SK.Ship.isCrowned()
        ? ' Your own ' + SK.Ship.nameOf(SK.Ship.saved()[part]) + ' is kept.' : ''), 'ok');
    } else {
      message(label(part) + ': ' + cell.name + '.' + (savedWhere().indexOf('Saved') === 0 ? ' Saved.' : preview() ? '' : ' Until you close the game.') +
        (wasGold ? ' Pick Gold to put it back.' : ''), 'ok');
    }
    /* Persisting to the account is best-effort and deliberately not awaited:
       the paint is already saved locally and already on screen. A slow or
       dead backend must not make a swatch tap feel slow. Gold is not sent:
       putting it on or off leaves the player's own colours as they were. */
    if (ownPaint() !== own) pushToAccount();
    refresh();
  }

  /* -------------------------------------------------------- account sync */

  /* The paint follows the ACCOUNT when there is one, so signing in on a
     phone gets you the ship you painted on a laptop. Every call here is
     optional in the strongest sense: SK.Online may not exist, may not be
     configured, may be signed out, and the ship_* columns may not have been
     added to a given Supabase project at all. Each of those is a silent
     no-op, never an error on screen, because the local copy is the one that
     actually drives the renderer. */
  function ownPaint() { return JSON.stringify(SK.Ship.saved()); }

  function pushToAccount() {
    if (!SK.Online || typeof SK.Online.saveShipPaint !== 'function') return;
    var p;
    try { p = SK.Online.saveShipPaint(SK.Ship.toStored()); } catch (e) { return; }
    if (p && typeof p.then === 'function') p.then(noteSynced, function () { noteSynced(false); });
  }

  function noteSynced(yes) {
    synced = !!yes;
    el['sh-note'].textContent = savedWhere();
    if (resting) message('');
  }

  function pullFromAccount() {
    if (!SK.Online || typeof SK.Online.loadShipPaint !== 'function') return;
    var p;
    try { p = SK.Online.loadShipPaint(); } catch (e) { return; }
    if (!p || typeof p.then !== 'function') return;
    p.then(function (row) {
      noteSynced(row);
      if (!row) return;
      /* A row that has never been painted is all empty strings. It says
         nothing, so it must not be read as "the account wants the default"
         and flatten a ship this browser has already painted. */
      var any = false;
      for (var i = 0; i < SK.Ship.PARTS.length; i++) { if (row[SK.Ship.PARTS[i]]) any = true; }
      /* WHO WINS WHEN THE TWO DISAGREE.
         The account does - it is the more deliberate of the two - but only if
         this browser has never been painted. A local choice is something the
         player did on THIS device, and silently overwriting it with an older
         one from the server is the sync bug that makes people stop trusting
         a setting. So: adopt the account paint only over the untouched
         default, and otherwise push the local one up. setPaint() runs the
         row through the same gate a tap goes through, so a stored
         combination that would not read is corrected before it is drawn. */
      if (any && SK.Ship.isDefault()) { SK.Ship.setPaint(row); return; }
      if (!SK.Ship.isDefault()) {
        var mine = SK.Ship.saved(), differs = false;
        for (var j = 0; j < SK.Ship.PARTS.length; j++) {
          var k = SK.Ship.PARTS[j];
          if (String(row[k] || SK.Ship.DEFAULT) !== mine[k]) differs = true;
        }
        if (differs) pushToAccount();
      }
    }, function () { /* ignore */ });
  }

  /* ------------------------------------------------------------ the crown */

  /* WHO IS #1, AND WHAT IT COSTS TO ASK.
   *
   * One public read of the board's top row - the same view the leaderboard
   * panel renders, limit 1 - taken once at boot and again after each run
   * ends, which are the only two moments the answer can have changed in a way
   * the player would notice. No polling: a rank that updates while the title
   * screen sits idle is worth less than the battery it costs.
   *
   * Every failure path ends in setChampionName(''), i.e. "nobody known", i.e.
   * the player flies their own paint. Offline, unconfigured, 500, rate
   * limited and empty board are all the same state on purpose - there is one
   * degraded behaviour to reason about instead of five. */
  function refreshChampion() {
    if (!SK.Online || !SK.Online.isConfigured || !SK.Online.isConfigured()) {
      SK.Ship.setChampionName('');
      return;
    }
    SK.Online.topScores(1).then(function (rows) {
      var top = rows && rows[0];
      SK.Ship.setChampionName(top && top.rank === 1 ? top.username : '');
    }, function () {
      SK.Ship.setChampionName('');
    });
  }

  function syncPlayerName() {
    SK.Ship.setPlayerName(nameOfPlayer());
  }

  /* --------------------------------------------------------------- panel */

  function openPanel() {
    if (!wired || open) return;
    open = true;
    downOnBackdrop = false;
    pressed = false;
    lastFocus = doc.activeElement;
    el.sh.hidden = false;
    el.sh.setAttribute('aria-hidden', 'false');
    message('');
    refresh();
    /* Asking again on open, not only at boot: the player may have just
       finished a run that put them on top. */
    refreshChampion();
    /* The panel itself, not the X: a ring on a button nobody chose reads as
       an instruction to press it. Tab goes on to the first control. */
    try { el.panel.focus(); } catch (e) { /* ignore */ }
  }

  function closePanel() {
    if (!wired || !open) return;
    open = false;
    downOnBackdrop = false;
    el.sh.hidden = true;
    el.sh.setAttribute('aria-hidden', 'true');
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (e) { /* ignore */ }
    lastFocus = null;
  }

  /* aria-modal only describes intent. Without this, Tab walks straight out of
     the dialog and into the page behind it. Same implementation as the
     account panel's, deliberately not shared: two overlays that can never be
     open at once are not worth a module. */
  function trapTab(e) {
    if (e.key !== 'Tab') return;
    var focusable = el.sh.querySelectorAll('button:not([disabled])');
    var live = [];
    for (var i = 0; i < focusable.length; i++) {
      if (focusable[i].offsetParent !== null && focusable[i].tabIndex !== -1) {
        live.push(focusable[i]);
      }
    }
    if (!live.length) return;
    var first = live[0], last = live[live.length - 1];
    var at = doc.activeElement, onPanel = at === el.panel;
    if (e.shiftKey && (at === first || onPanel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (at === last || onPanel)) { e.preventDefault(); first.focus(); }
  }

  function step(e) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return -1;
    return 0;
  }

  /* Left/right (and up/down) move through the grid, which is what a
     role=radiogroup promises and what a keyboard user will try. */
  function arrows(e) {
    var d = step(e);
    if (!d) return;
    var at = -1, i;
    for (i = 0; i < cells.length; i++) {
      if (cells[i].node === doc.activeElement) { at = i; break; }
    }
    if (at < 0) return;
    e.preventDefault();
    /* Skips gold while it is locked and every refused colour, in both directions:
       arrowing onto a colour that cannot be chosen is a dead end the
       keyboard has to back out of. The current colour is never refused, so
       there is always somewhere to land. */
    var n = cells.length, next = at;
    for (i = 0; i < n; i++) {
      next = (next + d + n) % n;
      if (!cells[next].locked && !cells[next].blocked) break;
    }
    cells[next].node.tabIndex = 0;
    cells[next].node.focus();
    pick(cells[next]);
  }

  /* The part tabs are a tablist: arrows move between them and select. */
  function tabArrows(e) {
    var d = step(e);
    if (!d) return;
    var at = -1, i;
    for (i = 0; i < tabs.length; i++) { if (tabs[i].part === part) { at = i; break; } }
    if (at < 0) return;
    e.preventDefault();
    var next = tabs[(at + d + tabs.length) % tabs.length];
    choosePart(next.part);
    next.node.focus();
  }

  /* Reset to how the ship comes. For the #1 that is gold on every part. */
  function reset() {
    var gold = SK.Ship.isChampion(), own = ownPaint();
    if (!SK.Ship.reset()) {
      message(gold ? 'Already gold on every part.' : 'Already cyan on every part.');
    } else {
      if (ownPaint() !== own) pushToAccount();
      message(!gold ? 'Cyan on every part.'
        : 'Gold on every part.' + (SK.Ship.isCrowned() ? ' Your own colours are kept.' : ''), 'ok');
    }
    refresh();
  }

  /* The ship changed while the panel is open: a pick here, a paint from the
     account, or the top spot changing hands. Losing it takes the gold cell
     away from under the focus and repaints the ship, so both are answered -
     but only when somebody else is known to be #1. A dead connection or a
     sign-out also ends the gold, and neither means they were beaten. */
  function onShipChanged() {
    var lost = wasCrowned && !SK.Ship.isCrowned();
    var onGold = doc.activeElement === goldCell.node;
    if (lost) {
      message(SK.Ship.championName() && nameOfPlayer()
        ? 'You are not #1 any more. Your own colours are back.' : '');
    } else if (!wasCrowned && SK.Ship.isCrowned()) {
      message('');               // whatever it said was about not being #1
    }
    refresh();
    if (lost && onGold && goldCell.locked) {
      for (var i = 0; i < cells.length; i++) {
        if (cells[i].node.tabIndex === 0) { cells[i].node.focus(); break; }
      }
    }
  }

  function previewAsked() {
    var at = global.location;
    return !!at && PREVIEW_HOSTS.indexOf(at.hostname) >= 0 && /[?&]gold=1(&|$)/.test(at.search);
  }

  /* ---------------------------------------------------------------- boot */

  function boot() {
    if (!SK.Ship || !collect()) return;

    game = (global.__SKYHOOK && global.__SKYHOOK.game) || null;
    if (!game) return;

    buildTabs();
    buildSwatches();

    /* The game funnels every UI request through one callback. ui_online.js
       installs its own, and it boots FIRST (script order in index.html), so
       chaining rather than overwriting is the difference between adding a
       button and silently deleting the LEADERBOARD one. */
    var prev = typeof game.onUi === 'function' ? game.onUi : null;
    game.onUi = function (event, payload, g) {
      if (event === 'openShip') { openPanel(); return; }
      if (event === 'runEnded') refreshChampion();
      if (prev) prev(event, payload, g);
    };

    el['sh-close'].addEventListener('click', closePanel);
    el['sh-done'].addEventListener('click', closePanel);
    el['sh-reset'].addEventListener('click', reset);

    /* Backdrop click closes, panel click does not - and only a click whose
       pointerdown was ALSO on the backdrop. Same Android WebView behaviour
       as js/ui_online.js: the click synthesised after the tap that opened the
       panel is targeted at whatever is under the finger by then. */
    var hasPointerEvents = (typeof PointerEvent === 'function');
    /* That same late click can also land on a CONTROL: PAINT ALL and DONE sit
       exactly where the canvas buttons are. So no click counts until a press
       has started inside the panel. Keyboard and scripted clicks always
       pass: detail 0 and no pointer type. The late click of a finger can
       have detail 0 too, but it says 'touch'. */
    if (hasPointerEvents) {
      el.sh.addEventListener('pointerdown', function () { pressed = true; }, true);
      el.sh.addEventListener('click', function (e) {
        if (pressed || (e.detail === 0 && !e.pointerType)) return;
        e.stopPropagation();
        e.preventDefault();
      }, true);
    }
    el.sh.addEventListener('pointerdown', function (e) { downOnBackdrop = (e.target === el.sh); });
    el.sh.addEventListener('pointercancel', function () { downOnBackdrop = false; });
    el.sh.addEventListener('click', function (e) {
      var armed = downOnBackdrop || !hasPointerEvents;
      downOnBackdrop = false;
      if (e.target === el.sh && armed) closePanel();
    });

    el['sh-swatches'].addEventListener('keydown', arrows);
    el['sh-parts'].addEventListener('keydown', tabArrows);

    doc.addEventListener('keydown', function (e) {
      if (!open) return;
      if (e.key === 'Escape') { e.preventDefault(); closePanel(); return; }
      trapTab(e);
    });

    /* Repaint on every appearance change, whoever caused it: a swatch tap
       here, a paint arriving from the account, or the crown changing hands
       mid-session while the panel sits open. */
    SK.Ship.onChange(function () {
      if (open) onShipChanged();
    });
    /* Turning the phone changes the size of the preview box. */
    global.addEventListener('resize', function () { if (open) drawPreview(); }, { passive: true });

    if (SK.Online && typeof SK.Online.on === 'function') {
      SK.Online.on('auth', function () {
        syncPlayerName();
        pullFromAccount();
        refreshChampion();
      });
    }

    wired = true;

    /* The escape hatch that lets the gold ship be seen without first being
       earned. Cosmetic, per-load, never written anywhere. */
    try { if (previewAsked()) SK.Ship.forceChampion(true); } catch (e) { /* ignore */ }

    syncPlayerName();
    refreshChampion();
    pullFromAccount();
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();

  /* A handle for the harness and for anything that wants to open the panel
     without a synthetic tap on a canvas. */
  SK.UIShip = {
    open: openPanel,
    close: closePanel,
    isOpen: function () { return open; },
    part: function () { return part; },
    choosePart: choosePart,
    refreshChampion: refreshChampion
  };

}(typeof window !== 'undefined' ? window : this));
