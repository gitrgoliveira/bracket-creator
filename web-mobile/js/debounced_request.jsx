// debounced_request.jsx: a read the server answers for what a form holds now,
// asked again as the form changes. Shared by the Add competition form's
// estimate (draft_estimate.jsx) and the Knockout qualifiers table
// (knockout_qualifiers.jsx).

const DEBOUNCE_MS = 250;
const NOTHING = { answer: null, error: null, key: null };

// useDebouncedRequest calls send(signal) 250 ms after `key` last changed, and
// aborts a request a newer key replaces. `idle` sends nothing and forgets the
// answer. Returns { answer, loading, error, settled, retry }: `error` is what
// send rejected with, an answer stays until the next one or an error replaces
// it, `settled` says the answer or the error is for this key, and retry asks
// again for the same key.
export function useDebouncedRequest({ key, idle, send }) {
  const [result, setResult] = React.useState(NOTHING);
  const [loading, setLoading] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => setAttempt((n) => n + 1), []);

  // Declared before the request effect so the ref holds this render's send
  // when the debounced request calls it.
  const sendRef = React.useRef(send);
  React.useEffect(() => { sendRef.current = send; });

  React.useEffect(() => {
    const controller = new AbortController();
    const settle = (next) => {
      if (controller.signal.aborted) return;
      setResult(next);
      setLoading(false);
    };
    const timer = setTimeout(async () => {
      if (idle) {
        settle(NOTHING);
        return;
      }
      setLoading(true);
      try {
        settle({ answer: await sendRef.current(controller.signal), error: null, key });
      } catch (error) {
        if (error.name !== "AbortError") settle({ answer: null, error, key });
      }
    }, idle ? 0 : DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, idle, attempt]);

  if (idle) return { answer: null, loading: false, error: null, settled: false, retry };
  return { answer: result.answer, loading, error: result.error, settled: result.key === key, retry };
}
