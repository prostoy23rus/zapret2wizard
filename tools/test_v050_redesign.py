#!/usr/bin/env python3
"""Offline unit tests for v0.50.0 redesign: custom presets, start_bg, notifications, live_health, schedule, evolve by_target."""
import json
import os
import shutil
import subprocess
import tempfile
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


if __name__ == "__main__":
    unittest.main()
