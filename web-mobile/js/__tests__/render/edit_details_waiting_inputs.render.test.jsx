// Edit details: a sponsor filled in and not added, or a logo chosen and not
// uploaded, is on its own button, so Save changes does not take it. The first
// Save stops beside it with a sentence, it counts as an unsaved change (the cue
// and the Cancel question), and a second Save leaves it out. The branding and
// sponsor hints are also tied to their boxes (aria-describedby).
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const noop = () => {};
const Stub = (name) => { const C = () => <div data-stub={name} />; C.displayName = `Stub(${name})`; return C; };

const STUBBED_GLOBALS = {
  AdminTopbar: Stub('AdminTopbar'),
  Breadcrumbs: Stub('Breadcrumbs'),
  isNonPublicOrigin: () => false,
  confirmDialog: vi.fn(),
  applyTheme: vi.fn(),
  API: {
    fetchCalendar: vi.fn().mockResolvedValue({ days: [], courts: [], competitions: [] }),
    subscribeToEvents: vi.fn(() => () => {}),
  },
};

let restoreGlobals;
let AdminEditTournament;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_setup.jsx');
  AdminEditTournament = window.AdminEditTournament;
});
afterAll(() => restoreGlobals());

const tournament = {
  name: 'Spring Taikai', venue: 'Kendo Hall', date: '10-08-2026', durationDays: 1,
  courts: ['A', 'B'], mode: 'officiated', competitions: [], sponsors: [], theme: {},
};

let onSave;
let onCancel;
const mount = async () => {
  onSave = vi.fn().mockResolvedValue(undefined);
  onCancel = vi.fn();
  await act(async () => {
    render(
      <AdminEditTournament tournament={tournament} onCancel={onCancel} onSave={onSave} onLogout={noop}
        onViewerMode={noop} authConfig={{ mode: 'file' }} password="pw" showToast={noop} />,
    );
  });
};
const type = async (id, value) => { await act(async () => { fireEvent.change(document.getElementById(id), { target: { value } }); }); };
const choose = async (id, name) => {
  const file = new File(['x'], name, { type: 'image/png' });
  await act(async () => { fireEvent.change(document.getElementById(id), { target: { files: [file] } }); });
};
const save = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); }); };

beforeEach(() => { window.confirm = vi.fn(() => false); });

describe('a sponsor filled in and not added', () => {
  it('stops the first Save beside Add sponsor and lets the second through', async () => {
    await mount();
    await type('sponsor-name', 'Second Sponsor');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    await save();
    const note = document.getElementById('sponsor-waiting-note');
    expect(note.textContent).toBe('Press Add sponsor to save Second Sponsor, or press Save changes again to leave it out.');
    expect(onSave).not.toHaveBeenCalled();
    const add = screen.getByRole('button', { name: 'Add sponsor' });
    expect(document.activeElement).toBe(add);
    expect(add.getAttribute('aria-describedby')).toBe('sponsor-waiting-note');
    await save();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('asks before Cancel throws it away, and a cleared box is no longer waiting', async () => {
    await mount();
    await type('sponsor-name', 'Second Sponsor');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(window.confirm).toHaveBeenCalledWith('Discard unsaved changes?');
    expect(onCancel).not.toHaveBeenCalled();
    await type('sponsor-name', '');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    await save();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('stops again for a later item with the same sentence, and shows nothing before that Save', async () => {
    await mount();
    await type('sponsor-name', 'Second Sponsor');
    await save();
    expect(document.getElementById('sponsor-waiting-note')).toBeTruthy();
    await type('sponsor-name', '');
    await type('sponsor-name', 'Second Sponsor');
    expect(document.getElementById('sponsor-waiting-note')).toBeNull();
    await save();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.getElementById('sponsor-waiting-note')).toBeTruthy();
    await save();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('names a chosen logo when no name is typed yet', async () => {
    await mount();
    await choose('sponsor-logo', 'acme.png');
    await save();
    expect(document.getElementById('sponsor-waiting-note').textContent).toContain('save acme.png,');
  });
});

describe('a logo chosen and not uploaded', () => {
  it('stops the first Save beside Upload logo and counts as unsaved', async () => {
    await mount();
    await choose('branding-logo-file', 'crest.png');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    await save();
    expect(document.getElementById('branding-logo-waiting').textContent)
      .toBe('Press Upload logo to save crest.png, or press Save changes again to leave it out.');
    expect(onSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Upload logo' }));
    await save();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

describe('the branding and sponsor hints belong to their boxes', () => {
  const describedBy = (id) => (document.getElementById(id).getAttribute('aria-describedby') || '').split(' ');
  it('names each hint on its input', async () => {
    await mount();
    expect(describedBy('branding-window-title')).toContain('branding-window-title-hint');
    expect(describedBy('branding-primary-color')).toContain('branding-primary-color-hint');
    expect(describedBy('branding-accent-soft-color')).toContain('branding-accent-soft-color-hint');
    expect(describedBy('branding-logo-file')).toEqual(['branding-logo-note', 'branding-logo-hint']);
    expect(describedBy('sponsor-link')).toEqual(['sponsor-link-hint']);
    expect(describedBy('sponsor-logo')).toEqual(['sponsor-logo-hint']);
    for (const id of ['branding-window-title-hint', 'branding-primary-color-hint', 'branding-accent-soft-color-hint',
      'branding-logo-note', 'branding-logo-hint', 'sponsor-link-hint', 'sponsor-logo-hint']) {
      expect(document.getElementById(id)).toBeTruthy();
    }
  });
});
