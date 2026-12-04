package mobileapp

import (
	"fmt"
	"net"
	"strings"

	"github.com/gin-gonic/gin"
)

// TrustedProxiesEnv names the environment variable that lists the proxies
// (a reverse proxy, a load balancer) allowed to tell the server a request's
// real client address: a comma-separated list of IP addresses and CIDR
// ranges, for example "172.30.0.0/24" or "10.0.0.5,10.0.1.0/24".
//
// Only a request whose direct peer (RemoteAddr) is in that list has its
// X-Forwarded-For / X-Real-IP read by c.ClientIP(), which the per-address
// rate limit keys on. Unset or empty, no peer is trusted and every request's
// client address is its RemoteAddr, so a device cannot slip past the
// per-address limit by claiming a new address in a header.
const TrustedProxiesEnv = "TRUSTED_PROXIES"

// ParseTrustedProxies reads a TRUSTED_PROXIES value: comma-separated IP
// addresses and CIDR ranges, spaces around each ignored, empty entries
// skipped. An entry that is neither an IP address nor a CIDR is an error
// naming that entry, so a typo stops the server rather than leaving the
// proxy untrusted (or the limit open) without a word. Empty input is nil:
// trust no one.
func ParseTrustedProxies(raw string) ([]string, error) {
	var out []string
	for _, entry := range strings.Split(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if strings.Contains(entry, "/") {
			if _, _, err := net.ParseCIDR(entry); err != nil {
				return nil, fmt.Errorf("%s: %q is not an IP address or CIDR range", TrustedProxiesEnv, entry)
			}
		} else if net.ParseIP(entry) == nil {
			return nil, fmt.Errorf("%s: %q is not an IP address or CIDR range", TrustedProxiesEnv, entry)
		}
		out = append(out, entry)
	}
	return out, nil
}

// ApplyTrustedProxies sets r's trusted proxies to an already parsed list (see
// ParseTrustedProxies). The list is validated there, so an error here is a
// fault in gin itself and is returned, never papered over.
func ApplyTrustedProxies(r *gin.Engine, proxies []string) error {
	if err := r.SetTrustedProxies(proxies); err != nil {
		return fmt.Errorf("%s: %w", TrustedProxiesEnv, err)
	}
	return nil
}
