const path = require('path');
const fs = require('fs');
const net = require('net');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { getInstallDir, getInstalledBinaryPath, isNonEmptyFile } = require('./slp-setup');
const { isSandboxed } = require('./build-mode');

// Every /health call is bounded. A refused connection answers instantly, but a
// socket that accepts and then says nothing — a half-dead service, or an
// unrelated process squatting on the port — leaves a bare fetch hanging
// forever, and startup waits on this before it can show anything.
const HEALTH_TIMEOUT_MS = 1500;

// How long a SIGTERM'd service gets to exit before it is killed outright.
const STOP_GRACE_MS = 4000;

let serviceHealthy = false;
let serviceProcess = null;
// The port this session's SLP was started on; null while none is running.
let currentPort = null;
// The start in flight, so concurrent callers share one instead of each killing
// the other's freshly spawned server.
let startInFlight = null;
// Called with { port, baseUrl } each time a start comes up healthy.
const startedListeners = [];
let startedByApp = false;
let libraryCwd = null;

// Dev only: use the SLP server already running from a terminal (`make
// run-debug` in the smartloop repo) instead of starting the staged one. It is
// found through the server.port it writes, and never stopped or replaced from
// here; packaged builds always start their own.
const ATTACH = process.env.NODE_ENV === 'development' && process.env.SLP_ATTACH === '1';

function isAttachMode() {
  return ATTACH;
}

/** Point this session at the terminal's server; whether it answers. */
async function attachToRunning() {
  currentPort = readLocalServicePort();
  if (!currentPort || !(await checkHealth())) {
    console.error('[SLP] SLP_ATTACH=1 but no server answers at ~/.smartloop/server.port — start one with `make run-debug`');
    serviceHealthy = false;
    currentPort = null;
    return false;
  }
  console.log('[SLP] Attached to the running server on port', currentPort);
  const info = { port: currentPort, baseUrl: getLocalBaseUrl() };
  for (const listener of startedListeners) {
    try { listener(info); } catch (err) { console.warn('[SLP] start listener failed:', err.message); }
  }
  return true;
}

function getSlpDir() {
  return getInstallDir();
}

/**
 * Environment for spawning the SLP binary. SLP resolves its home/data dir from
 * the SLP_HOME env var (see smartloop/config/app_settings.py home_dir),
 * defaulting to ~/.smartloop. Setting it explicitly makes state (server.port,
 * server.log, config, models, workspaces, conversations) land in whatever
 * getSlpDir() points at (slpHomeDir in build-mode.js): ~/.smartloop under the
 * real home, or the app's container in the sandboxed MAS build. SLP defaults its API
 * host to 0.0.0.0; in the bundled/sandboxed build bind loopback only.
 */
function slpEnv() {
  const env = { ...process.env, SLP_HOME: getSlpDir() };
  if (isSandboxed()) env.SLP_API_HOST = '127.0.0.1';
  return env;
}

function getSlpBinaryPath() {
  return getInstalledBinaryPath();
}

function ensureSlpDir() {
  fs.mkdirSync(getSlpDir(), { recursive: true });
}

function getLogPath() {
  return path.join(getSlpDir(), 'server.log');
}

/** Append a start/exit/stop line to server.log; never throws. */
function appendLogMarker(line) {
  try {
    fs.appendFileSync(getLogPath(), line);
  } catch { /* logging must not break start/stop */ }
}

function getPortFilePath() {
  return path.join(getSlpDir(), 'server.port');
}

function getPidFilePath() {
  return path.join(getSlpDir(), 'server.pid');
}

/** Record the running server's port and pid so other tools (and the next launch) can find it. */
function writeRunFiles(pid, port) {
  try {
    fs.writeFileSync(getPortFilePath(), `${port}\n`);
    fs.writeFileSync(getPidFilePath(), `${pid}\n`);
  } catch (err) {
    console.warn('[SLP] Could not write server.port / server.pid:', err.message);
  }
}

