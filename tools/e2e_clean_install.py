#!/usr/bin/env python3
"""Clean-install / update / uninstall E2E for OpenWrt 25.x apk in a rootfs.

P0.3: runs the real package manager against an official x86_64 OpenWrt rootfs
via apk --root (no chroot; host network is used for dependency indexes).
This catches broken package layout, missing deps, wrong version and uninstall
leftovers without touching a real router.

Example:
  sudo python3 tools/e2e_clean_install.py \
    --rootfs-url https://downloads.openwrt.org/releases/25.12.6/targets/x86/64/openwrt-25.12.6-x86-64-rootfs.tar.gz \
    --pkg zapret2wizard_0.38.8-r3_x86_64.apk \
    --prev-pkg zapret2wizard_0.38.7-r3_x86_64.apk \
    --expect-version 0.38.8
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PKG_NAME = "zapret2wizard"


def run(cmd, cwd=None, check=True):
    print("+ " + " ".join(str(c) for c in cmd))
    p = subprocess.run([str(c) for c in cmd], cwd=cwd, text=True, capture_output=True)
    if check and p.returncode != 0:
        sys.stderr.write(p.stdout or "")
        sys.stderr.write(p.stderr or "")
        raise SystemExit("command failed (%s): %s" % (p.returncode, " ".join(str(c) for c in cmd)))
    return p


def download(url, dest):
    run(["curl", "-LfsS", "-m", "180", "-o", str(dest), url])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rootfs-url", required=True)
    ap.add_argument("--pkg", required=True, help="current x86_64 .apk")
    ap.add_argument("--prev-pkg", default="", help="previous .apk for upgrade test")
    ap.add_argument("--prev-version", default="")
    ap.add_argument("--expect-version", required=True)
    ap.add_argument("--workdir", default="")
    ap.add_argument("--keep", action="store_true")
    args = ap.parse_args()

    work = Path(args.workdir).resolve() if args.workdir else Path(tempfile.mkdtemp(prefix="bcw-e2e-"))
    root = work / "root"
    try:
        if root.exists():
            shutil.rmtree(root)
        root.mkdir(parents=True)
        rootfs = work / "rootfs.tar.gz"
        download(args.rootfs_url, rootfs)
        run(["tar", "-xzf", str(rootfs), "-C", str(root)], check=True)
        (root / "etc" / "resolv.conf").write_text("nameserver 1.1.1.1\nnameserver 8.8.8.8\n", encoding="utf-8")

        loader = next(iter((root / "lib").glob("ld-musl-*.so.1")), None)
        apk_bin = root / "usr" / "bin" / "apk"
        if not loader or not apk_bin.exists():
            raise SystemExit("rootfs has no musl loader/apk")
        base = [str(loader), "--library-path", str(root / "lib") + ":" + str(root / "usr" / "lib"),
                str(apk_bin), "--root", str(root), "--allow-untrusted", "--force-non-repository"]

        def apk(*cmd, check=True):
            return run(base + list(cmd), check=check)

        apk("update")
        if args.prev_pkg:
            apk("add", "--no-scripts", args.prev_pkg)
            got = json.loads((root / "usr/share/blockcheckw/version.json").read_text(encoding="utf-8"))["version"]
            if args.prev_version and got != args.prev_version:
                raise SystemExit("previous version mismatch: %s != %s" % (got, args.prev_version))
            print("previous installation OK: " + got)

        apk("add", "--no-scripts", args.pkg)
        version = json.loads((root / "usr/share/blockcheckw/version.json").read_text(encoding="utf-8"))["version"]
        if version != args.expect_version:
            raise SystemExit("version mismatch: %s != %s" % (version, args.expect_version))
        for rel in ("usr/bin/blockcheckw-helper", "etc/init.d/zapret2wizard",
                    "usr/share/luci/menu.d/luci-app-blockcheckw.json",
                    "usr/share/rpcd/acl.d/luci-app-blockcheckw.json"):
            if not (root / rel).exists():
                raise SystemExit("missing installed file: " + rel)
        print("clean install OK: " + version)

        apk("del", "--no-scripts", PKG_NAME)
        if (root / "usr/bin/blockcheckw-helper").exists():
            raise SystemExit("uninstall left blockcheckw-helper")
        if not (root / "etc/config/zapret2wizard").exists():
            print("note: config not present in a fresh rootfs (expected)")
        print("uninstall OK")
        print(json.dumps({"ok": True, "version": version, "rootfs": args.rootfs_url}, ensure_ascii=False))
    finally:
        if args.keep:
            print("workdir kept: " + str(work))
        else:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
