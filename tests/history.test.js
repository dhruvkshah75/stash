// Run: gjs -m tests/history.test.js
import System from 'system';
import {History, makePreview, parseUriData} from '../stash@dks75/lib/history.js';

let failures = 0;
function check(name, cond) {
    print(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
    if (!cond)
        failures++;
}

const text = (s, extra = {}) => ({kind: 'text', text: s, hash: `t:${s}`, ...extra});

// Eviction order + callback
{
    const evicted = [];
    const h = new History({limit: 3, onEvict: i => evicted.push(i.text)});
    ['a', 'b', 'c', 'd', 'e'].forEach(s => h.add(text(s)));
    check('keeps only limit items', h.items.length === 3);
    check('newest first', h.items.map(i => i.text).join('') === 'edc');
    check('oldest evicted in order', evicted.join('') === 'ab');
    check('current is newest', h.get(h.currentId).text === 'e');
}

// Rolling window at the default size: a full history of 25 drops the least
// recently used entry for each new copy; picking an old one keeps it.
{
    const evicted = [];
    const h = new History({limit: 25, onEvict: i => evicted.push(i.text)});
    for (let n = 1; n <= 25; n++)
        h.add(text(`e${n}`));
    check('25 kept when full', h.items.length === 25 && evicted.length === 0);
    h.add(text('e26'));
    check('26th copy drops the oldest', h.items.length === 25 && evicted.join() === 'e1' &&
        h.items[0].text === 'e26');
    h.promote(h.items.find(i => i.text === 'e2').id); // user picks an old entry
    h.add(text('e27'));
    check('picked entry survives, next oldest dropped',
        h.items[1].text === 'e2' && evicted.join() === 'e1,e3' && h.items.length === 25);
}

// Duplicates are promoted, not added
{
    const h = new History({limit: 5});
    ['a', 'b', 'c'].forEach(s => h.add(text(s)));
    const top = h.add(text('a'));
    check('dup returns existing', top.text === 'a' && h.items.length === 3);
    check('dup moved to top', h.items.map(i => i.text).join('') === 'acb');
}

// A duplicate image's freshly written file is released immediately
{
    const evicted = [];
    const h = new History({limit: 5, onEvict: i => evicted.push(i.path)});
    h.add({kind: 'image', hash: 'img1', path: '/run/x/1.png', owned: true});
    h.add({kind: 'image', hash: 'img1', path: '/run/x/2.png', owned: true});
    check('dup image file released', evicted.length === 1 && evicted[0] === '/run/x/2.png');
    check('original kept', h.items.length === 1 && h.items[0].path === '/run/x/1.png');
}

// Lowering the limit evicts right away; remove/clear evict too
{
    const evicted = [];
    const h = new History({limit: 10, onEvict: i => evicted.push(i.text)});
    ['a', 'b', 'c', 'd'].forEach(s => h.add(text(s)));
    h.setLimit(2);
    check('setLimit trims', h.items.length === 2 && evicted.join('') === 'ab');
    const curId = h.currentId;
    h.remove(curId);
    check('remove evicts + clears current', evicted.at(-1) === 'd' && h.currentId === null);
    h.clear();
    check('clear evicts everything', h.items.length === 0 && evicted.join('') === 'abdc');
}

// Promote
{
    const h = new History({limit: 5});
    const a = h.add(text('a'));
    h.add(text('b'));
    h.promote(a.id);
    check('promote moves to top + current', h.items[0].id === a.id && h.currentId === a.id);
    check('promote unknown → null', h.promote('nope') === null);
}

// Dropped-in items don't steal "current"
{
    const h = new History({limit: 5});
    const a = h.add(text('a'));
    h.add(text('b'), {current: false});
    check('non-current add keeps current', h.currentId === a.id && h.items[0].text === 'b');
    h.add(text('a'), {current: false});
    check('non-current dup promote keeps current', h.items[0].text === 'a' && h.currentId === a.id);
}

// Rename
{
    const h = new History({limit: 5});
    const img = h.add({kind: 'image', hash: 'i1', path: '/x.png'});
    const t = h.add(text('a'));
    check('images start unnamed', !h.toJSON().items[1].name);
    check('rename tidies whitespace', h.rename(img.id, '  cache\n slide ') === 'cache slide');
    check('rename keeps order + current', h.items[0].id === t.id && h.currentId === t.id);
    h.add({kind: 'image', hash: 'i1'});
    check('name survives copying the image again', h.toJSON().items[0].name === 'cache slide');
    check('blank name → default', h.rename(img.id, '  ') === '' && !h.toJSON().items[0].name);
    check('only images are renamed', h.rename(t.id, 'x') === '' && t.name === undefined);
    check('rename unknown → no-op', h.rename('nope', 'x') === '');
}

// JSON view omits full text
{
    const h = new History({limit: 5});
    h.add(text('x'.repeat(1000)));
    const json = h.toJSON();
    check('json has preview not text', json.items[0].text === undefined && json.items[0].preview.length <= 281);
}

// Helpers
check('preview collapses whitespace', makePreview('  a\n\n b\t c ') === 'a b c');
check('gnome-copied-files parsed',
    parseUriData('copy\nfile:///a.pdf\nfile:///b%20c.png', 'x-special/gnome-copied-files').length === 2);
check('uri-list parsed', parseUriData('# c\r\nfile:///a.pdf\r\n', 'text/uri-list')[0] === 'file:///a.pdf');
check('web link is not a file', parseUriData('https://example.com\r\n', 'text/uri-list').length === 0);

print(failures ? `\n${failures} failure(s)` : '\nall passed');
System.exit(failures ? 1 : 0);
