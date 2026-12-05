package mobileapp

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func ipNet(cidr string) net.Addr {
	ip, n, err := net.ParseCIDR(cidr)
	if err != nil {
		panic(err)
	}
	n.IP = ip
	return n
}

// hallNetwork is a laptop on Wi-Fi and a wired network, with the addresses
// the list must leave out beside them.
func hallNetwork() networkLookup {
	return networkLookup{
		interfaces: func() ([]netInterface, error) {
			return []netInterface{
				{Name: "en0", Up: true, Addrs: []net.Addr{
					ipNet("fe80::1c2b:3aff:fe4d:5e6f/64"), // IPv6 link-local
					ipNet("192.168.1.10/24"),
					ipNet("2001:db8::10/64"), // IPv6: the list is IPv4
				}},
				{Name: "en1", Up: false, Addrs: []net.Addr{ipNet("10.0.0.5/8")}}, // down
				{Name: "en5", Up: true, Addrs: []net.Addr{
					ipNet("169.254.12.7/16"), // no DHCP: no other device reaches it
					&net.IPAddr{IP: net.ParseIP("172.16.0.20")},
				}},
				{Name: "bridge0", Up: true, Addrs: []net.Addr{ipNet("192.168.1.10/24")}}, // the same address twice
				{Name: "utun3", Up: true, Addrs: []net.Addr{&net.UnixAddr{Name: "x"}}},   // not an IP
			}, nil
		},
		resolve: func(_ context.Context, host string) ([]net.IP, error) {
			switch host {
			case "laptop.local":
				return []net.IP{net.ParseIP("172.16.0.20")}, nil
			case "loop.test":
				return []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")}, nil
			}
			return nil, errors.New("no such host")
		},
	}
}

func TestNetworkAddresses(t *testing.T) {
	wifi := networkAddress{IP: "192.168.1.10", URL: "http://192.168.1.10:8081", Interface: "en0"}
	wired := networkAddress{IP: "172.16.0.20", URL: "http://172.16.0.20:8081", Interface: "en5"}
	for _, tc := range []struct {
		name          string
		listen        string
		wantLocalhost bool
		want          []networkAddress
	}{
		{"every interface (launch mode)", "0.0.0.0", false, []networkAddress{wifi, wired}},
		{"every interface, empty", "", false, []networkAddress{wifi, wired}},
		{"every interface, IPv6 any", "::", false, []networkAddress{wifi, wired}},
		{"every interface, bracketed", "[::]", false, []networkAddress{wifi, wired}},
		{"localhost (mobile-app's default)", "localhost", true, []networkAddress{}},
		{"LOCALHOST", "LOCALHOST", true, []networkAddress{}},
		{"loopback IPv4", "127.0.0.1", true, []networkAddress{}},
		{"loopback IPv6", "::1", true, []networkAddress{}},
		{"a name that resolves to loopback", "loop.test", true, []networkAddress{}},
		{"one address of this computer", "172.16.0.20", false, []networkAddress{wired}},
		{"a name for one address", "laptop.local", false, []networkAddress{wired}},
		{"an address no interface holds", "10.9.9.9", false, []networkAddress{}},
		{"an IPv6 address", "2001:db8::10", false, []networkAddress{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := networkAddresses(context.Background(), tc.listen, 8081, hallNetwork())
			require.NoError(t, err)
			assert.Equal(t, 8081, got.Port)
			assert.Equal(t, tc.wantLocalhost, got.LocalhostOnly)
			assert.Equal(t, tc.want, got.Addresses)
		})
	}
}

// With no network (only loopback, which the system lister leaves out), the
// list is empty, never null, so the page says the computer is on no network.
func TestNetworkAddresses_NoNetwork(t *testing.T) {
	lookup := networkLookup{interfaces: func() ([]netInterface, error) { return nil, nil }}
	got, err := networkAddresses(context.Background(), "0.0.0.0", 8080, lookup)
	require.NoError(t, err)
	assert.False(t, got.LocalhostOnly)
	assert.NotNil(t, got.Addresses)
	assert.Empty(t, got.Addresses)
}

