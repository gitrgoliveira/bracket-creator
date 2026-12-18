// admin_update_notice.jsx: the organiser's notice that a newer Bracket Creator
// is out, and the stronger warning that the release this server runs was
// withdrawn. The server does the checking (GET /api/update); this draws what it
// knows. Not version_banner.jsx, which says the SERVER was updated and the tab
// must reload.
//
// Organiser pages only: the operator bundle alone carries this module, and
// check-imports.mjs fails the build if a public page ever reaches it.
import { Icon } from './icon.jsx';
import { readsAsOrganiser } from './api_client_requests.jsx';
import { isPointerTap, useBounceHold } from './tap_guard.jsx';

const RELEASES_URL = 'https://github.com/gitrgoliveira/bracket-creator/releases';

// The release tag whose plain notice this device dismissed. It names the
// program, not a tournament, so it is one key for the device
// (tournament_scope.jsx lists the per-tournament ones).
const DISMISSED_KEY = 'bc.updateNoticeDismissed';

// The last good answer, kept for the life of the page, so moving between
// organiser pages draws the notice at once and shifts nothing. A read that
// failed is never kept.
let lastAnswer = null;
// "Hide for now" on the withdrawn warning: until the page is loaded again,
// since running that release can harm a draw.
let warningHidden = false;
// The tag dismissed on this page, which a device whose storage refuses the
// write still honours.
let dismissedHere = '';

// A release counts as dismissed when this page or the device's storage
// (another tab's dismissal) names it, so neither hides the other's.
function isDismissed(tag) {
  if (dismissedHere === tag) return true;
  try {
    return localStorage.getItem(DISMISSED_KEY) === tag;
  } catch (_e) {
    return false;
  }
}

function dismissRelease(tag) {
  dismissedHere = tag;
  try {
    localStorage.setItem(DISMISSED_KEY, tag);
  } catch (_e) { /* storage refused: dismissed until the page is loaded again */ }
}

// A release tag as people read it: "v2.8.1" is "2.8.1".
const shownVersion = (tag) => String(tag || '').replace(/^v/, '');

// A keyboard close removes the control that had focus, which would drop it on
// the page body. It goes to the page's own heading instead (the page itself
// where there is none), without scrolling, so a screen reader reads where the
// operator now is. A tap has no focus to keep.
function keepFocusOnPage(box) {
  const page = box.closest('.page');
  const target = page && (page.querySelector('.page-head__title') || page);
  if (!target) return;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
}

// What to show for an answer: 'withdrawn', 'newer' or null. The warning takes
// the place of the notice and never shows beside it, so hiding it shows nothing.
function noticeDue(answer) {
  if (!answer) return null;
  if (answer.withdrawn) return warningHidden ? null : 'withdrawn';
  return answer.newer && !isDismissed(answer.latest) ? 'newer' : null;
}

function ReleaseLink({ href, className = 'btn', children }) {
  return (
    <a className={`${className} update-notice__link`} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <Icon name="arrow-up-right" size={14} />
      {' '}<span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

export function UpdateNotice() {
  // Read on every organiser page opened, so a check that finished since, or one
  // switched off in the tray, shows on the next page.
  const [answer, setAnswer] = React.useState(() => (readsAsOrganiser() ? lastAnswer : null));
  // Closed on this page: an answer still on its way does not bring it back here.
  const [closed, setClosed] = React.useState(false);
  const boxRef = React.useRef(null);
  const { heldHeight, hold } = useBounceHold();

  React.useEffect(() => {
    if (!readsAsOrganiser()) return undefined;
    let open = true;
    window.API.fetchUpdate().then((fresh) => {
      if (!open || !fresh) return;
      lastAnswer = fresh;
      setAnswer(fresh);
    });
    return () => { open = false; };
  }, []);

  // The second tap of a double tap lands on this empty box, never on a control
  // that moved up into the notice's place.
  if (heldHeight !== null) {
    return <div className="update-notice-held" style={{ height: heldHeight }} data-testid="update-notice-held" />;
  }

  const due = closed ? null : noticeDue(answer);
  if (!due) return null;

  const close = (ev) => {
    hold(ev, boxRef.current.getBoundingClientRect().height);
    if (!isPointerTap(ev)) keepFocusOnPage(boxRef.current);
    setClosed(true);
  };
  const latest = shownVersion(answer.latest);
  const running = shownVersion(answer.running);

  if (due === 'withdrawn') {
    // With no newer release out there is nothing to install yet.
    const advice = [answer.withdrawnReason, answer.newer ? `Install\u00a0${latest}.` : ''].filter(Boolean).join(' ');
    return (
      <section ref={boxRef} className="update-notice update-notice--withdrawn" aria-label="This version was withdrawn" data-testid="update-warning">
        <span className="update-notice__icon"><Icon name="triangle-alert" size={22} /></span>
        <div className="update-notice__text">
          <span className="update-notice__title update-notice__title--block">This version ({running}) was withdrawn.</span>
          {advice}
        </div>
        <div className="update-notice__actions">
          <ReleaseLink className="btn btn--warn" href={answer.newer ? answer.releaseURL : RELEASES_URL}>
            {answer.newer ? `Open ${latest} release` : 'Open releases'}
          </ReleaseLink>
          <button type="button" className="btn btn--ghost" aria-label="Hide for now, until the page is loaded again"
            onClick={(ev) => { warningHidden = true; close(ev); }}>Hide for now</button>
        </div>
      </section>
    );
  }

  return (
    <section ref={boxRef} className="update-notice" aria-label="Update available" data-testid="update-notice">
      <span className="update-notice__icon"><Icon name="circle-arrow-up" size={22} /></span>
      <div className="update-notice__text">
        <span className="update-notice__title">Bracket Creator {latest} is available.</span>
        {' '}This tournament’s server runs {running}.
      </div>
      <div className="update-notice__actions">
        <ReleaseLink href={answer.releaseURL}>What’s new</ReleaseLink>
        <button type="button" className="btn btn--ghost" aria-label={`Dismiss the notice about ${latest}`}
          onClick={(ev) => { dismissRelease(answer.latest); close(ev); }}>Dismiss</button>
      </div>
    </section>
  );
}
