#!/bin/sh
# Minecraft servers run mods from the internet, so never run them as root.
set -e
if [ "$(id -u)" = 0 ]; then
  mkdir -p "$DATA_DIR"
  # Files copied in through CasaOS can belong to root. Fix only those.
  find "$DATA_DIR" \( ! -uid "$PUID" -o ! -gid "$PGID" \) -exec chown -h "$PUID:$PGID" {} +
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups node /app/server/index.js
fi
exec node /app/server/index.js
