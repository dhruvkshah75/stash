// Run: gjs -m tests/formats.test.js
import System from 'system';
import {filesPayload, pngSize} from '../stash@dhruvkshah75.github.io/lib/formats.js';

let failures = 0;
function check(name, cond) {
    print(`${cond ? 'ok  ' : 'FAIL'} ${name}`);
    if (!cond)
        failures++;
}

const uris = ['file:///home/u/a%20b.pdf', 'file:///home/u/c.png'];
const toPath = u => decodeURIComponent(u.replace('file://', ''));

let p = filesPayload(uris, ['org.gnome.Nautilus', 'org.gnome.Nautilus'], toPath);
check('nautilus gets a real file copy', p.mime === 'x-special/gnome-copied-files' &&
    p.data === 'copy\nfile:///home/u/a%20b.pdf\nfile:///home/u/c.png');

p = filesPayload(uris, ['gnome-terminal-server', 'Gnome-terminal'], toPath);
check('terminal gets paths', p.mime === 'text/plain;charset=utf-8' && p.data === '/home/u/a b.pdf\n/home/u/c.png');

p = filesPayload(uris, ['org.gnome.TextEditor'], toPath);
check('text editor gets paths', p.kind === 'paths');

p = filesPayload(uris, ['Code'], toPath);
check('vscode gets paths', p.kind === 'paths');

p = filesPayload(uris, ['firefox', 'Navigator'], toPath);
check('browser gets uri-list', p.mime === 'text/uri-list' && p.data.endsWith('\r\n') && p.data.split('\r\n').length === 3);

p = filesPayload(uris, ['Google-chrome', 'google-chrome'], toPath);
check('chrome gets uri-list', p.kind === 'uris');

p = filesPayload(uris, ['discord'], toPath);
check('discord gets uri-list', p.kind === 'uris');

p = filesPayload(uris, ['some.unknown.App'], toPath);
check('unknown app → paths (always pasteable)', p.kind === 'paths');

p = filesPayload(uris, [], toPath);
check('nothing focused → paths', p.kind === 'paths');

const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
    0, 0, 0x07, 0x80, 0, 0, 0x04, 0x38];
const size = pngSize(png);
check('png size parsed', size?.width === 1920 && size?.height === 1080);
check('non-png → null', pngSize([1, 2, 3]) === null);

print(failures ? `\n${failures} failure(s)` : '\nall passed');
System.exit(failures ? 1 : 0);
