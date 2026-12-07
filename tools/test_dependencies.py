#!/usr/bin/env python3
"""Epic D2: единый dependency manifest согласован с APK/IPK/LuCI SDK."""
import json, pathlib, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "packaging/dependencies.json"

class Dependencies(unittest.TestCase):
    def test_manifest_required_present_everywhere(self):
        d = json.loads(MANIFEST.read_text())
        required = d["required"] + d["apk"]["extra"]
        apk = (ROOT / "packaging/build-apk.sh").read_text(encoding="utf-8")
        for pkg in required:
            self.assertIn(pkg, apk, pkg + " missing in build-apk.sh depends")
        ipk_required = d["required"] + d["ipk"]["extra"]
        ipk = (ROOT / "packaging/build-ipk.sh").read_text(encoding="utf-8")
        for pkg in ipk_required:
            self.assertIn(pkg, ipk, pkg + " missing in build-ipk.sh Depends")
        sdk_required = d["required"] + d["luci_sdk"]["extra"]
        mk = (ROOT / "openwrt/luci-app-blockcheckw/Makefile").read_text(encoding="utf-8")
        for pkg in sdk_required:
            self.assertIn("+" + pkg, mk, pkg + " missing in Makefile LUCI_DEPENDS")
    def test_kmod_veth_is_optional_only(self):
        d = json.loads(MANIFEST.read_text())
        self.assertIn("kmod-veth", d["apk"]["optional"])
        apk = (ROOT / "packaging/build-apk.sh").read_text(encoding="utf-8")
        self.assertNotIn("kmod-veth", apk[apk.index("depends:"):apk.index("depends:") + 200])

if __name__ == "__main__": unittest.main(verbosity=2)
