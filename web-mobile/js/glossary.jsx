// glossary.jsx: the <Term> tooltip component and the /glossary page.
//
// Slice U1 (003-tournament-gap-closure). Source of truth lives in
// internal/domain/glossary.go; this module reads it via the generated
// web-mobile/js/glossary.js (`make go/build` regenerates).
//
// Display rule (locked, per glossary.md §Display rule):
//   <Term name="kiken">Kiken</Term>
// renders ONLY the children; the gloss "Withdrawal" never appears
// inline. The hover/tap popover is the sole gloss surface. Volunteers
// learn the term via the tooltip; /glossary is the deep-context page.

import { GLOSSARY, lookupTerm } from './glossary_data.js';
// Stable per-component ID for aria-describedby: stable_id.jsx owns it.
import { useStableId } from './stable_id.jsx';

const { useState, useEffect, useLayoutEffect, useRef } = React;

// Parse a tooltip string into [text|term-ref] tokens, then render each
// term reference as a nested <Term>. We use the term's SeeAlso list to
// decide which substrings to wrap: a cross-reference declared in
// SeeAlso renders as a nested popover-bearing span; everything else
// stays plain text.
//
// Match strategy: case-insensitive word-boundary match for each
// SeeAlso ID inside the tooltip. Longer IDs (e.g. "ippon-shobu") win
// over their prefixes (e.g. "ippon") so a tooltip that legitimately
// mentions both still renders the compound first. The matching keeps
// the original casing from the tooltip for display ("Ippon-shobu"
// stays "Ippon-shobu"); we never lower-case the visible text.
function renderTooltipBody(tooltipText, seeAlso) {
  if (!seeAlso || seeAlso.length === 0) return tooltipText;
  // Sort by descending length so compound terms win when an ID is a
  // prefix of another. The output is a sequence of [string | { id, label }]
  // tokens which we then map to React elements.
  const ids = [...seeAlso].sort((a, b) => b.length - a.length);
  let tokens = [tooltipText];
  ids.forEach((rawId) => {
    const id = rawId.toLowerCase();
    const re = new RegExp(`\\b(${escapeRegex(id)})\\b`, 'gi');
    const next = [];
    tokens.forEach((tok) => {
      if (typeof tok !== 'string') { next.push(tok); return; }
      let lastIdx = 0;
      let match;
      while ((match = re.exec(tok)) !== null) {
        if (match.index > lastIdx) next.push(tok.slice(lastIdx, match.index));
        next.push({ id, label: match[1] }); // preserve original casing
        lastIdx = re.lastIndex;
      }
      if (lastIdx < tok.length) next.push(tok.slice(lastIdx));
    });
    tokens = next;
  });
  // Key each nested term by its id and how many times that id came before,
  // so the key follows the text rather than the token's place in the list.
  const seen = new Map();
  return tokens.map((tok) => {
    if (typeof tok === 'string') return tok;
    const n = seen.get(tok.id) || 0;
    seen.set(tok.id, n + 1);
    // Nested <Term>: recursive render so the inner popover works.
    return React.createElement(Term, { key: `${tok.id}:${n}`, name: tok.id, nested: true }, tok.label);
  });
}

