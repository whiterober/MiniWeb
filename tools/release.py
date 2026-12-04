"""One-command release pipeline for the MiniWeb extension.

Runs the three gates in order and stops at the first failure:

    1. preflight  -- packaging prerequisites (BOM, syntax, manifest refs, ...)
    2. pack       -- build MiniWeb-edge-release-<version>.zip
    3. smoke      -- load the *extracted zip* in an isolated headless Edge

Usage:
    python tools/release.py            # version comes from manifest.json
    python tools/release.py --skip-smoke

The script never touches Partner Center. When it finishes it prints the exact
git commands and the certification checklist to follow by hand; see
docs/RELEASE.md for the full procedure.
"""

import hashlib
import io
import json
import os
import subprocess
import sys
import time

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, "tools")


def banner(text):
    print("")
    print("=" * 66)
    print(text)
    print("=" * 66)


def run(script, label, extra=None):
    cmd = [sys.executable, os.path.join(TOOLS, script)] + (extra or [])
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    started = time.time()
    proc = subprocess.run(cmd, cwd=ROOT, env=env)
    elapsed = time.time() - started
    ok = proc.returncode == 0
    print("[%s] %s (%.1fs)" % ("OK" if ok else "FAILED", label, elapsed))
    return ok


def main():
    skip_smoke = "--skip-smoke" in sys.argv

    manifest_path = os.path.join(ROOT, "manifest.json")
    with io.open(manifest_path, encoding="utf-8-sig") as f:
        manifest = json.load(f)
    version = manifest["version"]
    zip_name = "MiniWeb-edge-release-%s.zip" % version
    zip_path = os.path.join(ROOT, zip_name)

    banner("MiniWeb release pipeline  --  version %s" % version)

    # --- gate 1 + 2: preflight and pack are one step (pack runs preflight) ---
    banner("STEP 1/2  preflight + pack")
    if not run("pack.py", "pack.py"):
        print("")
        print("RELEASE_ABORT preflight or packaging failed; nothing to upload.")
        print("Fix the failing check, then re-run: python tools/release.py")
        return 1

    if not os.path.isfile(zip_path):
        print("")
        print("RELEASE_ABORT expected %s but it is missing" % zip_name)
        return 1

    with io.open(zip_path, "rb") as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    size = os.path.getsize(zip_path)

    # --- gate 3: smoke test the extracted package ---
    if skip_smoke:
        banner("STEP 2/2  smoke  SKIPPED (--skip-smoke)")
    else:
        banner("STEP 2/2  smoke test (extracted package, isolated Edge)")
        if not run("smoke.py", "smoke.py"):
            print("")
            print("RELEASE_ABORT the packaged build failed smoke testing.")
            print("Inspect tmp/_smoke_out.json, fix, then re-run.")
            return 1

    # --- summary ---
    banner("RELEASE_READY %s" % version)
    print("zip      : %s" % zip_name)
    print("size     : %d bytes (%.1f KB)" % (size, size / 1024.0))
    print("sha256   : %s" % digest)
    print("")
    print("Next steps (see docs/RELEASE.md):")
    print("  git add -A")
    print('  git commit -F tmp/_msg.txt        # after writing the message file')
    print('  git tag -a v%s -m "MiniWeb %s"' % (version, version))
    print("  git push origin main")
    print("  git push origin v%s" % version)
    print("")
    print("Then in Partner Center:")
    print("  1. cancel any in-review submission (wait 1-5 min until it is Draft)")
    print("  2. package step -> Replace -> upload %s" % zip_name)
    print("  3. continue through availability / properties / privacy / store listing")
    print("  4. submission page: set credentials to 'not required'  <-- defaults to required")
    print("  5. paste certification notes (limit 2000 chars)")
    print("  6. Publish, then confirm the overview shows 'In review'")
    return 0


if __name__ == "__main__":
    sys.exit(main())
