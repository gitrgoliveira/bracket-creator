package launcher

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// The ports a launch looks at: it listens on the first free one from the
// first port it is given (PORT, by default DefaultFirstPort) up to
// DefaultLastPort, and looks for another launch already running on all of
// them.
const (
	DefaultFirstPort = 8080
	DefaultLastPort  = 8099
	// portSpan is how many ports a launch tries from a first port outside
	// the default range.
	portSpan = DefaultLastPort - DefaultFirstPort + 1
	// maxPort is the highest port there is; a range from a first port near
	// it stops there.
	maxPort = 65535
)

// probeBudget is how long a launch spends, in all, asking the ports whether
// a Bracket Creator answers on them.
const probeBudget = time.Second

// busyDialTimeout bounds one dial that asks whether a port is in use.
const busyDialTimeout = 200 * time.Millisecond

// NoFreePortError is returned by Find when every port it tried is in use.
// Its text is the plain message the launch prints, logs and shows.
type NoFreePortError struct {
	First, Last int
}

func (e *NoFreePortError) Error() string {
	return fmt.Sprintf("Bracket Creator cannot start: every port from %d to %d is in use on this computer. Close the program that uses them, or start Bracket Creator with PORT set to a free port.", e.First, e.Last)
}

// PortChoice is where a launch goes. RunningURL is set when another Bracket
// Creator (a launch or a `mobile-app`) already answers on this computer: the
// launch opens the browser there and exits without starting a server.
// Otherwise Listener is open on Port, on the hall network, for this launch
// to serve.
type PortChoice struct {
	Listener   net.Listener
	Port       int
	RunningURL string
}

// PortFinder chooses a launch's port. The zero value is not usable; use
// NewPortFinder, whose functions a test replaces.
type PortFinder struct {
	// First and Last bound the ports this launch may listen on.
	First, Last int
	// Probe are the ports asked whether a Bracket Creator answers.
	Probe []int
	// ListenHost is the address listened on ("0.0.0.0": the hall network).
	ListenHost string
	// Listen opens a listener (net.Listen).
	Listen func(network, address string) (net.Listener, error)
	// Dial connects to a port of this computer, to tell whether something
	// already listens there (a bind alone can succeed beside a program on
	// 127.0.0.1 on some systems).
	Dial func(ctx context.Context, network, address string) (net.Conn, error)
	// Answers reports whether a Bracket Creator answers on port.
	Answers func(ctx context.Context, port int) bool
	// ProbeBudget bounds one look over every probed port.
	ProbeBudget time.Duration
}

