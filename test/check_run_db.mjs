/* SKYHOOK - the run check, end to end: supabase/schema.sql (section 3d) on a
 * REAL Postgres, and the function scripts/build-check-run.mjs builds, started
 * from its built text and talking to that database the way it talks to
 * PostgREST: as service_role, through the two functions it may call.
 *
 * Runs are played here, on the headless game, with seeds the database handed
 * out. Same setup as test/moderation_db.mjs (PGlite, every call made as a
 * role), plus Supabase's default privileges, which give the client roles
 * everything on every new table and function: a revoke forgotten in the schema
 * shows here.
 *
 * Run:  node test/check_run_db.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from '../scripts/build-check-run.mjs';
import { browserOf } from '../supabase/functions/check-run/handler.mjs';
import { loadGame, play as replayed, MAX_TICKS } from '../supabase/functions/check-run/replay.mjs';
import { playHere } from './player.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const text = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SCHEMA = text('supabase/schema.sql');

let fails = 0;
let total = 0;
function check(name, ok, detail = '') {
  total++;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

const SHIM = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables    to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
  );
  create table auth.identities (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid
  $$;
  grant execute on function auth.uid() to anon, authenticated, service_role;
`;

/* ------------------------------------------------------------- the players */

const script = f => new Function('window', 'document', 'navigator', 'Math', text(f));
const SK = loadGame({ utils: script('js/utils.js'), urgency: script('js/urgency.js'), game: script('js/game.js') });

/* A run on that seed as the client would send it: at least `min` and at most
   `most` hooks, and not the run `unlike`. Players are tried on the same seed
   until one gets there. */
function play({ seed, ticket = null }, { min = 1, most = Infinity, tut = false, unlike = null } = {}) {
  for (let i = 0; i < 60; i++) {
    const run = playHere(SK, { seed: Number(seed), ticket: ticket || 'x', sd: 4 - (i % 4), tut, fps: 60 + i, max: most < 10 ? 1 + i % 5 : 20 });
    if (!run || run.hooks < min || run.hooks > most) continue;
    if (unlike && run.replay.r.join() === unlike.replay.r.join()) continue;
    run.replay.t = ticket;
    run.telemetry.syn = 0;                  // this player's fingers are real
    return { score: run.score, hooks: run.hooks, altitude: run.altitude, duration_ms: run.durationMs,
      telemetry: run.telemetry, replay: run.replay };
  }
  throw new Error('no such run on seed ' + seed);
}
const copy = x => JSON.parse(JSON.stringify(x));

/* That run with another last release and the result that belongs to it, or null
   when no shift by up to three ticks gives a run that ends. */
function otherEnd(run) {
  for (const d of [1, -1, 2, -2, 3, -3]) {
    const other = copy(run), r = other.replay.r;
    r[r.length - 1] += d;
    const g = new SK.Game();
    g.tutorialDone = !other.replay.tut;
    g.start(other.replay.s);
    let t = 0;
    for (let next = 0, at = r[0]; t < 20000 && g.state === 'playing'; t++) {
      if (t === at) { g.action(); at = ++next < r.length ? t + r[next] : -1; }
      g._tick();
    }
    other.replay.n = t;
    const end = replayed(SK, other.replay);
    if (end) return Object.assign(other, { score: end.score, hooks: end.hooks, altitude: end.altitude, duration_ms: end.duration_ms });
  }
  return null;
}

