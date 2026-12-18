package state

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func versionTestTournament() *Tournament {
	return &Tournament{
		Name:                     "Spring Taikai",
		Date:                     "01-03-2027",
		Venue:                    "Hall",
		Courts:                   []string{"A", "B"},
		Password:                 "secret",
		DurationDays:             1,
		ClockToElapsedMultiplier: 1.5,
		SlowestCourtBufferPct:    10,
		Mode:                     TournamentModeOfficiated,
		Theme:                    &Theme{PrimaryColor: "#112233"},
	}
}

func TestTournamentVersionIsStableAndShort(t *testing.T) {
	a := TournamentVersion(versionTestTournament())
	b := TournamentVersion(versionTestTournament())
	if a != b {
		t.Fatalf("same content hashed differently: %q vs %q", a, b)
	}
	if len(a) != 16 {
		t.Fatalf("version %q is not 16 hex characters", a)
	}
	if TournamentVersion(nil) != "" {
		t.Fatalf("nil tournament must have no version")
	}
}

func TestTournamentVersionNeverReadsThePassword(t *testing.T) {
	a := versionTestTournament()
	b := versionTestTournament()
	b.Password = "another"
	if TournamentVersion(a) != TournamentVersion(b) {
		t.Fatalf("a password change moved the version")
	}
}

func TestTournamentVersionIgnoresTheLogoFile(t *testing.T) {
	a := versionTestTournament()
	b := versionTestTournament()
	b.Theme.LogoPath = "logo.png"
	if TournamentVersion(a) != TournamentVersion(b) {
		t.Fatalf("a logo upload moved the version; the PUT never writes the logo")
	}
}

func TestTournamentVersionIgnoresTheSponsors(t *testing.T) {
	a := versionTestTournament()
	b := versionTestTournament()
	b.Sponsors = []Sponsor{{Name: "Shop", File: "s.png"}}
	if TournamentVersion(a) != TournamentVersion(b) {
		t.Fatalf("a sponsor upload moved the version; the PUT never writes the sponsors")
	}
}

func TestTournamentVersionTreatsAbsentAndEmptyListsAlike(t *testing.T) {
	a := versionTestTournament()
	b := versionTestTournament()
	b.Pauses = []Pause{}
	b.Contacts = []TournamentContact{}
	if TournamentVersion(a) != TournamentVersion(b) {
		t.Fatalf("empty lists hashed differently from absent ones")
	}
	c := versionTestTournament()
	c.Theme = nil
	d := versionTestTournament()
	d.Theme = &Theme{}
	if TournamentVersion(c) != TournamentVersion(d) {
		t.Fatalf("a nil theme hashed differently from an empty one")
	}
}

// The PUT's transform reads tournament.md as parsed, while the GET applies
// the defaults; a file missing those keys must give both the same version.
func TestTournamentVersionAgreesBeforeAndAfterDefaults(t *testing.T) {
	raw := &Tournament{Name: "Legacy", Date: "01-03-2027", Venue: "Hall", Password: "p", RulesURLLegacy: "https://example.org"}
	loaded := *raw
	ApplyTournamentDefaults(&loaded)
	if TournamentVersion(raw) != TournamentVersion(&loaded) {
		t.Fatalf("raw and defaulted copies hashed differently")
	}
	if raw.Mode != "" || raw.Courts != nil {
		t.Fatalf("TournamentVersion changed the tournament it was given")
	}
	unknownMode := *raw
	unknownMode.Mode = "bogus"
	if TournamentVersion(&unknownMode) != TournamentVersion(&loaded) {
		t.Fatalf("an unknown mode must hash as the officiated one LoadTournament serves")
	}
}

