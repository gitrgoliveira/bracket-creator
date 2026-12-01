// bc-dfol (decision ship-disp-1 D2 (c)): the court console keeps a board with
// unsent taps for the court display while it still holds them, whether or not
// the scoring screen is open. This mounts the REAL individual score editor, so
// the effect that publishes its board and hands it to the bridge (keepBoardOverlay)
// is the one that runs: the editor is then closed, and the bridge alone keeps
// the board alive, sending it again on a beat inside the display's freshness
// window, until the server has answered every tap.
import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installIndividualEditor, resetOutbox, bout, letterBtn, shiroSide } from '../helpers/individual_editor.js';
import { bridge, keptBoardBeatMs, freshnessMs, _keptBoardCountForTests, _resetModuleStateForTests } from '../../court_bridge.jsx';

let ScoreEditorModal;
let restore;
let outbox;
let publish;

beforeAll(async () => {
  ({ ScoreEditorModal, restore } = await installIndividualEditor());
});
afterAll(() => restore());

beforeEach(() => {
  outbox = resetOutbox();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  publish = vi.spyOn(bridge, 'publish').mockImplementation(() => {});
});
afterEach(() => {
  _resetModuleStateForTests();
  publish.mockRestore();
  vi.useRealTimers();
});

const boards = () => publish.mock.calls.filter((c) => c[0] === 'patch').map((c) => c[3].result);
const points = (b) => b.ipponsA.length + b.ipponsB.length;

describe('a board with unsent taps outlives the score editor', () => {
  it('is kept after the editor closes, sent again on a beat, and let go once the server answers the tap', async () => {
    const running = bout();
    let r;
    await act(async () => {
      r = render(<ScoreEditorModal match={running} onClose={vi.fn()} onSubmit={vi.fn()} password="pw" variant="inline" />);
    });
    await act(async () => { fireEvent.click(letterBtn(shiroSide(r.container), 'M')); });
    const first = boards().at(-1);
    expect(first, 'the editor published its board at the tap').toMatchObject({ id: 'm1', unsent: true });
    expect(points(first)).toBe(1);
    expect(_keptBoardCountForTests(), 'the bridge was handed the board').toBe(1);

    // The scoring screen closes: nothing of the editor is left to publish.
    r.unmount();
    expect(_keptBoardCountForTests(), 'the unmount does not drop the kept board').toBe(1);
    publish.mockClear();

    // The operator taps nothing for longer than the display's freshness
    // window: the console still holds the tap, so the board keeps coming, and
    // no gap between two boards is as long as the window.
    expect(keptBoardBeatMs).toBeLessThan(freshnessMs);
    for (let elapsed = 0; elapsed < freshnessMs * 2; elapsed += keptBoardBeatMs) {
      const before = boards().length;
      act(() => { vi.advanceTimersByTime(keptBoardBeatMs); });
      expect(boards().length, `a board in the ${keptBoardBeatMs} ms ending at ${elapsed + keptBoardBeatMs}`).toBe(before + 1);
    }
    for (const b of boards()) expect(b).toMatchObject({ id: 'm1', unsent: true });
    expect(points(boards().at(-1))).toBe(1);

    // The server answers the tap: one last board, with the mark gone, and then
    // nothing more is sent.
    const [tap] = outbox.taps('c1', 'm1');
    expect(tap, 'the tap is in the outbox').toBeTruthy();
    publish.mockClear();
    await act(async () => {
      outbox.ack('c1', 'm1', {
        ...running, ipponsB: ['M'], scoreVersion: 4, modifiedAt: tap.stamp, eventSeqs: { [tap.session]: tap.seq },
        markIds: { a: [], b: [`${tap.session}.${tap.seq}`] },
      });
    });
    const last = boards().at(-1);
    expect(last, 'the answer is published once').toMatchObject({ id: 'm1', scoreVersion: 4 });
    expect('unsent' in last).toBe(false);
    expect(_keptBoardCountForTests()).toBe(0);
    publish.mockClear();
    act(() => { vi.advanceTimersByTime(freshnessMs * 2); });
    expect(boards(), 'a let-go board is not sent again').toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