/* The file may reach a live project one statement at a time, and players go on
   saving runs meanwhile: section 3b has to work before section 3d is there. */
{
  const db = new PGlite();
  await db.exec(SHIM);
  await db.exec(SCHEMA.slice(0, SCHEMA.indexOf('-- 3d. The run check')));
  const id = '00000000-0000-4000-8000-0000000000aa';
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'early@example.invalid', '{"username":"early"}')`, [id]);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: id, role: 'authenticated' })]);
  let why = '';
  try { await db.query('insert into public.scores (user_id, score, hooks, altitude, duration_ms) values ($1, 100, 3, 40, 9000)', [id]); }
  catch (e) { why = e.code + ' ' + e.message; }
  check('a run is saved while the file is only applied up to section 3c', why === '', why);
  await db.close();
}

/* ------------------------------------------------------ one database + function */

async function project({ sims } = {}) {
  const db = new PGlite();
  await db.exec(SHIM);
  await db.exec(SCHEMA);
  let users = 0;

  const p = {
    db,
    async as(uid) {
      await db.exec('reset role');
      await db.query(`select set_config('request.jwt.claims', $1, false)`,
        [uid ? JSON.stringify({ sub: uid, role: 'authenticated' }) : JSON.stringify({ role: 'anon' })]);
      await db.exec(uid ? 'set role authenticated' : 'set role anon');
    },
    async sql(q, params = []) {             // as the owner of the project
      await db.exec('reset role');
      await db.query(`select set_config('request.jwt.claims', '', false)`);
      return (await db.query(q, params)).rows;
    },
    async attempt(q, params = []) {
      try { return { ok: true, rows: (await db.query(q, params)).rows, code: '', message: '' }; }
      catch (e) { return { ok: false, rows: [], code: e.code || '', message: String(e.message).split('\n')[0] }; }
    },
    async user(name = 'p' + users) {
      const id = `00000000-0000-4000-8000-${String(++users).padStart(12, '0')}`;
      await p.sql(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`,
        [id, name + '@example.invalid', JSON.stringify({ username: ('u_' + name).slice(0, 16) })]);
      return id;
    },
    async seeds(uid, count = 10, from = 0) {
      await p.as(uid);
      return (await db.query('select * from public.run_seeds($1, $2)', [count, from])).rows;
    },
    /* Seeds of an account are handed out before the run: move the hand-out
       back, so that a run played here in a millisecond is not too early. */
    async seed(uid, count = 1) {
      const got = await p.seeds(uid, count);
      await p.sql(`update public.run_seed_batches set issued_at = issued_at - interval '1 hour' where user_id = $1`, [uid]);
      return count === 1 ? got[0] : got;
    },
    /* The insert of js/online.js: the columns of payloadFor(), and the two it
       asks back. */
    async save(uid, run) {
      await p.as(uid);
      const cols = Object.keys(run);
      const r = await p.attempt(
        `insert into public.scores (${cols.join(', ')}) values (${cols.map((c, i) => '$' + (i + 1)).join(', ')}) returning id, flagged`,
        cols.map(c => (run[c] !== null && typeof run[c] === 'object' ? JSON.stringify(run[c]) : run[c])));
      return r.ok ? { id: Number(r.rows[0].id), flagged: r.rows[0].flagged } : { error: r.code + ' ' + r.message };
    },
    async state(id) { return (await p.sql('select * from public.run_checks where score_id = $1', [id]))[0] || {}; },
    async row(id) { return (await p.sql('select flagged, flag_reasons from public.scores where id = $1', [id]))[0]; },
    async onBoard(uid) {
      await p.as(null);
      const name = (await p.sql('select username from public.profiles where id = $1', [uid]))[0].username;
      await p.as(null);
      return (await db.query('select score from public.leaderboard where username = $1', [name])).rows.map(r => r.score)[0] ?? null;
    },
    async must(on) { await p.sql('update public.run_policy set require_match = $1', [on]); },
    everything: () => p.sql(`select to_jsonb(s)::text t from public.scores s order by id`).then(r => r.map(x => x.t).join('\n')),
    log: [],
    async call(id, { agent = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/157.0 Safari/537.36', method = 'POST', body } = {}) {
      const res = await p.handler(new Request('https://x.supabase.co/functions/v1/check-run', {
        method, headers: { 'user-agent': agent }, body: method === 'POST' ? (body ?? JSON.stringify({ id })) : undefined }));
      await Promise.all(p.later.splice(0));
      p.status = res.status;
      p.cors = res.headers.get('access-control-allow-origin');
      return method === 'POST' ? (await res.json()).answer : null;
    },
    later: []
  };

  /* PostgREST, for the function: POST /rest/v1/rpc/<name> as service_role. */
  p.rpc = async (url, init) => {
    const name = url.split('/rest/v1/rpc/')[1];
    p.log.push({ name, headers: init.headers });
    if (p.down) return new Response('{"message":"down"}', { status: 503 });
    const args = JSON.parse(init.body);
    const keys = Object.keys(args);
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
    await db.exec('set role service_role');
    const cast = { p_sims: '::integer[]', p_got: '::jsonb' };
    try {
      const r = await db.query(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}${cast[k] || ''}`).join(', ')}) v`,
        keys.map(k => (k === 'p_got' && args[k] ? JSON.stringify(args[k]) : args[k])));
      return new Response(JSON.stringify(r.rows[0].v), { status: 200 });
    } catch (e) { return new Response(JSON.stringify({ message: e.message }), { status: 400 }); }
  };
  p.deploy = (built, env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}' }) => {
    new Function('Deno', 'EdgeRuntime', 'fetch', 'console', built)(
      { serve: h => { p.handler = h; }, env: { get: k => env[k] } },
      { waitUntil: x => p.later.push(x) }, p.rpc, { log() {}, error: (...a) => { p.lastError = a.join(' '); } });
  };
  p.deploy(sims || BUILT.text);
  return p;
}

const BUILT = build();
check('the function builds into one file without imports', !/^\s*(import|export)\s/m.test(BUILT.text) &&
  BUILT.sims.includes(SK.SIM), `${(BUILT.text.length / 1024).toFixed(0)} KB, build ${BUILT.id}`);
check('it holds js/utils.js and js/game.js word for word',
  ['js/utils.js', 'js/game.js'].every(f => BUILT.text.includes(text(f).replace(/\r\n/g, '\n'))));

/* ==========================================================================
 * 1. Every state a run can end in, with the switch off and on.
 * ======================================================================== */

const day = Math.floor(Date.now() / 86400000);
/* Each returns { uid, run, prep? }: who saves what. `on` is what the row looks
   like afterwards when the switch is on: on the board or held. */
