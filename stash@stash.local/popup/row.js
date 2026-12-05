// One history entry in the popup list.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gtk from 'gi://Gtk?version=4.0';

const LEAD = 40;
const THUMB = LEAD * 2; // texture size, HiDPI headroom
const HOME = GLib.get_home_dir();

// path → Gdk.Texture, shared across refreshes. Pruned by the window.
export const thumbCache = new Map();

export const StashRow = GObject.registerClass(
class StashRow extends Gtk.ListBoxRow {
    /**
     * @param {object} item entry from the extension's List()
     * @param {object} params
     * @param {boolean} params.current
     * @param {(row: StashRow) => void} params.onRemove
     */
    _init(item, {current, onRemove}) {
        super._init({activatable: true});
        this.item = item;
        this.searchText = '';
        this.add_css_class('stash-row');

        const box = new Gtk.Box({spacing: 10});
        this.set_child(box);

        // Fixed square; explicit hexpand:false stops children's expand flags
        // from leaking into the row layout.
        const lead = new Gtk.Box({
            width_request: LEAD, height_request: LEAD,
            hexpand: false, vexpand: false,
            halign: Gtk.Align.START, valign: Gtk.Align.CENTER,
            overflow: Gtk.Overflow.HIDDEN,
        });
        lead.add_css_class('stash-lead');
        box.append(lead);

        const labels = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, hexpand: true,
            valign: Gtk.Align.CENTER, spacing: 2,
        });
        box.append(labels);
        this._title = new Gtk.Label({
            xalign: 0, wrap: true, wrap_mode: 2 /* WORD_CHAR */,
            lines: 2, ellipsize: 3 /* END */, max_width_chars: 36,
            css_classes: ['stash-title'],
        });
        this._subtitle = new Gtk.Label({
            xalign: 0, ellipsize: 3, max_width_chars: 40,
            visible: false, css_classes: ['stash-subtitle'],
        });
        labels.append(this._title);
        labels.append(this._subtitle);

        if (current) {
            box.append(new Gtk.Image({
                icon_name: 'object-select-symbolic',
                tooltip_text: 'On the clipboard',
                css_classes: ['stash-current'],
            }));
        }

        const remove = new Gtk.Button({
            icon_name: 'window-close-symbolic', valign: Gtk.Align.CENTER,
            tooltip_text: 'Remove',
        });
        ['flat', 'circular', 'stash-remove'].forEach(c => remove.add_css_class(c));
        remove.connect('clicked', () => onRemove(this));
        box.append(remove);

        switch (item.kind) {
        case 'text': this._buildText(lead); break;
        case 'image': this._buildImage(lead); break;
        case 'files': this._buildFiles(lead); break;
        }
    }

    _setSubtitle(text) {
        this._subtitle.label = text;
        this._subtitle.visible = !!text;
    }

    _icon(lead, name) {
        lead.append(centered(new Gtk.Image({icon_name: name, pixel_size: 18})));
    }

    _buildText(lead) {
        this._icon(lead, 'text-x-generic-symbolic');
        this._title.label = this.item.preview;
        this.searchText = this.item.preview.toLowerCase();
        if (this.item.length > 2000)
            this._setSubtitle(`${this.item.length.toLocaleString()} characters`);
    }

    _buildImage(lead) {
        this._title.label = 'Image';
        this.searchText = 'image';
        this._thumb(lead, this.item.path);
        GdkPixbuf.Pixbuf.get_file_info_async(this.item.path, null, (_s, res) => {
            try {
                const [fmt, w, h] = GdkPixbuf.Pixbuf.get_file_info_finish(res);
                this._setSubtitle(`${fmt?.get_name()?.toUpperCase() ?? ''} · ${w}×${h}`);
            } catch {}
        });
    }

    _buildFiles(lead) {
        const files = this.item.uris.map(u => Gio.File.new_for_uri(u));
        const first = files[0];
        const name = first.get_basename() ?? first.get_uri();
        const [type] = Gio.content_type_guess(name, null);
        const exists = first.query_exists(null);

        this._title.label = name;
        this._title.lines = 1;
        this.searchText = files.map(f => f.get_basename() ?? '').join(' ').toLowerCase();

        if (!exists) {
            this._setSubtitle('Missing');
            this.add_css_class('stash-missing');
        } else if (files.length > 1) {
            this._setSubtitle(`+ ${files.length - 1} more`);
        } else {
            const dir = first.get_parent()?.get_path() ?? '';
            this._setSubtitle(dir.startsWith(HOME) ? `~${dir.slice(HOME.length)}` : dir);
        }

        if (exists && files.length === 1 && Gio.content_type_is_a(type, 'image/*'))
            this._thumb(lead, first.get_path());
        else
            lead.append(centered(new Gtk.Image({gicon: Gio.content_type_get_symbolic_icon(type), pixel_size: 18})));
    }

    _thumb(lead, path) {
        const image = new Gtk.Image({pixel_size: LEAD, hexpand: true});
        lead.append(image);
        lead.add_css_class('stash-lead-thumb');

        const cached = thumbCache.get(path);
        if (cached) {
            image.paintable = cached;
            return;
        }
        // Decode off the main loop at reduced size, then centre-crop square.
        const file = Gio.File.new_for_path(path);
        file.read_async(GLib.PRIORITY_DEFAULT, null, (f, res) => {
            let stream;
            try {
                stream = f.read_finish(res);
            } catch {
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, THUMB * 4, THUMB * 4, true, null, (_s, r) => {
                try {
                    const texture = Gdk.Texture.new_for_pixbuf(squareCrop(GdkPixbuf.Pixbuf.new_from_stream_finish(r)));
                    thumbCache.set(path, texture);
                    image.paintable = texture;
                } catch {}
                stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
            });
        });
    }
});

function centered(widget) {
    widget.set_halign(Gtk.Align.CENTER);
    widget.set_valign(Gtk.Align.CENTER);
    widget.set_hexpand(true);
    widget.add_css_class('dim-label');
    return widget;
}

function squareCrop(pixbuf) {
    const w = pixbuf.get_width(), h = pixbuf.get_height();
    const side = Math.min(w, h);
    const sub = pixbuf.new_subpixbuf(Math.floor((w - side) / 2), Math.floor((h - side) / 2), side, side);
    return side > THUMB ? sub.scale_simple(THUMB, THUMB, GdkPixbuf.InterpType.BILINEAR) : sub;
}
