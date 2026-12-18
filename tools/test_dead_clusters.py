#!/usr/bin/env python3
"""Offline tests for the dead-cluster pure Lua logic (no network/nft)."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/dead_clusters.lua"
LUA = os.environ.get("LUA") or next((shutil.which(n) for n in ("lua5.4", "lua5.3", "lua") if shutil.which(n)), "lua")


def run(*args):
    return subprocess.run([LUA, str(MODULE), *args], capture_output=True, text=True, timeout=15)


class DeadClusters(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="bcw-dead-")
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def write(self, name, lines):
        p = self.dir / name
        p.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        return p

    def build(self, dead, alive, max_elems=None):
        args = [str(self.write("dead.txt", dead)), str(self.write("alive.txt", alive))]
        if max_elems is not None:
            args.append(str(max_elems))
        p = run("build", *args)
        self.assertEqual(p.returncode, 0, p.stderr)
        values, elements = {}, []
        for line in p.stdout.splitlines():
            if line.startswith("element="):
                elements.append(line.split("=", 1)[1])
            elif "=" in line:
                k, v = line.split("=", 1)
                values[k] = int(v)
        return values, elements

    def test_parse_hosts_dedup_and_lowercase(self):
        html = ("<a>https://rr5---sn-gvnuxaxjvh-3ggz.googlevideo.com/x</a>"
                "<a>https://RR2---SN-ABC-1.googlevideo.com/</a>"
                "<span>rr5---sn-gvnuxaxjvh-3ggz.googlevideo.com</span>")
        p = run("hosts", str(self.write("page.html", [html])))
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.splitlines(), [
            "rr5---sn-gvnuxaxjvh-3ggz.googlevideo.com",
            "rr2---sn-abc-1.googlevideo.com",
        ])

    def test_parse_hosts_ignores_other_domains(self):
        html = "https://www.youtube.com/ https://i.ytimg.com/x https://notgooglevideo.com/"
        p = run("hosts", str(self.write("page.html", [html])))
        self.assertEqual(p.stdout.strip(), "")

    def test_isolated_dead_ips_become_32(self):
        values, elements = self.build(["1.2.3.4", "5.6.7.8"], ["9.9.9.9"])
        self.assertEqual(sorted(elements), ["1.2.3.4", "5.6.7.8"])
        self.assertEqual((values["alive"], values["dead"], values["subnets"]), (1, 2, 0))

    def test_two_dead_and_zero_alive_make_24(self):
        values, elements = self.build(["1.2.3.4", "1.2.3.5"], ["9.9.9.9"])
        self.assertEqual(elements, ["1.2.3.0/24"])
        self.assertEqual((values["dead"], values["subnets"], values["singles"]), (2, 1, 0))

    def test_mixed_24_never_blocks_whole_subnet(self):
        values, elements = self.build(["1.2.3.4", "1.2.3.5"], ["1.2.3.6"])
        self.assertEqual(sorted(elements), ["1.2.3.4", "1.2.3.5"])
        self.assertEqual((values["subnets"], values["singles"]), (0, 2))

    def test_single_dead_in_mixed_24_stays_32(self):
        values, elements = self.build(["1.2.3.4"], ["1.2.3.5"])
        self.assertEqual(elements, ["1.2.3.4"])

    def test_duplicate_and_invalid_lines_ignored(self):
        values, elements = self.build(["1.2.3.4", "1.2.3.4", "bad", "1.2.3.999"], ["9.9.9.9"])
        self.assertEqual(elements, ["1.2.3.4"])
        self.assertEqual(values["dead"], 1)

    def test_cap_marks_capped_and_limits_elements(self):
        dead = ["10.0.%d.%d" % (i, j) for i in range(4) for j in (1, 2)]
        values, elements = self.build(dead, ["9.9.9.9"], max_elems=3)
        self.assertEqual(len(elements), 3)
        self.assertEqual(values["capped"], 1)

    def test_multiple_subnets_sorted(self):
        values, elements = self.build(["5.0.0.1", "5.0.0.2", "1.0.0.1", "1.0.0.2"], ["9.9.9.9"])
        self.assertEqual(elements, ["1.0.0.0/24", "5.0.0.0/24"])

    def test_google_nodes_filters_isp_and_dedups_clusters(self):
        pairs = self.write("pairs.txt", [
            "rr1---sn-aaa-1.googlevideo.com 91.122.10.5",
            "rr2---sn-gvnuxaxjvh-3ggz.googlevideo.com 142.250.10.20",
            "rr3---sn-gvnuxaxjvh-3ggz.googlevideo.com 142.250.10.21",
            "rr4---sn-jvhnu5g-c35e.googlevideo.com 173.194.20.30",
            "rr5---sn-4g5e6nsz.googlevideo.com 74.125.100.5",
            "not-a-ggc.example.com 142.250.10.99",
        ])
        p = run("google_nodes", str(pairs), "2")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.splitlines(), [
            "rr2---sn-gvnuxaxjvh-3ggz.googlevideo.com 142.250.10.20",
            "rr4---sn-jvhnu5g-c35e.googlevideo.com 173.194.20.30",
        ])

    def test_no_collapse_keeps_exact_32_and_purges_legacy_24(self):
        # 1) build with no_collapse keeps multiple dead IPs in same /24 as /32 singles
        p_b = run("build", str(self.write("dead_nc.txt", ["74.125.111.98", "74.125.111.99"])),
                  str(self.write("alive_nc.txt", ["1.1.1.1"])), "512", "no_collapse")
        self.assertEqual(p_b.returncode, 0, p_b.stderr)
        elems_b = [l.split("=", 1)[1] for l in p_b.stdout.splitlines() if l.startswith("element=")]
        self.assertEqual(elems_b, ["74.125.111.98", "74.125.111.99"])
        self.assertIn("subnets=0", p_b.stdout)

        # 2) merge with no_collapse drops legacy /24 subnets and keeps exact /32 IPs only
        p_m = run("merge", str(self.write("existing_nc.txt", ["74.125.111.0/24", "173.194.151.66"])),
                  str(self.write("add_nc.txt", ["173.194.164.209", "173.194.164.210"])),
                  str(self.write("alive_nc2.txt", [])), "512", "no_collapse")
        self.assertEqual(p_m.returncode, 0, p_m.stderr)
        elems_m = [l.split("=", 1)[1] for l in p_m.stdout.splitlines() if l.startswith("element=")]
        self.assertEqual(elems_m, ["173.194.151.66", "173.194.164.209", "173.194.164.210"])
        self.assertNotIn("74.125.111.0/24", elems_m)
        self.assertIn("subnets=0", p_m.stdout)


if __name__ == "__main__":
    unittest.main()
