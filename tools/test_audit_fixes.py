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

    def test_mainjs_evolution_scope_and_controls(self):
        js = MAINJS.read_text(encoding="utf-8")
        self.assertIn("var evoStartBtn = null;", js)
        self.assertIn("var evoStopBtn = null;", js)

        ref_start = js.index("function refreshEvolution()")
        ref_end = js.index("function buildDeadClustersCard()", ref_start)
        ref_src = js[ref_start:ref_end]
        self.assertIn("if (evoStopBtn)", ref_src)
        self.assertIn("if (evoStartBtn)", ref_src)
        self.assertNotIn("if (stopBtn)", ref_src)
        self.assertNotIn("if (startBtn)", ref_src)

        sb_start = js.index("startBtn.addEventListener('click'")
        sb_end = js.index("stopBtn.addEventListener('click'", sb_start)
        sb_src = js[sb_start:sb_end]
        self.assertNotIn("\n\t\t\t\t\tstartBtn.disabled = false;\n\t\t\t\t}).catch", sb_src)

        self.assertIn("runLongHelper(['fix_ytapi', '--deep'], 600)", js)
        self.assertIn("runLongHelper(['catalog_fetch'], 90)", js)
        self.assertIn("runLongHelper(['catalog_fetch', v], 90)", js)

        ns_start = js.index("function showNightSettings()")
        ns_end = js.index("nightBtn.addEventListener('click'", ns_start)
        ns_src = js[ns_start:ns_end]
        self.assertIn("'--enabled'", ns_src)

    def test_evolve_blob_name_sibling_export_history_and_shortlist(self):
        evo_src = EVOLVE.read_text(encoding="utf-8")
        self.assertIn("blob_tls_clienthello_www_google_com", evo_src)
        self.assertNotIn("blob=tls_clienthello_www_google_com:", evo_src)

        genomes = self.work / "genomes_sib.json"
        genomes.write_text(json.dumps({
            "providers": {
                "_AS12389_SNI_blocked": {
                    "genomes": {
                        "aaaaaaaa": {
                            "args": "--payload=tls_client_hello --lua-desync=multisplit:pos=1",
                            "ok": 4, "fail": 0, "best": 500000, "last": 1000,
                        }
                    },
                    "history": [
                        {"ts": 1000, "generated": 12, "crossed": 2, "exploit": 2, "stable": 1, "applied": "--payload=tls_client_hello --lua-desync=multisplit:pos=1", "total": 1}
                    ],
                },
                "AS12389": {
                    "genomes": {},
                    "history": [
                        {"ts": 2000, "generated": 12, "crossed": 3, "exploit": 1, "stable": 2, "applied": "", "total": 1}
                    ],
                },
            }
        }), encoding="utf-8")

        pe = subprocess.run([LUA, str(EVOLVE), "export", str(genomes), "AS12389", "1"],
                            env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pe.returncode, 0, pe.stderr)
        exp = json.loads(pe.stdout)
        self.assertEqual(exp["count"], 1)
        self.assertEqual(exp["genomes"][0]["args"], "--payload=tls_client_hello --lua-desync=multisplit:pos=1")

        ps = subprocess.run([LUA, str(EVOLVE), "status", str(genomes), "AS12389"],
                            env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(ps.returncode, 0, ps.stderr)
        st = json.loads(ps.stdout)
        self.assertEqual(len(st["history"]), 2)
        self.assertEqual([h["ts"] for h in st["history"]], [1000, 2000])

        cands = self.work / "cands.json"
        scan_txt = self.work / "scan.txt"
        out_range_args = "--out-range=-s34228 --payload=tls_client_hello --lua-desync=multisplit:pos=1"
        cands.write_text(json.dumps([{"id": "12345678", "args": out_range_args}]), encoding="utf-8")
        scan_txt.write_text(out_range_args + "\n", encoding="utf-8")
        psl = subprocess.run([LUA, str(EVOLVE), "shortlist", str(cands), str(scan_txt), "3"],
                             env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(psl.returncode, 0, psl.stderr)
        self.assertEqual(psl.stdout.strip(), "12345678|" + out_range_args)

    def test_strategy_memory_filter_order_and_ban_count(self):
        mem_lua = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/strategy_memory.lua"
        mem_file = self.work / "strategy_memory.json"
        env = dict(self.env, BCW_STRATEGY_MEMORY_FILE=str(mem_file))
        bad_args = "--payload=tls_client_hello --lua-desync=multisplit:pos=1"
        good_args = "--payload=tls_client_hello --lua-desync=multidisorder:pos=midsld"

        b1 = subprocess.run([LUA, str(mem_lua), "ban", "youtube.com", bad_args, "fail1"],
                            env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(b1.returncode, 0, b1.stderr)
        self.assertEqual(json.loads(b1.stdout)["banned"], 1)

        b2 = subprocess.run([LUA, str(mem_lua), "ban", "youtube.com", good_args + ":seqovl=1", "fail2"],
                            env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(b2.returncode, 0, b2.stderr)
        self.assertEqual(json.loads(b2.stdout)["banned"], 2)

        corpus1 = self.work / "corpus1.txt"
        corpus_body = (
            f"curl_test_https_tls13 ipv4 youtube.com : nfqws2 {bad_args}\n"
            f"curl_test_https_tls13 ipv4 youtube.com : nfqws2 {good_args}\n"
        )
        corpus1.write_text(corpus_body, encoding="utf-8")
        pf1 = subprocess.run([LUA, str(mem_lua), "filter", str(corpus1), "youtube.com"],
                             env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pf1.returncode, 0, pf1.stderr)
        self.assertEqual(json.loads(pf1.stdout)["removed"], 1)
        self.assertNotIn(bad_args, corpus1.read_text(encoding="utf-8"))
        self.assertIn(good_args, corpus1.read_text(encoding="utf-8"))

        corpus2 = self.work / "corpus2.txt"
        corpus2.write_text(corpus_body, encoding="utf-8")
        pf2 = subprocess.run([LUA, str(mem_lua), "filter", "youtube.com", str(corpus2)],
                             env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pf2.returncode, 0, pf2.stderr)
        self.assertEqual(json.loads(pf2.stdout)["removed"], 1)

        helper_src = HELPER.read_text(encoding="utf-8")
        self.assertIn('mem filter "$probe_corpus" "$domain"', helper_src)
        self.assertIn('mem filter "$adaptive_corpus" "$domain"', helper_src)

    def test_evolve_lock_stale_guard_nightly_disabled_and_catalog_asn(self):
        script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
evo_run="/tmp/bcw_evolve.running"
had_evo=0
[ -f "$evo_run" ] && {{ had_evo=1; cp -f "$evo_run" "{self.work}/evo_run.bak"; }}
trap '[ "$had_evo" = 1 ] && mv -f "{self.work}/evo_run.bak" "$evo_run" || rm -f "$evo_run"' EXIT
echo "$$" > "$evo_run"
_scan_status_stale
stale_rc=$?
rm -f "$evo_run"
had_evo=0

uci_log="{self.work}/uci.log"
: > "$uci_log"
uci() {{
    echo "$*" >> "$uci_log"
    case "$*" in
        "-q get zapret2wizard.main.evolve_targets") echo "preset_youtube preset_discord" ;;
        "-q get zapret2wizard.BlockcheckW_YouTube.enabled") echo "0" ;;
        "-q get zapret2wizard.BlockcheckW_Discord.enabled") echo "0" ;;
        *) return 0 ;;
    esac
}}
cmd_cron_install() {{ echo "cron_reinstalled" >> "$uci_log"; return 0; }}
scan_busy() {{ return 1; }}
night_out=$(cmd_evolve_nightly)
set_out=$(cmd_evolve_night_set --enabled 0 5 30 preset_youtube)
bad_asn=$(cmd_catalog_fetch "../bad")
bad_rc=$?
scan_busy() {{ return 0; }}
start_busy=$(cmd_evolve_start preset_youtube 1)
start_rc=$?
printf '%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$stale_rc" "$night_out" "$set_out" "$bad_rc" "$bad_asn" "$start_rc" "$start_busy"
"""
        r = subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        lines = r.stdout.strip().splitlines()
        self.assertEqual(lines[0], "1", f"expected _scan_status_stale=1 while evolve alive: {lines}")
        self.assertEqual(json.loads(lines[1])["reason"], "no enabled targets")
        self.assertTrue(json.loads(lines[2])["success"])
        self.assertNotEqual(lines[3], "0")
        self.assertFalse(json.loads(lines[4])["ok"])
        self.assertNotEqual(lines[5], "0")
        self.assertTrue(json.loads(lines[6])["busy"])
        uci_log = (self.work / "uci.log").read_text(encoding="utf-8")
        self.assertIn("-q set zapret2wizard.main.cron_evolve=0", uci_log)
        self.assertIn("cron_reinstalled", uci_log)

    def test_tspu3_techniques_and_rotor_and_evolve_progress(self):
        helper_src = HELPER.read_text(encoding="utf-8")
        self.assertIn("tls_client_hello_clone:blob=hs1", helper_src)
        self.assertIn("send:repeats=2", helper_src)
        self.assertIn("badsum:pos=2:nodrop:repeats=4", helper_src)
        self.assertIn("badsum:pos=2:nodrop:repeats=2", helper_src)
        self.assertIn("тест стабильности $t/$tests", helper_src)

        # evolve.lua import + crossover invariant check for clone & payload=all badsum
        genomes = self.work / "genomes_tspu3.json"
        imp_file = self.work / "import_tspu3.json"
        clone_s = "--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 --lua-desync=fake:blob=hs1:tcp_md5:repeats=6 --lua-desync=multidisorder:pos=midsld"
        send_s = "--payload=tls_client_hello --lua-desync=send:repeats=2 --lua-desync=multidisorder:pos=midsld"
        bad_s = "--payload=all --lua-desync=multisplit:blob=fake_default_tls:badsum:pos=2:nodrop:repeats=4 --lua-desync=multisplit:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1"
        imp_file.write_text(json.dumps({
            "provider": "AS12389",
            "genomes": [
                {"args": clone_s, "ok": 4, "best": 800000, "stability": 100},
                {"args": send_s, "ok": 3, "best": 700000, "stability": 100},
                {"args": bad_s, "ok": 2, "best": 600000, "stability": 100},
            ],
        }), encoding="utf-8")
        pi = subprocess.run([LUA, str(EVOLVE), "import", str(genomes), "AS12389", str(imp_file)],
                            env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pi.returncode, 0, pi.stderr)
        res_imp = json.loads(pi.stdout)
        self.assertTrue(res_imp["ok"])
        self.assertEqual(res_imp["imported"], 3)
        self.assertEqual(res_imp["rejected"], 0)

        corpus = self.work / "tspu3_corpus.txt"
        pg = subprocess.run([LUA, str(EVOLVE), "gen", str(genomes), "AS12389", str(corpus), "www.youtube.com", "24"],
                            env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pg.returncode, 0, pg.stderr)
        cands = json.loads((self.work / "tspu3_corpus.txt.candidates").read_text(encoding="utf-8"))
        for c in cands:
            a = c["args"]
            if "blob=hs" in a:
                self.assertIn("tls_client_hello_clone", a, "dangling clone blob without tls_client_hello_clone: " + a)

        # circular-builder.lua rotor mode + nld=3 + orthogonal families (clone, send_echo, data_badsum)
        cb = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/circular-builder.lua"
        cb_in = self.work / "cb_scan.json"
        cb_in.write_text(json.dumps({
            "strategies": [
                {"args": clone_s},
                {"args": "--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs2 --lua-desync=fake:blob=hs2:tcp_md5:repeats=4"},
                {"args": send_s},
                {"args": bad_s},
            ]
        }), encoding="utf-8")
        pcb = subprocess.run([LUA, str(cb), str(cb_in), "2", "15", "4", "rotor", "tls_client_hello", "preset_youtube", "3"],
                             env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pcb.returncode, 0, pcb.stderr)
        self.assertIn("--lua-desync=circular:fails=1:time=30:retrans=2:nld=3:reset", pcb.stdout)
        self.assertIn(":strategy=1", pcb.stdout)
        self.assertIn(":strategy=2", pcb.stdout)
        self.assertIn(":strategy=3", pcb.stdout)
        self.assertNotIn("blob=hs2", pcb.stdout, "second clone should be deduplicated by orthogonal clone family")

    def test_stage2_greedy_multinode_circular_and_yt_multinode(self):
        cb = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/circular-builder.lua"
        matrix = self.work / "multinode_matrix.json"
        n_soft = "rr1---sn-soft-1.googlevideo.com"
        n_h1 = "rr2---sn-hard-a.googlevideo.com"
        n_h2 = "rr3---sn-hard-b.googlevideo.com"
        n_h3 = "rr4---sn-hard-c.googlevideo.com"
        s_soft_only = "--payload=tls_client_hello --lua-desync=wssize:wsize=1:scale=6"
        s_cover_ab = "--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 --lua-desync=fake:blob=hs1:tcp_md5"
        s_cover_c = "--payload=tls_client_hello --lua-desync=send:repeats=2 --lua-desync=multidisorder:pos=midsld"
        matrix.write_text(json.dumps({
            "nodes": [n_soft, n_h1, n_h2, n_h3],
            "candidates": [
                {"args": s_soft_only, "results": {n_soft: 100, n_h1: 0, n_h2: 0, n_h3: 0}},
                {"args": s_cover_ab, "results": {n_soft: 100, n_h1: 100, n_h2: 85, n_h3: 0}},
                {"args": s_cover_c, "results": {n_soft: 100, n_h1: 0, n_h2: 0, n_h3: 100}},
            ],
        }), encoding="utf-8")
        # Omit nld (or pass 2) — greedy set-cover with >=2 hard sn-* clusters auto-promotes nld=3.
        pg = subprocess.run([LUA, str(cb), str(matrix), "2", "15", "4", "rotor", "tls_client_hello", "youtube", "2"],
                            env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pg.returncode, 0, pg.stderr)
        self.assertIn("--lua-desync=circular:fails=1:time=30:retrans=2:nld=3:reset", pg.stdout)
        self.assertIn("tls_client_hello_clone:blob=hs1:strategy=1", pg.stdout)
        self.assertIn("send:repeats=2:strategy=2", pg.stdout)
        self.assertNotIn("wssize", pg.stdout, "soft-only candidate should not be picked by greedy set-cover")

        dead_mod = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/dead_clusters.lua"
        hosts_f = self.work / "dead_hosts.txt"
        hosts_f.write_text(
            "rr1---sn-isp-1.googlevideo.com\n"
            "rr2---sn-google-a.googlevideo.com\n"
            "rr3---sn-google-b.googlevideo.com\n",
            encoding="utf-8",
        )
        script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
DEAD_CLUSTERS_HOSTS="{hosts_f}"
DEAD_CLUSTERS_MODULE="{dead_mod}"
dead_clusters_resolve() {{
    case "$1" in
        *sn-isp-1*) echo "91.122.5.10" ;;
        *sn-google-a*) echo "142.250.40.10" ;;
        *sn-google-b*) echo "173.194.50.20" ;;
    esac
}}
_net_doh4() {{ return 1; }}
curl() {{
    case "$*" in
        *rr2---sn-google-a*) printf '000' ;;
        *rr3---sn-google-b*) printf '204' ;;
    esac
}}
cmd_yt_multinode 4
"""
        rm = subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(rm.returncode, 0, rm.stderr)
        res = json.loads(rm.stdout.strip())
        self.assertTrue(res["ok"])
        self.assertEqual(res["total"], 2)
        self.assertEqual(res["hard"], 1)
        hosts_out = [n["host"] for n in res["nodes"]]
        self.assertEqual(hosts_out, ["rr2---sn-google-a.googlevideo.com", "rr3---sn-google-b.googlevideo.com"])
        self.assertTrue(res["nodes"][0]["hard"])
        self.assertFalse(res["nodes"][1]["hard"])

    def test_scan_live_run_log_and_ui_wiring(self):
        status_f = self.work / "status.json"
        log_f = self.work / "run.log"
        scan_f = self.work / "missing_scan.json"
        status_f.write_text(json.dumps({
            "status": "running",
            "percent": 22,
            "phase": "Фаза 1",
            "log": "stale log content",
            "strategies": [],
        }), encoding="utf-8")
        log_f.write_text(
            "=== Поиск стратегий · 09.12 02:45:00 ===\n"
            "\x1b[32m  + HTTPS/TLS1.3: ok\x1b[0m\n"
            '{"event":"neighbours","tables":["inet fw4"],"nfqws2_running":false}\n'
            '{"event":"progress","phase":"tls13","done":5,"total":20,"elapsed":4.2}\n'
            '{"event":"progress","phase":"tls13","done":12,"total":20,"elapsed":9.8}\n'
            "  OK scan report: 2 strategies -> /tmp/scan.json\n"
            "{\n"
            '  "schema": 1,\n'
            '  "outcome": "found",\n'
            '  "huge_json_dump": true\n'
            "}\n"
            "[blockcheckw-helper] Finished successfully. Found 2 working strategies.\n",
            encoding="utf-8",
        )
        script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
