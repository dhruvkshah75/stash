// Stash popup: a small GTK4/libadwaita app started on demand by the shell
// extension. It exits on its own after sitting hidden for a while, so it costs
// nothing when unused. The extension positions its window under the top bar.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Adw from 'gi://Adw?version=1';
import System from 'system';

import {POPUP_APP_ID} from '../lib/iface.js';
import {StashWindow} from './window.js';

const IDLE_SECONDS = Number(GLib.getenv('STASH_IDLE_TIMEOUT')) || 300;
const HERE = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);

const app = new Adw.Application({
    application_id: POPUP_APP_ID,
    flags: Gio.ApplicationFlags.DEFAULT_FLAGS,
});

let window = null;
let idleId = 0;

function getWindow() {
    window ??= new StashWindow(app, {onHidden: armIdleQuit});
    return window;
}

function cancelIdleQuit() {
    if (idleId)
        GLib.source_remove(idleId);
    idleId = 0;
}

// The only timer in the whole tool, and it only exists while the popup is
// hidden and the process is winding down.
function armIdleQuit() {
    cancelIdleQuit();
    idleId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, IDLE_SECONDS, () => {
        idleId = 0;
        if (window?.visible)
            return GLib.SOURCE_REMOVE;
        // Still serving a files entry on the clipboard: wait until another
        // app takes the clipboard over (see notify::local below).
        if (window?.get_clipboard().local)
            return GLib.SOURCE_REMOVE;
        app.quit();
        return GLib.SOURCE_REMOVE;
    });
}

function addAction(name, fn, parameterType = null) {
    const action = new Gio.SimpleAction({name, parameter_type: parameterType});
    action.connect('activate', fn);
    app.add_action(action);
}

app.connect('startup', () => {
    const css = new Gtk.CssProvider();
    css.load_from_path(GLib.build_filenamev([HERE, 'style.css']));
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

    addAction('show', () => {
        cancelIdleQuit();
        getWindow().showPopup();
    });
    addAction('hide', () => window?.hidePopup());
    // Pick an entry by id without the UI (scripting/tests).
    addAction('select', (_a, param) => getWindow().selectById(param.unpack()),
        new GLib.VariantType('s'));
    addAction('toggle', () => {
        cancelIdleQuit();
        getWindow().togglePopup();
    });

    Gdk.Display.get_default().get_clipboard().connect('notify::local', cb => {
        if (!cb.local && !window?.visible && !idleId)
            armIdleQuit();
    });
});

app.connect('activate', () => app.activate_action('show', null));

app.run([System.programInvocationName]);
