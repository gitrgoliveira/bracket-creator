package update

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/cmd/version"
)

// apiPath is the path of DefaultAPI, where a checker given no API asks.
const apiPath = "/repos/gitrgoliveira/bracket-creator"

const withdrawnNotes = "> **Withdrawn:** this release can leave pool winners out of the knockout. Use [2.8.1 or later](https://example.com/x).\n\n## Bracket Creator 2.8.0\n"

// fakeReleases stands in for GitHub's releases API. answers is keyed by path;
// a path it does not hold is 404.
type fakeReleases struct {
	mu       sync.Mutex
	answers  map[string]http.HandlerFunc
	requests []*http.Request
}

func (f *fakeReleases) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	f.requests = append(f.requests, r)
	answer := f.answers[r.URL.Path]
	f.mu.Unlock()
	if answer == nil {
		http.NotFound(w, r)
		return
	}
	answer(w, r)
}

func (f *fakeReleases) set(path string, answer http.HandlerFunc) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answers[path] = answer
}

func (f *fakeReleases) paths() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	paths := []string{}
	for _, r := range f.requests {
		paths = append(paths, r.URL.Path)
	}
	return paths
}

// RoundTrip answers in memory, so a test on a synctest clock needs no socket.
func (f *fakeReleases) RoundTrip(r *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, r)
	if err := r.Context().Err(); err != nil {
		return nil, err
	}
	return rec.Result(), nil
}

func answerRelease(rel release) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(rel)
	}
}

func answerText(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}
}

// newFake serves v2.8.1 as the newest release and v2.8.0 as a withdrawn one.
func newFake() *fakeReleases {
	return &fakeReleases{answers: map[string]http.HandlerFunc{
		"/releases/latest":      answerRelease(release{TagName: "v2.8.1", Body: "## Bracket Creator 2.8.1"}),
		"/releases/tags/v2.8.1": answerRelease(release{TagName: "v2.8.1", Body: "## Bracket Creator 2.8.1"}),
		"/releases/tags/v2.8.0": answerRelease(release{TagName: "v2.8.0", Body: withdrawnNotes}),
		"/releases/tags/v2.7.0": answerRelease(release{TagName: "v2.7.0", Body: "## Bracket Creator 2.7.0"}),
		"/releases/tags/v2.9.0": answerRelease(release{TagName: "v2.9.0", Body: "## Bracket Creator 2.9.0"}),
	}}
}

// githubFake is newFake answering at DefaultAPI's path.
func githubFake() *fakeReleases {
	fake := &fakeReleases{answers: map[string]http.HandlerFunc{}}
	for path, answer := range newFake().answers {
		fake.answers[apiPath+path] = answer
	}
	return fake
}

// logLines collects what a checker logs.
type logLines struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logLines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *logLines) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Split(strings.TrimSuffix(l.buf.String(), "\n"), "\n")
}

// checkOnce runs a checker's first check over HTTP and returns what it then
// knows, with the lines it logged.
func checkOnce(t *testing.T, fake *fakeReleases, running string) (Status, []string) {
	t.Helper()
	srv := httptest.NewServer(fake)
	defer srv.Close()
	lines := &logLines{}
	c := &Checker{
		API:     srv.URL,
		Client:  &http.Client{Timeout: 200 * time.Millisecond},
		Running: running,
		Log:     slog.New(slog.NewTextHandler(lines, nil)),
	}
	runCheck(t, c)
	return c.Status(), lines.all()
}

// runCheck makes c check once, at once, on the calling goroutine.
func runCheck(t *testing.T, c *Checker) {
	t.Helper()
	order, ok := version.Order(c.Running)
	require.True(t, ok)
	c.check(t.Context(), order)
}

