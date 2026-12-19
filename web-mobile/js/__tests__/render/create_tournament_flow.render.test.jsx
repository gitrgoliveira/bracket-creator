// bc-tfrm: the new tournament form as it ships: one create request with
// everything typed, then the held images with the password just chosen; a
// mistake beside its field with its section opened; a failed create uploads
// nothing and gives the form back as it was. createTournament is the real
// client over a stubbed fetch, so a refusal's `field` is read as the server
// answers it.
import React from 'react';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { stubPictures } from '../helpers/stub_pictures.js';
import { goToFolderPage } from '../../launch_api.jsx';

vi.mock('../../launch_api.jsx', async (importOriginal) => ({ ...(await importOriginal()), goToFolderPage: vi.fn() }));

const API = { uploadBrandingLogo: vi.fn(), uploadSponsor: vi.fn() };
let restoreGlobals;
let CreateTournament;
let post;
let pictures;

beforeAll(async () => {
  const { tournamentApi } = await import('../../api_client_tournament.jsx');
  API.createTournament = tournamentApi.createTournament;
  restoreGlobals = installWindowStubs({
    API, applyTheme: vi.fn(), isNonPublicOrigin: () => false,
    VersionFooter: () => null, LoadingSpinner: ({ text }) => <div data-testid="spinner">{text}</div>,
  });
  ({ CreateTournament } = await import('../../tournament_create.jsx'));
  pictures = stubPictures();
});
afterAll(() => {
  restoreGlobals();
  pictures.restore();
});

const answer = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body });
const order = [];
beforeEach(() => {
  order.length = 0;
  post = vi.fn(async (_url, init) => {
    order.push('create');
    return answer(201, { id: 't1', ...JSON.parse(init.body), password: undefined });
  });
  vi.stubGlobal('fetch', post);
  API.uploadBrandingLogo.mockReset().mockImplementation(async () => { order.push('logo'); return { ok: true }; });
  API.uploadSponsor.mockReset().mockImplementation(async ({ name, link }) => { order.push(name); return { name, link, file: `${name}.png` }; });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const image = (name) => new File(['x'], name, { type: 'image/png' });
const type = (label, value) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const choose = (label, file) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } }); });
const click = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const create = () => click('Create tournament');
const isOpen = (name) => screen.getByRole('button', { name }).getAttribute('aria-expanded') === 'true';
const sent = (n = 0) => JSON.parse(post.mock.calls[n][1].body);
const sentPassword = (n = 0) => post.mock.calls[n][1].headers['X-Tournament-Password'];

async function mount({ authConfig = { mode: 'file' } } = {}) {
  const onCreated = vi.fn();
  const onCreating = vi.fn();
  await act(async () => { render(<CreateTournament authConfig={authConfig} onCreated={onCreated} onCreating={onCreating} />); });
  await type('Tournament name', 'London Cup');
  await type(/^Admin password/, 'chosen-pass');
  return { onCreated, onCreating };
}
const logoLabel = /^Choose a logo/;
const sponsorLogo = /^Logo/;
async function addSponsor(name) {
  if (!isOpen(/^Sponsors/)) await click(/^Sponsors/);
  await type('Sponsor name', name);
  await choose(sponsorLogo, image(`${name}.png`));
}

