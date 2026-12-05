UUID     := stash@stash.local
SRC      := $(CURDIR)/$(UUID)
DEST     := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: all schemas install uninstall pack test nested logs

all: schemas

schemas:
	glib-compile-schemas $(SRC)/schemas

# Symlink the source tree so edits are picked up on the next shell (re)start.
install: schemas
	mkdir -p $(dir $(DEST))
	ln -sfn $(SRC) $(DEST)
	@echo "Installed. Log out/in (Wayland), then: gnome-extensions enable $(UUID)"

uninstall:
	-gnome-extensions disable $(UUID)
	rm -f $(DEST)

pack: schemas
	gnome-extensions pack $(SRC) --force --extra-source=lib --extra-source=icons --out-dir=$(CURDIR)

test:
	gjs -m tests/history.test.js
	gjs -m tests/formats.test.js

# A nested GNOME Shell for testing without logging out. It uses its own dconf
# in .nested/ (your real settings are untouched) and makes D-Bus-activated
# apps such as the prefs window open inside the nested shell, not your desktop.
nested: install
	mkdir -p $(CURDIR)/.nested
	XDG_CONFIG_HOME=$(CURDIR)/.nested MUTTER_DEBUG_DUMMY_MODE_SPECS=1400x900 \
	dbus-run-session -- sh -c '\
	  dbus-update-activation-environment WAYLAND_DISPLAY=stash-nested GDK_BACKEND=wayland; \
	  gsettings set org.gnome.shell welcome-dialog-last-shown-version 999; \
	  gsettings set org.gnome.shell enabled-extensions "[\"$(UUID)\"]"; \
	  exec gnome-shell --nested --wayland --wayland-display=stash-nested'

logs:
	journalctl --user -f -o cat /usr/bin/gnome-shell
