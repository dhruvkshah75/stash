import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class StashPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(480, 460);

        const page = new Adw.PreferencesPage();
        window.add(page);

        const history = new Adw.PreferencesGroup({
            title: 'History',
            description: 'Kept in memory only and cleared when you log out.',
        });
        page.add(history);

        const spin = (key, title, subtitle, lower, upper, step) => {
            const row = Adw.SpinRow.new_with_range(lower, upper, step);
            row.title = title;
            row.subtitle = subtitle;
            row.value = settings.get_int(key);
            row.connect('notify::value', () => settings.set_int(key, row.value));
            return row;
        };

        history.add(spin('history-size', 'Entries to keep',
            'Older entries are deleted, never archived', 5, 50, 1));
        history.add(spin('max-text-kb', 'Largest text entry (KiB)',
            'Longer copies are truncated', 16, 8192, 16));
        history.add(spin('popup-idle-timeout', 'Popup lingers for (seconds)',
            'The hidden popup process exits after this', 10, 3600, 10));

        const keys = new Adw.PreferencesGroup({title: 'Shortcut'});
        page.add(keys);

        const shortcut = new Adw.EntryRow({
            title: 'Open popup (e.g. <Super><Shift>v)',
            use_markup: false, // the example would be parsed as Pango markup
            text: settings.get_strv('toggle-shortcut')[0] ?? '',
            show_apply_button: true,
        });
        shortcut.connect('apply', () => {
            const accel = shortcut.text.trim();
            const [ok] = Gtk.accelerator_parse(accel);
            if (accel === '' || ok) {
                shortcut.remove_css_class('error');
                settings.set_strv('toggle-shortcut', accel ? [accel] : []);
            } else {
                shortcut.add_css_class('error');
            }
        });
        keys.add(shortcut);
    }
}
