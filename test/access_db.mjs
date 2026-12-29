/* SKYHOOK access gate - who can read what, on a REAL Postgres.
 *
 * supabase/schema.sql says which columns each role may read. This file runs
 * it (PGlite, the same shim as test/moderation_db.mjs) and makes every request
 * the game makes, as the role the game makes it with: the public board signed
 * out, and a player's own name, ship, rank and new run signed in. A grant that
 * is one column too narrow breaks the game with a 42501, so each call here is
 * the SQL PostgREST builds for a real call in js/online.js.
 *
 * It starts from Supabase's own default privileges (ALL to both client roles),
 * because that is the state a live project is really in.
 *
 * Run:  node test/access_db.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA = fs.readFileSync(path.join(ROOT, 'supabase/schema.sql'), 'utf8');

let fails = 0;
let total = 0;
function check(name, ok, detail = '') {
  total++;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}

/* What Supabase gives every project before a line of our SQL runs. */
const SHIM = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  grant usage on schema public to anon, authenticated;

  create schema auth;
  grant usage on schema auth to anon, authenticated;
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
  grant execute on function auth.uid() to anon, authenticated;
`;

const db = new PGlite();

/* Become a caller. null = signed out (anon). */
async function as(uid) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claims', $1, false)`,
    [uid ? JSON.stringify({ sub: uid, role: 'authenticated' }) : JSON.stringify({ role: 'anon' })]);
  await db.exec(uid ? 'set role authenticated' : 'set role anon');
}
async function asOwner() {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claims', '', false)`);
}

/* { ok, rows, code, message } - never throws, so a refusal is data. */
async function attempt(sql, params = []) {
  try {
    const r = await db.query(sql, params);
    return { ok: true, rows: r.rows, code: '', message: '' };
  } catch (e) {
    return { ok: false, rows: null, code: e.code || '', message: String(e.message || e).split('\n')[0] };
  }
}