// How far inside the screen's edge a tooltip that fits on neither side of
// its term is moved to.
const TOOLTIP_EDGE_PX = 16;

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Term: the actual component. Renders children inside a
// <span tabindex=0 aria-describedby={tooltipId} class="tw-term"> plus
// a hidden tooltip span. Visibility is CSS-driven: the popover is
// always in the DOM for screen-reader access (`role="tooltip"`), CSS
// shows it on hover/focus.
//
// Tap-on-tablet: toggle `open` state on click and on touchstart so the
// popover stays visible without a hovering pointer. Dismiss via
// Escape, blur (focusout), or a tap outside the component.
//
// Nested instances (rendered from another tooltip's body) skip the
// outer focus-ring class so they don't double-decorate. They also
// render with an EMPTY seeAlso list so the recursive tooltip rendering
// can't loop: encho → ippon-shobu → encho → … would otherwise blow
// the stack. The nested term still has its own popover (with the
// tooltip text); it just doesn't try to further deepen.
function Term({ name, children, nested }) {
  const term = lookupTerm(name);
  // Defensive: if a wrap site references a missing term, render the
  // children as plain text; better than crashing. Log so the
  // operator-time debug ladder catches the drift.
  if (!term) {
    if (typeof console !== 'undefined') {
      console.warn(`<Term name="${name}">: unknown glossary term`);
    }
    return React.createElement(React.Fragment, null, children);
  }

  const tooltipId = useStableId('tw-tip');
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);
  const tooltipRef = useRef(null);
  // flip / up: does the tooltip's default box (left-anchored, opening
  // downwards) run past the right or the bottom edge of its nearest
  // scrolling ancestor. Measured cheaply on demand (pointer-enter, focus, or
  // just before a click/keydown open) rather than watched continuously: no
  // ResizeObserver, no global listeners, no layout cost while closed.
  //
  // The vertical half is not cosmetic. The tooltip is display:none until
  // shown, so a downward box near the bottom of a scroll body ADDS height
  // the moment it appears; the scrollbar that brings in narrows the body,
  // content above re-wraps, the term slides out from under the pointer, the
  // hover ends, the box vanishes, the scrollbar goes, and the term slides
  // back: a visible flicker loop (seen on the 560px score overlay). Opening
  // upwards adds no scrollable overflow, so the loop cannot start.
  //
  // It flips up only when the box also FITS above (the `fitsAbove` half of
  // the condition below). A flip that overflowed the top of the container
  // would trade a flicker for a hint the reader cannot finish, which is
  // worse. So a box taller than its own scroll container stays DOWNWARD and
  // the loop above remains reachable for it: a deliberate floor, whose fix
  // is a shorter hint rather than a flip with nowhere to go.
  //
  // Sideways, the box opens rightwards when it fits there, else leftwards
  // when it fits there; when it fits on neither side (a term mid-row on a
  // phone) `shift` holds the inline offset and width that move it just far
  // enough left to end TOOLTIP_EDGE_PX inside the screen.
  const [flip, setFlip] = useState(false);
  const [up, setUp] = useState(false);
  const [shift, setShift] = useState(null);
  const measureFlip = () => {
    const tooltipEl = tooltipRef.current;
    const wrap = wrapperRef.current;
    if (!tooltipEl || !wrap) return;
    const wrapperRect = wrap.getBoundingClientRect();
    // The scrolling container is the nearest ancestor whose computed
    // overflow isn't 'visible' on either axis; fall back to the viewport when
    // nothing along the chain clips.
    let node = wrap.parentElement;
    const screenWidth = document.documentElement.clientWidth;
    let box = { left: 0, right: screenWidth, top: 0, bottom: document.documentElement.clientHeight };
    while (node) {
      const style = getComputedStyle(node);
      if ((style.overflowX && style.overflowX !== 'visible') || (style.overflowY && style.overflowY !== 'visible')) {
        box = node.getBoundingClientRect();
        break;
      }
      node = node.parentElement;
    }
    // On pointer-enter the :hover reveal has already applied, so the box is
    // measurable; on a keyboard path it may still be display:none (height 0),
    // in which case only the declared width is known.
    // Read as the stylesheet places it, so an earlier shift's pinned width
    // is not taken for the box's own.
    const pinned = tooltipEl.style.cssText;
    tooltipEl.style.cssText = '';
    const tipRect = tooltipEl.getBoundingClientRect();
    const declaredWidth = parseFloat(getComputedStyle(tooltipEl).maxWidth);
    tooltipEl.style.cssText = pinned;
    const width = tipRect.width || (Number.isNaN(declaredWidth) ? 320 : declaredWidth);
    const height = tipRect.height;
    // A scroll container wider than the screen (the score overlay on a
    // phone) still ends at the screen's edges.
    const left = Math.max(box.left, 0);
    const right = Math.min(box.right, screenWidth);
    const fitsRight = right - wrapperRect.left >= width;
    const fitsLeft = wrapperRect.right - left >= width;
    setFlip(!fitsRight && fitsLeft);
    if (fitsRight || fitsLeft) {
      setShift(null);
    } else {
      const shiftedWidth = Math.min(width, right - left - 2 * TOOLTIP_EDGE_PX);
      setShift({ left: right - TOOLTIP_EDGE_PX - shiftedWidth - wrapperRect.left, width: shiftedWidth });
    }
    const needsScrollBelow = height > 0 && wrapperRect.bottom + 6 + height > box.bottom;
    const fitsAbove = height > 0 && wrapperRect.top - 6 - height >= box.top;
    setUp(needsScrollBelow && fitsAbove);
  };

  // A tap or a key measures before the box is drawn, when its height is 0
  // and the upward half above cannot apply; measure again once it is drawn,
  // before the screen paints.
  useLayoutEffect(() => { if (open) measureFlip(); }, [open]);

  // Tap-outside / Escape dismiss. Mount once per Term lifecycle.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onDocPointer = (e) => {
      const wrap = wrapperRef.current;
      if (wrap && !wrap.contains(e.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDocPointer);
    document.addEventListener('touchstart', onDocPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDocPointer);
      document.removeEventListener('touchstart', onDocPointer);
    };
  }, [open]);

  // Cap recursion at one level: a nested Term (rendered from inside
  // another tooltip's body) flattens to plain text in its own tooltip
  // so we don't loop on cross-cross-references (encho → ippon-shobu →
  // encho → ...). The nested popover still surfaces the gloss; the
  // /glossary page is the deeper-context fallback.
  const tooltipBody = nested ? term.tooltip : renderTooltipBody(term.tooltip, term.seeAlso);

  const handleClick = (e) => {
    // Don't propagate the click outside; keeps a Term inside a
    // clickable card (e.g. a match row) from triggering the row click.
    e.stopPropagation();
    if (!open) measureFlip(); // about to open: measure before it renders
    setOpen(v => !v); // functional: two toggles in one batch must not collapse
  };

  const handleBlur = (e) => {
    // Close on focus loss UNLESS focus moved inside the popover (e.g.
    // user is tabbing into a nested term). relatedTarget is the new
    // focus destination.
    const wrap = wrapperRef.current;
    if (wrap && wrap.contains(e.relatedTarget)) return;
    setOpen(false);
  };

  const wrapClass = nested ? 'tw-term tw-term--nested' : 'tw-term';
  let wrapClassFull = open ? `${wrapClass} tw-term--open` : wrapClass;
  if (flip) wrapClassFull += ' tw-term--flip';
  if (up) wrapClassFull += ' tw-term--up';

  return React.createElement(
    'span',
    {
      ref: wrapperRef,
      tabIndex: 0,
      className: wrapClassFull,
      'data-testid': 'term-wrapper',
      'aria-describedby': tooltipId,
      onClick: handleClick,
      onBlur: handleBlur,
      onPointerEnter: measureFlip,
      onFocus: measureFlip,
      onKeyDown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!open) measureFlip();
          setOpen(v => !v);
        }
      },
    },
    children,
    React.createElement(
      'span',
      {
        ref: tooltipRef,
        id: tooltipId,
        role: 'tooltip',
        className: open ? 'tw-tooltip tw-tooltip--open' : 'tw-tooltip',
        // The width is pinned with the offset: an absolutely placed box
        // shrinks to fit the room its left offset leaves it.
        style: shift ? { left: `${shift.left}px`, right: 'auto', width: `${shift.width}px` } : undefined,
      },
      term.kanji ? React.createElement('span', { className: 'tw-tooltip__kanji' }, term.kanji + ' · ') : null,
      React.createElement('span', { className: 'tw-tooltip__short' }, term.short),
      React.createElement('br', null),
      React.createElement('span', { className: 'tw-tooltip__body' }, tooltipBody),
    ),
  );
}

