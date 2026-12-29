/* SKYHOOK - somebody to play the game in a test.
 *
 * playInPage() is handed to page.evaluate() by test/replay_live.mjs, so it
 * stands alone: it uses nothing but the page. playHere() runs the same player
 * in Node, on the headless game of supabase/functions/check-run/replay.mjs.
 */

/* One run of the page's own game, driven frame by frame, or with `live` by the
   page's own loop in real time (30 s, then blind taps). The player aims at the
   nearest body and misses the best moment by a random amount (sd, in ticks);
   everything random here comes from `seed`.

     { seed, ticket?, sd, tut?, slips?, fps, uneven?, live?, max? }

   `slips` is how often they let go at a wrong moment in the tutorial, `max` the
   number of seconds after which they tap without looking. */
export function playInPage(o) {
  const game = window.__SKYHOOK.game;
  let s = (o.seed * 31 + 7) >>> 0;
  const rand = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(6.283185 * rand());

  let ended = null;
  game.onUi = (event, payload) => { if (event === 'runEnded') ended = payload; };
  game.tutorialDone = !o.tut;
  game.state = 'title';
  if (o.ticket) {
    game.drawSeed = () => ({ seed: o.seed, ticket: o.ticket });
    game.start();
  } else game.start(o.seed);

  /* A steady player could go on for ever, and an orbit lasts until somebody
     taps: after five minutes they tap without looking, and the run ends. */
  const stop = o.live ? 30 * 60 : (o.max || 300) * o.fps;
  let node = null, plan = null, frames = 0, slips = o.slips || 0;
  function think() {
    const p = game.player;
    if (p.mode !== 'orbit') node = null;
    else if (frames >= stop) { if (rand() < 0.03) game.action(); }
    else if (slips && game.tutorial && !game.tutHold) { if (rand() < 0.03) { slips--; game.action(); } }
    else {
      if (node !== p.node) { node = p.node; plan = { early: Math.round(gauss() * o.sd), done: false }; }
      let target = null, far = Infinity;
      for (const n of game.nodes) {
        if (n.spent || n === p.node) continue;
        const d = (p.x - n.x) ** 2 + (p.y - n.y) ** 2;
        if (d < far) { far = d; target = n; }
      }
      if (game.tutHold) game.action();
      else if (target && !plan.done) {
        const w = game.angRate(p) / 120, tol = 70 * (target.captureR / 92);
        let best = null, bestOff = Infinity;
        for (let k = 0; k < 300; k++) {
          const a = p.ang + w * k, c = Math.cos(a), n = Math.sin(a);
          const tx = target.x - (p.node.x + c * p.r), ty = target.y - (p.node.y + n * p.r);
          const vx = -n * p.dir, vy = c * p.dir, off = Math.abs(tx * vy - ty * vx);
          if (tx * vx + ty * vy > 0 && off < tol) { if (off < bestOff) { bestOff = off; best = k; } else break; }
          else if (best !== null) break;
        }
        if (best !== null && best <= Math.max(1, plan.early)) { game.action(); plan.done = rand() < 0.9; }
      }
    }
    frames++;
  }

  if (o.live) {
    const update = game.update;
    game.update = function (dt) { if (!ended) think(); return update.call(this, dt); };
    return new Promise(ok => { const id = setInterval(() => { if (ended) { clearInterval(id); ok(ended); } }, 50); });
  }
  while (!ended && frames < 200000) {
    think();
    let dt = 1 / o.fps;
    if (o.uneven) {
      dt *= 0.4 + rand() * 1.4;
      const x = rand();
      if (x < 0.002) dt = 0.6;                              // a stall
      else if (x < 0.004) { game.pause(); game.update(dt); game.resume(); }
    }
    game.update(dt);
  }
  return ended;
}

/* The same in Node. SK is what loadGame() returned. */
export function playHere(SK, o) {
  const before = globalThis.window;
  globalThis.window = { __SKYHOOK: { game: new SK.Game() } };
  try { return playInPage(o); } finally { globalThis.window = before; }
}
