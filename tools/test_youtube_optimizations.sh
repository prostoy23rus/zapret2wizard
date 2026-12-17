#!/bin/sh
# Unit tests for YouTube/Shorts optimizations:
#   1) dead_clusters.lua conntrack harvest + merge self-healing
#   2) dead_clusters_probe TCP+TLS+latency (<=1.8s)
#   3) cmd_yt_geo_check visitorData protobuf country decode & proxy mismatch detection
#   4) init.d/zapret2wizard flow_offloading cleanup (no broken cross-table `flow add @ft`)
set -u

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
DC_LUA="$ROOT/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/dead_clusters.lua"
INITD="$ROOT/openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard"

[ -f "$HELPER" ] || { echo "FAIL: helper not found"; exit 1; }
[ -f "$DC_LUA" ] || { echo "FAIL: dead_clusters.lua not found"; exit 1; }
[ -f "$INITD" ] || { echo "FAIL: init.d/zapret2wizard not found"; exit 1; }

LUA_BIN=""
for b in lua5.1 lua luajit; do
    if command -v "$b" >/dev/null 2>&1; then LUA_BIN=$(command -v "$b"); break; fi
done
[ -n "$LUA_BIN" ] || { echo "FAIL: lua not found"; exit 1; }

TMP=$(mktemp -d /tmp/bcw_yt_opt_test.XXXXXX)
trap 'rm -rf "$TMP"' EXIT

# ------------------------------------------------------------------
# 1. dead_clusters.lua: conntrack parsing & merge
# ------------------------------------------------------------------
cat > "$TMP/nf_conntrack" <<'EOF'
ipv4     2 tcp      6 118 SYN_SENT src=192.168.1.247 dst=74.125.111.98 sport=51111 dport=443 [UNREPLIED] src=74.125.111.98 dst=37.78.194.157 sport=443 dport=51111 mark=0
ipv4     2 tcp      6 115 SYN_SENT src=192.168.1.247 dst=173.194.151.66 sport=51112 dport=443 [UNREPLIED] src=173.194.151.66 dst=37.78.194.157 sport=443 dport=51112 mark=0
ipv4     2 tcp      6 110 SYN_SENT src=192.168.1.247 dst=142.251.150.4 sport=51113 dport=443 [UNREPLIED] src=142.251.150.4 dst=37.78.194.157 sport=443 dport=51113 mark=0
ipv4     2 tcp      6 299 ESTABLISHED src=192.168.1.247 dst=74.125.154.241 sport=51114 dport=443 src=74.125.154.241 dst=37.78.194.157 sport=443 dport=51114 [ASSURED]
ipv4     2 tcp      6 112 SYN_SENT src=192.168.1.247 dst=149.154.167.51 sport=51115 dport=443 [UNREPLIED] src=149.154.167.51 dst=37.78.194.157 sport=443 dport=51115 mark=0
ipv4     2 tcp      6 112 SYN_SENT src=192.168.1.247 dst=74.125.111.99 sport=51116 dport=80 [UNREPLIED] src=74.125.111.99 dst=37.78.194.157 sport=80 dport=51116 mark=0
ipv6    10 tcp      6 112 SYN_SENT src=fe80::1 dst=2a00:1450:4010::1 sport=51117 dport=443 [UNREPLIED]
EOF
printf '142.251.150.4\n' > "$TMP/excl"

ct_out=$("$LUA_BIN" "$DC_LUA" conntrack "$TMP/nf_conntrack" "$TMP/excl" 16)
echo "conntrack candidates:"
echo "$ct_out"
echo "$ct_out" | grep -Fxq "74.125.111.98" || { echo "FAIL: missing 74.125.111.98"; exit 1; }
echo "$ct_out" | grep -Fxq "173.194.151.66" || { echo "FAIL: missing 173.194.151.66"; exit 1; }
echo "$ct_out" | grep -Fxq "142.251.150.4" && { echo "FAIL: excluded core IP leaked"; exit 1; }
echo "$ct_out" | grep -Fxq "74.125.154.241" && { echo "FAIL: ESTABLISHED IP leaked"; exit 1; }
echo "$ct_out" | grep -Fxq "149.154.167.51" && { echo "FAIL: non-Google IP leaked"; exit 1; }
echo "$ct_out" | grep -Fxq "74.125.111.99" && { echo "FAIL: port 80 IP leaked"; exit 1; }

