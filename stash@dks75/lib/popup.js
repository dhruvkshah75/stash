// The clipboard picker: a centered, keyboard-first modal drawn by GNOME Shell
// itself. No separate process and no app window, so it opens instantly.
//
// Keys: ↑/↓ (or Ctrl+P/N) move · PgUp/PgDn jump · Enter puts the entry on the
// clipboard and closes · typing filters · R renames an image · Delete removes ·
// Esc closes.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {guard, logError} from './safe.js';

const OPEN_TIME = 110;
const THUMB_W = 104; // image previews, logical px; keep in step with .stash-lead-thumb
const THUMB_H = 60;
const CLOSE_TIME = 80;
const LIST_HEIGHT = 0.46; // tallest the list gets, as a share of the monitor; the rest scrolls
const NAME_MAX = 100; // characters in an image's name
const HOME = GLib.get_home_dir();
const STOP = Clutter.EVENT_STOP;
const PROPAGATE = Clutter.EVENT_PROPAGATE;

const State = {CLOSED: 0, OPEN: 1, CLOSING: 2};

const ENTER_KEYS = new Set([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_ISO_Enter]);
const UP_KEYS = new Set([Clutter.KEY_Up, Clutter.KEY_KP_Up]);
const DOWN_KEYS = new Set([Clutter.KEY_Down, Clutter.KEY_KP_Down]);
const DELETE_KEYS = new Set([Clutter.KEY_Delete, Clutter.KEY_KP_Delete]);

