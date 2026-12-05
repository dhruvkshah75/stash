UUID     := stash@dhruvkshah75.github.io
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

# The release zip for extensions.gnome.org. Built from a staged copy so the
# development-only test hooks (lib/debug*.js) are never shipped.
BUILD := $(CURDIR)/build
pack:
	rm -rf $(BUILD) && mkdir -p $(BUILD)
	cp -r $(SRC) $(BUILD)/$(UUID)
	rm -f $(BUILD)/$(UUID)/lib/debug.js $(BUILD)/$(UUID)/lib/debugKeyboard.js $(BUILD)/$(UUID)/schemas/gschemas.compiled
	gnome-extensions pack $(BUILD)/$(UUID) --force --extra-source=lib --extra-source=icons --out-dir=$(CURDIR)
	rm -rf $(BUILD)

test:
	gjs -m tests/history.test.js
	gjs -m tests/formats.test.js

# A nested GNOME Shell for testing without logging out. Fully isolated in
# .nested/ (its own settings, data, state and cache), so neither the shell nor
# any app opened inside it can see or change your real files, sessions or
# drafts. Apps it launches open inside the nested window, not your desktop.
NESTED := $(CURDIR)/.nested
nested: schemas
	mkdir -p $(NESTED)/config $(NESTED)/data/gnome-shell/extensions $(NESTED)/state $(NESTED)/cache
	ln -sfn $(SRC) $(NESTED)/data/gnome-shell/extensions/$(UUID)
	XDG_CONFIG_HOME=$(NESTED)/config XDG_DATA_HOME=$(NESTED)/data \
	XDG_STATE_HOME=$(NESTED)/state XDG_CACHE_HOME=$(NESTED)/cache \
	MUTTER_DEBUG_DUMMY_MODE_SPECS=1400x900 \
	dbus-run-session -- sh -c '\
	  dbus-update-activation-environment WAYLAND_DISPLAY=stash-nested GDK_BACKEND=wayland \
	    XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME; \
	  gsettings set org.gnome.shell welcome-dialog-last-shown-version 999; \
	  gsettings set org.gnome.shell enabled-extensions "[\"$(UUID)\"]"; \
	  exec gnome-shell --nested --wayland --wayland-display=stash-nested'

logs:
	journalctl --user -f -o cat /usr/bin/gnome-shell
