package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// These tests drive each write door through the real handlers, take the
// snapshot before and after a write that changes nothing, and record which
// files that write still moves. Every file a no-op moves must be one the
// fingerprint normalises (state.FingerprintStampedFiles) or leaves out
// (state.FingerprintSkippedDirs), and the fingerprint must not change; a real
// change through the same door must change it.

type doorHarness struct {
	t     *testing.T
	pt    *populatedTournament
	moved map[string]bool // every file kind a no-op door moved
}

func (h *doorHarness) files() map[string][]byte {
	h.t.Helper()
	snap, err := h.pt.Store.Snapshot(state.ScopeTournament, "")
	require.NoError(h.t, err)
	return snap.Files
}

func (h *doorHarness) send(method, path string, body any) {
	h.t.Helper()
	w := populatedServeJSON(h.t, h.pt.Router, h.pt.Password, method, path, body)
	require.Less(h.t, w.Code, 300, "%s %s: %s", method, path, w.Body.String())
}

// fileKind names a snapshot path the way the stamp table does: a file inside
// a competition folder by its name, a file in one of its subfolders by the
// subfolder, anything else by its whole path.
func fileKind(p string) string {
	after, ok := strings.CutPrefix(p, "competitions/")
	if !ok {
		return p
	}
	_, rest, _ := strings.Cut(after, "/")
	if dir, _, nested := strings.Cut(rest, "/"); nested {
		return dir
	}
	return rest
}

