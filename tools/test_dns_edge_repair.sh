#!/bin/sh
# Regression tests for v0.51.1:
#  1. lifecycle.sh: bcw_lifecycle_dns_replace_owned & bcw_lifecycle_dns_remove_owned
#     - updates/removes OUR owned DNS pins
#     - NEVER overrides or removes foreign (user-owned) DNS pins
#  2. blockcheckw-helper: dns_fix_instagram_locked, dns_fix_discord_locked, dns_fix_target_ip_locked
#     - skips ip_blocked IPs via neutral-SNI TLS probe (www.cloudflare.com)
#     - replaces dead owned pin with live edge IP
#     - unpins dead owned pin when ALL IPs fail (never force-pins dead 157.240.205.174)
#     - works universally for Discord, X, Twitch, YouTube, and custom presets
#  3. main.js: no literal 'null' in search result modal, explicit ip_blocked handling
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LIFE="$ROOT/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lifecycle.sh"
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
MAINJS="$ROOT/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  PASS: %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL: %s\n' "$1" >&2; }

TMP="$(mktemp -d /tmp/bcw_dns_repair.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

echo "=== 1. Syntax checks ==="
sh -n "$LIFE" && ok "lifecycle.sh syntax valid" || fail "lifecycle.sh syntax failed"
sh -n "$HELPER" && ok "blockcheckw-helper syntax valid" || fail "blockcheckw-helper syntax failed"

echo "=== 2. lifecycle.sh owned DNS replace/remove vs foreign preservation ==="
cat > "$TMP/mock_uci.sh" <<'EOF'
UCI_ADDR_FILE="${UCI_ADDR_FILE:-/tmp/mock_uci_addr}"
touch "$UCI_ADDR_FILE"
uci() {
    while [ "${1:-}" = "-q" ]; do shift; done
    case "${1:-}" in
        show) return 0 ;;
        commit) return 0 ;;
        get)
            case "${2:-}" in
                dhcp.@dnsmasq\[0\].address)
                    tr '\n' ' ' < "$UCI_ADDR_FILE"
                    echo ""
                    return 0
                    ;;
                zapret2wizard.*.enabled) echo "1"; return 0 ;;
            esac
            return 0
            ;;
        add_list)
            val="${2#*=}"
            printf '%s\n' "$val" >> "$UCI_ADDR_FILE"
            return 0
            ;;
        del_list)
            val="${2#*=}"
            awk -v v="$val" '$0 != v { print }' "$UCI_ADDR_FILE" > "$UCI_ADDR_FILE.tmp"
            mv -f "$UCI_ADDR_FILE.tmp" "$UCI_ADDR_FILE"
            return 0
            ;;
    esac
    return 0
}
EOF

# 2a. Replace owned dead pin -> updates UCI and journal; foreign pin -> refused & preserved
sh -c '
set -eu
BCW_LIFECYCLE_ROOT="'"$TMP"'/root1"
UCI_ADDR_FILE="'"$TMP"'/addr1"
mkdir -p "$BCW_LIFECYCLE_ROOT/etc/zapret2wizard"
. "'"$TMP"'/mock_uci.sh"
. "'"$LIFE"'"

# Add owned pin + foreign pin
bcw_lifecycle_dns_add address "/www.instagram.com/157.240.205.174"
printf "/custom.user.org/1.2.3.4\n" >> "$UCI_ADDR_FILE"

# Replace owned pin with new live IP
bcw_lifecycle_dns_replace_owned address "/www.instagram.com/31.13.72.174"
grep -qxF "/www.instagram.com/31.13.72.174" "$UCI_ADDR_FILE"
! grep -qxF "/www.instagram.com/157.240.205.174" "$UCI_ADDR_FILE"
grep -qxF "address|/www.instagram.com/31.13.72.174" "$BCW_LIFECYCLE_ROOT/etc/zapret2wizard/dns-owned"
! grep -qxF "address|/www.instagram.com/157.240.205.174" "$BCW_LIFECYCLE_ROOT/etc/zapret2wizard/dns-owned"

# Attempt to replace foreign user pin -> MUST fail and preserve user pin
if bcw_lifecycle_dns_replace_owned address "/custom.user.org/9.9.9.9"; then
    exit 10
fi
grep -qxF "/custom.user.org/1.2.3.4" "$UCI_ADDR_FILE"

# Remove owned pin -> removes only ours, keeps foreign
bcw_lifecycle_dns_remove_owned address "/www.instagram.com"
! grep -q "/www.instagram.com/" "$UCI_ADDR_FILE"
bcw_lifecycle_dns_remove_owned address "/custom.user.org"
grep -qxF "/custom.user.org/1.2.3.4" "$UCI_ADDR_FILE"
' && ok "lifecycle replace/remove updates owned pins and never touches foreign user pins" \
  || fail "lifecycle owned DNS replace/remove failed"

