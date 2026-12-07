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
    def test_owned_reset_and_durable_applyall_backup(self):
        src = HELPER.read_text(encoding="utf-8")
        self.assertIn("/var/run/bcw_applyall/backup.uci", src)
        self.assertIn("/var/run/bcw_applyall/state", src)
        # owned-only reset: no killall, no uid-wide, no cmdline-substring kill
        reset = src[src.index("scan_force_reset() {"):src.index("\nscan_busy() {", src.index("scan_force_reset() {"))]
        self.assertNotIn("killall", reset)
        self.assertNotIn("--uid=65534", reset)
        self.assertIn("kill -KILL -- \"-", reset)
    def test_applyall_evolve_engine_owner_ids(self):
        src = HELPER.read_text(encoding="utf-8")
        self.assertIn("BCW_APPLYALL_DIR", src)
        self.assertIn("applyall_", src)
        self.assertIn("run_id", src[src.index("cmd_apply_all_stop() {"):src.index("cmd_apply_all_stop() {") + 400])
        self.assertIn("evo_id", src)
        self.assertIn("/var/run/bcw_engine_repair.lock/pid", src)
    def test_busy_scan_reports_owner_identity(self):
        src = HELPER.read_text(encoding="utf-8")
        self.assertIn('"busy":true' , src)
        self.assertIn("SCAN_LOCK/run_id", src)
        self.assertIn("SCAN_LOCK/target", src)
        ui = UI.read_text(encoding="utf-8")
        self.assertIn("parsed.busy", ui)
        self.assertIn("resetScanUI();", ui)
    def test_ui_shows_run_id_and_single_owner_conflict(self):
        ui = UI.read_text(encoding="utf-8")
        self.assertIn("out.run_id = runId", ui)
        self.assertIn("Run ID", ui)
        self.assertIn("только один обход DPI", ui)
        self.assertIn("conflicts_resolve", ui)
    def test_ui_polls_own_run_id(self):
        src = UI.read_text(encoding="utf-8")
        self.assertIn("apply_status", src)
        self.assertIn("--id", src)
        self.assertIn("runId", src)

if __name__ == "__main__": unittest.main(verbosity=2)
