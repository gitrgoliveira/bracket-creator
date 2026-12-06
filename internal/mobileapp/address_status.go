package mobileapp

import (
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The address status (bc-qrmv, bc-qrpr, bc-qrpt): the facts the organiser's
// pages judge a printed QR code's address by. The server sends facts only;
// the browser combines them (web-mobile/js/qr_address.jsx), because the
// posters' address is the browser's own origin while the Public URL is blank.

// interfaceAddress is one address of one of this computer's network
// interfaces, with the flags of its interface. Up means the interface carries
// traffic (see interfaceCarries), not just that it is switched on.
type interfaceAddress struct {
	Addr     netip.Addr
	Up       bool
	Loopback bool
}

// interfaceLister lists every address of this computer's network
// interfaces. The server holds listInterfaceAddresses; tests stub it.
type interfaceLister func() ([]interfaceAddress, error)

// interfaceCarries reports whether an interface with these flags can carry
// traffic: switched on (FlagUp) and with a link (FlagRunning). An unplugged
// Ethernet port keeps FlagUp and its static address but loses FlagRunning, so
// FlagUp alone would call its address held.
func interfaceCarries(f net.Flags) bool {
	return f&net.FlagUp != 0 && f&net.FlagRunning != 0
}

// listInterfaceAddresses reads this computer's interfaces and their
// addresses. An interface whose addresses cannot be read fails the whole
// list: a partial list could call an address this computer holds "moved".
func listInterfaceAddresses() ([]interfaceAddress, error) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil, fmt.Errorf("list network interfaces: %w", err)
	}
	var out []interfaceAddress
	for _, ifc := range ifaces {
		addrs, err := ifc.Addrs()
		if err != nil {
			return nil, fmt.Errorf("addresses of %s: %w", ifc.Name, err)
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			default:
				continue
			}
			addr, ok := netip.AddrFromSlice(ip)
			if !ok {
				continue
			}
			out = append(out, interfaceAddress{
				Addr:     addr,
				Up:       interfaceCarries(ifc.Flags),
				Loopback: ifc.Flags&net.FlagLoopback != 0,
			})
		}
	}
	return out, nil
}

// normaliseAddr is a as the status compares it: an IPv4 address mapped into
// IPv6 read as IPv4, and no zone.
func normaliseAddr(a netip.Addr) netip.Addr {
	return a.Unmap().WithZone("")
}

// addressLists are this computer's addresses, read the two ways the status
// needs them.
type addressLists struct {
	// all is every address on an up interface, loopback and link-local
	// included: what "this computer holds the Public URL's host" is judged
	// against, so a Public URL of http://127.0.0.1:8080 is never "moved",
	// while a down interface's address is not held.
	all []netip.Addr
	// current is the set the banner names and a pass or a confirmation is
	// stored with: up, not loopback, not link-local, IPv4 only (IPv6 only
	// when there is no IPv4), sorted. A rotating IPv6 temporary address or
	// a VPN's IPv6 address therefore never lapses a pass or a confirmation
	// on a computer that has an IPv4 address.
	current []string
}

func readAddressLists(list interfaceLister) (addressLists, error) {
	ifs, err := list()
	if err != nil {
		return addressLists{}, err
	}
	var lists addressLists
	var v4, v6 []string
	for _, ia := range ifs {
		if !ia.Up || !ia.Addr.IsValid() {
			continue
		}
		a := normaliseAddr(ia.Addr)
		lists.all = append(lists.all, a)
		if ia.Loopback || !a.IsGlobalUnicast() {
			continue
		}
		if a.Is4() {
			v4 = append(v4, a.String())
		} else {
			v6 = append(v6, a.String())
		}
	}
	lists.current = v4
	if len(v4) == 0 {
		lists.current = v6
	}
	slices.Sort(lists.current)
	lists.current = slices.Compact(lists.current)
	if lists.current == nil {
		lists.current = []string{}
	}
	return lists, nil
}

// holds reports whether this computer has the address a.
func (l addressLists) holds(a netip.Addr) bool {
	return slices.Contains(l.all, normaliseAddr(a))
}

// publicURLHost reads the host of a Public URL: brackets stripped, the port
// ignored, and for an IP address its zone dropped. ip is valid only when the
// host is an IP address. A blank or unreadable Public URL has no host.
func publicURLHost(publicURL string) (host string, ip netip.Addr) {
	u, err := url.Parse(strings.TrimSpace(publicURL))
	if err != nil || u.Host == "" {
		return "", netip.Addr{}
	}
	h := u.Hostname()
	if a, err := netip.ParseAddr(h); err == nil {
		a = normaliseAddr(a)
		return a.String(), a
	}
	return strings.ToLower(h), netip.Addr{}
}