const STATES = {
  clear: async p => { const uid = await p.user(); return { uid, run: play(await p.seed(uid)) }; },
  'clear, first run with the tutorial': async p => { const uid = await p.user(); return { uid, run: play(await p.seed(uid), { tut: true }) }; },
  "clear, a guest's seed": async p => { const uid = await p.user(); return { uid, run: play((await p.seeds(null, 1, 7))[0]) }; },
  'no_ticket': async p => { const uid = await p.user(); return { uid, run: play({ seed: 424242 }) }; },
  'bad_ticket, never handed out': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid)); run.replay.t = 'u.2'; return { uid, run };
  },
  "bad_ticket, another account's": async p => {
    const uid = await p.user(); const run = play(await p.seed(await p.user())); return { uid, run };
  },
  'bad_ticket, another seed than the ticket names': async p => {
    const uid = await p.user(); const s = await p.seed(uid); return { uid, run: play({ seed: 424243, ticket: s.ticket }) };
  },
  'bad_ticket, a day to come': async p => {
    const uid = await p.user(); const t = `g.${day + 2}.3`;
    const seed = (await p.sql('select public.run_seed_of($1) s', [t]))[0].s; return { uid, run: play({ seed, ticket: t }) };
  },
  'bad_ticket, a day too long ago': async p => {
    const uid = await p.user(); const t = `g.${day - 32}.3`;
    const seed = (await p.sql('select public.run_seed_of($1) s', [t]))[0].s; return { uid, run: play({ seed, ticket: t }) };
  },
  "bad_ticket, beyond the day's list": async p => {
    const uid = await p.user(); const t = `g.${day}.256`;
    const seed = (await p.sql('select public.run_seed_of($1) s', [t]))[0].s; return { uid, run: play({ seed, ticket: t }) };
  },
  'bad_ticket, not a ticket': async p => { const uid = await p.user(); return { uid, run: play({ seed: 5, ticket: 'u.1; x' }) }; },
  'duplicate': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid));
    await p.call((await p.save(uid, run)).id); return { uid, run, stays: true };
  },
  'reused': async p => {
    const uid = await p.user(); const s = await p.seed(uid);
    const one = play(s); await p.call((await p.save(uid, one)).id);
    return { uid, run: play(s, { unlike: one }), stays: true };
  },
  'copied': async p => {
    const [a, b] = [await p.user(), await p.user()];
    const run = play((await p.seeds(null, 1, 11))[0], { min: 10 }); await p.call((await p.save(a, run)).id);
    return { uid: b, run: copy(run) };
  },
  'too_early': async p => {
    const uid = await p.user(); const [s] = await p.seeds(uid, 1); return { uid, run: play(s, { min: 8 }) };
  },
  'mismatch, the score': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); run.score += 1; return { uid, run }; },
  'mismatch, the time': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); run.duration_ms += 9; return { uid, run }; },
  'mismatch, one release a tick later': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid), { min: 6 }); run.replay.r[2] += 1; return { uid, run };
  },
  'mismatch, another seed': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid), { min: 6 }); run.replay.s = (run.replay.s + 1) % 4294967296; return { uid, run };
  },
  'malformed, a gap that is no number': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid)); run.replay.r[0] = 'x'; return { uid, run };
  },
  'malformed, a list': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); run.replay = [1, 2]; return { uid, run }; },
  'malformed, a text': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); run.replay = '"hello"'; return { uid, run, raw: true }; },
  /* As text: JSON.stringify would write them as whole numbers again. */
  'malformed, ticks written as 90.0': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid)); run.replay = JSON.stringify(run.replay).replace(/"n":(\d+)/, '"n":$1.0'); return { uid, run };
  },
  'malformed, a seed written as 90.0': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid)); run.replay = JSON.stringify(run.replay).replace(/"s":(\d+)/, '"s":$1.0'); return { uid, run };
  },
  'malformed, a gap with a tiny fraction': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid)); run.replay = JSON.stringify(run.replay).replace(/"r":\[(\d+)/, '"r":[$1.00000000000000000000001'); return { uid, run };
  },
  'malformed, no ticks': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); delete run.replay.n; return { uid, run }; },
  'too_long, over an hour': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); run.replay.n = 432001; return { uid, run }; },
  'too_long, over 24 KB': async p => {
    const uid = await p.user(); const run = play(await p.seed(uid)); run.replay.r = Array(7000).fill(12345); return { uid, run };
  },
  'unknown_sim': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); run.replay.sim = 999; return { uid, run }; },
  'absent': async p => { const uid = await p.user(); const run = play(await p.seed(uid)); delete run.replay; return { uid, run }; }
};
const ANSWER = { duplicate: 'duplicate' };

for (const on of [false, true]) {
  const p = await project();
  await p.must(on);
  for (const [name, make] of Object.entries(STATES)) {
    const want = name.split(',')[0];
    const { uid, run, stays } = await make(p);
    const best = await p.onBoard(uid);
    const saved = await p.save(uid, run);
    const before = await p.everything();
    const answer = await p.call(saved.id);
    const c = await p.state(saved.id);
    const row = await p.row(saved.id);
    const word = `${saved.error || ''} state ${c.state}, answer ${answer}, flagged ${row && row.flagged} ${row && row.flag_reasons}`;
    const settled = c.state === want && answer === (ANSWER[want] || 'done');
    if (!on) {
      check(`off: ${name}`, settled && saved.flagged === false && await p.everything() === before &&
        await p.onBoard(uid) === Math.max(run.score, best ?? 0), word);
    } else if (want === 'clear') {
      check(`on: ${name}: held until checked, then on the board`, settled && saved.flagged === true && row.flagged === false &&
        !row.flag_reasons.length && await p.onBoard(uid) === run.score, word);
    } else {
      check(`on: ${name}: held for review${stays ? ', the first one stays' : ''}`, settled && saved.flagged === true && row.flagged === true &&
        row.flag_reasons.includes('unchecked') && await p.onBoard(uid) === (stays ? best : null) && (!stays || best > 0), word);
    }
    /* Asked again, nothing moves. */
    const after = await p.everything();
    const again = await p.call(saved.id);
    if (again !== answer || (await p.state(saved.id)).state !== c.state || await p.everything() !== after)
      check(`${on ? 'on' : 'off'}: ${name}: asking again changes nothing`, false, again);
  }
  await p.db.close();
}

