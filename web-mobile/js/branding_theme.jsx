// The branding theme's stock values and its normaliser, a leaf with no imports.
// app.jsx (the public pages' theme), admin_setup.jsx (dirty tracking) and
// posters_model.jsx read them, so they live here and not in admin_branding.jsx:
// the branding form is an operator screen and stays out of the public bundle.

// Canonical defaults for the branding theme (mp-scf). Single source of truth so
// admin_setup.jsx's dirty-tracking snapshot stays in lockstep with the values
// BrandingManager emits: without this, changing a default here would silently
// false-dirty the form on load until admin_setup was patched in tandem.
const BRANDING_DEFAULTS = Object.freeze({
  primaryColor: "#1d3557",
  accentSoftColor: "#e7eaf3",
  windowTitle: "",
});

// Normalize a raw theme to BrandingManager's emitted shape, or null when no
// colour/title field is set (empty {}: e.g. logo-only: counts as absent so
// the PUT payload stays clean). Reused by admin_setup.jsx for dirty tracking,
// ensuring the pre-mount raw theme and the post-mount synced theme compare
// equal in the dirty snapshot.
function normalizeTheme(t) {
  const has = t && (t.primaryColor || t.accentSoftColor || t.windowTitle);
  if (!has) return null;
  return {
    primaryColor: t.primaryColor || BRANDING_DEFAULTS.primaryColor,
    accentSoftColor: t.accentSoftColor || BRANDING_DEFAULTS.accentSoftColor,
    windowTitle: t.windowTitle || BRANDING_DEFAULTS.windowTitle,
  };
}

export { normalizeTheme, BRANDING_DEFAULTS };
