// bc-late (FR11): the question asked before a start ends a pause on a shiaijo.
// The owner is pause_end_confirm.jsx; it reads the pause from the estimate
// (court_pace.jsx) over what the page last noted.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    PAUSE_EMPTY_ASK_MINUTES, confirmPauseEnd, notePauseEndTournament, pauseEndAnswer, pauseEndQuestion,
} from '../pause_end_confirm.jsx';
import { PACE_SHOW_THRESHOLD_MINUTES } from '../court_pace.jsx';

const TODAY = '29-10-2026';
const mins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const at = (hhmm) => new Date(2026, 9, 29, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3))).getTime();
const clockAt = (hhmm, today = TODAY) => ({ now: mins(hhmm), today });

const LUNCH = { name: 'Lunch', start: '12:00', length: '1h', day: 0 };
const waits = (id, scheduledAt, more = {}) => ({ id, court: 'A', status: 'scheduled', scheduledAt, ...more });
const done = (id, scheduledAt, started, finished, more = {}) => ({
    id, court: 'A', status: 'completed', scheduledAt, startedAt: at(started), modifiedAt: at(finished), ...more,
});
const runs = (id, scheduledAt, started, more = {}) => ({ id, court: 'A', status: 'running', scheduledAt, startedAt: at(started), ...more });

function note(matches, { pauses = [LUNCH], courts = ['A', 'B'], comp = {}, ...tournament } = {}) {
    notePauseEndTournament(
        { date: TODAY, durationDays: 1, courts, pauses, ...tournament },
        [{ id: 'c1', status: 'pools', date: TODAY, startTime: '09:00', slotMinutes: 10, poolMatches: matches, ...comp }],
    );
}
const start = (matchId, label = '') => ({ compId: 'c1', matchId, label });
const kindAt = (now, matchId) => pauseEndQuestion(start(matchId), clockAt(now))?.kind ?? null;
const answerAt = (now, matchId) => {
    const { question, endsPause } = pauseEndAnswer(start(matchId), clockAt(now));
    return [question?.kind ?? null, endsPause];
};

// The morning is done at 12:20, so Lunch is expected 12:20 to 13:20.
const morning = done('m1', '11:50', '12:10', '12:20');
const leftover = waits('m2', '11:50');
const afternoon = waits('p1', '13:00');
const afternoonDay = [morning, afternoon, waits('p2', '13:10')];
// One morning match left over, the one before it done at 12:00.
const leftoverDay = [done('m1', '11:40', '11:50', '12:00'), leftover, afternoon];

beforeEach(() => notePauseEndTournament(null));

describe('a match planned after the pause', () => {
    it('asks whether to end the pause, naming the match, the shiaijo and when it was expected to end', () => {
        note(afternoonDay);
        expect(pauseEndQuestion(start('p1', 'Pool C · Match 1 · Hinata Takahashi vs Haruki Tanaka'), clockAt('12:40'))).toEqual({
            kind: 'ends',
            title: 'End Lunch on Shiaijo A?',
            message: 'Lunch is expected until about 13:20 here. Starting Pool C · Match 1 · Hinata Takahashi vs Haruki Tanaka ends it now on Shiaijo A, and the matches after it can be expected earlier on every screen. Other shiaijo keep their Lunch.',
            confirmLabel: 'End Lunch and start',
            cancelLabel: 'Not yet',
        });
    });

    it('asks while the pause is expected to last 5 minutes more, and not below that', () => {
        expect(PACE_SHOW_THRESHOLD_MINUTES).toBe(5);
        note(afternoonDay);
        expect(kindAt('13:15', 'p1')).toBe('ends');
        expect(kindAt('13:16', 'p1')).toBeNull();
        expect(kindAt('13:25', 'p1')).toBeNull();
    });

    it('asks from the planned start of the pause, since a start before it ends nothing', () => {
        note([done('m1', '11:40', '11:42', '11:52'), afternoon]);
        expect(kindAt('11:59', 'p1')).toBeNull();
        expect(kindAt('12:00', 'p1')).toBe('ends');
    });

    it('asks for one taken out of its turn, and while a morning match still runs', () => {
        note([runs('m1', '11:50', '12:10'), afternoon, waits('p9', '15:00')]);
        expect(kindAt('12:15', 'p1')).toBe('ends');
        expect(kindAt('12:15', 'p9')).toBe('ends');
    });

    it('says nothing of the other shiaijo when the pause holds none', () => {
        const others = 'Other shiaijo keep their Lunch.';
        const message = (opts) => {
            note(afternoonDay, opts);
            return pauseEndQuestion(start('p1'), clockAt('12:40')).message;
        };
        expect(message()).toContain(others);
        expect(message({ courts: ['A'] })).not.toContain('Other shiaijo');
        expect(message({ pauses: [{ ...LUNCH, courts: ['A'] }] })).not.toContain('Other shiaijo');
        expect(message({ pauses: [{ ...LUNCH, courts: ['A', 'B'] }] })).toContain(others);
        // Another pause of the same name, at another time, is not this one.
        expect(message({ pauses: [{ ...LUNCH, courts: ['A'] }, { ...LUNCH, start: '13:00', courts: ['B'] }] })).not.toContain('Other shiaijo');
    });
});

