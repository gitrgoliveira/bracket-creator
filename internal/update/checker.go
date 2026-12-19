// Package update learns from GitHub which release of Bracket Creator is the
// newest, and whether the running one was withdrawn. It only tells: it never
// downloads or installs anything, and a check that fails changes nothing.
package update

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/cmd/version"
)

// DefaultAPI is the address the project's releases are read from, with no
// slash at its end.
const DefaultAPI = "https://api.github.com/repos/gitrgoliveira/bracket-creator"

// releasePage is where a release's page lives, its tag coming last. An address
// is built from it and never taken from an answer, so an answer cannot send an
// organiser anywhere else.
const releasePage = "https://github.com/gitrgoliveira/bracket-creator/releases/tag/"

const (
	defaultInterval   = 24 * time.Hour
	defaultFirstDelay = 5 * time.Second
	defaultMinGap     = 10 * time.Minute
	defaultTimeout    = 10 * time.Second

	// maxAnswerBytes caps an answer, which carries one release's notes.
	maxAnswerBytes = 1 << 20
)

// Status is what the checker knows. Until the first good answer, and while the
// check is off, it names no release.
type Status struct {
	Running      string    `json:"running"`
	CheckEnabled bool      `json:"checkEnabled"`
	CheckedAt    time.Time `json:"checkedAt,omitzero"` // the last good answer
	Latest       string    `json:"latest"`             // a release tag, such as v2.8.1
	ReleaseURL   string    `json:"releaseURL"`         // the page of Latest
	Newer        bool      `json:"newer"`              // Latest is later than Running
	Withdrawn    bool      `json:"withdrawn"`          // Running was withdrawn
	// WithdrawnReason is one sentence, empty when the notes give none.
	WithdrawnReason string `json:"withdrawnReason"`
}

// Checker asks GitHub, in the background, which release is the newest. Set
// Running and call Run once; every other field has a default. A new Checker is
// on. The fields must not change once Run is called; the methods are safe to
// call from any goroutine.
type Checker struct {
	API        string        // default DefaultAPI
	Client     *http.Client  // its Timeout (default 10 s) bounds a whole check
	Running    string        // the version this program runs
	Interval   time.Duration // between checks, default 24 hours
	FirstDelay time.Duration // from Run to the first check, default 5 s
	MinGap     time.Duration // switching on checks at once only this long after the last check, default 10 minutes
	Log        *slog.Logger  // default slog.Default()

	mu     sync.Mutex
	off    bool
	answer Status        // the last good answer; Running and CheckEnabled are not kept in it
	wake   chan struct{} // tells Run the switch moved; nil until Run starts
}

// release is the part of GitHub's answer that is read.
type release struct {
	TagName    string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Body       string `json:"body"`
}

// Enabled reports whether the check is on.
func (c *Checker) Enabled() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return !c.off
}

// SetEnabled switches the check on or off. Off, no check starts and Status
// names no release; a check under way sends no further request, and the last
// good answer is kept for when the check is switched on again.
func (c *Checker) SetEnabled(on bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.off == !on {
		return
	}
	c.off = !on
	if c.wake == nil {
		return
	}
	select {
	case c.wake <- struct{}{}:
	default: // Run has yet to read the last one, and reads the switch then
	}
}

// Status returns what the last good answer said.
func (c *Checker) Status() Status {
	c.mu.Lock()
	defer c.mu.Unlock()
	var s Status
	if !c.off {
		s = c.answer
	}
	s.Running = c.running()
	s.CheckEnabled = !c.off
	return s
}

// Run checks shortly after it is called and then every Interval, until ctx
// ends. A running version with no release order (a branch, a sha, "dev", a
// -dirty build) could not use an answer, so nothing is asked for it.
func (c *Checker) Run(ctx context.Context) {
	running, ok := version.Order(c.running())
	if !ok {
		c.log().Info("update check: this build is not a release, so newer releases are not looked for", "version", c.running())
		return
	}

	wake := make(chan struct{}, 1)
	c.mu.Lock()
	c.wake = wake
	c.mu.Unlock()

	interval := orDefault(c.Interval, defaultInterval)
	minGap := orDefault(c.MinGap, defaultMinGap)
	timer := time.NewTimer(orDefault(c.FirstDelay, defaultFirstDelay))
	defer timer.Stop()

	var last time.Time // when the last check started
	// A check that failed (no network yet, GitHub's limit) is tried again after
	// retry, which doubles up to one interval; a good answer starts it over.
	retry, period := minGap, interval // period: how long the timer was set for after the last check
	for {
		due := timer.C
		if !c.Enabled() {
			due = nil
		}
		select {
		case <-ctx.Done():
			return
		case <-wake:
			// Switching on again soon after a check waits for the next one, so
			// flipping the switch cannot spend GitHub's hourly limit.
			wait := time.Duration(0)
			if !last.IsZero() && time.Since(last) < minGap {
				wait = time.Until(last.Add(period))
			}
			timer.Reset(wait)
		case <-due:
			if !c.Enabled() {
				continue // switched off as the check came due; wake sets the next one
			}
			last = time.Now()
			if c.check(ctx, running) {
				retry, period = minGap, interval
			} else {
				period, retry = min(retry, interval), min(2*retry, interval)
			}
			timer.Reset(period)
		}
	}
}