// addressStatusAnswer is GET /api/tournament/address-status. Its shape is
// frozen in specs/openapi.yaml (AddressStatus); later work only adds to it.
type addressStatusAnswer struct {
	// PublicURL is the tournament's Public URL as saved, "" when blank.
	PublicURL string `json:"publicURL"`
	// Host is the Public URL's host, normalised ("" when blank).
	Host string `json:"host"`
	// HostIsIP reports whether Host is an IP address.
	HostIsIP bool `json:"hostIsIP"`
	// Held reports whether this computer has the Public URL's IP address.
	// Always false for a hostname, which is not judged.
	Held bool `json:"held"`
	// Addresses is this computer's current set (addressLists.current).
	Addresses []string `json:"addresses"`
	// Records are the printouts that carry QR codes (qr-address.json).
	Records []state.PrintRecord `json:"records"`
	// Pass is the last phone test that passed, nil when none.
	Pass *state.AddressPass `json:"pass"`
	// Confirmation is the last "This address is right", nil when none.
	Confirmation *state.AddressConfirmation `json:"confirmation"`
}

// addressStatusStore is what the address status reads and writes.
type addressStatusStore interface {
	LoadTournament() (*state.Tournament, error)
	LoadPrintRecords() []state.PrintRecord
	RecordPrint(r state.PrintRecord) (bool, error)
	ClearPrintRecords(clear []state.PrintRecord) (bool, error)
	LoadAddressCheck() state.AddressCheck
	SaveAddressConfirmation(conf state.AddressConfirmation) (bool, error)
	ClearAddressCheck() error
}

// addressStatus answers and records the address status. One per router.
type addressStatus struct {
	store addressStatusStore
	list  interfaceLister
	hub   Broadcaster
	now   func() time.Time
}

func newAddressStatus(store addressStatusStore, list interfaceLister, hub Broadcaster) *addressStatus {
	return &addressStatus{store: store, list: list, hub: hub, now: time.Now}
}

func (a *addressStatus) broadcastUpdated() {
	if a.hub != nil {
		a.hub.Broadcast(EventAddressStatusUpdated, nil)
	}
}

// publicURL is the tournament's saved Public URL, "" when there is none.
func (a *addressStatus) publicURL() (string, error) {
	t, err := a.store.LoadTournament()
	if err != nil {
		return "", err
	}
	if t == nil {
		return "", nil
	}
	return strings.TrimSpace(t.PublicURL), nil
}

// answer builds the status from the Public URL and the addresses read.
func (a *addressStatus) answer(publicURL string, lists addressLists) addressStatusAnswer {
	host, ip := publicURLHost(publicURL)
	records := a.store.LoadPrintRecords()
	if records == nil {
		records = []state.PrintRecord{}
	}
	check := a.store.LoadAddressCheck()
	return addressStatusAnswer{
		PublicURL:    publicURL,
		Host:         host,
		HostIsIP:     ip.IsValid(),
		Held:         ip.IsValid() && lists.holds(ip),
		Addresses:    lists.current,
		Records:      records,
		Pass:         check.Pass,
		Confirmation: check.Confirmation,
	}
}

// ClearAddressCheck forgets this computer's address checks (the phone-test
// pass and the confirmation): the whole tournament was replaced.
func (a *addressStatus) ClearAddressCheck() error {
	return a.store.ClearAddressCheck()
}

// addressCheckClearer forgets this computer's address checks.
type addressCheckClearer interface {
	ClearAddressCheck() error
}

// clearAddressCheckAfterReplace forgets the phone-test pass and the "This
// address is right" confirmation after the whole tournament was replaced
// (what names the replacement for the log), beside
// clearCourtControlAfterReplace. A failure is logged at WARN and never fails
// the replacement, which already landed: the old pass or confirmation then
// stays until the Public URL or this computer's addresses change.
func clearAddressCheckAfterReplace(checks addressCheckClearer, what string) {
	if checks == nil {
		return
	}
	if err := checks.ClearAddressCheck(); err != nil {
		slog.Warn("mobile-app: the address checks were not cleared after the tournament was replaced", "replacement", what, "err", err)
	}
}
