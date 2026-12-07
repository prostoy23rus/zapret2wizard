#!/usr/bin/env python3
"""Create and sign the canonical Zapret2Wizard release manifest.

The manifest is intentionally line-based so the OpenWrt BusyBox verifier can
validate it without a JSON parser. The detached ECDSA signature is OpenSSL
`dgst -sha256 -sign` output and must be verified with the tracked public key.
"""
import argparse, hashlib, os, re, subprocess, sys, time
FORMAT = "zapret2wizard-release-manifest-v1"
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")
HEX_RE = re.compile(r"^[0-9a-f]{40}$")

def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--dist", required=True)
    p.add_argument("--tag", required=True)
    p.add_argument("--commit", required=True)
    p.add_argument("--expires", type=int, required=True)
    p.add_argument("--private-key", required=True)
    p.add_argument("--public-key", required=True)
    p.add_argument("--openssl", default="openssl")
    p.add_argument("assets", nargs="+")
    a = p.parse_args()
    if not re.fullmatch(r"v[0-9]+(?:\.[0-9]+){2}(?:[-+][A-Za-z0-9._-]+)?", a.tag):
        p.error("invalid tag")
    if not HEX_RE.fullmatch(a.commit): p.error("commit must be 40 lower hex")
    rows = []
    for name in sorted(set(a.assets)):
        if not NAME_RE.fullmatch(name) or "/" in name or name in (".", ".."): p.error("invalid asset name: " + name)
        path = os.path.join(a.dist, name)
        if not os.path.isfile(path) or os.path.islink(path): p.error("missing regular asset: " + name)
        rows.append((name, os.path.getsize(path), digest(path)))
    if len(rows) != len(a.assets): p.error("duplicate asset")
    manifest = os.path.join(a.dist, "RELEASE-MANIFEST")
    sig = manifest + ".sig"
    with open(manifest, "w", encoding="utf-8", newline="\n") as f:
        f.write("format=" + FORMAT + "\n")
        f.write("tag=" + a.tag + "\ncommit=" + a.commit + "\nexpires=" + str(a.expires) + "\n")
        for name, size, sha in rows: f.write("asset\t%s\t%d\t%s\n" % (name, size, sha))
    subprocess.run([a.openssl, "dgst", "-sha256", "-sign", a.private_key, "-out", sig, manifest], check=True)
    subprocess.run([a.openssl, "dgst", "-sha256", "-verify", a.public_key, "-signature", sig, manifest], check=True)
    print(manifest)
if __name__ == "__main__": main()
