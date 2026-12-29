/* SKYHOOK - the ship's paint.
 *
 * One place that answers "what colour is each part of the rocket right now?",
 * so that js/rocket.js can go back to being a renderer and js/ui_ship.js can
 * be a form. Four things live here and nowhere else:
 *
 *   1. THE PAINT    one colour per PART - nose, window, body, fire - each
 *                   chosen by the player out of a fixed menu.
 *   2. THE MENU     that fixed set, and why it is fixed (see SWATCHES).
 *   3. THE RULE     that no combination may make the ship unreadable, and the
 *                   code that enforces it (see readable() and normalise()).
 *   4. THE CROWN    gold, which only the current #1 on the leaderboard can
 *                   wear. It starts on all four parts and the #1 may repaint
 *                   any of them, or put the gold back. It is a LAYER over
 *                   their own paint, never a colour in it, so losing the top
 *                   spot gives every part straight back.
 *
 * FOUR PARTS, AND WHY A MENU IS NO LONGER ENOUGH ON ITS OWN
 * --------------------------------------------------------
 * Leo asked for per-part colour; the first version shipped one colour with
 * the parts derived from it, and that call should have been put to him rather
 * than made here. It has now been made the other way (2026-09-23): each of
 * nose / window / body / fire is picked separately.
 *
 * The single colour existed so that nobody could paint themselves invisible.
 * With one colour, a menu of colours that each clear a floor against the
 * starfield was a complete answer. With four, it is not: every swatch is
 * individually visible, but the nose cone and the porthole are drawn ON the
 * pale plating, not on the sky, so a pale nose or a pale window on a pale
 * hull vanishes even though each colour is "legal". On the first (pastel)
 * menu 32 of the 288 (body, window) and (body, nose) pairs did exactly that;
 * on today's saturated one only a Nova White mark does - 22 of 242.
 *
 * So the rule is now a property of the COMBINATION, measured on the colours
 * the renderer actually paints (SK.Rocket.resolve), and enforced twice:
 *
 *   - set() refuses a pick that would break it, and says why (why()).
 *   - normalise() - the gate every stored, synced or hand-edited paint passes
 *     through before it can reach the renderer - CORRECTS a combination that
 *     breaks it, deterministically: the offending part goes back to its
 *     default. It never paints "looks wrong but allowed".
 *
 * test/ship.mjs walks all 12^4 menu combinations through both.
 *
 * The defaults are Signal Cyan on every part, and that is not a taste call:
 * js/rocket.js's derivation on #35e6ff reproduces the six constants it
 * hardcoded before any of this existed. A player who never opens the
 * customiser sees the game they already had; test/ship.mjs asserts that.
 *
 * This module has no opinion about the network. It is handed a champion name
 * by whoever knows one (js/ui_ship.js) and does the comparison; with no
 * backend, no session or no connection it is simply never told, `champion`
 * stays false, and the ship is the player's own paint. That is the contract
 * every online-adjacent file in this repo signs: the game is whole without a
 * server.
 *
 * Nothing here draws. Nothing here calls rand(). Deliberately loadable in a
 * bare JS sandbox with no DOM, because test/ship.mjs does exactly that.
 */