func TestTournamentVersionMovesWithEveryWrittenField(t *testing.T) {
	base := TournamentVersion(versionTestTournament())
	edits := map[string]func(*Tournament){
		"name":        func(x *Tournament) { x.Name = "Other" },
		"date":        func(x *Tournament) { x.Date = "02-03-2027" },
		"venue":       func(x *Tournament) { x.Venue = "Dojo" },
		"courts":      func(x *Tournament) { x.Courts = []string{"A"} },
		"days":        func(x *Tournament) { x.DurationDays = 2 },
		"pauses":      func(x *Tournament) { x.Pauses = []Pause{{Name: "Lunch", Start: "12:00", Length: "45m"}} },
		"multiplier":  func(x *Tournament) { x.ClockToElapsedMultiplier = 2 },
		"buffer":      func(x *Tournament) { x.SlowestCourtBufferPct = 20 },
		"mode":        func(x *Tournament) { x.Mode = TournamentModeSelfRun },
		"publicNames": func(x *Tournament) { x.DefaultPublicNames = PublicNamesHidden },
		"publicURL":   func(x *Tournament) { x.PublicURL = "https://example.org" },
		"address":     func(x *Tournament) { x.VenueAddress = "1 Road" },
		"map":         func(x *Tournament) { x.VenueMapURL = "https://maps.example.org" },
		"opening":     func(x *Tournament) { x.OpeningTime = "08:00" },
		"closing":     func(x *Tournament) { x.ClosingTime = "18:00" },
		"website":     func(x *Tournament) { x.WebsiteURL = "https://example.org" },
		"awardsNote":  func(x *Tournament) { x.AwardsNote = "Medals" },
		"infoNotes":   func(x *Tournament) { x.InfoNotes = "Bring bogu" },
		"contacts":    func(x *Tournament) { x.Contacts = []TournamentContact{{Label: "Email", Value: "a@b.c"}} },
		"colour":      func(x *Tournament) { x.Theme.AccentSoftColor = "#445566" },
		"windowTitle": func(x *Tournament) { x.Theme.WindowTitle = "Taikai" },
		"logoOnLobby": func(x *Tournament) { x.Theme.LogoOnLobby = true },
	}
	for name, edit := range edits {
		t.Run(name, func(t *testing.T) {
			x := versionTestTournament()
			edit(x)
			if TournamentVersion(x) == base {
				t.Fatalf("changing %s left the version unchanged", name)
			}
		})
	}
}

// The posters block is hashed only when it holds a choice, so a tournament
// that never saved one keeps the version it had before the block existed, and
// copies that differ only by blanks or empty entries hash alike.
func TestTournamentVersionWithoutPosterChoicesIsUnchanged(t *testing.T) {
	base := TournamentVersion(versionTestTournament())
	for name, p := range map[string]*Posters{
		"empty block":       {},
		"empty court entry": {Courts: map[string]PosterChoices{"B": {}}},
		"blank text":        {Viewer: PosterChoices{Heading: "  "}},
	} {
		x := versionTestTournament()
		x.Posters = p
		if TournamentVersion(x) != base {
			t.Errorf("%s moved the version", name)
		}
	}
	padded := versionTestTournament()
	padded.Posters = &Posters{Viewer: PosterChoices{Heading: "  Follow us "}}
	trimmed := versionTestTournament()
	trimmed.Posters = &Posters{Viewer: PosterChoices{Heading: "Follow us"}}
	if TournamentVersion(padded) != TournamentVersion(trimmed) {
		t.Fatalf("a heading with surrounding spaces hashed differently from the trimmed one it is stored as")
	}
}

// Every field of a poster's choices is in the version, on the viewer home
// poster and on a court's, field by field: a field added to PosterChoices is
// covered or this fails.
func TestTournamentVersionMovesWithEveryPosterChoice(t *testing.T) {
	base := TournamentVersion(versionTestTournament())
	typ := reflect.TypeOf(PosterChoices{})
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		var choice PosterChoices
		v := reflect.ValueOf(&choice).Elem().Field(i)
		switch f.Type.Kind() {
		case reflect.String:
			if f.Name == "Logo" {
				v.SetString(PosterLogoAbove)
			} else {
				v.SetString("Scan me")
			}
		case reflect.Bool:
			v.SetBool(true)
		default:
			t.Fatalf("PosterChoices.%s has a kind this test does not set; add it", f.Name)
		}
		viewer := versionTestTournament()
		viewer.Posters = &Posters{Viewer: choice}
		court := versionTestTournament()
		court.Posters = &Posters{Courts: map[string]PosterChoices{"B": choice}}
		otherCourt := versionTestTournament()
		otherCourt.Posters = &Posters{Courts: map[string]PosterChoices{"A": choice}}
		got := map[string]string{"viewer": TournamentVersion(viewer), "court B": TournamentVersion(court), "court A": TournamentVersion(otherCourt)}
		for where, v := range got {
			if v == base {
				t.Errorf("setting %s on the %s poster left the version unchanged", f.Name, where)
			}
		}
		if got["viewer"] == got["court B"] || got["court B"] == got["court A"] {
			t.Errorf("%s hashed alike on two different posters", f.Name)
		}
	}
}

func TestAwardsVersion(t *testing.T) {
	if AwardsVersion(nil) != "" {
		t.Fatalf("nil competition must have no version")
	}
	none := &Competition{ID: "c1"}
	empty := &Competition{ID: "c1", FightingSpiritAwards: []FightingSpiritAward{}}
	if AwardsVersion(none) != AwardsVersion(empty) {
		t.Fatalf("absent and empty award lists hashed differently")
	}
	one := &Competition{ID: "c1", FightingSpiritAwards: []FightingSpiritAward{{Title: "Fighting spirit", RecipientName: "Sato"}}}
	if AwardsVersion(one) == AwardsVersion(empty) {
		t.Fatalf("adding an award left the version unchanged")
	}
	renamed := &Competition{ID: "c1", FightingSpiritAwards: []FightingSpiritAward{{Title: "Fighting spirit", RecipientName: "Sato", RecipientDojo: "Hizen"}}}
	if AwardsVersion(renamed) == AwardsVersion(one) {
		t.Fatalf("changing a recipient's dojo left the version unchanged")
	}
	otherSettings := &Competition{ID: "c1", Name: "Open", PoolSize: 4, FightingSpiritAwards: one.FightingSpiritAwards}
	if AwardsVersion(otherSettings) != AwardsVersion(one) {
		t.Fatalf("a settings field outside the awards moved the awards version")
	}
	if len(AwardsVersion(one)) != 16 {
		t.Fatalf("awards version is not 16 hex characters")
	}
}

