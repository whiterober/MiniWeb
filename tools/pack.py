"""Package the MiniWeb extension into an Edge Add-ons upload zip.

Usage:
    python tools/pack.py            # preflight + build zip
    python tools/pack.py --no-check # build zip only

The zip only contains files that ship with the extension; backups, notes and
development tooling never enter the package.
"""

import hashlib
import json
import os
import subprocess
import sys
import zipfile

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHIP_DIRS = ["_locales", "background", "content", "launcher", "options", "action-popup", "icons"]
SHIP_FILES = [
    "manifest.json",
    "LICENSE",
    "certification-notes-en.txt",
    "miniweb-custom-css.txt",
    "flame-custom-css.txt",
]
EXCLUDED_NAMES = {"Thumbs.db", ".DS_Store"}


def iter_package_files():
    for name in SHIP_FILES:
        path = os.path.join(ROOT, name)
        if os.path.isfile(path):
            yield path
        else:
            print("[WARN] missing ship file: " + name)
    for directory in SHIP_DIRS:
        base = os.path.join(ROOT, directory)
        if not os.path.isdir(base):
            print("[WARN] missing ship dir: " + directory)
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames.sort()
            for filename in sorted(filenames):
                if filename in EXCLUDED_NAMES:
                    continue
                yield os.path.join(dirpath, filename)


def main():
    manifest_path = os.path.join(ROOT, "manifest.json")
    with open(manifest_path, encoding="utf-8") as f:
        manifest = json.load(f)
    version = manifest["version"]

    if "--no-check" not in sys.argv:
        proc = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "preflight.py")])
        if proc.returncode != 0:
            print("PACK_ABORT preflight failed")
            return 1

    zip_name = "MiniWeb-edge-release-%s.zip" % version
    zip_path = os.path.join(ROOT, zip_name)
    if os.path.exists(zip_path):
        os.remove(zip_path)

    entries = []
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in iter_package_files():
            arcname = os.path.relpath(path, ROOT).replace(os.sep, "/")
            archive.write(path, arcname)
            entries.append(arcname)

    with open(zip_path, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    size = os.path.getsize(zip_path)

    forbidden = [e for e in entries if e.split("/")[0] in {"bak", "tmp", "tools", "进度"}]
    if forbidden:
        print("PACK_FAIL package contains excluded paths: " + ", ".join(forbidden[:5]))
        return 1

    print("=" * 62)
    print("PACK_OK")
    print("  version : " + version)
    print("  zip     : " + zip_name)
    print("  entries : %d" % len(entries))
    print("  size    : %d bytes (%.1f KB)" % (size, size / 1024.0))
    print("  sha256  : " + digest)
    print("=" * 62)
    for entry in entries:
        print("  " + entry)
    return 0


if __name__ == "__main__":
    sys.exit(main())
