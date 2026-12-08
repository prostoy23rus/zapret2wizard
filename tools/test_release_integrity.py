#!/usr/bin/env python3
"""Offline regression tests for the signed release-manifest trust boundary."""
import os, pathlib, shutil, subprocess, tempfile, time, unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
VERIFIER = ROOT / "packaging" / "release-verify.sh"
GENERATOR = ROOT / "packaging" / "build-release-manifest.py"

class ReleaseIntegrity(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.td.name)
        self.dist = self.root / "dist"; self.dist.mkdir()
        self.key = self.root / "key.pem"; self.pub = self.root / "pub.pem"
        subprocess.run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", str(self.key)], check=True, capture_output=True)
        subprocess.run(["openssl", "ec", "-in", str(self.key), "-pubout", "-out", str(self.pub)], check=True, capture_output=True)
        self.asset = "blockcheckw-linux-arm64.tar.gz"
        (self.dist / self.asset).write_bytes(b"trusted release payload\n")
        self.tag = "v9.8.7"
        self.commit = "a" * 40
        self.sign()
    def tearDown(self): self.td.cleanup()
    def sign(self, expires=None):
        subprocess.run(["python3", str(GENERATOR), "--dist", str(self.dist), "--tag", self.tag, "--commit", self.commit, "--expires", str(expires or int(time.time()) + 3600), "--private-key", str(self.key), "--public-key", str(self.pub), self.asset], check=True, capture_output=True)
    def verify(self, tag=None, asset=None):
        return subprocess.run(["busybox", "ash", str(VERIFIER), str(self.dist / "RELEASE-MANIFEST"), str(self.dist / "RELEASE-MANIFEST.sig"), str(self.pub), tag or self.tag, asset or self.asset, str(self.dist / (asset or self.asset))], text=True, capture_output=True)
    def test_valid_signature_and_hash(self):
        r = self.verify(); self.assertEqual(r.returncode, 0, r.stderr); self.assertIn(self.asset, r.stdout)
    def test_tampered_asset_rejected(self):
        with open(self.dist / self.asset, "ab") as f: f.write(b"tamper")
        r = self.verify(); self.assertNotEqual(r.returncode, 0); self.assertIn("mismatch", r.stderr)
    def test_tampered_manifest_rejected(self):
        with open(self.dist / "RELEASE-MANIFEST", "a") as f: f.write("asset\tx\t1\t" + "0" * 64 + "\n")
        r = self.verify(); self.assertNotEqual(r.returncode, 0); self.assertIn("signature", r.stderr)
    def test_missing_signature_rejected(self):
        (self.dist / "RELEASE-MANIFEST.sig").unlink()
        r = self.verify(); self.assertNotEqual(r.returncode, 0); self.assertIn("signature missing", r.stderr)
    def test_wrong_tag_and_absent_asset_rejected(self):
        r = self.verify(tag="v9.8.8"); self.assertNotEqual(r.returncode, 0); self.assertIn("tag mismatch", r.stderr)
        r = self.verify(asset="not-listed.tar.gz"); self.assertNotEqual(r.returncode, 0); self.assertIn("asset", r.stderr)
    def test_expired_manifest_rejected(self):
        self.sign(expires=int(time.time()) - 1)
        r = self.verify(); self.assertNotEqual(r.returncode, 0); self.assertIn("expired", r.stderr)
    def test_ci_requires_same_tracked_key_and_integrity_test(self):
        workflow = (ROOT / ".github/workflows/build.yml").read_text(encoding="utf-8")
        ci = (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        self.assertIn("APK_SIGN_KEY: ${{ secrets.APK_SIGN_KEY }}", workflow)
        self.assertIn("test -n \"$APK_SIGN_KEY\"", workflow)
        self.assertNotIn("RELEASE_MANIFEST_SIGNING_KEY", workflow)
        self.assertIn("release-keys/zapret2wizard-apk.pem", workflow)
        self.assertTrue((ROOT / "release-keys/zapret2wizard-apk.pem").is_file())
        self.assertIn("python3 tools/test_release_integrity.py", ci)
        self.assertIn("Enforce advertised architecture completeness", workflow)
    def test_production_installer_has_no_insecure_bootstrap(self):
        source = (ROOT / "install.sh").read_text(encoding="utf-8")
        self.assertNotIn("curl -k", source)
        self.assertNotIn("sh -c $(curl", source)
        self.assertNotIn("ghproxy.net", source)
        self.assertIn("RELEASE-MANIFEST", source)
        self.assertIn("openssl dgst -sha256 -verify", source)
        self.assertIn("format=zapret2wizard-release-manifest-v1", source)
        self.assertNotIn("--no-check-certificate", source)
        helper = (ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper").read_text(encoding="utf-8")
        self.assertIn("verified_release_required", helper)
        self.assertNotIn("cmd_update() (\n    umask 022", helper)

if __name__ == "__main__": unittest.main(verbosity=2)
