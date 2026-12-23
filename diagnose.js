#!/usr/bin/env node
'use strict';

// Linux diagnostics for window tracking and browser URLs. Run from the
// project that installed the SDK:
//   npx windowscope-diagnose           one-off report → windowscope-report.txt
//   npx windowscope-diagnose --watch   live debug log → windowscope-debug.log
// Both contain window titles and URLs — review before sending.
// The same native debug log is available in any app: WINDOWSCOPE_DEBUG=1 npm start

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

if (process.argv.includes('--watch')) {
  watch();
  return;
}

const sdk = require('./index.js');

// Re-runs this script with WINDOWSCOPE_DEBUG=1 (the native side reads it at
// load time) and copies its output, native logs included, to a file.
function watch() {
  if (process.env.WINDOWSCOPE_DEBUG === '1' && process.argv.includes('--child')) {
    const sdk = require('./index.js');
    const stamp = () => new Date().toISOString().slice(11, 23) + 'Z';
    console.log(`[watch ${stamp()}] backend: ${sdk.getWindowBackend()} — switch apps and browser tabs; Ctrl+C to stop`);
    const client = new sdk.WindowScopeClient();
    let last = '';
    client.on('window', (w) => {
      const line = w
        ? `${w.process.processName} | ${w.windowTitle} | ${w.browserTab.status}` +
          (w.browserTab.data ? ` | ${w.browserTab.data.url}` : '')
        : 'no focused window';
      if (line !== last) console.log(`[watch ${stamp()}] ${line}`);
      last = line;
    });
    client.start(1000);
    return;
  }

  const file = path.resolve('windowscope-debug.log');
  const out = fs.createWriteStream(file);
  const child = spawn(process.execPath, [__filename, '--watch', '--child'], {
    env: { ...process.env, WINDOWSCOPE_DEBUG: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => { process.stdout.write(chunk); out.write(chunk); });
  }
  const stop = () => child.kill('SIGINT');
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  child.on('exit', () => {
    out.end(() => console.log(`\nSaved to ${file} — check it for private titles/URLs before sharing.`));
  });
}

const BROWSER_RE = /firefox|chrom|brave|edge|opera|vivaldi|zen|librewolf|waterfox|floorp/i;
const lines = [];
const findings = [];
const log = (s = '') => lines.push(s);
const finding = (s) => findings.push(s);

function run(cmd, args, timeout = 15000) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    return { error: (err.stderr || err.message || '').toString().trim() };
  }
}

// Lists AT-SPI apps; for browser-like apps, also every text field outside web
// content — that's where the SDK looks for the address bar.
const ATSPI_PROBE = `
import sys, json, re
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
except Exception as e:
    print(json.dumps({'error': str(e)})); sys.exit(0)
browser = re.compile(sys.argv[1], re.I)
SKIP = {Atspi.Role.DOCUMENT_WEB, Atspi.Role.DOCUMENT_FRAME}
apps = []
d = Atspi.get_desktop(0)
for i in range(d.get_child_count()):
    a = d.get_child_at_index(i)
    if a is None:
        continue
    try:
        e = {'name': a.get_name(), 'pid': a.get_process_id(), 'windows': a.get_child_count()}
    except Exception as ex:
        apps.append({'error': str(ex)}); continue
    if browser.search(e['name'] or ''):
        e['frames'], e['textFields'], budget = [], [], [5000]
        def walk(n, depth):
            if n is None or depth > 40 or budget[0] <= 0:
                return
            budget[0] -= 1
            try:
                role = n.get_role()
            except Exception:
                return
            if role in SKIP:
                return
            if role in (Atspi.Role.ENTRY, Atspi.Role.TEXT):
                try:
                    text = Atspi.Text.get_text(n, 0, Atspi.Text.get_character_count(n))
                except Exception:
                    text = None
                e['textFields'].append({'name': n.get_name() or '', 'text': (text or '')[:150]})
            try:
                for k in range(n.get_child_count()):
                    walk(n.get_child_at_index(k), depth + 1)
            except Exception:
                pass
        for j in range(a.get_child_count()):
            w = a.get_child_at_index(j)
            e['frames'].append(w.get_name() if w else None)
            walk(w, 0)
        e['nodesVisited'] = 5000 - budget[0]
    apps.append(e)
print(json.dumps({'apps': apps}))
`;