describe('a match planned before the pause', () => {
    it('asks whether the pause is over, saying how long the shiaijo has been empty', () => {
        note(leftoverDay);
        expect(pauseEndQuestion(start('m2', 'League table · Match 3 · Riku Tanaka vs Sota Yamamoto'), clockAt('12:17'))).toEqual({
            kind: 'ask',
            title: 'Is Lunch over on Shiaijo A?',
            message: 'League table · Match 3 · Riku Tanaka vs Sota Yamamoto was planned before Lunch, and Shiaijo A has been empty for 17 minutes. If Lunch is still to come, the matches after this one are expected later, once Lunch is over.',
            confirmLabel: 'Lunch is over, start',
            thirdLabel: 'Start, Lunch comes after',
            cancelLabel: 'Not yet',
        });
    });

    it('asks from 15 empty minutes, and not below that', () => {
        expect(PAUSE_EMPTY_ASK_MINUTES).toBe(15);
        note(leftoverDay);
        expect(answerAt('12:14', 'm2')).toEqual([null, false]);
        expect(answerAt('12:15', 'm2')).toEqual(['ask', true]);
        // Counted from the last finish when that is later than the pause's start.
        note([done('m1', '11:40', '12:10', '12:20'), leftover, afternoon]);
        expect(kindAt('12:34', 'm2')).toBeNull();
        expect(kindAt('12:35', 'm2')).toBe('ask');
    });

    it('counts the empty time from the start of the pause, not from an earlier finish', () => {
        note([done('m1', '11:20', '11:20', '11:30'), leftover, afternoon]);
        expect(kindAt('12:01', 'm2')).toBeNull();
        expect(kindAt('12:15', 'm2')).toBe('ask');
    });

    it('is not asked about while another match runs: the shiaijo is not empty', () => {
        note([runs('m1', '11:40', '11:50'), leftover, afternoon]);
        expect(answerAt('12:40', 'm2')).toEqual([null, false]);
    });

    it('carries the yes with no question once the pause is over there', () => {
        note([morning, waits('m2', '11:55'), runs('p1', '13:00', '12:40'), waits('p2', '13:10')]);
        expect(answerAt('12:45', 'm2')).toEqual([null, true]);
        // An afternoon match then needs none.
        expect(answerAt('12:45', 'p2')).toEqual([null, false]);
    });
});

