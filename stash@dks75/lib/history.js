// Bounded, de-duplicated clipboard history.
//
// Pure logic: no Shell/Meta/St imports, so it can be unit-tested with plain
// `gjs -m`. The only side effect is the `onEvict` callback, which the
// extension uses to delete RAM-backed (tmpfs) image files the moment an item
// leaves the history — nothing outlives the recent window.

/**
 * @typedef {object} Item
 * @property {string} id
 * @property {'text'|'image'|'files'} kind
 * @property {string} hash     content hash used for de-duplication
 * @property {number} time     ms since epoch of last copy/selection
 * @property {string} [text]   kind === 'text'
 * @property {string} [path]   kind === 'image': file in the runtime dir
 * @property {string} [mime]   kind === 'image'
 * @property {boolean} [owned] true if `path` belongs to us and must be deleted on eviction
 * @property {string} [name]   kind === 'image': the user's own name for it
 * @property {string[]} [uris] kind === 'files': references only, never copies
 * @property {object} [meta]   display hints (line count, image size)
 */

export const PREVIEW_CHARS = 280;

export class History {
    /**
     * @param {object} params
     * @param {number} params.limit
     * @param {(item: Item) => void} [params.onEvict]
     */
    constructor({limit, onEvict = () => {}}) {
        this._items = [];          // newest first
        this._limit = Math.max(1, limit);
        this._onEvict = onEvict;
        this._nextId = 1;
        this.currentId = null;     // item that is on the clipboard right now
    }

    get items() {
        return this._items;
    }

    get limit() {
        return this._limit;
    }

    setLimit(limit) {
        this._limit = Math.max(1, limit);
        this._trim();
    }

    get(id) {
        return this._items.find(i => i.id === id) ?? null;
    }

    findByHash(hash) {
        return this._items.find(i => i.hash === hash) ?? null;
    }

    /**
     * Insert a new item at the top. If an item with the same hash exists it
     * is promoted instead and the new item is discarded via onEvict, so a
     * duplicate's owned file never leaks.
     *
     * @param {Omit<Item, 'id'|'time'>} data
     * @param {object} [opts]
     * @param {boolean} [opts.current=true] whether the item is now on the clipboard
     * @returns {Item} the item now at the top
     */
    add(data, {current = true} = {}) {
        const existing = this.findByHash(data.hash);
        if (existing) {
            if (data.owned && data.path && data.path !== existing.path)
                this._onEvict({...data, id: ''});
            return this.promote(existing.id, {current});
        }
        const item = {...data, id: String(this._nextId++), time: Date.now()};
        this._items.unshift(item);
        if (current)
            this.currentId = item.id;
        this._trim();
        return item;
    }

    /** Move an item to the top and (by default) mark it as current. */
    promote(id, {current = true} = {}) {
        const idx = this._items.findIndex(i => i.id === id);
        if (idx < 0)
            return null;
        const [item] = this._items.splice(idx, 1);
        item.time = Date.now();
        this._items.unshift(item);
        if (current)
            this.currentId = item.id;
        return item;
    }

    remove(id) {
        const idx = this._items.findIndex(i => i.id === id);
        if (idx < 0)
            return false;
        const [item] = this._items.splice(idx, 1);
        if (this.currentId === id)
            this.currentId = null;
        this._onEvict(item);
        return true;
    }

    /**
     * Name an image. A blank name goes back to the default.
     * @returns {string} the name now in effect, '' for the default
     */
    rename(id, name) {
        const item = this.get(id);
        if (item?.kind !== 'image')
            return '';
        item.name = name.replace(/\s+/g, ' ').trim();
        return item.name;
    }

    clear() {
        const items = this._items;
        this._items = [];
        this.currentId = null;
        items.forEach(i => this._onEvict(i));
    }

    _trim() {
        while (this._items.length > this._limit) {
            const item = this._items.pop();
            if (this.currentId === item.id)
                this.currentId = null;
            this._onEvict(item);
        }
    }

    /** Lightweight, serialisable view for the popup (no full text). */
    toJSON() {
        return {
            current: this.currentId,
            items: this._items.map(i => ({
                id: i.id,
                kind: i.kind,
                time: i.time,
                preview: i.kind === 'text' ? makePreview(i.text) : undefined,
                length: i.kind === 'text' ? i.text.length : undefined,
                name: i.name,
                path: i.path,
                mime: i.mime,
                uris: i.uris,
                meta: i.meta,
            })),
        };
    }
}

/** Collapse whitespace and cut to a short single-paragraph preview. */
export function makePreview(text) {
    // Only the head matters, so huge copies stay cheap to list.
    const flat = text.slice(0, PREVIEW_CHARS * 4).replace(/\s+/g, ' ').trim();
    return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS)}…` : flat;
}

/**
 * Parse `x-special/gnome-copied-files` ("copy\nuri\nuri") or
 * `text/uri-list` (CRLF separated, '#' comments) into file URIs.
 * Returns [] when the data contains anything that is not a file:// URI, so a
 * copied web link stays a text item.
 */
export function parseUriData(data, mimetype) {
    let lines = data.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    if (mimetype === 'x-special/gnome-copied-files' && /^(copy|cut)$/.test(lines[0] ?? ''))
        lines = lines.slice(1);
    if (!lines.length || !lines.every(l => l.startsWith('file://')))
        return [];
    return lines;
}
