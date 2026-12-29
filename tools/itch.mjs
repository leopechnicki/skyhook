/* SKYHOOK - the itch.io copy of the game.
 *
 * https://leopechnicki.itch.io/skyhook has to be the same game as
 * https://skyhookplay.com. It was uploaded by hand once and then fell behind,
 * so this file builds the upload and says whether the two sites match.
 *
 *   node tools/itch.mjs build [--commit <ref>] [--dir <folder>] [--zip <file>]
 *   node tools/itch.mjs check [--wait <seconds>]
 *
 * `build` packs the files the Dockerfile puts on the web server, read out of
 * the Dockerfile itself, so there is no second list to forget. It reads a
 * COMMIT and not the working copy: what is stamped is what is packed, and a
 * Windows checkout cannot ship CRLF files that production does not serve.
 *
 * `check` reads the version production reports, then compares every file on
 * both sites with that commit. Exit 0 same, 1 different, 2 could not tell.
 *
 * No dependencies. .github/workflows/itch.yml and itch-daily.yml run it;
 * docs/DEPLOY.md explains it; test/itch.mjs and test/itch_frame.mjs test it.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PRODUCTION = 'https://skyhookplay.com/';
export const ITCH_PAGE = 'https://leopechnicki.itch.io/skyhook';
export const STAMP = 'version.json';
const SHA = /^[0-9a-f]{40}$/;

/* ------------------------------------------------------------ the package */

const git = (...args) => execFileSync('git', args, { cwd: ROOT, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });

/* Where the files come from: a commit, or the working copy when commit is null
   (the tests, which have to judge an edit before it is committed). */
function source(commit) {
  if (commit === null) {
    return {
      read: f => fs.readFileSync(path.join(ROOT, f)),
      list: dir => git('ls-files', '-z', '--', dir).toString().split('\0').filter(Boolean)
    };
  }
  return {
    read: f => git('cat-file', 'blob', `${commit}:${f}`),
    list: dir => git('ls-tree', '-r', '-z', '--name-only', commit, '--', dir).toString().split('\0').filter(Boolean)
  };
}

/* The COPY lines of the Dockerfile's `site` stage, as [from, to] pairs. Only
   the two shapes it uses are read: `COPY a.html b.png ./` or `./new-name`, and
   `COPY dir/ ./dir/`. The staging overlay goes to /staging/ and is not served.
   Anything else stops the build: a line half understood is a file quietly left
   out. */
export function copies(dockerfile) {
  const stage = /^FROM\s+\S+\s+AS\s+site\s*$([\s\S]*?)^FROM\s/m.exec(dockerfile.replace(/\r/g, ''));
  if (!stage) throw new Error('Dockerfile: no "site" stage');
  const out = [];
  for (const line of stage[1].replace(/\\\n/g, ' ').split('\n')) {
    if (!/^\s*(COPY|ADD)\b/i.test(line)) continue;
    const words = line.trim().split(/\s+/).slice(1);
    const to = words.pop();
    if (words.join() === 'staging/' && to === '/staging/') continue;
    const plain = w => /^\w[\w./-]*$/.test(w) && !w.includes('..');
    const known = /^\s*COPY\s/.test(line) && words.length && words.every(plain) && /^\.\/(\w|$)/.test(to) && (to === './' || plain(to.slice(2)));
    const intoFolder = words.length > 1 || words.some(w => w.endsWith('/'));
    if (!known || (intoFolder && !to.endsWith('/')) || (words.length > 1 && words.some(w => w.endsWith('/')))) {
      throw new Error(`Dockerfile: cannot read "${line.trim()}"`);
    }
    for (const from of words) out.push([from, to]);
  }
  if (!out.length) throw new Error('Dockerfile: the "site" stage copies nothing');
  return out;
}

