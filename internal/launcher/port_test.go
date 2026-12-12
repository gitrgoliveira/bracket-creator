package launcher

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
)

// fakeListener is a listener that was opened on a port in these tests.
type fakeListener struct {
	net.Listener
	port int
}

// portFixture drives a PortFinder with no real port: the ports listed in
// answering run a Bracket Creator (from the look numbered answerFrom on,
// counting from 1), dialling the ports in dialled connects, and binding the
// ports in bindFails fails.
type portFixture struct {
	answering  map[int]bool
	answerFrom int32
	dialled    map[int]bool
	bindFails  map[int]bool
	calls      atomic.Int32
	probed     int32
	listened   []int
}

func (p *portFixture) finder(first int) *PortFinder {
	f := NewPortFinder(first)
	f.ProbeBudget = time.Second
	// A look asks every probed port once, all at the same time, and the next
	// look starts only after the last answer. The look a call belongs to is
	// therefore its call number divided by the ports a look asks, whatever
	// order the goroutines run in (counting only the first port's call let a
	// later port's goroutine run before it and miss the look).
	p.probed = int32(len(f.Probe))
	f.Answers = func(_ context.Context, port int) bool {
		look := (p.calls.Add(1)-1)/p.probed + 1
		return p.answering[port] && look >= p.answerFrom
	}
	f.Dial = func(_ context.Context, _, address string) (net.Conn, error) {
		if p.dialled[portOf(address)] {
			a, b := net.Pipe()
			if err := b.Close(); err != nil {
				return nil, err
			}
			return a, nil
		}
		return nil, errors.New("connection refused")
	}
	f.Listen = func(_, address string) (net.Listener, error) {
		port := portOf(address)
		if !strings.HasPrefix(address, "0.0.0.0:") {
			return nil, fmt.Errorf("listened on %s, not the hall network", address)
		}
		p.listened = append(p.listened, port)
		if p.bindFails[port] {
			return nil, errors.New("address already in use")
		}
		return fakeListener{port: port}, nil
	}
	return f
}

// looks is how many looks the finder has made: every look asks each probed
// port once.
func (p *portFixture) looks() int32 {
	return p.calls.Load() / p.probed
}

func portOf(address string) int {
	_, port, err := net.SplitHostPort(address)
	if err != nil {
		panic(err)
	}
	n, err := strconv.Atoi(port)
	if err != nil {
		panic(err)
	}
	return n
}

func TestNewPortFinderRanges(t *testing.T) {
	cases := []struct {
		first, last, probed int
	}{
		{8080, 8099, 20},
		{8090, 8099, 20},
		{9000, 9019, 40},
		{8075, 8094, 25},
		{65530, 65535, 26},
	}
	for _, tc := range cases {
		f := NewPortFinder(tc.first)
		if f.First != tc.first || f.Last != tc.last || len(f.Probe) != tc.probed || f.ListenHost != "0.0.0.0" {
			t.Errorf("NewPortFinder(%d): %d..%d, %d probed, host %s", tc.first, f.First, f.Last, len(f.Probe), f.ListenHost)
		}
	}
}

func TestFindGoesToTheRunningBracketCreator(t *testing.T) {
	p := &portFixture{answering: map[int]bool{8085: true, 8083: true}, answerFrom: 1}
	choice, err := p.finder(8080).Find(context.Background())
	if err != nil || choice.RunningURL != "http://localhost:8083/admin" || choice.Listener != nil {
		t.Fatalf("Find = %+v, %v", choice, err)
	}
	if len(p.listened) != 0 {
		t.Fatal("a launch listened beside a running Bracket Creator")
	}
}

func TestFindListensOnTheFirstFreePort(t *testing.T) {
	p := &portFixture{dialled: map[int]bool{8080: true}, bindFails: map[int]bool{8081: true}}
	choice, err := p.finder(8080).Find(context.Background())
	if err != nil || choice.Port != 8082 || choice.RunningURL != "" {
		t.Fatalf("Find = %+v, %v", choice, err)
	}
	if got := choice.Listener.(fakeListener).port; got != 8082 {
		t.Fatalf("listener on %d", got)
	}
	if fmt.Sprint(p.listened) != "[8081 8082]" {
		t.Fatalf("binds tried: %v (a port that answers a dial is never bound)", p.listened)
	}
	if p.looks() != 2 {
		t.Fatalf("looked %d times for a running Bracket Creator, want 2", p.looks())
	}
}

func TestFindLooksAgainWhenTheBindIsLost(t *testing.T) {
	// Two launches started together: neither answered the first look; this
	// one lost the bind of 8080 to the other, which answers by the second.
	p := &portFixture{answering: map[int]bool{8080: true}, answerFrom: 2, bindFails: map[int]bool{8080: true}}
	choice, err := p.finder(8080).Find(context.Background())
	if err != nil || choice.RunningURL != "http://localhost:8080/admin" {
		t.Fatalf("Find = %+v, %v", choice, err)
	}
}

