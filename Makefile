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
	gnome-extensions pack $(SRC) --force --extra-source=lib --extra-source=popup --out-dir=$(CURDIR)

test:
	gjs -m tests/history.test.js

# A throwaway nested GNOME Shell for testing without logging out.
nested: install
	MUTTER_DEBUG_DUMMY_MODE_SPECS=1400x900 dbus-run-session -- gnome-shell --nested --wayland

logs:
	journalctl --user -f -o cat /usr/bin/gnome-shell
