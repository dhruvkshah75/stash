// Makes the shell the clipboard owner for a history entry, so a plain Ctrl+V
// in any app pastes it. The shell (not the popup process) owns it, so the
// content stays available after the popup exits.
//
// GJS cannot implement Meta.SelectionSource's async read vfunc, so each source
// offers a single mimetype. That is enough for text and images; files need
// several formats and are owned by the popup instead (see popup/window.js).

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;

export class ClipboardWriter {
    constructor() {
        this._selection = global.display.get_selection();
        this._source = null;
    }

    isOwnSource(source) {
        return source !== null && source === this._source;
    }

    setText(text) {
        this.setBytes('text/plain;charset=utf-8', new GLib.Bytes(new TextEncoder().encode(text)));
    }

    setBytes(mime, bytes) {
        const source = Meta.SelectionSourceMemory.new(mime, bytes);
        this._source = source;
        this._selection.set_owner(CLIPBOARD, source);
    }

    destroy() {
        // Leave whatever is on the clipboard there; just forget our handle.
        this._source = null;
    }
}
