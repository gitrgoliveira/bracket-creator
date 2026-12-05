package mobileapp

import (
	"context"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// networkAddress is one address another device in the hall opens to reach
// this server.
type networkAddress struct {
	IP        string `json:"ip"`
	URL       string `json:"url"`
	Interface string `json:"interface"`
}

// networkAddressesResponse is the wire shape of GET /api/network/addresses.
type networkAddressesResponse struct {
	// Port is the port the server listens on, which every URL carries.
	Port int `json:"port"`
	// LocalhostOnly says the server listens on a loopback address, so no
	// other device can connect whatever the addresses are (`mobile-app`
	// without `--bind 0.0.0.0`); Addresses is then empty.
	LocalhostOnly bool `json:"localhostOnly"`
	// Addresses lists this computer's IPv4 addresses on its networks, in
	// the order the system lists its interfaces; empty when it is on no
	// network.
	Addresses []networkAddress `json:"addresses"`
}

// netInterface is the part of a network interface the address list reads.
type netInterface struct {
	Name  string
	Up    bool
	Addrs []net.Addr
}

// networkLookup is what the address list asks the system: its interfaces,
// and the addresses a listen name resolves to. Tests give their own.
type networkLookup struct {
	interfaces func() ([]netInterface, error)
	resolve    func(ctx context.Context, host string) ([]net.IP, error)
}

// systemNetwork reads the computer's own interfaces and resolver.
var systemNetwork = networkLookup{
	interfaces: func() ([]netInterface, error) {
		ifaces, err := net.Interfaces()
		if err != nil {
			return nil, err
		}
		out := make([]netInterface, 0, len(ifaces))
		for _, iface := range ifaces {
			if iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			addrs, aerr := iface.Addrs()
			if aerr != nil {
				// One interface that cannot be read leaves the others listed.
				continue
			}
			out = append(out, netInterface{Name: iface.Name, Up: iface.Flags&net.FlagUp != 0, Addrs: addrs})
		}
		return out, nil
	},
	resolve: func(ctx context.Context, host string) ([]net.IP, error) {
		return net.DefaultResolver.LookupIP(ctx, "ip", host)
	},
}

// resolveTimeout bounds the lookup of a listen address given as a name.
const resolveTimeout = 2 * time.Second

// RegisterNetworkHandlers wires GET /api/network/addresses on the organiser
// group: the addresses the court address dialog shows and encodes as QR
// codes, the server's own IPv4 addresses with the port it listens on. It is
// on the self-run gated list (isSelfRunMainGatedConfigRoute) too.
func RegisterNetworkHandlers(r *gin.RouterGroup, opts RouterOptions) {
	registerNetworkHandlers(r, opts, systemNetwork)
}

func registerNetworkHandlers(r *gin.RouterGroup, opts RouterOptions, lookup networkLookup) {
	r.GET("/network/addresses", func(c *gin.Context) {
		resp, err := networkAddresses(c.Request.Context(), opts.ListenAddress, opts.Port, lookup)
		if err != nil {
			internalError(c, err)
			return
		}
		c.JSON(http.StatusOK, resp)
	})
}

// networkAddresses answers which URLs another device opens to reach a server
// listening on listenHost:port.
//
//   - Every interface ("", "0.0.0.0", "::"): every non-loopback, non
//     link-local IPv4 address of an interface that is up.
//   - A loopback address or "localhost": none, and LocalhostOnly.
//   - One IPv4 address: that address alone.
//   - An IPv6 address: none, since the list is of IPv4 addresses.
//   - Another name: the addresses it resolves to, as for an address (all
//     loopback is LocalhostOnly); none when the name no longer resolves.
func networkAddresses(ctx context.Context, listenHost string, port int, lookup networkLookup) (networkAddressesResponse, error) {
	resp := networkAddressesResponse{Port: port, Addresses: []networkAddress{}}
	host := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(listenHost), "["), "]")

	var only []net.IP // nil: every interface
	switch {
	case host == "" || host == "0.0.0.0" || host == "::":
	case strings.EqualFold(host, "localhost"):
		resp.LocalhostOnly = true
		return resp, nil
	default:
		if ip := net.ParseIP(host); ip != nil {
			only = []net.IP{ip}
		} else {
			rctx, cancel := context.WithTimeout(ctx, resolveTimeout)
			ips, err := lookup.resolve(rctx, host)
			cancel()
			if err != nil {
				// The name resolved when the server started, so a failure now is
				// the network (the hall's DNS down): no addresses, as with no
				// network, never a server fault.
				return resp, nil
			}
			only = ips
		}
		loopback := len(only) > 0
		for _, ip := range only {
			loopback = loopback && ip.IsLoopback()
		}
		if loopback {
			resp.LocalhostOnly = true
			return resp, nil
		}
	}

	ifaces, err := lookup.interfaces()
	if err != nil {
		return resp, err
	}
	seen := map[string]bool{}
	for _, iface := range ifaces {
		if !iface.Up {
			continue
		}
		for _, addr := range iface.Addrs {
			ip := addrIP(addr).To4()
			if !HallAddress(ip) || seen[ip.String()] || (only != nil && !containsIP(only, ip)) {
				continue
			}
			seen[ip.String()] = true
			resp.Addresses = append(resp.Addresses, networkAddress{
				IP:        ip.String(),
				URL:       "http://" + net.JoinHostPort(ip.String(), strconv.Itoa(port)),
				Interface: iface.Name,
			})
		}
	}
	return resp, nil
}

// addrIP is the IP of an interface address (nil for another kind).
func addrIP(addr net.Addr) net.IP {
	switch a := addr.(type) {
	case *net.IPNet:
		return a.IP
	case *net.IPAddr:
		return a.IP
	}
	return nil
}

// HallAddress reports whether ip (IPv4, or nil) is one another device on the
// network can open: not loopback, link-local (169.254/16, a network with no
// DHCP), unspecified or multicast. It is the one owner of that rule: the
// court address dialog's list and the launch mode's terminal and tray
// addresses both ask it.
func HallAddress(ip net.IP) bool {
	return ip != nil && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() && !ip.IsUnspecified() && !ip.IsMulticast()
}

func containsIP(ips []net.IP, ip net.IP) bool {
	for _, candidate := range ips {
		if candidate.Equal(ip) {
			return true
		}
	}
	return false
}
