/* SKYHOOK - the itch.io package and the comparison of the two sites.
 *
 *   PACKAGE     every file the page names is in it, nothing private is, and it
 *               is the commit's own bytes
 *   COMPARISON  "same" only when every file on both sites is that commit's;
 *               a site that does not answer is an error, never "same"
 *
 * The other half of the package proof needs Docker: the `image` job in
 * deploy.yml diffs the package against the folder nginx serves.
 *
 * Pure Node, no browser, no outside network.   Run: node test/itch.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { buildPackage, commitIn, compare, copies, gameFolder, problems, stamp, STAMP, zip } from '../tools/itch.mjs';

let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? '  -> ' + detail : ''}`);
};
const throws = async f => { try { await f(); return ''; } catch (e) { return e.message; } };

/* ------------------------------------------------------------ the package */

const pack = buildPackage(null);
check('every file index.html and the CSS name is in the package', problems(pack).length === 0, problems(pack).join('; '));

const html = pack.get('index.html').toString();
const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
check('the page names scripts at all', scripts.length > 5, String(scripts.length));
for (const f of [...scripts, 'css/style.css', 'css/fonts/barlow-500.woff']) {
  const less = new Map(pack);
  less.delete(f);
  check(`a package without ${f} is refused`, problems(less).some(p => p.includes('not in the package')));
}
const rooted = new Map(pack).set('index.html', Buffer.from(html.replace('src="js/main.js"', 'src="/js/main.js"')));
check('an address that starts at the root of the host is refused', problems(rooted).some(p => p.includes('starts at the root')));

const stray = [...pack.keys()].filter(f => !/^(index\.html|privacy\.html|screenshot\.png|version\.json|js\/[\w.]+\.js|css\/[\w./-]+)$/.test(f));
check('nothing else is in it: no tests, docs, SQL, staging config or server pages', stray.length === 0, stray.join(', '));
check('the config in it is production\'s', !/STAGING|readOnlyScores/.test(pack.get('js/config.js').toString()));

const docker = fs.readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
const more = copies(docker.replace('COPY css/ ./css/', 'COPY css/ ./css/\nCOPY extra.html ./'));
check('a file added to the Dockerfile is picked up with no second list', more.some(([from]) => from === 'extra.html'));
for (const line of ['COPY --chown=1:1 a.html ./', 'COPY *.html ./', 'ADD a.html ./', 'COPY ["a.html", "./"]']) {
  check(`a line it cannot read stops the build: ${line}`,
    /cannot read/.test(await throws(() => copies(docker.replace('COPY css/ ./css/', line)))));
}

const head = execFileSync('git', ['rev-parse', 'HEAD']).toString().trim();
const built = buildPackage(head);
check('a build from a commit is stamped with it', commitIn(built.get(STAMP)) === head);
check('...and has no CRLF, on Windows too', [...built].every(([f, b]) => !/\.(js|css|html)$/.test(f) || !b.includes('\r\n')));
check('"unknown" and half a hash are not a commit',
  commitIn(stamp('unknown')) === null && commitIn(stamp(head.slice(0, 12))) === null && commitIn(Buffer.from('<html>')) === null);

/* Read the zip back through its own directory. */
const z = zip(built), end = z.length - 22;
const back = new Map();
for (let at = z.readUInt32LE(end + 16), i = 0; i < z.readUInt16LE(end + 10); i++) {
  const n = z.readUInt16LE(at + 28), name = z.toString('utf8', at + 46, at + 46 + n), local = z.readUInt32LE(at + 42);
  const data = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28);
  const body = zlib.inflateRawSync(z.subarray(data, data + z.readUInt32LE(at + 20)));
  if (zlib.crc32(body) === z.readUInt32LE(at + 16)) back.set(name, body);
  at += 46 + n;
}
check('the zip holds the same files', back.size === built.size && [...built].every(([f, b]) => back.get(f)?.equals(b)));
check('...and the same commit gives the same zip', zip(buildPackage(head)).equals(z));

/* --------------------------------------------------------- the comparison */

const TAG = '<script defer src="https://static.itch.io/htmlgame.js" type="text/javascript"></script>';
const pageFor = src => `<div data-iframe="&lt;iframe id=&quot;game_drop&quot; src=&quot;${src}index.html?v=1&quot;&gt;&lt;/iframe&gt;">`;

/* Two sites on one port: /live/ and /html/7/, with the itch.io page at /page. */
async function sites(live, itch, { page, broken } = {}) {
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname, base = `http://127.0.0.1:${server.address().port}`;
    if (p === broken) { res.writeHead(503).end(); return; }
    if (p === '/page') { res.end(page ?? pageFor(`${base}/html/7/`)); return; }
    const m = /^\/(live|html\/7)\/(.*)$/.exec(p);
    const body = m && (m[1] === 'live' ? live : itch).get(m[2]);
    if (!body) { res.writeHead(404).end('no'); return; }
    res.end(m[1] !== 'live' && m[2] === 'index.html' ? Buffer.concat([body, Buffer.from(TAG)]) : body);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await compare({ production: `${base}/live/`, itchPage: `${base}/page` }); }
  finally { server.closeAllConnections(); server.close(); }
}
const but = (f, body) => { const m = new Map(built); if (body === null) m.delete(f); else m.set(f, Buffer.from(body)); return m; };

const same = await sites(built, built);
check('two equal sites are the same, itch.io\'s own script tag aside',
  same.differs.length === 0 && same.commit === head && same.itch === head && same.files === built.size, same.differs.join('; '));
const cases = [
  ['a file missing on itch.io', built, but('js/ship.js', null), 'js/ship.js: itch.io does not have it'],
  ['an old file under the right stamp', built, but('js/online.js', '// old'), 'js/online.js: itch.io has another version'],
  ['a changed page', built, but('index.html', html + '<!-- x -->'), 'index.html: itch.io has another version'],
  ['no stamp on itch.io', built, but(STAMP, null), 'version.json: itch.io does not have it'],
  ['production not serving the commit it names', but('js/game.js', '// other'), built, 'js/game.js: production does not serve that commit']
];
for (const [name, live, itch, want] of cases) {
  const r = await sites(live, itch);
  check(`${name} is different`, r.differs.length === 1 && r.differs[0] === want, r.differs.join('; '));
}
check('production without a commit is an error', /does not name a commit/.test(await throws(() => sites(but(STAMP, stamp('unknown')), built))));
check('an itch.io page without a game is an error', /no playable game/.test(await throws(() => sites(built, built, { page: '<h1>hi</h1>' }))));
check('a site that answers 503 is an error, not a difference', /HTTP 503/.test(await throws(() => sites(built, built, { broken: '/html/7/js/game.js' }))));
check('the game folder is read off the real page\'s markup',
  gameFolder(pageFor('https://html-classic.itch.zone/html/19345672/')) === 'https://html-classic.itch.zone/html/19345672/');

console.log(fails ? `\n${fails} FAILED` : '\nall itch.io package checks passed');
process.exit(fails ? 1 : 0);
