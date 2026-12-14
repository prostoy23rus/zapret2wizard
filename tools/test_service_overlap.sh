#!/bin/sh
# Unit tests for Third-Party Service Overlap detector (service_overlap.lua + helper + UI).
#   sh tools/test_service_overlap.sh
set -u

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
OV_LUA="$ROOT/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/service_overlap.lua"
MAIN_JS="$ROOT/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"

[ -f "$HELPER" ] || { echo "FAIL: helper not found"; exit 1; }
[ -f "$OV_LUA" ] || { echo "FAIL: service_overlap.lua not found"; exit 1; }
[ -f "$MAIN_JS" ] || { echo "FAIL: main.js not found"; exit 1; }

LUA_BIN=""
for b in lua5.1 lua luajit; do
    if command -v "$b" >/dev/null 2>&1; then LUA_BIN=$(command -v "$b"); break; fi
done
[ -n "$LUA_BIN" ] || { echo "FAIL: lua not found"; exit 1; }

TMP=$(mktemp -d /tmp/bcw_overlap_test.XXXXXX)
trap 'rm -rf "$TMP"' EXIT

# ------------------------------------------------------------------
# 1. dnsmasq parser: captures foreign nftset/ipset/address, ignores our own
# ------------------------------------------------------------------
cat > "$TMP/dnsmasq.conf" <<'EOF'
# comment
nftset=/googleapis.com/gstatic.com/4#inet#podkop#podkop_domains
ipset=/discord.com/pbr_wg0_4_dst_ip_user
address=/scontent.cdninstagram.com/0.0.0.0
nftset=/youtube.com/4#inet#zapret2wizard#zapret
EOF

dns_json=$("$LUA_BIN" "$OV_LUA" dnsmasq "$TMP/dnsmasq.conf")
echo "dnsmasq rules: $dns_json"
echo "$dns_json" | grep -q '"domain":"googleapis.com"' || { echo "FAIL: missing googleapis.com"; exit 1; }
echo "$dns_json" | grep -q '"service":"Podkop"' || { echo "FAIL: missing Podkop service"; exit 1; }
echo "$dns_json" | grep -q '"domain":"discord.com"' || { echo "FAIL: missing discord.com"; exit 1; }
echo "$dns_json" | grep -q '"domain":"scontent.cdninstagram.com"' || { echo "FAIL: missing sinkhole domain"; exit 1; }
echo "$dns_json" | grep -q 'zapret2wizard' && { echo "FAIL: own table zapret2wizard must be ignored"; exit 1; }

# ------------------------------------------------------------------
# 2. Full analyze TSV: partial_conflict, full_tunnel, dns_issue, clean, fakeip
# ------------------------------------------------------------------
cat > "$TMP/podkop.uci" <<'EOF'
config section 'main'
    list community_lists 'google'
    option proxy_string 'vless://example'
EOF

cat > "$TMP/input.tsv" <<EOF
WAN|eth1
SERVICE|Podkop|proxy|nft inet podkop
SERVICE|sing-box|proxy|процесс
SERVICE|AdGuardHome|dns|процесс
DNSMASQ_FILE|$TMP/dnsmasq.conf
PROXY_CFG|Podkop|$TMP/podkop.uci
PRESET|preset_youtube|YouTube|1
PROBE|preset_youtube|www.youtube.com|142.251.150.4|eth1|200|68|152||
PROBE|preset_youtube|youtubei.googleapis.com|172.217.119.4|eth1|200|12|235|RU|DE
PROBE|preset_youtube|jnn-pa.googleapis.com|172.217.114.4|eth1|404|14|420||
PROBE|preset_youtube|i.ytimg.com|142.251.144.6|eth1|404|75|165||
PRESET|preset_discord|Discord|1
PROBE|preset_discord|discord.com|162.159.135.232|singtun0|200|45|110||
PROBE|preset_discord|gateway.discord.gg|162.159.136.234|singtun0|404|48|115||
PRESET|preset_instagram|Instagram|1
PROBE|preset_instagram|www.instagram.com|157.240.205.174|eth1|200|60|140||
PROBE|preset_instagram|scontent.cdninstagram.com|0.0.0.0||000|0|0||
PRESET|preset_twitch|Twitch|1
PROBE|preset_twitch|www.twitch.tv|151.101.2.167|eth1|200|40|95||
PRESET|preset_x|X (Twitter)|1
PROBE|preset_x|x.com|198.18.0.42|eth1|000|0|0||
EOF

out_json=$("$LUA_BIN" "$OV_LUA" analyze "$TMP/input.tsv")
echo "analyze json: $out_json"

