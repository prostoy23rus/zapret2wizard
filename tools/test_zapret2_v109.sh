#!/bin/sh
# Regression tests for v0.51.0 (zapret2 v1.0.9 engine upgrade & techniques):
#  1. Bundled nfqws2 v1.0.9 + lua/*.lua (wssize_fixer, check_http_reply, dry-run -#hs1 & !/^ hostlists)
#  2. init.d/zapret2wizard auto-keepalive nft rule when wssize_fixer is active vs default 1-25 packets
#  3. blockcheckw-helper _hl_collect / _hl_entry_valid (! and ^ prefixes) + _hl_valid rejects !
#  4. circular-builder.lua preserves --payload=all for wssize_fixer
#  5. evolve.lua ranks wssize_fixer above plain wssize on YouTube
#  6. main.js wiring for !/^ prefixes and probe filtering
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENG_DIR="$ROOT/openwrt/engine"
LUA_DIR="$ROOT/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lua"
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
BUILDER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/circular-builder.lua"
EVOLVE="$ROOT/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua"
INITD="$ROOT/openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard"
UCI2CFG="$ROOT/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/uci2config"
MAINJS="$ROOT/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  PASS: %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL: %s\n' "$1" >&2; }

TMP="$(mktemp -d /tmp/bcw_z2_v109.XXXXXX)"
chmod 755 "$TMP"
trap 'rm -rf "$TMP"' EXIT

echo "=== 1. Bundled zapret2 v1.0.9 binaries & Lua ==="
for arch in arm arm64 mips mips64 mipsel ppc riscv64 x86_64; do
    if [ -s "$ENG_DIR/nfqws2-linux-$arch" ]; then
        ok "binary present: nfqws2-linux-$arch"
    else
        fail "missing binary: nfqws2-linux-$arch"
    fi
done

