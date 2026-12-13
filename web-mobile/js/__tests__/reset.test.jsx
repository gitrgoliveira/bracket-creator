import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeReactive } from './helpers/reactive_react.js';
import { collectText } from './helpers/vdom.js';

// The sign-in is kept per tournament (tournament_scope.jsx): the page has
// learned the open tournament's id before the reset form saves it.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
  const scope = await importOriginal();
  scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
  return scope;
});

// reset.jsx ships:
//   - ResetPasswordForm: the /reset SPA page. Renders either the
//     password-set form (file mode) or the operator-disabled message
//     (locked mode). On submit it POSTs to /api/tournament/reset,
//     persists bc_password/bc_authed to localStorage, and calls
//     onSuccess so app.jsx can pivot the user into admin mode.
//
// The global React stub in vitest.setup.js is non-reactive (useState
// returns [val, vi.fn()]) which is fine for asserting the static
// render tree but useless for exercising the submit handler: that's
// where the new password is sent, errors mapped, localStorage
// updated, and onSuccess invoked. The shared makeReactive helper
// installs a minimal reactive shim so useState mutations are
// observable across renders.

const realReact = global.React;

function findInTree(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  const kids = node.children || node.props?.children || [];
  for (const k of [].concat(kids)) {
    const found = findInTree(k, predicate);
    if (found) return found;
  }
  return null;
}