function readPidFile() {
  try {
    const pid = parseInt(fs.readFileSync(getPidFilePath(), 'utf-8').trim(), 10);
    return pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function removeRunFiles() {
  for (const file of [getPidFilePath(), getPortFilePath()]) {
    try { fs.rmSync(file, { force: true }); } catch { /* already gone */ }
  }
}

/** A free loopback port from the OS, or SLP_PORT when set (for debugging). */
function chooseServicePort() {
  const fixed = parseInt(process.env.SLP_PORT || '', 10);
  if (fixed > 0) return Promise.resolve(fixed);
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return err.code === 'EPERM';
  }
}

/**
 * Pids of every SLP server process on the machine — the agent and the
 * per-project workers it forks — or null when the process list can't be read
 * (the sandboxed MAS build may not run ps).
 */
function listSlpServerPids() {
  // The App Sandbox refuses to exec ps / tasklist (spawn EPERM), so the MAS
  // build goes straight to the recorded-pid fallback in stopStrayServices().
  if (isSandboxed()) return Promise.resolve(null);
  // Node throws some spawn errors (EPERM among them) synchronously instead of
  // handing them to the callback. Without this guard the throw rejects
  // startService() and the splash closes before SLP is ever launched.
  return new Promise((resolve) => {
    try {
      listSlpServerPidsInto(resolve);
    } catch (err) {
      console.warn('[SLP] Could not list processes:', err.message);
      resolve(null);
    }
  });
}

function listSlpServerPidsInto(resolve) {
  if (process.platform === 'win32') {
    execFile('tasklist', ['/FI', 'IMAGENAME eq slp.exe', '/FO', 'CSV', '/NH'], { windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      const pids = [];
      for (const line of out.split(/\r?\n/)) {
        const cols = line.split('","').map((c) => c.replace(/"/g, ''));
        if (cols.length > 1 && cols[0].toLowerCase() === 'slp.exe') pids.push(parseInt(cols[1], 10));
      }
      resolve(pids.filter((pid) => pid > 0));
    });
    return;
  }
  // Match on the executable itself (comm), not anywhere in the command line:
  // a shell or editor whose arguments merely mention an SLP path must not be
  // touched. comm is the full path on macOS and the bare name on Linux.
  execFile('ps', ['-axo', 'pid=,comm='], (err, comms) => {
    if (err) return resolve(null);
    const slpPids = new Set();
    for (const line of comms.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (m && path.basename(m[2]) === 'slp') slpPids.add(parseInt(m[1], 10));
    }
    if (!slpPids.size) return resolve([]);
    // Of those, only servers: the agent and its project workers, not a CLI
    // call such as `slp agent stop` or a version check.
    try {
      listServerArgs(slpPids, resolve);
    } catch (err2) {
      console.warn('[SLP] Could not list processes:', err2.message);
      resolve(null);
    }
  });
}

function listServerArgs(slpPids, resolve) {
  execFile('ps', ['-axo', 'pid=,args='], (err2, args) => {
    if (err2) return resolve(null);
    const pids = [];
    for (const line of args.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (!m) continue;
      const pid = parseInt(m[1], 10);
      if (slpPids.has(pid) && pid !== process.pid && / (agent start|-m smartloop\.api\.)/.test(m[2])) pids.push(pid);
    }
    resolve(pids);
  });
}

/** SIGTERM the pids, then SIGKILL whatever outlives the grace period. */
async function killPids(pids) {
  for (const pid of pids) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* gone, or not ours to signal */ }
  }
  const deadline = Date.now() + STOP_GRACE_MS;
  while (Date.now() < deadline && pids.some(isAlive)) {
    await new Promise((r) => setTimeout(r, 200));
  }
  for (const pid of pids.filter(isAlive)) {
    console.warn(`[SLP] pid ${pid} ignored SIGTERM — killing it`);
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
}

/**
 * Stop every SLP server already running before this session starts its own.
 *
 * An SLP outlives the app that spawned it whenever that app dies without
 * stopping it (a crash, a force-quit, an update relaunch). Adopting such an
 * orphan was the bug: it carried a dead stdout pipe, so its first print —
 * download progress in /v1/init — failed with EPIPE and every model download
 * answered 500 "failed printing to stdout: Broken pipe". It could also be a
 * framework version this app no longer ships. Nothing is adopted now: each
 * session stops whatever is there and starts its own on a fresh port.
 *
 * Returns false when nothing could be enumerated or signalled.
 */
async function stopStrayServices() {
  const listed = await listSlpServerPids();
  const recorded = readPidFile();
  let pids;
  if (listed) {
    pids = listed;
  } else {
    // No process list: fall back to the pid we recorded last time.
    pids = recorded && isAlive(recorded) ? [recorded] : [];
  }
  if (pids.length) {
    console.log('[SLP] Stopping existing SLP process(es):', pids.join(', '));
    await killPids(pids);
  }
  removeRunFiles();
  return listed !== null || pids.length > 0;
}

function readLocalServicePort() {
  try {
    const portFile = getPortFilePath();
    const portStr = fs.readFileSync(portFile, 'utf-8').trim();
    const port = parseInt(portStr, 10);
    if (!isNaN(port) && port > 0) {
      console.log('[SLP] Local service port:', port);
      return port;
    }
  } catch {
    // Port file may not exist yet
  }
  return null;
}

// Base URL for the local SLP API, or null until the service is confirmed
// healthy. Callers treat null as "not ready" and skip the request. The port is
// chosen fresh on every start, so read it here each time rather than caching.
function getLocalBaseUrl() {
  if (!serviceHealthy || !currentPort) return null;
  return `http://localhost:${currentPort}`;
}

// Whether the local service has been confirmed healthy via a passing /health.
function isServiceReady() {
  return serviceHealthy;
}

/** The port this session's SLP runs on, or null when none is running. */
function getPort() {
  return currentPort;
}

function getCwd() {
  return libraryCwd;
}

/** GET /health on a port, giving up rather than hanging. Throws like fetch. */
function fetchHealth(port) {
  return fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
}

/**
 * Check if the SLP service is running and healthy.
 * Marks the service ready if healthy.
 * @returns {Promise<boolean>}
 */
async function checkHealth() {
  if (!currentPort) return false;
  try {
    const res = await fetchHealth(currentPort);
    if (res.ok) {
      serviceHealthy = true;
      try {
        const health = await res.json();
        if (health?.cwd) libraryCwd = health.cwd;
      } catch { /* health response not JSON or no cwd */ }
      return true;
    }
  } catch {
    // Not responding
  }
  return false;
}

/**
 * Start this session's SLP server on a fresh port. Any SLP already running —
 * an orphan from a session that died, or another install's — is stopped first
 * (see stopStrayServices); a server this session already started is reused.
 * @returns {Promise<boolean>}
 */
function startService() {
  if (!startInFlight) {
    startInFlight = startServiceOnce().finally(() => { startInFlight = null; });
  }
  return startInFlight;
}

async function startServiceOnce() {
  // Re-read each time, so a terminal server restarted on another port is found.
  if (ATTACH) return attachToRunning();

  const slpBinary = getSlpBinaryPath();

  if (!isNonEmptyFile(slpBinary)) {
    // A missing or zero-byte binary cannot run — spawning it would exit
    // immediately and leave a stale port. Fail fast so the caller reinstalls
    // (needsInstall() also treats an empty binary as missing).
    console.error('[SLP] Binary missing or empty at:', slpBinary);
    return false;
  }

  ensureSlpDir();

  // Ours and still serving (e.g. a chat retry after a dropped connection):
  // nothing to restart.
  const ours = serviceProcess;
  if (ours && ours.exitCode === null && ours.signalCode === null && await checkHealth()) {
    startedByApp = true;
    return true;
  }

  await stopStrayServices();
  serviceProcess = null;
  serviceHealthy = false;

  let targetPort;
  try {
    targetPort = await chooseServicePort();
  } catch (err) {
    console.error('[SLP] Could not find a free port:', err.message);
    return false;
  }
  currentPort = targetPort;

  console.log('[SLP] Starting agent from:', slpBinary, 'on port', targetPort);

  // SLP writes stdout/stderr straight into the log file, not through a pipe we
  // read: SLP can outlive this process, and a pipe with no reader turns its
  // next print into EPIPE (see stopStrayServices). A file stays writable
  // whether or not Electron is still running.
  const logFile = getLogPath();
  appendLogMarker(`\n--- Service starting at ${new Date().toISOString()} ---\n`);
  console.log('[SLP] Server logs writing to:', logFile);

  let logFd;
  try {
    logFd = fs.openSync(logFile, 'a');
  } catch (err) {
    console.error('[SLP] Cannot open log file:', err.message);
    return false;
  }

  let proc;
  try {
    proc = spawn(slpBinary, ['agent', 'start', '--port', String(targetPort)], {
      env: slpEnv(),
      cwd: getSlpDir(),
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    });
  } finally {
    // The child has its own copy of the descriptor once spawned.
    fs.closeSync(logFd);
  }

  serviceProcess = proc;
  if (proc.pid) writeRunFiles(proc.pid, targetPort);
  let procExited = false;

  proc.on('error', (err) => {
    console.error('[SLP] Process error:', err.message);
    procExited = true;
  });

  proc.on('exit', (code) => {
    procExited = true;
    if (serviceProcess === proc) {
      serviceProcess = null;
      serviceHealthy = false;
      if (readPidFile() === proc.pid) removeRunFiles();
    }
    if (code !== 0) {
      console.error(`[SLP] Process exited with code ${code}`);
    }
    appendLogMarker(`--- Service exited with code ${code} at ${new Date().toISOString()} ---\n`);
  });

  // Poll health endpoint until server is ready (up to 120s)
  // Abort early if the process crashes
  return new Promise((resolve) => {
    let attempts = 0;
    const maxAttempts = 120;
    const pollInterval = setInterval(async () => {
      attempts++;

      // If the process already exited, stop waiting
      if (procExited) {
        clearInterval(pollInterval);
        console.error('[SLP] Service process exited before becoming healthy');
        console.error('[SLP] Check logs at:', getLogPath());
        resolve(false);
        return;
      }

      try {
        const res = await fetchHealth(targetPort);
        if (res.ok) {
          clearInterval(pollInterval);
          serviceHealthy = true;
          startedByApp = true;
          try {
            const health = await res.json();
            if (health?.cwd) libraryCwd = health.cwd;
          } catch { /* no cwd in health */ }
          console.log('[SLP] Service started on port', targetPort);
          resolve(true);
          const info = { port: targetPort, baseUrl: getLocalBaseUrl() };
          for (const listener of startedListeners) {
            try { listener(info); } catch (err) { console.warn('[SLP] start listener failed:', err.message); }
          }
          return;
        }
      } catch {
        // Server not ready yet
      }
      if (attempts >= maxAttempts) {
        clearInterval(pollInterval);
        console.error('[SLP] Timed out waiting for service to start');
        resolve(false);
      }
    }, 1000);
  });
}

/** Resolve true when the process exits within ms, false when it outlasts it. */
function waitForExit(proc, ms) {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      proc.off('exit', onExit);
      resolve(false);
    }, ms);
    proc.once('exit', onExit);
  });
}

