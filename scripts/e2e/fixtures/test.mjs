// The `test` every journey imports: Playwright's own, plus a server per spec
// file, an operator page whose pointer is verified coarse, and the console
// policy every page of the test is held to.
import { test as base, expect } from '@playwright/test';
import fs from 'node:fs';
import { start, BIN } from '../../screenshots/lib/server.mjs';
import { auditsFor } from './audit.mjs';
import { EXPECT_TIMEOUT_MS } from './devices.mjs';
import { ensureCoarse, isCoarse } from './pointer.mjs';
import { releaseContextCourts, releaseOnClose } from './court-control.mjs';

export { isCoarse };

// ---------------------------------------------------------------- console --
//
// The console policy (operator decision 2026-10-11). Every page of every
// browser context a journey opens is listened to: the default page, and every
// context a spec opens itself with browser.newContext, in a test or in a
// beforeAll hook. A console ERROR or an uncaught page error FAILS the test
// unless it matches CONSOLE_ALLOWLIST; a console WARNING is recorded (an audit
// row when the spec keeps an audit, else a CONSOLE line in the run log) and
// never fails. The check runs when the test ends, never at the first message,
// so a failing journey still leaves its screenshots, audit and trace.
//
// The allowlist is for noise a journey causes ON PURPOSE and nothing else.
// Each entry names the message as narrowly as it can, with one line saying
// which scenario makes it. An error that looks like the app's own fault is
// never added here: it is left failing for a person to decide. An entry's
// fields, all of which must match:
//
//   text        the message, as the browser or the app logs it
//   url         where it came from (a failed request's URL, or the script)
//   code        the app's refusal code in the failed /api answer's body; with
//               codeUnreadable, an answer whose body could not be read because
//               its page closed first stands in for the code, the rest still
//               matching (a body missing for any other reason, a timeout or a
//               failed read on a page still open, never does)
//   codeField   which field of the body holds that code: `error` (the
//               default, the sentence most refusals carry) or `code`, for an
//               answer whose `error` sentence is shared with other refusals
//   request     which request was refused (method and body), for an entry that
//               is about one kind of write only
//   whileOffline  only while the page's context is offline (or just back)
// Where a console message from the app's own code comes from: one of the two
// bundles (make frontend/build), served under /dist/<build hash>/
// (index_meta.go withAssetPrefix). A module's code no longer has a URL of its
// own, so an entry names the bundle the module ships in (the operator's
// screens only in the operator bundle; app.jsx and the viewer code in both)
// and stays narrow by its message.
const OPERATOR_BUNDLE = /\/dist\/(?:[0-9a-f]+\/)?bundle_operator\.js$/;
const ANY_BUNDLE = /\/dist\/(?:[0-9a-f]+\/)?bundle_(?:viewer|operator)\.js$/;

