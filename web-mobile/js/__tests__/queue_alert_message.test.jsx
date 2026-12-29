import { describe, it, expect } from 'vitest';
import { queueAlertMessage, queueAlertToastType } from '../app.jsx';

// The alert kinds are what the operator actually READS when a result does not
// reach the server, so the wording is behaviour, not decoration.
describe('queueAlertMessage', () => {
    // bc-lww1: a superseded write is deliberately NOT folded into 'rejected'.
    // Both mean "this result is not stored", but they call for OPPOSITE actions:
    // a rejected result must be re-entered, while a superseded one must not be —
    // re-entering re-stamps it with the current clock, so it would beat and undo
    // the newer result that just won.
    it('tells the operator NOT to simply re-enter a superseded result', () => {
        const msg = queueAlertMessage({ kind: 'superseded', count: 1, terminalCount: 1 });
        expect(msg).toBeTruthy();
        // bc-mrgc: the result is kept in the match's history, not lost.
        expect(msg).toMatch(/not applied/i);
        expect(msg).toMatch(/newer change/i);
        expect(msg).toMatch(/kept in the match's history/i);
        expect(msg).toMatch(/nothing is lost/i);
        // The distinguishing instruction. 'rejected' says "Re-enter it."; this
        // must not, or the advice actively causes the data loss it reports.
        expect(msg).toMatch(/check the match and its history/i);
        expect(msg).not.toMatch(/^.*\bRe-enter it\.\s*$/i);
    });

    // bc-evts stage 3 review 10, N4: the outbox changed writes on the judgement
    // that a team member was never added; if it was, or a rename was left
    // unsent, the operator is told.
    it('tells the operator a team member judged not added was kept, and where to look', () => {
        const msg = queueAlertMessage({ kind: 'member_kept', count: 1, terminalCount: 0 });
        expect(msg).toBe("A team member this device treated as not added was kept by the server. Check the team's member names and lineups.");
    });

    it('tells the operator a tap shown as not applied was applied after all (m12)', () => {
        const alert = { kind: 'tap_applied', count: 1, terminalCount: 0, where: 'Pool A · Match 1' };
        expect(queueAlertMessage(alert)).toBe('A tap shown as not applied was applied after all (Pool A · Match 1). Check the score.');
        expect(queueAlertToastType(alert)).toBe('info');
    });

    it('tells the operator a kept lineup change whose carried lineup could not follow it (m7)', () => {
        const detail = 'Lineup saved, but the lineup of P1-1 could not follow it and was left as it was (x). Check that match\'s lineup.';
        expect(queueAlertMessage({ kind: 'lineup_warning', count: 1, terminalCount: 0, detail })).toBe(detail);
    });

    it('tells the operator a change to a team member\'s name was not sent', () => {
        const msg = queueAlertMessage({ kind: 'member_unsent', count: 1, terminalCount: 0 });
        expect(msg).toMatch(/not sent/i);
        expect(msg).toMatch(/never added/i);
        expect(msg).not.toMatch(/\bsquad\b|\bmats?\b|default win/i);
    });

    it('still tells the operator to re-enter a genuinely rejected result', () => {
        const msg = queueAlertMessage({ kind: 'rejected', count: 1, terminalCount: 1 });
        expect(msg).toMatch(/re-enter it/i);
        // And it must not have inherited the supersede wording.
        expect(msg).not.toMatch(/newer result/i);
    });

    // A refusal the server worded itself (`sentence`, marked where the replay
    // was refused) says what to do, so it closes the alert as it is: "Re-enter
    // it." after "Check the scores and finish again." contradicted it.
    it('shows a refusal the server worded itself as the alert\'s advice', () => {
        const sentence = "This match's representative bout was removed on another device. Check the scores and finish again.";
        const msg = queueAlertMessage({ kind: 'rejected', count: 1, terminalCount: 1, detail: sentence, sentence: true });
        expect(msg).toBe(`A result was refused by the server and cannot be saved. ${sentence}`);
    });

    it('keeps its own words around a refusal that is only a code', () => {
        const msg = queueAlertMessage({ kind: 'rejected', count: 1, terminalCount: 1, detail: 'conflict' });
        expect(msg).toBe('A result was refused by the server (conflict) and cannot be saved. Re-enter it.');
    });

    // bc-evts: a running score write is the outbox's too, so a refused one is
    // told by this alert (terminalCount 0). It is a change, not a result (R5).
    it('names a refused running score write a change, not a result', () => {
        expect(queueAlertMessage({ kind: 'rejected', count: 1, terminalCount: 0, detail: 'conflict' }))
            .toBe('A change was refused by the server (conflict) and cannot be saved. Re-enter it.');
        const sentence = 'The match is finished. Tap Correct to change it.';
        expect(queueAlertMessage({ kind: 'rejected', count: 1, terminalCount: 0, detail: sentence, sentence: true }))
            .toBe(`A change was refused by the server and cannot be saved. ${sentence}`);
    });

    it('pluralises a superseded batch', () => {
        const msg = queueAlertMessage({ kind: 'superseded', count: 3, terminalCount: 3 });
        expect(msg).toMatch(/3 results were not applied/i);
        expect(msg).toMatch(/kept in each match's history/i);
        expect(msg).toMatch(/matches/i);
    });

    // A write the server keeps refusing holds back its match's later changes
    // (strict order, bc-evts F1), and its match's editor offers to discard it:
    // the alert says both (queue_alert_held_order.test.jsx covers taps).
    it('a write the server keeps refusing: that match\'s later changes wait, and how to clear it', () => {
        const msg = queueAlertMessage({ kind: 'server_error', count: 1, terminalCount: 1, detail: 'HTTP 500' });
        expect(msg).toMatch(/keeps refusing a queued result \(HTTP 500\)/);
        expect(msg).toMatch(/later changes to that match wait until it lands or is discarded/i);
        expect(msg).toMatch(/discard the held result and enter it again/i);
    });

    // A held finish landed and moved a later change of its match to the
    // history: recorded, so information, not an error.
    it('a held finish that moved a later change aside: saved, as information', () => {
        const alert = { kind: 'displaced', count: 1, terminalCount: 1 };
        expect(queueAlertMessage(alert)).toMatch(/^A held result was saved\./);
        expect(queueAlertToastType(alert)).toBe('info');
    });

    it('several held finishes that moved later changes say how many', () => {
        expect(queueAlertMessage({ kind: 'displaced', count: 2, terminalCount: 2 })).toBe(
            "2 held results were saved. Later changes to those matches were moved to each match's history.");
        expect(queueAlertToastType({ kind: 'displaced', count: 2, terminalCount: 2 })).toBe('info');
    });

    it("a held court finish that replaced another device's result says so", () => {
        const alert = { kind: 'displaced', count: 1, terminalCount: 1, byCourt: 1 };
        expect(queueAlertMessage(alert)).toBe(
            "A held result was saved as the court's. A different result recorded on another device for that match was moved to the match's history.");
        expect(queueAlertMessage(alert)).not.toMatch(/later change/i);
        expect(queueAlertToastType(alert)).toBe('info');
    });

    it("several held court finishes say how many replaced other devices' results", () => {
        const alert = { kind: 'displaced', count: 2, terminalCount: 2, byCourt: 2 };
        expect(queueAlertMessage(alert)).toBe(
            "2 held results were saved as the court's. Different results recorded on other devices for those matches were moved to each match's history.");
        expect(queueAlertMessage(alert)).not.toMatch(/later change/i);
        expect(queueAlertToastType(alert)).toBe('info');
    });

    it('a mix of court and non-court displaced finishes or none from the court keeps displacedAlertText', () => {
        expect(queueAlertMessage({ kind: 'displaced', count: 2, terminalCount: 2, byCourt: 1 })).toBe(
            "2 held results were saved. Later changes to those matches were moved to each match's history.");
        expect(queueAlertMessage({ kind: 'displaced', count: 1, terminalCount: 1, byCourt: 0 })).toBe(
            "A held result was saved. A later change to that match was moved to the match's history.");
    });

    it('a write turned away by a finished match says to tap Correct', () => {
        expect(queueAlertMessage({ kind: 'superseded', count: 1, terminalCount: 1, matchClosed: true })).toMatch(/tap Correct\.$/);
    });

    it('returns null for an unknown kind, so nothing is toasted', () => {
        expect(queueAlertMessage({ kind: 'not-a-kind', count: 1, terminalCount: 1 })).toBeNull();
    });

    // bc-mrgc phase 3: nothing queued is discarded for its age any more (the
    // server orders an old write by its stamp and keeps what loses in the
    // match's history), so the 12-hour discard notice is gone with it.
    it('has no expiry notice: no queued write is discarded for its age', () => {
        expect(queueAlertMessage({ kind: 'expired', count: 1, terminalCount: 1 })).toBeNull();
    });

    // bc-offl (operator decision 2026-09-27, Q2): held results that landed.
    it('confirms held results that were sent, singular and plural', () => {
        expect(queueAlertMessage({ kind: 'sent', count: 1, terminalCount: 1 })).toBe('1 finished result sent.');
        expect(queueAlertMessage({ kind: 'sent', count: 3, terminalCount: 3 })).toBe('3 finished results sent.');
    });
});

describe('queueAlertToastType', () => {
    it('shows a sent confirmation as a success toast', () => {
        expect(queueAlertToastType({ kind: 'sent', count: 1, terminalCount: 1 })).toBe('success');
    });

    it.each(['unreadable', 'rejected', 'superseded', 'server_error', 'auth_required', 'storage_full', 'discarded'])(
        'keeps %s an error toast',
        (kind) => {
            expect(queueAlertToastType({ kind, count: 1, terminalCount: 1 })).toBe('error');
        },
    );
});

// Stage 6 review 9 (F5): a lineup kept with a carried lineup that could not
// follow it is a warning, not an error: the change was kept.
describe('the lineup warning', () => {
    it('is a warning toast with the server\'s sentence', () => {
        const alert = { kind: 'lineup_warning', count: 1, terminalCount: 0, detail: 'The lineup was saved, but the lineup carried to Pool A · Match 2 was kept as it was. Check that match\'s lineup.' };
        expect(queueAlertToastType(alert)).toBe('warning');
        expect(queueAlertMessage(alert)).toBe(alert.detail);
    });
});

// mp-pk7t: a call to court the match no longer fits is a warning in a call's
// words: nothing of the match's result is at stake.
describe('a refused call to court', () => {
    const alert = {
        kind: 'called_refused', count: 1, terminalCount: 0, called: true, where: 'Cadets · Match 1',
        detail: 'Pool A match 1 changed after it was called here. Check the match, and call it again if it is still waiting.',
    };
    it('names the match and what to do, as a warning', () => {
        expect(queueAlertToastType(alert)).toBe('warning');
        expect(queueAlertMessage(alert)).toBe(`Not saved: called mark (Cadets · Match 1). ${alert.detail}`);
        expect(queueAlertMessage({ ...alert, called: false })).toContain('Not saved: undo of a call (Cadets · Match 1). ');
    });
    it('never speaks of a result or of entering it again', () => {
        for (const a of [alert, { ...alert, detail: undefined, where: undefined }]) {
            expect(queueAlertMessage(a)).not.toMatch(/result|score|re-enter/i);
        }
        expect(queueAlertMessage({ ...alert, detail: undefined, where: undefined })).toBe('Not saved: called mark. Check the match.');
    });
});