let n = 0;
async function newUser(name) {
  const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  await asOwner();
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`,
    [id, name + '@example.invalid', JSON.stringify({ username: name })]);
  await db.query(`insert into auth.identities (user_id) values ($1)`, [id]);
  return id;
}
async function run(uid, r) {
  await as(uid);
  return attempt(`insert into public.scores (score, hooks, altitude, duration_ms, telemetry, user_id)
                  values ($1, $2, 100, 120000, $3::jsonb, $4) returning flagged`,
    [r.score, r.hooks, JSON.stringify(r.telemetry), uid]);
}
const offs = k => Array.from({ length: k }, (_, i) => (i % 2 ? 1 : -1) * (i % 9 + 2));
const played = (score, hooks, listed = hooks - 1) => ({ score, hooks,
  telemetry: { v: 1, hz: 120, n: hooks + 3, syn: 0, rel: hooks, miss: 1, forced: 0, off: offs(listed) } });
const denied = r => !r.ok && r.code === '42501';

async function main() {
  await db.exec(SHIM);
  await db.exec('alter default privileges in schema public grant all on tables to anon, authenticated');
  await db.exec(SCHEMA);
  await db.exec(SCHEMA);

  const ANA = await newUser('ac_ana');
  const BEN = await newUser('ac_ben');

  /* ---- the calls js/online.js makes ---- */
  let r = await run(ANA, played(4000, 30));
  check('a signed-in player submits a run and is told it is on the board',
    r.ok && r.rows.length === 1 && r.rows[0].flagged === false, r.message);
  r = await run(BEN, played(5200, 40));
  check('...and so does another', r.ok && r.rows[0].flagged === false, r.message);

  const BOARD = 'select rank, username, score, hooks, altitude, created_at from public.leaderboard limit 50';
  for (const [who, uid] of [['signed out', null], ['signed in', ANA]]) {
    await as(uid);
    r = await attempt(BOARD);
    check('the board reads ' + who + ', best first',
      r.ok && r.rows.map(x => x.rank + x.username).join() === '1ac_ben,2ac_ana', r.message || JSON.stringify(r.rows));
  }
  await as(ANA);
  r = await attempt('select username from public.profiles where id = $1', [ANA]);
  check('a player reads their own name', r.ok && r.rows[0].username === 'ac_ana', r.message);
  r = await attempt('select ship_nose, ship_window, ship_body, ship_fire from public.profiles where id = $1', [ANA]);
  check('a player reads their own ship', r.ok && r.rows.length === 1, r.message);
  r = await attempt("select public.set_ship_paint('#ff7a1a', '', '', '')");
  check('a player saves their ship', r.ok, r.message);
  r = await attempt('update public.profiles set username = $2 where id = $1 returning username', [ANA, 'ac_ana2']);
  check('a player renames and gets the new name back', r.ok && r.rows[0].username === 'ac_ana2', r.message);
  r = await attempt('select * from public.my_rank()');
  check('my_rank() answers for the caller', r.ok && r.rows.length === 1 && Number(r.rows[0].rank) === 2 &&
    r.rows[0].username === 'ac_ana2', r.message || JSON.stringify(r.rows));
  await as(null);
  r = await attempt('select * from public.my_rank()');
  check('my_rank() signed out is empty, not an error', r.ok && r.rows.length === 0, r.message);

  /* ---- everything else is closed ---- */
  await as(null);
  for (const t of ['scores', 'profiles']) {
    r = await attempt(`select count(*) from public.${t}`);
    check(`${t} is not readable signed out`, denied(r), r.code);
  }
  await as(ANA);
  r = await attempt('select id from public.scores');
  check('signed in, a player sees their own runs only', r.ok && r.rows.length === 1, r.message || r.rows.length + ' rows');
  r = await attempt('select id, username from public.profiles');
  check('...and their own profile only', r.ok && r.rows.length === 1 && r.rows[0].id === ANA, r.message);
  for (const [t, col] of [['scores', 'telemetry'], ['scores', 'flag_reasons'],
    ['profiles', 'username_changes'], ['profiles', 'username_changed_at']]) {
    r = await attempt(`select ${col} from public.${t}`);
    check(`${t}.${col} is for the owner`, denied(r), r.code);
  }
  await asOwner();
  const cols = (await db.query(`select column_name c from information_schema.columns
     where table_schema = 'public' and table_name = 'leaderboard' order by ordinal_position`)).rows.map(x => x.c).join();
  check('the board hands out exactly six columns', cols === 'rank,username,score,hooks,altitude,created_at', cols);

  /* ---- the run review ---- */
  r = await run(BEN, played(2000, 60, 30));
  check('a run that lists far fewer releases than hooks is saved, and held for review',
    r.ok && r.rows[0].flagged === true, r.message);
  await asOwner();
  r = await attempt('select flag_reasons from public.scores where flagged');
  check('...with the reason on record', r.rows.length === 1 && r.rows[0].flag_reasons.join() === 'telemetry_incomplete',
    JSON.stringify(r.rows));
  r = await run(BEN, played(2000, 60, 53));
  check('a run a few short of complete goes straight on the board', r.ok && r.rows[0].flagged === false, r.message);
  r = await run(BEN, played(20000, 600, 400));
  check('a marathon run past the 400-offset cap does too', r.ok && r.rows[0].flagged === false, r.message);
  r = await run(BEN, played(500 + 40 * 330, 40));
  check('the points-per-hook ceiling is 330', r.ok, r.message);
  r = await run(BEN, played(501 + 40 * 330, 40));
  check('...and one point more is refused', !r.ok && r.code === '23514', r.code);
}

main()
  .catch(e => { fails++; console.error(e); })
  .finally(async () => {
    try { await db.close(); } catch { /* ignore */ }
    console.log(`\n${total - fails}/${total} checks passed`);
    console.log(fails === 0 ? 'access holds: the board is public, the tables behind it are not' : fails + ' FAILURE(S)');
    process.exit(fails === 0 ? 0 : 1);
  });
