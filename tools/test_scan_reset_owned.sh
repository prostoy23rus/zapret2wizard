#!/bin/sh
# Epic B: scan_force_reset must kill only the owned recorded process group.
set -u
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
TMP=$(mktemp -d) || exit 1
trap 'rm -rf "$TMP"' EXIT
BCW_LIB_ONLY=1 . "$HELPER"
BCW_SCAN_LOCK_DIR="$TMP/bcw_scan.lock"
BCW_SCAN_ACTIVE_FILE="$TMP/bcw_scan.active"
LOG_FILE="$TMP/log"; STATUS_FILE="$TMP/status";
write_status() { :; }
# owned fake scan process group
setsid sh -c 'sleep 90' >/dev/null 2>&1 &
owned=$!; sleep 1
pgid=$(awk '{print $5}' "/proc/$owned/stat")
st=$(awk '{print $22}' "/proc/$owned/stat")
# unrelated process
setsid sh -c 'sleep 90' >/dev/null 2>&1 &
other=$!
mkdir -p "$BCW_SCAN_LOCK_DIR"
echo "$owned" > "$BCW_SCAN_LOCK_DIR/scan_pid"
echo "$owned" > "$BCW_SCAN_LOCK_DIR/pid"
echo "$pgid" > "$BCW_SCAN_LOCK_DIR/pgid"
echo "$st" > "$BCW_SCAN_LOCK_DIR/starttime"
scan_force_reset
sleep 1
fail=0
kill -0 "$owned" 2>/dev/null && { echo "FAIL: owned process survived reset"; fail=1; }
kill -0 "$other" 2>/dev/null || { echo "FAIL: unrelated process was killed"; fail=1; }
[ ! -d "$BCW_SCAN_LOCK_DIR" ] || { echo "FAIL: lock not removed"; fail=1; }
kill -9 "$other" 2>/dev/null || true
[ "$fail" = 0 ] && echo "OK: owned-only scan reset"
exit "$fail"
