// Stash: a minimal, keyboard-first clipboard history for GNOME Shell.
//
// Super+C (or the top-bar icon) opens a centred picker drawn by the
// shell itself. ↑/↓ + Enter puts an entry on the clipboard; Ctrl+V pastes it.
//
// Everything lives in RAM: text in the shell's memory, image bytes in
// $XDG_RUNTIME_DIR/stash (tmpfs, wiped at logout), files as URI references.
// Items leaving the recent window are deleted immediately.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {History} from './lib/history.js';
import {ClipboardWatcher} from './lib/capture.js';
import {ClipboardWriter} from './lib/clipboardWriter.js';
import {StashService} from './lib/service.js';
import {StashPopup} from './lib/popup.js';
import {pngSize} from './lib/formats.js';
import {guard, logError} from './lib/safe.js';

const IMAGE_EXT = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp'};

const StashButton = GObject.registerClass(
class StashButton extends PanelMenu.Button {
    _init(iconPath, onActivate) {
        super._init(0.5, 'Clipboard history', true);
        this._onActivate = onActivate;
        this.add_child(new St.Icon({
            gicon: Gio.icon_new_for_string(iconPath),
            style_class: 'system-status-icon',
        }));
    }

    vfunc_event(event) {
        const type = event.type();
        if ((type === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY) ||
            type === Clutter.EventType.TOUCH_BEGIN) {
            this._onActivate();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

export default class StashExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'stash']);
        wipeDir(this._dir);
        GLib.mkdir_with_parents(this._dir, 0o700);

        this._history = new History({
            limit: this._settings.get_int('history-size'),
            onEvict: item => this._release(item),
        });
        this._writer = new ClipboardWriter();
        this._watcher = new ClipboardWatcher({
            onCapture: guard('capture', c => this._onCapture(c)),
            isOwnSource: s => this._writer?.isOwnSource(s) ?? false,
            onForeignOwner: () => this._writer?.release(),
        });

        this._service = new StashService(this);
        this._debug = null;
        if (GLib.getenv('STASH_DEBUG') === '1')
            this._loadDebug();

        this._button = new StashButton(
            GLib.build_filenamev([this.path, 'icons', 'stash-symbolic.svg']),
            guard('icon click', () => this.toggle()));
        Main.panel.addToStatusArea(this.uuid, this._button);
        this._button.container.visible = !Main.sessionMode.isLocked;

        this._popup = null; // built on first use
        this._selectSeq = 0;

        Main.wm.addKeybinding('toggle-shortcut', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            // SYSTEM_MODAL too, so the same shortcut closes the open picker;
            // toggle() refuses to open over anyone else's dialog.
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.SYSTEM_MODAL,
            guard('shortcut', () => this.toggle()));

        this._settings.connectObject('changed::history-size', guard('history-size', () => {
            this._history.setLimit(this._settings.get_int('history-size'));
        }), this);

        // History survives the lock screen (hence the unlock-dialog session
        // mode), but nothing of it is reachable there: the picker closes, the
        // top-bar icon hides, and the shortcut is not bound in lock modes.
        Main.sessionMode.connectObject('updated', guard('session mode', () => {
            const locked = Main.sessionMode.isLocked;
            if (locked)
                this._popup?.close(true);
            this._button.container.visible = !locked;
        }), this);
        Main.layoutManager.connectObject('monitors-changed',
            guard('monitors changed', () => this._popup?.close(true)), this);

        this._watcher.enable();
    }

    disable() {
        // Why the unlock-dialog session mode: it keeps the extension enabled
        // while the screen is locked. History is held in memory only, so
        // disabling on lock would erase it every time the screen locks.
        // While locked the extension shows nothing: the top-bar icon is
        // hidden, the picker is closed and cannot be opened, and the shortcut
        // is not bound in lock-screen action modes.
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        Main.wm.removeKeybinding('toggle-shortcut');

        this._watcher.disable();
        this._watcher = null;
        this._popup?.destroy(); // also releases its input grab if open
        this._popup = null;
        this._service.destroy();
        this._service = null;
        this._debug?.destroy();
        this._debug = null;
        this._button.destroy();
        this._button = null;
        this._writer.destroy();
        this._writer = null;

        this._history = null;
        wipeDir(this._dir);
        this._dir = null;
        this._settings = null;
    }

    // ---- picker --------------------------------------------------------

    toggle() {
        if (this._popup?.isOpen) {
            this._popup.close();
            return;
        }
        // Don't stack on top of another system dialog, lock screen, etc.
        if (Main.actionMode !== Shell.ActionMode.NORMAL && Main.actionMode !== Shell.ActionMode.OVERVIEW)
            return;
        this._popup ??= new StashPopup({
            isToggleKey: event => matchesAccel(event, this._settings.get_strv('toggle-shortcut')[0]),
            getItems: () => this._history.toJSON(),
            onSelect: guard('select', id => this._select(id)),
            onRemove: guard('remove', id => this._history.remove(id)),
            onRename: guard('rename', (id, name) => this._history.rename(id, name)),
            onClear: guard('clear', () => this._history.clear()),
        });
        this._popup.open();
    }

    _select(id) {
        const item = this._history.get(id);
        if (!item)
            return;
        ++this._selectSeq; // an earlier pending image read must not win
        switch (item.kind) {
        case 'text':
            this._writer.setText(item.text);
            break;
        case 'image': {
            // An async read from tmpfs (RAM): it finishes within the picker's
            // close animation, so a Ctrl+V right after Enter gets the image.
            const seq = ++this._selectSeq;
            Gio.File.new_for_path(item.path).load_bytes_async(null, guard('select image', (file, res) => {
                const [bytes] = file.load_bytes_finish(res);
                if (this._writer && seq === this._selectSeq) // still enabled, nothing picked since
                    this._writer.setImage(item.mime, bytes);
            }));
            break;
        }
        case 'files':
            this._writer.setFiles(item.uris);
            break;
        }
        this._history.promote(id);
    }

    // ---- capture -------------------------------------------------------

    _onCapture(capture) {
        if (!this._history)
            return;
        const afterOversize = this._afterOversize;
        this._afterOversize = capture?.kind === 'oversize';
        if (!capture || capture.kind === 'oversize') {
            // Something we don't keep is on the clipboard now.
            this._history.currentId = null;
            return;
        }
        if (capture.inMemory && (afterOversize || this._isRescueEcho(capture)))
            return;

        switch (capture.kind) {
        case 'text': {
            // When the app that copied files quits, Mutter keeps only the
            // plain-text form (the paths) alive. Don't record that echo.
            const cur = this._history.get(this._history.currentId);
            if (cur?.kind === 'files' && isFilesEcho(capture.text, cur.uris))
                return;
            const meta = {lines: countLines(capture.text), chars: capture.text.length};
            this._history.add({kind: 'text', text: capture.text, hash: sha1(`t:${capture.text}`), meta});
            break;
        }
        case 'files':
            this._history.add({kind: 'files', uris: capture.uris, hash: sha1(`f:${capture.uris.join('\n')}`)});
            break;
        case 'image':
            if (capture.inMemory)
                this._addImageUnlessEcho(capture.mime, capture.bytes);
            else
                this._addImage(capture.mime, capture.bytes);
            break;
        }
    }

    /**
     * When the app owning the clipboard quits, Mutter re-publishes its content
     * from memory, cut to 4 MiB. That is not a new copy: it is the entry that
     * is already current (or a shortened piece of it).
     */
    _isRescueEcho(capture) {
        const cur = this._history.get(this._history.currentId);
        if (!cur || cur.kind !== capture.kind)
            return false;
        if (cur.kind === 'text')
            return cur.text.startsWith(capture.text);
        return false; // images: see _addImageUnlessEcho
    }

    /** The image form of _isRescueEcho, which needs an (async) read. */
    _addImageUnlessEcho(mime, bytes) {
        const cur = this._history.get(this._history.currentId);
        if (cur?.kind !== 'image' || !cur.path) {
            this._addImage(mime, bytes);
            return;
        }
        const size = bytes.get_size();
        Gio.File.new_for_path(cur.path).load_bytes_async(null, guard('image echo check', (file, res) => {
            if (!this._history)
                return; // disabled meanwhile
            let stored = null;
            try {
                [stored] = file.load_bytes_finish(res);
            } catch {} // the current entry was dropped meanwhile: not an echo
            const sha = b => GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA1, b);
            if (stored && size <= stored.get_size() && sha(stored.new_from_bytes(0, size)) === sha(bytes))
                return;
            this._addImage(mime, bytes);
        }));
    }

    _addImage(mime, bytes) {
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA1, bytes);
        if (this._history.findByHash(hash)) {
            this._history.add({kind: 'image', hash});
            return;
        }
        const size = mime === 'image/png' && bytes.get_size() >= 24
            ? pngSize(bytes.new_from_bytes(0, 24).toArray()) : null;
        const path = GLib.build_filenamev([this._dir, `${hash.slice(0, 20)}.${IMAGE_EXT[mime] ?? 'img'}`]);
        const dir = this._dir;
        Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null, guard('store image', (file, res) => {
                file.replace_contents_finish(res);
                if (this._dir !== dir || !this._history) { // disabled meanwhile
                    deleteAsync(file);
                    return;
                }
                this._history.add({kind: 'image', mime, path, owned: true, hash, meta: size ?? {}});
            }));
    }

    _release(item) {
        if (!item.owned || !item.path || !this._isInDir(item.path))
            return;
        deleteAsync(Gio.File.new_for_path(item.path));
    }

    _isInDir(path) {
        const parent = Gio.File.new_for_path(path).get_parent();
        return !!this._dir && parent?.get_path() === this._dir;
    }

    // ---- development only -------------------------------------------

    /** Test hooks for the nested shell; lib/debug.js is not in the package. */
    _loadDebug() {
        const service = this._service;
        import('./lib/debug.js').then(guard('debug', ({DebugService}) => {
            if (this._service === service) // still enabled
                this._debug = new DebugService(this);
        })).catch(e => logError('debug hooks', e));
    }
}

