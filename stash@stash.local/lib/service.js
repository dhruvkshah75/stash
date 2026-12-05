// Session-bus interface the popup talks to. Exported on gnome-shell's own
// connection under org.gnome.Shell, so no extra bus name is needed.

import Gio from 'gi://Gio';

import {OBJECT_PATH, STASH_IFACE} from './iface.js';

export class StashService {
    /**
     * @param {object} backend object implementing list/getText/select/remove/
     *   clear/addUris/addText/addImage
     */
    constructor(backend) {
        this._backend = backend;
        this._impl = Gio.DBusExportedObject.wrapJSObject(STASH_IFACE, this);
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
    }

    List() {
        return JSON.stringify(this._backend.list());
    }

    GetText(id) {
        return this._backend.getText(id);
    }

    Select(id) {
        return this._backend.select(id);
    }

    Remove(id) {
        this._backend.remove(id);
    }

    Clear() {
        this._backend.clear();
    }

    AddUris(uris) {
        this._backend.addUris(uris);
    }

    AddText(text) {
        this._backend.addText(text);
    }

    AddImage(path) {
        this._backend.addImage(path);
    }

    Toggle() {
        this._backend.toggle();
    }

    emitChanged() {
        this._impl.emit_signal('Changed', null);
    }

    destroy() {
        this._impl.unexport();
        this._impl = null;
        this._backend = null;
    }
}
