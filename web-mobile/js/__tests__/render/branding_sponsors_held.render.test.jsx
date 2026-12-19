// bc-tfrm: Branding and Sponsors on the new tournament form, where a chosen
// file is HELD until Create Tournament. There is no tournament and no password
// yet, so held mode calls no API and shows no toast; a mistake shows beside the
// field it is about. Also: both draw no card of their own, and Edit details
// wraps them in the shared open/close section.
import React from 'react';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { stubPictures } from '../helpers/stub_pictures.js';

const noop = () => {};
const API = {
  uploadBrandingLogo: vi.fn(),
  uploadSponsor: vi.fn(),
  subscribeToEvents: vi.fn(() => () => {}),
};

let restoreGlobals;
let BrandingManager;
let formatFileSize;
let sponsors;
let AdminEditTournament;

beforeAll(async () => {
  restoreGlobals = installWindowStubs({
    API,
    applyTheme: vi.fn(),
    AdminTopbar: () => <div />,
    Breadcrumbs: () => <div />,
    isNonPublicOrigin: () => false,
  });
  ({ BrandingManager, formatFileSize } = await import('../../admin_branding.jsx'));
  sponsors = await import('../../admin_sponsors.jsx');
  await import('../../admin_setup.jsx');
  AdminEditTournament = window.AdminEditTournament;
  window.API = API;
});
afterAll(() => restoreGlobals());

let pictures;
beforeEach(() => {
  pictures = stubPictures();
  vi.stubGlobal('fetch', vi.fn());
  API.uploadBrandingLogo.mockClear();
  API.uploadSponsor.mockClear();
});
afterEach(() => {
  pictures.restore();
  vi.unstubAllGlobals();
});

const image = (name, { type = 'image/png', size = 2048 } = {}) => new File([new Uint8Array(size)], name, { type });
const choose = async (input, files) => { await act(async () => { fireEvent.change(input, { target: { files } }); }); };
const click = async (el) => { await act(async () => { fireEvent.click(el); }); };
const type = async (label, value) => { await act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); }); };

// The new tournament form's part: it owns what is held.
function HeldBranding({ onHeld = noop, onThemeChange = noop, onLobby = noop, showToast, ...rest }) {
  const [logo, setLogo] = React.useState(null);
  const [lobby, setLobby] = React.useState(false);
  return (
    <BrandingManager
      held heldLogo={logo} onHeldLogoChange={(f) => { setLogo(f); onHeld(f); }}
      onThemeChange={onThemeChange} showToast={showToast}
      logoOnLobby={lobby} onLogoOnLobbyChange={(v) => { setLobby(v); onLobby(v); }}
      {...rest}
    />
  );
}

function HeldSponsorsHost({ start, onList = noop, onDraft = noop, showToast, ...rest }) {
  const { SponsorsManager, EMPTY_SPONSOR_DRAFT } = sponsors;
  const [list, setList] = React.useState(start || []);
  const [draft, setDraft] = React.useState(EMPTY_SPONSOR_DRAFT);
  return (
    <SponsorsManager
      held heldSponsors={list} onHeldSponsorsChange={(l) => { setList(l); onList(l); }}
      sponsorDraft={draft} onSponsorDraftChange={(d) => { setDraft(d); onDraft(d); }}
      showToast={showToast}
      {...rest}
    />
  );
}

