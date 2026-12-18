#!/usr/bin/env python3
"""Offline unit tests for v0.50.0 redesign: custom presets, start_bg, notifications, live_health, schedule, evolve by_target."""
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
EVOLVE = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua"
SH = shutil.which("sh") or "/bin/sh"
LUA = os.environ.get("LUA", "lua5.4" if shutil.which("lua5.4") else "lua")


class V050RedesignTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="bcw-v050-")
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)
        (self.work / "ipset").mkdir(parents=True, exist_ok=True)
        (self.work / "etc_config").mkdir(parents=True, exist_ok=True)
        (self.work / "etc_config" / "zapret2wizard").write_text("", encoding="utf-8")
        (self.work / "crontabs").mkdir(parents=True, exist_ok=True)
        (self.work / "run").mkdir(parents=True, exist_ok=True)
        (self.work / "tmp").mkdir(parents=True, exist_ok=True)

        self.uci_db = self.work / "uci.json"
        self.uci_db.write_text(json.dumps({"zapret2wizard": {"main": {".name": "main", ".type": "wizard"}}}), encoding="utf-8")

        # Isolated copy of blockcheckw-helper pointing paths into self.work (no root /etc or /tmp writes)
        helper_txt = HELPER.read_text(encoding="utf-8")
        for src, dst in [
            ("/etc/zapret2wizard/ipset", str(self.work / "ipset")),
            ("/etc/zapret2wizard/provider", str(self.work / "provider")),
            ("/etc/config", str(self.work / "etc_config")),
            ("/etc/crontabs", str(self.work / "crontabs")),
            ("/usr/share/zapret2wizard/", str(ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard") + "/"),
            ("/var/run/bcw_", str(self.work / "run/bcw_")),
            ("/tmp/bcw_", str(self.work / "tmp/bcw_")),
            ("/tmp/blockcheckw", str(self.work / "tmp/blockcheckw")),
        ]:
            helper_txt = helper_txt.replace(src, dst)
        # Keep setsid background spawn hermetic without touching /usr/bin/blockcheckw-helper
        mock_bg = self.work / "bin_bg_noop"
        mock_bg.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        mock_bg.chmod(0o755)
        helper_txt = helper_txt.replace("/usr/bin/blockcheckw-helper start", str(mock_bg) + " start")
        self.helper_copy = self.work / "blockcheckw-helper"
        self.helper_copy.write_text(helper_txt, encoding="utf-8")

        self.shim = self.work / "lua-shim.lua"
        self.shim.write_text(
            f"""
package.preload['luci.jsonc'] = function()
    local j = require('dkjson')
    return {{
        parse = function(s)
            if not s or s == '' then return nil end
            local v = j.decode(s)
            return v
        end,
        stringify = function(v) return j.encode(v) end
    }}
end
package.preload['uci'] = function()
    local j = require('dkjson')
    local db_path = {json.dumps(str(self.uci_db))}
    local function load_db()
        local f = io.open(db_path, 'r')
        if not f then return {{}} end
        local raw = f:read('*a')
        f:close()
        return j.decode(raw) or {{}}
    end
    local function save_db(db)
        local f = io.open(db_path, 'w')
        if f then f:write(j.encode(db)); f:close() end
    end
    return {{
        cursor = function()
            return {{
                get = function(_, pkg, sec, opt)
                    local db = load_db()
                    local s = db[pkg] and db[pkg][sec]
                    if not opt then return s and s['.type'] or nil end
                    return s and s[opt] or nil
                end,
                get_all = function(_, pkg, sec)
                    local db = load_db()
                    return db[pkg] and db[pkg][sec] or nil
                end,
                foreach = function(_, pkg, stype, cb)
                    local db = load_db()
                    local p = db[pkg] or {{}}
                    for k, v in pairs(p) do
                        if type(v) == 'table' and v['.type'] == stype then
                            v['.name'] = v['.name'] or k
                            cb(v)
                        end
                    end
                end,
                set = function(_, pkg, sec, opt, val)
                    local db = load_db()
                    db[pkg] = db[pkg] or {{}}
                    db[pkg][sec] = db[pkg][sec] or {{ ['.name'] = sec }}
                    if val == nil then
                        db[pkg][sec]['.type'] = opt
                    else
                        db[pkg][sec][opt] = val
                    end
                    save_db(db)
                end,
                delete = function(_, pkg, sec, opt)
                    local db = load_db()
                    if not db[pkg] then return end
                    if not opt then db[pkg][sec] = nil
                    elseif db[pkg][sec] then db[pkg][sec][opt] = nil end
                    save_db(db)
                end,
                commit = function() return true end
            }}
        end
    }}
end
""",
            encoding="utf-8",
        )
        # Provide fake uci CLI binary backed by same uci.json
        self.bin_dir = self.work / "bin"
        self.bin_dir.mkdir(parents=True, exist_ok=True)
        uci_cli = self.bin_dir / "uci"
        uci_cli.write_text(
            f"""#!/usr/bin/env python3
import json, sys
from pathlib import Path
db_file = Path({json.dumps(str(self.uci_db))})
args = [a for a in sys.argv[1:] if a != '-q']
db = json.loads(db_file.read_text(encoding='utf-8')) if db_file.exists() else {{}}
if not args:
    sys.exit(1)
cmd = args[0]
def parse_spec(s):
    parts = s.split('.', 2)
    return parts[0], parts[1] if len(parts) > 1 else None, parts[2] if len(parts) > 2 else None
if cmd == 'get' and len(args) >= 2:
    pkg, sec, opt = parse_spec(args[1])
    s = db.get(pkg, {{}}).get(sec)
    if s is None:
        sys.exit(1)
    if opt is None:
        print(s.get('.type', ''))
    elif opt in s:
        print(s[opt])
    else:
        sys.exit(1)
elif cmd == 'set' and len(args) >= 2:
    spec, val = args[1].split('=', 1)
    pkg, sec, opt = parse_spec(spec)
    db.setdefault(pkg, {{}}).setdefault(sec, {{'.name': sec}})
    if opt is None:
        db[pkg][sec]['.type'] = val
    else:
        db[pkg][sec][opt] = val
    db_file.write_text(json.dumps(db), encoding='utf-8')
elif cmd == 'delete' and len(args) >= 2:
    pkg, sec, opt = parse_spec(args[1])
    if pkg in db and sec in db[pkg]:
        if opt is None:
            del db[pkg][sec]
        else:
            db[pkg][sec].pop(opt, None)
        db_file.write_text(json.dumps(db), encoding='utf-8')
elif cmd == 'show' and len(args) >= 2:
    pkg = args[1]
    for sec, d in db.get(pkg, {{}}).items():
        if '.type' in d:
            print(f"{{pkg}}.{{sec}}={{d['.type']}}")
        for k, v in d.items():
            if k not in ('.type', '.name'):
                print(f"{{pkg}}.{{sec}}.{{k}}='{{v}}'")
elif cmd == 'commit':
    pass
""",
            encoding="utf-8",
        )
        uci_cli.chmod(0o755)
        self.env = dict(
            os.environ,
            LUA_INIT="@" + str(self.shim),
            PATH=str(self.bin_dir) + ":" + os.environ.get("PATH", ""),
        )

    def run_helper_sh(self, body):
        script = f"""
lua() {{ command "{LUA}" "$@"; }}
BCW_LIB_ONLY=1
. "{self.helper_copy}"
{body}
"""
        return subprocess.run([SH, "-c", script], env=self.env, capture_output=True, text=True, timeout=20)

    def test_custom_preset_crud_and_routing(self):
        r = self.run_helper_sh(
            """
c=$(cmd_custom_preset_create --name "Telegram" --icon "✈" --domains "t.me core.telegram.org" --probe-domain "core.telegram.org")
l=$(cmd_custom_preset_list)
p=$(_hostlist_path custom_telegram)
s=$(_strategy_section custom_telegram)
d=$(target_domain custom_telegram)
cmd_custom_preset_update --id custom_telegram --name "Telegram App" --probe-domain "t.me" >/dev/null
d2=$(target_domain custom_telegram)
del=$(cmd_custom_preset_delete --id custom_telegram)
l2=$(cmd_custom_preset_list)
printf '%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$c" "$l" "$p" "$s" "$d" "$d2" "$del" "$l2"
"""
        )
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        lines = r.stdout.strip().splitlines()
        created = json.loads(lines[0])
        self.assertTrue(created["ok"])
        self.assertEqual(created["preset"]["id"], "custom_telegram")
        self.assertEqual(created["preset"]["domains_count"], 2)
        listed = json.loads(lines[1])
        self.assertEqual(len(listed["presets"]), 1)
        self.assertEqual(listed["presets"][0]["probe_domain"], "core.telegram.org")
        self.assertTrue(lines[2].endswith("zapret_hosts_custom_telegram.txt"))
        self.assertEqual(lines[3], "BlockcheckW_Custom_telegram")
        self.assertEqual(lines[4], "core.telegram.org")
        self.assertEqual(lines[5], "t.me")
        self.assertEqual(json.loads(lines[6])["deleted"], "custom_telegram")
        self.assertEqual(json.loads(lines[7])["presets"], [])
        self.assertFalse(Path(lines[2]).exists(), "hostlist file must be deleted cleanly")

    def test_start_bg_rejects_bad_target_and_resets_stale_files(self):
        status_f = self.work / "tmp/blockcheckw_status.json"
        log_f = self.work / "tmp/blockcheckw_run.log"
        status_f.write_text('{"state":"finished","strategies":["stale"]}', encoding="utf-8")
        log_f.write_text("stale previous run log\n", encoding="utf-8")

        r_bad = self.run_helper_sh("cmd_start_bg --target nonexistent_preset")
        self.assertNotEqual(r_bad.returncode, 0)
        self.assertFalse(json.loads(r_bad.stdout.strip())["ok"])
        # Note: invalid target rejects BEFORE resetting stale files
        r_good = self.run_helper_sh(
            """
ps() { echo ""; }
scan_preflight() { return 0; }
cmd_start() { echo "MOCK_CMD_START $*"; }
cmd_start_bg --target custom_telegram --domains "t.me"
wait
"""
        )
        self.assertEqual(r_good.returncode, 0, r_good.stderr + r_good.stdout)
        self.assertTrue(json.loads(r_good.stdout.strip().splitlines()[0])["ok"])
        new_status = json.loads(status_f.read_text(encoding="utf-8"))
        self.assertEqual(new_status["status"], "running")
        self.assertEqual(new_status["target"], "custom_telegram")
        self.assertNotIn("stale", log_f.read_text(encoding="utf-8"))

    def test_notifications_live_health_and_canary_config(self):
        r = self.run_helper_sh(
            """
canary_alive() { return 0; }
bcw_notify_push warn preset_youtube "YouTube деградировал" "Переключили слот"
bcw_notify_push ok system "Всё восстановлено" "YouTube снова работает"
g1=$(cmd_notifications_get)
cmd_notifications_read >/dev/null
g2=$(cmd_notifications_get)
lh=$(cmd_live_health)
cc=$(cmd_canary_config_set --enabled 1 --interval 90)
lh2=$(cmd_live_health)
cl=$(cmd_notifications_clear)
printf '%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$g1" "$g2" "$lh" "$cc" "$lh2" "$cl"
"""
        )
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        lines = r.stdout.strip().splitlines()
        g1 = json.loads(lines[0])
        self.assertEqual(g1["unread"], 2)
        self.assertEqual(len(g1["items"]), 2)
        g2 = json.loads(lines[1])
        self.assertEqual(g2["unread"], 0)
        lh = json.loads(lines[2])
        self.assertTrue(lh["ok"])
        self.assertTrue(lh["canary_alive"])
        cc = json.loads(lines[3])
        self.assertTrue(cc["ok"])
        lh2 = json.loads(lines[4])
        self.assertEqual(lh2["canary_interval"], 90)
        self.assertEqual(json.loads(lines[5])["items"], [])

    def test_evolve_night_set_with_custom_time_and_targets(self):
        r = self.run_helper_sh(
            """
cmd_evolve_night_set --enabled 1 --time 03:30 preset_youtube custom_telegram
echo "$(uci get zapret2wizard.main.cron_evolve)|$(uci get zapret2wizard.main.evolve_hour)|$(uci get zapret2wizard.main.evolve_minute)|$(uci get zapret2wizard.main.evolve_targets)"
cat """ + f'"{self.work / "crontabs/root"}"'
        )
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        lines = r.stdout.strip().splitlines()
        self.assertEqual(lines[1], "1|3|30|preset_youtube custom_telegram")
        self.assertIn("30 3 * * * /usr/bin/blockcheckw-helper evolve_nightly", lines[2])

    def test_evolve_lua_target_tracking_and_legacy_untagged(self):
        genomes = self.work / "genomes.json"
        # Seed one legacy untagged genome
        genomes.write_text(
            json.dumps({
                "providers": {
                    "AS25490": {
                        "genomes": {
                            "legacy11": {
                                "args": "--payload=tls_client_hello --lua-desync=multisplit:pos=1",
                                "ok": 2, "fail": 0, "runs": 2, "okruns": 2, "stability": 100, "best": 400000, "last": 1000
                            }
                        }
                    }
                }
            }),
            encoding="utf-8",
        )
        args_str = "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:tcp_md5"
        cands = self.work / "cands.json"
        cands.write_text(json.dumps([{"id": "dead1234", "args": args_str}]), encoding="utf-8")
        scan = self.work / "scan.json"
        scan.write_text(json.dumps({"strategies": [{"args": args_str}]}), encoding="utf-8")
        verified = self.work / "verified.txt"
        verified.write_text("dead1234|1|900000|3|3\n", encoding="utf-8")

        p_up = subprocess.run(
            [LUA, str(EVOLVE), "update", str(genomes), "AS25490", str(cands), str(scan), str(verified), "preset_discord"],
            env=self.env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(p_up.returncode, 0, p_up.stderr + p_up.stdout)

        p_st = subprocess.run(
            [LUA, str(EVOLVE), "status", str(genomes), "AS25490"],
            env=self.env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(p_st.returncode, 0, p_st.stderr + p_st.stdout)
        st = json.loads(p_st.stdout)
        self.assertEqual(st["by_target"].get("preset_discord"), 1)
        self.assertEqual(st["by_target"].get("_untagged"), 1)
        self.assertIn("schedule", st)
        discord_top = [g for g in st["top"] if g.get("target") == "preset_discord"]
        self.assertEqual(len(discord_top), 1)
        self.assertIn("preset_discord", discord_top[0].get("targets", []))

    def test_procd_fd1000_close_canary_pause_and_dns_resolvable_guard(self):
        init_txt = (ROOT / "openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard").read_text(encoding="utf-8")
        helper_txt = HELPER.read_text(encoding="utf-8")
        self.assertGreaterEqual(init_txt.count("1000>&-"), 2, "init.d background hooks must close procd flock fd 1000")
        self.assertGreaterEqual(helper_txt.count("1000>&-"), 3, "canary launcher and daemon must close procd flock fd 1000")
        self.assertIn("/tmp/bcw_scan_paused", helper_txt[helper_txt.index("cmd_canary_run()"):])
        self.assertIn("timeout 3 /etc/init.d/zapret2wizard status", helper_txt)

        # Bare IPv4 line before resolvable hostname must be skipped by target_domain & _domain_resolvable_ipv4
        ipset_dir = self.work / "ipset"
        (ipset_dir / "zapret_hosts_custom_tg2.txt").write_text("5.28.192.0\ncdn-telegram.org\nt.me\n", encoding="utf-8")
        r = self.run_helper_sh(
            """
nslookup() {
    case "$*" in
        *"t.me"*) printf 'Name: t.me\\nAddress: 149.154.167.99\\n' ;;
        *) printf 'Address: 127.0.0.1:53\\n' ;;
    esac
}
getent() { return 1; }
td=$(target_domain custom_tg2)
ip_bad=0; _domain_resolvable_ipv4 5.28.192.0 >/dev/null && ip_bad=1
cdn_bad=0; _domain_resolvable_ipv4 cdn-telegram.org >/dev/null && cdn_bad=1
tme_ip=$(_domain_resolvable_ipv4 t.me || true)
printf '%s|%s|%s|%s\\n' "$td" "$ip_bad" "$cdn_bad" "$tme_ip"
"""
        )
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        self.assertEqual(r.stdout.strip(), "cdn-telegram.org|0|0|149.154.167.99")

    def test_persistent_results_dir_preserves_strategies_on_empty_scan(self):
        helper_txt = HELPER.read_text(encoding="utf-8")
        self.assertIn('/etc/zapret2wizard/results', helper_txt)
        res_dir = self.work / "persist_results"
        r = self.run_helper_sh(
            f"""
RESULTS_DIR="{res_dir}"
save_results preset_youtube '[{{"args":"--payload=tls_client_hello --lua-desync=multisplit:pos=1"}}]'
save_results preset_youtube '[]'
cmd_results preset_youtube
"""
        )
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        data = json.loads(r.stdout.strip())
        self.assertEqual(data["target"], "preset_youtube")
        self.assertEqual(len(data["strategies"]), 1, "Empty scan must not wipe previously found strategies")

    def test_evolve_no_zero_ok_pollution_target_gen_and_family_shortlist(self):
        genomes = self.work / "genomes_clean.json"
        # Seed one proven YouTube genome, one proven Instagram genome, and one legacy 0/1 dead record
        genomes.write_text(
            json.dumps({
                "providers": {
                    "AS12389": {
                        "genomes": {
                            "dead0001": {"args": "--payload=tls_client_hello --lua-desync=fake:blob=0x00000000", "ok": 0, "fail": 3, "best": 0, "last": 1000, "target": "preset_instagram"},
                            "yt000001": {"args": "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld", "ok": 3, "fail": 0, "runs": 3, "okruns": 3, "stability": 100, "best": 900000, "last": 2000, "target": "preset_youtube", "targets": {"preset_youtube": {"ok": 3, "fail": 0}}},
                            "ig000001": {"args": "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000", "ok": 2, "fail": 0, "runs": 2, "okruns": 2, "stability": 100, "best": 12000, "last": 2001, "target": "preset_instagram", "targets": {"preset_instagram": {"ok": 2, "fail": 0}}},
                        }
                    }
                }
            }),
            encoding="utf-8",
        )
        # Status must hide dead0001 (ok=0) and report failed_count >= 1
        st_p = subprocess.run([LUA, str(EVOLVE), "status", str(genomes), "AS12389"], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(st_p.returncode, 0, st_p.stderr + st_p.stdout)
        st = json.loads(st_p.stdout)
        self.assertEqual(st["total_genomes"], 2)
        self.assertGreaterEqual(st.get("failed_count", 0), 1)
        self.assertTrue(all(g["ok"] > 0 for g in st["top"]))

        # Update with a newly failing candidate must NOT add it to genomes, and must prune legacy dead0001
        cands = self.work / "cands_fail.json"
        scan = self.work / "scan_fail.json"
        verified = self.work / "ver_fail.txt"
        cands.write_text(json.dumps([{"id": "badbad01", "args": "--payload=tls_client_hello --lua-desync=multisplit:pos=8,12"}]), encoding="utf-8")
        scan.write_text(json.dumps({"strategies": []}), encoding="utf-8")
        verified.write_text("badbad01|0|0|1|0\n", encoding="utf-8")
        up_p = subprocess.run([LUA, str(EVOLVE), "update", str(genomes), "AS12389", str(cands), str(scan), str(verified), "preset_instagram"], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(up_p.returncode, 0, up_p.stderr + up_p.stdout)
        db = json.loads(genomes.read_text(encoding="utf-8"))
        gmap = db["providers"]["AS12389"]["genomes"]
        self.assertNotIn("badbad01", gmap)
        self.assertNotIn("dead0001", gmap)
        self.assertIn("badbad01", db["providers"]["AS12389"].get("failed", {}))

        # Target-aware gen prioritizes ig000001 first for preset_instagram
        corpus = self.work / "ig_corpus.txt"
        gen_p = subprocess.run([LUA, str(EVOLVE), "gen", str(genomes), "AS12389", str(corpus), "www.instagram.com", "6", "preset_instagram"], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(gen_p.returncode, 0, gen_p.stderr + gen_p.stdout)
        gen_cands = json.loads((self.work / "ig_corpus.txt.candidates").read_text(encoding="utf-8"))
        self.assertIn("hostfakesplit:host=vk.com", gen_cands[0]["args"])

        # Shortlist interleaves families round-robin while keeping candidate #1 first
        sl_cands = self.work / "sl_cands.json"
        sl_scan = self.work / "sl_scan.json"
        entries = [
            {"id": "00000001", "args": "--payload=tls_client_hello --lua-desync=multisplit:pos=1"},
            {"id": "00000002", "args": "--payload=tls_client_hello --lua-desync=multidisorder:pos=1"},
            {"id": "00000003", "args": "--payload=tls_client_hello --lua-desync=multidisorder:pos=midsld"},
            {"id": "00000004", "args": "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com"},
            {"id": "00000005", "args": "--payload=tls_client_hello --lua-desync=wssize:wsize=1:scale=6 --lua-desync=multidisorder:pos=1"},
        ]
        sl_cands.write_text(json.dumps(entries), encoding="utf-8")
        sl_scan.write_text(json.dumps({"strategies": [{"args": e["args"]} for e in entries]}), encoding="utf-8")
        sl_p = subprocess.run([LUA, str(EVOLVE), "shortlist", str(sl_cands), str(sl_scan), "4"], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(sl_p.returncode, 0, sl_p.stderr + sl_p.stdout)
        sl_ids = [line.split("|")[0] for line in sl_p.stdout.strip().splitlines()]
        self.assertEqual(sl_ids[0], "00000001")
        # Must pick diverse families (00000002, 00000004, 00000005) before second multidisorder (00000003)
        self.assertEqual(set(sl_ids), {"00000001", "00000002", "00000004", "00000005"})

    def test_autopilot_staged_heal_and_evo_spoilers_ui(self):
        # Stage 1 recovers via restart/DNS without running evolution
        events = self.work / "ap_events.log"
        r1 = self.run_helper_sh(
            f"""
EVENTS="{events}"
scan_busy() {{ return 1; }}
_svc_heal() {{ echo HEAL >> "$EVENTS"; return 0; }}
_svc_running() {{ return 0; }}
nft() {{ return 0; }}
dns_fix_instagram() {{ echo DNS_IG >> "$EVENTS"; }}
_canary_probe_url() {{ echo "1|200|0.4|12000"; }}
history_add() {{ :; }}
bcw_notify_push() {{ echo "NOTIFY:$1:$3" >> "$EVENTS"; }}
_canary_auto_heal preset_instagram
"""
        )
        self.assertEqual(r1.returncode, 0, r1.stderr + r1.stdout)
        ev1 = events.read_text(encoding="utf-8")
        self.assertIn("DNS_IG", ev1)
        self.assertIn("HEAL", ev1)
        self.assertIn("NOTIFY:ok:Автопилот восстановил preset_instagram", ev1)

        # Stage 2 switches to proven fallback from persistent results when Stage 1 probe still fails
        events2 = self.work / "ap_events2.log"
        res_dir = self.work / "ap_res"
        res_dir.mkdir(parents=True, exist_ok=True)
        fb_strat = "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000"
        (res_dir / "preset_discord.json").write_text(json.dumps({"target": "preset_discord", "strategies": [{"args": fb_strat}]}), encoding="utf-8")
        r2 = self.run_helper_sh(
            f"""
EVENTS="{events2}"
RESULTS_DIR="{res_dir}"
BCW_GENOMES_FILE="{self.work}/no_genomes.json"
MEM_FILE="{self.work}/no_mem.json"
scan_busy() {{ return 1; }}
_svc_heal() {{ return 0; }}
_svc_running() {{ return 0; }}
nft() {{ return 0; }}
dns_fix_discord() {{ :; }}
evolve_provider() {{ echo AS12389; }}
_canary_probe_url() {{ echo "0|000|3.0|0"; }}
cmd_apply() {{ echo "APPLY:$*" >> "$EVENTS"; printf '{{"success":true,"all_ok":true,"target":"preset_discord","script":"%s"}}\\n' "{fb_strat}"; }}
bcw_apply_accepted() {{ return 0; }}
history_add() {{ :; }}
bcw_notify_push() {{ echo "NOTIFY:$1:$3" >> "$EVENTS"; }}
_canary_auto_heal preset_discord
"""
        )
        self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
        ev2 = events2.read_text(encoding="utf-8")
        self.assertIn("APPLY:--target preset_discord --script " + fb_strat, ev2)
        self.assertIn("NOTIFY:ok:Автопилот переключил preset_discord на резерв", ev2)

        # Evolution spoilers & v0.51.3 UI/3-of-3 batch winners checks in main.js
        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        for tok in ("bcw-evo-spoiler", "bcw-evo-cfg-spoiler", "bcw-evo-mem-spoiler", "bcw-mem-spoiler", "bcw-evo-catalog-btn", "memory_unban_all", "function isFullBatchPass", "только 3/3", "function shortStrategyTag", "bcw-mini-action-btn"):
            self.assertIn(tok, js, f"Missing {tok} in main.js")
        self.assertNotIn("bcw-evo-hist-spoiler", js)
        self.assertNotIn("(e.status === 'ok' || e.status === 'unstable')", js)

    def test_evolve_provider_strips_ip_and_block_type(self):
        evolve_lua = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua"
        st_file = self.work / "status_ip.json"
        st_file.write_text(json.dumps({
            "isp": "AS12389 PJSC Rostelecom | 37.78.194.157 | Krasnodar, Krasnodar Krai, RU",
            "block_type": "sni_blocked",
        }), encoding="utf-8")
        r = subprocess.run([LUA, str(evolve_lua), "provider", str(st_file)], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        self.assertEqual(r.stdout.strip(), "AS12389_PJSC_Rostelecom")

        st_empty = self.work / "status_empty.json"
        st_empty.write_text(json.dumps({"isp": "", "block_type": "unknown"}), encoding="utf-8")
        r2 = subprocess.run([LUA, str(evolve_lua), "provider", str(st_empty)], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
        self.assertEqual(r2.stdout.strip(), "auto_unknown")

    def test_strategy_memory_unban_all(self):
        mem_lua = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/strategy_memory.lua"
        mem_file = self.work / "strategy_memory.json"
        mem_file.write_text(json.dumps({
            "domains": {"www.youtube.com": {"recipe": "--payload=tls_client_hello --lua-desync=multisplit:pos=1", "verified": True, "ts": 2000000000}},
            "subnets": {},
            "recipes": {},
            "banned": {
                "www.youtube.com": [{"h": "h1", "args": "a", "ts": 100}, {"h": "h2", "args": "b", "ts": 101}],
                "discord.com": [{"h": "h3", "args": "c", "ts": 102}],
            },
        }), encoding="utf-8")
        env = dict(self.env, BCW_STRATEGY_MEMORY_FILE=str(mem_file))
        r = subprocess.run([LUA, str(mem_lua), "unban_all"], env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        out = json.loads(r.stdout.strip())
        self.assertTrue(out["ok"])
        self.assertEqual(out["cleared"], 3)
        saved = json.loads(mem_file.read_text(encoding="utf-8"))
        self.assertEqual(len(saved["banned"]), 0)
        self.assertIn("www.youtube.com", saved["domains"])

    def test_evolve_nightly_mode_and_last_run_json(self):
        last_json = self.work / "evolve_nightly_last.json"
        marker = self.work / "evolve_last_marker"
        r = self.run_helper_sh(f"""
export BCW_NIGHTLY_LAST="{last_json}"
export BCW_EVOLVE_LAST_MARKER="{marker}"
cmd_evolve_night_set --enabled 1 --mode weekly --time 04:15 preset_youtube preset_youtubei
uci set zapret2wizard.BlockcheckW_YouTube.enabled=1
uci set zapret2wizard.BlockcheckW_YouTube.script='--payload=tls_client_hello --lua-desync=multisplit:pos=1'
scan_busy() {{ return 1; }}
evolve_provider() {{ echo AS12389_PJSC_Rostelecom; }}
cmd_test() {{ echo '{{"all_ok":true}}'; }}
date() {{
    if [ "$1" = "+%u" ]; then echo 2; else command date "$@"; fi
}}
skip_out=$(cmd_evolve_nightly)
get_out=$(cmd_evolve_night_get)
cmd_evolve_night_set --enabled 1 --mode daily --time 04:15 preset_youtube
get_daily=$(cmd_evolve_night_get)
printf '%s\\n%s\\n%s\\n' "$skip_out" "$get_out" "$get_daily"
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        lines = r.stdout.strip().splitlines()
        # First line is {"success":true} from cmd_evolve_night_set, then skip_out, get_out, {"success":true}, get_daily
        skip_obj = json.loads(lines[-3])
        get_obj = json.loads(lines[-2])
        daily_obj = json.loads(lines[-1])
        self.assertTrue(skip_obj["skipped"])
        self.assertEqual(skip_obj["reason"], "service healthy")
        self.assertEqual(get_obj["mode"], "weekly")
        self.assertNotIn("preset_youtubei", get_obj["targets"])
        self.assertIsInstance(get_obj["last_run"], dict)
        self.assertEqual(get_obj["last_run"]["result"], "skipped")
        self.assertEqual(get_obj["last_run"]["reason"], "service healthy")
        self.assertEqual(get_obj["last_run"]["target"], "preset_youtube")
        self.assertEqual(daily_obj["mode"], "daily")
        self.assertTrue(last_json.exists())

    def test_cmd_apply_lock_subshell_pid_and_stale_ttl(self):
        lock_dir = self.work / "apply_runtime.lock"
        # 1) Subshell PID isolation: SIGKILL inside subshell must NOT leave parent $$ wedged in lock
        # 2) Stale TTL: lock older than BCW_APPLY_LOCK_TTL with live PID is automatically reclaimed
        # 3) Fresh live lock properly rejects concurrent apply
        r = self.run_helper_sh(f"""
export BCW_APPLY_LOCK="{lock_dir}"
export BCW_APPLY_LOCK_TTL=10
cmd_apply_impl() {{
    if [ "$1" = "hang" ]; then
        sleep 30
    else
        echo '{{"success":true,"all_ok":true}}'
    fi
}}
# Case 1: launch cmd_apply in subshell, verify live lock rejects concurrent call, then kill -9 subshell & its child
( cmd_apply hang ) >/dev/null 2>&1 &
holder=$!
i=0
while [ ! -s "{lock_dir}/pid" ] && [ "$i" -lt 20 ]; do sleep 0.1; i=$((i + 1)); done
lpid=$(cat "{lock_dir}/pid" 2>/dev/null || true)
busy_out=$(cmd_apply ok)
kill -9 "$lpid" "$holder" 2>/dev/null || true
wait "$holder" 2>/dev/null || true
# Immediately after SIGKILL, lock dir still exists on disk, but lpid != $$ and is dead -> next cmd_apply MUST succeed!
after_kill_out=$(cmd_apply ok)

# Case 2: stale lock older than TTL with live PID (ourselves!) -> MUST be reclaimed!
mkdir -p "{lock_dir}"
echo "$$" > "{lock_dir}/pid"
echo $(( $(date +%s) - 600 )) > "{lock_dir}/ts"
stale_out=$(cmd_apply ok)

printf '%s\\n%s\\n%s\\n%s\\n%s\\n' "$$" "$lpid" "$busy_out" "$after_kill_out" "$stale_out"
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        lines = r.stdout.strip().splitlines()
        parent_pid, lock_pid = lines[0], lines[1]
        self.assertNotEqual(parent_pid, lock_pid, "cmd_apply must record real subshell PID, not parent $$")
        busy_obj = json.loads(lines[2])
        self.assertFalse(busy_obj["success"])
        self.assertIn("Применение стратегии уже выполняется", busy_obj["error"])
        self.assertTrue(json.loads(lines[3])["success"], f"lock must recover after SIGKILL: {lines[3]}")
        self.assertTrue(json.loads(lines[4])["success"], f"stale lock (>TTL) must be reclaimed: {lines[4]}")

        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        self.assertIn("Применение не запускалось — текущая конфигурация не изменена.", js)

    def test_v0515_builtin_multidomain_cross_seed_and_cf_probes(self):
        hl_file = self.work / "user_hosts.txt"
        hl_file.write_text("nnmclub.to\nrutracker.org\nlinkedin.com\nmedium.com\n", encoding="utf-8")
        probe_http = self.work / "probe_http.txt"
        probe_tls = self.work / "probe_tls.txt"
        r = self.run_helper_sh(f"""
_hostlist_path() {{ echo "{hl_file}"; }}
_domain_resolvable_ipv4() {{
    case "$1" in
        nnmclub.to) echo "188.114.97.3"; return 0 ;;
        rutracker.org) echo "172.67.182.196"; return 0 ;;
        linkedin.com) echo "13.107.42.14"; return 0 ;;
        medium.com) echo "162.159.153.4"; return 0 ;;
        *) return 1 ;;
    esac
}}
diagnose_block_type() {{
    case "$1" in
        nnmclub.to) echo "open_or_soft|200|12000|0" ;;
        rutracker.org) echo "sni_blocked|000|0|35" ;;
        linkedin.com) echo "sni_blocked|000|0|35" ;;
        medium.com) echo "sni_blocked|000|0|35" ;;
        *) echo "unknown|000|0|0" ;;
    esac
}}
picked_non_cf=$(_bcw_pick_blocked_domain_from_list builtin " nnmclub.to ")
picked_cf_fb=$(_bcw_pick_blocked_domain_from_list builtin " nnmclub.to linkedin.com ")

uci set zapret2wizard.BlockcheckW_X=strategy
uci set zapret2wizard.BlockcheckW_X.enabled=1
uci set zapret2wizard.BlockcheckW_X.script='--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000'
uci set zapret2wizard.BlockcheckW_YouTube=strategy
uci set zapret2wizard.BlockcheckW_YouTube.enabled=1
uci set zapret2wizard.BlockcheckW_YouTube.script='--lua-desync=circular:fails=3 --payload=tls_client_hello --lua-desync=multisplit:pos=1:strategy=1'
uci set zapret2wizard.BlockcheckW_Discord=strategy
uci set zapret2wizard.BlockcheckW_Discord.enabled=1
uci set zapret2wizard.BlockcheckW_Discord.script='--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld'
seeds=$(_bcw_collect_cross_preset_seeds builtin | tr '\\n' ';')

cmd_ttl_probe() {{ echo '{{}}'; }}
generate_smart_probe_corpus builtin rutracker.org "{probe_http}" "http,tls12,tls13" "sni_blocked"
generate_smart_probe_corpus preset_youtube www.youtube.com "{probe_tls}" "tls12,tls13" "sni_blocked"

printf '%s\\n%s\\n%s\\n' "$picked_non_cf" "$picked_cf_fb" "$seeds"
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        lines = r.stdout.strip().splitlines()
        self.assertEqual(lines[0], "linkedin.com", f"must prefer non-Cloudflare blocked domain over rutracker.org: {lines}")
        self.assertEqual(lines[1], "rutracker.org", f"must fall back to Cloudflare blocked domain when only CF left: {lines}")
        self.assertIn("hostfakesplit:host=vk.com:tcp_ts=-600000", lines[2])
        self.assertIn("multidisorder:pos=1,midsld", lines[2])
        self.assertNotIn("circular", lines[2])

        p_http = probe_http.read_text(encoding="utf-8")
        p_tls = probe_tls.read_text(encoding="utf-8")
        self.assertIn("curl_test_http ipv4 rutracker.org : nfqws2 --payload=http_req --lua-desync=multisplit:pos=method+2", p_http)
        self.assertIn("--lua-desync=multisplit:pos=1,midsld", p_http)
        self.assertIn("ip_ttl=5:repeats=4", p_http)
        self.assertIn("seqovl=652", p_http)
        self.assertNotIn("curl_test_http ", p_tls)

        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        self.assertIn("repeat(auto-fit,minmax(178px,1fr))", js)
        self.assertIn("✓ Домен открывается без обхода", js)

    def test_v0516_builtin_apply_probe_domain_http_req_and_modal_wrap(self):
        helper = (ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper").read_text(encoding="utf-8")
        self.assertIn('ensure_preset_hostlist "builtin"', helper)
        self.assertIn('local _bdom=$(target_domain "builtin")', helper)
        self.assertIn('builtin|general|domains|custom|custom_*)', helper)
        self.assertIn('local is_generic_preset = (preset_key == "builtin"', helper)

        # Runtime check: cmd_test builtin must repair DNS for persisted builtin_probe_domain, not hardcoded rutracker.org.
        tdir = self.work
        dns_log = tdir / "dns_calls.log"
        r = self.run_helper_sh(f"""
dns_doh_repair_dead_pins() {{ printf '%s\\n' "$1" >> "{dns_log}"; }}
ensure_dpi_service() {{ :; }}
cmd_test_impl() {{ printf 'TARGET=%s URL=%s\\n' "$1" "${{2:-}}"; echo '{{"all_ok":true}}'; }}
uci set zapret2wizard.main=zapret2wizard
uci set zapret2wizard.main.builtin_probe_domain=linkedin.com
cmd_test builtin
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        self.assertEqual(dns_log.read_text(encoding="utf-8").strip(), "linkedin.com")

        # Runtime check: Lua merge logic tags --payload=http_req strictly as HTTP (never HTTP + TLS1.3) and sorts TLS first.
        scan_json = tdir / "scan.json"
        probe_out = tdir / "probe_out.txt"
        scan_json.write_text(json.dumps({
            "strategies": [
                {"args": "--payload=http_req --lua-desync=hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000", "protocol": "HTTP"},
                {"args": "--payload=tls_client_hello --lua-desync=hostfakesplit:host=alfabank.ru:tcp_ts=-600000", "protocol": "HTTPS/TLS1.2"},
            ]
        }), encoding="utf-8")
        probe_out.write_text(
            "--payload=http_req --lua-desync=hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000\n"
            "--payload=tls_client_hello --lua-desync=hostfakesplit:host=alfabank.ru:tcp_ts=-600000\n",
            encoding="utf-8",
        )
        m = re.search(
            r'lua - "\$OUTPUT_SCAN" "\$probe_output" "\$adaptive_output" "\$scan_warn" << \'EOF\' 2>/dev/null\n(.*?)\nEOF',
            helper,
            re.S,
        )
        self.assertIsNotNone(m, "merge lua block not found")
        lua_code = m.group(1).replace('require("luci.jsonc")', 'require("dkjson")').replace("json.stringify(base_data, true)", "json.encode(base_data)").replace("json.parse(", "json.decode(")
        lua_script = tdir / "merge_test.lua"
        lua_script.write_text(lua_code, encoding="utf-8")
        lr = subprocess.run([LUA, str(lua_script), str(scan_json), str(probe_out), "", ""], capture_output=True, text=True)
        self.assertEqual(lr.returncode, 0, lr.stderr + lr.stdout)
        merged = json.loads(scan_json.read_text(encoding="utf-8"))
        strats = merged.get("strategies", [])
        self.assertEqual(len(strats), 2)
        self.assertIn("--payload=tls_client_hello", strats[0]["args"])
        self.assertEqual(strats[0]["protocol"], "TLS1.2 + TLS1.3")
        self.assertIn("--payload=http_req", strats[1]["args"])
        self.assertEqual(strats[1]["protocol"], "HTTP")

        # UI check: bcwShowModal footer wraps buttons, failure modal uses .bcw-diag-btn, sidebar create button won't clip.
        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        self.assertIn("class: 'right bcw-modal-actions'", js)
        self.assertIn("flex-wrap: wrap", js)
        self.assertIn(".bcw-modal-actions {", js)
        self.assertNotIn("'＋ Создать пресет'", js)

    def test_v0520_builtin_doh_bypass_sync_foreign_preservation_and_ui(self):
        tdir = self.work
        conf_dir = tdir / "dnsmasq.d"
        foreign_dir = tdir / "foreign_dnsmasq"
        conf_dir.mkdir(parents=True, exist_ok=True)
        foreign_dir.mkdir(parents=True, exist_ok=True)

        user_hl = tdir / "zapret_hosts_user.txt"
        x_hl = tdir / "zapret_hosts_x.txt"
        excl_hl = tdir / "zapret_hosts_user_exclude.txt"
        user_hl.write_text(
            "rutracker.org\nnnmlub.to\n^bbc.com\n!sub.rutracker.org\nopenai.com\nexcluded.example\n1.2.3.4\n",
            encoding="utf-8",
        )
        x_hl.write_text("x.com\ntwitter.com\n", encoding="utf-8")
        excl_hl.write_text("excluded.example\n", encoding="utf-8")
        # Foreign steer/Podkop rule must be preserved and skipped by DoH bypass
        (foreign_dir / "steer.conf").write_text("nftset=/openai.com/4#inet#steer#proxy\n", encoding="utf-8")
        port_file = tdir / "bcw_doh.port"
        port_file.write_text("5354\n", encoding="utf-8")
        state_file = tdir / "bcw_doh_state.json"

        r = self.run_helper_sh(f"""
export BCW_DOH_CONF_DIR="{conf_dir}"
export BCW_DOH_FOREIGN_DIR="{foreign_dir}"
export BCW_DOH_PORT_FILE="{port_file}"
export BCW_DOH_STATE_FILE="{state_file}"
safe_dns_restart() {{ :; }}
uci set zapret2wizard.main=zapret2wizard
uci set zapret2wizard.main.doh_bypass=1
uci set zapret2wizard.main.doh_mode=all
uci set zapret2wizard.list_hosts_user=list
uci set zapret2wizard.list_hosts_user.path="{user_hl}"
uci set zapret2wizard.list_hosts_x=list
uci set zapret2wizard.list_hosts_x.path="{x_hl}"
uci set zapret2wizard.list_hosts_user_exclude=list
uci set zapret2wizard.list_hosts_user_exclude.path="{excl_hl}"
uci set zapret2wizard.BlockcheckW_General=strategy
uci set zapret2wizard.BlockcheckW_General.enabled=1
uci set zapret2wizard.BlockcheckW_General.hostlist=list_hosts_user
uci set zapret2wizard.BlockcheckW_X=strategy
uci set zapret2wizard.BlockcheckW_X.enabled=0
uci set zapret2wizard.BlockcheckW_X.hostlist=list_hosts_x
cmd_doh_sync --force-write
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        out = json.loads(r.stdout.strip().splitlines()[-1])
        self.assertTrue(out["ok"])
        self.assertEqual(out["mode"], "all")
        self.assertEqual(out["port"], 5354)
        self.assertEqual(out["domains_count"], 3, out)
        self.assertEqual(out["skipped_foreign"], 1, out)

        conf_text = (conf_dir / "zapret2wizard-doh.conf").read_text(encoding="utf-8")
        self.assertIn("server=/rutracker.org/127.0.0.1#5354", conf_text)
        self.assertIn("server=/bbc.com/127.0.0.1#5354", conf_text)
        self.assertNotIn("openai.com", conf_text)
        self.assertNotIn("excluded.example", conf_text)
        self.assertNotIn("x.com", conf_text)
        self.assertNotIn("1.2.3.4", conf_text)

        # Disabling doh_bypass must remove the generated dnsmasq drop-in cleanly.
        r2 = self.run_helper_sh(f"""
export BCW_DOH_CONF_DIR="{conf_dir}"
export BCW_DOH_PORT_FILE="{port_file}"
export BCW_DOH_STATE_FILE="{state_file}"
safe_dns_restart() {{ :; }}
uci set zapret2wizard.main.doh_bypass=0
cmd_doh_sync
""")
        self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
        self.assertFalse((conf_dir / "zapret2wizard-doh.conf").exists())

        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        self.assertIn("bcw-doh-bypass-card", js)
        self.assertIn("doh_config_set", js)
        self.assertIn("doh_sync", js)
        self.assertIn("doh_status", js)

    def test_v0522_scanner_ignores_dns_proxy_and_openwrt25_confdir(self):
        tdir = self.work
        proc_dir = tdir / "fake_proc"
        (proc_dir / "2459").mkdir(parents=True, exist_ok=True)
        (proc_dir / "2459" / "comm").write_text("blockcheckw\n", encoding="utf-8")
        (proc_dir / "2459" / "cmdline").write_bytes(b"/usr/bin/blockcheckw\x00dns-proxy\x00--listen\x00127.0.0.1:5354\x00")

        dns_root = tdir / "owrt25_root"
        (dns_root / "tmp" / "etc").mkdir(parents=True, exist_ok=True)
        (dns_root / "tmp" / "etc" / "dnsmasq.conf.cfg01411c").write_text(
            "no-resolv\nconf-dir=/tmp/dnsmasq.cfg01411c.d\n",
            encoding="utf-8",
        )

        r = self.run_helper_sh(f"""
export BCW_PROC_ROOT="{proc_dir}"
export BCW_DNSMASQ_CONF_ROOT="{dns_root}"
unset BCW_DOH_CONF_DIR
PID_FILE="{tdir}/no_pid"
if is_scanner_running; then echo "ONLY_DOH=RUNNING"; else echo "ONLY_DOH=IDLE"; fi
mkdir -p "{proc_dir}/9999"
printf 'blockcheckw\\n' > "{proc_dir}/9999/comm"
printf '/usr/bin/blockcheckw\\0scan\\0-d\\0rutracker.org\\0' > "{proc_dir}/9999/cmdline"
if is_scanner_running; then echo "WITH_SCAN=RUNNING"; else echo "WITH_SCAN=IDLE"; fi
printf 'CONFDIR=%s\\n' "$(_doh_conf_dir)"
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        lines = r.stdout.strip().splitlines()
        self.assertIn("ONLY_DOH=IDLE", lines, lines)
        self.assertIn("WITH_SCAN=RUNNING", lines, lines)
        self.assertIn("CONFDIR=/tmp/dnsmasq.cfg01411c.d", lines, lines)

    def test_v0523_compact_hostlists_migration_and_reset(self):
        share_dir = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/ipset"
        yt_lines = [l.strip() for l in (share_dir / "zapret_hosts_youtube.txt").read_text(encoding="utf-8").splitlines() if l.strip()]
        dc_lines = [l.strip() for l in (share_dir / "zapret_hosts_discord.txt").read_text(encoding="utf-8").splitlines() if l.strip()]
        ig_lines = [l.strip() for l in (share_dir / "zapret_hosts_instagram.txt").read_text(encoding="utf-8").splitlines() if l.strip()]
        user_lines = [l.strip() for l in (share_dir / "zapret_hosts_user.txt").read_text(encoding="utf-8").splitlines() if l.strip()]

        self.assertLessEqual(len(yt_lines), 30)
        self.assertNotIn("google.com", yt_lines)
        self.assertNotIn("googleapis.com", yt_lines)
        self.assertNotIn("youtube.zw", yt_lines)
        self.assertIn("youtube.com", yt_lines)
        self.assertIn("googlevideo.com", yt_lines)
        self.assertIn("youtubei.googleapis.com", yt_lines)

        self.assertLessEqual(len(dc_lines), 30)
        self.assertNotIn("top.gg", dc_lines)
        self.assertIn("discord.com", dc_lines)
        self.assertIn("discordapp.net", dc_lines)

        self.assertLessEqual(len(ig_lines), 20)
        self.assertNotIn("achat-followers-instagram.com", ig_lines)
        self.assertIn("instagram.com", ig_lines)

        self.assertIn("t-ru.org", user_lines)
        self.assertIn("rutracker.wiki", user_lines)
        self.assertIn("kinozal.guru", user_lines)

        # Runtime check: one-time migration strips legacy bloat while preserving custom user domains,
        # and cmd_reset_hostlist resets a preset cleanly.
        tdir = self.work
        etc_ipset = tdir / "etc_ipset"
        etc_ipset.mkdir(parents=True, exist_ok=True)
        (etc_ipset / "zapret_hosts_youtube.txt").write_text(
            "youtube.com\ngoogle.com\nyoutube.zw\nyoutube.com.ar\nwww.youtube.com\nmy-custom-yt.example\n",
            encoding="utf-8",
        )
        (etc_ipset / "zapret_hosts_instagram.txt").write_text(
            "instagram.com\nachat-followers-instagram.com\ninstagramhilesi.org\nmy-ig-custom.example\n",
            encoding="utf-8",
        )
        (etc_ipset / "zapret_hosts_user.txt").write_text("rutracker.org\nmy-site.example\n", encoding="utf-8")
        marker = tdir / ".compact_marker"

        r = self.run_helper_sh(f"""
export BCW_SHARE_IPSET="{share_dir}"
export BCW_ETC_IPSET="{etc_ipset}"
export BCW_COMPACT_MARKER="{marker}"
cmd_hostlists_merge
_hostlist_path() {{ echo "{etc_ipset}/zapret_hosts_$1.txt"; }}
restart_dpi_service() {{ :; }}
_doh_running_pid() {{ return 1; }}
cmd_reset_hostlist instagram
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        yt_after = (etc_ipset / "zapret_hosts_youtube.txt").read_text(encoding="utf-8")
        yt_lines = set(yt_after.splitlines())
        self.assertIn("youtube.com", yt_lines)
        self.assertIn("my-custom-yt.example", yt_lines)
        self.assertNotIn("google.com", yt_lines)
        self.assertNotIn("youtube.zw", yt_lines)
        self.assertNotIn("youtube.com.ar", yt_lines)

        user_after = (etc_ipset / "zapret_hosts_user.txt").read_text(encoding="utf-8")
        self.assertIn("t-ru.org", user_after)
        self.assertIn("rutracker.wiki", user_after)
        self.assertIn("kinozal.guru", user_after)
        self.assertIn("my-site.example", user_after)

        ig_reset = (etc_ipset / "zapret_hosts_instagram.txt").read_text(encoding="utf-8")
        self.assertIn("instagram.com", ig_reset)
        self.assertNotIn("achat-followers-instagram.com", ig_reset)
        self.assertNotIn("my-ig-custom.example", ig_reset)

        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        self.assertIn("reset_hostlist", js)
        self.assertIn("↺ Оптимальный список", js)

    def test_v0524_doh_cf_clean_edge_wiring_and_ui(self):
        tdir = Path(tempfile.mkdtemp(prefix="bcw-cf-clean-"))
        self.addCleanup(shutil.rmtree, tdir, True)
        edges_file = tdir / "cf_edges.txt"
        edges_file.write_text("188.114.96.3,162.159.135.42\n", encoding="utf-8")
        r = self.run_helper_sh(f"""
export BCW_DOH_CF_EDGES_FILE="{edges_file}"
uci() {{
    case "$*" in
        *"doh_cf_clean"*) echo "1" ;;
        *"doh_bypass"*) echo "1" ;;
        *"doh_mode"*) echo "all" ;;
        *"doh_port"*) echo "5354" ;;
    esac
}}
_doh_running_pid() {{ echo "4242"; }}
cmd_doh_status
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        data = json.loads(r.stdout.strip().splitlines()[-1])
        self.assertTrue(data["cf_clean"])
        self.assertEqual(data["cf_edges"], "188.114.96.3,162.159.135.42")

        init_sh = (ROOT / "openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard").read_text(encoding="utf-8")
        self.assertIn("doh_cf_clean", init_sh)
        self.assertIn("--cf-state-file /tmp/bcw_doh_cf_edges.txt", init_sh)
        self.assertIn("--no-cf-clean-edge", init_sh)

        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        self.assertIn("Cloudflare Clean-Edge", js)
        self.assertIn("--cf-clean", js)

    def test_v0525_ggc_stall_guard_post_syn_blackhole_and_wssize_upgrade(self):
        tdir = Path(tempfile.mkdtemp(prefix="bcw-ggc-guard-"))
        self.addCleanup(shutil.rmtree, tdir, True)
        lua_dir = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lua"
        share_dir = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard"
        lua_bin = shutil.which("lua5.4") or shutil.which("lua") or shutil.which("lua5.1") or shutil.which("luajit")
        self.assertIsNotNone(lua_bin, "lua interpreter required for test_v0525")

        # 1) Lua state machine unit test for ggc_stall_guard
        lua_test = f'''
package.path = "{share_dir.as_posix()}/?.lua;{lua_dir.as_posix()}/?.lua;" .. package.path
VERDICT_PASS = 0; VERDICT_MODIFY = 1; VERDICT_DROP = 2
TH_SYN = 0x02; TH_RST = 0x04; TH_ACK = 0x10; TH_URG = 0x20
TCP_KIND_SCALE = 3; TCP_KIND_TS = 8; TCP_KIND_MD5 = 19
b_debug = false
function bitand(a,b) return a & b end
function bitor(a,b) return a | b end
function bitnot(a) return ~a end
function u32add(a,b) return (a + (tonumber(b) or 0)) & 0xffffffff end
function u32(s) local a,b,c,d = string.byte(s,1,4); return ((a or 0)<<24)|((b or 0)<<16)|((c or 0)<<8)|(d or 0) end
function bu32(v) return string.char((v>>24)&0xff,(v>>16)&0xff,(v>>8)&0xff,v&0xff) end
function bu8(v) return string.char(v&0xff) end
function brandom(n) return string.rep("\\xaa", n) end
function parse_hex(s) return s end
function DLOG(_) end
function brandom_az(n) return string.rep("a", math.max(0,n)) end
function instance_cutoff(ctx, dir) _G._cutoffs = (_G._cutoffs or 0) + 1 end
function instance_cutoff_shim(ctx, desync, dir) instance_cutoff(ctx, dir) end
function direction_cutoff_opposite(ctx, desync) end
function direction_check(desync) return true end
function payload_check(desync) return true end
function deepcopy(t)
    if type(t) ~= "table" then return t end
    local r = {{}}
    for k,v in pairs(t) do r[k] = deepcopy(v) end
    return r
end
function dis_reverse(d)
    d.ip.ip_src, d.ip.ip_dst = d.ip.ip_dst, d.ip.ip_src
    d.tcp.th_sport, d.tcp.th_dport = d.tcp.th_dport, d.tcp.th_sport
    d.tcp.th_ack, d.tcp.th_seq = d.tcp.th_seq, d.tcp.th_ack
end
function rawsend_opts_base(_) return {{}} end
function rawsend_opts(_) return {{}} end
function reconstruct_opts(_) return {{}} end
function genhost(n, h) return string.sub((h or "vk.com") .. string.rep("a", n), 1, n) end
function resolve_range(data, l7, expr, inc) return {{ 44, 72 }} end
function resolve_pos(data, l7, expr) return 55 end
function replay_first(d) return not d.replay or d.replay_piece == 1 end
function replay_drop_set(d, v) end
function replay_drop(d) return false end
_G._sent = {{}}; _G._rsts = 0; _G._retrans = false; _G._in_seq = 0; _G._out_seq = 100
function is_retransmission(_) return _G._retrans end
function host_ip(d) return d._ip or "173.194.183.230" end
function pos_get(d, mode, rev)
    if rev then return _G._in_seq end
    return d.outgoing and _G._out_seq or _G._in_seq
end
function rawsend_payload_segmented(desync, payload, seq, opts)
    table.insert(_G._sent, {{ payload = payload, seq = seq }})
    return true
end
function rawsend_dissect(dis, opts)
    if dis and dis.tcp and dis.tcp.th_flags == TH_RST then _G._rsts = _G._rsts + 1 end
    return true
end
dofile("{lua_dir.as_posix()}/zapret-wizard-dpi.lua")

local function mk(outgoing, payload, ip, host, trk)
    return {{
        outgoing = outgoing, l7payload = "tls_client_hello", ifin = "eth0", _ip = ip,
        func_instance = "ggc_stall_guard_0",
        dis = {{ ip = {{ ip_src = "192.168.1.2", ip_dst = ip }}, tcp = {{ th_sport = 51000, th_dport = 443, th_seq = 1, th_ack = 1, th_flags = 0x18, th_win = 64 }} , payload = payload }},
        track = trk or {{ hostname = host, lua_state = {{}}, pos = {{ reverse = {{ tcp = {{ winsize = 64 }} }} }} }},
        arg = {{ retrans = "2", ban_ttl = "600", ban_fails = "2", heal = "1" }}
    }}
end

WIZ_GGC_STALL_IPS = {{ order = {{}}, map = {{}} }}
local ch = string.rep("A", 43) .. "rr1---sn-25ge7nsd.googlevideo.com" .. string.rep("B", 20)
-- Flow 1: healthy incoming >32768 (SABR threshold) resets & cuts off
local trk_ok = {{ hostname = "rr1---sn-gvnuxaxjvh-3gg6.googlevideo.com", lua_state = {{}} }}
_G._in_seq = 40960
assert(ggc_stall_guard({{}}, mk(false, "xxxx", "188.128.79.19", trk_ok.hostname, trk_ok)) == VERDICT_PASS)
assert(trk_ok.lua_state.wiz_ggc_alive == true)

-- Flow 2: stalled post-SYN TLS-blackhole (rev_seq=0) -> retrans #1 heals, retrans #2 sends local RST
local trk1 = {{ hostname = "rr1---sn-25ge7nsd.googlevideo.com", lua_state = {{}}, pos = {{ reverse = {{ tcp = {{ winsize = 64 }} }} }} }}
_G._in_seq = 0; _G._retrans = true; _G._sent = {{}}; _G._rsts = 0
assert(ggc_stall_guard({{}}, mk(true, ch, "173.194.183.230", trk1.hostname, trk1)) == VERDICT_DROP)
assert(#_G._sent >= 2 and _G._rsts == 0, "retrans #1 must run orthogonal heal without RST")
assert(ggc_stall_guard({{}}, mk(true, ch, "173.194.183.230", trk1.hostname, trk1)) == VERDICT_DROP)
assert(_G._rsts == 1, "retrans #2 must emit local RST")

-- Flow 3 on same dead IP: retrans #1 + #2 triggers ban -> Flow 4 fails fast on packet #1!
local trk2 = {{ hostname = "rr4---sn-aj5go5-5i.c.youtube.com", lua_state = {{}}, pos = {{ reverse = {{ tcp = {{ winsize = 64 }} }} }} }}
ggc_stall_guard({{}}, mk(true, ch, "173.194.183.230", trk2.hostname, trk2))
ggc_stall_guard({{}}, mk(true, ch, "173.194.183.230", trk2.hostname, trk2))
assert(_G._rsts == 2)
_G._retrans = false
local trk3 = {{ hostname = "rr4---sn-aj5go5-5i.c.youtube.com", lua_state = {{}}, pos = {{ reverse = {{ tcp = {{ winsize = 64 }} }} }} }}
assert(ggc_stall_guard({{}}, mk(true, ch, "173.194.183.230", trk3.hostname, trk3)) == VERDICT_DROP)
assert(_G._rsts == 3, "quarantined IP must RST immediately on first packet")
print("LUA_GGC_STALL_GUARD_OK")
'''
        lua_f = tdir / "test_ggc.lua"
        lua_f.write_text(lua_test, encoding="utf-8")
        rl = subprocess.run([lua_bin, str(lua_f)], capture_output=True, text=True, timeout=15)
        self.assertEqual(rl.returncode, 0, rl.stderr + rl.stdout)
        self.assertIn("LUA_GGC_STALL_GUARD_OK", rl.stdout)

        # 2) uci2config _process_strategy upgrades bare wssize -> wssize_fixer + injects ggc_stall_guard
        #    and passes real nfqws2 --dry-run!
        uci2cfg_src = (ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/uci2config").read_text(encoding="utf-8")
        proc_fn = uci2cfg_src[uci2cfg_src.index("_process_strategy() {"):uci2cfg_src.index("# Process luascripts and blobs")]
        (tdir / "ipset").mkdir(parents=True, exist_ok=True)
        yt_list = tdir / "ipset/zapret_hosts_youtube.txt"
        yt_list.write_text("youtube.com\ngooglevideo.com\n", encoding="utf-8")
        excl_list = tdir / "ipset/zapret_hosts_user_exclude.txt"
        excl_list.write_text("yandex.ru\n", encoding="utf-8")
        sh_script = proc_fn + f'''
sanitize_value() {{ printf '%s' "$1"; }}
validate_ports() {{ return 0; }}
config_get_bool() {{
    case "$3" in
        autohostlist*) eval "$1=0" ;;
        *) eval "$1=1" ;;
    esac
}}
config_get() {{
    local val="$4"
    case "$2.$3" in
        list_hosts_youtube.path) val="{yt_list}" ;;
        list_hosts_user_exclude.path) val="{excl_list}" ;;
        BlockcheckW_YouTube.port|Youtube_circular.port) val="443" ;;
        BlockcheckW_YouTube.script) val="--lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld" ;;
        Youtube_circular.script) val="--out-range=-s34228 --in-range=-s5556 --lua-desync=circular:fails=3:time=20 --in-range=x --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld:strategy=1 --lua-desync=wssize:wsize=1:scale=6:strategy=2" ;;
    esac
    eval "$1=\\"\\$val\\""
}}
config_list_foreach() {{
    local cb="$3"
    case "$1.$2" in
        *.filter_l3) "$cb" ipv4 ;;
        *.filter_l7) "$cb" tls ;;
        *.hostlist) "$cb" list_hosts_youtube ;;
        *.hostlist_exclude) "$cb" list_hosts_user_exclude ;;
    esac
}}
ZAPRET_BASE="{tdir}"
GGC_STALL_GUARD=1
BCW_LUA_DIR="{lua_dir}"
STRATEGY_NUM=0
NFQWS2_OPT=""
_process_strategy BlockcheckW_YouTube
_process_strategy Youtube_circular
printf '%s\n' "$NFQWS2_OPT"
'''
        ru = subprocess.run(["sh", "-c", sh_script], capture_output=True, text=True, timeout=15)
        self.assertEqual(ru.returncode, 0, ru.stderr + ru.stdout)
        nfq_opt = ru.stdout.strip()
        self.assertIn("--lua-desync=ggc_stall_guard:retrans=2:ban_ttl=600:ban_fails=2:heal=1", nfq_opt)
        self.assertIn("--lua-desync=wssize_fixer:wsize=1:scale=6", nfq_opt)
        self.assertNotIn("--lua-desync=wssize:", nfq_opt)

        # Validate generated NFQWS2_OPT with real nfqws2 --dry-run!
        nfqws_dry = tdir / "nfqws2-dry"
        shutil.copyfile(ROOT / "openwrt/engine/nfqws2-linux-x86_64", nfqws_dry)
        nfqws_dry.chmod(0o755)
        tdir.chmod(0o755)
        for fn in (yt_list, excl_list):
            fn.chmod(0o644)
        dry_cmd = [
            str(nfqws_dry),
            "--dry-run",
            "--debug=1",
            "--qnum=64001",
            f"--lua-init=@{lua_dir / 'zapret-lib.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-antidpi.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-auto.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-wizard-dpi.lua'}",
        ] + nfq_opt.split()
        r_dry = subprocess.run(dry_cmd, capture_output=True, text=True, timeout=15)
        self.assertEqual(r_dry.returncode, 0, r_dry.stderr + r_dry.stdout)
        dry_out = r_dry.stdout + r_dry.stderr
        self.assertNotIn("failed to register", dry_out.lower())
        self.assertIn("ggc_stall_guard(", dry_out)
        self.assertIn("range_out=a0-s65536", dry_out)
        self.assertIn("wssize_fixer(", dry_out)
        self.assertIn("range_out=a0-a0", dry_out)
        self.assertNotIn("range_out=x0-x0", dry_out)

        # 3) helper Reject-QUIC diagnostic fix & main.js badge
        helper_src = (ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper").read_text(encoding="utf-8")
        self.assertIn("nft list table inet bcw_quic", helper_src)
        self.assertIn("GGC Stall Guard:", helper_src)
        js = (ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js").read_text(encoding="utf-8")
        self.assertIn("Анти-залипание GGC", js)

    def test_v0526_scan_stale_respects_active_apply_lock(self):
        tdir = Path(tempfile.mkdtemp(prefix="bcw-stale-lock-"))
        self.addCleanup(shutil.rmtree, tdir, True)
        alock = tdir / "apply.lock"
        alock.mkdir(parents=True, exist_ok=True)
        (alock / "pid").write_text(str(os.getpid()), encoding="utf-8")
        (alock / "ts").write_text(str(int(time.time())), encoding="utf-8")
        st_file = tdir / "status.json"
        st_file.write_text('{"status":"running"}', encoding="utf-8")
        old_ts = time.time() - 600
        os.utime(st_file, (old_ts, old_ts))
        slock = tdir / "scan.lock"
        slock.mkdir(parents=True, exist_ok=True)

        # When active apply lock holds a live PID, _scan_status_stale MUST return non-zero (not stale)
        r = self.run_helper_sh(f"""
export BCW_APPLY_LOCK_DIR="{alock}"
export BCW_STATUS_FILE="{st_file}"
export BCW_RUN_LOG_FILE="{tdir}/missing.log"
export BCW_SCAN_LOCK_DIR="{slock}"
_scan_status_stale && echo STALE || echo ACTIVE
""")
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        self.assertEqual(r.stdout.strip().splitlines()[-1], "ACTIVE")

        # After apply lock is removed and status is >180s old without log activity -> STALE
        shutil.rmtree(alock)
        r2 = self.run_helper_sh(f"""
export BCW_APPLY_LOCK_DIR="{alock}"
export BCW_STATUS_FILE="{st_file}"
export BCW_RUN_LOG_FILE="{tdir}/missing.log"
export BCW_SCAN_LOCK_DIR="{slock}"
_scan_status_stale && echo STALE || echo ACTIVE
""")
        self.assertEqual(r2.returncode, 0, r2.stderr + r2.stdout)
        self.assertEqual(r2.stdout.strip().splitlines()[-1], "STALE")

    def test_v0527_scan_banner_clears_and_service_pill_syncs(self):
        js_path = ROOT / "openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"
        js = js_path.read_text(encoding="utf-8")

        self.assertIn(".bcw-status-pill.paused", js)

        badge_fn = re.search(r"function applyServiceBadgeState\(running\)\s*\{.*?\n\t\t\}", js, re.S)
        self.assertIsNotNone(badge_fn, "applyServiceBadgeState not found")
        badge_body = badge_fn.group(0)
        self.assertIn("bcw-status-pill paused", badge_body)
        self.assertIn("На паузе (подбор)", badge_body)
        self.assertIn("Подбор стратегий…", badge_body)
        self.assertIn("Перебор стратегий…", badge_body)
        self.assertIn("renderRepairBanner()", badge_body)
        self.assertIn("refreshStatsCounts()", badge_body)

        self.assertIn("zapretBadgeEl.classList.contains('paused')", js)

        banner_fn = re.search(r"function renderRepairBanner\(\)\s*\{.*?\n\t\t\}", js, re.S)
        self.assertIsNotNone(banner_fn, "renderRepairBanner not found")
        banner_body = banner_fn.group(0)
        self.assertIn("rgba(0, 209, 178, 0.08)", banner_body)
        self.assertIn("rgba(0, 209, 178, 0.45)", banner_body)

        reset_fn = re.search(r"function resetScanUI\(keepMonitor\)\s*\{.*?\n\t\t\}", js, re.S)
        self.assertIsNotNone(reset_fn, "resetScanUI not found")
        reset_body = reset_fn.group(0)
        self.assertIn("activeScanInProgress = false;", reset_body)
        self.assertIn("scanRunningOnLoad = false;", reset_body)
        self.assertIn("applyServiceBadgeState(isServiceRunning);", reset_body)
        self.assertIn("renderRepairBanner();", reset_body)

        poll_fn = re.search(r"function startPolling\(\)\s*\{.*?\n\t\t\}", js, re.S)
        self.assertIsNotNone(poll_fn, "startPolling not found")
        poll_body = poll_fn.group(0)
        self.assertIn("st.status === 'done' || st.status === 'idle'", poll_body)
        self.assertIn("scanRunningOnLoad = false;", poll_body)
        self.assertIn("doctorInfo = null;", poll_body)
        self.assertIn("getDoctor().then(function(d) { doctorInfo = d; renderRepairBanner(); })", poll_body)
        self.assertIn("st.status === 'error'", poll_body)

    def test_v0528_youtube_circular_priority_silent_stall_and_steer_overlap(self):
        cb_path = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/circular-builder.lua"
        tdir = Path(tempfile.mkdtemp(prefix="bcw-yt-circ-"))
        self.addCleanup(shutil.rmtree, tdir, True)
        # Ensure circular-builder for YouTube demotes temporal_choke/hostfakesplit
        # below wssize + multidisorder + fake and tightens retrans=2, fails=2.
        cand_file = tdir / "cands.txt"
        cand_file.write_text(
            "\n".join([
                "--payload=tls_client_hello --lua-desync=temporal_choke:pos=midsld:delay=18",
                "--payload=tls_client_hello --lua-desync=hostfakesplit:host=ozon.ru:tcp_seq=0:badsum",
                "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1 --lua-desync=fake:blob=blob_tls_clienthello_www_google_com:badsum:repeat=4",
                "--payload=all --lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld",
                "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:badsum --lua-desync=multidisorder:pos=1,midsld",
            ]) + "\n",
            encoding="utf-8",
        )
        r = subprocess.run([LUA, str(cb_path), str(cand_file), "3", "20", "3", "loop", "tls_client_hello", "preset_youtube", "3"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        out = r.stdout
        self.assertIn("circular:fails=2:time=30:retrans=2:nld=3:reset", out)
        # Slot 1 must be multidisorder+fake (NOT temporal_choke/hostfakesplit, and faster than wssize)
        self.assertIn("multidisorder:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1:strategy=1", out)
        self.assertIn("data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:badsum:strategy=2", out)
        self.assertNotIn("temporal_choke", out)
        self.assertNotIn("hostfakesplit", out)

        # Verify silent post-ACK stall timer in ggc_stall_guard
        dpi_lua = (ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lua/zapret-wizard-dpi.lua").read_text(encoding="utf-8")
        self.assertIn("wiz_ggc_t0", dpi_lua)
        self.assertIn("is_silent_stall", dpi_lua)

        # Verify probe_youtube_video_host handles modern player_es6_tcl.vflset base.js
        helper_txt = HELPER.read_text(encoding="utf-8")
        self.assertIn("/s/player/[^\"\\\\]*/base\\.js", helper_txt)
        self.assertIn('dead_clusters_probe "$probe_host" "$ip"', helper_txt)
        self.assertIn('merge "${DEAD_CLUSTERS_ELEMENTS}" "$tmpdir/new_dead" "$tmpdir/new_alive" 512 no_collapse', helper_txt)

        # Verify service_overlap detects Steer googleapis.com and respects exclude.lst
        ov_lua = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/service_overlap.lua"
        steer_lst = tdir / "custom.lst"
        steer_lst.write_text("googleapis.com\ngvt1.com\n", encoding="utf-8")
        excl_lst = tdir / "exclude.lst"
        excl_lst.write_text("", encoding="utf-8")
        tsv = tdir / "steer.tsv"
        tsv.write_text(
            "\n".join([
                "WAN|eth1",
                "SERVICE|Steer|proxy|nft inet steer",
                f"PROXY_CFG|Steer|{steer_lst}",
                f"PROXY_EXCL|{excl_lst}",
                "PRESET|preset_youtube|YouTube|1",
                "PROBE|preset_youtube|www.youtube.com|142.251.152.4|eth1|200|55|160||",
                "PROBE|preset_youtube|youtubei.googleapis.com|172.217.114.4|eth1|405|57|240||",
            ]) + "\n",
            encoding="utf-8",
        )
        r_ov = subprocess.run([LUA, str(ov_lua), "analyze", str(tsv)], capture_output=True, text=True)
        self.assertEqual(r_ov.returncode, 0, r_ov.stderr + r_ov.stdout)
        ov_data = json.loads(r_ov.stdout)
        self.assertEqual(ov_data["summary"]["conflicts"], 1, ov_data)
        self.assertEqual(ov_data["presets"][0]["status"], "partial_conflict", ov_data)

        excl_lst.write_text("youtubei.googleapis.com\n", encoding="utf-8")
        r_ov2 = subprocess.run([LUA, str(ov_lua), "analyze", str(tsv)], capture_output=True, text=True)
        self.assertEqual(r_ov2.returncode, 0, r_ov2.stderr + r_ov2.stdout)
        ov_data2 = json.loads(r_ov2.stdout)
        self.assertEqual(ov_data2["presets"][0]["status"], "clean", ov_data2)

    def test_v0529_wssize_fixer_circular_out_range_and_weak_cpu_guard(self):
        tdir = Path(tempfile.mkdtemp(prefix="bcw-wssize-cpu-"))
        self.addCleanup(shutil.rmtree, tdir, True)
        (tdir / "ipset").mkdir(parents=True, exist_ok=True)
        yt_list = tdir / "ipset/zapret_hosts_youtube.txt"
        yt_list.write_text("youtube.com\ngooglevideo.com\n", encoding="utf-8")
        excl_list = tdir / "ipset/zapret_hosts_user_exclude.txt"
        excl_list.write_text("yandex.ru\n", encoding="utf-8")
        lua_dir = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lua"

        uci2cfg_src = (ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/uci2config").read_text(encoding="utf-8")
        proc_fn = uci2cfg_src[uci2cfg_src.index("_process_strategy() {"):uci2cfg_src.index("# Process luascripts and blobs")]

        def run_uci2(arch, cores, wf_mode="auto"):
            sh_script = proc_fn + f'''
sanitize_value() {{ printf '%s' "$1"; }}
validate_ports() {{ return 0; }}
config_get_bool() {{
    case "$3" in
        autohostlist*) eval "$1=0" ;;
        *) eval "$1=1" ;;
    esac
}}
config_get() {{
    local val="$4"
    case "$2.$3" in
        list_hosts_youtube.path) val="{yt_list}" ;;
        list_hosts_user_exclude.path) val="{excl_list}" ;;
        BlockcheckW_YouTube.port) val="443" ;;
        BlockcheckW_YouTube.script) val="--out-range=-s34228 --in-range=-s5556 --lua-desync=circular:fails=2:time=30:retrans=2:nld=3:reset --in-range=x --payload=all --lua-desync=wssize:wsize=1:scale=6:strategy=1 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld:strategy=1" ;;
    esac
    eval "$1=\\"\\$val\\""
}}
config_list_foreach() {{
    local cb="$3"
    case "$1.$2" in
        *.filter_l3) "$cb" ipv4 ;;
        *.filter_l7) "$cb" tls ;;
        *.hostlist) "$cb" list_hosts_youtube ;;
        *.hostlist_exclude) "$cb" list_hosts_user_exclude ;;
    esac
}}
ZAPRET_BASE="{tdir}"
GGC_STALL_GUARD=1
WSSIZE_FIXER_MODE="{wf_mode}"
BCW_ARCH_OVERRIDE="{arch}"
BCW_CORES_OVERRIDE="{cores}"
BCW_LUA_DIR="{lua_dir}"
STRATEGY_NUM=0
NFQWS2_OPT=""
_process_strategy BlockcheckW_YouTube
printf '%s\\n' "$NFQWS2_OPT"
'''
            r = subprocess.run(["sh", "-c", sh_script], capture_output=True, text=True, timeout=15)
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
            return r.stdout.strip()

        # 1) Strong CPU (aarch64/x86_64, 2+ cores): upgrades wssize -> wssize_fixer AND replaces
        #    Circular's --out-range=-s34228 with --out-range=a, verified via nfqws2 --dry-run!
        opt_strong = run_uci2("aarch64", "2", "auto")
        self.assertIn("--lua-desync=wssize_fixer:wsize=1:scale=6:strategy=1", opt_strong)
        self.assertNotIn("--out-range=-s34228", opt_strong)
        self.assertIn("--out-range=a --in-range=-s5556 --lua-desync=circular:", opt_strong)

        nfqws_dry = tdir / "nfqws2-dry"
        shutil.copyfile(ROOT / "openwrt/engine/nfqws2-linux-x86_64", nfqws_dry)
        nfqws_dry.chmod(0o755)
        tdir.chmod(0o755)
        for fn in (yt_list, excl_list):
            fn.chmod(0o644)
        r_dry = subprocess.run([
            str(nfqws_dry), "--dry-run", "--debug=1", "--qnum=64002",
            f"--lua-init=@{lua_dir / 'zapret-lib.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-antidpi.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-auto.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-wizard-dpi.lua'}",
        ] + opt_strong.split(), capture_output=True, text=True, timeout=15)
        self.assertEqual(r_dry.returncode, 0, r_dry.stderr + r_dry.stdout)
        dry_out = r_dry.stdout + r_dry.stderr
        self.assertRegex(dry_out, r"wssize_fixer\([^)]*range_out=a0-a0")

        # 2) Weak CPU (mips, 1 core) under auto: downgrades wssize_fixer -> wssize
        opt_weak = run_uci2("mips", "1", "auto")
        self.assertIn("--lua-desync=wssize:wsize=1:scale=6:strategy=1", opt_weak)
        self.assertNotIn("wssize_fixer:", opt_weak)

    def test_v0530_phantom_twin_wssize_hostlist_fix_and_sabr_pulse(self):
        # 1) circular-builder YouTube priority: phantom_twin -> Slot #1, multidisorder+fake -> Slot #2
        cb_path = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/circular-builder.lua"
        tdir = Path(tempfile.mkdtemp(prefix="bcw-v0530-"))
        self.addCleanup(shutil.rmtree, tdir, True)
        cand_file = tdir / "cands.txt"
        cand_file.write_text(
            "\n".join([
                "--lua-desync=wssize_fixer:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld",
                "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1 --lua-desync=fake:blob=0x0F0F0F0F:badsum:repeats=2",
                "--payload=all --lua-desync=phantom_twin:dual=1:sabr_split=2:badsum",
                "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:badsum --lua-desync=multidisorder:pos=1,midsld",
            ]) + "\n",
            encoding="utf-8",
        )
        r = subprocess.run([LUA, str(cb_path), str(cand_file), "2", "30", "3", "loop", "tls_client_hello", "preset_youtube", "3"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        self.assertIn("--payload=all", r.stdout)
        self.assertIn("--lua-desync=phantom_twin:dual=1:sabr_split=2:badsum:strategy=1", r.stdout)
        self.assertIn("strategy=2", r.stdout)

        # 2) wssize_fixer under non-SYN packet (--hostlist mode): scale_delta must be 0 (no 4x th_win inflation)
        lua_dir = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lua"
        ws_test = f'''
package.path = "{lua_dir.as_posix()}/?.lua;" .. package.path
NFQWS2_COMPAT_VER = 6
VERDICT_PASS, VERDICT_MODIFY, VERDICT_DROP = 0, 1, 2
TH_SYN, TH_ACK, TH_URG, TCP_KIND_SCALE, TCP_KIND_TS, TCP_KIND_MD5 = 2, 16, 32, 3, 8, 19
b_debug = false
function bitand(a,b) return a & b end
function bitor(a,b) return a | b end
function bitnot(a) return ~a end
function bitlshift(a,n) return a << n end
function bitxor(a,b,c) return a ~ (b or 0) ~ (c or 0) end
function getpid() return 1 end
function gettid() return 1 end
function clock_gettime() return 1 end
function u8(s) return string.byte(s,1) or 0 end
function bu8(v) return string.char(v & 0xff) end
function DLOG(_) end
function instance_cutoff(ctx, dir) _G._ws_cutoff = true end
dofile("{lua_dir.as_posix()}/zapret-lib.lua")
dofile("{lua_dir.as_posix()}/zapret-antidpi.lua")

-- Case A: hostlist mode -> first packet seen is ClientHello (no TCP_KIND_SCALE)
_G._ws_cutoff = false
local tr_hl = {{ pos = {{ direct = {{ pcounter = 2, tcp = {{ scale = 8 }} }} }}, lua_state = {{}} }}
local d_ch = {{ outgoing = true, l7payload = "tls_client_hello", func_instance = "ws_0", arg = {{ wsize = "1", scale = "6" }}, track = tr_hl, dis = {{ tcp = {{ th_win = 502, options = {{ {{ kind = TCP_KIND_TS, data = "12345678" }} }} }}, payload = "\\x16\\x03\\x01\\x00\\x10" .. string.rep("a", 16) }} }}
wssize_fixer({{}}, d_ch)
assert(tr_hl.lua_state.wssize_fixer.ws_0.scale_delta == 0, "hostlist ClientHello must keep scale_delta=0")
assert(_G._ws_cutoff == true, "hostlist ClientHello with scale_delta=0 must cutoff immediately (no keepalive inflation)")
local d_ack = {{ outgoing = true, l7payload = "empty", func_instance = "ws_0", arg = {{ wsize = "1", scale = "6" }}, track = tr_hl, dis = {{ tcp = {{ th_win = 502, options = {{}} }}, payload = "" }} }}
if not _G._ws_cutoff then wssize_fixer({{}}, d_ack) end
assert(d_ack.dis.tcp.th_win == 502, "th_win must NOT be inflated 4x when SYN scale was untouched")

-- Case B: SYN packet present (TCP_KIND_SCALE modified from 8 -> 6)
local tr_syn = {{ pos = {{ direct = {{ pcounter = 1, tcp = {{ scale = 8 }} }} }}, lua_state = {{}} }}
local d_syn = {{ outgoing = true, l7payload = "empty", func_instance = "ws_0", arg = {{ wsize = "1", scale = "6" }}, track = tr_syn, dis = {{ tcp = {{ th_win = 502, th_flags = TH_SYN, options = {{ {{ kind = TCP_KIND_SCALE, data = "\\x08" }} }} }}, payload = "" }} }}
wssize_fixer({{}}, d_syn)
assert(tr_syn.lua_state.wssize_fixer.ws_0.scale_delta == 2, "SYN packet must compute scale_delta=2")
print("WSSIZE_HOSTLIST_OK")
'''
        r_ws = subprocess.run([LUA, "-"], input=ws_test, text=True, capture_output=True, timeout=15)
        self.assertEqual(r_ws.returncode, 0, r_ws.stderr + r_ws.stdout)
        self.assertIn("WSSIZE_HOSTLIST_OK", r_ws.stdout)

        # 3) uci2config + nfqws2 --dry-run --debug=1 with phantom_twin & sabr_ok=32768
        uci2cfg = (ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/uci2config").read_text(encoding="utf-8")
        self.assertIn("--in-range=-s40960", uci2cfg)
        self.assertIn("sabr_ok=32768", uci2cfg)
        yt_list = tdir / "yt.txt"
        excl_list = tdir / "excl.txt"
        yt_list.write_text("youtube.com\ngooglevideo.com\n", encoding="utf-8")
        excl_list.write_text("yandex.ru\n", encoding="utf-8")
        nfqws_dry = tdir / "nfqws2-dry"
        shutil.copyfile(ROOT / "openwrt/engine/nfqws2-linux-x86_64", nfqws_dry)
        nfqws_dry.chmod(0o755)
        tdir.chmod(0o755)
        yt_list.chmod(0o644)
        excl_list.chmod(0o644)
        r_dry = subprocess.run([
            str(nfqws_dry), "--dry-run", "--debug=1", "--qnum=64003",
            f"--lua-init=@{lua_dir / 'zapret-lib.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-antidpi.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-auto.lua'}",
            f"--lua-init=@{lua_dir / 'zapret-wizard-dpi.lua'}",
            "--name=BlockcheckW_YouTube", "--filter-tcp=443", "--filter-l3=ipv4", "--filter-l7=tls",
            f"--hostlist={yt_list}", f"--hostlist-exclude={excl_list}",
            "--out-range=-s65536", "--in-range=-s40960", "--payload=all",
            "--lua-desync=ggc_stall_guard:retrans=2:ban_ttl=600:ban_fails=2:heal=1:sabr_ok=32768",
            "--in-range=x", "--out-range=a", "--out-range=-s34228", "--in-range=-s5556",
            "--lua-desync=circular:fails=2:time=30:retrans=2:nld=3:reset", "--in-range=x",
            "--payload=all", "--lua-desync=phantom_twin:dual=1:sabr_split=2:badsum:strategy=1",
        ], capture_output=True, text=True, timeout=15)
        self.assertEqual(r_dry.returncode, 0, r_dry.stderr + r_dry.stdout)

        # 4) init.d prenat TCP 443 reply packets 1-60
        init_txt = (ROOT / "openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard").read_text(encoding="utf-8")
        self.assertIn("meta nfproto ipv4 tcp sport 443 ct reply packets 1-60", init_txt)


if __name__ == "__main__":
    unittest.main()
