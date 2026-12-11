// viewer_utils.jsx: utility helpers extracted from viewer.jsx (mp-pxxc step 1).
// Pure file split: no behaviour change.
//
// Sharing model: `make frontend/build` bundles the whole module graph into one
// script per page (bundle_viewer.jsx, bundle_operator.jsx), so this module is
// ES-imported only and every importer shares the one instance of it. Give it no
// script tag of its own.
//
// pool_ids.jsx and competition_shape.jsx are leaf modules (no imports, no side
// effects), so importing them here does not introduce a load-order dependency
// or a cycle.
import { isTeamCompetition } from './competition_shape.jsx';
import { isSupplementaryBout, teamMatchTypeFor, poolNameOf, swissRoundLabel, poolMatchNumberOf } from './pool_ids.jsx';

// TermV: kendo-glossary tooltip wrapper. Lazy lookup so the script
// load order between glossary.jsx and viewer.jsx doesn't matter.
// U1 / glossary.md.
export function TermV(props) {
  if (typeof window !== 'undefined' && window.Term) {
    return React.createElement(window.Term, props, props.children);
  }
  return React.createElement('span', null, props.children);
}

export function competitionKindLabel(c) {
  return isTeamCompetition(c) ? "Teams" : "Individual";
}

// leagueAwareLabel: the single source of truth for the pool-vs-league-vs-swiss
// heading. A league is one round-robin table spanning the whole roster, so
// calling it "Pool A" is wrong; show "League table" instead. A Swiss round
// piggybacks pool-matches.csv under a synthetic "Swiss-R<N>" pool name, so it
// is translated via swissRoundLabel (pool_ids.jsx, the one owner of that
// parse) — an empty result (poolName not Swiss-shaped) still falls back to
// `fallback`, same as any other format. Other formats fall back to the pool
// name (or the given fallback when that's empty).
export const leagueAwareLabel = (compFormat, poolName, fallback = "") => {
  if (compFormat === "league") return "League table";
  if (compFormat === "swiss") return swissRoundLabel(poolName) || fallback;
  return poolName || fallback;
};
export const poolLabel = (m) => leagueAwareLabel(m.compFormat, m.poolName);
// Publish to window so viewer_watchlist.js (and the admin scoring/shiaijo/pools
// surfaces) can read these at RENDER time without an explicit import. Load order
// is irrelevant: each consumer reads the global when it renders, by which point
// viewer.js: which evaluates this module: has run.
if (typeof window !== 'undefined') {
  window.poolLabel = poolLabel;
  window.leagueAwareLabel = leagueAwareLabel;
  // admin_scoring_shared.jsx reads this off window (it already reads
  // window.compMatches the same way) rather than adding an import edge from an
  // admin module into the viewer graph.
  window.compMatchesForCompetition = compMatchesForCompetition;
}

// Lazy window proxy for the shared DD-MM-YYYY date comparator. window.compareDmy
// is attached by admin_helpers.jsx, which the bundles import AFTER viewer.jsx:
// safe because this proxy is only invoked at render time (after every module
// has evaluated). Kept here so both viewer_schedule.jsx and viewer_home.jsx import
// a single source rather than re-declaring it.
export const compareDmy = (a, b) => window.compareDmy(a, b);

