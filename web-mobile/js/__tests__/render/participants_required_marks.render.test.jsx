// The Participants page: the add and edit forms mark the name and the dojo,
// the two a save refuses blank, and nothing says "optional" in words.
import { screen, act, fireEvent } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { installParticipantsHarness, makeParticipantsCompetition, mountParticipants } from './admin_participants_mount_harness.jsx';
import { marked, required, saysOptional } from '../helpers/required_marks.js';

installParticipantsHarness();
const click = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

describe('the required marks on the Participants page', () => {
  it('marks the name and the dojo on the add form, then on the edit form', async () => {
    const { container } = await mountParticipants(makeParticipantsCompetition({ withZekkenName: true }));
    expect(marked(container)).toEqual([]);
    await click('+ Add participant');
    expect(marked(container)).toEqual(['Name', 'Dojo']);
    expect(required(container)).toEqual(['Name', 'Dojo']);
    await click('Cancel');
    await click('Edit Alice');
    const dialog = screen.getByRole('dialog');
    expect(marked(dialog)).toEqual(['Name', 'Dojo']);
    expect(required(dialog)).toEqual(['Name', 'Dojo']);
    expect(saysOptional(container)).toEqual([]);
  });
});
