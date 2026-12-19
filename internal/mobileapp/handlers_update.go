package mobileapp

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/cmd/version"
	"github.com/gitrgoliveira/bracket-creator/internal/update"
)

// RegisterUpdateHandlers wires GET /api/update on the organiser group: what
// the update check knows about newer releases and about the running one. It is
// on the self-run gated list (isSelfRunMainGatedConfigRoute) too. It only
// reads what the checker holds, so it never waits for GitHub. With no checker
// (updates nil) it answers that the check is off.
func RegisterUpdateHandlers(r *gin.RouterGroup, updates UpdateSource) {
	r.GET("/update", func(c *gin.Context) {
		status := update.Status{Running: strings.TrimSpace(version.GetVersion())}
		if updates != nil {
			status = updates.Status()
		}
		// A kept copy would go on showing the notice after the check is
		// switched off, or after the app is updated.
		c.Header("Cache-Control", "no-store")
		c.JSON(http.StatusOK, status)
	})
}
