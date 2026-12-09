# Contributing

## Баги и предложения

[Issues](https://github.com/prostoy23rus/zapret2wizard/issues) — модель роутера, версия OpenWrt, версия Zapret2Wizard, лог ошибки и вывод `blockcheckw-helper doctor` / `selftest`.

## Поделиться стратегиями и геномами

- **Геномы (в 1 клик из LuCI):** вкладка **Эволюция → «📤 Опубликовать в каталог» → «⬆ Загрузить на GitHub»** или тумблер автозагрузки ([genomes/README.md](./genomes/README.md)).
- **Отчёт в матрицу провайдеров:** **Диагностика → «📤 Отчёт для матрицы»** и шаблон issue «Отчёт провайдера для матрицы» ([PROVIDER-EVIDENCE.md](./docs/PROVIDER-EVIDENCE.md)).

## Pull Requests

1. Fork, ветка от `main`
2. Локальные проверки (для Rust — `./scripts/ci-local.sh` в Linux/WSL; для OpenWrt — `busybox ash -n`, `tools/test_engine_helper.sh`, `tools/test_*.js`, `tools/test_*.py`) — всё должно быть зелёным
3. Conventional Commits: `fix:`, `feat:`, `feat(scope):`, `docs:`
4. Не используйте 64-bit-only API (`AtomicU64`) — проект собирается под 5 релизных архитектур OpenWrt (включая `mips`/`mipsel` и движок `nfqws2` для 8 архитектур)

Подробнее — [DEV.md](./docs/DEV.md).
