// D-Bus object, exported on gnome-shell's own session-bus connection.

import Gio from 'gi://Gio';

import {OBJECT_PATH, STASH_IFACE} from './iface.js';

export class StashService {
    /** @param {{toggle(): void}} backend */
    constructor(backend) {
        this._backend = backend;
        this._impl = Gio.DBusExportedObject.wrapJSObject(STASH_IFACE, {
            Toggle: () => this._backend?.toggle(),
        });
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
    }

    destroy() {
        this._impl?.unexport();
        this._impl = null;
        this._backend = null;
    }
}
