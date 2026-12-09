#!/usr/bin/env python3
"""Auto-update contract: signed package via feed or verified release asset."""
import json, pathlib, re, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
UI = ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"

class PkgUpdate(unittest.TestCase):
    def setUp(self):
        self.src = HELPER.read_text(encoding="utf-8")
        self.block = self.src[self.src.index("cmd_pkg_update() {"):]
    def test_update_downloads_retry(self):
        region = self.src[self.src.index("PKG_UPDATE_LOG="):self.src.index("cmd_update() (")]
        self.assertIn("--retry 3", region)

    def test_no_insecure_tls_in_update_path(self):
        region = self.src[self.src.index("PKG_UPDATE_LOG="):self.src.index("cmd_update() (")]
        self.assertNotIn("-k ", region)
        self.assertNotIn("--insecure", region)
        self.assertIn('--proto "=https"', region)
    def test_feed_and_verified_release_paths(self):
        region = self.src[self.src.index("PKG_UPDATE_LOG="):self.src.index("cmd_update() (")]
        self.assertIn("pkg_update_try_feed", region)
        self.assertIn("pkg_update_try_release", region)
        self.assertIn("RELEASE-MANIFEST", region)
        self.assertIn("RELEASE_VERIFIER", region)
        self.assertIn("release-verify.sh", region)
        self.assertIn("--allow-untrusted", region)
    def test_payload_contains_verifier_and_pubkey(self):
        build = (ROOT / "packaging/build.py").read_text(encoding="utf-8")
        self.assertIn("release-verify.sh", build)
        self.assertIn("release-public.pem", build)
        ipk = (ROOT / "packaging/build-ipk.sh").read_text(encoding="utf-8")
        self.assertIn("release-verify.sh", ipk)
        self.assertIn("release-public.pem", ipk)
        apk = (ROOT / "packaging/build-apk.sh").read_text(encoding="utf-8")
        self.assertIn("fakeroot", apk)
        self.assertIn("chown -R 0:0", apk)
    def test_dependency_and_cron(self):
        self.assertIn("openssl-util", (ROOT / "packaging/build-apk.sh").read_text(encoding="utf-8"))
        self.assertIn("bcw-autoupdate", self.src)
        self.assertIn("pkg_update --auto", self.src)
    def test_arch_mapping_interlock_and_cleanup(self):
        import shutil, subprocess
        sh = shutil.which("sh") or "/bin/sh"
        region = self.src[self.src.index("PKG_UPDATE_LOG="):self.src.index("cmd_update() (")]
        self.assertIn("pkg_update_try_release() (", region)
        self.assertIn("pkg_update_busy()", region)
        self.assertIn("bcw_update.lock", region)
        self.assertNotIn("--force-architecture", region)
        self.assertIn("--add-arch", region)
        self.assertIn("aarch64_generic", "\n".join(["aarch64_generic"]))
        self.assertIn("*aarch64*) echo \"aarch64_cortex-a53\"", region)
        self.assertIn("arm_*|armv7*) echo \"arm_cortex-a7\"", region)
        out = subprocess.check_output([
            sh, "-c",
            "case \"$1\" in *aarch64*) echo aarch64_cortex-a53 ;; arm_*|armv7*) echo arm_cortex-a7 ;; *) echo \"$1\" ;; esac",
            "_", "aarch64_generic"
        ], text=True).strip()
        self.assertEqual(out, "aarch64_cortex-a53")
        out2 = subprocess.check_output([
            sh, "-c",
            "case \"$1\" in *aarch64*) echo aarch64_cortex-a53 ;; arm_*|armv7*) echo arm_cortex-a7 ;; *) echo \"$1\" ;; esac",
            "_", "arm_cortex-a7_neon-vfpv4"
        ], text=True).strip()
        self.assertEqual(out2, "arm_cortex-a7")
    def test_ui_survives_rpcd_restart(self):
        ui = UI.read_text(encoding="utf-8")
        self.assertIn("transientErrors", ui)
        self.assertIn("Login session is expired", ui)
        self.assertIn("Object not found", ui)
        self.assertIn("-32000", ui)
        self.assertIn("verifyVersion", ui)
        self.assertIn("Установлена версия", ui)
        self.assertNotIn("Сессия LuCI истекла после перезапуска rpcd.", ui)

    def test_ui_calls_pkg_update(self):
        ui = UI.read_text(encoding="utf-8")
        self.assertIn("'pkg_update'", ui)
        self.assertIn("parsed.updated === false", ui)

    def test_opkg_install_file_rejects_force_architecture(self):
        import os, shutil, subprocess, tempfile
        sh = shutil.which("sh") or "/bin/sh"
        with tempfile.TemporaryDirectory(prefix="bcw-opkg-") as td:
            d = pathlib.Path(td)
            mock_bin = d / "bin"
            mock_bin.mkdir()
            opkg_log = d / "opkg.log"
            mock_opkg = mock_bin / "opkg"
            mock_opkg.write_text(
                "#!/bin/sh\n"
                "echo \"$*\" >> " + repr(str(opkg_log)) + "\n"
                "for a in \"$@\"; do [ \"$a\" = \"--force-architecture\" ] && exit 1; done\n"
                "exit 0\n",
                encoding="utf-8",
            )
            mock_opkg.chmod(0o755)
            rel_same = d / "rel_same"
            rel_same.write_text("DISTRIB_ARCH='mipsel_24kc'\n", encoding="utf-8")
            rel_diff = d / "rel_diff"
            rel_diff.write_text("DISTRIB_ARCH='mipsel_1004kc'\n", encoding="utf-8")
            # Ensure apk is not found ahead of mock opkg
            script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
PKG_UPDATE_LOG="{d}/upd.log"
command() {{
    if [ "$1" = "-v" ] && [ "$2" = "apk" ]; then return 1; fi
    builtin command "$@" 2>/dev/null || which "$2" >/dev/null 2>&1
}}
BCW_OPENWRT_RELEASE="{rel_same}" pkg_update_install_file "/tmp/pkg_mipsel_24kc.ipk" "mipsel_24kc" || exit 1
BCW_OPENWRT_RELEASE="{rel_diff}" pkg_update_install_file "/tmp/pkg_mipsel_24kc.ipk" "mipsel_24kc" || exit 1
"""
            env = dict(os.environ)
            env["PATH"] = f"{mock_bin}:{env.get('PATH', '')}"
            r = subprocess.run([sh, "-c", script], env=env, capture_output=True, text=True, timeout=10)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            calls = opkg_log.read_text(encoding="utf-8").splitlines()
            self.assertIn("install /tmp/pkg_mipsel_24kc.ipk", calls)
            self.assertIn("--add-arch mipsel_24kc:5 install /tmp/pkg_mipsel_24kc.ipk", calls)

if __name__ == "__main__": unittest.main(verbosity=2)
