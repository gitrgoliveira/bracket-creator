// bc-dclk FR7: the Court address dialog (court_address.jsx). The address the
// hall's devices open, as a QR code and as text, in each of its states: one
// address, several (a picker swaps the QR), none (not on a network), localhost
// only (a `mobile-app` that no other device can reach), loading, and a failed
// read with Try again. Real React and the real ui.jsx share sheet; the read is
// the test's own.
import React from 'react';
import { render, act, cleanup, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import {
  CourtAddressModal,
  courtAddressView,
  addressLabel,
  severalAddressesLegend,
  fetchNetworkAddresses,
  takeCourtAddressLink,
  COURT_ADDRESS_HELP_URL,
  COURT_ADDRESS_ERROR,
} from '../../court_address.jsx';
import { setReadAudience } from '../../api_client_requests.jsx';

beforeAll(async () => {
  // qr.jsx publishes window.qrFits / window.renderQR, which the share sheet
  // reads at render time, as in the browser.
  await import('../../qr.jsx');
});
beforeEach(() => cleanup());

const ONE = { port: 8080, localhostOnly: false, addresses: [{ ip: '192.168.1.23', url: 'http://192.168.1.23:8080', interface: 'en0' }] };
const TWO = {
  port: 8080,
  localhostOnly: false,
  addresses: [
    { ip: '192.168.1.23', url: 'http://192.168.1.23:8080', interface: 'en0' },
    { ip: '10.0.0.5', url: 'http://10.0.0.5:8080', interface: 'en1' },
  ],
};

async function mount(load, extra = {}) {
  const onClose = vi.fn();
  const showToast = vi.fn();
  await act(async () => {
    render(<CourtAddressModal load={load} onClose={onClose} showToast={showToast} {...extra} />);
  });
  return { onClose, showToast };
}

const dialog = () => screen.getByRole('dialog', { name: 'Court address' });
const shownUrl = () => screen.getByTestId('share-link-url').textContent;

describe('courtAddressView', () => {
  it('names each state from the answer', () => {
    expect(courtAddressView({ localhostOnly: true, addresses: [] }).kind).toBe('localhost');
    expect(courtAddressView({ localhostOnly: false, addresses: [] }).kind).toBe('none');
    expect(courtAddressView(ONE).kind).toBe('one');
    expect(courtAddressView(TWO).kind).toBe('several');
    expect(courtAddressView(null).kind).toBe('none');
  });

  it('labels an address by host and port, and words the picker for two and more', () => {
    expect(addressLabel('http://10.0.0.5:8080')).toBe('10.0.0.5:8080');
    expect(addressLabel('http://10.0.0.5:8080/')).toBe('10.0.0.5:8080');
    expect(severalAddressesLegend(2)).toContain('two addresses');
    expect(severalAddressesLegend(3)).toContain('3 addresses');
  });
});

describe('the Court address dialog', () => {
  it('one address: the lead, a QR of it, the address, the help line and Copy link', async () => {
    await mount(async () => ONE);
    const d = dialog();
    expect(d.classList.contains('court-address')).toBe(true);
    expect(d).toHaveTextContent('Courts, screens and phones on the same Wi-Fi as this computer open this address.');
    expect(shownUrl()).toBe('http://192.168.1.23:8080');
    const qr = d.querySelector('canvas.share-link__qr.court-address__qr');
    expect(qr).not.toBeNull();
    expect(qr.getAttribute('aria-label')).toBe('QR code for http://192.168.1.23:8080');
    expect(d.querySelector('.court-address__others')).toBeNull();
    const link = screen.getByRole('link', { name: 'Firewall and Wi-Fi help' });
    expect(link.getAttribute('href')).toBe(COURT_ADDRESS_HELP_URL);
    expect(screen.getByRole('button', { name: 'Copy link' })).not.toBeDisabled();
  });

  it('draws the QR at moduleSize 7 (231px for a v2 address)', async () => {
    const spy = vi.spyOn(window, 'renderQR');
    try {
      await mount(async () => ONE);
      const qr = dialog().querySelector('canvas.share-link__qr.court-address__qr');
      expect(qr).not.toBeNull();
      expect(spy).toHaveBeenCalledWith(qr, 'http://192.168.1.23:8080', { moduleSize: 7, quietZone: 4 });
      expect(qr.style.width).toBe('231px');
      expect(qr.style.height).toBe('231px');
    } finally {
      spy.mockRestore();
    }
  });

  it('several addresses: the first is shown, and a picker swaps the QR to another', async () => {
    await mount(async () => TWO);
    expect(shownUrl()).toBe('http://192.168.1.23:8080');
    expect(dialog()).toHaveTextContent('This computer has two addresses. If the QR does not open, show the other one.');
    const first = screen.getByRole('button', { name: '192.168.1.23:8080' });
    const other = screen.getByRole('button', { name: '10.0.0.5:8080' });
    expect(first.getAttribute('aria-pressed')).toBe('true');
    expect(other.getAttribute('aria-pressed')).toBe('false');
    await act(async () => { fireEvent.click(other); });
    expect(shownUrl()).toBe('http://10.0.0.5:8080');
    expect(document.querySelector('canvas.court-address__qr').getAttribute('aria-label')).toBe('QR code for http://10.0.0.5:8080');
    expect(other.getAttribute('aria-pressed')).toBe('true');
  });

  it('Copy link copies the address shown and says so', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { showToast } = await mount(async () => TWO);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '10.0.0.5:8080' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy link' })); });
    expect(writeText).toHaveBeenCalledWith('http://10.0.0.5:8080');
    expect(showToast).toHaveBeenCalledWith('Court address copied!');
    delete navigator.clipboard;
  });

  it('no network: says so, and Check again reads again', async () => {
    const load = vi.fn(async () => ({ port: 8080, localhostOnly: false, addresses: [] }));
    await mount(load);
    expect(dialog()).toHaveTextContent('This computer is not on a network.');
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    load.mockResolvedValueOnce(ONE);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again' })); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(shownUrl()).toBe('http://192.168.1.23:8080');
  });

  it('localhost only: no other device can connect, and the flag is named', async () => {
    await mount(async () => ({ port: 8080, localhostOnly: true, addresses: [] }));
    const d = dialog();
    expect(d).toHaveTextContent('Only this computer can open the app.');
    expect(d).toHaveTextContent('--bind 0.0.0.0');
    expect(d.querySelector('canvas')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
  });

  it('loading: a placeholder in place of the QR, and Copy link disabled', async () => {
    let answer;
    await mount(() => new Promise((r) => { answer = r; }));
    const d = dialog();
    expect(d.querySelector('.court-address__skeleton')).not.toBeNull();
    expect(d).toHaveTextContent('Reading this computer’s addresses.');
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeDisabled();
    await act(async () => { answer(ONE); });
    expect(d.querySelector('.court-address__skeleton')).toBeNull();
    expect(shownUrl()).toBe('http://192.168.1.23:8080');
  });

  it('a failed read: says the app is still running, and Try again reads again in the same dialog', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi.fn(async () => { throw new Error('offline'); });
    await mount(load);
    const d = dialog();
    expect(d).toHaveTextContent(COURT_ADDRESS_ERROR);
    load.mockResolvedValueOnce(ONE);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    // The same Modal throughout, so focus goes back to the opener on close.
    expect(dialog()).toBe(d);
    expect(shownUrl()).toBe('http://192.168.1.23:8080');
    err.mockRestore();
  });

  it('Close closes it', async () => {
    const { onClose } = await mount(async () => ONE);
    const close = screen.getAllByRole('button', { name: 'Close' }).find((b) => b.textContent === 'Close');
    await act(async () => { fireEvent.click(close); });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('fetchNetworkAddresses', () => {
  let realFetch;
  beforeEach(() => { realFetch = global.fetch; });
  afterEach(() => { global.fetch = realFetch; setReadAudience('viewer', ''); });

  it('reads the organiser route with the password', async () => {
    setReadAudience('admin', 'pw');
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ONE }));
    expect(await fetchNetworkAddresses()).toEqual(ONE);
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('/api/network/addresses');
    expect(opts.headers['X-Tournament-Password']).toBe('pw');
  });

  it('throws on a refusal', async () => {
    setReadAudience('admin', 'pw');
    global.fetch = vi.fn(async () => ({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({ error: 'no interfaces' }) }));
    await expect(fetchNetworkAddresses()).rejects.toThrow('no interfaces');
  });
});

describe('takeCourtAddressLink (the tray deep link)', () => {
  let start;
  beforeEach(() => { start = window.location.pathname + window.location.search; });
  afterEach(() => { window.history.replaceState(null, '', start); });

  it('takes /admin?show=court-address and leaves the address bar without it', () => {
    window.history.replaceState(null, '', '/admin?show=court-address&x=1');
    expect(takeCourtAddressLink()).toBe(true);
    expect(window.location.pathname).toBe('/admin');
    expect(window.location.search).toBe('?x=1');
    expect(takeCourtAddressLink()).toBe(false);
  });

  it('ignores the parameter off the organiser page, and any other value', () => {
    window.history.replaceState(null, '', '/?show=court-address');
    expect(takeCourtAddressLink()).toBe(false);
    window.history.replaceState(null, '', '/admin?show=other');
    expect(takeCourtAddressLink()).toBe(false);
  });
});