/* ==========================================================================
 * 2. With the switch off the board is what it would be without any of this.
 * ======================================================================== */
{
  const [a, b] = [await project(), await project()];
  await b.sql('drop trigger scores_check_open_trg on public.scores');
  const secret = (await a.sql(`select encode(secret, 'hex') h from public.run_secret`))[0].h;
  await b.sql(`update public.run_secret set secret = decode($1, 'hex')`, [secret]);
  for (let i = 0; i < 4; i++) {
    const uid = await a.user(), same = await b.user();
    const [s] = await a.seeds(uid, 1);
    await b.seeds(same, 1);
    const run = play(s);
    if (i === 2) run.score += 5;
    if (i === 3) run.telemetry.syn = 3;     // held by the review rules, as ever
    const saved = await a.save(uid, run);
    await b.save(same, run);
    await a.call(saved.id);
  }
  const rows = p => p.sql(`select to_jsonb(s) - 'created_at' v from public.scores s order by id`).then(r => JSON.stringify(r));
  const board = async p => { await p.as(null); return JSON.stringify((await p.db.query('select rank, username, score, hooks, altitude from public.leaderboard order by rank')).rows); };
  check('off: rows and board are the same as in a project that checks nothing',
    await rows(a) === await rows(b) && await board(a) === await board(b), await board(a));
  await a.db.close(); await b.db.close();
}

/* ==========================================================================
 * 3. Seeds.
 * ======================================================================== */
{
  const p = await project();
  const uid = await p.user();
  const one = await p.seeds(uid, 3), two = await p.seeds(uid, 3);
  check('an account gets new seeds each time, numbered on',
    [...one, ...two].map(s => s.ticket).join() === 'u.1,u.2,u.3,u.4,u.5,u.6' && new Set([...one, ...two].map(s => s.seed)).size === 6);
  check('seeds are 32-bit numbers', [...one, ...two].every(s => Number.isInteger(Number(s.seed)) && s.seed >= 0 && s.seed <= 4294967295));
  const other = await p.user();
  check('ticket 1 of another account is another seed', (await p.seeds(other, 1))[0].seed !== one[0].seed);
  check('at most 20 at a time', (await p.seeds(uid, 500)).length === 20 && (await p.seeds(uid, -4)).length === 1);
  let got = 27;
  for (let i = 0; i < 40; i++) got += (await p.seeds(uid, 20)).length;
  check('at most 600 a day for an account', got === 600, String(got));
  await p.sql(`update public.run_seed_batches set issued_at = issued_at - interval '25 hours'`);
  check('...and more the next day, numbered on', (await p.seeds(uid, 1))[0].ticket === 'u.601');

  const g = await p.seeds(null, 20, 250), again = await p.seeds(null, 20, 250);
  check("the guests' list is the same for everybody and goes round at 256",
    JSON.stringify(g) === JSON.stringify(again) && g[0].ticket === `g.${day}.250` && g[6].ticket === `g.${day}.0`, g.map(x => x.ticket).join(' '));
  check('odd places in the list are no trouble', (await p.seeds(null, 2, 2147483647)).length === 2 && (await p.seeds(null, 2, -5))[0].ticket === `g.${day}.0`);
  check('nothing is stored about a guest', (await p.sql('select count(*)::int n from public.run_seed_batches where user_id not in ($1, $2)', [uid, other]))[0].n === 0);

  /* One ticket, one run: also for the same person as a guest. */
  await p.must(true);
  const s = (await p.seeds(null, 1, 40))[0];
  const a = play(s), b = play(s, { min: 12, unlike: a });
  const me = await p.user();
  await p.call((await p.save(me, a)).id);
  const second = await p.save(me, b);
  await p.call(second.id);
  check("a guest's seed counts once per player", (await p.state(second.id)).state === 'reused');
  const friend = await p.user();
  const third = await p.save(friend, b);
  await p.call(third.id);
  check('...and another player may have played the same one', (await p.state(third.id)).state === 'clear');
  /* The same run with its last release a little earlier or later, played to
     its own end. On some seeds the ship then lands on one more body and the run
     never ends by itself, so there are several to choose from. */
  let source = b, last = null;
  for (let from = 41; !(last = otherEnd(source)); from++) {
    if (from > 50) throw new Error('no run with another end on ten seeds');
    source = play((await p.seeds(null, 1, from))[0], { min: 12 });
  }
  const first = await p.save(friend, source);
  await p.call(first.id);
  check('...a run to compare with is saved', /^(clear|duplicate)$/.test((await p.state(first.id)).state), JSON.stringify(await p.state(first.id)));
  const fourth = await p.save(await p.user(), last);
  await p.call(fourth.id);
  check('the same run with another last release is still the same run', (await p.state(fourth.id)).state === 'copied', JSON.stringify(await p.state(fourth.id)));
  const x = await p.user(), y = await p.user();
  const short = play((await p.seeds(null, 1, 60))[0], { most: 5 });
  await p.call((await p.save(x, short)).id);
  const small = await p.save(y, short);
  await p.call(small.id);
  check('two players may have the same very short run', (await p.state(small.id)).state === 'clear', short.hooks + ' hooks');
  await p.db.close();
}

/* ==========================================================================
 * 4. The time a run took, against when its seed was handed out.
 * ======================================================================== */
{
  const p = await project();
  const uid = await p.user();
  const [s] = await p.seeds(uid, 1);
  const saved = await p.save(uid, play(s, { min: 8 }));
  /* The check comes days later: the answer is the one of the day it was saved. */
  await p.sql(`update public.scores set created_at = created_at - interval '3 days'`);
  await p.sql(`update public.run_seed_batches set issued_at = issued_at - interval '3 days'`);
  await p.call(saved.id);
  check('too early stays too early when the check comes days later', (await p.state(saved.id)).state === 'too_early');

  const guest = await p.user();
  const t = `g.${day - 40}.9`;
  const seed = (await p.sql('select public.run_seed_of($1) s', [t]))[0].s;
  const old = await p.save(guest, play({ seed, ticket: t }));
  await p.sql(`update public.scores set created_at = created_at - interval '35 days' where id = $1`, [old.id]);
  await p.call(old.id);
  check("a guest's seed that was in date when the run was saved stays good", (await p.state(old.id)).state === 'clear');
  await p.db.close();
}

