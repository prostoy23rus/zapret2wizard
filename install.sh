#!/bin/sh
# Zapret2Wizard verified release installer.
# This file is intentionally NOT a curl|sh bootstrap: trust it from a checked-out
# source tree or verify its release asset out of band before execution.
set -eu

REPO_OWNER="prostoy23rus"
REPO_NAME="zapret2wizard"
BASE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
VERIFIER="$BASE_DIR/packaging/release-verify.sh"
PUBKEY="$BASE_DIR/release-keys/zapret2wizard-apk.pem"

die() { printf "ERROR: %s\n" "$*" >&2; exit 1; }
usage() {
    cat <<EOF
Usage:
  sh install.sh --release-dir DIR --tag vX.Y.Z [--bundle FILE]

Install only from a local directory containing a GitHub Release asset,
RELEASE-MANIFEST and RELEASE-MANIFEST.sig. The manifest is verified with
the pinned public key in this trusted source checkout before any archive
is extracted or executed.

The old `curl ... | sh` bootstrap is deliberately unsupported: a downloaded
shell verifier is not a trust boundary. Use the signed APK feed or download
a release and this source checkout through a channel whose key fingerprint
you have verified independently.
EOF
}

RELEASE_DIR="" TAG="" BUNDLE=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --release-dir) [ "$#" -ge 2 ] || die "--release-dir needs a value"; RELEASE_DIR="$2"; shift 2 ;;
        --tag) [ "$#" -ge 2 ] || die "--tag needs a value"; TAG="$2"; shift 2 ;;
        --bundle) [ "$#" -ge 2 ] || die "--bundle needs a value"; BUNDLE="$2"; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done
[ "$(id -u)" = 0 ] || die "run as root"
[ -n "$RELEASE_DIR" ] && [ -n "$TAG" ] || { usage >&2; exit 2; }
[ -d "$RELEASE_DIR" ] && [ ! -L "$RELEASE_DIR" ] || die "release directory is invalid"
[ -f "$VERIFIER" ] && [ -f "$PUBKEY" ] || die "trusted verifier/key missing from source checkout"
# OpenWrt supplies the verifier from its already configured package trust root.
if ! command -v openssl >/dev/null 2>&1; then
    if command -v apk >/dev/null 2>&1; then
        apk add openssl-util || die "openssl-util is required to verify the signed release"
    elif command -v opkg >/dev/null 2>&1; then
        opkg update && opkg install openssl-util || die "openssl-util is required to verify the signed release"
    else
        die "openssl (openssl-util) is required to verify the signed release"
    fi
fi
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required to verify the signed release"

if [ -z "$BUNDLE" ]; then
    for _candidate in "$RELEASE_DIR"/"zapret2wizard-${TAG#v}-"*-bundle.tar.gz; do
        [ -f "$_candidate" ] && [ ! -L "$_candidate" ] || continue
        BUNDLE=${_candidate##*/}
        break
    done
fi
[ -n "$BUNDLE" ] || die "no bundle found; pass --bundle"
case "$BUNDLE" in */*|.*) die "bundle must be a release asset basename" ;; esac
ASSET="$RELEASE_DIR/$BUNDLE"
[ -f "$ASSET" ] && [ ! -L "$ASSET" ] || die "bundle asset missing"
RECORD=$(sh "$VERIFIER" "$RELEASE_DIR/RELEASE-MANIFEST" "$RELEASE_DIR/RELEASE-MANIFEST.sig" "$PUBKEY" "$TAG" "$BUNDLE" "$ASSET") || exit 1
printf "Verified release asset: %s\n" "$RECORD"
command -v tar >/dev/null 2>&1 || die "tar is required"
umask 077
STAGE=$(mktemp -d /tmp/zapret2wizard-verified.XXXXXX) || die "cannot create private staging directory"
trap 'rm -rf "$STAGE"' EXIT INT TERM HUP
tar -xzf "$ASSET" -C "$STAGE"
INNER=$(find "$STAGE" -mindepth 1 -maxdepth 1 -type d -name "zapret2wizard-*" -print | head -n 1)
[ -n "$INNER" ] && [ -f "$INNER/install.sh" ] && [ ! -L "$INNER/install.sh" ] || die "verified bundle has invalid layout"
exec sh "$INNER/install.sh"