func TestCheckComparesReleases(t *testing.T) {
	tests := []struct {
		name         string
		running      string
		newer        bool
		withdrawn    bool
		wantRequests []string
	}{
		{"older and withdrawn", "v2.8.0", true, true, []string{"/releases/latest", "/releases/tags/v2.8.0"}},
		{"older, not withdrawn", "v2.7.0", true, false, []string{"/releases/latest", "/releases/tags/v2.7.0"}},
		{"the newest itself", "v2.8.1", false, false, []string{"/releases/latest", "/releases/tags/v2.8.1"}},
		{"ahead of the newest", "v2.9.0", false, false, []string{"/releases/latest", "/releases/tags/v2.9.0"}},
		{"stamped without the v", "2.8.0", true, true, []string{"/releases/latest", "/releases/tags/v2.8.0"}},
		{"a line end after the version", "v2.8.0\n", true, true, []string{"/releases/latest", "/releases/tags/v2.8.0"}},
		{"built after the newest", "v2.8.1-3-gabc1234", false, false, []string{"/releases/latest"}},
		{"built after an older one", "v2.8.0-3-gabc1234", true, false, []string{"/releases/latest"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fake := newFake()
			got, logged := checkOnce(t, fake, tt.running)

			assert.Equal(t, strings.TrimSpace(tt.running), got.Running)
			assert.True(t, got.CheckEnabled)
			assert.WithinDuration(t, time.Now(), got.CheckedAt, time.Minute)
			assert.Equal(t, "v2.8.1", got.Latest)
			assert.Equal(t, "https://github.com/gitrgoliveira/bracket-creator/releases/tag/v2.8.1", got.ReleaseURL)
			assert.Equal(t, tt.newer, got.Newer)
			assert.Equal(t, tt.withdrawn, got.Withdrawn)
			if tt.withdrawn {
				assert.Equal(t, "This release can leave pool winners out of the knockout.", got.WithdrawnReason)
			} else {
				assert.Empty(t, got.WithdrawnReason)
			}
			assert.Equal(t, tt.wantRequests, fake.paths())
			assert.Equal(t, []string{""}, logged, "a good check logs nothing")
		})
	}
}

func TestRequestsSayOnlyWhichAppAsks(t *testing.T) {
	fake := newFake()
	checkOnce(t, fake, "v2.8.0\n")

	require.Len(t, fake.requests, 2)
	for _, r := range fake.requests {
		assert.Equal(t, http.MethodGet, r.Method)
		assert.Empty(t, r.URL.RawQuery)
		assert.Equal(t, http.Header{
			"User-Agent": {"bracket-creator/v2.8.0"},
			"Accept":     {"application/vnd.github+json"},
			// Go's HTTP client adds this one itself.
			"Accept-Encoding": {"gzip"},
		}, r.Header)
	}
}

// A withdrawn release can be the newest there is, so nothing newer is named.
func TestWithdrawnWithNothingNewer(t *testing.T) {
	fake := newFake()
	fake.set("/releases/latest", answerRelease(release{TagName: "v2.8.0", Body: withdrawnNotes}))

	got, _ := checkOnce(t, fake, "v2.8.0")

	assert.False(t, got.Newer)
	assert.True(t, got.Withdrawn)
}

// A newest release that was itself withdrawn is not offered as the update,
// whether or not its notes give a reason.
func TestWithdrawnNewestIsNotOffered(t *testing.T) {
	tests := map[string]string{
		"with a reason":    withdrawnNotes,
		"with no reason":   "> **Withdrawn:**\n",
		"after blank line": "\n\n" + withdrawnNotes,
	}
	for name, notes := range tests {
		t.Run(name, func(t *testing.T) {
			fake := newFake()
			fake.set("/releases/latest", answerRelease(release{TagName: "v2.8.1", Body: notes}))

			got, _ := checkOnce(t, fake, "v2.7.0")

			assert.False(t, got.Newer)
			assert.False(t, got.Withdrawn, "the running release is sound")
		})
	}
}

func TestFailedCheckShowsNothingAndLogsOneLine(t *testing.T) {
	tests := []struct {
		name   string
		latest http.HandlerFunc
		logged string
	}{
		{"a draft", answerRelease(release{TagName: "v2.9.0", Draft: true}), "not a published release"},
		{"a prerelease", answerRelease(release{TagName: "v2.9.0", Prerelease: true}), "not a published release"},
		{"a tag with no order", answerRelease(release{TagName: "nightly"}), "not a published release"},
		{"a tag that is no exact release", answerRelease(release{TagName: "v2.8.1-3-gabc1234"}), "not a published release"},
		{"a tag carrying an address", answerRelease(release{TagName: "v2.9.0/../../evil"}), "not a published release"},
		{"forbidden", answerText(http.StatusForbidden, `{"tag_name":"v2.9.0"}`), "403"},
		{"too many requests", answerText(http.StatusTooManyRequests, `{"tag_name":"v2.9.0"}`), "429"},
		{"not JSON", answerText(http.StatusOK, "<html>sign in to the hall network</html>"), "cannot be read"},
		{"too large", answerRelease(release{TagName: "v2.9.0", Body: strings.Repeat("x", maxAnswerBytes)}), "larger than"},
		{"too slow", func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }, "deadline exceeded"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			fake := newFake()
			fake.set("/releases/latest", tt.latest)

			got, logged := checkOnce(t, fake, "v2.8.0")

			assert.Equal(t, Status{Running: "v2.8.0", CheckEnabled: true}, got)
			assert.Equal(t, []string{"/releases/latest"}, fake.paths(), "no retry, and no second request")
			require.Len(t, logged, 1)
			assert.Contains(t, logged[0], tt.logged)
		})
	}
}