describe('what is not asked about', () => {
    it.each([
        ['another day of the tournament', { durationDays: 2, pauses: [{ ...LUNCH, day: 2 }] }],
        ['a pause whose matches go on', { pauses: [{ ...LUNCH, matchesGoOn: true }] }],
        ['a pause of another shiaijo', { pauses: [{ ...LUNCH, courts: ['B'] }] }],
        ['no pause', { pauses: [] }],
        ['a competition of another day', { comp: { date: '30-10-2026' } }],
    ])('%s', (_what, opts) => {
        note(afternoonDay, opts);
        expect(answerAt('12:40', 'p1')).toEqual([null, false]);
        note(leftoverDay, opts);
        expect(answerAt('12:40', 'm2')).toEqual([null, false]);
    });

    it('a match that is not waiting, has no planned time, is barred or is unknown', () => {
        const barred = waits('p3', '13:20', { ineligibleSides: { a: 'kiken' } });
        note([...afternoonDay, waits('p4', ''), barred]);
        expect(kindAt('12:40', 'm1')).toBeNull();
        expect(kindAt('12:40', 'p3')).toBeNull();
        expect(kindAt('12:40', 'p4')).toBeNull();
        expect(kindAt('12:40', 'nobody')).toBeNull();
    });

    it('a page that noted no tournament, or noted none since', () => {
        expect(answerAt('12:40', 'p1')).toEqual([null, false]);
        note(afternoonDay);
        expect(kindAt('12:40', 'p1')).toBe('ends');
        notePauseEndTournament(null);
        expect(answerAt('12:40', 'p1')).toEqual([null, false]);
    });

    it('the competitions default to the tournament\'s own', () => {
        notePauseEndTournament({
            date: TODAY, durationDays: 1, courts: ['A'], pauses: [LUNCH],
            competitions: [{ id: 'c1', status: 'pools', date: TODAY, slotMinutes: 10, poolMatches: afternoonDay }],
        });
        expect(kindAt('12:40', 'p1')).toBe('ends');
    });

    it('a pause ended on one shiaijo is still asked about on the other', () => {
        const onB = (m) => ({ ...m, id: `${m.id}B`, court: 'B' });
        note([morning, runs('p1', '13:00', '12:40'), waits('p2', '13:10'), ...afternoonDay.map(onB)]);
        expect(kindAt('12:45', 'p2')).toBeNull();
        expect(pauseEndQuestion(start('p1B'), clockAt('12:45')).title).toBe('End Lunch on Shiaijo B?');
    });
});

describe('the pause is named as the organiser named it', () => {
    const wordsFor = (name) => {
        note(afternoonDay, { pauses: [{ ...LUNCH, name }] });
        const ends = pauseEndQuestion(start('p1'), clockAt('12:40'));
        note(leftoverDay, { pauses: [{ ...LUNCH, name }] });
        return { ends, ask: pauseEndQuestion(start('m2'), clockAt('12:20')) };
    };

    it('a pause that is not lunch', () => {
        const { ends, ask } = wordsFor('Closing ceremony');
        expect(ends).toMatchObject({
            title: 'End Closing ceremony on Shiaijo A?',
            message: 'Closing ceremony is expected until about 13:20 here. Starting this match ends it now on Shiaijo A, and the matches after it can be expected earlier on every screen. Other shiaijo keep their Closing ceremony.',
            confirmLabel: 'End Closing ceremony and start',
        });
        expect(ask).toMatchObject({
            title: 'Is Closing ceremony over on Shiaijo A?',
            message: 'This match was planned before Closing ceremony, and Shiaijo A has been empty for 20 minutes. If Closing ceremony is still to come, the matches after this one are expected later, once Closing ceremony is over.',
            confirmLabel: 'Closing ceremony is over, start',
            thirdLabel: 'Start, Closing ceremony comes after',
        });
        expect(JSON.stringify([ends, ask])).not.toContain('Lunch');
    });

    it('a pause with no name', () => {
        for (const name of ['', '   ', undefined]) {
            const { ends, ask } = wordsFor(name);
            expect(ends).toMatchObject({
                title: 'End the pause on Shiaijo A?',
                message: 'The pause is expected until about 13:20 here. Starting this match ends it now on Shiaijo A, and the matches after it can be expected earlier on every screen. Other shiaijo keep their pause.',
                confirmLabel: 'End the pause and start',
            });
            expect(ask).toMatchObject({
                title: 'Is the pause over on Shiaijo A?',
                message: 'This match was planned before the pause, and Shiaijo A has been empty for 20 minutes. If the pause is still to come, the matches after this one are expected later, once the pause is over.',
                confirmLabel: 'The pause is over, start',
                thirdLabel: 'Start, the pause comes after',
            });
        }
    });
});

