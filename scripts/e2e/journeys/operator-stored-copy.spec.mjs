// The operator's stored copy (bc-slim FR16, FR17, P5.1).
//
// The operator's tablet stores the whole tournament it read in its IndexedDB
// (web-mobile/js/operator_snapshot.jsx), with the place in the event stream
// the copy holds: the seq of its reads and the run of the event stream that
// issued it. A page whose reads fail opens from that copy, shown with its
// time; when the link comes back the stream resumes from the copy's place, the
// hub replays what happened meanwhile, and the copy is current again without
// the whole tournament being read again.
//
// This is the journey that drives the real IndexedDB adapter (the unit tests,
// js/__tests__/operator_snapshot.test.jsx, run the owner over memory). Steps:
//   - the copy is stored with the seq and the run its reads answered with
//     (X-Event-Seq, X-Event-Run);
//   - with the reads and the stream refused, a reload of /admin opens the
//     dashboard from the copy, shown as stored with the copy's time;
//   - a competition added from another tab meanwhile reaches the page when the
//     link comes back: the stream resumes from the copy's seq and run, and
//     the replayed event reads the list again, which replaces the copy.
// The refused reads are the one console noise this makes on purpose; each is
// held to exactly that.
import { test, expect } from '../fixtures/test.mjs';
import { createTournament } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { pasteRoster } from '../fixtures/competition.mjs';

const CUP = 'Stored Copy Cup';
const FIRST = 'Stored Individual';
const SECOND = 'Added Meanwhile';

const ROSTER = [
  ['Akira Tanaka', 'Gyokusen'], ['Ben Carter', 'Thames'], ['Chie Mori', 'Musashi'], ['Dan Evans', 'Seishinkan'],
];

// The reads the page loads the tournament with, and the event stream with its
// ticket: what a venue link that is down refuses.
const REFUSED = (url) => /^\/api\/viewer\/(?:tournament|competitions)$/.test(url.pathname)
  || /^\/api\/events(?:\/ticket)?$/.test(url.pathname);

// A reconnect after refused tries waits out its backoff (1 to 30 s, plus
// jitter, api_client_events.jsx), so the resume is waited for that long.
const RESUME_TIMEOUT_MS = 45_000;

// How long the page is watched for a whole-list read it must NOT make once the
// stream resumed with nothing missed. A bound for a thing that must not
// happen, so it cannot be waited for any other way.
const NO_REREAD_MS = 2_500;

// The stored record, as the page's own IndexedDB holds it (the store and key
// operator_snapshot.jsx writes), reduced to what the journey reads. The key
// ends with the open tournament's id (tournament_scope.jsx), and a page shows
// one tournament, so its key is the one that begins with "operator:".
const storedRecord = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const req = indexedDB.open('bracket-creator', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('operator-snapshot');
  req.onerror = () => reject(req.error);
  req.onsuccess = () => {
    const db = req.result;
    const get = db.transaction('operator-snapshot', 'readonly').objectStore('operator-snapshot')
      .get(IDBKeyRange.bound('operator:', 'operator:\uffff'));
    get.onerror = () => { db.close(); reject(get.error); };
    get.onsuccess = () => {
      const r = get.result;
      db.close();
      resolve(r ? {
        name: r.tournament && r.tournament.name,
        competitions: (r.tournament && r.tournament.competitions || []).map((c) => c.name),
        seq: r.seq, run: r.run, takenAt: r.takenAt,
      } : null);
    };
  };
}));

const shownState = (page) => page.evaluate(() => ({
  stored: window.operatorSnapshot.showsStoredCopy(),
  asOf: window.operatorSnapshot.asOf(),
}));

// Take what the console policy has heard off its list and hold it to what the
// refused reads make on purpose: each refused request, and the app's own line
// for the first load that failed.
async function expectOnlyRefusedReads(consoleCollector) {
  const errors = (await consoleCollector.drain()).filter((e) => e.type === 'error');
  for (const e of errors) {
    const refusedRequest = /^Failed to load resource: net::ERR_FAILED$/.test(e.text) && e.url && REFUSED(new URL(e.url));
    const failedLoad = /^Failed to load tournament\b/.test(e.text);
    expect(refusedRequest || failedLoad, `unexpected console error: ${e.text} (${e.url})`).toBe(true);
  }
}

