// qr_address.jsx's judgements over the address status (the server sends
// facts, this module judges them for every screen): a local Public URL, a
// computer that moved, a tested or confirmed address, the printouts to make
// again and the tags that carry QR codes.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { API } from '../api_client.jsx';
import { isLoopbackOrigin, isNonPublicOrigin } from '../viewer_utils.jsx';
import {
    originOf, addressKeyOf, baseOf, publicURLIsLocal, publicURLIsLoopback, addressTested, addressConfirmed, computerMoved,
    currentAddressURLs, typedCurrentAddressURLs, reprintRecords, reprintLines, tagsCanCarryCodes, tagsCarryCodes,
    revealNoteCompetitions, revealLinkNote, qrOption, printedOn,
} from '../qr_address.jsx';

const OLD = 'http://192.168.1.20:8093';
const NEW = 'http://10.0.4.37:8093';

function status(over = {}) {
    return {
        publicURL: OLD, host: '192.168.1.20', hostIsIP: true, held: false,
        addresses: ['10.0.4.37'], records: [], pass: null, confirmation: null,
        ...over,
    };
}

describe('originOf and baseOf', () => {
    it('compares addresses by origin', () => {
        expect(originOf('http://192.168.1.20:8093/')).toBe(OLD);
        expect(originOf(' HTTP://Example.org/kendo ')).toBe('http://example.org');
        expect(originOf('')).toBe('');
        expect(originOf('not a url')).toBe('');
        expect(originOf('ftp://example.org')).toBe('');
    });
    it('drops the trailing slash a link is built on', () => {
        expect(baseOf('http://x.org/kendo/')).toBe('http://x.org/kendo');
        expect(`${baseOf(OLD + '/')}/check/abc`).toBe(`${OLD}/check/abc`);
    });
});

describe('addressKeyOf', () => {
    it('keeps origin and path, drops trailing slashes and query or hash, and keeps path case', () => {
        expect(addressKeyOf('https://x.org')).toBe('https://x.org');
        expect(addressKeyOf('https://x.org/')).toBe('https://x.org');
        expect(addressKeyOf('http://H:80/kendo/')).toBe('http://h/kendo');
        expect(addressKeyOf('http://h/kendo')).toBe('http://h/kendo');
        expect(addressKeyOf('http://192.168.1.20:8093/Kendo/Sub/?a=1#h')).toBe('http://192.168.1.20:8093/Kendo/Sub');
        expect(addressKeyOf('https://x.org/Kendo')).not.toBe(addressKeyOf('https://x.org/kendo'));
    });
    it('returns empty for blank, non-http(s), or bad addresses', () => {
        expect(addressKeyOf('')).toBe('');
        expect(addressKeyOf('   ')).toBe('');
        expect(addressKeyOf('ftp://example.org/kendo')).toBe('');
        expect(addressKeyOf('not a url')).toBe('');
    });
});

describe('publicURLIsLocal (asks isNonPublicOrigin, FR3)', () => {
    it('judges a LAN address local', () => {
        expect(publicURLIsLocal('http://192.168.1.20:8080')).toBe(true);
        expect(publicURLIsLocal('http://kendo.local')).toBe(true);
    });
    it('judges a public https address with no port not local', () => {
        expect(publicURLIsLocal('https://kendo.example.org')).toBe(false);
    });
    it('counts any explicit port as local', () => {
        expect(publicURLIsLocal('https://kendo.example.org:8443')).toBe(true);
    });
    it('does not judge a blank or unparseable value', () => {
        expect(publicURLIsLocal('')).toBe(false);
        expect(publicURLIsLocal('   ')).toBe(false);
        expect(publicURLIsLocal('192.168.1.20')).toBe(false);
    });
    it('judges link-local, carrier-grade NAT and IPv6 local ranges as local', () => {
        for (const u of [
            'http://169.254.10.1',
            'http://100.64.0.1',
            'http://100.127.255.1',
            'http://[fd12:3456::1]',
            'http://[fe80::1]',
        ]) {
            expect(publicURLIsLocal(u), u).toBe(true);
        }
        for (const u of [
            'http://100.63.0.1',
            'http://100.128.0.1',
            'http://169.253.0.1',
            'http://[2001:db8::1]',
            'https://fcc.example.org',
            'http://fe80.example.org',
        ]) {
            expect(publicURLIsLocal(u), u).toBe(false);
        }
    });
});

