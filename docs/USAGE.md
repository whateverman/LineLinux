# Using LINE Linux

[Installation and sign-in](../README.md)

Use Enter to send, Shift+Enter for a newline, the paperclip for a file, or paste an image or drag a file in. Select **Send as file** to skip video preview generation.

## Replies, links and media

Right-click a message and select **Reply**. Send text, a LINE emoji or a sticker. Click a quote to jump to the original when loaded. Cancel a reply with **×** before attaching a file. Draft text and the reply target follow the conversation across chat switches and restarts. Unsent attachments are not saved.

HTTP, HTTPS and www links open in the default browser when clicked. The first link gets a local preview card based on its domain and path. Displaying the card makes no request to the destination. Images and videos appear without download bars. Click an image to enlarge it or the play overlay to start a video. Right-click the media and choose **Download**. Other files retain their download buttons.

## Spellcheck

English (US) spelling is checked locally as you type in the message box. Right-click a red underline or place the cursor in the word and press **Shift+F10**. Choose a suggestion, or use **Ignore word** for the rest of this window. Press **Ctrl+Z** to undo a correction. The login fields and received messages are never spellchecked by the app.

The local checker uses `/usr/bin/aspell` and the US English dictionary (Ubuntu packages `aspell` and `aspell-en`). Text editing and sending continue to work without them. No cloud spelling service is used.

[Correction menu](../test/spelling.png)

## Appearance

Open **⋯** at the bottom left and switch **Dark mode** on or off. This works before sign-in and changes the whole window immediately. The app defaults to light and saves the theme name in `$XDG_CONFIG_HOME/line-linux/theme` (normally `~/.config/line-linux/theme`). Both modes share this preference. When signed in, the same menu includes **Notifications** and **Log out**.

[Dark mode and settings preview](../test/dark.png)

## Close, reopen and quit

Click **×** in the chat header or press **Esc** to close the conversation and keep your text draft. The app stays connected with no chat selected. Escape dismisses an open menu, picker or chat search first.

On Ubuntu, **×** closes the browser window to the LINE icon in the top bar. The session stays connected and notifications keep working. Open the icon menu and choose **Show LINE Linux**, or start LINE Linux again. The same session, last conversation and unsent text return. The app saves text drafts separately for each chat. Unsent attachments and the browser preview cache do not survive closing the window. Use the ordinary minimize button to keep the full browser view in the Dash.

Choose **Quit** from the tray menu, **Quit LINE Linux** from the launcher menu, or run `npm run quit` to stop the app. Quit removes the temporary browser profile and leaves your linked LINE session in your desktop keyring. Only the regular messaging mode saves a session. On reopening, LINE Linux checks the saved token with LINE and verifies the account before loading conversations. Unlock your keyring if prompted. A temporary connection failure leaves the saved session intact. Choose **Retry** when the connection returns. LINE can expire or revoke the session, requiring another sign-in.

Choose **⋯ → Log out** to remove the saved session and request sign-out from LINE. If remote logout fails or you use **Forget saved session** while offline, check linked devices on your phone. If the keyring cannot be cleared, unlock it and try logging out again. Sign out before uninstalling to remove the keyring entry. The isolated Keep Memo mode has its own tray icon and can also be stopped with `npm run quit -- --memo`.

Only one regular client can use the saved session at a time. Without a tray, a second launch exits and leaves the existing window running. The app uses an empty `~/.line-linux.lock` file for this check. Linux releases the lock when the app exits, even after a crash.

Tray mode uses the desktop StatusNotifier host, GJS, GTK 3 and Ayatana AppIndicator. If the tray is unavailable, closing the window exits instead of leaving an invisible session.

Enable **⋯ → Start at login** to start the normal client in the tray on your next desktop login. The setting creates a per-user XDG autostart entry. Disable it before moving a source checkout. Without a usable tray the window opens normally.

The tray and Ubuntu Dock count new unread messages arriving while the window is hidden, minimized or unfocused. Returning to the window clears the application badge. Each chat keeps its own unread count until read. The application badge includes muted chats and excludes Keep Memo, login alerts, messages sent by you and restored history.

## Desktop notifications, avatars and stickers

Right-click a person or group in the list and choose **Mute** or **Unmute**, or click the bell in the chat header. The app updates the contact or group setting and checks it with LINE before changing the bell icon. The browser’s default context menu is disabled throughout the app. A crossed-out bell identifies muted chats. You can mute a chat without opening it or marking it read.

[Right-click menu](../test/mute.png)

Keep the app running or minimized to receive GNOME notifications. Choose **⋯ → Notifications** to mute alerts for this session or send a local test banner. On GNOME the app uses GJS to keep a single D-Bus connection open until the app exits. This keeps the notifications associated with the LINE Linux launcher. Desktops without GJS use `notify-send`. Incoming alerts and the test button request the desktop theme’s `message-new-instant` sound. GNOME’s sound effects and per-app notification sound settings control playback. Notifications show the conversation name and type of message. They omit the message body. The app suppresses duplicate messages, your own sends, history, muted rooms where LINE supplies a mute flag and messages arriving while the window has focus. It periodically checks the latest messages for missed updates.

