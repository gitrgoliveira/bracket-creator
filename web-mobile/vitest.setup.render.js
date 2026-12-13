import React from 'react';
import { createRoot } from 'react-dom/client';
import '@testing-library/jest-dom';
import { vi, beforeEach, afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import './vitest.setup.storage.js';
import './vitest.setup.deadline.js';

// Provide real React 19 as the window/global that component files destructure:
//   const { useState, useEffect, ... } = React;   ← evaluated at module load
// This must be set before any component module is dynamically imported.
global.React = React;
global.ReactDOM = { createRoot };

// Stub browser dialog APIs that jsdom leaves undefined. Components that call
// alert/confirm/prompt directly (rather than via window.confirmDialog) would
// otherwise throw in the render suite.
global.alert = vi.fn();
global.confirm = vi.fn(() => true);
global.prompt = vi.fn(() => null);
// jsdom's window.scrollTo only logs "not implemented", which the console guard fails.
window.scrollTo = vi.fn();

// admin_helpers.jsx sets window constants (MAX_RANK, MAX_COURTS, MAX_TEAM_SIZE,
// etc.) that are evaluated at module load time by several components.
// Load it now so those globals are available when render tests import components.
await import('./js/admin_helpers.jsx');

// viewer_utils.jsx publishes window.poolLabel / window.leagueAwareLabel, which
// the admin scoring/shiaijo/pools surfaces call at render time (in production
// viewer.js evaluates this module before the admin bundles load). Import it so
// mounted admin components have those globals, mirroring the admin_helpers load.
await import('./js/viewer_utils.jsx');

// data.jsx publishes window.checkinPid (and other data helpers), which admin
// surfaces call at render time to key participant/roster identity (e.g.
// admin_participants.jsx's row keys and check-in handlers). index.html loads
// data.jsx well before any admin_*.js bundle; import it here so a mounted
// admin component sees the same global, mirroring that browser load order.
// (admin_pools.jsx's chusen rank inputs and admin_registration_desk.jsx's
// rdPid both ES-import checkinPid directly from data.jsx rather than
// reading window.checkinPid, so this side-effect import is not load-bearing
// for either of those two -- ESM resolves their own `import` statement
// regardless of what runs first here -- but it is still correct
// general-purpose setup for any admin surface that reads window.checkinPid
// at render time, e.g. admin_participants.jsx.)
await import('./js/data.jsx');

// ui.jsx publishes window.EmptyState (and other shared UI primitives) that
// consumer components alias at module-eval time. Load it so render tests see
// the real component, mirroring the browser's index.html load order.
await import('./js/ui.jsx');

// Fail tests that produce unexpected console.warn or console.error: the same
// invariant vitest.setup.console.js guards for the unit and node projects. This
// project keeps its own variant because it must unmount (cleanup()) before the
// spies are restored and let the one React 19 JSX-transform warning through.
// Tests that intentionally trigger warnings (e.g. the GUARD test) must spy on
// console.error themselves with a local mock, which replaces this spy for that
// test so afterEach only sees the genuinely unexpected calls.
let warnSpy, errorSpy;

beforeEach(() => {
  // The dialog stubs above are one mock each for every test in a file, and a
  // test's vi.spyOn(window, 'alert') hands back that same mock, so their calls
  // are cleared here or one test's alert shows up in the next one's assertions.
  // Only the calls: an implementation a test gave one stays until it changes it.
  for (const dialog of [global.alert, global.confirm, global.prompt]) dialog.mockClear();
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  // Unmount BEFORE restoring spies so act()/effect warnings emitted during
  // React Testing Library teardown are captured and counted.
  cleanup();
  // React 19 warns once per process that the classic JSX transform is
  // "outdated" (it sees the dev transform's __self prop). The classic runtime
  // is deliberate: the app compiles JSX to the global Preact `h`, and these
  // tests swap real React in as that global. Only that one message is let
  // through; every other warning still fails the test.
  const warns = (warnSpy.mock?.calls ?? []).filter(
    (a) => !String(a[0]).startsWith('Your app (or one of its dependencies) is using an outdated JSX transform'),
  );
  const errors = errorSpy.mock?.calls ?? [];
  warnSpy.mockRestore();
  errorSpy.mockRestore();
  if (warns.length > 0) {
    throw new Error(`Unexpected console.warn (${warns.length} call(s)):\n${warns.map((a) => a.join(' ')).join('\n')}`);
  }
  if (errors.length > 0) {
    throw new Error(`Unexpected console.error (${errors.length} call(s)):\n${errors.map((a) => a.join(' ')).join('\n')}`);
  }
});
