#!/bin/sh
# Сборка .apk для OpenWrt 25.x из готового бандла.
#
# Почему так: формат apk v3 (ADB) нельзя собрать вручную — его создаёт только
# applet `apk mkpkg`. В прошивке этого applet-а нет, поэтому берём apk-tools 3
# с хоста (APK_BIN) или собранный в CI.
#
# Использование:
#   APK_BIN=/path/to/apk ./packaging/build-apk.sh \
#       --bundle dist/zapret2wizard-X-ARCH-bundle.tar.gz \
#       --out dist
#
# В CI apk-tools 3 собирается из исходников (см. .github/workflows/build.yml).

set -e
BUNDLE=""
OUT="dist"
PKGNAME="zapret2wizard"
PKG_RELEASE="${PKG_RELEASE:-1}"
case "$PKG_RELEASE" in ''|*[!0-9]*) echo "invalid package release" >&2; exit 1 ;; esac

while [ $# -gt 0 ]; do
    case "$1" in
        --bundle) BUNDLE="$2"; shift 2 ;;
        --out) OUT="$2"; shift 2 ;;
        --apk-bin) APK_BIN="$2"; shift 2 ;;
        *) echo "неизвестный аргумент: $1" >&2; exit 1 ;;
    esac
done

[ -n "$BUNDLE" ] || { echo "укажите --bundle <файл>" >&2; exit 1; }
[ -f "$BUNDLE" ] || { echo "нет файла $BUNDLE" >&2; exit 1; }
APK_BIN="${APK_BIN:-apk}"
command -v "$APK_BIN" >/dev/null 2>&1 || { echo "не найден apk (APK_BIN=$APK_BIN)" >&2; exit 1; }

