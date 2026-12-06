import { describe, it, expect } from 'vitest';
import { courtStages } from '../court_queue.jsx';

const waiting = (id, queuePosition, extra = {}) => ({
    id,
    court: 'A',
    status: 'scheduled',
    queuePosition,
    ...extra,
});

describe('courtStages', () => {
    it('reads now, next, get ready and go to court in queuePosition order', () => {
        const matches = [
            waiting('m4', 4),
            waiting('m3', 3),
            { id: 'm0', court: 'A', status: 'running' },
            waiting('m1', 1),
            waiting('m2', 2),
        ];
        const stages = courtStages(matches, 'A');
        expect(stages.now.id).toBe('m0');
        expect(stages.next.id).toBe('m1');
        expect(stages.getReady.id).toBe('m2');
        expect(stages.goToCourt.id).toBe('m3');
    });

    it('skips a barred match and moves the stages up', () => {
        const matches = [
            waiting('m1', 1, { ineligibleSides: { a: 'kiken' } }),
            waiting('m2', 2),
            waiting('m3', 3),
            waiting('m4', 4),
        ];
        const stages = courtStages(matches, 'A');
        expect(stages.now).toBeNull();
        expect(stages.next.id).toBe('m2');
        expect(stages.getReady.id).toBe('m3');
        expect(stages.goToCourt.id).toBe('m4');
    });

    it('leaves the slots null when the court has fewer matches', () => {
        const stages = courtStages([waiting('m1', 1)], 'A');
        expect(stages.next.id).toBe('m1');
        expect(stages.getReady).toBeNull();
        expect(stages.goToCourt).toBeNull();
        expect(courtStages([], 'A')).toEqual({ now: null, next: null, getReady: null, goToCourt: null });
        expect(courtStages(undefined, 'A')).toEqual({ now: null, next: null, getReady: null, goToCourt: null });
    });

    it('ignores other courts and finished matches', () => {
        const matches = [
            waiting('b1', 1, { court: 'B' }),
            { id: 'done', court: 'A', status: 'completed' },
            waiting('a1', 2),
        ];
        const stages = courtStages(matches, 'A');
        expect(stages.next.id).toBe('a1');
        expect(stages.getReady).toBeNull();
    });

    it('mixes competitions by the court-wide queuePosition', () => {
        const matches = [
            waiting('c2-1', 2, { competitionId: 'c2' }),
            waiting('c1-1', 1, { competitionId: 'c1' }),
            waiting('c1-2', 3, { competitionId: 'c1' }),
        ];
        const stages = courtStages(matches, 'A');
        expect([stages.next.id, stages.getReady.id, stages.goToCourt.id]).toEqual(['c1-1', 'c2-1', 'c1-2']);
    });

    it('sorts a waiting match with no queuePosition after the queued ones, in the order given', () => {
        const matches = [waiting('u1', 0), waiting('q2', 2), waiting('u2', undefined), waiting('q1', '1')];
        const stages = courtStages(matches, 'A');
        expect([stages.next.id, stages.getReady.id, stages.goToCourt.id]).toEqual(['q1', 'q2', 'u1']);
    });

    it('takes the earlier-scheduled running match as now when two run', () => {
        const matches = [
            { id: 'late', court: 'A', status: 'running', scheduledAt: '10:30' },
            { id: 'early', court: 'A', status: 'running', scheduledAt: '10:00' },
        ];
        expect(courtStages(matches, 'A').now.id).toBe('early');
    });

    it('fills the places from the first day that has a waiting match, never a later one', () => {
        // The server numbers queue places per day and court, so day two's
        // place 1 must not outrank day one's place 2.
        const matches = [
            waiting('tomorrow1', 1, { compDate: '07-12-2026' }),
            waiting('today2', 2, { compDate: '06-12-2026' }),
            waiting('today1', 1, { compDate: '06-12-2026' }),
            waiting('tomorrow2', 2, { compDate: '07-12-2026' }),
        ];
        const stages = courtStages(matches, 'A');
        expect(stages.next.id).toBe('today1');
        expect(stages.getReady.id).toBe('today2');
        expect(stages.goToCourt).toBeNull();
    });

    it('takes an undated competition as the first day', () => {
        const matches = [
            waiting('dated', 1, { compDate: '06-12-2026' }),
            waiting('undated', 3),
        ];
        const stages = courtStages(matches, 'A');
        expect(stages.next.id).toBe('undated');
        expect(stages.getReady).toBeNull();
    });

    it('treats an empty court as one unassigned court', () => {
        const matches = [{ id: 'x', status: 'scheduled', queuePosition: 1 }];
        expect(courtStages(matches, '').next.id).toBe('x');
        expect(courtStages(matches, undefined).next.id).toBe('x');
        expect(courtStages(matches, 'A').next).toBeNull();
    });

    it('prefers today or later over an earlier-day leftover when today is given', () => {
        const matches = [
            waiting('leftover', 1, { compDate: '01-01-2026' }),
            waiting('today2', 2, { compDate: '05-12-2026' }),
            waiting('today1', 1, { compDate: '05-12-2026' }),
        ];
        const stages = courtStages(matches, 'A', '05-12-2026');
        expect(stages.next.id).toBe('today1');
        expect(stages.getReady.id).toBe('today2');
        expect(stages.goToCourt).toBeNull();
    });

    it('falls back to an earlier-day leftover when no waiting match is today or later', () => {
        const matches = [waiting('leftover', 1, { compDate: '01-01-2026' })];
        const stages = courtStages(matches, 'A', '05-12-2026');
        expect(stages.next.id).toBe('leftover');
        expect(stages.getReady).toBeNull();
    });

    it('treats a blank compDate as today when today is given', () => {
        const matches = [
            waiting('leftover', 1, { compDate: '01-01-2026' }),
            waiting('undated', 1),
            waiting('later', 1, { compDate: '10-12-2026' }),
        ];
        const stages = courtStages(matches, 'A', '05-12-2026');
        expect(stages.next.id).toBe('undated');
        expect(stages.getReady).toBeNull();
    });

    it('picks the earliest day overall when today is omitted', () => {
        const matches = [
            waiting('leftover', 1, { compDate: '01-01-2026' }),
            waiting('today1', 1, { compDate: '05-12-2026' }),
        ];
        const stages = courtStages(matches, 'A');
        expect(stages.next.id).toBe('leftover');
        expect(stages.getReady).toBeNull();
    });
});