describe('the new tournament form', () => {
  it('opens with every optional section closed, and needs none of them', async () => {
    const { onCreated } = await mount();
    for (const name of [/^Public information/, /^Competitor names/, /^Branding/, /^Sponsors/]) expect(isOpen(name)).toBe(false);
    await create();
    expect(sent()).toMatchObject({ name: 'London Cup', courts: ['A', 'B'], mode: 'officiated', contacts: [], publicURL: '' });
    expect(sentPassword()).toBeUndefined();
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }), 'chosen-pass', []);
    expect(order).toEqual(['create']);
  });

  it('sends everything typed in one request, then the logo and each sponsor in order with the password chosen', async () => {
    const { onCreated, onCreating } = await mount();
    await click(/^Public information/);
    await type('Public URL', 'https://taikai.example');
    await type('Venue name', 'Northgate Sports Hall');
    await type('Website link', 'https://cup.example');
    await click('+ Add contact');
    await type('Contact 1 label', 'Email');
    await type('Contact 1 value', 'desk@cup.example');
    await type('Primary accent color', '#445566');
    await act(async () => { fireEvent.click(screen.getByLabelText('Show the logo on the lobby display')); });
    const logo = image('logo.png');
    await choose(logoLabel, logo);
    await addSponsor('Northside');
    await click('Add sponsor');
    // Filled in and not added yet: it counts as added.
    await addSponsor('Southside');
    await create();

    expect(post).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({
      publicURL: 'https://taikai.example', venue: 'Northgate Sports Hall', websiteURL: 'https://cup.example', defaultPublicNames: '',
      contacts: [{ label: 'Email', value: 'desk@cup.example' }],
      theme: { primaryColor: '#445566', logoOnLobby: true },
    });
    expect(order).toEqual(['create', 'logo', 'Northside', 'Southside']);
    expect(API.uploadBrandingLogo).toHaveBeenCalledWith({ file: logo, password: 'chosen-pass' });
    expect(API.uploadSponsor.mock.calls.every(([a]) => a.password === 'chosen-pass')).toBe(true);
    const [tournament, , failures] = onCreated.mock.calls[0];
    expect(tournament.theme).toMatchObject({ primaryColor: '#445566', hasLogo: true });
    expect(tournament.sponsors.map((s) => s.name)).toEqual(['Northside', 'Southside']);
    expect(failures).toEqual([]);
    expect(onCreating.mock.calls).toEqual([[true]]);
  });

  it('hands over the tournament with the images that failed, and tries every other one', async () => {
    const { onCreated } = await mount();
    await choose(logoLabel, image('logo.png'));
    await addSponsor('Northside');
    await click('Add sponsor');
    await addSponsor('Southside');
    API.uploadBrandingLogo.mockRejectedValue(new Error('logo must be ≤1 MB'));
    API.uploadSponsor.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await create();
    const [tournament, , failures] = onCreated.mock.calls[0];
    expect(failures).toEqual([
      { id: 'logo', what: 'logo', name: '', fileName: 'logo.png', reason: 'logo must be ≤1 MB' },
      { id: 'sponsor-1', what: 'sponsor', name: 'Northside', fileName: 'Northside.png', reason: 'the connection dropped while it was sent' },
    ]);
    expect(tournament.theme && tournament.theme.hasLogo).toBeFalsy();
    expect(tournament.sponsors.map((s) => s.name)).toEqual(['Southside']);
  });

  it('says it is creating until the last image is sent', async () => {
    const { onCreated } = await mount();
    let done;
    API.uploadBrandingLogo.mockImplementation(() => new Promise((resolve) => { done = resolve; }));
    await choose(logoLabel, image('logo.png'));
    await create();
    expect(screen.getByTestId('spinner')).toHaveTextContent('Creating tournament...');
    expect(screen.getByText('Welcome to Bracket Creator')).not.toBeVisible();
    expect(onCreated).not.toHaveBeenCalled();
    await act(async () => { done({}); });
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('leaves out a names choice once Self-run is chosen', async () => {
    await mount();
    await click(/^Competitor names/);
    await click('Numbers only');
    await click('Self-run');
    await create();
    expect(sent()).not.toHaveProperty('defaultPublicNames');
    expect(sent().mode).toBe('self-run');
  });

  it('shows a mistake beside its field, opens its section and focuses it, and sends nothing', async () => {
    await mount();
    await type('Public URL', 'taikai.example');
    await create();
    expect(post).not.toHaveBeenCalled();
    expect(isOpen(/^Public information/)).toBe(true);
    const box = screen.getByLabelText('Public URL');
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByTestId('create-tournament-error')).toBeNull();
    await type('Public URL', 'https://taikai.example');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks for the rest of a half filled in sponsor', async () => {
    await mount();
    await type('Sponsor name', 'Northside');
    await create();
    expect(post).not.toHaveBeenCalled();
    expect(isOpen(/^Sponsors/)).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a logo for Northside');
    expect(screen.getByLabelText(sponsorLogo)).toHaveFocus();
  });

  it('shows a refusal that names a field beside it, keeps what was filled in, and uploads nothing', async () => {
    const { onCreated, onCreating } = await mount();
    await type('Primary accent color', '#445566');
    await choose(logoLabel, image('logo.png'));
    post.mockResolvedValueOnce(answer(400, { error: 'awardsNote must be <= 10 characters', field: 'awardsNote', message: 'must be <= 10 characters' }));
    await create();
    expect(screen.getByRole('alert')).toHaveTextContent('too long: at most 10 characters');
    expect(screen.getByLabelText('Awards')).toHaveFocus();
    expect(isOpen(/^Public information/)).toBe(true);
    expect(onCreated).not.toHaveBeenCalled();
    expect(onCreating.mock.calls).toEqual([[true], [false]]);
    expect(API.uploadBrandingLogo).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Tournament name')).toHaveValue('London Cup');
    expect(screen.getByText('logo.png')).toBeInTheDocument();
    await create();
    expect(sent(1).theme).toMatchObject({ primaryColor: '#445566' });
    expect(order).toEqual(['create', 'logo']);
  });

  it('shows any other refusal once, at the top of the form', async () => {
    await mount();
    post.mockResolvedValueOnce(answer(500, { error: 'internal error' }));
    await create();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByTestId('create-tournament-error')).toHaveTextContent('internal error');
    expect(screen.getByTestId('create-tournament-error')).toHaveFocus();
  });
});

