/* SKYHOOK - what check-run does with one request.
 *
 * POST { "id": <number of a saved run> }  ->  { "answer": "done" | "duplicate" | "later" }
 *
 * It takes that run and a few older open ones from the database, plays them
 * again (replay.mjs) and writes down what came out. It needs no login: the
 * caller names a run and learns nothing about it, and every run is checked
 * once however often it is named.
 *
 * It holds no rule about who may save what. Those are in supabase/schema.sql;
 * this calls run_check_take() and run_check_record() there and nothing else.
 */
import { loadGame, checkRun } from './replay.mjs';

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Max-Age': '86400',
  'Content-Type': 'application/json'
};
const answer = (word, status = 200) => new Response(JSON.stringify({ answer: word }), { status, headers: HEADERS });

/* The kind of browser, never the whole header. Every browser on an iPhone or
   iPad is WebKit whatever it calls itself. */
export function browserOf(agent) {
  const a = String(agent || '');
  const apple = /iPhone|iPad|iPod/.test(a);
  const name = apple ? 'webkit' : /Firefox\//.test(a) ? 'firefox' : /Chrom(e|ium)\//.test(a) ? 'chromium'
    : /AppleWebKit\//.test(a) ? 'webkit' : 'other';
  return name + (apple || /Android|Mobile/.test(a) ? ' phone' : '');
}

/* games: { <sim>: { utils, urgency, game } }, the scripts of every simulation this
   build knows. env: name -> value. background: runs a promise after the
   answer has gone out, where the platform can do that. */
export function makeHandler({ games, build, env, fetch, background }) {
  const sims = Object.keys(games).map(Number);
  const loaded = {};
  const gameFor = sim => (games[sim] ? (loaded[sim] ||= loadGame(games[sim])) : null);

  async function call(name, body) {
    let key = '';
    try { key = JSON.parse(env('SUPABASE_SECRET_KEYS')).default || ''; } catch { /* the older kind of project */ }
    key = key || env('SUPABASE_SERVICE_ROLE_KEY');
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    /* The older key is itself a token; the newer one must not be sent as one. */
    if (!key.startsWith('sb_')) headers.Authorization = 'Bearer ' + key;
    const res = await fetch(env('SUPABASE_URL') + '/rest/v1/rpc/' + name,
      { method: 'POST', headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(name + ' ' + res.status + ' ' + (await res.text()).slice(0, 300));
    return res.json();
  }

  /* Play one and write it down. A run that cannot be played or written stays
     open; the database counts the attempts. */
  async function settle(run, browser) {
    const { result, got } = checkRun(gameFor, run);
    return call('run_check_record',
      { p_id: run.id, p_result: result, p_got: got, p_build: build, p_browser: browser });
  }

  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    if (req.method !== 'POST') return answer('later', 405);
    let id = 0;
    try { id = JSON.parse((await req.text()).slice(0, 200)).id; } catch { /* not ours */ }
    if (!Number.isSafeInteger(id) || id < 1) return answer('later', 400);

    try {
      const { asked, runs } = await call('run_check_take', { p_id: id, p_sims: sims });
      let word = asked === 'duplicate' ? 'duplicate' : asked === 'pending' ? 'later' : 'done';
      if (runs.length && runs[0].id === id) {
        const state = await settle(runs.shift(), browserOf(req.headers.get('user-agent')));
        word = state === 'duplicate' ? 'duplicate' : 'done';
      }
      const rest = (async () => {
        for (const run of runs) {
          try { await settle(run, null); } catch (e) { console.error('run ' + run.id, e.message); }
        }
      })();
      if (background) background(rest); else await rest;
      return answer(word);
    } catch (e) {
      console.error('run ' + id, e.message);
      return answer('later', 502);
    }
  };
}
