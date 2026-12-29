/* SKYHOOK - the itch.io package and the comparison of the two sites.
 *
 *   PACKAGE     every file the page names is in it, nothing private is, and it
 *               is the commit's own bytes
 *   COMPARISON  "same" only when every file on both sites is that commit's;
 *               a site that does not answer is an error, never "same"
 *   WORKFLOWS   red whenever itch.io was not updated or not checked, and only
 *               main's own code ever runs beside the key
 *
 * The other half of the package proof needs Docker: the `image` job in
 * deploy.yml diffs the package against the folder nginx serves.
 *
 * Pure Node, no browser, no outside network.   Run: node test/itch.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPackage, commitIn, compare, copies, gameFolder, problems, run, stamp, STAMP, unpackAddress, zip } from '../tools/itch.mjs';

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
const policy = new Map(pack).set('privacy.html', Buffer.from('<a href="/">back</a>'));
check('...on the other pages too', problems(policy).some(p => p.startsWith('privacy.html')));

const stray = [...pack.keys()].filter(f => !/^(index\.html|privacy\.html|screenshot\.png|version\.json|js\/[\w.]+\.js|css\/[\w./-]+)$/.test(f));
check('nothing else is in it: no tests, docs, SQL, staging config or server pages', stray.length === 0, stray.join(', '));
check('the config in it is production\'s', !/STAGING|readOnlyScores/.test(pack.get('js/config.js').toString()));

const docker = fs.readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
const more = copies(docker.replace('COPY css/ ./css/', 'COPY css/ ./css/\nCOPY extra.html ./'));
check('a file added to the Dockerfile is picked up with no second list', more.some(([from]) => from === 'extra.html'));
for (const line of ['COPY --chown=1:1 a.html ./', 'COPY *.html ./', 'ADD a.html ./', 'COPY ["a.html", "./"]',
  'COPY LICENSE .', 'COPY LICENSE /src/', 'COPY ./LICENSE ./', 'COPY pages/ .', 'COPY pages/ ./pages', 'COPY ./pages/ ./pages/',
  'COPY ../LICENSE ./', 'COPY pages/ js/ ./', 'COPY a.html b.html ./c', 'copy LICENSE ./', 'COPY staging/ /src/']) {
  check(`a line it cannot read stops the build: ${line}`,
    /cannot read/.test(await throws(() => copies(docker.replace('COPY css/ ./css/', line)))));
}

const clash = { read: f => Buffer.from(f === 'Dockerfile' ? docker.replace('COPY css/ ./css/', 'COPY css/ ./css/\nCOPY LICENSE ./js') : 'x'), list: d => [`${d}a`] };
check('a name that is both a file and a folder stops the build', /both a file and a folder/.test(await throws(() => buildPackage(null, clash))));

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
  const both = [at + 10, local + 8].every(o => z.readUInt16LE(o) === 8) &&                    // deflate
    [at + 24, local + 22].every(o => z.readUInt32LE(o) === body.length) &&
    [at + 16, local + 14].every(o => z.readUInt32LE(o) === zlib.crc32(body));
  if (both) back.set(name, body);
  at += 46 + n;
}
check('the zip holds the same files', back.size === built.size && [...built].every(([f, b]) => back.get(f)?.equals(b)));
check('...and the same commit gives the same zip', zip(buildPackage(head)).equals(z));

/* --------------------------------------------------------- the comparison */

const TAG = '<script defer src="https://static.itch.io/htmlgame.js" type="text/javascript"></script>';
const pageFor = src => `<div data-iframe="&lt;iframe id=&quot;game_drop&quot; src=&quot;${src}index.html?v=1&quot;&gt;&lt;/iframe&gt;">`;

/* What the page has instead, from an upload until somebody has opened it. */
const packedPage = page => `<script>init_HtmlEmbed('#html_embed_1', {"width":960,"load_url":"${page.replaceAll('/', '\\/')}\\/html_url\\/7?sig=a%2Bb%3D","height":640});</script>`;

/* Two sites on one port: /live/ and /html/7/, with the itch.io page at /page.
   `packed` is how often itch.io has to be asked before it has unpacked, or
   what says whether it has yet. */