describe('isLoopbackOrigin and publicURLIsLoopback', () => {
    it('recognises loopback origins and Public URLs', () => {
        for (const origin of [
            'http://localhost',
            'http://localhost:8080',
            'http://127.0.0.1:8080',
            'http://127.0.1.1:8093',
            'http://0.0.0.0:8080',
            'http://[::1]:8080',
        ]) {
            expect(isLoopbackOrigin(origin), origin).toBe(true);
            expect(isNonPublicOrigin(origin), origin).toBe(true);
            expect(publicURLIsLoopback(origin), origin).toBe(true);
        }
    });
    it('returns false for LAN, public, blank, opaque or unparseable values while keeping isNonPublicOrigin behaviour', () => {
        for (const origin of [
            'http://192.168.1.20:8080',
            'https://kendo.example.org',
            '',
            'null',
            'not a url',
        ]) {
            expect(isLoopbackOrigin(origin), origin).toBe(false);
            expect(publicURLIsLoopback(origin), origin).toBe(false);
        }
        expect(isNonPublicOrigin('http://192.168.1.20:8080')).toBe(true);
        expect(isNonPublicOrigin('')).toBe(true);
        expect(isNonPublicOrigin('null')).toBe(true);
        expect(isNonPublicOrigin('not a url')).toBe(true);
        expect(isNonPublicOrigin('https://kendo.example.org')).toBe(false);
    });
    it('does not match domain names that start with a loopback or private IPv4 prefix', () => {
        expect(isLoopbackOrigin('https://127.club.example.org')).toBe(false);
        expect(publicURLIsLoopback('https://127.club.example.org')).toBe(false);
        for (const origin of [
            'https://127.club.example.org',
            'https://10.example.org',
            'https://192.168.example.org',
            'https://172.16.example.org',
        ]) {
            expect(isNonPublicOrigin(origin), origin).toBe(false);
        }
        for (const origin of [
            'http://10.1.2.3',
            'http://172.20.1.1',
            'http://192.168.1.20',
        ]) {
            expect(isNonPublicOrigin(origin), origin).toBe(true);
        }
    });
});

describe('computerMoved', () => {
    it('is moved when the Public URL is an IP this computer does not hold', () => {
        expect(computerMoved(status())).toBe(true);
    });
    it('is not moved when the host is held, a hostname, or the Public URL is blank', () => {
        expect(computerMoved(status({ held: true }))).toBe(false);
        expect(computerMoved(status({ hostIsIP: false, host: 'kendo.example.org', publicURL: 'https://kendo.example.org' }))).toBe(false);
        expect(computerMoved(status({ publicURL: '', host: '', hostIsIP: false }))).toBe(false);
    });
    it('is not moved for a failed read', () => {
        expect(computerMoved(null)).toBe(false);
    });
    it('is silenced by a phone test for the Public URL on these addresses, and back when they change', () => {
        const pass = { address: OLD + '/', addresses: ['10.0.4.37'], at: 1 };
        expect(computerMoved(status({ pass }))).toBe(false);
        expect(computerMoved(status({ pass, addresses: ['10.0.4.38'] }))).toBe(true);
        expect(computerMoved(status({ pass: { ...pass, address: 'http://192.168.1.21:8093' } }))).toBe(true);
    });
    it('stays moved when a phone test passed only for another path on the same origin', () => {
        const pass = { address: OLD + '/kendo-a', addresses: ['10.0.4.37'], at: 1 };
        expect(computerMoved(status({ publicURL: OLD + '/kendo-b', pass }))).toBe(true);
        expect(computerMoved(status({ publicURL: OLD + '/kendo-a/', pass }))).toBe(false);
    });
    it('is silenced by This address is right until the Public URL or the addresses change', () => {
        const confirmation = { publicURL: OLD, addresses: ['10.0.4.37'], at: 1 };
        expect(computerMoved(status({ confirmation }))).toBe(false);
        expect(computerMoved(status({ confirmation, addresses: ['10.0.9.9'] }))).toBe(true);
        expect(computerMoved(status({ confirmation, publicURL: 'http://192.168.1.21:8093' }))).toBe(true);
    });
});