// compMatchesForCompetition: the ONE way to call compMatches from a
// GET /api/viewer/competitions/:id response.
//
// compMatches takes a SINGLE object carrying both halves of a competition: its
// identity (id/name/format/status/kind/teamSize) AND its match data
// (pools/poolMatches/bracket). That endpoint splits those apart, answering
// {config, pools, poolMatches, bracket, standings} with the identity fields
// nested under `config`, so every holder of that response has to recombine them
// before calling. Handing the raw response straight to compMatches looks right
// and silently yields NOTHING: `detail.status` is undefined, which trips the
// "setup" early return below before a single match is read.
//
// That is not hypothetical, and it had already bitten twice by the time this
// helper existed. admin_scoring_shared.jsx's withdrawal panel (since removed)
// did exactly this, so after a kiken it listed no remaining matches to award,
// on every format.
// admin_scoring_team.jsx's reopen-conflict panel hit the same wall earlier and
// worked around it with its own inline recombination, so the console named a
// blocking match by its raw id until someone noticed. Two hand-rolled copies
// and one silent omission is why the rule now has one home: route new callers
// through here rather than spreading by hand (mp-dej2).
//
// `data` is the sibling half. It is a separate argument because the competition
// page holds the two halves as separate PROPS rather than as one response, so a
// detail-shaped-only signature would not serve it. Callers holding the response
// pass `(detail.config || detail, detail)`.
//
// `data` DEFAULTS TO `config`, so a one-argument call on a flat competition (the
// aggregate shape, which carries pools/poolMatches/bracket at the top level)
// reads those fields off the object it was given. Defaulting to `{}` instead
// would overwrite them with undefined and return [] — reintroducing, in the
// helper written to abolish it, the exact silent-empty this function exists to
// prevent. It is published on `window` and its comment invites new callers, so
// the wrong call has to be the one that cannot happen. An explicit `{}` still
// means "no match data": only a missing argument falls back (bc-cmfc).
export function compMatchesForCompetition(config, data) {
  if (!config) return [];
  const d = data || config;
  return compMatches({ ...config, pools: d.pools, poolMatches: d.poolMatches, bracket: d.bracket });
}

