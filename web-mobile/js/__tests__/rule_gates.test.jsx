// The rule gates (web-mobile/check-competitor-search.mjs,
// check-write-result.mjs and check-request-headers.mjs) fail the build when a
// call site re-derives a rule its owner module states. Until this file the
// first two had no test of their own, and that is how the accessor form of
// the competitor-number test -- `numberOf(p).startsWith(q)`, the very shape
// the rule forbids, read through the accessor the identity leaf provides --
// walked past a regex that policed the raw `.number` field alone.
//
// Each gate exports its FORBIDDEN rules and runs only as the entry script, so
// importing one here executes nothing. The scanning mechanics live in
// check-helpers.mjs, shared by all of them, and are pinned here too: a gate
// that reports the wrong line sends the reader to prose, and a comment stripper
// that hides code hides violations.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripComments, scanSource, scanWholeFile } from '../../check-helpers.mjs';
import { FORBIDDEN as NUMBER_RULES } from '../../check-competitor-search.mjs';
import { FORBIDDEN as WRITE_RULES, PARSER_FILES } from '../../check-write-result.mjs';
import {
  FORBIDDEN as HEADER_RULES, OWNER as HEADER_OWNER, ALLOWED as HEADER_ALLOWED,
  findViolations as findHeaderViolations, scanFile as scanHeaderFile,
} from '../../check-request-headers.mjs';
import { GO_RULES, JS_RULES, rulesFor, isSkipped, scanText } from '../../check-no-disable-comments.mjs';

// The three default-win rules (WRITE_RULES[2], [3] and [4]) are the ones
// findViolations scans WHOLE-FILE (scanWholeFile), not line by line: see
// check-write-result.mjs's WHOLE_FILE_RULE_INDICES. Tests below that exercise
// a cross-line shape use scanWholeFile directly with just these three, rather
// than scanSource with the full WRITE_RULES array, since scanSource cannot
// see across a line break by construction.
const DEFAULT_WIN_RULES = [WRITE_RULES[2], WRITE_RULES[3], WRITE_RULES[4]];

// The shared Go/JS table of default-win cases (bc-cse): Go half is
// TestDefaultWinMatches (internal/mobileapp/prose_no_default_win_test.go),
// which reads the same file, so the two engines agree case for case rather
// than drifting apart under two hand-copied lists.
const DEFAULT_WIN_TABLE = JSON.parse(readFileSync(
  resolve(__dirname, '..', '..', '..', 'internal', 'mobileapp', 'testdata', 'default_win_cases.json'), 'utf8',
)).cases;

const lines = (src) => src.split('\n').length;

describe('stripComments keeps every line where it was', () => {
  it('a block comment becomes its own newlines, not nothing', () => {
    const src = 'a\n/* one\n   two\n   three */\nb\n';
    const out = stripComments(src);
    expect(lines(out)).toBe(lines(src));
    expect(out.split('\n')[4]).toBe('b');
  });

  it('a line comment under blank lines does not take the blanks with it', () => {
    // The old ^\s* under the m flag swallowed the blank lines ABOVE a comment.
    const src = 'a\n\n\n// note\nb\n';
    const out = stripComments(src);
    expect(lines(out)).toBe(lines(src));
    expect(out.split('\n')[4]).toBe('b');
  });

  it('a "/*" inside a line comment opens no phantom block', () => {
    // Block-first stripping read the "/*" in a route glob as a block opener
    // and swallowed everything to the next "*/" -- code the gate never saw.
    const src = '// serves /api/competitions/:id/*\nconst hit = p.number.includes(q);\n// close */\n';
    const out = stripComments(src);
    expect(out.split('\n')[1]).toBe('const hit = p.number.includes(q);');
  });

  it('a trailing comment goes, a URL in code stays', () => {
    // The comment becomes spaces, so the line keeps its length.
    expect(stripComments('x = 1; // .includes(\n')).toBe(`x = 1; ${' '.repeat(13)}\n`);
    expect(stripComments('u = "https://k.example/x";\n')).toBe('u = "https://k.example/x";\n');
  });

  it('a URL in JSX text hides no code after it', () => {
    const src = '<a>https://example.org</a>{res.applied === false && <X/>}\n';
    expect(stripComments(src)).toBe(src);
  });
});