BASE=$(basename "$BUNDLE")
VERSION=$(echo "$BASE" | sed -n 's/^zapret2wizard-\([0-9.]*\)-.*/\1/p')
ARCH=$(echo "$BASE" | sed -n 's/^zapret2wizard-[0-9.]*-\(.*\)-bundle\.tar\.gz$/\1/p')
[ -n "$VERSION" ] && [ -n "$ARCH" ] || { echo "не разобрал имя бандла: $BASE" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/unpack" "$WORK/root"
tar -xzf "$BUNDLE" -C "$WORK/unpack"
INNER=$(find "$WORK/unpack" -name payload.tar | head -n 1)
[ -n "$INNER" ] || { echo "в бандле нет payload.tar" >&2; exit 1; }
tar -xf "$INNER" -C "$WORK/root"
PAYLOAD="$WORK/root/payload"
[ -d "$PAYLOAD" ] || { echo "нет каталога payload после распаковки" >&2; exit 1; }

# apk mkpkg может сохранить режим 0644 — выставляем явно, иначе uci2config
# не запускается и стратегии не пересобираются (баг 0.18.81 на 25.12).
chmod 755 "$PAYLOAD/usr/bin/blockcheckw-helper" "$PAYLOAD/usr/share/zapret2wizard/uci2config" \
         "$PAYLOAD/etc/init.d/zapret2wizard" "$PAYLOAD/usr/bin/circular-builder.lua" 2>/dev/null || true
[ -f "$PAYLOAD/usr/bin/blockcheckw" ] && chmod 755 "$PAYLOAD/usr/bin/blockcheckw" || true
[ -f "$PAYLOAD/etc/hotplug.d/firewall/90-zapret2wizard-bypass" ] && chmod 755 "$PAYLOAD/etc/hotplug.d/firewall/90-zapret2wizard-bypass" || true

# conffiles: конфиг со стратегиями не должен затираться при обновлении
mkdir -p "$PAYLOAD/lib/apk/packages"
echo "/etc/config/zapret2wizard" > "$PAYLOAD/lib/apk/packages/$PKGNAME.conffiles"

cat > "$WORK/post-install" <<'EOF'
#!/bin/sh
# Clean uninstall/reinstall: pre-deinstall left a fail-closed marker and the
# service was previously stopped. A package install is an explicit start.
rm -f /var/run/bcw_service.removing /var/run/bcw_service.stopped 2>/dev/null || true
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache* 2>/dev/null || true
( exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-; /etc/init.d/rpcd restart >/dev/null 2>&1; /etc/init.d/uhttpd restart >/dev/null 2>&1 ) </dev/null >/dev/null 2>&1 &
chmod 755 /usr/bin/blockcheckw-helper /usr/share/zapret2wizard/uci2config \
         /etc/init.d/zapret2wizard /usr/bin/circular-builder.lua 2>/dev/null || true
/usr/bin/blockcheckw-helper kmods_modprobe >/dev/null 2>&1 || true
/etc/init.d/zapret2wizard enable >/dev/null 2>&1 || true
/usr/bin/blockcheckw-helper cron_install >/dev/null 2>&1 || true
/etc/init.d/zapret2wizard restart >/dev/null 2>&1 || true
/usr/bin/blockcheckw-helper postinstall >/dev/null 2>&1 || true
# Eligibility is checked by the helper; never infer it from any strategy count.
( exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-; /usr/bin/blockcheckw-helper autosetup --if-needed >/tmp/bcw_autosetup.log 2>&1 ) </dev/null >/dev/null 2>&1 &
exit 0
EOF

cat > "$WORK/pre-deinstall" <<'EOF'
#!/bin/sh
. /usr/share/zapret2wizard/lifecycle.sh || exit 1
bcw_lifecycle_prepare_remove || exit 1
exit 0
EOF
chmod 755 "$WORK/post-install" "$WORK/pre-deinstall"

mkdir -p "$OUT"
OUTFILE="$OUT/${PKGNAME}_${VERSION}-r${PKG_RELEASE}_${ARCH}.apk"

run_mkpkg() {
    "$APK_BIN" mkpkg \
        --info "name:$PKGNAME" \
        --info "version:${VERSION}-r${PKG_RELEASE}" \
        --info "description:Zapret2Wizard ${VERSION} - autonomous DPI bypass (Zapret2) with LuCI, scanner and engine" \
        --info "arch:$ARCH" \
        --info "license:MIT" \
        --info "origin:$PKGNAME" \
        --info "maintainer:prostoy23rus" \
        --info "url:https://github.com/prostoy23rus/zapret2wizard" \
        --info "depends:nftables curl coreutils-timeout openssl-util ca-bundle kmod-nfnetlink-queue kmod-nft-queue lua luci-lib-jsonc luci-lib-nixio libuci-lua" \
        --script "post-install:$WORK/post-install" \
        --script "post-upgrade:$WORK/post-install" \
        --script "pre-deinstall:$WORK/pre-deinstall" \
        --files "$PAYLOAD" \
        --output "$OUTFILE"
}

if [ "$(id -u)" = "0" ]; then
    chown -R 0:0 "$PAYLOAD"
    run_mkpkg
else
    command -v fakeroot >/dev/null 2>&1 || { echo "fakeroot is required to build .apk as root:root from non-root" >&2; exit 1; }
    fakeroot sh -c '
        chown -R 0:0 "$1" || exit 1
        apk_bin="$2"; pkgname="$3"; pkgver="$4"; desc="$5"; arch="$6"
        post="$7"; pre="$8"; payload="$9"; shift 9; outfile="$1"
        exec "$apk_bin" mkpkg \
            --info "name:$pkgname" \
            --info "version:$pkgver" \
            --info "description:$desc" \
            --info "arch:$arch" \
            --info "license:MIT" \
            --info "origin:$pkgname" \
            --info "maintainer:prostoy23rus" \
            --info "url:https://github.com/prostoy23rus/zapret2wizard" \
            --info "depends:nftables curl coreutils-timeout openssl-util ca-bundle kmod-nfnetlink-queue kmod-nft-queue lua luci-lib-jsonc luci-lib-nixio libuci-lua" \
            --script "post-install:$post" \
            --script "post-upgrade:$post" \
            --script "pre-deinstall:$pre" \
            --files "$payload" \
            --output "$outfile"
    ' _ "$PAYLOAD" "$APK_BIN" "$PKGNAME" "${VERSION}-r${PKG_RELEASE}" \
        "Zapret2Wizard ${VERSION} - autonomous DPI bypass (Zapret2) with LuCI, scanner and engine" \
        "$ARCH" "$WORK/post-install" "$WORK/pre-deinstall" "$PAYLOAD" "$OUTFILE"
fi

echo "apk: $OUTFILE ($(wc -c < "$OUTFILE") bytes)"
echo "установка: scp -O $OUTFILE root@РОУТЕР:/tmp/ && ssh root@РОУТЕР 'apk add --allow-untrusted /tmp/$(basename "$OUTFILE")'"
