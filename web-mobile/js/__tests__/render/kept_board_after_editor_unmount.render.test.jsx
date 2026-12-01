// bc-dfol (decision ship-disp-1 D2 (c)): the court console keeps a board with
// unsent taps for the court display while it still holds them, whether or not
// the scoring screen is open. This mounts the REAL individual score editor, so
// the effect that publishes its board and hands it to the bridge (keepBoardOverlay)
// is the one that runs: the editor is then closed, and the bridge alone keeps
// the board, rebuilding it when the match's pending taps change and on each
// ask of the court display (bc-dkal), while this tab's court console runs the
// shiaijo, until the server has answered every tap. The ask itself, through
// the court channel, is court_console_alive.render.test.jsx's.
import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installIndividualEditor, resetOutbox, bout, letterBtn, shiroSide } from '../helpers/individual_editor.js';
import { bridge, freshnessMs, setCourtAnswerer, _keptBoardCountForTests, _resetModuleStateForTests } from '../../court_bridge.jsx';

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
  // This tab's court console runs shiaijo A, the bout's (bc-dkal).
  setCourtAnswerer((court) => court === 'A');
});
afterEach(() => {
  _resetModuleStateForTests();
  publish.mockRestore();
  vi.useRealTimers();
});

const boards = () => publish.mock.calls.filter((c) => c[0] === 'patch').map((c) => c[3].result);
const points = (b) => b.ipponsA.length + b.ipponsB.length;

describe('a board with unsent taps outlives the score editor', () => {
  it('is kept after the editor closes with no timer of its own, and let go once the server answers the tap', async () => {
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

    // No timer runs on the console: the display's ask is the beat (bc-dkal),
    // so time passing alone sends nothing.
    act(() => { vi.advanceTimersByTime(freshnessMs * 2); });
    expect(boards(), 'no board on a timer').toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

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

  it('drops the kept entry when the open editor\'s board flips from unsent to sent', async () => {
    const running = bout();
    let r;
    await act(async () => {
      r = render(<ScoreEditorModal match={running} onClose={vi.fn()} onSubmit={vi.fn()} password="pw" variant="inline" />);
    });
    await act(async () => { fireEvent.click(letterBtn(shiroSide(r.container), 'M')); });
    expect(boards().at(-1)).toMatchObject({ id: 'm1', unsent: true });
    expect(_keptBoardCountForTests()).toBe(1);

    // The feed brings a server copy that already includes the tap while the
    // tap is still in the outbox, so unsent flips false in the open editor
    // without subscribePendingTaps firing.
    const [tap] = outbox.taps('c1', 'm1');
    expect(tap).toBeTruthy();
    const updated = {
      ...running,
      ipponsB: ['M'],
      scoreVersion: 4,
      modifiedAt: tap.stamp,
      eventSeqs: { [tap.session]: tap.seq },
      markIds: { a: [], b: [tap.id] },
    };
    publish.mockClear();
    await act(async () => {
      r.rerender(<ScoreEditorModal match={updated} onClose={vi.fn()} onSubmit={vi.fn()} password="pw" variant="inline" />);
    });
    const last = boards().at(-1);
    expect(last).toMatchObject({ id: 'm1', scoreVersion: 4 });
    expect('unsent' in last).toBe(false);
    expect(_keptBoardCountForTests()).toBe(0);
    r.unmount();
  });
});