const CONSOLE_ALLOWLIST = [
  {
    reason: 'A journey takes the device offline on purpose (clumsy interrupt "offline", the offline-finish journeys); the browser logs each /api request it could not send.',
    text: /^Failed to load resource: net::ERR_INTERNET_DISCONNECTED$/,
    url: /\/api\//,
    whileOffline: true,
  },
  {
    reason: 'The court console logs its queue refresh failing while the journey has the device offline (fetchCourtMatches in api_client_competitions.jsx, logged by refreshCourt in admin_shiaijo.jsx); it refreshes again once back online.',
    text: /^Failed to fetch court matches TypeError: Failed to fetch\b/,
    url: OPERATOR_BUNDLE,
    whileOffline: true,
  },
  {
    reason: 'A start or reopen the app sends through the server\'s gate and shows refused (toast, row notice, court-busy panel, reopen error): the shiaijo is running another bout, a competitor is fighting elsewhere or barred by a withdrawal, or the knockout match it feeds is being fought. A start is a /score write with status "running"; any other /score write refused this way is a real error.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/competitions\/[^/]+\/matches\/[^/]+\/(score|reopen)$/,
    code: /^(court_busy|ineligible_competitor|downstream_knockout_running)$/,
    codeUnreadable: true,
    request: (r) => !!r && (/\/reopen$/.test(r.url) || writeStatus(r.postData) === 'running'),
  },
  {
    reason: 'The server refuses a start before anything is sent back: a competitor fighting elsewhere or barred, the match no longer waiting in the queue, or on another court; the operator sees the reason on the picked match.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/competitions\/[^/]+\/matches\/[^/]+\/start-check\?/,
    code: /^(ineligible_competitor|match_not_scheduled|match_on_other_court)$/,
    codeUnreadable: true,
  },
  {
    reason: 'The organiser edits a competitor to the same name AND dojo as another one on the roster (organiser-roster journey): the server refuses the participant PUT and the Edit dialog shows its message. Same name in another dojo is not refused.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/competitions\/[^/]+\/participants\/[^/]+$/,
    code: /^a participant with the same name and dojo already exists$/,
    request: (r) => !!r && r.method === 'PUT',
  },
  {
    reason: 'The operator corrects a result of a league that has finished (league journeys, finished-corrections), or gives a winner to a drawn tie-breaker the recorded lots decide (league-individual, both-barred): the server warns first, refusing the score write with league_finished or lots_replaced, and the page asks to confirm the change, then sends it again with the confirmation.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/competitions\/[^/]+\/matches\/[^/]+\/score$/,
    code: /^(league_finished|lots_replaced)$/,
    codeUnreadable: true,
    request: (r) => !!r && r.method === 'PUT',
  },
  {
    reason: 'A public page logs its tournament reload failing while the journey has the phone offline (the self-run offline journeys; load in app.jsx, which keeps the last good data and lets the connection indicator report the outage); it reloads again once back online.',
    text: /^Failed to load tournament TypeError: Failed to fetch\b/,
    url: ANY_BUNDLE,
    whileOffline: true,
  },
  {
    reason: 'A public page logs its tournament refetch failing while the journey has the phone offline (the self-run offline journeys; the refetch gate\'s onError in app.jsx, which keeps the last good data); it refetches again once back online.',
    text: /^Tournament refresh failed: TypeError: Failed to fetch\b/,
    url: ANY_BUNDLE,
    whileOffline: true,
  },
  {
    reason: 'A competition page logs its refetch gates failing while the journey has the tablet offline (concurrent-taps case i, the Scores page finishing offline; the onError of the details and list gates in admin.jsx, which keep the last good data); they refetch again once back online.',
    text: /^Failed to refresh competition(?:s| details) TypeError: Failed to fetch\b/,
    url: OPERATOR_BUNDLE,
    whileOffline: true,
  },
  {
    reason: 'Every court console that showed a match as called withdraws its announcement once the match starts, and Undo call after a server restart withdraws one the server has forgotten (called-match, two-tabs): the one that finds it gone is answered 404, which the app reads as withdrawn (deleteAnnouncement in api_client_tournament.jsx).',
    text: /^Failed to load resource: the server responded with a status of 404 \(Not Found\)$/,
    url: /\/api\/announcements\/[0-9a-f-]{36}$/,
    code: /^Announcement not found$/,
    codeUnreadable: true,
    request: (r) => !!r && r.method === 'DELETE',
  },
  // The self-run public journey (self-run-public.public.spec.mjs) makes these
  // refusals on purpose. A refused tap is a 200 per event and logs nothing.
  {
    reason: 'Two phones on a self-run match: phone A, offline, finishes a match phone B then finishes first, and the server refuses A\'s finishing write when it comes back online (409 result_finalized). Only a completed write over a finished match; any other /score write refused this way is a real error.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/competitions\/[^/]+\/matches\/[^/]+\/score$/,
    code: /^result_finalized$/,
    request: (r) => !!r && r.method === 'PUT' && writeStatus(r.postData) === 'completed',
  },
  {
    reason: 'The self-run registration link of a TEAM competition (the self-run registration rule): the page asks for the registration form of a competition whose teams the organiser enters, and the server answers 404 team_competition on both the GET and the POST. Matched on the body\'s `code`, since its `error` sentence is also what the other 404 branches of the registration routes answer.',
    text: /^Failed to load resource: the server responded with a status of 404 \(Not Found\)$/,
    url: /\/api\/register\/competitions\/[^/]+$/,
    code: /^team_competition$/,
    codeField: 'code',
  },
  {
    reason: 'The self-run registration link after the draw (the self-run registration rule): registering for a competition whose draw exists is refused 409 and the page says registration is closed.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/register\/competitions\/[^/]+$/,
    code: /^registration is closed for this competition$/,
    request: (r) => !!r && r.method === 'POST',
  },
  {
    reason: 'A competitor saves the lineup of a self-run team match that has finished from the public score sheet (the self-run lineup rule): the participant\'s write is refused 409 result_finalized and the sheet tells them to ask the organizer.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/competitions\/[^/]+\/teams\/[^/]+\/match-lineups\/[^/]+$/,
    code: /^result_finalized$/,
    request: (r) => !!r && r.method === 'PUT',
  },
  {
    reason: 'A competitor renames a team member who already has a name from the public score sheet (the self-run lineup rule): refused 409 member_already_named, which only the organiser changes.',
    text: /^Failed to load resource: the server responded with a status of 409 \(Conflict\)$/,
    url: /\/api\/competitions\/[^/]+\/teams\/[^/]+\/members\/[^/]+$/,
    code: /^member_already_named$/,
    request: (r) => !!r && r.method === 'PUT',
  },
];

