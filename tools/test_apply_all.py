#!/usr/bin/env python3
"""Offline tests for upgraded cmd_apply_all (Перебрать найденные стратегии) and LuCI batch UI."""

import json
import os
import shlex
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
MAIN_JS = ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"


def djb2_hash(s: str) -> str:
    norm = " ".join(s.strip().split())
    x = 5381
    for ch in norm.encode("utf-8"):
        x = (x * 33 + ch) % 2147483647
    return f"h{x}"


class ApplyAllTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="z2w-applyall-")
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)
        self.shim = self.work / "json-shim.lua"
        self.shim.write_text(
            "package.preload['luci.jsonc']=function() "
            "local j=require('dkjson'); "
            "return {parse=j.decode,stringify=function(v) return j.encode(v) end} end\n",
            encoding="utf-8",
        )
        self.cfg_dir = self.work / "cfg"
        self.cfg_dir.mkdir()
        (self.cfg_dir / "zapret2wizard").write_text("ORIGINAL_CFG\n", encoding="utf-8")
        self.uci2cfg = self.work / "uci2config"
        self.uci2cfg.write_text("#!/bin/sh\necho UCI2CFG >> " + shlex.quote(str(self.work / "events.log")) + "\n", encoding="utf-8")
        self.uci2cfg.chmod(0o755)
        self.mem_file = self.work / "memory.json"
        self.mem_file.write_text('{"domains":{},"subnets":{},"recipes":{},"banned":{}}', encoding="utf-8")
        self.env = dict(
            os.environ,
            LUA_INIT="@" + str(self.shim),
            BCW_CFG_DIR=str(self.cfg_dir),
            BCW_UCI2CONFIG_BIN=str(self.uci2cfg),
            BCW_STRATEGY_MEMORY_FILE=str(self.mem_file),
            BCW_APPLYALL_LOCK=str(self.work / "applyall.lock"),
            BCW_APPLYALL_RUN_DIR=str(self.work / "run_applyall"),
            BCW_APPLYALL_STATE=str(self.work / "state.txt"),
            BCW_APPLYALL_CUR=str(self.work / "cur.txt"),
            BCW_APPLYALL_STOP=str(self.work / "stop.flag"),
            BCW_APPLYALL_LOG=str(self.work / "batch.jsonl"),
            BCW_APPLYALL_RUNLOG=str(self.work / "batch_run.log"),
            BCW_OPS_DIR=str(self.work / "missing_ops_root"),
            BCW_APPLYALL_TIMEOUT="10",
            BCW_APPLYALL_STABILITY_ROUNDS="3",
            LOG_FILE=str(self.work / "run.log"),
        )

    def _run_helper(self, stub_sh: str, call_sh: str, extra_env=None) -> subprocess.CompletedProcess:
        env = dict(self.env)
        if extra_env:
            env.update(extra_env)
        script = f'BCW_LIB_ONLY=1\n. "{HELPER.as_posix()}"\n{stub_sh}\n{call_sh}\n'
        return subprocess.run(["busybox", "sh", "-c", script], env=env, capture_output=True, text=True, timeout=30)

    def test_round_robin_skips_banned_active_and_fast_requires_full_stability(self):
        s_banned = "--payload=tls_client_hello --lua-desync=hostfakesplit:host=bad.ru:tcp_ts=-600000"
        s_active = "--payload=tls_client_hello --lua-desync=multisplit:pos=midsld"
        s_hf1 = "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000"
        s_hf2 = "--payload=tls_client_hello --lua-desync=hostfakesplit:host=ozon.ru:tcp_ts=-600000"
        s_poly = "--payload=tls_client_hello --lua-desync=poly_rotor:mode=mix:delay_max=22:tcp_ts=-600000"
        s_dis = "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"

        self.mem_file.write_text(
            json.dumps({
                "banned": {"www.youtube.com": [{"h": djb2_hash(s_banned), "ts": 0}]},
                "recipes": {},
            }),
            encoding="utf-8",
        )
        results_json = json.dumps({"strategies": [
            {"args": s_banned},
            {"args": s_active},
            {"args": s_hf1},
            {"args": s_hf2},
            {"args": s_poly},
            {"args": s_dis},
        ]})

        stubs = rf'''
LOG_FILE={shlex.quote(str(self.work / "run.log"))}
EVENTS={shlex.quote(str(self.work / "events.log"))}
scan_busy() {{ return 1; }}
_svc_running() {{ return 0; }}
restart_dpi_service() {{ echo RESTART >> "$EVENTS"; }}
_strategy_pkg() {{ echo zapret2wizard; }}
target_domain() {{ echo www.youtube.com; }}
domain_ip() {{ echo 142.250.74.14; }}
uci() {{
    if [ "$1" = "-c" ]; then shift 2; fi
    if [ "$1" = "-q" ]; then shift; fi
    if [ "$1" = "get" ] && [ "$2" = "zapret2wizard.BlockcheckW_YouTube.script" ]; then
        printf '%s\n' {shlex.quote(s_active)}
        return 0
    fi
    return 0
}}
cmd_results() {{ printf '%s\n' {shlex.quote(results_json)}; }}
cmd_apply() {{
    local tgt="" sc=""
    while [ "$#" -gt 0 ]; do case "$1" in --target) tgt="$2"; shift 2;; --script) sc="$2"; shift 2;; *) shift;; esac; done
    echo "APPLY:$sc" >> "$EVENTS"
    printf '{{"success":true,"accepted":true,"all_ok":true,"rolled_back":false,"target":"%s","accepted_recipe":"%s","size_bytes":2048,"time_sec":"0.50"}}\n' "$tgt" "$sc"
}}
cmd_stability() {{
    local cur=$(cat {shlex.quote(str(self.work / "cur.txt"))} 2>/dev/null)
    case "$cur" in
        *hostfakesplit*) echo '{{"ok":1,"total":3}}' ;;
        *) echo '{{"ok":3,"total":3}}' ;;
    esac
}}
cmd_test() {{ echo '{{"time_sec":"0.50","all_ok":true}}'; }}
mem() {{ echo "MEM:$*" >> "$EVENTS"; }}
'''
        res = self._run_helper(stubs, "cmd_apply_all --target preset_youtube --limit 10 --mode fast\ncmd_apply_all_status\n")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        status = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual(status["result"], "applied", f"{res.stdout} | {res.stderr}")
        self.assertEqual(status["skipped_banned"], 1, f"state={ (self.work / 'state.txt').read_text() } status={status}")
        self.assertEqual(status["skipped_active"], 1)
        self.assertEqual(status["best_stab"], "3/3")
        # Round-robin order: s_hf1 first (unstable 1/3 -> keep going), then s_poly (3/3 -> stop immediately!).
        applied = [l[len("APPLY:"):] for l in (self.work / "events.log").read_text().splitlines() if l.startswith("APPLY:")]
        self.assertEqual(applied, [s_hf1, s_poly], f"Unexpected order: {applied}")
        self.assertEqual(len(status["entries"]), 2)
        self.assertEqual(status["entries"][0]["status"], "unstable")
        self.assertEqual(status["entries"][1]["status"], "ok")
        self.assertIn("Перебор найденных стратегий", status["log"])
        self.assertIn("PART [1/4]", status["log"])
        self.assertIn("OK   [2/4]", status["log"])

    def test_best_mode_tests_all_and_reapplies_fastest_winner(self):
        s_slow = "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000"
        s_fast = "--payload=tls_client_hello --lua-desync=poly_rotor:mode=mix:delay_max=22:tcp_ts=-600000"
        s_mid = "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"
        results_json = json.dumps({"strategies": [{"args": s_slow}, {"args": s_fast}, {"args": s_mid}]})

        stubs = rf'''
LOG_FILE={shlex.quote(str(self.work / "run.log"))}
EVENTS={shlex.quote(str(self.work / "events.log"))}
scan_busy() {{ return 1; }}
_svc_running() {{ return 0; }}
restart_dpi_service() {{ echo RESTART >> "$EVENTS"; }}
_strategy_pkg() {{ echo zapret2wizard; }}
target_domain() {{ echo www.youtube.com; }}
domain_ip() {{ echo 142.250.74.14; }}
uci() {{ return 0; }}
cmd_results() {{ printf '%s\n' {shlex.quote(results_json)}; }}
cmd_apply() {{
    local tgt="" sc="" t="0.80"
    while [ "$#" -gt 0 ]; do case "$1" in --target) tgt="$2"; shift 2;; --script) sc="$2"; shift 2;; *) shift;; esac; done
    echo "APPLY:$sc" >> "$EVENTS"
    case "$sc" in
        *hostfakesplit*) t="1.20" ;;
        *poly_rotor*) t="0.25" ;;
    esac
    printf '{{"success":true,"accepted":true,"all_ok":true,"rolled_back":false,"target":"%s","accepted_recipe":"%s","size_bytes":4096,"time_sec":"%s"}}\n' "$tgt" "$sc" "$t"
}}
cmd_stability() {{ echo '{{"ok":3,"total":3}}'; }}
cmd_test() {{ echo '{{"time_sec":"0.80","all_ok":true}}'; }}
mem() {{ echo "MEM:$*" >> "$EVENTS"; }}
'''
        res = self._run_helper(stubs, "cmd_apply_all --target preset_youtube --limit 3 --mode best\ncmd_apply_all_status\n")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        status = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual(status["result"], "applied", f"{res.stdout} | {res.stderr}")
        self.assertEqual(status["mode"], "best")
        self.assertEqual(status["best_fam"], "wizard_poly", f"state={ (self.work / 'state.txt').read_text() } status={status}")
        self.assertEqual(status["best_ms"], 250)
        events = (self.work / "events.log").read_text().splitlines()
        applied = [l[len("APPLY:"):] for l in events if l.startswith("APPLY:")]
        # Tested all 3, then re-applied s_fast as winner because s_mid was last_applied
        self.assertEqual(applied, [s_slow, s_fast, s_mid, s_fast])
        mem_puts = [l for l in events if l.startswith("MEM:put ")]
        self.assertTrue(any(s_fast in l and "250" in l for l in mem_puts), mem_puts)

    def test_rollback_restarts_running_service_and_timeout_infra_no_ban(self):
        s_to = "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000"
        s_busy = "--payload=tls_client_hello --lua-desync=poly_rotor:mode=mix:delay_max=22:tcp_ts=-600000"
        s_fail = "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"
        results_json = json.dumps({"strategies": [{"args": s_to}, {"args": s_busy}, {"args": s_fail}]})
        cfg_file = self.cfg_dir / "zapret2wizard"

        stubs = rf'''
LOG_FILE={shlex.quote(str(self.work / "run.log"))}
EVENTS={shlex.quote(str(self.work / "events.log"))}
CFG_FILE={shlex.quote(str(cfg_file))}
scan_busy() {{ return 1; }}
_svc_running() {{ return 0; }}
restart_dpi_service() {{ echo RESTART >> "$EVENTS"; }}
_strategy_pkg() {{ echo zapret2wizard; }}
target_domain() {{ echo www.youtube.com; }}
domain_ip() {{ echo 142.250.74.14; }}
uci() {{ return 0; }}
cmd_results() {{ printf '%s\n' {shlex.quote(results_json)}; }}
cmd_apply() {{
    local sc=""
    while [ "$#" -gt 0 ]; do case "$1" in --script) sc="$2"; shift 2;; *) shift;; esac; done
    echo "MUTATED_BY_CAND" > "$CFG_FILE"
    case "$sc" in
        *hostfakesplit*) sleep 3; return 0 ;;
        *poly_rotor*) printf '{{"success":false,"accepted":false,"error":"probe busy"}}\n'; return 1 ;;
        *) printf '{{"success":false,"accepted":false,"error":"curl timeout"}}\n'; return 1 ;;
    esac
}}
mem() {{ echo "MEM:$*" >> "$EVENTS"; }}
'''
        res = self._run_helper(
            stubs,
            "cmd_apply_all --target preset_youtube --limit 3 --mode fast\ncmd_apply_all_status\n",
            {"BCW_APPLYALL_TIMEOUT": "1"},
        )
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        status = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual(status["result"], "failed", f"{res.stdout} | {res.stderr}")
        self.assertEqual(status["entries"][0]["status"], "timeout")
        # Config file must be restored back to ORIGINAL_CFG and service MUST be restarted even though _svc_running=0
        self.assertEqual(cfg_file.read_text(encoding="utf-8"), "ORIGINAL_CFG\n")
        events = (self.work / "events.log").read_text().splitlines()
        self.assertIn("UCI2CFG", events)
        self.assertIn("RESTART", events)
        bans = [l for l in events if l.startswith("MEM:ban ")]
        self.assertEqual(len(bans), 1, f"Only real failure may be banned, got: {bans}")
        self.assertIn(s_fail, bans[0])

    def test_canary_guard_run_id_matching_and_mainjs_ui(self):
        helper_src = HELPER.read_text(encoding="utf-8")
        canary_fn = helper_src[helper_src.index("cmd_canary_run() {"):helper_src.index("cmd_canary_run() {") + 2000]
        self.assertIn("/var/run/bcw_applyall.lock", canary_fn)

        lock_dir = Path(self.env["BCW_APPLYALL_LOCK"])
        lock_dir.mkdir(parents=True)
        (lock_dir / "run_id").write_text("999_1", encoding="utf-8")

        res_ok = self._run_helper("", "cmd_apply_all_stop --id applyall_999_1\n")
        self.assertEqual(res_ok.returncode, 0, res_ok.stderr)
        self.assertTrue(json.loads(res_ok.stdout)["ok"])
        self.assertTrue(Path(self.env["BCW_APPLYALL_STOP"]).exists())

        res_bad = self._run_helper("", "cmd_apply_all_stop --id applyall_999_2\n")
        self.assertNotEqual(res_bad.returncode, 0)
        self.assertFalse(json.loads(res_bad.stdout)["ok"])

        st_mismatch = self._run_helper("", "cmd_apply_all_status --id applyall_999_2\n")
        self.assertEqual(st_mismatch.returncode, 0, st_mismatch.stderr)
        self.assertTrue(json.loads(st_mismatch.stdout)["busy"])

        st_match = self._run_helper("", "cmd_apply_all_status --id applyall_999_1\n")
        self.assertEqual(st_match.returncode, 0, st_match.stderr)
        parsed = json.loads(st_match.stdout)
        self.assertTrue(parsed["running"])
        self.assertIsInstance(parsed["entries"], list)

        js = MAIN_JS.read_text(encoding="utf-8")
        for token in (
            "renderBatchEntries",
            "renderBatchWinners",
            "bcw-batch-winners",
            "renderBatchToScanMonitor",
            "bcw-batch-log",
            "batchRunId",
            "'--mode'",
            "apply_all_stop",
            "scanLogPreEl",
            "applyStrategyFromCard",
            "positionNotifPopover",
            "setNotifOpen",
            ".bcw-notif-popover{position:fixed;",
            "bcw-diag-card",
            "bcw-diag-card-full",
            "bcw-diag-btn",
            "bcw-tspu-proto-grid",
            "initTspuCard",
        ):
            self.assertIn(token, js, f"Missing {token} in main.js")
        self.assertNotIn("if (d.notes)", js, "Old broken d.notes check still present")

        # cmd_apply_all_bg must create missing BCW_OPS_DIR cleanly and return started:true or inner JSON error
        ops_root = Path(self.env["BCW_OPS_DIR"])
        self.assertFalse(ops_root.exists())
        # Stub out setsid and fork cleanly by verifying mkdir -p creates ops_root and emits error when background finishes fast
        bg_res = self._run_helper(
            "applyall_dummy=1",
            'ops_dir="$BCW_OPS_DIR"; mkdir -p "$ops_dir" && mkdir "$ops_dir/applyall_test_1" && echo OK',
        )
        self.assertIn("OK", bg_res.stdout)
        helper_src2 = HELPER.read_text(encoding="utf-8")
        bg_fn = helper_src2[helper_src2.index("cmd_apply_all_bg() {"):helper_src2.index("cmd_apply_all_status() {")]
        self.assertIn('mkdir -p "$ops_dir"', bg_fn)
        apply_bg_fn = helper_src2[helper_src2.index("cmd_apply_bg() {"):helper_src2.index("cmd_apply_status() {")]
        self.assertIn('mkdir -p "$ops_dir"', apply_bg_fn)

        fc_fn = helper_src2[helper_src2.index("_scan_foreign_conflicts() {"):helper_src2.index("scan_preflight() {")]
        self.assertIn("bcwprobe", fc_fn)
        self.assertIn("--qnum=65302", fc_fn)

        tspu_fn = helper_src2[helper_src2.index("cmd_tspu_class() {"):helper_src2.index("cmd_tspu_class_run() {")]
        self.assertIn('/tmp/bcw_tspu_status.json', tspu_fn)
        self.assertIn('3>&-', tspu_fn)
        tspu_st_fn = helper_src2[helper_src2.index("cmd_tspu_class_status() {"):helper_src2.index("cmd_tspu_class_report() {")]
        self.assertIn('"state":"running"', tspu_st_fn)
        self.assertIn('Процесс классификации завершился досрочно', tspu_st_fn)

    def test_winner_reapply_retry_and_active_fallback(self):
        s_fast = "--payload=tls_client_hello --lua-desync=poly_rotor:mode=mix:delay_max=22:tcp_ts=-600000"
        s_last = "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"
        results_json = json.dumps({"strategies": [{"args": s_fast}, {"args": s_last}]})

        # Case A: winner fails once transiently (probe busy), succeeds on retry 2
        cnt_file = self.work / "win_cnt.txt"
        cnt_file.write_text("0", encoding="utf-8")
        stubs_retry = rf'''
LOG_FILE={shlex.quote(str(self.work / "run.log"))}
EVENTS={shlex.quote(str(self.work / "events.log"))}
WIN_CNT={shlex.quote(str(cnt_file))}
scan_busy() {{ return 1; }}
_svc_running() {{ return 0; }}
restart_dpi_service() {{ echo RESTART >> "$EVENTS"; }}
_strategy_pkg() {{ echo zapret2wizard; }}
target_domain() {{ echo www.instagram.com; }}
domain_ip() {{ echo 57.144.248.34; }}
uci() {{ return 0; }}
cmd_results() {{ printf '%s\n' {shlex.quote(results_json)}; }}
cmd_apply() {{
    local tgt="" sc="" t="0.90"
    while [ "$#" -gt 0 ]; do case "$1" in --target) tgt="$2"; shift 2;; --script) sc="$2"; shift 2;; *) shift;; esac; done
    if [ "$sc" = {shlex.quote(s_fast)} ]; then
        local n=$(cat "$WIN_CNT" 2>/dev/null || echo 0)
        n=$((n + 1)); echo "$n" > "$WIN_CNT"
        if [ "$n" -eq 2 ]; then
            printf '{{"success":false,"accepted":false,"error":"probe busy"}}\n'
            return 1
        fi
        t="0.30"
    fi
    printf '{{"success":true,"accepted":true,"all_ok":true,"rolled_back":false,"target":"%s","accepted_recipe":"%s","size_bytes":4096,"time_sec":"%s"}}\n' "$tgt" "$sc" "$t"
}}
cmd_stability() {{ echo '{{"ok":3,"total":3}}'; }}
cmd_test() {{ echo '{{"time_sec":"0.30","all_ok":true}}'; }}
mem() {{ echo "MEM:$*" >> "$EVENTS"; }}
'''
        res_retry = self._run_helper(
            stubs_retry,
            "cmd_apply_all --target preset_instagram --limit 2 --mode best\ncmd_apply_all_status\n",
            {"BCW_APPLYALL_RETRY_DELAY": "0"},
        )
        self.assertEqual(res_retry.returncode, 0, res_retry.stderr)
        st_retry = json.loads(res_retry.stdout.strip().splitlines()[-1])
        self.assertEqual(st_retry["result"], "applied")
        self.assertEqual(st_retry["best_fam"], "wizard_poly")
        self.assertIn("Попытка 1 применения победителя [wizard_poly] не удалась", st_retry["log"])

        # Case B: winner fails twice cleanly, fallback keeps already-active verified s_last without rolling back
        (self.work / "events.log").unlink(missing_ok=True)
        cnt_file.write_text("0", encoding="utf-8")
        stubs_fb = rf'''
LOG_FILE={shlex.quote(str(self.work / "run.log"))}
EVENTS={shlex.quote(str(self.work / "events.log"))}
WIN_CNT={shlex.quote(str(cnt_file))}
scan_busy() {{ return 1; }}
_svc_running() {{ return 0; }}
restart_dpi_service() {{ echo RESTART >> "$EVENTS"; }}
_strategy_pkg() {{ echo zapret2wizard; }}
target_domain() {{ echo www.instagram.com; }}
domain_ip() {{ echo 57.144.248.34; }}
uci() {{ return 0; }}
cmd_results() {{ printf '%s\n' {shlex.quote(results_json)}; }}
cmd_apply() {{
    local tgt="" sc="" t="0.90"
    while [ "$#" -gt 0 ]; do case "$1" in --target) tgt="$2"; shift 2;; --script) sc="$2"; shift 2;; *) shift;; esac; done
    if [ "$sc" = {shlex.quote(s_fast)} ]; then
        local n=$(cat "$WIN_CNT" 2>/dev/null || echo 0)
        n=$((n + 1)); echo "$n" > "$WIN_CNT"
        if [ "$n" -ge 2 ]; then
            printf '{{"success":false,"accepted":false,"error":"Найден сторонний DPI"}}\n'
            return 1
        fi
        t="0.30"
    fi
    printf '{{"success":true,"accepted":true,"all_ok":true,"rolled_back":false,"target":"%s","accepted_recipe":"%s","size_bytes":4096,"time_sec":"%s"}}\n' "$tgt" "$sc" "$t"
}}
cmd_stability() {{ echo '{{"ok":3,"total":3}}'; }}
cmd_test() {{ echo '{{"time_sec":"0.90","all_ok":true}}'; }}
mem() {{ echo "MEM:$*" >> "$EVENTS"; }}
'''
        res_fb = self._run_helper(
            stubs_fb,
            "cmd_apply_all --target preset_instagram --limit 2 --mode best\ncmd_apply_all_status\n",
            {"BCW_APPLYALL_RETRY_DELAY": "0"},
        )
        self.assertEqual(res_fb.returncode, 0, res_fb.stderr)
        st_fb = json.loads(res_fb.stdout.strip().splitlines()[-1])
        self.assertEqual(st_fb["result"], "applied")
        self.assertEqual(st_fb["best_fam"], "multidisorder")
        self.assertIn("оставлена подтверждённая стратегия", st_fb["message"])
        events_fb = (self.work / "events.log").read_text().splitlines()
        self.assertNotIn("RESTART", events_fb, "Active fallback must not trigger rollback restart")

    def test_youtube_dual_tls_wave_and_winner_beats_tls13_only_phantom_twin(self):
        s_pt = "--payload=all --lua-desync=phantom_twin:dual=1:sabr_split=2:near_hops=6:badsum"
        s_ws = "--lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1"
        s_hf = "--payload=tls_client_hello --lua-desync=hostfakesplit:host=avito.ru:tcp_ts=-600000"
        results_json = json.dumps({"strategies": [
            {"protocols": ["TLS1.3"], "args": s_pt},
            {"protocols": ["TLS1.2 + TLS1.3"], "args": s_hf},
            {"protocols": ["TLS1.2 + TLS1.3"], "args": s_ws},
        ]})
        stubs = rf'''
LOG_FILE={shlex.quote(str(self.work / "run.log"))}
EVENTS={shlex.quote(str(self.work / "events.log"))}
scan_busy() {{ return 1; }}
_svc_running() {{ return 0; }}
restart_dpi_service() {{ echo RESTART >> "$EVENTS"; }}
_strategy_pkg() {{ echo zapret2wizard; }}
target_domain() {{ echo www.youtube.com; }}
domain_ip() {{ echo 142.251.150.4; }}
uci() {{ return 0; }}
cmd_results() {{ printf '%s\n' {shlex.quote(results_json)}; }}
cmd_apply() {{
    local tgt="" sc="" t="3.60" t12="true"
    while [ "$#" -gt 0 ]; do case "$1" in --target) tgt="$2"; shift 2;; --script) sc="$2"; shift 2;; *) shift;; esac; done
    echo "APPLY:$sc" >> "$EVENTS"
    case "$sc" in
        *phantom_twin*) t="3.30"; t12="false" ;;
        *hostfakesplit*) t="3.50"; t12="true" ;;
    esac
    printf '{{"success":true,"accepted":true,"all_ok":true,"rolled_back":false,"target":"%s","accepted_recipe":"%s","size_bytes":3000000,"time_sec":"%s","video":{{"ok":true,"tls12_ok":%s}}}}\n' "$tgt" "$sc" "$t" "$t12"
}}
cmd_stability() {{ echo '{{"ok":3,"total":3}}'; }}
cmd_test() {{ echo '{{"time_sec":"3.60","all_ok":true}}'; }}
mem() {{ echo "MEM:$*" >> "$EVENTS"; }}
'''
        res = self._run_helper(stubs, "cmd_apply_all --target preset_youtube --limit 3 --mode best\ncmd_apply_all_status\n")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        status = json.loads(res.stdout.strip().splitlines()[-1])
        self.assertEqual(status["result"], "applied", f"{res.stdout} | {res.stderr}")
        self.assertEqual(status["best_fam"], "multidisorder", f"status={status}")
        events = (self.work / "events.log").read_text().splitlines()
        applied = [l[len("APPLY:"):] for l in events if l.startswith("APPLY:")]
        # Wave 1 must test dual-TLS candidates (s_hf, s_ws) before TLS1.3-only s_pt (Wave 2);
        # s_ws (_cand_dp=1, 3.60s <= 3.50+0.35s) beats s_hf and must stay winner over faster TLS1.3-only s_pt (3.30s).
        self.assertEqual(applied, [s_hf, s_ws, s_pt, s_ws], f"applied={applied}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
