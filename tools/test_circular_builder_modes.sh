#!/bin/sh
# Regression tests for v0.50.9:
#  1. circular-builder.lua exact mode vs orthogonal mode + --payload=all preservation
#  2. blockcheckw-helper cmd_circular_build JSON preview (nld=3 YouTube / nld=2 others, rotor/loop/final, <2 error)
#  3. blockcheckw-helper cmd_apply_all --mode circular (early-stop at 3 distinct families + fallback to single winner)
#  4. LuCI main.js wiring (Circular Constructor, removed compare/Pul't dropdown, XHR abort retry)
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
BUILDER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/circular-builder.lua"
MAINJS="$ROOT/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  PASS: %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL: %s\n' "$1" >&2; }

TMP="$(mktemp -d /tmp/bcw_circ_test.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

echo "=== 1. Syntax checks ==="
if luac -p "$BUILDER" 2>/dev/null; then
    ok "circular-builder.lua syntax valid"
else
    fail "circular-builder.lua syntax error"
fi
if sh -n "$HELPER" 2>/dev/null; then
    ok "blockcheckw-helper POSIX sh -n valid"
else
    fail "blockcheckw-helper POSIX sh -n failed"
fi

echo "=== 2. circular-builder.lua exact mode & --payload=all ==="
cat > "$TMP/in_exact.txt" <<'EOF'
--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000
--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:badsum --lua-desync=multidisorder:pos=1,midsld
--payload=tls_client_hello --lua-desync=hostfakesplit:host=ya.ru:tcp_ts=-600000
EOF

OUT_EXACT="$(lua "$BUILDER" "$TMP/in_exact.txt" 3 20 3 loop tls_client_hello preset_youtube 3 exact)"
case "$OUT_EXACT" in
    *"circular:fails=3:time=20"*"hostfakesplit:host=vk.com"*"strategy=1"*"--payload=all"*"data_phase_shield"*"strategy=2"*"hostfakesplit:host=ya.ru"*"strategy=3"*)
        ok "exact mode preserves user order, duplicate family when explicit, and --payload=all on slot 2"
        ;;
    *)
        fail "exact mode unexpected output: $OUT_EXACT"
        ;;
esac
case "$OUT_EXACT" in
    *"nld=3"*)
        ok "exact mode passes nld=3 for YouTube"
        ;;
    *)
        fail "exact mode missing nld=3: $OUT_EXACT"
        ;;
esac

OUT_ORTHO="$(lua "$BUILDER" "$TMP/in_exact.txt" 3 20 3 loop tls_client_hello preset_youtube 3)"
case "$OUT_ORTHO" in
    *"strategy=1"*"strategy=2"*)
        ok "orthogonal mode builds multi-slot script"
        ;;
    *)
        fail "orthogonal mode failed: $OUT_ORTHO"
        ;;
esac

echo "=== 3. cmd_circular_build JSON preview ==="
awk '
/^cmd_circular_build\(\)/ { p=1 }
p { print }
p && /^}$/ { p=0 }
' "$HELPER" > "$TMP/cmd_circular_build.sh"

# Test YouTube 3-slot exact
JSON_YT="$(BCW_CIRCULAR_BUILDER="$BUILDER" sh -c '
. "'"$TMP/cmd_circular_build.sh"'"
cmd_circular_build --target preset_youtube --fails 3 --maxtime 20 --mode loop --count 3 --exact \
    --strat "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:badsum --lua-desync=multidisorder:pos=1,midsld" \
    --strat "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000" \
    --strat "--payload=tls_client_hello --lua-desync=fakeddisorder:pos=midsld:tcp_md5"
')"
case "$JSON_YT" in
    *'"ok":true'*'"success":true'*'"slots":3'*'"mode":"loop"'*'"nld":3'*'"wizard_shield"'*'"hostfake"'*'"tcp_md5"'*'"script":'*'"args":'*)
        ok "cmd_circular_build returns valid YouTube 3-slot JSON with ok+success+script+args"
        ;;
    *)
        fail "cmd_circular_build YouTube JSON unexpected: $JSON_YT"
        ;;
