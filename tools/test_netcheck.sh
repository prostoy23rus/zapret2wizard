#!/bin/sh
# Проверка netcheck без сети: curl/nslookup-заглушки.
#   sh tools/test_netcheck.sh
set -u

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
HELPER="$ROOT/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper"
[ -f "$HELPER" ] || { echo "helper not found"; exit 1; }
BCW_LIB_ONLY=1
. "$HELPER"

curl() {
    case "$*" in
        *"-r 0-65535"*) echo 16384 ;;
        *) echo 200 ;;
    esac
}
nslookup() {
    case "$2" in
        127.0.0.1) printf 'Name: %s\nAddress: 8.6.112.0\n' "$1" ;;
        1.1.1.1) printf 'Name: %s\nAddress: 142.250.1.1\n' "$1" ;;
        *) return 0 ;;
    esac
}

json_ok() {
    command -v python3 >/dev/null 2>&1 || return 0
    printf '%s' "$1" | python3 -c 'import json,sys; json.load(sys.stdin)' 2>/dev/null \
        || { echo "FAIL: not valid JSON"; exit 1; }
}

out=$(cmd_netcheck)
echo "$out"
json_ok "$out"
echo "$out" | grep -q '"blocking":"throttle_16k"' || { echo "FAIL: throttle"; exit 1; }
echo "$out" | grep -q '"dns":"spoof"' || { echo "FAIL: dns"; exit 1; }

# Все запросы падают: curl отдаёт 000 и ненулевой код возврата. Классификация
# должна быть "нет интернета", а не "whitelist" (регрессия была из-за
# "curl ... || echo 000" — получалось два кода подряд).
curl() { echo 000; }
nslookup() { return 0; }
out=$(cmd_netcheck)
echo "$out"
echo "$out" | grep -q '"blocking":"no_internet"' || { echo "FAIL: no_internet"; exit 1; }
echo "$out" | grep -q '"ok":false' || { echo "FAIL: ok flag"; exit 1; }

# Дискриминатор транспорта (sni / ipdrop / freeze) из tspu-class-test 3.0
nslookup() {
    printf 'Name: %s\nAddress: 142.250.1.1\n' "$1"
}
# 1) Чужой SNI возвращает ошибку сертификата (rc=60) + скачивание >100КБ -> sni
curl() {
    case "$*" in
        *"--resolve www.cloudflare.com:443:"*) return 60 ;;
        *"-r 0-2999999"*) echo 200000 ;;
        *"https://www.youtube.com/"*) echo 000 ;;
        *"dns.google"*) echo '{"Answer":[{"data":"142.250.1.1"}]}' ;;
        *) echo 200 ;;
    esac
}
out=$(cmd_transport_check www.youtube.com)
echo "$out"
json_ok "$out"
echo "$out" | grep -q '"node_class":"sni"' || { echo "FAIL: node_class sni"; exit 1; }
echo "$out" | grep -q '"transport_class":"sni"' || { echo "FAIL: transport_class sni"; exit 1; }
echo "$out" | grep -q '"freeze":false' || { echo "FAIL: freeze false"; exit 1; }

# 2) Чужой SNI падает по таймауту (rc=28) при живом контроле -> ipdrop
curl() {
    case "$*" in
        *"--resolve www.cloudflare.com:443:"*) return 28 ;;
        *"-r 0-2999999"*) echo 200000 ;;
        *"https://www.youtube.com/"*) echo 000 ;;
        *"dns.google"*) echo '{"Answer":[{"data":"142.250.1.1"}]}' ;;
        *) echo 200 ;;
    esac
}
out=$(cmd_transport_check www.youtube.com)
echo "$out"
json_ok "$out"
echo "$out" | grep -q '"node_class":"ipdrop"' || { echo "FAIL: node_class ipdrop"; exit 1; }
echo "$out" | grep -q '"transport_class":"ipdrop"' || { echo "FAIL: transport_class ipdrop"; exit 1; }

# 3) Объёмная заморозка: две попытки по 16384 байта -> freeze=true и sni+freeze
curl() {
    case "$*" in
        *"--resolve www.cloudflare.com:443:"*) return 60 ;;
        *"-r 0-2999999"*) echo 16384 ;;
        *"https://www.youtube.com/"*) echo 000 ;;
        *"dns.google"*) echo '{"Answer":[{"data":"142.250.1.1"}]}' ;;
        *) echo 200 ;;
    esac
}
out=$(cmd_transport_check www.youtube.com)
echo "$out"
json_ok "$out"
echo "$out" | grep -q '"freeze":true' || { echo "FAIL: freeze true"; exit 1; }
echo "$out" | grep -q '"transport_class":"sni+freeze"' || { echo "FAIL: transport_class sni+freeze"; exit 1; }

echo "OK: netcheck"