/* ==========================================================================
 * 5. Rows that did not come through the game, and what an admin decided.
 * ======================================================================== */
{
  const p = await project();
  const old = await p.user('old');
  const before = await p.save(old, { score: 900, hooks: 9, altitude: 90, duration_ms: 20000,
    telemetry: { v: 1, hz: 120, n: 12, syn: 0, rel: 9, miss: 0, forced: 0, off: [3, -4, 5, 2, -7, 4, -3, 6] } });
  check('an older version of the game: saved, on the board, no replay', before.flagged === false && (await p.state(before.id)).state === 'absent');
  await p.must(true);
  check('a run from before the switch stays as it is', (await p.call(before.id)) === 'done' && (await p.row(before.id)).flagged === false && await p.onBoard(old) === 900);

  /* A row written straight into the table by a signed-in account. */
  const uid = await p.user();
  await p.as(uid);
  const direct = await p.attempt(`insert into public.scores (score, hooks, altitude, duration_ms, telemetry, flagged, flag_reasons)
    values (5000, 40, 900, 60000, $1::jsonb, false, '{}') returning id, flagged`,
  [JSON.stringify({ v: 1, hz: 120, n: 45, syn: 0, rel: 42, miss: 0, forced: 0, off: Array.from({ length: 40 }, (_, i) => (i * 7) % 11 - 5) })]);
  check('on: a row without a replay is held whatever it says about itself',
    !direct.ok || direct.rows[0].flagged === true, direct.message || 'flagged');
  check('...and is not on the board', await p.onBoard(uid) === null);
  await p.as(uid);
  const ownCheck = await p.attempt(`insert into public.run_checks (score_id, user_id, state) values (1, $1, 'clear')`, [uid]);
  check('a player cannot write a check', ownCheck.code === '42501', ownCheck.message);
  const upd = await p.attempt(`update public.scores set replay = null, flagged = false where user_id = $1`, [uid]);
  check('a player cannot change a saved run', upd.code === '42501', upd.message);
  const read = await p.attempt('select replay from public.scores');
  check("a player cannot read a replay, not even through their own rows", read.code === '42501', read.message);

  /* The review rules still apply after a clear check, on what the replay saw. */
  const bot = await p.user();
  const run = play(await p.seed(bot), { min: 4 });
  run.telemetry.syn = 5;
  const s1 = await p.save(bot, run);
  await p.call(s1.id);
  check('on: a clear run with script input is still held, for that reason only',
    JSON.stringify((await p.row(s1.id)).flag_reasons) === '["synthetic_input"]', JSON.stringify(await p.row(s1.id)));
  const steady = await p.user();
  const seeds = await p.seed(steady, 20);
  let exact = null;
  for (const s of seeds) {
    const r = playHere(SK, { seed: Number(s.seed), ticket: s.ticket, sd: 0, fps: 120, max: 60 });
    if (r.hooks > 40) { exact = r; break; }
  }
  exact.telemetry.syn = 0;
  exact.telemetry.off = exact.telemetry.off.map((_, i) => (i * 7) % 11 - 5);
  const s2 = await p.save(steady, { score: exact.score, hooks: exact.hooks, altitude: exact.altitude, duration_ms: exact.durationMs, telemetry: exact.telemetry, replay: exact.replay });
  await p.call(s2.id);
  check('on: the timing is read from the replay, not from what was sent with it',
    JSON.stringify((await p.row(s2.id)).flag_reasons) === '["superhuman_timing"]', JSON.stringify(await p.row(s2.id)));

  /* An admin released a held run before its check came. */
  const lucky = await p.user();
  const s3 = await p.save(lucky, play({ seed: 77 }));
  await p.sql(`update public.scores set flagged = false, flag_reasons = '{}' where id = $1`, [s3.id]);
  await p.call(s3.id);
  check('a run an admin released stays released', (await p.state(s3.id)).state === 'no_ticket' && (await p.row(s3.id)).flagged === false);
  /* ...even when the run had a second reason that the rules find again. */
  const withScript = play(await p.seed(lucky));
  withScript.telemetry.syn = 5;
  const s3b = await p.save(lucky, withScript);
  check('on: held for script input and for its check', JSON.stringify((await p.row(s3b.id)).flag_reasons.slice().sort()) === '["synthetic_input","unchecked"]', JSON.stringify(await p.row(s3b.id)));
  await p.sql(`update public.scores set flagged = false where id = $1`, [s3b.id]);
  await p.call(s3b.id);
  check('...released by hand with both reasons still written on it: it stays released', (await p.state(s3b.id)).state === 'clear' && (await p.row(s3b.id)).flagged === false, JSON.stringify(await p.row(s3b.id)));
  /* ...or held one for another reason. */
  const s4 = await p.save(lucky, play(await p.seed(lucky)));
  await p.sql(`update public.scores set flagged = true, flag_reasons = '{by_hand}' where id = $1`, [s4.id]);
  await p.call(s4.id);
  check('a run an admin holds stays held', (await p.state(s4.id)).state === 'clear' && (await p.row(s4.id)).flagged === true);

  /* The switch goes back off: what is saved from then on is not held, and a
     held run is let go when its check comes in. */
  const back = await p.user();
  const s5 = await p.save(back, play({ seed: 78 }));
  await p.must(false);
  await p.call(s5.id);
  check('switched off again: a waiting run is let go', (await p.row(s5.id)).flagged === false && await p.onBoard(back) > 0);
  await p.db.close();
}

