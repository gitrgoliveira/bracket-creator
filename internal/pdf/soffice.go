// Package pdf converts bracket XLSX workbooks into grouped, print-ready PDFs.
//
// The pipeline mirrors square_prep/lc2026/xlsx_to_pdf.py: each XLSX is rendered
// to a full PDF by LibreOffice (soffice) headless, the per-sheet bookmarks
// LibreOffice emits are read to map sheet names to page ranges, and the wanted
// sheets are extracted and merged into grouped output PDFs.
//
// LibreOffice (soffice) is a runtime dependency. It is NOT bundled. Callers
// detect availability with LocateSoffice and surface an actionable error when
// it is absent rather than failing deep in the pipeline.
package pdf

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// ErrSofficeNotFound is returned when no LibreOffice binary can be located.
// Callers map this to an actionable user-facing message (HTTP 503 in the web
// app) telling the operator to install LibreOffice or pull the -pdf image.
var ErrSofficeNotFound = errors.New("LibreOffice (soffice) not found")

// convertTimeout bounds a single soffice invocation. The Python reference uses
// 120s for XLSX conversion; we apply the same ceiling to every soffice call.
const convertTimeout = 120 * time.Second

// sofficeMu serializes all soffice invocations process-wide. LibreOffice
// headless shares a single user profile directory and is not safe to run
// concurrently; serializing also bounds the CPU/memory cost of conversion,
// which is the documented intent (admin-only, queued exports).
var sofficeMu sync.Mutex

// Converter runs soffice headless conversions. The zero value is not usable;
// construct with NewConverter.
type Converter struct {
	// sofficePath is the resolved absolute path to the soffice binary.
	sofficePath string
}

// NewConverter locates LibreOffice and returns a Converter. It returns
// ErrSofficeNotFound (wrapped) when no binary is available, so callers can
// branch on errors.Is(err, ErrSofficeNotFound).
func NewConverter() (*Converter, error) {
	path, err := LocateSoffice()
	if err != nil {
		return nil, err
	}
	return &Converter{sofficePath: path}, nil
}

// SofficePath returns the resolved soffice binary path.
func (c *Converter) SofficePath() string { return c.sofficePath }

// windowsSofficeTail is where LibreOffice's Windows installer puts soffice.exe
// below a Program Files folder.
const windowsSofficeTail = `\LibreOffice\program\soffice.exe`

// sofficeCandidates returns the ordered list of locations to probe for the
// soffice binary, after $LIBREOFFICE_PATH and a plain $PATH lookup. It takes
// the OS and the environment as inputs so every platform's list can be tested
// on any machine; LocateSoffice passes runtime.GOOS and os.Getenv.
//
// The Windows installer does not put soffice on PATH, so its standard install
// folders are probed: %ProgramFiles% first (it names the right drive when
// Windows is not on C:), then the fixed 64-bit and 32-bit folders. Those paths
// are joined with backslashes by hand, not filepath.Join, so the list is the
// same whichever OS computes it.
func sofficeCandidates(goos string, getenv func(string) string) []string {
	switch goos {
	case "windows":
		var out []string
		seen := make(map[string]bool)
		for _, dir := range []string{getenv("ProgramFiles"), `C:\Program Files`, `C:\Program Files (x86)`} {
			dir = strings.TrimRight(dir, `\/`)
			if dir == "" {
				continue
			}
			cand := dir + windowsSofficeTail
			// Windows paths are case-insensitive, and %ProgramFiles% is usually
			// C:\Program Files itself: each folder is probed once.
			if key := strings.ToLower(cand); !seen[key] {
				seen[key] = true
				out = append(out, cand)
			}
		}
		return out
	case "darwin":
		return []string{
			"/Applications/LibreOffice.app/Contents/MacOS/soffice",
			"/opt/homebrew/bin/soffice",
			"/usr/local/bin/soffice",
			"/usr/bin/soffice",
		}
	default:
		return []string{
			"/usr/bin/soffice",
			"/usr/local/bin/soffice",
			"/opt/libreoffice/program/soffice",
		}
	}
}