export function compMatches(c) {
  const out = [];

  // Setup status: no public data yet: draw is admin-only preview.
  // draw-ready is allowed through: pool/bracket structure is already
  // persisted and returned by handlers_viewer.go unconditionally, so
  // spectators can see the pool draw before the first match is called.
  if (!c.status || c.status === "setup") return out;

  const compTMT = teamMatchTypeFor(c);
  // The day the server numbers this competition's queue places on (courtStages).
  const compDate = (c.date || c.config?.date || "").trim();
  const rawPoolMatches = c.poolMatches || (c.pools ? c.pools.flatMap(p => (p.matches || []).map(m => ({ ...m, phase: "pool", poolName: p.poolName || p.name, phaseName: p.poolName || p.name }))) : []);
  // Pool supplementary bouts (daihyosen "Pool X-DH-N" and tiebreaker
  // "Pool X-TB-N") are representative bouts scored as individual matches even in
  // team competitions: override compKind/teamSize so all isTeam checks
  // (compKind === "team" || teamSize > 0) evaluate false, routing to the
  // individual ScoreEditorModal and rendering individual match UI.
  // compEngi is NOT overridden: an Engi competition is never a team one, so a
  // supplementary bout there is a tie-break between its sides (pairs, or
  // single competitors in a solo engi competition) and opens the flag editor
  // like every other Engi bout.
  // Flat poolMatches from the viewer API don't carry phase/poolName; derive them
  // from the match ID (e.g. "Pool A-0" → poolName "Pool A") when absent.
  rawPoolMatches.forEach(m => {
    const isRepBout = isSupplementaryBout(m.id || "");
    const derivedPool = m.poolName || poolNameOf(m.id || "");
    // Spread `...m` FIRST, then the derived fields: flat viewer-API poolMatches
    // omit (or null) phase/poolName/phaseName, so if `...m` came last it would
    // clobber the derived pool name with undefined. derivedPool already prefers
    // m.poolName when present, so putting it last is both safe and authoritative.
    out.push({ ...m, phase: "pool", poolName: derivedPool, phaseName: derivedPool, compId: c.id, compName: c.name, compFormat: c.format, compKind: isRepBout ? "" : c.kind, teamSize: isRepBout ? 0 : c.teamSize, compEngi: !!c.engi, teamMatchType: isRepBout ? "" : compTMT, compDate });
  });

  // mp-9dz: a preview bracket on a mixed source carries pool-origin
  // placeholders ("Pool A-1st") with assigned scheduled times. It must
  // NOT contribute to the global match list that feeds Find-My-Matches /
  // Watchlist / schedule / TV displays: those treat every bracket match
  // as a real, scheduled bout. The viewer aggregate endpoint already
  // strips it server-side; this is defense-in-depth for older caches and
  // any code path that bypasses the aggregator.
  const isPreviewBracket = !!(c.bracket && c.bracket.preview);
  const rounds = (!isPreviewBracket && c.bracket && c.bracket.rounds) ? c.bracket.rounds : (!isPreviewBracket ? (c.bracket || []) : []);
  // window.bracketRoundLabel (bracket.jsx) is the ONE place the round name is
  // decided: it prefers the match's effective round (mp-7f2w displayRound, which
  // collapses bye-only rounds) so these rows agree with the bracket column drawn
  // above the very same match. Do not substitute roundLabel(ri, …) here — the raw
  // index is a DIFFERENT round in any non-power-of-two draw (mp-u37s).
  rounds.forEach((round, ri) => round.forEach((m) => out.push({
    ...m,
    phase: "bracket",
    round: window.bracketRoundLabel(m, ri, rounds.length),
    phaseName: window.bracketRoundLabel(m, ri, rounds.length),
    // Raw 0-based round index alongside the display label so consumers need
    // not parse the label: now a bracket-size string ("Round 16") that a
    // "Round N"→N-1 parse would misread as round 15.
    roundIndex: ri,
    compId: c.id,
    compName: c.name,
    compFormat: c.format,
    compKind: c.kind,
    teamSize: c.teamSize,
    compEngi: !!c.engi,
    teamMatchType: compTMT,
    compDate,
  })));

  // Bronze (3rd-place) knockout: a sibling of bracket.rounds (naginata only),
  // so the rounds loop above does not cover it. Surface it as a first-class
  // bracket match so it appears in the shiaijo court queue / find-my-matches /
  // schedule alongside the final (the two are conventionally run on the same
  // shiaijo). roundIndex sits one past the final so groupQueueMatches gives it
  // its own "3rd Place" group rather than folding it into the final's.
  const bronze = !isPreviewBracket && c.bracket && c.bracket.thirdPlaceMatch;
  if (bronze) {
    out.push({
      ...bronze,
      phase: "bracket",
      round: "3rd Place",
      phaseName: "3rd Place",
      roundIndex: rounds.length,
      compId: c.id,
      compName: c.name,
      compFormat: c.format,
      compKind: c.kind,
      teamSize: c.teamSize,
      compEngi: !!c.engi,
      teamMatchType: compTMT,
      compDate,
    });
  }

  // Add poolPosition (1-based) and poolCount (total RR matches in this pool)
  // to each pool match so the editor's meta line and queue rows can show "match N of M"
  // (AC2). N is the bout's number from its id (poolMatchNumberOf), the one
  // every surface uses (the server's label, the scores list, the workbook):
  // the draw numbers a pool's bouts in the order they are played (operator
  // ruling 2026-10-04), so a new draw's N is its place in the playing order,
  // and a bout keeps its number when the queue is reordered. poolCount is the number of REGULAR round-robin matches with the same
  // poolName, which equals N*(N-1)/2 for a pool of N players (or the
  // server's pre-cut poolMatchTotals on the window read, which holds only some
  // of a pool's matches). Tiebreak ("-TB-") and pool-daihyosen ("-DH-") bouts
  // are NOT part of the RR schedule, so they are excluded here: counting them
  // would inflate poolCount and shift "Match N of M" for the regular bouts.
  // Such bouts simply get no position.
  const NON_RR_ID_RE = /-(?:TB|DH)-\d+$/;
  // Null-prototype: poolName is user-controlled, so a pool literally named
  // "__proto__"/"constructor" must not pollute the map or collide with
  // inherited keys (matches the Object.create(null) pattern used elsewhere).
  const poolMatchesByPool = Object.create(null);
  for (const m of out) {
    if (m.phase !== "pool") continue;
    if (NON_RR_ID_RE.test(m.id || "")) continue;
    const pn = m.poolName || "";
    if (!poolMatchesByPool[pn]) poolMatchesByPool[pn] = [];
    poolMatchesByPool[pn].push(m);
  }
  for (const [pn, pms] of Object.entries(poolMatchesByPool)) {
    const count = c.poolMatchTotals && Object.hasOwn(c.poolMatchTotals, pn)
      ? c.poolMatchTotals[pn]
      : pms.length;
    pms.forEach((m) => {
      m.poolPosition = poolMatchNumberOf(m.id);
      m.poolCount = count;
    });
  }

  return out;
}

