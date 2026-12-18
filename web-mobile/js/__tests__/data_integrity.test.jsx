import { describe, it, expect } from 'vitest';
import {
  matchDataUnreadable,
  unreadableMatches,
  dataIssueLocator,
  issueIsLocated,
  issueUnopened,
  bracketIssue,
  bracketRecoveryKind,
  bracketResetPrompt,
  bracketResetToast,
  missingIDsIssues,
  isAdvisoryIssue,
  isLoudIssue,
  BRACKET_RECOVERY_REBUILD,
  BRACKET_RECOVERY_DISCARD,
  BRACKET_RECOVERY_NONE,
  unseatedWords,
} from '../data_integrity.jsx';

// data_integrity.jsx is the ONE owner of what the operator is told when a file
// does not say what the app expects. These pin the two rules that cannot be
// re-derived at a call site without drifting: which state counts as a problem,
// and which audience is allowed to see it.

describe('matchDataUnreadable: the one test for a lost encounter', () => {
  it('is true only when the server says the cell would not parse', () => {
    expect(matchDataUnreadable({ subResultsUnreadable: true })).toBe(true);
    expect(matchDataUnreadable({ subResultsUnreadable: false })).toBe(false);
    // An ordinary team match with no sub-bouts recorded yet is NOT a problem.
    expect(matchDataUnreadable({ subResults: [] })).toBe(false);
    expect(matchDataUnreadable(null)).toBe(false);
    expect(matchDataUnreadable(undefined)).toBe(false);
  });

  it('counts only the affected matches in a list', () => {
    const matches = [
      { id: 'a' },
      { id: 'b', subResultsUnreadable: true },
      { id: 'c', subResultsUnreadable: true },
    ];
    expect(unreadableMatches(matches).map(m => m.id)).toEqual(['b', 'c']);
    expect(unreadableMatches(null)).toEqual([]);
  });
});

describe('dataIssueLocator: where an operator finds the fault', () => {
  it('names the file by its place in the data folder, and the position', () => {
    expect(dataIssueLocator({ file: 'bracket.json', line: 47, column: 12, detail: "invalid character 'x'" }, { id: 'kendo' }))
      .toBe('competitions/kendo/bracket.json, line 47, column 12');
  });

  it('omits the position when the server could not place the fault', () => {
    // Rather than printing "line 0", which reads as a real location.
    expect(dataIssueLocator({ file: 'participants.csv', line: 0, column: 0, detail: 'could not be opened' }, { id: 'kendo' }))
      .toBe('competitions/kendo/participants.csv');
  });

  it('falls back to the file alone with no competition id', () => {
    expect(dataIssueLocator({ file: 'pools.csv', line: 3, column: 1 }, null)).toBe('pools.csv, line 3, column 1');
  });

  it('is empty for nothing', () => {
    expect(dataIssueLocator(null)).toBe('');
    expect(dataIssueLocator({})).toBe('');
  });
});

describe('issueIsLocated: a fault on a line, or a file never opened', () => {
  it('is true only for a positive line', () => {
    expect(issueIsLocated({ file: 'participants.csv', line: 4 })).toBe(true);
    expect(issueIsLocated({ file: 'participants.csv', line: 0 })).toBe(false);
    expect(issueIsLocated(null)).toBe(false);
  });

  // An entry with no position is a file the server could not open; a row the
  // parser refuses is located on its file line like any other fault.
  it('reads an entry with no position as a file that could not be opened', () => {
    expect(issueUnopened({ file: 'participants.csv', line: 0 })).toBe(true);
    expect(issueUnopened({ file: 'participants.csv', line: 4 })).toBe(false);
    expect(issueUnopened(null)).toBe(false);
  });
});