test.describe.configure({ mode: 'serial' });

test.describe('operator stored copy', () => {
  test('an outage opens the stored copy, and the link coming back resumes it by replay', async ({ page, consoleCollector }) => {
    let stored;

    await test.step('the tournament is stored on the tablet with its place in the stream', async () => {
      await createTournament(page, { name: CUP, courts: 2 });
      const streamOpen = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/events' && r.status() === 200);
      const id = await createCompetition(page, { name: FIRST });
      await streamOpen;
      // The roster's event reads the list again: the copy is rewritten, with
      // the run its read named beside the seq.
      await pasteRoster(page, id, ROSTER);
      await expect.poll(async () => (await storedRecord(page)) || {}, { message: 'the copy is stored with its run' })
        .toMatchObject({ name: CUP, competitions: [FIRST], run: expect.stringMatching(/.+/) });
      stored = await storedRecord(page);
      expect(stored.seq, 'the copy holds a place in the stream').toBeGreaterThan(0);
      expect(stored.takenAt, 'and the time it was taken').toBeGreaterThan(0);
    });

    await test.step('with the reads failing, the dashboard opens from the stored copy, with its time', async () => {
      await page.route(REFUSED, (route) => route.abort());
      await page.goto('/admin');
      await expect(page.getByRole('heading', { level: 1, name: CUP }), 'the dashboard opened from the copy').toBeVisible();
      await expect(page.getByText(FIRST).first(), 'with the competition it holds').toBeVisible();
      const shown = await shownState(page);
      expect(shown.stored, 'the page says it shows the stored copy').toBe(true);
      expect(shown.asOf, 'never as current: its time is the copy\'s').toBe(stored.takenAt);
      await expectOnlyRefusedReads(consoleCollector);
    });

    await test.step('a change made meanwhile is replayed when the link comes back', async () => {
      // Another tab adds a competition while this one is cut off.
      const other = await page.context().newPage();
      await createCompetition(other, { name: SECOND });
      await other.close();

      // An answered stream: a refused try with the same address is no resume.
      const resumed = page.waitForResponse((r) => {
        const u = new URL(r.url());
        return r.status() === 200 && u.pathname === '/api/events'
          && u.searchParams.get('lastEventId') === String(stored.seq)
          && u.searchParams.get('run') === stored.run;
      }, { timeout: RESUME_TIMEOUT_MS });
      await page.unroute(REFUSED);
      await resumed;

      await expect(page.getByText(SECOND).first(), 'the replayed event brought the new competition').toBeVisible({ timeout: RESUME_TIMEOUT_MS });
      await expect.poll(async () => (await shownState(page)).stored, { message: 'the page is current again' }).toBe(false);
      await expect.poll(async () => [...(((await storedRecord(page)) || {}).competitions || [])].sort(), { message: 'the copy holds the change' })
        .toEqual([SECOND, FIRST].sort());
      // A try refused before the link came back may be heard after it.
      await expectOnlyRefusedReads(consoleCollector);
    });

    await test.step('a resume with nothing missed reads nothing again', async () => {
      const lists = [];
      page.on('request', (r) => {
        if (new URL(r.url()).pathname === '/api/viewer/competitions') lists.push(r.url());
      });
      const again = await storedRecord(page);
      await page.route(REFUSED, (route) => route.abort());
      await page.goto('/admin');
      await expect(page.getByText(SECOND).first(), 'opened from the copy again').toBeVisible();
      await expectOnlyRefusedReads(consoleCollector);
      const refusedLists = lists.length;

      const resumed = page.waitForResponse((r) => {
        const u = new URL(r.url());
        return r.status() === 200 && u.pathname === '/api/events' && u.searchParams.get('lastEventId') === String(again.seq);
      }, { timeout: RESUME_TIMEOUT_MS });
      await page.unroute(REFUSED);
      await resumed;
      await expect.poll(async () => (await shownState(page)).stored, { message: 'the resumed stream confirms the copy' }).toBe(false);
      await page.waitForTimeout(NO_REREAD_MS);
      expect(lists.length, 'nothing happened meanwhile, so the whole tournament is not read again').toBe(refusedLists);
      await expectOnlyRefusedReads(consoleCollector);
    });
  });
});
