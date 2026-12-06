#!/usr/bin/env node
// Load measurement over the latency proxy: how long the tournament app takes to
// show a first screen on a slow link, how many requests that costs, and how
// many requests a viewer makes for one score tap. Run it once on main's binary
// and once on the branch's, then compare the two result files. See README.md.
//
//   node scripts/netfault/measure-load.mjs --label main   --bin /path/to/main/bin/bracket-creator   --out main.json
//   node scripts/netfault/measure-load.mjs --label branch --bin ./bin/bracket-creator                --out branch.json
//   node scripts/netfault/measure-load.mjs --compare main.json branch.json
//
// What it starts, all on 127.0.0.1 and all stopped when it ends:
//   - the app server (--bin) on BASE+1 with a fresh data folder, seeded like seed.sh
//   - lag.py on BASE (browser -> app, HTTP/1.1) and on BASE+3 (browser -> TLS front)
//   - a local TLS front on BASE+2 that speaks HTTP/2 to the browser and plain
//     HTTP/1.1 to the app. The latency sits between the browser and the front,
//     so TLS and HTTP/2 framing cross the slow link exactly as they would behind
//     a real reverse proxy.
// Chromium comes from scripts/e2e (make e2e/deps installs it).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import http2 from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { OPERATOR_DEVICE, PUBLIC_DEVICE } from '../e2e/fixtures/devices.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const E2E_DIR = path.join(HERE, '..', 'e2e');
const LAG_PY = path.join(HERE, 'lag.py');
const PASSWORD = 'testpassword';

// The surfaces whose cold load is counted: a public home, a court page and an operator console
// page. `ready` is the selector whose first appearance is the "first screen";
// it must exist on main and on the branch alike, so it names a stable class and
// never a label that a change reworded.
const SURFACES = {
  home: { path: '/', device: PUBLIC_DEVICE, operator: false, ready: '.vlist-item--comp' },
  court: { path: '/display?court=A', device: PUBLIC_DEVICE, operator: false, ready: '.tvd .msb-row' },
  operator: { path: '/admin/shiaijo/A', device: OPERATOR_DEVICE, operator: true, ready: '.shiaijo__queue' },
};

// The taps a viewer watches: a start, then a mark for each side. Each entry is
// the running score after the tap.
const TAPS = [
  { ipponsA: [], ipponsB: [] },
  { ipponsA: ['M'], ipponsB: [] },
  { ipponsA: ['M'], ipponsB: ['K'] },
  { ipponsA: ['M', 'D'], ipponsB: ['K'] },
];

const HELP = `measure-load.mjs: first-screen time and request counts over the latency proxy

  --label NAME        name this run in the output (default: the binary's folder name)
  --bin PATH          the bracket-creator binary to measure (default: bin/bracket-creator)
  --lag MODE          lag.py mode for the measured loads (default: lag:0.5:0.2:0:0,
                      one way, so about 1 s of round trip)
  --protocols LIST    h1, h2 or h1,h2 (default: h1,h2)
  --surfaces LIST     any of ${Object.keys(SURFACES).join(', ')} (default: all)
  --runs N            loads per cell; the median is reported (default: 3)
  --taps N            score taps the viewer watches, 1 to ${TAPS.length} (default: 3)
  --base-port N       first of four ports the run uses (default: 8190)
  --out FILE          also write the results as JSON
  --compare A B       print two result files side by side and exit
`;

function parseArgs(argv) {
  const o = {
    label: '', bin: 'bin/bracket-creator', lag: 'lag:0.5:0.2:0:0', protocols: ['h1', 'h2'],
    surfaces: Object.keys(SURFACES), runs: 3, taps: 3, basePort: 8190, out: '', compare: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--help' || a === '-h') { process.stdout.write(HELP); process.exit(0); }
    else if (a === '--label') o.label = next();
    else if (a === '--bin') o.bin = next();
    else if (a === '--lag') o.lag = next();
    else if (a === '--protocols') o.protocols = next().split(',');
    else if (a === '--surfaces') o.surfaces = next().split(',');
    else if (a === '--runs') o.runs = Number(next());
    else if (a === '--taps') o.taps = Number(next());
    else if (a === '--base-port') o.basePort = Number(next());
    else if (a === '--out') o.out = next();
    else if (a === '--compare') o.compare = [next(), next()];
    else throw new Error(`unknown argument ${a}\n\n${HELP}`);
  }
  for (const p of o.protocols) if (p !== 'h1' && p !== 'h2') throw new Error(`--protocols: ${p} is not h1 or h2`);
  for (const s of o.surfaces) if (!SURFACES[s]) throw new Error(`--surfaces: ${s} is not one of ${Object.keys(SURFACES).join(', ')}`);
  if (!o.lag.startsWith('lag:')) throw new Error('--lag must be a lag.py mode such as lag:0.5:0.2:0:0');
  if (!(o.runs >= 1) || !(o.taps >= 1 && o.taps <= TAPS.length)) throw new Error('--runs must be 1 or more and --taps 1 to ' + TAPS.length);
  return o;
}

