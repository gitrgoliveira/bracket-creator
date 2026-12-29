// Registration Desk: cross-competition check-in surface for operators (mp-25bk).
//
// Reached from the Admin dashboard "Registration desk" card. Gathers every
// competition's roster into one place so the desk never has to hop between
// per-competition Participants tabs. The arrival loop is the whole design:
//
//     fuzzy-find  →  check in  →  hand over the player tag
//
// "Player tag" is the thing physically handed to the competitor: the assigned
// competitor number for individuals (e.g. "K1"; nothing is shown before the
// draw assigns it), or the team name for team competitions. It is NOT the zekken (the
// back name-tag, used only for identity/search) nor the provenance tag pill
// (manual/registered/transfer).
//
// Backend facts this relies on (see internal/mobileapp/handlers_participants.go):
//   - check-in (PUT/DELETE/bulk) is NOT status-gated and NOT gated on
//     checkInEnabled: anyone can be checked in for any competition at any time
//     (latecomers included). The desk itself is scoped to competitions whose
//     "Check-in tracking" setting is on (rdCheckInComps, operator ruling
//     bc-prow: check-in exists only under that setting and this desk is its
//     only UI), so a competition with the setting off never appears in the
//     rail, the all-competitions roster, or an "also in" chip.
//   - walk-up add (POST single) needs the admin password in officiated
//     mode (none in self-run, where anyone can edit the roster), and only
//     works while a competition is in "setup" status.
//   - a self-run tournament has no check-in (operator ruling 2026-10-13): the
//     server refuses every check-in write there with 409, the dashboard offers
//     no card for this page, and the page itself shows one line saying so.
//
// SSE: when this view is mounted, AdminApp renders ONLY this page: neither the
// dashboard's nor the competition-view's SSE subscription is active. So this
// page owns its own freshness: optimistic local writes for snappy feedback, a
// participants_updated subscription that reconciles other desks' changes, and
// onUpdate() pushes back to the parent so navigating "Back" shows fresh data.

import { checkinPid, checkinApiPid } from './data.jsx';
import { NO_ID_HINT, NoIdHint } from './data_integrity.jsx';
import { checkInApplies, isTeamCompetition, tournamentHasCheckIn, SELF_RUN_NO_CHECK_IN } from './competition_shape.jsx';
import { useUnsavedInput } from './app_version.jsx';
import { acceptTap } from './tap_guard.jsx';
import { Icon } from './icon.jsx';
import { engiShape, engiEntryProblem, engiNameFieldLabel, engiSettingLocked } from './engi_entry.jsx';

const { useState, useEffect, useRef, useMemo, useCallback } = React;

const AdminTopbarRD = window.AdminTopbar;
const BreadcrumbsRD = window.Breadcrumbs;
const StatusBadgeRD = window.StatusBadge;
const pluralizeRD = window.pluralize;

// ---------------------------------------------------------------------------
// Pure helpers (no React): kept module-scoped so they're unit-testable.
// ---------------------------------------------------------------------------

// Shared normalization for fuzzy matching and person identity. Falls back to a
// minimal lowercase/trim if the shared helper isn't loaded yet.
function rdNorm(s) {
  if (window.normalizeParticipantName) return window.normalizeParticipantName(s || "");
  return (s || "").toString().normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim().replace(/\s+/g, " ");
}

// A competitor's cross-competition identity: same name + same dojo is the same
// person, regardless of which competitions they entered. Matches the backend's
// check-in-preservation key (normalizedName + normalizedDojo).
function rdPersonKey(p) {
  return `${rdNorm(p.name)}|${rdNorm(p.dojo)}`;
}

// Client-side identifier for LOCAL row keys and optimistic-update matching
// only (never for a server-bound call: see rdApiPid below). Prefers the
// stable UUID; for legacy UUID-less rows it falls back to the composite
// "name|dojo" key -- fine for a react key or a local Set/Map lookup, since a
// stale/mutable composite there merely mis-labels a UI row rather than
// misdirecting a write. This is the SAME rule as checkinPid (data.jsx),
// which is the one owner of it: delegate rather than keep a second,
// drift-prone copy. The old "kept inline so the standalone unit tests work
// under vitest" justification was stale -- data.jsx ES-exports checkinPid, so
// importing it works the same under vitest as any other module.
function rdPid(p) {
  return checkinPid(p);
}

// rdApiPid: the id-only counterpart for every server-bound
// identify-a-participant call (check-in, bulk check-in, replace). Name and
// dojo are operator-editable after the draw (bc-pnum operator ruling: "this
// needs to be ID only"), so the "name|dojo" composite rdPid falls back to is
// not a safe wire identifier. An id-less row has no safe wire identifier at
// all; the request is left to fail server-side rather than synthesizing one
// from mutable fields. Delegates to checkinApiPid (data.jsx), the one owner
// of the id-only rule, exactly as rdPid delegates to checkinPid for the
// composite rule.
function rdApiPid(p) {
  return checkinApiPid(p);
}

// skippedNoIdMsg: the pluralized "N entries have no id" clause, shared by
// the check-in toasts that report how many entries checkPersonEntries
// filtered out for having no id at all (rdApiPid returns "" for them, so a
// write can only 404). Callers append their own remedy/consequence text.
function skippedNoIdMsg(n) {
  return `${n} ${n === 1 ? "entry has" : "entries have"} no id`;
}

// rdApplyCheckInPatch: the desk's competitions with one local participant
// patch laid on (the outbox tells it when a tap is made, when a later tap of
// another desk wins over it, and when a refused or discarded check-in puts the
// row back: `{ type: 'checkin_updated', data: { competitionId, participants:
// [{ id, checkedIn }] } }`). Matches by participant id only; returns the SAME
// array when nothing changes, so an echo of what the rows already show
// renders nothing.
function rdApplyCheckInPatch(comps, event) {
  const d = event && event.type === "checkin_updated" ? event.data : null;
  if (!d || !d.competitionId || !Array.isArray(d.participants)) return comps;
  const want = new Map();
  d.participants.forEach((p) => { if (p && p.id) want.set(p.id, !!p.checkedIn); });
  if (want.size === 0) return comps;
  let changed = false;
  const out = comps.map((c) => {
    if (c.id !== d.competitionId) return c;
    let touched = false;
    const players = (c.players || []).map((p) => {
      const id = rdApiPid(p);
      if (!id || !want.has(id) || !!p.checkedIn === want.get(id)) return p;
      touched = true;
      return { ...p, checkedIn: want.get(id) };
    });
    if (!touched) return c;
    changed = true;
    return { ...c, players };
  });
  return changed ? out : comps;
}

// rdPersonTargets: the entries of one person a check-in (or its undo) has to
// write, and how many it cannot (bc-pnum: an entry whose own record carries no
// id has no safe wire identifier and is left out, counted in `skipped`).
function rdPersonTargets(rec, makeChecked) {
  const relevant = rec.entries.filter(({ player }) => player.checkedIn !== makeChecked);
  const targets = relevant.filter(({ player }) => !!player.id);
  return { targets, skipped: relevant.length - targets.length };
}