describe('scanSource reports the real line', () => {
  it('a hit after a multi-line block comment is numbered from the file', () => {
    const src = '/* a\n b\n c */\nconst x = 1;\nconst hit = p.number.includes(q);\n';
    const hits = scanSource(src, NUMBER_RULES);
    expect(hits.map((h) => h.line)).toEqual([5]);
  });
});

describe('the competitor-number rule catches every spelling of the test', () => {
  const trips = (line) => scanSource(line + '\n', NUMBER_RULES).length === 1;

  it('the raw field, as the three surfaces originally drifted', () => {
    expect(trips('(p.number || "").toLowerCase().includes(q)')).toBe(true);
    expect(trips('String(p.number || "").toLowerCase().startsWith(q)')).toBe(true);
  });

  it('the accessors, which the first regex missed', () => {
    expect(trips('numberOf(p).startsWith(q)')).toBe(true);
    expect(trips('numberOf(p).toLowerCase().includes(q)')).toBe(true);
    // The draw-selecting arm reads the prefix; re-deriving it is the same drift.
    expect(trips('prefixOf(p).toLowerCase().startsWith(q)')).toBe(true);
  });

  it('but not asking the owner, and not the exact identity compare', () => {
    expect(trips('matchesCompetitorNumber(p, q)')).toBe(false);
    expect(trips('competitorMatchesQuery(p, q)')).toBe(false);
    // The permalink compares a machine-generated number whole; that is the
    // identity read the accessor exists for.
    expect(trips('numberOf(p) === q')).toBe(false);
  });
});

describe('the request-header rule (bc-dclk FR15): one owner names the tournament on every request', () => {
  const trips = (line) => scanSource(line + '\n', HEADER_RULES).length === 1;

  it('a hand-built password, tournament id or confirmation header trips, in any quote or case', () => {
    expect(trips("const headers = { 'X-Tournament-Password': password };")).toBe(true);
    expect(trips('headers["X-Tournament-Id"] = id;')).toBe(true);
    expect(trips("headers['X-Confirm-Password'] = typed;")).toBe(true);
    expect(trips('fetch(url, { headers: { [`x-tournament-password`]: pw } })')).toBe(true);
  });

  it('asking the owner does not trip, and neither does prose in a comment', () => {
    expect(trips('const headers = requestHeaders({ password, json: true });')).toBe(false);
    expect(trips('// sends X-Tournament-Password through requestHeaders')).toBe(false);
    // The reveal keys are a read's own credential, not one of the three.
    expect(trips("headers['X-Reveal-Key'] = keys;")).toBe(false);
  });

  it('the launcher page is the only file left out', () => {
    expect(HEADER_OWNER).toBe('api_client_requests.jsx');
    expect([...HEADER_ALLOWED]).toEqual(['launch_api.jsx']);
  });

  // The owner's file was left out whole, and two of its own requests (the
  // printed address's) built their headers by hand with no tournament id.
  it("the owner's file is scanned too: only its two functions may name the headers", () => {
    const src = [
      'export function requestHeaders({ password } = {}) {',
      "    return { 'X-Tournament-Password': password };",
      '}',
      'function sentPassword(headers) {',
      "    return headers['X-Tournament-Password'];",
      '}',
      'async function other(password) {',
      "    return fetch('/api/x', { headers: { 'X-Tournament-Password': password } });",
      '}',
      '',
    ].join('\n');
    expect(scanHeaderFile(HEADER_OWNER, src).map((h) => h.line)).toEqual([8]);
    // Any other file naming one inside a function of that name is no owner.
    expect(scanHeaderFile('other.jsx', src).map((h) => h.line)).toEqual([2, 5, 8]);
    expect(scanHeaderFile('launch_api.jsx', src)).toEqual([]);
  });

  it('the tree passes it as it stands', () => {
    expect(findHeaderViolations()).toEqual([]);
  });
});

