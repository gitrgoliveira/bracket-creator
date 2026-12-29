// Sample tournament data + small pure utilities used across the app.
//
// Per T009 (NFR-006), HTTP and API-payload serializers were moved out:
//   - api_client*.jsx      : fetch / SSE / outbox
//   - api_serializers.jsx  : server payload normalizers (Go ↔ JS shape)
//
// What remains here:
//   - SAMPLE_TOURNAMENTS + the sample-data generators (build* / make* /
//     simulate* helpers): used by the standalone UI demo and tests.
//   - parseParticipantLines: the pasted-CSV → player-object parser used
//     by AdminParticipants. UI input parsing, not API.
//   - mergeMatchPatch: a pure state-merge helper consumed by patch.jsx.
//   - addMinutes, arraysEqual: tiny pure utilities consumed by multiple
//     screens; trivial enough that a separate util module would add
//     more navigation cost than the inlining saves.
//
// Tournament: a multi-day event held at a venue.
//   - has its own list of `courts` (Shiaijo): these are the physical concurrency unit.
//     Different competitions can share courts; concurrency depends on the courts assigned to each.
//   - holds many Competitions.
//
// Competition: one event within a tournament (e.g., "Men's Individual", "Women's Teams").
//   - kind: "individual" | "team"  (the only two kinds; any division, e.g.
//     Men's / Women's / Youth, is expressed in the competition name)
//   - format: "knockout" (direct elimination only) | "mixed" (pools + knockout) | "league" | "swiss"
//     Note: the sample generator (applyFormat) only simulates "mixed" fully;
//     "league" and "swiss" fall back to bracket-only display in demo data.
//   - has its own list of competitors (players or teams).
//   - has pools (optional) AND a bracket (optional). Both can coexist.
//   - assigned to a subset of tournament courts.
//
// Match: an atomic fight, owned by a pool or a bracket round. Stores court, scheduledAt,
// status, score. Score can be edited at any time by an admin.

// COMPETITION_DEFAULTS is the one owner of every create-time default
// (competition_shape.jsx); buildEmptyCompetition below reads it rather than
// restating the same literals a second time.
import { COMPETITION_DEFAULTS } from './competition_shape.jsx';

const DOJOS = ['Team Alpha', 'Team Beta', 'Team Chi', 'Team Delta', 'Team Epsilon', 'Team Eta', 'Team Gamma', 'Team Iota', 'Team Kappa', 'Team Lambda', 'Team Mu', 'Team Nu', 'Team Omega', 'Team Omicron', 'Team Phi', 'Team Pi', 'Team Psi', 'Team Rho', 'Team Sigma', 'Team Tau', 'Team Theta', 'Team Upsilon', 'Team Xi', 'Team Zeta'];
const FIRST = ['Aaron', 'Albus', 'Arthur', 'Benjamin', 'Bilbo', 'Bram', 'Caleb', 'Cersei', 'Charles', 'Daenerys', 'Daniel', 'Dylan', 'Eddard', 'Elijah', 'Emily', 'Finn', 'Frodo', 'Fyodor', 'Gabriel', 'Gandalf', 'George', 'Herman', 'Hermione', 'Hudson', 'Inigo', 'Isaac', 'Jackson', 'Jane', 'Jon', 'Kaden', 'Katniss', 'Kevin', 'Kurt', 'Legolas', 'Lewis', 'Liam', 'Luke', 'Mary', 'Mason', 'Michael', 'Moby', 'Nathan', 'Nathaniel', 'Neville', 'Nolan', 'Oliver', 'Oscar', 'Othello', 'Owen', 'Parker', 'Paul', 'Petyr', 'Philip', 'Quentin', 'Quinn', 'Quirinus', 'Ray', 'Robert', 'Ron', 'Ryan', 'Samwise', 'Sebastian', 'Steven', 'Sylvia', 'Thomas', 'Tristan', 'Tyrion', 'Ulysses', 'Uriel', 'Ursula', 'Victor', 'Vincent', 'Virginia', 'Voldemort', 'William', 'Willy', 'Xaro', 'Xavier', 'Yann', 'Ygritte', 'Yosef', 'Zachary'];
const LAST = ['Adams', 'Allen', 'Anderson', 'Asimov', 'Austen', 'Baelish', 'Baggins', 'Blake', 'Bradbury', 'Bronte', 'Carroll', 'Clark', 'Conan', 'Defoe', 'Dick', 'Dickens', 'Dostoevsky', 'Dumbledore', 'Evans', 'Everdeen', 'Gamgee', 'Granger', 'Green', 'Greenleaf', 'Hall', 'Hardy', 'Harris', 'Hawthorne', 'Herbert', 'Hernandez', 'Hill', 'Jackson', 'K Dick', 'K Le Guin', 'King', 'Lannister', 'Lee', 'Lewis', 'Longbottom', 'Lopez', 'Martel', 'Martin', 'Martinez', 'Melville', 'Montoya', 'Moore', 'Orwell', 'Plath', 'Quirrell', 'Rodriguez', 'Scott', 'Shakespeare', 'Shelley', 'Snow', 'Stark', 'Stoker', 'Targaryen', 'Taylor', 'Thomas', 'Thompson', 'Vonnegut', 'Walker', 'Weasley', 'White', 'Wilde', 'Wilson', 'Wonka', 'Woolf', 'Wright', 'Xhoan Daxos', 'Young', 'the Grey'];