describe('missingIDsIssues: picking every ADVISORY entry out of dataIssues', () => {
  it('finds the one entry whose kind is missing-ids', () => {
    const corrupt = { file: 'bracket.json', line: 1, column: 1, detail: 'bad' };
    const missing = { kind: 'missing-ids', file: 'participants.csv', detail: 'Dave: no id on file.' };
    expect(missingIDsIssues([corrupt, missing])).toEqual([missing]);
  });

  // Operator ruling bc-pnum: participants.csv, pools.csv and pool-matches.csv
  // are checked and reported independently, so all three can be present at
  // once; a single-entry picker would silently drop two of them.
  it('finds every missing-ids entry, not just the first', () => {
    const participants = { kind: 'missing-ids', file: 'participants.csv', detail: 'Dave: no id on file.' };
    const pools = { kind: 'missing-ids', file: 'pools.csv', detail: '2 competitors: no id in the pool draw.' };
    const poolMatches = { kind: 'missing-ids', file: 'pool-matches.csv', detail: '1 match(es): a side or winner has no id.' };
    expect(missingIDsIssues([participants, pools, poolMatches])).toEqual([participants, pools, poolMatches]);
  });

  it('is empty when there is no such entry, or no list at all', () => {
    expect(missingIDsIssues([{ file: 'bracket.json', line: 1, column: 1, detail: 'bad' }])).toEqual([]);
    expect(missingIDsIssues([])).toEqual([]);
    expect(missingIDsIssues(null)).toEqual([]);
    expect(missingIDsIssues(undefined)).toEqual([]);
  });
});

describe('isAdvisoryIssue / isLoudIssue: partitioning a dataIssues entry by kind', () => {
  it('an explicit kind:missing-ids entry is advisory, never loud', () => {
    const missing = { kind: 'missing-ids', file: 'participants.csv', detail: 'Dave: no id on file.' };
    expect(isAdvisoryIssue(missing)).toBe(true);
    expect(isLoudIssue(missing)).toBe(false);
  });

  it('an explicit kind:corrupt-file entry is loud, never advisory', () => {
    const corrupt = { kind: 'corrupt-file', file: 'bracket.json', line: 1, column: 1, detail: 'bad' };
    expect(isAdvisoryIssue(corrupt)).toBe(false);
    expect(isLoudIssue(corrupt)).toBe(true);
  });

  it('an entry with no kind at all (an older server payload) reads as loud', () => {
    const noKind = { file: 'bracket.json', line: 1, column: 1, detail: 'bad' };
    expect(isAdvisoryIssue(noKind)).toBe(false);
    expect(isLoudIssue(noKind)).toBe(true);
  });

  it('is false for nothing', () => {
    expect(isAdvisoryIssue(null)).toBe(false);
    expect(isAdvisoryIssue(undefined)).toBe(false);
    expect(isLoudIssue(null)).toBe(false);
    expect(isLoudIssue(undefined)).toBe(false);
  });
});

describe('bracketRecoveryKind: what a lost bracket can be recovered with', () => {
  // The three outcomes are pinned format-by-format against the shared Go/JS
  // table in format_draws_bracket.test.jsx. These cover the shape of the
  // answer and the inputs that table cannot carry.
  it('rebuilds only where the draw survives in another file', () => {
    expect(bracketRecoveryKind({ format: 'mixed' })).toBe(BRACKET_RECOVERY_REBUILD);
  });

  it('discards a vestigial bracket for the formats that never draw one', () => {
    expect(bracketRecoveryKind({ format: 'league' })).toBe(BRACKET_RECOVERY_DISCARD);
    expect(bracketRecoveryKind({ format: 'swiss' })).toBe(BRACKET_RECOVERY_DISCARD);
  });

  it('offers nothing where the file IS the draw, including an unknown format', () => {
    expect(bracketRecoveryKind({ format: 'knockout' })).toBe(BRACKET_RECOVERY_NONE);
    // A typo in a hand-edited config.md takes the draw pipeline's default
    // branch and gets a standalone knockout bracket, so it must be refused for
    // the same reason knockout is. The first version of this predicate offered
    // it a rebuild.
    expect(bracketRecoveryKind({ format: 'not-a-format' })).toBe(BRACKET_RECOVERY_NONE);
    expect(bracketRecoveryKind({})).toBe(BRACKET_RECOVERY_NONE);
    expect(bracketRecoveryKind(null)).toBe(BRACKET_RECOVERY_NONE);
  });
});

