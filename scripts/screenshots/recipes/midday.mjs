// A time zone in which it is around midday right now, for a run on the real
// clock that needs a pause, or a late competition, around "now": whatever hour
// it is run at, neither then meets midnight. The server takes the zone as its
// TZ and every browser context as its timezoneId, so both read one local time.
//
// Used by the journeys (scripts/e2e/journeys/pause-estimate.spec.mjs) and by
// capture recipes. It is no recipe itself, so index.mjs does not list it.

// The zone, whole hours from UTC, where the local time is between 12:00 and
// 12:59 at `at`. The Etc zones are named the wrong way round on purpose:
// Etc/GMT-5 is five hours AHEAD of UTC. They keep no summer time.
export function middayZone(at = new Date()) {
  const ahead = 12 - at.getUTCHours(); // -11 to 12, all of them real zones
  if (ahead === 0) return 'Etc/GMT';
  return `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
}

// The minutes of the day (seconds as a fraction) that a clock in `zone` reads
// at `at`, a Date or epoch milliseconds.
export function minutesIn(zone, at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const of = (type) => Number(parts.find((p) => p.type === type).value);
  return of('hour') * 60 + of('minute') + of('second') / 60;
}

// Minutes of the day as the app writes them: 725 is "12:05".
export const hhmm = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.floor(minutes % 60)).padStart(2, '0')}`;
