import { isBarredMatch } from './ineligible_match.jsx';
import { compareDmy } from './date_order.jsx';

// The JS mirror of internal/state/court_queue.go, pinned by internal/state/testdata/court_queue.json;
// change the rule there and here together, never at a call site.
// Compares running first, then scheduledAt, then competitionStartTime as minutes
// since midnight (queueStartRank, blank/unparseable sorts last via Infinity), then
// competitionId, then drawIndex.

export function queueSortTime(s) {
    return s ? s : "99:99";
}

export function queueStartRank(s) {
    if (!s) return Infinity;
    // One shape with Go's ParseClockMinutes: digits only, a 1 or 2 digit
    // hour, a colon and 2 minute digits, outer whitespace trimmed.
    const m = String(s).match(/^\s*(\d{1,2}):(\d{2})\s*$/);
    if (!m) return Infinity;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (h < 0 || h > 23 || min < 0 || min > 59) return Infinity;
    return h * 60 + min;
}

export function compareCourtQueue(a, b) {
    const aRunning = a.status === 'running';
    const bRunning = b.status === 'running';
    if (aRunning !== bRunning) return aRunning ? -1 : 1;

    const ta = queueSortTime(a.scheduledAt);
    const tb = queueSortTime(b.scheduledAt);
    if (ta !== tb) return ta < tb ? -1 : 1;

    const ca = queueStartRank(a.competitionStartTime);
    const cb = queueStartRank(b.competitionStartTime);
    if (ca !== cb) return ca < cb ? -1 : 1;

    if (a.competitionId !== b.competitionId) {
        return a.competitionId < b.competitionId ? -1 : 1;
    }

    if (a.drawIndex !== b.drawIndex) {
        return a.drawIndex < b.drawIndex ? -1 : 1;
    }

    return 0;
}

// compareQueueDays orders two days of a court queue: an undated competition
// first, then chronologically.
export function compareQueueDays(a, b) {
    const da = (a || "").trim();
    const db = (b || "").trim();
    if (da === db) return 0;
    if (da === "") return -1;
    if (db === "") return 1;
    return compareDmy(da, db);
}

export function compareCourtDayQueue(a, b) {
    return compareQueueDays(a?.date, b?.date) || compareCourtQueue(a, b);
}

export function courtQueueKey(date, court) {
    return `${(date || "").trim()}\u0000${court || ""}`;
}

export function courtQueues(entries) {
    const byCourt = new Map();
    if (!entries) return byCourt;

    for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (e.status !== 'running' && e.status !== 'scheduled') {
            continue;
        }
        const key = courtQueueKey(e.date, e.court);
        let bucket = byCourt.get(key);
        if (!bucket) {
            bucket = [];
            byCourt.set(key, bucket);
        }
        bucket.push(i);
    }

    for (const idxs of byCourt.values()) {
        idxs.sort((i, j) => {
            const cmp = compareCourtQueue(entries[i], entries[j]);
            if (cmp !== 0) return cmp;
            return i - j;
        });
    }

    return byCourt;
}

export function courtQueuePositions(entries) {
    if (!entries || entries.length === 0) return [];
    const positions = Array.from({ length: entries.length }, () => 0);
    const queues = courtQueues(entries);

    for (const queue of queues.values()) {
        let counter = 0;
        for (const idx of queue) {
            const e = entries[idx];
            if (e.status === 'scheduled' && !e.barred) {
                counter++;
                positions[idx] = counter;
            }
        }
    }

    return positions;
}

