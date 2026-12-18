// bc-slim FR1, FR3: what each of the two bundles holds, and the gate that keeps
// it so (check-imports.mjs, run by make js/check-imports). The real entries
// pass it; each rule is shown failing on a case built for it.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { stripComments } from '../../check-helpers.mjs';
import {
  VIEWER_ENTRY, OPERATOR_ENTRY, VIEWER_ADMIN_MODULES,
  bundleClosure, checkBundles, checkPage, entryImports, relativeImports,
} from '../../check-imports.mjs';
import { bundleForPath, pageBundle, crossesBundle } from '../router.jsx';

const JS = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.resolve(JS, '../index.html'), 'utf8');
const FILES = fs.readdirSync(JS).filter((f) => f.endsWith('.jsx'));
const cache = new Map();
const readReal = (file) => {
  if (!cache.has(file)) {
    const abs = path.join(JS, file);
    cache.set(file, fs.existsSync(abs) ? stripComments(fs.readFileSync(abs, 'utf8')) : null);
  }
  return cache.get(file);
};

// A folder of modules made up for one case.
const fake = (modules) => (file) => (file in modules ? modules[file] : null);
const entry = (...files) => files.map((f) => `import './${f}';`).join('\n');
const PAGE = '<script src="/dist/vendor.js" onerror="bcModuleFailed(this)"></script>'
  + '<script type="module" src="/dist/bundle_viewer.js" onerror="bcModuleFailed(this)"></script>';

describe('the real bundles', () => {
  it('pass every bundle rule', () => {
    expect(checkBundles({ read: readReal, files: FILES, html: HTML })).toEqual([]);
  });

  it('give the viewer what the public pages reach, and none of the operator screens', () => {
    const viewer = bundleClosure(VIEWER_ENTRY, readReal);
    const operator = bundleClosure(OPERATOR_ENTRY, readReal);
    // The public pages, and the score editor family the self-run public score
    // sheet opens (window.ScoreEditorModal, window.AdminLineupHelpers).
    for (const f of ['app.jsx', 'viewer.jsx', 'viewer_watchlist.jsx', 'display.jsx', 'registration.jsx', 'reset.jsx',
      'admin_scoring_modal.jsx', 'admin_scoring_team.jsx', 'admin_lineup.jsx', 'admin_helpers.jsx', 'branding_theme.jsx']) {
      expect(viewer.has(f), f).toBe(true);
    }
    for (const f of ['admin.jsx', 'admin_shell.jsx', 'admin_shiaijo.jsx', 'admin_pools.jsx', 'admin_schedule.jsx',
      'admin_competition.jsx', 'admin_setup.jsx', 'admin_registration_desk.jsx', 'admin_backup.jsx', 'admin_calendar.jsx',
      'admin_posters.jsx', 'admin_participants.jsx', 'admin_sponsors.jsx', 'admin_announcement.jsx']) {
      expect(viewer.has(f), f).toBe(false);
      expect(operator.has(f), f).toBe(true);
    }
    // The operator bundle carries the viewer code too (settled S2).
    for (const f of viewer) expect(operator.has(f), f).toBe(true);
    for (const f of viewer) if (f.startsWith('admin_')) expect(VIEWER_ADMIN_MODULES.has(f), f).toBe(true);
  });

  // bc-tfrm FR12: the tournament forms are the operator's alone. A spectator
  // never downloads the new tournament form, the shared form sections, or the
  // branding and sponsor forms; the operator bundle carries all four, and a
  // viewer module importing one of them would fail the bundle gate.
  it('keep the tournament forms, branding and sponsors out of the viewer bundle', () => {
    const viewer = bundleClosure(VIEWER_ENTRY, readReal);
    const operator = bundleClosure(OPERATOR_ENTRY, readReal);
    for (const f of ['tournament_form.jsx', 'tournament_create.jsx', 'admin_branding.jsx', 'admin_sponsors.jsx']) {
      expect(viewer.has(f), `${f} in the viewer bundle`).toBe(false);
      expect(operator.has(f), `${f} in the operator bundle`).toBe(true);
      expect(VIEWER_ADMIN_MODULES.has(f), `${f} allowed in the viewer bundle`).toBe(false);
    }
  });

  it('load the modules both carry in one order, app.jsx last', () => {
    const viewer = entryImports(readReal(VIEWER_ENTRY)).all;
    const operator = entryImports(readReal(OPERATOR_ENTRY)).all;
    expect(operator.filter((f) => viewer.includes(f))).toEqual(viewer);
    expect(viewer.at(-1)).toBe('app.jsx');
    expect(operator.at(-1)).toBe('app.jsx');
    // The operator's screens set window.AdminApp and its pages before app.jsx
    // mounts the page and reads them.
    expect(operator.indexOf('admin.jsx')).toBeLessThan(operator.indexOf('app.jsx'));
    expect(operator.indexOf('admin_shiaijo.jsx')).toBeLessThan(operator.indexOf('admin.jsx'));
  });
});

