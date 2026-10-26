#!/bin/bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
if ! NODE_BIN="$(command -v node)"; then
  echo "Cannot build T3 Space: node was not found in PATH. Install Node.js and try again." >&2
  exit 1
fi
NODE_BIN="$(cd "$(dirname "$NODE_BIN")" && pwd)/$(basename "$NODE_BIN")"

cd "$REPO_DIR"
npx vite build --config vite.t3.config.ts

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/t3-space.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
ICONSET="$WORK_DIR/AppIcon.iconset"
APP="$WORK_DIR/T3 Space.app"
mkdir -p "$ICONSET" "$APP/Contents/MacOS" "$APP/Contents/Resources"

# Keep generated icons out of the repo.
for SIZE in 16 32 128 256 512; do
  sips -z "$SIZE" "$SIZE" "$REPO_DIR/t3/app/icon-1024.png" --out "$ICONSET/icon_${SIZE}x${SIZE}.png" >/dev/null
  DOUBLE=$((SIZE * 2))
  sips -z "$DOUBLE" "$DOUBLE" "$REPO_DIR/t3/app/icon-1024.png" --out "$ICONSET/icon_${SIZE}x${SIZE}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>T3 Space</string>
  <key>CFBundleDisplayName</key><string>T3 Space</string>
  <key>CFBundleIdentifier</key><string>local.t3space</string>
  <key>CFBundleExecutable</key><string>T3 Space</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
</dict>
</plist>
PLIST

# Finder does not use the terminal's PATH.
{
  printf '#!/bin/bash\n'
  printf 'exec %q %q >/dev/null 2>&1\n' "$NODE_BIN" "$REPO_DIR/t3/launch.mjs"
} > "$APP/Contents/MacOS/T3 Space"
chmod +x "$APP/Contents/MacOS/T3 Space"

# Next to T3 Code (Nightly).
DEST="/Applications/T3 Space.app"
rm -rf "$DEST"
mv "$APP" "$DEST"
touch "$DEST"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST"