/* ==========================================================================
 * 6. Things that break. A run is saved whatever happens to its check.
 * ======================================================================== */
{
  const p = await project();
  const uid = await p.user();
  const seeds = await p.seed(uid, 6);

  await p.sql('alter table public.run_checks rename to run_checks_away');
  const a = await p.save(uid, play(seeds[0]));
  check('run_checks is broken: the run is saved and shown', a.id > 0 && a.flagged === false && await p.onBoard(uid) > 0, a.error);
  check('...the function says later', await p.call(a.id) === 'later' && p.status === 502, p.lastError);
  await p.sql('alter table public.run_checks_away rename to run_checks');
  check('...and the next call finds it', await p.call(a.id) === 'done' && (await p.state(a.id)).state === 'clear');

  await p.sql('alter table public.run_policy rename to run_policy_away');
  const b = await p.save(uid, play(seeds[1]));
  check('run_policy is broken: the run is saved, and waits', b.id > 0 && b.flagged === true, b.error);
  await p.sql('alter table public.run_policy_away rename to run_policy');
  await p.call(b.id);
  check('...and is let go by its check, with the switch off', (await p.row(b.id)).flagged === false && (await p.state(b.id)).state === 'clear');
  await p.sql('alter table public.run_policy rename to run_policy_away');
  const c = await p.save(uid, play({ seed: 9 }));
  await p.sql('alter table public.run_policy_away rename to run_policy');
  await p.call(c.id);
  check('...also when the check is not clear', (await p.row(c.id)).flagged === false && (await p.state(c.id)).state === 'no_ticket');
  await p.sql('delete from public.run_policy');
  const d = await p.save(uid, play(seeds[2]));
  check('run_policy is empty: the run waits', d.flagged === true, d.error);
  await p.sql('insert into public.run_policy (one) values (true)');
  await p.call(d.id);
  check('...and is let go', (await p.row(d.id)).flagged === false);

  /* The database does not answer the function. */
  const e = await p.save(uid, play(seeds[3]));
  p.down = true;
  check('no database: later', await p.call(e.id) === 'later' && p.status === 502);
  p.down = false;
  check('...and done the next time', await p.call(e.id) === 'done' && (await p.state(e.id)).state === 'clear');
  await p.db.close();
}