# Post-SYN TLS-blackhole ESTABLISHED/CLOSE/LAST_ACK with nf_conntrack_acct=1 counters + c.youtube.com parse_hosts
cat > "$TMP/nf_conntrack_acct" <<'EOF'
ipv4     2 tcp      6 299 ESTABLISHED src=192.168.1.247 dst=173.194.183.230 sport=52001 dport=443 packets=4 bytes=912 src=173.194.183.230 dst=37.78.194.157 sport=443 dport=52001 packets=1 bytes=60 [ASSURED]
ipv4     2 tcp      6 299 ESTABLISHED src=192.168.1.247 dst=173.194.160.164 sport=52002 dport=443 packets=3 bytes=740 src=173.194.160.164 dst=37.78.194.157 sport=443 dport=52002 packets=2 bytes=112
ipv4     2 tcp      6 28 LAST_ACK src=192.168.0.12 dst=173.194.160.165 sport=35612 dport=443 packets=10 bytes=826 src=173.194.160.165 dst=192.168.0.12 sport=443 dport=35612 packets=4 bytes=240 [ASSURED] mark=1073741824
ipv4     2 tcp      6 8 CLOSE src=192.168.1.229 dst=173.194.160.166 sport=58811 dport=443 packets=10 bytes=987 src=173.194.160.166 dst=192.168.0.12 sport=443 dport=58811 packets=4 bytes=240 [ASSURED] mark=1073741824
ipv4     2 tcp      6 8 CLOSE src=192.168.1.229 dst=172.217.114.99 sport=58812 dport=443 packets=8 bytes=987 src=172.217.114.99 dst=192.168.0.12 sport=443 dport=58812 packets=4 bytes=480 [ASSURED] mark=1073741824
ipv4     2 tcp      6 299 ESTABLISHED src=192.168.1.247 dst=188.128.79.19 sport=52003 dport=443 packets=25 bytes=3200 src=188.128.79.19 dst=37.78.194.157 sport=443 dport=52003 packets=48 bytes=62000 [ASSURED]
ipv4     2 tcp      6 299 ESTABLISHED src=192.168.1.247 dst=74.125.154.241 sport=52004 dport=443 packets=20 bytes=2400 src=74.125.154.241 dst=37.78.194.157 sport=443 dport=52004 packets=40 bytes=58000 [ASSURED]
EOF
ct_acct=$("$LUA_BIN" "$DC_LUA" conntrack "$TMP/nf_conntrack_acct" "$TMP/excl" 16)
echo "$ct_acct" | grep -Fxq "173.194.160.165" || { echo "FAIL: real OpenWrt LAST_ACK blackhole 173.194.160.165 not caught"; exit 1; }
echo "$ct_acct" | grep -Fxq "173.194.160.166" || { echo "FAIL: real OpenWrt CLOSE blackhole 173.194.160.166 not caught"; exit 1; }
echo "$ct_acct" | grep -Fxq "172.217.114.99" && { echo "FAIL: normal 480B CLOSE 172.217.114.99 falsely flagged"; exit 1; }
echo "$ct_acct" | grep -Fxq "74.125.154.241" && { echo "FAIL: healthy flow 74.125.154.241 falsely caught"; exit 1; }
echo "$ct_acct" | grep -Fxq "173.194.183.230" || { echo "FAIL: post-SYN TLS-blackhole ESTABLISHED 173.194.183.230 not detected"; exit 1; }
echo "$ct_acct" | grep -Fxq "173.194.160.164" || { echo "FAIL: post-SYN TLS-blackhole ESTABLISHED 173.194.160.164 not detected"; exit 1; }
echo "$ct_acct" | grep -Fxq "74.125.154.241" && { echo "FAIL: healthy ESTABLISHED 74.125.154.241 falsely flagged"; exit 1; }

