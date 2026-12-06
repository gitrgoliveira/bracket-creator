// Whether a competition's matches are called to a shiaijo yet
// (competitionUnderWay in competition_shape.jsx and
// engine.ViewerWindowCompetition.matchesCalled on the server), pinned by the
// case table the Go test reads too.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { competitionUnderWay } from '../competition_shape.jsx';

const __dirname = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(
    resolve(__dirname, '../../../internal/engine/testdata/competition_under_way_cases.json'),
    'utf8',
));

describe('competitionUnderWay matches engine.ViewerWindowCompetition.matchesCalled (shared competition_under_way_cases.json)', () => {
    it('has cases', () => {
        expect(table.cases.length).toBeGreaterThan(0);
    });

    table.cases.forEach((tc) => {
        it(tc.name, () => {
            expect(competitionUnderWay({ status: tc.status }, { mode: tc.tournamentMode })).toBe(tc.underWay);
        });
    });
});