describe('the words that go with each recovery kind', () => {
  it('never asks a competition without a knockout stage to reset one', () => {
    const p = bracketResetPrompt(BRACKET_RECOVERY_DISCARD, 'Kanto League');
    expect(p.message).toContain('Kanto League');
    expect(p.message).toContain('no knockout stage');
    expect(p.message).not.toMatch(/reset the knockout/i);
    expect(p.confirmLabel).not.toMatch(/knockout/i);
  });

  it('names the knockout stage where there is one', () => {
    const p = bracketResetPrompt(BRACKET_RECOVERY_REBUILD, 'Open Cup');
    expect(p.message).toMatch(/knockout stage/i);
    expect(p.confirmLabel).toBe('Reset knockout stage');
  });

  // The toast reports what the SERVER did, not what the client predicted, so a
  // false `rebuilt` can never be dressed up as a rebuild.
  it('does not claim a rebuild the server did not do', () => {
    const said = bracketResetToast('bracket.json.corrupt-20260823-101500', false);
    expect(said).toContain('bracket.json.corrupt-20260823-101500');
    expect(said).toContain('Nothing was rebuilt');
    expect(said).not.toMatch(/knockout stage reset/i);
  });

  it('says so when the server did rebuild', () => {
    expect(bracketResetToast('x', true)).toMatch(/knockout stage reset/i);
  });

  it('finds the bracket among several issues', () => {
    const issues = [{ file: 'pools.csv' }, { file: 'bracket.json', line: 3 }];
    expect(bracketIssue(issues).line).toBe(3);
    expect(bracketIssue([{ file: 'pools.csv' }])).toBeNull();
    expect(bracketIssue(null)).toBeNull();
  });
});

describe('unseatedWords: who a saved knockout leaves out', () => {
  const poolOrder = [...'ABCDEFGHIJKLMNOP'].map((l) => `Pool ${l}`);
  const winner = (letter, extra) => ({ pool: `Pool ${letter}`, rank: 1, place: '1st', ...extra });
  const words = (missing, isTeam = false) => unseatedWords({ missing, isTeam, poolOrder });

  it('covers winners nobody knows yet in one sentence', () => {
    expect(words([...'HIJKLMNOP'].map((l) => winner(l)))).toEqual({
      title: '9 pool winners have no place in this knockout',
      lead: 'An older version of the app left out the winners of pools H to P.',
      people: [],
    });
    expect(words([winner('J')])).toEqual({
      title: '1 pool winner has no place in this knockout',
      lead: 'An older version of the app left out the winner of Pool J.',
      people: [],
    });
    expect(words([winner('B'), winner('C')]).lead).toContain('the winners of pools B and C.');
    expect(words([...'BDHIJ'].map((l) => winner(l))).lead).toContain('the winners of pools B, D and H to J.');
  });

  it('names everyone once a pool is decided, and the place where it is not', () => {
    const missing = [winner('H', { name: 'Aiko Mori', dojo: 'Mumeishi' }), winner('J')];
    expect(words(missing)).toEqual({
      title: '2 pool winners have no place in this knockout',
      lead: 'An older version of the app left out:',
      people: ['Aiko Mori (Mumeishi), winner of Pool H', 'Winner of Pool J'],
    });
    expect(words(missing, true).people[0]).toBe('Aiko Mori, winner of Pool H');
  });

  it('does not call a second place a winner', () => {
    const missing = [winner('A'), { pool: 'Pool A', rank: 2, place: '2nd' }];
    expect(words(missing).title).toBe('2 people who qualified have no place in this knockout');
    expect(words(missing, true).title).toBe('2 teams that qualified have no place in this knockout');
    expect(words([missing[1]]).title).toBe('1 person who qualified has no place in this knockout');
    expect(words([missing[1]], true).title).toBe('1 team that qualified has no place in this knockout');
    expect(words(missing).people).toEqual(['Winner of Pool A', '2nd place of Pool A']);
  });
});