printf 'https://rr4---sn-aj5go5-5i.c.youtube.com/videoplayback https://rr1---sn-gvnuxaxjvh-3gg6.googlevideo.com/videoplayback\n' > "$TMP/hosts_sample.html"
h_out=$("$LUA_BIN" "$DC_LUA" hosts "$TMP/hosts_sample.html")
echo "$h_out" | grep -Fxq "rr4---sn-aj5go5-5i.c.youtube.com" || { echo "FAIL: c.youtube.com GGC host not parsed"; exit 1; }
echo "$h_out" | grep -Fxq "rr1---sn-gvnuxaxjvh-3gg6.googlevideo.com" || { echo "FAIL: googlevideo.com GGC host not parsed"; exit 1; }

# Merge test: two dead IPs in 74.125.111.0/24 collapse to /24; existing /24 with a new alive IP is unblocked
printf '74.125.111.98\n173.194.16.0/24\n' > "$TMP/existing"
printf '74.125.111.99\n173.194.151.66\n' > "$TMP/new_dead"
printf '173.194.16.201\n' > "$TMP/alive"
m_out=$("$LUA_BIN" "$DC_LUA" merge "$TMP/existing" "$TMP/new_dead" "$TMP/alive" 512)
echo "merge output:"
echo "$m_out"
echo "$m_out" | grep -Fxq "element=74.125.111.0/24" || { echo "FAIL: /24 collapse failed"; exit 1; }
echo "$m_out" | grep -Fxq "element=173.194.151.66" || { echo "FAIL: single dead IP missing"; exit 1; }
echo "$m_out" | grep -Fxq "element=173.194.16.0/24" && { echo "FAIL: alive IP did not unblock /24"; exit 1; }

# ------------------------------------------------------------------
# 2. dead_clusters_probe: TCP + TLS + latency <= 1.8s
# ------------------------------------------------------------------
BCW_LIB_ONLY=1
. "$HELPER"

sleep() { :; }

curl() { echo "0.025|0.140"; }
dead_clusters_probe "rr1---sn-test.googlevideo.com" "79.133.77.45" || { echo "FAIL: fast TLS should be alive"; exit 1; }

curl() { echo "0.025|0.000"; }
dead_clusters_probe "rr1---sn-test.googlevideo.com" "74.125.111.98" && { echo "FAIL: TLS drop (0.000) must be dead"; exit 1; }

curl() { echo "0.086|2.493"; }
dead_clusters_probe "rr1---sn-test.googlevideo.com" "173.194.18.134" && { echo "FAIL: slow TLS (>1.8s) must be dead"; exit 1; }

curl() { echo "0.000|0.000"; }
dead_clusters_probe "rr1---sn-test.googlevideo.com" "74.125.110.169" && { echo "FAIL: SYN drop must be dead"; exit 1; }

# ------------------------------------------------------------------
# 3. cmd_yt_geo_check: real visitorData RU vs DE mismatch detection
# ------------------------------------------------------------------
# Provide minimal luci.jsonc shim when running outside OpenWrt
mkdir -p "$TMP/lualib/luci"
cat > "$TMP/lualib/luci/jsonc.lua" <<'EOF'
local M = {}
local function esc(s)
    return tostring(s):gsub('\\', '\\\\'):gsub('"', '\\"'):gsub('\n', '\\n')
