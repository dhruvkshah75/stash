// D-Bus contract between the shell extension and the popup app.
// Pure data: imported by both sides.

export const SHELL_BUS_NAME = 'org.gnome.Shell';
export const OBJECT_PATH = '/org/gnome/Shell/Extensions/Stash';

export const POPUP_APP_ID = 'org.gnome.Shell.Extensions.Stash.Popup';
export const POPUP_OBJECT_PATH = '/org/gnome/Shell/Extensions/Stash/Popup';

// Marker the popup adds to clipboard content it owns, so the watcher does not
// re-capture an entry that was just picked from the history.
export const OWNED_MIME = 'application/x-stash-owned';

export const STASH_IFACE = `
<node>
  <interface name="org.gnome.Shell.Extensions.Stash">
    <!-- JSON: {current: id|null, items: [{id, kind, preview, path, mime, uris, time}]} -->
    <method name="List">
      <arg type="s" direction="out" name="json"/>
    </method>
    <method name="GetText">
      <arg type="s" direction="in" name="id"/>
      <arg type="s" direction="out" name="text"/>
    </method>
    <!-- Put an entry on the clipboard (text/image) or just mark it current (files,
         whose multi-format clipboard is owned by the popup itself). -->
    <method name="Select">
      <arg type="s" direction="in" name="id"/>
      <arg type="b" direction="out" name="ok"/>
    </method>
    <method name="Remove">
      <arg type="s" direction="in" name="id"/>
    </method>
    <method name="Clear"/>
    <method name="AddUris">
      <arg type="as" direction="in" name="uris"/>
    </method>
    <method name="AddText">
      <arg type="s" direction="in" name="text"/>
    </method>
    <!-- Take ownership of a PNG the popup wrote into the runtime stash dir. -->
    <method name="AddImage">
      <arg type="s" direction="in" name="path"/>
    </method>
    <!-- Show/hide the popup (for scripts and custom shortcuts). -->
    <method name="Toggle"/>
    <signal name="Changed"/>
  </interface>
</node>`;
