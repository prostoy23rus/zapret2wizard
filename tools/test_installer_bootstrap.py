#!/usr/bin/env python3
"""One-command installer contract: pinned key, signed manifest, package install."""
import pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
INSTALL = ROOT / "install.sh"

class InstallerBootstrap(unittest.TestCase):
    def setUp(self):
        self.src = INSTALL.read_text(encoding="utf-8")
    def test_pinned_key_exact(self):
        pem = (ROOT / "release-keys/zapret2wizard-apk.pem").read_text(encoding="utf-8").strip().splitlines()
        for line in pem:
            self.assertIn(line, self.src)
    def test_no_insecure_or_remote_exec(self):
        self.assertNotIn("curl -k", self.src)
        self.assertNotIn("--insecure", self.src)
        self.assertIn('--proto "=https"', self.src)
        self.assertNotIn("| sh", self.src)
        self.assertNotIn("eval \"$(curl", self.src)
    def test_verifies_manifest_before_install(self):
        for token in ("RELEASE-MANIFEST", "RELEASE-MANIFEST.sig", "openssl dgst -sha256 -verify", "sha256sum", "sha256", "format=zapret2wizard-release-manifest-v1"):
            self.assertIn(token, self.src)
    def test_installs_via_package_manager(self):
        self.assertIn("apk_run add --allow-untrusted", self.src)
        self.assertIn("opkg_run install", self.src)
        self.assertNotIn("--force-architecture", self.src)
        self.assertIn("--add-arch", self.src)
        self.assertIn("DISTRIB_ARCH", self.src)
    def test_root_mode_and_retries(self):
        self.assertIn("--root", self.src)
        self.assertIn('--root "$ROOT"', self.src)
        self.assertIn('--offline-root "$ROOT"', self.src)
        self.assertIn("--retry 3", self.src)
        self.assertNotIn("wget -q --tries=3", self.src)
        self.assertIn("wget -q -T 30", self.src)
        self.assertIn("apk_run update", self.src)
        self.assertIn("command -v curl", self.src)
        self.assertIn("curl ca-bundle", self.src)
        self.assertIn("https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/main/install.sh", self.src)

    def test_release_ships_installer(self):
        wf = (ROOT / ".github/workflows/build.yml").read_text(encoding="utf-8")
        self.assertIn("cp install.sh dist/install.sh", wf)
        self.assertIn("dist/install.sh", wf)
        self.assertIn("install.sh )", wf)

if __name__ == "__main__": unittest.main(verbosity=2)
