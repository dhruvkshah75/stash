# Stash

A minimal clipboard history for GNOME Shell 46 on Wayland (Ubuntu 24.04).

- **Recent only.** Keeps the last 15 copies (configurable 5–50): text, images, and copied files such as PDFs.
- **RAM only.** Text lives in memory. Image bytes live in `$XDG_RUNTIME_DIR/stash`, a tmpfs that is wiped at logout. Files are kept as references, so the files themselves are never copied. An entry that falls out of the window is deleted on the spot. Nothing grows on disk.
- **Plain Ctrl+V.** Pick an entry in the popup and it becomes the clipboard. Your next Ctrl+V in any app pastes it.
- **Drag & drop.** Drag entries out of the popup into apps. Pin the popup, then drop files, images or text onto it.
- **Idle cost is ~zero.** No polling, and no timers in the shell. The only wakeup is GNOME's "clipboard owner changed" event, once per copy. The popup process starts on demand and exits about 5 minutes after you close it.

## Install

```bash
make install
```

Then log out and back in (Wayland can't reload the shell), and enable the extension:

```bash
gnome-extensions enable stash@stash.local
```

## Use

| | |
|---|---|
| Open / close | Click the clipboard icon in the top bar, or <kbd>Super</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> |
| Paste an entry | Click it (or arrow keys + <kbd>Enter</kbd>). The popup closes; press <kbd>Ctrl</kbd>+<kbd>V</kbd> |
| Search | Just start typing |
| Remove one | Hover → ×, or focus it and press <kbd>Delete</kbd> |
| Clear all | Trash icon, click twice |
| Drag out | Drag a row into any app (text, image, or the referenced files) |
| Drop in | Pin the popup (📌) so it stays open, then drag files/images/text onto it |
| Close | <kbd>Esc</kbd>, click elsewhere, or the icon again |

Settings are in `gnome-extensions prefs stash@stash.local`: history size, maximum text size, popup idle time, and the shortcut.

Scripts can toggle the popup:

```bash
gdbus call --session -d org.gnome.Shell -o /org/gnome/Shell/Extensions/Stash -m org.gnome.Shell.Extensions.Stash.Toggle
```

## How it works

```
gnome-shell ── extension.js ─────────────────────────────┐
   │  lib/capture.js        Meta.Selection owner-changed │  history (RAM)
   │  lib/clipboardWriter   shell owns text/image pastes │  + tmpfs PNGs
   │  lib/service.js        D-Bus: List/Select/Add…/Toggle
   │  lib/popupManager.js   spawns + places the popup window
   └── popup/ (GTK4 + libadwaita, separate process, on demand)
          list, search, drag source, drop target,
          owns the clipboard for *file* entries
```

**Why the popup is a separate GTK window:** GNOME Shell's own menus can't take part in Wayland drag & drop with apps. So the extension starts a small libadwaita app, places it under the icon, keeps it above other windows, and hides it from Alt-Tab and the dash. It looks like a popover.

**Why file entries are pasted by the popup:** pasting files needs several formats at once (`x-special/gnome-copied-files` for Nautilus, `text/uri-list` for browsers, plain paths for editors). GJS can't implement a multi-format clipboard source inside the shell. So for file entries the popup process owns the clipboard, idle, until something else is copied. Text and images are owned by the shell itself.

**Skipped on purpose:** the primary selection (middle-click paste), and anything a password manager marks with `x-kde-passwordManagerHint`.

## Development

```bash
make test      # unit tests for the history logic (plain gjs)
make nested    # a nested GNOME Shell window to try the extension in
make logs      # follow gnome-shell's journal
make pack      # build an installable zip
```

Inside a nested shell nothing receives real keyboard or mouse input. As a result, after the popup takes the clipboard for a file entry, other test clients can't take it back. Mutter rejects their selection serial. A real session doesn't have this problem.
