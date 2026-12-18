import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { toBackendMatchResult, normalizeMatch, buildPlayerMap, normalizePlayer, isHikiwake, buildPlayerMetadata, normalizeCompetitionDetail } from '../api_serializers.jsx';
import { API, normalizeViewerCompItem } from '../api_client.jsx';
import { FETCH_TIMEOUT_MS } from '../write_result.jsx';
import { requestDeadlineMs, noteRequestTimedOut } from '../request_deadline.jsx';

describe('API Utils', () => {
  describe('toBackendMatchResult', () => {
    it('should translate UI patch to backend shape', () => {
      const match = { sideA: { name: 'Player A' }, sideB: { name: 'Player B' } };
      const patch = {
        winner: { name: 'Player A' },
        status: 'complete',
        score: { type: 'ippon', fouls: { a: 1, b: 0 } },
        ipponsA: ['M', 'K'],
        ipponsB: []
      };
      
      const result = toBackendMatchResult(patch, match);
      expect(result.winner).toBe('Player A');
      expect(result.ipponsA).toEqual(['M', 'K']);
      expect(result.hansokuA).toBe(1);
      expect(result.status).toBe('completed');
    });

    it('should handle hikiwake decision', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const patch = { status: 'complete', score: { type: 'hikiwake' } };
      const result = toBackendMatchResult(patch, match);
      expect(result.decision).toBe('hikiwake');
    });

    it('treats hikewake misspelling as ippon (not a draw) on write', () => {
      // Mobile-app cleanup: hikewake legacy spelling is no longer accepted.
      // A score.type of "hikewake" passes through without draw conversion,
      // leaving decision empty (the ippon default).
      const match = { sideA: 'A', sideB: 'B' };
      const patch = { status: 'complete', score: { type: 'hikewake' } };
      const result = toBackendMatchResult(patch, match);
      expect(result.decision).toBe('');
    });

    it('converts the armed verdict into the Ht mark in the winner ippons', () => {
      // The verdict is recorded as the "Ht" entry in the WINNER's ippon list
      // (the mark IS the record); the wire carries no decidedByHantei field.
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({
        winner: 'A',
        status: 'complete',
        ipponsA: ['M'],
        ipponsB: ['K'],
        decidedByHantei: true,
      }, match);
      expect(result.decidedByHantei).toBeUndefined();
      expect(result.ipponsA).toEqual(['M', 'Ht']);
      expect(result.ipponsB).toEqual(['K']);
    });

    it('a 0-0 hantei places the mark in the empty slot', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({
        winner: 'B', status: 'complete', ipponsA: [], ipponsB: [],
        decidedByHantei: true,
      }, match);
      expect(result.ipponsB).toEqual(['Ht']);
      expect(result.ipponsA).toEqual([]);
    });

    it('forwards flagsA/flagsB for an engi submission (mp-gy6g regression)', () => {
      // EngiScoreEditorModal's submit payload is {flagsA, flagsB, status}.
      // Without this, the wire payload drops the flags entirely and the
      // server sees 0+0, which fails engi's odd-total validation and
      // triggers an infinite queued-write retry storm.
      const match = { sideA: 'Aka Pair', sideB: 'Shiro Pair' };
      const result = toBackendMatchResult({ flagsA: 3, flagsB: 0, status: 'completed' }, match);
      expect(result.flagsA).toBe(3);
      expect(result.flagsB).toBe(0);
    });

    it('omits flagsA/flagsB for a non-engi patch (kendo payload stays minimal)', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({ winner: 'A', status: 'complete', ipponsA: ['M'], ipponsB: [] }, match);
      expect(result.flagsA).toBeUndefined();
      expect(result.flagsB).toBeUndefined();
    });

    it('forwards flagsA/flagsB = 0 explicitly (unanimous shutout, one side has zero flags)', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({ flagsA: 0, flagsB: 5, status: 'completed' }, match);
      expect(result.flagsA).toBe(0);
      expect(result.flagsB).toBe(5);
    });

    it('forwards correctionReason when present (audit trail regression)', () => {
      // ReasonPrompt (admin_scoring_shared.jsx) captures the operator's reason
      // and merges it into the patch as correctionReason. Without forwarding
      // it here, the audit trail was silently empty on every correction.
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({
        winner: 'A', status: 'complete', ipponsA: ['M'], ipponsB: [],
        correctionReason: 'Scoring error',
      }, match);
      expect(result.correctionReason).toBe('Scoring error');
    });

    it('omits correctionReason when absent or empty (fresh entries stay minimal)', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({ winner: 'A', status: 'complete', ipponsA: ['M'], ipponsB: [] }, match);
      expect(result.correctionReason).toBeUndefined();
      const result2 = toBackendMatchResult({ winner: 'A', status: 'complete', ipponsA: ['M'], ipponsB: [], correctionReason: '' }, match);
      expect(result2.correctionReason).toBeUndefined();
    });

    it('forwards forceDownstreamReopen:true (bc-kcdg confirmed override retry)', () => {
      // admin.jsx's attemptScoreWrite sets this on the patch it resubmits after
      // the operator confirms a 409 downstream_knockout_played override. Without
      // forwarding it here the retry would be byte-identical to the refused
      // attempt and the server would refuse it again.
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({
        winner: 'A', status: 'complete', ipponsA: ['M'], ipponsB: [],
        forceDownstreamReopen: true,
      }, match);
      expect(result.forceDownstreamReopen).toBe(true);
    });

    it('omits forceDownstreamReopen when absent or falsy (an ordinary write never carries it)', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({ winner: 'A', status: 'complete', ipponsA: ['M'], ipponsB: [] }, match);
      expect(result.forceDownstreamReopen).toBeUndefined();
      const result2 = toBackendMatchResult({
        winner: 'A', status: 'complete', ipponsA: ['M'], ipponsB: [], forceDownstreamReopen: false,
      }, match);
      expect(result2.forceDownstreamReopen).toBeUndefined();
    });

    // Operator ruling 2026-10-03: Remove withdrawal, then Save correction,
    // sends the real result with clearWithdrawal so it replaces the recorded
    // withdrawal instead of being kept under it. A plain correction must not
    // carry the key at all (engine.KeepsWithdrawalRuling keeps the ruling then).
    it('forwards clearWithdrawal:true with the real result (Remove withdrawal)', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const won = toBackendMatchResult({
        winner: 'A', status: 'completed', ipponsA: ['M', 'K'], ipponsB: ['M'],
        score: { type: 'ippon' }, clearWithdrawal: true,
      }, match);
      expect(won.clearWithdrawal).toBe(true);
      expect(won.decision).toBe('');
      expect(won.winner).toBe('A');
      const drawn = toBackendMatchResult({
        winner: null, status: 'completed', ipponsA: [], ipponsB: [],
        score: { type: 'hikiwake' }, clearWithdrawal: true,
      }, match);
      expect(drawn.clearWithdrawal).toBe(true);
      expect(drawn.decision).toBe('hikiwake');
    });

    it('omits clearWithdrawal when absent or falsy (a plain correction keeps the ruling)', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const plain = toBackendMatchResult({ winner: 'A', status: 'completed', ipponsA: ['M'], ipponsB: [] }, match);
      expect(plain).not.toHaveProperty('clearWithdrawal');
      const off = toBackendMatchResult({ winner: 'A', status: 'completed', ipponsA: ['M'], ipponsB: [], clearWithdrawal: false }, match);
      expect(off).not.toHaveProperty('clearWithdrawal');
    });

    it('an explicit false leaves the payload markless (the clear IS the absence)', () => {
      const match = { sideA: 'A', sideB: 'B', decidedByHantei: true };
      const result = toBackendMatchResult({
        winner: 'A',
        status: 'complete',
        ipponsA: ['M', 'Ht'],
        ipponsB: [],
        decidedByHantei: false,
      }, match);
      expect(result.decidedByHantei).toBeUndefined();
      expect(result.ipponsA).toEqual(['M'], 'realIppons strips the echoed mark; false does not re-place it');
    });

    it('re-places the mark from the existing match when the patch omits the boolean', () => {
      // A non-hantei-touching edit (court, scheduledAt, a re-save) must not
      // lose a recorded verdict: realIppons strips any echoed mark from the
      // outgoing arrays, so the serialiser re-places it on the winner's side
      // whenever the normalized match says the verdict stands.
      const match = { sideA: 'A', sideB: 'B', decidedByHantei: true };
      const result = toBackendMatchResult({
        winner: 'A',
        status: 'complete',
        ipponsA: ['M'],
        ipponsB: ['K'],
      }, match);
      expect(result.decidedByHantei).toBeUndefined();
      expect(result.ipponsA).toEqual(['M', 'Ht']);
    });

    it('does not forward decidedByHantei when the existing match flag is false', () => {
      const match = { sideA: 'A', sideB: 'B', decidedByHantei: false };
      const result = toBackendMatchResult({
        winner: 'A',
        status: 'complete',
        ipponsA: ['M'],
        ipponsB: [],
        // decidedByHantei intentionally omitted
      }, match);
      expect('decidedByHantei' in result).toBe(false);
    });

    it('omits decidedByHantei when neither patch nor existing match sets it', () => {
      const match = { sideA: 'A', sideB: 'B' };
      const result = toBackendMatchResult({
        winner: 'A',
        status: 'complete',
        ipponsA: ['M'],
        ipponsB: [],
      }, match);
      // No key; server-side omitempty drops it from the persisted record.
      expect('decidedByHantei' in result).toBe(false);
    });

    // mp-jvzy: forward the winner's participant id so a same-name head-to-head
    // is unambiguous on the backend. Without it, a tied/hantei scoreline leaves
    // the backend unable to pick a side and the league matrix marks BOTH rows
    // as winners. The scoring modal sets patch.winner to the winning SIDE object.
    it('forwards winnerId from the winning side object', () => {
      // Flat sideAId/sideBId alongside the resolved objects: what a real
      // normalizeMatch output looks like when the server supplied real ids
      // for both sides (: winnerId is only forwarded when it matches
      // one of these flat, server-supplied fields).
      const match = { sideAId: 'id-a', sideBId: 'id-b', sideA: { id: 'id-a', name: 'Player A' }, sideB: { id: 'id-b', name: 'Player B' } };
      const result = toBackendMatchResult({ winner: { id: 'id-a', name: 'Player A' }, status: 'complete', ipponsA: ['M'], ipponsB: [] }, match);
      expect(result.winnerId).toBe('id-a');
    });

    it('forwards the correct winnerId for a same-name head-to-head (object winner)', () => {
      // Flat sideAId/sideBId present: this is what a real same-name pool
      // match looks like on the wire (: the flat fields are the
      // server-supplied signal that gates winnerId).
      const match = { sideAId: 'id-kenshikan', sideBId: 'id-mumeishi', sideA: { id: 'id-kenshikan', name: 'Tanaka Kenji' }, sideB: { id: 'id-mumeishi', name: 'Tanaka Kenji' } };
      // Mumeishi won; even on a tied scoreline the id disambiguates the side.
      const result = toBackendMatchResult({ winner: { id: 'id-mumeishi', name: 'Tanaka Kenji' }, status: 'complete', ipponsA: ['M'], ipponsB: ['M'], score: { type: 'ippon' }, decidedByHantei: true }, match);
      expect(result.winnerId).toBe('id-mumeishi');
    });

    it('omits winnerId when same-name and the winner is a bare name (ambiguous)', () => {
      const match = { sideAId: 'id-kenshikan', sideBId: 'id-mumeishi', sideA: { id: 'id-kenshikan', name: 'Tanaka Kenji' }, sideB: { id: 'id-mumeishi', name: 'Tanaka Kenji' } };
      const result = toBackendMatchResult({ winner: 'Tanaka Kenji', status: 'complete', ipponsA: ['M'], ipponsB: ['M'] }, match);
      expect('winnerId' in result).toBe(false); // backend infers from scoreline / name fallback
    });

    it('derives winnerId from the match sides for a distinct-name bare-name winner', () => {
      const match = { sideAId: 'id-a', sideBId: 'id-b', sideA: { id: 'id-a', name: 'Player A' }, sideB: { id: 'id-b', name: 'Player B' } };
      const result = toBackendMatchResult({ winner: 'Player B', status: 'complete', ipponsA: [], ipponsB: ['K'] }, match);
      expect(result.winnerId).toBe('id-b');
    });

    // buildPlayerMap invents `id: norm.id || norm.name` for a
    // participant with no real id, and resolveSide (normalizeMatch) carries
    // that invented id onto the resolved side object. For a
    // partially-stamped legacy roster -- one side has a real server id, the
    // other has NONE at all (no flat sideAId on the wire) -- the id-less
    // side's resolved object ends up with its OWN NAME as `.id`. Sending
    // that name as winnerId tells the engine's forward-write gate a name
    // string is a participant UUID, and the write is rejected, so the match
    // could never be scored.
    describe('does not send an invented (name-as-id) winnerId', () => {
      it('omits winnerId when the winning side carries no server-supplied flat id', () => {
        // sideB has a real flat id; sideA has none at all -- match.sideAId is
        // absent, exactly like a wire payload that never had that column.
        // sideA's resolved object nonetheless carries an id: resolveSide's
        // `{ id: flatId || name }` fallback, buildPlayerMap's `id: norm.id
        // || norm.name` copied through unchanged.
        const match = {
          sideBId: 'id-b',
          sideA: { id: 'Player A', name: 'Player A' }, // invented: id === name
          sideB: { id: 'id-b', name: 'Player B' },
        };
        const result = toBackendMatchResult({
          winner: { id: 'Player A', name: 'Player A' }, // sideA (id-less) won
          status: 'complete', ipponsA: ['M'], ipponsB: [],
        }, match);
        expect('winnerId' in result).toBe(false);
      });

      it('still sends winnerId when the winning side DOES carry a server-supplied flat id, even though its opponent has none', () => {
        // Same partially-stamped roster, but this time the side WITH a real
        // id wins: winnerId must still reach the wire, because it is exactly
        // what the server itself supplied for that side.
        const match = {
          sideBId: 'id-b',
          sideA: { id: 'Player A', name: 'Player A' },
          sideB: { id: 'id-b', name: 'Player B' },
        };
        const result = toBackendMatchResult({
          winner: { id: 'id-b', name: 'Player B' }, // sideB (real id) won
          status: 'complete', ipponsA: [], ipponsB: ['M'],
        }, match);
        expect(result.winnerId).toBe('id-b');
      });
    });

    // bc-dmsr follow-up: the Ht mark's side ATTRIBUTION (which array the "Ht"
    // token lands in) was previously done by NAME everywhere, sideA-first.
    // Same-name/different-dojo sides are legal (the duplicate guard keys
    // name+dojo), so when both sides of an individual match share a name, the
    // mark was written to sideA even when the id-carrying winnerId named
    // sideB. winnerId was already correctly derived (see the tests above)
    // but was discarded for mark placement - this is the fix and its pin.
    describe('Ht mark placement attributes by id, not name (bc-dmsr follow-up)', () => {
      it('same-name pair: places the mark on sideB when the id says so (the bug, now fixed)', () => {
        const match = { sideAId: 'id-kenshikan', sideBId: 'id-mumeishi', sideA: { id: 'id-kenshikan', name: 'Tanaka Kenji' }, sideB: { id: 'id-mumeishi', name: 'Tanaka Kenji' } };
        const result = toBackendMatchResult({
          winner: { id: 'id-mumeishi', name: 'Tanaka Kenji' },
          status: 'complete',
          ipponsA: ['M'], ipponsB: ['M'],
          score: { type: 'ippon' },
          decidedByHantei: true,
        }, match);
        expect(result.winnerId).toBe('id-mumeishi');
        expect(result.ipponsA).toEqual(['M']);
        expect(result.ipponsB).toEqual(['M', 'Ht']);
      });

      it('ids present but the winner id matches neither side: unattributable, no mark placed', () => {
        const match = { sideA: { id: 'id-a', name: 'Player A' }, sideB: { id: 'id-b', name: 'Player B' } };
        const result = toBackendMatchResult({
          winner: { id: 'id-drifted', name: 'Player A' }, // id names neither side
          status: 'complete',
          ipponsA: ['M'], ipponsB: ['K'],
          decidedByHantei: true,
        }, match);
        expect(result.ipponsA).toEqual(['M']);
        expect(result.ipponsB).toEqual(['K']);
      });

      it('id-less same-name pair: falls back to the sideA-first name convention unchanged', () => {
        // Neither side carries an id (bare-string sides): the id branch can
        // never fire, so this must place the mark on sideA exactly as before
        // this fix, per CLAUDE.md's documented defensive convention.
        const match = { sideA: 'Tanaka Kenji', sideB: 'Tanaka Kenji' };
        const result = toBackendMatchResult({
          winner: 'Tanaka Kenji',
          status: 'complete',
          ipponsA: ['M'], ipponsB: ['M'],
          score: { type: 'ippon' },
          decidedByHantei: true,
        }, match);
        expect(result.ipponsA).toEqual(['M', 'Ht']);
        expect(result.ipponsB).toEqual(['M']);
      });
    });

    // bc-dmsr review (belt and braces): toBackendMatchResult already computes
    // sideAId/sideBId in scope to place the "Ht" mark itself (see the describe
    // block above), but used to discard them - only winnerId reached the
    // wire. The server's validateHanteiMarkPlacement only attributes by id
    // when winnerId/sideAId/sideBId are ALL present, so a same-name pair's
    // mark, placed correctly by id on the client, could be rejected by the
    // server's name-only fallback (or worse, accepted by it and then
    // silently stripped later by the engine, which DOES see the real stored
    // ids). The server also backfills sideAId/sideBId from the stored match
    // ahead of validation now, but this is the second, independent half of
    // the fix: sending them directly means the two agree even before any
    // server-side backfill runs.
    describe('emits sideAId/sideBId on the wire (bc-dmsr review: belt and braces)', () => {
      it('forwards both side ids when the server supplied them', () => {
        // normalizeMatch keeps the server's flat sideAId/sideBId alongside the
        // resolved side objects, and both are present here because this is what
        // a real same-name pool match looks like: the ids are the only thing
        // that separates the two competitors.
        const match = {
          sideAId: 'id-kenshikan', sideBId: 'id-mumeishi',
          sideA: { id: 'id-kenshikan', name: 'Tanaka Kenji' }, sideB: { id: 'id-mumeishi', name: 'Tanaka Kenji' },
        };
        const result = toBackendMatchResult({
          winner: { id: 'id-mumeishi', name: 'Tanaka Kenji' },
          status: 'complete',
          ipponsA: ['M'], ipponsB: ['M'],
          score: { type: 'ippon' },
          decidedByHantei: true,
        }, match);
        expect(result.sideAId).toBe('id-kenshikan');
        expect(result.sideBId).toBe('id-mumeishi');
      });

      it('omits sideAId/sideBId (never sends empty strings) when the match carries bare-string sides', () => {
        const match = { sideA: 'Alice', sideB: 'Bob' };
        const result = toBackendMatchResult({ winner: 'Alice', status: 'complete', ipponsA: ['M'], ipponsB: [] }, match);
        expect('sideAId' in result).toBe(false);
        expect('sideBId' in result).toBe(false);
      });

      it('omits an id the SERVER never supplied, even when the side object carries one', () => {
        // resolveSide falls back to `{ id: flatId || name }`, so a match with no
        // flat ids - a bracket match, which persists none, or a legacy pool row
        // written before the id columns existed - yields side objects whose id
        // IS the display name. Sending that would have it stored as though it
        // were a participant UUID, and for a same-name pair buildPlayerMap
        // collapses BOTH sides onto the same invented value.
        const match = { sideA: { id: 'Tanaka Kenji', name: 'Tanaka Kenji' }, sideB: { id: 'Tanaka Kenji', name: 'Tanaka Kenji' } };
        const result = toBackendMatchResult({ winner: 'Tanaka Kenji', status: 'complete', ipponsA: ['M'], ipponsB: [] }, match);
        expect('sideAId' in result).toBe(false);
        expect('sideBId' in result).toBe(false);
      });

      it('omits sideAId/sideBId for an id-less same-name pair (the id branch never fires)', () => {
        const match = { sideA: 'Tanaka Kenji', sideB: 'Tanaka Kenji' };
        const result = toBackendMatchResult({
          winner: 'Tanaka Kenji',
          status: 'complete',
          ipponsA: ['M'], ipponsB: ['M'],
          score: { type: 'ippon' },
          decidedByHantei: true,
        }, match);
        expect('sideAId' in result).toBe(false);
        expect('sideBId' in result).toBe(false);
      });
    });

    // Unattributable winner: a rename-drifted (or same-name, no-id) stored
    // winner can leave wantHantei true while the winner name matches NEITHER
    // side. The mark then has no side to ride on and NO mark is emitted -
    // CLAUDE.md's accepted no-mark class (ii), and the only shape the server
    // takes: validateHanteiMarkPlacement (validation.go) 400s a mark whose
    // winner is not that side's name, on both the single and bulk paths, so
    // echoing the stored mark back would fail every later save of the match
    // (a court reassignment included). An earlier revision of this PR did
    // echo it back, via a preserveUnattributableHt helper; it was removed
    // once the server-side placement validation landed. Do not reinstate it
    // without relaxing that validator first.
    describe('unattributable hantei winner (rename-drifted stored verdict)', () => {
      it('strips an echoed mark on sideA rather than emitting a payload the server rejects', () => {
        const match = { sideA: 'Alice', sideB: 'Bob' };
        const result = toBackendMatchResult({
          winner: 'Charlie', // matches neither sideA nor sideB
          status: 'complete',
          ipponsA: ['M', 'Ht'],
          ipponsB: ['K'],
          decidedByHantei: true,
        }, match);
        expect(result.ipponsA).toEqual(['M']);
        expect(result.ipponsB).toEqual(['K']);
      });

      it('strips an echoed mark on sideB the same way', () => {
        const match = { sideA: 'Alice', sideB: 'Bob' };
        const result = toBackendMatchResult({
          winner: 'Charlie',
          status: 'complete',
          ipponsA: ['M'],
          ipponsB: ['K', 'Ht'],
          decidedByHantei: true,
        }, match);
        expect(result.ipponsA).toEqual(['M']);
        expect(result.ipponsB).toEqual(['K']);
      });

      it('emits no mark when neither incoming array carried one (drop-never-guess)', () => {
        const match = { sideA: 'Alice', sideB: 'Bob' };
        const result = toBackendMatchResult({
          winner: 'Charlie',
          status: 'complete',
          ipponsA: ['M'],
          ipponsB: ['K'],
          decidedByHantei: true,
        }, match);
        expect(result.ipponsA).toEqual(['M']);
        expect(result.ipponsB).toEqual(['K']);
      });

      it('strips it via the existing-match decidedByHantei fallback too (no explicit patch flag)', () => {
        // Same unattributable-winner shape, but the boolean comes from the
        // stored match (a re-save that doesn't touch the verdict) rather
        // than an explicit patch field.
        //
        // At MATCH level this save 400s either way: toBackendMatchResult
        // always sets result.sideA/sideB from the match, and
        // validateWithOptions (internal/mobileapp/validation.go ~774)
        // independently rejects any winner naming neither side whenever both
        // sides are present, mark or no mark. Stripping the mark here only
        // changes WHICH validator rejects the save (a bare "must equal sideA
        // or sideB" instead of a hantei-placement error), not the outcome.
        // The strip's real end-to-end value is on SUB rows (see the
        // 'subResults hantei conversion' describe below): validateSubBout has
        // no equivalent unconditional winner-names-a-side check, so a
        // markless drifted sub row genuinely passes there.
        const match = { sideA: 'Alice', sideB: 'Bob', decidedByHantei: true };
        const result = toBackendMatchResult({
          winner: 'Charlie',
          status: 'complete',
          ipponsA: ['M', 'Ht'],
          ipponsB: ['K'],
        }, match);
        expect(result.ipponsA).toEqual(['M']);
      });
    });

    // subResults: the daihyosen/per-bout editor twin of the top-level branch
    // above, under the same unattributable-winner rule.
    describe('subResults hantei conversion', () => {
      it('places the mark on the sub winner side when attributable', () => {
        const match = { sideA: 'A', sideB: 'B' };
        const result = toBackendMatchResult({
          status: 'complete',
          subResults: [{ position: -1, sideA: 'Kenji', sideB: 'Taro', winner: 'Taro', ipponsA: ['M'], ipponsB: [], decidedByHantei: true }],
        }, match);
        expect(result.subResults[0].ipponsB).toEqual(['Ht']);
        expect(result.subResults[0].ipponsA).toEqual(['M']);
        expect('decidedByHantei' in result.subResults[0]).toBe(false);
      });

      it('leaves a false sub decidedByHantei markless (strips any echoed mark)', () => {
        const match = { sideA: 'A', sideB: 'B' };
        const result = toBackendMatchResult({
          status: 'complete',
          subResults: [{ position: -1, sideA: 'Kenji', sideB: 'Taro', winner: 'Taro', ipponsA: [], ipponsB: ['Ht'], decidedByHantei: false }],
        }, match);
        expect(result.subResults[0].ipponsB).toEqual([]);
      });

      it('strips an echoed mark when the sub winner is unattributable', () => {
        const match = { sideA: 'A', sideB: 'B' };
        const result = toBackendMatchResult({
          status: 'complete',
          subResults: [{ position: -1, sideA: 'Kenji', sideB: 'Taro', winner: 'Renamed', ipponsA: ['K', 'Ht'], ipponsB: [], decidedByHantei: true }],
        }, match);
        expect(result.subResults[0].ipponsA).toEqual(['K']);
        expect(result.subResults[0].ipponsB).toEqual([]);
      });

      it('emits no mark for an unattributable sub winner when neither incoming array carried one', () => {
        const match = { sideA: 'A', sideB: 'B' };
        const result = toBackendMatchResult({
          status: 'complete',
          subResults: [{ position: -1, sideA: 'Kenji', sideB: 'Taro', winner: 'Renamed', ipponsA: ['K'], ipponsB: [], decidedByHantei: true }],
        }, match);
        expect(result.subResults[0].ipponsA).toEqual(['K']);
        expect(result.subResults[0].ipponsB).toEqual([]);
      });

      it('strips an echoed mark when a sub has no winner at all', () => {
        // A winner-less mark cannot name anyone, and the server rejects it
        // outright ("hantei requires winner to be set").
        const match = { sideA: 'A', sideB: 'B' };
        const result = toBackendMatchResult({
          status: 'complete',
          subResults: [{ position: -1, sideA: 'Kenji', sideB: 'Taro', winner: '', ipponsA: [], ipponsB: ['Ht'], decidedByHantei: true }],
        }, match);
        expect(result.subResults[0].ipponsB).toEqual([]);
      });

      it('passes through a sub with no decidedByHantei boolean unchanged', () => {
        const match = { sideA: 'A', sideB: 'B' };
        const sub = { position: 1, sideA: 'Kenji', sideB: 'Taro', winner: 'Taro', ipponsA: ['M'], ipponsB: ['K'] };
        const result = toBackendMatchResult({ status: 'complete', subResults: [sub] }, match);
        expect(result.subResults[0]).toEqual(sub);
      });
    });
  });

  describe('isHikiwake', () => {
    it('accepts only the canonical spelling', () => {
      expect(isHikiwake('hikiwake')).toBe(true);
      expect(isHikiwake('hikewake')).toBe(false);
    });

    it('rejects other values', () => {
      expect(isHikiwake('')).toBe(false);
      expect(isHikiwake('ippon')).toBe(false);
      expect(isHikiwake(null)).toBe(false);
      expect(isHikiwake(undefined)).toBe(false);
    });
  });

  describe('normalizeMatch', () => {
    it('derives decidedByHantei from the Ht mark (match, sub, and bracket-shaped payload)', () => {
      // NEW server shape: the verdict is the mark inside the ippon list
      // arrays; no flag arrives on the wire. The derivation keeps every
      // consumer reading the property it always read. Pool and bracket
      // matches share one wire shape (ipponsA/ipponsB arrays; scoreA/scoreB
      // strings never appear), so both are exercised the same way here.
      const pool = normalizeMatch({
        sideA: 'A', sideB: 'B', winner: 'A', status: 'completed',
        ipponsA: ['M', 'Ht'], ipponsB: ['K'],
        subResults: [{ position: -1, sideA: 'A', sideB: 'B', winner: 'B', ipponsA: [], ipponsB: ['Ht'] }],
      }, {});
      expect(pool.decidedByHantei).toBe(true);
      expect(pool.subResults[0].decidedByHantei).toBe(true);
      expect(pool.score.winnerPts).toBe(1);
      expect(pool.score.loserPts).toBe(1); // the mark occupies a slot, never a point

      const bracket = normalizeMatch({
        sideA: 'A', sideB: 'B', winner: 'B', status: 'completed',
        ipponsA: ['M'], ipponsB: ['K', 'Ht'],
      }, {});
      expect(bracket.decidedByHantei).toBe(true);
      expect(bracket.ipponsB).toEqual(['K', 'Ht']);
      expect(bracket.score.winnerPts).toBe(1);

      const plain = normalizeMatch({
        sideA: 'A', sideB: 'B', winner: 'A', status: 'completed',
        ipponsA: ['M'], ipponsB: [],
      }, {});
      expect(plain.decidedByHantei).toBe(false);
    });

    // The wire contract: bracket matches now carry ipponsA/ipponsB (and
    // hansokuA/hansokuB, omitted when zero) exactly like pool matches;
    // scoreA/scoreB strings never appear in any response. This pins
    // normalizeMatch end to end on that shape, including the Ht mark and
    // an outstanding hansoku together, with no scoreA/scoreB present at all.
    it('normalizes a bracket-shaped payload from ipponsA/ipponsB alone, with hansoku and Ht, no scoreA/scoreB', () => {
      const match = {
        sideA: 'A', sideB: 'B', winner: 'A', status: 'completed',
        ipponsA: ['M', 'Ht'], ipponsB: ['K'],
        hansokuA: 0, hansokuB: 1,
      };
      expect(match.scoreA).toBeUndefined();
      expect(match.scoreB).toBeUndefined();
      const norm = normalizeMatch(match, {});
      expect(norm.decidedByHantei).toBe(true);
      expect(norm.ipponsA).toEqual(['M', 'Ht']);
      expect(norm.ipponsB).toEqual(['K']);
      expect(norm.hansokuA).toBe(0);
      expect(norm.hansokuB).toBe(1);
      expect(norm.scoreA).toBeUndefined();
      expect(norm.scoreB).toBeUndefined();
      expect(norm.score).toEqual({
        type: 'ippon',
        winnerPts: 1, // realIppons strips the Ht mark: it occupies a slot, never a point
        loserPts: 1,
        ippons: ['M'],
      });
    });

    // Regression guard for the removed codec: a payload carrying ONLY
    // scoreA/scoreB (the pre-fix bracket wire shape) derives NO score at
    // all now — that shape never arrives from the real server any more, and
    // normalizeMatch must not silently resurrect a parser for it.
    it('does not derive a score from scoreA/scoreB alone (that shape never arrives on the wire)', () => {
      const norm = normalizeMatch({ sideA: 'A', sideB: 'B', winner: 'A', status: 'completed', scoreA: 'MK', scoreB: 'D' }, {});
      expect(norm.score).toBeUndefined();
    });

    it('preserves subResults array identity when no sub carries the Ht mark', () => {
      // Efficiency finding: the derived-hantei step used to .map() every
      // call even when nothing changed, allocating a fresh (behaviorally
      // identical) array on the common no-hantei path. A .some() pre-check
      // now skips the map entirely in that case.
      const subs = [{ position: 1, sideA: 'A', sideB: 'B', winner: 'A', ipponsA: ['M'], ipponsB: [] }];
      const norm = normalizeMatch({
        sideA: 'A', sideB: 'B', winner: 'A', status: 'completed',
        ipponsA: ['M'], ipponsB: [],
        subResults: subs,
      }, {});
      expect(norm.subResults).toBe(subs); // same reference, not a copy
    });

    it('still replaces subResults with a new array when a sub carries the Ht mark', () => {
      const subs = [{ position: -1, sideA: 'A', sideB: 'B', winner: 'B', ipponsA: [], ipponsB: ['Ht'] }];
      const norm = normalizeMatch({
        sideA: 'A', sideB: 'B', winner: 'A', status: 'completed',
        ipponsA: ['M'], ipponsB: [],
        subResults: subs,
      }, {});
      expect(norm.subResults).not.toBe(subs);
      expect(norm.subResults[0].decidedByHantei).toBe(true);
    });

    it('should normalize string sides to objects using playerMap', () => {
      const playerMap = { 'Alice': { id: 'Alice', name: 'Alice', dojo: 'Dojo A' } };
      const match = { sideA: 'Alice', sideB: 'Bob', status: 'scheduled' };
      const norm = normalizeMatch(match, playerMap);
      
      expect(norm.sideA).toEqual({ id: 'Alice', name: 'Alice', dojo: 'Dojo A' });
      // bc-pnum: 'Bob' has no playerMap entry; resolveSide keeps id ""
      // rather than inventing one from the name.
      expect(norm.sideB).toEqual({ id: '', name: 'Bob' });
    });

    // mp-jvzy: the playerMap is keyed by NAME, so two same-name participants
    // (allowed when dojos differ) collapse onto one id. When the server sends
    // explicit per-side ids (sideAId/sideBId/winnerId from pool-matches.csv),
    // those are authoritative and must override the collapsed lookup; without
    // this the league matrix renders the same-name head-to-head inverted.
    it('overrides name-collapsed ids with server sideAId/sideBId/winnerId', () => {
      // Both "Tanaka Kenji"; name-keyed map holds only the last-added id.
      const playerMap = { 'Tanaka Kenji': { id: 'uuid-mumeishi', name: 'Tanaka Kenji', dojo: 'Mumeishi' } };
      const match = {
        sideA: 'Tanaka Kenji', sideB: 'Tanaka Kenji', winner: 'Tanaka Kenji',
        sideAId: 'uuid-kenshikan', sideBId: 'uuid-mumeishi', winnerId: 'uuid-kenshikan',
        status: 'completed', ipponsA: ['M'], ipponsB: [],
      };
      const norm = normalizeMatch(match, playerMap);
      expect(norm.sideA.id).toBe('uuid-kenshikan'); // flat id wins over collapsed map id
      expect(norm.sideB.id).toBe('uuid-mumeishi');
      expect(norm.winner.id).toBe('uuid-kenshikan');
      // The shared playerMap object must NOT be mutated by the id stamp.
      expect(playerMap['Tanaka Kenji'].id).toBe('uuid-mumeishi');
    });

    it('should build score object from ippons for pool matches', () => {
      const match = {
        sideA: 'A', sideB: 'B', winner: 'A',
        status: 'completed', ipponsA: ['M'], ipponsB: []
      };
      const norm = normalizeMatch(match, {});
      expect(norm.score).toEqual({
        type: 'ippon',
        winnerPts: 1,
        loserPts: 0,
        ippons: ['M']
      });
    });

  });

  describe('buildPlayerMap', () => {
    it('should build a map from competition players', () => {
      const comp = {
        players: [
          { Name: 'Alice', Dojo: 'Dojo A', Seed: 1 },
          { name: 'Bob', dojo: 'Dojo B' }
        ]
      };
      const map = buildPlayerMap(comp);
      // The map carries the full competitor identity (incl. displayName/number)
      // so bracket sides resolved by name show zekken + number as players qualify.
      // bc-pnum: neither fixture player has a real id, so `id` stays "" --
      // buildPlayerMap must never invent one from the name (see the
      // "does not invent an id from the name" test below for why).
      expect(map['Alice']).toEqual({ id: '', name: 'Alice', dojo: 'Dojo A', seed: 1, displayName: '', number: '', numberPrefix: '', source: '', danGrade: '' });
      expect(map['Bob']).toEqual({ id: '', name: 'Bob', dojo: 'Dojo B', seed: 0, displayName: '', number: '', numberPrefix: '', source: '', danGrade: '' });
    });

    it('carries displayName and number into the map (qualifier identity in bracket)', () => {
      const comp = {
        players: [
          { Name: 'Carol', DisplayName: 'CAROL', Dojo: 'Dojo C', Number: 'K3', Seed: 0 },
        ],
      };
      const map = buildPlayerMap(comp);
      expect(map['Carol'].displayName).toBe('CAROL');
      expect(map['Carol'].number).toBe('K3');
    });

    it('preserves UUID id when player has one (camelCase input)', () => {
      const comp = {
        players: [
          { id: 'uuid-aaa', name: 'Alice', dojo: 'Dojo A', seed: 1 },
          { id: 'uuid-bbb', name: 'Bob', dojo: 'Dojo B' }
        ]
      };
      const map = buildPlayerMap(comp);
      expect(map['Alice'].id).toBe('uuid-aaa');
      expect(map['Bob'].id).toBe('uuid-bbb');
    });

    // mp-jvzy: two same-name participants (different dojos) collapse onto one
    // NAME key; last-added wins. An additional id key per participant keeps
    // each one's correct dojo/number, so normalizeMatch can resolve each side
    // by the server's authoritative id and never show the wrong dojo.
    it('keys by participant id so same-name players keep distinct dojo/number', () => {
      const comp = {
        players: [
          { id: 'uuid-kenshikan', name: 'Tanaka Kenji', dojo: 'Kenshikan', number: 'K1' },
          { id: 'uuid-mumeishi', name: 'Tanaka Kenji', dojo: 'Mumeishi', number: 'K2' },
        ],
      };
      const map = buildPlayerMap(comp);
      // Name key collapses to the last-added (Mumeishi).
      expect(map['Tanaka Kenji'].dojo).toBe('Mumeishi');
      // But each id key carries the correct, distinct metadata.
      expect(map['uuid-kenshikan']).toMatchObject({ id: 'uuid-kenshikan', dojo: 'Kenshikan', number: 'K1' });
      expect(map['uuid-mumeishi']).toMatchObject({ id: 'uuid-mumeishi', dojo: 'Mumeishi', number: 'K2' });
    });

    it('normalizeMatch attaches the CORRECT dojo to each same-name side via flat ids', () => {
      const comp = {
        players: [
          { id: 'uuid-kenshikan', name: 'Tanaka Kenji', dojo: 'Kenshikan' },
          { id: 'uuid-mumeishi', name: 'Tanaka Kenji', dojo: 'Mumeishi' },
        ],
      };
      const map = buildPlayerMap(comp);
      const m = normalizeMatch({
        sideA: 'Tanaka Kenji', sideB: 'Tanaka Kenji', winner: 'Tanaka Kenji',
        sideAId: 'uuid-kenshikan', sideBId: 'uuid-mumeishi', winnerId: 'uuid-kenshikan',
        status: 'completed', ipponsA: ['M'], ipponsB: [],
      }, map);
      expect(m.sideA).toMatchObject({ id: 'uuid-kenshikan', dojo: 'Kenshikan' });
      expect(m.sideB).toMatchObject({ id: 'uuid-mumeishi', dojo: 'Mumeishi' });
      expect(m.winner).toMatchObject({ id: 'uuid-kenshikan', dojo: 'Kenshikan' });
    });

    // bc-pnum: `id: norm.id || norm.name` used to invent an id from the
    // display name for a participant with no real UUID. That invented value
    // then rode all the way through resolveSide/normalizeMatch onto the
    // match side object, so downstream "does this side carry an id" checks
    // (LeagueMatrix, enrichPoolMatchWithComp, lineup resolution, etc.) wrongly
    // read an id-less side as id-carrying. An entry without an id now keeps
    // id "" so every consumer can tell the two cases apart.
    it('does NOT invent an id from the name when the player has none', () => {
      const comp = { players: [{ name: 'Carol', dojo: 'Dojo C' }] };
      const map = buildPlayerMap(comp);
      expect(map['Carol'].id).toBe('');
    });

    // Canonical bc-pnum regression case: two participants sharing a display
    // name from different dojos, NEITHER with a real id. Before the fix,
    // both entries collapsed onto id === name (the SAME invented string) for
    // whichever one wins the last-added name-key slot; a name-keyed id-only
    // consumer could then attribute the wrong dojo. After the fix, neither
    // entry carries an id at all, so a downstream id-decides check correctly
    // recognises there is no id to decide with, rather than reading two
    // distinct-but-invented "ids" as if they meant something.
    it('two same-name/different-dojo participants with no real id both keep id ""', () => {
      const comp = {
        players: [
          { name: 'Sato', dojo: 'Dojo A' },
          { name: 'Sato', dojo: 'Dojo B' },
        ],
      };
      const map = buildPlayerMap(comp);
      // Name key collapses to whichever was added last (existing, unrelated
      // behavior); the point under test is that its id is empty, not a name.
      expect(map['Sato'].id).toBe('');
    });
  });

  describe('normalizePlayer', () => {
    it('should normalize Go-style player to frontend shape', () => {
      const p = { Name: 'Alice', Dojo: 'Dojo A', Seed: 2 };
      expect(normalizePlayer(p)).toEqual({
        name: 'Alice',
        displayName: '',
        dojo: 'Dojo A',
        seed: 2,
        number: '',
        source: '',
        danGrade: '',
        metadata: [],
      });
    });

    it('maps Go Metadata[0] → danGrade on PascalCase input and preserves full metadata array', () => {
      const p = { Name: 'Bob', Dojo: 'Suigetsu', Seed: 0, Metadata: ['3d', 'registered'] };
      const norm = normalizePlayer(p);
      expect(norm.danGrade).toBe('3d');
      expect(norm.metadata).toEqual(['3d', 'registered']);
    });

    it('backfills danGrade from metadata[0] on already-camelCase input', () => {
      const p = { name: 'Carol', dojo: 'Yoshinkan', seed: 0, metadata: ['2d'] };
      expect(normalizePlayer(p).danGrade).toBe('2d');
    });

    it('leaves danGrade unchanged when already set on camelCase input', () => {
      const p = { name: 'Dave', dojo: 'Gyokusen', seed: 0, danGrade: '4d' };
      expect(normalizePlayer(p).danGrade).toBe('4d');
    });

    it('returns empty danGrade when no metadata', () => {
      const p = { Name: 'Eve', Dojo: 'Gyokusen', Seed: 0 };
      expect(normalizePlayer(p).danGrade).toBe('');
    });
  });

  // Regression (mp-bmw): Go ships nil slices as JSON null, so an
  // API/import-created competition arrives with courts: null. Render
  // sites across admin (CompCard, AdminCompetition) and viewer read
  // c.courts.join(...) / c.courts.length directly and crash on null.
  // normalizeCompetitionDetail is the single fetch boundary every comp
  // passes through, so normalizing courts here protects all consumers.
  describe('normalizeCompetitionDetail courts normalization', () => {
    it('coerces null courts to []', () => {
      const out = normalizeCompetitionDetail({ id: 'x', name: 'X', courts: null });
      expect(out.courts).toEqual([]);
    });

    it('coerces missing courts to []', () => {
      const out = normalizeCompetitionDetail({ id: 'x', name: 'X' });
      expect(out.courts).toEqual([]);
    });

    it('preserves a populated courts list', () => {
      const out = normalizeCompetitionDetail({ id: 'x', name: 'X', courts: ['A', 'B'] });
      expect(out.courts).toEqual(['A', 'B']);
    });

    it('returns falsy input unchanged (no crash)', () => {
      expect(normalizeCompetitionDetail(null)).toBeNull();
      expect(normalizeCompetitionDetail(undefined)).toBeUndefined();
    });

    // The NESTED record is the shape the operator console actually renders:
    // GET /api/viewer/competitions/:id answers {config, pools, ...} and
    // admin.jsx passes `detail.config` straight to AdminCompetition. Only the
    // top level was normalized, so config.courts stayed null and the claim
    // that no consumer has to guard was false for the one path that matters.
    it('coerces null courts on the nested config record too', () => {
      const out = normalizeCompetitionDetail({ config: { id: 'x', name: 'X', courts: null }, pools: [] });
      expect(out.config.courts).toEqual([]);
    });

    it('preserves a populated nested courts list and the rest of config', () => {
      const out = normalizeCompetitionDetail({ config: { id: 'x', name: 'X', courts: ['A', 'B'], format: 'mixed' } });
      expect(out.config.courts).toEqual(['A', 'B']);
      expect(out.config.format).toBe('mixed');
    });
  });

  // bc-qual LP-5a: ExtraQualifiers carries `json:"extraQualifiers,omitempty"`
  // on the Go side, so the default/standard value ("") is DROPPED from the
  // wire entirely rather than sent as "". Same round-trip contract as
  // courts (absent -> a defined default), same single fetch boundary.
  describe('normalizeCompetitionDetail extraQualifiers normalization', () => {
    it('defaults a missing top-level extraQualifiers to ""', () => {
      const out = normalizeCompetitionDetail({ id: 'x', name: 'X' });
      expect(out.extraQualifiers).toBe('');
    });

    it('preserves a non-standard top-level extraQualifiers value', () => {
      const out = normalizeCompetitionDetail({ id: 'x', name: 'X', extraQualifiers: 'larger-pools' });
      expect(out.extraQualifiers).toBe('larger-pools');
    });

    it('defaults a missing nested config.extraQualifiers to ""', () => {
      const out = normalizeCompetitionDetail({ config: { id: 'x', name: 'X' }, pools: [] });
      expect(out.config.extraQualifiers).toBe('');
    });

    it('preserves a non-standard nested config.extraQualifiers value', () => {
      const out = normalizeCompetitionDetail({ config: { id: 'x', name: 'X', extraQualifiers: 'fill-bracket' } });
      expect(out.config.extraQualifiers).toBe('fill-bracket');
    });

    // bc-fbtb: the payload's poolQualifiers map (pool name -> places that send a
    // qualifier) lands on each pool as `qualifiers`, which is what
    // qualifiersForPool reads.
    it('puts each pool\'s server-counted qualifiers on the pool', () => {
      const out = normalizeCompetitionDetail({
        config: { id: 'x', name: 'X' },
        pools: [{ poolName: 'Pool A', players: [] }, { poolName: 'Pool B', players: [] }],
        poolQualifiers: { 'Pool A': 1, 'Pool B': 2 },
      });
      expect(out.pools.map(p => p.qualifiers)).toEqual([1, 2]);
    });

    it('leaves qualifiers unset when the payload carries no poolQualifiers', () => {
      const out = normalizeCompetitionDetail({ config: { id: 'x', name: 'X' }, pools: [{ poolName: 'Pool A', players: [] }] });
      expect(out.pools[0].qualifiers).toBeUndefined();
    });

    it('returns falsy input unchanged (no crash)', () => {
      expect(normalizeCompetitionDetail(null)).toBeNull();
      expect(normalizeCompetitionDetail(undefined)).toBeUndefined();
    });
  });

  describe('API object', () => {

    it('fetchTournament should throw on error', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ error: 'internal error' })
      });
      await expect(API.fetchTournament()).rejects.toThrow('internal error');
    });

    it('fetchTournament should return data on success', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ name: 'London Cup' })
      });
      const data = await API.fetchTournament();
      expect(data.name).toBe('London Cup');
    });

    it('fetchTournament should return null on 404 (older-server bootstrap state)', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({ error: 'not found' })
      });
      expect(await API.fetchTournament()).toBeNull();
    });

    it('fetchTournament should return null on a 200 null body (newer-server bootstrap state)', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => null
      });
      expect(await API.fetchTournament()).toBeNull();
    });

    it('startCompetition should normalize result', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ id: 'c1', pools: [] })
      });
      const data = await API.startCompetition('c1', 'pw');
      expect(data.id).toBe('c1');
      expect(data.pools).toEqual([]);
    });    // bc-evts: a Finish is the outbox's; its refusal comes through `settled`
    // (a 403 is retried there as a server state, so a 400 refuses here).
    it('recordScore settles with the default message if json fails', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 400,
          json: async () => { throw new Error('parse error'); }
        });        await expect((await API.recordScore('c1', 'm1', {}, 'pw')).settled).rejects.toThrow('Failed to record score');
        warn.mockRestore();
      });

    // bc-evts M5: an entry of the match's outbox, answered at once (pending);
    // the server's answer, or its refusal, comes through `settled`.
    describe('moveMatchCourt', () => {
      afterEach(() => { API.clearQueue(); });

      it('PUTs to the correct endpoint with court in body', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
        const result = await API.moveMatchCourt('comp1', 'match42', 'B', 'secret');
        expect(result.pending).toBe(true);
        await result.settled;
        const [url, opts] = global.fetch.mock.calls.find(([u]) => String(u).endsWith('/court'));
        expect(url).toBe('/api/competitions/comp1/matches/match42/court');
        expect(opts.method).toBe('PUT');
        expect(opts.headers).toEqual(expect.objectContaining({
          'Content-Type': 'application/json',
          'X-Tournament-Password': 'secret',
        }));
        expect(JSON.parse(opts.body).court).toBe('B');
      });

      it('settles as a rejection with the server error message', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        global.fetch = vi.fn().mockResolvedValue({
          ok: false, status: 400,
          json: async () => ({ error: 'court not found' }),
        });
        const result = await API.moveMatchCourt('c1', 'm1', 'Z', 'pw', { onRefusal: () => true });
        await expect(result.settled).rejects.toThrow('court not found');
        warn.mockRestore();
      });

      it('settles with the default message if the refusal has no body', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        global.fetch = vi.fn().mockResolvedValue({
          ok: false, status: 400,
          json: async () => { throw new Error(); },
        });
        const result = await API.moveMatchCourt('c1', 'm1', 'X', 'pw', { onRefusal: () => true });
        await expect(result.settled).rejects.toThrow('Failed to move match court');
        warn.mockRestore();
      });
    });

    // mp-gmcg: remove a kachinuki bout appended by mistake. Pins the DELETE
    // endpoint + auth header and the { result } envelope unwrap.
    describe('removeKachinukiBout', () => {
      it('DELETEs the kachinuki-bout endpoint and unwraps the result', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ result: { id: 'm1', subResults: [{ position: 1 }] } }),
        });
        const result = await (await API.removeKachinukiBout('comp1', 'm1', 'secret')).settled;
        expect(result).toEqual({ id: 'm1', subResults: [{ position: 1 }] });
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/competitions/comp1/matches/m1/kachinuki-bout',
          expect.objectContaining({
            method: 'DELETE',
            headers: expect.objectContaining({ 'X-Tournament-Password': 'secret' }),
          })
        );
      });

      it('throws the server error message on a 409', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'no unscored bout to remove; only an empty appended bout can be removed' }),
        });        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect((await API.removeKachinukiBout('c1', 'm1', 'pw')).settled)
          .rejects.toThrow('no unscored bout to remove');
        warn.mockRestore();
      });
    });

    // mp-a7y: pins the invalidate endpoint URL + auth header so a
    // future refactor can't silently re-route the call. The handler
    // is gated on admin password (internal/mobileapp/handlers_competition.go);
    // missing the X-Tournament-Password header would 401 with the
    // status-flip never reaching disk.
    describe('invalidateCompetition', () => {
      it('POSTs to /api/competitions/{id}/invalidate with password header and returns the updated competition JSON', async () => {
        const updated = { id: 'comp-abc', status: 'invalid', name: 'Test Comp' };
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => updated });
        const result = await API.invalidateCompetition('comp-abc', 'secret');
        // Returns the parsed payload (not a bare `true`) so callers can
        // apply the updated competition to local state without waiting
        // for the SSE refresh to land.
        expect(result).toEqual(updated);
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/competitions/comp-abc/invalidate',
          expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({
              'X-Tournament-Password': 'secret',
            }),
          })
        );
      });

      it('throws with server error message on failure', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'only in-progress competitions can be invalidated' }),
        });
        await expect(API.invalidateCompetition('c1', 'pw'))
          .rejects.toThrow('only in-progress competitions can be invalidated');
      });

      it('throws default message if json parse fails', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => { throw new Error(); },
        });
        await expect(API.invalidateCompetition('c1', 'pw'))
          .rejects.toThrow('Failed to invalidate competition');
      });
    });

    // Regression tests for the empty-body bug: handlers such as
    // override-rank and reset-overrides return `c.Status`
    // with no body. The JS client used to call `return res.json()` on
    // success, which per the Fetch spec rejects with SyntaxError on an
    // empty body; surfacing to the user as alert("Failed: Unexpected
    // end of JSON input") right after a *successful* save. The fix is
    // `return true;`, verified here by mocking a response with no .json
    // method (any call to it would throw, which the test would see).
    // bc-evts stage 3 review 11, Y7: a chusen's order is the outbox's, as every
    // write is ("ALL goes to the outbox ... but never blocks the UI"): the
    // door answers pending at once, `settled` carries the server's answer or
    // its refusal, and the empty-body success of older servers still reads as
    // done (the body is never parsed into an error).
    describe('overridePoolRanks (an outbox entry)', () => {
      const order = [{ playerId: 'id-alice', rank: 2 }, { playerId: 'id-bob', rank: 1 }];
      const sent = () => global.fetch.mock.calls.filter(([u]) => String(u).includes('/override-rank'));
      // Each case starts from an empty outbox: an entry an earlier case left
      // out (a request that never answers) holds its base's later ones.
      beforeEach(() => { API.clearQueue(); });

      it('answers pending at once, before the server has answered', async () => {
        const held = [];
        global.fetch = vi.fn(() => new Promise((resolve) => { held.push(resolve); }));
        const res = await API.overridePoolRanks('c1', 'p1', order, 'pw');
        expect(res).toMatchObject({ applied: true, pending: true });
        expect(typeof res.key).toBe('string');
        // Answered only now, so no request of this case is left out.
        for (let i = 0; i < 5 && held.length > 0; i++) {
          for (const r of held.splice(0)) r({ ok: true, status: 200, json: async () => ({}) });
          await res.settled.catch(() => {});
        }
      });

      it('settles on 200 with no body', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
        });
        await expect((await API.overridePoolRanks('c1', 'p1', order, 'pw')).settled).resolves.toBeTruthy();
      });

      it('rejects settled with the server error message on 400', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 400,
          json: async () => ({ error: 'rank must be a positive integer ≤ 1000' }),
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await expect((await API.overridePoolRanks('c1', 'p1', [{ playerId: 'id-alice', rank: 2000 }], 'pw')).settled)
          .rejects.toThrow('rank must be a positive integer ≤ 1000');
        warn.mockRestore();
      });

      // The whole order goes in ONE request, as the group form ({ranks}),
      // so the server answers for the final order only. playerId is REQUIRED
      // server-side (operator ruling bc-pnum: a pool member is resolved by id
      // only), and neither a name nor a dojo is sent: the server never reads
      // them.
      it('PUTs the whole order as one ranks body', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
        await (await API.overridePoolRanks('comp1', 'pool-A', order, 'secret')).settled;
        expect(sent()).toHaveLength(1);
        const [url, opts] = sent()[0];
        expect(url).toBe('/api/competitions/comp1/pools/pool-A/override-rank');
        expect(opts).toMatchObject({ method: 'PUT', headers: expect.objectContaining({ 'Content-Type': 'application/json', 'X-Tournament-Password': 'secret' }) });
        const body = JSON.parse(opts.body);
        expect(body.ranks).toEqual(order);
        expect(body).not.toHaveProperty('forceDownstreamReopen');
      });

      // An order that moves a qualifier out of a knockout match already
      // fought is refused like a pool correction. The refusal must reach the
      // caller as the structured error attemptScoreWrite reads (marked as a
      // ranking for the dialog copy), and the confirmed retry must carry the
      // confirmation; the terminal running refusal keeps its operator copy.
      it('parses a downstream refusal and forwards the confirmation', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({
            error: 'downstream_knockout_played', matchId: '', blockingMatchId: 'm9',
            blockingMatches: [{ id: 'm9', number: 9 }], displaced: 'Alpha',
            qualifierChange: [{ pool: 'Pool A', rank: 1, place: '1st', from: { name: 'Alpha' }, to: { name: 'Beta' } }],
          }),
        });
        const err = await (await API.overridePoolRanks('c1', 'Pool A', order, 'pw', false, { onRefusal: () => true })).settled.catch((e) => e);
        expect(err.downstreamKnockoutPlayed).toMatchObject({ ranking: true, blockingMatchId: 'm9' });
        expect(err.downstreamKnockoutPlayed.qualifierChange).toHaveLength(1);

        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({ error: 'downstream_knockout_running', matchId: '', runningMatches: [{ id: 'm9', number: 9 }] }),
        });
        await expect((await API.overridePoolRanks('c1', 'Pool A', order, 'pw', true, { onRefusal: () => true })).settled)
          .rejects.toThrow('Match 9 is being fought now. Finish it or send it back to the queue, then save this correction again.');
        expect(JSON.parse(sent()[0][1].body)).toMatchObject({ ranks: order, forceDownstreamReopen: true });
        warn.mockRestore();
      });
    });


    // T190–T193 (US13; FR-050a / FR-050d / FR-050e): Swiss endpoint
    // wrappers. The generate-round call carries auth and returns the
    // new round payload; the 409 / round_incomplete contract carries
    // structured fields (code, round) that the helper must propagate
    // on the Error object so the admin UI can branch on them.
    describe('swissGenerateRound', () => {
      it('POSTs to the correct endpoint with auth header', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 201,
          json: async () => ({ round: 2, matches: [], swissCurrentRound: 2 }),
        });
        const r = await API.swissGenerateRound('c1', 'secret');
        expect(r.round).toBe(2);
        expect(r.swissCurrentRound).toBe(2);
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/competitions/c1/swiss/generate-round',
          expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({ 'X-Tournament-Password': 'secret' }),
          })
        );
      });

      it('propagates 409 round_incomplete with code on the thrown Error', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({ error: 'round 2 not yet completed', code: 'round_incomplete', round: 2 }),
        });
        try {
          await API.swissGenerateRound('c1', 'pw');
          throw new Error('should have rejected');
        } catch (e) {
          // The admin section checks `e.code === "round_incomplete"`
          // to surface the friendly inline error. Pin the field
          // propagation so a refactor can't silently drop it.
          expect(e.message).toMatch(/round 2 not yet completed/);
          expect(e.code).toBe('round_incomplete');
          expect(e.round).toBe(2);
        }
      });

      it('throws default message when server gives no error body', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          json: async () => { throw new Error('parse'); },
        });
        await expect(API.swissGenerateRound('c1', 'pw'))
          .rejects.toThrow('Failed to generate Swiss round');
      });
    });

    describe('swissStandings', () => {
      it('GETs the standings without auth (public endpoint)', async () => {
        const sample = [{ player: { name: 'Alice' }, wins: 3, losses: 1, draws: 0 }];
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => sample,
        });
        const r = await API.swissStandings('c1');
        expect(r).toEqual(sample);
        // No password header on the public endpoint; pin the call
        // shape so a refactor doesn't accidentally make it admin-only. A
        // public page holding no reveal key sends no credential (bc-hnam).
        expect(global.fetch).toHaveBeenCalledWith('/api/competitions/c1/swiss/standings', { headers: {} });
      });

      it('throws with server message on error', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          json: async () => ({ error: 'competition not found' }),
        });
        await expect(API.swissStandings('c1')).rejects.toThrow('competition not found');
      });
    });

    describe('leagueStandings', () => {
      it('GETs the standings without auth (public endpoint)', async () => {
        const sample = [{ player: { name: 'Alice' }, wins: 3, losses: 1, draws: 0, rank: 1 }];
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => sample,
        });
        const r = await API.leagueStandings('c1');
        expect(r).toEqual(sample);
        // No password header on the public endpoint; pin the call shape so a
        // refactor doesn't accidentally make it admin-only. A public page
        // holding no reveal key sends no credential (bc-hnam).
        expect(global.fetch).toHaveBeenCalledWith('/api/competitions/c1/league/standings', { headers: {} });
      });

      it('throws with server message on error', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          json: async () => ({ error: 'competition not found' }),
        });
        await expect(API.leagueStandings('c1')).rejects.toThrow('competition not found');
      });

      it('throws a generic message when the error body is unparsable', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          json: async () => { throw new Error('not json'); },
        });
        await expect(API.leagueStandings('c1')).rejects.toThrow('Failed to load league standings');
      });
    });

    // POST /api/tournament; bootstrap. In file mode the call is
    // unauthenticated (the AuthMiddleware uninitialized branch lets
    // it through). In locked mode the server requires the env-var
    // password and the SPA passes it via the new optional second
    // arg, which the client attaches as X-Tournament-Password.
    describe('createTournament', () => {
      it('omits X-Tournament-Password when authPassword is undefined (file-mode bootstrap)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ name: 'X' }),
        });
        await API.createTournament({ name: 'X' });
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.method).toBe('POST');
        expect(opts.headers['Content-Type']).toBe('application/json');
        expect(opts.headers['X-Tournament-Password']).toBeUndefined();
      });

      it('attaches X-Tournament-Password when authPassword is supplied (locked-mode bootstrap)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ name: 'X' }),
        });
        await API.createTournament({ name: 'X' }, 'kotai-A');
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.headers['X-Tournament-Password']).toBe('kotai-A');
      });

      it('falsy authPassword does not attach the header (avoid accidental empty string)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ name: 'X' }),
        });
        await API.createTournament({ name: 'X' }, '');
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.headers['X-Tournament-Password']).toBeUndefined();
      });

      it('throws with server message on error', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 401,
          json: async () => ({ error: 'invalid admin password' }),
        });
        await expect(API.createTournament({ name: 'X' }, 'wrong')).rejects.toThrow('invalid admin password');
      });
    });

    // GET /api/auth-config; public endpoint reporting the active
    // auth mode (file vs locked). The SPA reads it on App() mount to
    // decide whether to show the "Forgot password?" link in AuthModal
    // and whether the /reset page renders a form vs an
    // operator-disabled message. Failing-open (default to file +
    // reset-enabled) on transport errors is intentional; never let a
    // transient 5xx hide the recovery path from operators who need it.
    describe('fetchAuthConfig', () => {
      it('returns the parsed config on success', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ mode: 'locked', resetEnabled: false }),
        });
        await expect(API.fetchAuthConfig()).resolves.toEqual({
          mode: 'locked',
          resetEnabled: false,
        });
        expect(global.fetch).toHaveBeenCalledWith('/api/auth-config', expect.objectContaining({ signal: expect.any(AbortSignal) }));
      });

      it('gives up on a link that drops packets, unanswered, at the deadline every request has', async () => {
        vi.useFakeTimers();
        try {
          global.fetch = vi.fn((_url, { signal } = {}) => new Promise((_resolve, reject) => {
            if (signal) signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }));
          const answered = vi.fn();
          API.fetchAuthConfig().then(answered);
          await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
          expect(answered).toHaveBeenCalledWith({ mode: 'file', resetEnabled: true, unanswered: true });
          // The link may only be slow: the next request waits longer.
          expect(requestDeadlineMs()).toBe(2 * FETCH_TIMEOUT_MS);
        } finally {
          vi.useRealTimers();
        }
      });

      it('waits out a link whose round trip is longer than the first deadline', async () => {
        vi.useFakeTimers();
        try {
          noteRequestTimedOut(FETCH_TIMEOUT_MS);
          global.fetch = vi.fn((_url, { signal }) => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ mode: 'locked', resetEnabled: false }) }), 15000);
          }));
          const answered = vi.fn();
          API.fetchAuthConfig().then(answered);
          await vi.advanceTimersByTimeAsync(15000);
          expect(answered).toHaveBeenCalledWith({ mode: 'locked', resetEnabled: false });
          // Learned from: twice its round trip.
          expect(requestDeadlineMs()).toBeGreaterThan(2 * FETCH_TIMEOUT_MS);
        } finally {
          vi.useRealTimers();
        }
      });

      it('takes an answer it cannot read as no answer', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError('not JSON'); } });
        await expect(API.fetchAuthConfig()).resolves.toEqual({ mode: 'file', resetEnabled: true, unanswered: true });
      });

      it('fails open on non-2xx (defaults to file + reset-enabled)', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          json: async () => ({ error: 'oops' }),
        });
        await expect(API.fetchAuthConfig()).resolves.toEqual({
          mode: 'file',
          resetEnabled: true,
          unanswered: true,
        });
      });
    });

    // POST /api/tournament/reset; the unauth'd password-recovery
    // endpoint. The client must:
    //   - send the new password in a JSON body
    //   - return true on a 204 success (no res.json(); same empty-body
    //     pattern as overridePoolRanks above)
    //   - throw an Error whose .status is the HTTP status, so the
    //     ResetPasswordForm can branch on 404 ("disabled by operator")
    //     vs other errors.
    describe('resetPassword', () => {
      it('POSTs JSON {password} to /api/tournament/reset', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 204 });
        await API.resetPassword('newpw');
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/tournament/reset',
          expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({
              'Content-Type': 'application/json',
            }),
            body: JSON.stringify({ password: 'newpw' }),
          }),
        );
      });

      it('does NOT send an X-Tournament-Password header', async () => {
        // The whole point of /reset is that the caller doesn't know
        // the current password. Sending the header anyway would be
        // harmless server-side but would obscure intent and trip a
        // future security scanner that flagged the header on the
        // public endpoint.
        global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 204 });
        await API.resetPassword('newpw');
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.headers['X-Tournament-Password']).toBeUndefined();
      });

      it('resolves to true on 204 No Content', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, status: 204 });
        await expect(API.resetPassword('newpw')).resolves.toBe(true);
      });

      it('does not call res.json() on the success path', async () => {
        // Empty 204 body; any call to .json() would throw
        // SyntaxError per the Fetch spec. Mirrors the
        // overridePoolRanks regression coverage above.
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          status: 204,
          json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
        });
        await expect(API.resetPassword('newpw')).resolves.toBe(true);
      });

      it('throws an Error with the server-reported message on failure', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 400,
          json: async () => ({ error: 'password is required' }),
        });
        await expect(API.resetPassword('')).rejects.toThrow('password is required');
      });

      it('propagates HTTP status on the thrown Error so the UI can branch on 404', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          json: async () => ({ error: 'reset disabled' }),
        });
        try {
          await API.resetPassword('whatever');
          throw new Error('should have rejected');
        } catch (e) {
          expect(e.status).toBe(404);
          expect(e.message).toBe('reset disabled');
        }
      });

      it('carries the server refusal code on the thrown Error', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 403,
          json: async () => ({
            error: 'Reset the password on the machine running the server.',
            code: 'reset_local_only',
          }),
        });
        try {
          await API.resetPassword('whatever');
          throw new Error('should have rejected');
        } catch (e) {
          expect(e.status).toBe(403);
          expect(e.code).toBe('reset_local_only');
        }
      });

      it('throws with default message if response json parse fails', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          json: async () => { throw new Error('parse error'); },
        });
        await expect(API.resetPassword('newpw')).rejects.toThrow('Failed to reset password');
      });
    });

    describe('estimateCompetitionSchedule', () => {
      it('GETs /api/competitions/:id/schedule/estimate', async () => {
        const payload = { totalDurationMinutes: 120, perCourtMinutes: [60, 60], ceremonyMinutes: 30 };
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => payload });
        const result = await API.estimateCompetitionSchedule('comp-abc', 'pw');
        expect(result).toEqual(payload);
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/competitions/comp-abc/schedule/estimate',
          expect.objectContaining({
            headers: expect.objectContaining({ 'X-Tournament-Password': 'pw' }),
          })
        );
      });

      it('sends X-Tournament-Password header', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ totalDurationMinutes: 90, perCourtMinutes: [90], ceremonyMinutes: 0 }),
        });
        await API.estimateCompetitionSchedule('c1', 'secret-pw');
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.headers['X-Tournament-Password']).toBe('secret-pw');
      });

      it('forwards AbortSignal to fetch', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ totalDurationMinutes: 45, perCourtMinutes: [45], ceremonyMinutes: 0 }),
        });
        const controller = new AbortController();
        await API.estimateCompetitionSchedule('c1', 'pw', controller.signal);
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.signal).toBe(controller.signal);
      });

      it('throws with server error message on non-ok response', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'competition not found' }),
        });
        await expect(API.estimateCompetitionSchedule('bad-id', 'pw'))
          .rejects.toThrow('competition not found');
      });

      it('throws default message if json parse fails on error response', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => { throw new Error('parse error'); },
        });
        await expect(API.estimateCompetitionSchedule('c1', 'pw'))
          .rejects.toThrow('Failed to estimate schedule');
      });
    });

    describe('getScheduleClashes', () => {
      it('GETs /api/competitions/:id/schedule/clashes and returns the clash array', async () => {
        const payload = [
          { otherCompId: 'b', otherCompName: 'Bravo', date: '01-07-2026', sharedCourts: ['A'], overlapStart: '09:15', overlapEnd: '09:30' },
        ];
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => payload });
        const result = await API.getScheduleClashes('comp-abc', 'pw');
        expect(result).toEqual(payload);
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/competitions/comp-abc/schedule/clashes',
          expect.objectContaining({
            headers: expect.objectContaining({ 'X-Tournament-Password': 'pw' }),
          })
        );
      });

      it('returns an empty array when there are no clashes', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
        const result = await API.getScheduleClashes('c1', 'pw');
        expect(result).toEqual([]);
      });

      it('sends X-Tournament-Password header', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
        await API.getScheduleClashes('c1', 'secret-pw');
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.headers['X-Tournament-Password']).toBe('secret-pw');
      });

      it('forwards AbortSignal to fetch', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
        const controller = new AbortController();
        await API.getScheduleClashes('c1', 'pw', controller.signal);
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.signal).toBe(controller.signal);
      });

      it('throws with server error message on non-ok response', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'competition not found' }),
        });
        await expect(API.getScheduleClashes('bad-id', 'pw'))
          .rejects.toThrow('competition not found');
      });

      it('throws default message if json parse fails on error response', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => { throw new Error('parse error'); },
        });
        await expect(API.getScheduleClashes('c1', 'pw'))
          .rejects.toThrow('Failed to check schedule clashes');
      });
    });

    describe('fetchCalendar', () => {
      it('calls /api/schedule/calendar with the password header and abort signal, returning parsed body', async () => {
        const payload = { days: [], unplaced: [] };
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => payload,
        });
        const controller = new AbortController();
        const result = await API.fetchCalendar('secret-pw', controller.signal);
        expect(result).toEqual(payload);
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/schedule/calendar',
          {
            headers: { 'X-Tournament-Password': 'secret-pw' },
            signal: controller.signal,
          }
        );
      });

      it('rejects with the server error sentence on a non-2xx response', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'Calendar unavailable' }),
        });
        await expect(API.fetchCalendar('pw'))
          .rejects.toThrow('Calendar unavailable');
      });

      it('rejects with fallback sentence on non-2xx with unparseable JSON', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => { throw new Error('parse error'); },
        });
        await expect(API.fetchCalendar('pw'))
          .rejects.toThrow('Failed to load the calendar');
      });
    });

    describe('the public calendar', () => {
      it('reads /api/viewer/calendar', async () => {
        const payload = { available: true, days: [], courts: [], competitions: [] };
        global.fetch = vi.fn().mockResolvedValue({ ok: true, headers: new Headers(), json: async () => payload });
        expect(await API.fetchViewerCalendar()).toEqual(payload);
        expect(global.fetch.mock.calls[0][0]).toBe('/api/viewer/calendar');
      });

      it('rejects when the read is refused', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, headers: new Headers(), json: async () => ({ error: 'internal error' }) });
        await expect(API.fetchViewerCalendar()).rejects.toThrow();
      });

      it.each([
        ['publishCalendar', 'publish-calendar', true],
        ['unpublishCalendar', 'unpublish-calendar', false],
      ])('%s posts with the password and answers the stored state', async (fn, route, calendarPublished) => {
        global.fetch = vi.fn().mockResolvedValue({ ok: true, headers: new Headers(), json: async () => ({ calendarPublished }) });
        expect(await API[fn]('secret-pw')).toEqual({ calendarPublished });
        const [url, init] = global.fetch.mock.calls[0];
        expect(url).toBe(`/api/tournament/${route}`);
        expect(init.method).toBe('POST');
        expect(init.body).toBeUndefined();
        expect(init.headers['X-Tournament-Password']).toBe('secret-pw');
      });

      it('a refused publish throws the server sentence, or its own', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: false, headers: new Headers(), json: async () => ({ error: 'Not now' }) });
        await expect(API.publishCalendar('pw')).rejects.toThrow('Not now');
        global.fetch = vi.fn().mockResolvedValue({ ok: false, headers: new Headers(), json: async () => { throw new Error('x'); } });
        await expect(API.unpublishCalendar('pw')).rejects.toThrow('The calendar was not unpublished');
      });
    });

    describe('previewMove', () => {
      it('calls /api/schedule/calendar/preview with query params and password header', async () => {
        const payload = { ok: true };
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => payload,
        });
        const controller = new AbortController();
        const result = await API.previewMove({
          competitionId: 'c1',
          date: '2026-11-05',
          startTime: '10:00',
          courts: ['B', 'C'],
        }, 'secret-pw', controller.signal);

        expect(result).toEqual(payload);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        const [url, opts] = global.fetch.mock.calls[0];
        const parsed = new URL(url, 'http://x');
        expect(parsed.pathname).toBe('/api/schedule/calendar/preview');
        expect(parsed.searchParams.get('competitionId')).toBe('c1');
        expect(parsed.searchParams.get('date')).toBe('2026-11-05');
        expect(parsed.searchParams.get('startTime')).toBe('10:00');
        expect(parsed.searchParams.get('courts') === 'B,C').toBe(true);
        expect(opts.headers['X-Tournament-Password']).toBe('secret-pw');
        expect(opts.signal).toBe(controller.signal);
      });

      it('omits empty, null, or undefined fields and empty courts array', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ ok: true }),
        });

        await API.previewMove({
          competitionId: 'c1',
          date: '',
          startTime: null,
          courts: [],
        }, 'pw');

        const [url] = global.fetch.mock.calls[0];
        const parsed = new URL(url, 'http://x');
        expect(parsed.pathname).toBe('/api/schedule/calendar/preview');
        expect(parsed.searchParams.get('competitionId')).toBe('c1');
        expect(parsed.searchParams.has('date')).toBe(false);
        expect(parsed.searchParams.has('startTime')).toBe(false);
        expect(parsed.searchParams.has('courts')).toBe(false);
      });

      it('rejects with the server error sentence on a non-2xx response', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'Invalid time slot' }),
        });

        await expect(API.previewMove({ competitionId: 'c1' }, 'pw'))
          .rejects.toThrow('Invalid time slot');
      });

      it('rejects with fallback sentence on non-2xx with unparseable JSON', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => { throw new Error('parse error'); },
        });

        await expect(API.previewMove({ competitionId: 'c1' }, 'pw'))
          .rejects.toThrow('Failed to preview the move');
      });
    });

    describe('draftKnockout', () => {
      it('asks with the shape, the seed ranks and the shiaijo as a count', async () => {
        const payload = { participants: 34, choices: [] };
        global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => payload });
        const answer = await API.draftKnockout({
          participants: 34, seeds: '1,2', kind: 'individual', teamSize: 0, poolSize: 3,
          poolSizeMode: 'min', poolWinners: 1, roundRobin: true, twoThirdPlaces: true,
          naginata: false, courts: ['A', 'B'],
        }, 'pw');
        expect(answer).toEqual(payload);
        const [url, init] = global.fetch.mock.calls[0];
        expect(url.split('?')[0]).toBe('/api/schedule/draft-knockout');
        expect(Object.fromEntries(new URLSearchParams(url.split('?')[1]))).toEqual({
          participants: '34', seeds: '1,2', kind: 'individual', teamSize: '0', poolSize: '3',
          poolSizeMode: 'min', poolWinners: '1', roundRobin: 'true', twoThirdPlaces: 'true',
          naginata: 'false', courts: '2',
        });
        expect(init.headers['X-Tournament-Password']).toBe('pw');
      });

      it('throws the sentence the server refused with', async () => {
        global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'There are more seeds than participants.' }) });
        await expect(API.draftKnockout({ participants: 1, seeds: '1,2' }, 'pw')).rejects.toThrow('There are more seeds than participants.');
      });
    });

    describe('estimateDraft', () => {
      it('GETs /api/schedule/draft-estimate with shape params as strings and returns the payload', async () => {
        const payload = { totalDurationMinutes: 120, perCourtMinutes: [120], ceremonyMinutes: 0 };
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => payload,
        });
        const shape = {
          format: 'pools',
          participants: 16,
          kind: 'individual',
          teamSize: 5,
          teamMatchType: 'points',
          poolSize: 3,
          poolSizeMode: 'exact',
          poolWinners: 2,
          roundRobin: false,
          extraQualifiers: 4,
          twoThirdPlaces: true,
          naginata: true,
          swissRounds: 3,
          poolMatchDurationSeconds: 180,
          knockoutMatchDurationSeconds: 240,
          startTime: '09:00',
          date: '2026-11-04',
        };
        const result = await API.estimateDraft(shape, 'pw');
        expect(result).toEqual(payload);
        const [url] = global.fetch.mock.calls[0];
        expect(url).toMatch(/^\/api\/schedule\/draft-estimate\?/);
        const params = new URLSearchParams(url.split('?')[1]);
        expect(params.get('format')).toBe('pools');
        expect(params.get('participants')).toBe('16');
        expect(params.get('kind')).toBe('individual');
        expect(params.get('teamSize')).toBe('5');
        expect(params.get('teamMatchType')).toBe('points');
        expect(params.get('poolSize')).toBe('3');
        expect(params.get('poolSizeMode')).toBe('exact');
        expect(params.get('poolWinners')).toBe('2');
        expect(params.get('roundRobin')).toBe('false');
        expect(params.get('extraQualifiers')).toBe('4');
        expect(params.get('twoThirdPlaces')).toBe('true');
        expect(params.get('naginata')).toBe('true');
        expect(params.get('swissRounds')).toBe('3');
        expect(params.get('poolMatchDurationSeconds')).toBe('180');
        expect(params.get('knockoutMatchDurationSeconds')).toBe('240');
        expect(params.get('startTime')).toBe('09:00');
        expect(params.get('date')).toBe('2026-11-04');
      });

      it('skips undefined, null, empty string, and NaN values but keeps 0', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ totalDurationMinutes: 60 }),
        });
        await API.estimateDraft({
          format: undefined,
          kind: null,
          startTime: '',
          participants: NaN,
          extraQualifiers: 0,
        }, 'pw');
        const [url] = global.fetch.mock.calls[0];
        const params = new URLSearchParams(url.split('?')[1]);
        expect(params.has('format')).toBe(false);
        expect(params.has('kind')).toBe(false);
        expect(params.has('startTime')).toBe(false);
        expect(params.has('participants')).toBe(false);
        expect(params.has('extraQualifiers')).toBe(true);
        expect(params.get('extraQualifiers')).toBe('0');
      });

      it('handles courts array, number, and empty or zero values while omitting courtLabels', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ totalDurationMinutes: 60 }),
        });

        await API.estimateDraft({ courts: ['A', 'B', 'C'], courtLabels: ['A', 'B', 'C'] }, 'pw');
        const [url1] = global.fetch.mock.calls[0];
        const params1 = new URLSearchParams(url1.split('?')[1]);
        expect(params1.get('courts')).toBe('3');
        expect(params1.has('courtLabels')).toBe(false);
        expect(url1).not.toContain('courtLabels');
        expect(url1).not.toContain('A');
        expect(url1).not.toContain('B');
        expect(url1).not.toContain('C');

        await API.estimateDraft({ courts: 2 }, 'pw');
        const [url2] = global.fetch.mock.calls[1];
        const params2 = new URLSearchParams(url2.split('?')[1]);
        expect(params2.get('courts')).toBe('2');

        await API.estimateDraft({ courts: 0 }, 'pw');
        const [url3] = global.fetch.mock.calls[2];
        const params3 = new URLSearchParams(url3.includes('?') ? url3.split('?')[1] : '');
        expect(params3.has('courts')).toBe(false);

        await API.estimateDraft({ courts: [] }, 'pw');
        const [url4] = global.fetch.mock.calls[3];
        const params4 = new URLSearchParams(url4.includes('?') ? url4.split('?')[1] : '');
        expect(params4.has('courts')).toBe(false);

        await API.estimateDraft({ courts: undefined }, 'pw');
        const [url5] = global.fetch.mock.calls[4];
        const params5 = new URLSearchParams(url5.includes('?') ? url5.split('?')[1] : '');
        expect(params5.has('courts')).toBe(false);
      });

      it('sends the X-Tournament-Password header', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ totalDurationMinutes: 90 }),
        });
        await API.estimateDraft({ format: 'pools' }, 'secret-pw');
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.headers['X-Tournament-Password']).toBe('secret-pw');
      });

      it('forwards the AbortSignal to fetch', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ totalDurationMinutes: 45 }),
        });
        const controller = new AbortController();
        await API.estimateDraft({ format: 'pools' }, 'pw', controller.signal);
        const [, opts] = global.fetch.mock.calls[0];
        expect(opts.signal).toBe(controller.signal);
      });

      it('rejects with the server error sentence on a non-ok response', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => ({ error: 'Add a start time' }),
        });
        await expect(API.estimateDraft({}, 'pw'))
          .rejects.toThrow('Add a start time');
      });

      it('rejects with the Add competition form\'s sentence when the error body is not JSON', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          json: async () => { throw new Error('parse error'); },
        });
        await expect(API.estimateDraft({}, 'pw'))
          .rejects.toThrow('Could not work out an estimate right now.');
      });
    });

    describe('buildPlayerMetadata', () => {
      it('returns [grade, ...rest] when grade is present', () => {
        expect(buildPlayerMetadata('3 Dan', ['3 Dan', 'registered'])).toEqual(['3 Dan', 'registered']);
        expect(buildPlayerMetadata('2 Dan', [])).toEqual(['2 Dan']);
      });
      it('returns ["", ...rest] when grade is empty but slot 1+ exists', () => {
        expect(buildPlayerMetadata('', ['old', 'registered'])).toEqual(['', 'registered']);
      });
      it('returns undefined when both grade and slot 1+ are absent', () => {
        expect(buildPlayerMetadata('', [])).toBeUndefined();
        expect(buildPlayerMetadata('', undefined)).toBeUndefined();
      });
    });

    describe('chusenCandidates', () => {
      it('returns the candidates and recorded arrays from the response', async () => {
        const payload = {
          candidates: [
            { poolName: 'Pool A', teamNames: ['Team 1', 'Team 2'], minPosition: 2 },
          ],
          recorded: [
            { poolName: 'Pool B', teamNames: ['Team 4', 'Team 3'], minPosition: 1, ranks: [1, 2] },
          ],
        };
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => payload,
        });
        const result = await API.chusenCandidates('comp-1', 'pw');
        expect(result).toEqual({ candidates: payload.candidates, recorded: payload.recorded });
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/competitions/comp-1/chusen-candidates',
          { headers: { 'X-Tournament-Password': 'pw' } }
        );
      });

      it('returns empty lists when the fields are absent', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({}),
        });
        const result = await API.chusenCandidates('comp-1');
        expect(result).toEqual({ candidates: [], recorded: [] });
      });

      it('throws with the status when the body has no error field', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          json: async () => ({}),
        });
        await expect(API.chusenCandidates('comp-1', 'pw')).rejects.toThrow('Failed to load chusen candidates (500)');
      });

      it('surfaces the server-provided error payload', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 401,
          json: async () => ({ error: 'invalid admin password' }),
        });
        await expect(API.chusenCandidates('comp-1', 'bad')).rejects.toThrow('invalid admin password');
      });
    });

    describe('updateCompetition', () => {
      it('converts danGrade → metadata[0] and preserves metadata[1+] slots', async () => {
        let capturedBody;
        global.fetch = vi.fn().mockImplementation((_url, opts) => {
          capturedBody = JSON.parse(opts.body);
          return Promise.resolve({ ok: true, json: async () => ({}) });
        });
        const players = [
          // grade + extra slot: preserve both
          { name: 'Alice', dojo: 'Raizan', danGrade: '3 Dan', metadata: ['3 Dan', 'registered'] },
          // grade, no extra slot
          { name: 'Bob', dojo: 'Suigetsu', danGrade: '2 Dan', metadata: ['2 Dan'] },
          // no grade, no metadata: metadata field must be omitted entirely
          { name: 'Carol', dojo: 'Yoshinkan', danGrade: '', metadata: [] },
          // no grade but has extra slot: emit ["", ...rest] to preserve slot
          { name: 'Dave', dojo: 'Yoshinkan', danGrade: '', metadata: ['', 'registered'] },
          // Go-sourced player (no danGrade key at all): pass through unchanged
          // so metadata[0] (the grade) is NOT dropped
          { name: 'Eve', dojo: 'Suigetsu', metadata: ['1 Dan'] },
        ];
        await API.updateCompetition('c1', { players }, 'pw');
        expect(capturedBody.players[0].metadata).toEqual(['3 Dan', 'registered']);
        expect(capturedBody.players[0].danGrade).toBeUndefined();
        expect(capturedBody.players[1].metadata).toEqual(['2 Dan']);
        // Carol has no grade and no extra slots; metadata must not appear at all
        expect(capturedBody.players[2].metadata).toBeUndefined();
        expect(capturedBody.players[2].danGrade).toBeUndefined();
        // Dave has no grade but has extra slot: ["", "registered"]
        expect(capturedBody.players[3].metadata).toEqual(['', 'registered']);
        // Eve has no danGrade key; metadata must be passed through unchanged
        expect(capturedBody.players[4].metadata).toEqual(['1 Dan']);
        expect(capturedBody.players[4].danGrade).toBeUndefined();
      });

      it('rejects with e.code, e.configVersion, e.competition and server message on 409 config_changed', async () => {
        const conflictComp = { id: 'c1', name: 'Fresh Name', startTime: '15:00', configVersion: 'v-server-curr' };
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({
            code: 'config_changed',
            error: 'This competition changed, reload it.',
            configVersion: 'v-server-curr',
            competition: conflictComp,
          }),
        });
        let caught;
        try {
          await API.updateCompetition('c1', { name: 'My Name' }, 'pw');
        } catch (e) {
          caught = e;
        }
        expect(caught).toBeDefined();
        expect(caught.message).toBe('This competition changed, reload it.');
        expect(caught.code).toBe('config_changed');
        expect(caught.configVersion).toBe('v-server-curr');
        expect(caught.competition).toEqual(conflictComp);
      });

      // bc-obox: the two document doors are outbox entries; the call answers
      // at once ({ pending, settled }) and the refusal rejects `settled`, with
      // the shape the direct door threw. The outbox logs the refusal.
      const expectRefusalLogged = (status) => {
        expect(console.warn.mock.calls.map((a) => String(a[0]))).toEqual([expect.stringContaining(`rejected (${status})`)]);
        console.warn.mockClear();
      };
      it('updateTournament settles rejecting with e.code and the current settings on 409 tournament_changed', async () => {
        const current = { name: 'Fresh', tournamentVersion: 'v-curr' };
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({ code: 'tournament_changed', error: 'The tournament settings changed, reload them.', tournamentVersion: 'v-curr', tournament: current }),
        });
        const res = await API.updateTournament({ name: 'Mine', tournamentVersion: 'v-old' }, 'pw');
        expect(res.pending).toBe(true);
        const caught = await res.settled.catch((e) => e);
        expect(caught.message).toBe('The tournament settings changed, reload them.');
        expect(caught.code).toBe('tournament_changed');
        expect(caught.tournament).toEqual(current);
        expectRefusalLogged(409);
      });

      it('updateCompetitionAwards settles rejecting with e.code, the current list and its version on 409 awards_changed', async () => {
        const stored = [{ title: 'Fighting Spirit', recipientName: 'Suzuki' }];
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({ code: 'awards_changed', error: 'The awards changed, reload them.', awardsVersion: 'a-curr', fightingSpiritAwards: stored }),
        });
        const res = await API.updateCompetitionAwards('c1', [], 'pw', 'a-old');
        expect(res.pending).toBe(true);
        const caught = await res.settled.catch((e) => e);
        expect(caught.code).toBe('awards_changed');
        expect(caught.awardsVersion).toBe('a-curr');
        expect(caught.fightingSpiritAwards).toEqual(stored);
        expectRefusalLogged(409);
      });

      it.each([
        ['undo_stale', 'Undo is stale, please refresh.'],
        ['retime_retry', 'Retime conflict, retry.'],
        ['retime_unavailable', 'Retime slot unavailable.'],
        ['retime_past_midnight', 'That start runs past midnight.'],
        ['court_past_midnight', 'Shiaijo A is planned until after midnight.'],
      ])('rejects with e.code %s and server message on 409', async (code, errorMsg) => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({
            code,
            error: errorMsg,
          }),
        });
        let caught;
        try {
          await API.updateCompetition('c1', { name: 'My Name' }, 'pw');
        } catch (e) {
          caught = e;
        }
        expect(caught).toBeDefined();
        expect(caught.message).toBe(errorMsg);
        expect(caught.code).toBe(code);
      });

      it('leaves e.code undefined on 409 with an unknown code', async () => {
        global.fetch = vi.fn().mockResolvedValue({
          ok: false,
          status: 409,
          json: async () => ({
            code: 'unknown_code',
            error: 'Some conflict error',
          }),
        });
        let caught;
        try {
          await API.updateCompetition('c1', { name: 'My Name' }, 'pw');
        } catch (e) {
          caught = e;
        }
        expect(caught).toBeDefined();
        expect(caught.message).toBe('Some conflict error');
        expect(caught.code).toBeUndefined();
      });
    });

    describe('normalizeViewerCompItem', () => {
      it('preserves configVersion from item.config', () => {
        const itemWithConfig = {
          config: { id: 'c1', name: 'Comp 1', configVersion: 'v-cfg-123' },
          poolMatches: [],
          bracket: null,
        };
        const norm = normalizeViewerCompItem(itemWithConfig);
        expect(norm.configVersion).toBe('v-cfg-123');
      });
    });
  });
});


