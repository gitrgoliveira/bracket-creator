// bc-tfrm FR2: the new tournament form and Edit details are built from the same
// sections, so a person who has seen one has seen the other. Both real forms
// are mounted with every optional section open, and their field labels are
// compared in the order they are drawn; the only labels that may differ are the
// ones the design names (the admin password's wording on a locked server is
// pinned in tournament_form_sections). The type follows the Officiated /
// Self-run choice on a new tournament, and a default left alone is not sent.
import React from 'react';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const API = { uploadBrandingLogo: vi.fn(), uploadSponsor: vi.fn(), subscribeToEvents: vi.fn(() => () => {}) };
let restoreGlobals;
let CreateTournament;
let AdminEditTournament;
let post;

beforeAll(async () => {
  const { tournamentApi } = await import('../../api_client_tournament.jsx');
  API.createTournament = tournamentApi.createTournament;
  restoreGlobals = installWindowStubs({
    API,
    applyTheme: vi.fn(),
    isNonPublicOrigin: () => false,
    VersionFooter: () => null,
    LoadingSpinner: () => null,
    AdminTopbar: () => null,
    Breadcrumbs: () => null,
    confirmDialog: vi.fn(),
    buildCompetition: (cfg) => ({ ...cfg }),
    addMinutes: (t) => t,
  });
  await import('../../admin_setup.jsx');
  AdminEditTournament = window.AdminEditTournament;
  ({ CreateTournament } = await import('../../tournament_create.jsx'));
});
afterAll(() => restoreGlobals());

const answer = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
beforeEach(() => {
  post = vi.fn(async (_url, init) => answer(201, { id: 't1', ...JSON.parse(init.body) }));
  vi.stubGlobal('fetch', post);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const noop = () => {};
const sections = [/^Public information/, /^Competitor names/, /^Branding/, /^Sponsors/];
const isOpen = (name) => screen.getByRole('button', { name }).getAttribute('aria-expanded') === 'true';
const click = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const type = (label, value) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const sent = () => JSON.parse(post.mock.calls[0][1].body);

async function openAll() {
  for (const name of sections) if (!isOpen(name)) await click(name);
}

// What a person reads down the form: every field label, then the optional
// sections' titles, each in the order drawn.
// The one label the design words differently is the logo picker: a new
// tournament holds the file until Create ("Choose a logo"), Edit details sends
// it at once ("Upload logo"); both read as the logo picker here.
const readForm = (container) => [...container.querySelectorAll('.field__label, .tform-section__title')]
  .map((el) => el.textContent.trim().replace(/\s+/g, ' ').replace(/^(Choose a|Upload) logo \(/, 'Logo picker ('));

async function mountCreate() {
  let result;
  await act(async () => { result = render(<CreateTournament authConfig={{ mode: 'file' }} onCreated={vi.fn()} onCreating={vi.fn()} />); });
  await openAll();
  return result;
}

async function mountEdit(tournament = {}) {
  let result;
  await act(async () => {
    result = render(
      <AdminEditTournament
        tournament={{
          name: 'Spring Taikai', venue: 'Kendo Hall', date: '10-08-2026', durationDays: 1, courts: ['A', 'B'],
          mode: 'officiated', competitions: [], ...tournament,
        }}
        onCancel={noop}
        onSave={vi.fn().mockResolvedValue(true)}
        onLogout={noop}
        onViewerMode={noop}
        authConfig={{ mode: 'file' }}
        password="pw"
        showToast={noop}
      />,
    );
  });
  await openAll();
  return result;
}

describe('the two tournament forms read the same', () => {
  it('draws the same field labels in the same order with every optional section open', async () => {
    const create = readForm((await mountCreate()).container);
    cleanup();
    const edit = readForm((await mountEdit()).container);
    expect(create.length).toBeGreaterThan(15);
    expect(create).toEqual(edit);
    // The shared order the design fixes: the main fields end with the password,
    // and every optional section follows.
    const at = (label) => create.indexOf(label);
    expect(at('Tournament name')).toBe(0);
    expect(at('Admin password')).toBeGreaterThan(at('Tournament type'));
    for (const name of ['Public URL', 'Awards']) expect(at(name)).toBeGreaterThan(at('Admin password'));
  });

  it('opens every optional section on Edit details too, each one closable', async () => {
    await mountEdit();
    for (const name of sections) expect(isOpen(name), String(name)).toBe(true);
    await click(/^Branding/);
    expect(isOpen(/^Branding/)).toBe(false);
  });
});

// The red asterisk (the label's field__label--required) is the one sign of a
// field that must be filled in, so it has to sit on exactly the inputs that say
// they are required, and no label says "optional" in words.
describe('the required mark', () => {
  const marked = (container) => [...container.querySelectorAll('.field__label--required')].map((el) => el.textContent);
  const required = (container) => [...container.querySelectorAll('input')]
    .filter((el) => el.required || el.getAttribute('aria-required') === 'true')
    .map((el) => container.querySelector(`label[for="${el.id}"]`).textContent);
  const main = ['Tournament name', 'Start date (Day 1)', 'Duration in days', 'Number of shiaijo (courts)'];
  const sponsor = ['Sponsor name', 'Logo (PNG or JPEG, \u22641 MB)'];

  it('marks what a new tournament needs, the admin password included', async () => {
    const { container } = await mountCreate();
    expect(marked(container)).toEqual([...main, 'Admin password', ...sponsor]);
    // Nothing above the heading Optional can be left blank.
    expect([...container.querySelectorAll('.tform-main input')].filter((el) => !el.required)).toEqual([]);
    expect(required(container)).toEqual(marked(container));
    expect(readForm(container).filter((label) => /optional/i.test(label))).toEqual([]);
  });

  it('leaves the password unmarked on Edit details, where blank keeps the current one', async () => {
    const { container } = await mountEdit();
    expect(marked(container)).toEqual([...main, ...sponsor]);
    expect(required(container)).toEqual(marked(container));
    expect(readForm(container).filter((label) => /optional/i.test(label))).toEqual([]);
  });
});

describe('Competitor names follows the type on a new tournament', () => {
  it('shows only for Officiated, and a choice left alone is not sent', async () => {
    await mountCreate();
    await type('Tournament name', 'London Cup');
    await type(/^Admin password/, 'chosen-pass');
    expect(screen.getByRole('button', { name: /^Competitor names/ })).toBeInTheDocument();

    await click('Self-run');
    expect(screen.queryByRole('button', { name: /^Competitor names/ })).toBeNull();
    await click('Officiated');
    expect(screen.getByRole('button', { name: /^Competitor names/ })).toBeInTheDocument();
  });

  it('sends no names choice when the default was never changed, and the choice once it was', async () => {
    await mountCreate();
    await type('Tournament name', 'London Cup');
    await type(/^Admin password/, 'chosen-pass');
    await click('Create tournament');
    expect(sent().mode).toBe('officiated');
    expect(sent().defaultPublicNames).toBe('');
    cleanup();
    post.mockClear();

    await mountCreate();
    await type('Tournament name', 'London Cup');
    await type(/^Admin password/, 'chosen-pass');
    await click('Numbers only');
    await click('Create tournament');
    expect(sent().defaultPublicNames).toBe('hidden');
  });

  it('sends none at all for Self-run, whatever was picked while it was Officiated', async () => {
    await mountCreate();
    await type('Tournament name', 'London Cup');
    await type(/^Admin password/, 'chosen-pass');
    await click('Numbers only');
    await click('Self-run');
    await click('Create tournament');
    expect(sent().mode).toBe('self-run');
    expect(sent()).not.toHaveProperty('defaultPublicNames');
  });
});
