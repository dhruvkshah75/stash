// Spawns the GTK popup on demand and turns its window into a popover-like
// panel under the top-bar icon: placed by the compositor, kept above, on all
// workspaces, hidden from the dash/Alt-Tab, and focused when shown.
//
// Pattern borrowed from DING (desktop icons), which manages a GTK helper the
// same way: Meta.WaylandClient lets the shell recognise windows of a client it
// spawned.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {POPUP_APP_ID, POPUP_OBJECT_PATH} from './iface.js';

const MARGIN = 6;
const SIGTERM = 15;

export class PopupManager {
    /**
     * @param {object} params
     * @param {string} params.extensionPath
     * @param {import('gi://Clutter').Actor} params.anchor actor to place the popup under
     * @param {() => number} params.idleTimeout seconds
     * @param {(visible: boolean) => void} params.onVisibleChanged
     */
    constructor({extensionPath, anchor, idleTimeout, onVisibleChanged}) {
        this._script = GLib.build_filenamev([extensionPath, 'popup', 'main.js']);
        this._anchor = anchor;
        this._idleTimeout = idleTimeout;
        this._onVisibleChanged = onVisibleChanged;

        this._proc = null;
        this._client = null;
        this._window = null;
        this._hiddenAt = 0;
        this._idleId = 0;
        this._pending = [];

        global.display.connectObject('window-created',
            (_display, win) => this._onWindowCreated(win), this);
    }

    toggle() {
        if (this._window) {
            this._activate('hide');
            return;
        }
        // Clicking the icon may itself have blurred (and so hidden) the popup.
        if (GLib.get_monotonic_time() - this._hiddenAt < 300 * 1000)
            return;
        if (this._proc)
            this._activate('show');
        else
            this._spawn();
    }

    /** Close the popup and end its process (e.g. on screen lock). */
    kill() {
        this._proc?.send_signal(SIGTERM);
    }

    destroy() {
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        this._pending = [];
        global.display.disconnectObject(this);
        this._window?.disconnectObject(this);
        this.kill();
        this._proc = null;
        this._client = null;
        this._setWindow(null);
        this._anchor = null;
    }

    _activate(action) {
        Gio.DBus.session.call(POPUP_APP_ID, POPUP_OBJECT_PATH, 'org.gtk.Actions', 'Activate',
            new GLib.Variant('(sava{sv})', [action, [], {}]), null,
            Gio.DBusCallFlags.NO_AUTO_START, -1, null, (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch (e) {
                    // Process died between checks: start a fresh one.
                    if (action === 'show' && !this._proc)
                        this._spawn();
                    else
                        console.warn(`Stash: popup action ${action} failed: ${e.message}`);
                }
            });
    }

    _spawn() {
        const gjs = GLib.find_program_in_path('gjs') ?? '/usr/bin/gjs';
        const argv = [gjs, '-m', this._script];
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('STASH_IDLE_TIMEOUT', String(this._idleTimeout()), true);
        // A small list doesn't need a GL context: the software renderer
        // needs about a third of the memory.
        launcher.setenv('GSK_RENDERER', GLib.getenv('STASH_GSK_RENDERER') ?? 'cairo', true);

        try {
            if (Meta.is_wayland_compositor()) {
                if (Meta.WaylandClient.new_subprocess) { // GNOME 47+
                    this._client = Meta.WaylandClient.new_subprocess(global.context, launcher, argv);
                    this._proc = this._client.get_subprocess();
                } else { // GNOME 46
                    this._client = Meta.WaylandClient.new(global.context, launcher);
                    this._proc = this._client.spawnv(global.display, argv);
                }
            } else {
                this._client = null;
                this._proc = launcher.spawnv(argv);
            }
        } catch (e) {
            console.error(`Stash: could not start popup: ${e.message}`);
            this._proc = null;
            this._client = null;
            return;
        } finally {
            launcher.close?.();
        }

        const proc = this._proc;
        proc.wait_async(null, () => {
            if (this._proc !== proc)
                return;
            this._proc = null;
            this._client = null;
            this._setWindow(null);
        });
    }

    _ownsWindow(win) {
        if (!this._proc)
            return false;
        if (this._client)
            return this._client.owns_window(win);
        return String(win.get_pid()) === this._proc.get_identifier();
    }

    _onWindowCreated(win) {
        if (!this._ownsWindow(win))
            return;

        this._client?.hide_from_window_list(win);

        const actor = win.get_compositor_private();
        // A popover should appear instantly, not zoom in like an app window.
        if (actor)
            Main.wm.skipNextEffect(actor);

        // Restacking/focusing from inside a frame (first-frame is emitted
        // mid-paint) trips a Mutter assertion and aborts the shell, so all
        // window manipulation is deferred to an idle callback.
        actor?.connectObject('first-frame', () => this._defer(win, () => {
            win.make_above();
            win.stick();
            this._place(win);
            Main.activateWindow(win);
        }), this);
        win.connectObject(
            'size-changed', () => this._defer(win, () => this._place(win)),
            'unmanaging', () => {
                const a = win.get_compositor_private();
                if (a)
                    Main.wm.skipNextEffect(a);
            },
            'unmanaged', () => {
                win.disconnectObject(this);
                if (this._window === win)
                    this._setWindow(null);
            }, this);
        this._setWindow(win);
    }

    _defer(win, fn) {
        this._pending.push(fn);
        if (this._idleId)
            return;
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idleId = 0;
            const pending = this._pending;
            this._pending = [];
            if (this._window === win)
                pending.forEach(f => f());
            return GLib.SOURCE_REMOVE;
        });
    }

    _place(win) {
        if (!this._anchor)
            return;
        const rect = win.get_frame_rect();
        if (rect.width <= 1)
            return;
        const [bx] = this._anchor.get_transformed_position();
        const [bw] = this._anchor.get_transformed_size();
        const monitor = Main.layoutManager.findIndexForActor(this._anchor);
        const wa = Main.layoutManager.getWorkAreaForMonitor(monitor);

        let x = Math.round(bx + bw / 2 - rect.width / 2);
        x = Math.max(wa.x + MARGIN, Math.min(x, wa.x + wa.width - rect.width - MARGIN));
        const y = wa.y + MARGIN;
        if (rect.x !== x || rect.y !== y)
            win.move_frame(true, x, y);
    }

    _setWindow(win) {
        const wasVisible = !!this._window;
        this._window = win;
        if (wasVisible && !win)
            this._hiddenAt = GLib.get_monotonic_time();
        if (wasVisible !== !!win)
            this._onVisibleChanged(!!win);
    }
}