describe('normalizeMatch: same-name winner attribution is arbitrary but CONSISTENT', () => {
  // scoring.go leaves WinnerID empty when a same-name pair ends on equal
  // counts (hantei): the data genuinely cannot say which twin won. The
  // serializer stamps the name-keyed map entry's uuid anyway — arbitrary, but
  // the SAME arbitrary side on every surface (score strings, cards, league
  // matrix, editor seeding, and Go's SideMarksLR all then agree). Blanking
  // the id instead was tried and REVERTED: consumers fall back divergently,
  // and the editor's score.ippons seeding (winner.id === side.id) matched
  // neither side, wiping a recorded point on reopen+save (the 4d602de2
  // regression class). This test pins the stamp so the blanking is not
  // quietly re-introduced.
  const twins = buildPlayerMap({ players: [
    { id: 'uuid-a', name: 'Tanaka', dojo: 'Kyoto' },
    { id: 'uuid-b', name: 'Tanaka', dojo: 'Osaka' },
  ] });

  it('stamps a uuid (the map entry) even for a same-name pair with no winnerId', () => {
    const norm = normalizeMatch({
      sideA: 'Tanaka', sideAId: 'uuid-a',
      sideB: 'Tanaka', sideBId: 'uuid-b',
      winner: 'Tanaka', status: 'completed', decidedByHantei: true,
    }, twins);
    // The last-added twin's entry: arbitrary, but stable and side-matching.
    expect(norm.winner.id).toBe('uuid-b');
    expect(norm.sideA.id).toBe('uuid-a');
    expect(norm.sideB.id).toBe('uuid-b');
  });

  it('an explicit winnerId stays authoritative even for same-name sides', () => {
    const norm = normalizeMatch({
      sideA: 'Tanaka', sideAId: 'uuid-a',
      sideB: 'Tanaka', sideBId: 'uuid-b',
      winner: 'Tanaka', winnerId: 'uuid-a', status: 'completed',
    }, twins);
    expect(norm.winner.id).toBe('uuid-a');
  });

  it('a distinct-name winner resolves through the player map', () => {
    const map = buildPlayerMap({ players: [
      { id: 'uuid-a', name: 'Tanaka', dojo: 'Kyoto' },
      { id: 'uuid-s', name: 'Suzuki', dojo: 'Osaka' },
    ] });
    const norm = normalizeMatch({
      sideA: 'Tanaka', sideB: 'Suzuki', winner: 'Suzuki', status: 'completed',
    }, map);
    expect(norm.winner.id).toBe('uuid-s');
  });
});

// bc-sbq: the court console's Start carries startOnly so the server keeps the
// score a queued match already holds; the wire has no other way to say "no
// score sent", since the start's empty arrays are the same bytes as an
// operator clearing every mark.
describe('startOnly reaches the wire only from startPatch (bc-sbq)', () => {
  it('startPatch is flagged, and the serializer carries the flag', async () => {
    const { startPatch } = await import('../start_match.jsx');
    const patch = startPatch();
    expect(patch.startOnly).toBe(true);
    const wire = toBackendMatchResult(patch, { sideA: 'Alice', sideB: 'Bob' });
    expect(wire.startOnly).toBe(true);
    expect(wire.status).toBe('running');
    // A start sends no scoreline: the server keeps the stored one.
    expect(wire.ipponsA).toBeUndefined();
    expect(wire.hansokuB).toBeUndefined();
  });

  it('an editor board sent as running is not flagged', () => {
    const wire = toBackendMatchResult({ status: 'running', ipponsA: [], ipponsB: [] }, { sideA: 'Alice', sideB: 'Bob' });
    expect(wire.startOnly).toBeUndefined();
  });
});
