// The question before the first knockout match: Don't start is the default, so
// it is the filled button and holds the focus, and Enter keeps the match back.
import React from 'react';
import { render, act, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, afterEach } from 'vitest';
import { noteFirstResultCompetitions, confirmFirstResult, resetFirstResultConfirm } from '../../first_result_confirm.jsx';
import { DialogHost, confirmDialog } from '../../ui.jsx';

afterEach(() => { cleanup(); resetFirstResultConfirm(); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (name) => screen.getByRole('button', { name });

describe('the question before the first knockout match, on screen', () => {
  it('rests on Don\'t start', async () => {
    noteFirstResultCompetitions([{ id: 'c1', name: 'Open', status: 'pools', bracket: null, unseated: { count: 9, winners: true, canRebuild: true } }]);
    render(<DialogHost />);
    let answer;
    act(() => { answer = confirmFirstResult({ confirmDialog, compId: 'c1', matchId: 'm-r1-0' }); });
    await settle();
    expect(screen.getByRole('dialog', { name: '9 pool winners have no place' })).toBeTruthy();
    expect(document.activeElement).toBe(button("Don't start"));
    expect(button("Don't start").className).toContain('btn--primary');
    expect(button('Start anyway').className).not.toContain('btn--primary');
    await act(async () => { document.activeElement.click(); });
    expect(await answer).toBe(false);
  });

  it('every other confirm is as it was', async () => {
    render(<DialogHost />);
    act(() => { confirmDialog({ title: 'T', confirmLabel: 'Go', cancelLabel: 'Stay' }); });
    await settle();
    expect(document.activeElement.getAttribute('aria-label')).toBe('Cancel');
    expect(button('Go').className).toContain('btn--primary');
    expect(button('Stay').className).toContain('btn--ghost');
    await act(async () => { button('Stay').click(); });
  });
});