(function (global) {
  'use strict';

  var SK = global.SK || (global.SK = {});

  var STORE_KEY = 'skyhook.shipPaint';
  /* Where the single-colour build kept its one hex. Read once, migrated into
     all four parts, so a player who painted their ship before this change
     keeps the ship they painted. */
  var LEGACY_KEY = 'skyhook.shipColour';
  /* The parts a #1 has taken OFF gold, as a JSON list of part names. It holds
     the exceptions rather than the gold parts so that "nothing here" - a new
     #1, a cleared browser, a list nobody can parse - means a gold ship. It
     says nothing at all while the player is not #1, and it stays on this
     device: the account stores colours, and this is not one. */
  var GOLD_OFF_KEY = 'skyhook.shipGoldOff';

  /* ------------------------------------------------------------- the menu */

  /* WHY A MENU AND NOT A COLOUR PICKER
   * ----------------------------------
   * The ship is a ~40 px sprite moving at speed across a starfield that is
   * nearly black (#060713) and full of coloured bodies. A free <input
   * type=color> has one dominant failure: somebody picks #000 or #101018,
   * their ship disappears, and the game reads as broken rather than as
   * customised. The menu keeps every individual colour on the right side of
   * that line; readable() keeps the COMBINATIONS there.
   *
   * Every entry below clears LUMA_FLOOR against the background - asserted in
   * test/ship.mjs, so adding a fashionable near-black here fails the build
   * rather than shipping. Same menu for every part: one menu to learn, and
   * one allow-list for the database to hold (supabase/schema.sql section 9).
   *
   * WHY THESE ELEVEN (2026-09-23, Leo: "make sure have strong colors")
   * ---------------------------------------------------------------
   * The first menu was measured before it was replaced
   * (test/palette_metrics.mjs), and "washed out" turned out to be exactly the
   * right word - and NOT a contrast problem. Every old swatch already stood
   * 6.7:1 or more off the sky; what they lacked was SATURATION. Mean OKLCH
   * chroma was 0.139, two entries were practically grey (Hull White 0.016,
   * Gunmetal 0.055), two pairs were near-twins (Signal Cyan / Ice at OKLab
   * distance 0.069, Ion Blue / Nebula 0.088), and Solar sat 0.048 from the
   * champion's gold - close enough to pass for the prize.
   *
   * So brightening the old colours would have been the wrong fix: most were
   * already pastel, i.e. too close to white, and pushing them further only
   * greys them out more. The menu is instead one colour per hue family at
   * the most saturated sRGB point that still clears LUMA_FLOOR:
   *
   *                  before   after
   *   mean chroma    0.139    0.193   (0.212 without the one neutral)
   *   closest pair   0.069    0.111   (Warning Red / Ember)
   *   nearest gold   0.048    0.166   (Ember - there is no yellow any more)
   *   min contrast   6.73:1   5.65:1  (still over WCAG AA's 4.5:1 for text)
   *
   * The contrast floor dropping is the honest cost, not an oversight: a
   * saturated red is darker than a pastel one by definition. It stays above
   * the floor the old menu was designed around, and the colour now reads as
   * colour instead of as off-white.
   *
   * Signal Cyan is untouched because it is the DEFAULT and the default ship
   * must stay the ship that shipped. Nova White is the one neutral, kept on
   * purpose: pure white is the strongest thing on a black sky, it just is not
   * a hue. There is no yellow at all - that part of the wheel belongs to the
   * #1 hull. Colours from the old menu are carried onto the new one by
   * RENAMED below, so nobody's ship is reset by this change. */
  var SWATCHES = [
    { hex: '#35e6ff', name: 'Signal Cyan' },   // the game's own accent - the default
    { hex: '#1a9dff', name: 'Azure' },
    { hex: '#8a72ff', name: 'Ion Blue' },
    { hex: '#c957ff', name: 'Nebula' },
    { hex: '#ff2bd6', name: 'Magenta' },
    { hex: '#ff4d94', name: 'Hot Pink' },
    { hex: '#ff3b30', name: 'Warning Red' },
    { hex: '#ff7a1a', name: 'Ember' },
    { hex: '#a8ff1f', name: 'Acid' },
    { hex: '#1affb0', name: 'Mint' },
    { hex: '#ffffff', name: 'Nova White' }
  ];

  /* The first menu, old hex -> the swatch that replaced it. A paint saved
     with the pastel palette - in localStorage or on the account - arrives
     here, not at the default: same family, stronger colour. Solar has no
     yellow to go to (see above) and goes to the nearest warm one. The
     database runs the same mapping over stored rows (supabase/schema.sql
     section 9), and test/ship.mjs asserts the two lists agree. */
  var RENAMED = {
    '#8af4ff': '#35e6ff',   // Ice        -> Signal Cyan
    '#ecf6ff': '#ffffff',   // Hull White -> Nova White
    '#9db4d6': '#1a9dff',   // Gunmetal   -> Azure
    '#7c8cff': '#8a72ff',   // Ion Blue
    '#b98cff': '#c957ff',   // Nebula
    '#ff7edb': '#ff2bd6',   // Magenta
    '#ff6b7d': '#ff3b30',   // Warning Red
    '#ff9d4d': '#ff7a1a',   // Ember
    '#ffd166': '#ff7a1a',   // Solar      -> Ember
    '#b6ff6a': '#a8ff1f',   // Acid
    '#4dffb4': '#1affb0'    // Mint
  };

  /* The four surfaces, in the order the customiser shows them. `on` is what
     the part is painted against, which is what decides how it can fail:
     the body's rim and the plume are seen against the SKY, the nose cone and
     the porthole against the ship's own PLATING. */
  var PARTS = ['nose', 'window', 'body', 'fire'];
  var PART_INFO = {
    nose:   { label: 'Nose',   on: 'plating' },
    window: { label: 'Window', on: 'plating' },
    body:   { label: 'Body',   on: 'sky' },
    fire:   { label: 'Fire',   on: 'sky' }
  };

  /* Relative luminance floor, 0..1, measured the way the eye reads it rather
     than by averaging channels. 0.22 keeps every swatch clearly separable
     from the #060713 backdrop (luma 0.005) at sprite size. */
  var LUMA_FLOOR = 0.22;

  /* The backdrop the whole ship is judged against. */
  var SKY = '#060713';

  /* THE TWO DISTANCES, in OKLab (a perceptual colour space: equal distances
     look equally different, which RGB and plain contrast ratio do not - Acid
     on white plating has a contrast ratio of 1.06 and is perfectly obvious,
     because the difference is hue, not brightness).

     SKY_DE    what the rim and the plume need against the starfield. Every
               swatch clears it by a mile (the dimmest, Ion Blue, sits at
               0.54); it is here for input that did NOT come from the menu.
     MARK_DE   what the nose cone and the porthole need against the plating.
               Calibrated on the real menu rather than guessed: every pair
               the eye loses sits at or under 0.080 (on the first menu: Ice
               window 0.052, Hull White nose 0.016), and the default ship's faintest marking -
               its own porthole - is 0.106. 0.08 is the gap between them. */
  var SKY_DE = 0.40;
  var MARK_DE = 0.08;

  /* The exact colour js/rocket.js used to hardcode as TRIM. */
  var DEFAULT = '#35e6ff';
  var DEFAULTS = { nose: DEFAULT, window: DEFAULT, body: DEFAULT, fire: DEFAULT };

  /* The crown. Deliberately NOT in SWATCHES: gold is a colour you earn, and
     the moment everybody can pick it the thing it signals is worth nothing.
     Kept clear of every menu colour for the same reason - the nearest one
     must not be mistakable for it, which test/ship.mjs measures rather than
     eyeballs.

     It is worn PER PART (Leo, 2026-12-29: the #1 should still be able to edit
     the ship). That is safe because gold reads against every body on the menu
     and every chromatic mark reads against gold: test/ship.mjs walks all 16
     gold mixes over every readable paint. */
  var GOLD = '#ffc21a';

  /* ------------------------------------------------------------- helpers */

  function store() {
    return SK.Store || { get: function (k, d) { return d; }, set: function () {} };
  }

  function str(v) { return String(v === undefined || v === null ? '' : v).trim().toLowerCase(); }

  /* '#rrggbb' -> [r, g, b]. Returns null for anything else rather than a
     half-parsed colour: a NaN channel renders as transparent black, which is
     the one outcome the whole menu exists to prevent. */
  function rgb(hex) {
    var m = /^#([0-9a-f]{6})$/i.exec(str(hex));
    if (!m) return null;
    var n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function linear(v) {
    v = v / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  /* WCAG relative luminance. sRGB channels are gamma-encoded, so a plain
     (r+g+b)/3 badly overrates dark saturated colours - exactly the ones that
     vanish against the starfield. */
  function luma(hex) {
    var c = rgb(hex);
    if (!c) return 0;
    return 0.2126 * linear(c[0]) + 0.7152 * linear(c[1]) + 0.0722 * linear(c[2]);
  }

  /* [r, g, b] (0..255) -> OKLab. Björn Ottosson's published matrices. */
  function oklab(c) {
    var r = linear(c[0]), g = linear(c[1]), b = linear(c[2]);
    var l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    var m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    var s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
  }

  /* How different two painted colours LOOK. Takes [r, g, b] or '#rrggbb'. */
  function deltaE(a, b) {
    var A = oklab(typeof a === 'string' ? (rgb(a) || [0, 0, 0]) : a);
    var B = oklab(typeof b === 'string' ? (rgb(b) || [0, 0, 0]) : b);
    return Math.sqrt((A[0] - B[0]) * (A[0] - B[0]) +
                     (A[1] - B[1]) * (A[1] - B[1]) +
                     (A[2] - B[2]) * (A[2] - B[2]));
  }

  function isSwatch(hex) {
    var h = str(hex);
    for (var i = 0; i < SWATCHES.length; i++) {
      if (SWATCHES[i].hex === h) return true;
    }
    return false;
  }

  function isPart(p) { return PART_INFO.hasOwnProperty(p); }

  function nameOf(hex) {
    for (var i = 0; i < SWATCHES.length; i++) {
      if (SWATCHES[i].hex === hex) return SWATCHES[i].name;
    }
    return hex === GOLD ? 'Champion Gold' : 'That colour';
  }

  function copy(p) { return { nose: p.nose, window: p.window, body: p.body, fire: p.fire }; }

  function same(a, b) {
    return a.nose === b.nose && a.window === b.window && a.body === b.body && a.fire === b.fire;
  }

  /* A single hex off the menu becomes the default rather than being painted.
     Note what this also buys: GOLD is not on the menu, so a hand-edited
     localStorage entry of '#ffc21a' does not survive this function. Gold
     cannot be stored as a colour, only worn while #1. */
  function normaliseColour(raw) {
    var h = str(raw);
    if (RENAMED.hasOwnProperty(h)) h = RENAMED[h];
    return isSwatch(h) ? h : DEFAULT;
  }

  /* ------------------------------------------------------------- the rule */

  /* THE READABILITY INVARIANT. Returns the parts that break it, each with the
     sentence the customiser shows; an empty list means the ship is readable.
     Checked on the PAINTED colours - the renderer's own derivation - because
     the plating a nose sits on is not the body colour, it is the body colour
     pulled most of the way to white, and judging the raw swatches would be
     judging a ship nobody draws.

       body    its rim IS the silhouette: must clear the sky.
       fire    the plume says "engine lit": must clear the sky.
       nose    the one "this end is the front" cue: must read on the plating.
       window  the porthole: must read on the plating.

     With js/rocket.js absent there is no renderer, so there is nothing to
     paint wrongly; only the per-colour sky rule is applied. */
  function readable(paint) {
    var out = [];
    var R = SK.Rocket && SK.Rocket.resolve ? SK.Rocket.resolve(paint) : null;
    var i, part, hex;

    for (i = 0; i < PARTS.length; i++) {
      part = PARTS[i];
      hex = paint[part];
      if (!rgb(hex) || luma(hex) < LUMA_FLOOR) {
        out.push({ part: part, reason: PART_INFO[part].label + ' is too dark to see against space.' });
      }
    }
    if (!R) return out;

    var sky = rgb(SKY);
    function fail(part, reason) {
      for (var k = 0; k < out.length; k++) { if (out[k].part === part) return; }
      out.push({ part: part, reason: reason });
    }
    if (deltaE(R.trim, sky) < SKY_DE) fail('body', 'Body would disappear against space.');
    if (deltaE(R.fire, sky) < SKY_DE) fail('fire', 'Fire would disappear against space.');
    if (deltaE(R.nose, R.hull) < MARK_DE) {
      fail('nose', 'Nose would vanish into this body - the ship would lose its front.');
    }
    if (deltaE(R.glass, R.hull) < MARK_DE) {
      fail('window', 'Window would vanish into this body.');
    }
    return out;
  }

  /* THE GATE. Anything arriving from storage or from the network is UNTRUSTED
     - localStorage is user-editable and the profile row is whatever the last
     client wrote - and it all comes through here before it can be painted.

     Accepts a paint object, a JSON string of one, or a single legacy hex
     (which paints all four parts). Returns a paint that is on the menu AND
     readable, by rules applied in a fixed order so the same input always
     gives the same output:

       1. each part off the menu -> that part's default;
       2. while the combination breaks the rule, the FIRST failing part (in
          PARTS order) -> its default. After step 1 every part is on the
          menu, so body and fire always clear the sky and only nose and
          window can fail here; each is judged against the body alone, so
          resetting one never disturbs the other, and both defaults read on
          every body on the menu;
       3. if it still fails - impossible on today's menu, asserted by the
          test - the whole shipped default.

     A combination that already holds is returned unchanged: the gate corrects
     what is broken and nothing else. */
  function normalise(raw) {
    var src = raw, p = {}, i;
    if (typeof src === 'string') {
      var t = src.trim();
      if (t.charAt(0) === '{') {
        try { src = JSON.parse(t); } catch (e) { src = null; }
      } else {
        src = { nose: t, window: t, body: t, fire: t };
      }
    }
    if (!src || typeof src !== 'object') src = {};
    for (i = 0; i < PARTS.length; i++) p[PARTS[i]] = normaliseColour(src[PARTS[i]]);

    for (i = 0; i <= PARTS.length; i++) {
      var bad = readable(p);
      if (!bad.length) return p;
      p[bad[0].part] = DEFAULTS[bad[0].part];
    }
    return copy(DEFAULTS);
  }

  /* ---------------------------------------------------------------- state */

  var paint = null;          // the player's own paint, lazily loaded
  var champion = false;      // is this player currently #1?
  var championName = '';     // who is #1, '' when unknown (offline, etc.)
  var myName = '';           // who this player is, '' when signed out
  var forced = false;        // local preview of the crown (tests, ?gold=1)
  var goldOff = null;        // parts a #1 took off gold, lazily loaded
  var trial = null;          // picks made in the preview; never saved, never sent
  var flown = null;          // current()'s answer, rebuilt after every change
  var listeners = [];

  function emit() {
    flown = null;
    var cur = current();
    for (var i = 0; i < listeners.length; i++) {
      /* A broken listener must not take the paint job - or the game - down
         with it. Same rule as js/game.js's _ui funnel. */
      try { listeners[i](cur); } catch (e) { /* ignore */ }
    }
  }

  function load() {
    if (paint) return paint;
    var raw = store().get(STORE_KEY, '');
    if (!raw) raw = store().get(LEGACY_KEY, '');
    paint = normalise(raw);
    return paint;
  }

  function save() {
    try { store().set(STORE_KEY, JSON.stringify(load())); } catch (e) { /* ignore */ }
  }

  /* Player-editable storage, so: known part names only, once each, and
     anything else is ignored. */
  function loadGoldOff() {
    if (goldOff) return goldOff;
    var raw = null;
    try { raw = JSON.parse(store().get(GOLD_OFF_KEY, '') || '[]'); } catch (e) { /* ignore */ }
    if (!Array.isArray(raw)) raw = [];
    goldOff = PARTS.filter(function (p) { return raw.indexOf(p) >= 0; });
    return goldOff;
  }

  function saveGoldOff() {
    try { store().set(GOLD_OFF_KEY, JSON.stringify(loadGoldOff())); } catch (e) { /* ignore */ }
  }

  /* Looking at the gold ship without being #1. Its picks go to `trial`, so
     nothing a preview does can reach storage or the account. */
  function previewing() { return forced && !champion; }

  /* The colours under the gold, and the parts the gold is off, for whoever
     is looking: the preview's own copies while previewing, the real ones
     otherwise. */
  function ownPaint() { return previewing() && trial ? trial.paint : load(); }
  function offParts() { return previewing() ? (trial ? trial.off : []) : loadGoldOff(); }

  /* The gold layer over `own`: every part not in `off`. */
  function gild(own, off) {
    var p = copy(own);
    for (var i = 0; i < PARTS.length; i++) {
      if (off.indexOf(PARTS[i]) < 0) p[PARTS[i]] = GOLD;
    }
    return p;
  }

  /* Write both layers back where they belong for whoever is editing. */
  function commit(own, off) {
    if (previewing()) {
      trial = { paint: own, off: off };
    } else {
      if (!same(own, load())) { paint = own; save(); }
      if (off !== loadGoldOff()) { goldOff = off; saveGoldOff(); }
    }
    emit();
  }

  /* What the renderer asks for: the player's own paint, with gold over it
     while they are #1. Synchronous, never throws, never waits on anything.
     That is the whole reason the network can be slow or dead without the ship
     failing to draw - see the note on setChampionName.

     Returns a shared object on purpose - this runs every frame - and every
     write REPLACES it rather than mutating it, so a caller holding last
     frame's answer is holding a still-true snapshot, not a moving target. */
  function current() {
    if (!flown) flown = (champion || forced) ? gild(ownPaint(), offParts()) : load();
    return flown;
  }

  function without(list, p) { return list.filter(function (x) { return x !== p; }); }

  /* Why `hex` may not go on `part` given the rest of the current paint, or ''
     when it may. The customiser greys out every swatch this returns a reason
     for, and set() refuses the same ones - one rule, asked in one place.

     For the #1 a pick has to read twice: on the ship they fly, gold parts and
     all, and on their own paint underneath, which is the ship they get back. */
  function why(part, hex) {
    if (!isPart(part)) return 'There is no such part.';
    var h = str(hex), crowned = champion || forced;
    if (h === GOLD && !crowned) return 'Gold belongs to whoever is #1.';
    if (h !== GOLD && !isSwatch(h)) return 'That colour is not on the menu.';
    var own = copy(ownPaint()), bad = [];
    if (h !== GOLD) { own[part] = h; bad = readable(own); }
    if (!bad.length && crowned) {
      bad = readable(gild(own, h === GOLD ? without(offParts(), part) : offParts().concat(part)));
    }
    return bad.length ? bad[0].reason : '';
  }

  function recompute() {
    /* Both names must be known AND equal. An empty name matching an empty
       name would hand the crown to every signed-out player on a dead
       connection, which is the offline-degradation bug this comparison is
       most likely to grow. */
    var next = !!(championName && myName &&
                  championName.toLowerCase() === myName.toLowerCase());
    if (next === champion) return;
    champion = next;
    emit();
  }

  SK.Ship = {
    SWATCHES: SWATCHES,
    PARTS: PARTS,
    PART_INFO: PART_INFO,
    DEFAULT: DEFAULT,
    DEFAULTS: copy(DEFAULTS),
    GOLD: GOLD,
    SKY: SKY,
    LUMA_FLOOR: LUMA_FLOOR,
    SKY_DE: SKY_DE,
    MARK_DE: MARK_DE,
    RENAMED: RENAMED,
    STORE_KEY: STORE_KEY,
    LEGACY_KEY: LEGACY_KEY,
    GOLD_OFF_KEY: GOLD_OFF_KEY,

    rgb: rgb,
    luma: luma,
    deltaE: deltaE,
    isSwatch: isSwatch,
    nameOf: nameOf,
    normaliseColour: normaliseColour,
    normalise: normalise,
    readable: readable,
    why: why,

    /* The paint in use, gold included. This is what js/rocket.js paints and
       what the customiser shows as selected. */
    current: current,

    /* The player's OWN paint, gold excluded - what gets persisted and what a
       #1 gets back when they lose the top spot. A copy, so the form cannot
       edit the live paint behind the gate's back. */
    saved: function () { return copy(load()); },

    /* The paint as the ACCOUNT should hold it: a part still on the shipped
       default goes up as '' (stored NULL), so the default stays a property
       of the game rather than being frozen into every row that never chose.
       See supabase/schema.sql section 9. */
    toStored: function () {
      var p = copy(load());
      for (var i = 0; i < PARTS.length; i++) {
        if (p[PARTS[i]] === DEFAULTS[PARTS[i]]) p[PARTS[i]] = '';
      }
      return p;
    },

    /* One part. Returns true if anything actually changed, so callers can
       skip a write and a repaint on a no-op tap; false for a no-op AND for a
       refusal - why(part, hex) says which. "Changed" is judged on the ship
       being FLOWN: a #1 picking the colour already under the gold has changed
       their ship.

       For the #1, a menu colour goes into their own paint AND takes the gold
       off that part; GOLD puts it back on and leaves the own colour alone. */
    set: function (part, hex) {
      var h = str(hex);
      if (why(part, h) || current()[part] === h) return false;
      var next = copy(ownPaint()), off = offParts();
      if (h === GOLD) {
        off = without(off, part);
      } else {
        next[part] = h;
        if (champion || forced) off = without(off, part).concat(part);
      }
      commit(next, off);
      return true;
    },

    /* A whole paint at once - the account sync's entry point. Goes through
       the gate, so a server row can never paint what a tap could not. */
    setPaint: function (raw) {
      var next = normalise(raw);
      if (same(next, load())) return false;
      paint = next;
      save();
      emit();
      return true;
    },

    /* Back to how the ship comes: the shipped default - or, for the #1, gold
       on every part, with their own colours kept underneath for later. */
    reset: function () {
      if (!champion && !forced) return this.setPaint(DEFAULTS);
      if (!offParts().length) return false;
      commit(ownPaint(), []);
      return true;
    },

    isDefault: function () { return same(load(), DEFAULTS); },

    /* --- the crown ---------------------------------------------------- */

    isChampion: function () { return champion || forced; },
    /* True only when the crown is real - i.e. the leaderboard said so, rather
       than forceChampion() having been used to look at it. The customiser
       needs the difference so it can avoid congratulating somebody on a rank
       they do not hold. */
    isCrowned: function () { return champion; },
    championName: function () { return championName; },

    /* WHO IS #1, AND WHAT HAPPENS WHEN NOBODY KNOWS
     *
     * js/ui_ship.js calls this with the rank-1 username from the public
     * leaderboard read, and calls it with '' when that read fails, when there
     * is no backend, or when the board comes back empty. There is no timeout
     * and no retry here on purpose: this module never asks, it is only ever
     * told. So every degradation - no config, no network, a 500, a tunnel -
     * arrives as the same state (championName === '') and produces the same
     * behaviour (the player's own paint). The ship has already been drawn
     * dozens of times by the time any answer lands; the answer only ever
     * flips a boolean and fires onChange, which repaints one sprite. */
    setChampionName: function (name) {
      championName = String(name === undefined || name === null ? '' : name);
      recompute();
    },

    /* The signed-in player's name, '' when signed out. Same source of truth
       the leaderboard highlights "your" row with. */
    setPlayerName: function (name) {
      myName = String(name === undefined || name === null ? '' : name);
      recompute();
    },

    /* Wear the crown without being #1. Used by the tests and by the ?gold=1
       escape hatch on staging so the gold ship can be LOOKED at without
       climbing to the top of a live board first. Picks made while previewing
       live in `trial`: they never touch the stored paint or the account and
       are dropped with the preview, so the worst it can do is show one person
       a gold ship for one page load. See the residual-gap note in
       js/ui_ship.js: this is cosmetic, local, and visible to nobody else. */
    forceChampion: function (on) {
      var next = !!on;
      if (next === forced) return;
      forced = next;
      trial = null;
      emit();
    },

    /* Fired whenever the ship's appearance changes, for any reason: a swatch
       tap, a paint arriving from the server, or the crown changing hands
       mid-session. */
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },

    /* For the harness: reload from storage as if the page had just opened. */
    _reload: function () { paint = null; goldOff = null; trial = null; load(); emit(); }
  };

}(typeof window !== 'undefined' ? window : this));
