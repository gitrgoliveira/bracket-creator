// Boot one bracket-creator server per run, on a throwaway data dir.
//
// Three ways in are captured from: `mobile-app` (the tournament app, most of
// the shots), `serve` (the CLI web UI behind the webui-* shots) and launch mode
// (the bare `bracket-creator` a double-click starts, behind the folder page
// shots). They differ in how state arrives - the first over its API, the second
// by uploading a CSV through the page, the third from the folders this
// computer remembers - so the recipe says which one it needs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './net.mjs';

// fileURLToPath, not URL.pathname: the latter leaves a space in the checkout
// path percent-encoded, and the binary is then reported missing.
const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const BIN = path.join(REPO, 'bin', 'bracket-creator');

// The two commands expose different readiness probes: /health is registered by
// the tournament app only (internal/mobileapp/server.go:96), while `serve` has
// /api/status (cmd/serve.go:112). Polling the wrong one never succeeds.
// Launch mode answers /api/auth-config itself before any folder is open
// (internal/launcher), while /health belongs to an open folder's app.
const READY_PATH = { mobile: '/health', web: '/api/status', launch: '/api/auth-config' };

// The command line each kind runs: launch mode is the program with no command.
const COMMAND = { mobile: ['mobile-app'], web: ['serve'], launch: [] };

// Launch mode is the organiser's own computer: it opens the browser, shows a
// tray icon and keeps its files under the user's home folder. In the harness
// it must do none of that to the person running it. SSH_CONNECTION makes the
// session headless (launcher.DetectDisplay: no browser, no tray, no folder
// window), and HOME points at the throwaway data dir, so the remembered
// folders, the launch log and the suggested new folder all land there. The
// XDG overrides are dropped so HOME decides on Linux too, and the locked-mode
// settings, which a launch only reports as ignored, are dropped so the folder
// page does not show that notice.
const LAUNCH_ENV_DROPPED = [
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'LOCK_PASSWORD', 'TOURNAMENT_PASSWORD_HASH',
  'TOURNAMENT_DATA_DIR', 'BIND_ADDRESS',
];
function launchEnv(base, dataDir) {
  const env = { ...base, HOME: dataDir, SSH_CONNECTION: 'docs-capture 0 localhost 0' };
  for (const name of LAUNCH_ENV_DROPPED) delete env[name];
  return env;
}

// Has the child gone? Both halves matter: a process killed by a SIGNAL reports
// a null exitCode, so testing exitCode alone reads a dead server as still
// starting and polls the full 30 seconds before blaming the readiness probe.
const exited = (child) => child.exitCode !== null || child.signalCode !== null;

async function waitForHealth(base, child, readyPath, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited(child)) {
      throw new Error('server exited early '
        + `(${child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode}`})`);
    }
    try {
      const res = await fetch(base + readyPath);
      if (res.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not answer ${readyPath} within ${timeoutMs}ms at ${base}`);
}

// SIGINT and SIGTERM do not run an 'exit' listener when the process has no
// handler for them: the default action ends it at once. While a server is
// running, one module-level handler per signal runs every live server's
// cleanup and exits with the conventional code (128 + signal number). It is
// installed only when nothing else listens for that signal, so a runner that
// handles its own signals (a Playwright worker) is not disturbed, and it is
// removed when the last server stops.
const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 };
const liveCleanups = new Set();
const signalHandlers = new Map();
function armSignals() {
  for (const [signal, code] of Object.entries(SIGNAL_EXIT)) {
    if (signalHandlers.has(signal) || process.listenerCount(signal) > 0) continue;
    const handler = () => {
      for (const cleanup of [...liveCleanups]) cleanup();
      process.exit(code);
    };
    signalHandlers.set(signal, handler);
    process.on(signal, handler);
  }
}
function disarmSignals() {
  if (liveCleanups.size > 0) return;
  for (const [signal, handler] of signalHandlers) process.off(signal, handler);
  signalHandlers.clear();
}