// The largest answer allowed is still read.
func TestAnswerAtTheSizeLimitIsRead(t *testing.T) {
	fake := newFake()
	answer := `{"tag_name":"v2.8.1"}`
	fake.set("/releases/latest", answerText(http.StatusOK, answer+strings.Repeat(" ", maxAnswerBytes-len(answer))))

	got, _ := checkOnce(t, fake, "v2.7.0")

	assert.Equal(t, "v2.8.1", got.Latest)
}

func TestUnreachableServerLogsOneLine(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	for _, api := range []string{srv.URL, "http://bad host", "://"} {
		lines := &logLines{}
		c := &Checker{API: api, Running: "v2.8.0", Log: slog.New(slog.NewTextHandler(lines, nil))}

		runCheck(t, c)

		assert.Empty(t, c.Status().Latest)
		assert.Len(t, lines.all(), 1, api)
	}
}

// A mark with no reason after it still warns, as it does for the newest release.
func TestWithdrawnMarkWithoutAReasonStillWarns(t *testing.T) {
	fake := newFake()
	fake.set("/releases/tags/v2.8.0", answerRelease(release{TagName: "v2.8.0", Body: "> **Withdrawn:**\n"}))

	got, logged := checkOnce(t, fake, "v2.8.0")

	assert.True(t, got.Newer)
	assert.True(t, got.Withdrawn)
	assert.Empty(t, got.WithdrawnReason)
	assert.Equal(t, []string{""}, logged, "nothing logged")
}

func TestUnreadableNotesFallBackToThePlainNotice(t *testing.T) {
	tests := map[string]http.HandlerFunc{
		"not found": nil,
		"not JSON":  answerText(http.StatusOK, "oops"),
	}
	for name, notes := range tests {
		t.Run(name, func(t *testing.T) {
			fake := newFake()
			fake.set("/releases/tags/v2.8.0", notes)

			got, logged := checkOnce(t, fake, "v2.8.0")

			assert.True(t, got.Newer)
			assert.Equal(t, "v2.8.1", got.Latest)
			assert.False(t, got.Withdrawn)
			assert.Len(t, logged, 1)
		})
	}
}

// startChecker runs a checker with its default times on a synctest clock, over
// an in-memory fake.
func startChecker(t *testing.T, fake *fakeReleases, running string) (*Checker, *logLines) {
	t.Helper()
	lines := &logLines{}
	c := &Checker{Client: &http.Client{Transport: fake}, Running: running, Log: slog.New(slog.NewTextHandler(lines, nil))}
	go c.Run(t.Context())
	synctest.Wait()
	return c, lines
}

// after lets d pass and the checker settle.
func after(d time.Duration) {
	time.Sleep(d)
	synctest.Wait()
}

func TestRunChecksShortlyAfterTheStart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fake := githubFake()
		c, _ := startChecker(t, fake, "v2.7.0")

		after(defaultFirstDelay - time.Second)
		assert.Empty(t, fake.paths(), "the start is left alone")
		assert.Equal(t, Status{Running: "v2.7.0", CheckEnabled: true}, c.Status())

		after(time.Second)
		assert.Equal(t, []string{apiPath + "/releases/latest", apiPath + "/releases/tags/v2.7.0"}, fake.paths())
		assert.True(t, c.Status().Newer)
	})
}