/* ==========================================================================
 * 7. Attempts, leases, the backlog and its budget.
 * ======================================================================== */
{
  const p = await project();
  const take = async (id, sims = [SK.SIM], budget = 500000) =>
    (await p.sql('select public.run_check_take($1, $2::integer[], $3) v', [id, sims, budget]))[0].v;
  const uid = await p.user(), two = await p.user();
  const seeds = await p.seed(uid, 8);
  const ids = [];
  for (const s of seeds.slice(0, 4)) ids.push((await p.save(uid, play(s))).id);

  const first = await take(ids[2]);
  check('the run asked about comes first, then the oldest', first.runs.map(r => r.id).join() === [ids[2], ids[0], ids[1], ids[3]].join(), first.runs.map(r => r.id).join());
  const second = await take(ids[2]);
  check('a run somebody is playing is not given out twice', second.runs.length === 0 && second.asked === 'pending');
  check('...the page is told to come back', await p.call(ids[2]) === 'later' && p.status === 200);
  for (let i = 0; i < 2; i++) {
    await p.sql(`update public.run_checks set leased_until = now() - interval '1 second' where state = 'pending'`);
    await take(ids[2]);
  }
  check('three attempts', (await p.state(ids[2])).attempts === 3);
  await take(ids[2]);
  check('...are not over before the last one had its minute', (await p.state(ids[2])).state === 'pending');
  await p.sql(`update public.run_checks set leased_until = now() - interval '1 second' where state = 'pending'`);
  check('then the run is stuck and out of the way', (await take(ids[2])).asked === 'stuck' && await p.call(ids[2]) === 'done' &&
    (await p.sql(`select count(*)::int n from public.run_checks where state = 'stuck'`))[0].n === 4);
  const retry = /update public\.run_checks set state = 'pending'[\s\S]*?;/.exec(SCHEMA)[0].replace(/\n--/g, '\n');
  await p.sql(retry);
  check('the statement in schema.sql puts it back', await p.call(ids[2]) === 'done' && (await p.state(ids[2])).state === 'clear');
  check('...and the others are settled on the way', (await p.sql(`select count(*)::int n from public.run_checks where state = 'clear'`))[0].n === 4);

  /* A result that comes in late, twice, or for a stuck run. */
  const late = (await p.save(uid, play(seeds[4]))).id;
  await take(late);
  const rec = (id, res, got = null) => p.sql('select public.run_check_record($1, $2, $3::jsonb, $4) v', [id, res, got, 'b']).then(r => r[0].v);
  check('the first finished result stands', await rec(late, 'mismatch') === 'mismatch' && await rec(late, 'match', '{}') === 'mismatch');
  check('a result for a run that does not exist is nothing', await rec(999999, 'match') === null);

  /* The budget covers the whole call. */
  const long = [];
  for (const s of seeds.slice(5, 8)) { const r = play(s); r.replay.n = 200000; long.push((await p.save(uid, r)).id); }
  const some = await take(long[2]);
  check('500,000 ticks a call', some.runs.map(r => r.id).join() === [long[2], long[0]].join(), some.runs.map(r => r.id).join());
  await p.sql(`update public.run_checks set leased_until = null, attempts = 0 where state = 'pending'`);
  check('one run is given out whatever it costs', (await take(long[1], [SK.SIM], 10)).runs.length === 1);
  await p.sql(`update public.run_checks set leased_until = null, attempts = 0 where state = 'pending'`);
  /* Rows whose length cannot be read cost a whole call each, however they came to be open. */
  await p.sql(`update public.scores set replay = jsonb_set(replay, '{n}', '200000.0') where id = any ($1)`, [long]);
  check('a run of unknown length is given out alone', (await take(long[1])).runs.map(r => r.id).join() === String(long[1]));
  await p.sql(`update public.scores set replay = jsonb_set(replay, '{n}', '200000') where id = any ($1)`, [long]);
  await p.sql(`update public.run_checks set leased_until = null, attempts = 0 where state = 'pending'`);
  await p.call(long[0]);
  check('a row nobody asks about is settled by somebody else\'s call', (await p.state(long[1])).state === 'mismatch' && (await p.state(long[1])).browser === 'unknown');
  await p.call(long[0]);
  check('...all of them, in time', (await p.sql(`select count(*)::int n from public.run_checks where state = 'pending'`))[0].n === 0);

  /* However long a run says it is, the ones behind it get their turn. */
  for (const n of [MAX_TICKS, MAX_TICKS + 1, 600000, 1000000, '9'.repeat(400)]) {
    const who = await p.user();
    const [a, b, c] = await p.seed(who, 3);
    const front = play(a); front.replay = JSON.stringify(front.replay).replace(/"n":\d+/, `"n":${n}`);
    const [x, y] = [await p.save(who, front), await p.save(who, play(b))];
    const opened = (await p.state(x.id)).state;
    await p.call((await p.save(who, play(c))).id);
    await p.call(ids[0]);
    check(`a run of ${String(n).slice(0, 8)} ticks holds nobody up`, opened === (n === MAX_TICKS ? 'pending' : 'too_long') &&
      (await p.state(x.id)).state === (n === MAX_TICKS ? 'mismatch' : 'too_long') && (await p.state(y.id)).state === 'clear',
    JSON.stringify([opened, (await p.state(x.id)).state, (await p.state(y.id)).state]));
  }

  /* Saved while the trigger was not there. */
  await p.sql('alter table public.scores disable trigger scores_check_open_trg');
  const missed = await p.save(two, play(await p.seed(two)));
  await p.sql('alter table public.scores enable trigger scores_check_open_trg');
  check('a run without a check row is found', !(await p.state(missed.id)).state && await p.call(ids[0]) === 'done' && (await p.state(missed.id)).state === 'clear');

  /* A version this function does not have, then one that has it. */
  await p.must(true);
  const next = await p.user();
  const run = play(await p.seed(next));
  run.replay.sim = 2;
  const wait = await p.save(next, run);
  check('unknown version: done for the page, held for now', await p.call(wait.id) === 'done' && (await p.state(wait.id)).state === 'unknown_sim' && (await p.row(wait.id)).flagged === true);
  await p.call(ids[0]);
  check('...and it does not come back to the same function', (await p.state(wait.id)).state === 'unknown_sim');
  /* The real build with that version added; here it plays like this one. */
  const both = BUILT.text.replace(/^const GAMES = \{/m, 'const GAMES = {}; { const g = {').replace(/^\};$/m, '}; GAMES[1] = g[1]; GAMES[2] = { ...g[1], game: (w, d, n, m) => { g[1].game(w, d, n, m); w.SK.SIM = 2; } }; }');
  p.deploy(both);
  await p.call(ids[0]);
  check('...the first function that has it settles it', (await p.state(wait.id)).state === 'clear' && (await p.row(wait.id)).flagged === false, JSON.stringify(await p.state(wait.id)) + (p.lastError || ''));
  await p.db.close();
}

/* ==========================================================================
 * 8. The function as a web service.
 * ======================================================================== */
{
  const p = await project();
  const uid = await p.user();
  const seeds = await p.seed(uid, 5);
  const id = (await p.save(uid, play(seeds[0]))).id;
  await p.call(id);
  const c = await p.state(id);
  check('the check names the build and the browser family', c.build === BUILT.id && c.browser === 'chromium', c.build + ' ' + c.browser);
  check('it calls two database functions and nothing else', [...new Set(p.log.map(x => x.name))].sort().join() === 'run_check_record,run_check_take');
  check('a new secret key goes in apikey only', p.log.every(x => x.headers.apikey === 'sb_secret_test' && !x.headers.Authorization));
  check('any page may call it, without credentials', p.cors === '*');
  p.log.length = 0;
  p.deploy(BUILT.text, { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'old.style.key' });
  await p.call((await p.save(uid, play(seeds[1]))).id);
  check('an old key works too', p.log.length > 0 && p.log.every(x => x.headers.Authorization === 'Bearer old.style.key'));

  p.log.length = 0;
  await p.call(null, { method: 'OPTIONS' });
  const opt = p.status;
  await p.call(null, { method: 'GET' });
  check('OPTIONS 204, GET 405', opt === 204 && p.status === 405);
  let bad = 0;
  for (const body of ['', 'x', '{}', '{"id":"1"}', '{"id":-1}', '{"id":1.5}', '{"id":null}', '[1]', 'null', '{"id":1e99}'])
    if (await p.call(0, { body }) !== 'later' || p.status !== 400) bad++;
  check('anything but the number of a run is turned away without asking the database', bad === 0 && p.log.length === 0, `${bad} not`);
  check('a run that does not exist: done', await p.call(987654) === 'done');

  await p.sql(`update public.scores set created_at = created_at - interval '2 minutes'`);
  const slow = await p.save(uid, play(seeds[2]));
  await p.sql(`update public.scores set created_at = created_at - interval '61 seconds' where id = $1`, [slow.id]);
  await p.call(slow.id);
  check('a check that comes later than a minute does not name a browser', (await p.state(slow.id)).browser === 'unknown');

  const AGENTS = {
    chromium: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36',
    'chromium phone': 'Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36',
    firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:155.0) Gecko/20100101 Firefox/155.0',
    'firefox phone': 'Mozilla/5.0 (Android 16; Mobile; rv:155.0) Gecko/155.0 Firefox/155.0',
    webkit: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Safari/605.1.15',
    'webkit phone': 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/157.0 Mobile/15E148 Safari/604.1',
    other: 'curl/8.9.1'
  };
  const wrong = Object.entries(AGENTS).filter(([want, a]) => browserOf(a) !== want);
  check('browser families', !wrong.length && browserOf(null) === 'other', wrong.map(([w, a]) => w + ' was ' + browserOf(a)).join());
  const odd = (await p.save(uid, play(seeds[3]))).id;
  await p.sql(`select public.run_check_take($1, '{1}')`, [odd]);
  await p.sql(`select public.run_check_record($1, 'mismatch', null, 'b', $2)`, [odd, AGENTS.firefox]);
  check('...and nothing longer is ever stored', (await p.state(odd)).browser === 'unknown');
  await p.db.close();
}

