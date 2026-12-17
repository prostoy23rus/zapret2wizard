#!/usr/bin/env python3
"""Offline unit and integration tests for dpi_diagnostics.lua and its wiring."""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MOD = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/dpi_diagnostics.lua"
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
MAIN_JS = ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"
ACL = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/rpcd/acl.d/luci-app-blockcheckw.json"
YT_LIST = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/ipset/zapret_hosts_youtube.txt"

LUA = os.environ.get("LUA") or ("lua5.4" if shutil.which("lua5.4") else ("lua5.1" if shutil.which("lua5.1") else "lua"))


class DpiDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="bcw-dpidiag-test-")
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)
        self.shim = self.work / "json-shim.lua"
        self.shim.write_text(
            "package.preload['luci.jsonc']=function() "
            "local j=require('dkjson'); "
            "return {parse=function(s) if not s or s=='' then return nil end return j.decode(s) end, "
            "stringify=function(v) return j.encode(v) end} end\n",
            encoding="utf-8",
        )
        self.env = dict(os.environ, LUA_INIT="@" + str(self.shim))

    def run_lua(self, body: str) -> dict:
        script = self.work / "run.lua"
        script.write_text(
            f'local M = dofile({json.dumps(str(MOD))})\n' + body,
            encoding="utf-8",
        )
        p = subprocess.run([LUA, str(script)], env=self.env, capture_output=True, text=True, timeout=20)
        self.assertEqual(p.returncode, 0, p.stderr + p.stdout)
        return json.loads(p.stdout)

    def test_youtube_innertube_android_and_ios_and_cipher_fallback(self):
        out = self.run_lua(r'''
local html_plain = '<script>"INNERTUBE_API_KEY":"KEY_A","clientVersion":"2.99"</script>'
local function exec_android(cmd)
    if cmd:find("ANDROID", 1, true) then
        return { rc = 0, stdout = '{"streamingData":{"adaptiveFormats":[{"url":"https://rr1---sn-test.googlevideo.com/videoplayback?itag=18"}]}}', stderr = "" }
    end
    return { rc = 1, stdout = "", stderr = "" }
end
local r1 = M.extract_youtube_stream(html_plain, exec_android, "vid1")

local function exec_ios(cmd)
    if cmd:find("IOS", 1, true) then
        return { rc = 0, stdout = '{"streamingData":{"formats":[{"url":"https://rr2---sn-test.googlevideo.com/videoplayback?itag=22"}]}}', stderr = "" }
    end
    return { rc = 0, stdout = '{"streamingData":{}}', stderr = "" }
end
local r2 = M.extract_youtube_stream(html_plain, exec_ios, "vid2")

local html_cipher = '<script src="/s/player/abc123/base.js"></script><script>"INNERTUBE_API_KEY":"KEY_B"</script>'
local function exec_cipher(cmd)
    return { rc = 0, stdout = '{"streamingData":{"adaptiveFormats":[{"signatureCipher":"s=xyz&url=https://rr1.googlevideo.com/videoplayback"}]}}', stderr = "" }
end
local r3 = M.extract_youtube_stream(html_cipher, exec_cipher, "vid3")

print(M.to_json({ r1 = r1, r2 = r2, r3 = r3 }))
''')
        self.assertEqual(out["r1"]["mode"], "videoplayback")
        self.assertEqual(out["r1"]["source"], "innertube_android")
        self.assertEqual(out["r2"]["mode"], "videoplayback")
        self.assertEqual(out["r2"]["source"], "innertube_ios")
        self.assertEqual(out["r3"]["mode"], "fallback_static")
        self.assertEqual(out["r3"]["status"], "CIPHER_REQUIRED")
        self.assertEqual(out["r3"]["base_js"], "/s/player/abc123/base.js")

    def test_youtube_delivery_ok_stalls_slow_blocked(self):
        out = self.run_lua(r'''
local watch_ok = '<script>"INNERTUBE_API_KEY":"K1"</script><script src="/s/player/x/base.js"></script>'
local function mk_exec(has_url)
    return function(cmd)
        if cmd:find("report_mapping", 1, true) then
            return { rc = 0, stdout = "37.78.194.157 => rostelecom-krr2\n", stderr = "" }
        elseif cmd:find("youtube.com/watch", 1, true) then
            return { rc = 0, stdout = watch_ok, stderr = "" }
        elseif cmd:find("youtubei/v1/player", 1, true) then
            if has_url then
                return { rc = 0, stdout = '{"streamingData":{"formats":[{"url":"https://rr1---sn-krr2.googlevideo.com/videoplayback?itag=18"}]}}', stderr = "" }
            end
            return { rc = 0, stdout = '{"streamingData":{"formats":[{"signatureCipher":"s=1"}]}}', stderr = "" }
        elseif cmd:find("/generate_204", 1, true) then
            return { rc = 0, stdout = "204|0.120", stderr = "" }
        end
        return { rc = 1, stdout = "", stderr = "" }
    end
end

local ok_res = M.probe_youtube_delivery({
    exec = mk_exec(true),
    stream_exec = function()
        return { rc = 0, bytes = 262144, ttfb_ms = 90, elapsed_ms = 180, transfer_ms = 90,
                 max_gap_ms = 40, stall_count = 0,
                 headers = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-262143/1000000\r\n\r\n", stderr = "" }
    end
})

local stall_res = M.probe_youtube_delivery({
    exec = mk_exec(true),
    stream_exec = function()
        return { rc = 0, bytes = 262144, ttfb_ms = 120, elapsed_ms = 1200, transfer_ms = 1080,
                 max_gap_ms = 750, stall_count = 1,
                 headers = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-262143/1000000\r\n\r\n", stderr = "" }
    end
})

local slow_calls = 0
local slow_res = M.probe_youtube_delivery({
    exec = mk_exec(true),
    stream_exec = function()
        slow_calls = slow_calls + 1
        return { rc = 0, bytes = 262144, ttfb_ms = 200, elapsed_ms = 3000, transfer_ms = 2800,
                 max_gap_ms = 100, stall_count = 0,
                 headers = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-262143/1000000\r\n\r\n", stderr = "" }
    end
})

local blk_res = M.probe_youtube_delivery({
    exec = mk_exec(true),
    stream_exec = function()
        return { rc = 28, bytes = 0, ttfb_ms = 0, elapsed_ms = 10000, transfer_ms = 0,
                 max_gap_ms = 0, stall_count = 0, headers = "", stderr = "Operation timed out" }
    end
})

print(M.to_json({ ok_res = ok_res, stall_res = stall_res, slow_res = slow_res, slow_calls = slow_calls, blk_res = blk_res }))
''')
        self.assertEqual(out["ok_res"]["status"], "DELIVERY_OK")
        self.assertEqual(out["ok_res"]["samples_count"], 1)
        self.assertEqual(out["ok_res"]["ggc_cluster"], "rostelecom-krr2")
        self.assertEqual(out["stall_res"]["status"], "DELIVERY_STALLS")
        self.assertEqual(out["stall_res"]["samples_count"], 2)
        self.assertEqual(out["slow_res"]["status"], "DELIVERY_SLOW")
        self.assertEqual(out["slow_calls"], 2)
        self.assertEqual(out["blk_res"]["status"], "DELIVERY_BLOCKED")

    def test_tcp16_classifier(self):
        out = self.run_lua(r'''
local c_ok = M.probe_tcp16({ stream_exec = function() return { rc = 0, bytes = 65536, elapsed_ms = 150, stderr = "" } end })
local c_drop = M.probe_tcp16({ stream_exec = function() return { rc = 56, bytes = 16384, elapsed_ms = 220, stderr = "Recv failure: Connection reset by peer" } end })
local c_inc = M.probe_tcp16({ stream_exec = function() return { rc = 0, bytes = 1500, elapsed_ms = 80, stderr = "" } end })
local c_fail = M.probe_tcp16({ stream_exec = function() return { rc = 28, bytes = 0, elapsed_ms = 6000, stderr = "timed out" } end })
print(M.to_json({ ok = c_ok, drop = c_drop, inc = c_inc, fail = c_fail }))
''')
        self.assertEqual(out["ok"]["status"], "TCP16_OK")
        self.assertEqual(out["drop"]["status"], "TCP16_DROP")
        self.assertTrue(out["drop"]["in_window"])
        self.assertEqual(out["inc"]["status"], "TCP16_INCONCLUSIVE")
        self.assertEqual(out["fail"]["status"], "TCP16_FAIL")

    def test_tls_phase_and_matrix_verdicts(self):
        out = self.run_lua(r'''
local p_ok = M.classify_tls_probe(0, "200|0.030|0.090|0.120", "")
local p_rst_ch = M.classify_tls_probe(35, "000|0.030|0.000|0.000", "OpenSSL SSL_connect: Connection reset by peer")
local p_drp_ch = M.classify_tls_probe(28, "000|0.030|0.000|0.000", "SSL connection timeout")
local p_rst_post = M.classify_tls_probe(56, "000|0.030|0.090|0.000", "Recv failure: Connection reset by peer")
local p_ip = M.classify_tls_probe(28, "000|0.000|0.000|0.000", "Connection timed out")

local v_ok = M.verdict_tls_row("OK", "OK", "OK")
local v_part = M.verdict_tls_row("OK", "OK", "DRP_CH")
local v_post = M.verdict_tls_row("OK", "RST_POST", "OK")
local v_ch = M.verdict_tls_row("OK", "RST_CH", "RST_CH")
local v_ip = M.verdict_tls_row("ERR", "TCP_TIMEOUT", "TCP_TIMEOUT")

print(M.to_json({
    p_ok = p_ok, p_rst_ch = p_rst_ch, p_drp_ch = p_drp_ch, p_rst_post = p_rst_post, p_ip = p_ip,
    v_ok = v_ok, v_part = v_part, v_post = v_post, v_ch = v_ch, v_ip = v_ip
}))
''')
        self.assertEqual(out["p_ok"]["status"], "OK")
        self.assertEqual(out["p_rst_ch"]["status"], "RST_CH")
        self.assertEqual(out["p_drp_ch"]["status"], "DRP_CH")
        self.assertEqual(out["p_rst_post"]["status"], "RST_POST")
        self.assertEqual(out["p_ip"]["status"], "TCP_TIMEOUT")
        self.assertEqual(out["v_ok"], "OK")
        self.assertEqual(out["v_part"], "PARTIAL_TLS")
        self.assertEqual(out["v_post"], "DPI_POST_HS")
        self.assertEqual(out["v_ch"], "DPI_RST_CH")
        self.assertEqual(out["v_ip"], "IP_BLOCK")

    def test_dns_a_aaaa_vs_doh_no_false_spoof(self):
        out = self.run_lua(r'''
local sample_ns = [[
Server:		127.0.0.1
Address:	127.0.0.1:53

Non-authoritative answer:
Name:	youtube.com
Address: 64.233.165.91
Address: 64.233.165.100
]]
local ips_a, st_a = M.parse_nslookup_ips(sample_ns, "A")
local v_ok = M.classify_dns_pair({"64.233.165.91"}, "OK", {"64.233.165.91", "64.233.165.93"}, "OK", "A")
local v_pool = M.classify_dns_pair({"142.250.74.14"}, "OK", {"64.233.165.91"}, "OK", "A")
local v_spoof = M.classify_dns_pair({"127.0.0.1"}, "OK", {"64.233.165.91"}, "OK", "A")
local v_fakeip = M.classify_dns_pair({"198.18.0.42"}, "OK", {"64.233.165.91"}, "OK", "A")
local v_dohblk = M.classify_dns_pair({"64.233.165.91"}, "OK", {}, "DOH_BLOCK", "A")
local v_norec = M.classify_dns_pair({}, "NO_RECORD", {}, "NO_RECORD", "AAAA")

print(M.to_json({
    ips_a = ips_a, st_a = st_a,
    v_ok = v_ok, v_pool = v_pool, v_spoof = v_spoof, v_fakeip = v_fakeip,
    v_dohblk = v_dohblk, v_norec = v_norec
}))
''')
        self.assertEqual(out["ips_a"], ["64.233.165.91", "64.233.165.100"])
        self.assertEqual(out["st_a"], "OK")
        self.assertEqual(out["v_ok"], "OK")
        self.assertEqual(out["v_pool"], "DIFFERENT_POOL")
        self.assertEqual(out["v_spoof"], "SPOOF_SUSPECT")
        self.assertEqual(out["v_fakeip"], "SPOOF_SUSPECT")
        self.assertEqual(out["v_dohblk"], "DOH_BLOCK")
        self.assertEqual(out["v_norec"], "NO_RECORD")

    def test_run_full_stale_context_and_recommendations(self):
        out = self.run_lua(r'''
local ctx_calls = 0
local res = M.run_full({
    no_video = true,
    capture_context = function()
        ctx_calls = ctx_calls + 1
        return ctx_calls == 1 and "eth0|zapret2wizard|s1" or "tun0|zapret2wizard|s1"
    end,
    exec = function(cmd)
        if cmd:find("nslookup", 1, true) then
            return { rc = 0, stdout = "Name: youtube.com\nAddress: 64.233.165.91\n", stderr = "" }
        elseif cmd:find("dns-query", 1, true) or cmd:find("dns.google", 1, true) then
            return { rc = 0, stdout = '{"Status":0,"Answer":[{"type":1,"data":"64.233.165.91"}]}', stderr = "" }
        elseif cmd:find("http://", 1, true) then
            return { rc = 0, stdout = "200|0.020", stderr = "" }
        elseif cmd:find("https://", 1, true) then
            return { rc = 0, stdout = "200|0.020|0.060|0.090", stderr = "" }
        end
        return { rc = 0, stdout = "", stderr = "" }
    end,
    stream_exec = function()
        return { rc = 56, bytes = 16384, elapsed_ms = 200, stderr = "reset" }
    end
})
print(M.to_json(res))
''')
        self.assertFalse(out["context_stable"])
        self.assertEqual(out["overall_status"], "STALE_CONTEXT")
        self.assertEqual(out["tcp16"]["status"], "TCP16_DROP")
        self.assertTrue(len(out["recommendations"]) >= 1)

    def test_helper_deep_diag_yt_delivery_and_diag_report(self):
        fake_mod = self.work / "fake_mod.lua"
        fake_mod.write_text(
            'local mode = arg and arg[1] or "full"\n'
            'if mode == "yt_delivery" then\n'
            '  print(\'{"ok":true,"checked_at":1700000000,"status":"DELIVERY_OK","stream_mode":"videoplayback","stream_host":"rr1.test.googlevideo.com","ttfb_ms":42,"median_goodput_mbps":12.5,"max_gap_ms":15,"stall_count":0}\')\n'
            'else\n'
            '  print(\'{"ok":true,"checked_at":1700000000,"overall_status":"TCP16_DROP","context_stable":true,"tcp16":{"status":"TCP16_DROP","bytes":16384},"tls_matrix":{"rst_stats":{"rst_ch":0,"drp_ch":0,"rst_post":1,"partial_tls":0}},"dns_compare":{"summary":{"ok":4,"different_pool":2,"spoof_suspect":0,"doh_block":0}},"youtube_delivery":{"status":"DELIVERY_STALLS","stream_mode":"videoplayback","stream_host":"rr1.test.googlevideo.com","ttfb_ms":110,"median_goodput_mbps":1.4,"max_gap_ms":650,"stall_count":1}}\')\n'
            'end\n',
            encoding="utf-8",
        )
        dd_cache = self.work / "deep_diag.json"
        yt_cache = self.work / "yt_delivery.json"
        env = dict(
            self.env,
            BCW_DEEP_DIAG_MODULE=str(fake_mod),
            BCW_DEEP_DIAG_CACHE=str(dd_cache),
            BCW_YT_DELIVERY_CACHE=str(yt_cache),
        )
        sh_cmd = (
            f'BCW_LIB_ONLY=1\n. "{HELPER.as_posix()}"\n'
            'cmd_deep_diag\n'
            'cmd_deep_diag --cached-only\n'
            'cmd_yt_delivery\n'
            'cmd_yt_delivery --cached-only\n'
        )
        p = subprocess.run(["busybox", "sh", "-c", sh_cmd], env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(p.returncode, 0, p.stderr + p.stdout)
        lines = [json.loads(line) for line in p.stdout.strip().splitlines()]
        self.assertEqual(len(lines), 4)
        self.assertEqual(lines[0]["overall_status"], "TCP16_DROP")
        self.assertEqual(lines[1]["overall_status"], "TCP16_DROP")
        self.assertEqual(lines[2]["status"], "DELIVERY_OK")
        self.assertEqual(lines[3]["status"], "DELIVERY_OK")

        # Verify cmd_diag includes cached Deep DPI & YT Delivery line
        diag_cmd = (
            f'BCW_LIB_ONLY=1\n. "{HELPER.as_posix()}"\n'
            'STATUS_FILE=/nonexistent/s.json LOG_FILE=/nonexistent/l.log VERSION_FILE=/nonexistent/v.json OUTPUT_SCAN=/nonexistent/o.json\n'
            'cmd_diag\n'
        )
        dp = subprocess.run(["busybox", "sh", "-c", diag_cmd], env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(dp.returncode, 0, dp.stderr + dp.stdout)
        self.assertIn("Deep DPI & YT Delivery: overall=TCP16_DROP", dp.stdout)
        self.assertIn("TCP16=TCP16_DROP(16384B)", dp.stdout)
        self.assertIn("YT_Delivery=DELIVERY_STALLS", dp.stdout)

    def test_ui_acl_and_hostlist_wiring(self):
        main_txt = MAIN_JS.read_text(encoding="utf-8")
        self.assertIn("buildDeepDpiDiagCard", main_txt)
        self.assertIn("'bcw-deep-diag-card'", main_txt)
        self.assertIn("deep_diag:", main_txt)
        self.assertIn("yt_delivery:", main_txt)
        self.assertIn("🎬 Видеопоток (GGC)", main_txt)

        node_bin = shutil.which("node") or shutil.which("node.exe")
        if node_bin:
            rel_js = MAIN_JS.relative_to(ROOT).as_posix()
            js_chk = subprocess.run([node_bin, "--check", rel_js], cwd=str(ROOT), capture_output=True, text=True, timeout=15)
            self.assertEqual(js_chk.returncode, 0, js_chk.stderr)

        acl_obj = json.loads(ACL.read_text(encoding="utf-8"))
        read_files = acl_obj["luci-app-blockcheckw"]["read"]["file"]
        self.assertIn("/usr/share/zapret2wizard/dpi_diagnostics.lua", read_files)
        self.assertIn("/tmp/bcw_deep_diag.json", read_files)
        self.assertIn("/tmp/bcw_yt_delivery.json", read_files)

        yt_hosts = [l.strip() for l in YT_LIST.read_text(encoding="utf-8").splitlines() if l.strip()]
        self.assertIn("clients6.google.com", yt_hosts)
        self.assertIn("video.google.com", yt_hosts)
        self.assertLessEqual(len(yt_hosts), 30)

    def test_apply_all_prioritizes_data_phase_on_tcp16_drop(self):
        src = HELPER.read_text(encoding="utf-8")
        marker = "ordered_raw=$(lua - \"$res_tmp\" \"$dom\" \"$active_script\" \"$mem_file\" \"$skip_active\" \"$target\" <<'ORDLUA' 2>/dev/null\n"
        idx = src.index(marker) + len(marker)
        end = src.index("\nORDLUA\n", idx)
        ord_lua = src[idx:end]

        res_file = self.work / "res.json"
        res_file.write_text(json.dumps({
            "strategies": [
                {"args": "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"},
                {"args": "--payload=tls_client_hello --lua-desync=phantom_twin:mode=auto"},
                {"args": "--payload=tls_client_hello --lua-desync=wssize_fixer:wsize=1:scale=6"},
            ]
        }), encoding="utf-8")
        mem_file = self.work / "mem.json"
        mem_file.write_text('{"banned":{},"recipes":{}}', encoding="utf-8")
        dd_cache = self.work / "deep_diag_tcp16.json"
        dd_cache.write_text('{"ok":true,"checked_at":4102444800,"tcp16":{"status":"TCP16_DROP"}}', encoding="utf-8")

        env = dict(self.env, BCW_DEEP_DIAG_CACHE=str(dd_cache))
        p = subprocess.run(
            [LUA, "-", str(res_file), "rutracker.org", "", str(mem_file), "1", "builtin"],
            input=ord_lua, env=env, capture_output=True, text=True, timeout=15
        )
        self.assertEqual(p.returncode, 0, p.stderr + p.stdout)
        lines = [l for l in p.stdout.strip().splitlines() if "|--" in l]
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[0].startswith("wizard_phantom|"), lines)
        self.assertTrue(lines[1].startswith("wssize|"), lines)


if __name__ == "__main__":
    unittest.main(verbosity=2)