function assignCourt(matchIdx, courts) {
  return courts[matchIdx % courts.length];
}

// mergeMatchPatch: `patch` merged onto the held match `existing`.
//
// `board` (bc-dfol, decision ship-disp-1 D2 (c)): the patch is the court
// console's board, sent over this device's court channel (publishBoardOverlay,
// court_bridge.jsx). A board marked `unsent` carries taps the server has not
// answered yet, so over a match held running or scheduled (started offline) it
// applies whatever the held scoreVersion (the console's taps are newer than any
// server copy the display holds), and the match it leaves follows the console:
// it carries the higher of the two versions, `followsConsole`,
// `followsConsoleAt` (when, for the release, consoleBoardExpired) and
// `consoleBase`, the server copy held before the first such board, which the
// release puts back. While a match follows the console every later board
// applies; one with nothing unsent (its taps landed, or were refused or
// discarded) clears the marks and takes the board's own scoreVersion, since the
// console's copy is then a server copy. A non-board running push (such as
// earlier taps landing while later taps are still unsent) leaves the board and
// marks untouched and only advances `consoleBase` and the held `scoreVersion`
// when newer; any non-running patch (a send back, a finished result, a
// decision, or a court/time patch) clears the marks and applies. The marks are
// the display's alone: no write or store reads them. `now` defaults to the
// clock.
function mergeMatchPatch(existing, patch, { board = false, now } = {}) {
  if (board && existing && patch && (existing.followsConsole === true
      || (patch.unsent === true && (existing.status === "running" || existing.status === "scheduled") && patch.status === "running"))) {
    return mergeConsoleBoard(existing, patch, now === undefined ? Date.now() : now);
  }
  // A status-less unmarked board (a kept board's final clearing broadcast) only
  // clears a match still following the console; a display that already moved on
  // (sent back, finished, or a newer server copy) keeps what it holds.
  if (board && patch && patch.status === undefined && patch.unsent !== true) return existing;
  // bc-dfol (decision ship-disp-1 D2 (c)): while the held match follows the
  // console's unsent taps, a non-board RUNNING push (e.g. earlier taps answered
  // at v+1 while another tap is still unsent) must not wipe the unsent taps or
  // clear the marks; it only advances consoleBase to the newer server copy and
  // takes the higher scoreVersion. Weigh the push against consoleBase, not the
  // board's higher version, so a push newer than consoleBase still advances it.
  if (!board && existing && patch && existing.followsConsole === true
      && existing.status === "running" && patch.status === "running") {
    const baseSource = existing.consoleBase || withoutConsoleMarks(existing);
    if (olderByScoreVersion(patch, baseSource) === true) return existing;
    const base = withoutConsoleMarks(mergeMatchFields(baseSource, patch));
    const next = { ...existing, consoleBase: base };
    if ((Number(patch.scoreVersion) || 0) > (Number(existing.scoreVersion) || 0)) {
      next.scoreVersion = patch.scoreVersion;
    }
    return next;
  }
  // bc-evts S5: a RUNNING push older by the server's scoreVersion than the
  // running match held (two pushes answered out of order) changes nothing.
  if (existing && patch && existing.status === "running" && patch.status === "running"
      && olderByScoreVersion(patch, existing) === true) return existing;
  return withoutConsoleMarks(mergeMatchFields(existing, patch));
}

// mergeMatchFields: the field-by-field merge every patch takes.
function mergeMatchFields(existing, patch) {
  const merged = { ...existing, ...patch };
  if (patch.court === "" || patch.court == null) merged.court = existing.court;
  if (patch.scheduledAt === "" || patch.scheduledAt == null) merged.scheduledAt = existing.scheduledAt;
  // bc-evts stage 4 review 1 (F1): the server leaves a 0 flag count out of a
  // match (`omitempty`), so the spread above kept the old count. A full match
  // result (it names a status; a court or time patch names none) that omits a
  // count says 0, for a match that carries flags: the presence of a count is
  // how a match is known to be engi, so the server cannot always send one.
  if (patch.status != null && (existing.flagsA != null || existing.flagsB != null)) {
    merged.flagsA = patch.flagsA ?? 0;
    merged.flagsB = patch.flagsB ?? 0;
  }
  // mp-pk7t: the server leaves `call` out of a match never called to its
  // shiaijo, so a copy of the match (it names a status) without one clears the
  // mark, unless that copy is older than the call (laterCall). A patch naming
  // no status leaves the mark, or sets the one it names (null: none).
  if (patch.status != null) merged.call = laterCall(patch, existing).call;
  if (merged.call == null) delete merged.call;
  return merged;
}

// laterCall: `match`, with the call to court of `other` when that one is the
// later. A call writes no score version and no result stamp, so two copies of
// a match that agree on both (and on the status) can still differ by it; then
// its own stamp (`call.at`, which only grows) says which copy is newer. Copies
// that differ in either are ordered by those, never by the call. Answers
// `match` itself when nothing changes.
function laterCall(match, other) {
  if (!match || !other || !other.call || match.status !== other.status) return match;
  if ((Number(match.scoreVersion) || 0) !== (Number(other.scoreVersion) || 0)) return match;
  if ((Number(match.modifiedAt) || 0) !== (Number(other.modifiedAt) || 0)) return match;
  const at = Number(match.call && match.call.at) || 0;
  return (Number(other.call.at) || 0) > at ? { ...match, call: other.call } : match;
}