async function sites(live, itch, { page, broken, tag = TAG, pack, stumble, packed = 0, pause = 10, answer = '{"status":"extracting"}', ask = compare } = {}) {
  const waiting = () => (typeof packed === 'function' ? packed() : packed > 0);
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname, base = `http://127.0.0.1:${server.address().port}`;
    if (p === broken || (p === '/page' && stumble?.())) { res.writeHead(503).end(); return; }
    if (p === '/page/html_url/7' && req.url.endsWith('?sig=a%2Bb%3D')) { if (packed > 0) packed--; res.end(answer); return; }
    if (p === '/page') { res.end(page ?? (waiting() ? packedPage(`${base}/page`) : pageFor(`${base}/html/7/`))); return; }
    const m = /^\/(live|html\/7)\/(.*)$/.exec(p);
    const body = m && (m[1] === 'live' ? live : itch).get(m[2]);
    if (!body) { res.writeHead(404).end('no'); return; }
    res.end(m[1] !== 'live' && m[2] === 'index.html' ? Buffer.concat([body, Buffer.from(tag)]) : body);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await ask({ production: `${base}/live/`, itchPage: `${base}/page`, pack, pause }); }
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
  ['a file missing in production', but('js/ship.js', null), built, 'js/ship.js: production does not have it'],
  ['production not serving the commit it names', but('js/game.js', '// other'), built, 'js/game.js: production does not serve that commit']
];
for (const [name, live, itch, want] of cases) {
  const r = await sites(live, itch);
  check(`${name} is different`, r.differs.length === 1 && r.differs[0] === want, r.differs.join('; '));
}
const other = await sites(built, built, { tag: TAG.replace('static.itch.io', 'static.evil.io') });
check('anything but itch.io\'s own script tag at the end of the page is different',
  other.differs.length === 1 && other.differs[0] === 'index.html: itch.io has another version', other.differs.join('; '));
check('production without a commit is an error', /does not name a commit/.test(await throws(() => sites(but(STAMP, stamp('unknown')), built))));
check('an itch.io page without a game is an error', /no playable game/.test(await throws(() => sites(built, built, { page: '<h1>hi</h1>' }))));
check('a site that answers 503 is an error, not a difference', /HTTP 503/.test(await throws(() => sites(built, built, { broken: '/html/7/js/game.js' }))));
check('the game folder is read off the real page\'s markup',
  gameFolder(pageFor('https://html-classic.itch.zone/html/19345672/')) === 'https://html-classic.itch.zone/html/19345672/');

const fresh = await sites(built, built, { packed: 2 });
check('an upload nobody has opened yet is unpacked first, then compared', fresh.differs.length === 0 && fresh.itch === head, fresh.differs.join('; '));
let since = 0;
const slow = await sites(built, built, { pause: 100, packed: () => Date.now() - (since ||= Date.now()) < 1000 });
check('...with time between the questions', slow.differs.length === 0, slow.differs.join('; '));
const never = await sites(built, built, { packed: Infinity });
check('an upload that never gets unpacked is different', never.differs.join() === 'itch.io has not unpacked the last upload', never.differs.join('; '));
check('an address to ask that does not answer is an error', /HTTP 503/.test(await throws(() => sites(built, built, { packed: 1, broken: '/page/html_url/7' }))));
check('only this game\'s own address on itch.io is asked',
  unpackAddress(packedPage('https://leopechnicki.itch.io/skyhook')) === 'https://leopechnicki.itch.io/skyhook/html_url/7?sig=a%2Bb%3D' &&
  unpackAddress(packedPage('https://evil.example/skyhook')) === null && unpackAddress(pageFor('https://html-classic.itch.zone/html/7/')) === null);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'itch-'));