for l in "$LUA_DIR"/*.lua; do
    if luac -p "$l" 2>/dev/null; then
        ok "luac -p OK: $(basename "$l")"
    else
        fail "luac -p failed: $(basename "$l")"
    fi
done

if grep -q "function wssize_fixer(" "$LUA_DIR/zapret-antidpi.lua"; then
    ok "zapret-antidpi.lua includes wssize_fixer (v1.0.9)"
else
    fail "zapret-antidpi.lua missing wssize_fixer"
fi

if grep -q "check_http_reply" "$LUA_DIR/zapret-auto.lua"; then
    ok "zapret-auto.lua includes check_http_reply (v1.0.9)"
else
    fail "zapret-auto.lua missing check_http_reply"
fi

# Run native x86_64 dry-run when on x86_64 Linux
if [ "$(uname -m)" = "x86_64" ] && [ -x "$ENG_DIR/nfqws2-linux-x86_64" ]; then
    VER_OUT="$("$ENG_DIR/nfqws2-linux-x86_64" --version 2>&1 || true)"
    case "$VER_OUT" in
        *"v1.0.9"*) ok "nfqws2-linux-x86_64 reports v1.0.9" ;;
        *) fail "nfqws2-linux-x86_64 unexpected version: $VER_OUT" ;;
    esac

    cat > "$TMP/hl.txt" <<'EOF'
googleapis.com
!youtubei.googleapis.com
^youtube.com
!^strict.example.com
EOF
    chmod 644 "$TMP/hl.txt"

    if "$ENG_DIR/nfqws2-linux-x86_64" --dry-run --qnum=300 \
        --lua-init="@$LUA_DIR/zapret-lib.lua" \
        --lua-init="@$LUA_DIR/zapret-antidpi.lua" \
        --lua-init="@$LUA_DIR/zapret-auto.lua" \
        --lua-init="@$LUA_DIR/zapret-wizard-dpi.lua" \
        --filter-tcp=443 --hostlist="$TMP/hl.txt" \
        --payload=all --lua-desync=wssize_fixer:wsize=1:scale=6 \
        --payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 \
        --lua-desync=fake:blob=hs1:tcp_seq=-#hs1:badsum:repeats=2 \
        --lua-desync=multidisorder:pos=1,midsld >/dev/null 2>&1; then
        ok "nfqws2 v1.0.9 dry-run accepts wssize_fixer + -#hs1 + !/^ hostlist"
    else
        fail "nfqws2 v1.0.9 dry-run failed for wssize_fixer + -#hs1 + !/^ hostlist"
    fi

    WARN_OUT="$("$ENG_DIR/nfqws2-linux-x86_64" --dry-run --qnum=300 \
        --lua-init="@$LUA_DIR/zapret-lib.lua" \
        --lua-init="@$LUA_DIR/zapret-antidpi.lua" \
        --lua-desync=multisplit:pos=1 \
        --new --filter-tcp=443 --lua-desync=multisplit:pos=1 2>&1 || true)"
    case "$WARN_OUT" in
        *[Ww][Aa][Rr][Nn][Ii][Nn][Gg]*|*unreachable*)
            ok "nfqws2 v1.0.9 reports unreachable profile warning"
            ;;
        *)
            fail "nfqws2 v1.0.9 did not warn on unreachable profile: $WARN_OUT"
            ;;
    esac
fi

echo "=== 2. init.d/zapret2wizard wssize_fixer auto-keepalive nft rule ==="
awk '
/^apply_nft_firewall\(\)/ { p=1 }
/^start_fw\(\)/ { p=0 }
p { print }
' "$INITD" > "$TMP/apply_nft.sh"

# Case A: without wssize_fixer -> standard ct original packets 1-25
cat > "$TMP/cfg_plain" <<'EOF'
NFQWS2_OPT="--filter-tcp=443 --lua-desync=multidisorder:pos=1,midsld"
EOF
sh -c '
CONFIG_FILE="'"$TMP"'/cfg_plain"
WAN_IFACE="eth1"; WAN6_IFACE=""; LAN_IFACE="br-lan"
detect_interfaces() { :; }
logger() { :; }
uci() { echo "0"; }
nft() {
    if [ "${1:-}" = "-f" ]; then cat > "'"$TMP"'/nft_plain.txt"; return 0; fi
    return 0
}
. "'"$TMP"'/apply_nft.sh"
apply_nft_firewall
'
if grep -q 'tcp dport { 80, 443, 853, 1024-65535 } ct original packets 1-25' "$TMP/nft_plain.txt" \
   && ! grep -q 'wssize_fixer keepalive' "$TMP/nft_plain.txt"; then
    ok "init.d uses standard 1-25 packet cap when wssize_fixer is absent"
else
    fail "init.d plain nft rules unexpected"
fi

# Case B: with wssize_fixer -> TCP 443 without 1-25 packet cap (port 80 remains capped)
cat > "$TMP/cfg_fixer" <<'EOF'
NFQWS2_OPT="--filter-tcp=443 --lua-desync=wssize_fixer:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"
EOF
sh -c '
CONFIG_FILE="'"$TMP"'/cfg_fixer"
WAN_IFACE="eth1"; WAN6_IFACE=""; LAN_IFACE="br-lan"
detect_interfaces() { :; }
logger() { :; }
uci() { echo "0"; }
nft() {
    if [ "${1:-}" = "-f" ]; then cat > "'"$TMP"'/nft_fixer.txt"; return 0; fi
    return 0
}
. "'"$TMP"'/apply_nft.sh"
apply_nft_firewall
'
if grep -q 'tcp dport 443 meta mark set .* comment "wssize_fixer keepalive"' "$TMP/nft_fixer.txt" \
   && grep -q 'tcp dport { 80, 853, 1024-65535 } ct original packets 1-25' "$TMP/nft_fixer.txt"; then
    ok "init.d enables TCP 443 keepalive when wssize_fixer is configured"
else
    fail "init.d wssize_fixer nft rules unexpected: $(cat "$TMP/nft_fixer.txt")"
fi

echo "=== 3. Hostlist ! and ^ prefixes in blockcheckw-helper ==="
BCW_LIB_ONLY=1 . "$HELPER"
tmp="$TMP/hl_out"; : > "$tmp"; written=0; skipped=0
_hl_collect <<'EOF'
googleapis.com
!youtubei.googleapis.com
^youtube.com
!^exact-exc.example.com
^!exact-exc2.example.com
!!invalid.example.com
^^invalid2.example.com
!bad..domain
EOF
if grep -qxF -e 'googleapis.com' "$tmp" \
   && grep -qxF -e '!youtubei.googleapis.com' "$tmp" \
   && grep -qxF -e '^youtube.com' "$tmp" \
   && grep -qxF -e '!^exact-exc.example.com' "$tmp" \
   && grep -qxF -e '^!exact-exc2.example.com' "$tmp" \
   && ! grep -q 'invalid' "$tmp" \
   && ! grep -q 'bad..domain' "$tmp" \
   && [ "$written" = "5" ] && [ "$skipped" = "3" ]; then
    ok "_hl_collect accepts !, ^, !^, ^! and rejects duplicate/malformed entries"
else
    fail "_hl_collect output unexpected (written=$written skipped=$skipped): $(cat "$tmp")"
fi

if ! _hl_valid '!youtubei.googleapis.com' && _hl_valid 'youtube.com'; then
    ok "_hl_valid still rejects ! prefix (keeps probe_domain safe)"
else
    fail "_hl_valid should reject ! prefix"
fi

echo "=== 4. circular-builder.lua + evolve.lua + uci2config + main.js ==="
cat > "$TMP/circ_in.txt" <<'EOF'
--lua-desync=wssize_fixer:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld
--payload=tls_client_hello --lua-desync=tls_client_hello_clone:blob=hs1 --lua-desync=fake:blob=hs1:tcp_seq=-#hs1:badsum:repeats=2
EOF
CIRC_OUT="$(lua "$BUILDER" "$TMP/circ_in.txt" 3 20 2 loop tls_client_hello preset_youtube 3 exact)"
case "$CIRC_OUT" in
    *"--out-range=a"*"--payload=all"*"--lua-desync=wssize_fixer:wsize=1:scale=6:strategy=1"*"tcp_seq=-#hs1"*"strategy=2"*)
        case "$CIRC_OUT" in
            *"--out-range=-s34228"*) fail "circular-builder.lua must not cap out-range when wssize_fixer is present: $CIRC_OUT" ;;
            *) ok "circular-builder.lua uses --out-range=a and preserves --payload=all on wssize_fixer and -#hs1 on clone" ;;
        esac
        ;;
    *)
        fail "circular-builder.lua output unexpected: $CIRC_OUT"
        ;;
esac

if grep -q 'wssize_fixer' "$EVOLVE" && grep -q 'tcp_seq=-#hs1' "$EVOLVE"; then
    ok "evolve.lua includes wssize_fixer bonus and -#hs1 clone mutations"
else
    fail "evolve.lua missing wssize_fixer or -#hs1"
fi

if grep -q 'nfqws2 --dry-run' "$UCI2CFG"; then
    ok "uci2config --check runs nfqws2 --dry-run profile check"
else
    fail "uci2config missing --dry-run profile check"
fi

if grep -q 'Поддерживаются префиксы zapret2: !sub.domain.com' "$MAINJS" \
   && grep -q 'replace(/\^\[!\^\]' "$MAINJS" 2>/dev/null || grep -q "replace(/^\[\!\^\]" "$MAINJS"; then
    ok "main.js supports ! and ^ hostlist prefixes with UI hint"
else
    fail "main.js missing !/^ hostlist prefix handling"
fi

echo ""
echo "Summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
