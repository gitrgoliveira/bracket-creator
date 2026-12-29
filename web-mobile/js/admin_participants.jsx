// Participants section of a competition: paste/import roster, edit seeds.
// See web-mobile/admin_split_plan.md.

// seededRanks (admin_helpers): the one owner of "what counts as seeded"
// (integer > 0), shared with the overview stat, the seeding blocker and the
// settings preview so this card's count cannot disagree with them.
import { seededRanks } from './admin_helpers.jsx';
import { NO_ID_HINT, DataIssueBanner, rosterUnreadableIssues } from './data_integrity.jsx';
import { NumberedName } from './numbered_name.jsx';
import { Icon } from './icon.jsx';
import { canShuffleUnseeded } from './competition_shape.jsx';
import { downloadBlob } from './blob_download.jsx';
import { useOpenedTapGuard } from './tap_guard.jsx';
import { PillButton } from './competition_fields.jsx';
import { publicNamesApplies, fetchCompetitorRevealLink, revealLinkUrl, RevealCompetitorSheet } from './public_names_fields.jsx';
import { useUnsavedInput } from './app_version.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { engiShape, engiEntryProblem, engiNameFieldLabel, engiSettingLocked } from './engi_entry.jsx';

const { useState, useMemo, useEffect, useRef } = React;

const pluralize = window.pluralize;
const EmptyState = window.EmptyState;

// How a participant came to be on the roster, as the row's tag shows it. The
// stored value (participants.csv's `source` column) stays lower case; only the
// label is sentence case.
const SOURCE_LABEL = { manual: "Manual", registered: "Registered", transfer: "Transfer" };

// EscapeListener: registers the global Escape→onClose handler only while
// it's mounted. Used inside conditionally-rendered modals so the listener's
// lifetime tracks the modal's, avoiding the "always-active preventDefault"
// problem of calling useEscapeToClose at the parent level. Renders nothing.
function EscapeListener({ onClose }) {
  window.useEscapeToClose(onClose);
  return null;
}

// Returns true when line (at index idx in the source array) looks like a CSV
// header that should be skipped.  Checks the first line only.
function looksLikeHeader(line, idx) {
  if (idx !== 0) return false;
  // Header heuristic: the first line is treated as a header if it contains 2+
  // of the common roster-column keywords below. Two-keyword threshold avoids
  // false-positives on a single-column "name" header line that may overlap
  // a real participant whose name contains one of these words.
  const keywords = ['name', 'zekken', 'dojo', 'club', 'team', 'grade', 'dan', 'rank'];
  const lower = line.toLowerCase();
  const matched = keywords.filter(k => lower.includes(k));
  return matched.length >= 2;
}

// Find the participant whose canonical `name` or `displayName` exactly
// matches `candidate` (case-insensitive). Returns the index in `players`,
// or -1 if no exact match exists.
//
// Older versions also accepted *substring* matches in either direction
// ("Bob".includes("bob") OR "bob".includes("bob smith")), which silently
// produced wrong matches when one participant's name was a prefix of
// another (e.g. roster has both "Bob" and "Bob Smith" → CSV row "Bob, 3"
// matched "Bob Smith" by array order, leaving "Bob" unseeded). The
// substring path is intentionally removed: when an exact match isn't
// found, the caller surfaces the row via the unmatched-with-suggestion
// UI so the admin can confirm the right participant explicitly.
function findSeedMatchIndex(players, candidate) {
  const lower = candidate.toLowerCase();
  return players.findIndex(p =>
    p.name.toLowerCase() === lower ||
    (p.displayName && p.displayName.toLowerCase() === lower)
  );
}

function parsePastedRows(text, transform) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed || looksLikeHeader(trimmed, i)) return;
    out.push(transform ? transform(trimmed) : trimmed);
  });
  return out;
}

