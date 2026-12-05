// D-Bus surface. Exported on gnome-shell's own connection (org.gnome.Shell).

export const SHELL_BUS_NAME = 'org.gnome.Shell';
export const OBJECT_PATH = '/org/gnome/Shell/Extensions/Stash';

// Public: lets scripts or a custom shortcut open the picker.
export const STASH_IFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.Stash">
    <method name="Toggle"/>
  </interface>
</node>`;

// Test-only, exported just when gnome-shell runs with STASH_DEBUG=1 (the
// nested test shell). Never available in a normal session.
export const DEBUG_IFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.Stash.Debug">
    <method name="List"><arg type="s" direction="out"/></method>
    <method name="State"><arg type="s" direction="out"/></method>
    <!-- accelerators, e.g. ['<Super><Shift>v', 'Down', 'Return', '<Control>v'] -->
    <method name="Keys"><arg type="as" direction="in"/></method>
    <method name="Type"><arg type="s" direction="in"/></method>
  </interface>
</node>`;
