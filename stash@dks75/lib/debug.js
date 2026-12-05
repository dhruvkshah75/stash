// Development-only test hooks. Loaded just when gnome-shell runs with
// STASH_DEBUG=1 (the nested test shell), and left out of the packaged
// extension by `make pack`.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {OBJECT_PATH} from './iface.js';
import {DebugKeyboard} from './debugKeyboard.js';

const DEBUG_IFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.Stash.Debug">
    <method name="List"><arg type="s" direction="out"/></method>
    <method name="State"><arg type="s" direction="out"/></method>
    <!-- accelerators, e.g. ['<Super>c', 'Down', 'Return', '<Control>v'] -->
    <method name="Keys"><arg type="as" direction="in"/></method>
    <method name="Type"><arg type="s" direction="in"/></method>
    <!-- record an entry as if copied: ('text', s) · ('image', png path) · ('files', uri) -->
    <method name="Capture"><arg type="s" direction="in"/><arg type="s" direction="in"/></method>
    <!-- SHA-1 and size of the clipboard's content in the given format -->
    <method name="Clip"><arg type="s" direction="in"/><arg type="s" direction="out"/></method>
    <!-- full-screen PNG of the nested shell, written to the given path -->
    <method name="Shot"><arg type="s" direction="in"/></method>
  </interface>
</node>`;

export class DebugService {
    constructor(ext) {
        this._ext = ext;
        this._keyboard = null;
        this._impl = Gio.DBusExportedObject.wrapJSObject(DEBUG_IFACE, {
            List: () => JSON.stringify(this._ext._history.toJSON()),
            State: () => JSON.stringify(this._state()),
            Keys: keys => this._kbd().keys(keys),
            Type: text => this._kbd().type(text),
            Shot: path => this._shot(path),
            Capture: (kind, value) => this._capture(kind, value),
            ClipAsync: ([mime], invocation) => {
                St.Clipboard.get_default().get_content(St.ClipboardType.CLIPBOARD, mime, (_c, bytes) => {
                    const size = bytes?.get_size() ?? 0;
                    const sha = size ? GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA1, bytes) : '';
                    invocation.return_value(new GLib.Variant('(s)', [`${size} ${sha}`]));
                });
            },
        });
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
    }

    _capture(kind, value) {
        if (kind === 'text')
            this._ext._onCapture({kind, text: value});
        else if (kind === 'files')
            this._ext._onCapture({kind, uris: value.split('\n')});
        else if (kind === 'image')
            this._ext._onCapture({kind, mime: 'image/png', bytes: Gio.File.new_for_path(value).load_bytes(null)[0]});
        else if (kind === 'image-echo') // what Mutter re-publishes when an app quits: in memory, maybe cut short
            this._ext._onCapture({kind: 'image', inMemory: true, mime: 'image/png', bytes: Gio.File.new_for_path(value).load_bytes(null)[0]});
    }

    _shot(path) {
        const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.NONE, null);
        new Shell.Screenshot().screenshot(false, stream, (shooter, res) => {
            try {
                shooter.screenshot_finish(res);
            } finally {
                stream.close(null);
            }
        });
    }

    _kbd() {
        this._keyboard ??= new DebugKeyboard();
        return this._keyboard;
    }

    _state() {
        const popup = this._ext._popup;
        return {
            open: popup?.isOpen ?? false,
            selected: popup?._selected?._stashItem?.id ?? null,
            visible: popup?._visibleRows().map(r => r._stashItem.id) ?? [],
            actionMode: Main.actionMode,
            locked: Main.sessionMode.isLocked,
            iconVisible: this._ext._button?.container.visible ?? false,
            card: popup?.isOpen ? [...popup._card.get_transformed_position(), ...popup._card.get_transformed_size()].map(Math.round) : null,
        };
    }

    destroy() {
        this._impl?.unexport();
        this._impl = null;
        this._keyboard?.destroy();
        this._keyboard = null;
        this._ext = null;
    }
}