// Subsequence score for one token against a normalized haystack. Returns null
// when the token isn't even a subsequence; otherwise a score where lower is a
// better match (contiguous substrings beat scattered subsequences, and earlier
// positions beat later ones). This is what makes the search genuinely fuzzy:
// "tnk" finds "Tanaka", "sato a" finds "Aiko Sato".
function rdTokenScore(needle, hay) {
  if (!needle) return 0;
  const at = hay.indexOf(needle);
  if (at >= 0) return at; // contiguous: rank by position, prefix is best
  let h = 0, start = -1, gaps = 0;
  for (let i = 0; i < needle.length; i++) {
    const found = hay.indexOf(needle[i], h);
    if (found < 0) return null;
    if (start < 0) start = found;
    if (i > 0 && found > h) gaps += found - h;
    h = found + 1;
  }
  // Reject scattered "matches": if the characters are spread far apart (e.g.
  // "yama" landing on r-y-o n-a-k-a-m-…-a) it isn't a real hit. A tight typo
  // ("tnk" → tanaka, gaps 2 < len 3) keeps small gaps; a coincidental spread
  // (gaps ≥ needle length, e.g. "yama"→"ryonakama" with gaps 4 == len 4) doesn't.
  if (gaps >= needle.length) return null;
  // Base offset large enough that a subsequence can never outrank a contiguous
  // hit, even for a long haystack where a contiguous match's `at` index is big.
  return 1e6 + start + gaps;
}

// Whole-query score: every whitespace-separated token must match (AND), so
// multi-word queries work in any order. Returns null on no-match, else a score.
function rdQueryScore(queryNorm, hay) {
  if (!queryNorm) return 0;
  let total = 0;
  for (const tok of queryNorm.split(" ")) {
    if (!tok) continue;
    const s = rdTokenScore(tok, hay);
    if (s == null) return null;
    total += s;
  }
  return total;
}

// The player tag to hand over for a given (competition, participant).
//   team  → the team name (always present)
//   indiv → the assigned competitor number, or null before the draw runs
function rdPlayerTag(comp, p) {
  if (comp && comp.kind === "team") return { kind: "team", value: p.name };
  if (p.number) return { kind: "number", value: p.number };
  return { kind: "pending", value: null };
}

// The desk works over competitions with "Check-in tracking" on and nothing
// else (operator ruling bc-prow). Applied ONCE, where the page derives `comps`
// from the unfiltered `allComps` it stores, so the rail, the all-competitions
// roster, the people index behind the "also in" chips and the walk-up target
// all see the same scoped list. Filtering at the two set sites instead cost
// the page the count it needs to tell "no competitions at all" from "none with
// check-in tracking on", which are different empty states with different
// remedies.
function rdCheckInComps(list, tournament) {
  return (list || []).filter((c) => c && checkInApplies(tournament, c.checkInEnabled));
}

// Build the cross-competition people index from the competitions array.
// Map<personKey, { key, name, dojo, displayName, entries: [{comp, player}] }>
// entries preserve competition order.
function rdBuildPeopleIndex(comps) {
  const index = new Map();
  (comps || []).forEach((comp) => {
    (comp.players || []).forEach((player) => {
      const key = rdPersonKey(player);
      let rec = index.get(key);
      if (!rec) {
        rec = { key, name: player.name, dojo: player.dojo, displayName: player.displayName || "", entries: [] };
        index.set(key, rec);
      }
      rec.entries.push({ comp, player });
    });
  });
  return index;
}

// Normalized search haystack for a person across one or more entries.
function rdHaystack(name, dojo, entries) {
  const parts = [name, dojo];
  entries.forEach(({ comp, player }) => {
    if (player.displayName) parts.push(player.displayName);
    if (player.number) parts.push(player.number);
    if (comp && comp.kind === "team") parts.push(player.name);
  });
  return rdNorm(parts.join(" "));
}

// The genuine zekken to show for identity: the display name from a competition
// that actually uses zekken (withZekkenName). Non-zekken competitions still
// carry a server-derived DisplayName (e.g. "A. SATO" from "Aiko Sato"), which
// is NOT a real zekken and must not be surfaced as one. Returns "" when there
// is no real zekken or it just echoes the name.
function rdZekken(entries) {
  for (const { comp, player } of entries) {
    if (comp && comp.withZekkenName && player.displayName && player.displayName !== player.name) {
      return player.displayName;
    }
  }
  return "";
}

// A person is "present" (checked in) when every competition they entered has
// recorded their check-in. Partial = some-but-not-all.
function rdPresence(entries) {
  const total = entries.length;
  const checked = entries.filter((e) => e.player.checkedIn).length;
  if (checked === 0) return "none";
  if (checked === total) return "all";
  return "partial";
}

