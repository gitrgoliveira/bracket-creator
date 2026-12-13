package pdf

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
)

// SourceWorkbook is one input XLSX with the metadata the pipeline needs.
type SourceWorkbook struct {
	// Path is the absolute path to the .xlsx file.
	Path string
	// Title is the human-readable tournament name used on title pages. When
	// empty, the filename stem is used.
	Title string
	// IsTeam marks a team-registration workbook; excluded from the Tags group.
	IsTeam bool
	// CompetitionID is the tournament-app competition the workbook was
	// exported from, empty for a CLI workbook read from a file. The pipeline
	// does not read it; a caller names the competition when it records the
	// printout (TagCodesPrinted).
	CompetitionID string
	// TagCodes is how many competitors' tags on the workbook's Tags sheet
	// carry a QR code (helper.CreateTagsSheetWithReveal's count), 0 when the
	// tags were printed without codes or the workbook has no Tags sheet.
	TagCodes int
	// TagAddress is the Public URL those QR codes point at, empty when
	// TagCodes is 0.
	TagAddress string
}

func (s SourceWorkbook) titleOrStem() string {
	if s.Title != "" {
		return s.Title
	}
	return stemWithoutExt(filepath.Base(s.Path))
}

// Generator drives the XLSX→PDF pipeline. Construct with NewGenerator.
type Generator struct {
	conv *Converter
}

// NewGenerator locates LibreOffice and returns a Generator, or
// ErrSofficeNotFound (wrapped) when soffice is unavailable.
func NewGenerator() (*Generator, error) {
	conv, err := NewConverter()
	if err != nil {
		return nil, err
	}
	return &Generator{conv: conv}, nil
}

// converted holds a workbook's full PDF and its sheet→page ranges, computed
// once and reused across every group.
type converted struct {
	src    SourceWorkbook
	pdf    string
	ranges []SheetRange
}

// sheetNamesPresent returns the sheet names in document order.
func (c converted) sheetNamesPresent() []string {
	out := make([]string, len(c.ranges))
	for i, r := range c.ranges {
		out[i] = r.Sheet
	}
	return out
}

// rangeFor returns the page range for a named sheet.
func (c converted) rangeFor(sheet string) (SheetRange, bool) {
	for _, r := range c.ranges {
		if r.Sheet == sheet {
			return r, true
		}
	}
	return SheetRange{}, false
}

// GenerateAll produces every group's PDF from the given workbooks into outDir,
// returning a map of group type → output path. Each workbook is converted to a
// full PDF exactly once and reused across groups. A group that yields no pages
// (e.g. tags when only team workbooks are present) is skipped and omitted from
// the result map. Output files are written atomically (temp file → rename).
func (g *Generator) GenerateAll(ctx context.Context, sources []SourceWorkbook, outDir string) (map[string]string, error) {
	return g.generate(ctx, Groups, sources, outDir)
}

// GenerateGroups produces only the named group types. Unknown types error.
func (g *Generator) GenerateGroups(ctx context.Context, types []string, sources []SourceWorkbook, outDir string) (map[string]string, error) {
	groups := make([]Group, 0, len(types))
	for _, t := range types {
		grp, ok := GroupByType(t)
		if !ok {
			return nil, fmt.Errorf("unknown PDF type %q", t)
		}
		groups = append(groups, grp)
	}
	return g.generate(ctx, groups, sources, outDir)
}

func (g *Generator) generate(ctx context.Context, groups []Group, sources []SourceWorkbook, outDir string) (map[string]string, error) {
	if len(sources) == 0 {
		return nil, fmt.Errorf("no source workbooks provided")
	}
	if err := os.MkdirAll(outDir, 0o750); err != nil {
		return nil, fmt.Errorf("create output dir: %w", err)
	}

	// Scratch space for full PDFs, title pages, and per-file extracts.
	work, err := os.MkdirTemp("", "bracket-pdf-*")
	if err != nil {
		return nil, fmt.Errorf("create work dir: %w", err)
	}
	defer func() {
		if err := os.RemoveAll(work); err != nil {
			log.Printf("pdf: could not remove work dir %s: %v", work, err)
		}
	}()

	// Convert each workbook once.
	conv := make([]converted, 0, len(sources))
	for _, src := range sources {
		full, err := g.conv.ConvertToPDF(ctx, src.Path, work)
		if err != nil {
			return nil, err
		}
		ranges, err := SheetRanges(ctx, full)
		if err != nil {
			return nil, err
		}
		conv = append(conv, converted{src: src, pdf: full, ranges: ranges})
	}

	out := make(map[string]string)
	for _, grp := range groups {
		path, ok, err := g.buildGroup(ctx, grp, conv, work, outDir)
		if err != nil {
			return nil, fmt.Errorf("group %q: %w", grp.Type, err)
		}
		if ok {
			out[grp.Type] = path
		}
	}
	return out, nil
}

