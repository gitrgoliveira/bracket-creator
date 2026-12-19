// bc-tfrm: the tournament form's shared sections (tournament_form.jsx), the
// pieces the new tournament form and Edit details are both built from, mounted
// with real React.
import React from 'react';
import { render, fireEvent, act, within } from '@testing-library/react';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  TournamentMainFields, OptionalHeading, FormSection, PublicInfoSection, CompetitorNamesSection,
  useSectionsOpen, useFieldRefs, useFocusField, sectionOfField, SECTION_PUBLIC,
} from '../../tournament_form.jsx';

const noop = () => {};

const mainValues = (over = {}) => ({
  name: 'London Cup 2026', date: '12-07-2026', durationDays: 1, venue: 'Budokan', courts: 2, pass: '', mode: 'officiated', ...over,
});

// The visible labels of a container's fields, in document order.
const labels = (container) => [...container.querySelectorAll('.field__label')].map((l) => l.textContent.trim());

afterEach(() => {
  delete window.isNonPublicOrigin;
});

describe('TournamentMainFields', () => {
  const ORDER = ['Tournament name', 'Start date (Day 1)', 'Duration in days', 'Venue name', 'Number of shiaijo (courts)', 'Tournament type', 'Admin password'];

  it('shows the same fields in the same order on both forms, the admin password last', () => {
    const create = render(<TournamentMainFields values={mainValues()} onChange={noop} form="create" idPrefix="first-run" fieldRefs={{}} />);
    const edit = render(<TournamentMainFields values={mainValues()} onChange={noop} form="edit" idPrefix="edit" fieldRefs={{}} />);
    expect(labels(create.container)).toEqual(ORDER);
    expect(labels(edit.container)).toEqual(ORDER);
  });

  it('says what each venue box is for and where it shows', () => {
    const main = render(<TournamentMainFields values={mainValues()} onChange={noop} form="create" idPrefix="first-run" fieldRefs={{}} />);
    expect(within(main.container).getByLabelText('Venue name')).toHaveAccessibleDescription(/^The name of the hall or building\. Shown with the date under the tournament name.*Venue address, under Public information\.$/);
    const info = render(<PublicInfoSection values={{}} onChange={noop} fieldRefs={{}} idPrefix="first-run" open onToggle={noop} />);
    expect(within(info.container).getByLabelText('Venue address')).toHaveAccessibleDescription(/^The street address.*public home page, beside the map link\.$/);
  });

  it('keeps the ids of today forms', () => {
    const { container } = render(<TournamentMainFields values={mainValues()} onChange={noop} form="create" idPrefix="first-run" fieldRefs={{}} />);
    for (const id of ['first-run-name', 'first-run-date', 'first-run-days', 'first-run-venue', 'first-run-courts', 'first-run-password']) {
      expect(container.querySelector(`#${id}`)).not.toBeNull();
    }
  });

  it('offers the type on a new tournament and states it on Edit details', () => {
    const onChange = vi.fn();
    const create = render(<TournamentMainFields values={mainValues()} onChange={onChange} form="create" idPrefix="first-run" fieldRefs={{}} />);
    fireEvent.click(within(create.container).getByRole('button', { name: 'Self-run' }));
    expect(onChange).toHaveBeenCalledWith('mode', 'self-run');
    const edit = render(<TournamentMainFields values={mainValues({ mode: 'self-run' })} onChange={noop} form="edit" idPrefix="edit" fieldRefs={{}} />);
    expect(within(edit.container).queryByRole('button', { name: 'Self-run' })).toBeNull();
    expect(edit.container.textContent).toContain('This setting was fixed at creation and cannot be changed.');
  });

  it('Edit details leads the password hint with the safe action', () => {
    const { container } = render(<TournamentMainFields values={mainValues()} onChange={noop} form="edit" idPrefix="edit" fieldRefs={{}} />);
    const input = container.querySelector('#edit-password');
    expect(input.getAttribute('placeholder')).toBe('••••••••');
    expect(container.textContent).toContain('Leave blank to keep the current password. Type a new one to change it.');
  });

  it('in locked mode Edit details shows the locked sentence and no box', () => {
    const { container } = render(<TournamentMainFields values={mainValues()} onChange={noop} form="edit" idPrefix="edit" locked fieldRefs={{}} />);
    expect(container.querySelector('#edit-password')).toBeNull();
    expect(container.textContent).toContain('This server is in locked mode.');
    expect(labels(container).at(-1)).toBe('Admin password');
  });

  it('in locked mode a new tournament keeps the locked label, placeholder and hint', () => {
    const { container } = render(<TournamentMainFields values={mainValues()} onChange={noop} form="create" idPrefix="first-run" locked fieldRefs={{}} />);
    expect(labels(container).at(-1)).toBe('Admin password (from TOURNAMENT_PASSWORD_HASH)');
    expect(container.querySelector('#first-run-password').getAttribute('placeholder')).toBe('Enter the env-var password');
    expect(container.textContent).toContain('This server is running in locked mode.');
  });

  it('puts a mistake directly under its box, above the hints, and marks the box', () => {
    const { container } = render(
      <TournamentMainFields values={mainValues({ courts: 20 })} onChange={noop} form="edit" idPrefix="edit" errorField="courts" error="Number of shiaijo must be a whole number between 1 and 16." fieldRefs={{}} />,
    );
    const input = container.querySelector('#edit-courts');
    const line = input.nextElementSibling;
    expect(line.textContent).toBe('Number of shiaijo must be a whole number between 1 and 16.');
    expect(line.getAttribute('role')).toBe('alert');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    // The error comes after the hint the box keeps, and the rejected count's venue hint is gone.
    expect(input.getAttribute('aria-describedby')).toBe(`edit-courts-hint ${line.id}`);
    expect(line.nextElementSibling.className).toContain('field__hint');
    // No other box is marked.
    expect(container.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
  });

  it('draws no venue hint under a shiaijo count the refusal rejects', () => {
    const hint = (courts) => render(<TournamentMainFields values={mainValues({ courts })} onChange={noop} form="edit" idPrefix={`h${courts}`} fieldRefs={{}} />).container.querySelector('[data-testid="venue-shiaijo-hint"]');
    expect(hint(16)).not.toBeNull();
    expect(hint(20)).toBeNull();
    expect(hint(0)).toBeNull();
  });

  it('ties each hint to its box, so a screen reader reads it with the box', () => {
    for (const [form, idPrefix] of [['create', 'first-run'], ['edit', 'edit']]) {
      const { container } = render(<TournamentMainFields values={mainValues()} onChange={noop} form={form} idPrefix={idPrefix} fieldRefs={{}} />);
      const described = (id) => (container.querySelector('#' + id).getAttribute('aria-describedby') || '').split(' ').filter(Boolean);
      for (const name of ['date', 'days', 'password']) {
        const ids = described(idPrefix + '-' + name);
        expect(ids).toEqual([idPrefix + '-' + name + '-hint']);
        expect(container.querySelector('#' + ids[0]).textContent.length).toBeGreaterThan(0);
      }
      expect(described(idPrefix + '-courts')).toEqual([idPrefix + '-courts-hint', idPrefix + '-courts-venue-hint']);
      expect(container.querySelector('#' + idPrefix + '-courts-venue-hint').getAttribute('data-testid')).toBe('venue-shiaijo-hint');
    }
  });

  it('registers each box in fieldRefs and reports a change by field name', () => {
    const refs = {};
    const onChange = vi.fn();
    const { container } = render(<TournamentMainFields values={mainValues()} onChange={onChange} form="create" idPrefix="first-run" fieldRefs={refs} />);
    expect(refs.name).toBe(container.querySelector('#first-run-name'));
    expect(refs.password).toBe(container.querySelector('#first-run-password'));
    fireEvent.change(container.querySelector('#first-run-days'), { target: { value: '3' } });
    expect(onChange).toHaveBeenCalledWith('durationDays', 3);
    fireEvent.change(container.querySelector('#first-run-date'), { target: { value: '2026-08-01' } });
    expect(onChange).toHaveBeenCalledWith('date', '01-08-2026');
  });
});

describe('OptionalHeading', () => {
  it('says what the optional part is on each form', () => {
    const create = render(<OptionalHeading form="create" />);
    expect(create.getByRole('heading', { name: 'Optional' })).toBeTruthy();
    expect(create.container.textContent).toContain('Fill these in now or later in Edit details.');
    const edit = render(<OptionalHeading form="edit" />);
    expect(edit.container.textContent).toContain('What attendees see on the public pages, and how the tournament looks.');
  });
});

// A section with an uncontrolled box in it, the way Branding and Sponsors keep
// their own state.
function SectionHarness({ initialOpen }) {
  const { open, toggle } = useSectionsOpen({ demo: initialOpen });
  return (
    <FormSection id="demo" title="Sponsors" sub="Logos shown on the public viewer page only." open={open.demo} onToggle={toggle} idPrefix="edit">
      <label htmlFor="demo-draft">Sponsor name</label>
      <input id="demo-draft" />
    </FormSection>
  );
}

describe('FormSection', () => {
  it('opens and closes from its header, which names the body it controls', () => {
    const { container, getByRole } = render(<SectionHarness initialOpen={false} />);
    const header = getByRole('button', { name: /Sponsors/ });
    const body = container.querySelector('#edit-section-demo');
    expect(header.getAttribute('aria-controls')).toBe('edit-section-demo');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(body.hidden).toBe(true);
    fireEvent.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(body.hidden).toBe(false);
  });

  it('is a heading, so a screen reader can jump to each optional section', () => {
    const { getByRole } = render(<SectionHarness initialOpen={false} />);
    const heading = getByRole('heading', { level: 3, name: /Sponsors/ });
    expect(heading.querySelector('button.disclosure')).toBe(getByRole('button', { name: /Sponsors/ }));
  });

  it('keeps a closed body mounted, so what was typed is still there when it opens again', () => {
    const { container, getByRole } = render(<SectionHarness initialOpen />);
    const box = container.querySelector('#demo-draft');
    fireEvent.change(box, { target: { value: 'Northside Bogu Repairs' } });
    const header = getByRole('button', { name: /Sponsors/ });
    fireEvent.click(header);
    expect(container.querySelector('#demo-draft')).toBe(box);
    fireEvent.click(header);
    expect(container.querySelector('#demo-draft').value).toBe('Northside Bogu Repairs');
  });
});

const publicValues = (over = {}) => ({
  publicURL: '', venueAddress: '', venueMapURL: '', openingTime: '', closingTime: '',
  websiteURL: '', awardsNote: '', infoNotes: '', contacts: [], ...over,
});

describe('PublicInfoSection', () => {
  it('shows every Public information field in order', () => {
    const { container } = render(<PublicInfoSection values={publicValues()} onChange={noop} form="create" idPrefix="first-run" open onToggle={noop} fieldRefs={{}} />);
    expect(labels(container)).toEqual(['Public URL', 'Venue address', 'Map link', 'Opening time', 'Closing time', 'Website link', 'Awards', 'Notes', 'Contacts']);
  });

  it('keeps the Public URL descriptions it had and adds the mistake to them', () => {
    const props = { values: publicValues({ publicURL: 'cup.example.com' }), onChange: noop, form: 'edit', idPrefix: 'edit', open: true, onToggle: noop, fieldRefs: {} };
    const plain = render(<PublicInfoSection {...props} />);
    expect(plain.container.querySelector('#edit-public-url').getAttribute('aria-describedby')).toBe('edit-public-url-hint');
    expect(plain.container.querySelector('#edit-public-url').hasAttribute('aria-invalid')).toBe(false);
    plain.unmount();
    const warned = render(<PublicInfoSection {...props} publicUrlDescribedBy={['edit-public-url-paper-warning']} errorField="publicURL" error="Public URL must start with http:// or https://." />);
    const input = warned.container.querySelector('#edit-public-url');
    expect(input.getAttribute('aria-describedby')).toBe('edit-public-url-hint edit-public-url-paper-warning edit-public-url-error');
    expect(input.nextElementSibling.textContent).toBe('Public URL must start with http:// or https://.');
  });

  it('caps the boxes at the server lengths', () => {
    const { container } = render(<PublicInfoSection values={publicValues({ contacts: [{ label: 'Desk', value: '1', _key: 0 }] })} onChange={noop} form="edit" idPrefix="edit" open onToggle={noop} fieldRefs={{}} />);
    expect(container.querySelector('#edit-venue-address').maxLength).toBe(300);
    expect(container.querySelector('#edit-notes').maxLength).toBe(2000);
    expect(container.querySelector('#edit-contact-0-label').maxLength).toBe(50);
    expect(container.querySelector('#edit-contact-0-value').maxLength).toBe(200);
  });

  it('puts a contact mistake beside its own row, and the list mistake under Add contact', () => {
    const contacts = [{ label: 'Desk', value: '1', _key: 0 }, { label: 'Email', value: 'x', _key: 1 }];
    const row = render(<PublicInfoSection values={publicValues({ contacts })} onChange={noop} form="edit" idPrefix="edit" open onToggle={noop} errorField="contacts[1].value" error="Contact 2 value is too long: at most 200 characters." fieldRefs={{}} />);
    const value = row.container.querySelector('#edit-contact-1-value');
    expect(value.getAttribute('aria-invalid')).toBe('true');
    expect(row.container.querySelector('#edit-contact-1-value-error').textContent).toBe('Contact 2 value is too long: at most 200 characters.');
    expect(row.container.querySelector('#edit-contact-0-value').hasAttribute('aria-invalid')).toBe(false);
    row.unmount();
    const list = render(<PublicInfoSection values={publicValues({ contacts })} onChange={noop} form="edit" idPrefix="edit" open onToggle={noop} errorField="contacts" error="Contacts must contain <= 10 entries." fieldRefs={{}} />);
    const add = list.getByRole('button', { name: '+ Add contact' });
    expect(add.getAttribute('aria-describedby')).toBe('edit-contacts-error');
    expect(list.container.querySelector('#edit-contacts-error')).not.toBeNull();
  });

  it('adds and removes contacts through onChange', () => {
    const onChange = vi.fn();
    const contacts = [{ label: 'Desk', value: '1', _key: 4 }];
    const { getByRole } = render(<PublicInfoSection values={publicValues({ contacts })} onChange={onChange} form="create" idPrefix="first-run" open onToggle={noop} fieldRefs={{}} />);
    fireEvent.click(getByRole('button', { name: '+ Add contact' }));
    expect(onChange).toHaveBeenLastCalledWith('contacts', [...contacts, { label: '', value: '', _key: 5 }]);
    fireEvent.click(getByRole('button', { name: 'Remove contact 1' }));
    expect(onChange).toHaveBeenLastCalledWith('contacts', []);
  });

  it('sizes a contact row by its stylesheet classes, so a phone keeps the value box and Remove on the card', () => {
    const contacts = [{ label: 'Desk', value: '1', _key: 0 }];
    const { getByLabelText, getByRole } = render(<PublicInfoSection values={publicValues({ contacts })} onChange={noop} form="create" idPrefix="first-run" open onToggle={noop} fieldRefs={{}} />);
    const label = getByLabelText('Contact 1 label');
    const value = getByLabelText('Contact 1 value');
    expect(label.classList.contains('tform-contact__label')).toBe(true);
    expect(value.classList.contains('tform-contact__value')).toBe(true);
    expect(getByRole('button', { name: 'Remove contact 1' }).classList.contains('tform-contact__remove')).toBe(true);
    // No inline size to override the rules: jsdom has no layout, so the rules are read.
    expect(label.getAttribute('style')).toBeNull();
    expect(value.getAttribute('style')).toBeNull();
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'css', 'styles.css'), 'utf8');
    const rule = (sel) => new RegExp(`${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    // An input's automatic minimum width is its own width, which is what ran the row off a phone.
    expect(rule('.tform-contact__label')).toMatch(/min-width:\s*0/);
    expect(rule('.tform-contact__value')).toMatch(/min-width:\s*0/);
    expect(rule('.tform-contact__row')).toMatch(/flex-wrap:\s*wrap/);
    // The value box and Remove are one nowrap group, so when the card is too narrow for the
    // label beside it the group wraps whole and Remove never sits alone on a line.
    expect(value.parentElement).toBe(getByRole('button', { name: 'Remove contact 1' }).parentElement);
    expect(value.parentElement.classList.contains('tform-contact__group')).toBe(true);
    expect(value.parentElement.parentElement.classList.contains('tform-contact__row')).toBe(true);
    expect(rule('.tform-contact__group')).toMatch(/min-width:\s*0/);
    expect(rule('.tform-contact__group')).toMatch(/display:\s*flex/);
    expect(rule('.tform-contact__group')).not.toMatch(/flex-wrap/);
    expect(rule('.tform-contact__value')).toMatch(/flex:\s*1 1 0/);
    expect(rule('.tform-contact__remove')).toMatch(/flex:\s*0 0 auto/);
  });

  it('moves the focus on when a contact is removed, so the keyboard does not start again from the top', () => {
    function Host() {
      const [contacts, setContacts] = React.useState([
        { label: 'A', value: '1', _key: 0 }, { label: 'B', value: '2', _key: 1 }, { label: 'C', value: '3', _key: 2 },
      ]);
      return <PublicInfoSection values={publicValues({ contacts })} onChange={(_f, next) => setContacts(next)} form="create" idPrefix="first-run" open onToggle={noop} fieldRefs={{}} />;
    }
    const { getByRole } = render(<Host />);
    // A middle row: the Remove button that takes its place.
    fireEvent.click(getByRole('button', { name: 'Remove contact 2' }));
    expect(document.activeElement).toBe(getByRole('button', { name: 'Remove contact 2' }));
    // The last row: no next row, so Add contact.
    fireEvent.click(getByRole('button', { name: 'Remove contact 2' }));
    expect(document.activeElement).toBe(getByRole('button', { name: '+ Add contact' }));
  });

  it('groups the contact rows under their heading', () => {
    const { getByRole } = render(<PublicInfoSection values={publicValues({ contacts: [{ label: 'Desk', value: '1', _key: 0 }] })} onChange={noop} form="create" idPrefix="first-run" open onToggle={noop} fieldRefs={{}} />);
    const group = getByRole('group', { name: 'Contacts' });
    expect(within(group).getByLabelText('Contact 1 label')).toBeTruthy();
  });

  it('gives the focus to the new row when a contact is added, also the tenth, which takes Add contact away', () => {
    function Host() {
      const [contacts, setContacts] = React.useState([{ label: 'A', value: '1', _key: 0 }]);
      return <PublicInfoSection values={publicValues({ contacts })} onChange={(_f, next) => setContacts(next)} form="create" idPrefix="first-run" open onToggle={noop} fieldRefs={{}} />;
    }
    const { getByRole, getByLabelText, queryByRole } = render(<Host />);
    fireEvent.click(getByRole('button', { name: '+ Add contact' }));
    expect(document.activeElement).toBe(getByLabelText('Contact 2 label'));
    for (let n = 3; n <= 10; n += 1) fireEvent.click(getByRole('button', { name: '+ Add contact' }));
    expect(queryByRole('button', { name: '+ Add contact' })).toBeNull();
    expect(document.activeElement).toBe(getByLabelText('Contact 10 label'));
  });

  it('says links use this device address on both forms while Public URL is blank', () => {
    window.isNonPublicOrigin = () => true;
    for (const [form, idPrefix] of [['create', 'first-run'], ['edit', 'edit']]) {
      const r = render(<PublicInfoSection values={publicValues()} onChange={noop} form={form} idPrefix={idPrefix} open onToggle={noop} fieldRefs={{}} />);
      expect(r.container.textContent).toContain("Links will use this device's address");
      r.unmount();
    }
    const set = render(<PublicInfoSection values={publicValues({ publicURL: 'https://cup.example.com' })} onChange={noop} form="create" idPrefix="first-run" open onToggle={noop} fieldRefs={{}} />);
    expect(set.container.textContent).not.toContain("Links will use this device's address");
  });

  it('warns about the awards note only when names are hidden', () => {
    const hidden = render(<PublicInfoSection values={publicValues()} onChange={noop} form="edit" idPrefix="edit" open onToggle={noop} namesHidden fieldRefs={{}} />);
    expect(hidden.queryByTestId('awards-free-text-warning')).not.toBeNull();
    hidden.unmount();
    const shown = render(<PublicInfoSection values={publicValues()} onChange={noop} form="edit" idPrefix="edit" open onToggle={noop} fieldRefs={{}} />);
    expect(shown.queryByTestId('awards-free-text-warning')).toBeNull();
  });

  it('ties every Public information hint, and the device address note, to its box', () => {
    window.isNonPublicOrigin = () => true;
    const { container } = render(<PublicInfoSection values={publicValues()} onChange={noop} form="edit" idPrefix="edit" open onToggle={noop} namesHidden fieldRefs={{}} />);
    const note = container.querySelector('#edit-public-url-device-note');
    expect(note.textContent).toContain("Links will use this device's address");
    expect(container.querySelector('#edit-public-url').getAttribute('aria-describedby')).toBe('edit-public-url-hint edit-public-url-device-note');
    for (const [box, hint] of [['map-link', 'Link to venue'], ['opening-time', 'Doors open'], ['closing-time', 'Expected end'], ['website-link', 'Link to the tournament']]) {
      const ids = (container.querySelector('#edit-' + box).getAttribute('aria-describedby') || '').split(' ');
      expect(ids).toHaveLength(1);
      expect(container.querySelector('#' + ids[0]).textContent).toContain(hint);
    }
    expect(container.querySelector('#edit-awards').getAttribute('aria-describedby')).toBe(container.querySelector('[data-testid="awards-free-text-warning"]').id);
  });

  it('clears the sticky top bar when a keyboard moves to a box', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'css', 'styles.css'), 'utf8');
    expect(css).toMatch(/\.tform input, \.tform textarea, \.tform button \{[^}]*scroll-margin-top:\s*calc\(var\(--topbar-stack-h, 0px\) \+ 12px\)/);
  });

  it('shows the address notes Edit details gives it under the Public URL hint', () => {
    const { container } = render(<PublicInfoSection values={publicValues()} onChange={noop} form="edit" idPrefix="edit" open onToggle={noop} addressNotes={<div data-testid="notes">warning</div>} fieldRefs={{}} />);
    expect(container.querySelector('#edit-public-url-hint').nextElementSibling.getAttribute('data-testid')).toBe('notes');
  });
});

describe('CompetitorNamesSection', () => {
  it('is not offered for a self-run tournament', () => {
    const { container } = render(<CompetitorNamesSection mode="self-run" value="" onChange={noop} form="create" idPrefix="first-run" open onToggle={noop} />);
    expect(container.innerHTML).toBe('');
  });

  it('says how the choice applies on each form', () => {
    const create = render(<CompetitorNamesSection mode="officiated" value="" onChange={noop} form="create" idPrefix="first-run" open onToggle={noop} />);
    expect(create.container.textContent).toContain('Each competition you add starts with this choice.');
    const onChange = vi.fn();
    const edit = render(<CompetitorNamesSection tournament={{ mode: 'officiated', competitions: [] }} value="" onChange={onChange} form="edit" idPrefix="edit" open onToggle={noop} />);
    expect(edit.container.textContent).toContain('Saving a change here also sets every competition that is not Swiss to this choice');
    fireEvent.click(within(edit.container).getByRole('button', { name: 'Numbers only' }));
    expect(onChange).toHaveBeenCalledWith('defaultPublicNames', 'hidden');
  });
});

// A form that opens the section of a mistake and focuses its field, the way
// both forms answer a refusal that names a field.
function MistakeHarness() {
  const { open, toggle, openSection } = useSectionsOpen({ [SECTION_PUBLIC]: false });
  const fieldRefs = useFieldRefs();
  const focusField = useFocusField(fieldRefs);
  const [mistake, setMistake] = React.useState(null);
  const show = () => {
    const m = { field: 'websiteURL', message: 'Website link must start with http:// or https://.' };
    setMistake(m);
    openSection(sectionOfField(m.field));
    focusField(m.field);
  };
  return (
    <>
      <button type="button" onClick={show}>Save</button>
      <PublicInfoSection
        values={publicValues({ websiteURL: 'www.example.com' })} onChange={noop} form="edit" idPrefix="edit"
        open={open[SECTION_PUBLIC]} onToggle={toggle} fieldRefs={fieldRefs}
        errorField={mistake && mistake.field} error={mistake && mistake.message}
      />
    </>
  );
}

describe('a mistake in a closed section', () => {
  it('opens the section and focuses the field', async () => {
    const { container, getByRole } = render(<MistakeHarness />);
    expect(container.querySelector('#edit-section-public').hidden).toBe(true);
    await act(async () => { fireEvent.click(getByRole('button', { name: 'Save' })); });
    expect(container.querySelector('#edit-section-public').hidden).toBe(false);
    expect(document.activeElement).toBe(container.querySelector('#edit-website-link'));
    expect(container.querySelector('#edit-website-link-error').textContent).toBe('Website link must start with http:// or https://.');
  });
});
