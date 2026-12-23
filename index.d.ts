import { EventEmitter } from 'events';

export interface ProcessInfo {
  processName: string;
}

export interface BrowserTabData {
  url: string;
  title: string;
}

export interface BrowserTab {
  status: 'pending' | 'success' | 'failed' | 'unsupported';
  data?: BrowserTabData;
}

export interface WindowInfo {
  windowId: number;
  windowTitle: string;
  process: ProcessInfo;
  browserTab: BrowserTab;
}

export declare const TabStatus: {
  readonly Pending: 'pending';
  readonly Success: 'success';
  readonly Failed: 'failed';
  readonly Unsupported: 'unsupported';
};

export declare class ActiveWindowsClient extends EventEmitter {
  constructor();

  /**
   * Start watching the active (focused) window.
   * Emits a 'window' event each time focus changes.
   */
  start(intervalMs?: number): this;

  /** Stop watching. */
  stop(): this;

  /** Returns the currently focused window, or null if nothing is focused. */
  getActiveWindow(): WindowInfo | null;

  /** Returns all open windows. Prefer getActiveWindow() for activity tracking. */
  getOpenWindows(): WindowInfo[];

  readonly version: string;

  on(event: 'window', listener: (window: WindowInfo | null) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  on(event: string, listener: (...args: unknown[]) => void): this;
}

/**
 * @deprecated Use {@link ActiveWindowsClient} instead.
 * ActiveWindowsProvider is a legacy API retained for backwards compatibility
 * and may be removed in a future major version.
 */
export declare class ActiveWindowsProvider {
  constructor();
  getOpenWindows(): WindowInfo[];
}

/** Returns true if the process has been granted Accessibility access (macOS only). */
export declare function isAccessibilityGranted(): boolean;

/** Returns true if Screen Recording permission has been granted (macOS only). */
export declare function isScreenRecordingGranted(): boolean;

/**
 * Requests Screen Recording permission from the OS (macOS only).
 * Shows the system dialog if not yet granted. Returns true if permission
 * is currently granted after the request. No-op and returns true on other platforms.
 * Call this before using window enumeration rather than relying on it being
 * triggered implicitly.
 */
export declare function requestScreenCaptureAccess(): boolean;

/**
 * Where window info comes from. Linux: `'x11'` and `'gnome-shell'` track every
 * app; `'xwayland'` means a Wayland session without the GNOME extension, so
 * only X11 apps (e.g. VS Code) are seen — call {@link setupLinux}.
 */
export declare function getWindowBackend():
  'win32' | 'macos' | 'x11' | 'gnome-shell' | 'xwayland' | 'none' | 'unknown';

export interface LinuxSetupStatus {
  sessionType: 'wayland' | 'x11' | 'unknown';
  desktop: string;
  gnomeShellVersion: string | null;
  backend: ReturnType<typeof getWindowBackend>;
  /** Every app is tracked (X11 session, or Wayland with the extension running). */
  fullySupported: boolean;
  /** GNOME on Wayland — the shell extension is needed to see native Wayland apps. */
  extensionRequired: boolean;
  extensionInstalled: boolean;
  extensionEnabled: boolean;
  extensionActive: boolean;
  /** GNOME's "disable all user extensions" switch is on; it blocks ours too. */
  userExtensionsDisabled: boolean;
  /** Installed and enabled but not loaded yet — the user must log out and back in once. */
  needsRelogin: boolean;
  /** Desktop accessibility is on, so browser URLs can be read. */
  accessibilityEnabled: boolean;
  /** Chrome-family launchers (desktop file IDs) patched by `chromeAccessibility: true`. */
  browserLaunchersPatched: string[];
  /** With `chromeAccessibility: true`: browsers still running without the flag. Empty otherwise. */
  browsersNeedingRestart: string[];
}

/** Linux only: how window tracking is set up. Returns null on other platforms. */
export declare function getLinuxSetupStatus(): LinuxSetupStatus | null;

/**
 * Linux only: installs and enables the GNOME Shell extension when the session
 * needs it (GNOME on Wayland), turns on desktop accessibility for browser URLs
 * (unless `accessibility: false`). Chrome-family browsers need no launch flag;
 * `chromeAccessibility: true` adds one to their launchers anyway, for Chromium
 * versions that can't switch accessibility on at runtime (false, the default,
 * removes those launcher changes). Safe to call on every start.
 * Returns null on other platforms.
 */
export declare function setupLinux(
  options?: { accessibility?: boolean; chromeAccessibility?: boolean },
): LinuxSetupStatus | null;

/** Version string of the JS bridge layer. */
export declare const SDK_VERSION: string;