export function tournamentMatches(t) {
  // draw-ready comps contribute their (unscored) draw matches so the
  // "Find my matches" / watchlist / full-schedule views can surface a
  // spectator's upcoming bout once the draw is published. These never
  // appear in the home NOW/Up-next strips: those gate on runningCompIds,
  // which excludes draw-ready (a draw-ready comp is not running).
  return (t.competitions || [])
    .filter(c => c.status && c.status !== "setup")
    .flatMap(compMatches);
}

// Next match to be played in this competition (running first, else first scheduled in time order)
export function currentMatchOf(c) {
  const ms = compMatches(c);
  const running = ms.find((m) => m.status === "running" && window.hasBothSides(m));
  if (running) return running;
  const sched = ms.filter((m) => m.status === "scheduled" && window.hasBothSides(m));
  sched.sort((a, b) => (a.scheduledAt || "99:99").localeCompare(b.scheduledAt || "99:99"));
  return sched[0] || null;
}

export const isHttpURL = (u) => /^https?:\/\//i.test(u);

// linkBase returns the configured publicURL (mp-s1gl) for the given tournament,
// falling back to the current frame's origin when publicURL is not set. This is
// the single source of truth for building externally-shareable links (QR codes,
// viewer share links) so operators can set one canonical URL regardless of what
// address the admin browser is using.
// Guard against opaque-origin contexts (sandboxed iframes) where
// window.location.origin is the literal string "null". Falling back to
// window.location.origin in that case would produce "null/register/..." links,
// so return an empty string instead so callers get a relative path.
export const linkBase = (t) => {
  if (t && t.publicURL) return t.publicURL;
  const origin = window.location.origin;
  return (!origin || origin === "null") ? "" : origin;
};

