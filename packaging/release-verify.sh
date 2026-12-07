#!/bin/sh
# Verified release-manifest parser for Zapret2Wizard.
# Source this file or execute: release-verify.sh MANIFEST SIG PUB TAG ASSET [FILE].
# It deliberately performs no network, archive extraction or shell execution.

bcw_release_die() { printf "%s\n" "release verification failed: $*" >&2; return 1; }

bcw_release_verify_manifest() {
    _m="$1" _s="$2" _p="$3" _tag="$4" _asset="$5"
    [ -f "$_m" ] && [ ! -L "$_m" ] || { bcw_release_die "manifest missing"; return 1; }
    [ -f "$_s" ] && [ ! -L "$_s" ] || { bcw_release_die "signature missing"; return 1; }
    [ -f "$_p" ] && [ ! -L "$_p" ] || { bcw_release_die "pinned public key missing"; return 1; }
    command -v openssl >/dev/null 2>&1 || { bcw_release_die "openssl is required (install openssl-util)"; return 1; }
    command -v sha256sum >/dev/null 2>&1 || { bcw_release_die "sha256sum is required"; return 1; }
    openssl dgst -sha256 -verify "$_p" -signature "$_s" "$_m" >/dev/null 2>&1 || { bcw_release_die "invalid manifest signature"; return 1; }
    [ "$(sed -n "1p" "$_m")" = "format=zapret2wizard-release-manifest-v1" ] || { bcw_release_die "unsupported manifest format"; return 1; }
    _mtag=$(sed -n "2s/^tag=//p" "$_m")
    _commit=$(sed -n "3s/^commit=//p" "$_m")
    _expires=$(sed -n "4s/^expires=//p" "$_m")
    [ "$_mtag" = "$_tag" ] || { bcw_release_die "tag mismatch"; return 1; }
    printf "%s" "$_commit" | grep -Eq "^[0-9a-f]{40}$" || { bcw_release_die "invalid commit"; return 1; }
    printf "%s" "$_expires" | grep -Eq "^[0-9]{10,}$" || { bcw_release_die "invalid expiry"; return 1; }
    _now=$(date +%s 2>/dev/null || true)
    printf "%s" "$_now" | grep -Eq "^[0-9]+$" || { bcw_release_die "valid system clock required"; return 1; }
    [ "$_now" -le "$_expires" ] || { bcw_release_die "manifest expired"; return 1; }
    printf "%s" "$_asset" | grep -Eq "^[A-Za-z0-9][A-Za-z0-9._+-]*$" || { bcw_release_die "invalid asset name"; return 1; }
    _line=$(awk -F '\t' -v a="$_asset" '$1=="asset" && $2==a { n++; line=$0 } END { if (n==1) print line; else exit 1 }' "$_m") || { bcw_release_die "asset absent or duplicate"; return 1; }
    [ -n "$_line" ] || { bcw_release_die "asset absent or duplicate"; return 1; }
    _kind=$(printf '%s\n' "$_line" | awk -F '\t' '{print $1}')
    _name=$(printf '%s\n' "$_line" | awk -F '\t' '{print $2}')
    _size=$(printf '%s\n' "$_line" | awk -F '\t' '{print $3}')
    _sha=$(printf '%s\n' "$_line" | awk -F '\t' '{print $4}')
    [ "$_kind" = asset ] && [ "$_name" = "$_asset" ] || { bcw_release_die "malformed asset record"; return 1; }
    printf "%s" "$_size" | grep -Eq "^[0-9]+$" || { bcw_release_die "invalid asset size"; return 1; }
    printf "%s" "$_sha" | grep -Eq "^[0-9a-f]{64}$" || { bcw_release_die "invalid asset hash"; return 1; }
    printf "%s\t%s\t%s\n" "$_name" "$_size" "$_sha"
}

bcw_release_verify_asset() {
    _file="$1" _size="$2" _sha="$3"
    [ -f "$_file" ] && [ ! -L "$_file" ] || { bcw_release_die "asset file missing"; return 1; }
    _actual_size=$(wc -c < "$_file" | tr -d " ")
    [ "$_actual_size" = "$_size" ] || { bcw_release_die "asset size mismatch"; return 1; }
    _actual_sha=$(sha256sum "$_file" | awk '{print $1}')
    [ "$_actual_sha" = "$_sha" ] || { bcw_release_die "asset hash mismatch"; return 1; }
}

if [ "${0##*/}" = "release-verify.sh" ]; then
    [ "$#" -ge 5 ] || { echo "usage: $0 MANIFEST SIGNATURE PUBKEY TAG ASSET [FILE]" >&2; exit 2; }
    _record=$(bcw_release_verify_manifest "$1" "$2" "$3" "$4" "$5") || exit 1
    if [ -n "${6:-}" ]; then
        _size=$(printf '%s\n' "$_record" | awk -F '\t' '{print $2}')
        _sha=$(printf '%s\n' "$_record" | awk -F '\t' '{print $3}')
        bcw_release_verify_asset "$6" "$_size" "$_sha" || exit 1
    fi
    printf "%s\n" "$_record"
fi