describe('addressTested and addressConfirmed', () => {
    it('a confirmation never marks the address tested', () => {
        const s = status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'], at: 1 } });
        expect(addressConfirmed(s)).toBe(true);
        expect(addressTested(s, OLD)).toBe(false);
    });
    it('compares the address sets in any order', () => {
        const s = status({ addresses: ['10.0.0.2', '10.0.0.1'], pass: { address: OLD, addresses: ['10.0.0.1', '10.0.0.2'], at: 1 } });
        expect(addressTested(s, OLD)).toBe(true);
    });
    it('a pass for one address does not test another', () => {
        const s = status({ pass: { address: OLD, addresses: ['10.0.4.37'], at: 1 } });
        expect(addressTested(s, NEW)).toBe(false);
    });
    it('a pass for another path on the same origin does not count, while a trailing slash still matches', () => {
        const s = status({ pass: { address: 'https://host.example/kendo-a', addresses: ['10.0.4.37'], at: 1 } });
        expect(addressTested(s, 'https://host.example/kendo-b')).toBe(false);
        expect(addressTested(s, 'https://host.example/kendo-a/')).toBe(true);
    });
});

describe('currentAddressURLs', () => {
    it('keeps the Public URL scheme and port, with each current address', () => {
        expect(currentAddressURLs(status({ addresses: ['10.0.4.37', '10.0.5.2'] }))).toEqual([NEW, 'http://10.0.5.2:8093']);
    });
    it('keeps the Public URL path, without its trailing slash', () => {
        expect(currentAddressURLs(status({ publicURL: `${OLD}/kendo/`, addresses: ['10.0.4.37'] }))).toEqual([`${NEW}/kendo`]);
    });
    it('brackets an IPv6 address', () => {
        expect(currentAddressURLs(status({ addresses: ['fd00::5'] }))).toEqual(['http://[fd00::5]:8093']);
    });
    it('names none when the computer has no address', () => {
        expect(currentAddressURLs(status({ addresses: [] }))).toEqual([]);
    });
});

describe('reprintRecords', () => {
    const records = [
        { kind: 'posters', address: OLD, at: 1 },
        { kind: 'tags-pdf', address: OLD, at: 2, competitionId: 'men' },
        { kind: 'tags-workbook', address: NEW, at: 3, competitionId: 'women' },
    ];
    it('lists the printouts that carry another address than the Public URL', () => {
        expect(reprintRecords(records, NEW).map((r) => r.at)).toEqual([1, 2]);
        expect(reprintRecords(records, NEW + '/').map((r) => r.at)).toEqual([1, 2]);
    });
    it('lists nothing when every printout carries the Public URL', () => {
        expect(reprintRecords(records.slice(2), NEW)).toEqual([]);
    });
    it('holds the posters while the Public URL is blank, but not the tags', () => {
        expect(reprintRecords(records, '').map((r) => r.kind)).toEqual(['tags-pdf', 'tags-workbook']);
    });
    it('lists a record whose address differs only by path, and not one differing only by trailing slash', () => {
        const pathRecords = [
            { kind: 'posters', address: 'https://host.example/kendo-a', at: 1 },
            { kind: 'tags-pdf', address: 'https://host.example/kendo-b', at: 2, competitionId: 'men' },
        ];
        expect(reprintRecords(pathRecords, 'https://host.example/kendo-b').map((r) => r.at)).toEqual([1]);
        expect(reprintRecords(pathRecords, 'https://host.example/kendo-b/').map((r) => r.at)).toEqual([1]);
    });
});