end
function M.stringify(v)
    local t = type(v)
    if t == "nil" then return "null"
    elseif t == "boolean" then return v and "true" or "false"
    elseif t == "number" then return tostring(v)
    elseif t == "string" then return '"' .. esc(v) .. '"'
    elseif t == "table" then
        local parts = {}
        for k, val in pairs(v) do
            parts[#parts + 1] = '"' .. esc(k) .. '":' .. M.stringify(val)
        end
        return "{" .. table.concat(parts, ",") .. "}"
    end
    return "null"
end
return M
EOF
export LUA_PATH="$TMP/lualib/?.lua;;"
lua() { "$LUA_BIN" "$@"; }

# Case A: web=RU, youtubei=DE (real Base64 visitorData captured on OnePlus 15)
curl() {
    local out_f="" url=""
    while [ $# -gt 0 ]; do
        case "$1" in
            -o) out_f="$2"; shift 2 ;;
            http*) url="$1"; shift ;;
            *) shift ;;
        esac
    done
    case "$url" in
        *youtube.com*)
            printf '{"VISITOR_DATA":"CgtCR0dqSXhOUFpnVSiI0IDZBjIKCgJSVRIEGgAgPEgBYrECCq4CQ3Q4QkNBVVNrUUVC"}' > "$out_f"
            echo "200|0.068|0.152"
            ;;
        *youtubei.googleapis.com*)
            printf '{"responseContext":{"visitorData":"CgtYSmFlNkNGdDlwWSiOz4DZBjIKCgJERRIEEgAgRToCCAFIAWKxAgquAkN0OEJDQVlTa1FFQnQ3"}}' > "$out_f"
            echo "200|0.012|0.235"
            ;;
    esac
}
geo_a=$(cmd_yt_geo_check)
echo "geo mismatch case: $geo_a"
echo "$geo_a" | grep -q '"web_gl":"RU"' || { echo "FAIL: web_gl RU expected"; exit 1; }
echo "$geo_a" | grep -q '"api_gl":"DE"' || { echo "FAIL: api_gl DE expected"; exit 1; }
echo "$geo_a" | grep -q '"mismatch":true' || { echo "FAIL: mismatch=true expected"; exit 1; }
echo "$geo_a" | grep -q '"proxy_suspected":true' || { echo "FAIL: proxy_suspected=true expected"; exit 1; }

# Case B: both RU, direct route
curl() {
    local out_f="" url=""
    while [ $# -gt 0 ]; do
        case "$1" in
            -o) out_f="$2"; shift 2 ;;
            http*) url="$1"; shift ;;
            *) shift ;;
        esac
    done
    case "$url" in
        *youtube.com*)
            printf '{"GL":"RU","VISITOR_DATA":"CgtCR0dqSXhOUFpnVSiI0IDZBjIKCgJSVRIEGgAgPEgBYrECCq4CQ3Q4QkNBVVNrUUVC"}' > "$out_f"
            echo "200|0.068|0.152"
            ;;
        *youtubei.googleapis.com*)
            printf '{"responseContext":{"visitorData":"CgtCR0dqSXhOUFpnVSiI0IDZBjIKCgJSVRIEGgAgPEgBYrECCq4CQ3Q4QkNBVVNrUUVC"}}' > "$out_f"
            echo "200|0.072|0.165"
            ;;
    esac
}
geo_b=$(cmd_yt_geo_check)
echo "geo clean case: $geo_b"
echo "$geo_b" | grep -q '"web_gl":"RU"' || { echo "FAIL: clean web_gl RU expected"; exit 1; }
echo "$geo_b" | grep -q '"api_gl":"RU"' || { echo "FAIL: clean api_gl RU expected"; exit 1; }
echo "$geo_b" | grep -q '"mismatch":false' || { echo "FAIL: clean mismatch=false expected"; exit 1; }
echo "$geo_b" | grep -q '"proxy_suspected":false' || { echo "FAIL: clean proxy_suspected=false expected"; exit 1; }