describe('ResetPasswordForm', () => {
  let ResetPasswordForm;
  let runtime;
  let mockStorage;

  beforeEach(async () => {
    runtime = makeReactive();
    global.React = runtime.React;
    // Force a fresh import so reset.jsx binds to our reactive React.
    vi.resetModules();
    ({ ResetPasswordForm } = await import('../reset.jsx'));

    global.window.API = { resetPassword: vi.fn(async () => true) };
    global.window.location = { pathname: '/reset', origin: 'http://test' };

    mockStorage = (() => {
      const store = {};
      return {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: vi.fn((k, v) => { store[k] = String(v); }),
        removeItem: vi.fn((k) => { delete store[k]; }),
        clear: () => { for (const k in store) delete store[k]; },
      };
    })();
    global.localStorage = mockStorage;
  });

  afterEach(() => {
    // Fire captured effect cleanups (e.g. ResetPasswordForm's mountedRef
    // unmount path) before swapping React back, so the cleanup runs against
    // the same React the effect was registered with.
    runtime.unmount();
    global.React = realReact;
    vi.resetModules();
  });

  describe('locked-mode branch (resetEnabled: false)', () => {
    it('renders the operator-disabled message and does NOT render the form', () => {
      const tree = runtime.mount(ResetPasswordForm, {
        authConfig: { mode: 'locked', resetEnabled: false },
        onBack: vi.fn(),
        onSuccess: vi.fn(),
      });
      const text = collectText(tree);
      expect(text).toContain('Password reset disabled');
      expect(text).toContain('environment variable');
      expect(text).not.toContain('Reset admin password');
    });

    it('renders a Back button that fires onBack', () => {
      const onBack = vi.fn();
      const tree = runtime.mount(ResetPasswordForm, {
        authConfig: { mode: 'locked', resetEnabled: false },
        onBack,
        onSuccess: vi.fn(),
      });
      const backBtn = findInTree(tree, (n) => n.type === 'button' && collectText(n) === 'Back');
      expect(backBtn).toBeTruthy();
      backBtn.props.onClick();
      expect(onBack).toHaveBeenCalledOnce();
    });
  });

  describe('file-mode branch (resetEnabled: true)', () => {
    it('renders the form with two password inputs and a submit button', () => {
      const tree = runtime.mount(ResetPasswordForm, {
        authConfig: { mode: 'file', resetEnabled: true },
        onBack: vi.fn(),
        onSuccess: vi.fn(),
      });
      const text = collectText(tree);
      expect(text).toContain('Reset admin password');
      const pwInputs = [];
      findInTree(tree, (n) => {
        if (n.type === 'input' && n.props?.type === 'password') pwInputs.push(n);
        return false;
      });
      expect(pwInputs).toHaveLength(2);
      const submit = findInTree(tree, (n) => n.type === 'button' && n.props?.type === 'submit');
      expect(submit).toBeTruthy();
    });

    it('renders a loading state when authConfig is null (still loading)', () => {
      // Regression guard against the previous behavior where a missing /
      // null authConfig defaulted to "form visible": on a direct /reset
      // deep-link against a locked-mode deployment that would expose the
      // form for the sub-second window before /api/auth-config resolves
      // and the user could submit a password that 404s. The form must
      // wait for authConfig to resolve.
      const tree = runtime.mount(ResetPasswordForm, {
        authConfig: null,
        onBack: vi.fn(),
        onSuccess: vi.fn(),
      });
      const text = collectText(tree);
      expect(text).toContain('Loading');
      expect(text).not.toContain('Reset admin password');
      expect(text).not.toContain('Password reset disabled');
    });

    it('renders a loading state when authConfig is undefined (prop omitted)', () => {
      // Same loading branch as the null case: `== null` matches both.
      const tree = runtime.mount(ResetPasswordForm, { onBack: vi.fn(), onSuccess: vi.fn() });
      const text = collectText(tree);
      expect(text).toContain('Loading');
      expect(text).not.toContain('Reset admin password');
    });
  });

  // --- Submit-flow tests via the reactive shim ---
  //
  // The shim makes useState reactive, so input onChange handlers
  // observably update the hooks; re-rendering picks up the new
  // values. The form's onSubmit closure then reads the latest
  // state.

  describe('submit flow', () => {
    function setupForm({ onSuccess = vi.fn(), originatorId } = {}) {
      runtime.mount(ResetPasswordForm, {
        authConfig: { mode: 'file', resetEnabled: true },
        onBack: vi.fn(),
        onSuccess,
        originatorId,
      });
      // Re-query the tree on every interaction. Each setState rerenders
      // the component, producing fresh onChange/onSubmit closures bound
      // to the latest state slots: stale references would invoke
      // setters but read stale closure values, so the submit handler
      // would see pw="" even after typing.
      const inputs = (tree) => {
        const out = [];
        findInTree(tree, (n) => {
          if (n.type === 'input' && n.props?.type === 'password') out.push(n);
          return false;
        });
        return out;
      };
      const typeInto = (idx, value) => {
        const node = inputs(runtime.currentTree())[idx];
        node.props.onChange({ target: { value } });
      };
      const submit = async () => {
        const form = findInTree(runtime.currentTree(), (n) => n.type === 'form');
        await form.props.onSubmit({ preventDefault: () => {} });
      };
      return { typeInto, submit, onSuccess };
    }

    it('rejects empty password without calling the API', async () => {
      window.API.resetPassword = vi.fn();
      const { submit } = setupForm();
      await submit();
      expect(window.API.resetPassword).not.toHaveBeenCalled();
      const tree = runtime.currentTree();
      expect(collectText(tree)).toContain('Enter a new password');
    });

    it('rejects mismatched confirmation without calling the API', async () => {
      window.API.resetPassword = vi.fn();
      const { typeInto, submit } = setupForm();
      typeInto(0, 'abc');
      typeInto(1, 'xyz');
      await submit();
      expect(window.API.resetPassword).not.toHaveBeenCalled();
      expect(collectText(runtime.currentTree())).toContain('Passwords do not match');
    });

    it('POSTs the new password and originatorId, then auto-logs in via localStorage + onSuccess', async () => {
      window.API.resetPassword = vi.fn(async () => true);
      const { typeInto, submit, onSuccess } = setupForm({ originatorId: 'client-zzz' });
      typeInto(0, 'newpw');
      typeInto(1, 'newpw');
      await submit();

      expect(window.API.resetPassword).toHaveBeenCalledWith('newpw', 'client-zzz');
      expect(mockStorage.setItem).toHaveBeenCalledWith(`bc_password:${TOURNAMENT_ID}`, 'newpw');
      expect(mockStorage.setItem).toHaveBeenCalledWith(`bc_authed:${TOURNAMENT_ID}`, 'true');
      expect(onSuccess).toHaveBeenCalledWith('newpw');
    });

    it('maps a 404 response to the operator-disabled message', async () => {
      const err404 = new Error('reset disabled');
      err404.status = 404;
      window.API.resetPassword = vi.fn(async () => { throw err404; });
      const onSuccess = vi.fn();
      const { typeInto, submit } = setupForm({ onSuccess });
      typeInto(0, 'newpw');
      typeInto(1, 'newpw');
      await submit();

      expect(collectText(runtime.currentTree())).toContain('Password reset has been disabled by the operator.');
      expect(onSuccess).not.toHaveBeenCalled();
      // localStorage must NOT have been written: the reset failed.
      expect(mockStorage.setItem).not.toHaveBeenCalledWith(expect.stringMatching(/^bc_password/), expect.anything());
    });

    it('shows the local-only sentence when the server refuses a reset from another machine', async () => {
      const err403 = new Error('refused');
      err403.status = 403;
      err403.code = 'reset_local_only';
      window.API.resetPassword = vi.fn(async () => { throw err403; });
      const onSuccess = vi.fn();
      const { typeInto, submit } = setupForm({ onSuccess });
      typeInto(0, 'newpw');
      typeInto(1, 'newpw');
      await submit();

      expect(collectText(runtime.currentTree())).toContain('Reset the password on the machine running the server.');
      expect(onSuccess).not.toHaveBeenCalled();
      expect(mockStorage.setItem).not.toHaveBeenCalledWith(expect.stringMatching(/^bc_password/), expect.anything());
    });

    it('surfaces a generic error from the server on non-404 failures', async () => {
      window.API.resetPassword = vi.fn(async () => { throw new Error('store unavailable'); });
      const { typeInto, submit } = setupForm();
      typeInto(0, 'newpw');
      typeInto(1, 'newpw');
      await submit();
      expect(collectText(runtime.currentTree())).toContain('store unavailable');
    });
  });
});
