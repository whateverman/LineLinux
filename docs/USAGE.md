# Using LINE Linux

[Installation and sign-in](../README.md)

Use Enter to send, Shift+Enter for a newline, the paperclip for a file, or paste an image or drag a file in. Select **Send as file** to skip video preview generation.

## Spellcheck

English (US) spelling is checked locally as you type in the message box. Right-click a red underline or place the cursor in the word and press **Shift+F10**. Choose a suggestion, or use **Ignore word** for the rest of this window. Press **Ctrl+Z** to undo a correction. The login fields and received messages are never spellchecked by the app.

The local checker uses `/usr/bin/aspell` and the US English dictionary (Ubuntu packages `aspell` and `aspell-en`). Text editing and sending continue to work without them. No cloud spelling service is used.

[Correction menu](../test/spelling.png)

## Appearance

Open **⋯** at the bottom left and switch **Dark mode** on or off. This works before sign-in and changes the whole window immediately. The app defaults to light and remembers only the theme name in `$XDG_CONFIG_HOME/line-linux/theme` (normally `~/.config/line-linux/theme`). Both modes share this preference. When signed in, the same menu includes **Notifications** and **Log out**.

[Dark mode and settings preview](../test/dark.png)

## Close, reopen and quit

On Ubuntu, **×** closes the browser window to the LINE icon in the top bar. The session stays connected and notifications keep working. Open the icon menu and choose **Show LINE Linux**, or start LINE Linux again. The same session, last conversation and unsent text return. The app keeps that text in memory only. Unsent attachments and the browser preview cache do not survive closing the window. Use the ordinary minimize button to keep the full browser view in the Dash.

Choose **Quit** from the tray menu, **Quit LINE Linux** from the launcher menu, or run `npm run quit` to stop the app. Quit attempts to log out and removes the temporary browser profile. Use **Log out** to sign out while leaving the sign-in window open. The isolated Keep Memo mode has its own tray icon and can also be stopped with `npm run quit -- --memo`.

Tray mode uses the desktop StatusNotifier host, GJS, GTK 3 and Ayatana AppIndicator. If the tray is unavailable, closing the window exits instead of leaving an invisible session.

The tray shows the total number of unread messages next to the LINE icon. Ubuntu Dock shows the same total as a badge on the Dash launcher when icon badges are enabled. Pin the launcher to keep it in the Dash while the window is closed. Counts include muted chats, exclude Keep Memo and the LINE login-alert chat, and continue updating when the window is closed to the tray. At zero the counter disappears.

## Desktop notifications, avatars and stickers

Right-click a person or group in the list and choose **Mute** or **Unmute**, or click the bell in the chat header. The app updates the contact or group setting and checks it with LINE before changing the bell icon. The browser’s default context menu is disabled throughout the app. A crossed-out bell identifies muted chats. You can mute a chat without opening it or marking it read.

[Right-click menu](../test/mute.png)

Keep the app running or minimized to receive GNOME notifications. Choose **⋯ → Notifications** to mute alerts for this session or send a local test banner. On GNOME the app uses GJS to keep a single D-Bus connection open until the app exits. This keeps the notifications associated with the LINE Linux launcher. Desktops without GJS use `notify-send`. Incoming alerts and the test button request the desktop theme’s `message-new-instant` sound. GNOME’s sound effects and per-app notification sound settings control playback. Notifications show the conversation name and type of message. They omit the message body. The app suppresses duplicate messages, your own sends, history, muted rooms where LINE supplies a mute flag and the active conversation while you’re reading it. It periodically checks the latest messages for missed updates.

Contacts, groups, individual senders and your profile use LINE’s photo service when available. Initials and group icons appear when photos are missing. The browser loads images directly from the LINE profile and sticker CDNs.

