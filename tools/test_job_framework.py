#!/usr/bin/env python3
"""Offline tests for the generic helper job manager (P0.1)."""
import json
import os
import shutil
import stat
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
SH = shutil.which("sh") or "/bin/sh"


class JobFramework(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="bcw-job-")
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.jobs = self.dir / "jobs"
        self.stub = self.dir / "stub-helper"
        self.stub.write_text(
            "#!/bin/sh\n"
            "case \"$1\" in\n"
            "  slow) sleep 5 ;;\n"
            "  fail) echo '{\"ok\":false}'; exit 7 ;;\n"
            "  *) echo '{\"ok\":true}' ;;\n"
            "esac\n",
            encoding="utf-8",
        )
        self.stub.chmod(self.stub.stat().st_mode | stat.S_IXUSR)
        self.env = dict(os.environ)
        self.env["BCW_JOBS_ROOT"] = str(self.jobs)
        self.env["BCW_HELPER_BIN"] = str(self.stub)

    def run_helper(self, *args, timeout=15):
        return subprocess.run([SH, str(HELPER), *args], capture_output=True, text=True, timeout=timeout, env=self.env)

    def start(self, name, *args, timeout=10):
        p = self.run_helper("job_start", "--name", name, "--timeout", str(timeout), "--", *args)
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def wait(self, name, timeout=10):
        deadline = time.time() + timeout
        while time.time() < deadline:
            p = self.run_helper("job_status", "--name", name)
            self.assertEqual(p.returncode, 0, p.stderr)
            st = json.loads(p.stdout)
            if not st.get("running"):
                return st
            time.sleep(0.2)
        self.fail("job did not finish: " + name)

    def test_job_completes_and_returns_output(self):
        self.assertTrue(self.start("ok1", "hello")["started"])
        st = self.wait("ok1")
        self.assertEqual(st["code"], 0)
        self.assertIn("ok", st["output"])

    def test_job_nonzero_exit_is_preserved(self):
        self.start("fail1", "fail")
        st = self.wait("fail1")
        self.assertEqual(st["code"], 7)
        self.assertIn("false", st["output"])

    def test_busy_name_rejected(self):
        self.start("busy1", "slow")
        try:
            p = self.run_helper("job_start", "--name", "busy1", "--timeout", "10", "--", "hello")
            out = json.loads(p.stdout)
            self.assertFalse(out.get("started"))
            self.assertTrue(out.get("busy"))
        finally:
            self.run_helper("job_stop", "--name", "busy1")

    def test_timeout_sets_exit_124(self):
        self.start("slow1", "slow", timeout=1)
        st = self.wait("slow1", timeout=10)
        self.assertEqual(st["code"], 124)

    def test_job_prune_done_without_stat_keeps_fresh_and_prunes_stale(self):
        # Simulate OpenWrt BusyBox without `stat` binary on PATH.
        bin_dir = self.dir / "no-stat-bin"
        bin_dir.mkdir()
        for cmd in ("sh", "busybox", "date", "cat", "rm", "mkdir", "printf", "timeout", "setsid", "kill", "lua", "lua5.4"):
            src = shutil.which(cmd)
            if src:
                dst = bin_dir / cmd
                if not dst.exists():
                    dst.symlink_to(src)
        no_stat_env = dict(self.env, PATH=str(bin_dir))

        # Fresh completed job MUST survive a subsequent job_start.
        p1 = subprocess.run([SH, str(HELPER), "job_start", "--name", "fresh1", "--timeout", "10", "--", "hello"],
                            capture_output=True, text=True, timeout=15, env=no_stat_env)
        self.assertEqual(p1.returncode, 0, p1.stderr)
        deadline = time.time() + 10
        while time.time() < deadline and not (self.jobs / "fresh1" / "done").exists():
            time.sleep(0.1)
        self.assertTrue((self.jobs / "fresh1" / "done").exists())

        # Old done job (> 3600s) and old abandoned job without done MUST be pruned.
        old_done = self.jobs / "old_done"
        old_done.mkdir(parents=True)
        (old_done / "done").write_text("")
        old_ts = time.time() - 4000
        os.utime(old_done / "done", (old_ts, old_ts))

        abandoned = self.jobs / "abandoned1"
        abandoned.mkdir(parents=True)
        (abandoned / "started").write_text(str(int(old_ts)))

        p2 = subprocess.run([SH, str(HELPER), "job_start", "--name", "fresh2", "--timeout", "10", "--", "hello"],
                            capture_output=True, text=True, timeout=15, env=no_stat_env)
        self.assertEqual(p2.returncode, 0, p2.stderr)

        # fresh1 must still exist (output readable), old_done and abandoned1 must be removed.
        st1 = json.loads(subprocess.run([SH, str(HELPER), "job_status", "--name", "fresh1"],
                                        capture_output=True, text=True, timeout=15, env=no_stat_env).stdout)
        self.assertEqual(st1["code"], 0)
        self.assertIn("ok", st1["output"])
        self.assertFalse(old_done.exists())
        self.assertFalse(abandoned.exists())

    def test_missing_job_status_is_valid_json_and_kill_env_uses_pid(self):
        p = self.run_helper("job_status", "--name", "nonexistent_job_xyz")
        self.assertEqual(p.returncode, 0, p.stderr)
        st = json.loads(p.stdout)
        self.assertFalse(st["exists"])
        self.assertFalse(st["running"])
        src = HELPER.read_text(encoding="utf-8")
        ke = src[src.index("job_kill_env() {"):src.index("cmd_job_stop() {")]
        self.assertIn('"$pid" = "$$"', ke)


if __name__ == "__main__":
    unittest.main()
