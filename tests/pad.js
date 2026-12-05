// Test helper: a throwaway text box that mirrors its contents to a file, so an
// end-to-end test can check what Ctrl+V pasted. Keeps no state anywhere else.
//   gjs -m tests/pad.js /path/to/out.txt

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [out] = System.programArgs;
const app = new Gtk.Application({application_id: 'test.stash.Pad', flags: Gio.ApplicationFlags.NON_UNIQUE});

app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({application: app, title: 'pad', default_width: 520, default_height: 300});
    const view = new Gtk.TextView({monospace: true, top_margin: 12, left_margin: 12});
    view.buffer.connect('changed', b => {
        GLib.file_set_contents(out, b.get_text(b.get_start_iter(), b.get_end_iter(), false));
    });
    win.set_child(view);
    win.present();
    view.grab_focus();
});
app.run([System.programInvocationName]);
