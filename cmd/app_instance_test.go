package cmd

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func testAppOptions() appOptions {
	return appOptions{env: serverEnv{maxSSEClients: mobileapp.DefaultMaxSSEClients}}
}

func openTestApp(t *testing.T, dir string) *appInstance {
	t.Helper()
	app, err := openApp(dir, testAppOptions())
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, app.abandon()) })
	return app
}

// A second open of a folder already open is refused, and the folder opens
// again once the first instance has closed.
func TestOpenApp_AFolderOpensOnceAtATime(t *testing.T) {
	dir := t.TempDir()
	first, err := openApp(dir, testAppOptions())
	require.NoError(t, err)

	_, err = openApp(dir, testAppOptions())
	require.Error(t, err)
	assert.True(t, errors.Is(err, errFolderInUse), "want errFolderInUse, got %v", err)

	require.NoError(t, first.Close(context.Background()))
	require.NoError(t, first.Close(context.Background()), "a second Close does nothing")

	openTestApp(t, dir)
}

// A failure after the lock was taken lets the folder go: here locked mode
// with no hash, which refuses to open.
func TestOpenApp_AFailedOpenLetsTheFolderGo(t *testing.T) {
	dir := t.TempDir()
	opts := testAppOptions()
	opts.lockedMode = true
	_, err := openApp(dir, opts)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "TOURNAMENT_PASSWORD_HASH")

	openTestApp(t, dir)
}

// A bad trusted proxy list (which readServerEnv would have refused) fails
// the open after the router was built, and the folder is let go too.
func TestOpenApp_ARefusedProxyListLetsTheFolderGo(t *testing.T) {
	dir := t.TempDir()
	opts := testAppOptions()
	opts.env.trustedProxies = []string{"not an address"}
	_, err := openApp(dir, opts)
	require.Error(t, err)

	openTestApp(t, dir)
}

// The handler serves the router while the folder is open, and answers 503
// once the folder has begun to close.
func TestAppInstance_HandlerServesUntilTheFolderCloses(t *testing.T) {
	app := openTestApp(t, t.TempDir())

	rec := httptest.NewRecorder()
	app.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/auth-config", nil))
	assert.Equal(t, http.StatusOK, rec.Code)

	require.NoError(t, app.Close(context.Background()))

	rec = httptest.NewRecorder()
	app.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/auth-config", nil))
	assert.Equal(t, http.StatusServiceUnavailable, rec.Code)
	var body map[string]string
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	assert.Equal(t, "folder_closed", body["code"])
	assert.Equal(t, folderClosedMessage, body["error"])
}

