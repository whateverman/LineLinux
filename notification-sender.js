// Run by GJS, not Node. GNOME removes app-associated notifications when
// their D-Bus sender disconnects. Keep one connection until Node closes stdin.
import Gio from 'gi://Gio'
import GioUnix from 'gi://GioUnix'
import GLib from 'gi://GLib'

const input = new Gio.DataInputStream({ base_stream: new GioUnix.InputStream({ fd: 0 }) })
const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null)
const hints = {
  'desktop-entry': new GLib.Variant('s', 'brave-127.0.0.1__linelinux-Default'),
  category: new GLib.Variant('s', 'im.received'),
  'sound-name': new GLib.Variant('s', 'message-new-instant'),
  urgency: new GLib.Variant('y', 1),
}
while (true) {
  const [line] = input.read_line_utf8(null)
  if (line === null) break
  try {
    const { title, body, replaceId } = JSON.parse(line)
    const reply = bus.call_sync(
      'org.freedesktop.Notifications',
      '/org/freedesktop/Notifications',
      'org.freedesktop.Notifications',
      'Notify',
      new GLib.Variant('(susssasa{sv}i)', [
        'LINE Linux',
        replaceId,
        ARGV[0],
        title,
        body,
        [],
        hints,
        6000,
      ]),
      new GLib.VariantType('(u)'),
      Gio.DBusCallFlags.NONE,
      5000,
      null,
    )
    print(reply.deepUnpack()[0])
  } catch {
    print(0)
  }
}