describe('the write-result rule is importable without running the gate', () => {
  it('still names both spellings of the drift', () => {
    const trips = (line) => scanSource(line + '\n', WRITE_RULES).length === 1;
    expect(trips('if (res.applied === false) return;')).toBe(true);
    expect(trips('window.writeDidNotLand(res)')).toBe(true);
    expect(trips('window.writeWasRefused(res)')).toBe(true);
    expect(trips('window.writeRetryable(res)')).toBe(true);
    // The held-write copy (bc-offl): a script-tagged surface reaching for it
    // off window would render "undefined" where the notice belongs.
    expect(trips('<span>{window.QUEUED_NOTICE}</span>')).toBe(true);
    expect(trips('window.heldWritesText(status, counts)')).toBe(true);
    expect(trips('window.queuedWritesNoun(1, 1)')).toBe(true);
    // bc-mrgc: the kept-in-history copy and the partial-apply predicates.
    expect(trips('window.writePartlyHeld(res)')).toBe(true);
    expect(trips('window.writeHeldGroups(res)')).toBe(true);
    expect(trips('<span>{window.SUPERSEDED_LEAD}</span>')).toBe(true);
    expect(trips('window.supersededAlertText(1, true)')).toBe(true);
    // Whether a queued write reached browser storage decides what its notice
    // may promise: asked through queuedNotice, never compared by hand.
    expect(trips('if (res.persisted === false) warn();')).toBe(true);
    expect(trips('<span>{window.queuedNotice(res)}</span>')).toBe(true);
    expect(trips('<span>{window.QUEUED_UNSAVED_NOTICE}</span>')).toBe(true);
    expect(trips('<span>{queuedNotice(pendingWrite)}</span>')).toBe(false);
    // The closed-match reading: a held change and a later change moved to
    // the history are told apart by the owner alone.
    expect(trips('window.writeMatchClosed(res)')).toBe(true);
    expect(trips('window.writeDisplacedGroups(res)')).toBe(true);
    expect(trips('window.writeDisplacedForClosedMatch(res)')).toBe(true);
    expect(trips('window.writeResultLocked(res)')).toBe(true);
    expect(trips('window.tapNotAppliedText(o)')).toBe(true);
    expect(trips('<span>{QUEUED_NOTICE}</span>')).toBe(false);
    expect(trips('if (writeDidNotLand(res)) return;')).toBe(false);
  });
});

