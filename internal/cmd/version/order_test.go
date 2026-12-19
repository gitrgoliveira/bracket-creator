package version

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

// Only a release tag and the git-describe form have a place in release order.
func TestOrder(t *testing.T) {
	cases := []struct {
		name, v string
		want    [4]int
		ok      bool
	}{
		{"release tag", "v2.4.1", [4]int{2, 4, 1, 0}, true},
		{"leading v optional", "2.4.1", [4]int{2, 4, 1, 0}, true},
		{"numbers of several digits", "v12.10.103", [4]int{12, 10, 103, 0}, true},
		{"surrounding space ignored", " v2.4.1\n", [4]int{2, 4, 1, 0}, true},
		{"commits after a release", "v2.4.0-12-gabc1234", [4]int{2, 4, 0, 12}, true},
		{"release tag, dirty", "v2.4.0-dirty", [4]int{}, false},
		{"commits after a release, dirty", "v2.4.0-12-gabc1234-dirty", [4]int{}, false},
		{"prerelease tag", "v2.4.0-rc1", [4]int{}, false},
		{"branch", "main", [4]int{}, false},
		{"branch naming a release", "fix/v2.4.0", [4]int{}, false},
		{"short sha", "abc1234", [4]int{}, false},
		{"dev", "dev", [4]int{}, false},
		{"two numbers only", "v2.4", [4]int{}, false},
		{"a number too large to hold", "v2.99999999999999999999.0", [4]int{}, false},
		{"empty", "", [4]int{}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := Order(tc.v)
			assert.Equal(t, tc.ok, ok, "Order(%q) ok", tc.v)
			assert.Equal(t, tc.want, got, "Order(%q)", tc.v)
		})
	}
}

// Each version comes before every later one in the list, and before none at or
// ahead of its own place.
func TestBefore(t *testing.T) {
	inOrder := []string{
		"v1.9.9",
		"v2.4.0",
		// git-describe is commits AFTER the tag, the reverse of semver precedence.
		"v2.4.0-3-gdef5678",
		"v2.4.0-12-gabc1234",
		"v2.4.1",
		"v2.9.0",
		"v2.10.0", // numbers, not text
		"v3.0.0",
	}
	for i, a := range inOrder {
		for j, b := range inOrder {
			orderA, okA := Order(a)
			orderB, okB := Order(b)
			assert.True(t, okA && okB, "%s and %s must both have an order", a, b)
			assert.Equal(t, i < j, Before(orderA, orderB), "Before(%s, %s)", a, b)
		}
	}
}