func TestFindLooksAgainOnce(t *testing.T) {
	p := &portFixture{bindFails: map[int]bool{8080: true, 8081: true, 8082: true}}
	choice, err := p.finder(8080).Find(context.Background())
	if err != nil || choice.Port != 8083 {
		t.Fatalf("Find = %+v, %v", choice, err)
	}
	if p.looks() != 2 {
		t.Fatalf("looked %d times, want 2", p.looks())
	}
}

func TestFindWithEveryPortInUse(t *testing.T) {
	busy := map[int]bool{}
	for port := 9000; port <= 9019; port++ {
		busy[port] = true
	}
	p := &portFixture{bindFails: busy}
	_, err := p.finder(9000).Find(context.Background())
	var none *NoFreePortError
	if !errors.As(err, &none) || none.First != 9000 || none.Last != 9019 {
		t.Fatalf("Find = %v", err)
	}
	if msg := err.Error(); !strings.Contains(msg, "9000 to 9019") || !strings.Contains(msg, "PORT") {
		t.Fatalf("the message does not say what to do: %q", msg)
	}
}

func TestFindStopsWhenItsContextEnds(t *testing.T) {
	p := &portFixture{}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := p.finder(8080).Find(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("Find = %v", err)
	}
}

func TestFindOnRealPorts(t *testing.T) {
	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := free.Addr().(*net.TCPAddr).Port
	if err := free.Close(); err != nil {
		t.Fatal(err)
	}
	finder := func() *PortFinder {
		f := NewPortFinder(port)
		f.Last = port
		f.ListenHost = "127.0.0.1"
		f.Answers = func(context.Context, int) bool { return false }
		return f
	}

	choice, err := finder().Find(context.Background())
	if err != nil || choice.Port != port {
		t.Fatalf("Find on a free port: %+v, %v", choice, err)
	}
	defer func() {
		if err := choice.Listener.Close(); err != nil {
			t.Error(err)
		}
	}()

	// The port now answers a dial, so a second launch passes it over.
	if _, err := finder().Find(context.Background()); err == nil {
		t.Fatal("a second launch bound the port the first holds")
	}
}

func TestAuthConfigAnswersOnlyAsBracketCreator(t *testing.T) {
	cases := map[string]http.HandlerFunc{
		"auth-config": func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, `{"mode":"file","resetEnabled":true,"launch":{"folderOpen":true,"canChooseFolder":true}}`)
		},
		"a mobile-app": func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, `{"mode":"file","resetEnabled":true}`)
		},
		"not found": func(w http.ResponseWriter, r *http.Request) {
			http.NotFound(w, r)
		},
		"not JSON": func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, "<html>")
		},
		"no mode": func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, `{"launch":{"folderOpen":false}}`)
		},
		"a redirect": func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/elsewhere", http.StatusFound)
		},
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for name, h := range cases {
		srv := httptest.NewServer(h)
		got := authConfigAnswers(context.Background(), client, srv.URL+"/api/auth-config")
		srv.Close()
		if got != (name == "auth-config") {
			t.Errorf("%s: answers = %v", name, got)
		}
	}
	if authConfigAnswers(context.Background(), client, "http://127.0.0.1:1/api/auth-config") {
		t.Error("a closed port answered")
	}
	if authConfigAnswers(context.Background(), client, "http://[::1]:%zz/") {
		t.Error("an address that does not parse answered")
	}
}

func TestTheDefaultProbeFindsARunningBracketCreator(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/auth-config" {
			http.NotFound(w, r)
			return
		}
		fmt.Fprint(w, `{"mode":"file","launch":{"folderOpen":false,"canChooseFolder":true}}`)
	}))
	defer srv.Close()
	port := srv.Listener.Addr().(*net.TCPAddr).Port

	f := NewPortFinder(port)
	f.Probe = []int{port}
	choice, err := f.Find(context.Background())
	if err != nil || choice.RunningURL != OrganiserURL(port) {
		t.Fatalf("Find = %+v, %v", choice, err)
	}
}

// TestTheProbeTellsALaunchFromAMobileApp runs the real auth-config handler:
// a launch's answer is handed over to, a terminal `mobile-app`'s is passed
// over, so a double-click never lands on a server it did not start.
func TestTheProbeTellsALaunchFromAMobileApp(t *testing.T) {
	verifier, err := mobileapp.NewBcryptVerifier("$2a$10$abcdefghijklmnopqrstuuJ3yZ7k1mQmQmQmQmQmQmQmQmQmQmQmQ")
	if err != nil {
		t.Fatalf("NewBcryptVerifier: %v", err)
	}
	for _, launch := range []bool{true, false} {
		gin.SetMode(gin.TestMode)
		engine := gin.New()
		mobileapp.RegisterAuthConfigHandlers(engine.Group("/api"), verifier, mobileapp.RouterOptions{Launch: launch})
		srv := httptest.NewServer(engine)
		got := authConfigAnswers(context.Background(), http.DefaultClient, srv.URL+"/api/auth-config")
		srv.Close()
		if got != launch {
			t.Errorf("launch=%v: answers = %v", launch, got)
		}
	}
}
