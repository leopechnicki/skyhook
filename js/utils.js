/* SKYHOOK - shared helpers.
   Plain script (no ES modules) on purpose: ES modules are blocked by CORS
   when the page is opened directly from disk (file://). This way the game
   runs by double-clicking index.html, with zero build step and zero server. */
(function (global) {
  'use strict';

  var SK = global.SK || (global.SK = {});

  SK.TAU = Math.PI * 2;

  SK.clamp = function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };
  SK.lerp = function (a, b, t) { return a + (b - a) * t; };

  /* ---- the simulation's own sin / cos / atan2 / pow --------------------
     Math.sin and friends may differ in the last bit from one browser engine
     to the next, and an orbit amplifies the last bit: the same seed and the
     same taps then end in two different runs. + - * / and sqrt may not
     differ, so these are built from nothing else, and a run replays to the
     same end on every engine (test/replay.mjs).
     Anything that can change a run uses these. Drawing keeps Math.*.

     The polynomials are fdlibm's:
     Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
     Developed at SunSoft, a Sun Microsystems, Inc. business. Permission to
     use, copy, modify, and distribute this software is freely granted,
     provided that this notice is preserved. */

  /* pi/2 in two parts, so that n * PIO2_HI is exact for every angle a run
     can reach. */
  var PIO2_HI = 1.57079632673412561417e+00;
  var PIO2_LO = 6.07710050650619224932e-11;
  var TWO_OVER_PI = 6.36619772367581382433e-01;

  function kernelSin(x, y) {
    var z = x * x, v = z * x;
    var r = 8.33333333332248946124e-03 + z * (-1.98412698298579493134e-04 +
      z * (2.75573137070700676789e-06 + z * (-2.50507602534068634195e-08 +
      z * 1.58969099521155010221e-10)));
    return x - ((z * (0.5 * y - v * r) - y) - v * -1.66666666666666324348e-01);
  }

  function kernelCos(x, y) {
    var z = x * x;
    var r = z * (4.16666666666666019037e-02 + z * (-1.38888888888741095749e-03 +
      z * (2.48015872894767294178e-05 + z * (-2.75573143513906633035e-07 +
      z * (2.08757232129817482790e-09 + z * -1.13596475577881948265e-11)))));
    var hz = 0.5 * z, w = 1 - hz;
    return w + (((1 - w) - hz) + (z * r - x * y));
  }

  /* quarter = 0 for sin, 1 for cos: cos(x) = sin(x + pi/2). */
  function trig(x, quarter) {
    var n = Math.floor(x * TWO_OVER_PI + 0.5);
    var r = x - n * PIO2_HI, w = n * PIO2_LO;
    var y0 = r - w, y1 = (r - y0) - w;
    var k = (((n + quarter) % 4) + 4) % 4;
    if (k === 0) return kernelSin(y0, y1);
    if (k === 1) return kernelCos(y0, y1);
    if (k === 2) return -kernelSin(y0, y1);
    return -kernelCos(y0, y1);
  }

  SK.sin = function (x) { return trig(x, 0); };
  SK.cos = function (x) { return trig(x, 1); };

  var AT = [
    3.33333333333329318027e-01, -1.99999999998764832476e-01,
    1.42857142725034663711e-01, -1.11111104054623557880e-01,
    9.09088713343650656196e-02, -7.69187620504482999495e-02,
    6.66107313738753120669e-02, -5.83357013379057348645e-02,
    4.97687799461593236017e-02, -3.65315727442169155270e-02,
    1.62858201153657823623e-02
  ];
  var AT_HI = [4.63647609000806093515e-01, 7.85398163397448278999e-01,
    9.82793723247329054082e-01, 1.57079632679489655800e+00];
  var AT_LO = [2.26987774529616870924e-17, 3.06161699786838301793e-17,
    1.39033110312309984516e-17, 6.12323399573676603587e-17];

  /* atan of x >= 0. */
  function atanPos(x) {
    var id = -1;
    if (x >= 0.4375) {
      if (x < 0.6875) { id = 0; x = (2 * x - 1) / (2 + x); }
      else if (x < 1.1875) { id = 1; x = (x - 1) / (x + 1); }
      else if (x < 2.4375) { id = 2; x = (x - 1.5) / (1 + 1.5 * x); }
      else { id = 3; x = -1 / x; }
    }
    var z = x * x, w = z * z;
    var s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
    var s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
    return id < 0 ? x - x * (s1 + s2) : AT_HI[id] - ((x * (s1 + s2) - AT_LO[id]) - x);
  }

  SK.atan2 = function (y, x) {
    var ay = Math.abs(y), ax = Math.abs(x), a;
    if (ay === 0) a = 0;
    else if (ax === 0) a = Math.PI / 2;
    else a = atanPos(ay / ax);
    if (x < 0) a = Math.PI - (a - 1.2246467991473531772e-16);
    return y < 0 ? -a : a;
  };

  var LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10;

  /* b^e for a finite b > 0, which is all the game asks for. */
  SK.pow = function (b, e) {
    if (!(b > 0 && b < Infinity)) return Math.pow(b, e);
    /* log b = k * ln2 + log(1 + f), with 1 + f in [sqrt(1/2), sqrt(2)] */
    var k = 0;
    while (b >= 1.4142135623730951) { b *= 0.5; k++; }
    while (b < 0.7071067811865476) { b *= 2; k--; }
    var f = b - 1, s = f / (2 + f), z = s * s, w = z * z;
    var t1 = w * (3.999999999940941908e-01 + w * (2.222219843214978396e-01 + w * 1.531383769920937332e-01));
    var t2 = z * (6.666666666666735130e-01 + w * (2.857142874366239149e-01 +
      w * (1.818357216161805012e-01 + w * 1.479819860511658591e-01)));
    var h = 0.5 * f * f;
    var x = e * (k * LN2_HI - ((h - (s * (h + (t1 + t2)) + k * LN2_LO)) - f));

    /* exp x = 2^n * exp r, with r in [-ln2 / 2, ln2 / 2] */
    var n = Math.floor(x * 1.44269504088896338700e+00 + 0.5);
    var hi = x - n * LN2_HI, lo = n * LN2_LO, r = hi - lo, t = r * r;
    var c = r - t * (1.66666666666666019037e-01 + t * (-2.77777777770155933842e-03 +
      t * (6.61375632143793436117e-05 + t * (-1.65339022054652515390e-06 + t * 4.13813679705723846039e-08))));
    var y = 1 - ((lo - (r * c) / (2 - c)) - hi);
    for (; n > 0; n--) y *= 2;
    for (; n < 0; n++) y *= 0.5;
    return y;
  };

  /* Frame-rate independent exponential smoothing.
     `half` = seconds for the value to close half the gap. */
  SK.damp = function (a, b, half, dt) {
    return b + (a - b) * SK.pow(2, -dt / half);
  };

  /* 12345 -> 12,345. Always a comma: the game's words are English too. */
  SK.num = function (n) { return String(n).replace(/\B(?=(\d{3})+$)/g, ','); };

  SK.hypot = function (x, y) { return Math.sqrt(x * x + y * y); };

  /* Deterministic PRNG (mulberry32) so runs can be reproduced with ?seed=N. */
  SK.rng = function (seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  /* localStorage is unavailable (throws) on file:// in Chromium and in
     private modes. Never let that break the game - fall back to memory. */
  SK.Store = (function () {
    var mem = {};
    var ok = false;
    try {
      var k = '__sk_probe__';
      global.localStorage.setItem(k, '1');
      global.localStorage.removeItem(k);
      ok = true;
    } catch (e) { ok = false; }

    return {
      persistent: ok,
      get: function (key, def) {
        try {
          var v = ok ? global.localStorage.getItem(key) : (key in mem ? mem[key] : null);
          return v === null || v === undefined ? def : v;
        } catch (e) { return def; }
      },
      set: function (key, val) {
        try {
          if (ok) global.localStorage.setItem(key, String(val));
          else mem[key] = String(val);
        } catch (e) { /* quota / disabled - ignore */ }
      },
      getNum: function (key, def) {
        var n = parseFloat(this.get(key, ''));
        return isFinite(n) ? n : def;
      }
    };
  }());

  /* Pre-rendered radial glow sprite. Much cheaper than ctx.shadowBlur,
     which tanks frame rate on mobile GPUs. */
  SK.makeGlow = function (radius, rgb, innerAlpha) {
    var size = radius * 2;
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(radius, radius, 0, radius, radius, radius);
    grad.addColorStop(0.0, 'rgba(' + rgb + ',' + (innerAlpha === undefined ? 0.95 : innerAlpha) + ')');
    grad.addColorStop(0.35, 'rgba(' + rgb + ',' + (innerAlpha === undefined ? 0.32 : innerAlpha * 0.34) + ')');
    grad.addColorStop(1.0, 'rgba(' + rgb + ',0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    return c;
  };

  SK.drawGlow = function (ctx, sprite, x, y, scale, alpha) {
    var r = sprite.width * 0.5 * scale;
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
    ctx.globalAlpha = 1;
  };

  /* Fixed-capacity particle system. No allocation during play. */
  function Particles(max) {
    this.max = max;
    this.n = 0;
    this.p = new Array(max);
    for (var i = 0; i < max; i++) {
      this.p[i] = { x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, size: 2, drag: 0.9, r: 255, g: 255, b: 255, glow: false };
    }
  }
  Particles.prototype.spawn = function (x, y, vx, vy, life, size, rgb, drag, glow) {
    var q;
    if (this.n < this.max) { q = this.p[this.n++]; }
    else { q = this.p[(Math.random() * this.max) | 0]; } // recycle oldest-ish under load
    q.x = x; q.y = y; q.vx = vx; q.vy = vy;
    q.life = life; q.max = life; q.size = size;
    q.r = rgb[0]; q.g = rgb[1]; q.b = rgb[2];
    q.drag = drag === undefined ? 1.6 : drag;
    q.glow = !!glow;
    return q;
  };
  Particles.prototype.update = function (dt) {
    for (var i = 0; i < this.n; i++) {
      var q = this.p[i];
      q.life -= dt;
      if (q.life <= 0) {
        var last = this.p[--this.n];
        this.p[this.n] = q;
        this.p[i] = last;
        i--;
        continue;
      }
      var d = Math.exp(-q.drag * dt);
      q.vx *= d; q.vy *= d;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
    }
  };
  Particles.prototype.draw = function (ctx) {
    var prevOp = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < this.n; i++) {
      var q = this.p[i];
      var t = q.life / q.max;
      var a = t * t;
      var s = q.size * (0.35 + t * 0.65);
      ctx.fillStyle = 'rgba(' + q.r + ',' + q.g + ',' + q.b + ',' + a.toFixed(3) + ')';
      ctx.fillRect(q.x - s * 0.5, q.y - s * 0.5, s, s);
    }
    ctx.globalCompositeOperation = prevOp;
  };
  Particles.prototype.clear = function () { this.n = 0; };

  SK.Particles = Particles;

}(window));