STATUS_FILE="{status_f}"
LOG_FILE="{log_f}"
OUTPUT_SCAN="{scan_f}"
ensure_json() {{ return 0; }}
is_scanner_running() {{ return 0; }}
cmd_status
"""
        r = subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(r.returncode, 0, r.stderr)
        st = json.loads(r.stdout.strip())
        live_log = st["log"]
        self.assertNotIn("stale log content", live_log)
        self.assertNotIn("\x1b[", live_log)
        self.assertNotIn("huge_json_dump", live_log)
        self.assertNotIn('"event":"neighbours"', live_log)
        self.assertIn("=== Поиск стратегий", live_log)
        self.assertIn("+ HTTPS/TLS1.3: ok", live_log)
        self.assertIn("  … прогресс (tls13): 12/20 (60%) · 9.8с", live_log)
        self.assertNotIn("5/20 (25%)", live_log)
        self.assertIn("[blockcheckw-helper] Finished successfully.", live_log)

        js = MAINJS.read_text(encoding="utf-8")
        for needle in ("bcw-scan-logwrap", "bcw-scan-log", "bcw-scan-logstate", "Журнал прогона", "resetScanUI(true)"):
            self.assertIn(needle, js)

    def test_catalog_export_strips_ip_and_catalog_upload(self):
        genomes = self.work / "genomes_ip.json"
        prov_with_ip = "AS25490_OJSC_Southern_Telecommunications_Company_62.183.16.152_Krasnodar_Krasnod"
        args_ok = "--payload=tls_client_hello --lua-desync=wssize:wsize=1:scale=6 --lua-desync=multidisorder:pos=1,midsld,1220"
        genomes.write_text(json.dumps({
            "providers": {
                prov_with_ip: {
                    "genomes": {
                        "30154f27": {"args": args_ok, "ok": 4, "fail": 0, "best": 958548, "stability": 100}
                    }
                }
            }
        }), encoding="utf-8")
        pe = subprocess.run([LUA, str(EVOLVE), "export", str(genomes), prov_with_ip, "1", "AS25490"],
                            env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(pe.returncode, 0, pe.stderr)
        exp = json.loads(pe.stdout.strip())
        self.assertEqual(exp["asn"], "AS25490")
        self.assertNotIn("62.183.16.152", exp["provider"])
        self.assertIn("Krasnodar", exp["provider"])

        curl_body = self.work / "uploaded_body.json"
        script = f"""