// ---- small helpers --------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mean = (xs) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function waitFor(what, check, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { if (await check()) return; } catch { /* not up yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

// One-way latency base and jitter, in seconds, from a lag.py mode.
function lagSeconds(mode) {
  const [base, jitter] = mode.split(':').slice(1).map(Number);
  return { base: base || 0, jitter: jitter || 0 };
}

// ---- the stack: app, lag proxies, TLS front -------------------------------

const children = [];
function run(cmd, args, opts, logFile) {
  const log = fs.openSync(logFile, 'a');
  const c = spawn(cmd, args, { ...opts, stdio: ['ignore', log, log] });
  children.push(c);
  return c;
}
function stopAll() {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
}

// A throwaway self-signed certificate: the browser is told to ignore it.
function makeCert(dir) {
  const key = path.join(dir, 'front.key');
  const cert = path.join(dir, 'front.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  // The certificate's public key hash, for the browser's launch flag.
  const pub = execFileSync('openssl', ['x509', '-in', cert, '-pubkey', '-noout']);
  const der = execFileSync('openssl', ['pkey', '-pubin', '-outform', 'der'], { input: pub });
  const spki = crypto.createHash('sha256').update(der).digest('base64');
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert), spki };
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'host']);

// HTTP/2 to the browser, HTTP/1.1 to the app. Bytes are passed through as they
// are (the app's own gzip stays), and the event stream is flushed as it comes.
function startTlsFront(port, appPort, tls) {
  const server = http2.createSecureServer({ key: tls.key, cert: tls.cert });
  server.on('request', (req, res) => {
    const headers = { host: req.authority || `127.0.0.1:${port}` };
    for (const [k, v] of Object.entries(req.headers)) if (!k.startsWith(':') && !HOP.has(k)) headers[k] = v;
    const up = http.request({ host: '127.0.0.1', port: appPort, method: req.method, path: req.url, headers }, (ur) => {
      const out = {};
      for (const [k, v] of Object.entries(ur.headers)) if (!HOP.has(k)) out[k] = v;
      res.writeHead(ur.statusCode, out);
      res.flushHeaders();
      ur.pipe(res);
    });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  server.on('sessionError', () => {});
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

async function api(appPort, method, route, body) {
  const r = await fetch(`http://127.0.0.1:${appPort}/api${route}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Tournament-Password': PASSWORD },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${method} ${route}: ${r.status} ${await r.text()}`);
  return r.json().catch(() => null);
}

// The two scenarios of seed.sh, made through the same API: "solo" on court A,
// "duo" on B and C, each drawn, published and started.
async function seed(appPort) {
  await api(appPort, 'POST', '/tournament', { name: 'Load bench', date: '30-11-2026', courts: ['A', 'B', 'C'], password: PASSWORD });
  const comps = [
    { id: 'solo', name: 'One Court', courts: ['A'], numberPrefix: 'S', n: 9, who: 'Solo' },
    { id: 'duo', name: 'Two Courts', courts: ['B', 'C'], numberPrefix: 'D', n: 12, who: 'Duo' },
  ];
  for (const c of comps) {
    await api(appPort, 'POST', '/competitions', {
      id: c.id, name: c.name, kind: 'individual', format: 'mixed', poolSize: 3, poolWinners: 2, roundRobin: true,
      courts: c.courts, startTime: '09:00', date: '30-11-2026', numberPrefix: c.numberPrefix,
    });
    const players = Array.from({ length: c.n }, (_, i) => ({ name: `${c.who} Player ${i + 1}`, dojo: `Dojo ${i % 4}` }));
    await api(appPort, 'POST', `/competitions/${c.id}/participants`, { players });
    for (const step of ['generate-draw', 'publish-draw', 'start']) await api(appPort, 'POST', `/competitions/${c.id}/${step}`, {});
  }
}

async function startStack(opts, work) {
  const [proxyH1, appPort, frontPort, proxyH2] = [0, 1, 2, 3].map((i) => opts.basePort + i);
  const modeFile = path.join(work, 'mode');
  fs.writeFileSync(modeFile, 'ok\n');
  const bin = path.resolve(opts.bin);
  if (!fs.existsSync(bin)) throw new Error(`no binary at ${bin}: build it first (make go/build)`);
  run(bin, ['mobile-app'], { env: { ...process.env, TOURNAMENT_DATA_DIR: path.join(work, 'data'), PORT: String(appPort) } }, path.join(work, 'app.log'));
  await waitFor('the app server', async () => (await fetch(`http://127.0.0.1:${appPort}/api/auth-config`)).ok);
  await seed(appPort);
  run('python3', ['-I', LAG_PY, String(proxyH1), String(appPort), modeFile], {}, path.join(work, 'lag-h1.log'));
  const tls = makeCert(work);
  const front = await startTlsFront(frontPort, appPort, tls);
  run('python3', ['-I', LAG_PY, String(proxyH2), String(frontPort), modeFile], {}, path.join(work, 'lag-h2.log'));
  await waitFor('the proxies', async () => {
    await fetch(`http://127.0.0.1:${proxyH1}/api/auth-config`);
    return true;
  });
  return {
    appPort, modeFile, front, spki: tls.spki,
    origin: { h1: `http://127.0.0.1:${proxyH1}`, h2: `https://127.0.0.1:${proxyH2}` },
  };
}

// ---- one measured load ----------------------------------------------------

// Watches a page's network through CDP: which requests went out, over which
// protocol, how many bytes crossed, and what was answered from the cache. The
// event stream is a request that never ends, so it is counted apart and never
// keeps a load from being "settled".
function watchNetwork(cdp) {
  const reqs = new Map();
  const net = { reqs, lastActivity: Date.now(), inflight: 0, events: [] };
  cdp.on('Network.requestWillBeSent', (e) => {
    const u = new URL(e.request.url);
    const r = { id: e.requestId, path: u.pathname + u.search, type: e.type, cached: false, protocol: '', bytes: 0, done: false };
    if (!reqs.has(e.requestId)) {
      reqs.set(e.requestId, r);
      if (r.type !== 'EventSource') net.inflight += 1;
    }
    net.lastActivity = Date.now();
  });
  cdp.on('Network.responseReceived', (e) => {
    const r = reqs.get(e.requestId);
    if (!r) return;
    r.protocol = e.response.protocol || '';
    r.status = e.response.status;
    if (e.response.fromDiskCache || e.response.fromPrefetchCache) r.cached = true;
  });
  cdp.on('Network.requestServedFromCache', (e) => {
    const r = reqs.get(e.requestId);
    if (r) r.cached = true;
  });
  // What the event stream said, so a tap that costs no request can be told from
  // a tap the viewer never heard.
  cdp.on('Network.eventSourceMessageReceived', (e) => net.events.push(e.eventName || 'message'));
  const finish = (e) => {
    const r = reqs.get(e.requestId);
    if (!r || r.done) return;
    r.done = true;
    r.bytes = e.encodedDataLength || 0;
    if (r.type !== 'EventSource') net.inflight -= 1;
    net.lastActivity = Date.now();
  };
  cdp.on('Network.loadingFinished', finish);
  cdp.on('Network.loadingFailed', finish);
  return net;
}

// The logo is a file in all but its address: /api/branding/ serves the uploaded
// or built-in image, so it counts as static, with the page, the script, the
// stylesheet, the fonts and the favicon.
const isApiCall = (p) => p.startsWith('/api/') && !p.startsWith('/api/branding/');

// The counts of the requests seen so far. "Static" is every request that is not
// an API call: the number of static files a cold load fetches. Requests the browser answered from its cache are listed apart
// and never counted as requests, because they never reach the link.
function tally(net) {
  const t = { requests: 0, static: 0, api: 0, bytes: 0, cacheHits: 0, protocols: new Set(), paths: [] };
  for (const r of net.reqs.values()) {
    if (r.type === 'EventSource') continue;
    if (r.cached) { t.cacheHits += 1; continue; }
    t.requests += 1;
    if (isApiCall(r.path)) t.api += 1; else t.static += 1;
    t.bytes += r.bytes;
    if (r.protocol) t.protocols.add(r.protocol);
    t.paths.push(r.path);
  }
  t.protocols = [...t.protocols].sort().join('+');
  return t;
}

// The load is over when nothing is in flight and nothing has moved for a few
// round trips.
async function settle(net, quietMs, capMs = 120_000) {
  const end = Date.now() + capMs;
  for (;;) {
    if (net.inflight <= 0 && Date.now() - net.lastActivity > quietMs) return;
    if (Date.now() > end) return;
    await sleep(100);
  }
}

async function newContext(browser, surface, origin) {
  const ctx = await browser.newContext({ ...surface.device, baseURL: origin });
  if (surface.operator) {
    await ctx.addInitScript((pw) => {
      try { localStorage.setItem('bc_password', pw); localStorage.setItem('bc_authed', 'true'); } catch { /* no storage */ }
    }, PASSWORD);
  }
  // The first screen: the moment the surface's ready selector first shows,
  // read as performance.now() from the start of the navigation.
  await ctx.addInitScript((sel) => {
    const check = () => {
      if (window.__bcFirstScreen === undefined && document.querySelector(sel)) window.__bcFirstScreen = performance.now();
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true });
    document.addEventListener('DOMContentLoaded', check);
  }, surface.ready);
  return ctx;
}

// Opens the surface in a new page of `ctx` and reads the cell: time to first
// screen, and the requests up to that moment and up to settling.
async function loadOnce(ctx, surface, quietMs) {
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const net = watchNetwork(cdp);
  await page.goto(surface.path, { waitUntil: 'commit', timeout: 120_000 });
  await page.waitForFunction(() => window.__bcFirstScreen !== undefined, null, { timeout: 120_000, polling: 50 });
  const firstScreenMs = await page.evaluate(() => window.__bcFirstScreen);
  const atFirstScreen = tally(net);
  await settle(net, quietMs);
  const settled = tally(net);
  await page.close();
  return {
    firstScreenMs: Math.round(firstScreenMs),
    requestsAtFirstScreen: atFirstScreen.requests,
    requests: settled.requests, static: settled.static, api: settled.api,
    kilobytes: Math.round(settled.bytes / 102.4) / 10,
    cacheHits: settled.cacheHits, protocol: settled.protocols, paths: settled.paths,
  };
}

const NUMBERS = ['firstScreenMs', 'requestsAtFirstScreen', 'requests', 'static', 'api', 'kilobytes', 'cacheHits'];
function summarise(samples) {
  const out = {};
  for (const k of NUMBERS) out[k] = Math.round(median(samples.map((s) => s[k])) * 10) / 10;
  out.protocol = samples[0].protocol;
  out.paths = samples[0].paths;
  out.samples = samples.map((s) => s.firstScreenMs);
  return out;
}

// Cold: a new browser context, so nothing cached and nothing stored. Warm: the
// next load in that same context, as an operator or a spectator coming back.
async function measureSurface(browser, stack, protocol, name, opts, quietMs) {
  const surface = SURFACES[name];
  const cold = [];
  const warm = [];
  for (let i = 0; i < opts.runs; i += 1) {
    const ctx = await newContext(browser, surface, stack.origin[protocol]);
    cold.push(await loadOnce(ctx, surface, quietMs));
    warm.push(await loadOnce(ctx, surface, quietMs));
    await ctx.close();
  }
  return { cold: summarise(cold), warm: summarise(warm) };
}

// A viewer on the home with the event stream open, and the requests it makes
// for each score tap an operator makes (written straight to the app, so the
// operator's own link is not part of the number).
async function measureTaps(browser, stack, protocol, opts, quietMs) {
  const surface = SURFACES.home;
  const ctx = await newContext(browser, surface, stack.origin[protocol]);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  const net = watchNetwork(cdp);
  await page.goto(surface.path, { waitUntil: 'commit', timeout: 120_000 });
  await page.waitForFunction(() => window.__bcFirstScreen !== undefined, null, { timeout: 120_000, polling: 50 });
  await settle(net, quietMs);
  // The first tap is sent only once the event stream has answered, and a round
  // trip later, so no tap is missed for want of a listener.
  await waitFor('the event stream', () => [...net.reqs.values()].some((r) => r.type === 'EventSource' && r.status && !r.done), 120_000);
  await sleep(quietMs);

  const solo = (await (await fetch(`http://127.0.0.1:${stack.appPort}/api/viewer/court/A/matches`)).json()).competitions
    .find((c) => c.config.id === 'solo');
  const match = solo.poolMatches.find((m) => m.court === 'A');
  const perTap = [];
  for (const tap of TAPS.slice(0, opts.taps)) {
    const before = new Set(net.reqs.keys());
    const heard = net.events.length;
    await api(stack.appPort, 'PUT', `/competitions/solo/matches/${encodeURIComponent(match.id)}/score`, {
      sideA: match.sideA, sideB: match.sideB, sideAId: match.sideAId, sideBId: match.sideBId,
      ipponsA: tap.ipponsA, ipponsB: tap.ipponsB, status: 'running', court: match.court,
    });
    // The event takes one way across the link and the refetch a round trip, and
    // the page may hold a refetch back for a moment, so the wait is long.
    await sleep(opts.tapWaitMs);
    await settle(net, quietMs);
    const fresh = { reqs: new Map([...net.reqs].filter(([id]) => !before.has(id))) };
    const t = tally(fresh);
    perTap.push({ requests: t.requests, kilobytes: Math.round(t.bytes / 102.4) / 10, paths: t.paths, events: net.events.slice(heard).filter((n) => n !== 'heartbeat').length });
  }
  await ctx.close();
  // Back to the queue, so the next protocol's taps start from the same match.
  await api(stack.appPort, 'POST', `/competitions/solo/matches/${encodeURIComponent(match.id)}/revert-to-queue`, {});
  return {
    // The mean over the taps: the first tap of a match (its start) can cost more
    // than the marks after it, and a median would hide that.
    requestsPerTap: mean(perTap.map((t) => t.requests)),
    kilobytesPerTap: mean(perTap.map((t) => t.kilobytes)),
    taps: perTap,
  };
}

// ---- output ---------------------------------------------------------------

function row(cells, widths) {
  return cells.map((c, i) => String(c).padEnd(widths[i])).join('  ').trimEnd();
}
function table(header, rows) {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  return [row(header, widths), row(header.map((_, i) => '-'.repeat(widths[i])), widths), ...rows.map((r) => row(r, widths))].join('\n');
}

function report(res) {
  const lines = [`${res.label}: ${res.lag} one way, ${res.runs} runs per cell, median`];
  for (const [proto, cells] of Object.entries(res.protocols)) {
    lines.push('', `${proto === 'h1' ? 'HTTP/1.1' : 'HTTP/2'} (seen on the wire: ${cells.seen})`);
    const rows = [];
    for (const [name, c] of Object.entries(cells.surfaces)) {
      for (const temp of ['cold', 'warm']) {
        const v = c[temp];
        rows.push([name, temp, `${(v.firstScreenMs / 1000).toFixed(1)} s`, v.requestsAtFirstScreen, v.requests, v.static, v.api, v.kilobytes, v.cacheHits]);
      }
    }
    lines.push(table(['surface', 'load', 'first screen', 'reqs by then', 'reqs', 'static', 'api', 'KB', 'cached'], rows));
    if (cells.taps) lines.push(`viewer, per score tap: ${cells.taps.requestsPerTap} requests, ${cells.taps.kilobytesPerTap} KB (${cells.taps.taps.map((t) => t.requests).join(', ')} over ${cells.taps.taps.length} taps; events heard: ${cells.taps.taps.map((t) => t.events).join(', ')})`);
  }
  return lines.join('\n');
}

function compare(a, b) {
  const lines = [`${a.label} -> ${b.label}   (${a.lag} / ${b.lag} one way)`];
  for (const proto of Object.keys(a.protocols)) {
    if (!b.protocols[proto]) continue;
    lines.push('', proto === 'h1' ? 'HTTP/1.1' : 'HTTP/2');
    const rows = [];
    for (const name of Object.keys(a.protocols[proto].surfaces)) {
      for (const temp of ['cold', 'warm']) {
        const x = a.protocols[proto].surfaces[name]?.[temp];
        const y = b.protocols[proto].surfaces[name]?.[temp];
        if (!x || !y) continue;
        rows.push([name, temp,
          `${(x.firstScreenMs / 1000).toFixed(1)} -> ${(y.firstScreenMs / 1000).toFixed(1)} s`,
          `${x.requests} -> ${y.requests}`, `${x.static} -> ${y.static}`, `${x.kilobytes} -> ${y.kilobytes}`]);
      }
    }
    lines.push(table(['surface', 'load', 'first screen', 'reqs', 'static', 'KB'], rows));
    const ta = a.protocols[proto].taps;
    const tb = b.protocols[proto].taps;
    if (ta && tb) lines.push(`viewer, per score tap: ${ta.requestsPerTap} -> ${tb.requestsPerTap} requests, ${ta.kilobytesPerTap} -> ${tb.kilobytesPerTap} KB`);
  }
  return lines.join('\n');
}

// ---- main -----------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.compare) {
    const [a, b] = opts.compare.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    process.stdout.write(`${compare(a, b)}\n`);
    return;
  }
  let chromium;
  try {
    chromium = createRequire(path.join(E2E_DIR, 'package.json'))('playwright').chromium;
  } catch {
    throw new Error('Playwright is not installed: run make e2e/deps first');
  }
  const label = opts.label || path.basename(path.dirname(path.dirname(path.resolve(opts.bin))));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'measure-load-'));
  const { base, jitter } = lagSeconds(opts.lag);
  // A quiet spell of a few round trips marks a load as settled.
  const quietMs = Math.max(1500, Math.round(4 * (base + jitter) * 1000));
  opts.tapWaitMs = Math.max(6000, Math.round(8 * (base + jitter) * 1000));
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  let browser;
  const result = { label, lag: opts.lag, runs: opts.runs, bin: path.resolve(opts.bin), protocols: {} };
  try {
    const stack = await startStack(opts, work);
    // The front's certificate is trusted by its key hash, a launch flag, and
    // never by ignoring certificate errors: a page that got past a certificate
    // error is kept out of the HTTP cache, which would make every HTTP/2 warm
    // load look cold.
    browser = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${stack.spki}`, ...(asRoot ? ['--no-sandbox'] : [])] });
    for (const protocol of opts.protocols) {
      const cells = { surfaces: {}, taps: null, seen: '' };
      const seen = new Set();
      for (const name of opts.surfaces) {
        // Every measured load runs over the slow link (the seeding did not).
        fs.writeFileSync(stack.modeFile, `${opts.lag}\n`);
        process.stderr.write(`${label} ${protocol} ${name}\n`);
        cells.surfaces[name] = await measureSurface(browser, stack, protocol, name, opts, quietMs);
        for (const t of ['cold', 'warm']) for (const p of cells.surfaces[name][t].protocol.split('+')) if (p) seen.add(p);
      }
      if (opts.surfaces.includes('home')) {
        process.stderr.write(`${label} ${protocol} score taps\n`);
        cells.taps = await measureTaps(browser, stack, protocol, opts, quietMs);
      }
      cells.seen = [...seen].sort().join(', ');
      // A cell that claims HTTP/2 and was served over anything else would be a
      // measurement of something other than what it is labelled with.
      const want = protocol === 'h2' ? 'h2' : 'http/1.1';
      if (cells.seen !== want) throw new Error(`${protocol} run saw ${cells.seen || 'no protocol'} on the wire, not ${want}`);
      result.protocols[protocol] = cells;
    }
  } finally {
    if (browser) await browser.close();
    stopAll();
  }
  process.stdout.write(`${report(result)}\n`);
  if (opts.out) {
    fs.writeFileSync(opts.out, `${JSON.stringify(result, null, 2)}\n`);
    process.stderr.write(`wrote ${opts.out}\n`);
  }
  fs.rmSync(work, { recursive: true, force: true });
}

main().then(() => process.exit(0), (e) => {
  stopAll();
  process.stderr.write(`measure-load: ${e.message}\n`);
  process.exit(1);
});
