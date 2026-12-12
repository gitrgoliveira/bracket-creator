package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/backup"
)

// QRAddressFilename is the file at the data folder's root that records each
// printout carrying QR codes and the address its codes point at, so the
// organiser can be told which printouts to make again when the address
// changes. Every whole-tournament backup carries it; a whole-tournament
// restore merges the live records of competitions kept in place with the
// archive's posters records and the archive's tags records for competitions
// created or replaced under their own id (removing the file when the merged
// list is empty). A competition restore keeps the records of the competitions it
// leaves or replaces and drops those of any it removes. A competition's tags
// records go with it when it is deleted.
const QRAddressFilename = backup.QRAddressFilename

// The kinds of printout that carry QR codes.
const (
	// PrintKindTagsWorkbook is a competition's workbook export with a Tags sheet.
	PrintKindTagsWorkbook = "tags-workbook"
	// PrintKindTagsPDF is a competition's tags in the Export PDFs print.
	PrintKindTagsPDF = "tags-pdf"
	// PrintKindTagsCLI is a competition's tags printed by the CLI.
	PrintKindTagsCLI = "tags-cli"
	// PrintKindPosters is the posters page's print; it names no competition.
	PrintKindPosters = "posters"
)

var printKinds = []string{PrintKindTagsWorkbook, PrintKindTagsPDF, PrintKindTagsCLI, PrintKindPosters}

// ErrInvalidPrintRecord is a print record the file cannot hold: an unknown
// kind, no address, a time before 1970, or a competition id on a posters
// record (or none, or a malformed one, on a tags record).
var ErrInvalidPrintRecord = errors.New("invalid print record")

// PrintRecord is one printout that carries QR codes: what was printed, the
// address its codes point at, and when (unix milliseconds, the server's
// clock). Records are keyed on (Kind, CompetitionID, Address).
type PrintRecord struct {
	Kind          string `json:"kind"`
	Address       string `json:"address"`
	At            int64  `json:"at"`
	CompetitionID string `json:"competitionId,omitempty"`
}

// Validate reports whether the file can hold r.
func (r PrintRecord) Validate() error {
	switch {
	case !slices.Contains(printKinds, r.Kind):
		return fmt.Errorf("%w: unknown kind %q", ErrInvalidPrintRecord, r.Kind)
	case strings.TrimSpace(r.Address) == "":
		return fmt.Errorf("%w: no address", ErrInvalidPrintRecord)
	case r.At < 0:
		return fmt.Errorf("%w: negative time", ErrInvalidPrintRecord)
	case r.Kind == PrintKindPosters && r.CompetitionID != "":
		return fmt.Errorf("%w: a posters record names no competition", ErrInvalidPrintRecord)
	case r.Kind != PrintKindPosters && ValidateCompetitionID(r.CompetitionID) != nil:
		return fmt.Errorf("%w: a tags record names its competition", ErrInvalidPrintRecord)
	}
	return nil
}

// sameKey reports whether r and o are the same printout (kind, competition
// and address), whatever their times.
func (r PrintRecord) sameKey(o PrintRecord) bool {
	return r.Kind == o.Kind && r.CompetitionID == o.CompetitionID && r.Address == o.Address
}

// qrAddressFile is the file's shape.
type qrAddressFile struct {
	Records []PrintRecord `json:"records"`
}

func (s *Store) qrAddressPath() string {
	return filepath.Clean(filepath.Join(s.folder, QRAddressFilename))
}

// LoadPrintRecords reads qr-address.json, sorted by kind, competition and
// address. A missing file holds no records. A file that cannot be read or
// parsed is logged at WARN and read as holding none, so it never blocks a
// print, an export or a backup; before a write replaces a file that does not
// parse, the write moves it aside as qr-address.json.corrupt-<UTC timestamp>
// so earlier records are never lost silently, and a file that cannot be read
// refuses the write. A record the file cannot hold is left out of what is
// read; a problem with the file is logged once for each state it is in.
// Every read goes to the disk: the CLI's print may write the file from
// another process.
func (s *Store) LoadPrintRecords() []PrintRecord {
	s.mu.RLock()
	defer s.mu.RUnlock()
	s.tournamentMu.RLock()
	defer s.tournamentMu.RUnlock()
	return s.loadPrintRecordsLocked()
}

