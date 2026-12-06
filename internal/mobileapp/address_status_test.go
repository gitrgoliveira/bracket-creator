package mobileapp

import (
	"errors"
	"net"
	"net/netip"
	"slices"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// stubInterfaces is a stubbed interface list the tests change between
// requests, standing in for this computer moving networks.
type stubInterfaces struct {
	addrs []interfaceAddress
	err   error
}

func (s *stubInterfaces) list() ([]interfaceAddress, error) {
	return slices.Clone(s.addrs), s.err
}

// upAddr is an address on an interface that is up and not loopback.
func upAddr(a string) interfaceAddress {
	return interfaceAddress{Addr: netip.MustParseAddr(a), Up: true}
}

// loopbackAddrs are the loopback interface's two addresses.
func loopbackAddrs() []interfaceAddress {
	return []interfaceAddress{
		{Addr: netip.MustParseAddr("127.0.0.1"), Up: true, Loopback: true},
		{Addr: netip.MustParseAddr("::1"), Up: true, Loopback: true},
	}
}

func TestReadAddressLists_CurrentIsIPv4OnlyAndSorted(t *testing.T) {
	stub := &stubInterfaces{addrs: append(loopbackAddrs(),
		upAddr("192.168.1.20"),
		upAddr("10.0.0.5"),
		upAddr("10.0.0.5"), // listed twice by two interfaces
		upAddr("169.254.10.10"),
		upAddr("fe80::1"),
		upAddr("2001:db8::7"),
		upAddr("::ffff:172.16.0.9"), // an IPv4 address mapped into IPv6
		interfaceAddress{Addr: netip.MustParseAddr("192.168.50.1")}, // a down interface
	)}
	lists, err := readAddressLists(stub.list)
	require.NoError(t, err)
	assert.Equal(t, []string{"10.0.0.5", "172.16.0.9", "192.168.1.20"}, lists.current,
		"up, not loopback, not link-local, IPv4 only while there is one, sorted without repeats")
	for _, a := range []string{"127.0.0.1", "::1", "169.254.10.10", "fe80::1", "2001:db8::7", "172.16.0.9"} {
		assert.True(t, lists.holds(netip.MustParseAddr(a)), "%s is an address this computer has", a)
	}
	assert.False(t, lists.holds(netip.MustParseAddr("192.168.50.1")), "a down interface's address is not held")
	assert.False(t, lists.holds(netip.MustParseAddr("192.168.1.21")))
}

func TestReadAddressLists_DownInterfaceIsNotHeld(t *testing.T) {
	stub := &stubInterfaces{addrs: append(loopbackAddrs(),
		upAddr("192.168.1.20"),
		interfaceAddress{Addr: netip.MustParseAddr("10.0.0.9"), Up: false},
	)}
	lists, err := readAddressLists(stub.list)
	require.NoError(t, err)
	assert.False(t, lists.holds(netip.MustParseAddr("10.0.0.9")))
	assert.True(t, lists.holds(netip.MustParseAddr("192.168.1.20")))
	assert.True(t, lists.holds(netip.MustParseAddr("127.0.0.1")))
}

func TestInterfaceCarries_NeedsTheLinkAsWellAsBeingSwitchedOn(t *testing.T) {
	assert.True(t, interfaceCarries(net.FlagUp|net.FlagRunning))
	assert.True(t, interfaceCarries(net.FlagUp|net.FlagRunning|net.FlagLoopback))
	assert.False(t, interfaceCarries(net.FlagUp), "an unplugged port keeps its address and FlagUp but has no link")
	assert.False(t, interfaceCarries(net.FlagRunning))
	assert.False(t, interfaceCarries(0))
}

func TestReadAddressLists_IPv6OnlyWhenThereIsNoIPv4(t *testing.T) {
	stub := &stubInterfaces{addrs: append(loopbackAddrs(), upAddr("fe80::1"), upAddr("2001:db8::9"), upAddr("2001:db8::7"))}
	lists, err := readAddressLists(stub.list)
	require.NoError(t, err)
	assert.Equal(t, []string{"2001:db8::7", "2001:db8::9"}, lists.current)
}

func TestReadAddressLists_OfflineHasNoCurrentAddress(t *testing.T) {
	lists, err := readAddressLists((&stubInterfaces{addrs: loopbackAddrs()}).list)
	require.NoError(t, err)
	assert.NotNil(t, lists.current, "answered as an empty list, never null")
	assert.Empty(t, lists.current)
}

func TestReadAddressLists_ListerFailure(t *testing.T) {
	_, err := readAddressLists((&stubInterfaces{err: errors.New("no interfaces")}).list)
	require.Error(t, err)
}

func TestListInterfaceAddresses_ReadsThisComputer(t *testing.T) {
	addrs, err := listInterfaceAddresses()
	require.NoError(t, err)
	for _, a := range addrs {
		assert.True(t, a.Addr.IsValid())
	}
}

func TestPublicURLHost(t *testing.T) {
	cases := []struct {
		url, host string
		isIP      bool
	}{
		{"http://192.168.1.20:8080", "192.168.1.20", true},
		{"  http://192.168.1.20/  ", "192.168.1.20", true},
		{"http://[2001:db8::7]:8080", "2001:db8::7", true},
		{"http://[fe80::1%25en0]:8080", "fe80::1", true},
		{"https://Taikai.Example.com", "taikai.example.com", false},
		{"http://localhost:8080", "localhost", false},
		{"", "", false},
		{"not a url", "", false},
	}
	for _, tc := range cases {
		host, ip := publicURLHost(tc.url)
		assert.Equal(t, tc.host, host, tc.url)
		assert.Equal(t, tc.isIP, ip.IsValid(), tc.url)
	}
}

type failingClearer struct{ calls int }

func (f *failingClearer) ClearAddressCheck() error {
	f.calls++
	return errors.New("disk full")
}

func TestClearAddressCheckAfterReplace_NeverFails(t *testing.T) {
	clearAddressCheckAfterReplace(nil, "restore") // no clearer: nothing to do
	f := &failingClearer{}
	clearAddressCheckAfterReplace(f, "restore") // logged, never a panic or an error
	assert.Equal(t, 1, f.calls)
}