/* What itch.yml acts on: the exit code, and the commit it is told to send. */
async function exit(args, live, itch, opts) {
  const said = [], { log, error } = console, file = process.env.GITHUB_OUTPUT;
  const out = path.join(tmp, 'commit');
  fs.writeFileSync(out, '');
  Object.assign(console, { log: s => said.push(s), error: s => said.push(s) });
  process.env.GITHUB_OUTPUT = out;
  try { return { code: await sites(live, itch, { ...opts, ask: s => run(args, s) }), said: said.join('\n'), out: fs.readFileSync(out, 'utf8') }; }
  finally {
    Object.assign(console, { log, error });
    if (file === undefined) delete process.env.GITHUB_OUTPUT; else process.env.GITHUB_OUTPUT = file;
  }
}
const old = but('js/online.js', '// old'), says = r => JSON.stringify(r);
const e0 = await exit(['check'], built, built), e1 = await exit(['check'], built, old);
check('check: same is exit 0', e0.code === 0 && /^SAME/m.test(e0.said), says(e0));
check('check: different is exit 1, and names production\'s commit',
  e1.code === 1 && /^DIFFERENT/m.test(e1.said) && !/SAME/.test(e1.said) && e1.out === `commit=${head}\n`, says(e1));
const dud = await exit(['check'], built, built, { packed: Infinity, answer: '{"errors":["bad zip"]}' });
check('check: an upload itch.io cannot unpack is exit 1, so the next run replaces it',
  dud.code === 1 && /cannot unpack the last upload \(bad zip\)/.test(dud.said) && dud.out === `commit=${head}\n`, says(dud));
