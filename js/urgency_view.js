/* SKYHOOK - urgency: what the rules of js/urgency.js look and sound like.

   Two pictures, both from real physics, both simplified:

   THE STAR. A massive star at the end of its life, in the order it happens:
     SWELL     a red supergiant breathes and blows off its outer gas
               (Betelgeuse: a 400 day pulse; here 5 seconds)
     COLLAPSE  the core falls in. Nothing shows outside; the first thing out is
               a burst of neutrinos, hours before the light. They are invisible,
               so they are drawn as thin lines
     BREAKOUT  the shock reaches the surface, patch by patch: the first flash
     EJECTA    the torn star flies outwards in threads, coloured by element
               (Cassiopeia A: green oxygen, blue hydrogen and nitrogen)
   The nearer it is, the later the stage, and the higher it stands.

   THE SINKING ORBIT. Drag takes height, the path winds inwards, the air in
   front of the hull glows.

   Nothing here is read back by the game. Moving parts advance on the fixed
   step, so they look the same at 60 and at 144 Hz. Every picture is painted
   once; a frame only blits them and strokes a few lines. */
(function (global) {
  'use strict';

  var SK = global.SK;
  var W = 480, H = 880, TAU = SK.TAU, UP = -Math.PI / 2;
  var clamp = SK.clamp, lerp = SK.lerp;

  var SWELL = 0, COLLAPSE = 1, BREAKOUT = 2, EJECTA = 3;
  var EDGE = [0.62, 0.40, 0.20];   // share of the full distance between stages
  var R = 460;                     // radius of the star
  var PAD = 70, SPR_H = 280;       // a sprite's limb is PAD below its top

  var FADE = 0.6;          // s, one stage into the next
  var HOLD = 1.2;          // s, shortest time in a stage
  var TURN_HOLD = 3;       // s ...before it may go back where it came from
  var TURN_MARGIN = 0.08;  // ...and how far past the edge: more than one hop (0.062)
  var MARGIN = 0.02;
  var RISE = 40, RISE_NEAR = 26, SINK = 60;   // px/s the star may move
  var DIM = 0.45;          // strength while something else has the alarm
  var BLAST_T = 0.25, BLAST_TOP = 476;
  var RING_FADE = 0.2, CUE = 0.45, CUE_2 = 1.5;
  var HINT_T = 2.5;

  var HINTS = {
    sink: { s: 'SINKING - AIM, LET GO', c: '255,205,170' },
    star: { s: 'KEEP CLIMBING', c: '226,218,255' }
  };

  /* ---------------- pictures, painted once -------------------------- */

  var S = null;

  function sheet() {
    var c = document.createElement('canvas');
    c.width = W * 2; c.height = SPR_H * 2;
    var g = c.getContext('2d');
    g.scale(2, 2);
    return { c: c, g: g };
  }
  function at(a, r) { return { x: W / 2 + Math.cos(a) * r, y: PAD + R + Math.sin(a) * r }; }
  function limb(g, lump) {
    g.beginPath();
    for (var i = 0; i <= 120; i++) {
      var a = UP + (i / 120 - 0.5) * 1.3, q = at(a, R + (lump ? lump(a) : 0));
      if (i) g.lineTo(q.x, q.y); else g.moveTo(q.x, q.y);
    }
    g.lineTo(900, 900); g.lineTo(-400, 900); g.closePath();
  }
  /* stops: [px from the limb, colour], from -190 (inside) to PAD (outside) */
  function shade(g, stops) {
    var gr = g.createRadialGradient(W / 2, PAD + R, R - 190, W / 2, PAD + R, R + PAD);
    for (var i = 0; i < stops.length; i++) gr.addColorStop(clamp((stops[i][0] + 190) / (190 + PAD), 0, 1), stops[i][1]);
    return gr;
  }
  function glow(g, stops) { g.fillStyle = shade(g, stops); g.fillRect(0, 0, W, SPR_H); }

  function lumps(a) { return 2.6 * Math.sin(a * 15 + 1) + 2 * Math.sin(a * 31); }

  function paintSwell() {
    var b = sheet(), g = b.g;
    glow(g, [[0, 'rgba(190,62,40,.34)'], [24, 'rgba(190,62,40,.10)'], [PAD, 'rgba(190,62,40,0)']]);
    limb(g, lumps);
    g.fillStyle = shade(g, [[-190, '#04050e'], [-110, '#2a0a0c'], [-45, '#7a2114'], [-10, '#c9481f'], [8, '#ff8a4a']]);
    g.fill();
    return b.c;
  }
  function paintCells(seed) {
    var b = sheet(), g = b.g, r = SK.rng(seed);
    limb(g, lumps); g.clip();
    for (var i = 0; i < 15; i++) {
      var q = at(UP + (i / 14 - 0.5) * 1.1 + (r() - 0.5) * 0.06, R - 8 - r() * 70), s = 22 + r() * 24;
      g.save(); g.translate(q.x, q.y); g.scale(1, 0.55);
      var gr = g.createRadialGradient(0, 0, 0, 0, 0, s);
      gr.addColorStop(0, 'rgba(255,178,110,.55)');
      gr.addColorStop(0.6, 'rgba(255,120,60,.22)');
      gr.addColorStop(1, 'rgba(255,120,60,0)');
      g.fillStyle = gr; g.fillRect(-s, -s, 2 * s, 2 * s);
      g.restore();
    }
    return b.c;
  }
  function paintCollapse() {
    var b = sheet(), g = b.g;
    limb(g);
    g.fillStyle = shade(g, [[-190, '#04050e'], [-90, '#1a0c17'], [-34, '#3d1a22'], [-10, '#7a3230'], [2, '#b9543f']]);
    g.fill();
    g.lineWidth = 2; g.strokeStyle = '#f07f5b'; g.stroke();
    return b.c;
  }
  function paintBreakout() {
    var b = sheet(), g = b.g;
    glow(g, [[0, 'rgba(170,140,255,.55)'], [26, 'rgba(150,120,255,.16)'], [PAD, 'rgba(150,120,255,0)']]);
    limb(g);
    g.fillStyle = shade(g, [[-190, '#04050e'], [-80, '#170f33'], [-22, '#4b3a94'], [-6, '#c9bcff'], [2, '#e2daff']]);
    g.fill();
    return b.c;
  }
  function paintCrown(seed) {
    var b = sheet(), g = b.g, r = SK.rng(seed);
    for (var i = 0; i < 19; i++) {
      var a = UP + (i / 18 - 0.5) * 1.12 + (r() - 0.5) * 0.04;
      var len = 16 + r() * r() * 62, w = 0.007 + r() * 0.006;
      var root = at(a, R), tip = at(a, R + len), l = at(a - w, R - 4), m = at(a + w, R - 4);
      var gr = g.createLinearGradient(root.x, root.y, tip.x, tip.y);
      gr.addColorStop(0, 'rgba(246,242,255,.95)');
      gr.addColorStop(1, 'rgba(170,140,255,0)');
      g.fillStyle = gr;
      g.beginPath(); g.moveTo(l.x, l.y); g.lineTo(tip.x, tip.y); g.lineTo(m.x, m.y); g.fill();
    }
    return b.c;
  }
  /* A broken, knotty shell. Its fingers point back at the star. */
  function paintThreads(seed, soft, hard) {
    var b = sheet(), g = b.g, r = SK.rng(seed), i, j;
    g.lineCap = 'round'; g.lineJoin = 'round';
    function seg(p, q, style, width, alpha) {
      g.globalAlpha = alpha; g.strokeStyle = style; g.lineWidth = width;
      g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
    }
    for (i = 0; i < 7; i++) {
      var a0 = UP - 0.62 + i * 0.18 + (r() - 0.5) * 0.08, span = 0.13 + r() * 0.14;
      var base = R + (r() - 0.55) * 44, f = 20 + r() * 30, ph = r() * 6, amp = 5 + r() * 8;
      var prev = null;
      for (j = 0; j <= 26; j++) {
        var a = a0 + span * j / 26, rr = base + amp * Math.sin((a - a0) * f + ph) + amp * 0.5 * Math.sin((a - a0) * f * 2.7);
        var q = at(a, rr);
        if (prev) {
          var e = Math.sin(Math.PI * j / 27);
          seg(prev, q, soft, 15 * e + 2, 0.22 * e);
          seg(prev, q, hard, 1 + 3 * e, 0.95 * e);
          if (j % 2 === 0) {
            var len = (14 + r() * 52) * e, end = at(a + (r() - 0.5) * 0.03, rr - len);
            var gr = g.createLinearGradient(q.x, q.y, end.x, end.y);
            gr.addColorStop(0, hard); gr.addColorStop(1, 'rgba(0,0,0,0)');
            seg(q, end, gr, 2.2, 0.6);
          }
        }
        prev = q;
      }
      for (j = 0; j < 7; j++) {
        var k = at(a0 + span * r(), base + 8 + r() * 34);
        g.globalAlpha = 0.5 + 0.45 * r(); g.fillStyle = hard;
        g.beginPath(); g.arc(k.x, k.y, 1 + r() * 2, 0, TAU); g.fill();
      }
    }
    return b.c;
  }
  function paintHaze() {
    var c = document.createElement('canvas'); c.width = 8; c.height = 200;
    var g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 200);
    gr.addColorStop(0, 'rgba(58,26,74,0)');
    gr.addColorStop(0.3, 'rgba(58,26,74,.75)');
    gr.addColorStop(1, 'rgba(4,5,14,1)');
    g.fillStyle = gr; g.fillRect(0, 0, 8, 200);
    return c;
  }
  function paintHalo() {
    var c = document.createElement('canvas'); c.width = c.height = 128;
    var g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(4,5,14,.92)');
    gr.addColorStop(0.45, 'rgba(4,5,14,.78)');
    gr.addColorStop(1, 'rgba(4,5,14,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    return c;
  }
  function paint() {
    S = {
      dome: [paintSwell(), paintCollapse(), paintBreakout()],
      cells: [paintCells(5), paintCells(11)],
      crown: [paintCrown(3), paintCrown(8)],
      threads: [paintThreads(21, '#5b2f96', '#b98cf0'), paintThreads(34, '#1f7a58', '#7be8b2'), paintThreads(47, '#2c449c', '#7f9dff')],
      haze: paintHaze(),
      halo: paintHalo()
    };
  }

  /* ---------------- state ------------------------------------------- */

  function stageAt(d) { return d > EDGE[0] ? SWELL : d > EDGE[1] ? COLLAPSE : d > EDGE[2] ? BREAKOUT : EJECTA; }
  function topAt(d) {
    if (d > 0.62) return lerp(796, 846, (d - 0.62) / 0.38);
    if (d > 0.40) return lerp(756, 796, (d - 0.40) / 0.22);
    if (d > 0.20) return lerp(708, 756, (d - 0.20) / 0.20);
    if (d > 0.05) return lerp(672, 708, (d - 0.05) / 0.15);
    return lerp(640, 672, d / 0.05);
  }

  /* still() is true when the player asked for reduced motion. */
  function View(game, still) {
    if (!S) paint();
    this.game = game;
    this.still = still;
    var d = game.urg.dist / SK.Urgency.T.DIST_MAX;
    this.stage = this.was = stageAt(d);
    this.age = 99;            // s in this stage
    this.lastTurn = 0;        // which way the last change went: 1 nearer, -1 farther
    this.top = topAt(d);
    this.clock = 0;           // s, drives every loop
    this.flow = 0;            // laps of the threads; their speed changes, so it is summed
    this.breath = this.stage === SWELL ? 7 : 0;
    this.burst = 99;          // s since the core fell in
    this.flare = 99;          // s since the shock broke out
    this.a = game.tutorial ? 0 : 1;
    this.quiet = 99;          // s since the star last had to step back
    this.ring = null;         // the sinking orbit as last seen, kept while it fades
    this.ringA = 0;
    this.sinkT = -1;          // s since the orbit began to sink
    this.puff = 0;
    this.hinted = null; this.hintAt = null; this.hintT = 0; this.hintOut = 0;
    this.ended = false;
  }

  View.prototype.tick = function (dt) {
    this._move(dt);
    if (this.game.urg.star) this._star(dt);
    this._ring(dt);
    if (this.hinted) {
      this.hintT += dt;
      if (this.hintT > HINT_T) this.hintOut += dt;
      if (this.hintOut > RING_FADE) this.hinted = null;
    }
  };

  /* Between the crash and the game over screen the picture keeps moving. */
  View.prototype.dying = function (dt) {
    this._move(dt);
    this.ringA = Math.max(0, this.ringA - dt / RING_FADE);
    this.hinted = null;
    if (this.ended) return;
    this.ended = true;
    /* Lost to it: they may need telling again. */
    if (this.game.cause === 'sank') SK.Store.set('skyhook.hint.sink', '0');
    if (this.game.cause === 'nova') SK.Store.set('skyhook.hint.star', '0');
  };

  View.prototype._move = function (dt) {
    var d = this.game.urg.dist / SK.Urgency.T.DIST_MAX;
    this.clock += dt;
    this.age += dt; this.burst += dt; this.flare += dt;
    this.flow += dt / lerp(2.6, 3.2, clamp(d / 0.05, 0, 1));
    this.breath = clamp(this.breath + (this.stage === SWELL ? dt / 0.8 : -dt / 0.4) * 7, 0, 7);
  };

  View.prototype._star = function (dt) {
    var g = this.game, u = g.urg, d = u.dist / SK.Urgency.T.DIST_MAX;

    var turn = clamp(stageAt(d) - this.stage, -1, 1);
    if (turn) {
      var back = this.lastTurn && turn !== this.lastTurn;
      var past = turn > 0 ? EDGE[this.stage] - d : d - EDGE[this.stage - 1];
      if (this.age >= (back ? TURN_HOLD : HOLD) && past > (back ? TURN_MARGIN : MARGIN)) this._enter(this.stage + turn, turn);
    }

    this.top += clamp(topAt(d) - this.top, -(d < 0.05 ? RISE_NEAR : RISE) * dt, SINK * dt);

    var low = g.player.mode === 'fly' && g.camY + H - g.player.y < 240;
    var ring = u.sinking && u.voice === 'ring';
    if (g.tutorial) this.a = 0;
    else if (low || ring) {
      this.a = Math.max(DIM, this.a - (1 - DIM) * dt / (low ? 0.15 : 0.3));
      this.quiet = 0;
    } else {
      this.quiet += dt;
      if (this.quiet > 0.5) this.a = Math.min(1, this.a + (1 - DIM) * dt / 0.8);
    }
  };

  View.prototype._enter = function (stage, turn) {
    this.was = this.stage; this.stage = stage;
    this.age = 0; this.lastTurn = turn;
    if (turn < 0) return;
    if (stage === COLLAPSE) this.burst = 0;
    if (stage === BREAKOUT && this.a > 0.9 && this.flare > 3) this.flare = 0;
    if (stage === EJECTA && this.game.urg.voice === 'star') this._say('star');
  };

  View.prototype._ring = function (dt) {
    var g = this.game, u = g.urg, p = g.player, n = p.node;
    if (p.mode !== 'orbit' || !u.sinks || n.type === 'decay' || g.tutorial) {
      this.ringA = Math.max(0, this.ringA - dt / RING_FADE);
      return;
    }
    var left = u.grace() - u.stay;
    if (left > 1.5) { this.ringA = 0; return; }
    this.ringA = 1;
    var started = u.sinking && this.sinkT < 0, full = u.sinking && u.voice === 'ring';
    this.sinkT = u.sinking ? (started ? 0 : this.sinkT + dt) : -1;
    this.ring = {
      x: n.x, y: n.y, body: n.radius, warm: u.sinking ? 1 : 1 - left / 1.5, sinking: u.sinking, full: full,
      rest: u.sinking ? u.rest : p.targetR, surface: u.surface, r: p.r, q: u.q, ang: p.ang, dir: p.dir
    };
    if (!full) return;
    if (started) {
      this._say('sink');
      if (SK.Audio.sink) SK.Audio.sink();
      this.puff = 0.3;
    }
    this.puff -= dt;
    if (this.puff <= 0) {
      this.puff = lerp(0.36, 0.16, u.q);
      if (SK.Audio.scorch) SK.Audio.scorch(u.q);
    }
  };

  View.prototype.released = function () {
    this.sinkT = -1;
    this.hintT = Math.max(this.hintT, HINT_T);
  };

  /* Once per device, and again after a run was lost to it. */
  View.prototype._say = function (key) {
    if (this.hinted || SK.Store.get('skyhook.hint.' + key, '0') === '1') return;
    SK.Store.set('skyhook.hint.' + key, '1');
    this.hinted = HINTS[key]; this.hintAt = this.game.player.node;
    this.hintT = 0; this.hintOut = 0;
  };

  /* ---------------- the star ---------------------------------------- */

  /* How much of a stage is on screen: the new one fades in, the old one out. */
  View.prototype._share = function (stage) {
    var w = Math.min(1, this.age / FADE);
    return stage === this.stage ? w : stage === this.was ? 1 - w : 0;
  };

  /* y is where the limb stands. Scaling keeps the centre of the star fixed. */
  function blit(ctx, img, y, alpha, scale) {
    if (alpha <= 0) return;
    var k = scale || 1;
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, W / 2 * (1 - k), y + R - (PAD + R) * k, W * k, SPR_H * k);
  }
  function arc(ctx, y, r, width, alpha, color) {
    ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width;
    ctx.beginPath(); ctx.arc(W / 2, y + R, r, UP - 0.65, UP + 0.65); ctx.stroke();
  }

  /* Screen space, right after the sky. */
  View.prototype.behind = function (ctx) {
    var g = this.game;
    if (!g.urg.star || this.a <= 0) return;
    var calm = this.still(), A = this.a, i, k;
    var y = this.top - (calm ? 0 : this.breath * Math.sin(this.clock * TAU / 5));
    ctx.save();

    var ej = this._share(EJECTA);
    if (g.cause === 'nova' && (g.state === 'dying' || g.state === 'over')) {
      /* The end: the threads reach the ship. */
      k = clamp(g.dyingT / BLAST_T, 0, 1);
      if (calm) {
        this._ejecta(ctx, y, A * (1 - k), true);
        this._ejecta(ctx, BLAST_TOP, A * k, true);
      } else this._ejecta(ctx, lerp(y, BLAST_TOP, 1 - (1 - k) * (1 - k)), A, false);
    } else if (ej > 0) this._ejecta(ctx, y, A * ej, calm);

    if (this._share(SWELL) > 0) this._shells(ctx, y, A * this._share(SWELL), calm);
    if (this._share(COLLAPSE) > 0) this._neutrinos(ctx, y, A * this._share(COLLAPSE), calm);
    if (this._share(BREAKOUT) > 0) this._crown(ctx, y, A * this._share(BREAKOUT), calm);

    /* The old star fades with its glow. Inside the limb it is drawn once more,
       as strong as it takes for the two surfaces to add up to A: no dip there
       and no step at the end. The last stage has no surface. */
    if (this.age < FADE && this.was !== EJECTA) {
      k = this.age / FADE;
      var old = A * (1 - k);
      this._dome(ctx, this.was, y, old, calm);
      if (this.stage !== EJECTA && old < 1) {
        ctx.save();
        ctx.beginPath(); ctx.arc(W / 2, y + R, R + 1, 0, TAU); ctx.clip();
        this._dome(ctx, this.was, y, 1 - (1 - old / (1 - A * k)) / (1 - old), calm);
        ctx.restore();
      }
    }
    if (this.stage !== EJECTA) this._dome(ctx, this.stage, y, A * this._share(this.stage), calm);

    if (!calm && this.burst < 0.55) arc(ctx, y, R, lerp(5, 2, Math.min(1, this.burst / 0.35)), A * (1 - this.burst / 0.55), '#ffb08a');
    if (!calm && this.flare < 0.9) {
      k = this.flare / 0.9;
      var out = 1 - (1 - k) * (1 - k) * (1 - k);
      arc(ctx, y, R + out * 130, lerp(7, 1, out), A * 0.7 * (1 - k), '#efeaff');
    }

    /* A dark spot under what the player has to see. */
    if (g.state === 'playing' || g.state === 'paused') this._halo(ctx, g.player.x, g.player.y - g.camY, A, 0.62);
    for (i = 0; i < g.meteors.length; i++) this._halo(ctx, g.meteors[i].x, g.meteors[i].y - g.camY, A, 0.6);
    for (i = 0; i < g.nodes.length; i++) if (!g.nodes[i].spent) this._halo(ctx, g.nodes[i].x, g.nodes[i].y - g.camY, A, 0.6);
    ctx.restore();
  };

  View.prototype._halo = function (ctx, x, y, A, size) {
    var a = clamp((y - (this.top - 60)) / 30, 0, 1);
    if (a > 0 && y < H + 60) SK.drawGlow(ctx, S.halo, x, y, size, a * A);
  };

  View.prototype._dome = function (ctx, stage, y, a, calm) {
    blit(ctx, S.dome[stage], y, a);
    if (stage !== SWELL) return;
    var m = calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.clock * TAU / 7);
    blit(ctx, S.cells[0], y, a * m);
    blit(ctx, S.cells[1], y, a * (1 - m));
  };

  View.prototype._shells = function (ctx, y, a, calm) {
    if (calm) { arc(ctx, y, R + 22, 4, a * 0.18, '#ff9a62'); return; }
    for (var i = 0; i < 2; i++) {
      var k = (this.clock / 6 + i / 2) % 1;
      arc(ctx, y, R + k * 64, lerp(2, 9, k), a * 0.30 * (1 - k) * Math.min(1, k * 6), '#ff9a62');
    }
  };

  View.prototype._neutrinos = function (ctx, y, a, calm) {
    ctx.strokeStyle = '#dfe3ff'; ctx.lineWidth = 2;
    /* The core falls in: all of them at once. After that, one here, one there. */
    var burst = !calm && this.burst < 1.5 ? this.burst / 1.5 : -1;
    var loose = calm ? 1 : clamp((this.burst - 1.1) / 0.4, 0, 1);
    for (var i = 0; i < 13; i++) {
      var dir = UP + (i / 12 - 0.5) * 0.98 + ((i * 37 % 7) / 7 - 0.5) * 0.03;
      var k = calm ? 0.35 + (i * 3 % 4) * 0.1 : (this.clock / (1.5 + (i * 29 % 5) * 0.125) + (i * 61 % 13) / 13) % 1;
      this._line(ctx, y, dir, k, a * loose * (calm ? 0.5 : 0.9 * Math.min(1, k * 5) * (1 - k)));
      if (burst >= 0) this._line(ctx, y, dir, burst, a * 0.9 * Math.min(1, burst * 10) * (1 - burst));
    }
  };
  View.prototype._line = function (ctx, y, dir, k, a) {
    if (a <= 0.01) return;
    var r0 = R + 4 + k * 92, r1 = r0 + 46, cs = Math.cos(dir), sn = Math.sin(dir);
    ctx.globalAlpha = a;
    ctx.beginPath();
    ctx.moveTo(W / 2 + cs * r0, y + R + sn * r0);
    ctx.lineTo(W / 2 + cs * r1, y + R + sn * r1);
    ctx.stroke();
  };

  View.prototype._crown = function (ctx, y, a, calm) {
    var m = calm ? 0.5 : 0.5 + 0.5 * Math.sin(this.clock * TAU / 2.6);
    ctx.save();
    /* Outside the limb only: the roots would show through a dimmed surface. */
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.arc(W / 2, y + R, R, 0, TAU);
    ctx.clip('evenodd');
    ctx.globalCompositeOperation = 'lighter';
    blit(ctx, S.crown[0], y, a * (0.25 + 0.75 * m), 0.96 + 0.04 * m);
    blit(ctx, S.crown[1], y, a * (1 - 0.75 * m), 1 - 0.04 * m);
    ctx.restore();
  };

  View.prototype._ejecta = function (ctx, y, a, calm) {
    if (a <= 0) return;
    ctx.globalAlpha = a;
    ctx.drawImage(S.haze, 0, y - 10, W, H + 10 - y);
    for (var i = 0; i < 3; i++) {
      for (var j = 0; j < (calm ? 1 : 2); j++) {
        var k = calm ? 0.35 + i * 0.14 : (this.flow + i / 3 + j / 2) % 1;
        var f = calm ? 0.85 : Math.min(1, k * 5) * Math.min(1, (1 - k) / 0.3);
        var z = (R + lerp(-60, 46, k)) / R;
        ctx.save();
        ctx.translate(W / 2, y + R);
        ctx.rotate((i - 1) * 0.05 + (j ? 0.09 : -0.04));
        ctx.scale((i + j) % 2 ? -z : z, z);
        ctx.globalAlpha = a * f * 0.62;
        ctx.drawImage(S.threads[i], -W / 2, -R - PAD, W, SPR_H);
        ctx.restore();
      }
    }
  };

  /* A dark lane under the release guide, where the star is bright: over clear
     sky it would be a black bar. World space. */
  View.prototype.underGuide = function (ctx, x0, y0, x1, y1) {
    var a = this.game.urg.star ? this.a * (this._share(BREAKOUT) + this._share(EJECTA)) : 0;
    if (a <= 0) return;
    var from = this.game.camY + this.top - 90, dy = y1 - y0 || 0.01;
    ctx.save();
    ctx.strokeStyle = '#04050e'; ctx.lineWidth = 9;
    /* Five steps of 6 px to full strength, then the rest of the line. */
    for (var i = 0; i < 6; i++) {
      var t0 = (from + i * 6 - y0) / dy, t1 = i < 5 ? t0 + 6 / dy : dy > 0 ? 1 : 0;
      var lo = clamp(Math.min(t0, t1), 0, 1), hi = clamp(Math.max(t0, t1), 0, 1);
      if (hi <= lo) continue;
      ctx.globalAlpha = Math.min(1, a) * 0.76 * (i + 1) / 6;
      ctx.beginPath();
      ctx.moveTo(lerp(x0, x1, lo), lerp(y0, y1, lo)); ctx.lineTo(lerp(x0, x1, hi), lerp(y0, y1, hi));
      ctx.stroke();
    }
    ctx.restore();
  };

  /* ---------------- the sinking orbit ------------------------------- */

  function heat(q, a) {
    return 'rgba(255,' + Math.round(lerp(150, 240, q)) + ',' + Math.round(lerp(90, 215, q)) + ',' + a.toFixed(3) + ')';
  }

  /* World space, above the bodies and below the ship. */
  View.prototype.orbit = function (ctx) {
    var o = this.ring, i;
    if (!o || this.ringA <= 0) return;
    var q = o.q;
    ctx.save();
    ctx.globalAlpha = this.ringA;

    /* The height it had. */
    ctx.strokeStyle = 'rgba(255,190,150,' + (0.45 * o.warm).toFixed(3) + ')'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(o.x, o.y, o.rest, 0, TAU); ctx.stroke();
    if (!o.sinking) { ctx.restore(); return; }

    /* The height it lost. */
    ctx.fillStyle = 'rgba(255,122,61,' + (0.10 + 0.08 * q).toFixed(3) + ')';
    ctx.beginPath(); ctx.arc(o.x, o.y, o.rest, 0, TAU); ctx.arc(o.x, o.y, o.r, 0, TAU, true); ctx.fill();

    /* The way it is going: inwards. */
    var N = 12, span = Math.PI * 0.5, drop = Math.min(o.r - o.surface, 6 + 30 * q);
    ctx.lineWidth = this.still() ? 2.6 : lerp(4, 2.6, clamp(this.sinkT / 0.12, 0, 1));
    for (i = 0; i < N; i++) {
      var u = i / N, v = (i + 1) / N, a0 = o.ang + o.dir * span * u, a1 = o.ang + o.dir * span * v;
      var r0 = o.r - drop * u * u, r1 = o.r - drop * v * v;
      ctx.strokeStyle = heat(q, 0.95 * (1 - u));
      ctx.beginPath();
      ctx.moveTo(o.x + Math.cos(a0) * r0, o.y + Math.sin(a0) * r0);
      ctx.lineTo(o.x + Math.cos(a1) * r1, o.y + Math.sin(a1) * r1);
      ctx.stroke();
    }
    if (o.full) this._alarm(ctx, o, q);
    ctx.restore();
  };

  View.prototype._alarm = function (ctx, o, q) {
    var calm = this.still(), i;

    /* Where it will hit. */
    var half = lerp(0.45, 0.9, q);
    ctx.strokeStyle = heat(q, lerp(0.35, 1, q)); ctx.lineWidth = lerp(2, 5, q);
    ctx.beginPath(); ctx.arc(o.x, o.y, o.body + 2, o.ang - half, o.ang + half); ctx.stroke();

    /* The first pixels of the fall are too small to see, so a ring runs ahead
       of it, twice. Standing still: four marks that point inwards. */
    if (calm) {
      ctx.strokeStyle = heat(q, 0.7); ctx.lineWidth = 3;
      for (i = 0; i < 4; i++) {
        var c = Math.cos(TAU / 8 + i * TAU / 4), s = Math.sin(TAU / 8 + i * TAU / 4);
        ctx.beginPath();
        ctx.moveTo(o.x + c * (o.rest - 4), o.y + s * (o.rest - 4));
        ctx.lineTo(o.x + c * (o.rest - 16), o.y + s * (o.rest - 16));
        ctx.stroke();
      }
    } else {
      var t = this.sinkT >= CUE_2 ? this.sinkT - CUE_2 : this.sinkT;
      if (t >= 0 && t < CUE) {
        ctx.strokeStyle = 'rgba(255,190,150,' + lerp(0.7, 0.2, t / CUE).toFixed(3) + ')'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(o.x, o.y, lerp(o.rest, o.surface, t / CUE), 0, TAU); ctx.stroke();
      }
    }

    /* The hull: hot in front, sparks behind. */
    var p = this.game.player, dir = SK.Rocket.heading(p), hx = Math.cos(dir), hy = Math.sin(dir);
    var bow = lerp(0.6, 1.15, q), hot = Math.min(1, 0.12 + 1.3 * q);
    ctx.globalCompositeOperation = 'lighter';
    for (i = 0; i < 3; i++) {
      ctx.strokeStyle = ['rgba(255,245,225,', 'rgba(255,170,110,', 'rgba(255,110,60,'][i] + (hot * [0.95, 0.6, 0.35][i]).toFixed(3) + ')';
      ctx.lineWidth = [2, 4, 7][i] * (0.6 + 0.6 * q);
      ctx.beginPath(); ctx.arc(p.x + hx * 2, p.y + hy * 2, 17 + i * 2.5, dir - bow, dir + bow); ctx.stroke();
    }
    ctx.lineWidth = 1.8;
    var n = Math.round(4 + 8 * q);
    for (i = 0; i < n; i++) {
      var k = calm ? i / n : (this.clock * 0.9 + i * 0.618) % 1, side = ((i * 0.618) % 1 - 0.5) * 20;
      var back = 8 + k * lerp(26, 60, q), len = lerp(10, 30, q) * (1 - k * 0.5);
      var bx = p.x - hx * back - hy * side, by = p.y - hy * back + hx * side;
      ctx.strokeStyle = 'rgba(255,' + Math.round(lerp(200, 110, k)) + ',' + Math.round(lerp(150, 50, k)) + ',' + ((1 - k) * lerp(0.5, 0.95, q)).toFixed(3) + ')';
      ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx - hx * len, by - hy * len); ctx.stroke();
    }
  };

  /* ---------------- one line of help -------------------------------- */

  /* Stands still over the body, clear of its catch ring. `txt` is the text
     helper of game.js, `width` its ruler: a body can be close to the edge. */
  View.prototype.hint = function (ctx, txt, width) {
    var h = this.hinted, n = this.hintAt;
    if (!h || !n) return;
    var a = Math.min(1, this.hintT / 0.12) * clamp(1 - this.hintOut / RING_FADE, 0, 1);
    var half = width(ctx, h.s, 22, 800) / 2 + 12;
    var x = clamp(n.x, half, W - half), y = n.y - n.captureR - 16;
    /* A shard or the guide can be right behind the words. */
    ctx.fillStyle = 'rgba(4,5,14,' + (0.86 * a).toFixed(3) + ')';
    ctx.fillRect(x - half + 4, y - 21, 2 * half - 8, 28);
    txt(ctx, h.s, x, y, 22,
      'rgba(' + h.c + ',' + a.toFixed(3) + ')', 'center', 800, 'rgba(' + h.c + ',' + (0.6 * a).toFixed(3) + ')', 14);
  };

  SK.UrgencyView = View;

}(window));