describe('reprintLines', () => {
    const now = new Date(2026, 11, 6, 12).getTime();
    const day3 = new Date(2026, 11, 3, 10).getTime();
    const day5 = new Date(2026, 11, 5, 10).getTime();
    const comps = [{ id: 'men', name: 'Men up to 2D' }, { id: 'women', name: 'Women up to 2D' }];
    it('groups printouts that share a day and an address into one line', () => {
        const lines = reprintLines([
            { kind: 'posters', address: OLD, at: day3 },
            { kind: 'tags-pdf', address: OLD + '/', at: day3 + 1000, competitionId: 'men' },
            { kind: 'tags-workbook', address: 'http://192.168.1.31:8093', at: day5, competitionId: 'women' },
        ], comps, now);
        expect(lines.map((l) => `${l.what} | ${l.day} | ${l.address}`)).toEqual([
            `The posters and the tags for Men up to 2D | 3 Dec | ${OLD}`,
            'Tags for Women up to 2D | 5 Dec | http://192.168.1.31:8093',
        ]);
    });
    it('names posters alone and several competitions with "and"', () => {
        const lines = reprintLines([
            { kind: 'posters', address: OLD, at: day3 },
            { kind: 'tags-pdf', address: NEW, at: day5, competitionId: 'men' },
            { kind: 'tags-cli', address: NEW, at: day5, competitionId: 'women' },
        ], comps, now);
        expect(lines.map((l) => l.what)).toEqual(['Posters', 'Tags for Men up to 2D and Women up to 2D']);
    });
    it('adds the year for a print from another year', () => {
        expect(printedOn(new Date(2025, 0, 2).getTime(), now)).toBe('2 Jan 2025');
        expect(printedOn(day3, now)).toBe('3 Dec');
    });
    it('names the path in each line and keeps different paths on the same origin apart', () => {
        const lines = reprintLines([
            { kind: 'posters', address: 'https://host.example/kendo-a/', at: day3 },
            { kind: 'tags-pdf', address: 'https://host.example/kendo-a', at: day3 + 1000, competitionId: 'men' },
            { kind: 'tags-workbook', address: 'https://host.example/kendo-b', at: day3 + 2000, competitionId: 'women' },
        ], comps, now);
        expect(lines.map((l) => `${l.what} | ${l.day} | ${l.address}`)).toEqual([
            'The posters and the tags for Men up to 2D | 3 Dec | https://host.example/kendo-a',
            'Tags for Women up to 2D | 3 Dec | https://host.example/kendo-b',
        ]);
    });
    it('keeps "Posters and tags" when no tag record names a competition', () => {
        const lines = reprintLines([
            { kind: 'posters', address: OLD, at: day3 },
            { kind: 'tags-pdf', address: OLD, at: day3 + 1000 },
        ], comps, now);
        expect(lines.map((l) => l.what)).toEqual(['Posters and tags']);
    });
});

describe('tagsCanCarryCodes and tagsCarryCodes', () => {
    const drawn = { id: 'men', status: 'pools', numberPrefix: 'M', format: 'pools', kind: 'individual' };
    const t = { publicURL: NEW };
    it('carries codes for a drawn, numbered competition with a Public URL', () => {
        expect(tagsCanCarryCodes(drawn)).toBe(true);
        expect(tagsCarryCodes(drawn, t)).toBe(true);
    });
    it('carries none before the draw, without numbers, or in a Swiss competition', () => {
        expect(tagsCanCarryCodes({ ...drawn, status: 'setup' })).toBe(false);
        expect(tagsCanCarryCodes({ ...drawn, status: '' })).toBe(false);
        expect(tagsCanCarryCodes({ ...drawn, numberPrefix: '  ' })).toBe(false);
        expect(tagsCanCarryCodes({ ...drawn, format: 'swiss' })).toBe(false);
    });
    it('leaves team competitions out of the Tags PDF only', () => {
        const team = { ...drawn, kind: 'team', teamSize: 5 };
        expect(tagsCanCarryCodes(team)).toBe(true);
        expect(tagsCanCarryCodes(team, { pdf: true })).toBe(false);
    });
    it('carries none with a blank Public URL', () => {
        expect(tagsCarryCodes(drawn, { publicURL: ' ' })).toBe(false);
        expect(tagsCanCarryCodes(drawn)).toBe(true);
    });
});

