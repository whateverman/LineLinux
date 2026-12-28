// GNOME/Ubuntu status icon. GApplication forwards subsequent launches to the
// existing Node session instead of starting another LINE login.
import GLib from 'gi://GLib'
import Gio from 'gi://Gio'
import GioUnix from 'gi://GioUnix'
import Gtk from 'gi://Gtk?version=3.0'
import Indicator from 'gi://AyatanaAppIndicator3?version=0.1'
import System from 'system'

const [icon, mode, command, desktopId] = ARGV
const memo = mode === 'memo'
const app = new Gio.Application({
  application_id: memo ? 'org.linelinux.Preview.Memo' : 'org.linelinux.Preview',
  flags: Gio.ApplicationFlags.FLAGS_NONE,
})
let indicator
let visible = false

function setup() {
  Gtk.init(null)
  const menu = new Gtk.Menu()
  const toggle = new Gtk.MenuItem()
  const quit = new Gtk.MenuItem({ label: 'Quit' })
  const title = memo ? 'LINE Linux · Keep Memo' : 'LINE Linux'
  toggle.set_label('Show ' + title)
  toggle.connect('activate', () => print(visible ? 'hide' : 'show'))
  quit.connect('activate', () => print('quit'))
  menu.append(toggle)
  menu.append(new Gtk.SeparatorMenuItem())
  menu.append(quit)
  menu.show_all()
  indicator = Indicator.Indicator.new(
    memo ? 'line-linux-memo' : 'line-linux',
    icon,
    Indicator.IndicatorCategory.COMMUNICATIONS,
  )
  indicator.set_title(title)
  indicator.set_menu(menu)
  indicator.set_status(Indicator.IndicatorStatus.ACTIVE)

  let unread = 0
  function badge(count) {
    unread = count
    // The panel draws the label at its native font size, even on HiDPI screens.
    indicator.set_label(count ? String(count) : '', '')
    if (memo || !desktopId) return
    app
      .get_dbus_connection()
      .emit_signal(
        null,
        '/com/canonical/Unity/LauncherEntry',
        'com.canonical.Unity.LauncherEntry',
        'Update',
        new GLib.Variant('(sa{sv})', [
          'application://' + desktopId,
          { count: new GLib.Variant('x', count), 'count-visible': new GLib.Variant('b', count > 0) },
        ]),
      )
  }
  const input = new Gio.DataInputStream({ base_stream: new GioUnix.InputStream({ fd: 0 }) })
  function update() {
    input.read_line_async(0, null, (stream, result) => {
      const [line] = stream.read_line_finish_utf8(result)
      if (line === null) {
        badge(0)
        indicator.set_status(Indicator.IndicatorStatus.PASSIVE)
        app.quit()
        return
      }
      if (/^unread [0-9]+$/.test(line)) badge(Number(line.slice(7)))
      else {
        visible = line === 'open'
        toggle.set_label((visible ? 'Hide ' : 'Show ') + title)
        if (visible && unread) badge(unread)
      }
      update()
    })
  }
  update()
}

const quit = new Gio.SimpleAction({ name: 'quit' })
quit.connect('activate', () => print('quit'))
app.add_action(quit)
let initial = command === 'background'
app.connect('activate', () => {
  if (!initial) print('show')
  initial = false
})
app.register(null)
if (!app.get_dbus_connection()) System.exit(2)
if (app.get_is_remote()) {
  if (command === 'quit') app.activate_action('quit', null)
  else if (command !== 'background') app.activate()
  app.get_dbus_connection().flush_sync(null)
  System.exit(0)
}
if (command === 'quit') System.exit(0)
try {
  const host = app
    .get_dbus_connection()
    .call_sync(
      'org.kde.StatusNotifierWatcher',
      '/StatusNotifierWatcher',
      'org.freedesktop.DBus.Properties',
      'Get',
      new GLib.Variant('(ss)', ['org.kde.StatusNotifierWatcher', 'IsStatusNotifierHostRegistered']),
      null,
      Gio.DBusCallFlags.NONE,
      2000,
      null,
    )
  if (!host.deepUnpack()[0].unpack()) System.exit(2)
  setup()
} catch (error) {
  printerr('Tray unavailable: ' + error.message)
  System.exit(2)
}
if (command === 'background') {
  print('background')
  // The initial activation starts sync without showing a window.
}
app.hold()
System.exit(app.run(['line-linux']))
