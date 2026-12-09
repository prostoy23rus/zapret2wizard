#!/usr/bin/env python3
"""Offline tests for scripts/merge_genome_catalog.py (GitHub genome intake)."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MERGER = ROOT / "scripts" / "merge_genome_catalog.py"


class GenomeIntakeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="bcw-intake-")
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name) / "repo"
        (self.repo / "genomes").mkdir(parents=True)
        (self.repo / "genomes" / "index.json").write_text(
            json.dumps({
                "schema": 1,
                "updated_at": 100,
                "providers": {
                    "AS12389": {
                        "file": "AS12389.json",
                        "provider": "AS12389_Rostelecom",
                        "count": 1,
                        "exported_at": 100,
                    }
                },
            }),
            encoding="utf-8",
        )
        (self.repo / "genomes" / "AS25490.json").write_text(
            json.dumps({
                "schema": 1,
                "generator": "zapret2wizard",
                "asn": "AS25490",
                "provider": "AS25490_UTK",
                "exported_at": 100,
                "count": 1,
                "genomes": [
                    {
                        "args": "--payload=tls_client_hello --lua-desync=wssize:wsize=1:scale=6 --lua-desync=multidisorder:pos=1,midsld,1220",
                        "ok": 2,
                        "fail": 1,
                        "best": 500000,
                        "stability": 66,
                    }
                ],
            }),
            encoding="utf-8",
        )

    def run_merge(self, payload):
        p_in = self.repo.parent / "payload.json"
        p_in.write_text(json.dumps(payload), encoding="utf-8")
        return subprocess.run(
            [sys.executable, str(MERGER), "--repo", str(self.repo), "--input", str(p_in)],
            capture_output=True,
            text=True,
            timeout=15,
        )

    def test_merge_sanitizes_ip_dedups_and_updates_index(self):
        payload = {
            "schema": 1,
            "generator": "zapret2wizard",
            "asn": "AS25490",
            "provider": "AS25490_OJSC_Southern_Telecommunications_Company_62.183.16.152_Krasnodar",
            "exported_at": 2000,
            "genomes": [
                {
                    "args": "--payload=tls_client_hello   --lua-desync=wssize:wsize=1:scale=6 --lua-desync=multidisorder:pos=1,midsld,1220",
                    "ok": 6,
                    "fail": 0,
                    "best": 958548,
                    "stability": 100,
                },
                {
                    "args": "--payload=tls_client_hello --lua-desync=hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000",
                    "ok": 3,
                    "fail": 0,
                    "best": 900000,
                    "stability": 100,
                },
                {
                    "args": "--payload=tls_client_hello --lua-init=/tmp/evil.lua --lua-desync=multisplit:pos=1",
                    "ok": 99,
                    "fail": 0,
                    "best": 999999,
                    "stability": 100,
                },
            ],
        }
        r = self.run_merge(payload)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        summary = json.loads(r.stdout.strip())
        self.assertTrue(summary["ok"])
        self.assertEqual(summary["asn"], "AS25490")
        self.assertEqual(summary["added"], 1)
        self.assertEqual(summary["updated"], 1)
        self.assertEqual(summary["rejected"], 1)
        self.assertEqual(summary["total"], 2)
        self.assertNotIn("62.183.16.152", summary["provider"])

        asn_doc = json.loads((self.repo / "genomes" / "AS25490.json").read_text(encoding="utf-8"))
        self.assertEqual(asn_doc["count"], 2)
        self.assertNotIn("62.183.16.152", asn_doc["provider"])
        self.assertEqual(asn_doc["genomes"][0]["ok"], 6)
        self.assertEqual(asn_doc["genomes"][0]["best"], 958548)

        idx = json.loads((self.repo / "genomes" / "index.json").read_text(encoding="utf-8"))
        self.assertIn("AS12389", idx["providers"])
        self.assertEqual(idx["providers"]["AS25490"]["count"], 2)
        self.assertNotIn("62.183.16.152", idx["providers"]["AS25490"]["provider"])

    def test_rejects_bad_asn_or_shell_injection(self):
        for bad_asn in ("AS0", "../etc/passwd", "INVALID", ""):
            r = self.run_merge({
                "schema": 1,
                "asn": bad_asn,
                "provider": "test",
                "genomes": [{"args": "--payload=tls_client_hello --lua-desync=multisplit:pos=1", "ok": 1}],
            })
            self.assertNotEqual(r.returncode, 0, f"expected failure for asn={bad_asn!r}")

        r_inj = self.run_merge({
            "schema": 1,
            "asn": "AS25490",
            "provider": "test",
            "genomes": [{"args": "--payload=tls_client_hello --lua-desync=multisplit:pos=1; rm -rf /", "ok": 1}],
        })
        self.assertNotEqual(r_inj.returncode, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
