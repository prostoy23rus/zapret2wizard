#!/bin/sh
# Regression: space-separated domains must become separate hostlist entries.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
BCW_LIB_ONLY=1 . "$HELPER"
tmp="$TMP/content"; : > "$tmp"; written=0; skipped=0
touch "$TMP/leaked.glob.com"
_prev_pwd=$(pwd)
cd "$TMP"
_hl_collect <<'EOF'
web.telegram.org api.telegram.org core.telegram.org
t.me
# comment
bad..domain
*.glob.com
TELEGRAM.ORG.
EOF
cd "$_prev_pwd"
cat "$tmp"
[ "$(grep -c . "$tmp")" = 5 ] || { echo "FAIL: expected 5 domains"; exit 1; }
! grep -q 'leaked.glob.com' "$tmp" || { echo "FAIL: glob expanded"; exit 1; }
grep -qx 'web.telegram.org' "$tmp" || exit 1
grep -qx 'api.telegram.org' "$tmp" || exit 1
grep -qx 'core.telegram.org' "$tmp" || exit 1
grep -qx 't.me' "$tmp" || exit 1
grep -qx 'telegram.org' "$tmp" || exit 1
! grep -q 'web.telegram.orgapi' "$tmp" || { echo "FAIL: domains concatenated"; exit 1; }
[ "$skipped" -ge 1 ] || { echo "FAIL: invalid token not skipped"; exit 1; }
echo "OK: hostlist tokens split by whitespace"