esac

# Test Instagram rotor mode (nld=2, fails=1, rotor enforces time=30:retrans=2)
JSON_IG="$(BCW_CIRCULAR_BUILDER="$BUILDER" sh -c '
. "'"$TMP/cmd_circular_build.sh"'"
cmd_circular_build --target preset_instagram --fails 1 --maxtime 30 --mode rotor --count 2 --exact \
    --strat "--payload=tls_client_hello --lua-desync=multisplit:pos=1,midsld" \
    --strat "--payload=tls_client_hello --lua-desync=fakeddisorder:pos=midsld:tcp_md5"
')"
case "$JSON_IG" in
    *'"ok":true'*'"slots":2'*'"fails":1'*'"mode":"rotor"'*'"nld":2'*'circular:fails=1:time=30:retrans=2'*)
        ok "cmd_circular_build rotor mode works with nld=2, fails=1, time=30:retrans=2"
        ;;
    *)
        fail "cmd_circular_build rotor JSON unexpected: $JSON_IG"
        ;;
esac

# Test < 2 strategies error
JSON_ERR="$(BCW_CIRCULAR_BUILDER="$BUILDER" sh -c '
. "'"$TMP/cmd_circular_build.sh"'"
cmd_circular_build --target preset_youtube --strat "--payload=tls_client_hello --lua-desync=multisplit:pos=1" || true
')"
case "$JSON_ERR" in
    *'"ok":false'*'"success":false'*'"error":'*)
        ok "cmd_circular_build rejects <2 strategies cleanly"
        ;;
    *)
        fail "cmd_circular_build <2 error unexpected: $JSON_ERR"
        ;;
esac

echo "=== 4. cmd_apply_all --mode circular (early-stop + fallback) ==="
# Extract helper functions needed by cmd_apply_all
awk '
/^_apply_all_paths_init\(\)/,/^cmd_circular_build\(\)/ {
    if ($0 ~ /^cmd_circular_build\(\)/) exit
    print
}
' "$HELPER" > "$TMP/apply_all_funcs.sh"

cat > "$TMP/scan_results.json" <<'EOF'
{
  "strategies": [
    {"args": "--payload=all --lua-desync=data_phase_shield:wsize=1:scale=6:data_pkts=4:split=2:badsum --lua-desync=multidisorder:pos=1,midsld"},
    {"args": "--payload=tls_client_hello --lua-desync=hostfakesplit:host=vk.com:tcp_ts=-600000"},
    {"args": "--payload=tls_client_hello --lua-desync=fakeddisorder:pos=midsld:tcp_md5"},
    {"args": "--payload=tls_client_hello --lua-desync=multisplit:pos=1,midsld:seqovl=1"},
    {"args": "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld"}
  ]
}
EOF

mkdir -p "$TMP/lua_shim/luci"
cat > "$TMP/lua_shim/luci/jsonc.lua" <<'EOF'
local dk = require("dkjson")
return {
    parse = function(s) local v = dk.decode(s); return v end,
    stringify = function(v) return dk.encode(v) end
}
EOF

