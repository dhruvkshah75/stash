// The popup window: search, history list, drag & drop, pin, clear.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Adw from 'gi://Adw?version=1';

import {OBJECT_PATH, OWNED_MIME, SHELL_BUS_NAME, STASH_IFACE} from '../lib/iface.js';
import {StashRow, thumbCache} from './row.js';

const StashProxy = Gio.DBusProxy.makeProxyWrapper(STASH_IFACE);
const STASH_DIR = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'stash']);

const enc = s => new GLib.Bytes(new TextEncoder().encode(s));

export const StashWindow = GObject.registerClass(
class StashWindow extends Adw.ApplicationWindow {
    /**
     * @param {Adw.Application} app
     * @param {object} params
     * @param {() => void} params.onHidden
     */
    _init(app, {onHidden}) {
        super._init({
            application: app,
            title: 'Stash',
            default_width: 380,
            resizable: false,
            hide_on_close: true,
        });
        // add (not set) so libadwaita's default window classes stay.
        this.add_css_class('stash');
        this._onHidden = onHidden;
        this._dirty = true;
        this._dragging = false;
        this._refreshId = 0;
        this._clearConfirmId = 0;

        this._proxy = new StashProxy(Gio.DBus.session, SHELL_BUS_NAME, OBJECT_PATH);
        this._proxy.connectSignal('Changed', () => this._queueRefresh());

        this._buildUi();
        this._setupDrop();
        this._setupKeys();

        this.connect('notify::is-active', () => {
            if (!this.is_active && this.visible && !this._pin.active && !this._dragging)
                this.hidePopup();
        });
        this.connect('hide', () => this._onHidden());
    }

    // ---- public --------------------------------------------------------

    showPopup() {
        this._search.text = '';
        if (this._dirty)
            this._refresh();
        this.present();
        this._scroll.vadjustment.value = 0;
        this._search.grab_focus();
    }

    hidePopup() {
        this._resetClear();
        this.set_visible(false);
    }

    selectById(id) {
        if (this._dirty)
            this._refresh();
        const row = [...this._rows()].find(r => r.item?.id === id);
        if (row)
            this._select(row);
    }

    togglePopup() {
        if (this.visible)
            this.hidePopup();
        else
            this.showPopup();
    }

    // ---- UI ------------------------------------------------------------

    _buildUi() {
        const root = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, css_classes: ['stash-content']});
        this.set_content(root);

        const header = new Gtk.Box({spacing: 4, css_classes: ['stash-header']});
        root.append(header);

        this._search = new Gtk.SearchEntry({hexpand: true, placeholder_text: 'Search clipboard'});
        this._search.set_key_capture_widget(this);
        this._search.connect('search-changed', () => this._list.invalidate_filter());
        this._search.connect('activate', () => this._firstVisibleRow()?.activate());
        this._search.connect('stop-search', () => {
            if (this._search.text)
                this._search.text = '';
            else
                this.hidePopup();
        });
        header.append(this._search);

        this._pin = new Gtk.ToggleButton({
            icon_name: 'view-pin-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Keep open — for dragging files in',
        });
        this._pin.add_css_class('flat');
        header.append(this._pin);

        this._clear = new Gtk.Button({
            icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Clear history',
        });
        this._clear.add_css_class('flat');
        this._clear.connect('clicked', () => this._onClearClicked());
        header.append(this._clear);

        this._list = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['navigation-sidebar', 'stash-list'],
        });
        this._list.set_filter_func(row => {
            const q = this._search.text.trim().toLowerCase();
            return !q || row.searchText.includes(q);
        });
        this._list.connect('row-activated', (_l, row) => this._select(row));

        this._scroll = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            propagate_natural_height: true,
            max_content_height: 440,
            child: this._list,
        });

        const empty = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 6,
            valign: Gtk.Align.CENTER, css_classes: ['stash-empty'],
        });
        empty.append(new Gtk.Image({icon_name: 'edit-paste-symbolic', pixel_size: 32, css_classes: ['dim-label']}));
        empty.append(new Gtk.Label({label: 'Nothing copied yet', css_classes: ['heading']}));
        empty.append(new Gtk.Label({
            label: 'Copy text, images or files — or pin this and drop files here.',
            wrap: true, justify: Gtk.Justification.CENTER, max_width_chars: 30,
            css_classes: ['dim-label', 'caption'],
        }));

        this._stack = new Gtk.Stack({vhomogeneous: false, interpolate_size: false});
        this._stack.add_named(this._scroll, 'list');
        this._stack.add_named(empty, 'empty');
        root.append(this._stack);
    }

    _setupKeys() {
        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_c, keyval) => {
            if (keyval === Gdk.KEY_Escape) {
                this.hidePopup();
                return true;
            }
            const focus = this.get_focus();
            if (keyval === Gdk.KEY_Down && focus &&
                (focus === this._search || focus.is_ancestor(this._search))) {
                this._firstVisibleRow()?.grab_focus();
                return true;
            }
            if (keyval === Gdk.KEY_Delete && focus instanceof StashRow) {
                this._remove(focus);
                return true;
            }
            return false;
        });
        this.add_controller(keys);
    }

    _firstVisibleRow() {
        for (let row = this._list.get_first_child(); row; row = row.get_next_sibling()) {
            if (row instanceof StashRow && row.get_child_visible())
                return row;
        }
        return null;
    }

    _queueRefresh() {
        this._dirty = true;
        if (!this.visible || this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        this._dirty = false;
        let data;
        try {
            [data] = this._proxy.ListSync();
            data = JSON.parse(data);
        } catch (e) {
            console.warn(`Stash popup: shell extension not reachable: ${e.message}`);
            data = {current: null, items: []};
        }

        this._list.remove_all();
        const livePaths = new Set();
        for (const item of data.items) {
            const row = new StashRow(item, {
                current: item.id === data.current,
                onRemove: r => this._remove(r),
            });
            this._addDragSource(row);
            this._list.append(row);
            if (item.path)
                livePaths.add(item.path);
            item.uris?.forEach(u => livePaths.add(Gio.File.new_for_uri(u).get_path()));
        }
        for (const path of thumbCache.keys()) {
            if (!livePaths.has(path))
                thumbCache.delete(path);
        }
        this._stack.visible_child_name = data.items.length ? 'list' : 'empty';
        this._clear.sensitive = data.items.length > 0;
    }

    // ---- actions -------------------------------------------------------

    _select(row) {
        const {item} = row;
        try {
            if (item.kind === 'files')
                this._ownFilesClipboard(item);
            this._proxy.SelectSync(item.id);
        } catch (e) {
            console.warn(`Stash popup: select failed: ${e.message}`);
        }
        // Hiding returns focus to the previous window, ready for Ctrl+V.
        this.hidePopup();
    }

    /**
     * Files need several formats at once (Nautilus, browsers, editors), which a
     * shell-side source cannot offer, so this process owns that clipboard and
     * stays alive (idle) for as long as it does.
     */
    _ownFilesClipboard(item) {
        const files = item.uris.map(u => Gio.File.new_for_uri(u));
        const providers = [
            Gdk.ContentProvider.new_for_bytes('x-special/gnome-copied-files',
                enc(`copy\n${item.uris.join('\n')}`)),
            Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(files)),
        ];
        if (files.length === 1) {
            const [type] = Gio.content_type_guess(files[0].get_basename(), null);
            if (Gio.content_type_is_a(type, 'image/*') && !type.includes('svg')) {
                try {
                    const [, contents] = files[0].load_contents(null);
                    providers.push(Gdk.ContentProvider.new_for_bytes(type, new GLib.Bytes(contents)));
                } catch {}
            }
        }
        providers.push(
            Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8',
                enc(files.map(f => f.get_path() ?? f.get_uri()).join('\n'))),
            Gdk.ContentProvider.new_for_bytes(OWNED_MIME, enc('1')));
        this.get_clipboard().set_content(Gdk.ContentProvider.new_union(providers));
    }

    _remove(row) {
        const next = row.get_next_sibling() ?? row.get_prev_sibling();
        try {
            this._proxy.RemoveSync(row.item.id);
        } catch (e) {
            console.warn(`Stash popup: remove failed: ${e.message}`);
        }
        this._refresh();
        // Keep keyboard focus in the list after deleting with the Delete key.
        if (next instanceof StashRow) {
            const same = [...this._rows()].find(r => r.item.id === next.item.id);
            same?.grab_focus();
        }
    }

    *_rows() {
        for (let row = this._list.get_first_child(); row; row = row.get_next_sibling())
            yield row;
    }

    _onClearClicked() {
        // Two clicks: first arms, second clears. No dialog needed.
        if (!this._clearConfirmId) {
            this._clear.add_css_class('destructive-action');
            this._clear.tooltip_text = 'Click again to clear everything';
            this._clearConfirmId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
                this._clearConfirmId = 0;
                this._resetClear();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        this._resetClear();
        try {
            this._proxy.ClearSync();
        } catch (e) {
            console.warn(`Stash popup: clear failed: ${e.message}`);
        }
        this._refresh();
    }

    _resetClear() {
        if (this._clearConfirmId)
            GLib.source_remove(this._clearConfirmId);
        this._clearConfirmId = 0;
        this._clear.remove_css_class('destructive-action');
        this._clear.tooltip_text = 'Clear history';
    }

    // ---- drag out ------------------------------------------------------

    _addDragSource(row) {
        const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY});
        source.connect('prepare', () => {
            try {
                return this._contentFor(row.item);
            } catch (e) {
                console.warn(`Stash popup: drag failed: ${e.message}`);
                return null;
            }
        });
        source.connect('drag-begin', (src, _drag) => {
            this._dragging = true;
            src.set_icon(new Gtk.WidgetPaintable({widget: row}), 16, 16);
        });
        source.connect('drag-end', () => {
            this._dragging = false;
            if (!this.is_active && !this._pin.active)
                this.hidePopup();
        });
        row.add_controller(source);
    }

    _contentFor(item) {
        switch (item.kind) {
        case 'text': {
            const [text] = this._proxy.GetTextSync(item.id);
            const bytes = enc(text);
            return Gdk.ContentProvider.new_union([
                Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', bytes),
                Gdk.ContentProvider.new_for_bytes('text/plain', bytes),
            ]);
        }
        case 'image': {
            const file = Gio.File.new_for_path(item.path);
            const [, contents] = file.load_contents(null);
            return Gdk.ContentProvider.new_union([
                Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array([file])),
                Gdk.ContentProvider.new_for_bytes(item.mime ?? 'image/png', new GLib.Bytes(contents)),
            ]);
        }
        case 'files':
            return Gdk.ContentProvider.new_for_value(
                Gdk.FileList.new_from_array(item.uris.map(u => Gio.File.new_for_uri(u))));
        }
        return null;
    }

    // ---- drop in -------------------------------------------------------

    _setupDrop() {
        const target = Gtk.DropTarget.new(GObject.TYPE_NONE, Gdk.DragAction.COPY);
        target.set_gtypes([Gdk.FileList.$gtype, Gdk.Texture.$gtype, GObject.TYPE_STRING]);
        // Ignore our own rows being dragged around inside the popup.
        target.connect('accept', (t, drop) =>
            drop.get_drag() === null && drop.get_formats().match(t.get_formats()));
        target.connect('enter', () => {
            this.add_css_class('drop-active');
            return Gdk.DragAction.COPY;
        });
        target.connect('leave', () => this.remove_css_class('drop-active'));
        target.connect('drop', (_t, value) => {
            this.remove_css_class('drop-active');
            try {
                this._handleDrop(value);
            } catch (e) {
                console.warn(`Stash popup: drop failed: ${e.message}`);
                return false;
            }
            return true;
        });
        this.get_content().add_controller(target);
    }

    _handleDrop(value) {
        if (value instanceof Gdk.FileList) {
            // Shallow: only the references are kept, never the file contents.
            const uris = value.get_files().map(f => f.get_uri());
            this._proxy.AddUrisSync(uris);
        } else if (value instanceof Gdk.Texture) {
            GLib.mkdir_with_parents(STASH_DIR, 0o700);
            const path = GLib.build_filenamev([STASH_DIR, `drop-${GLib.get_real_time()}.png`]);
            GLib.file_set_contents(path, value.save_to_png_bytes().toArray());
            this._proxy.AddImageSync(path);
        } else if (typeof value === 'string') {
            this._proxy.AddTextSync(value);
        }
    }
});