// start("mobile" | "web" | "launch", { args, env }?) -> { base, dataDir, stop() }
// `args` (extra command-line arguments after the command) and `env` (extra
// environment, applied last) are optional and default to none, so a caller
// that passes neither starts exactly the server it always did. The e2e harness
// uses them to start a locked-mode server (--lock-password and
// TOURNAMENT_PASSWORD_HASH).
// Every server starts with the update check off: it would ask GitHub, and its
// notice would appear on every organiser page a capture or a journey opens. A
// recipe about that notice turns it on with env { NO_UPDATE_CHECK: 'false' } and
// points UPDATE_CHECK_URL at a server of its own (lib/fake_releases.mjs).
export async function start(kind, { args = [], env = {} } = {}) {
  if (!fs.existsSync(BIN)) {
    throw new Error(`missing ${BIN} - run "make go/build" first`);
  }
  const readyPath = READY_PATH[kind];
  if (!readyPath) {
    throw new Error(`unknown server kind "${kind}" - a recipe's server must be 'mobile', 'web' or 'launch'`);
  }
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-shots-'));
  // --folder defaults from TOURNAMENT_DATA_DIR (cmd/mobile_app.go), so the env
  // var alone is enough and works for both commands. `serve` keeps no state.
  // Launch mode reads no folder from the environment: dataDir is its home.
  const baseEnv = { ...process.env, PORT: String(port), TOURNAMENT_DATA_DIR: dataDir, NO_UPDATE_CHECK: '1' };
  const child = spawn(BIN, [...COMMAND[kind], ...args], {
    env: { ...(kind === 'launch' ? launchEnv(baseEnv, dataDir) : baseEnv), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Only the startup failure path reads this, so keep a bounded tail rather
  // than every byte the server writes for the life of the family (measured at
  // 124 KB for one seed).
  const log = [];
  const keep = (b) => {
    log.push(b.toString());
    if (log.length > 50) log.shift();
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);

  // A worker or runner that exits without reaching stop() (an uncaught error,
  // process.exit) must not leave the server running or its data folder behind.
  // A synchronous 'exit' listener is the only thing that still runs then. A
  // SIGINT or SIGTERM reaches it through armSignals() above. A SIGKILL runs
  // nothing, and no hook can cover it.
  const removeData = () => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const onExit = () => {
    if (!exited(child)) child.kill('SIGKILL');
    try {
      removeData();
    } catch {
      // the process is going away; nothing left to report to
    }
  };
  process.on('exit', onExit);
  liveCleanups.add(onExit);
  armSignals();

  const base = `http://localhost:${port}`;
  try {
    await waitForHealth(base, child, readyPath);
    // A health answer is only ours if our child is still alive: when another
    // process took the port between freePort() and the bind, this child exits
    // with a bind error and the answer came from the other server. A short
    // settle, then the check.
    await new Promise((r) => setTimeout(r, 250));
    if (exited(child)) {
      throw new Error(`server exited right after answering ${readyPath} `
        + `(${child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode}`}); `
        + `the answer may have come from another process on port ${port}`);
    }
  } catch (err) {
    process.off('exit', onExit);
    liveCleanups.delete(onExit);
    disarmSignals();
    child.kill('SIGKILL');
    // stop() is never handed out on this path, so the data dir it would have
    // removed is removed here.
    removeData();
    // A launch that finds a Bracket Creator already answering on a port from
    // 8080 to 8099 (a development server, say) goes there and exits 0.
    const hint = kind === 'launch' && child.exitCode === 0
      ? ' - launch mode found another Bracket Creator on this computer (ports 8080 to 8099) and went there; stop it and run again'
      : '';
    throw new Error(`${err.message}${hint}\n--- server output ---\n${log.join('')}`);
  }

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off('exit', onExit);
    liveCleanups.delete(onExit);
    disarmSignals();
    if (!exited(child)) {
      const gone = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      // The binary shuts SSE down gracefully; give it a moment before insisting.
      const timer = { id: null };
      const graceful = await Promise.race([
        gone.then(() => true),
        new Promise((r) => { timer.id = setTimeout(() => r(false), 3000); }),
      ]);
      clearTimeout(timer.id);
      if (!graceful) {
        child.kill('SIGKILL');
        await gone;
      }
    }
    removeData();
  };

  return { base, dataDir, stop, logTail: () => log.join('') };
}

export { REPO, BIN };