Use the smile button to insert regular emoji at the cursor. Choose a LINE emoji or sticker to preview, then select Send to send it separately. Text drafts are preserved. The first picker contains 24 LINE emoji and three starter sticker packs from the [LINE emoji](https://developers.line.biz/en/docs/messaging-api/emoji-list/) and [sticker](https://developers.line.biz/en/docs/messaging-api/sticker-list/) catalogs. Recently sent stickers are discovered in the messages loaded this session. Full purchases and sticker shop sync are unavailable. LINE may reject packs unavailable to your account. Stickers are sent as native LINE sticker metadata, not encrypted attachments. The app displays standard and animated stickers and inline LINE emoji. It does not play sticker sounds.

[Emoji preview](../test/emoji.png) · [Sticker preview](../test/stickers.png)

## Read receipts

Sent messages show **Read** above their send time in direct chats. In groups, **Read 2** means LINE reported two readers. The app shows only the count. No label appears for Keep Memo, incoming messages, or messages with no confirmed receipt. A missing label does not prove a message is unread. Receipts refresh when you open the chat, when LINE reports a read, and during periodic sync of the active chat. These lookups do not mark incoming messages read.

[Group read status](../test/receipts.png)

## Sync contacts, groups and chats

`npm start` opens normal messaging mode. The email login uses the same iPad profile as the private test. Sending in this mode reaches the selected person or group. The automated Keep Memo transfer test is disabled.

- **Chats** loads conversation pages, latest activity and unread counts. Open a conversation for up to 40 recent messages. Encrypted previews may show “Encrypted message” until the conversation is opened. The chat toolbar refreshes recent messages.
- The desktop hides the LINE login-alert chat and leaves its read status untouched. Review these security messages in LINE on your phone.
- **Contacts** lists LINE friends, including people with no recent messages. **Groups** lists joined groups, including quiet ones. Each view has its own search. Click a name to open the corresponding conversation.
- Use the refresh button below the list to resync all three lists. The app also listens for incoming messages and membership changes. Missing data from a failed service is flagged at the bottom. Viewing the latest message in a focused chat sends a read receipt to LINE. This updates the phone’s unread count and can show the sender that you’ve read their message. Background sync, search, and loading history alone do not send receipts. If LINE rejects a read receipt, the badge remains and the chat refresh button retries it.
- This is an in-memory view of LINE Talk. It excludes OpenChat, pending group invites and full historical archives. The terminal reports totals and service status without names or messages.

[Contacts preview](../test/contacts.png) · [Groups preview](../test/groups.png)

## Private test on your phone

Start with `npm run memo` for the isolated Keep Memo test. This mode skips directory sync.

1. In LINE on the main phone, check that **Settings → Account → Allow login** is enabled. In the Linux window enter the registered email and password. The [LINEJS password flow](https://linejs.evex.land/docs/auth) uses an iPad client profile. Confirm the displayed PIN in LINE on your phone only for a login you just initiated. Never share these with anyone.
2. After sign-in, open **Keep Memo** on the phone. Send the exact phrase shown in the Linux window to Keep Memo only. The client binds to the first live direct chat where your own account sends that phrase. It cannot independently confirm the chat's identity. If you used a different chat by mistake, log out before sending anything from the desktop.
3. Select **Test Keep Memo transfers** and confirm. The test sends one line of text, a PNG color chart, a silent two-second MP4 and a TXT file. It reads the latest history from LINE and compares the returned text and downloaded bytes to the originals. Check the four results in the status bar. If the transfer is interrupted, check Keep Memo before retrying to avoid duplicate sends.
4. Open the image and play the clip on your phone. Send your own small text, image, video and document from the phone to Keep Memo. Check that the Linux window receives them and that they open correctly. The refresh icon reloads up to 40 recent messages. Only a live account can verify sync and official client playback.
5. Choose **⋯ → Log out** to end the session. Use the Keep Memo tray menu’s **Quit** action to exit completely. Check linked devices on the phone if logout fails.

**Limits.** This test relies on the phone's outgoing message being synchronized as a direct chat. If the phrase never appears, pairing stays closed. A private self-chat cannot establish compatibility with other recipients or group chats. There is a 25 MiB limit per attachment. The UI supports PNG, JPEG, WebP, GIF and MP4, and sends other formats as files. Expired or previously encrypted history can be unavailable. If an encrypted send fails, the app does not retry in plaintext.

## Local data and tests

Password saving, Brave analytics and its first-run notice are disabled only in the temporary profile. Your regular browser settings are untouched. The unmodified [LINE app icon](https://www.line.me/en/logo) belongs to LY Corporation.

Image and video previews load near the visible part of a chat. Reopening a conversation reuses up to 100 recent previews or 64 MiB, whichever comes first. This in-memory cache clears on reload, logout or exit. The conversation follows the latest message as media loads unless you scroll up to read earlier messages.

The Node backend listens only on loopback. The browser uses a temporary profile, a one-time launch token and a key that is invalidated when the window closes. The backend keeps credentials, LINE session data and recent messages in memory. It does not save credentials or chat history to project files. A browser crash may leave temporary files. Downloads you choose to save remain in the browser's download directory.

For a source checkout, follow the [build instructions](../README.md#build-from-source) first. Run `npm test` for browser and adapter checks. On GNOME, run `LINE_TEST_BANNER=1 npm test` to include a real desktop test that updates a test banner after 1.5 seconds. Leave the banner open during the check. No messages are sent to LINE. The tests use a simulated LINE service and exercise the installed library at isolated boundaries. No test logs in to a live account. The browser tests use the installed Brave or `LINE_BROWSER`. Run `SHOTS=1 npm test` to regenerate the [login](../test/login.png), [chat](../test/chats.png) and [media](../test/media.png) screenshots from local fixtures.
