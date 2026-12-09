#!/bin/sh
# Zapret2Wizard — one-command installer for OpenWrt (apk & opkg).
#
# Usage:
#   wget -O /tmp/zapret2wizard-install.sh \
#     https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/main/install.sh
#   sh /tmp/zapret2wizard-install.sh
#
# Скрипт сам: определяет архитектуру и менеджер пакетов, скачивает
# RELEASE-MANIFEST + подпись, проверяет их встроенным pinned ключом,
# выбирает пакет для своей архитектуры, проверяет SHA-256 и ставит его.
# Никакие другие скачанные скрипты не исполняются.
set -eu

REPO="prostoy23rus/zapret2wizard"
API="https://api.github.com/repos/$REPO/releases/latest"
REL="https://github.com/$REPO/releases/latest/download"

# Pinned public key: тот же, что release-keys/zapret2wizard-apk.pem.
# Меняется только вместе с новым релизным ключом и новой версией скрипта.
PUBKEY_PEM='-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEJj2nJLTI2exsOh08+ip4Q2YZG0nD
YiHnp+xxYQyLW6JQXt4yQDtvro7h+l9lxREr0lLy3QZ+Ze1L29QKjNIvAw==
-----END PUBLIC KEY-----'

RED="" GREEN="" YELLOW="" NC=""
if [ -t 1 ]; then RED="$(printf "\033[31m")"; GREEN="$(printf "\033[32m")"; YELLOW="$(printf "\033[33m")"; NC="$(printf "\033[0m")"; fi
die() { printf "%s[ERROR]%s %s\n" "$RED" "$NC" "$*" >&2; exit 1; }
info() { printf "%s[OK]%s %s\n" "$GREEN" "$NC" "$*"; }
warn() { printf "%s[!]%s %s\n" "$YELLOW" "$NC" "$*"; }

ROOT=""
while [ "$#" -gt 0 ]; do
    case "$1" in
        --root) [ "$#" -ge 2 ] || die "--root требует путь"; ROOT="$2"; shift 2 ;;
        -h|--help) printf "Usage: sh %s [--root DIR]\n" "$0"; exit 0 ;;
        *) die "неизвестный аргумент: $1" ;;
    esac
done
[ -n "$ROOT" ] && { [ -d "$ROOT" ] || die "нет каталога $ROOT"; }
[ "$(id -u)" = "0" ] || die "запустите от root: sh $0"

apk_run() {
    if [ -z "$ROOT" ]; then apk "$@"; return; fi
    if [ -n "$MUSL" ]; then
        "$MUSL" --library-path "$LIBPATH" "$ROOT/usr/bin/apk" --root "$ROOT" "$@"
    else
        "$ROOT/usr/bin/apk" --root "$ROOT" "$@"
    fi
}
opkg_run() {
    if [ -z "$ROOT" ]; then opkg "$@"; return; fi
    if [ -n "$MUSL" ]; then
        "$MUSL" --library-path "$LIBPATH" "$ROOT/bin/opkg" --offline-root "$ROOT" "$@"
    else
        "$ROOT/bin/opkg" --offline-root "$ROOT" "$@"
    fi
}
OW_RELEASE="${ROOT}/etc/openwrt_release"
VERSION_JSON="${ROOT}/usr/share/blockcheckw/version.json"
HELPER_BIN="${ROOT}/usr/bin/blockcheckw-helper"

MUSL=""; LIBPATH=""
MG=""
if [ -n "$ROOT" ]; then
    [ -x "$ROOT/usr/bin/apk" ] && MG=apk
    [ -z "$MG" ] && [ -x "$ROOT/bin/opkg" ] && MG=opkg
    [ -n "$MG" ] || die "в $ROOT не найден apk/opkg"
    if [ -x "$ROOT/lib/ld-musl-x86_64.so.1" ]; then
        MUSL="$ROOT/lib/ld-musl-x86_64.so.1"; LIBPATH="$ROOT/lib:$ROOT/usr/lib"
    fi
else
    if command -v apk >/dev/null 2>&1; then MG=apk
    elif command -v opkg >/dev/null 2>&1; then MG=opkg
    else die "не найден apk/opkg — это не OpenWrt?"
    fi
fi

ARCH=$(sed -n "s/^DISTRIB_ARCH='\\(.*\\)'/\\1/p" "$OW_RELEASE" 2>/dev/null | head -n1)
[ -n "$ARCH" ] || ARCH=$(sed -n "s/^DISTRIB_ARCH='\\(.*\\)'/\\1/p" "$OW_RELEASE" 2>/dev/null)
[ -n "$ARCH" ] || die "не удалось определить DISTRIB_ARCH"

case "$ARCH" in
    *aarch64*) PKG_ARCH=aarch64_cortex-a53 ;;
    arm_*|armv7*) PKG_ARCH=arm_cortex-a7 ;;
    x86_64) PKG_ARCH=x86_64 ;;
    mipsel*) PKG_ARCH=mipsel_24kc ;;
    *mips*) PKG_ARCH=mips_24kc ;;
    *) die "архитектура $ARCH не поддерживается автоустановкой" ;;
