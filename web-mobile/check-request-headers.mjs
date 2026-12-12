#!/usr/bin/env node
// Guards the request-header rule (bc-dclk FR15): the headers that say who
// sends a request and for which tournament are built in ONE place,
// requestHeaders in js/api_client_requests.jsx, and nowhere else.
//
// Why it is a rule. A launch can open another tournament folder while a page
// of the one before is still open, and competition ids are made from names,
// so two tournaments can share one: a write meant for one would land in the
// other and could not be undone from the device. So every request names the
// tournament the page holds (X-Tournament-Id) and the server refuses one
// naming another (409 other_tournament). A request that builds its own headers
// is a request that forgets the id: before this gate the password header was
// spelled by hand at over fifty call sites, each a place the id would have to
// be remembered again.
//
// What is policed: a string literal naming X-Tournament-Password,
// X-Tournament-Id or X-Confirm-Password (any case: header names are), outside
// the owner. Comments are blanked first, so prose may name the headers.
//
// The one ruled exemption, carried as data in ALLOWED below:
//
//   launch_api.jsx  the launcher's own routes (/api/launcher/..., the folder
//                   page), answered by internal/launcher before any
//                   tournament's app, which know no tournament id; its
//                   switch sends the open folder's admin password itself
//
// Tests are out of scope (check-helpers.mjs's SKIP_DIRS): a fixture asserts on
// the headers a request carried.
//
// No npm dependencies, Node.js built-ins only. The walk, the comment stripper
// and the line scan are check-helpers.mjs's; this file owns only the rule.
//
// Usage:   node web-mobile/check-request-headers.mjs
// Exit 0   no request header built outside the owner
// Exit 1   at least one site builds one by hand
//
// FORBIDDEN is exported and the run is guarded on being the entry script, so
// js/__tests__/rule_gates.test.jsx can import the rule and prove a fixture
// line trips it.

import { readFileSync } from 'node:fs';
import { resolve, dirname, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walk, scanSource, printViolations } from './check-helpers.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
const JS_DIR = resolve(ROOT, 'js');

// The module that OWNS the headers.
export const OWNER = 'api_client_requests.jsx';

// Exempt by ruling, with the reason above.
export const ALLOWED = new Set(['launch_api.jsx']);

export const FORBIDDEN = [
  {
    re: /['"`]x-(tournament-password|tournament-id|confirm-password)['"`]/i,
    why: `builds a request header by hand; call requestHeaders({ password, always, confirmPassword, json }) from js/${OWNER}, which also names the tournament (X-Tournament-Id)`,
  },
];

export function findViolations(dir = JS_DIR) {
  const violations = [];
  for (const file of walk(dir)) {
    const name = basename(file);
    if (name === OWNER || ALLOWED.has(name)) continue;
    const rel = relative(ROOT, file);
    for (const hit of scanSource(readFileSync(file, 'utf8'), FORBIDDEN)) {
      violations.push({ rel, ...hit });
    }
  }
  return violations;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = findViolations();
  if (violations.length === 0) {
    console.log('  ✓ every request header is built by requestHeaders');
    console.log('All request-header checks OK.');
    process.exit(0);
  }
  console.error('Request headers built by hand found.\n');
  console.error(`They belong to js/${OWNER} (requestHeaders), which names the tournament`);
  console.error('on every request; a hand-built header is a request that forgets it.\n');
  printViolations(violations);
  process.exit(1);
}