// mergeConsoleBoard: a board taken over the held match (mergeMatchPatch).
function mergeConsoleBoard(existing, patch, now) {
  const merged = mergeMatchFields(existing, patch);
  if (patch.unsent !== true) {
    // A status-less clearing board (republishKeptBoard sends status: undefined
    // when taps were turned away after a send back or offline start): if the
    // server copy held before the board was not running and the board carries no
    // newer server version, restore consoleBase rather than keeping running.
    if (patch.status === undefined && existing.consoleBase
        && existing.consoleBase.status !== "running"
        && !((Number(patch.scoreVersion) || 0) > (Number(existing.consoleBase.scoreVersion) || 0))) {
      return releaseToBase(existing);
    }
    // The console's taps were answered: its copy is the server's word now. A
    // board naming only the match (the release, releaseKeptBoard) asserts no
    // copy, so the version the display holds stays for the guards that weigh it.
    if (patch.scoreVersion === undefined && patch.status !== undefined) delete merged.scoreVersion;
    return withoutConsoleMarks(merged);
  }
  delete merged.unsent;
  const held = Number(existing.scoreVersion) || 0;
  const shown = Number(patch.scoreVersion) || 0;
  if (held > shown) merged.scoreVersion = existing.scoreVersion;
  merged.followsConsole = true;
  merged.followsConsoleAt = now;
  merged.consoleBase = existing.followsConsole === true ? existing.consoleBase : withoutConsoleMarks(existing);
  return merged;
}

// withoutConsoleMarks: the match with the display's console marks taken off
// (and a board's `unsent`, which no held copy keeps). Answers the match itself
// when it carries none.
function withoutConsoleMarks(m) {
  if (!m || (m.followsConsole === undefined && m.followsConsoleAt === undefined
      && m.consoleBase === undefined && m.unsent === undefined)) return m;
  const out = { ...m };
  delete out.followsConsole;
  delete out.followsConsoleAt;
  delete out.consoleBase;
  delete out.unsent;
  return out;
}

// consoleBoardExpired: whether a match that follows the console has heard no
// board for longer than `keepMs` (the court display's freshnessMs,
// court_bridge.jsx, so the taps leave at the moment the dot turns red). Boards
// keep coming while the court console page that runs the shiaijo is open and
// its outbox holds the taps; an expired mark means the console is gone (P7,
// decision ship-disp-1 D2 (c)). When `askedAt` is passed (the display's tick),
// expiry also requires an ask made after `followsConsoleAt` on an earlier tick
// to have gone unanswered, so a timer-throttled display never releases before
// the console has a chance to answer. The ONE expiry test: heldFromConsole and
// the release ask it.
function consoleBoardExpired(match, now, keepMs, askedAt) {
  if (!match || match.followsConsole !== true) return false;
  const at = Number(match.followsConsoleAt) || 0;
  if (now - at <= keepMs) return false;
  if (askedAt !== undefined) return askedAt !== null && askedAt > at && now > askedAt;
  return true;
}

// heldFromConsole: whether a display keeps the match it holds over the copy a
// refetch or offline snapshot answered: the held copy follows the console
// (unexpired), and the fetched copy is running or scheduled (started offline
// while the start is still queued) and no newer by the server's scoreVersion.
// A newer copy or a completed one replaces it, unmarked.
function heldFromConsole(held, fetched, now, keepMs) {
  if (!held || !fetched || held.followsConsole !== true
      || (fetched.status !== "running" && fetched.status !== "scheduled")) return false;
  if (consoleBoardExpired(held, now, keepMs)) return false;
  return !((Number(fetched.scoreVersion) || 0) > (Number(held.scoreVersion) || 0));
}

// releaseToBase: restore a followed match back to the server copy held before
// the console's first board, unmarked.
function releaseToBase(match) {
  return withoutConsoleMarks(match.consoleBase || match);
}

// releaseConsoleBoard: an expired match put back to the server copy held
// before the console's first board, unmarked; any other match as it is.
function releaseConsoleBoard(match, now, keepMs, askedAt) {
  if (!consoleBoardExpired(match, now, keepMs, askedAt)) return match;
  return releaseToBase(match);
}

// olderByScoreVersion: whether copy `a` is older than copy `b` by the server's
// scoreVersion (the match's score-log line count, which only grows and reads
// no device's clock): true or false when both carry one, null when either
// does not, so the caller falls back to its stamp rule. The ONE reading of
// the field; patch.jsx isOlderRunningCopy asks it too.
function olderByScoreVersion(a, b) {
  const va = Number(a && a.scoreVersion) || 0;
  const vb = Number(b && b.scoreVersion) || 0;
  if (va <= 0 || vb <= 0) return null;
  return va < vb;
}

function makePlayer(i, prefix, seed) {
  const fn = FIRST[i % FIRST.length];
  const ln = LAST[(i * 7) % LAST.length];
  return { id: `${prefix}-p${i + 1}`, name: `${fn} ${ln}`, dojo: DOJOS[(i * 3) % DOJOS.length], seed: seed || null };
}
function makeTeam(i, prefix, seed) {
  const dojo = DOJOS[i % DOJOS.length];
  return { id: `${prefix}-t${i + 1}`, name: `${dojo} ${["A","B","C","Red","Blue"][i % 5]}`, dojo, seed: seed || null };
}
// kind: "individual" | "team".
function makeCompetitors(count, kind, prefix, seedCount = 0) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const seed = i < seedCount ? i + 1 : null;
    if (kind === "team") out.push(makeTeam(i, prefix, seed));
    else out.push(makePlayer(i, prefix, seed));
  }
  return out;
}