Contacts, groups, individual senders and your profile use LINE’s photo service when available. Groups without a photo use two available participant photos. Initials and group icons are the fallback. The browser loads images directly from the LINE profile and sticker CDNs.

Use the smile button to insert regular emoji at the cursor. Choose a LINE emoji or sticker to preview, then select Send to send it separately. Text drafts are preserved. The first picker contains 24 LINE emoji and three starter sticker packs from the [LINE emoji](https://developers.line.biz/en/docs/messaging-api/emoji-list/) and [sticker](https://developers.line.biz/en/docs/messaging-api/sticker-list/) catalogs. Recently sent stickers are discovered in the messages loaded this session. Full purchases and sticker shop sync are unavailable. LINE may reject packs unavailable to your account. Stickers are sent as native LINE sticker metadata, not encrypted attachments. The app displays standard and animated stickers and inline LINE emoji. It does not play sticker sounds.

[Emoji preview](../test/emoji.png) · [Sticker preview](../test/stickers.png)

## Reactions

Hover over a message and click the smiley, or right-click the message. Choose one of the six default reactions. Select another to change it or click the highlighted reaction again to remove yours. Counts below the message include your reaction. LINE allows [reactions for seven days](https://help.line.me/line/smartphone?contentId=20020725&lang=en). The picker is unavailable in Keep Memo, private test mode and known bot chats. Received Unicode and supported custom LINE emoji appear separately. An unrecognized reaction still contributes to an “Other reaction” count. The picker sends the six predefined reactions. Reopen or refresh a chat to reconcile recent reactions if an update was missed.

## Read receipts

Sent messages show **Read** above their send time in direct chats. In groups, **Read 2** means LINE reported two readers. The latest confirmed read position for each identified reader has a small photo or initial. Hover over it to see the reader’s name. Some LINE clients provide counts only. No label appears for Keep Memo, incoming messages, or messages with no confirmed receipt. A missing label does not prove a message is unread. Receipts refresh when you open the chat, when LINE reports a read, and during periodic sync of the active chat. These lookups do not mark incoming messages read.

[Group read status](../test/receipts.png)

## Sync contacts, groups and chats

`npm start` opens normal messaging mode. The email login uses the same iPad profile as the private test. Sending in this mode reaches the selected person or group. The automated Keep Memo transfer test is disabled.

- **Chats** loads conversation pages, latest activity and unread counts. Open a conversation for up to 40 recent messages. After directory sync the app checks eligible chats for missing history one at a time. The chat list uses the most recent readable cached preview. History retrieval alone sends no read receipt. The chat toolbar refreshes recent messages.
- The desktop hides the LINE login-alert chat and leaves its read status untouched. Review these security messages in LINE on your phone.
- **Contacts** lists LINE friends, including people with no recent messages. **Groups** lists joined groups, including quiet ones. Each view has its own search. Click a name to open the corresponding conversation.
- Use the refresh button below the list to resync all three lists. The app also listens for incoming messages and membership changes. Missing data from a failed service is flagged at the bottom. Viewing the latest message in a focused chat sends a read receipt to LINE. This updates the phone’s unread count and can show the sender that you’ve read their message. Background sync, search, and loading history alone do not send receipts. If LINE rejects a read receipt, the badge remains and the chat refresh button retries it.
- This is a recent-history view of LINE Talk. It excludes OpenChat, pending group invites and full historical archives. The terminal reports totals and service status without names or messages.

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

The Node backend listens only on loopback. The browser uses a temporary profile, a one-time launch token and a key that is invalidated when the window closes. The backend saves the regular account’s access token, account ID, request sequence, refresh data when available and its own LINE encryption keys in the Linux Secret Service under **LINE Linux session**. The same keyring entry holds a random key for the AES-256-GCM encrypted local history and draft cache at `$XDG_DATA_HOME/line-linux/history.bin` (normally `~/.local/share/line-linux/history.bin`). It retains up to 150 messages per chat and 10,000 overall, including attachment descriptors and reaction data. Attachment downloads can still expire. The cache is removed at logout. Passwords and verification codes are never saved. The private Keep Memo mode does not use this cache. There is no plaintext file fallback. The isolated Keep Memo test uses a separate in-memory login and attempts to sign out on quit. A browser crash may leave temporary files. Downloads you choose to save remain in the browser's download directory.

For a source checkout, follow the [build instructions](../README.md#build-from-source) first. Run `npm test` for browser and adapter checks. On GNOME, run `LINE_TEST_BANNER=1 npm test` to include a real desktop test that updates a test banner after 1.5 seconds. Leave the banner open during the check. No messages are sent to LINE. The tests use a simulated LINE service and exercise the installed library at isolated boundaries. No test logs in to a live account. The browser tests use the installed Brave or `LINE_BROWSER`. Run `SHOTS=1 npm test` to regenerate the [login](../test/login.png), [chat](../test/chats.png) and [media](../test/media.png) screenshots from local fixtures.

## Typing and presence

When LINE delivers a typing event, the chat header and conversation list show it for up to six seconds after the latest update. The indicator clears on a stop event or a new message from that participant. This client never broadcasts typing or stores typing events. In direct chats the header can show a relative time if an explicit last-active timestamp is supplied. The current LINEJS contact schema normally omits it. Message times, profile updates and read receipts are never treated as online status.