# ------------------------------------------------------------------
# 4. init.d/zapret2wizard: no broken cross-table `flow add @ft` rules
# ------------------------------------------------------------------
if grep -v '^[[:space:]]*#' "$INITD" | grep -q 'flow add @ft'; then
    echo "FAIL: init.d/zapret2wizard still contains broken 'flow add @ft'"
    exit 1
fi

# ------------------------------------------------------------------
# 5. Canary grace + live-health immediate recovery + smart Instagram Meta IP pool
# ------------------------------------------------------------------
export BCW_CANARY_GRACE_FILE="$TMP/grace.ts"
echo 1 > /tmp/bcw_canary_fails.test_tmp_ig
_canary_post_op_grace
[ -s "$TMP/grace.ts" ] || { echo "FAIL: grace file not written"; exit 1; }
[ ! -e /tmp/bcw_canary_fails.test_tmp_ig ] || { echo "FAIL: canary fails not cleared by grace"; exit 1; }

# _canary_lh_mark_target flips repairing -> ok immediately
cat > "$TMP/lualib/luci/jsonc.lua" <<'EOF'
local M = {}
function M.parse(s)
    -- minimal parser for fixed test payload
    return {
        updated_at = 1,
        services = {
            preset_instagram = { ok = false, state = "repairing", fails = 2, code = "000", time_s = 0 }
        }
    }
end
local function esc(s) return tostring(s):gsub('\\', '\\\\'):gsub('"', '\\"') end
function M.stringify(v)
    local t = type(v)
    if t == "boolean" then return v and "true" or "false"
    elseif t == "number" then return tostring(v)
    elseif t == "string" then return '"' .. esc(v) .. '"'
    elseif t == "table" then
        local p = {}
        for k, val in pairs(v) do p[#p + 1] = '"' .. esc(k) .. '":' .. M.stringify(val) end
        return "{" .. table.concat(p, ",") .. "}"
    end
    return "null"
end
return M
EOF
export LIVE_HEALTH_FILE="$TMP/live_health.json"
printf '{"updated_at":1,"services":{"preset_instagram":{"ok":false,"state":"repairing","fails":2,"code":"000","time_s":0}}}\n' > "$LIVE_HEALTH_FILE"
_canary_lh_mark_target "preset_instagram" "ok" 1 "200" "0.42"
grep -q '"state":"ok"' "$LIVE_HEALTH_FILE" || { echo "FAIL: live_health state not flipped to ok"; exit 1; }
grep -q '"ok":true' "$LIVE_HEALTH_FILE" || { echo "FAIL: live_health ok not flipped to true"; exit 1; }

# dns_fix_instagram_locked skips dead 57.144.248.34 and pins reachable 157.240.205.174
nslookup() { printf 'Name: www.instagram.com\nAddress: 57.144.248.34\n'; }
curl() {
    case "$*" in
        *":57.144.248.34"*) echo "0.000000"; return 28 ;;
        *":157.240.205.174"*) echo "0.055000"; return 0 ;;
        *":157.240.224.63"*) echo "0.060000"; return 0 ;;
        *) echo "0.000000"; return 28 ;;
    esac
}
PIN_LOG="$TMP/pins.log"
: > "$PIN_LOG"
dns_pin_host_owned() { printf '%s=%s\n' "$1" "$2" >> "$PIN_LOG"; }
dns_unpin_host_owned() { :; }
safe_dns_restart() { :; }
dns_fix_instagram_locked force >/dev/null
grep -Fxq 'www.instagram.com=157.240.205.174' "$PIN_LOG" || { echo "FAIL: expected reachable Meta IP 157.240.205.174, got: $(cat "$PIN_LOG")"; exit 1; }
grep -Fxq 'cdninstagram.com=157.240.224.63' "$PIN_LOG" || { echo "FAIL: expected reachable CDN IP 157.240.224.63"; exit 1; }

echo "OK: youtube_optimizations"
