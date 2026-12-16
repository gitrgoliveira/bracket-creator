// bc-pcal: every competition has a start time. Edit details does not save an
// empty start time over a saved one, and says one is needed; a competition
// saved with none before the default existed still saves its other settings.
import React from 'react';
import { act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { installSettingsHarness, mountSettings, makeSettingsCompetition } from './settings_mount_harness.jsx';

installSettingsHarness();

const startInput = (container) => container.querySelector('#settings-start-time');
const startError = (container) => container.querySelector('[data-testid="settings-start-time-error"]');
const saveButtons = (container) => Array.from(container.querySelectorAll('button')).filter(
  (b) => b.textContent.trim() === 'Save changes');
const expectedInput = (container) => {
  const label = Array.from(container.querySelectorAll('label')).find((l) => l.textContent.trim() === 'Expected participants');
  return container.ownerDocument.getElementById(label.getAttribute('for'));
};

describe('Edit details start time', () => {
  it('emptying a saved start time says one is needed and keeps Save from sending', async () => {
    const onUpdate = vi.fn().mockResolvedValue({ configVersion: 'v-next' });
    const { container } = await mountSettings(makeSettingsCompetition({ startTime: '09:00' }), onUpdate);
    expect(startError(container)).toBeNull();

    await act(async () => { fireEvent.change(startInput(container), { target: { value: '' } }); });

    expect(startError(container).textContent).toBe('A start time is needed.');
    expect(startInput(container).getAttribute('aria-invalid')).toBe('true');
    const buttons = saveButtons(container);
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) {
      expect(b.disabled).toBe(true);
      await act(async () => { fireEvent.click(b); });
    }
    expect(onUpdate).not.toHaveBeenCalled();

    await act(async () => { fireEvent.change(startInput(container), { target: { value: '10:30' } }); });
    expect(startError(container)).toBeNull();
    await act(async () => { fireEvent.click(saveButtons(container)[0]); });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][0].startTime).toBe('10:30');
  });

  it('a competition saved with no start time still saves its other settings', async () => {
    const onUpdate = vi.fn().mockResolvedValue({ configVersion: 'v-next' });
    const { container } = await mountSettings(makeSettingsCompetition({ startTime: '' }), onUpdate);
    expect(startError(container)).toBeNull();

    await act(async () => { fireEvent.change(expectedInput(container), { target: { value: '40' } }); });
    expect(startError(container)).toBeNull();
    await act(async () => { fireEvent.click(saveButtons(container)[0]); });
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][0].expectedParticipants).toBe(40);
    expect(onUpdate.mock.calls[0][0].startTime).toBe('');
  });
});
