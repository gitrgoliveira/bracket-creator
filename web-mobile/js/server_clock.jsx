// server_clock.jsx: this device's clock in the server's frame (bc-lww1).
//
// api_client_clock.jsx learns the offset from GET /api/time and stamps every write
// with serverNowMs(), so a stored match's modifiedAt is in this frame. A score
// editor that asks "was this snapshot written before the operator's last
// edit?" stamps the edit with the same clock, so the two compare in one frame.
//
// A leaf with no imports, and import-only (no entry of a bundle): every
// importer resolves the same module and so shares ONE offset.
let offsetMs = 0;

export function serverNowMs() {
  return Date.now() + offsetMs;
}

export function serverClockOffsetMs() {
  return offsetMs;
}

export function setServerClockOffsetMs(ms) {
  offsetMs = ms;
}