describe('the Reveal link note', () => {
    const t = { mode: 'officiated', publicURL: NEW };
    const person = { id: 'a', name: 'Men up to 2D', status: 'pools', numberPrefix: 'M', format: 'pools', publicNames: 'person' };
    it('names the competitions hidden by a link per person whose tags carry codes', () => {
        const comps = [person, { ...person, id: 'b', name: 'Shown', publicNames: '' }, { ...person, id: 'c', name: 'Setup', status: 'setup' }];
        expect(revealNoteCompetitions(comps, t).map((c) => c.name)).toEqual(['Men up to 2D']);
    });
    it('names none in a self-run tournament, which always shows names', () => {
        expect(revealNoteCompetitions([person], { ...t, mode: 'self-run' })).toEqual([]);
    });
    it('says "hides" for one and "hide" for several', () => {
        expect(revealLinkNote(['Men up to 2D'])).toBe('Men up to 2D hides names with a link per person. Its tags carry that link only with QR codes printed, so those competitors get their link from the Reveal link button on the Participants tab.');
        expect(revealLinkNote(['A', 'B'])).toMatch(/^A and B hide names with a link per person\. Their tags carry/);
        expect(revealLinkNote([])).toBe('');
    });
});

describe('qrOption', () => {
    it('sends qr=off only when the box is unticked', () => {
        expect(qrOption(true)).toBe(null);
        expect(qrOption(false)).toBe('off');
    });
});

describe('the export requests carry qrOption', () => {
    const originalFetch = global.fetch;
    afterEach(() => { global.fetch = originalFetch; });
    function okBlob() {
        return vi.fn(() => Promise.resolve({
            ok: true, status: 200,
            headers: { get: () => null },
            blob: () => Promise.resolve(new Blob([])),
            json: () => Promise.resolve({}),
        }));
    }

    it('Export PDFs sends qr=off only when the box is unticked', async () => {
        global.fetch = okBlob();
        await API.exportPDFs('tags', 'pw', qrOption(false));
        expect(global.fetch.mock.calls[0][0]).toBe('/api/print/tags?qr=off');
        await API.exportPDFs('tags', 'pw', qrOption(true));
        expect(global.fetch.mock.calls[1][0]).toBe('/api/print/tags');
        await API.exportPDFs('all', 'pw');
        expect(global.fetch.mock.calls[2][0]).toBe('/api/print/all');
    });

    it('the workbook download sends qr=off only when the box is unticked', async () => {
        global.fetch = okBlob();
        await API.exportDrawTemplate('c1', 'pw', qrOption(false));
        expect(global.fetch.mock.calls[0][0]).toBe('/api/competitions/c1/export?qr=off');
        await API.exportDrawTemplate('c1', 'pw', qrOption(true));
        expect(global.fetch.mock.calls[1][0]).toBe('/api/competitions/c1/export');
    });
});

describe('typedCurrentAddressURLs', () => {
    const blank = status({ publicURL: '', host: '', hostIsIP: false });

    it('names this computer\'s addresses for a typed local IP it does not hold', () => {
        expect(typedCurrentAddressURLs(blank, `${OLD}/kendo/`)).toEqual([`${NEW}/kendo`]);
    });
    it('names none for a held, loopback, public, hostname or unreadable address', () => {
        expect(typedCurrentAddressURLs(blank, NEW)).toEqual([]);
        expect(typedCurrentAddressURLs(blank, 'http://127.0.0.1:8093')).toEqual([]);
        expect(typedCurrentAddressURLs(blank, 'https://8.8.8.8')).toEqual([]);
        expect(typedCurrentAddressURLs(blank, 'http://kendo.local:8093')).toEqual([]);
        expect(typedCurrentAddressURLs(blank, 'nonsense')).toEqual([]);
        expect(typedCurrentAddressURLs(null, OLD)).toEqual([]);
    });
    it('names none for the saved address the organiser confirmed', () => {
        const confirmed = status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'] } });
        expect(typedCurrentAddressURLs(confirmed, OLD)).toEqual([]);
    });
});