// fieldNames lists the exported field names of a struct type.
func fieldNames(t reflect.Type) map[string]bool {
	names := map[string]bool{}
	for i := 0; i < t.NumField(); i++ {
		if f := t.Field(i); f.IsExported() {
			names[f.Name] = true
		}
	}
	return names
}

// assertCovered fails for every field of the struct that is neither hashed
// (a same-named field of the version payload) nor named on the exclusion list
// with its reason, and for every list entry that names no field.
func assertCovered(t *testing.T, what string, fields, hashed reflect.Type, excluded map[string]string) {
	t.Helper()
	have, hashedNames := fieldNames(fields), fieldNames(hashed)
	for name := range have {
		_, out := excluded[name]
		switch {
		case hashedNames[name] && out:
			t.Errorf("%s.%s is both hashed and excluded", what, name)
		case !hashedNames[name] && !out:
			t.Errorf("%s.%s is neither hashed into the version nor excluded: a change to it would not make a settings save stale. Add it to the version payload, or to the exclusion list with the reason", what, name)
		}
	}
	for name := range hashedNames {
		if !have[name] {
			t.Errorf("the version payload hashes %s, which %s no longer has", name, what)
		}
	}
	for name := range excluded {
		if !have[name] {
			t.Errorf("the exclusion list names %s.%s, which does not exist", what, name)
		}
	}
}

// The version hashes a hand-kept allowlist of what PUT /api/tournament writes.
// This fails when a field is added to Tournament or Theme without deciding
// whether it is part of the version, which would otherwise let two devices
// overwrite each other's change with no tournament_changed.
func TestTournamentVersionCoversEveryTournamentField(t *testing.T) {
	assertCovered(t, "Tournament", reflect.TypeOf(Tournament{}), reflect.TypeOf(tournamentVersionPayload{}), map[string]string{
		"ID":                 "no save changes it: the tournament PUT and POST copy the stored id over the body",
		"CalendarPublished":  "only publish-calendar and unpublish-calendar write it: the tournament PUT and POST keep the stored value",
		"Password":           "served on no public GET, so never in the version",
		"Sponsors":           "changed by the sponsor routes; the PUT carries the stored list over",
		"LunchBlockLegacy":   "legacy key, never on the wire",
		"OpeningBlockLegacy": "legacy key, never on the wire",
		"ClosingBlockLegacy": "legacy key, never on the wire",
		"RulesURLLegacy":     "legacy key, never on the wire",
	})
	assertCovered(t, "Theme", reflect.TypeOf(Theme{}), reflect.TypeOf(tournamentVersionTheme{}), map[string]string{
		"LogoPath": "changed by the branding logo routes; the PUT carries the stored logo over",
	})
}

// A pause's shiaijo move the version on their own, whatever their order; a
// pause with no list hashes with no courts key, as before the field, so a
// tournament stored before it keeps its version.
func TestTournamentVersionPauseCourts(t *testing.T) {
	withCourts := func(courts ...string) string {
		x := versionTestTournament()
		x.Pauses = []Pause{{Name: "Lunch", Start: "12:00", Length: "45m", Courts: courts}}
		return TournamentVersion(x)
	}
	every := withCourts()
	if withCourts([]string{}...) != every {
		t.Fatalf("an empty list hashed differently from none")
	}
	if withCourts("A") == every || withCourts("A") == withCourts("B") || withCourts("A", "B") == withCourts("A") {
		t.Fatalf("a change of shiaijo alone left the version unchanged")
	}
	if withCourts("B", "A") != withCourts("A", "B") {
		t.Fatalf("the order of the shiaijo moved the version")
	}

	data, err := json.Marshal(versionPauses([]Pause{{Name: "Lunch"}}))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "courts") {
		t.Fatalf("a pause for every shiaijo hashes a courts key: %s", data)
	}

	unsorted := []Pause{{Name: "Lunch", Courts: []string{"B", "A"}}}
	versionPauses(unsorted)
	if unsorted[0].Courts[0] != "B" {
		t.Fatalf("TournamentVersion sorted the tournament's own list")
	}
}