function standardSeedOrder(n) { let order = [1]; while (order.length < n) { const next = []; const total = order.length * 2 + 1; for (const s of order) { next.push(s); next.push(total - s); } order = next; } return order; }
function nextPow2(n) { let p = 1; while (p < n) p *= 2; return p; }

let _matchSeq = 0;
function newMatchId(prefix) { _matchSeq++; return `${prefix}-m${_matchSeq}`; }

function buildBracket(players, courtsAssigned) {
  if (!players || players.length < 2) return null;
  const courts = courtsAssigned && courtsAssigned.length ? courtsAssigned : ["A"];
  const size = nextPow2(players.length);
  const order = standardSeedOrder(size);
  const slots = order.map((rank) => players[rank - 1] || null);
  const rounds = [];
  let r1 = [];
  for (let i = 0; i < slots.length; i += 2) {
    r1.push({ id: `m-r1-${i / 2}-${_matchSeq++}`, sideA: slots[i], sideB: slots[i + 1], winner: null, court: assignCourt(Math.floor(i / 2), courts), scheduledAt: null, status: "scheduled", score: null });
  }
  rounds.push(r1);
  let prev = r1;
  while (prev.length > 1) {
    const next = [];
    for (let i = 0; i < prev.length; i += 2) next.push({ id: `m-r${rounds.length + 1}-${i / 2}-${_matchSeq++}`, sideA: null, sideB: null, winner: null, court: assignCourt(Math.floor(i / 2), courts), scheduledAt: null, status: "pending", score: null });
    rounds.push(next); prev = next;
  }
  return rounds;
}

function advanceByes(rounds) {
  if (!rounds) return rounds;
  const r1 = rounds[0];
  r1.forEach((m) => { if (m.sideA && !m.sideB) { m.winner = m.sideA; m.status = "completed"; m.score = { type: "bye" }; } else if (!m.sideA && m.sideB) { m.winner = m.sideB; m.status = "completed"; m.score = { type: "bye" }; } });
  if (rounds.length > 1) rounds[1].forEach((m, i) => { const a = r1[i * 2]; const b = r1[i * 2 + 1]; if (a.winner) m.sideA = a.winner; if (b.winner) m.sideB = b.winner; if (m.sideA && m.sideB) m.status = "scheduled"; });
  return rounds;
}

function pickIppons(n) { const pool = ["M", "K", "D", "T"]; const out = []; for (let i = 0; i < n; i++) out.push(pool[Math.floor(Math.random() * pool.length)]); return out; }

function simulateRounds(rounds, completedRounds, includePartial = false) {
  for (let r = 0; r < completedRounds && r < rounds.length; r++) {
    rounds[r].forEach((m) => {
      if (m.status === "completed") return;
      if (!m.sideA || !m.sideB) { m.winner = m.sideA || m.sideB; m.status = m.winner ? "completed" : "pending"; if (m.winner) m.score = { type: "bye" }; return; }
      const seedA = m.sideA.seed || 99; const seedB = m.sideB.seed || 99;
      const aWins = seedA < seedB ? Math.random() > 0.25 : Math.random() > 0.65;
      m.winner = aWins ? m.sideA : m.sideB; m.status = "completed";
      const winPts = Math.random() > 0.4 ? 2 : 1;
      m.score = { type: "ippon", winnerPts: winPts, loserPts: winPts === 2 && Math.random() > 0.5 ? 1 : 0, ippons: pickIppons(winPts) };
    });
    if (r + 1 < rounds.length) rounds[r + 1].forEach((m, i) => { const a = rounds[r][i * 2]; const b = rounds[r][i * 2 + 1]; if (a.winner) m.sideA = a.winner; if (b.winner) m.sideB = b.winner; if (m.sideA && m.sideB && m.status === "pending") m.status = "scheduled"; });
  }
  if (includePartial && completedRounds < rounds.length) { const r = rounds[completedRounds]; if (r && r[0] && r[0].sideA && r[0].sideB) { r[0].status = "running"; r[0].score = { type: "ippon", winnerPts: 1, loserPts: 0, ippons: ["M"], live: true }; } }
  return rounds;
}