describe('the bundle rules', () => {
  const base = {
    'bundle_viewer.jsx': entry('viewer.jsx', 'app.jsx'),
    'bundle_operator.jsx': entry('viewer.jsx', 'admin.jsx', 'app.jsx'),
    'viewer.jsx': "import { x } from './util.jsx';",
    'util.jsx': 'export const x = 1;',
    'admin.jsx': "import './admin_pools.jsx';",
    'admin_pools.jsx': '',
    'app.jsx': '',
  };
  const run = (modules, html = PAGE) => checkBundles({ read: fake(modules), files: Object.keys(modules), html });

  it('pass a well-formed pair', () => {
    expect(run(base)).toEqual([]);
  });

  it('refuse an operator screen a public module imports', () => {
    const errors = run({ ...base, 'util.jsx': "import './admin.jsx';\nexport const x = 1;" });
    expect(errors.some((e) => e.startsWith('admin.jsx: an operator screen'))).toBe(true);
  });

  it('refuse an admin module the public pages are not meant to reach', () => {
    const errors = run({ ...base, 'util.jsx': "import './admin_pools.jsx';\nexport const x = 1;" });
    expect(errors).toEqual([expect.stringMatching(/^admin_pools\.jsx: an admin module in the viewer bundle/)]);
  });

  it('refuse a dynamic import of one too', () => {
    const errors = run({ ...base, 'viewer.jsx': "const p = () => import('./admin_pools.jsx');" });
    expect(errors).toEqual([expect.stringMatching(/^admin_pools\.jsx:/)]);
  });

  it('refuse two entries that load their shared modules in different orders', () => {
    const errors = run({
      ...base,
      'bundle_viewer.jsx': entry('util.jsx', 'viewer.jsx', 'app.jsx'),
      'bundle_operator.jsx': entry('viewer.jsx', 'util.jsx', 'admin.jsx', 'app.jsx'),
    });
    expect(errors).toEqual([expect.stringMatching(/same order/)]);
  });

  it('refuse an entry that reads a binding, or does not end with app.jsx', () => {
    expect(run({ ...base, 'bundle_viewer.jsx': "import { x } from './util.jsx';\nimport './app.jsx';" }))
      .toEqual(expect.arrayContaining([expect.stringMatching(/^bundle_viewer\.jsx: an entry only lists modules/)]));
    expect(run({ ...base, 'bundle_operator.jsx': entry('viewer.jsx', 'app.jsx', 'admin.jsx') }))
      .toEqual(expect.arrayContaining([expect.stringMatching(/app\.jsx must be its last import/)]));
  });

  it('refuse a missing entry, or one naming a module that is not there', () => {
    const { 'bundle_operator.jsx': _gone, ...noOperator } = base;
    expect(run(noOperator)).toEqual(['bundle_operator.jsx: the bundle entry is missing']);
    expect(run({ ...base, 'bundle_viewer.jsx': entry('viewr.jsx', 'app.jsx') }))
      .toEqual(expect.arrayContaining(['bundle_viewer.jsx: imports viewr.jsx, which does not exist']));
  });

  it('refuse a module that imports a bundle entry', () => {
    expect(run({ ...base, 'util.jsx': "import './bundle_operator.jsx';\nexport const x = 1;" }))
      .toEqual(expect.arrayContaining([expect.stringMatching(/^util\.jsx: imports the bundle entry bundle_operator\.jsx/)]));
  });
});