describe('two pauses', () => {
    const CEREMONY = { name: 'Ceremony', start: '15:00', length: '30m', day: 0 };

    it('the question is about the one under way', () => {
        note([...afternoonDay, waits('q1', '15:30')], { pauses: [LUNCH, CEREMONY] });
        expect(pauseEndQuestion(start('p1'), clockAt('12:40')).title).toBe('End Lunch on Shiaijo A?');
        expect(pauseEndQuestion(start('q1'), clockAt('12:40')).title).toBe('End Lunch on Shiaijo A?');
        note([morning, done('p1', '13:00', '14:50', '15:00'), waits('p2', '13:10'), waits('q1', '15:30')], { pauses: [LUNCH, CEREMONY] });
        expect(pauseEndQuestion(start('q1'), clockAt('15:05')).title).toBe('End Ceremony on Shiaijo A?');
        expect(pauseEndQuestion(start('p2'), clockAt('15:20')).title).toBe('Is Ceremony over on Shiaijo A?');
    });

    // The yes would end the second pause too: it only says that the first is over.
    it('a match left from before a second pause that has just begun carries no yes, whatever ended the first', () => {
        note([morning, done('p1', '13:00', '14:50', '15:00'), waits('m2', '11:55'), waits('q1', '15:30')], { pauses: [LUNCH, CEREMONY] });
        expect(answerAt('15:05', 'm2')).toEqual([null, false]);
    });

    it('on a very late shiaijo, a match between two pauses that have both begun ends the first alone', () => {
        note([done('m1', '11:50', '13:20', '13:32'), waits('p1', '13:00'), waits('q1', '14:00')],
            { pauses: [LUNCH, { ...CEREMONY, start: '13:30' }] });
        const { question, endsPause } = pauseEndAnswer(start('p1'), clockAt('13:35'));
        expect(question.title).toBe('End Lunch on Shiaijo A?');
        expect(endsPause).toBe(false);
    });
});

describe('confirmPauseEnd', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at('12:40')); });
    afterEach(() => vi.useRealTimers());
    const confirm = (matchId, confirmDialog) => confirmPauseEnd({ confirmDialog, ...start(matchId, 'Match 1') });
    const answering = (answer) => vi.fn().mockResolvedValue(answer);

    it('opens the question and gives back what the start carries', async () => {
        note(afternoonDay);
        const yes = answering(true);
        expect(await confirm('p1', yes)).toEqual({ start: true, endsPause: true });
        expect(yes).toHaveBeenCalledTimes(1);
        expect(yes.mock.calls[0][0]).toMatchObject({ title: 'End Lunch on Shiaijo A?', cancelLabel: 'Not yet' });
        expect(yes.mock.calls[0][0].thirdLabel).toBeUndefined();
        expect(await confirm('p1', answering(false))).toEqual({ start: false, endsPause: false });
    });

    it('for a morning match, the third button starts it and leaves the pause to come', async () => {
        note(leftoverDay);
        expect(await confirm('m2', answering(true))).toEqual({ start: true, endsPause: true });
        expect(await confirm('m2', answering('third'))).toEqual({ start: true, endsPause: false });
        expect(await confirm('m2', answering(false))).toEqual({ start: false, endsPause: false });
    });

    it('opens nothing when nothing is asked, the yes of a pause that is over included', async () => {
        const dialog = answering(false);
        expect(await confirm('p1', dialog)).toEqual({ start: true, endsPause: false });
        note([morning, waits('m2', '11:55'), runs('p1', '13:00', '12:30')]);
        expect(await confirm('m2', dialog)).toEqual({ start: true, endsPause: true });
        expect(dialog).not.toHaveBeenCalled();
    });

    it('starts nothing when the dialog cannot open', async () => {
        note(afternoonDay);
        expect(await confirm('p1', vi.fn().mockRejectedValue(new Error('x')))).toEqual({ start: false, endsPause: false });
        expect(await confirm('p1', undefined)).toEqual({ start: false, endsPause: false });
    });
});

// jsdom draws no layout, so the rules that keep three buttons, and a pause name
// of 60 characters, inside the dialog on a phone are pinned in the stylesheet.
describe('the dialog on a phone', () => {
    const css = readFileSync(resolve(__dirname, '../../css/styles.css'), 'utf8');
    it('wraps its row of buttons, and breaks a long word in its words', () => {
        expect(css).toMatch(/\n\.modal__foot \{[^}]*flex-wrap:\s*wrap/);
        expect(css).toMatch(/\n\.modal__title,\n\.modal__foot \.btn,\n\.dialog-msg \{[^}]*overflow-wrap:\s*anywhere/);
    });
});