// isLoopbackOrigin returns true when the given origin resolves only to this
// computer (localhost, 0.0.0.0, 127.0.0.0/8, or IPv6 ::1).
export const isLoopbackOrigin = (origin) => {
  if (!origin || origin === "null") return false;
  let host;
  try {
    host = new URL(origin).hostname;
  } catch { return false; }
  if (host === "localhost" || host === "0.0.0.0") return true;
  if (host === "::1" || host === "[::1]") return true;  // IPv6 loopback
  if (/^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  return false;
};

// isNonPublicOrigin returns true when the given origin looks like a device-local
// or LAN address that won't be reachable by remote attendees: loopback, .local
// mDNS, RFC 1918 private IPv4 (10/8, 172.16/12, 192.168/16), link-local IPv4
// (169.254.0.0/16), carrier-grade NAT (100.64.0.0/10), IPv6 unique-local
// (fc00::/7), IPv6 link-local (fe80::/10), or any origin with an explicit port.
// Used to warn the operator when publicURL is unset and the fallback origin
// would produce unworkable QR codes / share links (mp-s1gl).
//
// Treats falsy / "null" (opaque-origin sandboxed iframe) as non-public so the
// warning degrades gracefully and never renders "null/register/..." links.
export const isNonPublicOrigin = (origin) => {
  if (!origin || origin === "null") return true;
  if (isLoopbackOrigin(origin)) return true;
  let host, hasPort = false;
  try {
    const u = new URL(origin);
    host = u.hostname;
    hasPort = u.port !== "";
  } catch { return true; }
  if (host.endsWith(".local")) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)) return true;
  if (/^169\.254\.\d+\.\d+$/.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host)) return true;
  if (/^\[f[cd][0-9a-f]{2}:/i.test(host)) return true;
  if (/^\[fe[89ab][0-9a-f]:/i.test(host)) return true;
  if (hasPort) return true;
  return false;
};

// TournamentInfo renders optional public tournament info (mp-ef3) as a
// read-only card on the viewer home page. Returns null when no info fields
// are set so the card is invisible for tournaments that haven't filled them in.
export function TournamentInfo({ tournament }) {
  const t = tournament;
  if (!t.venueAddress && !t.venueMapURL && !t.openingTime && !t.closingTime && !t.awardsNote && !t.websiteURL && !t.infoNotes && !(t.contacts && t.contacts.length > 0)) return null;

  const contactLink = (value) => {
    if (!value) return value;
    if (isHttpURL(value)) return <a href={value} className="tournament-info__link" target="_blank" rel="noopener noreferrer">{value.replace(/^https?:\/\//i, "")}</a>;
    // Only build a mailto: href for a well-formed single-address email. A loose
    // check would turn arbitrary operator-entered strings into a mailto href:
    // a leading-dot domain ("a@.evil.com"), or mailto query/fragment injection
    // ("foo@x.com?bcc=attacker@evil.org" pre-fills the visitor's mail client).
    // The label-based pattern excludes whitespace, a second "@", a leading-dot
    // domain, and the ?#&= chars; anything that fails renders as plain text.
    // Classes don't overlap the literal ".", so there is no catastrophic backtracking.
    if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(value)) return <a href={"mailto:" + value} className="tournament-info__link">{value}</a>;
    if (/^\+?[\d\s()-]+$/.test(value)) return <a href={"tel:" + value.replace(/[\s()-]/g, "")} className="tournament-info__link">{value}</a>;
    return value;
  };

  return (
    <div className="tournament-info">
      <div className="tournament-info__title">Tournament Info</div>
      <dl className="tournament-info__grid">
        {(t.venueAddress || t.venueMapURL) && <>
          <dt className="tournament-info__label">Venue</dt>
          <dd className="tournament-info__value">
            {t.venueAddress}
            {t.venueMapURL && isHttpURL(t.venueMapURL) && <>{t.venueAddress ? " " : ""}<a href={t.venueMapURL} className="tournament-info__link" target="_blank" rel="noopener noreferrer">View map</a></>}
          </dd>
        </>}
        {(t.openingTime || t.closingTime) && <>
          <dt className="tournament-info__label">Times</dt>
          <dd className="tournament-info__value">
            {t.openingTime && t.closingTime ? `${t.openingTime} to ${t.closingTime}` : t.openingTime ? `Opens ${t.openingTime}` : `Closes ${t.closingTime}`}
          </dd>
        </>}
        {t.awardsNote && <>
          <dt className="tournament-info__label">Awards</dt>
          <dd className="tournament-info__value">{t.awardsNote}</dd>
        </>}
        {t.websiteURL && <>
          <dt className="tournament-info__label">Website</dt>
          <dd className="tournament-info__value">{isHttpURL(t.websiteURL) ? <a href={t.websiteURL} className="tournament-info__link" target="_blank" rel="noopener noreferrer">{t.websiteURL.replace(/^https?:\/\//i, "")}</a>: t.websiteURL}</dd>
        </>}
        {t.infoNotes && <>
          <dt className="tournament-info__label">Notes</dt>
          <dd className="tournament-info__value">{t.infoNotes}</dd>
        </>}
        {t.contacts && t.contacts.length > 0 && <>
          <dt className="tournament-info__label">Contact</dt>
          <dd className="tournament-info__value">
            {t.contacts.map((ct) => (
              <div key={`${ct.label}|${ct.value}`} className="tournament-info__contact">
                {ct.label && <span className="tournament-info__contact-label">{ct.label}:</span>}
                {" "}{contactLink(ct.value)}
              </div>
            ))}
          </dd>
        </>}
      </dl>
    </div>
  );
}
