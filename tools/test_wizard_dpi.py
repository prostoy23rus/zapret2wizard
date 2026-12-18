#!/usr/bin/env python3
"""Offline tests for Zapret2Wizard Custom Lua DPI Engine (Stages 1 & 2)."""

import json
import os
import re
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
LUAC = os.environ.get("LUAC", "luac5.4")

sys.path.insert(0, str(ROOT / "scripts"))
import merge_genome_catalog  # noqa: E402


def run_lua(code: str, env=None) -> subprocess.CompletedProcess:
    merged_env = os.environ.copy()
    if env:
        merged_env.update(env)
    return subprocess.run(
        [LUA, "-"],
        input=code,
        text=True,
        capture_output=True,
        env=merged_env,
        timeout=20,
    )


class WizardDpiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="bcw-wiz-dpi-")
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

    def test_lua_syntax_and_luajit_compat(self):
        for p in (WIZ_LUA, EVOLVE_LUA, CIRCULAR_LUA):
            res = subprocess.run([LUAC, "-p", str(p)], capture_output=True, text=True, timeout=10)
            self.assertEqual(res.returncode, 0, f"luac failed for {p}: {res.stderr}")

        # Ensure zapret-wizard-dpi.lua avoids Lua 5.3+ only operators ('//', '&', '|') in code lines.
        for idx, line in enumerate(WIZ_LUA.read_text(encoding="utf-8").splitlines(), 1):
            code_part = line.split("--", 1)[0]
            # Strip quoted string literals before checking operators.
            stripped = re.sub(r'"[^"]*"|\'[^\']*\'', '""', code_part)
            self.assertNotIn("//", stripped, f"Lua 5.3 integer division '//' on line {idx}")
            self.assertIsNone(re.search(r"[^~<>][&|][^=]", stripped), f"bitwise &/| on line {idx}: {line}")

    def test_all_five_primitives_with_mock_nfqws2(self):
        lua_test = rf'''
package.path = "{SHARE.as_posix()}/?.lua;{LUA_DIR.as_posix()}/?.lua;" .. package.path
json = require("luci.jsonc")

-- Minimal mock of nfqws2 globals & C primitives
NFQWS2_COMPAT_VER = 6
VERDICT_PASS = 0
VERDICT_MODIFY = 1
VERDICT_DROP = 2
TH_SYN = 0x02
TH_ACK = 0x10
TH_URG = 0x20
TCP_KIND_SCALE = 3
TCP_KIND_TS = 8
TCP_KIND_MD5 = 19
b_debug = false

function bitand(a, b) return a & b end
function bitor(a, b) return a | b end
function bitnot(a) return ~a end
function u32add(a, b) return (a + (tonumber(b) or 0)) & 0xffffffff end
function u32(s)
    local a, b, c, d = string.byte(s, 1, 4)
    return ((a or 0) << 24) | ((b or 0) << 16) | ((c or 0) << 8) | (d or 0)
end
function bu32(v)
    return string.char((v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff)
end
function bu8(v) return string.char(v & 0xff) end
function u8add(a, b) return ((a or 0) + (b or 0)) & 0xff end
function u16add(a, b) return ((a or 0) + (b or 0)) & 0xffff end
function u32add(a, b) return ((a or 0) + (b or 0)) & 0xffffffff end
function brandom(n) return string.rep("\xaa", n) end
function bitxor(a, b, c)
    local r = a ~ (b or 0)
    if c then r = r ~ c end
    return r
end
function getpid() return 1000 end
function gettid() return 1 end
function clock_gettime() return 123456 end
function DLOG(_) end
function u8(s) return string.byte(s, 1) or 0 end
function ntop(b) return "142.250.74.14" end
function brandom_az(n) return string.rep("a", math.max(0, n)) end
function brandom_az09(n) return string.rep("x", math.max(0, n)) end
function instance_cutoff(ctx, dir)
    if dir == nil then _G._cutoffs = (_G._cutoffs or 0) + 1 end
end
function parse_hex(s) return s end
function reconstruct_iphdr(ip) return ip end
function reconstruct_ip6hdr(ip6) return ip6 end
function csum_ip4_fix(raw) return raw end
function l3_extra_len(dis) return 0 end
function l4_extra_len(dis) return 0 end

_G._sent = {{}}
_G._timers = {{}}
_G._retrans = false

function is_retransmission(desync) return _G._retrans end

function rawsend_dissect(dis, r_opts, rec_opts)
    local is_fake = false
    if rec_opts and rec_opts.badsum then is_fake = true end
    if dis and dis.tcp then
        if dis.tcp.th_seq ~= 1000 and dis.tcp.th_seq < 1000 then is_fake = true end
        for _, o in ipairs(dis.tcp.options or {{}}) do
            if o.kind == TCP_KIND_MD5 then is_fake = true end
            if o.kind == TCP_KIND_TS and o.data ~= string.rep("\x01", 8) then is_fake = true end
        end
    end
    table.insert(_G._sent, {{
        payload = dis.payload or "",
        seq = dis.tcp.th_seq,
        ack = dis.tcp.th_ack,
        fake = is_fake,
        delayed = false,
    }})
    return true
end

function timer_set(name, cb, delay, oneshot, data)
    table.insert(_G._timers, {{ name = name, cb = cb, delay = delay, oneshot = oneshot, data = data }})
end

function dis_timer_name(dis) return "t_" .. tostring(dis.tcp.th_sport) end

function resolve_pos(data, l7, expr)
    if expr == "midsld" then
        local s, e = data:find("youtube%.com", 1, false)
        if s then return s + 3 end
        return math.floor(#data / 2) + 1
    end
    local base, off = expr:match("^midsld([+-]?[0-9]*)$")
    if base then
        local s = data:find("youtube%.com", 1, false) or math.floor(#data / 2)
        return math.max(2, s + 3 + (tonumber(off) or 0))
    end
    local n = tonumber(expr)
    if n then return n + 1 end
    return math.floor(#data / 2) + 1
end

function resolve_multi_pos(data, l7, expr)
    local out = {{}}
    for tok in tostring(expr):gmatch("[^,]+") do
        local p = resolve_pos(data, l7, tok)
        if p and p >= 1 and p <= #data then out[#out + 1] = p end
    end
    table.sort(out)
    return out
end

function resolve_range(data, l7, expr, inc)
    local s, e = data:find("www%.youtube%.com", 1, false)
    if s then return {{ s, e }} end
    return nil
end

dofile("{LUA_DIR.as_posix()}/zapret-lib.lua")
dofile("{LUA_DIR.as_posix()}/zapret-antidpi.lua")
dofile("{WIZ_LUA.as_posix()}")

local function make_ch(pad_len)
    local body = "\x01\x00\x00\x40" .. string.rep("\xab", 20) .. "\x00\x14\x00\x00\x0fwww.youtube.com" .. string.rep("\xcd", pad_len or 120)
    local len_hi = math.floor(#body / 256)
    local len_lo = #body % 256
    return "\x16\x03\x01" .. string.char(len_hi, len_lo) .. body
end

local function make_desync(payload, arg, sport, l7, reasm)
    return {{
        outgoing = true,
        l7payload = l7 or "tls_client_hello",
        func_instance = "wiz_test_0",
        tcp_mss = 1460,
        reasm_data = reasm,
        target = {{ ip = "142.250.74.14" }},
        track = {{
            hostname = "www.youtube.com",
            pos = {{ direct = {{ pcounter = 2 }} }},
            lua_state = {{}},
        }},
        arg = arg or {{}},
        dis = {{
            ip = {{ ip_id = 100, ip_ttl = 64 }},
            tcp = {{ th_sport = sport or 40001, th_dport = 443, th_seq = 1000, th_ack = 500, th_win = 64240, th_flags = 0x18, th_urp = 0, options = {{ {{ kind = TCP_KIND_SCALE, data = "\x07" }}, {{ kind = TCP_KIND_TS, data = string.rep("\x01", 8) }} }} }},
            payload = payload,
        }},
    }}
end

local function reassemble_orig(sent, base_seq, total_len)
    local buf = {{}}
    for _, p in ipairs(sent) do
        if not p.fake then
            local off = p.seq - base_seq + 1
            for i = 1, #p.payload do
                buf[off + i - 1] = string.sub(p.payload, i, i)
            end
        end
    end
    local out = {{}}
    for i = 1, total_len do
        assert(buf[i], "missing byte at index " .. i)
        out[i] = buf[i]
    end
    return table.concat(out)
end

-- 1. temporal_choke (with 2-packet PQ ClientHello via reasm_data!)
local ch2 = make_ch(1600)
_G._sent = {{}}
_G._timers = {{}}
local d1 = make_desync(ch2:sub(1, 1400), {{ pos = "midsld", delay = "22", decoy = "1", tcp_ts = "-600000" }}, 40010, "tls_client_hello", ch2)
assert(temporal_choke({{}}, d1) == VERDICT_DROP)
assert(#_G._timers == 1, "expected 1 delayed head timer")
assert(_G._timers[1].delay == 22)
local orig_before_timer = 0
local fake_cnt = 0
for _, s in ipairs(_G._sent) do
    if s.fake then fake_cnt = fake_cnt + 1 else orig_before_timer = orig_before_timer + 1 end
end
assert(fake_cnt == 1 and orig_before_timer >= 1, "tail + decoy must go before timer fires")
-- Fire delayed head timer
_G[ _G._timers[1].cb ](_G._timers[1].name, _G._timers[1].data)
assert(reassemble_orig(_G._sent, 1000, #ch2) == ch2, "temporal_choke must preserve exact ClientHello")

-- 2. sni_shadow_overlap
local ch1 = make_ch(80)
_G._sent = {{}}
local d2 = make_desync(ch1, {{ split = "midsld", overlap = "16", tcp_md5 = "" }}, 40011)
assert(sni_shadow_overlap({{}}, d2) == VERDICT_DROP)
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "sni_shadow_overlap must preserve exact ClientHello")
assert(_G._sent[1].fake == true and _G._sent[1].payload:find("www%.youtube%.com") == nil, "shadow must hide youtube.com")

-- 3. tls_rec_poison across all 3 styles
for _, st in ipairs({{ "appdata", "ccs", "splitrec" }}) do
    _G._sent = {{}}
    local d3 = make_desync(ch1, {{ style = st, order = "rev", tcp_ts = "-600000" }}, 40012)
    assert(tls_rec_poison({{}}, d3) == VERDICT_DROP)
    assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "tls_rec_poison (" .. st .. ") corrupted real ClientHello")
    assert(_G._sent[1].fake == true and _G._sent[1].seq == 1000, "decoy must have fake opts at seq 0")
    if st == "appdata" then assert(_G._sent[1].payload:sub(1, 5) == "\x17\x03\x03\x40\x00") end
    if st == "ccs" then assert(_G._sent[1].payload:sub(1, 6) == "\x14\x03\x03\x00\x01\x01") end
end

-- 4. data_phase_shield (window rewrite pre-data + early app-data split + cutoff)
_G._sent = {{}}
_G._cutoffs = 0
local shared_track = {{ hostname = "www.youtube.com", pos = {{ direct = {{ pcounter = 1 }} }}, lua_state = {{}} }}
local d_syn = make_desync("", {{ wsize = "1", scale = "6", data_pkts = "2", split = "2", badsum = "" }}, 40013, "empty")
d_syn.track = shared_track
assert(data_phase_shield({{}}, d_syn) == VERDICT_MODIFY)
assert(d_syn.dis.tcp.th_win == 1 and string.byte(d_syn.dis.tcp.options[1].data, 1) == 6)
local d_ch = make_desync(ch1, d_syn.arg, 40013, "tls_client_hello")
d_ch.track = shared_track
assert(data_phase_shield({{}}, d_ch) == VERDICT_MODIFY) -- lets CH pass to next desync
for n = 1, 2 do
    _G._sent = {{}}
    local app = "\x17\x03\x03\x00\x20" .. string.rep("Z", 32)
    local d_app = make_desync(app, d_syn.arg, 40013, "tls_app_data")
    d_app.track = shared_track
    assert(data_phase_shield({{}}, d_app) == VERDICT_DROP)
    assert(reassemble_orig(_G._sent, 1000, #app) == app)
end
local d_app3 = make_desync("\x17\x03\x03\x00\x10" .. string.rep("Y", 16), d_syn.arg, 40013, "tls_app_data")
d_app3.track = shared_track
assert(data_phase_shield({{}}, d_app3) == VERDICT_PASS)
assert(_G._cutoffs == 1, "must auto-cutoff after data_pkts")

-- 5. poly_rotor: branch rotation on retransmission + LRU cap <= 256
WIZ_POLY_STATE = {{ order = {{}}, map = {{}} }}
for i = 1, 300 do
    _G._sent = {{}}
    _G._timers = {{}}
    local dp = make_desync(ch1, {{ mode = "mix", delay_max = "20", tcp_ts = "-600000" }}, 41000 + i)
    dp.track.hostname = "host" .. tostring(i) .. ".googlevideo.com"
    _G._retrans = (i % 3 == 0)
    assert(poly_rotor({{}}, dp) == VERDICT_DROP)
    for _, t in ipairs(_G._timers) do _G[t.cb](t.name, t.data) end
    assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "poly_rotor branch failed for flow " .. i)
end
assert(#WIZ_POLY_STATE.order <= 256, "LRU exceeded 256 cap")

-- 6a. phantom_twin Mode B (core/backbone incoming_ttl=118 -> hops=10 > 6): exact JA4 twin + PAWS + ghost + SABR split
WIZ_PT_CLEAN_IPS = {{ order = {{}}, map = {{}} }}
_G._sent = {{}}
_G._cutoffs = 0
local pt_track = {{ hostname = "www.youtube.com", incoming_ttl = 118, pos = {{ direct = {{ pcounter = 2 }} }}, lua_state = {{}} }}
local d_pt = make_desync(ch1, {{ dual = "1", near_hops = "6", sabr_split = "2", badsum = "" }}, 42001, "tls_client_hello")
d_pt.track = pt_track
assert(phantom_twin({{}}, d_pt) == VERDICT_DROP)
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "phantom_twin (Mode B) must preserve exact ClientHello")
assert(_G._sent[1].fake == true and #_G._sent[1].payload == #ch1, "twin[1] must preserve exact ClientHello length")
assert(_G._sent[1].payload:find("www%.youtube%.com") == nil, "twin[1] must mask real SNI")
assert(_G._sent[1].payload:find("%.sberbank%.ru") == nil or not _G._sent[1].payload:find("%z%.sberbank"), "no malformed leading dot")
assert(_G._sent[#_G._sent].fake == false and _G._sent[#_G._sent].seq == 1000 and #_G._sent[#_G._sent].payload == 1, "Mode B must send byte 0x16 last")
-- Check dual PAWS shadow (seq == 1000, valid L4 checksum => fake via modified tcp_ts) and interleaved SNI-hole ghost
local paws_found, ghost_found = false, false
for _, s in ipairs(_G._sent) do
    if s.fake and s.seq == 1000 and #s.payload < #ch1 then paws_found = true end
    if s.fake and s.seq > 1000 and #s.payload == #("www.youtube.com") then ghost_found = true end
end
assert(paws_found, "phantom_twin must emit dual PAWS shadow")
assert(ghost_found, "phantom_twin must emit interleaved SNI-hole ghost")
-- Phase 2: post-handshake SABR AppData (0x17) 2-byte forward split on pkts 1-2, cutoff on pkt 3
for n = 1, 2 do
    _G._sent = {{}}
    local app = "\x17\x03\x03\x00\x20" .. string.rep("A", 32)
    local d_p2 = make_desync(app, d_pt.arg, 42001, "tls_app_data")
    d_p2.track = pt_track
    assert(phantom_twin({{}}, d_p2) == VERDICT_DROP)
    assert(reassemble_orig(_G._sent, 1000, #app) == app, "phantom_twin SABR split failed")
    assert(#_G._sent == 2 and #_G._sent[1].payload == 2 and _G._sent[1].fake == false)
end
local d_p3 = make_desync("\x17\x03\x03\x00\x10" .. string.rep("B", 16), d_pt.arg, 42001, "tls_app_data")
d_p3.track = pt_track
assert(phantom_twin({{}}, d_p3) == VERDICT_PASS)
assert(_G._cutoffs == 1, "phantom_twin must cutoff after sabr_split=2 packets")

-- 6b. phantom_twin Mode A (local GGC incoming_ttl=123 -> hops=5 <= 6): ZERO fakes + reverse micro-disorder + byte 0x16 LAST + SABR split
_G._sent = {{}}
_G._cutoffs = 0
local pt_local_track = {{ hostname = "www.youtube.com", incoming_ttl = 123, pos = {{ direct = {{ pcounter = 2 }} }}, lua_state = {{}} }}
local d_pt_local = make_desync(ch1, {{ dual = "1", near_hops = "6", sabr_split = "2", badsum = "" }}, 42005, "tls_client_hello")
d_pt_local.target = {{ ip = "95.167.58.205" }}
d_pt_local.track = pt_local_track
assert(phantom_twin({{}}, d_pt_local) == VERDICT_DROP)
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "phantom_twin Mode A must preserve exact ClientHello")
local local_fakes = 0
for _, s in ipairs(_G._sent) do
    if s.fake then local_fakes = local_fakes + 1 end
end
assert(local_fakes == 0, "Mode A (local hop<=6) MUST send 0 fake packets, got " .. local_fakes)
assert(#_G._sent >= 4 and _G._sent[#_G._sent].seq == 1000 and #_G._sent[#_G._sent].payload == 1, "Mode A must send byte 0x16 last")
assert(pt_local_track.lua_state.wiz_pt_mode == "clean")
-- Mode A Phase 2 SABR 2B split still works identically
_G._sent = {{}}
local app_local = "\x17\x03\x03\x00\x20" .. string.rep("L", 32)
local d_pt_local_app = make_desync(app_local, d_pt_local.arg, 42005, "tls_app_data")
d_pt_local_app.track = pt_local_track
assert(phantom_twin({{}}, d_pt_local_app) == VERDICT_DROP)
assert(reassemble_orig(_G._sent, 1000, #app_local) == app_local)
assert(#_G._sent == 2 and #_G._sent[1].payload == 2)

-- 6c. phantom_twin RST auto-learning: incoming TH_RST on Mode B flow (hops=10) switches next flow on same IP to Mode A (0 fakes)
_G._sent = {{}}
local d_rst_twin = make_desync(ch1, {{ dual = "1", near_hops = "6", sabr_split = "2", badsum = "" }}, 42006, "tls_client_hello")
d_rst_twin.target = {{ ip = "95.167.58.299" }}
d_rst_twin.track = {{ hostname = "www.youtube.com", incoming_ttl = 118, pos = {{ direct = {{ pcounter = 2 }} }}, lua_state = {{}} }}
assert(phantom_twin({{}}, d_rst_twin) == VERDICT_DROP)
assert(d_rst_twin.track.lua_state.wiz_pt_mode == "twin")
local d_rst_in = make_desync("", d_rst_twin.arg, 42006, "empty")
d_rst_in.outgoing = false
d_rst_in.target = d_rst_twin.target
d_rst_in.track = d_rst_twin.track
d_rst_in.dis.tcp.th_flags = TH_RST or 4
assert(phantom_twin({{}}, d_rst_in) == VERDICT_PASS)
_G._sent = {{}}
local d_after_rst = make_desync(ch1, d_rst_twin.arg, 42007, "tls_client_hello")
d_after_rst.target = {{ ip = "95.167.58.299" }}
d_after_rst.track = {{ hostname = "www.youtube.com", incoming_ttl = 118, pos = {{ direct = {{ pcounter = 2 }} }}, lua_state = {{}} }}
assert(phantom_twin({{}}, d_after_rst) == VERDICT_DROP)
assert(d_after_rst.track.lua_state.wiz_pt_mode == "clean", "RST auto-learning must switch IP to Mode A clean")
local rst_fakes = 0
for _, s in ipairs(_G._sent) do if s.fake then rst_fakes = rst_fakes + 1 end end
assert(rst_fakes == 0, "RST-learned IP must send 0 fakes on next connection")

-- 6d. phantom_twin (Chrome 1800-byte PQMLKEM ClientHello with late SNI around offset 1620, Mode B)
WIZ_PT_CLEAN_IPS = {{ order = {{}}, map = {{}} }}
local pq_prefix = "\x16\x03\x01\x07\x03\x01\x00\x06\xff" .. string.rep("\xaa", 1610)
local pq_ch = pq_prefix .. "\x00\x14\x00\x00\x0fwww.youtube.com" .. string.rep("\xbb", 150)
_G._sent = {{}}
local d_pq = make_desync(pq_ch:sub(1, 1400), {{ dual = "1", sabr_split = "2", badsum = "" }}, 42002, "tls_client_hello", pq_ch)
assert(phantom_twin({{}}, d_pq) == VERDICT_DROP)
assert(reassemble_orig(_G._sent, 1000, #pq_ch) == pq_ch, "phantom_twin must preserve 1800B PQMLKEM ClientHello")
assert(_G._sent[1].fake == true and _G._sent[2].fake == true, "PQ twin must span 2 MSS fake segments")
assert((#_G._sent[1].payload + #_G._sent[2].payload) == #pq_ch and _G._sent[2].seq == 1000 + #_G._sent[1].payload, "PQ twin must preserve full 1800B JA4/PQ length")
assert((_G._sent[1].payload .. _G._sent[2].payload):find("www%.youtube%.com") == nil, "PQ twin must mask real SNI")
local late_paws = false
for _, s in ipairs(_G._sent) do
    if s.fake and s.seq > 2000 and #s.payload < 120 then late_paws = true end
end
assert(late_paws, "PQ late-SNI PAWS shadow should target compact SNI window")

-- 6e. phantom_twin Mode B hardens badsum & PAWS with tcp_ack=-66000
for _, s in ipairs(_G._sent) do
    if s.fake then
        assert(s.ack ~= 500, "Mode B fake/PAWS segment must offset th_ack=-66000")
    end
end

-- 6c. ggc_stall_guard ("SABR Pulse") in postnat mode (ifin == nil)
TH_RST = TH_RST or 4
function is_retransmission(desync) return _G._retrans end
function dis_reverse(dis)
    dis.tcp.th_sport, dis.tcp.th_dport = dis.tcp.th_dport, dis.tcp.th_sport
end
function host_ip(desync) return (desync.target and desync.target.ip) or "95.167.58.207" end
local _mock_rev_seq = 6749
function pos_get(desync, mode, rev)
    if rev then return _mock_rev_seq end
    return desync.outgoing and 512 or _mock_rev_seq
end
WIZ_GGC_STALL_IPS = {{ order = {{}}, map = {{}} }}
_G._sent = {{}}
_G._retrans = true
local ggc_track = {{
    hostname = "rr4---sn-gvnuxaxjvh-3ggl.googlevideo.com",
    pos = {{ direct = {{ pcounter = 4 }} }},
    lua_state = {{}},
}}
-- Retrans #1 with rev_seq=6749 (< sabr_ok=32768) triggers phantom_twin heal (NOT bypassed by old 1600B cap!)
local d_ggc1 = make_desync(ch1, {{ retrans = "2", ban_ttl = "600", ban_fails = "2", heal = "1", sabr_ok = "32768" }}, 42003, "tls_client_hello")
d_ggc1.ifin = nil
d_ggc1.ifout = "eth1"
d_ggc1.target = {{ ip = "95.167.58.207" }}
d_ggc1.track = ggc_track
assert(ggc_stall_guard({{}}, d_ggc1) == VERDICT_DROP)
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "ggc_stall_guard heal #1 must run phantom_twin cleanly")
-- Retrans #2 in postnat mode must escalate via tls_rec_poison (NO blackhole VERDICT_DROP without local RST)
_G._sent = {{}}
local d_ggc2 = make_desync(ch1, d_ggc1.arg, 42003, "tls_client_hello")
d_ggc2.ifin = nil
d_ggc2.ifout = "eth1"
d_ggc2.target = {{ ip = "95.167.58.207" }}
d_ggc2.track = ggc_track
d_ggc2.track.lua_state.replay_drop = nil
assert(ggc_stall_guard({{}}, d_ggc2) == VERDICT_DROP)
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "ggc_stall_guard postnat retrans #2 must escalate to tls_rec_poison, not drop")

-- 6f. phantom_twin retransmit on Mode B (twin) flow auto-heals immediately to Mode A (0 fakes) & marks IP clean
WIZ_PT_CLEAN_IPS = {{ order = {{}}, map = {{}} }}
_G._sent = {{}}
_G._retrans = false
local d_ret = make_desync(ch1, {{ dual = "1", near_hops = "6", sabr_split = "2", badsum = "" }}, 42009, "tls_client_hello")
d_ret.target = {{ ip = "173.194.164.209" }}
d_ret.track = {{ hostname = "www.youtube.com", incoming_ttl = 119, pos = {{ direct = {{ pcounter = 2 }} }}, lua_state = {{}} }}
assert(phantom_twin({{}}, d_ret) == VERDICT_DROP)
assert(d_ret.track.lua_state.wiz_pt_mode == "twin")
_G._sent = {{}}
_G._retrans = true
local d_ret2 = make_desync(ch1, d_ret.arg, 42009, "tls_client_hello")
d_ret2.target = d_ret.target
d_ret2.track = d_ret.track
assert(phantom_twin({{}}, d_ret2) == VERDICT_DROP)
assert(d_ret2.track.lua_state.wiz_pt_mode == "clean", "retransmit on twin flow must switch immediately to Mode A clean")
local ret_fakes = 0
for _, s in ipairs(_G._sent) do if s.fake then ret_fakes = ret_fakes + 1 end end
assert(ret_fakes == 0, "retransmit Mode A heal must send 0 fakes")
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "retransmit Mode A heal must preserve exact ClientHello")
_G._retrans = false

-- 6g. phantom_twin must not mutate caller desync.arg; ggc_stall_guard escalates orthogonally after phantom_twin and forces heal on non-first piece
assert(d_pt.arg.tcp_ack == nil, "phantom_twin must not mutate desync.arg.tcp_ack in place")
WIZ_GGC_STALL_IPS = {{ order = {{}}, map = {{}} }}
_G._sent = {{}}
_G._retrans = true
local pt_guard_track = {{
    hostname = "rr4---sn-gvnuxaxjvh-3ggl.googlevideo.com",
    incoming_ttl = 118,
    pos = {{ direct = {{ pcounter = 4 }} }},
    lua_state = {{ wiz_pt_mode = "twin" }},
}}
local d_pt_guard = make_desync(ch1, {{ retrans = "2", ban_ttl = "600", ban_fails = "2", heal = "1", sabr_ok = "32768" }}, 42010, "tls_client_hello")
d_pt_guard.ifin = nil
d_pt_guard.ifout = "eth1"
d_pt_guard.target = {{ ip = "173.194.151.66" }}
d_pt_guard.track = pt_guard_track
assert(ggc_stall_guard({{}}, d_pt_guard) == VERDICT_DROP)
local guard_fakes = 0
for _, s in ipairs(_G._sent) do if s.fake then guard_fakes = guard_fakes + 1 end end
assert(guard_fakes == 0, "ggc_stall_guard after phantom_twin must escalate to zero-fake multidisorder, got " .. guard_fakes .. " fakes")
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "orthogonal multidisorder heal must preserve exact ClientHello")

_G._sent = {{}}
local fh_track = {{
    hostname = "rr5---sn-gvnuxaxjvh-3ggz.googlevideo.com",
    incoming_ttl = 123,
    pos = {{ direct = {{ pcounter = 3 }} }},
    lua_state = {{}},
}}
local d_fh_force = make_desync(ch1, {{ dual = "1", near_hops = "6", sabr_split = "2", force_heal = "1", badsum = "" }}, 42011, "tls_client_hello")
d_fh_force.replay = true
d_fh_force.replay_piece = 2
d_fh_force.target = {{ ip = "188.128.79.16" }}
d_fh_force.track = fh_track
assert(phantom_twin({{}}, d_fh_force) == VERDICT_DROP)
assert(fh_track.lua_state.wiz_pt_mode == "clean", "phantom_twin with force_heal=1 must execute Mode A even when replay_first is false")
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "force_heal Mode A must preserve exact ClientHello")

_G._sent = {{}}
local fh_guard_track = {{
    hostname = "rr5---sn-gvnuxaxjvh-3ggz.googlevideo.com",
    incoming_ttl = 123,
    pos = {{ direct = {{ pcounter = 3 }} }},
    lua_state = {{}},
}}
local d_fh = make_desync(ch1, {{ retrans = "2", ban_ttl = "600", ban_fails = "2", heal = "1", sabr_ok = "32768" }}, 42012, "tls_client_hello")
d_fh.ifin = nil
d_fh.ifout = "eth1"
d_fh.target = {{ ip = "188.128.79.16" }}
d_fh.track = fh_guard_track
assert(ggc_stall_guard({{}}, d_fh) == VERDICT_DROP)
assert(fh_guard_track.lua_state.wiz_pt_mode == "clean", "ggc_stall_guard retrans #1 must engage phantom_twin Mode A on local hop")
assert(reassemble_orig(_G._sent, 1000, #ch1) == ch1, "ggc_stall_guard Mode A heal must preserve exact ClientHello")
_G._retrans = false

print("LUA_PRIMITIVES_OK")
'''
        res = run_lua(lua_test, env=self.env)
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertIn("LUA_PRIMITIVES_OK", res.stdout)

    def test_circular_evolve_helper_and_catalog_compat(self):
        # Verify circular-builder classify + Discord filtering
        circ_test = rf'''
package.path = "{SHARE.as_posix()}/?.lua;" .. package.path
json = require("luci.jsonc")
local f = assert(io.open("{CIRCULAR_LUA.as_posix()}", "r"))
local src = f:read("*a"); f:close()
-- Smoke execute circular-builder on a temp JSON containing all 5 new families
local tmp = os.tmpname()
local tf = assert(io.open(tmp, "w"))
tf:write(json.stringify({{
    strategies = {{
        "--payload=tls_client_hello --lua-desync=temporal_choke:pos=midsld:delay=18:tcp_ts=-600000",
        "--payload=tls_client_hello --lua-desync=sni_shadow_overlap:split=midsld:overlap=16:tcp_md5",
        "--payload=tls_client_hello --lua-desync=tls_rec_poison:style=appdata:order=rev:tcp_ts=-600000",
        "--payload=tls_client_hello --lua-desync=poly_rotor:mode=mix:delay_max=22:badsum",
        "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:tcp_ts=-600000 --lua-desync=tls_rec_poison:style=appdata:order=rev:tcp_ts=-600000",
    }}
}}))
tf:close()
local p = io.popen(string.format('lua5.4 "{CIRCULAR_LUA.as_posix()}" "%s" 2 15 5 loop tls_client_hello youtube', tmp))
local out = p:read("*a"); p:close()
os.remove(tmp)
assert(out:find("temporal_choke") and out:find("sni_shadow_overlap") and out:find("tls_rec_poison") and out:find("poly_rotor"), "expected orthogonal selection of Wizard families: " .. out)
print("CIRCULAR_OK")
'''
        r1 = run_lua(circ_test, env=self.env)
        self.assertEqual(r1.returncode, 0, r1.stderr + r1.stdout)
        self.assertIn("CIRCULAR_OK", r1.stdout)

        # Verify evolve.lua generates/mutates Family 13 cleanly with BCW_WIZARD_DPI=1
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            genomes = td_path / "genomes.json"
            corpus = td_path / "corpus.txt"
            genomes.write_text(json.dumps({
                "providers": {
                    "AS25490_test": {
                        "genomes": {
                            "wiz1": {
                                "args": "--payload=tls_client_hello --lua-desync=tls_rec_poison:style=appdata:order=rev:tcp_ts=-600000",
                                "ok": 3, "fail": 0, "best": 900000, "stability": 100
                            },
                            "wiz2": {
                                "args": "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:badsum --lua-desync=temporal_choke:pos=midsld:delay=22:tcp_md5",
                                "ok": 2, "fail": 0, "best": 800000, "stability": 100
                            }
                        }
                    }
                }
            }), encoding="utf-8")
            env = dict(self.env)
            env["BCW_WIZARD_DPI"] = "1"
            pe = subprocess.run([LUA, str(EVOLVE_LUA), "gen", str(genomes), "AS25490_test", str(corpus), "www.youtube.com", "16"],
                                env=env, capture_output=True, text=True, timeout=15)
            self.assertEqual(pe.returncode, 0, pe.stderr)
            lines = corpus.read_text(encoding="utf-8").splitlines()
            self.assertGreaterEqual(len(lines), 10)
            for line in lines:
                args = line.split(" : nfqws2 ", 1)[1]
                self.assertTrue(merge_genome_catalog.is_safe_nfqws_args(args), f"Rejected by catalog whitelist: {args}")

        # Verify helper emits Family 13 under BCW_WIZARD_DPI_FORCE=1
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            probe = td_path / "probe.txt"
            fake_presets = td_path / "presets.json"
            fake_presets.write_text('{"presets":{}}', encoding="utf-8")
            sh_script = f'''
BCW_LIB_ONLY=1
. "{HELPER}"
PRESETS_FILE="{fake_presets}"
BCW_WIZARD_DPI_FORCE=1
BCW_WIZARD_LUA_PATH="{WIZ_LUA}"
cmd_ttl_probe() {{ echo '{{}}'; }}
generate_smart_probe_corpus "preset_youtube" "www.youtube.com" "{probe}"
'''
            rh = subprocess.run(["sh", "-c", sh_script], env=self.env, capture_output=True, text=True, timeout=15)
            self.assertEqual(rh.returncode, 0, rh.stderr)
            ptxt = probe.read_text(encoding="utf-8")
            for fn in ("phantom_twin", "temporal_choke", "sni_shadow_overlap", "tls_rec_poison", "poly_rotor", "data_phase_shield"):
                self.assertIn(fn, ptxt, f"Missing {fn} in Family 13 corpus")


if __name__ == "__main__":
    unittest.main(verbosity=2)
