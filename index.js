'use strict';

const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const SDK_BRIDGE_VERSION = '1.0.0';

// Cache the native module after the first successful load.
let _native = null;

function loadNative() {
  if (_native) return _native;

  const platform = os.platform(); // 'win32' | 'darwin' | 'linux'
  const arch = os.arch();         // 'x64' | 'arm64'

  const platformMap = {
    'win32-x64': 'win32-x64',
    'win32-ia32': 'win32-ia32',
    'darwin-arm64': 'darwin-arm64',
    'darwin-x64': 'darwin-x64',
    'linux-x64': 'linux-x64',
    'linux-arm64': 'linux-arm64',
  };

  const key = `${platform}-${arch}`;
  const folder = platformMap[key];

  if (!folder) {
    throw new Error(
      `ActiveWindows: Unsupported platform "${key}". ` +
      `Supported: ${Object.keys(platformMap).join(', ')}`
    );
  }

  const binaryPath = path.join(__dirname, 'binaries', folder, 'windowscope.node');

  let native;
  try {
    native = require(binaryPath);
  } catch (err) {
    throw new Error(
      `ActiveWindows: Failed to load native binary for "${key}".\n` +
      `Path: ${binaryPath}\n` +
      `Cause: ${err.message}`
    );
  }

  // Version compatibility check
  const binaryVersion = native.getSdkVersion ? native.getSdkVersion() : '0.0.0';
  const minVersion = native.getMinBinaryVersion ? native.getMinBinaryVersion() : '1.0.0';
  if (!isVersionCompatible(binaryVersion, minVersion)) {
    throw new Error(
      `ActiveWindows: Binary version ${binaryVersion} is incompatible. ` +
      `Minimum required: ${minVersion}.`
    );
  }

  _native = native;
  return native;
}

function isVersionCompatible(version, minVersion) {
  const parse = (v) => v.split('.').map(Number);
  const [mj, mn, mp = 0] = parse(minVersion);
  const [vj, vn, vp = 0] = parse(version);
  // Major versions must match exactly — a different major is a breaking change.
  if (vj !== mj) return false;
  if (vn !== mn) return vn > mn;
  return vp >= mp;
}

// ─── TabStatus constants ──────────────────────────────────────────────────────
const TabStatus = Object.freeze({
  Pending: 'pending',
  Success: 'success',
  Failed: 'failed',
  Unsupported: 'unsupported',
});

// ─── Client ───────────────────────────────────────────────────────────────────

class ActiveWindowsClient extends EventEmitter {
  constructor() {
    super();
    this._native = loadNative();
    this._client = new this._native.WindowScopeClient();
    this._started = false;
  }

  /**
   * Start watching the active (focused) window.
   * Emits a 'window' event each time focus changes, passing the focused
   * WindowInfo object (or null when nothing is focused).
   * @param {number} [intervalMs=1000]
   */
  start(intervalMs = 1000) {
    if (this._started) return this;
    this._started = true;

    this._client.start((windows) => {
      try {
        // The native layer returns a 0-or-1-element array — unwrap to a single value.
        this.emit('window', windows[0] ?? null);
      } catch (err) {
        this.emit('error', err);
      }
    }, intervalMs);

    return this;
  }

  /**
   * Stop watching.
   */
  stop() {
    if (!this._started) return this;
    this._started = false;
    this._client.stop();
    return this;
  }

  /**
   * One-shot: returns the currently focused window, or null if nothing is focused.
   * @returns {WindowInfo|null}
   */
  getActiveWindow() {
    return this._client.getActiveWindow() ?? null;
  }

  /**
   * One-shot: returns all open windows. Use getActiveWindow() for activity tracking.
   * @returns {WindowInfo[]}
   */
  getOpenWindows() {
    return this._client.getOpenWindows();
  }

  get version() {
    return SDK_BRIDGE_VERSION;
  }
}

// ─── Legacy Provider API ──────────────────────────────────────────────────────

/**
 * @deprecated Use {@link ActiveWindowsClient} instead.
 * ActiveWindowsProvider is a legacy API retained for backwards compatibility
 * and may be removed in a future major version.
 */
class ActiveWindowsProvider {
  constructor() {
    this._native = loadNative();
    this._client = new this._native.WindowScopeClient();
  }

  getOpenWindows() {
    return this._client.getOpenWindows();
  }
}

