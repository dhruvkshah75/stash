// Development-only test hooks. Loaded just when gnome-shell runs with
// STASH_DEBUG=1 (the nested test shell), and left out of the packaged
// extension by `make pack`.

import Gio from 'gi://Gio';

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
        });
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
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
