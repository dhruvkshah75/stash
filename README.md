# Stash

A minimal, keyboard-first clipboard history for GNOME Shell 46 on Wayland (Ubuntu 24.04).

<kbd>Super</kbd>+<kbd>C</kbd> opens a small picker in the middle of the screen. Use <kbd>↑</kbd>/<kbd>↓</kbd> to pick an entry and <kbd>Enter</kbd> to put it on the clipboard. The picker closes, and <kbd>Ctrl</kbd>+<kbd>V</kbd> pastes it anywhere.

- **Recent only.** Keeps the last 15 copies (configurable 5–50): text, images, and copied files such as PDFs.
- **RAM only.**
  - Text stays in memory, in full, just like a normal copy. Only a copy over 32 MB (about 30 books) is left out of the history; nothing is ever truncated.
  - Image bytes are kept in `$XDG_RUNTIME_DIR/stash`, a tmpfs that is wiped at logout. Each image is capped at 32 MB.
  - Files are stored as references; the files themselves are never copied.
  - An entry that falls out of the window is deleted immediately.
- **Instant.** GNOME Shell draws the picker itself. There is no helper process and no app window.
- **Idle cost ~zero.** No polling and no timers. The only wakeup is GNOME's "clipboard changed" event, once per copy.
- **Native look.** Uses your shell theme's own menu styles, so it follows light/dark mode and Yaru accents.

## Install

```bash
make install
```

Log out and back in (Wayland can't reload the shell), then:

```bash
gnome-extensions enable stash@stash.local
```

## Keys

| | |
|---|---|
| <kbd>Super</kbd>+<kbd>C</kbd> or the top-bar icon | open / close |
| <kbd>↑</kbd> <kbd>↓</kbd> (also <kbd>Ctrl</kbd>+<kbd>P</kbd>/<kbd>N</kbd>, <kbd>Tab</kbd>) | move |
| <kbd>PgUp</kbd> <kbd>PgDn</kbd> | jump |
| <kbd>Enter</kbd> or click | put the entry on the clipboard and close, then <kbd>Ctrl</kbd>+<kbd>V</kbd> |
| type | filter |
| <kbd>Delete</kbd> | remove the selected entry |
| <kbd>Esc</kbd> | clear the search, then close |
| click outside | close |

The shortcut and history size are set in `gnome-extensions prefs stash@stash.local`.

Scripts can open the picker:

```bash
gdbus call --session -d org.gnome.Shell -o /org/gnome/Shell/Extensions/Stash -m org.gnome.Shell.Extensions.Stash.Toggle
```

## Pasting copied files

A GNOME Shell extension can offer only one clipboard format per entry. Stash picks the format for the app that has focus, and switches it if you move to another app before pasting:

| Focused app | Ctrl+V gives |
|---|---|
| Files (Nautilus) and other file managers | a real copy of the file |
| Browsers, chat and mail apps | the file itself (upload / attachment) |
| Anything else (terminals, editors, text fields) | the file's path |

## Robustness

- Every entry point from the shell into Stash runs inside a guard, so an error is logged and can't break the shell.
- The keyboard grab is always released: on close, on errors, when the screen locks, when monitors change, and when the extension is disabled while the picker is open.
- The picker never opens on top of another system dialog or on the lock screen.
- History is kept while the screen is locked.
- Password-manager copies (`x-kde-passwordManagerHint`) and middle-click selections are never recorded.

## Layout

```
extension.js            enable/disable, capture → history, select → clipboard
lib/capture.js          clipboard watcher (owner-changed only)
lib/clipboardWriter.js  shell-owned clipboard; focus-aware format for files
lib/popup.js            the centred picker
lib/history.js          bounded, de-duplicated history (pure)
lib/formats.js          file-paste format choice, PNG size (pure)
lib/safe.js             guard() for every callback
lib/service.js          D-Bus Toggle (+ test-only debug interface)
lib/debugKeyboard.js    virtual keyboard for end-to-end tests
```

## Development

```bash
make test      # unit tests (plain gjs)
make nested    # a nested GNOME Shell window to try it without logging out
make logs      # follow gnome-shell's journal
make pack      # build an installable zip
```

Start a nested shell with `STASH_DEBUG=1` to export a test-only D-Bus interface (`org.gnome.Shell.Extensions.Stash.Debug`). It provides `List`, `State`, `Keys(['<Super>c', 'Down', 'Return', '<Control>v'])` and `Type`, which drive a virtual keyboard through the real input path. `tests/pad.js` is a throwaway text box that mirrors its contents to a file, for checking what was pasted. A normal session never exports the debug interface.
