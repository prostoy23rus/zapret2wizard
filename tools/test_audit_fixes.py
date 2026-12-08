#!/usr/bin/env python3
"""Offline regression tests for 2026-12-02 audit & issue #17 fixes."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
EVOLVE = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua"
MAINJS = ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"
INSTALL = ROOT / "install.sh"
MATRIX = ROOT / "docs/PROVIDER-MATRIX.md"
PRESETS_PKG = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json"
PRESETS_SRC = ROOT / "strategies/zapret2_presets.json"
SH = shutil.which("sh") or "/bin/sh"
LUA = os.environ.get("LUA", "lua5.4" if shutil.which("lua5.4") else "lua")


class AuditFixesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="bcw-audit-fixes-")
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)
        self.shim = self.work / "json-shim.lua"
        self.shim.write_text(
            "package.preload['luci.jsonc']=function() "
            "local j=require('dkjson'); "
            "return {parse=j.decode,stringify=function(v) return j.encode(v) end} end\n",
            encoding="utf-8",
        )
        self.env = dict(os.environ, LUA_INIT="@" + str(self.shim))

    def test_presets_files_in_sync(self):
        h1 = hashlib.sha256(PRESETS_PKG.read_bytes()).hexdigest()
        h2 = hashlib.sha256(PRESETS_SRC.read_bytes()).hexdigest()
        self.assertEqual(h1, h2, "strategies/zapret2_presets.json drifted from packaged copy")

    def test_genome_apply_accepts_pretty_json_with_space_and_youtubei_targets(self):
        script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
evolve_provider() {{ echo AS12389; }}
cmd_apply() {{
    printf '{{\\n  "success": true,\\n  "all_ok": true,\\n  "message": "ok"\\n}}\\n'
    return 0
}}
lua() {{
    case "$*" in
        *" args "*) echo '{{"ok":true,"args":"--payload=tls_client_hello --lua-desync=multisplit:pos=1"}}' ;;
        *) command lua "$@" ;;
    esac
}}
out=$(cmd_genome_apply deadbeef preset_youtubei)
rc=$?
sec=$(_strategy_section youtubei)
sec2=$(_strategy_section preset_youtubei)
key=$(metric_target_key preset_youtubei)
dom=$(target_domain youtubei)
printf '%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$rc" "$out" "$sec" "$sec2" "$key" "$dom"
"""
        r = subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        lines = r.stdout.strip().splitlines()
        self.assertEqual(lines[0], "0", f"rc!=0; stdout={r.stdout!r} stderr={r.stderr!r}")
        data = json.loads(lines[1])
        self.assertTrue(data["ok"])
        self.assertTrue(data["applied"])
        self.assertEqual(data["target"], "preset_youtubei")
        self.assertEqual(lines[2:], ["YTApi", "YTApi", "youtubei", "youtubei.googleapis.com"])

    def test_mainjs_genome_modal_uses_async_long_job(self):
        js = MAINJS.read_text(encoding="utf-8")
        start = js.index("function showGenomeModal")
        end = js.index("function shortArgs", start)
        modal_code = js[start:end]
        self.assertIn("runLongHelper(['genome_apply', g.id, targetSel.value]", modal_code)
        self.assertNotIn("fs.exec(HELPER_BIN, ['genome_apply'", modal_code)

    def test_evolve_status_ranks_3_of_3_above_8_of_24_and_fixes_stability(self):
        genomes = self.work / "genomes.json"
        genomes.write_text(json.dumps({
            "providers": {
                "AS12389": {
                    "genomes": {
                        "11111111": {
                            "args": "--payload=tls_client_hello --lua-desync=fake:blob=0x00000000:tcp_md5",
                            "ok": 8, "fail": 16, "runs": 3, "okruns": 3, "stability": 100,
                            "best": 1000000, "last": 1000,
                        },
                        "22222222": {
                            "args": "--out-range=-s34228 --payload=all --lua-desync=circular:fails=3:maxtime=20",
                            "ok": 3, "fail": 0, "runs": 9, "okruns": 9, "stability": 100,
                            "best": 900000, "last": 2000,
                        },
                        "33333333": {
                            "args": "--payload=tls_client_hello --lua-desync=fakeddisorder:pos=midsld:ip_ttl=4",
                            "ok": 1, "fail": 0, "runs": 2, "okruns": 1, "stability": 50,
                            "best": 999999, "last": 1500,
                        },
                        "44444444": {
                            "args": "--payload=tls_client_hello --lua-desync=multidisorder:pos=midsld,1220",
                            "ok": 1, "fail": 0, "runs": 3, "okruns": 3, "stability": 100,
                            "best": 500000, "last": 1600,
                        },
                    }
                }
            }
        }), encoding="utf-8")
        p = subprocess.run([LUA, str(EVOLVE), "status", str(genomes), "AS12389"],
                           env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(p.returncode, 0, p.stderr)
        st = json.loads(p.stdout)
        top = st["top"]
        self.assertEqual(len(top), 4)
        self.assertEqual(top[0]["ok"], 3)
        self.assertEqual(top[0]["stability"], 100)
        self.assertEqual([top[1]["stability"], top[2]["stability"]], [100, 50])
        self.assertEqual(top[3]["ok"], 8)
        self.assertEqual(top[3]["fail"], 16)
        self.assertEqual(top[3]["stability"], 33)

    def test_evolve_crossover_and_gen_preserve_payload_and_circular(self):
        genomes = self.work / "genomes2.json"
        circ = "--out-range=-s34228 --payload=all --in-range=-s5556 --lua-desync=circular:fails=3:maxtime=20 --lua-desync=multisplit:pos=midsld:seqovl=681:seqovl_pattern=fake_default_tls:strategy=1"
        seq = "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:tcp_seq=-10000:repeats=2 --lua-desync=multisplit:pos=midsld:seqovl=681:seqovl_pattern=fake_default_tls"
        genomes.write_text(json.dumps({
            "providers": {
                "AS12389": {
                    "genomes": {
                        "aaaaaaaa": {"args": circ, "ok": 4, "fail": 0, "runs": 12, "okruns": 12, "stability": 100, "best": 900000},
                        "bbbbbbbb": {"args": seq, "ok": 3, "fail": 0, "runs": 9, "okruns": 9, "stability": 100, "best": 800000},
                    }
                }
            }
        }), encoding="utf-8")
        corpus = self.work / "corpus.txt"
        p = subprocess.run([LUA, str(EVOLVE), "gen", str(genomes), "AS12389", str(corpus), "www.youtube.com", "8"],
                           env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(p.returncode, 0, p.stderr)
        text = corpus.read_text(encoding="utf-8")
        self.assertIn(circ, text)
        self.assertIn(seq, text)

    def test_metrics_dedup_and_dns_dead_pin_repair_and_isolate_opt(self):
        helper_src = HELPER.read_text(encoding="utf-8")
        # Ensure all blockcheckw CLI invocations pass the isolation variable.
        self.assertIn("scanner_isolate_opt()", helper_src)
        for line in helper_src.splitlines():
            if "/usr/bin/blockcheckw " in line and "--help" not in line and (" scan " in line or " check " in line):
                self.assertTrue("isolate" in line or "evo_iso" in line or "tspu_iso" in line, line)

        # P0: root installer accepts only a signed release bundle; scanner override
        # cannot bypass the manifest trust boundary.
        install_src = INSTALL.read_text(encoding="utf-8")
        self.assertIn("RELEASE-MANIFEST", install_src)
        self.assertIn("openssl dgst -sha256 -verify", install_src)
        self.assertIn("format=zapret2wizard-release-manifest-v1", install_src)
        self.assertNotIn("BCW_SCANNER_TARBALL", install_src)
        self.assertNotIn("curl -k", install_src)

        # Verify record_test_metrics cleans legacy preset_youtubei key.
        metrics_f = self.work / "tests.json"
        history_f = self.work / "history.jsonl"
        metrics_f.write_text(json.dumps({"preset_youtubei": {"status": "blocked", "time": 10, "code": "000", "size": 0, "speed": 0}}))
        script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
METRICS_FILE="{metrics_f}"
HISTORY_FILE="{history_f}"
HISTORY_LIMIT=50
record_test_metrics '{{"overall_status":"optimal","http_code":"405","avg_speed_kbs":2,"endpoints":[{{"size_bytes":1588}}]}}' preset_youtubei
"""
        r = subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(r.returncode, 0, r.stderr)
        updated = json.loads(metrics_f.read_text(encoding="utf-8"))
        self.assertIn("youtubei", updated)
        self.assertNotIn("preset_youtubei", updated)
        self.assertEqual(updated["youtubei"]["status"], "optimal")

        # Verify dns_doh_repair_dead_pins switches stale #5055 route to #5053 when 5055 is down and 5053 listens.
        dns_log = self.work / "dns_calls"
        dns_script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
LOG_FILE="{self.work}/helper.log"
lifecycle_load() {{ return 0; }}
bcw_lifecycle_policy_run() {{ shift; "$@"; }}
netstat() {{ printf 'tcp 0 0 127.0.0.1:5053 0.0.0.0:* LISTEN\\n'; }}
nslookup() {{ printf 'Server: 127.0.0.1\\nAddress: 127.0.0.1:53\\n\\nName: %s\\nAddress: 104.21.32.39\\n' "$1"; }}
safe_dns_restart() {{ echo restart >> "{dns_log}"; }}
bcw_lifecycle_dns_add() {{ echo "add $*" >> "{dns_log}"; }}
uci() {{
    case "$*" in
        *"get dhcp.@dnsmasq[0].server") echo "/rutracker.org/127.0.0.1#5055 127.0.0.1#5055" ;;
        *"get dhcp.@dnsmasq[0]") return 0 ;;
        *"del_list dhcp.@dnsmasq[0].server="*) echo "del $*" >> "{dns_log}" ;;
        *"commit dhcp") echo commit >> "{dns_log}" ;;
        *) return 0 ;;
    esac
}}
dns_doh_repair_dead_pins "rutracker.org"
"""
        dr = subprocess.run([SH, "-c", dns_script], env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(dr.returncode, 0, dr.stderr)
        log_txt = dns_log.read_text(encoding="utf-8")
        self.assertIn("del -q del_list dhcp.@dnsmasq[0].server=/rutracker.org/127.0.0.1#5055", log_txt)
        self.assertIn("add server /rutracker.org/127.0.0.1#5053", log_txt)
        self.assertIn("commit", log_txt)
        self.assertIn("restart", log_txt)

        # Verify PROVIDER-MATRIX.md has contiguous table without blank lines between rows.
        matrix_lines = MATRIX.read_text(encoding="utf-8").splitlines()
        in_tbl = False
        ended = False
        for i, line in enumerate(matrix_lines, 1):
            if line.startswith("| Дата |"):
                in_tbl = True
                continue
            if in_tbl and not ended:
                if line.startswith("|"):
                    continue
                if line.strip() == "":
                    # Any subsequent | rows would be a broken split table.
                    later_rows = [l for l in matrix_lines[i:] if l.startswith("|")]
                    self.assertEqual(later_rows, [], f"Blank line {i} splits PROVIDER-MATRIX table")
                    ended = True

    def test_evolve_corrupt_runs_never_hides_failures(self):
        genomes = self.work / "genomes_corrupt.json"
        genomes.write_text(json.dumps({
            "providers": {
                "AS12389": {
                    "genomes": {
                        "5fcd5241": {
                            "args": "--payload=tls_client_hello --lua-desync=wssize:wsize=1:scale=6 --lua-desync=multidisorder:pos=midsld",
                            "ok": 2, "fail": 2, "runs": 6, "okruns": 6, "stability": 100,
                            "best": 938954, "last": 1796165215,
                        },
                    }
                }
            }
        }), encoding="utf-8")
        p = subprocess.run([LUA, str(EVOLVE), "status", str(genomes), "AS12389"],
                           env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(p.returncode, 0, p.stderr)
        st = json.loads(p.stdout)
        self.assertEqual(len(st["top"]), 1)
        self.assertEqual(st["top"][0]["stability"], 50)
        pa = subprocess.run([LUA, str(EVOLVE), "args", str(genomes), "AS12389", "5fcd5241"],
                            env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pa.returncode, 0, pa.stderr)
        self.assertEqual(json.loads(pa.stdout)["stability"], 50)

    def test_unified_rollback_modal_and_journal_tab(self):
        js = MAINJS.read_text(encoding="utf-8")
        self.assertIn("function showRollbackModal()", js)
        self.assertIn("\n\t\tfunction rollbackConfig()", js)
        self.assertNotIn("btnGoodHistory", js)
        self.assertNotIn("showGoodHistoryModal", js)
        self.assertNotIn("label: '🕘 История'", js)
        self.assertIn("label: '📋 Журнал'", js)

        start = js.index("function showRollbackModal()")
        end = js.index("function showCompareModal", start)
        modal_src = js[start:end]
        self.assertIn("rollbackConfig()", modal_src)
        self.assertIn("'good_history'", modal_src)
        self.assertIn("'good_history_restore'", modal_src)

        good_cfg = self.work / "last_good_config"
        good_cfg.write_text("config main 'main'\n", encoding="utf-8")
        script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
GOOD_CONFIG="{good_cfg}"
out_present=$(cmd_good_history_list)
rm -f "{good_cfg}"
out_missing=$(cmd_good_history_list)
printf '%s\\n%s\\n' "$out_present" "$out_missing"
"""
        r = subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(r.returncode, 0, r.stderr)
        lines = r.stdout.strip().splitlines()
        d1 = json.loads(lines[0])
        d2 = json.loads(lines[1])
        self.assertTrue(d1["has_last_good"])
        self.assertGreater(d1["last_good_ts"], 0)
        self.assertFalse(d2["has_last_good"])
        self.assertEqual(d2["last_good_ts"], 0)

        helper_src = HELPER.read_text(encoding="utf-8")
        rg_start = helper_src.index("cmd_restore_good()")
        rg_end = helper_src.index("\n}", rg_start)
        self.assertIn("uci2config", helper_src[rg_start:rg_end])


if __name__ == "__main__":
    unittest.main(verbosity=2)