// Schedule matches sequentially across the assigned courts, starting at startTime.
function scheduleRound(matches, startTime, perMatchMin, courtNames) {
  if (!courtNames || !courtNames.length) courtNames = ["A"];
  const perCourt = courtNames.map(() => 0);
  matches.forEach((m, i) => {
    const courtIdx = i % courtNames.length;
    m.court = courtNames[courtIdx];
    const slot = perCourt[courtIdx]++;
    m.scheduledAt = addMinutes(startTime, slot * perMatchMin);
  });
  return matches;
}
function addMinutes(t, mins) { const [h, m] = t.split(":").map(Number); const total = h * 60 + m + mins; const hh = Math.floor(total / 60) % 24; const mm = total % 60; return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`; }

function diffMinutes(t1, t2) {
  const [h1, m1] = t1.split(":").map(Number);
  const [h2, m2] = t2.split(":").map(Number);
  return (h1 * 60 + m1) - (h2 * 60 + m2);
}

// poolLetterName mirrors internal/helper/tournament.go's poolPositionName
// (bc-drwx item 9): Excel-style BIJECTIVE base-26 (A, B, ... Z, AA, AB, ...
// AZ, BA, ..., ZZ, AAA, ...), not a bare String.fromCharCode(65+i), which
// this function replaces -- that raw form never wrapped at all (position 26
// printed "Pool [", one past "Z" in ASCII, and it only gets worse from
// there), a different failure mode from the Go side's old doubled-letter
// collision but the same root cause: naming a pool from a single
// ASCII-arithmetic letter instead of the bijective base-26 sequence. i is
// 0-based, matching the Go owner. Keep the two in lockstep: a change on
// either side without the matching change on the other reintroduces the
// exact class of bug bc-drwx item 6 closed on the Go side.
function poolLetterName(i) {
  let n = i + 1; // bijective base-26 is naturally 1-based; see poolPositionName.
  let letters = "";
  while (n > 0) {
    n--;
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26);
  }
  return letters;
}

// ---------- Pools ----------
// poolMode: "max" => poolSize is a maximum (never more than N per pool: flex pool count to fit)
//           "min" => poolSize is a minimum (try to keep at least N per pool: fewer, larger pools)
function buildPools(players, opts = {}) {
  const { poolMode = "max", poolSize = 4, winnersPerPool = 2, courts = ["A"] } = opts;
  if (!players || players.length < 2) return null;
  let numPools;
  if (poolMode === "min") {
    numPools = Math.max(1, Math.floor(players.length / poolSize));
  } else { // "max"
    numPools = Math.max(1, Math.ceil(players.length / poolSize));
  }
  const pools = [];
  for (let i = 0; i < numPools; i++) pools.push({ id: `pool-${poolLetterName(i)}-${_matchSeq++}`, name: `Pool ${poolLetterName(i)}`, court: assignCourt(i, courts), players: [], matches: [], standings: [], winnersPerPool });
  // snake distribute by seed so each pool gets a balanced spread
  const sorted = [...players].sort((a, b) => (a.seed || 99) - (b.seed || 99));
  sorted.forEach((p, idx) => {
    const row = Math.floor(idx / numPools);
    const col = row % 2 === 0 ? idx % numPools : (numPools - 1) - (idx % numPools);
    pools[col].players.push(p);
  });
  pools.forEach((pool) => {
    const ps = pool.players; let mi = 0;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) pool.matches.push({ id: `${pool.id}-m${mi++}`, sideA: ps[i], sideB: ps[j], winner: null, status: "scheduled", score: null, court: pool.court });
  });
  return pools;
}

function simulatePools(pools, completedPct = 1) {
  pools.forEach((pool) => {
    const total = pool.matches.length; const toComplete = Math.floor(total * completedPct);
    pool.matches.forEach((m, i) => {
      if (i >= toComplete) return;
      const seedA = m.sideA.seed || 99; const seedB = m.sideB.seed || 99;
      const aWins = seedA < seedB ? Math.random() > 0.3 : Math.random() > 0.6;
      m.winner = aWins ? m.sideA : m.sideB; m.status = "completed";
      const winPts = Math.random() > 0.5 ? 2 : 1;
      m.score = { type: "ippon", winnerPts: winPts, loserPts: winPts === 2 && Math.random() > 0.5 ? 1 : 0, ippons: pickIppons(winPts) };
    });
    if (toComplete < total) { const next = pool.matches[toComplete]; if (next) { next.status = "running"; next.score = { type: "ippon", winnerPts: 1, loserPts: 0, ippons: ["K"], live: true }; } }
    pool.standings = computeStandings(pool);
  });
  return pools;
}
function computeStandings(pool) {
  const stats = {};
  pool.players.forEach((p) => { stats[p.id] = { player: p, wins: 0, losses: 0, ippons: 0, given: 0, played: 0 }; });
  pool.matches.forEach((m) => {
    if (m.status !== "completed" || !m.winner) return;
    const winId = m.winner.id; const loseId = m.sideA.id === winId ? m.sideB.id : m.sideA.id;
    stats[winId].wins++; stats[winId].played++; stats[loseId].losses++; stats[loseId].played++;
    if (m.score) { stats[winId].ippons += m.score.winnerPts || 0; stats[loseId].ippons += m.score.loserPts || 0; stats[winId].given += m.score.loserPts || 0; stats[loseId].given += m.score.winnerPts || 0; }
  });
  return Object.values(stats).sort((a, b) => { if (b.wins !== a.wins) return b.wins - a.wins; const ad = a.ippons - a.given; const bd = b.ippons - b.given; if (bd !== ad) return bd - ad; return b.ippons - a.ippons; });
}

function poolWinners(pools) {
  const out = []; pools.forEach((p) => p.standings.slice(0, p.winnersPerPool).forEach((s) => out.push(s.player))); return out;
}

// ---------- Competition ----------
// kind: "individual" | "team"
// format: "knockout" | "mixed" | "league" | "swiss"
function buildEmptyCompetition(args) {
  if (!args) { console.error("buildEmptyCompetition: args is undefined!"); return null; }
  const { id, name, kind, format, sampleRoster = "medium", courts, seedCount, status, startTime, date, teamSize, poolMode, poolSize, winnersPerPool, withZekkenName, numberPrefix, checkInEnabled, roundRobin } = args;
  const count = sampleRoster ? ({ small: 8, medium: 16, large: 32 }[sampleRoster] || 16) : 0;
  const players = count > 0 ? makeCompetitors(count, kind, id, seedCount) : [];
  // Every default below READS COMPETITION_DEFAULTS rather than restating a
  // literal. This function and the create form's ~20 useState seeds were two
  // copies of the same answer, agreeing by inspection: both said poolSize 3,
  // both said poolWinners 2, both said "max". Two copies that agree today are
  // still two copies, and the joint-3rd-places divergence this branch fixed
  // began exactly there -- as a default that only one of the places holding
  // it knew about.
  return {
    id, name, kind, format, status,
    teamSize: teamSize || (kind === "team" ? COMPETITION_DEFAULTS.teamSize : 0),
    poolSize: poolSize || COMPETITION_DEFAULTS.poolSize,
    poolSizeMode: poolMode || COMPETITION_DEFAULTS.poolSizeMode,
    poolWinners: winnersPerPool || COMPETITION_DEFAULTS.poolWinners,
    // bc-symm: the create form now offers this as an operator choice, so
    // `??` rather than `||` -- an explicit `false` from the form must not be
    // coerced back to the default. Every call site that omits the arg (the
    // sample-data generators below, and anything not yet taught about the
    // field) still gets it.
    roundRobin: roundRobin ?? COMPETITION_DEFAULTS.roundRobin,
    withZekkenName: withZekkenName || COMPETITION_DEFAULTS.withZekkenName,
    numberPrefix: numberPrefix || COMPETITION_DEFAULTS.numberPrefix,
    checkInEnabled: checkInEnabled || COMPETITION_DEFAULTS.checkInEnabled,
    courts: courts || ["A", "B"],
    players,
    pools: null, bracket: null,
    startTime: startTime || COMPETITION_DEFAULTS.startTime,
    date: date || "",
  };
}

function applyFormat(c) {
  if (c.status === "setup") return c;
  if (c.format === "mixed") {
    c.pools = buildPools(c.players, { poolMode: c.poolSizeMode, poolSize: c.poolSize, winnersPerPool: c.poolWinners, courts: c.courts });
    if (c.status === "pools") {
      simulatePools(c.pools, 0.6);
      // ALSO build empty bracket scaffold so the knockout tab is visible/in-progress alongside pools
      // (some federations seed knockout early; others wait: we show it as TBD).
      const placeholder = c.pools.map((_, i) => ({ id: `tbd-${i}`, name: `TBD`, dojo: "", seed: null }));
      c.bracket = buildBracket(placeholder.slice(0, Math.min(placeholder.length, 8)), c.courts);
    } else if (c.status === "knockout") {
      simulatePools(c.pools, 1);
      c.bracket = buildBracket(poolWinners(c.pools), c.courts); advanceByes(c.bracket);
      simulateRounds(c.bracket, 1, true);
    } else if (c.status === "completed") {
      simulatePools(c.pools, 1);
      c.bracket = buildBracket(poolWinners(c.pools), c.courts); advanceByes(c.bracket);
      simulateRounds(c.bracket, c.bracket.length);
    }
  } else {
    // "knockout", "league", and "swiss" all use a knockout bracket for sample data.
    c.bracket = buildBracket(c.players, c.courts); advanceByes(c.bracket);
    if (c.status === "knockout") simulateRounds(c.bracket, Math.max(1, Math.floor(c.bracket.length / 2)), true);
    if (c.status === "completed") simulateRounds(c.bracket, c.bracket.length);
  }
  if (c.bracket && c.bracket[0]) scheduleRound(c.bracket[0], c.startTime, 5, c.courts);
  return c;
}

function buildCompetition(args) {
  return applyFormat(buildEmptyCompetition(args));
}

// ---------- Tournament ----------
function buildTournament({ id, name, date, venue, status, courts, competitions }) {
  return { id, name, date, venue, status, courts: courts || ["A", "B"], competitions };
}

function competitionStatus(comps) {
  if (!comps.length) return "setup";
  if (comps.every((c) => c.status === "completed")) return "completed";
  if (comps.some((c) => c.status === "pools")) return "pools";
  if (comps.some((c) => c.status === "knockout")) return "knockout";
  if (comps.every((c) => c.status === "setup")) return "setup";
  return "knockout";
}

const SAMPLE_TOURNAMENTS = [
  (() => {
    const courts = ["A", "B", "C"];
    const comps = [
      buildCompetition({ id: "lc26-mi", name: "Men's Individual", kind: "individual", format: "knockout", sampleRoster: "medium", seedCount: 4, status: "knockout", startTime: "09:00", courts: ["A","B"] }),
      buildCompetition({ id: "lc26-wi", name: "Women's Individual", kind: "individual", format: "knockout", sampleRoster: "small", seedCount: 2, status: "knockout", startTime: "09:00", courts: ["C"] }),
      buildCompetition({ id: "lc26-mt", name: "Men's Teams", kind: "team", format: "mixed", sampleRoster: "small", seedCount: 0, status: "setup", startTime: "14:00", teamSize: 5, courts: ["A","B"] }),
    ];
    return buildTournament({ id: "lc2026", name: "London Cup 2026", date: "2026-05-12", venue: "Crystal Palace Sports Centre", courts, status: competitionStatus(comps), competitions: comps });
  })(),
  (() => {
    const courts = ["A", "B", "C", "D"];
    const comps = [
      buildCompetition({ id: "ko-mi", name: "Men's Individual", kind: "individual", format: "mixed", sampleRoster: "large", seedCount: 4, status: "pools", startTime: "09:00", courts: ["A","B"] }),
      buildCompetition({ id: "ko-wi", name: "Women's Individual", kind: "individual", format: "mixed", sampleRoster: "medium", seedCount: 4, status: "pools", startTime: "09:00", courts: ["C","D"] }),
      buildCompetition({ id: "ko-mt", name: "Men's Teams", kind: "team", format: "mixed", sampleRoster: "medium", seedCount: 0, status: "setup", startTime: "14:00", teamSize: 5, courts: ["A","B","C","D"] }),
      buildCompetition({ id: "ko-wt", name: "Women's Teams", kind: "team", format: "mixed", sampleRoster: "small", seedCount: 0, status: "setup", startTime: "16:00", teamSize: 5, courts: ["A","B"] }),
    ];
    return buildTournament({ id: "kanto-open", name: "Kanto Open Spring Shiai", date: "2026-04-28", venue: "Tokyo Budokan", courts, status: competitionStatus(comps), competitions: comps });
  })(),
  (() => {
    const courts = ["A"];
    const comps = [
      buildCompetition({ id: "wk-yi", name: "Youth Individual", kind: "individual", format: "knockout", sampleRoster: "small", seedCount: 0, status: "setup", courts: ["A"] }),
      buildCompetition({ id: "wk-bi", name: "Beginners Individual", kind: "individual", format: "knockout", sampleRoster: "small", seedCount: 0, status: "setup", courts: ["A"] }),
    ];
    return buildTournament({ id: "wakaba-cup", name: "Wakaba Cup: Beginners", date: "2026-06-04", venue: "Sanshukai Dojo", courts, status: "setup", competitions: comps });
  })(),
  (() => {
    const courts = ["A", "B", "C"];
    const comps = [
      buildCompetition({ id: "ako25-mi", name: "Men's Individual", kind: "individual", format: "mixed", sampleRoster: "medium", seedCount: 4, status: "completed", courts: ["A","B"] }),
      buildCompetition({ id: "ako25-wi", name: "Women's Individual", kind: "individual", format: "mixed", sampleRoster: "medium", seedCount: 4, status: "completed", courts: ["A","B"] }),
      buildCompetition({ id: "ako25-mt", name: "Men's Teams", kind: "team", format: "mixed", sampleRoster: "small", seedCount: 0, status: "completed", teamSize: 5, courts: ["A","B","C"] }),
    ];
    return buildTournament({ id: "autumn-open-2025", name: "Autumn Kendo Open 2025", date: "2025-11-08", venue: "City Arena", courts, status: "completed", competitions: comps });
  })(),
];

const REGISTRATION_SOURCES = new Set(["manual", "registered", "transfer"]);

// canonicalRegistrationSource mirrors Go's helper.CanonicalRegistrationSource:
// trim + lower-case, and alias the legacy "reserved" token to "manual" so an
// older CSV row round-trips consistently with the backend.
function canonicalRegistrationSource(s) {
  const c = (s || "").trim().toLowerCase();
  return c === "reserved" ? "manual" : c;
}

// normalizeParticipantName applies the shared normalization used by the
// duplicate-detection system (Tier-1 dedup key and Tier-2 near-dup signals).
//
// Mirrors Go's NormalizeParticipantName exactly so fixture tests can assert
// byte-identical output from both sides:
//   1. NFD decompose, strip combining marks U+0300–U+036F only
//      (Latin diacriticals: Müller→muller, Ï→i)
//      Japanese dakuten U+3099 is OUTSIDE the range and is preserved (が→が).
//   2. Re-NFC
//   3. Lowercase, trim, collapse internal whitespace.
function normalizeParticipantName(s) {
  if (!s) return '';
  // Step 1: NFD decompose → strip combining marks U+0300..U+036F.
  // Explicit \u escapes (not literal combining glyphs) so the range is
  // readable and editor-safe. Step 2: re-NFC.
  const stripped = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
  // Step 3
  return stripped.toLowerCase().trim().replace(/\s+/g, ' ');
}

// parseParticipantLines parses an array of non-empty CSV lines into player objects.
// Used by both AdminParticipants.apply() and the active parse preview.
function parseParticipantLines(lines, withZekken) {
  return lines.map((line) => {
    const parts = line.split(",").map((s) => s.trim());
    const name = parts[0] || "";
    let displayName = "", dojo = "", danGrade = "", source = "";
    let checkInIgnored = false;

    // Detect trailing check-in column: mirrors Go's parseCheckInMarker, which
    // reads "checked_in", "checked_in@<ms>" and "not_checked_in@<ms>" (a
    // stamped marker is what the server writes). Requires at least 3 parts so
    // a bare "Name, Dojo" row is never affected. The marker is read off the
    // row so it is not taken for a source or a dan grade, but it is NOT a
    // check-in: a roster save never writes one (only the check-in actions
    // do), so a checked-in marker reports as ignored for the page to say so.
    // A not-checked-in marker holds nothing to ignore.
    const marker = parts.length > 2 ? /^(checked_in(?:@\d+)?|(not_checked_in)@\d+)$/i.exec(parts[parts.length - 1]) : null;
    if (marker) {
      checkInIgnored = !marker[2];
      parts.pop();
    }

    // Detect trailing source column (must be a known registration source string, not a number).
    // Canonicalize first so the legacy "reserved" alias is recognized (→ "manual"),
    // mirroring the Go parser.
    const canonLast = canonicalRegistrationSource(parts[parts.length - 1]);
    if (REGISTRATION_SOURCES.has(canonLast)) {
      source = canonLast;
      parts.pop();
    }

    if (withZekken) {
      displayName = parts[1] || "";
      dojo = parts[2] || "";
      danGrade = parts[3] || "";
    } else {
      dojo = parts[1] || "";
      danGrade = parts[2] || "";
    }
    return { name, displayName, dojo, danGrade, source, checkInIgnored };
  });
}

// Pure utility: used by ScoreEditorModal for isDirty checks; exported so tests
// can import the real implementation rather than re-implementing it.
function arraysEqual(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// checkinPid builds a LOCAL-ONLY participant key: react list keys, search
// indexes, and optimistic-update matching. It is NOT the server-bound
// identifier for the check-in, uncheck, bulk check-in, or edit endpoints --
// that is checkinApiPid below (bc-pnum operator ruling: those writes are id
// only, never a name/dojo fallback, since a stale/mutable composite could
// misdirect a write). Modern rows carry a stable UUID; legacy UUID-less rows
// (a participants.csv never re-saved through the app) have no id, so this
// falls back to the composite "name|dojo" key -- safe here because a
// stale/mutable composite merely mis-labels a UI row, it never reaches the
// wire. The dojo is included because (name, dojo): not name alone: is the
// uniqueness invariant: the same name at a different dojo is two distinct
// people.
//
// `p.id ? p.id : fallback`, NOT `p.id ?? fallback`: the
// chusen-candidates handler (handlers_competition.go) always emits an "id"
// key, which is "" -- not null/undefined -- for a competitor with no UUID.
// "" ?? fallback still returns "" (nullish coalescing only substitutes on
// null/undefined), so every legacy member would key to the SAME empty
// string. "" is never a valid participant id, so the truthiness check closes
// that gap for every caller, not just chusen's (this is the ONE owner of the
// id-else-name|dojo rule; see admin_pools.jsx's former chusenMemberKey and
// admin_registration_desk.jsx's former rdPid, both now delegating here).
function checkinPid(p) {
  return p.id ? p.id : `${p.name}|${p.dojo ?? ""}`;
}

// checkinApiPid: the id-only counterpart to checkinPid, for every
// server-bound identify-a-participant call (check-in, bulk check-in,
// replace-participant). Name and dojo are operator-editable AFTER the draw
// (bc-pnum operator ruling: "this needs to be ID only"), so the
// "name|dojo" composite is not a safe wire identifier -- a write built from
// it could target the wrong row if either field has since been edited, or
// simply never resolve. An id-less row (legacy data predating UUID
// adoption) has no safe wire identifier at all: this returns "" and the
// request is left to fail server-side rather than synthesizing one from
// mutable fields. checkinPid remains the id-else-composite helper for
// LOCAL uses only: react keys and search indexes, where a stale/mutable
// composite merely mis-labels a UI row instead of misdirecting a write.
function checkinApiPid(p) {
  return (p && p.id) || "";
}

export {
  makePlayer, makeTeam, makeCompetitors, standardSeedOrder, nextPow2, newMatchId,
  buildBracket, advanceByes, pickIppons, simulateRounds, scheduleRound, addMinutes, diffMinutes,
  buildPools, poolLetterName, simulatePools, computeStandings, poolWinners,
  buildEmptyCompetition, applyFormat, buildCompetition,
  buildTournament, competitionStatus, SAMPLE_TOURNAMENTS, parseParticipantLines,
  assignCourt, arraysEqual, mergeMatchPatch, olderByScoreVersion, laterCall, consoleBoardExpired, heldFromConsole, releaseConsoleBoard,
  normalizeParticipantName, checkinPid, checkinApiPid,
};

if (typeof window !== 'undefined') {
  window.SAMPLE_TOURNAMENTS = SAMPLE_TOURNAMENTS;
  window.buildTournament = buildTournament;
  window.buildCompetition = buildCompetition;
  window.competitionStatus = competitionStatus;
  window.buildBracket = buildBracket; window.advanceByes = advanceByes;
  window.simulateRounds = simulateRounds; window.scheduleRound = scheduleRound;
  window.buildPools = buildPools; window.simulatePools = simulatePools;
  window.computeStandings = computeStandings; window.makeCompetitors = makeCompetitors;
  window.standardSeedOrder = standardSeedOrder; window.nextPow2 = nextPow2;
  window.poolWinners = poolWinners;
  window.parseParticipantLines = parseParticipantLines;
  window.normalizeParticipantName = normalizeParticipantName;
  window.mergeMatchPatch = mergeMatchPatch;
  window.addMinutes = addMinutes;
  window.diffMinutes = diffMinutes;
  window.arraysEqual = arraysEqual;
  window.checkinPid = checkinPid;
  window.checkinApiPid = checkinApiPid;
}
