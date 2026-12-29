/* A page server with a small stand-in for the account backend, for browser
 * tests that need a signed-out or signed-in player and nothing else. The full
 * mock, with its failure modes, lives in test/leaderboard_ui.mjs.
 *
 * Everything it serves is on 127.0.0.1. js/config.js is replaced on the way
 * out, so no test using this can reach a real backend.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.woff': 'font/woff'
};

const NAMES = ['nova_kite', 'orbitfox', 'tinycomet', 'pixelmoth', 'zed_01', 'lowgravity', 'starling',
  'hookline', 'moonbeam', 'saltydog', 'quasar_q', 'drift', 'bluebox', 'kappa', 'ember'];

/* opts.online       false serves a blank config: the offline build
 * opts.readOnly     the staging switch: scores are never sent
 * opts.google       offer Google on the sign-in form
 * opts.admin        the signed-in player is an admin
 * opts.top          the signed-in player already holds #1
 * opts.held         a saved run is held at first; opts.released: its check lets it go
 * opts.at           the folder the game sits in, '/' or '/some/where/'
 * opts.files        serve these (name -> bytes) and not the working copy */
export async function startStub(opts = {}) {
  const o = { online: true, readOnly: false, google: false, admin: false, top: false, held: false, released: false, at: '/', files: null, ...opts };
  const calls = [];
  const missing = [];
  const posted = [];
  let seeds = 0;
  const paints = [];
  const board = NAMES.map((username, i) => ({
    username, score: Math.round(42000 / (1 + i * 0.55)), hooks: 300 - i * 12, altitude: 9000 - i * 300
  }));
  if (o.top) board.push({ username: 'testpilot', score: 90000, hooks: 400, altitude: 12000 });
  const ranked = () => board.sort((a, b) => b.score - a.score)
    .map((r, i) => ({ rank: i + 1, created_at: '2026-12-01T10:00:00Z', ...r }));
  const user = {
    id: 'u1', email: 'player@example.invalid', user_metadata: { username: 'testpilot' },
    app_metadata: { provider: 'email', providers: ['email'] }, identities: [{ provider: 'email' }]
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://stub');
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith('/api/')) {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        const p = url.pathname.slice(4);
        calls.push(req.method + ' ' + p);
        if (p === '/auth/v1/token' || p === '/auth/v1/signup') {
          return send(200, {
            access_token: 'stub-access', refresh_token: 'stub-refresh', token_type: 'bearer',
            expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user
          });
        }
        if (p === '/auth/v1/user') return send(200, user);
        if (p === '/rest/v1/profiles') return send(200, [{ username: 'testpilot' }]);
        if (p === '/rest/v1/leaderboard') {
          return send(200, ranked().slice(0, Number(url.searchParams.get('limit') || 50)));
        }
        if (p === '/rest/v1/rpc/my_rank') return send(200, ranked().filter(r => r.username === 'testpilot'));
        if (p === '/rest/v1/rpc/is_admin') return send(200, o.admin);
        if (p.startsWith('/rest/v1/rpc/admin_')) {
          return send(200, ranked().map((r, i) => ({ ...r, user_id: 'p' + i, banned: false, is_admin: r.username === 'testpilot' })));
        }
        if (p === '/rest/v1/rpc/set_ship_paint') paints.push(JSON.parse(body));
        if (p === '/rest/v1/scores' && req.method === 'POST') {
          const run = [].concat(JSON.parse(body))[0];
          posted.push(run);
          const mine = board.find(r => r.username === 'testpilot');
          if (!mine) board.push({ username: 'testpilot', score: run.score, hooks: run.hooks, altitude: run.altitude });
          else if (run.score > mine.score) mine.score = run.score;
          return send(201, [{ id: posted.length, flagged: o.held }]);
        }
        if (p === '/rest/v1/scores') return send(200, [{ flagged: o.held && !o.released }]);
        if (p === '/functions/v1/check-run') return send(200, { answer: 'done' });
        if (p === '/rest/v1/rpc/run_seeds') {
          const mine = req.headers.authorization === 'Bearer stub-access', { p_count: n, p_from: k } = JSON.parse(body);
          return send(200, Array.from({ length: n }, (_, i) => (mine
            ? { ticket: 'u.' + ++seeds, seed: seeds } : { ticket: `g.${Math.floor(Date.now() / 86400000)}.${(k + i) % 256}`, seed: 5000 + i })));
        }
        return send(200, null);
      });
      return;
    }
    if (url.pathname === o.at + 'js/config.js') {
      res.writeHead(200, { 'Content-Type': MIME['.js'] });
      res.end('window.SKYHOOK_CONFIG = ' + JSON.stringify({
        supabaseUrl: o.online ? `http://127.0.0.1:${server.address().port}/api` : '',
        supabaseAnonKey: o.online ? 'stub-key' : '',
        boardLimit: 50, googleSignIn: o.google, readOnlyScores: o.readOnly
      }) + ';');
      return;
    }
    const name = url.pathname.startsWith(o.at) ? decodeURIComponent(url.pathname.slice(o.at.length)) || 'index.html' : null;
    const answer = (err, buf) => {
      if (err || !buf) { missing.push(url.pathname); res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream' });
      res.end(buf);
    };
    if (name === null || o.files) { answer(null, o.files && o.files.get(name)); return; }
    const file = path.join(ROOT, name);
    if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
    fs.readFile(file, answer);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}${o.at}?seed=4242`,
    calls, posted, missing, paints,
    /* Somebody beats everybody, and can be beaten again. */
    overtake: () => { board.push({ username: 'nova_ace', score: 999999, hooks: 900, altitude: 40000 }); },
    giveBack: () => { board.splice(board.findIndex(r => r.username === 'nova_ace'), 1); },
    close: () => { server.closeAllConnections(); server.close(); }
  };
}

export async function launch(headed) {
  const opts = { headless: !headed, args: ['--mute-audio'] };
  try { return await chromium.launch({ channel: 'chrome', ...opts }); }
  catch { return await chromium.launch(opts); }
}

/* Open the page past the first-tap lesson, with page errors collected.
   `storage` is written before the game's own scripts run. */
export async function openGame(context, url, storage = {}) {
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') page.errors.push(m.text()); });
  await page.addInitScript(s => {
    localStorage.setItem('skyhook.tutorialComplete', '1');
    for (const k of Object.keys(s)) localStorage.setItem(k, s[k]);
  }, storage);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction('!!(window.__SKYHOOK && window.SK && window.SK.UIShip)');
  return page;
}

/* A real tap (touch contexts) or click at a LOGICAL 480x880 game coordinate. */
export async function tapAt(page, lx, ly) {
  const at = await page.evaluate(([x, y]) => {
    const b = window.__SKYHOOK.canvas.getBoundingClientRect();
    return { x: b.left + x / window.SK.Game.W * b.width, y: b.top + y / window.SK.Game.H * b.height,
      touch: matchMedia('(pointer: coarse)').matches };
  }, [lx, ly]);
  if (at.touch) await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.click(at.x, at.y);
}

/* End the run in progress on a given score and wait for the buttons. */
export async function finishRun(page, score = 1840) {
  await page.evaluate(s => {
    const g = window.__SKYHOOK.game;
    if (g.state !== 'playing') g.start(4242);
    g.time = 41.25; g.score = s; g.hooks = 22; g.altitude = 913;
    g.die('fell');
  }, score);
  await page.waitForFunction('window.__SKYHOOK.game.state === "over" && window.__SKYHOOK.game.overT > 0.5');
}
