#!/usr/bin/env bash
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ "$(uname -sm)" == "Linux x86_64" ]] || fail 'Build on x86-64 Linux.'
version=$(node -p "require('./package.json').version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Expected a stable X.Y.Z version.'
node -e "const lock = require('./package-lock.json')
  if ([lock.version, lock.packages[''].version].some(v => v !== process.argv[1]))
    throw Error('Update package-lock.json with npm version before building')" "$version"

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
root="$work/package"
app="$root/usr/lib/line-linux"
docs="$root/usr/share/doc/line-linux"
desktop="$root/usr/share/applications/brave-127.0.0.1__linelinux-Default.desktop"
install -d "$root/DEBIAN" "$root/usr/bin" "$docs" "$app/ui" "$app/samples" dist

# Only package known runtime files, even in a checkout with local files or credentials.
install -m644 package.json package-lock.json main.js server.js line.js login.js sync.js \
  cache.js autostart.js session-store.js keyring.py receipts.js spell.js tray.js notifications.js notification-sender.js "$app/"
install -m644 ui/{index.html,app.js,links.js,reactions.js,expressions.js,spelling.js,style.css,line.png} "$app/ui/"
install -m644 samples/{bars.png,check.txt,motion.mp4} "$app/samples/"
(cd "$app" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
[[ ! -e "$app/node_modules/playwright" ]] || fail 'Unexpected development dependency.'

# The desktop launcher cannot rely on an interactive shell or a user's Node installation.
runtime=$(<.nvmrc)
archive="node-v$runtime-linux-x64.tar.xz"
sha256=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
if [[ -z "${NODE_ARCHIVE:-}" ]]; then
  NODE_ARCHIVE="$work/$archive"
  curl --fail --silent --show-error --location --proto '=https' --retry 3 \
    "https://nodejs.org/dist/v$runtime/$archive" -o "$NODE_ARCHIVE"
fi
printf '%s  %s\n' "$sha256" "$NODE_ARCHIVE" | sha256sum --check -
tar -xJf "$NODE_ARCHIVE" -C "$work" "node-v$runtime-linux-x64/bin/node" "node-v$runtime-linux-x64/LICENSE"
install -m755 "$work/node-v$runtime-linux-x64/bin/node" "$app/node"
install -m644 "$work/node-v$runtime-linux-x64/LICENSE" "$docs/node-LICENSE"
install -m644 LICENSE "$docs/copyright"
install -m644 THIRD_PARTY_NOTICES.md "$docs/"
install -Dm644 packaging/line-linux.desktop "$desktop"
desktop-file-validate "$desktop"
cat > "$root/usr/bin/line-linux" <<'LAUNCH'
#!/bin/sh
exec /usr/lib/line-linux/node /usr/lib/line-linux/main.js "$@"
LAUNCH
chmod 755 "$root/usr/bin/line-linux"
# Smoke test the staged runtime with the production-only dependency tree.
[[ "$("$app/node" --version)" == "v$runtime" ]] || fail 'Unexpected Node.js version.'
[[ "$("$app/node" "$app/main.js" --version)" == "$version" ]] || fail 'Unexpected app version.'

cat > "$root/DEBIAN/control" <<CONTROL
Package: line-linux
Version: $version
Section: net
Priority: optional
Architecture: amd64
Maintainer: Dobry Todorov <whateverman@users.noreply.github.com>
Homepage: https://github.com/whateverman/LineLinux
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: util-linux, xdg-utils, python3, python3-gi, gir1.2-secret-1, gnome-keyring, libc6 (>= 2.28), libstdc++6, libgcc-s1, gjs (>= 1.80), gir1.2-gtk-3.0, gir1.2-ayatanaappindicator3-0.1, brave-browser | google-chrome-stable | chromium | chromium-browser
Recommends: aspell, aspell-en, fonts-noto-core, fonts-noto-color-emoji
Description: Unofficial LINE desktop client for Linux
 Chat with LINE contacts and groups using a local Node.js backend and
 a Chromium-based app window. An existing LINE account is required.
CONTROL

file="line-linux_${version}_amd64.deb"
dpkg-deb --root-owner-group -Zxz -z5 --threads-max=2 --build "$root" "$work/$file"
install -m644 "$work/$file" "dist/$file"
(cd dist && sha256sum "$file" > "$file.sha256" && sha256sum --check "$file.sha256")
printf 'Release assets: dist/%s and dist/%s.sha256\n' "$file" "$file"
