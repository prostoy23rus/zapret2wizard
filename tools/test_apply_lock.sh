#!/bin/sh
set -e
H=openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper
grep -q "printf '%s" "$H"
grep -q '> "$lock/pid"' "$H"
echo "OK: apply lock writes numeric PID"