esac

fetch() {
    _url="$1"; _out="$2"
    rm -f "$_out"
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL --proto "=https" --tlsv1.2 --connect-timeout 10 -m 180 \
            --retry 3 --retry-delay 2 --retry-all-errors \
            -A "zapret2wizard-installer" "$_url" -o "$_out"
    elif command -v wget >/dev/null 2>&1; then
        for _try in 1 2 3; do
            rm -f "$_out"
            wget -q -T 30 -O "$_out" "$_url" 2>/dev/null && [ -s "$_out" ] && return 0
            [ "$_try" -lt 3 ] && sleep 2
        done
        return 1
    else
        return 1
    fi
}

install_verifier_dependency() {
    need_openssl=0; need_curl=0
    if [ -n "$ROOT" ]; then
        [ -x "$ROOT/usr/bin/openssl" ] || need_openssl=1
    else
        command -v openssl >/dev/null 2>&1 || need_openssl=1
        command -v curl >/dev/null 2>&1 || need_curl=1
    fi
    [ "$need_openssl" = 0 ] && [ "$need_curl" = 0 ] && return 0

    pkgs=""
    [ "$need_openssl" = 1 ] && pkgs="$pkgs openssl-util"
    [ "$need_curl" = 1 ] && pkgs="$pkgs curl ca-bundle"
    info "Устанавливаю зависимости установщика:$pkgs..."
    if [ "$MG" = apk ]; then
        apk_run update >/dev/null 2>&1 || true
        [ "$need_openssl" = 1 ] && { apk_run add openssl-util >/dev/null 2>&1 || true; }
        [ "$need_curl" = 1 ] && { apk_run add curl ca-bundle >/dev/null 2>&1 || true; }
    else
        opkg_run update >/dev/null 2>&1 || true
        [ "$need_openssl" = 1 ] && { opkg_run install openssl-util >/dev/null 2>&1 || true; }
        [ "$need_curl" = 1 ] && { opkg_run install curl ca-bundle >/dev/null 2>&1 || true; }
    fi
    if [ -n "$ROOT" ]; then
        [ -x "$ROOT/usr/bin/openssl" ] || die "не удалось установить openssl-util из официального репозитория"
    else
        command -v openssl >/dev/null 2>&1 || die "не удалось установить openssl-util из официального репозитория"
        command -v curl >/dev/null 2>&1 || warn "не удалось установить curl; встроенный uclient-fetch (wget) может падать по таймауту из-за длинного заголовка CSP на github.com (>4 КБ)"
    fi
}

install_verifier_dependency

TMP=$(mktemp -d /tmp/zapret2wizard-install.XXXXXX) || die "не удалось создать временный каталог"
trap 'rm -rf "$TMP"' EXIT INT TERM

info "Определена архитектура: $ARCH (пакет $PKG_ARCH, менеджер $MG)"