describe('the page', () => {
  it('names one app script, the viewer bundle, with the reload handler', () => {
    expect(checkPage(PAGE)).toEqual([]);
    expect(checkPage(HTML)).toEqual([]);
  });

  it('refuses a second module script, a module of its own, or a script outside /dist/', () => {
    expect(checkPage(PAGE + '<script type="module" src="/dist/app.jsx"></script>')).toHaveLength(1);
    expect(checkPage('<script type="module" src="/dist/app.js" onerror="bcModuleFailed(this)"></script>')).toHaveLength(1);
    expect(checkPage('<script type="module" src="/dist/bundle_viewer.js"></script>')).toEqual([
      expect.stringMatching(/onerror/),
    ]);
    expect(checkPage(PAGE + '<script src="/vendor/preact.min.js"></script>')).toEqual([
      expect.stringMatching(/\/vendor\/preact\.min\.js is outside \/dist\//),
    ]);
  });

  it('ignores a tag inside a comment', () => {
    expect(checkPage(PAGE + '<!-- <script type="module" src="/dist/x.js"></script> -->')).toEqual([]);
  });
});

describe('relativeImports', () => {
  it('reads static, side-effect and dynamic imports in order, never an identifier ending in import', () => {
    const code = "import { a } from './a.jsx';\nimport './b.jsx';\nexport { c } from './c.jsx';\nconst d = () => import('./d.jsx');\nmyImport('./e.jsx');";
    expect(relativeImports(code)).toEqual(['a.jsx', 'b.jsx', 'c.jsx', 'd.jsx']);
  });
});

// The router's side of FR1: which bundle a path is served with (the server's
// isOperatorPath makes the same test), which one this page runs (its own app
// script tag), and so whether a move needs a full page load.
describe('crossing the /admin boundary', () => {
  const tag = (file) => {
    const s = document.createElement('script');
    s.type = 'module';
    s.src = `/dist/0123456789abcdef/${file}`;
    s.dataset.bundleTest = '1';
    document.body.appendChild(s);
  };
  afterEach(() => document.querySelectorAll('script[data-bundle-test]').forEach((s) => s.remove()));

  it('serves /admin and everything under it with the operator bundle, the rest with the viewer one', () => {
    // The table the server's isOperatorPath is tested against too (paths as the
    // browser's location.pathname gives them, still percent-encoded).
    const { cases } = JSON.parse(fs.readFileSync(
      path.resolve(JS, '..', '..', 'internal', 'mobileapp', 'testdata', 'operator_path_cases.json'), 'utf8',
    ));
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases) expect(bundleForPath(c.path), c.path).toBe(c.operator ? 'operator' : 'viewer');
  });

  it('reads the bundle off the page, and crosses nothing where no bundle runs (the tests)', () => {
    expect(pageBundle()).toBe(null);
    expect(crossesBundle('/admin')).toBe(false);
    tag('bundle_viewer.js');
    expect(pageBundle()).toBe('viewer');
  });

  it('a viewer page crosses into /admin, and stays put for any other public path', () => {
    tag('bundle_viewer.js');
    expect(crossesBundle('/admin')).toBe(true);
    expect(crossesBundle('/admin/shiaijo/A')).toBe(true);
    expect(crossesBundle('/competition/x')).toBe(false);
    expect(crossesBundle('/display?court=A')).toBe(false);
  });

  it('an operator page crosses out of /admin, and stays put inside it', () => {
    tag('bundle_operator.js');
    expect(pageBundle()).toBe('operator');
    expect(crossesBundle('/')).toBe(true);
    expect(crossesBundle('/competition/x')).toBe(true);
    expect(crossesBundle('/admin/schedule')).toBe(false);
    expect(crossesBundle(`${window.location.origin}/admin`)).toBe(false);
  });
});
