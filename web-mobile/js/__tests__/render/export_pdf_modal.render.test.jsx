import React from 'react';
import { render, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

// mp-yuy8: the print booklet (POST /api/print/:type) now SKIPS competitions
// it cannot export (Swiss, or a stored bracket that no longer matches the
// competition's current settings) instead of aborting the whole export, and
// reports them via the X-Skipped-Competitions header (partial success) or,
// when every competition was skipped, a 422 whose body carries the same
// list. Before this change ExportPdfModal surfaced NONE of that: a partial
// export just toasted "PDFs generated. Download started." with no mention of
// what was left out, and an all-skipped 422 read as an opaque failure.
//
// Mounted with REAL React so ExportPdfModal's own state (the `skipped` list
// set from window.API.exportPDFs's resolved/thrown value) actually updates
// across a render, which the fake-React unit-test stub (vitest.setup.js)
// cannot exercise: its useState always returns the initial value.

const noop = () => {};

const STUBBED_GLOBALS = {
  useEscapeToClose: () => {},
};

let restoreGlobals;
let ExportPdfModal;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_shell.jsx');
  ExportPdfModal = window.ExportPdfModal;
});

afterAll(() => restoreGlobals());

let savedURL;
beforeEach(() => {
  savedURL = { createObjectURL: window.URL.createObjectURL, revokeObjectURL: window.URL.revokeObjectURL };
  window.URL.createObjectURL = vi.fn(() => 'blob:mock');
  window.URL.revokeObjectURL = vi.fn();
  // appendChild(a); a.click() would otherwise attempt a real jsdom navigation
  // for the synthetic download anchor; the modal's own code path is what is
  // under test here, not the browser's download mechanics.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  window.URL.createObjectURL = savedURL.createObjectURL;
  window.URL.revokeObjectURL = savedURL.revokeObjectURL;
  vi.restoreAllMocks();
});

const comps = [
  { id: 'c-swiss', name: 'U12 Swiss' },
  { id: 'c-mismatch', name: 'Senior Knockout' },
];

function mount({ exportPDFs, showToast = vi.fn(), compsProp = comps } = {}) {
  window.API = { exportPDFs };
  let result;
  act(() => {
    result = render(
      <ExportPdfModal
        tournament={{ name: 'Kanto Open' }}
        password="pw"
        comps={compsProp}
        showToast={showToast}
        onClose={noop}
      />
    );
  });
  return { ...result, showToast };
}

// Clicks the "all" row's Download button (PDF_EXPORT_TYPES[0], the first
// button in DOM order); every test here only exercises that one row.
function clickDownload(container) {
  const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Download');
  fireEvent.click(btn);
}