// A string field (`error` unless a rule names another) of a refusal body; read
// with a pattern, since the body is kept only in part.
const refusalCode = (body, field = 'error') => (new RegExp(`"${field}"\\s*:\\s*"([^"]+)"`).exec(body || '') || [])[1] || null;
// The `status` a score write carries (its postData is JSON), or null.
const writeStatus = (postData) => {
  try {
    return JSON.parse(postData || '').status ?? null;
  } catch {
    return null;
  }
};
// The page was closed when the answer's body was read: the one reason a body may
// be missing and an entry with codeUnreadable still stand on the answer's status,
// URL and request.
const closedBeforeBody = (e) => e.body === null && e.bodyMissing === 'page-closed' && !!e.request;
const allowed = (e) => e.kind === 'console' && CONSOLE_ALLOWLIST.find((r) => r.text.test(e.text)
  && (!r.url || r.url.test(e.url || ''))
  && (!r.code || r.code.test(refusalCode(e.body, r.codeField) || '') || (r.codeUnreadable && closedBeforeBody(e)))
  && (!r.request || r.request(e.request))
  && (!r.whileOffline || e.offline));

// One collector per worker. Pages report into `pending`, and each test's
// policy fixture drains it when the test ends: what a beforeAll hook's pages
// said lands in the first test of the file, marked as such. Two facts are kept
// beside each message so an allowlist entry can be narrow: whether the page's
// context was offline when it was logged (a journey's setOffline, or the
// moment after it came back, while the requests sent offline still fail), and,
// for the browser's "Failed to load resource" line, the /api answer it refers
// to (status and the start of its body, where the app's refusal code is).
const OFFLINE_GRACE_MS = 3_000;
// The longest drain() waits for a refused answer's body (a page that closed
// meanwhile never delivers it; the entry then carries no body). The expect
// timeout, so a body slow under load is waited for as long as an assertion is.
const BODY_WAIT_MS = EXPECT_TIMEOUT_MS;
const ALLOWED_UNREAD_REASON = 'allowed: page closed before the refusal\'s code could be read';
// How far apart a "Failed to load resource" line and its answer may be.
const PAIR_WINDOW_MS = 5_000;
function consoleCollector() {
  const pending = [];
  const failed = []; // { url, status, body, at }
  const seen = new WeakSet();
  const offline = new WeakMap(); // context -> { now, until }
  const wasOffline = (ctx) => {
    const o = offline.get(ctx);
    return !!o && (o.now || Date.now() <= o.until);
  };
  const attachPage = (page) => {
    if (seen.has(page)) return;
    seen.add(page);
    const pageUrl = () => { try { return page.url(); } catch { return null; } };
    const ctx = page.context();
    // page.isClosed() can still read false while the close is in progress, so
    // the close event is recorded too.
    let closed = false;
    page.on('close', () => { closed = true; });
    page.on('console', (msg) => {
      const type = msg.type();
      if (type !== 'error' && type !== 'warning') return;
      const loc = msg.location() || {};
      pending.push({ kind: 'console', type, text: msg.text(), url: loc.url || null, line: loc.lineNumber ?? null,
        page: pageUrl(), offline: wasOffline(ctx), at: Date.now() });
    });
    page.on('pageerror', (err) => {
      pending.push({ kind: 'pageerror', type: 'error', text: err.message, stack: err.stack || null, page: pageUrl(),
        offline: wasOffline(ctx), at: Date.now() });
    });
    page.on('response', (res) => {
      if (res.status() < 400 || !/\/api\//.test(res.url())) return;
      // Recorded at once, with the body still pending: the console line for
      // this answer can reach drain() before the body has been read, and an
      // answer that is not in the list yet would read as "no answer".
      const at = Date.now();
      // Why the body is missing, when it is: the page was closed when the read
      // failed, the read failed on a page still open (a reload, a navigation),
      // or it did not arrive in BODY_WAIT_MS.
      const entry = { url: res.url(), status: res.status(), method: res.request().method(), postData: res.request().postData(), bodyMissing: null, at };
      let timer;
      entry.body = Promise.race([
        res.text().then((t) => t.slice(0, 1000), (err) => {
          const gone = closed || page.isClosed() || /(?:target|page|context|browser).*closed/i.test(String(err && err.message));
          entry.bodyMissing = gone ? 'page-closed' : 'read-failed';
          return null;
        }),
        new Promise((done) => { timer = setTimeout(() => { entry.bodyMissing = 'timeout'; done(null); }, BODY_WAIT_MS); }),
      ]).finally(() => clearTimeout(timer));
      failed.push(entry);
    });
  };
  const attachContext = (ctx) => {
    if (seen.has(ctx)) return;
    seen.add(ctx);
    const setOffline = ctx.setOffline;
    ctx.setOffline = async (on) => {
      offline.set(ctx, { now: !!on, until: on ? Infinity : Date.now() + OFFLINE_GRACE_MS });
      await setOffline.call(ctx, on);
      if (!on) offline.set(ctx, { now: false, until: Date.now() + OFFLINE_GRACE_MS });
    };
    ctx.on('page', attachPage);
    for (const p of ctx.pages()) attachPage(p);
  };
  // The answer a "Failed to load resource" line is about: the same URL,
  // answered within a few seconds of it. Lines and answers pair one to one in
  // arrival order (per URL, first line takes the first answer), so a second
  // answer of another code can never be read as the first line's.
  const drain = async () => {
    // Both lists are taken at once, so a line and the answer it is about are
    // always in the same drain.
    const unclaimed = failed.splice(0, failed.length);
    const lines = pending.splice(0, pending.length);
    // Every pending body is awaited before any line is paired, so pairing
    // never depends on which of the line and the body arrived first.
    await Promise.all(unclaimed.map(async (f) => { f.body = await f.body; }));
    const out = lines.map((e) => {
      if (e.kind !== 'console' || !e.url || !/^Failed to load resource/.test(e.text)) return e;
      const i = unclaimed.findIndex((f) => f.url === e.url && Math.abs(f.at - e.at) < PAIR_WINDOW_MS);
      if (i < 0) return e;
      const [answer] = unclaimed.splice(i, 1);
      return { ...e, status: answer.status, body: answer.body, bodyMissing: answer.bodyMissing, request: { url: answer.url, method: answer.method, postData: answer.postData } };
    });
    // An answer no line claimed may still be claimed by one that has not
    // arrived: the 409 landing at the end of one test, its console line in the
    // next test's drain. Keep the ones young enough to pair, in order and
    // ahead of anything recorded meanwhile; drop the older ones.
    const now = Date.now();
    failed.unshift(...unclaimed.filter((f) => now - f.at < PAIR_WINDOW_MS));
    return out;
  };
  return { attachPage, attachContext, drain, late: [], file: null };
}

const describeEntry = (e) => `${e.kind === 'pageerror' ? 'uncaught page error' : `console ${e.type}`} on ${e.page || '(no page)'}: ${e.text}${e.url ? ` (from ${e.url}${e.line != null ? `:${e.line}` : ''})` : ''}`;

// Report what file `c.file` logged after its last test (its afterAll hooks).
// Errors not on the allowlist are kept in c.late, which fails the run when the
// worker ends.
async function settleLate(c) {
  for (const e of await c.drain()) {
    const phase = `after the last test of ${c.file} (an afterAll hook)`;
    console.log(`CONSOLE ${JSON.stringify({ phase, ...e })}`);
    if (e.type === 'error' && !allowed(e)) c.late.push({ ...e, file: c.file });
  }
}

// A spec file whose server needs extra command-line arguments or environment
// (the locked-mode spec) declares them once, at load, for its own file:
// `serverOptionsFor(fileURLToPath(import.meta.url), () => ({ args, env }))`.
// A function is called when the file's server is started, so what it needs (a
// hash made by the built binary) is made then and not while the suite loads.
// A file that declares nothing starts the server it always did.
const fileServerOptions = new Map();
export const serverOptionsFor = (file, options) => { fileServerOptions.set(file, options); };

export const test = base.extend({
  // One mobile-app server per SPEC FILE, on a free port and a throwaway
  // TOURNAMENT_DATA_DIR, started and stopped by scripts/screenshots'
  // server.mjs (SIGTERM then SIGKILL by PID). Playwright hands a worker one
  // file after another, so a worker-scoped server would greet the second file
  // with the first file's tournament; this fixture keeps at most one server,
  // and `serverForFile(file)` stops it and starts a fresh one when the file
  // changes. Tests in a file share theirs, so a spec that seeds once and walks
  // several tests declares test.describe.configure({ mode: 'serial' }). A
  // beforeAll hook (worker scope) asks for it with its own testInfo.file.
  serverForFile: [async ({ consoleCollector: c }, use) => {
    let current = null; // { file, server }
    const forFile = async (file) => {
      if (current && current.file === file) return current.server;
      if (current) {
        const old = current;
        current = null;
        await old.server.stop();
        // Whatever the previous file's afterAll hooks logged is still pending:
        // settle it as theirs, not as the first test of this file's.
        await settleLate(c);
      }
      c.file = file;
      let server;
      try {
        const declared = fileServerOptions.get(file);
        server = await start('mobile', typeof declared === 'function' ? declared() : declared);
      } catch (err) {
        throw new Error(`${err.message}${fs.existsSync(BIN) ? '' : '\n(make e2e builds the binary before it runs the suite)'}`);
      }
      current = { file, server };
      return server;
    };
    // The server of `file` when one is running, else null: asks, never starts.
    forFile.runningFor = (file) => (current && current.file === file ? current.server : null);
    try {
      await use(forFile);
    } finally {
      if (current) await current.server.stop();
    }
  }, { scope: 'worker' }],

  // The console policy's collector (above). What is still pending when a file
  // ends (its server is replaced) or the worker ends came from that file's
  // afterAll hooks, after its last test's check: settleLate reports it under
  // that file, and an error fails the run when the worker ends.
  consoleCollector: [async ({}, use) => {
    const c = consoleCollector();
    await use(c);
    await settleLate(c);
    if (c.late.length) {
      throw new Error(`console policy: ${c.late.length} error(s) after the last test of a file (an afterAll hook):\n${c.late.map((e) => `[${e.file}] ${describeEntry(e)}`).join('\n')}`);
    }
  }, { scope: 'worker' }],

  // Every context made through this browser, a spec's own browser.newContext
  // (and browser.newPage, which goes through it) as well as the default
  // `context` fixture's, is attached to the collector.
  browser: [async ({ browser, consoleCollector: c }, use) => {
    const newContext = browser.newContext;
    browser.newContext = async (...args) => {
      const ctx = await newContext.apply(browser, args);
      c.attachContext(ctx);
      // Closing it, or one of its pages, gives back the shiaijo its court
      // consoles run, as closing a tab does (fixtures/court-control.mjs).
      return releaseOnClose(ctx);
    };
    try {
      await use(browser);
    } finally {
      browser.newContext = newContext;
    }
  }, { scope: 'worker' }],

  // The default context goes through browser.newContext today; attached here
  // as well so the policy does not depend on how Playwright builds it.
  // Playwright closes it after the test without a pagehide, so the shiaijo its
  // court consoles run are given back first (fixtures/court-control.mjs), as
  // a closing tab gives them back: the next test of the file, another tablet,
  // takes one still in the server's grace with Take control (openShiaijo).
  context: async ({ context, consoleCollector: c }, use) => {
    c.attachContext(context);
    releaseOnClose(context);
    await use(context);
    await releaseContextCourts(context).catch(() => {});
  },

  // The check, at the end of every test (auto, so no journey has to ask).
  // It asks for serverLog only for ORDER: a fixture is torn down before the
  // ones it depends on, so this check throws first (failing the test) and
  // serverLog then looks at a failed status and attaches server.log.
  consolePolicy: [async ({ consoleCollector: c, serverLog }, use, testInfo) => {
    const startedAt = Date.now();
    await use();
    const entries = (await c.drain()).map((e) => (e.at < startedAt ? { ...e, phase: 'before this test (a beforeAll hook or the previous test\'s open pages)' } : e));
    if (!entries.length) return;
    await testInfo.attach('console.json', { body: JSON.stringify(entries, null, 2), contentType: 'application/json' });
    const audits = auditsFor(testInfo.file);
    for (const e of entries.filter((x) => x.type === 'warning')) {
      const row = { journey: 'console', test: testInfo.title, ...e };
      if (audits.length) for (const a of audits) a.record(row);
      else console.log(`CONSOLE ${JSON.stringify(row)}`);
      testInfo.annotations.push({ type: 'console-warning', description: describeEntry(e) });
    }
    const errors = entries.filter((e) => e.type === 'error');
    for (const e of errors) {
      const rule = allowed(e);
      // An entry let through for want of a body says so, in place of the
      // matched-code reason: nobody checked the code.
      const unread = rule && rule.code && !rule.code.test(refusalCode(e.body, rule.codeField) || '');
      if (unread) testInfo.annotations.push({ type: 'console-allowed-unread', description: describeEntry(e) });
      console.log(`CONSOLE ${JSON.stringify({ test: testInfo.title, allowed: rule ? (unread ? ALLOWED_UNREAD_REASON : rule.reason) : null, ...e })}`);
    }
    const bad = errors.filter((e) => !allowed(e));
    if (bad.length) {
      throw new Error(`console policy: ${bad.length} console error(s) not on CONSOLE_ALLOWLIST (fixtures/test.mjs):\n${bad.map(describeEntry).join('\n')}`);
    }
  }, { auto: true }],

  // A failing test carries its file's server output as server.log, whether or
  // not the test asked for `server` (a spec whose beforeAll starts the server
  // and whose tests drive their own devices never does). Auto, but it only
  // looks: it starts nothing, and a test in a file with no server running
  // attaches nothing.
  serverLog: [async ({ serverForFile }, use, testInfo) => {
    await use();
    const server = serverForFile.runningFor(testInfo.file);
    if (server && testInfo.status !== testInfo.expectedStatus) {
      await testInfo.attach('server.log', { body: server.logTail(), contentType: 'text/plain' });
    }
  }, { auto: true }],

  // The server of the file this test is in.
  server: async ({ serverForFile }, use, testInfo) => {
    await use(await serverForFile(testInfo.file));
  },

  // Every journey navigates by path; the host is the file's server.
  baseURL: async ({ server }, use) => {
    await use(server.base);
  },

  // The operator project's page must really have a coarse pointer. hasTouch +
  // isMobile (fixtures/devices.mjs) is what provides it today, measured. If
  // that ever stops holding, turn on CDP touch emulation in place
  // (ensureCoarse, which fails loudly if even that does not do it).
  page: async ({ page, consoleCollector: c }, use, testInfo) => {
    c.attachPage(page);
    if (testInfo.project.name === 'operator') {
      const { coarseLost, restoredBy } = await ensureCoarse(page);
      if (coarseLost) testInfo.annotations.push({ type: 'coarse-pointer', description: restoredBy });
    }
    await use(page);
  },
});

export { expect };
