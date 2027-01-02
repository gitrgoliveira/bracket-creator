// tournament_days.jsx: a date in the app's one format, and the days a tournament
// covers. A leaf with no imports: the pause rules (calendar_rules.jsx) read the
// days on pages that load no admin module. admin_helpers.jsx exports both on.

// Normalize a date string to the canonical DD-MM-YYYY format. Accepts
// DD-MM-YYYY (no-op normalization) and ISO YYYY-MM-DD (converted to DMY,
// for paths still handing over the HTML `<input type="date">` raw value).
// Returns null for malformed shape or semantically invalid days (Feb 31 etc.).
export function normalizeDate(d) {
  if (!d) return d;
  let day, m, y;
  if (/^\d{2}-\d{2}-\d{4}$/.test(d)) {
    [day, m, y] = d.split('-').map(Number);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    [y, m, day] = d.split('-').map(Number);
  } else {
    // Match the older permissive parser shape (D-M-YYYY, D/M/YYYY) for
    // user-pasted text via admin import. Canonical output is still
    // zero-padded DD-MM-YYYY.
    const match = d.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (!match) return null;
    day = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
  }
  // Reject semantically invalid dates like "32-13-2026" or "31-02-2026".
  // JS's Date constructor silently rolls invalid components over (Feb 31 →
  // Mar 3), so round-trip the parts through UTC and require an exact match.
  const dt = new Date(Date.UTC(y, m - 1, day));
  if (
    isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(day).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`;
}

// deriveTournamentDays returns an ordered array of DD-MM-YYYY strings
// covering the tournament, mirroring Tournament.Days() on the Go side.
//
//   deriveTournamentDays("05-06-2026", 3) → ["05-06-2026", "06-06-2026", "07-06-2026"]
//
// Returns [] (empty) when:
//   - startDate is empty / unparseable
//   - durationDays < 1
export function deriveTournamentDays(startDate, durationDays) {
  if (!startDate || !Number.isInteger(durationDays) || durationDays < 1) return [];
  const norm = normalizeDate(startDate);
  if (!norm) return [];
  // Parse from DD-MM-YYYY
  const [dd, mm, yyyy] = norm.split('-').map(Number);
  const base = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (isNaN(base.getTime())) return [];
  const days = [];
  for (let i = 0; i < durationDays; i++) {
    const d = new Date(base);
    d.setUTCDate(base.getUTCDate() + i);
    const day = String(d.getUTCDate()).padStart(2, '0');
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const year = d.getUTCFullYear();
    days.push(`${day}-${month}-${year}`);
  }
  return days;
}