if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$out_json" | python3 -c '
import json, sys
d = json.load(sys.stdin)
assert d["ok"] is True
sm = d["summary"]
assert sm["conflicts"] == 1, sm
assert sm["dns_issues"] == 1, sm
assert sm["full_tunnel"] == 2, sm  # Discord (singtun0) + X (fakeip)
assert sm["clean"] == 1, sm
by_id = {p["id"]: p for p in d["presets"]}
yt = by_id["preset_youtube"]
assert yt["status"] == "partial_conflict", yt
assert yt["proxy_count"] == 2 and yt["direct_count"] == 2, yt
assert "youtubei.googleapis.com" in yt["exclude_domains"], yt["exclude_domains"]
assert "jnn-pa.googleapis.com" in yt["exclude_domains"], yt["exclude_domains"]
assert "DE" in yt["advice"] and "RU" in yt["advice"], yt["advice"]
dc = by_id["preset_discord"]
assert dc["status"] == "full_tunnel", dc
ig = by_id["preset_instagram"]
assert ig["status"] == "dns_issue", ig
tw = by_id["preset_twitch"]
assert tw["status"] == "clean", tw
xx = by_id["preset_x"]
assert xx["domains"][0]["status"] == "fakeip", xx
print("PYTHON_ASSERT_OK")
' || { echo "FAIL: python validation failed"; exit 1; }
else
    echo "$out_json" | grep -q '"status":"partial_conflict"' || { echo "FAIL: partial_conflict"; exit 1; }
    echo "$out_json" | grep -q '"status":"full_tunnel"' || { echo "FAIL: full_tunnel"; exit 1; }
    echo "$out_json" | grep -q '"status":"dns_issue"' || { echo "FAIL: dns_issue"; exit 1; }
    echo "$out_json" | grep -q '"status":"clean"' || { echo "FAIL: clean"; exit 1; }
fi

# ------------------------------------------------------------------
# 3. End-to-end helper cmd_service_overlap_audit with stubbed router tools
# ------------------------------------------------------------------
BCW_LIB_ONLY=1
. "$HELPER"

export BCW_OVERLAP_MODULE="$OV_LUA"
export BCW_OVERLAP_CACHE="$TMP/overlap_cache.json"
lua() { "$LUA_BIN" "$@"; }
uci() {
    if [ "$1" = "-q" ]; then shift; fi
    if [ "$1" = "get" ] && [ "$2" = "zapret2wizard.BlockcheckW_YouTube.enabled" ]; then echo 1; return 0; fi
    return 1
}
ip() {
    case "$*" in
        *"route show default"*) echo "default via 100.96.0.1 dev eth1" ;;
        *"route get 172.217.119.4"*) echo "172.217.119.4 via 100.96.0.1 dev eth1 src 37.78.194.157" ;;
        *"route get "*) echo "142.251.150.4 via 100.96.0.1 dev eth1 src 37.78.194.157" ;;
        *"link show up"*) echo "2: eth1: <BROADCAST,UP>" ;;
    esac
}
nft() { echo "table inet podkop"; }
nslookup() {
    case "$1" in
        youtubei.googleapis.com) printf 'Name: %s\nAddress: 172.217.119.4\n' "$1" ;;
        *) printf 'Name: %s\nAddress: 142.251.150.4\n' "$1" ;;
    esac
}
curl() {
    case "$*" in
        *"youtubei.googleapis.com"*) echo "405|0.011|0.240" ;;
        *) echo "200|0.070|0.155" ;;
    esac
}
cmd_yt_geo_check() { echo '{"ok":true,"web_gl":"RU","api_gl":"DE","mismatch":true}'; }

e2e=$(cmd_service_overlap_audit)
echo "e2e overlap: $e2e"
echo "$e2e" | grep -q '"status":"partial_conflict"' || { echo "FAIL: e2e partial_conflict"; exit 1; }
echo "$e2e" | grep -q '"name":"Podkop"' || { echo "FAIL: e2e Podkop detection"; exit 1; }

# Cached-only read must hit the saved JSON without running probes
cached=$(cmd_service_overlap_audit --cached-only)
echo "$cached" | grep -q '"status":"partial_conflict"' || { echo "FAIL: cached-only read"; exit 1; }

# ------------------------------------------------------------------
# 4. UI wiring check in main.js
# ------------------------------------------------------------------
grep -q 'bcw-overlap-card' "$MAIN_JS" || { echo "FAIL: missing bcw-overlap-card in main.js"; exit 1; }
grep -q 'service_overlap_audit' "$MAIN_JS" || { echo "FAIL: missing service_overlap_audit in main.js"; exit 1; }
grep -q 'summaryOverlapBadgeEl' "$MAIN_JS" || { echo "FAIL: missing summaryOverlapBadgeEl in main.js"; exit 1; }
grep -q 'domain_suffix' "$MAIN_JS" || { echo "FAIL: missing sing-box JSON export in main.js"; exit 1; }

echo "OK: service_overlap"