async function main() {
  log(`WindowScope diagnostics — ${new Date().toISOString()}`);
  log(`SDK ${require('./package.json').version}, node ${process.version}, ${os.platform()} ${os.release()}`);
  if (os.platform() !== 'linux') {
    log('Not Linux — nothing to check.');
    return;
  }

  // ── Environment ──
  log('\n== Environment');
  const env = ['XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'WAYLAND_DISPLAY', 'DISPLAY', 'SNAP_NAME', 'TERM_PROGRAM'];
  env.forEach((k) => log(`${k}=${process.env[k] || ''}`));
  if (process.env.SNAP) {
    finding(`Running inside the "${process.env.SNAP_NAME}" Snap (e.g. VS Code's terminal). Snap browsers ` +
      '(Ubuntu\'s Firefox) refuse URL reads from Snap processes. Start the app from a normal terminal (Ctrl+Alt+T).');
  }

  // ── Setup status ──
  log('\n== Setup status');
  const status = sdk.getLinuxSetupStatus();
  log(JSON.stringify(status, null, 2));
  if (!status.fullySupported) {
    finding(`Window backend is "${status.backend}" — not every app is tracked. Run setupLinux(), then log out and in.`);
  }
  if (status.browsersNeedingRestart.length) {
    finding(`Running without accessibility, so no URLs: ${status.browsersNeedingRestart.join(', ')}. ` +
      'Quit fully and reopen from the dock or app grid' +
      (status.browserLaunchersPatched.length ? '.' : ' after running setupLinux().'));
  }
  if (!status.accessibilityEnabled) {
    finding('Desktop accessibility is off, so browser address bars can\'t be read. Run setupLinux() ' +
      '(or: gsettings set org.gnome.desktop.interface toolkit-accessibility true), then restart the browser.');
  }

  // ── What the SDK sees (wait for URL lookups to settle) ──
  log('\n== Windows seen by the SDK (after 5s)');
  const client = new sdk.WindowScopeClient();
  client.getOpenWindows();
  await new Promise((r) => setTimeout(r, 5000));
  const windows = client.getOpenWindows();
  for (const w of windows) {
    log(`- ${w.process.processName} | ${w.windowTitle} | ${w.browserTab.status}` +
      (w.browserTab.data ? ` | ${w.browserTab.data.url}` : ''));
  }
  const unrecognised = windows.filter((w) => w.browserTab.status === 'unsupported' &&
    BROWSER_RE.test(`${w.process.processName} ${w.windowTitle}`));
  for (const w of unrecognised) {
    finding(`"${w.windowTitle}" looks like a browser, but process "${w.process.processName}" isn't recognised ` +
      'as one. Send this report so it can be added.');
  }
  const browsers = windows.filter((w) => w.browserTab.status !== 'unsupported');
  if (browsers.length === 0 && unrecognised.length === 0) {
    finding('No browser window found. Open the browser on a website and run this again.');
  }

  // ── AT-SPI (accessibility) ──
  log('\n== Accessibility (AT-SPI) — how URLs are read');
  const out = run('python3', ['-c', ATSPI_PROBE, BROWSER_RE.source]);
  let probe = null;
  try { probe = typeof out === 'string' ? JSON.parse(out) : null; } catch { /* reported below */ }
  if (!probe) {
    log(`probe failed: ${JSON.stringify(out)}`);
    finding('Could not run the accessibility check (python3 missing or crashed). ' +
      'Install: sudo apt install python3-gi gir1.2-atspi-2.0');
  } else if (probe.error) {
    log(`error: ${probe.error}`);
    finding('Python accessibility bindings are missing. Install: sudo apt install python3-gi gir1.2-atspi-2.0');
  } else {
    for (const a of probe.apps) log(`- ${JSON.stringify(a)}`);
    const atspiBrowsers = probe.apps.filter((a) => a.textFields);
    const frames = atspiBrowsers.flatMap((a) => a.frames).filter(Boolean);
    for (const w of browsers.filter((b) => b.browserTab.status === 'failed')) {
      finding(`No URL for "${w.windowTitle}". Accessibility window names: ${JSON.stringify(frames)}. ` +
        'If none of them matches this title, send this report.');
    }
    if (browsers.length && atspiBrowsers.length === 0) {
      finding('The browser is not visible to accessibility. Fully close and reopen it (accessibility is only ' +
        'picked up at browser start).');
    }
    for (const a of atspiBrowsers) {
      const urlish = a.textFields.filter((f) => /:\/\/|^[\w-]+(\.[\w-]+)+/.test(f.text));
      if (a.windows > 0 && a.nodesVisited <= a.windows + 1) {
        finding(`${a.name}: windows are visible but empty to accessibility. The SDK switches accessibility on ` +
          'at the first URL lookup; if it stays empty this browser version can\'t do that at runtime — use ' +
          'setupLinux({ chromeAccessibility: true }), then quit the browser fully and reopen it.');
      } else if (urlish.length === 0) {
        finding(`${a.name}: no address bar text found among ${a.textFields.length} text fields. ` +
          'Send this report — the field names show where the URL is.');
      }
    }
  }

  // ── Firefox fallback (session file) ──
  log('\n== Firefox session files (fallback when accessibility fails)');
  const home = process.env.SNAP_REAL_HOME || os.homedir();
  for (const base of ['.mozilla/firefox', 'snap/firefox/common/.mozilla/firefox', '.var/app/org.mozilla.firefox/.mozilla/firefox']) {
    const dir = path.join(home, base);
    if (!fs.existsSync(dir)) { log(`- ${base}: not present`); continue; }
    const profiles = fs.readdirSync(dir).filter((p) =>
      fs.existsSync(path.join(dir, p, 'sessionstore-backups', 'recovery.jsonlz4')));
    log(`- ${base}: profiles with a session file: ${profiles.join(', ') || 'none'}`);
  }

  log('\n== Findings');
  if (findings.length === 0) log('No problems detected.');
  findings.forEach((f, i) => log(`${i + 1}. ${f}`));
}

main()
  .catch((err) => log(`\nDiagnostics crashed: ${err.stack}`))
  .finally(() => {
    const report = lines.join('\n');
    console.log(report);
    const file = path.resolve('windowscope-report.txt');
    try {
      fs.writeFileSync(file, report + '\n');
      console.log(`\nSaved to ${file} — check it for private titles/URLs before sharing.`);
    } catch { /* read-only cwd: the printed report is enough */ }
    process.exit(0);
  });
