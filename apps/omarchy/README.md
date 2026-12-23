# Bubbles for Omarchy

See the [installation, update, and removal instructions](../../README.md#omarchy-plugin).
The plugin runs the terminal client and listener directly from the checkout.
It requires no local web server, package installation hooks, or system service.

## Using the plugin

- **Click the speech bubble** or search **Bubbles** under Super+Space to
  open or focus the terminal. On first launch, enter the server URL and
  password. The listener waits for setup without repeatedly relaunching.
- **Hover** to check the connection. A dim icon means the socket is offline
  or setup is incomplete. Right-click to reconnect immediately. Failed
  startup attempts back off to once a minute.
- **Change servers or passwords** by quitting the TUI and running
  `bubbles-tui --setup`. Saving a new connection restarts the listener.
- **Pause notifications** with `omarchy plugin disable billyjacoby.bubbles`.
  Re-enable with `omarchy plugin enable billyjacoby.bubbles`. Running
  `pnpm notify` separately can duplicate notifications.

The listener connects to your BlueBubbles server even when the terminal is
closed. Incoming message previews appear in desktop notifications and may
remain in notification history. The TUI stores credentials in `config.json`
and message and contact data in `cache.json` under
`${XDG_CONFIG_HOME:-$HOME/.config}/bubbles`. Both files are owner-only.
Remove those files after uninstalling only if you also want to clear the
standalone TUI's saved data.

## Launcher registration

At startup the service creates two symbolic links when the paths are free.

- `${XDG_BIN_HOME:-$HOME/.local/bin}/bubbles-tui` points to `bin/open`.
- `${XDG_DATA_HOME:-$HOME/.local/share}/applications/billyjacoby.bubbles.desktop`
  points to the plugin's desktop entry.

If the app is missing from Super+Space, check that the bin directory is on
your desktop session's PATH and that neither path is already in use. The bar
icon works independently. The removal command only unlinks paths pointing
at this installation. Run it before removing the plugin checkout.

## Build and validate

From the repository root with pnpm and the workspace dependencies installed,
run

```bash
pnpm --filter @bubbles/shared build
pnpm --filter @bubbles/omarchy build
pnpm --filter @bubbles/omarchy test
pnpm --filter @bubbles/omarchy lint
```

Commit all generated modules in `apps/omarchy/dist` together. The production
build shares dependencies between entry points and separates React's renderer.
Both build and lint enforce the marketplace's 512 KiB per-file limit. Lint
also checks that the generated files match the source. To run Omarchy's
validator on a commit, use a clean archive so workspace dependency symlinks
stay outside the plugin.

```bash
archive=$(mktemp -d)
git archive HEAD | tar -x -C "$archive"
omarchy plugin validate "$archive"
```
