// What the new tournament form (tournament_create.jsx) refuses before it sends
// anything, and the one create request it sends. Pure: no component is mounted.
import { describe, it, expect } from 'vitest';
import { createTournamentMistake, createTournamentBody } from '../tournament_create.jsx';
import { EMPTY_SPONSOR_DRAFT } from '../admin_sponsors.jsx';
import { MAX_COURTS } from '../admin_helpers.jsx';

const valid = {
  name: ' Tokyo Cup 2026 ', date: '12-07-2026', durationDays: 1, venue: ' Budokan ', courts: 2,
  mode: 'officiated', pass: 'secret', publicURL: '', venueAddress: '', venueMapURL: '',
  openingTime: '', closingTime: '', websiteURL: '', awardsNote: '', infoNotes: '',
  contacts: [], defaultPublicNames: '',
};
const mistake = (over = {}, draft = EMPTY_SPONSOR_DRAFT) => createTournamentMistake({ ...valid, ...over }, draft);

describe('createTournamentMistake', () => {
  it('finds none in a valid form, and gives the date to send', () => {
    expect(mistake()).toMatchObject({ field: null, date: '12-07-2026' });
    expect(mistake({ durationDays: 30, courts: MAX_COURTS }).field).toBeNull();
  });

  // bc-cmpw: a self-run tournament needs only the admin password.
  it('asks a self-run tournament for nothing more', () => {
    expect(mistake({ mode: 'self-run' }).field).toBeNull();
  });

  it.each([
    ['an empty name', { name: '' }, 'name'],
    ['a name of spaces', { name: '   ' }, 'name'],
    ['no password', { pass: '' }, 'password'],
    ['no date', { date: '' }, 'date'],
    ['0 days', { durationDays: 0 }, 'durationDays'],
    ['31 days', { durationDays: 31 }, 'durationDays'],
    ['half a day', { durationDays: 1.5 }, 'durationDays'],
    ['an empty number of days', { durationDays: NaN }, 'durationDays'],
    ['half a court', { courts: 2.5 }, 'courts'],
    ['no court', { courts: 0 }, 'courts'],
    ['too many courts', { courts: MAX_COURTS + 1 }, 'courts'],
    ['a Public URL without http', { publicURL: 'taikai.example' }, 'publicURL'],
  ])('refuses %s at its own field', (_what, over, field) => {
    const found = mistake(over);
    expect(found.field).toBe(field);
    expect(found.message).toBeTruthy();
  });

  it('refuses a sponsor half filled in, and takes a complete one', () => {
    const file = new File(['x'], 'crest.png', { type: 'image/png' });
    expect(mistake({}, { name: 'Northside', link: '', file: null }).field).toBe('sponsorLogo');
    expect(mistake({}, { name: 'Northside', link: '', file }).field).toBeNull();
  });

  it('names the mistake shown first on the form when there are several', () => {
    expect(mistake({ name: '', publicURL: 'taikai.example' }, { name: 'Northside', link: '', file: null }).field).toBe('name');
    expect(mistake({ publicURL: 'taikai.example' }, { name: 'Northside', link: '', file: null }).field).toBe('publicURL');
  });
});

describe('createTournamentBody', () => {
  const rest = { date: '12-07-2026', contacts: [], theme: null, logoOnLobby: false };

  it('trims what was typed and letters the courts', () => {
    expect(createTournamentBody(valid, rest)).toMatchObject({
      name: 'Tokyo Cup 2026', venue: 'Budokan', courts: ['A', 'B'], password: 'secret', mode: 'officiated', defaultPublicNames: '',
    });
  });

  it('sends a theme only when branding was filled in', () => {
    expect(createTournamentBody(valid, rest)).not.toHaveProperty('theme');
    expect(createTournamentBody(valid, { ...rest, logoOnLobby: true }).theme).toEqual({ logoOnLobby: true });
    expect(createTournamentBody(valid, { ...rest, theme: { primaryColor: '#112233' } }).theme).toEqual({ primaryColor: '#112233', logoOnLobby: false });
  });

  it('leaves out a choice for competitor names hidden by switching to Self-run', () => {
    expect(createTournamentBody({ ...valid, mode: 'self-run', defaultPublicNames: 'person' }, rest)).not.toHaveProperty('defaultPublicNames');
    expect(createTournamentBody({ ...valid, defaultPublicNames: 'person' }, rest).defaultPublicNames).toBe('person');
  });
});
