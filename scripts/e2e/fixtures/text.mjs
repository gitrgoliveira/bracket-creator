// Matching the app's visible text: the one regexp escape every fixture and
// journey uses to build a pattern from a label, a name or a sentence.
export const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A by-side score row (side_cell.jsx SidePoints): each side's marks sit in that
// side's own cell, `[data-testid=side-pts-shiro|aka]`, on the court console's
// Completed rows, the public schedule and home, and the admin rows. Returns
// what a sighted reader sees in each, the screen-reader words left out and
// the pieces joined by one space: "IV 2 PW 4" (team), "Flags 1" (engi), "MK"
// (letters), "–" (no points), "○○ Fus." (a decision's maru and its mark).
// `root` is the row Locator; it must hold exactly one score per side.
export async function sidePoints(root) {
  const read = (side) => root.locator(`[data-testid="side-pts-${side}"]`).evaluate((el) => {
    const parts = [];
    const walk = (n) => {
      if (n.nodeType === Node.TEXT_NODE) { if (n.textContent.trim()) parts.push(n.textContent.trim()); return; }
      if (n.classList && n.classList.contains('sr-only')) return;
      n.childNodes.forEach(walk);
    };
    walk(el);
    return parts.join(' ');
  });
  return { shiro: await read('shiro'), aka: await read('aka') };
}