// ─── Linux setup (GNOME on Wayland) ───────────────────────────────────────────
//
// On Wayland, GNOME hides the focused window from other apps. The SDK reads it
// from a small GNOME Shell extension (gnome-extension/) instead. These helpers
// install/enable it and report what is missing. X11 sessions need none of this.

const GNOME_EXTENSION_UUID = 'windowscope@legion.is';

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function gsettingsGet(schema, key) {
  return run('gsettings', ['get', schema, key]);
}

// Parses a GVariant string array as printed by gsettings: "['a', 'b']" or "@as []".
function parseStringArray(value) {
  return value ? [...value.matchAll(/'([^']*)'/g)].map((m) => m[1]) : [];
}

function formatStringArray(items) {
  return `[${items.map((i) => `'${i}'`).join(', ')}]`;
}

function gnomeShellVersion() {
  const m = /GNOME Shell ([\d.]+)/.exec(run('gnome-shell', ['--version']) || '');
  return m ? m[1] : null;
}

// GNOME 45 switched extensions to ES modules; 3.36–44 use the legacy format.
function extensionVariant(version) {
  return Number(version.split('.')[0]) >= 45 ? 'esm' : 'legacy';
}

// Must be the folder the desktop itself reads. Inside a Snap (e.g. a terminal in
// the VS Code Snap) XDG_DATA_HOME points into ~/snap/<app>/, which GNOME never reads.
function dataHome() {
  return (!process.env.SNAP && process.env.XDG_DATA_HOME)
    || path.join(process.env.SNAP_REAL_HOME || os.homedir(), '.local', 'share');
}

function extensionDir() {
  return path.join(dataHome(), 'gnome-shell', 'extensions', GNOME_EXTENSION_UUID);
}

// ─── Chrome-family browsers: accessibility launch flag ───────────────────────
//
// Chromium-based browsers on Linux start with their accessibility tree empty.
// The native lookup switches it on at runtime (the same signal Orca gives), so
// no launch flag is needed. Opt-in fallback for Chromium versions without
// that: setupLinux({ chromeAccessibility: true }) puts a copy of each installed
// browser's launcher, with --force-renderer-accessibility added, in the user's
// applications folder; it overrides the system launcher of the same name, so
// the dock, app grid, default-browser and "open link" launches all get the
// flag. A browser already running needs one restart to pick it up.

const A11Y_FLAG = '--force-renderer-accessibility';
const LAUNCHER_MARKER = 'X-WindowScope-Source';

// Desktop file IDs of Chromium-based browsers: .deb/.rpm, Snap, Flatpak.
const CHROMIUM_LAUNCHERS = [
  'google-chrome.desktop', 'google-chrome-beta.desktop', 'google-chrome-unstable.desktop',
  'chromium.desktop', 'chromium-browser.desktop', 'chromium_chromium.desktop',
  'microsoft-edge.desktop', 'microsoft-edge-beta.desktop', 'microsoft-edge-dev.desktop',
  'brave-browser.desktop', 'brave-browser-beta.desktop', 'brave_brave.desktop',
  'vivaldi-stable.desktop', 'vivaldi.desktop', 'opera.desktop', 'opera_opera.desktop',
  'yandex-browser.desktop',
  'com.google.Chrome.desktop', 'org.chromium.Chromium.desktop', 'com.microsoft.Edge.desktop',
  'com.brave.Browser.desktop', 'com.vivaldi.Vivaldi.desktop', 'com.opera.Opera.desktop',
];

// Main-process binary names, to spot browsers running without the flag.
const CHROMIUM_BINARIES = {
  chrome: 'Chrome/Chromium', chromium: 'Chromium', 'chromium-browser': 'Chromium',
  msedge: 'Edge', brave: 'Brave', 'vivaldi-bin': 'Vivaldi', opera: 'Opera', 'yandex_browser': 'Yandex',
};

function userApplicationsDir() {
  return path.join(dataHome(), 'applications');
}