# 4a. Circular succeeds after 3 distinct families (must NOT test 4th/5th candidate!)
RUN_A="$TMP/run_a"
mkdir -p "$RUN_A/cfg" "$RUN_A/ops" "$RUN_A/state"
: > "$RUN_A/cfg/zapret2wizard"
LUA_PATH="$TMP/lua_shim/?.lua;;" BCW_CIRCULAR_BUILDER="$BUILDER" \
BCW_APPLYALL_STATE="$RUN_A/ops/state.json" \
BCW_APPLYALL_STOP="$RUN_A/ops/stop" \
BCW_APPLYALL_LOG="$RUN_A/ops/log.jsonl" \
BCW_APPLYALL_RUNLOG="$RUN_A/ops/run.log" \
BCW_APPLYALL_TIMEOUT=5 \
BCW_CFG_DIR="$RUN_A/cfg" \
BCW_STRATEGY_MEMORY_FILE="$RUN_A/mem.json" \
sh -c '
LOG_FILE="'"$RUN_A"'/main.log"
STATE_DIR="'"$RUN_A"'/state"
APPLY_ALL_FINAL=""
BCW_APPLYALL_ID="applyall_testA"
scan_busy() { return 1; }
cmd_results() { cat "'"$TMP"'/scan_results.json"; }
_strategy_pkg() { echo "zapret2wizard"; }
_strategy_section() { echo "BlockcheckW_YouTube"; }
target_domain() { echo "www.youtube.com"; }
_svc_running() { return 0; }
mem() { return 0; }
domain_ip() { echo "1.2.3.4"; }
uci() { echo ""; }
cmd_rollback() { return 0; }
bcw_apply_accepted() {
    case "$1" in *"\"all_ok\":true"*) return 0 ;; *) return 1 ;; esac
}
cmd_stability() { printf "{\"ok\":3,\"total\":3}\n"; }
cmd_test() { printf "{\"time_sec\":\"0.35\"}\n"; }
. "'"$TMP"'/apply_all_funcs.sh"
_apply_all_paths_init() {
    APPLY_ALL_CFG_DIR="'"$RUN_A"'/cfg"
    APPLY_ALL_ORIG="'"$RUN_A"'/ops/orig.cfg"
    APPLY_ALL_STATE_FLAG="'"$RUN_A"'/ops/running.flag"
    APPLY_ALL_LOCK_DIR="'"$RUN_A"'/ops/lock"
    APPLY_ALL_CUR_FILE="'"$RUN_A"'/ops/cur"
    APPLY_ALL_LAST_ID_FILE="'"$RUN_A"'/ops/last_id"
}
_apply_all_run_apply() {
    local _to="$1" _t="$2" _c="$3" _o="$4" _r="$5"
    printf "%s\n" "$_c" >> "'"$RUN_A"'/applied.log"
    printf "{\"success\":true,\"all_ok\":true,\"size_bytes\":65536,\"time_sec\":\"0.35\"}\n" > "$_o"
    echo 0 > "$_r"
    return 0
}
cmd_apply_all --target preset_youtube --mode circular --limit 5
'

CALLS_A="$(wc -l < "$RUN_A/applied.log" | tr -d ' ')"
LAST_CALL_A="$(tail -n 1 "$RUN_A/applied.log")"
STATE_A="$(cat "$RUN_A/ops/state.json")"
if [ "$CALLS_A" = "4" ]; then
    ok "apply_all --mode circular stopped early at 3 families + 1 circular apply (4 calls total, skipped #4/#5)"
else
    fail "apply_all --mode circular expected 4 apply calls, got $CALLS_A"
fi
case "$LAST_CALL_A" in
    *"--lua-desync=circular:fails=3:time=20"*"strategy=1"*"strategy=2"*"strategy=3"*)
        ok "apply_all --mode circular applied 3-slot Circular chain"
        ;;
    *)
        fail "apply_all --mode circular last call not 3-slot circular: $LAST_CALL_A"
        ;;
esac
case "$STATE_A" in
    *"result=applied"*"best_fam=circular"*|*"best_fam=circular"*"result=applied"*)
        ok "apply_all --mode circular recorded result=applied & best_fam=circular"
        ;;
    *)
        fail "apply_all --mode circular state unexpected: $STATE_A"
        ;;
esac