describe('a create that got no answer', () => {
  const NO_ANSWER = 'The server did not answer, so the tournament may not have been created. Check the connection, then press Create tournament again.';

  it('says so, uploads nothing, and a second press is taken by a server where the first one landed', async () => {
    const { onCreated, onCreating } = await mount();
    await choose(logoLabel, image('logo.png'));
    let stored = null;
    // The server of handlers_tournament.go behind AuthMiddleware: open while it
    // holds nothing, the password asked for once it holds a tournament.
    post.mockImplementation(async (_url, init) => {
      if (stored && init.headers['X-Tournament-Password'] !== stored.password) return answer(401, { error: 'invalid admin password' });
      const first = !stored;
      stored = { id: 't1', ...JSON.parse(init.body) };
      if (first) throw new TypeError('Failed to fetch');
      return answer(201, stored);
    });
    await create();
    expect(screen.getByTestId('create-tournament-error')).toHaveTextContent(NO_ANSWER);
    expect(API.uploadBrandingLogo).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    // The page keeps the form up: the first create may have landed.
    expect(onCreating.mock.calls).toEqual([[true]]);

    await type('Tournament name', 'London Cup 2026');
    await create();
    expect(sentPassword(0)).toBeUndefined();
    expect(sentPassword(1)).toBe('chosen-pass');
    expect(stored.name).toBe('London Cup 2026');
    expect(API.uploadBrandingLogo).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', name: 'London Cup 2026' }), 'chosen-pass', []);
  });

  it.each([502, 503, 504])('treats a gateway %i like no answer: the form stays up and a second press sends the password', async (status) => {
    const { onCreated, onCreating } = await mount();
    post.mockResolvedValueOnce(answer(status, { error: 'bad gateway' }));
    await create();
    expect(screen.getByTestId('create-tournament-error')).toHaveTextContent(NO_ANSWER);
    expect(onCreating.mock.calls).toEqual([[true]]);
    expect(onCreated).not.toHaveBeenCalled();
    post.mockResolvedValueOnce(answer(201, { id: 't1', name: 'x' }));
    await create();
    expect(sentPassword(0)).toBeUndefined();
    expect(sentPassword(1)).toBe('chosen-pass');
  });

  it('keeps the form and its message up when a second press is refused, so the page that has learned of the tournament does not swap it for the sign-in', async () => {
    const { onCreated, onCreating } = await mount();
    await choose(logoLabel, image('logo.png'));
    post.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await create();
    post.mockResolvedValueOnce(answer(401, { error: 'invalid admin password' }));
    await create();
    expect(screen.getByTestId('create-tournament-error')).toHaveTextContent('This server already has a tournament. Reload this page and sign in with its admin password.');
    expect(onCreating.mock.calls).toEqual([[true], [true]]);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('says what to do when the server already holds a tournament with another password', async () => {
    await mount();
    post.mockResolvedValueOnce(answer(401, { error: 'invalid admin password' }));
    await create();
    expect(screen.getByTestId('create-tournament-error')).toHaveTextContent('This server already has a tournament. Reload this page and sign in with its admin password.');
  });

  it('forgets the public page the visitor came from, so the reload it asks for reaches the sign-in', async () => {
    window.sessionStorage.setItem('bcSoughtPage', '/competitions/x');
    await mount();
    post.mockResolvedValueOnce(answer(401, { error: 'invalid admin password' }));
    await create();
    expect(window.sessionStorage.getItem('bcSoughtPage')).toBeNull();
  });
});

describe('leaving for the folder page', () => {
  it('forgets the public page this tab sought, so the next tournament opened here asks for its sign-in', async () => {
    window.sessionStorage.setItem('bcSoughtPage', '/competitions/x');
    await mount({ authConfig: { mode: 'file', launch: { canChooseFolder: true } } });
    await click('Open another tournament');
    expect(goToFolderPage).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem('bcSoughtPage')).toBeNull();
  });
});

describe('a locked server', () => {
  it('sends the typed password as the request password, and a wrong one is said beside it', async () => {
    await mount({ authConfig: { mode: 'locked' } });
    post.mockResolvedValueOnce(answer(401, { error: 'invalid admin password' }));
    await create();
    expect(sentPassword()).toBe('chosen-pass');
    expect(screen.getByRole('alert')).toHaveTextContent('This is not the password this server was started with.');
    expect(screen.getByLabelText(/^Admin password/)).toHaveFocus();
  });
});