// ---------------------------------------------------------------------------
// Small inline icons (the project's Icon set doesn't ship search/check glyphs).
// ---------------------------------------------------------------------------
function RdSearchIcon() {
  return (
    <svg className="rd-search__icon" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
function RdCheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 12.5l4.5 4.5L19 7" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function RdPencilIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 20h9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Player-tag pill: the hand-over element. Loud for individuals' numbers and
// team names; nothing before the draw assigns a number (no placeholder noise).
// ---------------------------------------------------------------------------
function RdPlayerTag({ comp, player, size }) {
  const tag = rdPlayerTag(comp, player);
  // Before the draw there's no number to hand over: render nothing rather than
  // a "not assigned yet" placeholder.
  if (tag.kind === "pending") return null;
  const cls = `rd-tag rd-tag--${tag.kind}${size === "lg" ? " rd-tag--lg" : ""}`;
  return (
    <span className={cls}>
      <span className="rd-tag__value">{tag.value}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Rail: competition selector. Pinned "All competitions" entry on top, then one
// row per competition with a check-in progress meter.
// ---------------------------------------------------------------------------
function RdRail({ comps, allStats, selected, onSelect }) {
  const item = (key, label, sub, present, total, status) => {
    const pct = total > 0 ? Math.round((present / total) * 100) : 0;
    const done = total > 0 && present === total;
    return (
      <button
        type="button"
        key={key}
        className={`rd-rail__item${selected === key ? " is-active" : ""}`}
        aria-current={selected === key ? "true" : undefined}
        onClick={() => onSelect(key)}
      >
        <div className="rd-rail__top">
          <span className="rd-rail__name">{label}</span>
          {status && <StatusBadgeRD status={status} />}
        </div>
        <div className="rd-rail__sub">{sub}</div>
        <div className="rd-rail__bar" role="presentation">
          <div className={`rd-rail__bar-fill${done ? " is-done" : ""}`} style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
        <div className="rd-rail__count">
          <strong>{present}</strong> / {total} checked in
        </div>
      </button>
    );
  };

  return (
    <nav className="rd-rail" aria-label="Competitions">
      {item("all", "All competitions", `${pluralizeRD(comps.length, "competition")} · everyone`, allStats.present, allStats.total, null)}
      <div className="rd-rail__divider" role="presentation" />
      {comps.map((c) => {
        const players = c.players || [];
        const checked = players.filter((p) => p.checkedIn).length;
        const kindLabel = c.kind === "team" ? "teams" : "competitors";
        return item(c.id, c.name, `${players.length} ${kindLabel}`, checked, players.length, c.status);
      })}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Other-competition chips: shown on a row to reveal the person's footprint.
// Each chip carries its own check status; clicking checks them into that
// competition too (the cross-competition convenience).
// ---------------------------------------------------------------------------
function RdOtherChips({ entries, onToggle, label }) {
  if (!entries.length) return null;
  return (
    <div className="rd-chips">
      <span className="rd-chips__label">{label || "Also in"}</span>
      {entries.map(({ comp, player }) => {
        const checked = player.checkedIn;
        // The player tag (number) to hand over for THIS competition. Individuals
        // get a per-competition number ("M1"); teams' tag is the team name,
        // which is already the row's name, so we don't repeat it on the chip.
        const tag = rdPlayerTag(comp, player);
        const num = tag.kind === "number" ? tag.value : null;
        // bc-pnum: each chip is one participant record in ONE OTHER
        // competition, so id-less here is as unambiguous as the main row.
        const idLess = !player.id;
        return (
          <button
            type="button"
            key={comp.id}
            className={`rd-chip${checked ? " is-checked" : ""}`}
            disabled={idLess}
            title={idLess ? NO_ID_HINT : (checked ? `Checked in: ${comp.name}` : `Check in for ${comp.name}`)}
            onClick={() => !checked && onToggle(comp.id, rdApiPid(player), true)}
          >
            <span className="rd-chip__mark" aria-hidden="true">{checked ? <RdCheckIcon /> : null}</span>
            <span className="rd-chip__name">{comp.name}</span>
            {num && <span className="rd-chip__num">{num}</span>}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Roster row. In competition mode the primary toggle is THIS competition's
// check-in and the player tag is shown prominently. In "all" mode the toggle is
// person-level presence (checks into every competition at once).
// ---------------------------------------------------------------------------
function RdRow({ mode, comp, player, zekken, entries, others, checked, presence, onPrimary, onToggle, onEdit, isLast }) {
  const danGrade = player.danGrade || (player.metadata && player.metadata[0]) || "";

  const stateClass = mode === "all"
    ? (presence === "all" ? "is-checked" : presence === "partial" ? "is-partial" : "")
    : (checked ? "is-checked" : "");

  const checkLabel = mode === "all"
    ? (presence === "all" ? `Undo check-in for ${player.name}` : `Check in ${player.name} for all their competitions`)
    : (checked ? `Undo check-in for ${player.name}` : `Check in ${player.name}`);

  // In "all" mode a person checked into SOME-but-not-all of their competitions
  // is a partial/indeterminate checkbox: it shows a checkmark visually, so it
  // must report aria-checked="mixed" (not "false") or a screen reader would
  // announce it as unchecked. comp mode is a plain boolean.
  const ariaChecked = mode === "all"
    ? (presence === "all" ? "true" : presence === "partial" ? "mixed" : "false")
    : checked;

  // bc-pnum: a "comp" row is exactly one participant in
  // one competition, so an id-less row can never check in (rdApiPid returns
  // "" for it -- disable rather than send a write that can only 404).
  // "all" mode aggregates one PERSON across every competition they entered
  // (rdBuildPeopleIndex groups by name+dojo, not by id); `player` here is
  // only entries[0]'s representative record, which may carry an id even
  // when a SIBLING entry doesn't, so this narrower disable does not extend
  // to that mode -- checkPersonEntries filters its
  // own `targets` down to entries that carry an id, so a sibling entry's
  // missing id is skipped rather than sent as a write that can only 404,
  // and the skipped count is reported back through a toast rather than
  // silently dropped.
  const idLessCompRow = mode === "comp" && !player.id;

  // bc-pnum: a hover title alone is unreachable on
  // a tablet or by keyboard/screen-reader, so the disabled reason rides in
  // the aria-label too (title stays for the mouse-hover case), and is also
  // rendered inline on the row's meta line below -- matching how the Edit
  // modal already shows this same hint.
  const checkAriaLabel = `${checkLabel}${idLessCompRow ? `. ${NO_ID_HINT}` : ""}`;

  return (
    <div className={`rd-row ${stateClass}${isLast ? " rd-row--last" : ""}`}>
      <button
        type="button"
        className="rd-check"
        role="checkbox"
        aria-checked={ariaChecked}
        aria-label={checkAriaLabel}
        disabled={idLessCompRow}
        title={idLessCompRow ? NO_ID_HINT : undefined}
        onClick={onPrimary}
      >
        <span className="rd-check__box" aria-hidden="true">
          {(mode === "all" ? presence !== "none" : checked) && <RdCheckIcon />}
        </span>
      </button>

      <div className="rd-row__id">
        <div className="rd-row__name-line">
          <span className="rd-row__name">{player.name}</span>
          {zekken && (
            <span className="rd-row__zekken" title="Zekken / display name">{zekken}</span>
          )}
        </div>
        <div className="rd-row__meta">
          {player.dojo && <span className="rd-row__dojo">{player.dojo}</span>}
          {danGrade && <span className="rd-row__dan">{danGrade}</span>}
          {player.seed ? <span className="rd-row__seed">Seed {player.seed}</span> : null}
          {idLessCompRow && <NoIdHint />}
        </div>
        {mode === "all" && <RdOtherChips entries={entries} onToggle={onToggle} label="In" />}
        {mode === "comp" && others.length > 0 && <RdOtherChips entries={others} onToggle={onToggle} label="Also in" />}
      </div>

      {mode === "comp" && (
        <div className="rd-row__right">
          <div className="rd-row__handover">
            <RdPlayerTag comp={comp} player={player} />
          </div>
          {onEdit && (
            <button
              type="button"
              className="rd-row__edit"
              aria-label={`Edit ${player.name}`}
              title="Fix name, dojo or zekken"
              onClick={onEdit}
            >
              <RdPencilIcon />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Walk-up add: inline panel. Setup-only (the add endpoint rejects started
// competitions). For team competitions the "name" is the team name.
// ---------------------------------------------------------------------------
// rdNameField words the desk's name field for a competition, as the
// Participants page does: "Team name" for a team, the pair format for a pair
// engi competition, else "Name" (single competitors in engi included).
function rdNameField(comp) {
  if (isTeamCompetition(comp)) return { label: "Team name", placeholder: "Tora A" };
  const shape = engiShape(comp);
  return {
    label: engiNameFieldLabel(shape),
    placeholder: shape === "pair" ? "Akira Tanaka - Ren Fujita" : "Akira Tanaka",
    zekkenPlaceholder: shape === "pair" ? "TANAKA - FUJITA" : "TANAKA",
  };
}

// rdNameProblem asks the one engi entry rule (engi_entry.jsx) for a trimmed
// name typed on the desk: its sentence when the name does not fit the engi
// competition's shape, null when it fits or the competition is not engi. The
// server keeps no such rule, so the desk asks before it writes.
function rdNameProblem(comp, name) {
  return engiEntryProblem(name, engiShape(comp), engiSettingLocked(comp));
}

function RdWalkUp({ comp, seedName, password, showToast, onAdded, onCheckInRefused, onCancel }) {
  const isTeam = isTeamCompetition(comp);
  const [name, setName] = useState(seedName || "");
  const [dojo, setDojo] = useState("");
  const [zekken, setZekken] = useState("");
  const [dan, setDan] = useState("");
  // A walk-up being typed holds a new build's automatic reload (app_version.jsx).
  useUnsavedInput(name !== (seedName || "") || dojo !== "" || zekken !== "" || dan !== "");
  const [busy, setBusy] = useState(false);
  // The engi entry rule's sentence for the name, shown under the field.
  const [nameErr, setNameErr] = useState("");
  const nameRef = useRef(null);
  const nameField = rdNameField(comp);

  useEffect(() => { nameRef.current && nameRef.current.focus(); }, []);

  const submit = async (e) => {
    e.preventDefault();
    const n = name.trim(), d = dojo.trim();
    if (!n || !d) { showToast(isTeam ? "Team name and dojo are required" : "Name and dojo are required", "error"); return; }
    const problem = rdNameProblem(comp, n);
    if (problem) { setNameErr(problem); return; }
    setBusy(true);
    try {
      const payload = { name: n, dojo: d };
      if (!isTeam && dan.trim()) payload.danGrade = dan.trim();
      if (!isTeam && comp.withZekkenName && zekken.trim()) payload.displayName = zekken.trim();
      // The add stays a direct write (the next step needs the id it returns);
      // the check-in that follows is the outbox's, like any other tap.
      const added = await window.API.addParticipant(comp.id, payload, password);
      // Check them in straight away: they're standing at the desk. The row
      // shows it at once (`added.checkedIn`); a refusal later puts it back
      // through the desk's participant patch and says so in one line.
      const addedId = rdApiPid(added);
      await window.API.toggleCheckIn(comp.id, addedId, true, password, {
        name: n,
        was: { [addedId]: false },
        onRefusal: (err) => {
          onCheckInRefused(n);
          if (err && err.reason === "superseded") showToast(err.message, "warning");
          else showToast(`${n} was added but not checked in: ${err.message}`, "error");
          return true;
        },
      });
      added.checkedIn = true;
      onAdded(comp, added);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="rd-walkup" onSubmit={submit}>
      <div className="rd-walkup__head">
        <span className="rd-walkup__title">Add walk-up to {comp.name}</span>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onCancel}>Cancel</button>
      </div>
      <div className="rd-walkup__grid">
        <label className="field">
          <span className="field__label field__label--required">{nameField.label}</span>
          <input ref={nameRef} className="input" aria-required="true" maxLength={100} value={name} onChange={(e) => { setName(e.target.value); setNameErr(""); }} placeholder={nameField.placeholder} aria-invalid={nameErr ? "true" : undefined} />
          {nameErr && <span className="field__error" role="alert">{nameErr}</span>}
        </label>
        <label className="field">
          <span className="field__label field__label--required">Dojo</span>
          <input className="input" aria-required="true" maxLength={100} value={dojo} onChange={(e) => setDojo(e.target.value)} placeholder={isTeam ? "Tora Dojo London" : "Gyokusen"} />
        </label>
        {!isTeam && comp.withZekkenName && (
          <label className="field">
            <span className="field__label">Zekken</span>
            <input className="input" maxLength={40} value={zekken} onChange={(e) => setZekken(e.target.value)} placeholder={nameField.zekkenPlaceholder} />
          </label>
        )}
        {!isTeam && (
          <label className="field">
            <span className="field__label">Dan grade</span>
            <input className="input" maxLength={20} value={dan} onChange={(e) => setDan(e.target.value)} placeholder="3 dan" />
          </label>
        )}
      </div>
      <div className="rd-walkup__actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? "Adding…" : "Add & check in"}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Inline edit: fix a wrong name / dojo / zekken on an existing entry without
// leaving the desk. Operates on one (competition, participant); editing here
// changes only that competition's record (the per-competition data model). Uses
// the same replace endpoint as the Participants tab.
// ---------------------------------------------------------------------------
function RdEditModal({ comp, player, password, showToast, onSaved, onClose }) {
  const isTeam = isTeamCompetition(comp);
  const Modal = window.Modal;
  const [name, setName] = useState(player.name || "");
  const [dojo, setDojo] = useState(player.dojo || "");
  const [zekken, setZekken] = useState(player.displayName && player.displayName !== player.name ? player.displayName : "");
  const [dan, setDan] = useState(player.danGrade || (player.metadata && player.metadata[0]) || "");
  // An edit changed from the row it opened on holds a new build's automatic
  // reload (app_version.jsx).
  const [opened] = useState(() => ({ name, dojo, zekken, dan }));
  useUnsavedInput(name !== opened.name || dojo !== opened.dojo || zekken !== opened.zekken || dan !== opened.dan);
  const [busy, setBusy] = useState(false);
  // The engi entry rule's sentence for the name, shown under the field.
  const [nameErr, setNameErr] = useState("");
  const nameField = rdNameField(comp);

  const save = async () => {
    const n = name.trim(), d = dojo.trim();
    if (!n || !d) { showToast(isTeam ? "Team name and dojo are required" : "Name and dojo are required", "error"); return; }
    // A name left as it is is not judged: the setting is locked once the draw
    // is made, so the dojo, grade or zekken of a misfit row must still save.
    const problem = n === (player.name || "").trim() ? null : rdNameProblem(comp, n);
    if (problem) { setNameErr(problem); return; }
    setBusy(true);
    try {
      const metadata = window.buildPlayerMetadata(isTeam ? "" : dan.trim(), player.metadata);
      const payload = { name: n, dojo: d, displayName: !isTeam && comp.withZekkenName ? zekken.trim() : "", source: player.source || "" };
      if (metadata !== undefined) payload.metadata = metadata;
      const updated = await window.API.replaceParticipant(comp.id, rdApiPid(player), payload, password);
      onSaved(comp, updated);
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  // bc-pnum: PUT .../participants/ with an empty id
  // segment (rdApiPid returns "" for this row) matches no route at all;
  // block the write client-side rather than toasting the resulting generic
  // failure.
  const idLess = !player.id;

  return (
    <Modal
      title={`Edit ${isTeam ? "team" : "competitor"}`}
      onClose={onClose}
      dismissable={!busy}
      footer={<>
        <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="btn btn--primary" onClick={save} disabled={busy || idLess} title={idLess ? NO_ID_HINT : undefined}>{busy ? "Saving…" : "Save changes"}</button>
      </>}
    >
      {idLess && <p className="rd-edit__note">{NO_ID_HINT}</p>}
      <div className="rd-walkup__grid">
        <label className="field">
          <span className="field__label field__label--required">{nameField.label}</span>
          <input className="input" aria-required="true" maxLength={100} value={name} onChange={(e) => { setName(e.target.value); setNameErr(""); }} placeholder={nameField.placeholder} aria-invalid={nameErr ? "true" : undefined} autoFocus />
          {nameErr && <span className="field__error" role="alert">{nameErr}</span>}
        </label>
        <label className="field">
          <span className="field__label field__label--required">Dojo</span>
          <input className="input" aria-required="true" maxLength={100} value={dojo} onChange={(e) => setDojo(e.target.value)} />
        </label>
        {!isTeam && comp.withZekkenName && (
          <label className="field">
            <span className="field__label">Zekken</span>
            <input className="input" maxLength={40} value={zekken} onChange={(e) => setZekken(e.target.value)} placeholder={nameField.zekkenPlaceholder} />
          </label>
        )}
        {!isTeam && (
          <label className="field">
            <span className="field__label">Dan grade</span>
            <input className="input" maxLength={20} value={dan} onChange={(e) => setDan(e.target.value)} placeholder="3 dan" />
          </label>
        )}
      </div>
      <p className="rd-edit__note">Edits apply to this competition&apos;s record only.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Page.
// ---------------------------------------------------------------------------
function AdminRegistrationDeskPage({ tournament, onBack, password, showToast, onUpdate, onLogout, onViewerMode }) {
  // `allComps` is the desk's own authoritative copy of EVERY competition,
  // seeded once from the parent and thereafter mutated only by the outbox's
  // participant patches (a check-in tap, a later tap of another desk, a refusal
  // putting a row back: see the subscription below) and refresh() (server
  // truth, which lays this device's queued check-ins over what it fetched). We
  // deliberately do NOT re-seed from the tournament prop: app.jsx runs its own
  // SSE-driven setTournament independently of this desk, so a prop-sync effect
  // would clobber a queued check-in with possibly-stale parent data. The desk's
  // own SSE subscription (below) keeps it fresh; tRef tracks the latest
  // tournament only so refresh()'s onUpdate merge starts from the newest
  // snapshot.
  //
  // It is stored UNFILTERED and scoped once into `comps` below: everything the
  // desk renders works off `comps`, while `allComps.length` is what tells the
  // two empty states apart (no competitions yet vs none with check-in tracking
  // on).
  const [allComps, setAllComps] = useState(() => tournament.competitions || []);
  const comps = useMemo(() => rdCheckInComps(allComps, tournament), [allComps, tournament]);
  const tRef = useRef(tournament);
  useEffect(() => { tRef.current = tournament; }, [tournament]);

  const [selected, setSelected] = useState("all");
  const [query, setQuery] = useState("");
  const [dojoFilter, setDojoFilter] = useState("all");
  const [uncheckedOnly, setUncheckedOnly] = useState(false);
  const [groupByDojo, setGroupByDojo] = useState(false);
  const [walkUpOpen, setWalkUpOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null); // { comp, player }
  const [handoff, setHandoff] = useState(null); // { name, tags: [{compName, kind, value}] }
  const searchRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  // Autofocus search on mount and whenever the selected competition changes:
  // the desk's first move is always to type a name.
  useEffect(() => { searchRef.current && searchRef.current.focus(); }, [selected]);

  // Reset competition-scoped UI when switching rail entries.
  useEffect(() => { setWalkUpOpen(false); setDojoFilter("all"); setHandoff(null); setEditTarget(null); }, [selected]);

  // A selected competition can leave `comps` underneath the operator: another
  // admin turns its "Check-in tracking" off (or deletes it) and the next
  // refresh drops it from the scoped list. The rail then has no item for
  // `selected`, and the roster, the headline and the walk-up button all read
  // an absent competition as "nothing here". Fall back to "All competitions",
  // which is the view the rail is already showing as unselected.
  useEffect(() => {
    if (selected !== "all" && !comps.some((c) => c.id === selected)) setSelected("all");
  }, [comps, selected]);

  // Refresh from the server and reconcile both local + parent state.
  const refresh = useCallback(async () => {
    try {
      const fresh = await window.API.fetchCompetitions();
      onUpdate({ ...tRef.current, competitions: fresh });
      if (!mountedRef.current) return;
      setAllComps(fresh || []);
    } catch (e) {
      console.warn("Registration desk refresh failed", e);
    }
  }, [onUpdate]);

  // SSE: reconcile other desks' check-ins. Debounced so a burst is one refetch.
  useEffect(() => {
    if (!window.API || typeof window.API.subscribeToEvents !== "function") return;
    let timer = null;
    // No wait for this device's own check-ins: every fetch lays the ones still
    // queued over what it reads, so a reload cannot show a tap undone.
    const fire = () => {
      timer = null;
      refresh();
    };
    const unsub = window.API.subscribeToEvents((event) => {
      if (event && (event.type === "participants_updated" || event.type === "competition_started" || event.type === "competition_completed" || event.type === "competition_deleted" || event.type === "resync_required")) {
        if (timer) return;
        timer = setTimeout(fire, 600);
      }
    });
    return () => { if (timer) clearTimeout(timer); unsub(); };
  }, [refresh]);

  // The rows follow the outbox: a tap is shown in the tick it is made, a later
  // tap of another desk that won over it is adopted as stored, and a refused
  // or discarded check-in puts the row back (api_client: the participant
  // patch). The desk keeps no optimistic copy of its own to unwind.
  useEffect(() => {
    if (!window.API || typeof window.API.subscribeLocalParticipantPatch !== "function") return undefined;
    return window.API.subscribeLocalParticipantPatch((event) => {
      if (!mountedRef.current) return;
      setAllComps((cs) => rdApplyCheckInPatch(cs, event));
    });
  }, []);

  const peopleIndex = useMemo(() => rdBuildPeopleIndex(comps), [comps]);
  // Tournament-wide presence, computed once and shared by the rail's "All
  // competitions" item and the "all" headline (previously each re-walked the
  // index independently).
  const allStats = useMemo(() => {
    let present = 0;
    peopleIndex.forEach((rec) => { if (rdPresence(rec.entries) === "all") present += 1; });
    return { present, total: peopleIndex.size };
  }, [peopleIndex]);
  const selectedComp = selected === "all" ? null : comps.find((c) => c.id === selected);

  const announceHandoff = (name, pairs) => {
    setHandoff({ name, tags: pairs });
  };
  // The hand-off panel says "Checked in" from the tap, before the server has
  // answered. A check-in turned away later takes the panel of that person down,
  // so it never says what the row no longer shows.
  const withdrawHandoff = (name) => {
    setHandoff((h) => (h && h.name === name ? null : h));
  };

  // A check-in the server turned away (or another desk's later tap won over)
  // comes back here long after the tap, through the door's `onRefusal`. The
  // row is already put back by the outbox's participant patch; this says why,
  // once. Returning true claims it, so the outbox raises no second alert; a
  // desk that has been left says nothing and lets the outbox tell it.
  // `batch` ({ total, refused }) is one tap that wrote several competitions:
  // its refusals are counted as they come.
  const checkInRefusal = (batch, name) => (err) => {
    if (!mountedRef.current) return false;
    withdrawHandoff(name);
    const msg = err && err.message ? err.message : "The check-in was not saved.";
    if (err && err.reason === "superseded") {
      showToast(msg, "warning");
    } else if (batch) {
      batch.refused += 1;
      showToast(`${batch.refused} of ${batch.total} check-in(s) not saved: ${msg}`, "error");
    } else {
      showToast(msg, "error");
    }
    return true;
  };

  // Toggle one (competition, participant). The check-in is the outbox's: the
  // row shows the tap at once, it is kept through a dropout and sent when the
  // link returns, and a refusal puts the row back and says why (checkInRefusal).
  const toggleOne = async (compId, pid, val, opts = {}) => {
    // bc-pnum: no safe wire identifier for an id-less row.
    if (!pid) {
      showToast(`${skippedNoIdMsg(1)}: save the roster once and retry`, "error");
      return;
    }
    const comp = allComps.find((c) => c.id === compId);
    const player = comp && (comp.players || []).find((p) => rdApiPid(p) === pid);
    try {
      await window.API.toggleCheckIn(compId, pid, val, password, {
        name: player && player.name,
        was: { [pid]: player ? !!player.checkedIn : !val },
        onRefusal: checkInRefusal(null, player && player.name),
      });
      if (val && opts.handoff) announceHandoff(opts.handoff.name, opts.handoff.tags);
    } catch (e) {
      if (mountedRef.current) showToast(e.message, "error");
    }
  };

  // Core "set this person's check-in across every competition they entered":
  // one outbox write per entry, handed over together. Queuing cannot fail (the
  // door answers at once); a refusal comes later, through `batch`.
  //
  // bc-pnum: an entry whose OWN record carries no id (rdApiPid returns "" for
  // it) has no safe wire identifier -- rdPersonTargets leaves it out rather
  // than sending a write that can only 404 about a row the operator is looking
  // at, and reports `skipped` so callers can tell the operator.
  const checkPersonEntries = (targets, makeChecked, batch) => Promise.all(
    targets.map(({ comp, player }) => window.API.toggleCheckIn(comp.id, rdApiPid(player), makeChecked, password, {
      name: player.name,
      was: { [rdApiPid(player)]: !!player.checkedIn },
      onRefusal: checkInRefusal(batch, player.name),
    }))
  );

  // Person-level toggle in "all" mode: check into every competition (or undo all).
  const togglePerson = async (rec) => {
    const makeChecked = rdPresence(rec.entries) !== "all"; // none/partial → check all; all → undo all
    const { targets, skipped } = rdPersonTargets(rec, makeChecked);
    if (targets.length === 0) {
      if (skipped) showToast(`${skippedNoIdMsg(skipped)}: save the roster once and retry`, "error");
      return;
    }
    await checkPersonEntries(targets, makeChecked, { total: targets.length, refused: 0 });
    if (skipped) showToast(`${skippedNoIdMsg(skipped)} and were skipped`, "error");
    if (makeChecked) {
      announceHandoff(rec.name, rec.entries.filter(({ player }) => player.id).map(({ comp, player }) => ({ compName: comp.name, ...rdPlayerTag(comp, player) })));
    }
  };

  // Bulk-check a whole dojo of people into all their competitions ("all" mode).
  // One coordinated operation: every person's entries are handed to the
  // outbox together as one batch, so a refusal is told as "N of M" rather than
  // once per entry.
  const bulkCheckPeople = async (recs) => {
    const pending = recs.filter((rec) => rdPresence(rec.entries) !== "all");
    if (!pending.length) return;
    const parts = pending.map((rec) => rdPersonTargets(rec, true));
    const targets = parts.flatMap((p) => p.targets);
    const skipped = parts.reduce((n, p) => n + p.skipped, 0);
    if (targets.length) await checkPersonEntries(targets, true, { total: targets.length, refused: 0 });
    if (skipped) showToast(skippedNoIdMsg(skipped), "error");
  };

  // Bulk check-in a dojo within the selected competition (uses the bulk
  // endpoint). The tap is the outbox's: the rows show it at once. A 200 can
  // still report unmatched ids (e.g. legacy name-keyed pids the server couldn't
  // resolve), which arrives with the settled answer, possibly long after the
  // tap: say so and reload, since those rows were shown checked in. Ids another
  // desk's later tap won over are adopted and told by the outbox itself.
  const bulkDojoComp = async (compId, pids) => {
    if (!pids.length) return;
    const comp = allComps.find((c) => c.id === compId);
    const was = {};
    pids.filter(Boolean).forEach((pid) => {
      const p = comp && (comp.players || []).find((x) => rdApiPid(x) === pid);
      was[pid] = p ? !!p.checkedIn : false;
    });
    try {
      const answer = await window.API.bulkCheckIn(compId, pids, password, { was, onRefusal: checkInRefusal(null) });
      if (answer && answer.settled && typeof answer.settled.then === "function") {
        answer.settled.then((res) => {
          if (!mountedRef.current || !res || !res.notFound || !res.notFound.length) return;
          showToast(`${res.notFound.length} not matched: reloading`, "error");
          refresh();
        }, () => { /* a refusal is told by onRefusal above */ });
      }
    } catch (e) {
      if (mountedRef.current) showToast(e.message, "error");
    }
  };

  // ---- Build the filtered, sorted rows for the current view ----------------
  const queryNorm = rdNorm(query);

  const rows = useMemo(() => {
    const matchesFilters = (player) => {
      if (uncheckedOnly && player.checkedIn) return false;
      if (dojoFilter !== "all" && player.dojo !== dojoFilter) return false;
      return true;
    };

    if (selected === "all") {
      const out = [];
      peopleIndex.forEach((rec) => {
        // person-level filters: match if ANY entry passes tag/dojo filters
        const anyEntry = rec.entries.some(({ player }) => matchesFilters(player));
        if (!anyEntry) return;
        const presence = rdPresence(rec.entries);
        const hay = rdHaystack(rec.name, rec.dojo, rec.entries);
        const score = rdQueryScore(queryNorm, hay);
        if (score == null) return;
        out.push({ rec, presence, score });
      });
      out.sort((a, b) => {
        if (queryNorm) return a.score - b.score;
        const ap = a.presence === "all" ? 1 : 0, bp = b.presence === "all" ? 1 : 0;
        if (ap !== bp) return ap - bp; // unchecked first
        return a.rec.name.localeCompare(b.rec.name);
      });
      return out;
    }

    const comp = comps.find((c) => c.id === selected);
    if (!comp) return [];
    const out = [];
    (comp.players || []).forEach((player) => {
      if (!matchesFilters(player)) return;
      const hay = rdHaystack(player.name, player.dojo, [{ comp, player }]);
      const score = rdQueryScore(queryNorm, hay);
      if (score == null) return;
      const rec = peopleIndex.get(rdPersonKey(player));
      const others = rec ? rec.entries.filter((e) => e.comp.id !== comp.id) : [];
      out.push({ comp, player, others, score });
    });
    out.sort((a, b) => {
      if (queryNorm) return a.score - b.score;
      const ac = a.player.checkedIn ? 1 : 0, bc = b.player.checkedIn ? 1 : 0;
      if (ac !== bc) return ac - bc;
      return a.player.name.localeCompare(b.player.name);
    });
    return out;
  }, [selected, comps, peopleIndex, queryNorm, uncheckedOnly, dojoFilter]);

  // Dojo list for the filter (scoped to the selected competition / all).
  const dojoOptions = useMemo(() => {
    const set = new Set();
    const scope = selected === "all" ? comps : comps.filter((c) => c.id === selected);
    scope.forEach((c) => (c.players || []).forEach((p) => p.dojo && set.add(p.dojo)));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [comps, selected]);

  // Headline metric for the current view.
  const headline = useMemo(() => {
    if (selected === "all") {
      return { present: allStats.present, total: allStats.total, noun: "people" };
    }
    const comp = comps.find((c) => c.id === selected);
    const players = comp ? comp.players || [] : [];
    return { present: players.filter((p) => p.checkedIn).length, total: players.length, noun: comp && comp.kind === "team" ? "teams" : "competitors" };
  }, [selected, comps, allStats]);

  // Enter on the search box checks in the single top hit: the arrival loop.
  const onSearchKeyDown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!rows.length) return;
    const top = rows[0];
    if (selected === "all") {
      if (top.presence !== "all") togglePerson(top.rec);
    } else if (!top.player.checkedIn) {
      toggleOne(top.comp.id, rdApiPid(top.player), true, {
        handoff: { name: top.player.name, tags: [{ compName: top.comp.name, ...rdPlayerTag(top.comp, top.player) }] },
      });
    }
    setQuery("");
    searchRef.current && searchRef.current.focus();
  };

  const onAdded = async (comp, added) => {
    setWalkUpOpen(false);
    announceHandoff(added.name, [{ compName: comp.name, ...rdPlayerTag(comp, added) }]);
    await refresh();
  };

  const canWalkUp = selectedComp && (selectedComp.status === "setup" || !selectedComp.status);
  const allChecked = headline.total > 0 && headline.present === headline.total;
  // Two different empty states with two different remedies: a tournament with
  // no competitions at all needs one created, while a tournament whose
  // competitions all have check-in tracking off needs the setting turned on.
  const noCompsAtAll = allComps.length === 0;
  const noComps = comps.length === 0;
  // A self-run tournament has no check-in (operator ruling 2026-10-13): the
  // desk, which is check-in only, says so instead of gathering any roster. The
  // dashboard offers no card to reach it; this covers a view opened another way.
  const noCheckIn = !tournamentHasCheckIn(tournament);

  return (
    <div className="app">
      <AdminTopbarRD onLogout={onLogout} onViewerMode={onViewerMode} tournament={tournament} />
      <div className="page page--wide" style={{ maxWidth: 1280 }}>
        <BreadcrumbsRD items={[{ label: "Dashboard", onClick: onBack }, { label: "Registration desk" }]} />
        <div className="page-head">
          <div>
            <h1 className="page-head__title">Registration desk</h1>
            {!noCheckIn && <div className="page-head__sub">Check competitors in as they arrive, across every competition with check-in tracking on.</div>}
          </div>
        </div>

        {noCheckIn ? (
          <div className="empty" style={{ padding: "48px 24px" }}>
            <div className="icon" aria-hidden="true"><Icon name="clipboard-check" size={32} /></div>
            <h3>{SELF_RUN_NO_CHECK_IN}</h3>
          </div>
        ) : noComps ? (
          <div className="empty" style={{ padding: "48px 24px" }}>
            <div className="icon" aria-hidden="true"><Icon name="trophy" size={32} /></div>
            <h3>{noCompsAtAll ? "No competitions yet" : "No competition has check-in tracking on"}</h3>
            <div style={{ fontSize: 13, color: "var(--ink-2)", maxWidth: 440, margin: "0 auto", lineHeight: 1.5 }}>
              {noCompsAtAll
                ? "Add a competition and its participants first, then the registration desk will gather every roster here for check-in."
                : <>Turn on <strong>Check-in tracking</strong> in a competition’s Settings (or when creating it) and the registration desk gathers its roster here for check-in.</>}
            </div>
          </div>
        ) : (
          <div className="workspace rd-workspace">
            <RdRail comps={comps} allStats={allStats} selected={selected} onSelect={setSelected} />

            <div className="rd-main">
              <div className="rd-header">
                <div className="rd-search">
                  <RdSearchIcon />
                  <input
                    ref={searchRef}
                    className="rd-search__input"
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={onSearchKeyDown}
                    placeholder={selectedComp && selectedComp.kind === "team"
                      ? "Search team name or dojo… (Enter checks in the top match)"
                      : "Search name, dojo or zekken… (Enter checks in the top match)"}
                    aria-label="Search competitors"
                    autoComplete="off"
                    spellCheck="false"
                  />
                  {query && (
                    <button type="button" className="rd-search__clear" onClick={() => { setQuery(""); searchRef.current && searchRef.current.focus(); }} aria-label="Clear search"><Icon name="x" size={14} /></button>
                  )}
                </div>
                <div className="rd-headline">
                  <span className="rd-headline__metric"><strong>{headline.present}</strong> of {headline.total}</span>
                  <span className="rd-headline__noun">{headline.noun} checked in</span>
                </div>
                {selectedComp && (
                  <button
                    type="button"
                    className="btn btn--primary rd-walkup-btn"
                    disabled={!canWalkUp}
                    title={canWalkUp ? undefined : "Walk-ups can only be added before the draw is generated"}
                    onClick={() => setWalkUpOpen((v) => !v)}
                  >
                    + Add walk-up
                  </button>
                )}
              </div>

              <div className="rd-toolbar">
                {dojoOptions.length > 0 && (
                  <label className="rd-filter">
                    <span>Dojo</span>
                    <select className="select" value={dojoFilter} onChange={(e) => setDojoFilter(e.target.value)}>
                      <option value="all">All dojos</option>
                      {dojoOptions.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </label>
                )}
                <button type="button" className={`rd-toggle${uncheckedOnly ? " is-on" : ""}`} aria-pressed={uncheckedOnly} onClick={() => setUncheckedOnly((v) => !v)}>
                  Unchecked only
                </button>
                <button type="button" className={`rd-toggle${groupByDojo ? " is-on" : ""}`} aria-pressed={groupByDojo} onClick={() => setGroupByDojo((v) => !v)}>
                  Group by dojo
                </button>
              </div>

              {handoff && (() => {
                const visibleTags = handoff.tags.filter((t) => t.kind !== "pending");
                return (
                  <div className="rd-handoff" role="status" aria-live="polite">
                    <button type="button" className="rd-handoff__close" aria-label="Dismiss" onClick={() => setHandoff(null)}><Icon name="x" size={14} /></button>
                    <div className="rd-handoff__lead"><RdCheckIcon /> Checked in: <strong>{handoff.name}</strong></div>
                    {visibleTags.length > 0 && (
                      <div className="rd-handoff__tags">
                        {visibleTags.map((t) => (
                          <div key={`${t.compName}|${t.value}`} className="rd-handoff__tag">
                            {handoff.tags.length > 1 && <span className="rd-handoff__comp">{t.compName}</span>}
                            <span className={`rd-tag rd-tag--${t.kind} rd-tag--lg`}><span className="rd-tag__value">{t.value}</span></span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {walkUpOpen && selectedComp && (
                <RdWalkUp
                  comp={selectedComp}
                  seedName={query.trim()}
                  password={password}
                  showToast={showToast}
                  onAdded={onAdded}
                  onCheckInRefused={withdrawHandoff}
                  onCancel={() => setWalkUpOpen(false)}
                />
              )}

              <RdRoster
                mode={selected === "all" ? "all" : "comp"}
                rows={rows}
                groupByDojo={groupByDojo}
                query={query}
                allChecked={allChecked}
                canWalkUp={canWalkUp}
                onOpenWalkUp={() => setWalkUpOpen(true)}
                onPrimary={(row) => {
                  if (selected === "all") {
                    togglePerson(row.rec);
                  } else {
                    const willCheck = !row.player.checkedIn;
                    toggleOne(row.comp.id, rdApiPid(row.player), willCheck, willCheck ? {
                      handoff: { name: row.player.name, tags: [{ compName: row.comp.name, ...rdPlayerTag(row.comp, row.player) }] },
                    } : {});
                  }
                }}
                onToggleChip={toggleOne}
                onEdit={(row) => setEditTarget({ comp: row.comp, player: row.player })}
                onBulkDojo={(dojo, theseRows) => {
                  if (selected === "all") {
                    // One coordinated op: check every listed person from this dojo
                    // into all their competitions (one batch).
                    bulkCheckPeople(theseRows.map((r) => r.rec));
                  } else {
                    const pids = theseRows.filter((r) => !r.player.checkedIn).map((r) => rdApiPid(r.player));
                    bulkDojoComp(selected, pids);
                  }
                }}
              />
            </div>
          </div>
        )}
        {window.VersionFooter && <window.VersionFooter />}
      </div>
      {editTarget && (
        <RdEditModal
          comp={editTarget.comp}
          player={editTarget.player}
          password={password}
          showToast={showToast}
          onSaved={async (comp, updated) => {
            setEditTarget(null);
            showToast(`${updated && updated.name ? updated.name : "Competitor"} updated`);
            await refresh();
          }}
          onClose={() => setEditTarget(null)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Roster list: flat or grouped-by-dojo, with empty / no-match / all-done states.
// ---------------------------------------------------------------------------
function RdRoster({ mode, rows, groupByDojo, query, allChecked, canWalkUp, onOpenWalkUp, onPrimary, onToggleChip, onEdit, onBulkDojo }) {
  // bc-dtfn: the outbox answers at once and the rows flip in the same tick, so
  // a bounced second tap would read the flipped rows and queue the undo. Each
  // row, and each dojo's bulk button, takes the bounce of its own last tap. The
  // chips only ever check in and are held by their own checked state.
  const tapRef = useRef(null);
  const rowOf = (row, isLast) => {
    if (mode === "all") {
      const rep = row.rec.entries[0].player;
      return (
        <RdRow
          key={row.rec.key}
          mode="all"
          comp={row.rec.entries[0].comp}
          player={{ ...rep, name: row.rec.name, dojo: row.rec.dojo }}
          zekken={rdZekken(row.rec.entries)}
          entries={row.rec.entries}
          others={[]}
          presence={row.presence}
          isLast={isLast}
          onPrimary={(ev) => acceptTap(tapRef, ev, row.rec.key) && onPrimary(row)}
          onToggle={onToggleChip}
        />
      );
    }
    return (
      <RdRow
        key={`${row.comp.id}:${rdPid(row.player)}`}
        mode="comp"
        comp={row.comp}
        player={row.player}
        zekken={rdZekken([{ comp: row.comp, player: row.player }])}
        entries={[]}
        others={row.others}
        checked={row.player.checkedIn}
        isLast={isLast}
        onPrimary={(ev) => acceptTap(tapRef, ev, `${row.comp.id}:${rdPid(row.player)}`) && onPrimary(row)}
        onToggle={onToggleChip}
        onEdit={onEdit ? () => onEdit(row) : undefined}
      />
    );
  };

  if (!rows.length) {
    if (query.trim()) {
      return (
        <div className="empty rd-empty">
          <h3>No one matches “{query.trim()}”</h3>
          <div className="rd-empty__sub">Check the spelling, or clear filters. If they&apos;re not registered yet:</div>
          {canWalkUp && <button type="button" className="btn btn--primary" onClick={onOpenWalkUp}>+ Add “{query.trim()}” as walk-up</button>}
        </div>
      );
    }
    if (allChecked) {
      return (
        <div className="empty rd-empty rd-empty--done">
          <div className="icon" aria-hidden="true"><Icon name="check" size={32} /></div>
          <h3>Everyone&apos;s here</h3>
          <div className="rd-empty__sub">All checked in. Search above to undo or re-check anyone.</div>
        </div>
      );
    }
    return (
      <div className="empty rd-empty">
        <h3>No one to show</h3>
        <div className="rd-empty__sub">{canWalkUp ? "Add a walk-up, or adjust the filters above." : "Adjust the filters above."}</div>
      </div>
    );
  }

  if (groupByDojo) {
    const groups = new Map();
    rows.forEach((row) => {
      const dojo = (mode === "all" ? row.rec.dojo : row.player.dojo) || "-";
      if (!groups.has(dojo)) groups.set(dojo, []);
      groups.get(dojo).push(row);
    });
    const ordered = Array.from(groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    return (
      <div className="rd-roster">
        {ordered.map(([dojo, theseRows]) => {
          const pending = theseRows.filter((r) => mode === "all" ? r.presence !== "all" : !r.player.checkedIn).length;
          return (
            <div key={dojo} className="rd-group">
              <div className="rd-group__head">
                <span className="rd-group__name">{dojo}</span>
                <span className="rd-group__count">{theseRows.length}</span>
                {pending > 0 && (
                  <button type="button" className="btn btn--sm rd-group__bulk" onClick={(ev) => acceptTap(tapRef, ev, `dojo:${dojo}`) && onBulkDojo(dojo, theseRows)}>
                    Check in all {pending}
                  </button>
                )}
              </div>
              {theseRows.map((row, i) => rowOf(row, i === theseRows.length - 1))}
            </div>
          );
        })}
      </div>
    );
  }

  return <div className="rd-roster">{rows.map((row, i) => rowOf(row, i === rows.length - 1))}</div>;
}

window.AdminRegistrationDeskPage = AdminRegistrationDeskPage;

export {
  rdNorm, rdPersonKey, rdPid, rdApiPid, rdTokenScore, rdQueryScore, rdPlayerTag,
  rdBuildPeopleIndex, rdHaystack, rdPresence, rdZekken, rdApplyCheckInPatch, rdPersonTargets,
};
