// JS half of the shared Go/JS table of the write sequence door's limits
// (internal/mobileapp/testdata/write_sequence_limits.json). Go half:
// TestWriteSequence_SharedLimitsTable. The client builds a chain within the
// server's caps, so a copy that drifts would have every chain answered 400.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  WRITE_SEQUENCE_MAX_PARTS, WRITE_SEQUENCE_MAX_BYTES, WRITE_SEQUENCE_MAX_MATCHES, WRITE_SEQUENCE_EVENTS_PARTS_PER_MATCH,
} from '../api_client_flush.jsx';

const table = JSON.parse(readFileSync(
  resolve(__dirname, '..', '..', '..', 'internal', 'mobileapp', 'testdata', 'write_sequence_limits.json'), 'utf8'));

describe('the write sequence limits table', () => {
  it('is not empty', () => {
    expect(table.maxParts).toBeGreaterThan(0);
    expect(table.bodyCapBytes).toBeGreaterThan(0);
  });

  it('holds the part cap the client builds chains within', () => {
    expect(WRITE_SEQUENCE_MAX_PARTS).toBe(table.maxParts);
  });

  it('keeps the byte budget under the admin body cap', () => {
    expect(WRITE_SEQUENCE_MAX_BYTES).toBeLessThan(table.bodyCapBytes);
  });

  it('fits the most a chain holds (a start, the tap batches and a finish for each match) in the part cap', () => {
    expect(WRITE_SEQUENCE_MAX_MATCHES * (WRITE_SEQUENCE_EVENTS_PARTS_PER_MATCH + 2)).toBeLessThanOrEqual(table.maxParts);
  });
});
