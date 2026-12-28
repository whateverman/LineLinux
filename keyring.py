"""One private LINE Linux session in the desktop Secret Service."""
import sys

import gi

gi.require_version("Secret", "1")
from gi.repository import Secret

schema = Secret.Schema.new(
    "org.linelinux.Session", Secret.SchemaFlags.NONE,
    {"application": Secret.SchemaAttributeType.STRING},
)
attributes = {"application": "line-linux-iosipad-v1"}


def lookup():
    return Secret.password_lookup_sync(schema, attributes, None)


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "load":
        sys.stdout.write(lookup() or "")
    elif action == "save":
        value = sys.stdin.read()
        if not value or not Secret.password_store_sync(
            schema, attributes, Secret.COLLECTION_DEFAULT, "LINE Linux session", value, None
        ):
            sys.exit(1)
    elif action == "clear":
        Secret.password_clear_sync(schema, attributes, None)
        if lookup() is not None:
            sys.exit(1)
    else:
        sys.exit(1)
