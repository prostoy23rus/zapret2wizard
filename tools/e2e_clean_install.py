#!/usr/bin/env python3
"""Clean-install / update / uninstall E2E for OpenWrt 25.x (apk) and 24.10 (opkg).

Runs the real package manager against an official x86_64 OpenWrt rootfs via
--root / --offline-root. Host network is used for dependency indexes, so no
chroot, procd or kernel are required. This catches broken layout, missing
dependencies, wrong version and uninstall leftovers without touching a router.

Examples:
  sudo python3 tools/e2e_clean_install.py \
    --rootfs-url https://downloads.openwrt.org/releases/25.12.6/targets/x86/64/openwrt-25.12.6-x86-64-rootfs.tar.gz \
    --pkg zapret2wizard_0.39.1-r3_x86_64.apk --expect-version 0.39.1

  sudo python3 tools/e2e_clean_install.py \
    --rootfs-url https://downloads.openwrt.org/releases/24.10.5/targets/x86/64/openwrt-24.10.5-x86-64-rootfs.tar.gz \
    --pkg luci-app-blockcheckw_0.39.1-1_x86_64.ipk --expect-version 0.39.1
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

PKG_NAMES = {"apk": "zapret2wizard", "opkg": "luci-app-blockcheckw"}


def run(cmd, check=True):
    print("+ " + " ".join(str(c) for c in cmd))
    p = subprocess.run([str(c) for c in cmd], text=True, capture_output=True)
    if check and p.returncode != 0:
        sys.stderr.write(p.stdout or "")
        sys.stderr.write(p.stderr or "")
        raise SystemExit("command failed (%s): %s" % (p.returncode, " ".join(str(c) for c in cmd)))
    return p


def run_retry(cmd, retries=3, delay=5, check=True, before_retry=None):
    """Run cmd up to retries times with backoff to ride out transient network glitches."""
    for attempt in range(1, retries + 1):
        p = run(cmd, check=False)
        if p.returncode == 0:
            return p
        if attempt < retries:
            sys.stderr.write(p.stdout or "")
            sys.stderr.write(p.stderr or "")
            wait_s = delay * attempt
            sys.stderr.write("[retry %d/%d] sleeping %ds...\n" % (attempt, retries, wait_s))
            if before_retry:
                before_retry()
            time.sleep(wait_s)
    if check:
        sys.stderr.write(p.stdout or "")
        sys.stderr.write(p.stderr or "")
        raise SystemExit("command failed (%s): %s" % (p.returncode, " ".join(str(c) for c in cmd)))
    return p


def download(url, dest):
    run_retry(
        ["curl", "-LfsS", "--retry", "3", "--retry-delay", "3", "--connect-timeout", "20", "-m", "180", "-o", str(dest), url],
        retries=3,
        delay=5,
        before_retry=lambda: Path(dest).unlink(missing_ok=True),
    )


def detect_manager(pkg, explicit):
    if explicit != "auto":
        return explicit
    if pkg.endswith(".apk"):
        return "apk"
    if pkg.endswith(".ipk"):
        return "opkg"
    raise SystemExit("cannot infer package manager; pass --pkg-manager apk|opkg")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rootfs-url", default="")
    ap.add_argument("--rootfs-dir", default="", help="existing OpenWrt rootfs directory (e.g. ImageBuilder root-mediatek)")
    ap.add_argument("--qemu", default="", help="qemu user binary for foreign arch (auto qemu-aarch64)")
    ap.add_argument("--pkg", required=True)
    ap.add_argument("--pkg-manager", choices=["auto", "apk", "opkg"], default="auto")
    ap.add_argument("--prev-pkg", default="")
    ap.add_argument("--prev-version", default="")
    ap.add_argument("--expect-version", required=True)
    ap.add_argument("--workdir", default="")
    ap.add_argument("--keep", action="store_true")
    ap.add_argument("--config-sentinel", default="", help="append this uci line after prev install; must survive upgrade")
    ap.add_argument("--failure-test", action="store_true", help="corrupt current package, expect rejection and intact install")
    ap.add_argument("--no-scripts", action="store_true", help="disable maintainer scripts (legacy offline-root fallback)")
    args = ap.parse_args()

    manager = detect_manager(args.pkg, args.pkg_manager)
    pkg_name = PKG_NAMES[manager]
    work = Path(args.workdir).resolve() if args.workdir else Path(tempfile.mkdtemp(prefix="bcw-e2e-"))
    root = work / "root"
    if not args.rootfs_url and not args.rootfs_dir:
        raise SystemExit("pass --rootfs-url or --rootfs-dir")
    try:
        if root.exists():
            shutil.rmtree(root)
        if args.rootfs_dir:
            src = Path(args.rootfs_dir).resolve()
            if not src.is_dir():
                raise SystemExit("rootfs dir not found: " + str(src))
            shutil.copytree(src, root, symlinks=True)
        else:
            root.mkdir(parents=True)
            rootfs = work / "rootfs.tar.gz"
            download(args.rootfs_url, rootfs)
            run(["tar", "-xzf", str(rootfs), "-C", str(root)])
        (root / "etc").mkdir(parents=True, exist_ok=True)
        (root / "etc" / "resolv.conf").write_text(
            "nameserver 1.1.1.1" + chr(10) + "nameserver 8.8.8.8" + chr(10),
            encoding="utf-8",
        )

        loader = next(iter((root / "lib").glob("ld-musl-*.so.1")), None)
        if not loader:
            raise SystemExit("rootfs has no musl loader")
        libpath = str(root / "lib") + ":" + str(root / "usr" / "lib")
        guest_arch = loader.name.split("ld-musl-", 1)[1].split(".so", 1)[0]
        qemu = ""
        if guest_arch not in ("x86_64",):
            qemu = args.qemu or shutil.which("qemu-" + guest_arch) or ""
            if not qemu:
                raise SystemExit("qemu-" + guest_arch + " not found; install qemu-user")

        def tool_prefix(tool):
            if qemu:
                return [qemu, "-L", str(root), str(tool)]
            return [str(loader), "--library-path", libpath, str(tool)]

        if manager == "apk":
            tool = root / "usr" / "bin" / "apk"
            if not tool.exists():
                raise SystemExit("rootfs has no apk")
            prefix = tool_prefix(tool) + ["--root", str(root),
                      "--allow-untrusted", "--force-non-repository"]
        else:
            tool = root / "bin" / "opkg"
            if not tool.exists():
                tool = root / "usr" / "bin" / "opkg"
            if not tool.exists():
                raise SystemExit("rootfs has no opkg")
            for d in ("var/lock", "var/opkg-lists", "tmp"):
                (root / d).mkdir(parents=True, exist_ok=True)
            prefix = tool_prefix(tool) + ["--offline-root", str(root), "--no-check-certificate"]

        no_scripts = ["--no-scripts"] if args.no_scripts else []

        def mgr(*cmd, check=True):
            return run(prefix + list(cmd), check=check)

        def mgr_retry(*cmd, retries=3, delay=5):
            return run_retry(prefix + list(cmd), retries=retries, delay=delay, check=True)

        mgr_retry("update")

        def verify(expected, strict=True):
            version_file = root / "usr/share/blockcheckw/version.json"
            if not version_file.exists():
                raise SystemExit("version.json missing")
            got = json.loads(version_file.read_text(encoding="utf-8"))["version"]
            if got != expected:
                raise SystemExit("version mismatch: %s != %s" % (got, expected))
            rels = ["usr/bin/blockcheckw-helper", "etc/init.d/zapret2wizard",
                    "usr/share/luci/menu.d/luci-app-blockcheckw.json",
                    "usr/share/rpcd/acl.d/luci-app-blockcheckw.json"]
            if strict:
                rels.extend(["usr/share/zapret2wizard/release-verify.sh",
                             "usr/share/zapret2wizard/release-public.pem"])
            for rel in rels:
                target = root / rel
                if not target.exists():
                    raise SystemExit("missing installed file: " + rel)
                if strict:
                    st = target.lstat()
                    if st.st_uid != 0 or st.st_gid != 0:
                        raise SystemExit("non-root owner (%s:%s) on installed file: %s" % (st.st_uid, st.st_gid, rel))
            if strict:
                for lua_rel in ("usr/bin/lua", "usr/lib/lua/luci/jsonc.so",
                                "usr/lib/lua/nixio.so", "usr/lib/lua/uci.so"):
                    if not (root / lua_rel).exists():
                        raise SystemExit("missing Lua runtime file: " + lua_rel)
            print("installed version OK: " + got)
            return got

        if args.prev_pkg:
            if manager == "apk":
                mgr_retry("add", *no_scripts, args.prev_pkg)
            else:
                mgr_retry("install", args.prev_pkg)
            if args.prev_version:
                verify(args.prev_version, strict=False)

        if args.config_sentinel:
            cfg = root / "etc/config/zapret2wizard"
            if not cfg.exists():
                raise SystemExit("config file missing before migration test")
            with cfg.open("a", encoding="utf-8") as fh:
                fh.write(chr(10) + "# e2e config sentinel" + chr(10) + args.config_sentinel + chr(10))
            print("config sentinel written")

        if manager == "apk":
            mgr_retry("add", *no_scripts, args.pkg)
        else:
            mgr_retry("install", args.pkg)
        version = verify(args.expect_version)
        print("clean install OK")

        if args.config_sentinel:
            cfg = root / "etc/config/zapret2wizard"
            if not cfg.exists() or args.config_sentinel not in cfg.read_text(encoding="utf-8"):
                raise SystemExit("config sentinel lost after upgrade")
            print("config migration OK")

        if args.failure_test:
            bad = work / ("corrupt" + (".apk" if manager == "apk" else ".ipk"))
            bad.write_bytes(b"BCW-E2E-CORRUPT-PACKAGE\n")
            if manager == "apk":
                p = mgr("add", *no_scripts, "--force-reinstall", str(bad), check=False)
            else:
                p = mgr("install", "--force-reinstall", str(bad), check=False)
            if p.returncode == 0:
                raise SystemExit("corrupt package unexpectedly installed")
            verify(args.expect_version)
            if not (root / "usr/bin/blockcheckw-helper").exists():
                raise SystemExit("helper lost after rejected corrupt package")
            print("corrupt package rejected; previous install intact")

        if manager == "apk":
            mgr("del", *no_scripts, pkg_name)
        else:
            mgr("remove", pkg_name)
        if (root / "usr/bin/blockcheckw-helper").exists():
            raise SystemExit("uninstall left blockcheckw-helper")
        print("uninstall OK")

        print(json.dumps({"ok": True, "manager": manager, "version": version,
                          "rootfs": args.rootfs_dir or args.rootfs_url}, ensure_ascii=False))
    finally:
        if args.keep:
            print("workdir kept: " + str(work))
        else:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