// Close waits for a request in flight before it closes the store.
func TestAppInstance_CloseWaitsForARequestInFlight(t *testing.T) {
	app := openTestApp(t, t.TempDir())
	require.True(t, app.enter())

	closed := make(chan error, 1)
	go func() { closed <- app.Close(context.Background()) }()

	select {
	case err := <-closed:
		t.Fatalf("Close returned while a request was in flight: %v", err)
	case <-time.After(100 * time.Millisecond):
	}
	_, err := app.Store().LoadTournament()
	assert.False(t, errors.Is(err, state.ErrStoreClosed), "the store stays open while the request runs")

	app.leave()
	select {
	case err := <-closed:
		require.NoError(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("Close did not return once the request was done")
	}
	_, err = app.Store().LoadTournament()
	assert.True(t, errors.Is(err, state.ErrStoreClosed), "want ErrStoreClosed, got %v", err)
}

// A request still running at the deadline does not hold Close up: the store
// closes under it, and its server error is answered 503.
func TestAppInstance_ARequestStillRunningAtTheDeadlineFailsAs503(t *testing.T) {
	app := openTestApp(t, t.TempDir())
	require.True(t, app.enter())
	defer app.leave()

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	require.NoError(t, app.Close(ctx))
	_, err := app.Store().LoadTournament()
	assert.True(t, errors.Is(err, state.ErrStoreClosed), "want ErrStoreClosed, got %v", err)

	rec := httptest.NewRecorder()
	w := &appResponseWriter{ResponseWriter: rec, app: app, ctx: context.Background()}
	w.WriteHeader(http.StatusInternalServerError)
	assert.Equal(t, http.StatusServiceUnavailable, rec.Code)

	// The folder is let go even though the request has not finished.
	other, err := openApp(app.folder, testAppOptions())
	require.NoError(t, err)
	require.NoError(t, other.abandon())
}

// abandon waits for no request: it is deferred after a Shutdown that already
// gave the requests their whole timeout, so a request still running must not
// hold the exit up again. The store closes under it.
func TestAppInstance_AbandonWaitsForNoRequest(t *testing.T) {
	app := openTestApp(t, t.TempDir())
	require.True(t, app.enter())
	defer app.leave()

	abandoned := make(chan error, 1)
	go func() { abandoned <- app.abandon() }()
	select {
	case err := <-abandoned:
		require.NoError(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("abandon waited for a request in flight")
	}
	_, err := app.Store().LoadTournament()
	assert.True(t, errors.Is(err, state.ErrStoreClosed), "want ErrStoreClosed, got %v", err)
}

// While the store is open a server error stays a server error, and other
// answers pass through as they are.
func TestAppResponseWriter_KeepsAnswersWhileTheStoreIsOpen(t *testing.T) {
	app := openTestApp(t, t.TempDir())
	for _, code := range []int{http.StatusOK, http.StatusNotFound, http.StatusInternalServerError} {
		rec := httptest.NewRecorder()
		w := &appResponseWriter{ResponseWriter: rec, app: app, ctx: context.Background()}
		w.WriteHeader(code)
		assert.Equal(t, code, rec.Code)
	}
}

// An event stream is a request that never ends by itself: Close ends it by
// closing the hub, rather than waiting the whole deadline for it.
func TestAppInstance_CloseEndsTheEventStreams(t *testing.T) {
	app := openTestApp(t, t.TempDir())
	srv := httptest.NewServer(app.Handler())
	t.Cleanup(srv.Close)

	resp, err := http.Get(srv.URL + "/api/events")
	require.NoError(t, err)
	defer func() { _ = resp.Body.Close() }()
	require.Equal(t, http.StatusOK, resp.StatusCode)
	// The stream is open once its first bytes arrive.
	_, err = bufio.NewReader(resp.Body).ReadString('\n')
	require.NoError(t, err)

	start := time.Now()
	require.NoError(t, app.Close(context.Background()))
	assert.Less(t, time.Since(start), 10*time.Second, "Close must not wait the deadline for a stream")

	done := make(chan error, 1)
	go func() {
		_, err := io.Copy(io.Discard, resp.Body)
		done <- err
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the event stream did not end when the folder closed")
	}
}

// CloseNotify fires only once the request context ends.
func TestAppResponseWriter_CloseNotifyFiresWhenTheRequestEnds(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	w := &appResponseWriter{ResponseWriter: httptest.NewRecorder(), ctx: ctx}
	ch := w.CloseNotify()
	select {
	case <-ch:
		t.Fatal("CloseNotify fired before the request ended")
	default:
	}
	cancel()
	select {
	case got := <-ch:
		require.True(t, got)
	case <-time.After(5 * time.Second):
		t.Fatal("CloseNotify did not fire when the request ended")
	}
}

// The writer passes hijacking through, and http.ResponseController reaches
// the server's own writer through Unwrap.
func TestAppResponseWriter_PassesHijackAndUnwrapThrough(t *testing.T) {
	app := openTestApp(t, t.TempDir())
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		w := &appResponseWriter{ResponseWriter: rw, app: app, ctx: r.Context()}
		if w.Unwrap() != rw {
			t.Error("Unwrap must answer the server's writer")
		}
		conn, buf, err := w.Hijack()
		if err != nil {
			t.Errorf("Hijack: %v", err)
			return
		}
		defer func() { _ = conn.Close() }()
		_, _ = buf.WriteString("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
		_ = buf.Flush()
	}))
	t.Cleanup(srv.Close)
	resp, err := http.Get(srv.URL)
	require.NoError(t, err)
	_ = resp.Body.Close()
	assert.Equal(t, http.StatusNoContent, resp.StatusCode)
}
