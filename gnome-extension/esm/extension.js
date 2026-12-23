// WindowScope GNOME Shell extension — GNOME 45+ (ES module format).
//
// On Wayland, GNOME does not let other processes see which window is focused,
// so the SDK asks this extension over D-Bus instead. Keep the logic in sync
// with ../legacy/extension.js (GNOME 3.36–44), which differs only in its
// module boilerplate.

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const BUS_NAME = 'is.legion.WindowScope';
const OBJECT_PATH = '/is/legion/WindowScope';
const API_VERSION = 1;

const IFACE_XML = `
<node>
  <interface name="is.legion.WindowScope">
    <method name="GetVersion">
      <arg type="u" name="version" direction="out"/>
    </method>
    <method name="GetActiveWindow">
      <arg type="u" name="windowId" direction="out"/>
      <arg type="u" name="pid" direction="out"/>
      <arg type="s" name="title" direction="out"/>
      <arg type="s" name="wmClass" direction="out"/>
      <arg type="s" name="appId" direction="out"/>
    </method>
    <method name="ListWindows">
      <arg type="a(uusss)" name="windows" direction="out"/>
    </method>
  </interface>
</node>`;

const LISTED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
];

// (windowId, pid, title, wmClass, appId). windowId 0 means "no window".
function describe(w) {
    if (!w)
        return [0, 0, '', '', ''];
    return [
        w.get_stable_sequence(),
        Math.max(0, w.get_pid() || 0),
        w.get_title() || '',
        w.get_wm_class() || '',
        w.get_sandboxed_app_id() || '',
    ];
}

class WindowScopeService {
    GetVersion() {
        return API_VERSION;
    }

    GetActiveWindow() {
        return describe(global.display.focus_window);
    }

    // Bottom-to-top stacking order, like _NET_CLIENT_LIST_STACKING on X11.
    ListWindows() {
        const windows = global.get_window_actors()
            .map(a => a.meta_window)
            .filter(w => w && !w.is_skip_taskbar() && LISTED_TYPES.includes(w.get_window_type()));
        return global.display.sort_windows_by_stacking(windows).map(describe);
    }
}

export default class WindowScopeExtension extends Extension {
    enable() {
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE_XML, new WindowScopeService());
        this._dbus.export(Gio.DBus.session, OBJECT_PATH);
        this._nameId = Gio.bus_own_name_on_connection(
            Gio.DBus.session, BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    disable() {
        Gio.bus_unown_name(this._nameId);
        this._dbus.unexport();
        this._dbus = null;
    }
}