TAG=""
if fetch "$API" "$TMP/release.json" 2>/dev/null; then
    TAG=$(sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$TMP/release.json" | head -n1)
fi

DL_BASE="$REL"
[ -n "$TAG" ] && DL_BASE="https://github.com/$REPO/releases/download/$TAG"

fetch "$DL_BASE/RELEASE-MANIFEST" "$TMP/RELEASE-MANIFEST" || die "не удалось скачать RELEASE-MANIFEST"
fetch "$DL_BASE/RELEASE-MANIFEST.sig" "$TMP/RELEASE-MANIFEST.sig" || die "не удалось скачать подпись manifest"

[ -n "$TAG" ] || TAG=$(sed -n "2s/^tag=//p" "$TMP/RELEASE-MANIFEST")
[ -n "$TAG" ] || die "не удалось определить версию релиза"
VER=${TAG#v}
DL_BASE="https://github.com/$REPO/releases/download/$TAG"

printf "%s\n" "$PUBKEY_PEM" > "$TMP/release-public.pem"
openssl dgst -sha256 -verify "$TMP/release-public.pem" \
    -signature "$TMP/RELEASE-MANIFEST.sig" "$TMP/RELEASE-MANIFEST" >/dev/null 2>&1 \
    || die "подпись RELEASE-MANIFEST недействительна"

[ "$(sed -n "1p" "$TMP/RELEASE-MANIFEST")" = "format=zapret2wizard-release-manifest-v1" ] \
    || die "неизвестный формат manifest"
[ "$(sed -n "2s/^tag=//p" "$TMP/RELEASE-MANIFEST")" = "$TAG" ] || die "tag в manifest не совпадает"
EXPIRES=$(sed -n "4s/^expires=//p" "$TMP/RELEASE-MANIFEST")
NOW=$(date +%s 2>/dev/null || true)
printf "%s" "$NOW" | grep -Eq "^[0-9]+$" || die "неверные системные часы"
printf "%s" "$EXPIRES" | grep -Eq "^[0-9]+$" || die "неверный expires"
[ "$NOW" -le "$EXPIRES" ] || die "manifest просрочен"
info "Подпись релиза проверена: $TAG"

CUR=""; [ -f "$VERSION_JSON" ] && CUR=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$VERSION_JSON" | head -n1)
if [ "$CUR" = "$VER" ]; then
    info "Уже установлена актуальная версия $VER"
    exit 0
fi

if [ "$MG" = apk ]; then
    ASSET=$(awk -F "\t" -v a="asset" -v suf="_${PKG_ARCH}.apk" '$1==a && $2 ~ /^zapret2wizard_/ && substr($2,length($2)-length(suf)+1)==suf {print $2}' "$TMP/RELEASE-MANIFEST" | head -n1)
else
    ASSET=$(awk -F "\t" -v a="asset" -v suf="_${PKG_ARCH}.ipk" '$1==a && $2 ~ /^luci-app-blockcheckw_/ && substr($2,length($2)-length(suf)+1)==suf {print $2}' "$TMP/RELEASE-MANIFEST" | head -n1)
fi
[ -n "$ASSET" ] || die "в релизе нет пакета для $PKG_ARCH"

fetch "$DL_BASE/$ASSET" "$TMP/$ASSET" || die "не удалось скачать $ASSET"
REC=$(awk -F "\t" -v a="$ASSET" '$1=="asset" && $2==a {n++; line=$0} END{if(n==1) print line; else exit 1}' "$TMP/RELEASE-MANIFEST") || die "пакет отсутствует/дублируется в manifest"
SIZE=$(printf "%s\n" "$REC" | awk -F "\t" '{print $3}')
SHA=$(printf "%s\n" "$REC" | awk -F "\t" '{print $4}')
ACTUAL_SIZE=$(wc -c < "$TMP/$ASSET" | tr -d " ")
[ "$ACTUAL_SIZE" = "$SIZE" ] || die "размер $ASSET не совпадает"
ACTUAL_SHA=$(sha256sum "$TMP/$ASSET" | awk '{print $1}')
[ "$ACTUAL_SHA" = "$SHA" ] || die "SHA-256 $ASSET не совпадает"
info "Пакет $ASSET проверен"

info "Устанавливаю Zapret2Wizard $VER..."
if [ "$MG" = apk ]; then
    apk_run update >/dev/null 2>&1 || true
    apk_run add --allow-untrusted --force-non-repository --arch "$PKG_ARCH" "$TMP/$ASSET" \
        || die "apk не смог установить пакет"
else
    opkg_run update >/dev/null 2>&1 || true
    if [ "$ARCH" != "$PKG_ARCH" ]; then
        opkg_run --add-arch "${PKG_ARCH}:5" install "$TMP/$ASSET" \
            || die "opkg не смог установить пакет"
    else
        opkg_run install "$TMP/$ASSET" \
            || die "opkg не смог установить пакет"
    fi
fi

[ -x "$HELPER_BIN" ] || die "после установки нет blockcheckw-helper"
INSTALLED=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$VERSION_JSON" 2>/dev/null | head -n1)
[ "$INSTALLED" = "$VER" ] || die "установлена версия $INSTALLED вместо $VER"

info "Zapret2Wizard $VER установлен."
info "LuCI: http://<ip-роутера>/cgi-bin/luci/admin/services/blockcheckw"
info "Проверка: blockcheckw-helper selftest"
info "Автообновление включено; отключить: uci set zapret2wizard.main.auto_update=0 && uci commit zapret2wizard"