// The no-disable-comments gate (check-no-disable-comments.mjs). The directive
// names are assembled from parts here for the same reason the gate's patterns
// hold a character class: this file is a tracked JS source, so a literal
// directive in a fixture would fail the gate on its own test.
describe('the lint-disable gate refuses every disable directive', () => {
  const NO_LINT = 'no' + 'lint';
  const OX = 'ox' + 'lint-disable';
  const ES = 'es' + 'lint-disable';
  const NOSEC = '#' + 'nosec';
  const GOSEC_OFF = 'gosec:' + 'disable';

  it('a Go no-lint directive trips, with or without a space and a linter name', () => {
    expect(scanText(`x := f() //${NO_LINT}:errcheck`, GO_RULES)).toHaveLength(1);
    expect(scanText(`x := f() // ${NO_LINT}`, GO_RULES)).toHaveLength(1);
    expect(scanText(`//${NO_LINT}\nfunc f() {}`, GO_RULES)).toHaveLength(1);
  });

  it('a gosec suppression comment trips, with or without a rule id and a space', () => {
    expect(scanText(`f, err := os.Open(p) // ${NOSEC} G304`, GO_RULES)).toHaveLength(1);
    expect(scanText(`// ${NOSEC} G304 -- a reason\nf, err := os.Open(p)`, GO_RULES)).toHaveLength(1);
    expect(scanText(`x := f() // #  ${NOSEC.slice(1)}`, GO_RULES)).toHaveLength(1);
    expect(scanText(`f, err := os.Open(p) // ${NOSEC}G304`, GO_RULES)).toHaveLength(1);
    const [hit] = scanText(`x := f() // ${NOSEC}`, GO_RULES);
    expect(hit.why).toMatch(/gosec suppression comment/);
    expect(hit.why).toMatch(/Makefile/);
  });

  it('the gosec directive comment trips, alone, with rule ids, or after a space', () => {
    expect(scanText(`//${GOSEC_OFF}\nf, err := os.Open(p)`, GO_RULES)).toHaveLength(1);
    expect(scanText(`f, err := os.Open(p) //${GOSEC_OFF} G304 -- a reason`, GO_RULES)).toHaveLength(1);
    expect(scanText(`// ${GOSEC_OFF} G304`, GO_RULES)).toHaveLength(1);
    const [hit] = scanText(`//${GOSEC_OFF}`, GO_RULES);
    expect(hit.why).toMatch(/gosec suppression directive/);
  });

  it('a JS oxlint next-line directive trips, and so does the line form', () => {
    const next = scanText(`// ${OX}-next-line no-undef\nfoo();`, JS_RULES);
    expect(next).toHaveLength(1);
    expect(next[0].line).toBe(1);
    expect(scanText(`foo(); // ${OX}-line no-undef`, JS_RULES)).toHaveLength(1);
  });

  it('a block comment trips, named by the real line', () => {
    const hits = scanText(`const a = 1;\n/* ${ES} */\nfoo();`, JS_RULES);
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(2);
    expect(scanText(`/* ${ES}-next-line */`, JS_RULES)).toHaveLength(1);
  });

  it('clean text passes, and so does prose that only mentions linting', () => {
    expect(scanText('x := f() // handled: the error is logged\n', GO_RULES)).toEqual([]);
    expect(scanText('// gosec flags this; the Makefile excludes the rule for this file\n', GO_RULES)).toEqual([]);
    expect(scanText('// gosec: a disable comment is not allowed here\n', GO_RULES)).toEqual([]);
    expect(scanText('// the linter reports this; change the rule instead\nfoo();', JS_RULES)).toEqual([]);
    expect(scanText('const lint = 1; const disable = 2;', JS_RULES)).toEqual([]);
  });

  it('the failure message points at the fix: the code, or the lint config', () => {
    const [hit] = scanText(`// ${OX}`, JS_RULES);
    expect(hit.why).toMatch(/change the code, or change the rule in the lint config/);
  });

  it('each language gets its own rule, and other files get none', () => {
    expect(rulesFor('internal/x/y.go')).toBe(GO_RULES);
    expect(rulesFor('web-mobile/js/a.jsx')).toBe(JS_RULES);
    expect(rulesFor('web-mobile/check-x.mjs')).toBe(JS_RULES);
    expect(rulesFor('CLAUDE.md')).toEqual([]);
    expect(rulesFor('docs/index.md')).toEqual([]);
  });

  it('third-party and generated trees are skipped', () => {
    expect(isSkipped('web-mobile/node_modules/x/index.js')).toBe(true);
    expect(isSkipped('web-mobile/dist/app.js')).toBe(true);
    expect(isSkipped('web-mobile/vendor/preact.js')).toBe(true);
    expect(isSkipped('web-mobile/js/app.jsx')).toBe(false);
  });
});