/** Does a key event match an accelerator like '<Super>c'? */
function matchesAccel(event, accel) {
    if (!accel)
        return false;
    const M = Clutter.ModifierType;
    const MASKS = {super: M.SUPER_MASK | M.MOD4_MASK, shift: M.SHIFT_MASK, control: M.CONTROL_MASK,
        primary: M.CONTROL_MASK, ctrl: M.CONTROL_MASK, alt: M.MOD1_MASK};
    const mods = [...accel.matchAll(/<(\w+)>/g)].map(m => MASKS[m[1].toLowerCase()] ?? 0);
    const name = accel.replace(/<\w+>/g, '');
    const keyval = Clutter[`KEY_${name.toLowerCase()}`] ?? Clutter[`KEY_${name}`];
    const state = event.get_state();
    return keyval !== undefined &&
        Clutter.keysym_to_unicode(event.get_key_symbol()) === Clutter.keysym_to_unicode(keyval) &&
        mods.every(mask => (state & mask) !== 0);
}

function sha1(str) {
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, str, -1);
}

function countLines(text) {
    let n = 1;
    const end = text.trimEnd().length;
    for (let i = text.indexOf('\n'); i !== -1 && i < end; i = text.indexOf('\n', i + 1))
        n++;
    return n;
}

function isFilesEcho(text, uris) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return lines.length === uris.length && lines.every((l, i) =>
        l === uris[i] || l === Gio.File.new_for_uri(uris[i]).get_path());
}

function deleteAsync(file) {
    file.delete_async(GLib.PRIORITY_LOW, null, (f, res) => {
        try {
            f.delete_finish(res);
        } catch {} // already gone
    });
}

/**
 * Empties and removes the image folder. Runs only in enable() and disable(),
 * on tmpfs (RAM), for at most a few dozen files.
 */
function wipeDir(path) {
    const dir = Gio.File.new_for_path(path);
    try {
        const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = en.next_file(null)))
            dir.get_child(info.get_name()).delete(null);
        en.close(null);
        dir.delete(null);
    } catch {}
}
