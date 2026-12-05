// Every entry point from GNOME Shell into Stash (signals, idle callbacks,
// async completions, key handlers) goes through `guard`, so one bad clipboard
// payload or unexpected state can never throw into the shell's main loop.

/**
 * @template {(...args: any[]) => any} F
 * @param {string} where short label for the log
 * @param {F} fn
 * @param {*} [fallback] value returned when fn throws (e.g. Clutter.EVENT_PROPAGATE)
 * @returns {F}
 */
export function guard(where, fn, fallback = undefined) {
    return (...args) => {
        try {
            return fn(...args);
        } catch (e) {
            logError(where, e);
            return fallback;
        }
    };
}

/**
 * The one place Stash logs. Only unexpected errors reach it; normal use logs
 * nothing.
 * @param {string} where short label for the log
 * @param {*} e the error
 */
export function logError(where, e) {
    console.error(`Stash: ${where}: ${e?.message ?? e}\n${e?.stack ?? ''}`);
}