// bc-evts stage 3: a tap's outcome is read through the owner
// (tapOutcomeQuiet / tapNotAppliedText), never compared by hand outside
// write_result.jsx, the outbox pieces that read a tap's answer
// (api_client_queue.jsx, api_client_taps.jsx) and score_events.jsx; and the
// two retired held reasons stay retired. The exempt outbox files are named
// exactly (bc-jsxs): a new api_client_* piece is not exempt by its name.
describe('the tap-outcome and retired-reason rules', () => {
  const rule = (name) => WRITE_RULES.find((r) => r.name === name);
  const trips = (r, line) => scanSource(line + '\n', [r]).length === 1;
  it('a hand-rolled .outcome comparison trips, asking the owner does not', () => {
    const r = rule('tap-outcome');
    expect(r).toBeTruthy();
    expect(trips(r, "if (o.outcome === 'capped') note();")).toBe(true);
    expect(trips(r, "if (res.outcomes[0].outcome !== 'applied') x();")).toBe(true);
    expect(trips(r, 'if (!tapOutcomeQuiet(o)) note(tapNotAppliedText(o));')).toBe(false);
    expect(r.exempt).toEqual(['write_result.jsx', 'api_client_queue.jsx', 'api_client_taps.jsx', 'score_events.jsx']);
  });
  it('the individual, engi and team editors score a running match by taps: no autosave, no kept local edit', () => {
    // bc-evts stage 4 widened it to the engi editor; stage 5 adds the team one.
    const r = rule('editor-taps');
    expect(r).toBeTruthy();
    expect(r.only).toEqual(['admin_scoring_individual.jsx', 'admin_scoring_engi.jsx', 'admin_scoring_team.jsx', 'admin_scoring_team_bout_row.jsx', 'admin_scoring_team_bouts.jsx', 'admin_scoring_team_dock.jsx', 'admin_scoring_team_frame.jsx', 'admin_scoring_team_kachinuki.jsx', 'admin_scoring_team_kachinuki_mode.jsx', 'admin_scoring_team_labels.jsx', 'admin_scoring_team_lineups.jsx', 'admin_scoring_team_members.jsx', 'admin_scoring_team_panels.jsx', 'admin_scoring_team_rows.jsx', 'admin_scoring_team_sync.jsx', 'admin_scoring_team_taps.jsx', 'admin_scoring_team_writes.jsx']);
    expect(trips(r, 'const { markDirty } = useDebouncedRunningWrite({ isRunningRef });')).toBe(true);
    expect(trips(r, '_ref.current = landedAutosave(onSubmit, seqRef, onLanded);')).toBe(true);
    expect(trips(r, 'useAdoptFromServer({ signature, apply, keepLocalEdits: true, isDirty });')).toBe(true);
    expect(trips(r, 'useAdoptFromServer({ signature, apply, keepLocalEdits: keepUnsavedEdits });')).toBe(false);
    expect(trips(r, "window.API.recordTap(m.compId, m.id, makeEvent(ev), password, base);")).toBe(false);
    // A running score write is no tap either; Save and Finish reach the outbox through the host's onSubmit.
    expect(trips(r, "window.API.recordScore(m.compId, m, password, { changed });")).toBe(true);
    expect(trips(r, "await onSubmit(patch);")).toBe(false);
  });
  it('a hand-rolled TypeError test for a failed fetch trips, asking isNoConnection does not', () => {
    const r = rule('no-connection');
    expect(r).toBeTruthy();
    expect(trips(r, 'if (err instanceof TypeError) setError(X);')).toBe(true);
    expect(trips(r, 'setError(err instanceof TypeError || !err.message ? X : err.message);')).toBe(true);
    expect(trips(r, 'if (isNoConnection(err)) setError(NOT_SENT_NO_CONNECTION);')).toBe(false);
    expect(r.exempt).toEqual(['write_result.jsx', 'api_client_requests.jsx']);
  });
  it('the outbox files that parse .applied/.persisted are named exactly, the entry and the other pieces not among them', () => {
    expect(PARSER_FILES).toEqual(['api_client_flush.jsx', 'api_client_members.jsx', 'api_client_overlays.jsx']);
  });
  it('the retired needs_winner and default_win_stands codes trip anywhere', () => {
    const r = rule('retired-held-reasons');
    expect(r).toBeTruthy();
    expect(trips(r, "if (res.heldReason === 'needs_winner') x();")).toBe(true);
    expect(trips(r, "const c = 'default_win_stands';")).toBe(true);
    expect(trips(r, "if (res.heldReason === 'match_closed') x();")).toBe(false);
    expect(r.exempt || []).toEqual([]);
  });
  it('the court held reasons (bc-sseq FR8) are read in write_result.jsx alone', () => {
    const r = rule('court-held-reasons');
    expect(r).toBeTruthy();
    expect(trips(r, "if (res.heldReason === 'court_result') x();")).toBe(true);
    expect(trips(r, 'if (body.heldReason == "downstream_built_on") x();')).toBe(true);
    expect(trips(r, 'const code = `court_result`;')).toBe(true);
    expect(trips(r, 'if (writeCourtResult(res) || writeResultLocked(res) === null) x();')).toBe(false);
    // A name that only contains the words is no reading of the code.
    expect(trips(r, 'const courtResultKey = _courtResultKeyFor(base);')).toBe(false);
    expect(r.exempt).toEqual(['write_result.jsx']);
  });
});

