// Event-driven clipboard watcher.
//
// No polling: the only wakeup is Meta.Selection::owner-changed, which fires
// once per copy. Only the CLIPBOARD selection is watched (PRIMARY, i.e. every
// text selection for middle-click paste, is ignored), and only the single
// best mimetype is transferred.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

import {parseUriData} from './history.js';
import {guard} from './safe.js';

const CLIPBOARD = Meta.SelectionType.SELECTION_CLIPBOARD;

const FILE_MIMES = ['x-special/gnome-copied-files', 'text/uri-list'];
const TEXT_MIMES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING'];
// Password managers mark secrets this way (KeePassXC, Bitwarden, ...).
const SECRET_MIMES = ['x-kde-passwordManagerHint'];
// Safety ceilings, far above any normal copy. Anything larger is simply not
// kept in history (it is never truncated, and the live clipboard is untouched).
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024; // tmpfs, i.e. RAM
export const MAX_TEXT_BYTES = 32 * 1024 * 1024;  // shell memory

/**
 * @typedef {{kind: 'text', text: string}
 *         | {kind: 'files', uris: string[]}
 *         | {kind: 'image', mime: string, bytes: GLib.Bytes}} Capture
 */

export class ClipboardWatcher {
    /**
     * @param {object} params
     * @param {(capture: Capture|null) => void} params.onCapture null = clipboard holds something we don't store
     * @param {(source: Meta.SelectionSource) => boolean} params.isOwnSource
     * @param {() => void} params.onForeignOwner another app took the clipboard
     */
    constructor({onCapture, isOwnSource, onForeignOwner}) {
        this._onCapture = onCapture;
        this._isOwnSource = isOwnSource;
        this._onForeignOwner = onForeignOwner;
        this._selection = global.display.get_selection();
        this._signalId = 0;
        this._idleId = 0;
        this._pendingSource = null;
        this._cancellable = null;
    }

    enable() {
        this._signalId = this._selection.connect('owner-changed',
            guard('owner-changed', (_sel, type, source) => this._onOwnerChanged(type, source)));
    }

    disable() {
        if (this._signalId)
            this._selection.disconnect(this._signalId);
        this._signalId = 0;
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        this._cancellable?.cancel();
        this._cancellable = null;
        this._pendingSource = null;
    }

    _onOwnerChanged(type, source) {
        if (type !== CLIPBOARD)
            return;
        // Coalesce bursts (some apps re-own the clipboard several times per
        // copy) into one read on the next idle cycle. No timer is left behind.
        this._pendingSource = source;
        if (!this._idleId) {
            this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, guard('clipboard idle', () => {
                this._idleId = 0;
                const source = this._pendingSource;
                this._pendingSource = null;
                this._read(source).catch(e => console.error(`Stash: clipboard read: ${e.message}`));
                return GLib.SOURCE_REMOVE;
            }, GLib.SOURCE_REMOVE));
        }
    }

    async _read(source) {
        // A newer copy supersedes any read still in flight.
        this._cancellable?.cancel();
        if (!source || this._isOwnSource(source))
            return;
        this._onForeignOwner();
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        const mimes = source.get_mimetypes() ?? [];
        if (mimes.some(m => SECRET_MIMES.includes(m)))
            return;

        // Mutter (and shell UI like the screenshot tool) publish in-memory
        // sources; when an app that owned the clipboard quits, Mutter puts up
        // a possibly shortened copy of its content this way.
        const inMemory = source instanceof Meta.SelectionSourceMemory;
        try {
            const capture = await this._extract(mimes, cancellable);
            if (capture)
                capture.inMemory = inMemory;
            if (!cancellable.is_cancelled() && this._signalId)
                this._onCapture(capture);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`Stash: clipboard read failed: ${e.message}`);
        }
    }

    async _extract(mimes, cancellable) {
        // 1. Copied files (Nautilus etc.) → keep references only.
        for (const mime of FILE_MIMES) {
            if (!mimes.includes(mime))
                continue;
            const bytes = await this._transfer(mime, 256 * 1024, cancellable);
            const uris = parseUriData(decode(bytes), mime);
            if (uris.length)
                return {kind: 'files', uris};
        }

        // 2. Text. Checked before images: office suites and browsers attach a
        //    rendered bitmap to copied text, and the text is what people want.
        const textMime = TEXT_MIMES.find(m => mimes.includes(m));
        if (textMime) {
            // Read one byte past the ceiling to detect oversize copies.
            const bytes = await this._transfer(textMime, MAX_TEXT_BYTES + 1, cancellable);
            if (bytes.get_size() > MAX_TEXT_BYTES)
                return {kind: 'oversize'};
            const text = decode(bytes);
            return text.trim() ? {kind: 'text', text} : null;
        }

        // 3. Images (screenshots, "Copy Image").
        const imageMime = mimes.includes('image/png')
            ? 'image/png' : mimes.find(m => m.startsWith('image/') && !m.includes('svg'));
        if (imageMime) {
            const bytes = await this._transfer(imageMime, -1, cancellable);
            if (bytes.get_size() > MAX_IMAGE_BYTES)
                return {kind: 'oversize'};
            if (bytes.get_size() > 0)
                return {kind: 'image', mime: imageMime, bytes};
        }
        return null;
    }

    _transfer(mime, size, cancellable) {
        return new Promise((resolve, reject) => {
            const out = Gio.MemoryOutputStream.new_resizable();
            this._selection.transfer_async(CLIPBOARD, mime, size, out, cancellable, (sel, res) => {
                try {
                    sel.transfer_finish(res);
                    out.close(null);
                    resolve(out.steal_as_bytes());
                } catch (e) {
                    reject(e);
                }
            });
        });
    }
}

function decode(bytes) {
    return new TextDecoder('utf-8').decode(bytes.toArray());
}
