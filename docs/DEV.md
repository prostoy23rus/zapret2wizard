# Разработка blockcheckw

## Локальная проверка перед коммитом

```bash
../scripts/ci-local.sh
```

Скрипт воспроизводит GitHub CI локально. Если прошёл — на CI пройдёт тоже.

### Что проверяется

| Проверка                   | `cargo build` | CI | `./scripts/ci-local.sh` |
|----------------------------|:-------------:|:--:|:-----------------------:|
| Компиляция                 |       +       | +  |        +        |
| `cargo fmt --check`        |       —       | +  |        +        |
| `cargo test --lib`         |       —       | +  |        +        |
| `cargo clippy -D warnings` |       —       | +  |        +        |

`cargo build --release` проверяет **только** компиляцию. Код может собираться, но падать на CI из-за clippy warnings или
неотформатированного кода.

### Проверка на Windows

Крейт собирается под Linux: зависимости `nix`, `libc` и работа с netlink/nftables на Windows не компилируются.
Полноценный `cargo check`/`test` локально на Windows не пройдёт — нужен Linux (CI, dev-контейнер или WSL).

Что реально работает на Windows:

```powershell
cargo fmt --check                      # синтаксис и форматирование — да
rustup target add x86_64-unknown-linux-musl
cargo check --target x86_64-unknown-linux-musl   # только при наличии MSVC Build Tools (link.exe)
```

Сборочные скрипты зависимостей компилируются под хост и требуют линкер. Без Visual Studio Build Tools
(`Microsoft.VisualStudio.2022.BuildTools` с компонентом C++) `cargo check` падает с
`linker link.exe not found` — это ограничение окружения, а не ошибка кода.

## Dev-контейнер

Запуск `blockcheckw` локально требует root, nftables и собранный nfqws2. Чтобы не засорять хост — dev-контейнер
со всеми зависимостями (тот же образ, что в CI):

```bash
./scripts/dev-container.sh build   # образ: nfqws2 + nftables + rust toolchain
./scripts/dev-container.sh up      # долгоживущий контейнер bcw-dev (--privileged)
./scripts/dev-container.sh run scan -d cloudflare.com   # cargo run -- <args> внутри
./scripts/dev-container.sh shell   # bash внутри контейнера
./scripts/dev-container.sh down
```

Исходники монтируются с хоста: правишь код — `run` пересобирает инкрементально, образ пересобирать не нужно.
Первая сборка внутри контейнера небыстрая (свой `target/` в docker volume).

## Флоу коммита и документации

1. Пишешь код (при изменениях для OpenWrt — проверяешь `busybox ash -n`, `tools/test_engine_helper.sh` под `set -u`, `tools/test_*.js`, `tools/test_*.py`; для Rust — следишь за отсутствием 64-битных атомиков ради `mips`/`mipsel` в `check-exotic`).
2. Обновляешь `CHANGELOG.md`, `README.md`, `docs/CHANGES-2026-12.md` и профильные файлы `docs/`.
3. Прогоняешь тесты локально (WSL) и, при наличии, на живом роутере.
4. `git add` (без неотслеживаемых локальных отчётов) + `git commit` с conventional commit message (`feat`, `fix`, `docs`, `release`).
5. `git push`

## Релизный пайплайн (вручную по тегу)

Релизы выпускаются вручную по тегам `vX.Y.Z` (без `release-please`). Перед тегом синхронизируются:
- `openwrt/version.json` и `openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/version.json`
- `openwrt/luci-app-blockcheckw/Makefile` (`PKG_VERSION`)
- `CHANGELOG.md` и `README.md`

```
push тега vX.Y.Z
  ├─ CI (`.github/workflows/ci.yml`):
  │    ├─ test: cargo fmt --check -> clippy (default + otel) -> cargo test
  │    ├─ openwrt-scripts: busybox ash -n -> Helper unit tests (*.sh, *.js) -> Python regressions
  │    ├─ check-exotic: cross +nightly check для mips / mipsel
  │    └─ integration: privileged e2e_infra
  └─ build (`.github/workflows/build.yml`):
       ├─ scanner + package (aarch64_cortex-a53, arm_cortex-a7, x86_64)
       ├─ scanner-exotic + package-exotic (mipsel_24kc, mips_24kc)
       └─ publish release (RELEASE-MANIFEST + .sig + SHA256SUMS) + publish repo feed (apk + opkg)

Приём геномов из LuCI (Cloudflare Worker relay → `repository_dispatch: genome-submit`):
  └─ `.github/workflows/genome-intake.yml` → `scripts/merge_genome_catalog.py` → коммит в `genomes/<ASN>.json` и `genomes/index.json`
```

### Основные целевые архитектуры (CI + Release)

| Архитектура OpenWrt | Rust Target | Toolchain |
|---|---|---|
| `x86_64` | `x86_64-unknown-linux-musl` | stable (`musl-cross`) |
| `aarch64_cortex-a53` | `aarch64-unknown-linux-musl` | stable (`musl-cross`) |
| `arm_cortex-a7` | `armv7-unknown-linux-musleabihf` | stable (`musl-cross`) |
| `mips_24kc` | `mips-unknown-linux-musl` | nightly (`-Zbuild-std`) |
| `mipsel_24kc` | `mipsel-unknown-linux-musl` | nightly (`-Zbuild-std`) |
