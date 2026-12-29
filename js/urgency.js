/* SKYHOOK - urgency: what happens to a player who stays on one body.
   The rules only. js/urgency_view.js draws them and plays their sounds.

   PROTOTYPE, off. The mode of the game itself is SK.URGENCY in js/game.js. A
   test page may set game.urgency before start() instead, and such a run is not
   recorded; urgency-lab.html is the only page that does.

     'orbit'      staying makes the orbit sink into the body (cause 'sank')
     'star'       a dying star behind you gains ground while you stay
                  (cause 'nova')
     'both'       the two together
     'star-show'  the star without its end: it warns, it never kills

   The old rift rose by itself and a flight timer killed you between two
   bodies, so a good shot could still lose. Neither is back:
     - time only counts while the ship is ON a body, never in flight;
     - amber bodies keep their own timer and never sink, and the tutorial has
       no urgency at all;
     - each end is seen coming for seconds, and one release stops it.

   Everything here advances on the fixed step and reads only the ship, the
   hook count and its own state: no clock, no Math.random, no sine. */
(function (global) {
  'use strict';

  var SK = global.SK || (global.SK = {});

  var T = {
    EARLY_HOOKS: 3,      // up to this many hooks a player is still new

    /* ---- the sinking orbit ---- */
    GRACE_EARLY: 10,     // seconds on a body before it starts to sink, new player
    GRACE: 6,            // ...and after that
    FALL: 4.5,           // seconds from the first pixel to the surface
    SURFACE: 8,          // the ship's own radius: contact is radius + this
    /* A lower orbit is a faster one (Kepler), so a sinking ship spins up. It
       stops at 1.5 times the resting rate: past that nobody can aim. Rate goes
       with r^-1.5, so the radius the maths may use stops at 1.5^(-2/3). */
    SPIN_FLOOR: 0.7631,

    /* ---- the star ---- */
    DIST_MAX: 3800,      // px. The farthest it falls behind
    DIST_START: 1368,    // px at the start of a run (0.36 of the maximum)
    PULL: 76,            // px per second it gains on a ship that stays. The last
                         // twentieth of the way takes 2.5 s: time to see it
    RAMP: 4,             // ...reached after this many seconds on one body
    STAY_EARLY: 10,      // it never ends a stay shorter than this, new player
    STAY: 8              // ...and after that
  };

  function Urgency(game, mode) {
    this.game = game;
    this.mode = mode;
    this.sinks = mode === 'orbit' || mode === 'both';
    this.star = mode !== 'orbit';
    this.kills = mode === 'star' || mode === 'both';

    this.stay = 0;                   // seconds on the body the ship is on
    this.dist = T.DIST_START;        // px between the ship and the star
    this.top = game.player.y;        // highest point of the run, world y

    this.sinking = false;
    this.rest = 0;                   // resting radius when the fall began
    this.surface = 0;                // radius of contact
    this.rate = 0;                   // px/s at the resting radius
    this.q = 0;                      // how far down: 0 resting, 1 contact
    /* Which of the two will end this stay. Decided once, when the orbit starts
       to sink, and only for what the player sees and hears. */
    this.voice = this.star ? 'star' : 'ring';
  }

  Urgency.T = T;

  Urgency.prototype.early = function () { return this.game.hooks <= T.EARLY_HOOKS; };
  Urgency.prototype.grace = function () { return this.early() ? T.GRACE_EARLY : T.GRACE; };

  /* The ship took hold of a body, or let go of one. */
  Urgency.prototype.reset = function () {
    this.stay = 0;
    this.q = 0;
    this.sinking = false;
    this.voice = this.star ? 'star' : 'ring';
    this.game.player.floor = 0;
  };

  Urgency.prototype._startFall = function (p) {
    this.sinking = true;
    this.rest = p.targetR;
    this.surface = p.node.radius + T.SURFACE;
    /* Air gets thicker on the way down, so the drop speeds up: here with the
       inverse square of the radius. This is the rate that takes FALL seconds
       from rest to surface: the integral of r^2 dr = -rate * rest^2 dt. */
    var s = this.surface / this.rest;
    this.rate = this.rest * (1 - s * s * s) / (3 * T.FALL);
    p.floor = this.rest * T.SPIN_FLOOR;
    if (this.kills) {
      var nova = Math.max((this.early() ? T.STAY_EARLY : T.STAY) - this.stay, this.dist / T.PULL);
      this.voice = T.FALL <= nova ? 'ring' : 'star';
    }
  };

  /* One tick on a body. Returns what ended the run, or null. */
  Urgency.prototype.orbit = function (dt) {
    var g = this.game, p = g.player;
    if (g.tutorial) return null;
    this.stay += dt;

    if (this.star) {
      this.dist = Math.max(0, this.dist - T.PULL * Math.min(1, this.stay / T.RAMP) * dt);
      if (this.kills && this.dist === 0 && this.stay >= (this.early() ? T.STAY_EARLY : T.STAY)) return 'nova';
    }

    if (this.sinks && p.node.type !== 'decay') {
      if (!this.sinking && this.stay >= this.grace()) this._startFall(p);
      if (this.sinking) {
        var k = this.rest / p.targetR;
        p.targetR = Math.max(this.surface, p.targetR - this.rate * k * k * dt);
        this.q = (this.rest - p.targetR) / (this.rest - this.surface);
      }
    }
    return null;
  };

  /* After the ship moved: did it touch? */
  Urgency.prototype.touched = function () {
    return this.sinking && this.game.player.r <= this.surface;
  };

  /* Every new height puts the same distance back between ship and star. */
  Urgency.prototype.climb = function () {
    var g = this.game, y = g.player.y;
    if (y >= this.top) return;
    if (this.star && !g.tutorial) this.dist = Math.min(T.DIST_MAX, this.dist + (this.top - y));
    this.top = y;
  };

  SK.Urgency = Urgency;

}(window));
