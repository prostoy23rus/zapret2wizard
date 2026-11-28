# E2E: чистая установка / обновление / удаление

`tools/e2e_clean_install.py` запускает реальный пакетный менеджер в официальном
OpenWrt rootfs без chroot и без роутера. Проверяются layout, зависимости,
версия, upgrade и отсутствие остатков после удаления.

## Матрица

| OpenWrt | Arch | Формат | Статус |
|---|---|---|---|
| 25.12.6 | x86_64 | apk | PASS (clean install, upgrade, uninstall) |
| 24.10.5 | x86_64 | opkg | PASS (clean install, uninstall) |
| 25.12.6 | aarch64_cortex-a53 | apk | PASS под QEMU (ImageBuilder rootfs) |
| 25.12.6 | arm_cortex-a7 | apk | PASS под QEMU (ImageBuilder `mediatek/mt7629`) |

## x86_64: apk / opkg

```sh
# OpenWrt 25.12 + apk
sudo python3 tools/e2e_clean_install.py \
  --rootfs-url https://downloads.openwrt.org/releases/25.12.6/targets/x86/64/openwrt-25.12.6-x86-64-rootfs.tar.gz \
  --pkg zapret2wizard_0.39.1-r3_x86_64.apk --expect-version 0.39.1

# OpenWrt 24.10 + opkg
sudo python3 tools/e2e_clean_install.py \
  --rootfs-url https://downloads.openwrt.org/releases/24.10.5/targets/x86/64/openwrt-24.10.5-x86-64-rootfs.tar.gz \
  --pkg luci-app-blockcheckw_0.39.1-1_x86_64.ipk --expect-version 0.39.1
```

## aarch64_cortex-a53 (ImageBuilder + QEMU)

```sh
sudo apt-get install -y qemu-user zstd
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
curl -LfsS -o ib.tar.zst \
  https://downloads.openwrt.org/releases/25.12.6/targets/mediatek/filogic/openwrt-imagebuilder-25.12.6-mediatek-filogic.Linux-x86_64.tar.zst
zstd -dc ib.tar.zst | tar -xf -
cd openwrt-imagebuilder-25.12.6-mediatek-filogic.Linux-x86_64
mkdir -p tmp && export TMPDIR=$PWD/tmp
make image PROFILE=abt_asr3000
ROOT=$PWD/build_dir/target-aarch64_cortex-a53_musl/root-mediatek
tar -czf /tmp/rootfs-aarch64.tar.gz -C "$ROOT" .

cd /path/to/zapret2wizard
python3 tools/e2e_clean_install.py \
  --rootfs-dir /tmp/ib-root \
  --qemu qemu-aarch64 \
  --pkg zapret2wizard_0.39.1-r3_aarch64_cortex-a53.apk \
  --prev-pkg zapret2wizard_0.38.8-r3_aarch64_cortex-a53.apk \
  --prev-version 0.38.8 --expect-version 0.39.1
```

### armv7 (ImageBuilder `mediatek/mt7629`)
пробелами (`Program Files/Common Files`) ломают `find -execdir` в OpenWrt.

## Миграция конфига и битый пакет

- Это проверка **пакетного слоя**, не runtime: нет procd/kernel/nftables.
- Для apk используется `--no-scripts`; для opkg скрипты выполняются в offline-root.
- Реальный clean install на production-роутере не выполняется; live-проверка
  обновления через подписанный feed ведётся отдельно.

