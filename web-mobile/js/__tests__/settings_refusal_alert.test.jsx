import { describe, it, expect } from 'vitest';
import { _replayRefusal } from '../api_client_requests.jsx';
import { queueAlertMessage } from '../app.jsx';

// The settings PUT's 400 names its field: `message` is then only the end of a
// sentence ("must start with http://"), so the queue's alert tells `error`.
const alertFor = (body) => {
    const refusal = _replayRefusal(body, 'HTTP 400');
    return queueAlertMessage({
        kind: 'rejected', count: 1, terminalCount: 0, detail: refusal.reason,
        ...(refusal.sentence ? { sentence: true } : {}),
    });
};

describe('a refused settings save in the queue alert', () => {
    it('tells the whole error sentence, never the field-less message alone', () => {
        const body = { error: 'publicURL must start with http:// or https://', field: 'publicURL', message: 'must start with http:// or https://' };
        expect(alertFor(body)).toBe('A change was refused by the server and cannot be saved. PublicURL must start with http:// or https://.');
    });

    it('tells the court-removal refusal with the courts it would drop', () => {
        const body = {
            error: 'cannot set the tournament\'s shiaijo to A, B: "Mudansha" uses shiaijo D', field: 'courts',
            message: 'cannot lose a shiaijo a competition still uses: "Mudansha" uses shiaijo D',
        };
        expect(alertFor(body)).toBe('A change was refused by the server and cannot be saved. Cannot set the tournament\'s shiaijo to A, B: "Mudansha" uses shiaijo D.');
    });

    it('keeps a body with no field as it was: its message, whole', () => {
        expect(_replayRefusal({ error: 'x', message: 'Whole sentence here.' }, 'HTTP 400')).toEqual({ reason: 'Whole sentence here.', sentence: true });
    });
});