/* Files nginx keeps to itself: its 404 page has no address of its own. */
const internal = conf => [...conf.matchAll(/location\s*=\s*\/(\S+)\s*\{\s*internal;/g)].map(m => m[1]);

/* Every file a browser can fetch from production, plus the stamp.
   Map of name -> Buffer, with index.html at the root. */
export function buildPackage(commit, src = source(commit)) {
  const files = new Map();
  for (const [from, to] of copies(src.read('Dockerfile').toString())) {
    const clean = p => path.posix.normalize(p).replace(/^\.\/?$/, '');
    if (from.endsWith('/')) {
      const found = src.list(from);
      if (!found.length) throw new Error(`Dockerfile copies ${from}, which is empty`);
      for (const f of found) files.set(clean(to + f.slice(from.length)), src.read(f));
    } else {
      files.set(clean(to.endsWith('/') ? to + path.posix.basename(from) : to), src.read(from));
    }
  }
  /* Docker puts `COPY a ./js` INSIDE js/ when that is already a folder. */
  for (const f of files.keys()) for (const g of files.keys()) if (g.startsWith(`${f}/`)) throw new Error(`Dockerfile: ${f} is both a file and a folder`);
  for (const f of internal(src.read('conf/site.conf.template').toString())) files.delete(f);
  files.set(STAMP, stamp(commit === null ? 'unknown' : commit));
  return files;
}

/* Byte for byte what the Dockerfile writes for production. */
export const stamp = commit => Buffer.from(`{"commit":"${commit}"}\n`);

/* What would be broken once the package sits in a folder on somebody else's
   host: a file named and not packed, or an address that starts at the root. */
export function problems(files) {
  const out = [];
  const look = (from, ref) => {
    if (/^([a-z][a-z0-9+.-]*:|#)/i.test(ref)) return;         // https:, data:, mailto:, #id
    if (ref.startsWith('/')) { out.push(`${from}: "${ref}" starts at the root of the host`); return; }
    const f = path.posix.join(path.posix.dirname(from), ref.replace(/[?#].*$/, ''));
    if (!files.has(f)) out.push(`${from}: "${ref}" is not in the package`);
  };
  if (!files.has('index.html')) return ['index.html is not in the package'];
  for (const [f, body] of files) {
    if (f.endsWith('.html')) {
      for (const m of body.toString().matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) look(f, m[1] ?? m[2]);
    }
    if (!f.endsWith('.css')) continue;
    const css = body.toString().replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) look(f, m[1]);
  }
  return out;
}

/* A plain zip for the itch.io edit page. Fixed dates: same commit, same zip. */
export function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const [name, body] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const n = Buffer.from(name), data = zlib.deflateRawSync(body, { level: 9 });
    const h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0);                                    // version needed
    h.writeUInt16LE(8, 4);                                     // deflate
    h.writeUInt16LE(0x21, 8);                                  // 1980-01-01
    h.writeUInt32LE(zlib.crc32(body), 10);
    h.writeUInt32LE(data.length, 14);
    h.writeUInt32LE(body.length, 18);
    h.writeUInt16LE(n.length, 22);
    const tail = Buffer.alloc(14);                             // comment, disk, attributes, offset
    tail.writeUInt32LE(at, 10);
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, n);
    const local = [Buffer.from('PK\x03\x04', 'latin1'), h, n, data];
    parts.push(...local);
    at += local.reduce((sum, b) => sum + b.length, 0);
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

/* ---------------------------------------------------------- the two sites */

/* itch.io adds this to the end of every index.html it serves. */
const ITCH_TAG = '<script defer src="https://static.itch.io/htmlgame.js" type="text/javascript"></script>';
const digest = buf => createHash('sha256').update(buf).digest('hex');

/* The folder the "Run game" button opens, out of the public page. */
export function gameFolder(page) {
  const m = /data-iframe="([^"]*)"/.exec(page) || /(<iframe[^>]*id="game_drop"[^>]*>)/.exec(page);
  const src = m && /src="(https?:\/\/[^"?]+\/)index\.html/.exec(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  if (!src) throw new Error(`no playable game found on ${ITCH_PAGE}`);
  return src[1];
}

/* itch.io unpacks an upload when somebody first opens the page. Until then the
   page holds no game, only the address its script asks for one, and asking is
   what starts the unpacking. That address, or null. */
export function unpackAddress(page, itchPage = ITCH_PAGE) {
  const m = /"load_url":("(?:[^"\\]|\\.)*")/.exec(page);
  const url = m && JSON.parse(m[1]);
  return url?.startsWith(`${itchPage}/html_url/`) ? url : null;
}

/* One GET, past every cache unless the address is signed. A 404 is an answer (null); anything else that is
   not a 200 means we do not know, which must never read as "same". */