function systemApplicationsDirs() {
  const dirs = (process.env.XDG_DATA_DIRS || '').split(':').filter(Boolean)
    .concat(['/usr/local/share', '/usr/share', '/var/lib/snapd/desktop',
      '/var/lib/flatpak/exports/share', path.join(dataHome(), 'flatpak', 'exports', 'share')]);
  return [...new Set(dirs.map((d) => path.join(d, 'applications')))]
    .filter((d) => d !== userApplicationsDir());
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// Adds the flag to every Exec= line (main entry and actions like "New Window"),
// before the file/URL placeholder (%U, %u, %F, %f, or Flatpak's @@u) so it's
// passed to the browser and not taken as a URL.
function addA11yFlag(desktopText) {
  return desktopText.split('\n').map((line) => {
    if (!line.startsWith('Exec=') || line.includes(A11Y_FLAG)) return line;
    const m = /\s(@@[a-z]*|%[uUfF])(?=\s|$)/.exec(line);
    return m ? `${line.slice(0, m.index)} ${A11Y_FLAG}${line.slice(m.index)}` : `${line} ${A11Y_FLAG}`;
  }).join('\n');
}

// Writes (enable) or removes (disable) the flagged launcher copies. Returns the
// IDs of launchers that now carry the flag.
function setChromiumLaunchers(enable) {
  const userDir = userApplicationsDir();
  const patched = [];
  for (const id of CHROMIUM_LAUNCHERS) {
    const userFile = path.join(userDir, id);
    const existing = readText(userFile);
    const ours = existing !== null && existing.includes(`\n${LAUNCHER_MARKER}=`);

    if (!enable) {
      if (ours) fs.rmSync(userFile, { force: true });
      continue;
    }

    // The user's own customised launcher: only add the flag, keep the rest.
    if (existing !== null && !ours) {
      const updated = addA11yFlag(existing);
      if (updated !== existing) fs.writeFileSync(userFile, updated);
      patched.push(id);
      continue;
    }

    // Our copy is rebuilt from the system launcher each time, so browser
    // updates (new actions, icons) carry over. Browser uninstalled → drop it.
    const source = systemApplicationsDirs().map((d) => path.join(d, id)).find((f) => fs.existsSync(f));
    if (!source) {
      if (ours) fs.rmSync(userFile, { force: true });
      continue;
    }
    const text = addA11yFlag(readText(source))
      .replace('[Desktop Entry]', `[Desktop Entry]\n${LAUNCHER_MARKER}=${source}`);
    if (text !== existing) {
      fs.mkdirSync(userDir, { recursive: true });
      fs.writeFileSync(userFile, text);
    }
    patched.push(id);
  }
  return patched;
}

function patchedChromiumLaunchers() {
  return CHROMIUM_LAUNCHERS.filter((id) => (readText(path.join(userApplicationsDir(), id)) || '').includes(A11Y_FLAG));
}

// A process's arguments. Chromium rewrites its own /proc cmdline into a single
// space-separated string, so split that form on spaces.
function procArgs(pid) {
  const args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
  return args.length === 1 ? args[0].split(' ').filter(Boolean) : args;
}

// Chrome-family browsers of this user whose main process lacks the flag —
// they must be restarted (fully, including any background mode) once.
function chromiumNeedingRestart() {
  const names = new Set();
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)); } catch { return []; }
  for (const pid of pids) {
    try {
      if (process.getuid && fs.statSync(`/proc/${pid}`).uid !== process.getuid()) continue;
      const args = procArgs(pid);
      const name = CHROMIUM_BINARIES[path.basename(args[0] || '')];
      // Renderer/GPU/utility children carry --type=; only the main process counts.
      if (name && !args.some((a) => a.startsWith('--type=')) && !args.includes(A11Y_FLAG)) names.add(name);
    } catch { /* process exited */ }
  }
  return [...names];
}

function isWaylandSession() {
  return process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY;
}

function isGnome() {
  return /GNOME/i.test(process.env.XDG_CURRENT_DESKTOP || '') || gnomeShellVersion() !== null;
}

/**
 * Linux only: reports how window tracking is set up. Returns null elsewhere.
 */
function getLinuxSetupStatus() {
  if (os.platform() !== 'linux') return null;

  const backend = getWindowBackend();
  const wayland = isWaylandSession();
  const gnome = isGnome();
  const extensionRequired = wayland && gnome;
  const extensionInstalled = fs.existsSync(path.join(extensionDir(), 'metadata.json'));
  const extensionEnabled = parseStringArray(gsettingsGet('org.gnome.shell', 'enabled-extensions'))
    .includes(GNOME_EXTENSION_UUID);
  const extensionActive = backend === 'gnome-shell';

  return {
    sessionType: wayland ? 'wayland' : (process.env.DISPLAY ? 'x11' : 'unknown'),
    desktop: process.env.XDG_CURRENT_DESKTOP || '',
    gnomeShellVersion: gnomeShellVersion(),
    backend,
    // Every app is tracked: X11 session, or Wayland with the extension running.
    fullySupported: backend === 'x11' || backend === 'gnome-shell',
    extensionRequired,
    extensionInstalled,
    extensionEnabled,
    extensionActive,
    // GNOME's "disable all user extensions" switch — it overrides ours too.
    userExtensionsDisabled: gsettingsGet('org.gnome.shell', 'disable-user-extensions') === 'true',
    // Installed and enabled, but GNOME on Wayland only loads new extensions at login.
    needsRelogin: extensionRequired && extensionInstalled && extensionEnabled && !extensionActive,
    // Browser URLs are read through the accessibility bus (AT-SPI).
    accessibilityEnabled: gsettingsGet('org.gnome.desktop.interface', 'toolkit-accessibility') === 'true',
    // Chrome-family launchers that start the browser with the accessibility flag.
    browserLaunchersPatched: patchedChromiumLaunchers(),
    // With the launcher fallback on: browsers still running without its flag.
    browsersNeedingRestart: patchedChromiumLaunchers().length ? chromiumNeedingRestart() : [],
  };
}