func TestRunKeepsTheLastGoodAnswer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fake := githubFake()
		c, lines := startChecker(t, fake, "v2.8.0")
		after(defaultFirstDelay)
		good := c.Status()
		require.True(t, good.Withdrawn)
		require.Len(t, fake.paths(), 2)

		after(defaultInterval - time.Second)
		assert.Len(t, fake.paths(), 2, "nothing is asked inside the interval")

		// The newest release cannot be read: the whole answer stands.
		fake.set(apiPath+"/releases/latest", answerText(http.StatusTooManyRequests, ""))
		after(time.Second)
		assert.Len(t, fake.paths(), 3)
		assert.Equal(t, good, c.Status())
		assert.Len(t, lines.all(), 1)

		// A failure is tried again soon, and the wait doubles while it lasts.
		after(defaultMinGap - time.Second)
		assert.Len(t, fake.paths(), 3)
		after(time.Second)
		assert.Len(t, fake.paths(), 4)
		after(2*defaultMinGap - time.Second)
		assert.Len(t, fake.paths(), 4)
		after(time.Second)
		assert.Len(t, fake.paths(), 5)
		assert.Equal(t, good, c.Status())

		// The notes cannot be read: the new release shows, and the release is
		// still known to be withdrawn.
		fake.set(apiPath+"/releases/latest", answerRelease(release{TagName: "v2.8.2"}))
		fake.set(apiPath+"/releases/tags/v2.8.0", answerText(http.StatusInternalServerError, ""))
		after(4 * defaultMinGap)
		assert.Equal(t, "v2.8.2", c.Status().Latest)
		assert.Equal(t, good.WithdrawnReason, c.Status().WithdrawnReason)
		assert.True(t, c.Status().Withdrawn)

		// The notes are read again and the mark is gone.
		fake.set(apiPath+"/releases/tags/v2.8.0", answerRelease(release{TagName: "v2.8.0", Body: "Fine."}))
		after(defaultInterval)
		assert.False(t, c.Status().Withdrawn)
	})
}

func TestRunAsksNothingForABuildWithNoOrder(t *testing.T) {
	for _, running := range []string{"main", "abc1234", "dev", "v2.8.0-dirty", "v2.8.0-3-gabc1234-dirty", ""} {
		t.Run(running, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				fake := githubFake()
				c, lines := startChecker(t, fake, running)
				c.SetEnabled(false)
				c.SetEnabled(true)
				after(3 * defaultInterval)

				assert.Empty(t, fake.paths())
				assert.Equal(t, Status{Running: running, CheckEnabled: true}, c.Status())
				assert.Len(t, lines.all(), 1)
			})
		})
	}
}

func TestSwitchedOffSendsNothing(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fake := githubFake()
		c := &Checker{Client: &http.Client{Transport: fake}, Running: "v2.8.0"}
		c.SetEnabled(false)
		go c.Run(t.Context())
		after(3 * defaultInterval)

		assert.Empty(t, fake.paths())
		assert.False(t, c.Enabled())
		assert.Equal(t, Status{Running: "v2.8.0"}, c.Status())

		// Never asked yet, so switching on checks at once.
		c.SetEnabled(true)
		synctest.Wait()
		assert.Len(t, fake.paths(), 2)
		assert.True(t, c.Status().Withdrawn)
	})
}

// Switching off while the first request is out stops the second one.
func TestSwitchingOffDuringACheckSendsNoSecondRequest(t *testing.T) {
	fake := newFake()
	c := &Checker{Running: "v2.8.0"}
	fake.set("/releases/latest", func(w http.ResponseWriter, r *http.Request) {
		c.SetEnabled(false)
		answerRelease(release{TagName: "v2.8.1", Body: "## Bracket Creator 2.8.1"})(w, r)
	})
	srv := httptest.NewServer(fake)
	defer srv.Close()
	c.API, c.Client = srv.URL, &http.Client{Timeout: 200 * time.Millisecond}

	runCheck(t, c)

	assert.Equal(t, []string{"/releases/latest"}, fake.paths(), "no request for the running release's notes")
}

// A check cut short by the switch holds no answer, so switching on again
// soon after asks again after the short wait, not a day later.
func TestACheckCutShortBySwitchingOffIsAskedAgainSoon(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fake := githubFake()
		c := &Checker{Client: &http.Client{Transport: fake}, Running: "v2.8.0"}
		fake.set(apiPath+"/releases/latest", func(w http.ResponseWriter, r *http.Request) {
			c.SetEnabled(false)
			answerRelease(release{TagName: "v2.8.1", Body: "## Bracket Creator 2.8.1"})(w, r)
		})
		go c.Run(t.Context())
		after(defaultFirstDelay)
		require.Len(t, fake.paths(), 1)
		assert.Equal(t, Status{Running: "v2.8.0"}, c.Status())

		fake.set(apiPath+"/releases/latest", answerRelease(release{TagName: "v2.8.1"}))
		c.SetEnabled(true)
		synctest.Wait()
		assert.Len(t, fake.paths(), 1, "switching on soon after a check waits")

		after(defaultMinGap - time.Second)
		assert.Len(t, fake.paths(), 1)
		after(time.Second)
		assert.True(t, c.Status().Newer, "asked again after the short wait")
	})
}