func TestNetworkAddresses_Errors(t *testing.T) {
	// A listen name that no longer resolves lists no addresses, as with no network.
	got, err := networkAddresses(context.Background(), "nowhere.test", 8080, hallNetwork())
	require.NoError(t, err)
	assert.False(t, got.LocalhostOnly)
	assert.NotNil(t, got.Addresses)
	assert.Empty(t, got.Addresses)

	broken := networkLookup{interfaces: func() ([]netInterface, error) { return nil, errors.New("boom") }}
	_, err = networkAddresses(context.Background(), "0.0.0.0", 8080, broken)
	assert.Error(t, err)
}

// The system lister runs on any machine; whatever it finds, it leaves out
// loopback, so the answer for every interface never lists 127.0.0.1.
func TestSystemNetwork_ListsNoLoopback(t *testing.T) {
	got, err := networkAddresses(context.Background(), "0.0.0.0", 8080, systemNetwork)
	require.NoError(t, err)
	for _, a := range got.Addresses {
		ip := net.ParseIP(a.IP)
		require.NotNil(t, ip)
		assert.False(t, ip.IsLoopback(), a.IP)
		assert.False(t, ip.IsLinkLocalUnicast(), a.IP)
		assert.NotNil(t, ip.To4(), a.IP)
	}
	ips, err := systemNetwork.resolve(context.Background(), "localhost")
	require.NoError(t, err)
	assert.NotEmpty(t, ips)
}

func TestNetworkAddressesHandler(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	registerNetworkHandlers(r.Group("/api"), RouterOptions{ListenAddress: "0.0.0.0", Port: 8081}, hallNetwork())
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/network/addresses", nil))
	require.Equal(t, http.StatusOK, w.Code)
	var got map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
	assert.Equal(t, float64(8081), got["port"])
	assert.Equal(t, false, got["localhostOnly"])
	assert.Equal(t, []any{
		map[string]any{"ip": "192.168.1.10", "url": "http://192.168.1.10:8081", "interface": "en0"},
		map[string]any{"ip": "172.16.0.20", "url": "http://172.16.0.20:8081", "interface": "en5"},
	}, got["addresses"])

	r = gin.New()
	registerNetworkHandlers(r.Group("/api"), RouterOptions{ListenAddress: "nowhere.test", Port: 8081}, hallNetwork())
	w = httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/network/addresses", nil))
	assert.Equal(t, http.StatusOK, w.Code, "a name that no longer resolves is no addresses, not a server fault")
	assert.JSONEq(t, `{"port":8081,"localhostOnly":false,"addresses":[]}`, w.Body.String())
}

// The route is the organiser's: mounted behind the sign-in, and kept there in
// self-run, where the operational routes are public.
func TestNetworkAddresses_OrganiserOnly(t *testing.T) {
	assert.True(t, isSelfRunMainGatedConfigRoute(http.MethodGet, "/api/network/addresses"))

	r, _ := newLaunchTestRouter(t, RouterOptions{ListenAddress: "localhost", Port: 8080})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, launchRequest(http.MethodPost, "/api/tournament", "127.0.0.1:50000", "localhost:8080", "", newTournamentBody()))
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

	w = httptest.NewRecorder()
	r.ServeHTTP(w, launchRequest(http.MethodGet, "/api/network/addresses", "127.0.0.1:50000", "localhost:8080", "", nil))
	assert.Equal(t, http.StatusUnauthorized, w.Code)

	w = httptest.NewRecorder()
	req := launchRequest(http.MethodGet, "/api/network/addresses", "127.0.0.1:50000", "localhost:8080", "", nil)
	req.Header.Set("X-Tournament-Password", "secret")
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var got networkAddressesResponse
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
	assert.True(t, got.LocalhostOnly, "mobile-app on localhost says no other device can connect")
	assert.Equal(t, 8080, got.Port)
	assert.Empty(t, got.Addresses)
}
