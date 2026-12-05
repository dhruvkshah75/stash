// Test-only virtual keyboard (STASH_DEBUG=1). Lets the nested test shell drive
// the real input path: the global shortcut, the popup's key handling, and
// Ctrl+V into real apps, with genuine input serials.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

const MODS = {
    super: Clutter.KEY_Super_L,
    shift: Clutter.KEY_Shift_L,
    control: Clutter.KEY_Control_L,
    primary: Clutter.KEY_Control_L,
    ctrl: Clutter.KEY_Control_L,
    alt: Clutter.KEY_Alt_L,
};
const STEP_MS = 60;

export class DebugKeyboard {
    constructor() {
        const seat = Clutter.get_default_backend().get_default_seat();
        this._device = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._queue = [];
        this._timerId = 0;
    }

    /** @param {string[]} accels e.g. ['<Super><Shift>v', 'Down', 'Return'] */
    keys(accels) {
        for (const accel of accels) {
            const mods = [...accel.matchAll(/<(\w+)>/g)].map(m => MODS[m[1].toLowerCase()]);
            const name = accel.replace(/<\w+>/g, '');
            const key = Clutter[`KEY_${name}`];
            if (key === undefined || mods.includes(undefined))
                throw new Error(`unknown key ${accel}`);
            this._chord(mods, key);
        }
        this._pump();
    }

    type(text) {
        for (const ch of text)
            this._chord([], Clutter.unicode_to_keysym(ch.codePointAt(0)));
        this._pump();
    }

    destroy() {
        if (this._timerId)
            GLib.source_remove(this._timerId);
        this._timerId = 0;
        this._queue = [];
        this._device = null;
    }

    _chord(mods, key) {
        const events = [
            ...mods.map(k => [k, true]),
            [key, true],
            [key, false],
            ...mods.reverse().map(k => [k, false]),
        ];
        this._queue.push(events);
    }

    _pump() {
        if (this._timerId)
            return;
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STEP_MS, () => {
            const events = this._queue.shift();
            if (!events || !this._device) {
                this._timerId = 0;
                return GLib.SOURCE_REMOVE;
            }
            for (const [keyval, pressed] of events) {
                this._device.notify_keyval(GLib.get_monotonic_time(), keyval,
                    pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
            }
            return GLib.SOURCE_CONTINUE;
        });
    }
}