func movedKinds(before, after map[string][]byte) []string {
	kinds := map[string]bool{}
	for p, b := range before {
		if a, ok := after[p]; !ok || !bytes.Equal(a, b) {
			kinds[fileKind(p)] = true
		}
	}
	for p := range after {
		if _, ok := before[p]; !ok {
			kinds[fileKind(p)] = true
		}
	}
	out := make([]string, 0, len(kinds))
	for k := range kinds {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func normalisedKind(kind string) bool {
	for _, sf := range state.FingerprintStampedFiles {
		if sf.Name == kind {
			return true
		}
	}
	for _, d := range state.FingerprintSkippedDirs {
		if d == kind {
			return true
		}
	}
	return false
}

// noOp sends a write that changes nothing and checks that it moved exactly
// wantMoved (the measured evidence), that each of those is normalised, and
// that the fingerprint held.
func (h *doorHarness) noOp(method, path string, body any, wantMoved ...string) {
	h.t.Helper()
	before := h.files()
	h.send(method, path, body)
	after := h.files()
	moved := movedKinds(before, after)
	if wantMoved == nil {
		wantMoved = []string{}
	}
	assert.ElementsMatch(h.t, wantMoved, moved, "files a no-op %s %s moved", method, path)
	for _, k := range moved {
		assert.True(h.t, normalisedKind(k), "%s moved on a no-op but the fingerprint neither normalises nor skips it", k)
		h.moved[k] = true
	}
	assert.Equal(h.t, state.Fingerprint(before), state.Fingerprint(after), "a no-op %s %s changed the fingerprint", method, path)
}

// real sends a write that changes something and checks the fingerprint moved.
func (h *doorHarness) real(method, path string, body any) {
	h.t.Helper()
	before := h.files()
	h.send(method, path, body)
	assert.NotEqual(h.t, state.Fingerprint(before), state.Fingerprint(h.files()), "a real change through %s %s kept the fingerprint", method, path)
}

func (h *doorHarness) poolMatch(compID, matchID string) state.MatchResult {
	h.t.Helper()
	pm, err := h.pt.Store.LoadPoolMatches(compID)
	require.NoError(h.t, err)
	for _, m := range pm {
		if m.ID == matchID {
			return m
		}
	}
	h.t.Fatalf("pool match %s not found in %s", matchID, compID)
	return state.MatchResult{}
}

func (h *doorHarness) bracketMatch(compID, matchID string) state.BracketMatch {
	h.t.Helper()
	b, err := h.pt.Store.LoadBracket(compID)
	require.NoError(h.t, err)
	for _, round := range b.Rounds {
		for _, m := range round {
			if m.ID == matchID {
				return m
			}
		}
	}
	h.t.Fatalf("bracket match %s not found in %s", matchID, compID)
	return state.BracketMatch{}
}

func scorePayload(id, sideA, sideB, sideAID, sideBID, winner, winnerID string, status state.MatchStatus, ipponsA, ipponsB []string, stamp int64) map[string]any {
	return map[string]any{
		"id": id, "sideA": sideA, "sideB": sideB, "sideAId": sideAID, "sideBId": sideBID,
		"winner": winner, "winnerId": winnerID, "ipponsA": ipponsA, "ipponsB": ipponsB,
		"status": string(status), "modifiedAt": stamp,
	}
}

func TestFingerprintDoors(t *testing.T) {
	pt := buildPopulatedTournament(t)
	h := &doorHarness{t: t, pt: pt, moved: map[string]bool{}}
	now := time.Now().UnixMilli()

	t.Run("tournament settings", func(t *testing.T) {
		h.t = t
		tour, err := pt.Store.LoadTournament()
		require.NoError(t, err)
		body := map[string]any{
			"name": tour.Name, "date": tour.Date, "venue": tour.Venue, "courts": tour.Courts,
			"password": pt.Password, "durationDays": tour.DurationDays,
			"clockToElapsedMultiplier": tour.ClockToElapsedMultiplier, "slowestCourtBufferPct": tour.SlowestCourtBufferPct,
			"mode": tour.Mode, "sponsors": tour.Sponsors,
			// The no-op save writes nothing, so the real one below is made
			// from the same copy.
			"tournamentVersion": state.TournamentVersion(tour),
		}
		h.noOp(http.MethodPut, "/api/tournament", body)
		body["venue"] = "North Budokan"
		h.real(http.MethodPut, "/api/tournament", body)
	})

	t.Run("competition settings", func(t *testing.T) {
		h.t = t
		comp, err := pt.Store.LoadCompetition(pt.MixedCompID)
		require.NoError(t, err)
		comp.Players = nil
		h.noOp(http.MethodPut, "/api/competitions/"+pt.MixedCompID, comp)
		comp.Name = "Individual Mixed Open"
		h.real(http.MethodPut, "/api/competitions/"+pt.MixedCompID, comp)
	})

	t.Run("pool rescore", func(t *testing.T) {
		h.t = t
		m := h.poolMatch(pt.MixedCompID, pt.MixedScoredMatchID)
		path := "/api/competitions/" + pt.MixedCompID + "/matches/" + url.PathEscape(m.ID) + "/score"
		body := scorePayload(m.ID, m.SideA, m.SideB, m.SideAID, m.SideBID, m.Winner, m.WinnerID, m.Status, m.IpponsA, m.IpponsB, m.ModifiedAt)
		h.noOp(http.MethodPut, path, body, "history")
		body["modifiedAt"] = now
		body["correctionReason"] = "Scoring error: added second ippon"
		h.noOp(http.MethodPut, path, body, "history")
		body["modifiedAt"] = now + 1
		body["ipponsA"] = []string{"M"}
		h.real(http.MethodPut, path, body)
	})

	t.Run("knockout rescore", func(t *testing.T) {
		h.t = t
		m := h.bracketMatch(pt.KnockoutCompID, pt.KnockoutMatchID)
		path := "/api/competitions/" + pt.KnockoutCompID + "/matches/" + url.PathEscape(m.ID) + "/score"
		body := scorePayload(m.ID, m.SideA, m.SideB, m.SideAID, m.SideBID, m.Winner, m.WinnerID, m.Status, m.IpponsA, m.IpponsB, m.ModifiedAt)
		h.noOp(http.MethodPut, path, body, "history")
		body["modifiedAt"] = now
		h.noOp(http.MethodPut, path, body, "history")
		body["modifiedAt"] = now + 1
		body["ipponsA"] = []string{"M"}
		body["correctionReason"] = "Scoring error: one ippon"
		h.real(http.MethodPut, path, body)
	})

	// A call to court says who is called now, which no backup keeps: the call
	// and its undo rewrite the match file and leave the fingerprint alone.
	t.Run("court call", func(t *testing.T) {
		h.t = t
		door := func(compID, matchID, court, sideAID, sideBID, file string) {
			path := "/api/competitions/" + compID + "/matches/" + url.PathEscape(matchID) + "/called"
			body := map[string]any{"called": true, "court": court, "sideAId": sideAID, "sideBId": sideBID, "modifiedAt": now - 6000}
			h.noOp(http.MethodPut, path, body, file)
			h.noOp(http.MethodPut, path, body)
			body["called"], body["modifiedAt"] = false, now-5500
			h.noOp(http.MethodPut, path, body, file)
		}
		pm, err := pt.Store.LoadPoolMatches(pt.MixedCompID)
		require.NoError(t, err)
		called := ""
		for _, m := range pm {
			if m.Status == state.MatchStatusScheduled && m.SideAID != pt.IneligiblePlayerID && m.SideBID != pt.IneligiblePlayerID {
				called = m.ID
				door(pt.MixedCompID, m.ID, m.Court, m.SideAID, m.SideBID, "pool-matches.csv")
				break
			}
		}
		require.NotEmpty(t, called, "a scheduled pool match with two eligible sides")
		b, err := pt.Store.LoadBracket(pt.KnockoutCompID)
		require.NoError(t, err)
		called = ""
		for _, m := range b.Rounds[0] {
			if m.Status == state.MatchStatusScheduled && m.SideAID != "" && m.SideBID != "" {
				called = m.ID
				door(pt.KnockoutCompID, m.ID, m.Court, m.SideAID, m.SideBID, "bracket.json")
				break
			}
		}
		require.NotEmpty(t, called, "a scheduled first-round knockout match")
	})

	t.Run("pool decision", func(t *testing.T) {
		h.t = t
		pm, err := pt.Store.LoadPoolMatches(pt.MixedCompID)
		require.NoError(t, err)
		var target string
		for _, m := range pm {
			if m.Status == state.MatchStatusScheduled && m.SideAID != pt.IneligiblePlayerID && m.SideBID != pt.IneligiblePlayerID {
				target = m.ID
				break
			}
		}
		require.NotEmpty(t, target, "a scheduled pool match with two eligible sides")
		path := "/api/competitions/" + pt.MixedCompID + "/matches/" + url.PathEscape(target) + "/decision"
		body := map[string]any{"decision": "fusensho", "decisionBy": "shiro", "modifiedAt": now - 5000}
		h.real(http.MethodPost, path, body)
		h.noOp(http.MethodPost, path, body, "history")
		body["modifiedAt"] = now
		h.noOp(http.MethodPost, path, body, "pool-matches.csv", "events", "history")
	})

	t.Run("knockout decision", func(t *testing.T) {
		h.t = t
		b, err := pt.Store.LoadBracket(pt.KnockoutCompID)
		require.NoError(t, err)
		var target string
		for _, m := range b.Rounds[0] {
			if m.Status == state.MatchStatusScheduled && m.SideAID != "" && m.SideBID != "" {
				target = m.ID
				break
			}
		}
		require.NotEmpty(t, target, "a scheduled first-round knockout match")
		path := "/api/competitions/" + pt.KnockoutCompID + "/matches/" + url.PathEscape(target) + "/decision"
		body := map[string]any{"decision": "fusensho", "decisionBy": "aka", "modifiedAt": now - 5000}
		h.real(http.MethodPost, path, body)
		h.noOp(http.MethodPost, path, body, "history")
		body["modifiedAt"] = now
		h.noOp(http.MethodPost, path, body, "bracket.json", "events", "history")
	})

	t.Run("competitor status", func(t *testing.T) {
		h.t = t
		statuses, err := pt.Store.LoadCompetitorStatus(pt.MixedCompID)
		require.NoError(t, err)
		st, ok := statuses[pt.IneligiblePlayerID]
		require.True(t, ok)
		path := "/api/competitions/" + pt.MixedCompID + "/competitor-status"
		body := map[string]any{"playerId": st.PlayerID, "eligible": st.Eligible, "reason": st.Reason, "matchId": st.MatchID}
		h.noOp(http.MethodPost, path, body, "competitor-status.yaml")
		body["reason"] = "kiken-injury: knee strain"
		h.real(http.MethodPost, path, body)
	})

	t.Run("team member", func(t *testing.T) {
		h.t = t
		all, err := pt.Store.LoadSquads(pt.TeamCompID)
		require.NoError(t, err)
		var teamID string
		var member domain.TeamMember
		for _, tid := range pt.TeamIDs {
			for _, m := range all[tid] {
				if m.Name != "" && member.ID == "" {
					teamID, member = tid, m
				}
			}
		}
		require.NotEmpty(t, member.ID, "a named team member")
		path := "/api/competitions/" + pt.TeamCompID + "/teams/" + teamID + "/members/" + member.ID
		h.noOp(http.MethodPut, path, map[string]any{"name": member.Name}, "team-members.yaml")
		h.real(http.MethodPut, path, map[string]any{"name": member.Name + " Jr"})
	})

	t.Run("lineups", func(t *testing.T) {
		h.t = t
		team := pt.TeamIDs[0]
		for _, path := range []string{
			"/api/competitions/" + pt.TeamCompID + "/teams/" + team + "/match-lineups/" + url.PathEscape(pt.TeamMatchID),
			"/api/competitions/" + pt.TeamCompID + "/teams/" + team + "/lineups/0",
		} {
			w := populatedServeJSON(t, pt.Router, pt.Password, http.MethodGet, path, nil)
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			var saved struct {
				Positions map[string]string `json:"positions"`
				MemberIDs map[string]string `json:"memberIds"`
			}
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &saved))
			require.NotEmpty(t, saved.Positions, path)
			h.noOp(http.MethodPut, path, map[string]any{"positions": saved.Positions, "memberIds": saved.MemberIDs}, "lineups.yaml")
			saved.Positions["1"], saved.Positions["3"] = saved.Positions["3"], saved.Positions["1"]
			saved.MemberIDs["1"], saved.MemberIDs["3"] = saved.MemberIDs["3"], saved.MemberIDs["1"]
			h.real(http.MethodPut, path, map[string]any{"positions": saved.Positions, "memberIds": saved.MemberIDs})
			h.real(http.MethodDelete, path, nil)
			h.noOp(http.MethodDelete, path, nil, "lineups.yaml")
		}
	})

	t.Run("pool rank override", func(t *testing.T) {
		h.t = t
		pools, err := pt.Store.LoadPools(pt.OverriddenCompID)
		require.NoError(t, err)
		var first, second string
		for _, p := range pools {
			if p.PoolName == pt.OverriddenPoolName && len(p.Players) >= 2 {
				first, second = p.Players[0].ID, p.Players[1].ID
			}
		}
		require.NotEmpty(t, first, "the overridden pool holds two players")
		path := "/api/competitions/" + pt.OverriddenCompID + "/pools/" + url.PathEscape(pt.OverriddenPoolName) + "/override-rank"
		ranks := func(first, second string) map[string]any {
			return map[string]any{"ranks": []map[string]any{{"playerId": first, "rank": 1}, {"playerId": second, "rank": 2}}}
		}
		h.noOp(http.MethodPut, path, ranks(first, second))
		h.real(http.MethodPut, path, ranks(second, first))
	})

	t.Run("roster and check-in", func(t *testing.T) {
		h.t = t
		const compID = "door-roster"
		w := populatedServeJSON(t, pt.Router, pt.Password, http.MethodPost, "/api/competitions", map[string]any{
			"id": compID, "name": "Door Roster", "kind": "individual", "format": state.CompFormatMixed,
			"poolSize": 3, "poolWinners": 2, "courts": []string{"A"}, "checkInEnabled": true,
			"players": []map[string]any{
				{"name": "Abe Ko", "dojo": "Kobe Dojo"},
				{"name": "Mori Jun", "dojo": "Sendai Dojo"},
				{"name": "Ueda Sho", "dojo": "Nara Dojo"},
			},
		})
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		players, err := pt.Store.LoadParticipants(compID, false)
		require.NoError(t, err)
		require.Len(t, players, 3)

		rosterBody := func(ps []domain.Player) []map[string]any {
			out := make([]map[string]any, 0, len(ps))
			for _, p := range ps {
				row := map[string]any{"name": p.Name, "displayName": p.DisplayName, "dojo": p.Dojo}
				if p.ID != "" {
					row["id"] = p.ID
				}
				out = append(out, row)
			}
			return out
		}
		participants := "/api/competitions/" + compID + "/participants"
		h.noOp(http.MethodPost, participants, map[string]any{"players": rosterBody(players)})

		// The participants page saves the roster through the competition PUT.
		comp, err := pt.Store.LoadCompetition(compID)
		require.NoError(t, err)
		comp.Players = players
		h.noOp(http.MethodPut, "/api/competitions/"+compID, comp)

		// The shuffle door (Shuffle unseeded): a roster PUT saying
		// rosterShuffled records the marker in config.md, a genuine change;
		// a later roster PUT echoing it on a marker already set writes nothing.
		comp.RosterShuffled = true
		h.real(http.MethodPut, "/api/competitions/"+compID, comp)
		h.noOp(http.MethodPut, "/api/competitions/"+compID, comp)

		// The three check-in doors. A check-in sent again at a later stamp only
		// restamps the row's marker, which the fingerprint unstamps; a resend
		// at the same stamp is superseded and writes nothing; and a check-in
		// applied and taken back fingerprints like one never made.
		checkin := participants + "/" + players[1].ID + "/checkin"
		ids := []string{players[1].ID}
		neverCheckedIn := state.Fingerprint(h.files())
		h.real(http.MethodPut, checkin, map[string]any{"modifiedAt": now - 4000})
		h.noOp(http.MethodPut, checkin, map[string]any{"modifiedAt": now - 3000}, "participants.csv")
		h.noOp(http.MethodPut, checkin, map[string]any{"modifiedAt": now - 3000})
		h.noOp(http.MethodPost, participants+"/checkin-bulk", map[string]any{"participantIds": ids, "modifiedAt": now - 2000}, "participants.csv")
		h.noOp(http.MethodPost, participants+"/checkin-bulk", map[string]any{"participantIds": ids, "modifiedAt": now - 2000})
		h.real(http.MethodDelete, checkin, map[string]any{"modifiedAt": now - 1000})
		assert.Equal(t, neverCheckedIn, state.Fingerprint(h.files()), "a check-in taken back fingerprints like one never made")
		h.noOp(http.MethodDelete, checkin, map[string]any{"modifiedAt": now - 500}, "participants.csv")
		h.noOp(http.MethodDelete, checkin, map[string]any{"modifiedAt": now - 4500})

		players, err = pt.Store.LoadParticipants(compID, false)
		require.NoError(t, err)
		grown := append(players, domain.Player{Name: "Kudo Rin", Dojo: "Akita Dojo"})
		h.real(http.MethodPost, participants, map[string]any{"players": rosterBody(grown)})
	})

	// The draw review's swap (bc-drev): a dry run and a resend of a swap that
	// landed write nothing; the swap itself changes the draw.
	t.Run("draw swap", func(t *testing.T) {
		h.t = t
		const compID = "ind-swap"
		h.send(http.MethodPost, "/api/competitions", map[string]any{
			"id": compID, "name": "Individual Swap", "kind": "individual",
			"format": state.CompFormatKnockout, "courts": []string{"A", "B"},
			"players": []map[string]any{
				{"name": "Ueda Sho", "dojo": "Nara Dojo"},
				{"name": "Ono Rei", "dojo": "Nara Dojo"},
				{"name": "Abe Taro", "dojo": "Mito Dojo"},
				{"name": "Goto Yui", "dojo": "Oita Dojo"},
			},
		})
		h.send(http.MethodPost, "/api/competitions/"+compID+"/generate-draw", nil)
		b, err := pt.Store.LoadBracket(compID)
		require.NoError(t, err)
		require.GreaterOrEqual(t, len(b.Rounds[0]), 2)
		a, other := b.Rounds[0][0].SideAID, b.Rounds[0][1].SideAID
		pa, ok := engine.LeafSlotOf(b, a)
		require.True(t, ok)
		po, ok := engine.LeafSlotOf(b, other)
		require.True(t, ok)
		swap := func(dryRun bool) map[string]any {
			return map[string]any{
				"a":      map[string]any{"id": a, "place": pa},
				"b":      map[string]any{"id": other, "place": po},
				"dryRun": dryRun,
			}
		}
		path := "/api/competitions/" + compID + "/draw/swap"
		h.noOp(http.MethodPost, path, swap(true))
		h.real(http.MethodPost, path, swap(false))
		h.noOp(http.MethodPost, path, swap(false))
	})

	// Publish draw and Unpublish (bc-drpb): a tap on a draft already in that
	// state writes nothing, and a real flip moves the fingerprint, so the
	// scheduled backup takes a copy after a publish or an unpublish.
	t.Run("draw visibility", func(t *testing.T) {
		h.t = t
		const compID = "door-visibility"
		w := populatedServeJSON(t, pt.Router, pt.Password, http.MethodPost, "/api/competitions", map[string]any{
			"id": compID, "name": "Door Visibility", "kind": "individual", "format": state.CompFormatKnockout,
			"courts": []string{"A"},
			"players": []map[string]any{
				{"name": "Abe Ko", "dojo": "Kobe Dojo"},
				{"name": "Mori Jun", "dojo": "Sendai Dojo"},
				{"name": "Ueda Sho", "dojo": "Nara Dojo"},
				{"name": "Kudo Rin", "dojo": "Akita Dojo"},
			},
		})
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		h.send(http.MethodPost, "/api/competitions/"+compID+"/generate-draw", nil)

		base := "/api/competitions/" + compID
		h.noOp(http.MethodPost, base+"/unpublish-draw", nil)
		h.real(http.MethodPost, base+"/publish-draw", nil)
		h.noOp(http.MethodPost, base+"/publish-draw", nil)
		h.real(http.MethodPost, base+"/unpublish-draw", nil)
	})

	// Publish calendar and Unpublish (bc-pcal): a repeat writes nothing, a
	// real flip moves the fingerprint.
	t.Run("calendar visibility", func(t *testing.T) {
		h.t = t
		h.noOp(http.MethodPost, "/api/tournament/unpublish-calendar", nil)
		h.real(http.MethodPost, "/api/tournament/publish-calendar", nil)
		h.noOp(http.MethodPost, "/api/tournament/publish-calendar", nil)
		h.real(http.MethodPost, "/api/tournament/unpublish-calendar", nil)
	})

	// The print records travel in every backup: a posters print and a clear
	// that removes a record move the fingerprint, a clear that matches
	// nothing writes nothing.
	t.Run("print records", func(t *testing.T) {
		h.t = t
		const path = "/api/tournament/print-records"
		h.real(http.MethodPost, path, map[string]any{"kind": "posters", "address": "http://192.168.1.20:8080"})
		stored := pt.Store.LoadPrintRecords()
		require.Len(t, stored, 1)
		stale := stored[0]
		stale.At--
		h.noOp(http.MethodDelete, path, map[string]any{"records": []state.PrintRecord{stale}})
		h.noOp(http.MethodDelete, path, map[string]any{"records": []state.PrintRecord{}})
		h.real(http.MethodDelete, path, map[string]any{"records": stored})
	})

	// "This address is right" describes this computer's network and is in
	// no backup: even a real confirmation leaves every snapshot file and the
	// fingerprint as they were.
	t.Run("address confirm", func(t *testing.T) {
		h.t = t
		const publicURL = "http://192.168.1.20:8080"
		tour, err := pt.Store.LoadTournament()
		require.NoError(t, err)
		tour.PublicURL = publicURL
		require.NoError(t, pt.Store.SaveTournament(tour))
		require.Nil(t, pt.Store.LoadAddressCheck().Confirmation)

		h.noOp(http.MethodPost, "/api/tournament/address-confirm", map[string]any{"publicURL": publicURL})
		require.NotNil(t, pt.Store.LoadAddressCheck().Confirmation, "the first confirmation was a real write")
		h.noOp(http.MethodPost, "/api/tournament/address-confirm", map[string]any{"publicURL": publicURL})
	})

	// A workbook download or a Tags PDF print that draws QR codes writes a
	// print record, so it is a write door like any other: the first one moves
	// the fingerprint, and one that draws no code (qr=off) writes nothing.
	t.Run("export and print record a printout", func(t *testing.T) {
		h.t = t
		const publicURL = "http://192.168.1.20:8080"
		tour, err := pt.Store.LoadTournament()
		require.NoError(t, err)
		tour.PublicURL = publicURL
		require.NoError(t, pt.Store.SaveTournament(tour))
		before := len(pt.Store.LoadPrintRecords())
		export := "/api/competitions/" + pt.MixedCompID + "/export"
		h.noOp(http.MethodGet, export+"?qr=off", nil)
		h.real(http.MethodGet, export, nil)
		records := pt.Store.LoadPrintRecords()
		require.Len(t, records, before+1)
		assert.Contains(t, records, state.PrintRecord{
			Kind: state.PrintKindTagsWorkbook, CompetitionID: pt.MixedCompID,
			Address: publicURL, At: records[len(records)-1].At,
		})

		if !sofficeAvailable() {
			t.Log("LibreOffice is not installed: the Tags PDF print door is not driven")
			return
		}
		h.noOp(http.MethodPost, "/api/print/tags?qr=off", nil)
		h.real(http.MethodPost, "/api/print/tags", nil)
		assert.Greater(t, len(pt.Store.LoadPrintRecords()), len(records), "the Tags PDF print recorded its printouts")
	})

	// Every stamp-table entry and every skipped folder was moved by a measured
	// no-op above: the table lists only what the doors were seen to churn.
	t.Run("table matches the evidence", func(t *testing.T) {
		for _, sf := range state.FingerprintStampedFiles {
			assert.True(t, h.moved[sf.Name], "%s is in the stamp table but no no-op door moved it", sf.Name)
		}
		for _, d := range state.FingerprintSkippedDirs {
			assert.True(t, h.moved[d], "%s/ is skipped but no no-op door moved it", d)
		}
	})
}
