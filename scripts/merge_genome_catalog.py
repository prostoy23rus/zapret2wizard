#!/usr/bin/env python3
"""Validate and merge submitted provider genomes into genomes/<ASN>.json and index.json."""
import argparse
import json
import math
import re
import time
from pathlib import Path

ASN_RE = re.compile(r"^AS[1-9][0-9]{0,9}$")
IPV4_RE = re.compile(r"(?<![0-9.])(?:\d{1,3}\.){3}\d{1,3}(?![0-9.])")
IPV6_RE = re.compile(r"(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![0-9a-fA-F:])")
FORBIDDEN_CHARS_RE = re.compile(r"[\r\n\x00;|&$<>(){}\\`\"']")
FORBIDDEN_TOKENS = ("--lua-init", "--hostlist", "--ipset", "--pidfile", "--user", "--uid")
PAYLOAD_RE = re.compile(r"^--payload=[A-Za-z0-9_,-]+$")
OUT_RANGE_RE = re.compile(r"^--out-range=[A-Za-z0-9_,\-+:=<>]+$")
IN_RANGE_RE = re.compile(r"^--in-range=[A-Za-z0-9_,\-+:=<>x]+$")
DESYNC_RE = re.compile(r"^--lua-desync=[A-Za-z0-9_,.:\-+=#]+$")

MAX_GENOMES_PER_SUBMISSION = 100
MAX_GENOMES_PER_ASN = 100


def sanitize_provider(raw: object) -> str:
    text = str(raw or "")
    text = IPV4_RE.sub("", text)
    text = IPV6_RE.sub("", text)
    text = re.sub(r"[^A-Za-z0-9_.\-\s(),/]", "", text)
    text = re.sub(r"_+", "_", text)
    text = re.sub(r"\s+", " ", text).strip(" _-/,")
    return (text or "default")[:120]


def is_safe_nfqws_args(raw: object) -> bool:
    if not isinstance(raw, str):
        return False
    trimmed = " ".join(raw.split())
    if len(trimmed) <= 10 or len(trimmed) > 1024:
        return False
    if FORBIDDEN_CHARS_RE.search(trimmed):
        return False
    lower = trimmed.lower()
    if any(tok in lower for tok in FORBIDDEN_TOKENS):
        return False
    has_desync = False
    for tok in trimmed.split():
        if PAYLOAD_RE.match(tok) or OUT_RANGE_RE.match(tok) or IN_RANGE_RE.match(tok):
            continue
        if DESYNC_RE.match(tok):
            has_desync = True
            continue
        return False
    return has_desync


def wilson_lower(ok: int, fail: int) -> float:
    n = ok + fail
    if n <= 0:
        return 0.0
    z = 1.645
    p = ok / n
    z2 = z * z
    num = p + z2 / (2 * n) - z * math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)
    den = 1 + z2 / n
    w = num / den
    return w if w > 0 else 0.0


def genome_rank_key(entry: dict) -> tuple[float, int, int, int]:
    ok = int(entry.get("ok") or 0)
    fail = int(entry.get("fail") or 0)
    stability = int(entry.get("stability") or 0)
    best = int(entry.get("best") or 0)
    return (wilson_lower(ok, fail), stability, best, ok)