describe('ExportPdfModal: skipped-competitions warning', () => {
  it('shows no banner and only the success toast when nothing was skipped', async () => {
    const exportPDFs = vi.fn().mockResolvedValue({ blob: new Blob([]), skipped: [] });
    const { container, showToast } = mount({ exportPDFs });

    clickDownload(container);

    await waitFor(() => expect(showToast).toHaveBeenCalledWith('PDFs generated. Download started.'));
    expect(container.querySelector('[data-testid="export-pdf-skipped-banner"]')).toBeNull();
  });

  it('shows a persistent warning naming each skipped competition by its resolved display name, after a partial success', async () => {
    const exportPDFs = vi.fn().mockResolvedValue({
      blob: new Blob([]),
      skipped: [
        { id: 'c-swiss', reason: 'Swiss competitions have no static bracket to export' },
        { id: 'unknown-comp-id', reason: 'stored bracket does not match current settings' },
      ],
    });
    const { container, showToast } = mount({ exportPDFs });

    clickDownload(container);

    // The success toast still fires (a partial export IS a success for the
    // competitions that DID export) alongside the persistent banner -- the
    // toast is not replaced, only supplemented.
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('PDFs generated. Download started.'));

    const banner = container.querySelector('[data-testid="export-pdf-skipped-banner"]');
    expect(banner).not.toBeNull();
    // Known id resolves to its display name from `comps`, not the raw id.
    expect(banner.textContent).toContain('U12 Swiss');
    expect(banner.textContent).toContain('Swiss competitions have no static bracket to export');
    // Unknown id (not present in `comps`) falls back to the raw id rather
    // than silently dropping the entry.
    expect(banner.textContent).toContain('unknown-comp-id');
    expect(banner.textContent).toContain('stored bracket does not match current settings');
  });

  it('shows the persistent warning after a 422 all-skipped failure, alongside the error toast', async () => {
    const err = new Error('no competitions could be exported; every competition was skipped');
    err.skipped = [{ id: 'c-mismatch', reason: 'stored bracket does not match current settings' }];
    const exportPDFs = vi.fn().mockRejectedValue(err);
    const { container, showToast } = mount({ exportPDFs });

    clickDownload(container);

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('every competition was skipped'), 'error'
    ));

    const banner = container.querySelector('[data-testid="export-pdf-skipped-banner"]');
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain('Senior Knockout');
    expect(banner.textContent).toContain('stored bracket does not match current settings');
  });

  it('shows no banner after a failure that carries no skipped list (e.g. 503 LibreOffice absent)', async () => {
    const exportPDFs = vi.fn().mockRejectedValue(new Error('LibreOffice unavailable'));
    const { container, showToast } = mount({ exportPDFs });

    clickDownload(container);

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining('LibreOffice unavailable'), 'error'
    ));
    expect(container.querySelector('[data-testid="export-pdf-skipped-banner"]')).toBeNull();
  });

  it('says the one "not sent" sentence as it is when the request never left', async () => {
    // The real API door, so the error is the one _directFetch makes.
    const { API } = await import('../../api_client.jsx');
    const { NOT_SENT_NO_CONNECTION } = await import('../../write_result.jsx');
    const originalFetch = global.fetch;
    global.fetch = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    try {
      const { container, showToast } = mount({ exportPDFs: (type, pw) => API.exportPDFs(type, pw) });
      clickDownload(container);
      await waitFor(() => expect(showToast).toHaveBeenCalledWith(NOT_SENT_NO_CONNECTION, 'error'));
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('keeps the prefix on a failure that is not the lost connection (the body failing for another reason)', async () => {
    const { API } = await import('../../api_client.jsx');
    const originalFetch = global.fetch;
    global.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      headers: { get: () => null },
      blob: () => Promise.reject(new Error('bad archive')),
    }));
    try {
      const { container, showToast } = mount({ exportPDFs: (type, pw) => API.exportPDFs(type, pw) });
      clickDownload(container);
      await waitFor(() => expect(showToast).toHaveBeenCalledWith('PDF export failed: bad archive', 'error'));
    } finally {
      global.fetch = originalFetch;
    }
  });
});

// A 503 that names no code is the server saying LibreOffice is missing: the
// dialog shows its own notice (no toast) and keeps Download enabled so the
// retry is one press. A 503 that carries a code, such as the launcher's
// tournament_not_open, is an ordinary failure and stays a toast.
describe('ExportPdfModal: LibreOffice notice', () => {
  const NOTICE = '[data-testid="export-pdf-needs-libreoffice"]';
  const missing = () => Object.assign(new Error('PDF generation requires LibreOffice.'), { status: 503, skipped: [] });
  const downloadButton = (container) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Download');

  it('shows the notice, not a toast, for a 503 with no code, and keeps Download enabled', async () => {
    const exportPDFs = vi.fn().mockRejectedValue(missing());
    const { container, showToast } = mount({ exportPDFs });

    clickDownload(container);

    await waitFor(() => expect(container.querySelector(NOTICE)).not.toBeNull());
    expect(showToast).not.toHaveBeenCalled();
    const link = container.querySelector(`${NOTICE} a`);
    expect(link.textContent).toBe('Get LibreOffice');
    expect(link.getAttribute('href')).toContain('libreoffice.org');
    expect(downloadButton(container).disabled).toBe(false);
  });

  it('keeps the notice after a retry that fails again, and clears it once a Download succeeds', async () => {
    const exportPDFs = vi.fn()
      .mockRejectedValueOnce(missing())
      .mockRejectedValueOnce(missing())
      .mockResolvedValueOnce({ blob: new Blob([]), skipped: [] });
    const { container, showToast } = mount({ exportPDFs });

    clickDownload(container);
    await waitFor(() => expect(container.querySelector(NOTICE)).not.toBeNull());
    clickDownload(container);
    await waitFor(() => expect(exportPDFs).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(downloadButton(container).disabled).toBe(false));
    expect(container.querySelector(NOTICE)).not.toBeNull();

    clickDownload(container);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('PDFs generated. Download started.'));
    expect(container.querySelector(NOTICE)).toBeNull();
  });

  it('keeps a 503 that names a code as a toast with no notice', async () => {
    const err = Object.assign(new Error('No tournament is open.'), { status: 503, code: 'tournament_not_open', skipped: [] });
    const exportPDFs = vi.fn().mockRejectedValue(err);
    const { container, showToast } = mount({ exportPDFs });

    clickDownload(container);

    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining('No tournament is open.'), 'error'));
    expect(container.querySelector(NOTICE)).toBeNull();
  });
});
