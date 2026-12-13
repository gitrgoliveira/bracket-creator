package mobileapp

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// authConfigResponse is the wire shape for GET /api/auth-config.
//
// The SPA fetches this once on App() mount to decide:
//   - whether to render the "Forgot password?" link in AuthModal
//   - whether the /reset route should show a form or a "disabled by
//     operator" message
//
// Mode is informational ("file" or "locked"); ResetEnabled is the
// canonical control bit. Both are exposed so we can grow other
// operator-visible auth metadata here without breaking clients that
// already key off the mode string.
type authConfigResponse struct {
	Mode         string `json:"mode"`
	ResetEnabled bool   `json:"resetEnabled"`

	// ScheduleEnabled controls whether the SPA renders the admin
	// "Tournament schedule" card. Sourced from the ENABLE_TOURNAMENT_SCHEDULE
	// env var (truthy: "1", "true", "yes", "on"). Default OFF, mp-fwce.
	ScheduleEnabled bool `json:"scheduleEnabled"`

	// TournamentID is the id of the tournament open on this server
	// (state.Tournament.ID), "" while none is stored. The page ties what it
	// keeps on the device to it and sends it back as X-Tournament-Id, so a
	// change saved for one tournament is never recorded in another.
	TournamentID string `json:"tournamentId"`

	// Launch is present only when the server was started by a bare run
	// (RouterOptions.Launch), so a `mobile-app` answer carries no launch
	// block at all.
	Launch *LaunchAuthConfig `json:"launch,omitempty"`
}

// LaunchAuthConfig is auth-config's launch block, the one shape both servers
// of a launch answer: the router once a folder is open, the launcher before
// one is (with FolderOpen false).
type LaunchAuthConfig struct {
	// FolderOpen says a tournament folder is open; false is the launcher's
	// "not open yet".
	FolderOpen bool `json:"folderOpen"`
	// CanChooseFolder says the caller is this computer (FromThisComputer),
	// the only one that may choose the folder or create the tournament of
	// an empty one.
	CanChooseFolder bool `json:"canChooseFolder"`
	// Folder is the open folder's path, told only to this computer: a
	// path names the organiser's account, which a device in the hall has
	// no use for.
	Folder string `json:"folder,omitempty"`
}

// NewLaunchAuthConfig is the launch block for the caller of r while folder
// is open ("" for none).
func NewLaunchAuthConfig(r *http.Request, folder string) *LaunchAuthConfig {
	local := FromThisComputer(r)
	cfg := &LaunchAuthConfig{FolderOpen: folder != "", CanChooseFolder: local}
	if local {
		cfg.Folder = folder
	}
	return cfg
}

// RegisterAuthConfigHandlers wires GET /api/auth-config. The endpoint is
// public (no admin auth header required), the response carries no
// sensitive material, only the toggle bits the SPA needs to render its
// auth UI consistently with the running configuration.
//
// A locked-mode deployment can still expose this safely because the
// information ("password is in env var, reset is off") is already
// inferable from any 404 on /api/tournament/reset. Exposing it
// explicitly lets the SPA branch up-front rather than relying on a
// 404-probe race during form rendering.
//
// opts.ScheduleEnabled is sourced from ENABLE_TOURNAMENT_SCHEDULE in
// cmd/mobile_app.go and threaded here so the env var is read once at
// startup rather than on every request; opts.Launch adds the launch block.
func RegisterAuthConfigHandlers(r *gin.RouterGroup, verifier PasswordVerifier, opts RouterOptions) {
	r.GET("/auth-config", func(c *gin.Context) {
		resp := authConfigResponse{
			Mode:            verifier.Mode(),
			ResetEnabled:    verifier.ResetEnabled(),
			ScheduleEnabled: opts.ScheduleEnabled,
			TournamentID:    readTournamentID(opts.tournamentIDs),
		}
		if opts.Launch {
			resp.Launch = NewLaunchAuthConfig(c.Request, opts.OpenFolder)
		}
		c.JSON(http.StatusOK, resp)
	})
}