// errSwitchedOff says a check stopped because the organiser switched the
// update check off, so it holds no answer and needs no log line.
var errSwitchedOff = errors.New("the update check was switched off")

// check asks once and keeps a good answer, reporting whether it got one. A
// failure is one log line and leaves the last good answer in place; Run asks
// again after a short wait, which grows while the failures last. A check cut
// short by the switch is no good answer either, so it is asked again soon.
func (c *Checker) check(ctx context.Context, running [4]int) (ok bool) {
	defer func() {
		// This runs beside a live tournament, which it must never take down.
		if r := recover(); r != nil {
			c.log().Error("update check: panic recovered", "panic", r, "stack", string(debug.Stack()))
		}
	}()

	client := c.Client
	if client == nil {
		client = &http.Client{}
	}
	timed, cancel := context.WithTimeout(ctx, orDefault(client.Timeout, defaultTimeout))
	defer cancel()

	err := c.ask(timed, client, running)
	if err != nil && ctx.Err() == nil && !errors.Is(err, errSwitchedOff) {
		c.log().Info("update check: no complete answer; trying again soon", "err", err)
	}
	return err == nil
}

// ask reads the newest release and, when a release tag is running, that
// release's own notes. Notes that cannot be read do not cost the newest
// release: it is kept, with whatever an earlier reading of the notes said.
func (c *Checker) ask(ctx context.Context, client *http.Client, running [4]int) error {
	newest, err := c.fetch(ctx, client, "/releases/latest")
	if err != nil {
		return fmt.Errorf("the newest release: %w", err)
	}
	tag := strings.TrimSpace(newest.TagName)
	order, ok := version.Order(tag)
	if !ok || order[3] != 0 || newest.Draft || newest.Prerelease {
		return fmt.Errorf("the newest release: %q is not a published release", newest.TagName)
	}

	// Switched off while the first request was out: send no second one, and
	// keep what an earlier check found.
	if !c.Enabled() {
		return errSwitchedOff
	}

	var own release
	var notesErr error
	if running[3] == 0 {
		own, notesErr = c.fetch(ctx, client, fmt.Sprintf("/releases/tags/v%d.%d.%d", running[0], running[1], running[2]))
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	withdrawn, reason := c.answer.Withdrawn, c.answer.WithdrawnReason
	if notesErr == nil {
		withdrawn, reason = isWithdrawn(own.Body), withdrawnReason(own.Body)
	}
	// A withdrawn newest release is never offered as the update.
	newer := version.Before(running, order) && !isWithdrawn(newest.Body)
	c.answer = Status{
		CheckedAt:       time.Now(),
		Latest:          tag,
		ReleaseURL:      releasePage + tag,
		Newer:           newer,
		Withdrawn:       withdrawn,
		WithdrawnReason: reason,
	}
	if notesErr != nil {
		return fmt.Errorf("the running release's notes: %w", notesErr)
	}
	return nil
}

// fetch reads one release from the API. The request says which app asks and
// its version, and nothing else.
func (c *Checker) fetch(ctx context.Context, client *http.Client, path string) (rel release, err error) {
	api := c.API
	if api == "" {
		api = DefaultAPI
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, api+path, nil)
	if err != nil {
		return release{}, err
	}
	req.Header.Set("User-Agent", "bracket-creator/"+c.running())
	req.Header.Set("Accept", "application/vnd.github+json")

	resp, err := client.Do(req)
	if err != nil {
		return release{}, err
	}
	defer func() { err = errors.Join(err, resp.Body.Close()) }()

	if resp.StatusCode != http.StatusOK {
		return release{}, fmt.Errorf("GitHub answered %s", resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAnswerBytes+1))
	if err != nil {
		return release{}, err
	}
	if len(body) > maxAnswerBytes {
		return release{}, fmt.Errorf("the answer is larger than %d bytes", maxAnswerBytes)
	}
	if err := json.Unmarshal(body, &rel); err != nil {
		return release{}, fmt.Errorf("the answer cannot be read: %w", err)
	}
	return rel, nil
}

// running is Running without the line end a version file can carry, which a
// request header could not hold.
func (c *Checker) running() string { return strings.TrimSpace(c.Running) }

func (c *Checker) log() *slog.Logger {
	if c.Log != nil {
		return c.Log
	}
	return slog.Default()
}

func orDefault(d, def time.Duration) time.Duration {
	if d > 0 {
		return d
	}
	return def
}
