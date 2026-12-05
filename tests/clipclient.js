// Test helper: a tiny GTK4 client that owns or reads the clipboard.
//   gjs -m tests/clipclient.js set-text "hello"
//   gjs -m tests/clipclient.js set-text-file /path/to/big.txt
//   gjs -m tests/clipclient.js set-image /path/to.png
//   gjs -m tests/clipclient.js set-files file:///a.pdf [file:///b.png ...]
//   gjs -m tests/clipclient.js read            → prints formats + text
// Wayland only hands the clipboard to a focused client, so this opens a small
// window, acts once it is focused, lingers briefly to serve the data, then quits.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [mode, ...args] = System.programArgs;
const enc = s => new GLib.Bytes(new TextEncoder().encode(s));
const app = new Gtk.Application({application_id: 'test.stash.ClipClient', flags: Gio.ApplicationFlags.NON_UNIQUE});

function act(win) {
    const cb = win.get_clipboard();
    switch (mode) {
    case 'set-text':
        cb.set_content(Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', enc(args[0])));
        break;
    case 'set-text-file': {
        const [, data] = Gio.File.new_for_path(args[0]).load_contents(null);
        cb.set_content(Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', new GLib.Bytes(data)));
        break;
    }
    case 'set-image': {
        const [, data] = Gio.File.new_for_path(args[0]).load_contents(null);
        cb.set_content(Gdk.ContentProvider.new_for_bytes('image/png', new GLib.Bytes(data)));
        break;
    }
    case 'set-files':
        cb.set_content(Gdk.ContentProvider.new_union([
            Gdk.ContentProvider.new_for_bytes('x-special/gnome-copied-files', enc(`copy\n${args.join('\n')}`)),
            Gdk.ContentProvider.new_for_bytes('text/uri-list', enc(`${args.join('\r\n')}\r\n`)),
            Gdk.ContentProvider.new_for_bytes('text/plain;charset=utf-8', enc(args.join('\n'))),
        ]));
        break;
    case 'read':
        print(`formats: ${cb.get_formats().to_string()}`);
        cb.read_text_async(null, (c, res) => {
            try {
                print(`text: ${c.read_text_finish(res)}`);
            } catch (e) {
                print(`text: <${e.message}>`);
            }
        });
        break;
    }
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
        app.quit();
        return GLib.SOURCE_REMOVE;
    });
}

app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({application: app, default_width: 200, default_height: 80});
    let done = false;
    win.connect('notify::is-active', () => {
        if (win.is_active && !done) {
            done = true;
            act(win);
        }
    });
    win.present();
});
app.run([System.programInvocationName]);