// loadPrintRecordsLocked is LoadPrintRecords under the locks the caller holds
// (s.mu and s.tournamentMu, at least for reading). A problem with the file
// is logged once for each state the file is in, not on every read.
func (s *Store) loadPrintRecordsLocked() []PrintRecord {
	path := s.qrAddressPath()
	raw, err := s.root.readFile(path)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("state: qr-address.json cannot be read; no printout is listed as carrying an address", "path", path, "error", err)
		}
		return nil
	}
	out, dropped, err := parsePrintRecordsBytes(raw)
	switch {
	case err == nil && len(dropped) == 0:
		s.qrProblemLogged.Store(nil)
	case s.firstLogOfQRProblem(raw):
		logPrintRecordsProblem(path, err, dropped)
	}
	return out
}

// firstLogOfQRProblem reports whether raw is not the file whose problem the
// read path logged last, and remembers it as that file.
func (s *Store) firstLogOfQRProblem(raw []byte) bool {
	cur := string(raw)
	prev := s.qrProblemLogged.Swap(&cur)
	return prev == nil || *prev != cur
}

// parsePrintRecordsBytes decodes raw qr-address.json bytes, deduplicating by
// key (keeping the later time) and sorting. A record the file cannot hold is
// left out and its refusal listed in dropped, for the caller to log.
func parsePrintRecordsBytes(raw []byte) (out []PrintRecord, dropped []error, err error) {
	var stored qrAddressFile
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil, nil, err
	}
	for _, r := range stored.Records {
		if verr := r.Validate(); verr != nil {
			dropped = append(dropped, verr)
			continue
		}
		out = upsertPrintRecord(out, r)
	}
	sortPrintRecords(out)
	return out, dropped, nil
}

// logPrintRecordsProblem logs at WARN what is wrong with qr-address.json: that
// it does not parse, or that it holds records this version cannot keep (a
// kind from a newer build, say), which every write then leaves out.
func logPrintRecordsProblem(path string, parseErr error, dropped []error) {
	if parseErr != nil {
		slog.Warn("state: qr-address.json cannot be parsed; no printout is listed as carrying an address", "path", path, "error", parseErr)
		return
	}
	if len(dropped) > 0 {
		slog.Warn("state: qr-address.json holds records this version cannot keep; they are left out, and the next write saves the file without them",
			"path", path, "dropped", len(dropped), "first", dropped[0])
	}
}

// parsePrintRecordsTolerant parses raw qr-address.json bytes, logging at WARN
// what is wrong with them and returning nil when they do not parse.
func parsePrintRecordsTolerant(raw []byte, path string) []PrintRecord {
	out, dropped, err := parsePrintRecordsBytes(raw)
	logPrintRecordsProblem(path, err, dropped)
	return out
}

// quarantineQRAddressLocked moves an unparseable qr-address.json aside so a
// write never overwrites the only remaining record silently.
// Caller holds s.mu and s.tournamentMu for writing.
func (s *Store) quarantineQRAddressLocked(cause error) error {
	path := s.qrAddressPath()
	stamp := time.Now().UTC().Format("20060102-150405")
	name := QRAddressFilename + ".corrupt-" + stamp
	dst := filepath.Clean(filepath.Join(s.folder, name))
	for i := 2; ; i++ {
		_, err := s.root.stat(dst)
		if errors.Is(err, fs.ErrNotExist) {
			break
		}
		if err != nil {
			return fmt.Errorf("quarantine %s: %w", QRAddressFilename, err)
		}
		name = fmt.Sprintf("%s.corrupt-%s-%d", QRAddressFilename, stamp, i)
		dst = filepath.Clean(filepath.Join(s.folder, name))
	}
	if err := s.root.rename(path, dst); err != nil {
		return fmt.Errorf("quarantine %s: %w", QRAddressFilename, err)
	}
	slog.Warn("state: qr-address.json could not be read or parsed and was moved aside",
		"path", path, "quarantined", dst, "error", cause)
	return nil
}

// loadPrintRecordsForWriteLocked reads qr-address.json for a write path. A file
// that does not parse is moved aside before the caller replaces or removes it;
// one that cannot be read refuses the write. Caller holds s.mu and
// s.tournamentMu for writing.
func (s *Store) loadPrintRecordsForWriteLocked() ([]PrintRecord, error) {
	path := s.qrAddressPath()
	raw, err := s.root.readFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		// A file that cannot be read is never replaced: its content is unknown.
		return nil, fmt.Errorf("read %s: %w", QRAddressFilename, err)
	}
	list, dropped, err := parsePrintRecordsBytes(raw)
	if err != nil {
		if qerr := s.quarantineQRAddressLocked(err); qerr != nil {
			return nil, qerr
		}
		return nil, nil
	}
	logPrintRecordsProblem(path, nil, dropped)
	return list, nil
}