// GlossaryPage: the /glossary viewer surface. Lists terms in a flat
// alphabetical layout so volunteers can browse the full register. Wired
// into the router via app.jsx's parsePath ("/glossary" → viewer mode
// with viewerScreen='glossary').
function GlossaryPage({ onBack }) {
  // Derive alphabetical list from the generated GLOSSARY map so new
  // entries added in glossary.go appear automatically (mp-mjaq).
  const ids = Object.keys(GLOSSARY).sort();

  return (
    <main className="viewer">
      <div className="viewer__shell">
        <div className="viewer__head">
          {onBack && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={onBack} style={{ marginRight: 12 }}>
              Back
            </button>
          )}
          <div className="viewer__title-block">
            <h1 className="viewer__title">Kendo glossary</h1>
            <div className="viewer__sub">Reference for scoring-table volunteers</div>
          </div>
        </div>

        <div className="viewer__body">
          <div className="glossary-list">
            {ids.map((id) => {
              const entry = lookupTerm(id);
              if (!entry) return null;
              return (
                <article key={id} className="glossary-entry" id={`g-${id}`}>
                  <header className="glossary-entry__head">
                    <span className="glossary-entry__romaji">{entry.id.split('-').map(capitalise).join('-')}</span>
                    {entry.kanji && <span className="glossary-entry__kanji"><span aria-hidden="true"> · </span>{entry.kanji}</span>}
                    <span className="glossary-entry__short">: {entry.short}</span>
                  </header>
                  <p className="glossary-entry__tooltip">
                    {renderTooltipBody(entry.tooltip, entry.seeAlso)}
                  </p>
                  {entry.seeAlso && entry.seeAlso.length > 0 && (
                    <div className="glossary-entry__see">
                      See also:{' '}
                      {entry.seeAlso.map((refId, i) => (
                        <React.Fragment key={refId}>
                          {i > 0 ? ', ' : ''}
                          <a
                            href={`#g-${refId}`}
                            onClick={(e) => {
                              e.preventDefault();
                              const el = document.getElementById(`g-${refId}`);
                              if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }}
                          >
                            {capitalise(refId)}
                          </a>
                        </React.Fragment>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          {window.VersionFooter && <window.VersionFooter />}
        </div>
      </div>
    </main>
  );
}

function capitalise(s) {
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// GlossaryHint: a standalone ? icon (ASCII, so the shipped Archivo draws it;
// the full-width ？ it once was came from a Japanese system font) that carries the glossary tooltip
// for a given term. Renders as a sibling next to a button so the tooltip
// is accessible without wrapping (and potentially blocking) the button's
// click target. No alignment prop: the tooltip it wraps (Term, below)
// measures its own room on open and flips itself leftwards when needed, so
// no call site has to know where in a wrapping row its hint landed.
function GlossaryHint({ name }) {
  return React.createElement(
    'span',
    { className: 'glossary-hint' },
    React.createElement(Term, { name }, '?'),
  );
}

if (typeof window !== 'undefined') {
  window.Term = Term;
  window.GlossaryHint = GlossaryHint;
  window.GlossaryPage = GlossaryPage;
  window.renderTooltipBody = renderTooltipBody;
}

export { Term, GlossaryHint, GlossaryPage, renderTooltipBody, GLOSSARY, lookupTerm };
