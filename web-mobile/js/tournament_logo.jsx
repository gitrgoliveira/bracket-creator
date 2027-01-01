// tournament_logo.jsx: the ONE owner of the logo a page heads itself with. The
// server answers with the organiser's, or the app's own while none is set; the
// fallback here is for a read that fails.

// The app's logo is asked for once. With the network gone it fails too, and
// `img.onerror = null` would not remove a listener bound by addEventListener
// (Preact's), so setting the same address again would ask for it without end.
function showAppLogo(e) {
  const img = e.currentTarget;
  if (img.getAttribute("src") !== "/logo.jpeg") img.src = "/logo.jpeg";
}

export function TournamentLogo({ className }) {
  return <img src="/api/branding/logo" onError={showAppLogo} alt="Tournament logo" className={className} decoding="async" />;
}
