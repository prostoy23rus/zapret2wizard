#!/usr/bin/env python3
"""Epic C regression: atomic crash-safe genomes writes, .bak and corrupt guard."""
import json, os, pathlib, shutil, subprocess, tempfile, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
EVOLVE = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua"
def lua():
    for c in (os.environ.get("LUA"), "lua5.4", "lua"):
        if c and shutil.which(c): return c
    raise unittest.SkipTest("no lua interpreter")

class GenomesAtomic(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory(); self.tmp = pathlib.Path(self.td.name)
        self.shim = self.tmp / "json-shim.lua"
        self.shim.write_text("package.preload['luci.jsonc']=function() local j=require('dkjson'); return {parse=j.decode,stringify=function(v) return j.encode(v) end} end\n")
        self.env = dict(os.environ, LUA_INIT="@" + str(self.shim))
        self.g = self.tmp / "genomes.json"
        self.g.write_text(json.dumps({"providers": {}}))
    def tearDown(self): self.td.cleanup()
    def _import(self, args_list):
        src = self.tmp / "in.json"
        src.write_text(json.dumps({"genomes": args_list}))
        return subprocess.run([lua(), str(EVOLVE), "import", str(self.g), "AS1", str(src)], capture_output=True, text=True, timeout=30, env=self.env)
    def test_atomic_write_backup_and_lock_cleanup(self):
        r = self._import([{"args": "--payload=tls_client_hello --lua-desync=multisplit:pos=midsld", "ok": 3, "best": 1000, "stability": 100}]);
        self.assertEqual(r.returncode, 0, r.stderr)
        data = json.loads(self.g.read_text())
        self.assertTrue(data["providers"]["AS1"]["genomes"])
        self.assertTrue((pathlib.Path(str(self.g) + ".bak")).is_file())
        self.assertFalse((pathlib.Path(str(self.g) + ".lock")).exists())
    def test_corrupt_db_fails_closed_with_evidence(self):
        self.g.write_text("{broken json")
        r = self._import([{"args": "--payload=tls_client_hello --lua-desync=multisplit:pos=midsld", "ok": 1}])
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse(self.g.exists(), "corrupt db must not be silently overwritten")
        evidence = list(self.tmp.glob("genomes.json.corrupt.*"))
        self.assertTrue(evidence, "corrupt evidence must be preserved")
    def test_concurrent_imports_stay_valid(self):
        srcs = []
        for i in range(4):
            s = self.tmp / ("in%d.json" % i)
            s.write_text(json.dumps({"genomes": [{"args": "--payload=tls_client_hello --lua-desync=wssize:wsize=%d" % (i + 1), "ok": 1}]}))
            srcs.append(s)
        procs = [subprocess.Popen([lua(), str(EVOLVE), "import", str(self.g), "AS1", str(s)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=self.env) for s in srcs]
        for p in procs: p.wait(timeout=30)
        data = json.loads(self.g.read_text())
        self.assertEqual(len(data["providers"]["AS1"]["genomes"]), 4)

    def test_import_rejects_unsafe_args_and_trims_lock_pid(self):
        r = self._import([
            {"args": "--payload=tls_client_hello --lua-init=@/tmp/evil.lua --lua-desync=multisplit:pos=midsld", "ok": 1},
            {"args": "--payload=tls_client_hello;id --lua-desync=multisplit:pos=midsld", "ok": 1},
            {"args": "--out-range=-s34228 --payload=tls_client_hello --lua-desync=multisplit:pos=midsld:seqovl=681", "ok": 2},
        ])
        self.assertEqual(r.returncode, 0, r.stderr)
        res = json.loads(r.stdout)
        self.assertEqual(res["imported"], 1)
        self.assertEqual(res["rejected"], 2)
        src = EVOLVE.read_text(encoding="utf-8")
        self.assertIn(':match("^(%d+)")', src)

HELPER = ROOT / "openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"

class HostlistProvisioning(unittest.TestCase):
    def test_lock_and_success_gated_marker(self):
        src = HELPER.read_text(encoding="utf-8")
        self.assertIn("bcw_hostlists.lock", src)
        self.assertIn("BCW_RUN_DIR", src)
        self.assertIn('echo $', src)
        self.assertIn('$_hl_lock/pid', src)
        self.assertIn("ensure_preset_hostlist \"preset_youtube\" || _hl_ok=0", src)
        self.assertIn('if [ "$_hl_ok" = 1 ]; then', src)
        # marker записывается только в успешной ветке
        self.assertIn('printf \'%s\\n\' "$HOSTLISTS_REV" > "$HOSTLISTS_MARKER"', src)

if __name__ == "__main__": unittest.main(verbosity=2)
