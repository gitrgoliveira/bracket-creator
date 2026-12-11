// Package main, glossarygen emits web-mobile/js/glossary_data.js
// from internal/domain/glossary.go (the Go-side dictionary). Invoked
// via `go generate ./internal/domain/...` (the //go:generate directive
// in glossary.go) and from `make go/build` so the JS bundle always
// reflects the latest Go source. The emitted file is checked into
// source control (so JS-only developers don't need a Go toolchain to
// run vitest); CI verifies the working tree stays clean after
// regeneration.
//
// One target: glossary.jsx imports it as `./glossary_data.js`, and the
// front-end build (`make frontend/build`) runs `go generate` before it
// bundles, so the bundles carry the regenerated dictionary. Nothing is
// written under web-mobile/dist: the browser loads bundles, never this
// module on its own.
//
// Output shape (web-mobile/js/glossary_data.js):
//
//	// AUTO-GENERATED, do not edit by hand.
//	// Source: internal/domain/glossary.go. Regenerate via:
//	//   go generate ./internal/domain/...
//	// or `make go/build`.
//	export const GLOSSARY = { kiken: {...}, ... };
//
// The exported map mirrors domain.Glossary one-to-one. Property names
// match the Go JSON tags (id, kanji, short, tooltip, seeAlso) so the
// Preact <Term> component can consume both shapes interchangeably.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sort"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
)

func main() {
	out, err := generate()
	if err != nil {
		log.Fatalf("glossarygen: %v", err)
	}
	dest := destPath()
	if err := os.MkdirAll(filepath.Dir(dest), 0o750); err != nil {
		log.Fatalf("glossarygen: mkdir %s: %v", dest, err)
	}
	if err := os.WriteFile(dest, out, 0o600); err != nil {
		log.Fatalf("glossarygen: write %s: %v", dest, err)
	}
	fmt.Printf("glossarygen: wrote %d entries → %s\n", len(domain.Glossary), dest)
}

// generate is the pure function under test (or under reuse if/when we
// ever want a different output target). Returns the file bytes.
func generate() ([]byte, error) {
	// Sort keys for deterministic output, without this, map-range
	// iteration order would change the file on every regenerate and
	// CI would chase a phantom diff.
	keys := make([]string, 0, len(domain.Glossary))
	for k := range domain.Glossary {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	var buf bytes.Buffer
	buf.WriteString("// AUTO-GENERATED, do not edit by hand.\n")
	buf.WriteString("// Source: internal/domain/glossary.go.\n")
	buf.WriteString("// Regenerate via `go generate ./internal/domain/...` or `make go/build`.\n")
	buf.WriteString("//\n")
	buf.WriteString("// The exported GLOSSARY map is consumed by web-mobile/js/glossary.jsx\n")
	buf.WriteString("// (the <Term> tooltip component and /glossary page).\n")
	buf.WriteString("\n")
	buf.WriteString("export const GLOSSARY = ")

	// Emit ordered entries by writing the JSON manually rather than
	// relying on encoding/json's alphabetical key ordering, the
	// latter would still sort keys but we want a comment-rich, diff-
	// stable layout (one entry per line, lower-cased keys preserved).
	buf.WriteString("{\n")
	for i, k := range keys {
		entry := domain.Glossary[k]
		marshalled, err := json.Marshal(entry)
		if err != nil {
			return nil, fmt.Errorf("marshal %q: %w", k, err)
		}
		// JSON-encode the key too so any future keys with non-ident chars
		// (none today, but cheap to future-proof) stay valid JS.
		keyJSON, err := json.Marshal(k)
		if err != nil {
			return nil, fmt.Errorf("marshal key %q: %w", k, err)
		}
		buf.WriteString("  ")
		buf.Write(keyJSON)
		buf.WriteString(": ")
		buf.Write(marshalled)
		if i < len(keys)-1 {
			buf.WriteString(",")
		}
		buf.WriteString("\n")
	}
	buf.WriteString("};\n")
	buf.WriteString("\n")
	buf.WriteString("// Convenience lookup so callers can normalise case at the call site\n")
	buf.WriteString("// without re-implementing the lowercase convention everywhere.\n")
	buf.WriteString("export function lookupTerm(id) {\n")
	buf.WriteString("  if (typeof id !== 'string') return null;\n")
	buf.WriteString("  return GLOSSARY[id.trim().toLowerCase()] || null;\n")
	buf.WriteString("}\n")
	buf.WriteString("\n")
	buf.WriteString("if (typeof window !== 'undefined') {\n")
	buf.WriteString("  window.GLOSSARY = GLOSSARY;\n")
	buf.WriteString("  window.lookupTerm = lookupTerm;\n")
	buf.WriteString("}\n")

	return buf.Bytes(), nil
}

// destPath resolves to the write target,
// <repo>/web-mobile/js/glossary_data.js, beside glossary.jsx, which imports it.
//
// Computed off the caller's file location so the generator runs
// correctly from `go generate` regardless of the working directory.
func destPath() string {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		log.Fatal("glossarygen: runtime.Caller failed")
	}
	// file = .../internal/domain/internal/glossarygen/main.go
	// repo = .../
	repo := filepath.Join(filepath.Dir(file), "..", "..", "..", "..")
	return filepath.Join(repo, "web-mobile", "js", "glossary_data.js")
}