for (const [name, args, opts] of [['a site that does not answer', ['check'], { broken: '/page' }],
  ['a --wait that is not seconds', ['check', '--wait', '10m'], {}], ['a word it does not know', ['chekc'], {}],
  ['a build of no commit at all', ['build', '--commit', ''], {}]]) {
  const r = await exit(args, built, old, opts);
  check(`${name} is exit 2`, r.code === 2 && /ERROR/.test(r.said), says(r));
}
let asked = 0;
const late = await exit(['check', '--wait', '60'], built, built, { stumble: () => ++asked <= 3 });
check('while it waits, a site that fails once is asked again', late.code === 0 && asked === 4 && /not the same yet \(.*HTTP 503/.test(late.said), says(late));
const shell = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../tools/itch.mjs', import.meta.url)), ...args]).status;
check('...and the shell gets that code', shell('chekc') === 2 && shell('build') === 0);
const lame = await exit(['build'], built, built, { pack: () => { const m = new Map(built); m.delete('js/ship.js'); return m; } });
check('build refuses a package that would not work', lame.code === 2 && /js\/ship\.js/.test(lame.said), says(lame));

/* ----------------------------------------------------------- the workflow
 * Its scripts are run here as they are written, with a stand-in for `node`
 * that exits the way tools/itch.mjs would. */

const yml = f => fs.readFileSync(new URL(`../.github/workflows/${f}`, import.meta.url), 'utf8').replace(/\r/g, '');
const deploy = yml('deploy.yml'), itchYml = yml('itch.yml'), daily = yml('itch-daily.yml');
const stepsOf = file => file.split(/^ {6}- /m).slice(1).map(text => ({
  name: /^name: (.*)$/m.exec(text)?.[1],
  when: /^ {8}if: (.*)$/m.exec(text)?.[1] || '',
  run: (/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(text)?.[1] || /^ {8}run: (.*)$/m.exec(text)?.[1] || '').replace(/^ {10}/gm, '')
}));
const steps = [...stepsOf(itchYml), ...stepsOf(daily).map(s => ({ ...s, name: `daily: ${s.name}` }))];
const order = name => steps.findIndex(s => s.name === name);
const step = name => steps[order(name)] || { when: '', run: 'echo "no such step"' };

const slashed = p => p.replace(/\\/g, '/');
function runStep(name, exit = 0) {
  const out = path.join(tmp, 'out'), sum = path.join(tmp, 'sum');
  fs.writeFileSync(out, ''); fs.writeFileSync(sum, '');
  const r = spawnSync('bash', ['-e', '-c', `node() { return ${exit}; }\n${step(name).run}`],
    { env: { ...process.env, GITHUB_OUTPUT: slashed(out), GITHUB_STEP_SUMMARY: slashed(sum) } });
  return { code: r.status, log: String(r.stdout), out: fs.readFileSync(out, 'utf8'), sum: fs.readFileSync(sum, 'utf8') };
}

check('it follows the deploy workflow by its real name',
  /workflows: \[(.+)\]/.exec(itchYml)?.[1] === /^name: (.+)$/m.exec(deploy)?.[1]);
check('production is built with the commit it reports',
  /run: flyctl deploy --remote-only --build-arg SKYHOOK_COMMIT="\$GITHUB_SHA"\n/.test(deploy));

const differ = "steps.compare.outputs.differs == '1'";
const [eq, ne, unknown] = [0, 1, 2].map(code => runStep('Compare the two sites', code));
check('same: green, and nothing more to do', eq.code === 0 && eq.out === 'differs=0\n', JSON.stringify(eq));
check('different: goes on to the update', ne.code === 0 && ne.out === 'differs=1\n', JSON.stringify(ne));
check('could not tell: red', unknown.code === 1 && /::error/.test(unknown.log) && unknown.out === '', JSON.stringify(unknown));

const noKey = runStep('itch.io was NOT updated, there is no key');
check('no key: red, and it says itch.io was NOT updated and how to fix it',
  noKey.code === 1 && /::error title=itch\.io was NOT updated/.test(noKey.log) &&
  /NOT updated/.test(noKey.sum) && /gh secret set BUTLER_API_KEY/.test(noKey.sum), JSON.stringify(noKey));
check('...whenever the sites differ and the key is missing',
  step('itch.io was NOT updated, there is no key').when === `${differ} && env.HAS_KEY != 'true'` &&
  /HAS_KEY: \$\{\{ secrets\.BUTLER_API_KEY != '' \}\}/.test(itchYml));
check('...before anything is uploaded',
  order('Compare the two sites') >= 0 && order('Compare the two sites') < order('itch.io was NOT updated, there is no key') &&
  order('itch.io was NOT updated, there is no key') < order('Get butler') && order('Get butler') < order('Send it to itch.io'));
check('an upload is always compared again, and red if the page did not follow',
  order('Compare again') > order('Send it to itch.io') && step('Compare again').when === step('Send it to itch.io').when &&
  runStep('Compare again', 0).code === 0 && [1, 2].every(code => runStep('Compare again', code).code === 1));
check('no step is allowed to fail quietly', !/continue-on-error|\|\| true/.test(itchYml + daily));

/* GitHub switches off a workflow file with a schedule after 60 quiet days, so
   the one that does the updating must not have one. */
check('the update has no schedule of its own, the daily check has', !/^  schedule:/m.test(itchYml) && /^  schedule:\n    - cron: /m.test(daily));
check('the daily check always runs, and is red unless the sites are the same', !/^    if:/m.test(daily) &&
  step('daily: Compare the two sites').when === '' && [0, 1, 2].every(code => runStep('daily: Compare the two sites', code).code === (code ? 1 : 0)));

/* Beside the key: main's code, a butler we know, and the commit production serves. */
check('a pull request, from a fork or not, never starts the update',
  /^    if: github\.event_name != 'workflow_run' \|\| github\.event\.workflow_run\.event != 'pull_request'$/m.test(itchYml));
for (const [file, text] of [['itch.yml', itchYml], ['itch-daily.yml', daily]]) {
  check(`${file} runs main's code and nothing else`,
    (text.match(/actions\/checkout/g) || []).length === 1 && /checkout@v4\n        with:\n          ref: main\n/.test(text) &&
    !/head_sha|head_branch|head_ref|git (checkout|switch|fetch)/.test(text));
}
check('butler is checked before it is unpacked',
  /butler\/linux-amd64\/[\d.]+\/archive/.test(step('Get butler').run) &&
  /echo "[0-9a-f]{64}  \$RUNNER_TEMP\/butler\.zip" \| sha256sum -c\n\s*unzip/.test(step('Get butler').run));
check('what is sent is the commit production named',
  /^ {10}COMMIT: \$\{\{ steps\.compare\.outputs\.commit \}\}$/m.test(itchYml) &&
  /build --commit "\$COMMIT" --dir/.test(step('Send it to itch.io').run));
check('a deploy is red unless the live site reports its commit',
  /\[ "\$live" = "\$want" \] \|\| \{ echo "FAIL: [^\n]*exit 1; \}/.test(deploy));
fs.rmSync(tmp, { recursive: true });

console.log(fails ? `\n${fails} FAILED` : '\nall itch.io package checks passed');
process.exit(fails ? 1 : 0);
