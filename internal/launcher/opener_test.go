package launcher

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type startCall struct {
	name string
	args []string
}

type fakeStarter struct {
	calls []startCall
	err   error
}

func (f *fakeStarter) Start(name string, args ...string) error {
	f.calls = append(f.calls, startCall{name: name, args: args})
	return f.err
}

func TestOpener_OpenURLPerSystem(t *testing.T) {
	const page = "http://localhost:8080/admin?show=court-address&x=1"
	cases := []struct {
		goos string
		want startCall
	}{
		{"windows", startCall{"rundll32", []string{"url.dll,FileProtocolHandler", page}}},
		{"darwin", startCall{"open", []string{page}}},
		{"linux", startCall{"xdg-open", []string{page}}},
		{"freebsd", startCall{"xdg-open", []string{page}}},
	}
	for _, c := range cases {
		t.Run(c.goos, func(t *testing.T) {
			s := &fakeStarter{}
			require.NoError(t, NewOpener(c.goos, s).OpenURL(page))
			assert.Equal(t, []startCall{c.want}, s.calls)
		})
	}
}

func TestOpener_OpenURLOnlyWebPages(t *testing.T) {
	for _, bad := range []string{
		"file:///etc/passwd",
		"javascript:alert(1)",
		"/admin",
		"http://",
		"calc.exe",
		"-n",
		"http://[::1",
	} {
		t.Run(bad, func(t *testing.T) {
			s := &fakeStarter{}
			require.Error(t, NewOpener("linux", s).OpenURL(bad))
			assert.Empty(t, s.calls, "nothing is handed to the system")
		})
	}
	s := &fakeStarter{}
	require.NoError(t, NewOpener("linux", s).OpenURL("https://example.org/"))
}

func TestOpener_OpenURLStartFailure(t *testing.T) {
	s := &fakeStarter{err: errors.New("no xdg-open")}
	err := NewOpener("linux", s).OpenURL("http://localhost:8080/")
	require.Error(t, err)
	assert.ErrorIs(t, err, s.err)
}

func TestOpener_OpenFolderPerSystem(t *testing.T) {
	dir := t.TempDir()
	cases := []struct {
		goos string
		want startCall
	}{
		{"windows", startCall{"explorer", []string{dir}}},
		{"darwin", startCall{"open", []string{dir}}},
		{"linux", startCall{"xdg-open", []string{dir}}},
	}
	for _, c := range cases {
		t.Run(c.goos, func(t *testing.T) {
			s := &fakeStarter{}
			require.NoError(t, NewOpener(c.goos, s).OpenFolder(dir+string(filepath.Separator)))
			assert.Equal(t, []startCall{c.want}, s.calls)
		})
	}
}

func TestOpener_OpenFolderRefusals(t *testing.T) {
	file := filepath.Join(t.TempDir(), "file")
	require.NoError(t, os.WriteFile(file, []byte("x"), 0o600))
	for name, folder := range map[string]string{
		"relative": "some/folder",
		"missing":  filepath.Join(t.TempDir(), "gone"),
		"file":     file,
	} {
		t.Run(name, func(t *testing.T) {
			s := &fakeStarter{}
			require.Error(t, NewOpener("linux", s).OpenFolder(folder))
			assert.Empty(t, s.calls)
		})
	}
	s := &fakeStarter{}
	assert.ErrorIs(t, NewOpener("linux", s).OpenFolder(file), errNotAFolder)
}

func TestOpener_OpenFolderStartFailure(t *testing.T) {
	s := &fakeStarter{err: errors.New("no file manager")}
	err := NewOpener("linux", s).OpenFolder(t.TempDir())
	assert.ErrorIs(t, err, s.err)
}