describe('Branding, held', () => {
  it('holds the chosen logo with its picture, name and size, and uploads nothing', async () => {
    const onHeld = vi.fn();
    const showToast = vi.fn();
    const { container } = render(<HeldBranding onHeld={onHeld} showToast={showToast} />);
    expect(screen.queryByRole('button', { name: /Upload logo/ })).toBeNull();
    expect(container.textContent).toContain('It is uploaded when you create the tournament.');
    const file = image('london-cup-logo.png', { size: 186 * 1024 });
    await choose(screen.getByLabelText(/^Choose a logo/), [file]);

    expect(onHeld).toHaveBeenCalledWith(file);
    expect(screen.getByText('london-cup-logo.png')).toBeTruthy();
    expect(screen.getByText('186 KB, uploaded when you create the tournament')).toBeTruthy();
    // Drawn at its own shape, no larger than the sharpest screen shows.
    expect(pictures.drawn).toEqual([{ file: 'london-cup-logo.png', canvas: screen.getByRole('img', { name: 'Chosen logo' }), w: 216, h: 108 }]);
    expect(screen.getByLabelText(/^Choose another logo/)).toBeTruthy();
    expect(API.uploadBrandingLogo).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('draws the logo that replaces another, frees each decoded picture, and removes the preview', async () => {
    render(<HeldBranding />);
    await choose(screen.getByLabelText(/^Choose a logo/), [image('one.png')]);
    await choose(screen.getByLabelText(/^Choose another logo/), [image('two.png')]);
    expect(pictures.drawn.map((d) => d.file)).toEqual(['one.png', 'two.png']);
    expect(pictures.closed).toEqual(['one.png', 'two.png']);
    await click(screen.getByRole('button', { name: 'Remove the chosen logo' }));
    expect(screen.queryByRole('img', { name: 'Chosen logo' })).toBeNull();
    expect(screen.getByLabelText(/^Choose a logo/)).toBeTruthy();
  });

  it('does not draw a logo that was removed before it was read', async () => {
    let finish;
    const close = vi.fn();
    globalThis.createImageBitmap = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    render(<HeldBranding />);
    await choose(screen.getByLabelText(/^Choose a logo/), [image('slow.png')]);
    await click(screen.getByRole('button', { name: 'Remove the chosen logo' }));
    await act(async () => { finish({ width: 10, height: 10, close }); });
    expect(pictures.drawn).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('leaves the preview empty for a file that is not a readable picture', async () => {
    render(<HeldBranding />);
    await choose(screen.getByLabelText(/^Choose a logo/), [image('one.png')]);
    await choose(screen.getByLabelText(/^Choose another logo/), [image('broken.png')]);
    expect(pictures.drawn.map((d) => d.file)).toEqual(['one.png']);
    const preview = screen.getByRole('img', { name: 'Chosen logo' });
    expect([preview.width, preview.height]).toEqual([1, 1]);
    expect(screen.getByText('broken.png')).toBeTruthy();
  });

  it('puts the focus on the picker when the held logo is removed', async () => {
    render(<HeldBranding />);
    await choose(screen.getByLabelText(/^Choose a logo/), [image('one.png')]);
    await click(screen.getByRole('button', { name: 'Remove the chosen logo' }));
    expect(document.activeElement).toBe(screen.getByLabelText(/^Choose a logo/));
  });

  it('refuses a wrong type or an over-size file beside the picker and keeps the earlier logo', async () => {
    const onHeld = vi.fn();
    const showToast = vi.fn();
    render(<HeldBranding onHeld={onHeld} showToast={showToast} />);
    await choose(screen.getByLabelText(/^Choose a logo/), [image('good.png')]);
    const picker = screen.getByLabelText(/^Choose another logo/);

    await choose(picker, [image('poster.pdf', { type: 'application/pdf' })]);
    expect(screen.getByRole('alert').textContent).toBe('poster.pdf is not a PNG or JPEG picture. Choose a PNG or JPEG file.');
    await choose(picker, [image('huge.png', { size: (1 << 20) + 1 })]);
    const line = screen.getByRole('alert');
    expect(line.textContent).toBe('huge.png is 1.1 MB: a picture can be at most 1 MB. Choose a smaller file.');
    expect(picker.nextElementSibling).toBe(line);
    expect(picker.getAttribute('aria-invalid')).toBe('true');
    expect(picker.getAttribute('aria-describedby')).toBe(`branding-logo-note branding-logo-hint ${line.id}`);
    expect(screen.getByText('good.png')).toBeTruthy();
    expect(onHeld).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();

    // A file of exactly the cap is fine, and clears the mistake.
    await choose(picker, [image('cap.png', { size: 1 << 20 })]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('cap.png')).toBeTruthy();
  });

  it("shows the form's own logo mistake beside the picker", () => {
    render(<HeldBranding errorField="logo" error="The logo was refused." />);
    expect(screen.getByRole('alert').textContent).toBe('The logo was refused.');
  });

  it('starts from the defaults whatever else it is given, and sends colours, title and lobby choice up', async () => {
    const onThemeChange = vi.fn();
    const onLobby = vi.fn();
    const tournament = { theme: { primaryColor: '#112233', hasLogo: true } };
    const { container } = render(<HeldBranding tournament={tournament} onThemeChange={onThemeChange} onLobby={onLobby} />);
    expect(container.querySelector('#branding-primary-color').value).toBe('#1d3557');
    expect(screen.queryByText('Current logo')).toBeNull();
    await type('Primary accent color', '#445566');
    expect(onThemeChange).toHaveBeenLastCalledWith({ primaryColor: '#445566', accentSoftColor: '#e7eaf3', windowTitle: '' });
    await type('Browser tab / window title', 'London Cup');
    expect(onThemeChange).toHaveBeenLastCalledWith({ primaryColor: '#445566', accentSoftColor: '#e7eaf3', windowTitle: 'London Cup' });
    expect(container.textContent).toContain('Add a logo above for this to show.');
    await click(screen.getByLabelText('Show the logo on the lobby display'));
    expect(onLobby).toHaveBeenCalledWith(true);
  });

  it('never words a file over the cap as the cap', () => {
    expect(formatFileSize(500)).toBe('500 bytes');
    expect(formatFileSize(186 * 1024)).toBe('186 KB');
    expect(formatFileSize((1 << 20) + 1)).toBe('1.1 MB');
  });
});

describe('Sponsors, held', () => {
  const addButton = () => screen.getByRole('button', { name: 'Add sponsor' });
  const logoInput = () => screen.getByLabelText(/^Logo/);

  it('adds a sponsor to the held list, clears the boxes, and uploads nothing', async () => {
    const onList = vi.fn();
    const onDraft = vi.fn();
    const showToast = vi.fn();
    const { container } = render(<HeldSponsorsHost onList={onList} onDraft={onDraft} showToast={showToast} />);
    expect(addButton().className).toBe('btn');
    expect(addButton().getAttribute('type')).toBe('button');
    expect(container.querySelector('form')).toBeNull();
    expect(container.textContent).toContain('A sponsor filled in here and not added yet is added when you create the tournament.');

    const file = image('crest.png');
    await type('Sponsor name', ' Northside Bogu Repairs ');
    await type('Link (optional)', 'https://northside.example');
    await choose(logoInput(), [file]);
    await click(addButton());

    expect(onList).toHaveBeenCalledWith([{ key: 1, name: 'Northside Bogu Repairs', link: 'https://northside.example', file }]);
    expect(onDraft).toHaveBeenLastCalledWith(sponsors.EMPTY_SPONSOR_DRAFT);
    expect(screen.getByLabelText('Sponsor name').value).toBe('');
    expect(screen.getByText('Northside Bogu Repairs')).toBeTruthy();
    expect(screen.getByText('Uploaded when you create the tournament')).toBeTruthy();
    expect(pictures.drawn.map((d) => d.canvas)).toEqual([screen.getByRole('img', { name: 'Northside Bogu Repairs logo' })]);
    expect(API.uploadSponsor).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();

    await click(screen.getByRole('button', { name: 'Remove Northside Bogu Repairs' }));
    expect(onList).toHaveBeenLastCalledWith([]);
    expect(screen.getByText('No sponsors yet.')).toBeTruthy();
  });

  it('keeps the sponsors not removed, each with its own picture file', async () => {
    const start = ['A', 'B', 'C'].map((name, i) => ({ key: i + 1, name, link: '', file: image(`${name}.png`) }));
    const onList = vi.fn();
    render(<HeldSponsorsHost start={start} onList={onList} />);
    await click(screen.getByRole('button', { name: 'Remove B' }));
    expect(onList).toHaveBeenLastCalledWith([start[0], start[2]]);
  });

  it('moves the focus on when a held sponsor is removed', async () => {
    const start = ['A', 'B', 'C'].map((name, i) => ({ key: i + 1, name, link: '', file: image(`${name}.png`) }));
    render(<HeldSponsorsHost start={start} />);
    // A middle row: the Remove button that takes its place.
    await click(screen.getByRole('button', { name: 'Remove B' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove C' }));
    // The last row: no next row, so the Sponsor name box.
    await click(screen.getByRole('button', { name: 'Remove C' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Sponsor name'));
  });

  it('lets a narrow row wrap so Remove goes under the text, which breaks words only when it must', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'css', 'styles.css'), 'utf8');
    const rule = (sel) => new RegExp(`${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    expect(rule('.held-file')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.held-file__text')).toMatch(/flex:\s*1 1 140px/);
    expect(rule('.held-file__name')).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule('.held-file__meta')).toMatch(/overflow-wrap:\s*break-word/);
  });

  it('keeps the focus in the form after an add and after Clear', async () => {
    render(<HeldSponsorsHost />);
    await type('Sponsor name', 'Northside');
    await choose(logoInput(), [image('crest.png')]);
    await click(addButton());
    expect(document.activeElement).toBe(screen.getByLabelText('Sponsor name'));
    await type('Sponsor name', 'Acme');
    await click(screen.getByRole('button', { name: 'Clear this sponsor' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Sponsor name'));
  });

  it("puts the focus on the last row's Remove when the add reaches the cap and the form goes", async () => {
    const start = Array.from({ length: sponsors.MAX_SPONSORS - 1 }, (_, i) => ({ key: i + 1, name: `S${i}`, link: '', file: image(`${i}.png`) }));
    render(<HeldSponsorsHost start={start} />);
    await type('Sponsor name', 'Last');
    await choose(logoInput(), [image('last.png')]);
    await click(addButton());
    expect(screen.queryByRole('button', { name: 'Add sponsor' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Last' }));
  });

  it('keeps the no-sponsors line at full strength so it can be read', () => {
    render(<HeldSponsorsHost />);
    expect(screen.getByText('No sponsors yet.').style.opacity).toBe('');
  });

  it('says beside the logo field that a sponsor needs both, with a way out', async () => {
    const showToast = vi.fn();
    render(<HeldSponsorsHost showToast={showToast} />);
    await type('Sponsor name', 'Northside Bogu Repairs');
    await click(addButton());
    const line = screen.getByRole('alert');
    expect(line.textContent).toBe('Choose a logo for Northside Bogu Repairs, or clear its name. A sponsor needs both.');
    expect(logoInput().nextElementSibling).toBe(line);
    expect(logoInput().getAttribute('aria-describedby')).toBe(`sponsor-logo-hint ${line.id}`);

    // Typing takes the mistake away; a logo with no name is the same mistake.
    await type('Sponsor name', '');
    expect(screen.queryByRole('alert')).toBeNull();
    await choose(logoInput(), [image('crest.png')]);
    await click(addButton());
    expect(screen.getByRole('alert').textContent).toBe('Type a sponsor name for crest.png, or press Clear. A sponsor needs both.');
    await click(screen.getByRole('button', { name: 'Clear this sponsor' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear this sponsor' })).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('refuses a wrong or over-size logo as it is chosen, and holds no file for it', async () => {
    const onDraft = vi.fn();
    render(<HeldSponsorsHost onDraft={onDraft} />);
    await choose(logoInput(), [image('crest.png')]);
    await choose(logoInput(), [image('huge.jpg', { type: 'image/jpeg', size: 3 << 20 })]);
    expect(screen.getByRole('alert').textContent).toBe('huge.jpg is 3.0 MB: a picture can be at most 1 MB. Choose a smaller file.');
    expect(onDraft.mock.calls.at(-1)[0].file).toBeNull();
    await choose(logoInput(), [image('notes.txt', { type: 'text/plain' })]);
    expect(screen.getByRole('alert').textContent).toContain('notes.txt is not a PNG or JPEG picture.');
  });

  it('refuses a link the server would refuse, beside the link', async () => {
    const onList = vi.fn();
    render(<HeldSponsorsHost onList={onList} />);
    await type('Sponsor name', 'Northside');
    await choose(logoInput(), [image('crest.png')]);
    for (const bad of ['northside.example', 'https://', 'https://me@northside.example']) {
      await type('Link (optional)', bad);
      await click(addButton());
      expect(screen.getByLabelText('Link (optional)').nextElementSibling.textContent).toContain('The link must be a full web address');
    }
    expect(onList).not.toHaveBeenCalled();
  });

  it('adds on Enter, never submitting the form around it', async () => {
    const onList = vi.fn();
    render(<HeldSponsorsHost onList={onList} />);
    await type('Sponsor name', 'Northside');
    await choose(logoInput(), [image('crest.png')]);
    let passedOn;
    await act(async () => { passedOn = fireEvent.keyDown(screen.getByLabelText('Sponsor name'), { key: 'Enter' }); });
    expect(passedOn).toBe(false);
    expect(onList).toHaveBeenCalledTimes(1);
  });

  // The keyCode 229 an IME's Enter carries (the test's React wrapper has no
  // isComposing, which the page's native event has).
  it('does not add on the Enter that confirms an IME conversion', async () => {
    const onList = vi.fn();
    render(<HeldSponsorsHost onList={onList} />);
    await type('Sponsor name', 'Northside');
    await choose(logoInput(), [image('crest.png')]);
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Sponsor name'), { key: 'Enter', keyCode: 229 }); });
    expect(onList).not.toHaveBeenCalled();
  });

  it("stops at the server's cap and opens again after a Remove", async () => {
    const start = Array.from({ length: sponsors.MAX_SPONSORS }, (_, i) => ({ key: i + 1, name: `S${i}`, link: '', file: image(`${i}.png`) }));
    render(<HeldSponsorsHost start={start} />);
    expect(screen.queryByRole('button', { name: 'Add sponsor' })).toBeNull();
    expect(screen.getByText('Sponsor cap reached. Remove one to add another.')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Remove S0' }));
    expect(addButton()).toBeTruthy();
  });

  it("shows the form's own mistake beside the logo, and registers the field for focus", () => {
    const refs = {};
    render(<HeldSponsorsHost errorField="sponsorLogo" error="Choose a logo for X, or clear its name. A sponsor needs both." fieldRefs={refs} />);
    expect(logoInput().nextElementSibling.textContent).toContain('A sponsor needs both.');
    expect(refs.sponsorLogo).toBe(logoInput());
    expect(refs.sponsorLink).toBe(screen.getByLabelText('Link (optional)'));
  });

  it('judges a draft the way Create Tournament does', () => {
    const { sponsorDraftProblem, sponsorDraftIsEmpty, EMPTY_SPONSOR_DRAFT } = sponsors;
    expect(sponsorDraftIsEmpty(EMPTY_SPONSOR_DRAFT)).toBe(true);
    expect(sponsorDraftIsEmpty({ name: '  ', link: '', file: null })).toBe(true);
    expect(sponsorDraftIsEmpty({ name: '', link: 'https://a.example', file: null })).toBe(false);
    expect(sponsorDraftProblem({ name: '', link: 'https://a.example', file: null }).field).toBe('sponsorLogo');
    expect(sponsorDraftProblem({ name: 'A', link: '', file: image('a.png') })).toBeNull();
    expect(sponsorDraftProblem({ name: 'A', link: 'HTTPS://a.example/x', file: image('a.png') })).toBeNull();
  });
});

describe('Edit details wraps both in the shared section', () => {
  const tournament = {
    name: 'Spring Taikai', date: '10-08-2026', durationDays: 2, venue: 'Kendo Hall',
    courts: ['A', 'B'], competitions: [], mode: 'officiated', contacts: [],
    sponsors: [{ name: 'Old Friend', file: 'aa.png' }],
  };
  const mount = async () => {
    let view;
    await act(async () => {
      view = render(
        <AdminEditTournament tournament={tournament} onCancel={noop} onSave={noop} onLogout={noop}
          onViewerMode={noop} authConfig={{ mode: 'file' }} password="pw" showToast={noop} />,
      );
    });
    return view.container;
  };

  it('each has one title, one card, and is open', async () => {
    const container = await mount();
    for (const [id, title, sub] of [
      ['branding', 'Branding', 'The browser tab title, accent colors and the tournament logo shown on the viewer, lobby and admin screens.'],
      ['sponsors', 'Sponsors', 'Logos shown on the public viewer page and printed on the posters. Up to 6 sponsors, PNG or JPEG up to 1 MB each.'],
    ]) {
      const card = container.querySelector(`[data-section="${id}"]`);
      expect([...card.querySelectorAll('.card__title')].map((t) => t.textContent)).toEqual([title]);
      expect(card.querySelector('.card__sub').textContent).toBe(sub);
      expect(card.querySelector('.card')).toBeNull();
      expect(card.querySelector('.disclosure').getAttribute('aria-expanded')).toBe('true');
    }
    // Uploads keep their own buttons here.
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add sponsor' }).className).toContain('btn--primary');
    expect(screen.getAllByLabelText('Show the logo on the lobby display')).toHaveLength(1);
  });

  it('keeps what was typed when a section is closed and opened again', async () => {
    const container = await mount();
    await type('Sponsor name', 'Half typed');
    await type('Browser tab / window title', 'My Cup');
    for (const id of ['branding', 'sponsors']) {
      const header = container.querySelector(`[data-section="${id}"] .disclosure`);
      await click(header);
      expect(header.getAttribute('aria-expanded')).toBe('false');
      await click(header);
    }
    expect(screen.getByLabelText('Sponsor name').value).toBe('Half typed');
    expect(screen.getByLabelText('Browser tab / window title').value).toBe('My Cup');
    expect(within(container.querySelector('[data-section="sponsors"]')).getByText('Old Friend')).toBeTruthy();
  });
});