/* ==========================================================================
 * 9. Who may do what; running schema.sql again; deleting an account.
 * ======================================================================== */
{
  const p = await project();
  const TABLES = ['run_checks', 'run_policy', 'run_secret', 'run_seed_batches'];
  const tables = await p.sql(`select c.relname n, c.relrowsecurity rls,
      (select count(*)::int from unnest(array['anon', 'authenticated']) r, unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) v
        where has_table_privilege(r, c.oid, v)) open
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'run\\_%' order by 1`);
  check('the tables of section 3d: row security on, no right for any player',
    tables.map(t => t.n).join() === TABLES.join() && tables.every(t => t.rls && t.open === 0), JSON.stringify(tables));

  const FUNCTIONS = { run_check_first: '', run_check_record: 'service_role', run_check_sim: '', run_check_take: 'service_role', run_check_ticket: '',
    run_day: '', run_reasons: '', run_seed_of: '', run_seeds: 'anon authenticated', scores_check_open: '' };
  const fns = await p.sql(`select p.proname n, array_to_string(p.proconfig, ',') conf,
      (select coalesce(string_agg(r, ' ' order by r), '') from unnest(array['anon', 'authenticated']) r where has_function_privilege(r, p.oid, 'execute')) who,
      has_function_privilege('service_role', p.oid, 'execute') svc
    from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like 'run\\_%' or p.proname = 'scores_check_open') order by 1`);
  check('its functions: players may ask for seeds and nothing else',
    fns.map(f => f.n).join() === Object.keys(FUNCTIONS).join() &&
    fns.every(f => f.who === (FUNCTIONS[f.n] === 'service_role' ? '' : FUNCTIONS[f.n]) && (FUNCTIONS[f.n] !== 'service_role' || f.svc)),
    fns.map(f => `${f.n}: ${f.who || '-'}`).join(', '));
  check('...each with a pinned search_path', fns.every(f => /search_path=public, pg_temp/.test(f.conf || '')), fns.map(f => f.conf).join(' | '));

  const uid = await p.user(), other = await p.user();
  for (const who of [uid, null]) {
    await p.as(who);
    const refused = [];
    for (const q of [...TABLES.map(t => `select * from public.${t}`), `select public.run_seed_of('u.1')`, `select public.run_check_take(1, '{1}')`,
      `select public.run_check_record(1, 'match', null, 'x')`, `update public.run_policy set require_match = false`])
      if ((await p.attempt(q)).code !== '42501') refused.push(q);
    check(`${who ? 'a player' : 'a guest'} is refused all of it`, !refused.length, refused.join(' | '));
  }

  /* Again. */
  const s = await p.seed(uid);
  await p.must(true);
  const secret = () => p.sql(`select encode(secret, 'hex') h from public.run_secret`).then(r => r.map(x => x.h).join());
  const was = await secret();
  await p.sql('select 1');
  const again = await p.db.exec(SCHEMA).then(() => '', e => e.message);
  check('schema.sql runs again', again === '', again);
  check('...the secret and the switch are what they were', was.length === 64 && await secret() === was &&
    (await p.sql('select require_match m from public.run_policy')).map(r => r.m).join() === 'true');
  const saved = await p.save(uid, play(s));
  check('...and a seed from before is still good', await p.call(saved.id) === 'done' && (await p.state(saved.id)).state === 'clear');
  const rights = await p.sql(`select count(*)::int n from pg_class c, unnest(array['anon', 'authenticated']) r
    where c.relname = any ($1) and has_table_privilege(r, c.oid, 'select')`, [TABLES]);
  check('...with no right given back', rights[0].n === 0);

  /* Deleting an account takes its checks and seeds along, and nobody else's. */
  const os = await p.seed(other);
  const kept = await p.save(other, play(os));
  await p.call(kept.id);
  await p.as(uid);
  const gone = await p.attempt('select public.delete_my_account() gone');
  const left = await p.sql(`select (select count(*)::int from public.scores where user_id = $1) s,
    (select count(*)::int from public.run_checks where user_id = $1) c, (select count(*)::int from public.run_seed_batches where user_id = $1) b`, [uid]);
  check('delete_my_account() takes runs, checks and seeds along', gone.ok && JSON.stringify(left[0]) === '{"s":0,"c":0,"b":0}', gone.message + JSON.stringify(left[0]));
  check("...and leaves another player's", (await p.state(kept.id)).state === 'clear');
  await p.db.close();
}

console.log(`\n${total - fails}/${total} checks passed`);
process.exit(fails ? 1 : 0);