/**
 * Ask the SLP CLI to stop whatever is serving. This is the only way to reach a
 * service this process did not start, and it is expensive: the CLI is a second
 * copy of the whole framework, and booting it costs seconds (~6s on macOS,
 * where it's a PyInstaller bundle) purely to deliver a signal. Reserved for the
 * case where there is no child of ours to signal directly.
 */
async function stopViaCli() {
  const slpBinary = getSlpBinaryPath();
  if (!fs.existsSync(slpBinary)) return;
  try {
    await new Promise((resolve, reject) => {
      execFile(slpBinary, ['agent', 'stop'], {
        env: slpEnv(),
        cwd: getSlpDir(),
        timeout: 10000,
        windowsHide: true,
      }, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    console.log('[SLP] Service stopped via CLI');
  } catch (error) {
    console.warn('[SLP] Error stopping service via CLI:', error.message);
  }
}

/**
 * Stop the SLP server.
 *
 * `agent start` does not daemonize — the child we spawned IS the server — so
 * signalling it directly ends it in milliseconds. That matters most at quit:
 * booting the CLI just to say "stop" took longer than the app had left to live,
 * so Electron exited out from under it and the server survived as an orphan
 * holding the port, which the next launch then adopted (blank screen while it
 * waited on a workspace that orphan was never going to build).
 *
 * The CLI remains the fallback for a service we don't own, and the backstop if
 * the port is still answering after our child is gone.
 */
async function stopService() {
  if (ATTACH) {
    console.log('[SLP] Attached to a terminal server — leaving it running');
    serviceHealthy = false;
    currentPort = null;
    return;
  }
  console.log('[SLP] Stopping service...');

  if (serviceProcess && !serviceProcess.killed) {
    const proc = serviceProcess;
    serviceProcess = null;
    try {
      proc.kill('SIGTERM');
      if (await waitForExit(proc, STOP_GRACE_MS)) {
        console.log('[SLP] Service stopped');
      } else {
        console.warn(`[SLP] Service ignored SIGTERM for ${STOP_GRACE_MS}ms — killing it`);
        proc.kill('SIGKILL');
        await waitForExit(proc, 1000);
      }
    } catch (error) {
      console.warn('[SLP] Error stopping the service process:', error.message);
    }

    // Our child is gone but something is still serving — a worker that
    // outlived it. Stop it by pid; the CLI is the fallback when the process
    // list can't be read.
    if (await checkHealth()) {
      console.warn('[SLP] Port still answering after the process exited — stopping what is left');
      if (!(await stopStrayServices())) await stopViaCli();
    }
  } else if (!(await stopStrayServices())) {
    // Nothing of ours to signal and no process list to find it by.
    await stopViaCli();
  }

  appendLogMarker(`--- Service stopped at ${new Date().toISOString()} ---\n`);

  removeRunFiles();
  serviceHealthy = false;
  startedByApp = false;
  currentPort = null;
}

/**
 * Register a callback for every successful start. The port is new each time,
 * so anything holding the base URL (the renderer) needs to hear about restarts.
 */
function onServiceStarted(listener) {
  startedListeners.push(listener);
}

/**
 * Returns true if this app instance owns/started the service.
 */
function isOwnedByApp() {
  return startedByApp;
}

/**
 * GET a JSON body from the running service, or null when it didn't answer with
 * one. Non-2xx is null too: SLP answers an error with a JSON body of its own
 * (`{"detail": ...}`), so parsing that as the result turns "the call failed"
 * into "the service says there is nothing" — a distinction callers act on.
 */
async function getJson(baseUrl, path) {
  try {
    const res = await fetch(`${baseUrl}${path}`);
    if (!res.ok) {
      console.warn(`[SLP] GET ${path} answered ${res.status}`);
      return null;
    }
    return await res.json();
  } catch (error) {
    console.warn(`[SLP] GET ${path} failed:`, error.message);
    return null;
  }
}

/**
 * Load model via API.
 */
async function loadModel(baseUrl) {
  try {
    console.log('[SLP] Loading model...');
    const res = await fetch(`${baseUrl}/v1/models/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'inference' })
    });
    if (res.ok) {
      console.log('[SLP] Model loaded successfully');
      return true;
    }
    console.error('[SLP] Model load failed:', res.status);
    return false;
  } catch (error) {
    console.error('[SLP] Error loading model:', error.message);
    return false;
  }
}

/**
 * Unload model via API.
 */
async function unloadModel() {
  const baseUrl = getLocalBaseUrl();
  if (!baseUrl) return;

  try {
    console.log('[SLP] Unloading model...');
    await fetch(`${baseUrl}/v1/models/unload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    console.log('[SLP] Model unloaded');
  } catch (error) {
    console.warn('[SLP] Error unloading model:', error.message);
  }
}

module.exports = {
  getSlpDir,
  getSlpBinaryPath,
  ensureSlpDir,
  readLocalServicePort,
  getLocalBaseUrl,
  isServiceReady,
  getLogPath,
  getPort,
  getCwd,
  checkHealth,
  getJson,
  startService,
  onServiceStarted,
  stopService,
  isOwnedByApp,
  isAttachMode,
  loadModel,
  unloadModel,
};