def clamp_int(val: object, lo: int, hi: int, default: int) -> int:
    try:
        n = int(val)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def merge_catalog(repo_dir: Path, payload: dict) -> dict:
    if not isinstance(payload, dict) or payload.get("schema") != 1:
        raise ValueError("invalid schema (expected schema=1)")
    asn = str(payload.get("asn") or "").strip().upper()
    if not ASN_RE.match(asn):
        raise ValueError(f"invalid asn: {asn!r}")
    raw_list = payload.get("genomes")
    if not isinstance(raw_list, list) or not raw_list:
        raise ValueError("genomes list must be non-empty")
    if len(raw_list) > MAX_GENOMES_PER_SUBMISSION:
        raise ValueError(f"too many genomes in submission ({len(raw_list)} > {MAX_GENOMES_PER_SUBMISSION})")

    provider = sanitize_provider(payload.get("provider"))
    now_ts = int(time.time())
    genomes_dir = repo_dir / "genomes"
    genomes_dir.mkdir(parents=True, exist_ok=True)
    asn_file = genomes_dir / f"{asn}.json"
    index_file = genomes_dir / "index.json"

    existing: dict = {}
    if asn_file.is_file():
        existing = json.loads(asn_file.read_text(encoding="utf-8"))
        if not isinstance(existing, dict):
            existing = {}

    by_args: dict[str, dict] = {}
    for item in existing.get("genomes") or []:
        if not isinstance(item, dict):
            continue
        norm_args = " ".join(str(item.get("args") or "").split())
        if is_safe_nfqws_args(norm_args):
            by_args[norm_args] = {
                "args": norm_args,
                "ok": clamp_int(item.get("ok"), 0, 10000, 1),
                "fail": clamp_int(item.get("fail"), 0, 10000, 0),
                "best": clamp_int(item.get("best"), 0, 100_000_000, 0),
                "stability": clamp_int(item.get("stability"), 0, 100, 0),
            }

    added = 0
    updated = 0
    rejected = 0
    for item in raw_list:
        if not isinstance(item, dict):
            rejected += 1
            continue
        norm_args = " ".join(str(item.get("args") or "").split())
        if not is_safe_nfqws_args(norm_args):
            rejected += 1
            continue
        in_ok = clamp_int(item.get("ok"), 1, 10000, 1)
        in_fail = clamp_int(item.get("fail"), 0, 10000, 0)
        in_best = clamp_int(item.get("best"), 0, 100_000_000, 0)
        in_stab = clamp_int(item.get("stability"), 0, 100, 0)
        cur = by_args.get(norm_args)
        if cur is None:
            by_args[norm_args] = {
                "args": norm_args,
                "ok": in_ok,
                "fail": in_fail,
                "best": in_best,
                "stability": in_stab,
            }
            added += 1
        else:
            prev_ok, prev_best, prev_stab = cur["ok"], cur["best"], cur["stability"]
            cur["ok"] = max(prev_ok, in_ok)
            cur["fail"] = min(cur["fail"], in_fail) if in_ok >= prev_ok else cur["fail"]
            cur["best"] = max(prev_best, in_best)
            cur["stability"] = max(prev_stab, in_stab)
            if (cur["ok"], cur["best"], cur["stability"]) != (prev_ok, prev_best, prev_stab):
                updated += 1

    if added == 0 and updated == 0 and rejected == len(raw_list):
        raise ValueError("no valid nfqws2 genomes in submission")
    if added + updated + len(by_args) == 0:
        raise ValueError("empty merged genome list")

    merged_list = sorted(by_args.values(), key=genome_rank_key, reverse=True)[:MAX_GENOMES_PER_ASN]
    old_genomes_norm = json.dumps(existing.get("genomes") or [], sort_keys=True)
    new_genomes_norm = json.dumps(merged_list, sort_keys=True)
    changed = (not asn_file.is_file()) or (old_genomes_norm != new_genomes_norm) or (
        sanitize_provider(existing.get("provider")) != provider
    )

    out_doc = {
        "schema": 1,
        "generator": "zapret2wizard",
        "asn": asn,
        "provider": provider,
        "exported_at": now_ts if changed else clamp_int(existing.get("exported_at"), 0, 2**32, now_ts),
        "count": len(merged_list),
        "genomes": merged_list,
    }

    idx_doc: dict = {"schema": 1, "updated_at": now_ts, "providers": {}}
    if index_file.is_file():
        loaded_idx = json.loads(index_file.read_text(encoding="utf-8"))
        if isinstance(loaded_idx, dict):
            idx_doc = loaded_idx
    providers = idx_doc.get("providers")
    if not isinstance(providers, dict):
        providers = {}

    prev_entry = providers.get(asn)
    entry_changed = changed or not isinstance(prev_entry, dict) or prev_entry.get("count") != len(merged_list)
    if entry_changed:
        asn_file.write_text(json.dumps(out_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        providers[asn] = {
            "file": f"{asn}.json",
            "provider": provider,
            "count": len(merged_list),
            "exported_at": out_doc["exported_at"],
        }
        sorted_providers = {k: providers[k] for k in sorted(providers)}
        idx_out = {
            "schema": 1,
            "updated_at": now_ts,
            "providers": sorted_providers,
        }
        index_file.write_text(json.dumps(idx_out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return {
        "ok": True,
        "asn": asn,
        "provider": provider,
        "added": added,
        "updated": updated,
        "rejected": rejected,
        "total": len(merged_list),
        "changed": bool(entry_changed),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--input", required=True)
    args = ap.parse_args()
    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    summary = merge_catalog(Path(args.repo), payload)
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