async function get(url, signed = false) {
  let why;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 2000));
    try {
      const res = await fetch(signed ? url : `${url}?nocache=${Date.now()}`, { signal: AbortSignal.timeout(20000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      if (res.status === 404) return null;
      why = `HTTP ${res.status}`;
    } catch (e) { why = e.cause?.code || e.message; }
  }
  throw new Error(`${url}: ${why}`);
}

export const commitIn = buf => {
  try { const c = JSON.parse(buf.toString()).commit; return SHA.test(c) ? c : null; } catch { return null; }
};

/* { commit, itch, differs: [text], files } */
export async function compare({ production = PRODUCTION, itchPage = ITCH_PAGE, pack = buildPackage, pause = 5000 } = {}) {
  const commit = commitIn(await get(production + STAMP) ?? '');
  if (!commit) throw new Error(`${production}${STAMP} does not name a commit`);
  let page;
  for (let looks = 1; ; looks++) {
    page = (await get(itchPage))?.toString();
    if (!page) throw new Error(`${itchPage} did not load`);
    const ask = unpackAddress(page, itchPage);
    if (!ask) break;
    const { errors } = JSON.parse(await get(ask, true) ?? '{}');
    /* Different, not an error: the cure for a bad upload is to send another. */
    if (looks === 24) {
      const why = errors ? `cannot unpack the last upload (${errors})` : 'has not unpacked the last upload';
      return { commit, itch: null, differs: [`itch.io ${why}`], files: 0, folder: itchPage };
    }
    await new Promise(done => setTimeout(done, pause));
  }
  const folder = gameFolder(page);
  const files = pack(commit);
  const differs = [];
  await Promise.all([...files].map(async ([name, want]) => {
    const [live, copy] = await Promise.all([get(production + name), get(folder + name)]);
    let there = copy;
    if (copy && name === 'index.html') {
      const text = copy.toString('latin1');
      if (text.endsWith(ITCH_TAG)) there = Buffer.from(text.slice(0, -ITCH_TAG.length), 'latin1');
    }
    if (!live || digest(live) !== digest(want)) differs.push(`${name}: production ${live ? 'does not serve that commit' : 'does not have it'}`);
    if (!there || digest(there) !== digest(want)) differs.push(`${name}: itch.io ${there ? 'has another version' : 'does not have it'}`);
  }));
  return { commit, itch: commitIn(await get(folder + STAMP) ?? ''), differs: differs.sort(), files: files.size, folder };
}

/* ----------------------------------------------------------- command line */

async function main([cmd, ...rest], sites) {
  const opt = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!/^--(commit|dir|zip|wait)$/.test(rest[i]) || rest[i + 1] === undefined) throw new Error(`cannot read ${rest[i]}`);
    opt[rest[i].slice(2)] = rest[i + 1];
  }
  if (cmd === 'build') {
    const commit = git('rev-parse', '--verify', `${opt.commit ?? 'HEAD'}^{commit}`).toString().trim();
    const files = (sites?.pack || buildPackage)(commit);
    const bad = problems(files);
    if (bad.length) throw new Error(`this package would not work on itch.io:\n  ${bad.join('\n  ')}`);
    if (opt.dir) {
      if (fs.existsSync(opt.dir) && fs.readdirSync(opt.dir).length) throw new Error(`${opt.dir} is not empty`);
      for (const [name, body] of files) {
        fs.mkdirSync(path.dirname(path.join(opt.dir, name)), { recursive: true });
        fs.writeFileSync(path.join(opt.dir, name), body);
      }
    }
    if (opt.zip) fs.writeFileSync(opt.zip, zip(files));
    console.log(`${files.size} files from ${commit}`);
    for (const name of [...files.keys()].sort()) console.log(`  ${name}`);
    return 0;
  }
  if (cmd === 'check') {
    if (!/^\d+$/.test(opt.wait ?? '0')) throw new Error(`--wait takes seconds, not "${opt.wait}"`);
    const until = Date.now() + 1000 * Number(opt.wait || 0);
    let r;
    for (;;) {
      let why;
      try { r = await compare(sites); why = r.differs.length && `${r.differs.length} differences`; }
      catch (e) { if (Date.now() >= until) throw e; why = e.message; }
      if (!why || Date.now() >= until) break;
      console.log(`not the same yet (${why}), looking again in 15 s`);
      await new Promise(done => setTimeout(done, sites?.pause ?? 15000));
    }
    console.log(`production  ${r.commit}\nitch.io     ${r.itch || 'no version stamp'}  (${r.folder})`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `commit=${r.commit}\n`);
    if (!r.differs.length) { console.log(`SAME: all ${r.files} files match`); return 0; }
    console.log(`DIFFERENT:\n  ${r.differs.join('\n  ')}`);
    return 1;
  }
  throw new Error('usage: node tools/itch.mjs build|check (see the top of this file)');
}

/* The exit code. `sites` is for the tests; from a shell it is the real two. */
export const run = (args, sites) => main(args, sites).catch(e => { console.error(`ERROR: ${e.message}`); return 2; });

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = 2;                                        // until run() says otherwise
  process.exitCode = await run(process.argv.slice(2));
}
