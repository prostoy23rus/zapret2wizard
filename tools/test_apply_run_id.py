#!/usr/bin/env python3
"""Epic B regression: per-run apply ids must replace shared /tmp markers."""
import json, pathlib, subprocess, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
UI = ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"

def helper_status(args):
    script = "BCW_LIB_ONLY=1\n. \"%s\"\ncmd_apply_status %s\n" % (HELPER, " ".join(args))
    return subprocess.run(["busybox", "ash", "-c", script], capture_output=True, text=True, timeout=30)

class ApplyRunId(unittest.TestCase):
    def test_shared_markers_removed(self):
        src = HELPER.read_text(encoding="utf-8")
        for marker in ["/tmp/bcw_apply_started", "/tmp/bcw_apply_done"]:
            self.assertNotIn(marker, src, marker)
        self.assertIn("BCW_APPLY_DIR", src)
        self.assertIn("apply_", src)
    def test_status_requires_safe_id(self):
        bad = helper_status(["--id", "../../x"]); self.assertNotEqual(bad.returncode, 0)
        self.assertIn("некорректный id", bad.stdout + bad.stderr)
    def test_status_missing_run_not_started(self):
        r = helper_status(["--id", "apply_1_1_999999"]); self.assertEqual(r.returncode, 0)
        d = json.loads(r.stdout); self.assertEqual(d.get("pending"), False)
        self.assertFalse(d.get("success"))
    def test_ui_polls_own_run_id(self):
        src = UI.read_text(encoding="utf-8")
        self.assertIn("apply_status", src)
        self.assertIn("--id", src)
        self.assertIn("runId", src)

if __name__ == "__main__": unittest.main(verbosity=2)
