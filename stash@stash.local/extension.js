// Stash: minimal clipboard history for GNOME Shell.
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
import {PopupManager} from './lib/popupManager.js';

const IMAGE_EXT = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp'};

const StashButton = GObject.registerClass(
class StashButton extends PanelMenu.Button {
    _init(onActivate) {
        super._init(0.5, 'Stash', true);
        this._onActivate = onActivate;
        this.add_child(new St.Icon({
            icon_name: 'edit-paste-symbolic',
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
            onCapture: c => this._onCapture(c),
            isOwnSource: s => this._writer.isOwnSource(s),
            maxTextBytes: () => this._settings.get_int('max-text-kb') * 1024,
        });
        this._service = new StashService(this);

        this._button = new StashButton(() => this._popup.toggle());
        Main.panel.addToStatusArea(this.uuid, this._button);

        this._popup = new PopupManager({
            extensionPath: this.path,
            anchor: this._button,
            idleTimeout: () => this._settings.get_int('popup-idle-timeout'),
            onVisibleChanged: visible => {
                if (visible)
                    this._button.add_style_pseudo_class('checked');
                else
                    this._button.remove_style_pseudo_class('checked');
            },
        });

        Main.wm.addKeybinding('toggle-shortcut', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._popup.toggle());

        this._settings.connectObject('changed::history-size', () => {
            this._history.setLimit(this._settings.get_int('history-size'));
            this._changed();
        }, this);

        // History survives the lock screen (hence the unlock-dialog session
        // mode), but the popup must not.
        Main.sessionMode.connectObject('updated', () => {
            if (Main.sessionMode.isLocked)
                this._popup.kill();
        }, this);

        this._watcher.enable();
    }

    disable() {
        Main.sessionMode.disconnectObject(this);
        this._settings.disconnectObject(this);
        Main.wm.removeKeybinding('toggle-shortcut');

        this._watcher.disable();
        this._watcher = null;
        this._popup.destroy();
        this._popup = null;
        this._service.destroy();
        this._service = null;
        this._button.destroy();
        this._button = null;
        this._writer.destroy();
        this._writer = null;

        this._history = null;
        wipeDir(this._dir);
        this._dir = null;
        this._settings = null;
    }

    // ---- capture -------------------------------------------------------

    _onCapture(capture) {
        if (!capture) {
            // Something we don't keep (or empty) is on the clipboard now.
            if (this._history.currentId !== null) {
                this._history.currentId = null;
                this._changed();
            }
            return;
        }

        switch (capture.kind) {
        case 'text': {
            // When the app that copied files quits, Mutter keeps only the
            // plain-text form (the paths) alive. Don't record that echo.
            const cur = this._history.get(this._history.currentId);
            if (cur?.kind === 'files' && isFilesEcho(capture.text, cur.uris))
                return;
            this._history.add({kind: 'text', text: capture.text, hash: sha1(`t:${capture.text}`)});
            break;
        }
        case 'files':
            this._history.add({kind: 'files', uris: capture.uris, hash: sha1(`f:${capture.uris.join('\n')}`)});
            break;
        case 'image':
            this._addImageBytes(capture.mime, capture.bytes, true);
            return; // _changed() after the async write
        }
        this._changed();
    }

    _addImageBytes(mime, bytes, current) {
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA1, bytes);
        if (this._history.findByHash(hash)) {
            this._history.add({kind: 'image', hash}, {current});
            this._changed();
            return;
        }
        const path = GLib.build_filenamev([this._dir, `${hash.slice(0, 20)}.${IMAGE_EXT[mime] ?? 'img'}`]);
        const dir = this._dir;
        Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null, (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (e) {
                    console.warn(`Stash: could not store image: ${e.message}`);
                    return;
                }
                if (this._dir !== dir) { // disabled meanwhile
                    file.delete(null);
                    return;
                }
                this._history.add({kind: 'image', mime, path, owned: true, hash}, {current});
                this._changed();
            });
    }

    _release(item) {
        if (!item.owned || !item.path || !this._isInDir(item.path))
            return;
        Gio.File.new_for_path(item.path).delete_async(GLib.PRIORITY_LOW, null, (f, res) => {
            try {
                f.delete_finish(res);
            } catch {}
        });
    }

    _isInDir(path) {
        const parent = Gio.File.new_for_path(path).get_parent();
        return !!this._dir && parent?.get_path() === this._dir;
    }

    _changed() {
        this._service?.emitChanged();
    }

    // ---- D-Bus backend (called by StashService) -----------------------

    toggle() {
        this._popup.toggle();
    }

    list() {
        return this._history.toJSON();
    }

    getText(id) {
        return this._history.get(id)?.text ?? '';
    }

    select(id) {
        const item = this._history.get(id);
        if (!item)
            return false;
        try {
            if (item.kind === 'text') {
                this._writer.setText(item.text);
            } else if (item.kind === 'image') {
                const [, contents] = Gio.File.new_for_path(item.path).load_contents(null);
                this._writer.setBytes(item.mime, new GLib.Bytes(contents));
            }
            // 'files': the popup owns a multi-format clipboard itself.
        } catch (e) {
            console.warn(`Stash: could not select item: ${e.message}`);
            return false;
        }
        this._history.promote(id);
        this._changed();
        return true;
    }

    remove(id) {
        if (this._history.remove(id))
            this._changed();
    }

    clear() {
        this._history.clear();
        this._changed();
    }

    addUris(uris) {
        const files = uris.filter(u => u.startsWith('file://'));
        if (!files.length)
            return;
        this._history.add({kind: 'files', uris: files, hash: sha1(`f:${files.join('\n')}`)}, {current: false});
        this._changed();
    }

    addText(text) {
        const max = this._settings.get_int('max-text-kb') * 1024;
        const t = text.length > max ? text.slice(0, max) : text;
        if (!t.trim())
            return;
        this._history.add({kind: 'text', text: t, hash: sha1(`t:${t}`)}, {current: false});
        this._changed();
    }

    addImage(path) {
        // Only accept files the popup wrote into our private tmpfs dir.
        if (!this._isInDir(path))
            return;
        const file = Gio.File.new_for_path(path);
        const [, contents] = file.load_contents(null);
        const bytes = new GLib.Bytes(contents);
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA1, bytes);
        this._history.add({kind: 'image', mime: 'image/png', path, owned: true, hash}, {current: false});
        this._changed();
    }
}

function sha1(str) {
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, str, -1);
}

function isFilesEcho(text, uris) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return lines.length === uris.length && lines.every((l, i) =>
        l === uris[i] || l === Gio.File.new_for_uri(uris[i]).get_path());
}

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