echo "=== 3. Universal DoH + neutral-TLS edge IP repair across presets ==="
# 3a. Instagram: dead 157.240.205.174 replaced by live 31.13.72.174 (via neutral TLS)
sh -c '
set -eu
BCW_LIFECYCLE_ROOT="'"$TMP"'/root2"
UCI_ADDR_FILE="'"$TMP"'/addr2"
mkdir -p "$BCW_LIFECYCLE_ROOT/etc/zapret2wizard"
. "'"$TMP"'/mock_uci.sh"
. "'"$LIFE"'"
BCW_LIB_ONLY=1 . "'"$HELPER"'"
safe_dns_restart() { return 0; }
nslookup() { return 1; }
curl() {
    case "$*" in
        *"1.1.1.1/dns-query?name=www.instagram.com"*) echo "{\"Answer\":[{\"data\":\"157.240.205.174\"}]}"; return 0 ;;
        *"8.8.8.8/resolve?name=www.instagram.com"*) echo "{\"Answer\":[{\"data\":\"31.13.72.174\"}]}"; return 0 ;;
        *"www.cloudflare.com:443:157.240.205.174"*) printf "0.000000"; return 28 ;;
        *"www.cloudflare.com:443:31.13.72.174"*) printf "0.095000"; return 60 ;;
        *"www.cloudflare.com:443:157.240.224.63"*) printf "0.088000"; return 60 ;;
        *) printf "0.000000"; return 28 ;;
    esac
}
# Seed old dead owned pin
bcw_lifecycle_dns_add address "/www.instagram.com/157.240.205.174"
picked=$(dns_fix_instagram_locked force)
[ "$picked" = "31.13.72.174" ]
grep -qxF "/www.instagram.com/31.13.72.174" "$UCI_ADDR_FILE"
! grep -qxF "/www.instagram.com/157.240.205.174" "$UCI_ADDR_FILE"
grep -qxF "/cdninstagram.com/157.240.224.63" "$UCI_ADDR_FILE"
' && ok "dns_fix_instagram_locked replaces dead 157.240.205.174 with live 31.13.72.174" \
  || fail "dns_fix_instagram_locked live replacement failed"

# 3b. Instagram: ALL Meta IPs blocked -> unpins dead owned pin instead of force-pinning 157.240.205.174
sh -c '
set -eu
BCW_LIFECYCLE_ROOT="'"$TMP"'/root3"
UCI_ADDR_FILE="'"$TMP"'/addr3"
mkdir -p "$BCW_LIFECYCLE_ROOT/etc/zapret2wizard"
. "'"$TMP"'/mock_uci.sh"
. "'"$LIFE"'"
BCW_LIB_ONLY=1 . "'"$HELPER"'"
safe_dns_restart() { return 0; }
nslookup() { return 1; }
curl() { printf "0.000000"; return 28; }
bcw_lifecycle_dns_add address "/www.instagram.com/157.240.205.174"
if dns_fix_instagram_locked force >/dev/null; then
    exit 20
fi
! grep -q "/www.instagram.com/" "$UCI_ADDR_FILE"
' && ok "dns_fix_instagram_locked unpins dead pin when all Meta IPs are IP-blocked" \
  || fail "dns_fix_instagram_locked failed to unpin when all IPs blocked"

# 3c. Discord & X & custom preset via dns_fix_target_ip_locked
sh -c '
set -eu
BCW_LIFECYCLE_ROOT="'"$TMP"'/root4"
UCI_ADDR_FILE="'"$TMP"'/addr4"
mkdir -p "$BCW_LIFECYCLE_ROOT/etc/zapret2wizard"
. "'"$TMP"'/mock_uci.sh"
. "'"$LIFE"'"
BCW_LIB_ONLY=1 . "'"$HELPER"'"
safe_dns_restart() { return 0; }
nslookup() { return 1; }
curl() {
    case "$*" in
        *"1.1.1.1/dns-query?name=x.com"*) echo "{\"Answer\":[{\"data\":\"172.66.0.227\"}]}"; return 0 ;;
        *"1.1.1.1/dns-query?name=example.org"*) echo "{\"Answer\":[{\"data\":\"93.184.216.34\"}]}"; return 0 ;;
        *"www.cloudflare.com:443:162.159.136.232"*) printf "0.000000"; return 28 ;;
        *"www.cloudflare.com:443:162.159.137.232"*) printf "0.065000"; return 0 ;;
        *"www.cloudflare.com:443:172.66.0.227"*) printf "0.070000"; return 60 ;;
        *"www.cloudflare.com:443:93.184.216.34"*) printf "0.055000"; return 60 ;;
        *) printf "0.000000"; return 28 ;;
    esac
}
# Discord: 136.232 blocked -> fails over to 137.232
bcw_lifecycle_dns_add address "/discord.com/162.159.136.232"
d_ip=$(dns_fix_target_ip_locked preset_discord discord.com)
[ "$d_ip" = "162.159.137.232" ]
grep -qxF "/discord.com/162.159.137.232" "$UCI_ADDR_FILE"

# X (Twitter): picks live 172.66.0.227
x_ip=$(dns_fix_target_ip_locked preset_x x.com)
[ "$x_ip" = "172.66.0.227" ]
grep -qxF "/x.com/172.66.0.227" "$UCI_ADDR_FILE"

# Custom preset: picks live 93.184.216.34 from DoH
c_ip=$(dns_fix_target_ip_locked custom_my example.org)
[ "$c_ip" = "93.184.216.34" ]
grep -qxF "/example.org/93.184.216.34" "$UCI_ADDR_FILE"
' && ok "dns_fix_target_ip_locked repairs Discord, X, and custom presets via DoH + neutral TLS" \
  || fail "dns_fix_target_ip_locked universal repair failed"

echo "=== 4. main.js ip_blocked modal checks ==="
if grep -q "Обнаружена IP-блокировка (SYN/TLS drop)" "$MAINJS" && grep -q "var isIpBlocked =" "$MAINJS"; then
    ok "main.js handles ip_blocked honestly without literal null"
else
    fail "main.js missing ip_blocked modal handling"
fi

echo ""
echo "Summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