BCW_LIB_ONLY=1
. "{HELPER}"
BCW_GENOMES_FILE="{genomes}"
BCW_EVOLVE_LUA="{EVOLVE}"
cmd_asn() {{ echo "AS25490"; }}
evolve_provider() {{ echo "{prov_with_ip}"; }}
curl() {{
    local prev=""
    for a in "$@"; do
        if [ "$prev" = "--data-binary" ]; then
            cp "${{a#@}}" "{curl_body}" 2>/dev/null || true
        fi
        prev="$a"
    done
    printf '{{"ok":true,"asn":"AS25490","count":1,"queued":true}}'
}}
bad_url=$(cmd_catalog_upload --url "http://insecure.example/v1/genomes")
bad_rc=$?
ok_res=$(cmd_catalog_upload --url "https://relay.example.workers.dev/v1/genomes")
ok_rc=$?
printf '%s\\n%s\\n%s\\n%s\\n' "$bad_rc" "$bad_url" "$ok_rc" "$ok_res"
"""
        ru = subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(ru.returncode, 0, ru.stderr)
        lines = ru.stdout.strip().splitlines()
        self.assertNotEqual(lines[0], "0")
        self.assertFalse(json.loads(lines[1])["ok"])
        self.assertEqual(lines[2], "0")
        self.assertTrue(json.loads(lines[3])["queued"])
        posted = json.loads(curl_body.read_text(encoding="utf-8"))
        self.assertNotIn("62.183.16.152", posted["provider"])
        self.assertEqual(posted["count"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