function LinedTextarea({ value, onChange, onFocus, onBlur, rows, placeholder }) {
  const textareaRef = useRef(null);
  const numsRef = useRef(null);
  const lineCount = Math.max(1, (value || '').split('\n').length);
  const nums = Array.from({ length: lineCount }, (_, i) => i + 1).join('\n');

  const syncScroll = () => {
    if (numsRef.current && textareaRef.current) {
      numsRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  return (
    <div className="lined-textarea">
      <div ref={numsRef} className="lined-textarea__nums" aria-hidden="true">{nums}</div>
      <textarea
        ref={textareaRef}
        className="lined-textarea__area"
        value={value}
        onChange={onChange}
        onFocus={onFocus}
        onBlur={onBlur}
        onScroll={syncScroll}
        rows={rows}
        placeholder={placeholder}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
      />
    </div>
  );
}

// Build the participants list to save by reconciling existing players
// against a newly-parsed roster. Returns { np, added, updatedCount }.
//
// - Existing players (matched by normalized name+dojo) keep their stable
//   id and seed. The key is (name, dojo): NOT name alone: because Tier-1
//   dedup allows two same-named competitors from different dojos; keying on
//   name only would cross-associate their id/seed/check-in.
// - New players get the next free `${compID}-pN` slot, skipping any id
//   already in use by an existing player who is still in the parsed
//   list (two-pass: pre-populate usedIds before minting, so visible row
//   order can't cause collisions).
// - IDs of *removed* players (in c.players but not in parsed) are
//   intentionally not reserved, so their slots can be reused: keeps
//   the `${compID}-pN` numbering compact.
//
// Exported for tests in __tests__/admin_participants.test.jsx.
function mintParticipantIds(compID, existingPlayers, parsed) {
  const norm = window.normalizeParticipantName || (s => (s || '').toLowerCase().trim().replace(/\s+/g, ' '));
  const idKey = (name, dojo) => norm(name) + '|' + norm(dojo);
  const existingMap = new Map((existingPlayers || []).map(p => [idKey(p.name, p.dojo), p]));
  const parsedKeys = new Set(parsed.map(p => idKey(p.name, p.dojo)));
  const usedIds = new Set();
  (existingPlayers || []).forEach(p => {
    if (parsedKeys.has(idKey(p.name, p.dojo))) usedIds.add(p.id);
  });
  let nextSlot = 1;
  let added = 0, updatedCount = 0;
  // No check-in rides on the rows: a roster save never writes one (the server
  // keeps the check-in stored for each competitor), so none is sent.
  const np = parsed.map(({ name, displayName, dojo, danGrade, source }) => {
    const existing = existingMap.get(idKey(name, dojo));
    if (existing) {
      updatedCount++;
      return { id: existing.id, name, displayName, dojo, danGrade, source, seed: existing.seed || null };
    }
    added++;
    while (usedIds.has(`${compID}-p${nextSlot}`)) nextSlot++;
    const id = `${compID}-p${nextSlot}`;
    usedIds.add(id);
    nextSlot++;
    return { id, name, displayName, dojo, danGrade, source, seed: null };
  });
  return { np, added, updatedCount };
}

function levenshtein(a, b) {
  // Operate on Unicode code points (not UTF-16 code units) so non-BMP
  // characters count as one edit and the distance stays consistent with
  // Go's rune-based implementation.
  const ra = [...a], rb = [...b];
  const m = ra.length, n = rb.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = Array.from({ length: n + 1 });
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++)
      curr[j] = ra[i - 1] === rb[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function generateRosterText(playersList, withZekkenName) {
  return (playersList || []).map((p) => {
    if (withZekkenName) {
      // Fall back to uppercase last name ONLY when displayName is absent
      // (null/undefined): `??` not `||`, so an intentional empty zekken
      // (displayName: "") is preserved verbatim. Without that, a saved
      // empty-zekken row would re-render with a synthetic last-name, making
      // the rosterDirty diff flip true on every reload. The fallback covers
      // the sample roster from makePlayer (which never sets displayName);
      // without it, the line would have only two columns and
      // parseParticipantLines(withZekken=true) would misread dojo into the
      // zekken slot and leave dojo blank. Tokenise on whitespace and filter
      // empties so a trailing-space name like "Alice " still derives "ALICE".
      const tokens = (p.name ?? "").trim().split(/\s+/).filter(Boolean);
      const fallback = tokens.length ? tokens[tokens.length - 1].toUpperCase() : "";
      const zekken = p.displayName ?? fallback;
      const base = `${p.name ?? ""}, ${zekken}, ${p.dojo ?? ""}`;
      return p.danGrade ? `${base}, ${p.danGrade}` : base;
    }
    const base = `${p.name ?? ""}, ${p.dojo ?? ""}`;
    return p.danGrade ? `${base}, ${p.danGrade}` : base;
  }).join("\n");
}

// validateRosterRows checks parsed roster rows for the required columns
// before they are sent to the server. Name and dojo are mandatory for every
// competition. Note that an EMPTY zekken is NOT enforced here: only name + dojo
// are. In a zekken competition the expected three-column format is
// Name, Zekken, Dojo: a two-column "Name, Dojo" paste is misparsed into
// {displayName: dojo, dojo: ""}, so an empty dojo on a zekken competition is
// the tell-tale of that misparse rather than a missing zekken value, and the
// reason text surfaces the expected format as a hint.
// Returns an array of { index, name, reason } for each offending row (empty
// when the roster is valid). The stored `name` is the TRIMMED value (not the
// raw input), so whitespace-only names render as the falsy "line N" branch in
// the apply() toast rather than a literal "   " label. `shape` is the
// competition's engiShape ("pair", "solo" or null for a non-engi
// competition): an engi row is judged by engiEntryProblem (engi_entry.jsx),
// whose sentence is the row's reason, and only a pair competition's
// missing-dojo hint names the pair format.
function validateRosterRows(parsed, withZekkenName, shape, settingLocked = false) {
  const problems = [];
  (parsed || []).forEach((p, i) => {
    const name = (p.name || "").trim();
    const dojo = (p.dojo || "").trim();
    if (!name) {
      problems.push({ index: i, name, reason: "missing name" });
      return;
    }
    const engiProblem = engiEntryProblem(name, shape, settingLocked);
    if (engiProblem) {
      problems.push({ index: i, name, reason: engiProblem });
      return;
    }
    if (!dojo) {
      let reason = "missing dojo";
      if (withZekkenName) {
        reason = shape === "pair"
          ? "missing dojo (engi pair competitions with zekken use Name 1 - Name 2, Zekken 1 - Zekken 2, Dojo)"
          : "missing dojo (zekken competitions use Name, Zekken, Dojo)";
      }
      problems.push({ index: i, name, reason });
    }
  });
  return problems;
}

// participantTemplateCSV returns the sample CSV bytes a competition's roster
// template should offer, keyed off kind → engi shape → zekken. A pair engi
// competition combines both member names in the name field ("Name 1 - Name 2"),
// so it is checked before the zekken branch only to show pair-shaped examples;
// a solo engi competition (single competitors) takes the individual
// template. Exported for tests.
function participantTemplateCSV(c) {
  if (c.kind === "team") return "Team Name, Dojo\nTora A, Tora Dojo London\n";
  const pair = engiShape(c) === "pair";
  if (pair && c.withZekkenName) return "Name 1 - Name 2, Zekken 1 - Zekken 2, Dojo, Dan\nEmi Sasaki - Ren Fujita, SASAKI - FUJITA, Getsurin Dojo, 3\n";
  if (pair) return "Name 1 - Name 2, Dojo, Dan\nEmi Sasaki - Ren Fujita, Getsurin Dojo, 3\n";
  if (c.withZekkenName) return "Name, Zekken, Dojo, Dan\nAkira Tanaka, TANAKA, Gyokusen, 3\n";
  return "Name, Dojo, Dan\nAkira Tanaka, Gyokusen, 3\n";
}

// participantFormError validates the add/replace form inputs, returning a
// user-facing error string or null when valid. Name + dojo are always
// required; an engi competition's name must fit its side's shape (`shape`,
// engiShape: "pair" needs both member names as "Name 1 - Name 2", "solo" one
// competitor), judged by engiEntryProblem (engi_entry.jsx), whose sentence is
// the error. Exported for tests.
function participantFormError({ name, dojo, shape, settingLocked = false }) {
  if (!name || !dojo) return "Name and dojo are required";
  const engiProblem = engiEntryProblem(name, shape, settingLocked);
  if (engiProblem) return engiProblem;
  return null;
}

// A roster PUT refused because another desk changed the roster is laid on the
// roster as it stands and sent again at once; this many refusals in a row (a
// roster changing faster than a round trip, or a fault) end it with the
// sentence below, never silently.
export const ROSTER_REBUILD_ATTEMPTS = 10;
// Said after a pasted list that carried a checked_in column is saved: a roster
// save never writes a check-in, so the column was read off the rows and not
// applied (stage 6 review 13, m4).
export const PASTED_CHECK_IN_NOT_APPLIED = "Check-in in a pasted list is not applied: use the registration desk or the check-in buttons.";
export const ROSTER_KEPT_CHANGING = "Not saved: the competitor list kept changing on other devices. Make the change again.";
// Apply changes replaces the whole list with the pasted one. When the list
// changed on another desk after the operator was asked to replace it, the
// paste is not laid over a list they never saw: it stays in the box and they
// are told (stage 6 review 12, C1).
export const ROSTER_CHANGED_BEFORE_APPLY = "Not saved: the competitor list was changed on another device. The list now shown is the current one; your pasted list is still in the box, so tap Apply changes to replace it.";

function AdminParticipants({ c, tournament, onUpdate, password, showToast, onSection, onRefreshCompetition }) {
  // Zekken-column flag. An engi pair stores both member names combined in the
  // name field ("Name 1 - Name 2") and a solo engi side one name, so engi does
  // not alter the roster layout; only the words per shape differ.
  const withZekken = !!c.withZekkenName;
  // The engi side's shape ("pair", "solo", or null when not engi): every
  // per-shape word on this page and the entry rule read it.
  const engiSide = engiShape(c);
  // True once the Competitors per side setting is locked (a draw exists), so
  // a solo refusal does not advise changing it.
  const engiLocked = engiSettingLocked(c);
  // Roster line format for this competition, shown once, in the participant
  // list card's head (the CSV drop zone under it says only what it does).
  const rosterFormat = c.kind === "team" ? "Team name, Dojo"
    : engiSide === "pair" ? (withZekken ? "Name 1 - Name 2, Zekken 1 - Zekken 2, Dojo[, Dan]" : "Name 1 - Name 2, Dojo[, Dan]")
      : withZekken ? "Name, Zekken, Dojo[, Dan]" : "Name, Dojo[, Dan grade]";
  // Singular noun for one entrant in this competition, for pluralize() (a team
  // competition's roster rows are teams, not people). One owner so the roster
  // readout, the replace dialog and the save toast cannot disagree.
  const kindLabel = c.kind === "team" ? "team" : "participant";
  const [replaceTarget, setReplaceTarget] = useState(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [addName, setAddName] = useState("");
  const [addDojo, setAddDojo] = useState("");
  const [addDanGrade, setAddDanGrade] = useState("");
  const [addZekken, setAddZekken] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [replaceLoading, setReplaceLoading] = useState(false);
  const [replaceName, setReplaceName] = useState("");
  const [replaceDojo, setReplaceDojo] = useState("");
  const [replaceDanGrade, setReplaceDanGrade] = useState("");
  const [replaceZekken, setReplaceZekken] = useState("");
  // The Edit dialog opens under the finger that tapped a row's pencil, so the
  // bounce of that tap must not reach its backdrop, which dismisses it (bc-cfbd).
  const { openedRef: editOpenedRef, onClickCapture: editOnClickCapture } = useOpenedTapGuard();
  // nearDupPending holds {pairs} when the server returned Tier-2 near-dup
  // warnings on the roster save. The save has already committed (warnings are
  // non-blocking); this drives a post-save informational banner.
  const [nearDupPending, setNearDupPending] = useState(null);
  const [showAllPreview, setShowAllPreview] = useState(false);
  const [seedImportResult, setSeedImportResult] = useState(null);
  const [importSummary, setImportSummary] = useState(null);
  // The paste box is an INPUT for a new or replacement list, not a mirror of
  // the saved roster (operator ruling, bc-prow): it starts empty, clears
  // after a successful Apply, and Apply over an existing roster asks before
  // replacing it. The saved roster is shown by the Ordering & seeding card.
  const [text, setText] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);
  const seedFileRef = useRef(null);
  // apply() is async (awaits onUpdate which now re-throws on PUT failure).
  // If the user navigates away (or AdminCompetition unmounts AdminParticipants)
  // while the PUT is in flight, the post-await setImportSummary(null) would
  // setState on a torn-down component. Track mount state via ref and
  // gate post-await setState behind it. Pre-fix this was silent under
  // React 18 but still a real teardown-race signal.
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  const generateText = (playersList) => generateRosterText(playersList, withZekken);

  // Fill the roster textarea with a generated sample roster of `count`
  // competitors. This lives in the Participants view (not the create form)
  // so a sample is a starting point you review and edit before clicking
  // "Apply changes": it reuses the whole parse/validate/save path. The
  // generated ids are placeholders; apply() assigns `${compId}-pN` ids.
  const fillSample = (count) => {
    const sample = window.makeCompetitors(count, c.kind, c.id, 0);
    // A pair competition takes "Name 1 - Name 2": give each sample competitor
    // a partner made from the next block of generated names.
    if (engiSide === "pair") {
      const partners = window.makeCompetitors(count * 2, c.kind, c.id, 0).slice(count);
      // The pair's zekken is both members' last names, as the roster text reads it.
      const surname = (n) => n.trim().split(/\s+/).pop().toUpperCase();
      sample.forEach((p, i) => {
        p.displayName = `${surname(p.name)} - ${surname(partners[i].name)}`;
        p.name = `${p.name} - ${partners[i].name}`;
      });
    }
    setText(generateText(sample));
  };

  const handleSeedFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    // reader.onload is an async closure so we can await onUpdate before
    // showing the "Matched N seeds" success toast. Pre-fix: the PUT was
    // fire-and-forget (Promise.resolve(...).catch(()=>{})) and the
    // success toast fired immediately: on PUT failure the user saw
    // "Matched N seeds" followed (~1s later) by an error toast, which
    // misleads about whether the persisted state was actually updated.
    reader.onload = async (e) => {
      const raw = e.target.result;
      // The summary reads the roster as shown; the PUT (putRoster) lays the
      // same rows on the latest known roster as it goes.
      const np = [...(c.players || [])];
      let updatedCount = 0;
      const unmatched = [];
      const matchedRows = [];
      const allNames = np.map(p => ({ name: p.name, display: p.displayName }));

      raw.split(/\r?\n/).forEach((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        // Skip header if it looks like one
        if (i === 0 && (/name/i.test(trimmed) || /zekken/i.test(trimmed)) && /seed|rank/i.test(trimmed)) return;

        const parts = trimmed.split(",").map(s => s.trim());
        if (parts.length >= 2) {
          const name = parts[0];
          const seedStr = parts[1];
          const seed = parseInt(seedStr);

          if (name && !isNaN(seed) && seed > 0) {
            const pIdx = findSeedMatchIndex(np, name);

            if (pIdx >= 0) {
              np[pIdx] = { ...np[pIdx], seed };
              matchedRows.push({ name, seed });
              updatedCount++;
            } else {
              // Find closest name suggestion via Levenshtein distance:
              // surfaced in the unmatched-rows UI so the admin can pick
              // the right participant explicitly.
              const nameLower = name.toLowerCase();
              let best = null, bestDist = Infinity;
              allNames.forEach(({ name: n, display: d }) => {
                const d1 = levenshtein(nameLower, n.toLowerCase());
                const d2 = d ? levenshtein(nameLower, d.toLowerCase()) : Infinity;
                const dist = Math.min(d1, d2);
                if (dist < bestDist) { bestDist = dist; best = n; }
              });
              unmatched.push({ name, seed, suggestion: bestDist <= 5 ? best : null });
            }
          }
        }
      });

      // Always render the summary panel with the parsed counts (matched
      // + unmatched rows) so the admin sees what the file produced even
      // when the save fails. The PUT only fires when there's something
      // to save; the success toast only fires on successful save.
      //
      // Pre-fix-of-fix: the catch branch set updatedCount=0 in the
      // summary, which hid the parsed-match count from the admin after
      // a PUT failure (they saw "0 matched, K unmatched" even though
      // parse found N matches). Fix: surface the parsed N regardless
      // of save outcome; the success toast (and updateCompetition's
      // error toast) are what communicate save status.
      let saveError = null;
      if (updatedCount > 0) {
        try {
          await putRoster((players) => {
            const next = [...players];
            for (const row of matchedRows) {
              const i = findSeedMatchIndex(next, row.name);
              if (i >= 0) next[i] = { ...next[i], seed: row.seed };
            }
            return next;
          });
        } catch (err) {
          // updateCompetition already surfaced an error toast. Log for
          // dev-console diagnosis but don't emit a second toast or a
          // misleading "Matched N seeds" success message.
          console.error("AdminParticipants: seed import PUT failed", err);
          saveError = err;
        }
        if (!mountedRef.current) return;
        if (!saveError) {
          showToast(`Matched ${updatedCount} seeds`);
        }
      }
      if (mountedRef.current) {
        setSeedImportResult({ updatedCount, unmatched, totalRows: updatedCount + unmatched.length });
      }
    };
    reader.readAsText(file);
  };

  const handleFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const parsedLines = parsePastedRows(e.target.result);
      const newText = parsedLines.join("\n");
      setText(newText);

      const newCount = parsedLines.length;
      const existingCount = (c.players || []).length;
      setImportSummary({ newCount, existingCount });

      showToast(`CSV loaded: ${newCount} entries.`);
    };
    reader.readAsText(file);
  };

  const [sourceFilter, setSourceFilter] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const trimmedSearch = useMemo(() => searchQuery.trim(), [searchQuery]);
  const lines = useMemo(() => text.split("\n").filter((l) => l.trim()), [text]);
  // Anything in the box is a list not yet applied (the box never mirrors the
  // saved roster), so the unsaved indicator is simply "the box has lines".
  const rosterDirty = lines.length > 0;
  // A new build waits to reload while anything typed here is unsaved: the
  // paste box, the Add form, an Edit dialog changed from the row it opened on.
  const addTyped = showAddForm && [addName, addDojo, addDanGrade, addZekken].some((s) => String(s || "").trim() !== "");
  const editChanged = !!replaceTarget && (replaceName !== (replaceTarget.name || "")
    || replaceDojo !== (replaceTarget.dojo || "") || replaceDanGrade !== (replaceTarget.danGrade || "")
    || (withZekken && replaceZekken !== (replaceTarget.displayName || "")));
  useUnsavedInput(rosterDirty || addTyped || editChanged);
  const players = useMemo(() => c.players || [], [c.players]);
  // bc-hnam: with a link per person, each competitor's row has Reveal link,
  // which reads that competitor's own key (the server logs each read) and shows
  // the link as a QR code on this screen, for the competitor to scan.
  const revealPerson = c.publicNames === "person" && publicNamesApplies(tournament);
  const [revealSheet, setRevealSheet] = useState(null);
  const showRevealLink = (p) => {
    fetchCompetitorRevealLink(c.id, p.id, password).then(
      (answer) => {
        const publicURL = (tournament && tournament.publicURL || "").trim();
        const base = publicURL || (window.linkBase || (() => window.location.origin))(tournament);
        setRevealSheet({ name: p.name, url: revealLinkUrl(base, c.id, answer.key), expiresAt: answer.expiresAt, open: answer.open, publicURL });
      },
      (e) => showToast((e && e.message) || "Could not read the reveal link.", "error"),
    );
  };
  // First-run: with no participants yet there is nothing to seed or check in,
  // so the seeding panel is premature. Collapse it and let the roster-input
  // panel fill the width: adding names is the only task at this point.
  const emptyRoster = players.length === 0;

  const allSources = useMemo(() => [...new Set(players.map(p => p.source).filter(Boolean))], [players]);
  const playerSearchTargets = useMemo(() => {
    const map = new Map();
    players.forEach(p => { map.set(window.checkinPid(p), participantSearchTarget(p)); });
    return map;
  }, [players]);
  const visiblePlayers = useMemo(() => {
    const q = trimmedSearch.toLowerCase();
    let out = players;
    if (sourceFilter) out = out.filter(p => p.source === sourceFilter);
    if (q) out = out.filter(p => playerSearchTargets.get(window.checkinPid(p))?.includes(q));
    // Once the draw has numbered the competitors the list reads in number
    // order (operator ruling, bc-prow); a competitor the draw left out (no
    // number) sorts after the numbered ones, in roster order. Numbers are
    // prefix + integer ("K12"), so compare the integer, not the string.
    if (out.some(p => p.number)) {
      const key = (p) => { const m = /(\d+)$/.exec(p.number || ""); return m ? Number(m[1]) : Infinity; };
      out = [...out].sort((a, b) => key(a) - key(b));
    }
    return out;
  }, [players, sourceFilter, trimmedSearch, playerSearchTargets]);
  // THE predicate for "is this seeding fit to draw with", shared with the
  // header's "Cannot start" block and the dashboard card
  // (competitionSeedingBlocker, admin_helpers.jsx). Three surfaces describe the
  // same seeding and an operator who meets it twice must not read two different
  // accounts of it.
  //
  // Reading seedGapDiagnosis directly is what broke that: it answers "" for the
  // faults that are NOT gaps, duplicates included, by design -- the caller
  // supplies their wording. So a roster with rank 2 on two rows disabled
  // Generate draw with "rank 2 is used more than once ... in Participants &
  // seeds", and the panel it named then showed nothing at all: no banner, no
  // flagged row, no way to see which rank was wrong. The blocker covers both
  // faults, so the banner is driven by the blocker.
  //
  // Not memoised: `c` is a prop object whose identity changes on every SSE
  // reload, so a [c]-keyed memo almost never hit, and the body is two Sets over
  // the roster. One derived string, not a string plus its own truthiness --
  // a blocker always carries a non-empty reason, so a second field could only
  // ever disagree with the first by going stale.
  const seedProblem = (window.competitionSeedingBlocker(c) || {}).reason || "";

  // Extracted from inline onClick so we can await + log instead of
  // silencing the rejection. Same pattern as updateSeed below: success
  // toast omitted because clearing all seeds is visible in the UI
  // (rows re-render without rank), but errors must surface (via
  // updateCompetition's catch in admin.jsx).
  const clearAllSeeds = async () => {
    try {
      await putRoster((players) => players.map((p) => ({ ...p, seed: null })));
    } catch (err) {
      console.error("AdminParticipants: clearAllSeeds PUT failed", err);
    }
  };

  // Async so we can await onUpdate(): updateCompetition re-throws on
  // PUT failure (admin.jsx) and surfaces the error via showToast.
  // The pre-async fire-and-forget form silenced the rejection here
  // with `.catch(() => {})`: asymmetric with the other now-awaited
  // mutation flows in this component (apply(), handleSeedFile,
  // shuffleUnseeded). No success toast needed: rank changes are
  // implicit-feedback (the input commits visually), so we just need
  // to NOT swallow errors silently.
  //
  // EVERY roster PUT this card makes has ONE owner, putRoster (stage 6 review
  // 10, M2): a typed seed, a row moved, a shuffle, Clear seeds, a seed file
  // and Apply changes. They go one at a time, each built as it goes, from the
  // roster the page shows (the host shows each PUT's stored answer, then its
  // refetch, before the save resolves: a check-in or a competitor another
  // desk added or removed meanwhile is in it, stage 6 review 11, A; the PUT
  // is a whole-roster write; since stage 6 review 12, C1, the server keeps
  // every stored check-in and refuses a PUT built on an older list), or,
  // while the page has not rendered since the last PUT went, that PUT's
  // roster, with every seed typed before the write and not yet answered laid
  // on. Built from the roster as rendered, a row dragged after a seed was
  // typed sent that row's old seed, landed second and overwrote it (and stage
  // 6 review 9, F9: two quick seeds overwrote each other). A typed seed is
  // held by its competitor (id, else name and dojo for an id-less legacy row,
  // m11), never by its row, so a reorder while its save is out cannot lay it
  // on someone else; the box shows it meanwhile through the promise
  // StableInput is handed.
  const rosterRef = useLatestRef(c);
  const typedSeedsRef = useRef(new Map());
  const typedSeqRef = useRef(0);
  const rosterChainRef = useRef(Promise.resolve());
  const landedRosterRef = useRef(null);
  const seedKey = (p) => {
    if (p.id) return p.id;
    const norm = (s) => (s || "").toLowerCase().trim().replace(/\s+/g, " ");
    return `nd:${norm(p.name)}\u001f${norm(p.dojo)}`;
  };
  // The roster as the server holds it after every write this card made, with
  // the seeds typed up to `upTo` laid on, and its version (rosterVersion: the
  // server refuses a PUT built from a roster that is no longer the stored one).
  const latestRoster = (upTo) => {
    const cur = rosterRef.current;
    const landed = landedRosterRef.current;
    const fromLanded = landed && landed.over === cur;
    const base = fromLanded ? landed.players : (cur.players || []);
    return {
      version: fromLanded ? landed.version : (cur.rosterVersion || ""),
      players: base.map((q) => {
        const t = typedSeedsRef.current.get(seedKey(q));
        return t && t.seq <= upTo ? { ...q, seed: t.seed } : q;
      }),
    };
  };
  // putRoster(build, { replace }): build(players) answers the roster to send,
  // or null to send nothing: an OPERATION laid on the roster it is handed (a
  // seed set, a row moved, a shuffle, seeds cleared or read from a file). The
  // PUT names the version of the roster it was built on; when another desk
  // changed the roster meanwhile (a competitor added, removed or seeded) the
  // server refuses it, roster_changed, with the roster as it stands, which the
  // host shows at once, and the operation is laid on THAT roster and sent
  // again, so neither desk's change is lost and nothing waits on the operator
  // (stage 6 review 12, C1). A check-in never refuses it: the roster PUT never
  // writes one. A `replace` (Apply changes, a whole pasted list) is not laid
  // on a roster its operator never saw: its refusal is handed back for the
  // caller to tell. Resolves with onUpdate's answer; rejects with its refusal.
  // A `shuffled` write (Shuffle unseeded) carries `rosterShuffled: true` on
  // every attempt, a retry after roster_changed included: the server records
  // the shuffle only when the roster it travels with lands, and the answer's
  // stored competition carries the marker back to the page.
  const putRoster = (build, { replace = false, shuffled = false } = {}) => {
    const upTo = typedSeqRef.current;
    const send = async () => {
      for (let attempt = 1; ; attempt += 1) {
        const { players: base, version } = latestRoster(upTo);
        const players = build(base);
        if (!players) return undefined;
        const before = rosterRef.current;
        try {
          const answer = await onUpdate({
            ...before, players, rosterVersion: version,
            ...(shuffled ? { rosterShuffled: true } : {}),
          });
          // The host shows the PUT's stored answer, and then its refetch,
          // before the save resolves (updateCompetition, m10), so the next PUT
          // is built from what the page shows (stage 6 review 11, A). Only a
          // page that has not rendered since this PUT went knows nothing newer
          // than what it sent, under the version the save answered. The
          // version names the roster the server read back after the write,
          // which can hold another desk's later add and the ids it minted, so
          // it is paired with the players the answer returns, never with the
          // list that was sent (stage 6 review 13, m3); an answer that returns
          // none leaves the next PUT to be built from what the page shows.
          const answered = answer && Array.isArray(answer.rosterPlayers) ? answer.rosterPlayers : null;
          landedRosterRef.current = rosterRef.current === before && answered
            ? { players: answered, version: answer.rosterVersion || "", over: before } : null;
          return answer;
        } catch (err) {
          if (!err || err.code !== "roster_changed") throw err;
          // The roster as it stands is the base the operation is laid on
          // again (the host shows it too, once it renders).
          landedRosterRef.current = rosterRef.current === before
            ? { players: err.players || [], version: err.rosterVersion || "", over: before } : null;
          if (replace) throw err;
          if (attempt >= ROSTER_REBUILD_ATTEMPTS) {
            const gaveUp = new Error(ROSTER_KEPT_CHANGING);
            if (mountedRef.current) showToast(ROSTER_KEPT_CHANGING, "error");
            throw gaveUp;
          }
        }
      }
    };
    const run = rosterChainRef.current.then(send);
    rosterChainRef.current = run.then(() => undefined, () => undefined);
    return run;
  };
  const updateSeed = (idx, val) => {
    const p = (c.players || [])[idx];
    if (!p) return undefined;
    const key = seedKey(p);
    const parsed = parseInt(val);
    typedSeqRef.current += 1;
    const typed = { seed: isNaN(parsed) || parsed <= 0 ? null : parsed, seq: typedSeqRef.current };
    typedSeedsRef.current.set(key, typed);
    // Once answered the seed is in the landed roster, or refused: either way
    // it is no longer laid on.
    const forget = () => { if (typedSeedsRef.current.get(key) === typed) typedSeedsRef.current.delete(key); };
    return putRoster((players) => players).then(forget, (err) => {
      forget();
      console.error("AdminParticipants: updateSeed PUT failed", err);
      // updateCompetition already toasted the error.
    });
  };

  const dragIdxRef = useRef(null);
  const [dragOverIdx, setDragOverIdx] = useState(null);
  // Same async + await + log pattern as updateSeed. The drop completes
  // visually before the PUT; await is for error surfacing, not for
  // gating the UI.
  const moveSeedRow = async (fromIdx, toIdx) => {
    if (fromIdx === toIdx) return;
    // A move means "this row directly above (moved up) or below (moved down)
    // the row it passed, as the operator saw them" (stage 6 review 11, C).
    // The rows are named as shown and the relation is laid on the roster the
    // write is built from (putRoster), which may hold an earlier move not yet
    // shown; when the relation already holds nothing is sent, so a second Move
    // up tapped before the page shows the first never moves the row back.
    const shown = c.players || [];
    if (!shown[fromIdx] || !shown[toIdx]) return;
    const movedKey = seedKey(shown[fromIdx]);
    const targetKey = seedKey(shown[toIdx]);
    const above = fromIdx > toIdx;
    let gone = false;
    try {
      await putRoster((players) => {
        const np = [...players];
        const from = np.findIndex((p) => seedKey(p) === movedKey);
        const at = np.findIndex((p) => seedKey(p) === targetKey);
        // Another desk took one of the two off the list meanwhile: there is
        // nothing to move, and the operator is told rather than left looking
        // at a move that never happened.
        gone = from < 0 || at < 0;
        if (gone || from === at) return null;
        if (from === (above ? at - 1 : at + 1)) return null;
        const [moved] = np.splice(from, 1);
        const to = np.findIndex((p) => seedKey(p) === targetKey);
        np.splice(above ? to : to + 1, 0, moved);
        // Re-assign seeds by new position order (only for currently-seeded players)
        const seededCount = np.filter(p => p.seed).length;
        return seededCount > 0
          ? (() => { let rank = 1; return np.map(p => p.seed ? { ...p, seed: rank++ } : p); })()
          : np;
      });
    } catch (err) {
      console.error("AdminParticipants: moveSeedRow PUT failed", err);
      return;
    }
    if (gone && mountedRef.current) {
      showToast(`Not moved: ${shown[fromIdx].name} or ${shown[toIdx].name} was taken off the list on another device.`, "error");
    }
  };

  // Async so the "Unseeded list shuffled" success toast is gated on the
  // PUT actually succeeding. Pre-fix: fire-and-forget + immediate toast
  // → on PUT failure the admin saw "shuffled" while the persisted order
  // was unchanged (only the error toast hinted at the discrepancy).
  const shuffleUnseeded = async () => {
    let shuffledAny = false;
    try {
      await putRoster((players) => {
        if (!canShuffleUnseeded(players)) return null;
        const np = [...players];
        const unseeded = np.filter(p => !p.seed);
        for (let i = unseeded.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [unseeded[i], unseeded[j]] = [unseeded[j], unseeded[i]];
        }
        let uIdx = 0;
        shuffledAny = true;
        return np.map(p => p.seed ? p : unseeded[uIdx++]);
      }, { shuffled: true });
    } catch (err) {
      console.error("AdminParticipants: shuffleUnseeded PUT failed", err);
      // updateCompetition already toasted the error; don't double-toast
      // or emit a misleading success message.
      return;
    }
    if (shuffledAny && mountedRef.current) showToast("Unseeded list shuffled");
  };

  const handleAddParticipant = async () => {
    const name = addName.trim(), dojo = addDojo.trim(), danGrade = addDanGrade.trim();
    const zekken = addZekken.trim();
    // Name + dojo always required; an engi name must fit the side's shape (a
    // pair as "Name 1 - Name 2", or one competitor), see participantFormError.
    const formErr = participantFormError({ name, dojo, shape: engiSide, settingLocked: engiLocked });
    if (formErr) { showToast(formErr, "error"); return; }
    setAddLoading(true);
    try {
      // displayName is only forwarded for zekken-enabled competitions; for
      // non-zekken comps the backend derives DisplayName = SanitizeName(Name)
      // and we MUST send "" or omit the key so the operator can't accidentally
      // poison the slot with a stale value (see TestReplaceDoesNotInherit…).
      const payload = { name, dojo, danGrade: danGrade || undefined };
      if (withZekken && zekken) payload.displayName = zekken;
      await window.API.addParticipant(c.id, payload, password);
      if (!mountedRef.current) return;
      setAddName(""); setAddDojo(""); setAddDanGrade(""); setAddZekken(""); setShowAddForm(false);
      showToast(`${name} added`);
    } catch (err) {
      if (!mountedRef.current) return;
      showToast(err.message, "error");
    } finally {
      if (mountedRef.current) setAddLoading(false);
    }
  };

  const handleReplaceParticipant = async () => {
    if (!replaceTarget) return;
    const name = replaceName.trim(), dojo = replaceDojo.trim(), danGrade = replaceDanGrade.trim();
    const zekken = replaceZekken.trim();
    // Same validation as add: an engi name must fit the side's shape on edit
    // too (both member names for a pair, one competitor for solo). A name left
    // as it is is not judged: once the draw is made the setting is locked, so
    // the dojo, grade or zekken of a row that no longer fits must still save.
    const nameKept = name === (replaceTarget.name || "").trim();
    const formErr = participantFormError({ name, dojo, shape: nameKept ? null : engiSide, settingLocked: engiLocked });
    if (formErr) { showToast(formErr, "error"); return; }
    // Capture the old name before the await so the success toast is accurate
    // even if replaceTarget has changed by the time the response arrives.
    const oldName = replaceTarget.name;
    const targetPid = window.checkinApiPid(replaceTarget);
    const targetSource = replaceTarget.source || "";
    setReplaceLoading(true);
    try {
      // Build metadata from danGrade so the edited grade actually persists:
      // the backend prefers Metadata over danGrade when Metadata is non-empty,
      // so forwarding the old replaceTarget.metadata blindly would discard any
      // grade change. Slots 1+ are preserved via the shared buildPlayerMetadata
      // helper (mirrored from updateCompetition).
      //
      // displayName handling: zekken comps: forward the operator's value (or
      // "" so the backend re-derives via SanitizeName(name)). Non-zekken comps:
      // ALWAYS send "": otherwise stale "A. SMITH" from the replaced slot
      // would carry over and corrupt the 3-column CSV row.
      const metadata = window.buildPlayerMetadata(danGrade, replaceTarget.metadata);
      const payload = { name, dojo, displayName: withZekken ? zekken : "", source: targetSource };
      if (metadata !== undefined) payload.metadata = metadata;
      const updated = await window.API.replaceParticipant(c.id, targetPid, payload, password);
      if (!mountedRef.current) return;
      setReplaceTarget(null);
      showToast(oldName === updated.name ? `Saved changes for ${updated.name}` : `Renamed ${oldName} to ${updated.name}`);
      if (updated.warnings && updated.warnings.length > 0) {
        updated.warnings.forEach(w => showToast(`Warning: ${w}`, "error"));
      }
    } catch (err) {
      if (!mountedRef.current) return;
      showToast(err.message, "error");
    } finally {
      if (mountedRef.current) setReplaceLoading(false);
    }
  };

  // Async so we can await onUpdate(): updateCompetition re-throws on
  // PUT failure now, so awaiting lets us gate the "Saved N participants"
  // toast on actual success. Pre-fix the rejection was swallowed and
  // the success + error toasts fired back-to-back.
  //
  // Split into two try blocks so local errors (parse / mint) get a
  // user-visible toast, while PUT failures only log here: the latter
  // are already toasted by updateCompetition's catch, so a second
  // toast would double up.
  const apply = async () => {
    let parsed;
    try {
      parsed = window.parseParticipantLines(lines, withZekken);

      // Reject rows missing a required column before sending. Catches a
      // misformatted paste (e.g. a two-column "Name, Dojo" line in a zekken
      // competition, parsed as {displayName: dojo, dojo: ""}) up front with an
      // actionable message, instead of relying on the server 400 round-trip.
      const rowProblems = validateRosterRows(parsed, withZekken, engiSide, engiLocked);
      if (rowProblems.length > 0) {
        const first = rowProblems[0];
        const label = first.name ? `"${first.name}"` : `line ${first.index + 1}`;
        const more = rowProblems.length > 1 ? ` (and ${rowProblems.length - 1} more)` : "";
        // The reason follows a colon: an engi row's reason is a whole sentence
        // (engiEntryProblem), the others a short phrase ("missing dojo").
        showToast(`Cannot save ${label}${more}: ${first.reason}`, "error");
        return;
      }

      // Tier-1: Duplicate detection: reject on perfect (normalizedName,
      // normalizedDojo) collision.  Uses name+dojo so two people from
      // different dojos with the same name are allowed.
      // Fallback mirrors the shared normalizer (lower → trim → collapse
      // internal whitespace) and guards undefined, so a missing
      // window.normalizeParticipantName can't miss dups or throw.
      const norm = window.normalizeParticipantName || (s => (s || '').toLowerCase().trim().replace(/\s+/g, ' '));
      const keySeen = new Map();
      const dupes = [];
      parsed.forEach(({ name, dojo }) => {
        const key = norm(name) + '|' + norm(dojo || '');
        // Label with name + dojo: identical names at different dojos are
        // allowed, so a name-only message can't show which line collided.
        const label = dojo ? `${name} (${dojo})` : name;
        if (keySeen.has(key)) { if (!dupes.includes(label)) dupes.push(label); }
        else keySeen.set(key, true);
      });
      if (dupes.length > 0) {
        showToast(`Duplicate participants detected: ${dupes.join(", ")}`, "error");
        return;
      }

      // Tier-2 near-duplicate warnings are computed server-side and returned
      // by the roster PUT (see doSave) so Go is the single source of truth:
      // the client no longer runs its own fuzzy pass (which would drift from
      // Go's algorithm).
    } catch (err) {
      // Local errors: parseParticipantLines throws on malformed input
      // (bad column counts, etc.). Surface so the user knows what went wrong.
      console.error("AdminParticipants: parse failed", err);
      showToast("Failed to parse participants: " + err.message, "error");
      return;
    }

    // Apply REPLACES the roster: anyone not in the box is dropped. With the
    // box no longer mirroring the saved list, a second Apply is always an
    // overwrite of a list the operator cannot see in the box, so ask first.
    // The counts in the question are the roster as it stood when the operator
    // clicked (the page they are looking at) and the rows in the box.
    if (players.length > 0) {
      const ok = await window.confirmDialog({
        title: "Replace the current list?",
        message: `This replaces the current ${pluralize(players.length, kindLabel)} with the ${parsed.length} in the box. Anyone not in the new list is removed; names already on the list keep their id and seed.`,
        confirmLabel: "Replace list",
        danger: true,
      });
      if (!ok) return;
    }

    // Minted AFTER the dialog, from the LATEST roster, as the PUT goes
    // (putRoster). The dialog can stand open for minutes, and a colleague
    // saving from another desk in that window re-renders this component with a
    // fresher `c`; minting before the wait would carry a pre-dialog snapshot
    // into the PUT and silently revert their change. The ids and seeds
    // preserved are the ones on the server now, a seed typed or a row moved
    // here whose answer the page does not show yet included.
    await doSave(parsed);
  };

  // doSave performs the PUT and shows the success toast. The roster PUT
  // returns server-authoritative near-duplicate warnings; the save has
  // already committed (warnings are non-blocking), so we surface them in a
  // post-save informational banner the operator can review and dismiss.
  const doSave = async (parsed) => {
    // Clear any stale banner from a previous import up front, so a cancelled
    // or failed save can't leave a misleading "Saved: …" banner on screen.
    setNearDupPending(null);
    try {
      // putRoster spreads the LATEST competition, not the one apply() captured
      // before its confirm dialog: every field except `players` must be
      // whatever the server holds now, and the roster is minted from the
      // latest known one as the PUT goes.
      let minted = null;
      let mintError = null;
      const warnings = await putRoster((players) => {
        try {
          minted = mintParticipantIds(rosterRef.current.id, players, parsed);
        } catch (err) {
          // mintParticipantIds can throw on unexpected shape.
          mintError = err;
          return null;
        }
        return minted.np;
      }, { replace: true });
      if (mintError) {
        console.error("AdminParticipants: mint failed", mintError);
        if (mountedRef.current) showToast("Failed to parse participants: " + mintError.message, "error");
        return;
      }
      const { np, added, updatedCount } = minted;

      // Bail if we unmounted during the in-flight PUT: see mountedRef
      // declaration above. showToast is safe (lifted to AdminApp, still
      // mounted on logout-free navigation), but setImportSummary targets
      // this component's local state.
      if (!mountedRef.current) return;

      // A real save returns the warnings array (possibly empty), as
      // AdminApp's updateCompetition always does. An onUpdate that returns
      // nothing reported no save, so don't show a "Saved" toast for it.
      if (warnings === undefined) return;

      let msg = `Saved ${pluralize(np.length, kindLabel)}`;
      if (added > 0 || updatedCount > 0) {
        msg += ` (${added} new, ${updatedCount} updated)`;
      }
      if (parsed.some((row) => row.checkInIgnored)) msg += `. ${PASTED_CHECK_IN_NOT_APPLIED}`;
      showToast(msg);
      setImportSummary(null);
      setText("");
      const hasWarnings = Array.isArray(warnings) && warnings.length > 0;
      setNearDupPending(hasWarnings ? { pairs: warnings } : null);
      // Navigate to the next action after a clean apply, rather than back to
      // the dashboard (operator ruling): a competition still in setup goes to
      // the Overview checklist (it names the next step: seeds and settings,
      // then generate the draw); a started competition goes to Scoring (the
      // same destination as this page's own "Go to Scoring" CTA). When the
      // save surfaced near-duplicate warnings, stay put so they can review
      // the banner before navigating away.
      if (!hasWarnings && onSection) {
        if (isSetup) onSection("overview");
        else if (isStarted) onSection("scores");
      }
    } catch (err) {
      // The list changed on another device after the operator was asked to
      // replace it: nothing was saved, the page shows the list as it stands
      // and the pasted list stays in the box for one tap to apply it again.
      if (err && err.code === "roster_changed") {
        if (mountedRef.current) showToast(ROSTER_CHANGED_BEFORE_APPLY, "error");
        return;
      }
      // PUT failure path. updateCompetition already showed an error
      // toast for the user; log here so the dev console has the stack
      // for diagnosis but don't emit a second toast.
      console.error("AdminParticipants: PUT failed", err);
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    handleFile(file);
  };

  const pasteFromExcel = async () => {
    try {
      const clipboardText = await navigator.clipboard.readText();
      // Same teardown-race guard as apply() / addSlot: gate the
      // post-await setText so a navigate-away during clipboard read
      // doesn't fire setState on a dead component.
      if (!mountedRef.current) return;
      // Normalise tabs to commas, strip leading row numbers (e.g. "1, Name, Dojo")
      setText(parsePastedRows(clipboardText, (s) => s.replace(/\t/g, ", ").replace(/^\d+,\s*/, "")).join("\n"));
    } catch (err) {
      console.error("Paste failed", err);
      alert("Failed to read clipboard: " + err.message + "\n\nMake sure you have granted clipboard permissions.");
    }
  };

  const downloadTemplate = () => {
    const content = participantTemplateCSV(c);
    const blob = new Blob([content], { type: "text/csv" });
    downloadBlob(blob, "participants_template.csv");
  };

  const isSetup = !c.status || c.status === "setup";
  const isDrawReady = c.status === "draw-ready";
  const isStarted = !isSetup && !isDrawReady;
  // Seeds and the roster ORDER are locked while the draw exists (discard it
  // first) and for good once the competition has started, when the list is
  // shown in competitor-number order and a seed no longer means anything.
  // The roster itself stays editable after the start (bc-pnum ruling 1: a
  // clean Apply on a started competition goes to Scoring), so the paste box
  // and CSV import only lock in draw-ready.
  //
  // THE owner of that rule: the card-level seed buttons, every row's drag
  // handle / move arrows and the seed-rank input all ask seedsLocked rather
  // than re-spelling `isDrawReady || isStarted`, and every lock title comes
  // from seedsLockedTitle, so the surfaces cannot lock at different moments
  // or explain the same lock in different words.
  const seedsLocked = isDrawReady || isStarted;
  const seedsLockedTitle = (action) => (isStarted ? "The competition has started; the order and seeds are fixed" : `Discard the draw to ${action}`);

  // Rows already stored that the current "Competitors per side" setting
  // would refuse today (a pair row after Single competitors was picked, a
  // one-name row after Two competitors (pairs) was). The setting is locked once the draw is
  // made, so nothing blocks; the notice below names the rows and the way out. The
  // entry rule (engiEntryProblem) is the one judge, as at every entry door.
  const engiMisfits = engiSide
    ? (c.players || []).filter((p) => engiEntryProblem(p.name, engiSide))
    : [];
  const engiMisfitNames = engiMisfits.slice(0, 5).map((p) => (p.name || "").trim() || "(no name)").join("; ")
    + (engiMisfits.length > 5 ? `; and ${engiMisfits.length - 5} more` : "");

  // Apply appears twice (card head and below the preview) and both buttons are
  // the SAME action, so the enabled rule and its reason live here once. An
  // empty box must not be applicable: Apply replaces the roster, so applying
  // nothing would wipe it.
  const applyDisabled = !!seedProblem || isDrawReady || lines.length === 0;
  const applyTitle = isDrawReady
    ? "Discard the draw to apply roster changes"
    : lines.length === 0 ? "Paste or import a list first" : undefined;
  // Same reason: the unsaved-list marker sits beside each Apply button.
  const unappliedNote = rosterDirty && !isDrawReady
    ? <span className="unapplied-note">● Not applied yet</span>
    : null;

  // A roster the server could not read arrives as an empty one. Shown as
  // such, the page invited a paste over it; every roster write is
  // refused until the file is repaired, so the file's own notice replaces
  // the whole page. Its Reload re-fetches the competition, so a repaired
  // file shows without leaving the page (operator decision D28); a host that
  // passes no refresh gets the page reloaded instead.
  const rosterIssues = rosterUnreadableIssues(c);
  if (rosterIssues.length > 0) {
    const reload = onRefreshCompetition || (() => window.location.reload());
    return <DataIssueBanner issues={rosterIssues} competition={c} onReload={reload} />;
  }

  return (
    <>
      {isDrawReady && (
        <div className="alert alert--warn" style={{ marginBottom: 12 }}>
          Draw generated: the roster order and seeds are locked. Discard the draw (from the competition header) to change them. A competitor’s details can still be changed with the Edit button; check-in continues at the registration desk.
        </div>
      )}
      {engiMisfits.length > 0 && (
        <div className="alert alert--warn" role="status" data-testid="engi-shape-notice" style={{ marginBottom: 12 }}>
          {engiMisfits.length === 1 ? "1 saved row does not" : `${engiMisfits.length} saved rows do not`} fit
          {engiSide === "solo" ? " this competition, which takes single competitors" : " this competition, which takes pairs"}: {engiMisfitNames}.
          {isStarted
            ? " The competition has started, so \"Competitors per side\" can no longer be changed. Applying a pasted list with rows like these is refused."
            : isDrawReady
              ? " Edit the rows, or discard the draw (from the competition header) to change \"Competitors per side\" in Settings."
              : " Edit the rows, or change \"Competitors per side\" in Settings. Applying a pasted list with rows like these is refused."}
        </div>
      )}
      {isStarted && (
        <div style={{ marginBottom: 16, display: "flex", justifyContent: "flex-end" }}>
          <button type="button" className="btn btn--primary" onClick={() => onSection("scores")}>Go to Scoring</button>
        </div>
      )}
      {/* Setup next-step cue: connects this landing page to the rest of the
          preparation flow. Adding the roster here doesn't tell the operator
          what comes next (the Generate draw button lives in the page header,
          the full checklist on Overview), so state it explicitly. */}
      {isSetup && (
        <div className="card" style={{ marginBottom: 16, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <div className="card__title" style={{ marginBottom: 2 }}>
              {players.length >= 2 ? "Roster ready. Next: generate the draw" : "Add your roster to begin"}
            </div>
            <div className="card__sub">
              {players.length >= 2
                ? `${players.length} ${c.kind === "team" ? "teams" : "participants"} added. Optionally assign seeds, then continue to Overview to generate the draw.`
                : `Add at least 2 ${c.kind === "team" ? "teams" : "participants"}, then you can generate the draw.`}
            </div>
          </div>
          {/* When the roster is ready the next action is generating the draw,
              which lives on the Overview page. Make that a primary CTA so the
              next step is obvious; before the roster is ready, keep a low-key
              link to the full setup checklist. */}
          <button
            type="button"
            className={players.length >= 2 ? "btn btn--primary" : "btn"}
            onClick={() => onSection("overview")}
          >
            {players.length >= 2 ? "Continue to draw setup" : "View setup steps"}
          </button>
        </div>
      )}
      <div className={`row row--participants${emptyRoster ? " row--participants-single" : ""}`}>
        {!emptyRoster && (
        <div className="card">
          <div className="card__head">
            <div>
              {/* Check-in is not on this page: the registration desk owns it
                  (operator ruling, bc-prow). This card orders and seeds. */}
              <div className="card__title">Ordering & seeding</div>
              {/* The saved roster's size lives here, since this card IS the
                  saved roster: the paste box opposite starts empty, so its own
                  sub-line counts what is typed there and nothing else. */}
              <div className="card__sub">{pluralize(players.length, kindLabel)} · {seededRanks(players).length} seeded</div>
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              {/* draw-ready lock: seed mutations disabled until the draw is discarded. */}
              <button className="btn btn--sm" type="button" onClick={shuffleUnseeded} disabled={players.length === 0 || seedsLocked} title={seedsLocked ? seedsLockedTitle("shuffle seeds") : "Shuffle unseeded players"}>Shuffle unseeded</button>
              <button className="btn btn--sm" type="button" onClick={() => seedFileRef.current?.click()} disabled={players.length === 0 || seedsLocked} title={seedsLocked ? seedsLockedTitle("import seeds") : players.length === 0 ? "Add participants first" : undefined}>Import seeds (CSV)</button>
              <input ref={seedFileRef} type="file" accept=".csv,.txt,text/csv,text/plain" style={{ display: "none" }} onChange={(e) => handleSeedFile(e.target.files[0])} />
              {/* Lone destructive action: ghost-danger, set apart from the constructive seeding buttons. */}
              <button className="btn btn--sm btn--ghost btn--danger" type="button" onClick={clearAllSeeds} disabled={seedsLocked} title={seedsLocked ? seedsLockedTitle("clear seeds") : "Remove all seed ranks"}>Clear seeds</button>
            </div>
          </div>
          <div className="card__body" style={{ paddingTop: 0, paddingBottom: 8 }}>
            <div className="field__hint" style={{ marginBottom: 12 }}>
              Assign seed ranks (1, 2, 3…) to separate top players. Seeds 1 and 2 will be placed on opposite sides of the bracket.
              Drag rows to change order.
            </div>
            {players.length > 0 && (
              <div style={{ position: "relative", marginBottom: 8 }}>
                <input
                  className="input"
                  type="search"
                  aria-label="Search participants"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  onKeyDown={e => e.key === "Escape" && setSearchQuery("")}
                  placeholder="Search name, dojo…"
                  style={{ width: "100%", paddingRight: trimmedSearch ? 28 : undefined }}
                />
                {trimmedSearch && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    style={{ position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: "var(--ink-3)", fontSize: 14, padding: 2, display: "flex", alignItems: "center", justifyContent: "center" }}
                    aria-label="Clear search"
                  ><Icon name="x" size={14} /></button>
                )}
              </div>
            )}
          </div>
          {!!seedProblem && (
            <div className="alert alert--error" style={{ margin: "0 16px 16px" }} data-testid="seed-gap-banner">
              <Icon name="alert-circle" className="icon-lead" />{seedProblem} The draw cannot run until the seeding is fixed.
            </div>
          )}
          {seedImportResult && (
            <div style={{ margin: "0 16px 12px" }}>
              <div className="alert alert--success" style={{ marginBottom: 6 }}>
                <Icon name="check" className="icon-lead" />Matched {seedImportResult.updatedCount} of {seedImportResult.totalRows} seeded players.
              </div>
              {seedImportResult.unmatched.length > 0 && (
                <div className="alert alert--warn">
                  <Icon name="alert-circle" className="icon-lead" />{seedImportResult.unmatched.length} row{seedImportResult.unmatched.length !== 1 ? "s" : ""} not matched:
                  <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                    {seedImportResult.unmatched.map(({ name, suggestion }) => (
                      <li key={name}>{name}{suggestion ? <span style={{ color: "var(--ink-3)" }}>, did you mean <em>{suggestion}</em>?</span> : ""}</li>
                    ))}
                  </ul>
                </div>
              )}
              <button type="button" className="btn btn--sm" style={{ marginTop: 4 }} onClick={() => setSeedImportResult(null)}>Dismiss</button>
            </div>
          )}
          {allSources.length > 0 && (
            <div style={{ padding: "0 16px 10px", display: "flex", gap: 6, flexWrap: "wrap" }}>
              <PillButton active={!sourceFilter} onClick={() => setSourceFilter(null)}>All</PillButton>
              {allSources.map(t => (
                <PillButton key={t} active={sourceFilter === t} onClick={() => setSourceFilter(sourceFilter === t ? null : t)}>{t}</PillButton>
              ))}
            </div>
          )}
          {isSetup && (
            <div style={{ padding: "0 16px 12px" }}>
              {!showAddForm ? (
                <button className="btn btn--sm" type="button" onClick={() => setShowAddForm(true)}>+ Add participant</button>
              ) : (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
                  <div>
                    <div className="field__label field__label--required" id="participant-add-name-label" style={{ fontSize: 11 }}>{engiNameFieldLabel(engiSide)}</div>
                    <input className="input" aria-required="true" aria-labelledby="participant-add-name-label" style={{ width: 160 }} value={addName} onChange={e => setAddName(e.target.value)} placeholder={engiSide === "pair" ? "Member 1 - Member 2" : "Full name"} />
                  </div>
                  {withZekken && (
                    <div>
                      <div className="field__label" id="participant-add-zekken-label" style={{ fontSize: 11 }}>Zekken</div>
                      <input className="input" aria-labelledby="participant-add-zekken-label" style={{ width: 120 }} value={addZekken} onChange={e => setAddZekken(e.target.value)} placeholder="Auto if blank" />
                    </div>
                  )}
                  <div>
                    <div className="field__label field__label--required" id="participant-add-dojo-label" style={{ fontSize: 11 }}>Dojo</div>
                    <input className="input" aria-required="true" aria-labelledby="participant-add-dojo-label" style={{ width: 140 }} value={addDojo} onChange={e => setAddDojo(e.target.value)} placeholder="Dojo" />
                  </div>
                  <div>
                    <div className="field__label" id="participant-add-dan-label" style={{ fontSize: 11 }}>Dan grade</div>
                    <input className="input" aria-labelledby="participant-add-dan-label" style={{ width: 100 }} value={addDanGrade} onChange={e => setAddDanGrade(e.target.value)} placeholder="e.g. 3 Dan" />
                  </div>
                  <button type="button" className="btn btn--sm btn--primary" disabled={addLoading || !addName.trim() || !addDojo.trim()} onClick={handleAddParticipant}>
                    {addLoading ? "Adding…" : "Add"}
                  </button>
                  <button type="button" className="btn btn--sm" onClick={() => { setShowAddForm(false); setAddName(""); setAddDojo(""); setAddDanGrade(""); setAddZekken(""); }}>Cancel</button>
                </div>
              )}
            </div>
          )}
          {revealSheet && (
            <RevealCompetitorSheet {...revealSheet} onClose={() => setRevealSheet(null)} showToast={showToast} />
          )}
          {replaceTarget && (
            <div role="dialog" aria-modal="true" aria-labelledby="edit-modal-title" ref={editOpenedRef} onClickCapture={editOnClickCapture} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={e => { if (e.target === e.currentTarget) setReplaceTarget(null); }}>
              <EscapeListener onClose={() => setReplaceTarget(null)} />
              <div className="card" style={{ minWidth: 320, maxWidth: 420, margin: 16 }}>
                <div className="card__head"><div id="edit-modal-title" className="card__title">Edit {replaceTarget.name}</div></div>
                <div className="card__body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div>
                    <div className="field__label field__label--required" id="participant-replace-name-label">{engiNameFieldLabel(engiSide)}</div>
                    <input className="input" aria-required="true" aria-labelledby="participant-replace-name-label" value={replaceName} onChange={e => setReplaceName(e.target.value)} placeholder={engiSide === "pair" ? "Member 1 - Member 2" : "Replacement name"} />
                  </div>
                  {withZekken && (
                    <div>
                      <div className="field__label" id="participant-replace-zekken-label">Zekken</div>
                      <input className="input" aria-labelledby="participant-replace-zekken-label" value={replaceZekken} onChange={e => setReplaceZekken(e.target.value)} placeholder="Auto-derived if blank" />
                    </div>
                  )}
                  <div>
                    <div className="field__label field__label--required" id="participant-replace-dojo-label">Dojo</div>
                    <input className="input" aria-required="true" aria-labelledby="participant-replace-dojo-label" value={replaceDojo} onChange={e => setReplaceDojo(e.target.value)} placeholder="Dojo" />
                  </div>
                  <div>
                    <div className="field__label" id="participant-replace-dan-label">Dan grade</div>
                    <input className="input" aria-labelledby="participant-replace-dan-label" value={replaceDanGrade} onChange={e => setReplaceDanGrade(e.target.value)} placeholder="e.g. 3 Dan" />
                  </div>
                  {replaceTarget.id ? (
                    <div className="field__hint">ID, seed, and check-in state are preserved. Seed rankings are updated to match the new name automatically.</div>
                  ) : (
                    // bc-pnum: PUT .../participants/ with an empty id segment
                    // matches no route at all (checkinApiPid returns "" for
                    // this row); block the write client-side rather than
                    // toasting the resulting generic failure.
                    <div className="field__hint">{NO_ID_HINT}</div>
                  )}
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                    <button type="button" className="btn" onClick={() => setReplaceTarget(null)}>Cancel</button>
                    <button type="button" className="btn btn--primary" disabled={replaceLoading || !replaceName.trim() || !replaceDojo.trim() || !replaceTarget.id} title={replaceTarget.id ? undefined : NO_ID_HINT} onClick={handleReplaceParticipant}>
                      {replaceLoading ? "Saving…" : "Save"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
          {players.length === 0 ? (
            <EmptyState icon="sprout" title="No participants yet" message={'Add names on the right, then "Apply".'} style={{ padding: 24 }} />
          ) : (
            <div className="seed-list">
              {/* When a source filter is active, reorder controls would operate on */}
              {/* full-list indices but rows are filtered: so they'd swap with hidden */}
              {/* neighbours. Disable reordering until the filter is cleared. */}
              {(sourceFilter || trimmedSearch) && (
                <div className="field__hint" style={{ padding: "0 16px 8px" }}>
                  {visiblePlayers.length < players.length && `Showing ${visiblePlayers.length} of ${players.length}. `}
                  Reordering disabled while a filter is active. Clear all filters to drag rows or use the arrows.
                </div>
              )}
              {visiblePlayers.length === 0 && (trimmedSearch || sourceFilter) && (
                <div className="empty" style={{ padding: "16px 24px" }}>
                  {sourceFilter
                    ? "No participants match current filters."
                    : `No match for "${trimmedSearch}".`}
                </div>
              )}
              {visiblePlayers.map((p) => {
                const i = players.indexOf(p);
                // draw-ready lock: reordering (and all seed mutations) disabled until the draw is discarded.
                // Filter-active check is kept separate so both reasons can coexist.
                // Also locked once the competition has started: the list is
                // then in competitor-number order, so a roster-index move would
                // act on a row other than the one shown, and re-rank live seeds.
                const reorderDisabled = !!sourceFilter || !!trimmedSearch || seedsLocked;
                return (
                  <div
                    key={window.checkinPid(p)}
                    className={`seed-row ${p.seed ? "has-seed" : ""} ${dragOverIdx === i ? "seed-row--drop-target" : ""}`}
                    draggable={!reorderDisabled}
                    onDragStart={() => { if (reorderDisabled) return; dragIdxRef.current = i; }}
                    onDragOver={(e) => { if (reorderDisabled) return; e.preventDefault(); setDragOverIdx(i); }}
                    onDragLeave={() => { if (dragOverIdx === i) setDragOverIdx(null); }}
                    onDrop={() => {
                      // Clear both refs on disabled path: if the row went
                      // disabled mid-drag (e.g. draw-ready via SSE) a stale
                      // dragIdxRef would corrupt the next legitimate drop.
                      if (reorderDisabled) { dragIdxRef.current = null; setDragOverIdx(null); return; }
                      if (dragIdxRef.current !== null) moveSeedRow(dragIdxRef.current, i);
                      dragIdxRef.current = null;
                      setDragOverIdx(null);
                    }}
                    style={{ cursor: reorderDisabled ? "default" : "grab" }}
                  >
                    {/* The lock wording comes from seedsLockedTitle, the same
                        owner as the card-level seed buttons, so the handle
                        cannot describe the lock in words of its own. */}
                    <span className="seed-row__handle" aria-hidden="true" title={seedsLocked ? seedsLockedTitle("reorder") : reorderDisabled ? "Clear filters/search to reorder" : "Drag to reorder"}><Icon name="grip-vertical" /></span>
                    <div className="seed-row__line">
                      <div className="seed-row__who">
                        <div className="seed-row__name" title={p.name}>
                          <NumberedName name={p.name} number={p.number} />
                        </div>
                        {p.source && <span className="tag-badge">{SOURCE_LABEL[p.source] || p.source}</span>}
                      </div>
                      {/* No participant id here (operator ruling, bc-prow,
                          reversing bc-pnum 1e): the id is plumbing, and an
                          id-less row is named by the data-issues banner. The
                          dojo carries a title because it ellipsises and it is
                          what tells two same-named competitors apart. */}
                      <span className="seed-row__dojo" title={p.dojo}>{p.dojo}</span>
                    </div>
                    <div className="seed-row__actions">
                      <div className="seed-row__move">
                        <button type="button" className="btn btn--sm btn--icon-sm" onClick={() => moveSeedRow(i, i - 1)} disabled={i === 0 || reorderDisabled} aria-label="Move up"><Icon name="arrow-up" size={14} /></button>
                        <button type="button" className="btn btn--sm btn--icon-sm" onClick={() => moveSeedRow(i, i + 1)} disabled={i === players.length - 1 || reorderDisabled} aria-label="Move down"><Icon name="arrow-down" size={14} /></button>
                      </div>
                      {/* Editable in setup AND draw-ready: the single-competitor PUT
                          accepts both and cascades a draw-ready rename into the
                          draw (engine.ReplaceParticipantInDrawTx, mp-et2); it 409s
                          once the competition has started, so the pencil goes then.
                          Operator ruling bc-prow, reversing the 26dcd631 hide. */}
                      {revealPerson && p.id && (
                        <button type="button" className="btn btn--sm seed-row__reveal" onClick={() => showRevealLink(p)} aria-label={`Reveal link for ${p.name}`}>Reveal link</button>
                      )}
                      {(isSetup || isDrawReady) && (
                        <button type="button" className="btn btn--sm btn--icon-sm" title={`Edit ${p.name}`} onClick={() => { setReplaceTarget(p); setReplaceName(p.name); setReplaceDojo(p.dojo); setReplaceDanGrade(p.danGrade || ""); setReplaceZekken(withZekken ? (p.displayName || "") : ""); }} aria-label={`Edit ${p.name}`}><Icon name="pencil" size={14} /></button>
                      )}
                    </div>
                     <window.StableInput
                        className="seed-row__input"
                        type="number"
                        placeholder="-"
                        aria-label={`Seed rank for ${p.name}`}
                        value={p.seed || ""}
                        onChange={(val) => updateSeed(i, val)}
                        autoSelect={false}
                        disabled={seedsLocked}
                      />
                  </div>
                );
              }
              )}
            </div>
          )}
        </div>
        )}
        <div className="card">
          <div className="card__head card__head--wrap">
            <div className="card__head-main">
              <div className="card__title">{c.kind === "team" ? "Team list" : "Participant list"}</div>
              <div className="card__sub">
                {/* Describes the BOX, not the roster: the box is an input for
                    a new list and mounts empty, so a count here would read
                    "0" over a competition that has a full saved roster. The
                    roster's own size is on the Ordering & seeding card. */}
                {lines.length === 0 ? "Empty" : pluralize(lines.length, "line")} · One per line <span className="participants-example">Example: {c.kind === "team" ? "Tora A, Tora Dojo London" : engiSide === "pair" ? (c.withZekkenName ? "Emi Sasaki - Ren Fujita, SASAKI - FUJITA, Getsurin, 3" : "Emi Sasaki - Ren Fujita, Getsurin, 3") : c.withZekkenName ? "Akira Tanaka, TANAKA, Gyokusen, 3" : "Akira Tanaka, Gyokusen, 3"}</span>
              </div>
              <div className="field__hint" style={{ marginTop: 2, fontSize: 11 }}>
                Format: &ldquo;{rosterFormat}&rdquo;
                <br />Dan is the kendo grade. It can be left out.
                <br /><button type="button" className="btn btn--link" onClick={downloadTemplate}>Download CSV template</button>
              </div>
            </div>
            {/* draw-ready lock: roster mutations (paste, apply, CSV import) disabled until the draw is discarded */}
            <div className="card__head-actions">
              {unappliedNote}
              <button className="btn btn--sm" type="button" onClick={pasteFromExcel} disabled={isDrawReady} title={isDrawReady ? "Discard the draw to edit participants" : "Reads clipboard and converts tab-separated values (e.g. from Excel) to CSV"}>Paste clipboard</button>
              <button className="btn btn--sm btn--primary" type="button" onClick={apply} disabled={applyDisabled} title={applyTitle}>Apply changes</button>
            </div>
          </div>

          {/* A real button, so the import is reachable and operable by keyboard
              (Tab, then Enter or Space) and takes the shared focus ring. The
              file input sits outside it: a button holds no interactive content.
              The format and example live in the card head alone. */}
          <div className="dropzone-row">
            <button
              type="button"
              className={`dropzone ${dragOver ? "dropzone--active" : ""}`}
              disabled={isDrawReady}
              title={isDrawReady ? "Discard the draw to edit participants" : undefined}
              onClick={() => { if (!isDrawReady) fileRef.current?.click(); }}
              onDragOver={(e) => { if (isDrawReady) return; e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { if (isDrawReady) { e.preventDefault(); setDragOver(false); return; } onDrop(e); }}
            >
              <Icon name="upload" size={28} className="dropzone__icon" />
              <span className="dropzone__title">{dragOver ? "Drop the CSV file" : "Choose or drop a CSV file"}</span>
            </button>
            <input ref={fileRef} type="file" accept=".csv,.txt,text/csv,text/plain" hidden onChange={(e) => handleFile(e.target.files[0])} />
          </div>

          {/* Sample roster: only offered while there is no roster and the box
              is empty, so it can't clobber an in-progress list or read "No
              list yet" over a saved one. Fills the textarea for review; the
              operator still clicks "Apply changes" to save. */}
          {!isDrawReady && emptyRoster && lines.length === 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <span className="field__hint" style={{ margin: 0 }}>
                No list yet? Fill with a sample {c.kind === "team" ? "team " : ""}roster:
              </span>
              <div className="radio-group" style={{ gap: 6 }}>
                <button type="button" className="radio-pill" onClick={() => fillSample(8)}>Small (8)</button>
                <button type="button" className="radio-pill" onClick={() => fillSample(16)}>Medium (16)</button>
                <button type="button" className="radio-pill" onClick={() => fillSample(32)}>Large (32)</button>
              </div>
            </div>
          )}

          {importSummary && (
            <div className="alert alert--success" style={{ marginBottom: 12, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span><Icon name="check" size={14} className="icon-lead" />Loaded <strong>{importSummary.newCount}</strong> entries. {importSummary.existingCount > 0 ? `This will replace ${importSummary.existingCount} existing ${c.kind === "team" ? "teams" : "players"} on Apply.` : ""}</span>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setImportSummary(null)}>Dismiss</button>
            </div>
          )}

          {nearDupPending && (
            <div className="alert alert--warn" style={{ marginBottom: 12 }} data-testid="near-dup-banner">
              <div style={{ marginBottom: 6, fontWeight: 600 }}>Saved: but these entries look like possible duplicates. Review them:</div>
              <ul style={{ margin: "0 0 8px 16px", padding: 0 }}>
                {nearDupPending.pairs.map((w) => (
                  <li key={`${w.a}||${w.b}`}><strong>{w.a}</strong> and <strong>{w.b}</strong> <span style={{ color: "var(--ink-3)", fontSize: 12 }}>({w.score})</span></li>
                ))}
              </ul>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button"
                  className="btn btn--sm"
                  data-testid="near-dup-dismiss"
                  onClick={() => setNearDupPending(null)}
                >Dismiss</button>
              </div>
            </div>
          )}
          <LinedTextarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={14}
            placeholder={c.kind === "team" ? "Tora A, Tora Dojo London" : engiSide === "pair" ? (c.withZekkenName ? "Akira Tanaka - Yuki Tanaka, TANAKA - TANAKA, Gyokusen" : "Akira Tanaka - Yuki Tanaka, Gyokusen") : c.withZekkenName ? "Akira Tanaka, TANAKA, Gyokusen" : "Akira Tanaka, Gyokusen"}
          />
          <div className="field__hint" style={{ marginTop: 6 }}>“Apply changes” saves this list as the roster and clears the box. Applying over an existing roster replaces it; names already on the roster keep their id and seed (case-insensitive match).</div>
          {lines.length > 0 && (() => {
            const previewLimit = showAllPreview ? lines.length : 10;
            const preview = window.parseParticipantLines(lines.slice(0, previewLimit), withZekken);
            const nameCol = engiSide === "pair" ? "Name 1 - Name 2" : "Name";
            const cols = withZekken ? [nameCol, "Zekken", "Dojo", "Dan"] : [nameCol, "Dojo", "Dan"];
            // Raw parsed paste lines may be blank or repeated before validation,
            // so a row is keyed by what it shows and how many rows above show
            // the same.
            const seen = new Map();
            const rows = preview.map((p) => {
              const shown = [p.name, p.displayName, p.dojo, p.danGrade].join("\u0000");
              const n = (seen.get(shown) || 0) + 1;
              seen.set(shown, n);
              return { p, key: `${shown}\u0000${n}` };
            });
            return (
              <div style={{ marginTop: 8, overflowX: "auto" }}>
                <table className="parse-preview">
                  <thead><tr>{cols.map(h => <th key={h}>{h}</th>)}</tr></thead>
                  <tbody>{rows.map(({ p, key }) => (
                    <tr key={key}>
                      <td className={!p.name ? "cell--missing" : ""}>{p.name || "-"}</td>
                      {withZekken && <td className={!p.displayName ? "cell--missing" : ""}>{p.displayName || "-"}</td>}
                      <td className={!p.dojo ? "cell--missing" : ""}>{p.dojo || "-"}</td>
                      <td>{p.danGrade || "-"}</td>
                    </tr>
                  ))}</tbody>
                </table>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
                  <div className="field__hint">Preview of {Math.min(lines.length, previewLimit)} of {lines.length} rows</div>
                  {lines.length > 10 && (
                    <button type="button" className="btn btn--ghost btn--sm" style={{ color: "var(--accent)", padding: "2px 6px" }} onClick={() => setShowAllPreview(!showAllPreview)}>
                      {showAllPreview ? "Show less" : "Show all"}
                    </button>
                  )}
                </div>
              </div>
            );
          })()}
          {/* Repeat Apply at the bottom so the operator doesn't have to scroll
              back up after pasting/reviewing a long roster. The same handler,
              the same applyDisabled/applyTitle and the same unapplied note as
              the top button: only the render guard differs, since there is
              nothing to scroll past until the box holds a list. */}
          {lines.length > 0 && (
            <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, marginTop: 12 }}>
              {unappliedNote}
              <button className="btn btn--primary" type="button" onClick={apply} disabled={applyDisabled} title={applyTitle}>Apply changes</button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function participantSearchTarget(p) {
  return [p.name, p.displayName, p.dojo, p.danGrade].filter(Boolean).join(" ").toLowerCase();
}

window.AdminParticipants = AdminParticipants;

// ES export for the vitest suite: pure helpers only. Components remain
// behind the window.* global pattern to match the rest of admin_*.jsx.
export { mintParticipantIds, findSeedMatchIndex, participantSearchTarget, generateRosterText, validateRosterRows, participantTemplateCSV, participantFormError };