export function courtQueueEntriesOf(comp) {
    // A competition still in setup holds no draw: matches a failed draw
    // attempt left behind take no place, as the server's queue leaves them out.
    if (!comp || (comp.status || comp.config?.status) === 'setup') return [];
    const compId = comp.id || comp.config?.id || "";
    const compStartTime = comp.startTime || comp.config?.startTime || "";
    const compDate = comp.date || comp.config?.date || "";

    const poolMatches = comp.poolMatches || [];
    const bracket = comp.bracket;

    // Draw order: round by round, the bronze just before the final round.
    const bracketMatches = [];
    if (bracket) {
        const rounds = bracket.rounds || [];
        const finalRoundIdx = rounds.length - 1;
        for (let r = 0; r < finalRoundIdx; r++) {
            bracketMatches.push(...(rounds[r] || []));
        }
        if (bracket.thirdPlaceMatch) {
            bracketMatches.push(bracket.thirdPlaceMatch);
        }
        if (finalRoundIdx >= 0) {
            bracketMatches.push(...(rounds[finalRoundIdx] || []));
        }
    }

    return [...poolMatches, ...bracketMatches].map((m, drawIndex) => ({
        competitionId: compId,
        competitionStartTime: compStartTime,
        date: compDate,
        court: m.court || "",
        matchId: m.id || m.ID || "",
        status: m.status || "",
        scheduledAt: m.scheduledAt || "",
        drawIndex,
        barred: m.status === 'scheduled' && isBarredMatch(m),
        match: m,
    }));
}

export function withCourtQueuePositions(competitions) {
    if (!competitions || competitions.length === 0) return competitions;

    const allEntries = competitions.flatMap(c => courtQueueEntriesOf(c));
    const allPositions = courtQueuePositions(allEntries);
    const posByMatch = new Map();
    for (let i = 0; i < allEntries.length; i++) {
        posByMatch.set(allEntries[i].match, allPositions[i]);
    }

    // Identity is kept wherever nothing changes (matters for memoised components).
    const stampPos = (m) => {
        const newPos = posByMatch.get(m) || 0;
        return (m.queuePosition || 0) === newPos ? m : { ...m, queuePosition: newPos };
    };
    const mapKeep = (arr, fn) => {
        const next = arr.map(fn);
        return next.some((x, i) => x !== arr[i]) ? next : arr;
    };

    return mapKeep(competitions, comp => {
        const poolMatches = comp.poolMatches ? mapKeep(comp.poolMatches, stampPos) : comp.poolMatches;

        let bracket = comp.bracket;
        if (bracket) {
            const rounds = bracket.rounds ? mapKeep(bracket.rounds, round => mapKeep(round, stampPos)) : bracket.rounds;
            const bronze = bracket.thirdPlaceMatch ? stampPos(bracket.thirdPlaceMatch) : bracket.thirdPlaceMatch;
            if (rounds !== bracket.rounds || bronze !== bracket.thirdPlaceMatch) {
                bracket = { ...bracket, rounds, thirdPlaceMatch: bronze };
            }
        }

        if (poolMatches === comp.poolMatches && bracket === comp.bracket) return comp;
        return { ...comp, poolMatches, bracket };
    });
}

// orderOnCourt orders running or scheduled bouts across competitions for a court letter.
// Ordering by date first keeps one tournament day unchanged and puts a reused letter on another day after it.
export function orderOnCourt(competitions, court) {
    if (!competitions || competitions.length === 0) return [];
    const entries = [];

    for (const comp of competitions) {
        for (const e of courtQueueEntriesOf(comp)) {
            if (e.court === court && (e.status === 'running' || e.status === 'scheduled')) {
                entries.push({ ...e, comp });
            }
        }
    }

    entries.sort(compareCourtDayQueue);

    return entries;
}