// The "default win" phrase rule (operator ruling 2026-10-04): "default win"
// is not a kendo term, so no production string may say it. Unlike the two
// rules above it, this one is deliberately global -- it has no owner allowed
// to state it directly -- so it is checked here only against scanSource
// directly (comment-stripped), never against a hand-rolled owner exemption.
// These single-line fixtures work the same way whichever scanner runs them
// (scanSource or scanWholeFile): there is no line break for the two to
// disagree about. See the next describe block for the shapes that only a
// whole-file scan -- findViolations' real mechanism for this rule -- can see.
describe('the "default win" phrase rule has no legitimate spelling', () => {
  const trips = (line) => scanSource(line + '\n', WRITE_RULES).length === 1;

  it('catches the space and the hyphen, in either case', () => {
    expect(trips('return "Record default win for Tora";')).toBe(true);
    expect(trips('return "Clear default-win";')).toBe(true);
    expect(trips('return "DEFAULT WIN recorded";')).toBe(true);
  });

  it('catches the plural "default wins" and the "default loss(es)" spelling', () => {
    expect(trips('return "Record default wins for the pool";')).toBe(true);
    expect(trips('return "Clear default loss";')).toBe(true);
    expect(trips('return "Two default losses recorded";')).toBe(true);
  });

  it('catches the noun form "default winner(s)" (bc-cse FIX C), which the win/loss pattern above cannot reach', () => {
    // "winner" fails the pattern above's trailing \b right after "win": the
    // "n" ending "win" and the "n" opening "ner" are both word characters,
    // so there is no boundary there. This sibling rule catches the noun on
    // its own, with a whitespace-only separator so it still leaves
    // `variant="default" winner={w}` alone (the quote is not in the class).
    expect(trips('return "Kyoto is the default winner";')).toBe(true);
    expect(trips('return "the default winners are listed below";')).toBe(true);
  });

  it('does not trip on an identifier -- the space/hyphen is required', () => {
    expect(trips('export function writeDefaultWinStands(res) { return defaultWin; }')).toBe(false);
    expect(trips('export const DEFAULT_WIN_STANDS_REASON = 1;')).toBe(false);
    expect(trips('export const DefaultLossCount = 1;')).toBe(false);
    expect(trips('export const defaultWinnerID = x;')).toBe(false);
  });

  it('does not trip inside a comment', () => {
    expect(trips('// "default win" does not exist in kendo')).toBe(false);
  });

  it('requires a word boundary after "win" -- a JSX attribute run must not trip it', () => {
    // bc-cse: before the trailing \b, this JSX text read "default" then a
    // quote-and-space separator then "win" (the first three letters of
    // "winner"), which is a prop list, not the forbidden phrase.
    expect(trips('<input variant="default" winner={w} />')).toBe(false);
  });

  it('names the recorded decision instead, which never trips it', () => {
    expect(trips('return `Record fusensho for ${name}`;')).toBe(false);
    expect(trips('return decisionWord(decision);')).toBe(false);
  });
});

