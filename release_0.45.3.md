# Zapret2Wizard 0.45.3

Дата: 2 декабря 2026 года. Релиз стабилизации по результатам живого аудита роутера и отчёта сообщества [#17](https://github.com/prostoy23rus/zapret2wizard/issues/17) (`Ростелеком AS21017`, `Xiaomi Mi Router 3 Pro`, `OpenWrt 24.10.0`).

## Что исправлено

- **Применение геномов и цель `youtubei` (`NEW-01`)**: `genome_apply` корректно передаёт JSON результата `cmd_apply` без конфликта stdin/heredoc, модальное окно в LuCI использует асинхронный `runLongHelper(..., 180)`, поддержаны цели `youtubei` / `preset_youtubei` / `ytapi` и `tcp16`.
- **QUIC-статус в `youtube_audit` (`NEW-02`)**: флаг `quic.reject` честно учитывает наличие таблицы `inet bcw_quic` и UCI `reject_quic`.
- **BusyBox-совместимость фоновых задач (`NEW-03`)**: удалены зависимости от GNU `stat -c %Y`, добавлен `_file_mtime()` (`date -r` + `nixio.fs.stat`), починена ротация завершённых и брошенных директорий задач.
- **OTA-обновление и права файлов (`NEW-04`)**: `blockcheckw-helper update` выставляет `umask 022` и `chmod 644/755`, докачивает Lua-модули движка, списки `ipset/*.txt` и недостающие fake-блобы, восстанавливает cron `bcw-deadggc`; синхронизированы оба файла `zapret2_presets.json`.
- **Эволюция и рейтинг геномов (`NEW-05`, `BUG-13`)**: введены `wilson_lower`, `effective_stability` и единый `genome_score`; противоречивые записи (`8/24 | 100%`, `2/4 | 100%` из-за старых счётчиков `runs/okruns`) автоматически пересчитываются по фактическим `ok`/`fail`; сохраняются параметры DSL (`--payload=all`, `--out-range`, `seqovl`, `circular`); добавлен `evolve --no-apply`.
- **DNS/DoH и метрики (`NEW-06`, `NEW-07`)**: `dns_doh_repair_dead_pins` восстанавливает мёртвые/фильтрующие DoH-маршруты (в т.ч. для `test builtin`), дубликаты `preset_youtubei` и `youtubei` объединяются.
- **Изоляция сканера и `install.sh` (issue #17)**: вызовы `blockcheckw` передают `--no-conflict-cleanup` при поддержке сканером, `pick_scan_qnum` проверяет `nfnetlink_queue`, подтверждённый `rec_recipe` поднимается выше перед `save_results`. Установщик `install.sh` поддерживает локальный архив `BCW_SCANNER_TARBALL=...`, а `.github/workflows/build.yml` добавляет best-effort cross-сборку для `mipsel_24kc` и `mips_24kc`.

## Проверка

- Локальные наборы (WSL + Windows после финальных правок): `node --check` (14 файлов) и 10/10 JS UI-тестов; `busybox ash -n` (21 файл), `luac5.4 -p` (15 файлов), 7 shell-тестов в `sh` и `busybox ash`, `282` утверждения `transfer_probe.lua`, 11/11 Python-наборов (включая `tools/test_audit_fixes.py`), `cargo fmt`, `cargo clippy -- -D warnings` (с `--features otel` и без) и тесты Rust (`353 + 41 + 1 + 1 + 10`).
- Живая проверка на роутере `Routerich AX3000` (OpenWrt `25.12.6`, `Ростелеком AS12389`) и Browser E2E в LuCI (`0` ошибок JS/ubus, `test preset_youtube` и `test builtin` → `optimal`, `genome_apply` с проверкой/откатом, `evolve_status` top-5 без противоречий).

Подробности установки и матрицы провайдеров — в [README.md](https://github.com/prostoy23rus/zapret2wizard/blob/v0.45.3/README.md) и [docs/PROVIDER-MATRIX.md](https://github.com/prostoy23rus/zapret2wizard/blob/v0.45.3/docs/PROVIDER-MATRIX.md).
