# Сборка и установка пакетов

Проект собирается в два формата:

| Формат | Для чего | Ограничения |
|---|---|---|
| `dist/zapret2wizard-<ver>-<arch>-bundle.tar.gz` | **универсальный**: OpenWrt 21–25, opkg и apk, офлайн | нужен `tar` и `sh` (есть всегда) |
| `dist/luci-app-blockcheckw_<ver>-1_<arch>.ipk` | штатный opkg | не ставится на прошивки с «abpkg» (например RouteRich) |

Оба содержат **всё внутри**: LuCI-приложение, helper, сканер `blockcheckw`,
движок `nfqws2`, конфиг, init-скрипт, Lua-модули, fake-блобы и списки доменов.
Интернет при установке не нужен.

## Автономный бандл (рекомендуется)

```sh
cd /tmp
# ссылку на bundle берите со страницы последнего релиза
wget -O bcw.tgz "https://github.com/prostoy23rus/zapret2wizard/releases/latest/download/zapret2wizard-<версия>-<арх>-bundle.tar.gz"
tar -xzf bcw.tgz
cd zapret2wizard-*
sh install.sh
```

Скрипт распаковывает payload, копирует файлы, чинит права, создаёт симлинки,
включает автозапуск, перезапускает службу и печатает результат `doctor`.
Существующий `/etc/config/zapret2wizard` со стратегиями **не перетирается**.

## Сборка бандла

```powershell
python packaging\build.py --arch aarch64_cortex-a53 `
  --engine openwrt\engine\nfqws2-linux-arm64 `
  --scanner ..\deepseek\build\blockcheckw-aarch64 --out dist
```

## Сборка .ipk (штатный opkg)

Выполняется в Linux (WSL), нужен `ar` из binutils:

```bash
bash packaging/build-ipk.sh aarch64_cortex-a53 \
  openwrt/engine/nfqws2-linux-arm64 \
  /mnt/e/deepseek/build/blockcheckw-aarch64 dist
```

Установка на роутере:

```sh
opkg install --force-overwrite /tmp/luci-app-blockcheckw_<ver>-1_<arch>.ipk
```

## Архитектуры

Движки лежат в `openwrt/engine/` для `arm64`, `arm`, `x86_64`, `mips`,
`mipsel`, `mips64`, `riscv64`, `ppc`. Сканер `blockcheckw` собирается из
исходников — см. `docs/BUILD-AARCH64.md`; готовый бинарник нужен под каждую
архитектуру отдельно (для aarch64 он собирается в WSL).

## Пакет .apk (OpenWrt 25.x)

Формат apk v3 нельзя собрать вручную — его создаёт `apk mkpkg` из apk-tools 3.
В прошивке этого applet-а нет, поэтому сборка идёт на хосте:

```sh
# 1. собрать apk-tools 3 (один раз)
git clone -q --depth 1 --branch v3.0.5 https://github.com/alpinelinux/apk-tools.git
cd apk-tools && make -j4     # нужны gcc, zlib1g-dev, libssl-dev, libzstd-dev, lua5.3

# 2. собрать пакет из готового бандла
APK_BIN=$PWD/src/apk LD_LIBRARY_PATH=$PWD/src \
  sh packaging/build-apk.sh \
    --bundle dist/zapret2wizard-<версия>-<арх>-bundle.tar.gz --out dist
```

Установка:

```sh
scp -O dist/zapret2wizard_<версия>-r1_<арх>.apk root@РОУТЕР:/tmp/
ssh root@РОУТЕР 'apk add --allow-untrusted /tmp/zapret2wizard_<версия>-r1_<арх>.apk'
```

`/etc/config/zapret2wizard` объявлен conffiles: при обновлении сохраняется как `.apk-new`, стратегии не теряются.

## Проверка совместимости (preflight)

`packaging/preflight.sh` запускается установщиком бандла и проверяет прошивку,
архитектуру, nftables и nfqueue, procd/ubus, RAM (>= 60 МБ), место (>= 3 МБ),
curl/wget, apk/opkg и чужие движки DPI (свои не считаются). Фатальные проблемы
останавливают установку, предупреждения — нет.

## CI

`.github/workflows/build.yml` собирает `blockcheckw` для пяти релизных архитектур: три со штатным stable `rust-std` (`aarch64_cortex-a53`, `arm_cortex-a7`, `x86_64`) и две через `scanner-exotic`/`package-exotic` (`mipsel_24kc`, `mips_24kc`, `cross +nightly -Zbuild-std=std,panic_abort`), затем бандл, `.ipk` и `.apk` для каждой. Артефакты с `RELEASE-MANIFEST`, `.sig` и `SHA256SUMS` прикрепляются к релизу и публикуются в ветку `feed`.

Примечания к пакетному жизненному циклу (`v0.48.10`–`v0.48.12`):
- **Обязательный Lua-рантайм:** `lua`, `luci-lib-jsonc`, `luci-lib-nixio`, `libuci-lua` включены в зависимости APK/IPK/SDK (`packaging/dependencies.json`, `build-apk.sh`, `build-ipk.sh`, `Makefile`).
- **Bootstrap на роутере (`install.sh`):** автоматически ставит `curl` + `ca-bundle` для скачивания подписанных ассетов с GitHub, обходя лимит 4 КБ на заголовки у `uclient-fetch`.
- **Полное удаление:** при удалении пакета (`apk del` / `opkg remove`) конфиги, стратегии, списки доменов, временные файлы и кэш LuCI очищаются; бинарники в `/opt/zapret2` сохраняются.

## Сборка под mips / mipsel / mips64 / riscv64

Для этих целей в Rust stable **нет готового `rust-std`** (`component 'rust-std' ... is unavailable`), поэтому в локальном `cargo build --target` используется `cross +nightly -Zbuild-std=std,panic_abort` (в release-CI `mips_24kc` и `mipsel_24kc` уже собираются автоматически через `scanner-exotic`).
Проверенный способ сборки под `mipsel-unknown-linux-musl` (Docker + `cross 0.2.5` + `nightly`):

```toml
# Cross.toml
[target.mipsel-unknown-linux-musl]
build-std = true
```

```sh
cross +nightly build --release --target mipsel-unknown-linux-musl
tar -czf blockcheckw-linux-mipsel.tar.gz -C target/mipsel-unknown-linux-musl/release blockcheckw
# Установка с локальным самосборным архивом без правки install.sh:
BCW_SCANNER_TARBALL=/tmp/blockcheckw-linux-mipsel.tar.gz AUTOSETUP=0 sh install.sh
```

Движки `nfqws2` для всех восьми архитектур (`arm64`, `arm`, `x86_64`, `mips`, `mipsel`, `mips64`, `riscv64`, `ppc`) уже лежат в `openwrt/engine/`.