/**
 * Linux only: installs and enables the GNOME Shell extension when the session
 * needs it (GNOME on Wayland), turns on desktop accessibility so browser URLs
 * can be read. Safe to call on every app start — it updates everything in place. Returns
 * the resulting getLinuxSetupStatus().
 *
 * After the first install the user must log out and back in once
 * (`needsRelogin`); GNOME on Wayland can't load new extensions mid-session.
 *
 * @param {{ accessibility?: boolean, chromeAccessibility?: boolean }} [options]
 *   chromeAccessibility: true adds --force-renderer-accessibility to the
 *   Chrome-family browser launchers — only needed for Chromium versions that
 *   can't switch accessibility on at runtime. false (the default) removes
 *   those launcher changes again.
 */
function setupLinux({ accessibility = true, chromeAccessibility = false } = {}) {
  if (os.platform() !== 'linux') return null;

  const version = gnomeShellVersion();
  if (isWaylandSession() && version) {
    const src = path.join(__dirname, 'gnome-extension', extensionVariant(version));
    const dst = extensionDir();
    fs.mkdirSync(dst, { recursive: true });
    // read+write rather than copyFile so this also works from inside an asar.
    for (const name of fs.readdirSync(src)) {
      fs.writeFileSync(path.join(dst, name), fs.readFileSync(path.join(src, name)));
    }

    const enabled = parseStringArray(gsettingsGet('org.gnome.shell', 'enabled-extensions'));
    if (!enabled.includes(GNOME_EXTENSION_UUID)) {
      run('gsettings', ['set', 'org.gnome.shell', 'enabled-extensions',
        formatStringArray([...enabled, GNOME_EXTENSION_UUID])]);
    }
    const disabled = parseStringArray(gsettingsGet('org.gnome.shell', 'disabled-extensions'));
    if (disabled.includes(GNOME_EXTENSION_UUID)) {
      run('gsettings', ['set', 'org.gnome.shell', 'disabled-extensions',
        formatStringArray(disabled.filter((u) => u !== GNOME_EXTENSION_UUID))]);
    }
    // Takes effect immediately only if the shell already knows the extension
    // (e.g. a re-install); otherwise it loads at next login.
    run('gnome-extensions', ['enable', GNOME_EXTENSION_UUID]);
  }

  if (accessibility) {
    run('gsettings', ['set', 'org.gnome.desktop.interface', 'toolkit-accessibility', 'true']);
  }

  try {
    setChromiumLaunchers(chromeAccessibility);
  } catch { /* read-only home: tracking still works, only Chrome-family URLs don't */ }

  return getLinuxSetupStatus();
}

function getWindowBackend() {
  const n = loadNative();
  return n.getWindowBackend ? n.getWindowBackend() : 'unknown';
}

module.exports = {
  ActiveWindowsClient,
  ActiveWindowsProvider,
  TabStatus,
  SDK_VERSION: SDK_BRIDGE_VERSION,
  isAccessibilityGranted: () => {
    const n = loadNative();
    return n.isAccessibilityGranted ? n.isAccessibilityGranted() : false;
  },
  isScreenRecordingGranted: () => {
    const n = loadNative();
    return n.isScreenRecordingGranted ? n.isScreenRecordingGranted() : false;
  },
  requestScreenCaptureAccess: () => {
    const n = loadNative();
    return n.requestScreenCaptureAccess ? n.requestScreenCaptureAccess() : true;
  },
  getWindowBackend,
  getLinuxSetupStatus,
  setupLinux,
};