// LocateSoffice resolves the LibreOffice binary using, in order:
//  1. $LIBREOFFICE_PATH (if set and executable)
//  2. "soffice" on $PATH
//  3. a platform-specific list of well-known install locations, which on
//     Windows are the installer's standard Program Files folders
//
// It returns ErrSofficeNotFound (wrapped) when none resolve.
func LocateSoffice() (string, error) {
	if p := os.Getenv("LIBREOFFICE_PATH"); p != "" {
		// exec.LookPath takes a path with a separator as it is (a regular
		// file the OS can execute) and searches $PATH for a bare name.
		if found, err := exec.LookPath(p); err == nil {
			return found, nil
		}
	}
	if p, err := exec.LookPath("soffice"); err == nil {
		return p, nil
	}
	for _, cand := range sofficeCandidates(runtime.GOOS, os.Getenv) {
		if isExecutableFile(cand) {
			return cand, nil
		}
	}
	return "", fmt.Errorf("%w: install LibreOffice in its standard place, or set $LIBREOFFICE_PATH, or put 'soffice' on PATH", ErrSofficeNotFound)
}

// isExecutableFile reports whether path is an existing regular file that can
// be executed. On POSIX systems the check uses executable permission bits. On
// Windows, os.Stat does not set +x, so any regular file is considered
// executable, the OS itself decides based on the .exe/.bat extension and ACLs.
func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	if runtime.GOOS == "windows" {
		return true // Windows: any regular file is potentially executable; defer to the OS.
	}
	return info.Mode().Perm()&0o111 != 0
}

// ConvertToPDF renders srcPath (an XLSX or HTML file) to a PDF in outDir using
// soffice headless, and returns the resulting PDF path. Calls are serialized
// process-wide and bounded by convertTimeout. A dedicated, isolated user
// profile is passed via -env:UserInstallation so a concurrent desktop
// LibreOffice (or another server) does not collide on the shared profile.
func (c *Converter) ConvertToPDF(ctx context.Context, srcPath, outDir string) (string, error) {
	sofficeMu.Lock()
	defer sofficeMu.Unlock()

	ctx, cancel := context.WithTimeout(ctx, convertTimeout)
	defer cancel()

	// Isolated, ephemeral profile so concurrent/host LibreOffice instances
	// don't fight over ~/.config/libreoffice.
	profileDir, err := os.MkdirTemp("", "lo-profile-*")
	if err != nil {
		return "", fmt.Errorf("create soffice profile dir: %w", err)
	}
	defer func() {
		if err := os.RemoveAll(profileDir); err != nil {
			log.Printf("pdf: could not remove soffice profile dir %s: %v", profileDir, err)
		}
	}()

	cmd := exec.CommandContext(ctx, c.sofficePath,
		"--headless",
		"--nologo",
		"--nofirststartwizard",
		fmt.Sprintf("-env:UserInstallation=%s", profileInstallURI(profileDir)),
		"--convert-to", "pdf",
		srcPath,
		"--outdir", outDir,
	)

	out, err := cmd.CombinedOutput()
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return "", fmt.Errorf("soffice timed out after %s converting %s", convertTimeout, filepath.Base(srcPath))
		}
		return "", fmt.Errorf("soffice convert %s: %w (output: %s)", filepath.Base(srcPath), err, string(out))
	}

	// LibreOffice names the output <stem>.pdf in outDir.
	stem := stemWithoutExt(filepath.Base(srcPath))
	pdfPath := filepath.Join(outDir, stem+".pdf")
	if _, err := os.Stat(pdfPath); err != nil {
		return "", fmt.Errorf("soffice produced no PDF for %s (expected %s; output: %s)", filepath.Base(srcPath), pdfPath, string(out))
	}
	return pdfPath, nil
}

// stemWithoutExt returns the filename with its final extension removed.
func stemWithoutExt(name string) string {
	ext := filepath.Ext(name)
	return name[:len(name)-len(ext)]
}

// profileInstallURI converts an absolute filesystem path (from os.MkdirTemp)
// to a file:// URI suitable for soffice's -env:UserInstallation flag.
//
// filepath.ToSlash normalises Windows backslashes to forward slashes. A POSIX
// absolute path already starts with '/', so "file://" + "/tmp/..." →
// "file:///tmp/..." (correct three-slash form). A Windows absolute path starts
// with a drive letter, so an extra slash is prepended: "C:/..." →
// "file:///C:/..." (RFC 8089 §2).
func profileInstallURI(path string) string {
	s := filepath.ToSlash(path)
	if len(s) > 0 && s[0] != '/' {
		// Windows: C:/Users/TEMP/lo-profile-xyz → file:///C:/Users/TEMP/lo-profile-xyz
		return "file:///" + s
	}
	// POSIX: /tmp/lo-profile-xyz → file:///tmp/lo-profile-xyz
	return "file://" + s
}
