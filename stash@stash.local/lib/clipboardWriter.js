// Makes the shell the clipboard owner for a history entry, so a plain Ctrl+V
// in any app pastes it.
//
// A source can carry only one mimetype (GJS cannot implement the async read
// vfunc of Meta.SelectionSource). Text and images need just one. Copied files
// do not: Nautilus wants a file copy, a terminal wants a path, a browser wants
// a file reference. So for files the format is chosen for the focused app and
// re-chosen whenever focus moves to another app until the clipboard changes.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

import {filesPayload} from './formats.js';
import {guard} from './safe.js';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;
const enc = s => new GLib.Bytes(new TextEncoder().encode(s));

export class ClipboardWriter {
    constructor() {
        this._selection = global.display.get_selection();
        this._source = null;
        this._files = null;
        this._filesKind = null;
        this._focusId = 0;
    }

    isOwnSource(source) {
        return source !== null && source === this._source;
    }

    setText(text) {
        this._stopFiles();
        this._own('text/plain;charset=utf-8', enc(text));
    }

    setImage(mime, bytes) {
        this._stopFiles();
        this._own(mime, bytes);
    }

    setFiles(uris) {
        this._stopFiles();
        this._files = uris;
        this._applyFiles();
        this._focusId = global.display.connect('notify::focus-window',
            guard('focus change', () => this._applyFiles()));
    }

    /** Another app took the clipboard: stop following focus. */
    release() {
        this._stopFiles();
        this._source = null;
    }

    destroy() {
        this.release();
    }

    _applyFiles() {
        if (!this._files)
            return;
        const win = global.display.focus_window;
        if (!win && this._filesKind)
            return; // nothing focused (e.g. overview): keep the current format
        const payload = filesPayload(this._files, windowIds(win),
            uri => Gio.File.new_for_uri(uri).get_path());
        if (payload.kind === this._filesKind)
            return;
        this._filesKind = payload.kind;
        this._own(payload.mime, enc(payload.data));
    }

    _stopFiles() {
        if (this._focusId)
            global.display.disconnect(this._focusId);
        this._focusId = 0;
        this._files = null;
        this._filesKind = null;
    }

    _own(mime, bytes) {
        const source = Meta.SelectionSourceMemory.new(mime, bytes);
        this._source = source;
        this._selection.set_owner(CLIPBOARD, source);
    }
}

function windowIds(win) {
    if (!win)
        return [];
    const ids = [];
    for (const getter of ['get_wm_class', 'get_wm_class_instance', 'get_gtk_application_id', 'get_sandboxed_app_id']) {
        try {
            ids.push(win[getter]?.() ?? '');
        } catch {}
    }
    return ids;
}
