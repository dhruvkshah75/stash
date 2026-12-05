// D-Bus surface. Exported on gnome-shell's own connection (org.gnome.Shell).

export const SHELL_BUS_NAME = 'org.gnome.Shell';
export const OBJECT_PATH = '/org/gnome/Shell/Extensions/Stash';

// Lets scripts or a custom shortcut open the picker.
export const STASH_IFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.Stash">
    <method name="Toggle"/>
  </interface>
</node>`;
