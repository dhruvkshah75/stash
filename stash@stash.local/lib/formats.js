// Which clipboard format to offer for a copied-files entry.
//
// GNOME Shell extensions can only offer one mimetype per clipboard source
// (GJS cannot implement Meta.SelectionSource's async read). So instead of
// offering every format at once, Stash offers the one the app you are about
// to paste into understands, and re-picks it when focus moves to another app.
//
// Pure logic: no Shell imports, unit-tested with plain gjs.

const FILE_MANAGERS = /nautilus|ding|nemo|thunar|dolphin|caja|pcmanfm/i;
// Apps that turn a pasted file reference into an upload/attachment.
const FILE_REFERENCE_APPS = new RegExp([
    'firefox', 'mozilla', 'chrom', 'brave', 'vivaldi', 'opera', 'microsoft-edge', 'epiphany',
    'zen-browser', 'zen_browser', 'librewolf', 'slack', 'discord', 'teams', 'telegram', 'signal',
    'whatsapp', 'element', 'thunderbird', 'evolution', 'geary', 'mailspring',
].join('|'), 'i');

/**
 * @param {string[]} uris file:// URIs
 * @param {string[]} appIds identifiers of the focused app (wm_class, app id…)
 * @param {(uri: string) => string} toPath converts a file URI to a local path
 * @returns {{mime: string, data: string, kind: 'files'|'paths'|'uris'}}
 */
export function filesPayload(uris, appIds, toPath) {
    const id = appIds.filter(Boolean).join(' ');
    if (FILE_MANAGERS.test(id))
        return {kind: 'files', mime: 'x-special/gnome-copied-files', data: `copy\n${uris.join('\n')}`};
    if (FILE_REFERENCE_APPS.test(id))
        return {kind: 'uris', mime: 'text/uri-list', data: `${uris.join('\r\n')}\r\n`};
    // Everything else (terminals, editors, any text field): the path itself,
    // which every app can paste.
    return {kind: 'paths', mime: 'text/plain;charset=utf-8', data: uris.map(u => toPath(u) ?? u).join('\n')};
}

/** Width/height from a PNG header, or null. Only the first 24 bytes are needed. */
export function pngSize(head) {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (!head || head.length < 24 || !sig.every((b, i) => head[i] === b))
        return null;
    const u32 = o => ((head[o] << 24) >>> 0) + (head[o + 1] << 16) + (head[o + 2] << 8) + head[o + 3];
    return {width: u32(16), height: u32(20)};
}