// buildGroup assembles one group's PDF. The bool is false when the group
// produced no pages (and no file was written).
func (g *Generator) buildGroup(ctx context.Context, grp Group, conv []converted, work, outDir string) (string, bool, error) {
	var parts []string // per-file PDFs (title pages + extracts), in order
	extractSeq := 0

	for _, c := range conv {
		if !grp.takes(c.src) {
			continue
		}
		wanted := grp.resolveSheets(c.sheetNamesPresent())
		if len(wanted) == 0 {
			continue
		}

		var picks []SheetRange
		for _, sheet := range wanted {
			if r, ok := c.rangeFor(sheet); ok {
				picks = append(picks, r)
			}
		}
		if len(picks) == 0 {
			continue
		}

		extractSeq++

		if grp.InsertTitle {
			uid := fmt.Sprintf("%s_%d", grp.Type, extractSeq)
			titlePDF, err := g.conv.makeTitlePage(ctx, c.src.titleOrStem(), grp.A3Landscape, work, uid)
			if err != nil {
				return "", false, err
			}
			parts = append(parts, titlePDF)
		}

		extract := filepath.Join(work, fmt.Sprintf("%s_%d_extract.pdf", grp.Type, extractSeq))
		if err := ExtractPages(ctx, c.pdf, picks, extract); err != nil {
			return "", false, err
		}
		parts = append(parts, extract)
	}

	if len(parts) == 0 {
		return "", false, nil
	}

	merged := filepath.Join(work, grp.Type+"_merged.pdf")
	if err := MergePDFs(ctx, parts, merged); err != nil {
		return "", false, err
	}

	final := merged
	if grp.PageNumbers {
		stamped := filepath.Join(work, grp.Type+"_stamped.pdf")
		if err := StampPageNumbers(ctx, merged, stamped); err != nil {
			return "", false, err
		}
		final = stamped
	}

	// Atomic publish: write into outDir via a temp file then rename, so a
	// partially-written PDF is never observed at the destination path.
	outPath := filepath.Join(outDir, grp.Output)
	if err := publishAtomic(final, outPath); err != nil {
		return "", false, err
	}
	return outPath, true, nil
}

// publishAtomic copies src into dst's directory under a unique temp file and
// renames it onto dst. src and dst may be on different filesystems (the work
// dir is in the OS temp area), so we stream-copy rather than rename across the
// boundary; the final rename within dst's directory is atomic. The copy is
// streamed (io.Copy) to avoid buffering whole PDFs in memory, and the temp file
// is created with os.CreateTemp so concurrent publishes can't collide.
func publishAtomic(src, dst string) error {
	in, err := OpenInFolder(filepath.Dir(src), filepath.Base(src), os.O_RDONLY, 0)
	if err != nil {
		return fmt.Errorf("open generated pdf: %w", err)
	}
	defer func() {
		// Read-only: a close failure loses nothing, so it is logged.
		if err := in.Close(); err != nil {
			log.Printf("pdf: closing %s failed: %v", src, err)
		}
	}()

	dir, base := filepath.Dir(dst), filepath.Base(dst)
	tmp, err := os.CreateTemp(dir, base+".*.tmp")
	if err != nil {
		return fmt.Errorf("create temp output: %w", err)
	}
	tmpName := tmp.Name()
	// removeTmp takes the temp file away on a failure, joining a removal
	// failure (an orphan left in the output directory) to the cause.
	removeTmp := func(cause error) error {
		if err := os.Remove(tmpName); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return errors.Join(cause, fmt.Errorf("remove temp output: %w", err))
		}
		return cause
	}
	if _, err := io.Copy(tmp, in); err != nil {
		return removeTmp(errors.Join(fmt.Errorf("copy generated pdf: %w", err), tmp.Close()))
	}
	if err := tmp.Close(); err != nil {
		return removeTmp(fmt.Errorf("close temp output: %w", err))
	}
	if err := os.Chmod(tmpName, 0o600); err != nil {
		return removeTmp(fmt.Errorf("chmod temp output: %w", err))
	}
	// os.Rename is atomic on POSIX but fails on Windows when dst already
	// exists (e.g. re-running print into an existing output directory).
	// Mirror the remove-dst-then-retry pattern from handlers_branding.go.
	if err := os.Rename(tmpName, dst); err != nil {
		if removeErr := os.Remove(dst); removeErr == nil {
			err = os.Rename(tmpName, dst)
		}
		if err != nil {
			return removeTmp(fmt.Errorf("publish output: %w", err))
		}
	}
	return nil
}