// bc-cse FIX 2: the line-based scanner above never saw the shape that
// actually shipped (commit 76ffb044, admin_scoring_shared.jsx ~1878): a JSX
// text node the formatter wrapped so "the default" ends one line and "win
// when..." begins the next. Neither line contains the phrase alone, so a
// per-line regex missed it. These pin the whole-file scanner (scanWholeFile,
// what findViolations actually runs the default-win rules through) against
// that shape and its siblings: a JSX expression splice, string
// concatenation, and a non-breaking space, every one of which renders as the
// same two words a reader sees run together.
describe('the "default win" rule sees a wrap a line-based scan cannot', () => {
  const tripsWhole = (src) => scanWholeFile(src, DEFAULT_WIN_RULES).length === 1;

  it('the exact 76ffb044 shape: a JSX text node wrapped across two lines', () => {
    // Reproduces admin_scoring_shared.jsx as it shipped at 76ffb044, before
    // this fix: "default" is the last word of one line, "win" the first word
    // of the next.
    const src = [
      '            <p data-testid="clear-withdrawal-consequence" style={{ margin: "6px 0 0" }}>',
      '              This reopens the match: it goes back to running and {who || "the withdrawn side"} can',
      '              compete again. {winnerName || "The winner"}&apos;s points were replaced by the default',
      '              win when the withdrawal was recorded, so enter them again; {who ? `${who}\'s` : "the withdrawn side\'s"} points',
      '              are kept. Then score the rest and finish it.',
      '            </p>',
    ].join('\n');
    const hits = scanWholeFile(src, DEFAULT_WIN_RULES);
    expect(hits.length).toBe(1);
    // Reports the line the match STARTS on (the "default" line), not the
    // "win" line it ends on -- the same convention scanSource uses.
    expect(hits[0].line).toBe(3);
  });

  it('reports hits in line order, whatever order the rules are listed in', () => {
    // Rules are the scanner's outer loop: the first rule matches line 3, the
    // second line 1, so unsorted output would print line 3 before line 1.
    const rules = [
      { re: /late/, why: 'first rule' },
      { re: /early/, why: 'second rule' },
    ];
    const hits = scanWholeFile('early\nmiddle\nlate\n', rules);
    expect(hits.map((h) => h.line)).toEqual([1, 3]);
    expect(hits.map((h) => h.why)).toEqual(['second rule', 'first rule']);
  });

  it('a JSX expression splice between the words', () => {
    expect(tripsWhole('const t = <>the default{" "}win stands</>;')).toBe(true);
  });

  it('string concatenation between the words', () => {
    expect(tripsWhole("const t = 'the default ' + 'win stands';")).toBe(true);
  });

  it('a non-breaking space between the words', () => {
    expect(tripsWhole('const t = "the default win stands";')).toBe(true);
  });

  it('still requires a real separator, even scanned whole-file', () => {
    // The identifier concern survives the switch to whole-file scanning:
    // nothing about scanning the whole file should make a zero-separator
    // camelCase identifier start tripping the rule.
    expect(tripsWhole('export function writeDefaultWinStands(res) {\n  return defaultWin;\n}\n')).toBe(false);
  });
});

