// D-Bus objects, exported on gnome-shell's own session-bus connection.

import Gio from 'gi://Gio';

import {DEBUG_IFACE, OBJECT_PATH, STASH_IFACE} from './iface.js';

export class StashService {
    /**
     * @param {object} backend {toggle(), debugList(), debugState(), debugKeys(), debugType()}
     * @param {boolean} debug also export the test-only interface
     */
    constructor(backend, debug) {
        this._backend = backend;
        this._impl = Gio.DBusExportedObject.wrapJSObject(STASH_IFACE, {
            Toggle: () => this._backend?.toggle(),
        });
        this._impl.export(Gio.DBus.session, OBJECT_PATH);

        this._debug = null;
        if (debug) {
            this._debug = Gio.DBusExportedObject.wrapJSObject(DEBUG_IFACE, {
                List: () => JSON.stringify(this._backend.debugList()),
                State: () => JSON.stringify(this._backend.debugState()),
                Keys: keys => this._backend.debugKeys(keys),
                Type: text => this._backend.debugType(text),
            });
            this._debug.export(Gio.DBus.session, OBJECT_PATH);
        }
    }

    destroy() {
        this._impl?.unexport();
        this._debug?.unexport();
        this._impl = null;
        this._debug = null;
        this._backend = null;
    }
}
