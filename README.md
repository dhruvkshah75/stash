<p align="center">
  <img src="assets/logo.svg" width="96" alt="">
</p>

<h1 align="center">Stash</h1>

<p align="center">
  Keyboard-first clipboard history for GNOME.<br>
  Press <kbd>Super</kbd> <kbd>C</kbd>, pick an entry, paste it anywhere.
</p>

<p align="center">
  <a href="https://github.com/dhruvkshah75/stash/wiki"><b>Documentation</b></a> ·
  <a href="https://github.com/dhruvkshah75/stash/wiki/Installation">Install</a> ·
  <a href="https://github.com/dhruvkshah75/stash/wiki/Usage">Usage</a> ·
  <a href="https://github.com/dhruvkshah75/stash/wiki/Troubleshooting">Troubleshooting</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/picker-light.png">
    <img src="assets/picker-dark.png" width="600" alt="The Stash picker showing recent text, links, images and files">
  </picture>
</p>

---

## Features

- **Recent history.** Your last 25 copies: text, images and files.
- **Two keys.** <kbd>Super</kbd> <kbd>C</kbd> opens a centered picker. <kbd>↑</kbd> <kbd>↓</kbd> and <kbd>Enter</kbd> put an entry on the clipboard, then <kbd>Ctrl</kbd> <kbd>V</kbd> pastes it.
- **Exact copies.** Text and images are kept exactly as copied. Files are kept as references, never duplicated.
- **Private.** Everything stays in memory and is cleared at logout. Nothing is written to disk, and copies marked by password managers are skipped.
- **Light.** No background process and no polling. It does nothing until you copy.
- **Native.** Drawn by GNOME Shell with your theme, in light and dark mode.

## Requirements

GNOME Shell 46 (Ubuntu 24.04) on Wayland.

## Installation

```bash
git clone https://github.com/dhruvkshah75/stash.git
cd stash
make install
```

Log out and back in, then enable the extension:

```bash
gnome-extensions enable stash@dks75
```

## Usage

| Key | Action |
| --- | --- |
| <kbd>Super</kbd> <kbd>C</kbd> | Open or close the picker |
| <kbd>↑</kbd> <kbd>↓</kbd> | Move through entries |
| <kbd>Enter</kbd> | Put the entry on the clipboard and close |
| Type | Filter entries |
| <kbd>Alt</kbd> <kbd>R</kbd> | Rename the selected image (<kbd>Enter</kbd> saves, <kbd>Esc</kbd> cancels) |
| <kbd>Delete</kbd> | Remove the selected entry |
| <kbd>Esc</kbd> | Clear the search, then close |

The clipboard icon in the top bar opens the picker too.

Copied files paste in the form the focused app understands:

| Pasting into | Result |
| --- | --- |
| Files and other file managers | A copy of the file |
| Browsers, chat and mail apps | The file, as an upload or attachment |
| Anything else | The file's path |

## Settings

```bash
gnome-extensions prefs stash@dks75
```

You can change the number of entries kept (5–50) and the shortcut.

## Uninstall

```bash
make uninstall
```

## Development

```bash
make test     # unit tests
make nested   # try it in a nested GNOME Shell window, without logging out
make pack     # build an installable zip
```

## Documentation

The [wiki](https://github.com/dhruvkshah75/stash/wiki) covers everything else: every key and setting, how copied files paste into different apps, privacy details, troubleshooting, and how Stash works inside.

## License

[GPL-2.0-or-later](LICENSE)
