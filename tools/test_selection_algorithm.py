#!/usr/bin/env python3
"""Regression tests for Zapret2Wizard strategy selection pipeline."""

import json
import os
import shlex
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHARE = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard"
LUA_DIR = SHARE / "lua"
WIZ_LUA = LUA_DIR / "zapret-wizard-dpi.lua"
EVOLVE_LUA = SHARE / "evolve.lua"
CIRCULAR_LUA = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/circular-builder.lua"
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"

LUA = os.environ.get("LUA", "lua5.4")

sys.path.insert(0, str(ROOT / "scripts"))
import merge_genome_catalog  # noqa: E402


def djb2_hash(s: str) -> str:
    norm = " ".join(s.strip().split())
    x = 5381
    for ch in norm.encode("utf-8"):
        x = (x * 33 + ch) % 2147483647
    return f"h{x}"


def extract_helper_lua(start_marker: str, end_marker: str = "\nEOF\n") -> str:
    src = HELPER.read_text(encoding="utf-8")
    idx = src.index(start_marker) + len(start_marker)
    end = src.index(end_marker, idx)
    return src[idx:end]


class SelectionAlgorithmTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="z2w-select-")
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

    def _run_sh(self, body: str, extra_env=None) -> subprocess.CompletedProcess:
        env = dict(self.env)
        if extra_env:
            env.update(extra_env)
        return subprocess.run(
            ["busybox", "sh", "-c", body],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
        )

    def test_diagnose_block_type(self):
        helper_lib = (
            f'BCW_LIB_ONLY=1\n. "{HELPER.as_posix()}"\n'
            'curl() { printf "%s" "$MOCK_CURL_OUT"; return "${MOCK_CURL_RC:-0}"; }\n'
            'diagnose_block_type "example.com"\n'
        )

        cases = [
            ("000|0.000|0.000|0", "28", "ip_blocked|"),
            ("000|0.045|0.000|0", "28", "sni_blocked|"),
            ("200|0.030|0.090|16384", "28", "data_throttle|"),
            ("200|0.030|0.090|65536", "0", "open_or_soft|"),
        ]
        for out_val, rc_val, prefix in cases:
            res = self._run_sh(
                helper_lib,
                {
                    "MOCK_CURL_OUT": out_val,
                    "MOCK_CURL_RC": rc_val,
                },
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertTrue(res.stdout.strip().startswith(prefix), f"got {res.stdout!r} for {out_val}")

    def test_phase1_protocol_filter_throttle_and_ttl(self):
        presets = self.work / "presets.json"
        presets.write_text('{"presets":{}}', encoding="utf-8")
        probe_12 = self.work / "probe12.txt"
        probe_13 = self.work / "probe13.txt"
        probe_throt = self.work / "probe_throt.txt"
        ttl_file = self.work / "ttl.txt"

        base_sh = f'''
BCW_LIB_ONLY=1
. "{HELPER.as_posix()}"
PRESETS_FILE="{presets.as_posix()}"
BCW_WIZARD_DPI_FORCE=1
BCW_WIZARD_LUA_PATH="{WIZ_LUA.as_posix()}"
cmd_ttl_probe() {{ echo '{{"ok":true,"fake_ttl":5}}'; }}
'''
        res12 = self._run_sh(
            base_sh + f'generate_smart_probe_corpus "preset_youtube" "www.youtube.com" "{probe_12.as_posix()}" "tls12" "sni_blocked" "{ttl_file.as_posix()}"\n'
        )
        self.assertEqual(res12.returncode, 0, res12.stderr)
        txt12 = probe_12.read_text(encoding="utf-8")
        self.assertIn("curl_test_https_tls12 ", txt12)
        self.assertNotIn("curl_test_https_tls13 ", txt12)
        self.assertIn("tls_client_hello_clone:blob=hs1", txt12)
        self.assertIn("temporal_choke", txt12)
        self.assertEqual(ttl_file.read_text(encoding="utf-8").strip(), "5")

        res13 = self._run_sh(
            base_sh + f'generate_smart_probe_corpus "preset_youtube" "www.youtube.com" "{probe_13.as_posix()}" "tls13" "sni_blocked"\n'
        )
        self.assertEqual(res13.returncode, 0, res13.stderr)
        txt13 = probe_13.read_text(encoding="utf-8")
        self.assertNotIn("curl_test_https_tls12 ", txt13)
        self.assertIn("curl_test_https_tls13 ", txt13)

        res_th = self._run_sh(
            base_sh + f'generate_smart_probe_corpus "preset_youtube" "www.youtube.com" "{probe_throt.as_posix()}" "tls13" "data_throttle"\n'
        )
        self.assertEqual(res_th.returncode, 0, res_th.stderr)
        first_line = probe_throt.read_text(encoding="utf-8").splitlines()[0]
        self.assertTrue(
            "wssize" in first_line or "data_phase_shield" in first_line or "badsum:pos=2:nodrop" in first_line,
            f"data_throttle should prioritize data-phase lines, got: {first_line}",
        )

    def test_probe_eval_recognizes_families_11_to_13(self):
        lua_code = extract_helper_lua("        local probe_eval=$(lua - \"$probe_output\" << 'EOF' 2>/dev/null\n")
        probe_out = self.work / "probe_out.json"
        probe_out.write_text(
            json.dumps({
                "strategies": [
                    {"args": "--payload=tls_client_hello --lua-desync=multisplit:pos=midsld:ipfrag:ipfrag_pos_tcp=32"},
                    {"args": "--payload=tls_client_hello --lua-desync=multidisorder:pos=midsld,1"},
                    {"args": "--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 --lua-desync=fake:blob=hs1:tcp_md5:repeats=6"},
                    {"args": "--payload=tls_client_hello --lua-desync=send:repeats=2 --lua-desync=multidisorder:pos=midsld"},
                    {"args": "--payload=all --lua-desync=multisplit:blob=fake_default_tls:badsum:pos=2:nodrop:repeats=2 --lua-desync=multisplit:pos=1,midsld"},
                    {"args": "--payload=tls_client_hello --lua-desync=tls_rec_poison:style=appdata:order=rev:badsum"},
                    {"args": "--payload=tls_client_hello --lua-desync=poly_rotor:mode=mix:delay_max=22:tcp_ts=-600000"},
                    {"args": "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:tcp_ts=-600000"},
                ]
            }),
            encoding="utf-8",
        )
        res = subprocess.run(
            [LUA, "-", probe_out.as_posix()],
            input=lua_code,
            env=self.env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        fp = json.loads(res.stdout)
        for fam in ("ipfrag", "reverse", "clone", "send_echo", "data_badsum", "wizard_recpoison", "wizard_poly", "wizard_shield"):
            self.assertIn(fam, fp["vulns"], f"Missing {fam} in fingerprint: {fp['vulns']}")
        self.assertNotIn("fake", fp["vulns"], "badsum on tls_rec_poison/data_badsum must not falsely trigger fake")

    def test_adaptive_corpus_mutations_subtraction_ttl_and_protocol(self):
        presets = self.work / "presets.json"
        presets.write_text('{"presets":{}}', encoding="utf-8")
        probe_corpus = self.work / "p1_corpus.txt"
        probe_out = self.work / "p1_out.json"
        out_adapt = self.work / "p2_adapt.txt"

        dup_cand = "--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 --lua-desync=fake:blob=hs1:tcp_md5:repeats=6"
        probe_corpus.write_text(f"curl_test_https_tls12 ipv4 example.com : nfqws2 {dup_cand}\n", encoding="utf-8")
        probe_out.write_text(
            json.dumps({
                "strategies": [
                    {"args": dup_cand},
                    {"args": "--payload=tls_client_hello --lua-desync=tls_rec_poison:style=appdata:order=rev:tcp_ts=-600000"},
                    {"args": "--payload=all --lua-desync=multisplit:blob=fake_default_tls:badsum:pos=2:nodrop:repeats=2 --lua-desync=multisplit:pos=1,midsld"},
                ]
            }),
            encoding="utf-8",
        )
        # No stale /tmp/blockcheckw_dpi_fingerprint.json interference
        cmd = f'''
rm -f /tmp/blockcheckw_dpi_fingerprint.json
BCW_LIB_ONLY=1
. "{HELPER.as_posix()}"
PRESETS_FILE="{presets.as_posix()}"
BCW_WIZARD_DPI_FORCE=1
BCW_WIZARD_LUA_PATH="{WIZ_LUA.as_posix()}"
generate_adaptive_corpus "preset_youtube" "example.com" "tls12" "{probe_out.as_posix()}" "{out_adapt.as_posix()}" "{probe_corpus.as_posix()}" "5" "data_throttle"
'''
        res = self._run_sh(cmd)
        self.assertEqual(res.returncode, 0, res.stderr)
        lines = out_adapt.read_text(encoding="utf-8").splitlines()
        self.assertGreater(len(lines), 10)
        self.assertTrue(all(l.startswith("curl_test_https_tls12 ") for l in lines), "Expected tls12-only lines")
        self.assertFalse(any(l.endswith(dup_cand) for l in lines), "Phase 2 must subtract candidates already tested in Phase 1")
        joined = "\n".join(lines)
        self.assertIn("ip_ttl=5", joined)
        self.assertIn("tls_rec_poison:style=ccs", joined)
        self.assertIn("data_phase_shield", joined)
        self.assertIn("badsum:pos=2:nodrop:repeats=3", joined)

    def test_top3_candidate_ranking_verified_speed_and_families(self):
        lua_code = extract_helper_lua('            lua - "$OUTPUT_SCAN" "$OUTPUT_VANILLA" > "$candidates" << \'EOF\' 2>/dev/null\n')
        scan_json = self.work / "scan.json"
        vanilla = self.work / "vanilla.txt"
        vanilla.write_text("", encoding="utf-8")
        mem_file = self.work / "mem.json"

        s_unver_wssize_dis = "--lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"
        s_unver_wssize_hf = "--lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000"
        s_slow_eq = "--payload=tls_client_hello --lua-desync=multisplit:pos=1,midsld"
        s_fast_eq = "--payload=tls_client_hello --lua-desync=fake:blob=0x00000000:tcp_md5:repeats=2 --lua-desync=multisplit:pos=midsld"
        s_verified_low_cov = "--payload=tls_client_hello --lua-desync=seqovl:pos=1,midsld"

        mem_file.write_text(
            json.dumps({
                "recipes": {
                    djb2_hash(s_slow_eq): {"ewma": 2400},
                    djb2_hash(s_fast_eq): {"ewma": 250},
                }
            }),
            encoding="utf-8",
        )
        scan_json.write_text(
            json.dumps({
                "strategies": [
                    {"args": s_unver_wssize_dis, "coverage": 10, "verified": False, "protocol": "HTTPS/TLS 1.3"},
                    {"args": s_unver_wssize_hf, "coverage": 9, "verified": False, "protocol": "HTTPS/TLS 1.3"},
                    {"args": s_slow_eq, "coverage": 8, "verified": False, "protocol": "HTTPS/TLS 1.3"},
                    {"args": s_fast_eq, "coverage": 8, "verified": False, "protocol": "HTTPS/TLS 1.3"},
                    {"args": s_verified_low_cov, "coverage": 1, "verified": True, "protocol": "HTTPS/TLS 1.3"},
                ]
            }),
            encoding="utf-8",
        )
        env = dict(self.env, BCW_STRATEGY_MEMORY_FILE=mem_file.as_posix(), BCW_CANDIDATE_SEED="0")
        res = subprocess.run([LUA, "-", scan_json.as_posix(), vanilla.as_posix()], input=lua_code, env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(res.returncode, 0, res.stderr)
        top3 = res.stdout.strip().splitlines()
        self.assertEqual(len(top3), 3, top3)
        self.assertEqual(top3[0], s_verified_low_cov, "verified strategy must rank first")
        self.assertEqual(top3[1], s_unver_wssize_dis)
        self.assertEqual(top3[2], s_unver_wssize_hf, "wssize+hostfakesplit must not collide with wssize+multidisorder")

        # Also check EWMA speed tie-breaker when no verified/higher-cov items precede them
        scan2 = self.work / "scan2.json"
        scan2.write_text(
            json.dumps({
                "strategies": [
                    {"args": s_slow_eq, "coverage": 5, "protocol": "HTTPS/TLS 1.3"},
                    {"args": s_fast_eq, "coverage": 5, "protocol": "HTTPS/TLS 1.3"},
                ]
            }),
            encoding="utf-8",
        )
        res2 = subprocess.run([LUA, "-", scan2.as_posix(), vanilla.as_posix()], input=lua_code, env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(res2.returncode, 0, res2.stderr)
        self.assertEqual(res2.stdout.strip().splitlines()[0], s_fast_eq)

    def test_circular_builder_payload_all_wssize_and_ipfrag(self):
        scan_f = self.work / "circ_in.json"
        scan_f.write_text(
            json.dumps({
                "strategies": [
                    "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:tcp_ts=-600000 --lua-desync=tls_rec_poison:style=appdata:order=rev:tcp_ts=-600000",
                    "--lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld",
                    "--payload=tls_client_hello --lua-desync=multisplit:pos=midsld:ipfrag:ipfrag_pos_tcp=32",
                    "--payload=tls_client_hello --lua-desync=multisplit:pos=1,midsld",
                ]
            }),
            encoding="utf-8",
        )
        res = subprocess.run(
            [LUA, str(CIRCULAR_LUA), str(scan_f), "2", "15", "4", "loop", "tls_client_hello", "preset_youtube", "3"],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        out_lines = res.stdout.splitlines()
        # First strategy (data_phase_shield) switches to --payload=all
        idx_shield = next(i for i, l in enumerate(out_lines) if "data_phase_shield" in l)
        self.assertIn("--payload=all", out_lines[:idx_shield])
        # Second strategy: wssize stays under --payload=all, then multidisorder restores tls_client_hello
        idx_ws = next(i for i, l in enumerate(out_lines) if "wssize:" in l)
        idx_md = next(i for i, l in enumerate(out_lines) if "multidisorder:" in l)
        self.assertEqual(out_lines[idx_ws - 1] if "--payload=" in out_lines[idx_ws - 1] else "--payload=all", "--payload=all")
        self.assertEqual(out_lines[idx_md - 1], "--payload=tls_client_hello")
        # Both ipfrag and plain multisplit selected as orthogonal families
        self.assertTrue(any("ipfrag" in l for l in out_lines))
        self.assertTrue(any("multisplit:pos=1,midsld:" in l for l in out_lines))

        # Pure tls_client_hello list must not emit extra --payload= switches
        pure_f = self.work / "circ_pure.json"
        pure_f.write_text(
            json.dumps({
                "strategies": [
                    "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld",
                    "--payload=tls_client_hello --lua-desync=multisplit:pos=midsld",
                ]
            }),
            encoding="utf-8",
        )
        res_pure = subprocess.run(
            [LUA, str(CIRCULAR_LUA), str(pure_f), "2", "15", "2", "loop", "tls_client_hello", "preset_discord", "2"],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(res_pure.returncode, 0, res_pure.stderr)
        payload_lines = [l for l in res_pure.stdout.splitlines() if l.startswith("--payload=")]
        self.assertEqual(payload_lines, ["--payload=tls_client_hello"])

    def test_evolve_preserves_hostfake_split_and_wssize_before_payload(self):
        genomes = self.work / "genomes.json"
        corpus = self.work / "evolve_out.txt"
        s_hf_split = "--lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000 --lua-desync=multisplit:pos=1,midsld"
        s_shield = "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:tcp_ts=-600000 --lua-desync=tls_rec_poison:style=appdata:order=rev:tcp_ts=-600000"
        genomes.write_text(
            json.dumps({
                "providers": {
                    "AS25490_test": {
                        "genomes": {
                            "g1": {"args": s_hf_split, "ok": 10, "fail": 0, "best": 950000, "stability": 100},
                            "g2": {"args": s_shield, "ok": 9, "fail": 0, "best": 920000, "stability": 100},
                        }
                    }
                }
            }),
            encoding="utf-8",
        )
        env = dict(self.env, BCW_WIZARD_DPI="1")
        res = subprocess.run(
            [LUA, str(EVOLVE_LUA), "gen", str(genomes), "AS25490_test", str(corpus), "www.youtube.com", "24"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        lines = corpus.read_text(encoding="utf-8").splitlines()
        args_list = [l.split(" : nfqws2 ", 1)[1] for l in lines]
        self.assertTrue(
            any("hostfakesplit" in a and ("multisplit" in a or "multidisorder" in a or "fakeddisorder" in a) for a in args_list),
            "Expected combined hostfakesplit + split genome to survive crossover/gen",
        )
        for a in args_list:
            self.assertTrue(merge_genome_catalog.is_safe_nfqws_args(a), f"Unsafe args: {a}")
            if "wssize" in a:
                self.assertLess(a.index("wssize"), a.index("--payload="), f"wssize must precede --payload=: {a}")
            if "data_phase_shield" in a or "badsum:pos=2:nodrop" in a:
                self.assertIn("--payload=all", a, f"data-phase technique missing --payload=all: {a}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
