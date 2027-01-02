// tournament_logo.jsx: the ONE owner of the logo a page heads itself with. The
// server answers with the organiser's, or the app's own while none is set; the
// fallback here is for a read that fails.

// The app's logo is asked for once. With the network gone it fails too, and
// `img.onerror = null` would not remove a listener bound by addEventListener
// (Preact's), so setting the same address again would ask for it without end.
// The image is then hidden, not removed, so the header does not move and shows
// no broken picture.
function showAppLogo(e) {
  const img = e.currentTarget;
  if (img.getAttribute("src") !== "/logo.jpeg") img.src = "/logo.jpeg";
  else img.style.visibility = "hidden";
}

export function TournamentLogo({ className }) {
  return <img src="/api/branding/logo" onError={showAppLogo} alt="Tournament logo" className={className} decoding="async" />;
}