// The stages of one shiaijo (FR14, FR15), asked by the public home's board and
// by the court console's Next card (courtNextOf, admin_shiaijo.jsx), so the
// two name the same match for the same feed. Reads matches carrying the
// server's queuePosition, which it numbers per day and court, and compDate,
// the day of the match's competition (compMatches stamps it): now is the
// running match (the earlier scheduled time when two run); next, getReady and
// goToCourt are the first three waiting ones in queuePosition order, all of
// one waiting day. When `today` (DD-MM-YYYY) is given, the waiting day is
// chosen per shiaijo as the earliest day among waiting matches whose compDate
// is blank or today-or-later, falling back to that shiaijo's own earliest
// earlier-day leftover only when none is left: the console reads the whole
// shiaijo's feed, so a shiaijo whose only waiting matches are from an earlier
// day shows that leftover as its Next (a match that can still be fought),
// while the home board is fed by the viewer window (viewerWindowDay picks one
// day for the whole tournament and rule 3 drops other days' queues), so it
// shows only the window day's matches. Without `today`, the waiting day is the
// earliest day overall. A barred match (a side withdrawn or barred) cannot be
// fought as scheduled and is skipped, and a waiting match with no
// queuePosition sorts after every queued one, in the order given. A slot with
// no match is null.
export function courtStages(matches, court, today = "") {
    const onCourt = [];
    (matches || []).forEach((m, i) => {
        if (m && (m.court || "") === (court || "")) onCourt.push({ m, i });
    });

    const running = onCourt
        .filter(({ m }) => m.status === 'running')
        .sort((x, y) => {
            const tx = queueSortTime(x.m.scheduledAt);
            const ty = queueSortTime(y.m.scheduledAt);
            if (tx !== ty) return tx < ty ? -1 : 1;
            return x.i - y.i;
        });

    const queued = onCourt
        .filter(({ m }) => m.status === 'scheduled' && !isBarredMatch(m))
        .sort((x, y) => {
            const byDay = compareQueueDays(x.m.compDate, y.m.compDate);
            if (byDay !== 0) return byDay;
            const px = Number(x.m.queuePosition) || Infinity;
            const py = Number(y.m.queuePosition) || Infinity;
            if (px !== py) return px < py ? -1 : 1;
            return x.i - y.i;
        });

    const floor = (today || "").trim();
    const first = floor
        ? (queued.find(({ m }) => {
            const d = (m.compDate || "").trim();
            return d === "" || compareDmy(d, floor) >= 0;
        }) || queued[0])
        : queued[0];
    const waiting = first
        ? queued.filter(({ m }) => compareQueueDays(m.compDate, first.m.compDate) === 0)
        : [];

    return {
        now: running[0]?.m || null,
        next: waiting[0]?.m || null,
        getReady: waiting[1]?.m || null,
        goToCourt: waiting[2]?.m || null,
    };
}

// queueMoveCourts answers the courts on which another competition's match
// update can move a queue place: a match not seen before, or one whose status,
// court or scheduled time changed. A score tap changes none of them, so it
// answers none. `seen` (a Map) keeps each match's last-seen fields and is
// updated in place; a match moved between courts names both.
export function queueMoveCourts(seen, competitionId, results) {
    const courts = new Set();
    for (const r of results || []) {
        if (!r) continue;
        const key = `${competitionId}|${r.id || r.ID || ""}`;
        const now = { status: r.status || "", court: r.court || "", scheduledAt: r.scheduledAt || "" };
        const was = seen.get(key);
        seen.set(key, now);
        if (was && was.status === now.status && was.court === now.court && was.scheduledAt === now.scheduledAt) continue;
        if (now.court) courts.add(now.court);
        if (was && was.court) courts.add(was.court);
    }
    return [...courts];
}

export function sharesDay(comp, otherDate) {
    if (!comp) return false;
    const compDate = (comp.date || comp.config?.date || "").trim();
    const targetDate = (otherDate || "").trim();
    return compDate === targetDate;
}

export function sharesCourtDay(comp, otherDate, courts) {
    if (!sharesDay(comp, otherDate)) return false;

    const courtList = Array.isArray(courts) ? courts : [courts];
    if (courtList.length === 0) return false;

    const compCourts = new Set();
    if (comp.poolMatches) {
        for (const m of comp.poolMatches) {
            if (m.court) compCourts.add(m.court);
        }
    }
    if (comp.bracket) {
        if (comp.bracket.rounds) {
            for (const round of comp.bracket.rounds) {
                for (const m of round) {
                    if (m.court) compCourts.add(m.court);
                }
            }
        }
        if (comp.bracket.thirdPlaceMatch?.court) {
            compCourts.add(comp.bracket.thirdPlaceMatch.court);
        }
    }

    for (const c of courtList) {
        if (c && compCourts.has(c)) return true;
    }
    return false;
}
