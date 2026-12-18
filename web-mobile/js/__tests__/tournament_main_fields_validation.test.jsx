// bc-tfrm: the one validator of the tournament form's main fields, the web
// address rules both forms check before saving, and the reading of a server
// refusal that names its field (tournament_form.jsx).
//
// The address rules, the length caps and the picture and sponsor limits are pinned to the server's by the
// shared table internal/mobileapp/testdata/public_url_cases.json, which the Go
// test public_url_cases_test.go reads too.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateMainFields, validatePublicFields, publicURLProblem, httpURLProblem,
  fieldOfServerRefusal, contactsForSave, sectionOfField, fieldInputId,
  TOURNAMENT_MAX_LEN, MAX_CONTACTS, SECTION_PUBLIC,
} from '../tournament_form.jsx';
import { IMAGE_MAX_BYTES } from '../admin_branding.jsx';
import { MAX_SPONSORS } from '../admin_sponsors.jsx';
import { DATE_ERR_INVALID_FORMAT, DATE_ERR_YEAR_RANGE, MAX_COURTS, MAX_TOURNAMENT_DURATION_DAYS } from '../admin_helpers.jsx';

const here = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(resolve(here, '../../../internal/mobileapp/testdata/public_url_cases.json'), 'utf8'));

const SCHEME = 'must start with http:// or https://';
const HOST = 'must include a host (e.g. https://my-tournament.example.com)';
const outcome = (problem) => (problem === null ? 'ok' : problem === SCHEME ? 'scheme' : problem === HOST ? 'host' : problem);

describe('validateMainFields', () => {
  const valid = { name: 'London Cup 2026', date: '12-07-2026', durationDays: 1, courts: 2, pass: 'secret' };

  it('passes valid fields and hands back the normalised date', () => {
    expect(validateMainFields(valid, { passwordRequired: true })).toEqual({ field: null, message: '', date: '12-07-2026' });
  });

  it.each(['', '   ', undefined])('refuses the name %j with one wording for both forms', (name) => {
    expect(validateMainFields({ ...valid, name })).toEqual({ field: 'name', message: 'Tournament Name is required.', date: null });
  });

  it('checks the date with validateAndNormalizeDate on both forms', () => {
    expect(validateMainFields({ ...valid, date: '' })).toMatchObject({ field: 'date', message: DATE_ERR_INVALID_FORMAT });
    expect(validateMainFields({ ...valid, date: '31-02-2026x' })).toMatchObject({ field: 'date', message: DATE_ERR_INVALID_FORMAT });
    expect(validateMainFields({ ...valid, date: '01-06-1800' })).toMatchObject({ field: 'date', message: DATE_ERR_YEAR_RANGE });
  });

  it.each([0, MAX_TOURNAMENT_DURATION_DAYS + 1, 1.5, NaN])('refuses %s days', (durationDays) => {
    expect(validateMainFields({ ...valid, durationDays })).toMatchObject({
      field: 'durationDays',
      message: `Number of days must be a whole number between 1 and ${MAX_TOURNAMENT_DURATION_DAYS}.`,
    });
  });

  it.each([0, MAX_COURTS + 1, NaN, 2.5])('refuses %s courts', (courts) => {
    expect(validateMainFields({ ...valid, courts })).toMatchObject({
      field: 'courts',
      message: `Number of courts must be a whole number between 1 and ${MAX_COURTS}.`,
    });
  });

  it('asks for the password only where it is required', () => {
    expect(validateMainFields({ ...valid, pass: '' }, { passwordRequired: true })).toMatchObject({ field: 'password', message: 'Admin Password is required.' });
    expect(validateMainFields({ ...valid, pass: '' }).field).toBeNull();
  });

  it('checks in the order the fields are shown, the password last', () => {
    const allWrong = { name: '', date: '', durationDays: 0, courts: 0, pass: '' };
    const opts = { passwordRequired: true };
    expect(validateMainFields(allWrong, opts).field).toBe('name');
    expect(validateMainFields({ ...allWrong, name: 'A' }, opts).field).toBe('date');
    expect(validateMainFields({ ...allWrong, name: 'A', date: '12-07-2026' }, opts).field).toBe('durationDays');
    expect(validateMainFields({ ...valid, courts: 0, pass: '' }, opts).field).toBe('courts');
  });
});

describe('the web address rules (shared public_url_cases.json)', () => {
  for (const tc of table.cases) {
    it(tc.name, () => {
      expect(outcome(publicURLProblem(tc.value))).toBe(tc.serverOnly ? 'ok' : tc.publicURL);
      expect(outcome(httpURLProblem(tc.value))).toBe(tc.link);
    });
  }

  it('caps every field at the server length', () => {
    expect(TOURNAMENT_MAX_LEN).toEqual(table.maxLengths);
    expect(MAX_CONTACTS).toBe(table.maxContacts);
    expect(MAX_SPONSORS).toBe(table.maxSponsors);
    expect(IMAGE_MAX_BYTES).toBe(table.maxImageBytes);
  });
});

