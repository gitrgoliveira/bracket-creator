// Shared SSE offline notice shown on public viewer surfaces while the event
// stream is down.
export function OfflineBanner() {
  return (
    <div className="sse-offline-banner" role="status" aria-live="polite">
      <span className="sse-offline-banner__dot" aria-hidden="true" />
      Connection interrupted. Reconnecting… Scores may be out of date.
    </div>
  );
}