// upsertPrintRecord puts r into list: a record with r's key keeps the later
// of the two times; otherwise r is added.
func upsertPrintRecord(list []PrintRecord, r PrintRecord) []PrintRecord {
	for i := range list {
		if list[i].sameKey(r) {
			list[i].At = max(list[i].At, r.At)
			return list
		}
	}
	return append(list, r)
}

func sortPrintRecords(list []PrintRecord) {
	slices.SortFunc(list, func(a, b PrintRecord) int {
		if c := strings.Compare(a.Kind, b.Kind); c != 0 {
			return c
		}
		if c := strings.Compare(a.CompetitionID, b.CompetitionID); c != 0 {
			return c
		}
		return strings.Compare(a.Address, b.Address)
	})
}

func encodePrintRecords(list []PrintRecord) ([]byte, error) {
	sorted := slices.Clone(list)
	sortPrintRecords(sorted)
	data, err := json.MarshalIndent(qrAddressFile{Records: sorted}, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode %s: %w", QRAddressFilename, err)
	}
	return append(data, '\n'), nil
}

// saveOrRemovePrintRecordsLocked writes list to qr-address.json, or removes
// the file when list is empty, so a tournament that holds no records holds
// no file. The caller holds s.mu and s.tournamentMu for writing.
func (s *Store) saveOrRemovePrintRecordsLocked(list []PrintRecord) error {
	path := s.qrAddressPath()
	if len(list) == 0 {
		if err := s.root.remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	data, err := encodePrintRecords(list)
	if err != nil {
		return err
	}
	return s.atomicWrite(path, data, 0o600)
}

// RecordPrint records one printout carrying QR codes. A record of the same
// printout (kind, competition and address) is replaced when r is later, so a
// printout made again moves its time and never adds a line. A tags record for
// an absent competition folder returns ErrCompetitionNotFound and writes
// nothing. It reports whether the file changed: a record no later than the
// stored one writes nothing.
func (s *Store) RecordPrint(r PrintRecord) (bool, error) {
	if err := r.Validate(); err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()
	if r.Kind != PrintKindPosters {
		if _, err := s.root.stat(s.compPath(r.CompetitionID)); err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return false, fmt.Errorf("%w: %q (%w)", ErrCompetitionNotFound, r.CompetitionID, err)
			}
			return false, err
		}
	}
	list, err := s.loadPrintRecordsForWriteLocked()
	if err != nil {
		return false, err
	}
	for _, stored := range list {
		if stored.sameKey(r) && stored.At >= r.At {
			return false, nil
		}
	}
	return true, s.saveOrRemovePrintRecordsLocked(upsertPrintRecord(list, r))
}

// ClearPrintRecords removes the records listed, each matched on its key AND
// its stored time, so a printout made again between the organiser reading
// the list and clearing it stays listed. It reports whether the file
// changed: a list that matches nothing writes nothing.
func (s *Store) ClearPrintRecords(clear []PrintRecord) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()
	list, err := s.loadPrintRecordsForWriteLocked()
	if err != nil {
		return false, err
	}
	kept := slices.DeleteFunc(slices.Clone(list), func(stored PrintRecord) bool {
		return slices.Contains(clear, stored)
	})
	if len(kept) == len(list) {
		return false, nil
	}
	return true, s.saveOrRemovePrintRecordsLocked(kept)
}

// dropPrintRecordsOfLocked removes every record naming one of the competitions
// ids, and writes the file only when something went (or removes it when none is
// left). The caller holds s.mu and s.tournamentMu for writing.
func (s *Store) dropPrintRecordsOfLocked(ids ...string) error {
	if len(ids) == 0 {
		return nil
	}
	list, err := s.loadPrintRecordsForWriteLocked()
	if err != nil {
		return err
	}
	kept := slices.DeleteFunc(slices.Clone(list), func(r PrintRecord) bool {
		return r.CompetitionID != "" && slices.Contains(ids, r.CompetitionID)
	})
	if len(kept) == len(list) {
		return nil
	}
	return s.saveOrRemovePrintRecordsLocked(kept)
}

// ClearQRAddress removes qr-address.json: a new tournament made on this data
// folder starts with no printouts. A file already gone is no error.
func (s *Store) ClearQRAddress() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()
	return s.saveOrRemovePrintRecordsLocked(nil)
}
