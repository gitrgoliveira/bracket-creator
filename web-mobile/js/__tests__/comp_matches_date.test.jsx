import { describe, it, expect } from 'vitest';
import { compMatches } from '../viewer_utils.jsx';

const comp = (extra) => ({
    id: 'c1',
    name: 'Men',
    status: 'in-progress',
    poolMatches: [{ id: 'Pool A-1', status: 'scheduled', court: 'A' }],
    ...extra,
});

describe('compMatches compDate', () => {
    it('stamps each match with its competition\'s day', () => {
        expect(compMatches(comp({ date: ' 06-12-2026 ' }))[0].compDate).toBe('06-12-2026');
        expect(compMatches(comp({ config: { date: '07-12-2026' } }))[0].compDate).toBe('07-12-2026');
    });

    it('stamps an empty day on an undated competition', () => {
        expect(compMatches(comp({}))[0].compDate).toBe('');
    });
});