// The second spelling (operator ruling 2026-10-04, "wins by default"):
// naming a side as winning "by default" is the same banned concept without
// the literal words "default win" adjacent. Same whole-file scanning, so a
// wrap between "win"/"won"/"winning" and "by default" is caught too
// (bc-cse): the gap is `[^.]{0,40}`, not `[^.\n]{0,40}`, so it crosses a
// real line break -- a formatter-wrapped sentence or a wrapped YAML
// description line -- while the 40-character bound and the literal "."
// still stop it dead at a sentence boundary, which was always doing that
// job on its own.
describe('the "wins ... by default" phrase rule', () => {
  const tripsWhole = (src) => scanWholeFile(src, DEFAULT_WIN_RULES).length === 1;

  it('catches a side named as winning by default', () => {
    expect(tripsWhole('return `${name} wins 2–0 by default.`;')).toBe(true);
    expect(tripsWhole('return "Kyoto win by default this round.";')).toBe(true);
  });

  it('catches the past and participle forms too: "won", "winning"', () => {
    expect(tripsWhole('return "the match was won by default.";')).toBe(true);
    expect(tripsWhole('return "winning by default is not shown that way.";')).toBe(true);
  });

  it('catches the loss side: "loses by default"', () => {
    expect(tripsWhole('return "Kyoto loses by default this round.";')).toBe(true);
  });

  it('no longer catches "winner"/"lost"/"losing" (bc-cse FIX B): real prose used those words without naming a decision', () => {
    // Rebalanced away from "winners?"/"lost"/"losing": each produced a real
    // false positive on ordinary settings/connection prose (see the
    // false-positive-sentences test below). "the winner by default" is
    // the ONE case this rebalance costs: it named a decision, in the
    // winner-before-default order the sibling "default winner(s)" rule
    // does not cover (that one only reaches default-before-winner).
    expect(tripsWhole('return "the winner by default is Kyoto.";')).toBe(false);
    expect(tripsWhole('return "the match was lost by default.";')).toBe(false);
    expect(tripsWhole('return "losing by default is not shown that way.";')).toBe(false);
  });

  it('excludes the contraction "won\'t" without a lookahead (bc-cse FIX B)', () => {
    expect(tripsWhole('return "This won\'t be shown by default.";')).toBe(false);
    expect(tripsWhole('return "The sidebar won\'t open by default on a phone.";')).toBe(false);
    // "wonder"/"wondering" never reach the "won" branch at all: \bwon\b
    // does not match a "won" that continues into more word characters.
    expect(tripsWhole('return "I wondered whether this applies by default.";')).toBe(false);
  });

  it('does not cross a Markdown-table-cell boundary, or read a setting/connection sentence as a decision (bc-cse FIX B)', () => {
    expect(tripsWhole('return "Winners per pool is 2 by default.";')).toBe(false);
    expect(tripsWhole('return "Pool winners advance by default";')).toBe(false);
    expect(tripsWhole('return "If the connection is lost, by default the app retries";')).toBe(false);
    expect(tripsWhole('return "Points lost (PL) are hidden by default";')).toBe(false);
    expect(tripsWhole('return "Winners per pool | 2 | | Bronze match | off by default";')).toBe(false);
  });

  it('crosses a line break between "by" and "default" too (bc-cse FIX A)', () => {
    expect(tripsWhole('return "Kyoto wins by\ndefault";')).toBe(true);
    expect(tripsWhole('return "wins the match by\n        default";')).toBe(true);
  });

  it('crosses a line break -- the [^.] bound is what keeps it inside a sentence (bc-cse)', () => {
    // Before this fix the gap excluded "\n" too, on the claim that letting
    // it cross a line break would widen the match to a whole paragraph; the
    // 40-character bound (and the literal "." it still cannot cross) was
    // already doing that job, so the "\n" exclusion only cost the gate the
    // wrapped shape a YAML description or a JSX formatter actually produces.
    const src = [
      'const msg = `${name} wins the encounter',
      '  by default.`;',
    ].join('\n');
    expect(tripsWhole(src)).toBe(true);
  });

  it('does not reach across a sentence break into an unrelated "by default"', () => {
    expect(tripsWhole('return "Kyoto wins the first bout. The second is forfeited by default.";')).toBe(false);
    expect(tripsWhole('return "Kyoto won. By default the next match starts.";')).toBe(false);
  });

  it('does not trip inside a comment', () => {
    expect(tripsWhole('// a side that wins by default is never shown that way')).toBe(false);
  });

  it('names the recorded decision instead, which never trips it', () => {
    expect(tripsWhole('return `Record fusensho for ${name}`;')).toBe(false);
  });
});

// The shared Go/JS table (bc-cse): every case here is also asked of Go's
// defaultWinMatches by TestDefaultWinMatches against the SAME file, so the
// two engines cannot drift onto different answers for the same input. Each
// value is fed through scanWholeFile directly (the mechanism findViolations
// actually runs the default-win rules through), since several cases exist
// specifically to test a cross-line wrap.
describe('the default-win rules match the shared Go/JS case table', () => {
  it.each(DEFAULT_WIN_TABLE)('$name', ({ value, want }) => {
    const got = scanWholeFile(`${value}\n`, DEFAULT_WIN_RULES).length > 0;
    expect(got).toBe(want);
  });
});