func TestSwitchingWhileItRuns(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fake := githubFake()
		c, _ := startChecker(t, fake, "v2.8.0")
		after(defaultFirstDelay)
		known := c.Status()
		require.Len(t, fake.paths(), 2)

		// Flipped again and again soon after a check: nothing is sent, and the
		// answer already held goes and comes back at once.
		for range 20 {
			c.SetEnabled(false)
			assert.Equal(t, Status{Running: "v2.8.0"}, c.Status())
			after(time.Second)
			c.SetEnabled(true)
			assert.Equal(t, known, c.Status())
			after(time.Second)
		}
		assert.Len(t, fake.paths(), 2)

		// The daily check still comes when it was due.
		after(defaultInterval - 40*time.Second)
		assert.Len(t, fake.paths(), 4)

		// Off past the next check, then on: asked at once.
		c.SetEnabled(false)
		after(2 * defaultInterval)
		assert.Len(t, fake.paths(), 4)
		c.SetEnabled(true)
		synctest.Wait()
		assert.Len(t, fake.paths(), 6)
	})
}

// A laptop started before it joins the network learns of a release within
// minutes of the network coming up, not a day later.
func TestAFailedFirstCheckIsRetriedSoon(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fake := githubFake()
		fake.set(apiPath+"/releases/latest", answerText(http.StatusServiceUnavailable, ""))
		c, _ := startChecker(t, fake, "v2.7.0")
		after(defaultFirstDelay)
		require.Len(t, fake.paths(), 1)
		assert.False(t, c.Status().Newer)

		fake.set(apiPath+"/releases/latest", answerRelease(release{TagName: "v2.8.1"}))
		after(defaultMinGap)
		assert.True(t, c.Status().Newer)

		// Back to the daily check once an answer is in.
		n := len(fake.paths())
		after(defaultInterval - time.Second)
		assert.Len(t, fake.paths(), n)
		after(time.Second)
		assert.Greater(t, len(fake.paths()), n)
	})
}

// A failed check spends GitHub's limit as a good one does.
func TestSwitchingOnSoonAfterAFailureWaits(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fake := githubFake()
		fake.set(apiPath+"/releases/latest", answerText(http.StatusForbidden, ""))
		c, _ := startChecker(t, fake, "v2.8.0")
		after(defaultFirstDelay)
		require.Len(t, fake.paths(), 1)

		after(defaultMinGap - time.Second)
		c.SetEnabled(false)
		c.SetEnabled(true)
		synctest.Wait()
		assert.Len(t, fake.paths(), 1)

		after(time.Second)
		c.SetEnabled(false)
		c.SetEnabled(true)
		synctest.Wait()
		assert.Len(t, fake.paths(), 2)
	})
}

// slowTransport never answers: it waits for the request to be given up.
type slowTransport struct{}

func (slowTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	<-r.Context().Done()
	return nil, r.Context().Err()
}

func TestACheckGivesUpAfterTenSeconds(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		lines := &logLines{}
		c := &Checker{Client: &http.Client{Transport: slowTransport{}}, Running: "v2.8.0", Log: slog.New(slog.NewTextHandler(lines, nil))}
		start := time.Now()
		runCheck(t, c)

		assert.Equal(t, defaultTimeout, time.Since(start))
		assert.Len(t, lines.all(), 1)
	})
}

func TestRunStopsWithItsContext(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		lines := &logLines{}
		c := &Checker{Client: &http.Client{Transport: slowTransport{}}, Running: "v2.8.0", Log: slog.New(slog.NewTextHandler(lines, nil))}
		ctx, cancel := context.WithCancel(t.Context())
		stopped := make(chan struct{})
		go func() { c.Run(ctx); close(stopped) }()
		after(defaultFirstDelay + time.Second) // in the middle of a check

		cancel()
		synctest.Wait()

		select {
		case <-stopped:
		default:
			t.Fatal("Run did not stop")
		}
		assert.Equal(t, []string{""}, lines.all(), "a shutdown is not a failure")
	})
}

type panicTransport struct{}

func (panicTransport) RoundTrip(*http.Request) (*http.Response, error) {
	panic(errors.New("boom"))
}

func TestAPanicDoesNotLeaveTheCheck(t *testing.T) {
	lines := &logLines{}
	c := &Checker{Client: &http.Client{Transport: panicTransport{}}, Running: "v2.8.0", Log: slog.New(slog.NewTextHandler(lines, nil))}

	runCheck(t, c)

	assert.Contains(t, lines.all()[0], "boom")
	assert.Empty(t, c.Status().Latest)
}