export const StashPopup = GObject.registerClass(
class StashPopup extends St.Widget {
    /**
     * @param {object} params
     * @param {(event: Clutter.Event) => boolean} params.isToggleKey the open shortcut
     * @param {() => {current: string|null, items: object[]}} params.getItems
     * @param {(id: string) => void} params.onSelect
     * @param {(id: string) => void} params.onRemove
     * @param {(id: string, name: string) => string} params.onRename returns the stored name
     * @param {() => void} params.onClear
     */
    _init({isToggleKey, getItems, onSelect, onRemove, onRename, onClear}) {
        super._init({
            style_class: 'stash-backdrop',
            reactive: true,
            visible: false,
            layout_manager: new Clutter.BinLayout(),
        });
        this._isToggleKey = isToggleKey;
        this._getItems = getItems;
        this._onSelect = onSelect;
        this._onRemove = onRemove;
        this._onRename = onRename;
        this._onClear = onClear;

        this._state = State.CLOSED;
        this._grab = null;
        this._rows = [];
        this._selected = null;
        this._rename = null;     // the row whose name is being edited
        this._navigated = false; // moved to an entry since last typing a search
        this._mouseMoved = false;
        this._clearArmId = 0;

        this.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));

        // Centred on whichever monitor you are working on.
        const monitorBox = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        this._monitorConstraint = new Layout.MonitorConstraint({primary: true});
        monitorBox.add_constraint(this._monitorConstraint);
        this.add_child(monitorBox);

        this._card = new St.BoxLayout({
            vertical: true,
            reactive: true,
            style_class: 'popup-menu-content stash-card',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._card.set_pivot_point(0.5, 0.5);
        monitorBox.add_child(this._card);

        this._buildHeader();
        this._buildList();
        this._buildFooter();

        this.connect('button-press-event', guard('backdrop click', (_a, event) => {
            if (!this._isInsideCard(event))
                this.close();
            return STOP;
        }, STOP));
        this.connect('touch-event', guard('backdrop touch', (_a, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN && !this._isInsideCard(event))
                this.close();
            return STOP;
        }, STOP));
        this.connect('motion-event', () => {
            this._mouseMoved = true;
            return PROPAGATE;
        });
        // Whatever happens, never leave the shell with a dangling input grab.
        this.connect('destroy', () => {
            this._rename = null;
            this._io?.cancel();
            this._disarmClear();
            this._releaseGrab();
        });

        Main.layoutManager.modalDialogGroup.add_child(this);
    }

    get isOpen() {
        return this._state === State.OPEN;
    }

    // ---- build ---------------------------------------------------------

    _buildHeader() {
        this._entry = new St.Entry({
            style_class: 'stash-search',
            hint_text: 'Search clipboard',
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'stash-search-icon'}),
        });
        this._entry.clutter_text.connect('key-press-event',
            guard('key', (_a, event) => this._onKey(event), PROPAGATE));
        this._entry.clutter_text.connect('text-changed', guard('filter', () => this._applyFilter()));
        this._card.add_child(this._entry);
    }

    _buildList() {
        this._list = new St.BoxLayout({vertical: true, style_class: 'stash-list', x_expand: true});
        this._scroll = new St.ScrollView({
            style_class: 'stash-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            child: this._list,
        });
        this._card.add_child(this._scroll);

        this._empty = new St.Label({style_class: 'stash-empty', x_align: Clutter.ActorAlign.CENTER, opacity: 160});
        this._card.add_child(this._empty);
    }

    _buildFooter() {
        const footer = new St.BoxLayout({style_class: 'stash-footer', x_expand: true});
        this._hint = new St.Label({
            style_class: 'stash-hint',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            opacity: 140,
        });
        footer.add_child(this._hint);
        this._updateHint();
        this._clearButton = new St.Button({
            label: 'Clear all',
            style_class: 'stash-clear-button',
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._clearButton.connect('clicked', guard('clear', () => this._onClearClicked()));
        footer.add_child(this._clearButton);
        this._card.add_child(footer);
    }

    _updateHint() {
        if (this._rename)
            this._hint.text = 'Enter  Save     Esc  Cancel';
        else if (this._selected?._stashItem.kind === 'image')
            this._hint.text = '↑↓  Select     Enter  Paste     R  Rename     Del  Remove     Esc  Close';
        else
            this._hint.text = '↑↓  Select     Enter  Paste     Del  Remove     Esc  Close';
    }

    _makeRow(item, isCurrent) {
        const row = new St.Button({
            style_class: 'popup-menu-item stash-row',
            x_expand: true,
            can_focus: false,
            track_hover: false, // selection follows real pointer motion only
        });
        const box = new St.BoxLayout({style_class: 'stash-row-box', x_expand: true});
        row.set_child(box);

        const d = describe(item);
        const lead = new St.Bin({
            style_class: d.thumb ? 'stash-lead stash-lead-thumb' : 'stash-lead',
            y_align: Clutter.ActorAlign.CENTER,
        });
        let leadIcon = null;
        if (d.thumb && d.size) {
            // A preview at the image's own aspect ratio, fitted into
            // THUMB_W × THUMB_H and centred. Decoded off the main thread and
            // pre-scaled by St's texture cache, so a full screenshot costs no
            // more here than a small image.
            const k = Math.min(THUMB_W / d.size.width, THUMB_H / d.size.height, 1);
            const w = Math.max(1, Math.round(d.size.width * k));
            const h = Math.max(1, Math.round(d.size.height * k));
            const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
            const thumb = St.TextureCache.get_default().load_file_async(
                d.thumb, w, h, scaleFactor, lead.get_resource_scale());
            thumb.set({width: w * scaleFactor, height: h * scaleFactor,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            lead.set_child(thumb);
        } else if (d.thumb) {
            // Size unknown (an image file copied in a file manager): the icon
            // loader keeps the aspect ratio inside a square.
            lead.set_child(new St.Icon({gicon: new Gio.FileIcon({file: d.thumb}), style_class: 'stash-thumb',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        } else {
            lead.set_child(leadIcon = new St.Icon({
                ...(d.gicon ? {gicon: d.gicon} : {icon_name: d.iconName}),
                style_class: 'stash-icon',
                opacity: 190,
            }));
        }
        box.add_child(lead);

        const labels = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        const title = new St.Label({text: d.title, style_class: 'stash-row-title'});
        labels.add_child(title);
        const subtitle = new St.Label({text: d.subtitle ?? '', style_class: 'stash-row-subtitle',
            opacity: 150, visible: !!d.subtitle});
        labels.add_child(subtitle);
        box.add_child(labels);
        if (d.probe)
            this._probe(d.probe, row, leadIcon, subtitle);

        if (isCurrent) {
            box.add_child(new St.Icon({
                icon_name: 'object-select-symbolic',
                style_class: 'stash-row-check',
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }

        row._stashItem = item;
        row._stashSearch = d.search;
        row._stashTitle = title;
        row.connect('clicked', guard('row click', () => {
            if (this._rename !== row) // a click beside the name field is not a pick
                this._activate(row);
        }));
        row.connect('motion-event', () => {
            if (this._mouseMoved && !this._rename && this._selected !== row) {
                this._navigated = true;
                this._setSelected(row, false);
            }
            return PROPAGATE;
        });
        return row;
    }

    /** Async, low-priority: mark missing files, give folders a folder icon. */
    _probe(file, row, leadIcon, subtitle) {
        file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW,
            this._io, guard('probe', (f, res) => {
                let info;
                try {
                    info = f.query_info_finish(res);
                } catch (e) {
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                        subtitle.text = 'Missing';
                        subtitle.show();
                        row.opacity = 140;
                    }
                    return;
                }
                if (leadIcon && info.get_file_type() === Gio.FileType.DIRECTORY)
                    leadIcon.icon_name = 'folder-symbolic';
            }));
    }

    _rebuild() {
        this._io?.cancel();
        this._io = new Gio.Cancellable();
        this._rename = null;
        this._list.destroy_all_children();
        this._selected = null;
        let data;
        try {
            data = this._getItems();
        } catch (e) {
            logError('listing history failed', e);
            data = {current: null, items: []};
        }
        this._rows = [];
        for (const item of data.items) {
            try {
                const row = this._makeRow(item, item.id === data.current);
                this._rows.push(row);
                this._list.add_child(row);
            } catch (e) {
                logError('could not render an entry', e);
            }
        }
        this._applyFilter();
    }

    // ---- open / close --------------------------------------------------

    open() {
        if (this._state === State.OPEN)
            return true;
        if (this._state === State.CLOSING)
            this.remove_all_transitions(); // completes the close synchronously

        try {
            const monitor = global.display.get_current_monitor();
            this._monitorConstraint.index = monitor;
            const geometry = Main.layoutManager.monitors[monitor] ?? Main.layoutManager.primaryMonitor;
            const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
            this._scroll.style = `max-height: ${Math.round(geometry.height * LIST_HEIGHT / scaleFactor)}px;`;

            this._mouseMoved = false;
            this._disarmClear();
            this._entry.text = '';
            this._rebuild();
        } catch (e) {
            logError('preparing popup failed', e);
        }

        this.show();
        const grab = Main.pushModal(this, {actionMode: Shell.ActionMode.SYSTEM_MODAL});
        if (grab.get_seat_state() !== Clutter.GrabState.ALL) {
            // Something else holds the input (e.g. another dialog). Back off.
            Main.popModal(grab);
            this.hide();
            this._list.destroy_all_children();
            return false;
        }
        this._grab = grab;
        this._state = State.OPEN;
        try {
            this._entry.grab_key_focus();
            this.opacity = 0;
            this._card.set_scale(0.97, 0.97);
            this.ease({opacity: 255, duration: OPEN_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            this._card.ease({scale_x: 1, scale_y: 1, duration: OPEN_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        } catch (e) {
            logError('opening popup failed', e);
            this.close(true);
            return false;
        }
        return true;
    }

    /** @param {boolean} [instant] skip the fade (lock screen, disable) */
    close(instant = false) {
        if (this._state !== State.OPEN)
            return;
        this._endRename(true);
        this._state = State.CLOSING;
        // Give the keyboard back right away so Ctrl+V works immediately.
        this._releaseGrab();
        this._disarmClear();

        if (instant) {
            this._finishClose();
            return;
        }
        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            duration: CLOSE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this._finishClose(),
        });
    }

    _finishClose() {
        if (this._state !== State.CLOSING)
            return;
        this._state = State.CLOSED;
        this._io?.cancel();
        this._io = null;
        this.hide();
        // Drop rows (and their thumbnails) until next time.
        this._list.destroy_all_children();
        this._rows = [];
        this._selected = null;
    }

    _releaseGrab() {
        if (!this._grab)
            return;
        const grab = this._grab;
        this._grab = null;
        try {
            Main.popModal(grab);
        } catch (e) {
            logError('releasing grab failed', e);
        }
    }

    _isInsideCard(event) {
        const [x, y] = event.get_coords();
        return this._card.get_transformed_extents().contains_point(new Graphene.Point({x, y}));
    }

    // ---- selection -----------------------------------------------------

    _visibleRows() {
        return this._rows.filter(r => r.visible);
    }

    _setSelected(row, scroll = true) {
        if (this._selected === row)
            return;
        this._selected?.remove_style_pseudo_class('focus');
        this._selected = row;
        this._updateHint();
        if (!row)
            return;
        row.add_style_pseudo_class('focus');
        if (scroll && row.get_stage()) {
            try {
                ensureActorVisibleInScrollView(this._scroll, row);
            } catch {}
        }
    }

    _move(delta) {
        const rows = this._visibleRows();
        if (!rows.length)
            return;
        const i = rows.indexOf(this._selected);
        const next = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + delta));
        this._navigated = true;
        this._setSelected(rows[next]);
    }

    _applyFilter() {
        const q = this._entry.get_text().trim().toLowerCase();
        for (const row of this._rows)
            row.visible = !q || row._stashSearch.includes(q);
        const rows = this._visibleRows();
        this._navigated = false;
        this._setSelected(null);
        this._setSelected(rows[0] ?? null);
        this._scroll.vadjustment.value = 0;

        const none = rows.length === 0;
        this._scroll.visible = !none;
        this._empty.visible = none;
        this._empty.text = this._rows.length ? 'No matches' : 'Nothing copied yet';
        this._clearButton.visible = this._rows.length > 0;
        this._updateHint();
    }

    _activate(row) {
        if (!row || this._state !== State.OPEN)
            return;
        try {
            this._onSelect(row._stashItem.id);
        } finally {
            this.close();
        }
    }

    _removeSelected() {
        const row = this._selected;
        if (!row)
            return;
        const rows = this._visibleRows();
        const i = rows.indexOf(row);
        try {
            this._onRemove(row._stashItem.id);
        } catch (e) {
            logError('remove failed', e);
        }
        this._rows = this._rows.filter(r => r !== row);
        this._selected = null;
        row.destroy();
        const left = this._visibleRows();
        this._setSelected(left[Math.min(i, left.length - 1)] ?? null);
        if (!this._rows.length)
            this._applyFilter();
    }

    // ---- rename --------------------------------------------------------

    /**
     * R is also a letter to search for, so it only renames when an image is
     * selected and the user is not in the middle of typing a search.
     */
    _isRenameKey(event) {
        const M = Clutter.ModifierType;
        const mods = M.SHIFT_MASK | M.CONTROL_MASK | M.MOD1_MASK | M.SUPER_MASK | M.MOD4_MASK;
        const sym = event.get_key_symbol();
        return (sym === Clutter.KEY_r || sym === Clutter.KEY_R) && // R: Caps Lock
            (event.get_state() & mods) === 0 &&
            this._selected?._stashItem.kind === 'image' &&
            (this._navigated || !this._entry.get_text());
    }

    /** Swap the row's title for a text field in the same place. */
    _startRename(row) {
        const title = row._stashTitle;
        if (!row._stashField) {
            const field = new St.Entry({style_class: 'stash-rename', hint_text: 'Image', can_focus: true, x_expand: true});
            const text = field.clutter_text;
            text.max_length = NAME_MAX;
            text.connect('activate', guard('rename', () => this._endRename(true)));
            text.connect('key-press-event', guard('rename key', (_a, event) => this._onRenameKey(event), PROPAGATE));
            text.connect('key-focus-out', guard('rename focus', () => this._endRename(true, false)));
            title.get_parent().insert_child_below(field, title);
            row._stashField = field;
        }
        const field = row._stashField;
        field.text = row._stashItem.name ?? '';
        title.hide();
        field.show();
        this._rename = row;
        this._updateHint();
        field.grab_key_focus();
        field.clutter_text.set_selection(0, -1); // typing replaces the old name
        try {
            ensureActorVisibleInScrollView(this._scroll, row);
        } catch {}
    }

    /**
     * @param {boolean} save keep what was typed
     * @param {boolean} [refocus] false when the focus is already on its way elsewhere
     */
    _endRename(save, refocus = true) {
        const row = this._rename;
        if (!row)
            return;
        this._rename = null; // first: moving the focus below re-enters here
        if (save) {
            const item = row._stashItem;
            item.name = this._onRename(item.id, row._stashField.get_text());
            const d = describe(item);
            row._stashTitle.text = d.title;
            row._stashSearch = d.search;
        }
        if (refocus)
            this._entry.grab_key_focus();
        row._stashField.hide();
        row._stashTitle.show();
        this._updateHint();
    }

    _onRenameKey(event) {
        const sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Escape) {
            this._endRename(false);
            return STOP;
        }
        if (this._isToggleKey?.(event)) {
            this.close();
            return STOP;
        }
        if (UP_KEYS.has(sym) || DOWN_KEYS.has(sym)) {
            this._endRename(true);
            this._move(UP_KEYS.has(sym) ? -1 : 1);
            return STOP;
        }
        if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            this._endRename(true);
            return STOP;
        }
        return PROPAGATE;
    }

    // ---- keys ----------------------------------------------------------

    _onKey(event) {
        const sym = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;

        if (sym === Clutter.KEY_Escape) {
            if (this._entry.get_text())
                this._entry.set_text('');
            else
                this.close();
            return STOP;
        }
        // Pressing the open shortcut again closes it.
        if (this._isToggleKey?.(event)) {
            this.close();
            return STOP;
        }
        if (UP_KEYS.has(sym) || (ctrl && sym === Clutter.KEY_p) || sym === Clutter.KEY_ISO_Left_Tab) {
            this._move(-1);
            return STOP;
        }
        if (DOWN_KEYS.has(sym) || (ctrl && sym === Clutter.KEY_n) || sym === Clutter.KEY_Tab) {
            this._move(1);
            return STOP;
        }
        if (sym === Clutter.KEY_Page_Up || sym === Clutter.KEY_KP_Page_Up) {
            this._move(-6);
            return STOP;
        }
        if (sym === Clutter.KEY_Page_Down || sym === Clutter.KEY_KP_Page_Down) {
            this._move(6);
            return STOP;
        }
        if (this._isRenameKey(event)) {
            this._startRename(this._selected);
            return STOP;
        }
        if (ENTER_KEYS.has(sym)) {
            this._activate(this._selected);
            return STOP;
        }
        if (DELETE_KEYS.has(sym)) {
            // Delete edits the search text unless the cursor is at its end.
            const text = this._entry.clutter_text;
            const pos = text.get_cursor_position();
            if (pos === -1 || pos >= text.get_text().length) {
                this._removeSelected();
                return STOP;
            }
        }
        return PROPAGATE;
    }

    vfunc_key_press_event(event) {
        // Only for when the search field somehow lost key focus; keys that
        // merely bubble up from it were already handled there.
        return guard('key (fallback)', () => {
            const focus = global.stage.key_focus;
            if (focus && (this._entry.contains(focus) || this._rename?._stashField.contains(focus)))
                return PROPAGATE;
            const handled = this._onKey(event);
            if (handled !== STOP)
                this._entry.grab_key_focus();
            return handled;
        }, STOP)();
    }

    // ---- clear ---------------------------------------------------------

    _onClearClicked() {
        this._endRename(true);
        if (!this._clearArmId) {
            this._clearButton.label = 'Click again to clear';
            this._clearButton.add_style_class_name('armed');
            this._clearArmId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
                this._clearArmId = 0;
                this._disarmClear();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        this._disarmClear();
        this._onClear();
        this._rebuild();
        this._entry.grab_key_focus();
    }

    _disarmClear() {
        if (this._clearArmId)
            GLib.source_remove(this._clearArmId);
        this._clearArmId = 0;
        if (this._clearButton) {
            this._clearButton.label = 'Clear all';
            this._clearButton.remove_style_class_name('armed');
        }
    }
});

// ---- presentation helpers ----------------------------------------------

function describe(item) {
    switch (item.kind) {
    case 'text': {
        const lines = item.meta?.lines ?? 1;
        const isLink = lines === 1 && /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(item.preview ?? '');
        const chars = item.meta?.chars ?? item.length ?? 0;
        let subtitle = '';
        if (lines > 1)
            subtitle = `${lines.toLocaleString()} lines`;
        else if (chars > 120)
            subtitle = `${chars.toLocaleString()} characters`;
        return {
            iconName: isLink ? 'insert-link-symbolic' : 'insert-text-symbolic',
            title: item.preview || ' ',
            subtitle,
            search: (item.preview ?? '').toLowerCase(),
        };
    }
    case 'image': {
        const {width, height} = item.meta ?? {};
        return {
            thumb: Gio.File.new_for_path(item.path),
            size: width > 0 && height > 0 ? {width, height} : null,
            title: item.name || 'Image',
            subtitle: width ? `${width} × ${height}` : '',
            search: `${item.name ?? ''} image picture screenshot`.toLowerCase(),
        };
    }
    case 'files': {
        const files = item.uris.map(u => Gio.File.new_for_uri(u));
        const first = files[0];
        const name = first.get_basename() ?? first.get_uri();
        const [type] = Gio.content_type_guess(name, null);
        // No file I/O here: this runs on the shell's main thread, and a stat on
        // a slow or hung mount must never stall it. Existence and folder-ness
        // are probed asynchronously after the row is shown (see _probe).
        let subtitle;
        if (files.length > 1) {
            subtitle = `and ${files.length - 1} more`;
        } else {
            const dir = first.get_parent()?.get_path() ?? '';
            subtitle = dir.startsWith(HOME) ? `~${dir.slice(HOME.length)}` : dir;
        }
        const isImage = files.length === 1 && Gio.content_type_is_a(type, 'image/*');
        let iconName = null;
        if (files.length > 1)
            iconName = 'emblem-documents-symbolic';
        else if (Gio.content_type_is_a(type, 'application/pdf') || type.includes('opendocument') || type.includes('officedocument'))
            iconName = 'x-office-document-symbolic';
        return {
            thumb: isImage ? first : null,
            iconName,
            gicon: isImage || iconName ? null : Gio.content_type_get_symbolic_icon(type),
            title: name,
            subtitle,
            probe: first,
            search: files.map(f => f.get_basename() ?? '').join(' ').toLowerCase(),
        };
    }
    }
    return {iconName: 'edit-paste-symbolic', title: '?', search: ''};
}
