# LINE Linux

An unofficial LINE desktop client for Linux. Chat with friends and groups, share files, and keep up with conversations from the GNOME desktop. [LINEJS](https://github.com/evex-dev/linejs) connects to LINE, and a local Node.js service opens the interface in a dedicated Chromium-based window.

[Download releases](https://github.com/whateverman/LineLinux/releases) · [Build from source](#build-from-source) · [User guide](docs/USAGE.md) · [Release guide](docs/RELEASING.md)

> **Independent project.** This client is not affiliated with LY Corporation. It uses an unofficial connection that may stop working or lead to account restrictions. You need an existing LINE account and a phone for verification.

![LINE Linux in dark mode showing a sample group chat with reactions, a quoted reply and read receipts](test/chat-dark.png)

## Features

- Resume a saved session with the Linux desktop keyring. Sign out from Settings to forget the account.
- Reply to messages, follow clickable links and view local link cards. React with the six standard reactions and see supported custom LINE emoji.
- Keep encrypted drafts across restarts and load missing history in the background.
- Start in the tray at desktop login with **Settings → Start at login**.
- Sync friends, groups and recent chats. Search conversations and see read receipts.
- Send text, images, videos and files up to 25 MiB. Use emoji, stickers and Keep Memo.
- Get desktop notifications, mute individual chats and see unread counts in the tray and Ubuntu Dock.
- Switch between [light and dark themes](test/dark.png) and use [offline English spellcheck](test/spelling.png).

Each recent-history request loads up to 40 messages. The local cache retains up to 150 messages per chat and 10,000 overall. Full history, OpenChat and complete purchased sticker libraries are unavailable.

## Install on Ubuntu

The installer targets **Ubuntu 24.04, 64-bit Intel or AMD (amd64)**. It bundles Node.js and production dependencies. The browser is a separate installation. Brave is the tested choice for GNOME integration. Google Chrome and Chromium are also detected.

1. Install [Brave](https://brave.com/linux/) or another supported browser.
2. Download the matching `.deb` and `.deb.sha256` files from [GitHub Releases](https://github.com/whateverman/LineLinux/releases). If there is no published release yet, [build the package locally](#build-from-source).
3. In the download directory, set the version to the release you downloaded, without the leading `v`. Check the file and install it only if the checksum passes.

   ```bash
   version=0.3.2
   file="line-linux_${version}_amd64.deb"
   sha256sum -c "$file.sha256" && sudo apt install "./$file"
   ```

4. Launch **LINE Linux** from Applications or run `line-linux`. Check the installed version with `line-linux --version`.

To upgrade, quit the running app and install the newer package the same way. To uninstall, quit and run `sudo apt remove line-linux`.

## Sign in and use LINE

1. On your phone, enable **Settings → Account → Allow login** in LINE.
2. Enter your registered LINE email and password in the Linux app. Confirm the displayed PIN on your phone only if you initiated the sign-in. The linked session may appear as an iPad.
3. Select a conversation. Opening a chat and viewing its latest message can send a read receipt. Review LINE login alerts on your phone.

With an active tray, closing the window keeps the session running. Use the tray menu’s **Quit** action to exit. Your next launch automatically resumes the linked session unless LINE has expired or revoked it. Choose **⋯ → Log out** to clear it and sign out. Without tray support, closing the window exits the app.

The normal app stores the LINE access token, token refresh data when available, device encryption keys and request sequence in your desktop Secret Service. The app never saves your password or PIN. Recent chats and text drafts are cached locally with an account-bound encryption key in the same keyring. Logging out removes the cache. The browser window uses an isolated temporary profile and connects to a loopback server. Theme preferences and files you download persist. An abnormal exit can leave temporary files. See the [user guide](docs/USAGE.md) for notification settings, the optional Keep Memo transfer check and data handling.

## Build from source

These steps target Ubuntu 24.04 on x86-64. You need a supported browser and [nvm](https://github.com/nvm-sh/nvm#installing-and-updating) or a matching [Node.js](https://nodejs.org/en/download) installation.

### 1. Install desktop and packaging tools

```bash
sudo apt update
sudo apt install git ca-certificates curl xz-utils util-linux xdg-utils dpkg desktop-file-utils \
  gjs python3-gi gir1.2-secret-1 gnome-keyring gir1.2-gtk-3.0 gir1.2-ayatanaappindicator3-0.1 libnotify-bin \
  aspell aspell-en fonts-noto-core fonts-noto-color-emoji
```

### 2. Clone the repository and install dependencies

```bash
git clone https://github.com/whateverman/LineLinux.git
cd LineLinux
nvm install
nvm use
npm ci --ignore-scripts
```

The two `nvm` commands use the Node.js version in [`.nvmrc`](.nvmrc). Skip them if that version is already active. The source runs directly as JavaScript.

### 3. Test and run

```bash
npm test
npm start
```

The tests use simulated accounts and a local browser. They do not log in to LINE. By default the tests look for Brave in `/opt/brave.com/brave/brave`. For another browser, set `LINE_BROWSER` to its executable before testing or running, for example `export LINE_BROWSER=/usr/bin/google-chrome`.

To exit a tray session from a second terminal in the project directory, run `npm run quit`.

### 4. Build the distributable installer

```bash
npm run build
version=$(node -p "require('./package.json').version")
(cd dist && sha256sum -c "line-linux_${version}_amd64.deb.sha256")
sudo apt install "./dist/line-linux_${version}_amd64.deb"
```

The build runs without root privileges. It installs production dependencies in a temporary directory, verifies the pinned Node.js archive and produces a versioned Debian package plus its SHA-256 file in `dist/`. Only the final installation step uses `sudo`.

## Releases

[package.json](package.json) defines the app version. A matching Git tag such as `v0.1.0` triggers a build and creates a **draft** GitHub Release for review. See [Creating a release](docs/RELEASING.md) for the first tag, version bumps, verification and manual uploads.

## Contributors

- [Dobry Todorov](https://github.com/whateverman) — project lead, feature direction and testing on Linux and Android.
- [OpenAI Codex](https://openai.com/codex/) — AI coding assistant for implementation, automated tests, packaging and documentation.

## License

Original project code is available under the [MIT License](LICENSE). LINE branding, sticker artwork and third-party components retain their respective rights and licenses. See [third-party notices](THIRD_PARTY_NOTICES.md).