# 4b. Circular fails verification -> must fall back to best single winner!
RUN_B="$TMP/run_b"
mkdir -p "$RUN_B/cfg" "$RUN_B/ops" "$RUN_B/state"
: > "$RUN_B/cfg/zapret2wizard"
LUA_PATH="$TMP/lua_shim/?.lua;;" BCW_CIRCULAR_BUILDER="$BUILDER" \
BCW_APPLYALL_STATE="$RUN_B/ops/state.json" \
BCW_APPLYALL_STOP="$RUN_B/ops/stop" \
BCW_APPLYALL_LOG="$RUN_B/ops/log.jsonl" \
BCW_APPLYALL_RUNLOG="$RUN_B/ops/run.log" \
BCW_APPLYALL_TIMEOUT=5 \
BCW_CFG_DIR="$RUN_B/cfg" \
BCW_STRATEGY_MEMORY_FILE="$RUN_B/mem.json" \
sh -c '
LOG_FILE="'"$RUN_B"'/main.log"
STATE_DIR="'"$RUN_B"'/state"
APPLY_ALL_FINAL=""
BCW_APPLYALL_ID="applyall_testB"
scan_busy() { return 1; }
cmd_results() { cat "'"$TMP"'/scan_results.json"; }
_strategy_pkg() { echo "zapret2wizard"; }
_strategy_section() { echo "BlockcheckW_YouTube"; }
target_domain() { echo "www.youtube.com"; }
_svc_running() { return 0; }
mem() { return 0; }
domain_ip() { echo "1.2.3.4"; }
uci() { echo ""; }
cmd_rollback() { return 0; }
bcw_apply_accepted() {
    case "$1" in *"\"all_ok\":true"*) return 0 ;; *) return 1 ;; esac
}
cmd_stability() { printf "{\"ok\":3,\"total\":3}\n"; }
cmd_test() { printf "{\"time_sec\":\"0.28\"}\n"; }
. "'"$TMP"'/apply_all_funcs.sh"
_apply_all_paths_init() {
    APPLY_ALL_CFG_DIR="'"$RUN_B"'/cfg"
    APPLY_ALL_ORIG="'"$RUN_B"'/ops/orig.cfg"
    APPLY_ALL_STATE_FLAG="'"$RUN_B"'/ops/running.flag"
    APPLY_ALL_LOCK_DIR="'"$RUN_B"'/ops/lock"
    APPLY_ALL_CUR_FILE="'"$RUN_B"'/ops/cur"
    APPLY_ALL_LAST_ID_FILE="'"$RUN_B"'/ops/last_id"
}
_apply_all_run_apply() {
    local _to="$1" _t="$2" _c="$3" _o="$4" _r="$5"
    printf "%s\n" "$_c" >> "'"$RUN_B"'/applied.log"
    case "$_c" in
        *circular:fails=*)
            printf "{\"success\":true,\"all_ok\":false,\"error\":\"circular check failed\"}\n" > "$_o"
            echo 1 > "$_r"
            return 1
            ;;
        *)
            printf "{\"success\":true,\"all_ok\":true,\"size_bytes\":65536,\"time_sec\":\"0.28\"}\n" > "$_o"
            echo 0 > "$_r"
            return 0
            ;;
    esac
}
cmd_apply_all --target preset_youtube --mode circular --limit 5
'

STATE_B="$(cat "$RUN_B/ops/state.json")"
LOG_B="$(cat "$RUN_B/ops/run.log")"
case "$STATE_B" in
    *"result=applied"*)
        ok "apply_all --mode circular falls back to best single winner when Circular fails"
        ;;
    *)
        fail "apply_all --mode circular fallback failed: $STATE_B"
        ;;
esac
case "$LOG_B" in
    *"Circular-связка не прошла живую проверку"*)
        ok "apply_all --mode circular logs clear fallback reason"
        ;;
    *)
        fail "apply_all --mode circular fallback log missing warning: $LOG_B"
        ;;
esac

echo "=== 5. LuCI main.js wiring checks ==="
if grep -q "circularToggleBox" "$MAINJS"; then
    fail "main.js still contains old circularToggleBox on Pult"
else
    ok "main.js removed circularToggleBox from Pult"
fi
if grep -q "⚖️" "$MAINJS"; then
    fail "main.js still contains useless compare button ⚖️"
else
    ok "main.js removed useless ⚖️ compare button"
fi
for pat in "openCircularBuilderModal" "circular_build" "bcw-btn-build-circular" "value: 'circular'" "Собрать Circular из победителей" "XHR request aborted"; do
    if grep -q "$pat" "$MAINJS"; then
        ok "main.js contains $pat"
    else
        fail "main.js missing $pat"
    fi
done

echo ""
echo "Summary: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
