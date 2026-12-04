package mobileapp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/time/rate"
)

func TestParseTrustedProxies(t *testing.T) {
	for _, tt := range []struct {
		name    string
		raw     string
		want    []string
		wantBad string
	}{
		{name: "unset trusts no one", raw: "", want: nil},
		{name: "blank entries skipped", raw: " , ,", want: nil},
		{name: "one address", raw: "10.0.0.5", want: []string{"10.0.0.5"}},
		{name: "addresses and ranges, spaces trimmed", raw: " 10.0.0.5 , 172.30.0.0/24,fd00::/8 ", want: []string{"10.0.0.5", "172.30.0.0/24", "fd00::/8"}},
		{name: "a name is refused", raw: "caddy", wantBad: "caddy"},
		{name: "a bad prefix length is refused", raw: "10.0.0.5,172.30.0.0/33", wantBad: "172.30.0.0/33"},
		{name: "an address with a port is refused", raw: "10.0.0.5:443", wantBad: "10.0.0.5:443"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ParseTrustedProxies(tt.raw)
			if tt.wantBad != "" {
				require.Error(t, err)
				assert.Contains(t, err.Error(), TrustedProxiesEnv)
				assert.Contains(t, err.Error(), `"`+tt.wantBad+`"`)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tt.want, got)
		})
	}
}

// The per-address limit keys on the address the trusted-proxy rule
// judges: an untrusted peer's forged X-Forwarded-For is ignored, a trusted
// proxy's is used.
func TestRateLimit_KeysOnTheJudgedClientAddress(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tt := range []struct {
		name     string
		trusted  string
		peer     string
		forwards []string // one request per entry
		want     []int
	}{
		{
			name:     "untrusted peer, a forged new address each time, is limited by its own",
			trusted:  "",
			peer:     "198.51.100.9:4321",
			forwards: []string{"203.0.113.1", "203.0.113.2"},
			want:     []int{http.StatusOK, http.StatusTooManyRequests},
		},
		{
			name:     "a peer outside the trusted range is limited by its own",
			trusted:  "172.30.0.0/24",
			peer:     "198.51.100.9:4321",
			forwards: []string{"203.0.113.1", "203.0.113.2"},
			want:     []int{http.StatusOK, http.StatusTooManyRequests},
		},
		{
			name:     "trusted proxy, two visitors, each has a limit of their own",
			trusted:  "172.30.0.0/24",
			peer:     "172.30.0.2:40000",
			forwards: []string{"203.0.113.1", "203.0.113.2"},
			want:     []int{http.StatusOK, http.StatusOK},
		},
		{
			name:     "trusted proxy, one visitor twice, is limited",
			trusted:  "172.30.0.2",
			peer:     "172.30.0.2:40000",
			forwards: []string{"203.0.113.1", "203.0.113.1"},
			want:     []int{http.StatusOK, http.StatusTooManyRequests},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rl := &APIRateLimiter{
				global: rate.NewLimiter(rate.Inf, 1),
				perIP:  newPerIPLimiter(0.0001, 1),
			}
			defer rl.Close()
			e := gin.New()
			require.NoError(t, e.SetTrustedProxies(nil))
			proxies, perr := ParseTrustedProxies(tt.trusted)
			require.NoError(t, perr)
			require.NoError(t, ApplyTrustedProxies(e, proxies))
			e.Use(rl.Middleware())
			e.GET("/x", func(c *gin.Context) { c.Status(http.StatusOK) })
			for i, fwd := range tt.forwards {
				req := httptest.NewRequest(http.MethodGet, "/x", nil)
				req.RemoteAddr = tt.peer
				req.Header.Set("X-Forwarded-For", fwd)
				req.Header.Set("X-Real-IP", fwd)
				rec := httptest.NewRecorder()
				e.ServeHTTP(rec, req)
				assert.Equal(t, tt.want[i], rec.Code, "request %d", i)
			}
		})
	}
}

// Each part of a write sequence is sent from the sequence's client address
// as the trusted-proxy rule judged it, with no forwarding header, so a part
// can never be judged from a different address than the sequence.
func TestWriteSequence_APartIsSentFromTheJudgedAddress(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, tt := range []struct {
		name, trusted, peer, forwarded, wantRemote, wantHost string
	}{
		{"untrusted peer's forged header never reaches the part", "", "198.51.100.9:4321", "203.0.113.7", "198.51.100.9:4321", "198.51.100.9"},
		{"peer outside the trusted range", "172.30.0.0/24", "198.51.100.9:4321", "203.0.113.7", "198.51.100.9:4321", "198.51.100.9"},
		{"trusted proxy's forwarded address", "172.30.0.0/24", "172.30.0.2:40000", "203.0.113.7", "203.0.113.7:40000", "203.0.113.7"},
		{"trusted proxy, the last untrusted hop wins", "172.30.0.0/24", "172.30.0.2:40000", "192.0.2.1, 203.0.113.7", "203.0.113.7:40000", "203.0.113.7"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var mu sync.Mutex
			type seen struct {
				remote, xff, xri, clientIP string
			}
			var got []seen
			// The parts run through the same engine, as in the app, so the
			// part's own ClientIP is what the rate limit would key it on.
			e := gin.New()
			require.NoError(t, e.SetTrustedProxies(nil))
			proxies, perr := ParseTrustedProxies(tt.trusted)
			require.NoError(t, perr)
			require.NoError(t, ApplyTrustedProxies(e, proxies))
			e.PUT("/api/competitions/:id/matches/:mid/score", func(c *gin.Context) {
				mu.Lock()
				got = append(got, seen{c.Request.RemoteAddr, c.GetHeader("X-Forwarded-For"), c.GetHeader("X-Real-IP"), c.ClientIP()})
				mu.Unlock()
				c.JSON(http.StatusOK, gin.H{})
			})
			registerWriteSequenceHandler(e.Group("/api"), e)

			raw, err := json.Marshal(map[string]any{"parts": []map[string]any{
				wsPart("score", "c1", "Pool A-0", map[string]any{"x": 1}),
				wsPart("score", "c1", "Pool A-1", map[string]any{"x": 2}),
			}})
			require.NoError(t, err)
			req := httptest.NewRequest(http.MethodPost, "/api/write-sequence", bytes.NewReader(raw)).WithContext(context.Background())
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Forwarded-For", tt.forwarded)
			req.RemoteAddr = tt.peer
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

			mu.Lock()
			defer mu.Unlock()
			require.Len(t, got, 2)
			for i, p := range got {
				assert.Equal(t, tt.wantRemote, p.remote, "part %d", i)
				assert.Empty(t, p.xff, "part %d", i)
				assert.Empty(t, p.xri, "part %d", i)
				assert.Equal(t, tt.wantHost, p.clientIP, "part %d judged as the sequence was", i)
			}
		})
	}
}