describe('validatePublicFields', () => {
  it('passes empty and good addresses', () => {
    expect(validatePublicFields({})).toBeNull();
    expect(validatePublicFields({ publicURL: ' https://cup.example.com ', venueMapURL: 'https://maps.example.com/x', websiteURL: 'http://club.example.com' })).toBeNull();
  });

  it('names the field in a sentence like the server refusal', () => {
    expect(validatePublicFields({ publicURL: 'cup.example.com' })).toEqual({ field: 'publicURL', message: 'Public URL must start with http:// or https://.' });
    expect(validatePublicFields({ publicURL: 'https://' })).toEqual({ field: 'publicURL', message: `Public URL ${HOST}.` });
    expect(validatePublicFields({ venueMapURL: 'maps.example.com' })).toEqual({ field: 'venueMapURL', message: 'Map link must start with http:// or https://.' });
    expect(validatePublicFields({ websiteURL: 'www.example.com' })).toEqual({ field: 'websiteURL', message: 'Website link must start with http:// or https://.' });
  });

  it('judges the value as it is sent, trimmed', () => {
    expect(validatePublicFields({ publicURL: '   ' })).toBeNull();
  });

  it('a map link or website needs no host, as on the server', () => {
    expect(validatePublicFields({ websiteURL: 'https://' })).toBeNull();
  });

  it('reports the first mistake in the order shown', () => {
    expect(validatePublicFields({ publicURL: 'x', venueMapURL: 'y', websiteURL: 'z' }).field).toBe('publicURL');
    expect(validatePublicFields({ venueMapURL: 'y', websiteURL: 'z' }).field).toBe('venueMapURL');
  });
});

describe('fieldOfServerRefusal', () => {
  const refusal = (field, message) => Object.assign(new Error(`${field}: ${message}`), { field, message });

  it('puts the sentence beside the field and names its section', () => {
    expect(fieldOfServerRefusal(refusal('publicURL', SCHEME))).toEqual({
      field: 'publicURL', message: 'Public URL must start with http:// or https://.', section: SECTION_PUBLIC,
    });
    expect(fieldOfServerRefusal(refusal('name', 'is required'))).toEqual({
      field: 'name', message: 'Tournament Name is required.', section: null,
    });
    expect(fieldOfServerRefusal(refusal('password', 'is required')).message).toBe('Admin Password is required.');
    // The court-removal refusal is worded like the rest: the label first, then the rest of the sentence.
    expect(fieldOfServerRefusal(refusal('courts', 'cannot lose a shiaijo a competition still uses: "Mudansha" uses shiaijo D')).message)
      .toBe('Number of Shiaijo cannot lose a shiaijo a competition still uses: "Mudansha" uses shiaijo D.');
  });

  it('words a length cap for a reader', () => {
    expect(fieldOfServerRefusal(refusal('venueAddress', 'must be <= 300 characters')).message)
      .toBe('Venue address is too long: at most 300 characters.');
  });

  it('maps a sent contact back to the row it came from', () => {
    const { rows } = contactsForSave([
      { label: 'Desk', value: '1' },
      { label: 'Empty', value: '  ' },
      { label: 'Email', value: 'x' },
    ]);
    expect(fieldOfServerRefusal(refusal('contacts[1].value', 'must be <= 200 characters'), { contactRows: rows })).toEqual({
      field: 'contacts[2].value', message: 'Contact 3 value is too long: at most 200 characters.', section: SECTION_PUBLIC,
    });
    expect(fieldOfServerRefusal(refusal('contacts', 'must contain <= 10 entries')).section).toBe(SECTION_PUBLIC);
  });

  it('is null for a refusal that names no field', () => {
    expect(fieldOfServerRefusal(new Error('mode must be officiated or self-run'))).toBeNull();
    expect(fieldOfServerRefusal(null)).toBeNull();
  });
});

describe('contactsForSave', () => {
  it('sends the rows with a value, trimmed, and where each came from', () => {
    expect(contactsForSave([
      { label: ' Desk ', value: ' 0123 ', _key: 4 },
      { label: 'Nothing', value: '' },
      { value: 'a@b.c' },
    ])).toEqual({ contacts: [{ label: 'Desk', value: '0123' }, { label: '', value: 'a@b.c' }], rows: [0, 2] });
  });
});

describe('sectionOfField and fieldInputId', () => {
  it('keeps the ids of today forms', () => {
    expect(fieldInputId('edit', 'publicURL')).toBe('edit-public-url');
    expect(fieldInputId('first-run', 'durationDays')).toBe('first-run-days');
    expect(fieldInputId('edit', 'websiteURL')).toBe('edit-website-link');
    expect(fieldInputId('edit', 'contacts[3].label')).toBe('edit-contact-3-label');
  });

  it('a main field sits in no optional section', () => {
    for (const f of ['name', 'date', 'durationDays', 'venue', 'courts', 'password']) expect(sectionOfField(f)).toBeNull();
    for (const f of ['publicURL', 'venueMapURL', 'infoNotes', 'contacts', 'contacts[0].value']) expect(sectionOfField(f)).toBe(SECTION_PUBLIC);
  });
});