// NewPortFinder returns the finder for a launch whose first port is first
// (PORT, or DefaultFirstPort). From a first port inside the default range a
// launch tries up to DefaultLastPort; from one outside it, the twenty ports
// from it. Every port of both ranges is probed.
func NewPortFinder(first int) *PortFinder {
	last := DefaultLastPort
	if first < DefaultFirstPort || first > DefaultLastPort {
		last = min(first+portSpan-1, maxPort)
	}
	probe := make([]int, 0, portSpan*2)
	seen := map[int]bool{}
	for _, span := range [][2]int{{DefaultFirstPort, DefaultLastPort}, {first, last}} {
		for p := span[0]; p <= span[1]; p++ {
			if !seen[p] {
				seen[p] = true
				probe = append(probe, p)
			}
		}
	}
	client := &http.Client{
		// A Bracket Creator answers itself; a redirect is someone else.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	dialer := &net.Dialer{}
	return &PortFinder{
		First:       first,
		Last:        last,
		Probe:       probe,
		ListenHost:  "0.0.0.0",
		Listen:      net.Listen,
		Dial:        dialer.DialContext,
		Answers:     func(ctx context.Context, port int) bool { return bracketCreatorAnswers(ctx, client, port) },
		ProbeBudget: probeBudget,
	}
}

// Find chooses the launch's port. First it asks every probed port whether a
// Bracket Creator answers, and goes there if one does. Otherwise it listens
// on the first free port from First to Last, free meaning nothing answers a
// dial to 127.0.0.1 or [::1] and the bind succeeds. The first port found in
// use after that look triggers one more look, so two launches started
// together end at one server: the one that lost the bind finds the other.
// Every port in use: NoFreePortError.
func (f *PortFinder) Find(ctx context.Context) (PortChoice, error) {
	if url := f.running(ctx); url != "" {
		return PortChoice{RunningURL: url}, nil
	}
	lookedAgain := false
	lookAgain := func() string {
		if lookedAgain {
			return ""
		}
		lookedAgain = true
		return f.running(ctx)
	}
	for port := f.First; port <= f.Last; port++ {
		if err := ctx.Err(); err != nil {
			return PortChoice{}, err
		}
		if f.inUse(ctx, port) {
			if url := lookAgain(); url != "" {
				return PortChoice{RunningURL: url}, nil
			}
			continue
		}
		ln, err := f.Listen("tcp", net.JoinHostPort(f.ListenHost, strconv.Itoa(port)))
		if err != nil {
			if url := lookAgain(); url != "" {
				return PortChoice{RunningURL: url}, nil
			}
			continue
		}
		return PortChoice{Listener: ln, Port: port}, nil
	}
	return PortChoice{}, &NoFreePortError{First: f.First, Last: f.Last}
}

// running asks every probed port at once, within ProbeBudget, whether a
// launch answers, and returns the organiser page's address on the
// lowest port that does, or "".
func (f *PortFinder) running(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, f.ProbeBudget)
	defer cancel()
	answered := make([]bool, len(f.Probe))
	var wg sync.WaitGroup
	for i, port := range f.Probe {
		wg.Add(1)
		go func() {
			defer wg.Done()
			answered[i] = f.Answers(ctx, port)
		}()
	}
	wg.Wait()
	best := 0
	for i, port := range f.Probe {
		if answered[i] && (best == 0 || port < best) {
			best = port
		}
	}
	if best == 0 {
		return ""
	}
	return OrganiserURL(best)
}

// OrganiserURL is the organiser page on this computer at port.
func OrganiserURL(port int) string {
	return "http://localhost:" + strconv.Itoa(port) + "/admin"
}

// inUse reports whether something on this computer already accepts
// connections on port, over IPv4 or IPv6 loopback.
func (f *PortFinder) inUse(ctx context.Context, port int) bool {
	for _, host := range []string{"127.0.0.1", "::1"} {
		dctx, cancel := context.WithTimeout(ctx, busyDialTimeout)
		conn, err := f.Dial(dctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
		cancel()
		if err == nil {
			closeQuietly(conn, "a port probe connection")
			return true
		}
	}
	return false
}

// closeQuietly closes c, which only a probe used: a failure changes nothing,
// so it goes to the debug log.
func closeQuietly(c io.Closer, what string) {
	if err := c.Close(); err != nil {
		slog.Debug("launch: closing "+what+" failed", "err", err)
	}
}

// maxProbeBody caps the auth-config answer a probe reads.
const maxProbeBody = 64 << 10

// bracketCreatorAnswers reports whether a launch answers on port of this
// computer: its public GET /api/auth-config answers 200 with a JSON object
// naming an auth mode and carrying the launch block, which only a launch
// sends. A `mobile-app` started in a terminal sends no launch block, so a
// double-click passes it over like any busy port and starts its own.
func bracketCreatorAnswers(ctx context.Context, client *http.Client, port int) bool {
	for _, host := range []string{"127.0.0.1", "::1"} {
		if authConfigAnswers(ctx, client, "http://"+net.JoinHostPort(host, strconv.Itoa(port))+"/api/auth-config") {
			return true
		}
	}
	return false
}

// authConfigAnswers reports whether address answers as a launch's
// auth-config does.
func authConfigAnswers(ctx context.Context, client *http.Client, address string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return false
	}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer closeQuietly(resp.Body, "a port probe answer")
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var body struct {
		Mode   string    `json:"mode"`
		Launch *struct{} `json:"launch"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxProbeBody)).Decode(&body); err != nil {
		return false
	}
	return body.Mode != "" && body.Launch != nil
}
