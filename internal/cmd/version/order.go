package version

import (
	// Renamed because this package's tests declare a variable named regexp.
	goregexp "regexp"
	"strconv"
	"strings"
)

// releaseVersion matches the versions that can be put in order: a release
// tag (v2.4.0), or the git-describe form a build after a release carries
// (v2.4.0-12-gabc1234: 12 commits after v2.4.0). A branch name, a short sha
// or "dev" (get_build_info.sh) does not match, and nor does a -dirty build
// (git describe --dirty: an image built with uncommitted changes), whose code
// no version string describes.
var releaseVersion = goregexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)(?:-(\d+)-g[0-9a-f]+)?$`)

// Order returns v's place in release order: major, minor, patch, then the
// commits since that release (0 for the release itself). ok is false for a
// version with no order. Not semver precedence, which would put
// v2.4.0-12-gabc1234 BEFORE v2.4.0; git-describe means 12 commits after it.
// It is the one rule for which of two versions is later; compare two orders
// with Before.
func Order(v string) (order [4]int, ok bool) {
	m := releaseVersion.FindStringSubmatch(strings.TrimSpace(v))
	if m == nil {
		return [4]int{}, false
	}
	for i, s := range m[1:] {
		if s == "" {
			continue
		}
		n, err := strconv.Atoi(s)
		if err != nil {
			return [4]int{}, false
		}
		order[i] = n
	}
	return order, true
}

// Before reports whether release order a comes before b.
func Before(a, b [4]int) bool {
	for i := range a {
		if a[i] != b[i] {
			return a[i] < b[i]
		}
	}
	return false
}
