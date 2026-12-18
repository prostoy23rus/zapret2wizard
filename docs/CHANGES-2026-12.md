# Журнал изменений архитектуры и подсистем (`v0.48.10`–`v0.51.1`)

Единая техническая сводка изменений с `v0.48.10` по `v0.51.1` для сопровождения кода, упаковки и регрессионного тестирования.

## 1. Установщик, зависимости и жизненный цикл (`v0.48.10`–`v0.48.12`)

- **Обход ограничения `uclient-fetch` (OpenWrt, `v0.48.10`):** ответ `github.com` содержит длинный HTTP-заголовок `Content-Security-Policy` (> 4 КБ), на котором встроенный `uclient-fetch`/`wget` обрывался. `install.sh` при запуске на живом роутере (`[ -z "$ROOT" ]`) автоматически доустанавливает `curl` и `ca-bundle` до загрузки `RELEASE-MANIFEST`, `.sig` и пакета; однокомандная установка использует `raw.githubusercontent.com/.../main/install.sh` с последующей проверкой подписи и `SHA-256`.
- **Обязательный Lua-рантайм (`v0.48.11`):** `lua`, `luci-lib-jsonc`, `luci-lib-nixio` и `libuci-lua` закреплены во всех манифестах (`Makefile`, `packaging/dependencies.json`, `build-apk.sh`, `build-ipk.sh`, `build.py`), добавлена явная диагностика при отсутствии модулей в `cmd_test_impl`/`cmd_doctor`/`cmd_selftest` и `main.js`.
- **Полное удаление и чистые умолчания (`v0.48.12`):**
  - В `lifecycle.sh` исправлен deadlock при `apk del`: `bcw_lifecycle_remove` больше не захватывает повторно `bcw_policy.lock`, добавлена BusyBox-совместимая обёртка `bcw_lifecycle_run_bounded`.
  - При удалении пакета очищаются конфиги, стратегии, списки доменов, временные файлы и кэш LuCI при сохранении бинарников в `/opt/zapret2`.
  - После чистой установки пресеты отключены и не содержат устаревших стратегий до первого подбора; автоприменение, фильтр «Мёртвые кластеры googlevideo» и первичное определение ASN (`provider_detect`) включены сразу.

## 2. Стабилизация «Эволюции» и памяти стратегий (`v0.48.13`)

- **Опрос и защита фонового прогона:**
  - В `main.js` исправлен `ReferenceError` в `refreshEvolution()`, а в `v0.48.14` добавлены `evoPollRetry` и `scheduleEvoPoll()` для переживания кратковременных сбоев `rpcd` / пустого stdout без остановки автоопроса.
  - `_scan_status_stale()` не убивает живой прогон эволюции (`/tmp/bcw_evolve.running`), `cmd_evolve_start` проверяет `scan_busy` и отвязывается через `setsid`, а пробные применения не затирают `.last_good_config` и не плодят `.bak.*`.
  - Добавлен тумблер ночного обучения (`cron_evolve`), пропуск выключенных пресетов в `cmd_evolve_nightly` и асинхронный `runLongHelper` для `catalog_fetch` / импорта.
- **Память стратегий и `evolve.lua`:** исправлен порядок аргументов `mem filter` и атомарная запись в `strategy_memory.lua`; исправлено имя блоба `blob_tls_clienthello_www_google_com`, флаг `no_quarantine` для не-JSON отчётов и слияние `history`/экспорта по родственным ключам провайдера.

## 3. TSPU 3.0 — Этапы 1 и 2 (`v0.48.14`)

- **Браузерный 2-пакетный TLS 1.3 ClientHello в Rust-сканере (`src/config.rs`, `src/main.rs`, `src/network/http_client.rs`):**
  - Глобальный флаг `--tls-hello=browser|compact` (по умолчанию `browser`), хранится через `AtomicBool` (без 64-битных атомиков — безопасно для `mips`/`mipsel`).
  - `make_tls_config_with_hello()` ставит `rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768` первым для TLS 1.3, формируя ~1700-байтный 2-пакетный ClientHello (>1400 Б); режим `compact` и TLS 1.2 (включая DoH `fetch_https_body`) остаются компактными (<600 Б).
- **Новые техники и классификация (`blockcheckw-helper`, `evolve.lua`):**
  - В `generate_smart_probe_corpus` добавлено семейство `Family 12 TSPU 3.0`: `tls_client_hello_clone:blob=hs1/hs2`, `send:repeats=2`, `--payload=all` с дозированным `badsum:pos=2:nodrop:repeats=4|2` и data-phase split без фейков. В `evolve.lua` закреплён инвариант: `blob=hs*` генерируется/скрещивается только вместе с `tls_client_hello_clone:blob=hs*`.
  - В `blockcheckw-helper` добавлены `_net_doh4()`, `_net_sni_vs_ipdrop()` (проба чужого SNI `www.cloudflare.com`), команда `transport_check` и поле `transport_class` (`sni`, `ipdrop`, `open`, `+freeze`) в `netcheck`.
- **Мульти-узловой GGC и жадный `circular` (`dead_clusters.lua`, `circular-builder.lua`, `blockcheckw-helper`):**
  - `dead_clusters.lua google_nodes` оставляет реальные `rrN---sn-*.googlevideo.com` с IP из префиксов Google ASN15169 (отсекая локальные ISP-кэши) и дедуплицирует по кластеру `sn-*`.
  - `blockcheckw-helper yt_multinode [N]` собирает узлы (при отсутствии прямых Google-IP в `dead_ggc_hosts.txt` добирает из `YT_GOOGLE_GGC_FALLBACK_HOSTS`) и проверяет доступность по `/generate_204`.
  - `circular-builder.lua` получил семейства `clone` / `send_echo` / `data_badsum`, анти-адаптивный режим `rotor` (`fails=1:time=30:retrans=2`), 8-й аргумент `nld` (`2|3`, в `cmd_start` для `youtube`/`googlevideo` передаётся `nld=3`) и жадный set-cover (`select_greedy_multinode`) для JSON-матриц с автоподнятием `nld=3`.

## 4. Живой журнал прогона сканера и устойчивость helper (`v0.48.15`–`v0.48.17`)

- **Живой «📜 Журнал прогона» в обычном поиске (`main.js`, `blockcheckw-helper`):**
  - Под полосой прогресса добавлен `#bcw-scan-logwrap` (`#bcw-scan-log` + индикатор `#bcw-scan-logstate`) с умной автопрокруткой и сохранением карточки после завершения/ошибки (`resetScanUI(true)`) и при перезагрузке страницы (`unifiedScanCard`).
  - `format_scan_log_tail()` обновляет `status.log` из `/tmp/blockcheckw_run.log` на каждом опросе `cmd_status`, убирает ANSI-коды, многострочные JSON-отчёты `{ "schema": 1 ... }` и строки `neighbours`, а NDJSON-прогресс сворачивает в одну обновляемую строку; Фаза 1 запускается в фоне с `--progress` (`15% → 34%`).
- **Надёжность под `set -u` и `/proc` (`v0.48.16`):**
  - `write_status()` использует безопасные умолчания `${1:-idle}` .. `${4:-}`, запись `$PID_FILE` защищена `[ -n "${PID_FILE:-}" ]`, а циклы ожидания Фазы 1 и 2 проверяют дочерний процесс через `_bcw_proc_alive()` (`/proc/$pid/status`, отсекая `State: Z` зомби без вызова `kill -0`, что также не конфликтует с mock `kill()` в `tools/test_engine_helper.sh`).
- **Совместимость `install.sh` и `pkg_update` с OpenWrt `opkg` (`v0.48.17`, issue #21):**
  - Убран некорректный dpkg-флаг `--force-architecture` (`opkg: unrecognized option: force-architecture` на OpenWrt 24.10 / `mipsel_24kc`); вместо него `opkg --add-arch "${arch}:5" install` вызывается только когда `DISTRIB_ARCH != PKG_ARCH`, иначе выполняется штатный `opkg install "$file"`.

## 5. Прямая и автоматическая публикация геномов в GitHub (`v0.48.18`)

- **Cloudflare Worker relay и GitHub Actions:**
  - `cloudflare/genome-relay/` (`worker.js`, `wrangler.toml`, `README.md`) принимает `POST /v1/genomes` (лимит 64 КБ, rate limit 60 с на IP+ASN, проверка `isSafeNfqwsArgs`, удаление IPv4) и отправляет `repository_dispatch` (`genome-submit`) в репозиторий через секрет `GITHUB_TOKEN`.
  - `.github/workflows/genome-intake.yml` и `scripts/merge_genome_catalog.py` повторно проверяют payload, удаляют IPv4, ранжируют по нижней границе Wilson (до 100 геномов) и атомарно обновляют `genomes/<ASN>.json` + `genomes/index.json` в `main`.
- **Роутер, приватность и LuCI (`evolve.lua`, `blockcheckw-helper`, `main.js`):**
  - `evolve.lua` (`mode_export` / `sanitize_provider`) и `blockcheckw-helper` (`_catalog_sanitize_provider`, `cmd_catalog_publish`) очищают домашний публичный IPv4 в строке провайдера.
  - В `blockcheckw-helper` добавлены `CATALOG_UPLOAD_URL_DEFAULT`, `cmd_catalog_upload_config_get`, `cmd_catalog_upload_config_set`, `cmd_catalog_upload`, фоллбэк `_catalog_ensure_host_bypass` при блокировке ТСПУ (`rc` 28/35/56) и автозагрузка в конце `cmd_evolve` при `catalog_auto_upload == 1`.
  - В `main.js` кнопка **«⬆ Загрузить на GitHub»**, настройка адреса Worker (**«⚙ Адрес Worker»**) и тумблер **«Автозагрузка геномов на GitHub после эволюции»** интегрированы в панель эволюции; добавлены регрессии в `tools/test_genome_intake.py`, `tools/test_audit_fixes.py` и `tools/test_evolution_ui.js`.

## 6. Собственный Lua-движок обхода ТСПУ (`zapret-wizard-dpi.lua`, `v0.49.0`)

- **5 кастомных техник Этапов 1 и 2 (`openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lua/zapret-wizard-dpi.lua`):**
  - `temporal_choke` — отправка хвоста сразу, опциональная приманка и отложенная отправка головы через `timer_set` (`5–80` мс) против stateful TCP-реассемблинга DPI.
  - `sni_shadow_overlap` — теневой браузерный ClientHello с российским SNI из `WIZ_RU_SNI_POOL` (16 доменов) и обратным разрезом реального SNI.
  - `tls_rec_poison` — инжект TLS framing-заголовков (`appdata` `0x17 0x03 0x03`, `ccs` `0x14 0x03 0x03`, `splitrec`) на offset `0` без сдвига длины TCP-потока и с разрезом реального ClientHello на границе TLS-записи.
  - `data_phase_shield` — управление окном до рукопожатия (`wsize` или `wsize=0` для Discord), разрез первых `N` пакетов `tls_app_data` и автоотключение через `instance_cutoff_shim()`.
  - `poly_rotor` — полиморфная ротация 4 веток на каждый поток со смещением позиций/SNI/таймингов и переключением ветки по `is_retransmission()` (ограниченный LRU на 256 хостов).
- **Интеграция, тесты и живая проверка:**
  - Модуль подключается в `/etc/init.d/zapret2wizard`, `engine.sh` и Rust-сканере (`src/config.rs`: `CoreConfig::nfqws2_env` + `env_includes_wizard_dpi_lua_when_present`).
  - Добавлена **Family 13** в `blockcheckw-helper`, ортогональная классификация в `circular-builder.lua`, мутации и генерация в `evolve.lua` (`BCW_WIZARD_DPI=1`), а также регрессии `tools/test_wizard_dpi.py` в `.github/workflows/ci.yml`.
  - Проверено на живом `Xiaomi Mi Router AX3000T` (`OpenWrt 25.12.6`, `AS25490`): все 5 техник открыли `www.youtube.com` с `HTTP 200` (`960–964 КБ`, `0.598s`–`1.072s`).

## 7. Редизайн LuCI, пользовательские пресеты доменов и 3-уровневый Автопилот (`v0.50.0`)

- **Консольный дашборд LuCI (`main.js`):**
  - Единая шапка со статусом службы, пилюлей Автопилота (`🛡 Автопилот`), центром уведомлений (`🔔`, `bcw_notifications.json`), 4 KPI-карточками и 5 вкладками: «🎛 Пульт и Сканер», «🧬 Эволюция», выделенная «📋 Списки доменов», «📜 Журнал» (с фильтрами категорий) и «🩺 Диагностика и Система».
  - Полная изоляция переменных светлой и тёмной палитры (`GitHub Primer Dark/Light`) для корректного отображения поверх тёмной темы `footstrap`.
- **Пользовательские пресеты `custom_*` и исправление запуска поиска (`blockcheckw-helper`, `main.js`):**
  - Удалён конфликтующий пресет «Свои домены», вместо него в «Мои пресеты доменов» добавлено создание независимых пресетов (`custom_preset_create/list/update/delete`) с собственным списком доменов и отдельной секцией стратегии `BlockcheckW_Custom_<slug>`.
  - `cmd_start_bg()` синхронно валидирует цель и немедленно сбрасывает `$STATUS_FILE` / `$LOG_FILE` до старта фонового подбора, исключая повтор результатов прошлой сессии.
- **3-уровневое самовосстановление (`init.d/zapret2wizard`, `blockcheckw-helper`):**
  - Уровень 1 (`1–3 с`): `circular` / `poly_rotor` внутри `nfqws2`. Уровень 2 (`60 с`): сторож `canary=1` по умолчанию опрашивает активные пресеты, `youtubei` и `dead_ggc`, обновляет `/tmp/bcw_live_health.json` и при 2 сбоях подряд выполняет авторемонт с cooldown `1800 с` и уведомлением. Уровень 3 (`0 с`): кнопка «🚑 Починить сейчас» (`repair_now`).
- **Расписание и память «Эволюции» по пресетам (`evolve.lua`, `blockcheckw-helper`, `main.js`):**
  - Модалка обучения переименована в «🗓 Обучение» с выбором произвольного времени `<input type="time">` (`cmd_evolve_night_set --time HH:MM`).
  - `evolve.lua` записывает `target` / `targets` и отдаёт `by_target` / `schedule` в `mode_status`; UI фильтрует таблицу геномов по пресетам и применяет выбранный геном прицельно к нужному пресету.
- **Тесты (`tools/test_v050_redesign.py`):** добавлен отдельный набор офлайн-тестов в `.github/workflows/ci.yml`.
- **Хотфикс `v0.50.1` (`init.d/zapret2wizard`, `blockcheckw-helper`):** закрыт унаследованный `fd 1000` (`procd_zapret2wizard.lock`) в фоновых процессах canary/dead_clusters, в `cmd_diag()` добавлен `timeout 3` с быстрым фоллбэком, добавлен `_domain_resolvable_ipv4()` + фильтр голых IPv4 и пропуск `curl rc=6` при автовыборе пробы (устранён `DNS resolve failed` на списках с неразрешаемыми доменами), а `cmd_canary_run()` пропускает замеры во время сканирования/ремонта.

## 8. Апгрейд алгоритма подбора стратегий (`v0.50.2`)

- **Pre-flight диагноз и фильтрация по протоколам (`blockcheckw-helper`):** добавлена функция `diagnose_block_type()` (`ip_blocked`, `sni_blocked`, `data_throttle`, `open_or_soft`), семейства 10–13 получили `tls12`-представителей, а Фазы 1–3 фильтруют корпус под реально выбранные протоколы.
- **Полный отпечаток DPI и Фаза 2:** `probe_eval` и `generate_adaptive_corpus` распознают и развивают семейства `ipfrag`, `reverse`, TSPU 3.0 (`clone`, `send_echo`, `data_badsum`) и 5 приёмов Wizard Lua DPI, используют измеренный `fake_ttl` и вычитают кандидатов, уже проверенных в Фазе 1.
- **Фаза 3 и рейтинг автоприменения:** `blockcheckw check` включён для пользовательских пресетов `custom_*` и соцсетей; при отборе топ-3 учитываются `verified`, `coverage`, число протоколов, `EWMA`-скорость и полная классификация семейств (не схлопывая `wssize + hostfakesplit` и `wssize + multidisorder`).
- **Circular и Эволюция (`circular-builder.lua`, `evolve.lua`):** `build_circular()` сохраняет `--payload=all` для `data_phase_shield`/`badsum:pos=2:nodrop`/`wssize` и выделяет `ipfrag`; `compose_genome()`/`crossover()` сохраняют связку `hostfakesplit + split`.
- **Живая проверка (`AX3000T`, `AS25490`):** на `preset_instagram` pre-flight определил `sni_blocked`, Фаза 1 нашла 14 стратегий по 10 семействам (включая Wizard Lua и `ip_ttl=9`), Фаза 3 подтвердила 6 TLS 1.3 + 2 TLS 1.2 стратегий полной передачей 3/3 (903–1546 мс), `circular-builder.lua` и `evolve.lua gen` отработали чисто, служба восстановлена.

## 9. Апгрейд перебора стратегий и фикс UI уведомлений (`v0.50.3`)

- **Алгоритм «Перебрать найденные стратегии» (`blockcheckw-helper`):** добавлены round-robin чередование кандидатов по семействам DPI, фильтрация забаненных и текущей активной стратегии, два режима прогона (`fast` до первой `3/3` и `best` с замером всех N и выбором лидера по скорости), POSIX-лимит 240 с на кандидата с heartbeat каждые 20 с, блокировка `canary` через `/var/run/bcw_applyall.lock` и защита от бана при таймаутах и инфраструктурных ошибках (`bcw_apply_accepted`).
- **Устойчивость отката и переприменения лидера (`blockcheckw-helper`):** `apply_all_cleanup()` безусловно перезапускает `zapret2wizard` при откате и ждёт поднятия `nft table inet zapret2wizard`; `_scan_foreign_conflicts()` игнорирует собственную таблицу `bcwprobe` и очередь `--qnum=65302`; `cmd_apply_bg`/`cmd_apply_all_bg` создают `/var/run/bcw_ops`, закрывают FD `3..9` и используют единый `run_id`; переприменение лидера выполняет до 2 попыток с паузой 3 с и автоматически сохраняет уже активного подтверждённого кандидата (`last_applied`) при сбое.
- **Панель подтверждённых кандидатов и потоковый журнал (`main.js`):** модальное окно перебора поддерживает выбор `fast`/`best`, «Журнал прогона» в реальном времени стримит прогресс перебора, а ниже выводится карточка **«🏆 Подтверждённые кандидаты перебора»** (`#bcw-batch-winners`) с кнопками копирования и прямого применения любого победителя.
- **Фикс поповера уведомлений `🔔` (`main.js`):** `.bcw-header-actions` выровнена по правому краю (`margin-left: auto`), а `.bcw-notif-popover` переведён на `position: fixed` с расчётом координат от `btnNotifEl.getBoundingClientRect()` (`positionNotifPopover`), зажимом в границах viewport и закрытием по `Escape`.
- **Тесты (`tools/test_apply_all.py`):** добавлен отдельный набор из 5 офлайн-тестов в `.github/workflows/ci.yml`.

## 10. Устойчивость результатов, Автопилот 2.0, Эволюция и Диагностика (`v0.50.4`–`v0.50.5`)

- **Хотфикс `v0.50.4` (`lifecycle.sh`, `blockcheckw-helper`, `init.d/zapret2wizard`):** `bcw_policy.lock` сохраняет PID владельца и автоматически эвиктит мёртвый/устаревший (>120 с) lock, исключая вечную блокировку Start/Stop/Remove и автообновлений.
- **Постоянное хранилище результатов (`blockcheckw-helper`):** `RESULTS_DIR` перенесён из `/tmp/bcw_results` в `/etc/zapret2wizard/results` (атомарная запись, миграция со старого пути, защита от затирания пустым `[]` при повторном скане).
- **Вкладка «🩺 Диагностика и Система» и ТСПУ (`main.js`, `blockcheckw-helper`):** единая 2-колоночная сетка `.bcw-diag-grid` / `.bcw-diag-card` и унифицированные кнопки `.bcw-diag-btn`, полноширинная карточка `#bcw-tspu-card` с исправленным выводом `tls12.notes`/`tls13.notes`, модалкой домена, прогресс-баром и FD-безопасным фоновым `cmd_tspu_class`.
- **Автопилот 2.0 (`blockcheckw-helper`):** проба `_canary_probe_url` с диапазоном `0-32767`, контролем `5xx`/0 Б и 1 ретраем, проверкой YouTube CDN (`i.ytimg.com`), агрегацией статуса по всем включённым пресетам, 3-ступенчатым `_canary_auto_heal` (DNS/NFT/рестарт → проверенный резерв → прицельная эволюция с 2ч backoff) и авто-поднятием сторожа.
- **Оптимизация Эволюции и спойлеры (`evolve.lua`, `blockcheckw-helper`, `main.js`):** исключено попадание `ok=0` кандидатов в таблицу проверенных геномов (24ч `failed`-кэш + автоочистка старого мусора), добавлена target-приоритизация в `mode_gen`, подсев из `/etc/zapret2wizard/results/<target>.json`, round-robin `shortlist` по семействам DPI, ранний выход при провале серии тестов, многокритериальный выбор лидера и сворачиваемые спойлеры `<details class="bcw-evo-spoiler">` во вкладке Эволюция.

## 11. Оптимизация YouTube/Shorts, Мёртвые GGC 2.0 и детектор прокси `youtubei` (`v0.50.6`)

- **Мёртвые кластеры googlevideo 2.0 (`dead_clusters.lua`, `blockcheckw-helper`):** добавлены режимы `conntrack` и `merge`, пассивный перехват зависших `SYN_SENT`/`[UNREPLIED]` подключений LAN-клиентов к Google GGC (`:443`) раз в 60 с в Автопилоте (`dead_clusters_conntrack_tick`) с исключением базовых Google web/API IP, проверка `dead_clusters_probe` по TCP + TLS ≤ 1.8 с и исправление счётчика `dead_ggc.blocked_count` в `bcw_live_health.json`.
- **Защита data-фазы YouTube против обрывов Shorts/Onesie (`blockcheckw-helper`, `evolve.lua`):** приоритет стратегий с `wssize`/`data_phase_shield` при автоподборе (`BCW_PICK_TARGET`), в round-robin переборе `apply_all` и в рейтинге `evolve.lua`, плюс проверка GGC TLS/latency (`generate_204`, ≤ 2.5 с) в `probe_youtube_video_host`.
- **Детектор гео-рассинхрона и стороннего прокси `youtubei` (`blockcheckw-helper`, `main.js`):** `cmd_yt_geo_check` (чистый Lua 5.1) декодирует 2-байтный код страны из protobuf `visitorData` (`www.youtube.com` vs `youtubei.googleapis.com/youtubei/v1/guide`) и фиксирует прокси-аномалию `TCP ≤ 25 мс / TLS ≥ 150 мс`; результаты встроены в `youtube_audit`, Автопилот (кэш 30 мин + уведомление), `doctor` и полосу «⚡ Автозащита YouTube».
- **Flow Offloading (`init.d/zapret2wizard`, `blockcheckw-helper`):** удалены неработающие межтабличные правила `flow add @ft`, добавлены предупреждение в `syslog` и раздельные подсказки по отключению `sw`/`hw` Flow Offloading в `cmd_doctor`.
- **Тесты (`tools/test_youtube_optimizations.sh`):** добавлен офлайн-набор проверок `conntrack`/`merge`, TCP+TLS пробы, `yt_geo_check` (`RU`/`DE` `visitorData`) и `init.d`, подключён в `.github/workflows/ci.yml`.

## 12. Аудит пересечений со сторонними службами роутера (`v0.50.7`)

- **Анализатор пересечений (`service_overlap.lua`, `blockcheckw-helper`):** добавлен строго read-only аудит `service_overlap_audit [--all|--cached|--cached-only]` — собирает сторонние процессы (`sing-box`, `xray`, `mihomo`, `AdGuardHome`, `byedpi` и др.), nft-таблицы (`podkop`, `homeproxy`, `passwall`, `pbr`), туннельные интерфейсы, правила `dnsmasq` (`nftset`/`ipset`/`address`), подсказки из конфигов прокси и живые сетевые замеры (IP/Fake-IP `198.18.0.0/15`, `ip route get`, `TCP ≤ 25 мс / TLS ≥ 150 мс`, гео-рассинхрон `youtubei`).
- **Классификация и Автопилот (`blockcheckw-helper`):** каждый пресет получает статус `partial_conflict` (🔴), `dns_issue` (🟠), `full_tunnel` (🟡) или `clean` (🟢) с готовым списком `exclude_domains`; Автопилот обновляет кэш `/tmp/bcw_service_overlap.json` раз в час только при наличии сторонних служб, а `cmd_live_health` и `cmd_diag` подтягивают сводку.
- **Интерфейс LuCI (`main.js`):** во вкладке «🩺 Диагностика и Система» добавлена карточка `#bcw-overlap-card` («🔀 Пересечения со сторонними службами») с режимом «Все пресеты», детализацией по доменам и 1-клик копированием исключений (обычный список + JSON `domain_suffix` для `sing-box`/`Podkop`); на «🎛 Пульт и Сканер» добавлен кликабельный бейдж `⚠ Конфликт с прокси`.
- **Тесты (`tools/test_service_overlap.sh`):** офлайн-проверка парсера `dnsmasq`, всех 4 статусов пресетов + Fake-IP, e2e `cmd_service_overlap_audit` и привязок `main.js` под `sh` и `busybox ash`.

## 13. Стабилизация Автопилота после скана и умный пул Meta IP (`v0.50.8`)

- **Защита от гонки после скана/рестарта (`blockcheckw-helper`):** `_canary_post_op_grace()` сбрасывает счётчики `/tmp/bcw_canary_fails.*` и выставляет 20-секундный grace period (`/tmp/bcw_canary_grace.ts`) при каждом `restart_dpi_service`, исключая ложный авторемонт соседних пресетов сразу после скана.
- **Мгновенный сброс статуса `repairing` (`blockcheckw-helper`):** `_canary_lh_mark_target()` атомарно обновляет `bcw_live_health.json` сразу по завершении Этапа 1/2/3 авторемонта, убирая 60-секундное зависание «чинится» / «Авторемонт сервиса…».
- **Живой пул Meta-edge для Instagram (`blockcheckw-helper`):** `dns_fix_instagram_locked()` проверяет кандидатов из свежего DNS (`1.1.1.1`/`8.8.8.8`) и резервного пула (`157.240.205.174` и др.) по TCP-коннекту вместо слепого хардкода `57.144.248.34`.

## 14. Конструктор Circular-связки и устойчивость XHR при обновлении (`v0.50.9`)

- **Конструктор Circular-связки (`circular-builder.lua`, `blockcheckw-helper`, `main.js`):**
  - В `circular-builder.lua` добавлен 9-й аргумент `exact` (сохраняет точный список и порядок стратегий пользователя с дедупликацией и сохранением `--payload=all` для `data_phase_shield`/`wssize`), а также безопасный `pcall` вокруг `require("luci.jsonc")` с fallback на `dkjson`/заглушку.
  - В `blockcheckw-helper` добавлены `cmd_circular_build` (мгновенный read-only JSON-предпросмотр без зависимости от `luci.jsonc`, автовыбор `nld=3` для YouTube и `nld=2` для остальных) и 3-й режим `cmd_apply_all --mode circular` (ранний выход после 3 подтверждённых `3/3` стратегий из разных семейств DPI → сборка и проверка Circular-связки → автооткат на лучшего одиночного лидера при сбое).
  - В `main.js` убраны кнопка `⚖️` (заменена на чекбокс `☑` для Circular + `📋`) и блок `circularToggleBox` с Пульта; добавлены 3-й режим в модалке перебора, кнопка **«🔄 Собрать Circular из победителей»** в `#bcw-batch-winners`, кнопка **«🔄 Собрать Circular»** (`#bcw-btn-build-circular`) в `batchBar` и модалка `openCircularBuilderModal()` с предпросмотром и выбором `loop`/`rotor`/`final` + `fails`.
- **Защита от обрыва XHR при обновлении (`main.js`):** `runLongHelper` и `doRunUpdate` обрабатывают `XHR request aborted` / `aborted by browser` / `502–504` во время перезапуска `rpcd`/`uhttpd` как временный разрыв связи и восстанавливают отслеживание статуса обновления.
- **Тесты (`tools/test_circular_builder_modes.sh`):** офлайн-проверки `exact`-режима `circular-builder.lua`, `cmd_circular_build`, `cmd_apply_all --mode circular` (ранний выход + фоллбэк) и привязок `main.js` под `sh` и `busybox ash` в `.github/workflows/ci.yml`.

## 15. Апгрейд движка до `zapret2 v1.0.9`, `wssize_fixer`, `-#hs1` и `!`/`^` в хостлистах (`v0.51.0`)

- **Встроенный движок `zapret2 v1.0.9` (`openwrt/engine/nfqws2-linux-*`, `lua/zapret-*.lua`):** обновлены все 8 статических бинарников OpenWrt и 6 базовых Lua-модулей (с проверкой официального `sha256sum.txt`). Получены багфиксы `ipfrag2`/`ip_len`, ненулевой UDP checksum (`0xFFFF`), `conntrack`/`OOB`/`unaligned read`, оптимизация `b_debug`, починенный `stopif` и улучшенный `standard_success_detector` в `zapret-auto.lua`.
- **`wssize_fixer` + авто-keepalive nftables (`init.d/zapret2wizard`, `blockcheckw-helper`, `evolve.lua`):**
  - В `init.d/zapret2wizard` (`apply_nft_firewall`) при наличии `wssize_fixer` в сгенерированном конфиге автоматически снимается лимит `ct original packets 1-25` для TCP `80, 443` (`comment "wssize_fixer keepalive"`), сохраняя прежние правила без накладных расходов CPU для обычных стратегий.
  - `wssize_fixer:wsize=1:scale=6` добавлен в Family 7 (non-discord), Фазу 2, YouTube-приоритет (`yt_data_tier=2`, выше обычного `wssize`), `circular-builder.lua` (`--payload=all`) и `evolve.lua` (исправлен порядок `prefix` перед `--payload=` в `build_genome`).
- **Отрицательная длина блоба `-#hs1` (`blockcheckw-helper`, `evolve.lua`, `scripts/merge_genome_catalog.py`, `cloudflare/genome-relay/worker.js`):** добавлены пробы и мутации `tls_client_hello_clone:blob=hs1` + `fake:blob=hs1:tcp_seq=-#hs1:badsum|tcp_md5`, а символ `#` разрешён в белом списке `--lua-desync=` каталога геномов.
- **Локальные исключения `!` / `^` и проверка профилей (`blockcheckw-helper`, `main.js`, `uci2config`):** `_hl_entry_valid` и `parseDomainTokens` принимают `!домен`, `^домен`, `!^`/`^!` (при этом `probe_domain` и запуск скана отфильтровывают `!`-исключения); `uci2config --check` выполняет `nfqws2 --dry-run` и выводит предупреждения о недостижимых профилях.
- **Тесты (`tools/test_zapret2_v109.sh`):** 29 офлайн-проверок (`sh` + `busybox ash`) в `.github/workflows/ci.yml` и обновление Lua-мока в `tools/test_wizard_dpi.py`.

## 16. Универсальный ремонт IP-блокировок через DoH + нейтральный TLS для всех пресетов (`v0.51.1`)

- **Замена и снятие собственных протухших DNS-пинов (`lifecycle.sh`):** добавлены `bcw_lifecycle_dns_is_owned`, `bcw_lifecycle_dns_remove_owned` и `bcw_lifecycle_dns_replace_owned`. Ранее `bcw_lifecycle_dns_add` отказывался перезаписывать даже наш собственный мёртвый пин из `/etc/zapret2wizard/dns-owned`, навсегда оставляя заблокированный по IP адрес в `dnsmasq`. Пользовательские записи вне `dns-owned` по-прежнему защищены от изменений.
- **Универсальный подбор живых edge-IP (`blockcheckw-helper`):** `_dns_doh4_all` (DoH Cloudflare/Google + резервный `nslookup` с фильтром Fake-IP), `_dns_ip_passes_neutral_tls` (проверка реального TLS handshake с нейтральным SNI `www.cloudflare.com`), `dns_pick_live_edge_ip` и `dns_fix_target_ip` охватывают **все пресеты** (`Instagram`, `Discord`, `X`, `Twitch`, `YouTube`, `Общие сайты`, пользовательские пресеты). При провале всех IP собственный мёртвый пин снимается вместо принудительного хардкода `157.240.205.174`.
- **Pre-flight перед сканом и Автопилот (`blockcheckw-helper`):** при `diagnose_block_type == ip_blocked` на любом пресете `cmd_start` и Этап 1 `_canary_auto_heal` автоматически запускают `dns_fix_target_ip` и перепроверяют доступность.
- **Модалка «Результат поиска» (`main.js`):** убран вывод буквального `null`, при `block_type = ip_blocked` выводится честное предупреждение об IP-блокировке (вместо ложного «✓ Текущая стратегия работает»).
- **Тесты (`tools/test_dns_edge_repair.sh`):** 7 офлайн-проверок (`sh` + `busybox ash`) в `.github/workflows/ci.yml`.

## 17. Переосмысление вкладки «Эволюция», стабильный ключ провайдера и прозрачное обучение по расписанию (`v0.51.2`)

- **Стабильный ключ провайдера без IP (`evolve.lua`):** `mode_provider()` теперь очищает вывод `blockcheckw` от хвоста `| IP | City, Region, CC`, любых IPv4/IPv6 и переменного `block_type` (формируя стабильный ключ `AS12389_PJSC_Rostelecom` вместо `..._37.78.194.157_..._sni_blocked`). Смена динамического IP провайдера больше не сбрасывает счётчик геномов в `0`, а `failed_count` агрегируется по всем `sibling_providers` того же ASN.
- **Прозрачное обучение по расписанию (`blockcheckw-helper`, `evolve.lua`):**
  - Добавлена настройка `zapret2wizard.main.evolve_mode` (`weekly` — при сбое + профилактика в воскресенье, или `daily` — ежедневно) через `cmd_evolve_night_set --mode weekly|daily`.
  - Введён `_evolve_record_nightly()` — каждый запуск или пропуск `cmd_evolve_nightly` записывается в `/etc/zapret2wizard/.evolve_nightly_last.json` и возвращается в `evolve_night_get` (`last_run`) и `evolve_status` (`nightly_last`, `schedule.mode`).
  - `preset_youtubei` исключён из Эволюции и ротации cron (у YouTube API отдельный авторемонт).
- **Быстрый сброс банов (`strategy_memory.lua`, `blockcheckw-helper`):** добавлены команда `unban_all` и обёртка `memory_unban_all`, очищающие только временные 7-суточные баны (`d.banned = {}`) без удаления кэша доменов и базы проверенных геномов.
- **Упрощённый интерактивный UI вкладки «🧬 Эволюция» (`main.js`):**
  - Человекочитаемый вывод провайдера (`fmtProviderLabel`), вынос «🌐 Каталог по ASN» в верхнюю панель, скрытие «⏹ Отменить эволюцию» в режиме простоя, раскрытый по умолчанию список «🏆 Проверенные стратегии провайдера» с кнопкой «⚡ Применить» и CTA-кнопкой загрузки каталога при пустой базе.
  - Удалены некликабельный блок «📈 История поколений» и громоздкие неинтерактивные простыни «Топ рецептов» / «Последние неудачные рецепты» из L1/L2 (заменены на компактный спойлер «⚙ Кэш доменов и баны (L1/L2)» с кнопкой «🧹 Сбросить баны»).
- **Тесты:** расширены `tools/test_v050_redesign.py` (47 проверок Python) и `tools/test_evolution_ui.js` (10 проверок Node VM).

## 18. Строгий фильтр `3/3` для победителей перебора и полировка интерфейса всех 5 вкладок (`v0.51.3`)

- **Подтверждённые кандидаты перебора (`main.js`):** введена `isFullBatchPass()` — в блоке «🏆 Подтверждённые кандидаты перебора» и в «🔄 Собрать Circular из победителей» теперь участвуют только стратегии со стабильностью `3/3` (`status === 'ok'` и `ok >= total`), нестабильные (`1/3`, `2/3`) скрыты; убрано отображение `· 0 КБ` для ответов `< 512 Б`.
- **Полировка вёрстки всех 5 вкладок (`main.js`):**
  - Компактная однострочная верхняя шапка (`bcw-theme-select` по содержимому, лаконичный бейдж «Служба активна», единая высота контролов).
  - Короткие теги приёмов в сайдбаре (`shortStrategyTag`) вместо обрезанного `--...`, компактные кнопки `.bcw-mini-action-btn` и `.bcw-svc-edit-btn`.
  - Пропорциональная CSS-сетка 4 кнопок на Пульте (`height: 38px`), выравнивание кнопок «Починить сейчас» / «Редактировать» в шапке активной стратегии, скрытие дублирующего бейджа `N шт.`, единая кнопка `.bcw-diag-btn` в переборе, списках доменов и журнале, кастомный шеврон на `.bcw-select`, чистые отступы `.bcw-diag-btn-grid` и удаление двойной рамки вокруг `#bcw-mem-spoiler` в Эволюции.

## 19. Фикс вечного deadlock замка `cmd_apply` (issue #20) и прозрачные логи авто-применения (`v0.51.4`)

- **Защита от вечной блокировки `/var/run/bcw_apply_runtime.lock` (`blockcheckw-helper`):**
  - Введён zero-fork хелпер `_bcw_cur_pid_into` (чтение первого поля `/proc/self/stat`) — в BusyBox `ash` подоболочки и пайпы теперь записывают свой реальный PID, а не `$$` вечного родительского демона (`cmd_canary_run`) или `cmd_apply_all`.
  - Добавлены `$lock/ts`, автоснятие протухшего замка (`>360с`, мёртвый/чужой PID, пустой каталог `>5с`) и дублирующая очистка замка после возврата подоболочки.
- **Прозрачное авто-применение и чистый таймаут перебора (`blockcheckw-helper`):** `cmd_start` ждёт до 15 с освобождения параллельного замка, логирует точную причину отказа каждого кандидата в журнал прогона и не тратит кандидатов 2–3 при блокировке/конфликте; `_apply_all_run_apply` при таймауте дополнительно завершает дочерний подпроцесс `apply`.
- **Честная модалка ошибки (`main.js`):** `applyFailureSummary` возвращает `isHelperErr`, а `showApplyFailureModal` при отказе на входе сообщает «Применение не запускалось — текущая конфигурация не изменена».
- **Тесты (`tools/test_v050_redesign.py`):** добавлен `test_cmd_apply_lock_subshell_pid_and_stale_ttl` (53 Python-теста + 10 Node UI + shell-наборы).

## 20. Умный мульти-доменный подбор для «Общих сайтов», Cross-Preset Seed и Cloudflare/zapret1-пробы (`v0.51.5`)

- **Мульти-доменный подбор (`blockcheckw-helper`):** добавлены `_bcw_is_cf_ip`, `_bcw_pick_blocked_domain_from_list`, `_bcw_persist_probe_domain`. Если выбранный домен пробы открывается без обхода (`open_or_soft`, например `nnmclub.to`), helper автоматически переключается на первый SNI-заблокированный домен из этого же списка (предпочитая не-Cloudflare IP), а при `0` стратегий на первом домене (например `rutracker.org`) пробует до 2 резервных заблокированных доменов из списка и закрепляет рабочий домен пробы в UCI. При `All protocols are available without bypass` выводится честный `block_type=not_blocked` вместо ложного «Ничего не подошло».
- **Cross-Preset Seed + Family 14 + HTTP-пробы (`blockcheckw-helper`):** рабочие одиночные стратегии с других активных пресетов роутера (`X`, `Discord`, `YouTube`, `Instagram`, `Twitch`) подсеваются в начало Фазы 1 (`_bcw_collect_cross_preset_seeds`); добавлены Cloudflare-safe чистые нарезки (`multisplit`/`multidisorder` без fooling, `seqovl=652`), классические `zapret1`-связки `badseq` и low-TTL sweep (`ip_ttl=4..7`), а также `curl_test_http` при включённом `http`.
- **UI (`main.js`):** исправлен наезд кнопок на Пульте при ~1080px (`repeat(auto-fit, minmax(178px, 1fr))` + `overflow: hidden`) и добавлено отображение `block_type=not_blocked` в модалке «Результат поиска».
- **Тесты (`tools/test_v050_redesign.py`):** добавлен `test_v0515_builtin_multidomain_cross_seed_and_cf_probes`.

## 21. Исправление применения стратегий «Общих сайтов», тегирования `http_req` и переполнения модалок (`v0.51.6`)

- **Применение и проверка «Общих сайтов» (`blockcheckw-helper`):**
  - `_bcw_persist_probe_domain` теперь вызывается сразу при автовыборе домена в `cmd_start` (до Фазы 1, при `open_or_soft` и перед авто-применением), чтобы `cmd_apply`, `cmd_test`, `client_probe_output`, `client_probe_netns` и `dns_doh_repair_dead_pins` всегда проверяли именно тот домен, на котором нашлись стратегии, а не захардкоженный `rutracker.org`.
  - В `cmd_apply_impl` для `builtin|general` добавлен `ensure_preset_hostlist "builtin"` (защита от `--skip` в `uci2config` при отсутствии секции `list_hosts_user`).
  - Для общих и пользовательских сайтов (`builtin|general|domains|custom|custom_*`) в `cmd_test_impl` и клиентском probe включён `allow_4xx`, чтобы `HTTP 403/404` от WAF/Cloudflare при живом TLS-рукопожатии не приводили к ложному откату (а `HTTP 000`/timeout от ТСПУ по-прежнему отклоняются).
- **Чистое тегирование `http_req` (`blockcheckw-helper`):** стратегии `--payload=http_req` без `tls_client_hello`/`--payload=all`/`--new` при слиянии `OUTPUT_SCAN` больше не получают ложный тег `HTTP + TLS1.3`, сортируются после TLS-стратегий и пропускаются в Фазе 3 (`check`), HTTPS авто-применении и переборе (`cmd_apply_all`).
- **Исправления интерфейса (`main.js`):**
  - `bcwShowModal()` и CSS `.bcw-modal-actions` получили `flex-wrap: wrap` и ограничение ширины модалки `min(680px, calc(100vw - 24px))` — кнопки в `showApplyFailureModal` больше не выезжают за левый край окна и оформлены единым компактным `.bcw-diag-btn`.
  - В сайдбаре «Мои пресеты доменов» кнопка переименована в `＋ Создать` с `flex-shrink: 0` и `text-overflow: ellipsis` на заголовке — устранена обрезка `+ Создать пресе`.
  - В `applyStrategyFromCard()` текст «проверяю видео» оставлен только для YouTube.
- **Тесты (`tools/test_v050_redesign.py`):** добавлен `test_v0516_builtin_apply_probe_domain_http_req_and_modal_wrap`.

## 22. Встроенный обход DNS-блокировок (DoH-мост RFC 8484) в `blockcheckw` (`v0.52.0`)

- **Rust DoH-прокси (`src/network/dns_proxy.rs`, `src/network/http_client.rs`, `src/main.rs`):**
  - Добавлена подкоманда `blockcheckw dns-proxy` (UDP → HTTPS RFC 8484 `application/dns-message`), исполняемая до `require_root()` и `acquire_instance_lock()`.
  - Прямые IPv4-апстримы `1.1.1.1` / `8.8.8.8` / `9.9.9.9` / `1.0.0.1` с TLS SNI по `webpki-roots`, in-memory TTL-кэш, лимит конкурентности (64), авто-failover по `AtomicUsize` (MIPS/32-bit safe) и отсев НСДИ-заглушек (`cascadedns.local` / `SERVFAIL` / `REFUSED`).
- **OpenWrt runtime и жизненный цикл (`init.d/zapret2wizard`, `lifecycle.sh`, `blockcheckw-helper`, `etc/config/zapret2wizard`):**
  - Добавлены опции UCI `doh_bypass='1'`, `doh_mode='all'` (по умолчанию — все домены активных пресетов), `doh_port='5354'`.
  - Поднятие `procd`-инстанса `doh` на свободном порту `5354..5364` и генерация `/tmp/dnsmasq.d/zapret2wizard-doh.conf` командами `doh_sync` / `doh_status` / `doh_config_set`.
  - Автоматический пропуск чужих per-domain правил (`nftset`/`ipset`/`server`/`address` от `steer`/`Podkop`/`AdGuardHome`) и глобальных исключений; игнорирование собственного `zapret2wizard-doh.conf` в `cmd_service_overlap_audit`; очистка при стопе/удалении (`bcw_lifecycle_dns_cleanup`) и пропуск `dns-proxy` при проверке активного сканера в `bcw_lifecycle_prepare_remove_locked`.
- **UI (`main.js`):** добавлена карточка «🛡 Встроенный обход DNS (DoH)» в «Диагностика и Система» и бейдж `🛡 DoH` в шапке активного пресета на Пульте.
- **Тесты:** 5 unit-тестов в `src/network/dns_proxy.rs` + `test_v0520_builtin_doh_bypass_sync_foreign_preservation_and_ui` в `tools/test_v050_redesign.py`.
- **Патч `v0.52.1`:** приведены в соответствие с CI форматирование (`cargo fmt`), `clippy` (`#[allow(clippy::too_many_arguments)]` на `post_https_bytes`) и полная изоляция DoH-блока в `init.d/zapret2wizard` под `BCW_ENGINE_ONLY=1` (`tools/test_engine_init.sh`).

## 23. Исправление поиска при активном DoH-мосте и `conf-dir` на OpenWrt 25.12 (`v0.52.2`)

- **Изоляция сканера от `blockcheckw dns-proxy` (`blockcheckw-helper`):** добавлен `_scanner_pids()` (просмотр `/proc/[0-9]*/comm` + исключение `*dns-proxy*` в `cmdline`), переписаны `is_scanner_running()`, очистка `/tmp/blockcheckw.lock` в `cmd_start()` и остановка процессов в `cmd_stop()` — убран ложный отказ «Сканер уже запущен» и зависание UI на `5%`.
- **Поддержка multi-instance `dnsmasq` на OpenWrt 24.10 / 25.12 (`blockcheckw-helper`, `lifecycle.sh`, `init.d/zapret2wizard`):** `_doh_conf_dir()` определяет реальный `conf-dir=` из `/tmp/etc/dnsmasq.conf*` / `/var/etc/dnsmasq.conf*` (например `/tmp/dnsmasq.cfg01411c.d`), удаляет старый файл из `/tmp/dnsmasq.d`, снимает устаревшие собственные записи `#5053`/`#5055`/`#5353`/`#1253` из `dns-owned` и сбрасывает кэш `bcw_service_overlap.json`.
- **UI и диагностика (`main.js`, `blockcheckw-helper`):** `updateDohBadge()` вызывается во всех ветках `updateOverlapBadge()`, в диагностический отчёт добавлена строка `DoH Bypass:`.
- **Тесты (`tools/test_v050_redesign.py`):** добавлен `test_v0522_scanner_ignores_dns_proxy_and_openwrt25_confdir`.

## 24. Keep-Alive пул DoH-моста, оптимизация списков доменов (issue #26) и экосистема RuTracker (`v0.52.3`)

- **HTTP/1.1 Keep-Alive пул в `blockcheckw dns-proxy` (`src/network/dns_proxy.rs`):**
  - Добавлен per-upstream пул `PooledConn` (`MAX_IDLE_CONNS_PER_UPSTREAM = 4`, `IDLE_CONN_MAX_AGE = 45s`, `tcp.set_nodelay(true)`, авто-переподключение при peer-close).
  - Снижена задержка повторных некэшированных DoH-запросов с `~235–450 мс` до `~47 мс` (кэш `~0.2 мс`), при полном сохранении 32-bit/MIPS-совместимости (`AtomicUsize`).
- **Оптимизация списков доменов (`openwrt/.../ipset/*.txt`, `blockcheckw-helper`, issue #26):**
  - Сокращены встроенные списки без потери покрытия: `youtube` `214 → 25`, `discord` `70 → 25`, `instagram` `55 → 14`, `x` `30 → 11`, `twitch` `46 → 43`; в `user` («Общие сайты») добавлены `t-ru.org`, `rutracker.wiki`, `kinozal.guru` (`33 → 36`).
  - В `cmd_hostlists_merge()` добавлена однократная мягкая миграция `_hostlists_compact_migrate()` (маркер `/etc/zapret2wizard/.hostlists_compact_v0523`), очищающая устаревший мусор с сохранением кастомных записей пользователя.
- **Сброс к эталонному списку (`blockcheckw-helper`, `main.js`):** добавлена команда `cmd_reset_hostlist` (`reset_hostlist <target>`) и кнопка «↺ Оптимальный список» во вкладке «Списки доменов» с пересинхронизацией DoH и перезапуском `nfqws2`.
- **Тесты (`tools/test_v050_redesign.py`):** добавлен `test_v0523_compact_hostlists_migration_and_reset`.

## 25. Cloudflare Clean-Edge и фильтрация ECH/HTTPS (type 65) в `blockcheckw dns-proxy` (`v0.52.4`)

- **Автономный Cloudflare Clean-Edge (`src/network/dns_proxy.rs`, `src/main.rs`):**
  - В фоновом цикле (при старте, повтор через 20 с при пустом пуле, затем раз в 15 минут) параллельно проверяются 8 Anycast-узлов (`188.114.96-99.3`, `162.159.135-138.42`) 32-КБ HTTPS-пробой (`speed.cloudflare.com/__down?bytes=32768`, выше 16-КБ порога ТСПУ) с приоритетом двух независимых `/16` подсетей (`select_diverse_cf_edges`).
  - `rewrite_cf_degraded_a_records()` in-place (без изменения длины DNS-пакета и смещений сжатия) заменяет A-записи из деградированных Free-tier подсетей Cloudflare `104.21.0.0/16` и `172.67.0.0/16` на проверенные чистые узлы (решает Error 522 / таймауты на `rutracker.org`, `static.rutracker.cc`, `bt*.t-ru.org`: с `0/8` до `8/8 HTTP 200` за `0.48 с`).
- **Подавление `HTTPS`/`SVCB` (type 65/64) и Free-tier `AAAA` (`2606:4700:3030::/44`):** `build_nodata_response()` возвращает чистый `NOERROR NODATA`, убирая блокируемый ТСПУ Cloudflare ECH (`cloudflare-ech.com`), QUIC-подсказку `alpn=h3` и `ipv4hint`/`ipv6hint` на проблемные адреса.
- **OpenWrt и LuCI (`etc/config/zapret2wizard`, `init.d/zapret2wizard`, `blockcheckw-helper`, `main.js`):** добавлены `doh_cf_clean='1'`, `--cf-state-file /tmp/bcw_doh_cf_edges.txt`, поля `cf_clean`/`cf_edges` в `doh_status` и диагностическом отчёте, тумблер в карточке DoH.
- **Тесты:** +3 Rust unit-теста в `src/network/dns_proxy.rs` (366 lib + 2 CLI) и `test_v0524_doh_cf_clean_edge_wiring_and_ui` в `tools/test_v050_redesign.py`.

## 26. Анти-залипание YouTube (`ggc_stall_guard`), пост-SYN TLS-blackhole GGC и апгрейд `wssize_fixer` (`v0.52.5`)

- **Техника реального времени `ggc_stall_guard` (`zapret-wizard-dpi.lua`):**
  - Внедрена обработка пост-SYN TLS-blackhole на зарубежных/резервных GGC-узлах (`*.googlevideo.com`, `*.c.youtube.com`), где `SYN-ACK` проходит, а TLS-пакеты глухо дропаются по IP: 1-й ретрансмит → ортогональный `sni_shadow_overlap`, 2-й ретрансмит при `rev_seq <= 1600` → локальный `TCP RST` в сторону клиента + 10-минутный оперативный карантин проблемного IP (`WIZ_GGC_STALL_IPS`, LRU ≤ 256), и мгновенный `instance_cutoff_shim` при приходе `>4 КБ` ответа.
- **Апгрейд `dead_clusters.lua` и `init.d/zapret2wizard`:**
  - `parse_hosts()` научился парсить `rrN---sn-*.c.youtube.com`.
  - В `init.d/zapret2wizard` (вне `BCW_ENGINE_ONLY=1`) включается `net.netfilter.nf_conntrack_acct=1`, а `parse_conntrack_ggc()` ловит зависшие в `ESTABLISHED` потоки по счётчикам `packets >= 2` / `reply_packets <= 2, reply_bytes <= 1600`.
- **Авто-апгрейд `wssize → wssize_fixer` и обвязка (`uci2config`, `etc/config/zapret2wizard`, `blockcheckw-helper`, `main.js`):**
  - Для всех YouTube-профилей `uci2config` заменяет голый `--lua-desync=wssize:` на `--lua-desync=wssize_fixer:` и подключает `ggc_stall_guard` (опция `ggc_stall_guard='1'`).
  - В LuCI добавлен чип `🛡 Анти-залипание GGC`, а в диагностическом отчёте исправлена проверка `Reject-QUIC Status` по таблице `inet bcw_quic` и добавлена строка `GGC Stall Guard:`.
- **Тесты:** расширен `tools/test_youtube_optimizations.sh` и добавлен `test_v0525_ggc_stall_guard_post_syn_blackhole_and_wssize_upgrade` (Lua + `uci2config` + `nfqws2 v1.0.9 --dry-run`).

## 27. Исправление `--out-range=a` после `ggc_stall_guard`, защита автоприменения от сброса и conntrack-перехват `CLOSE`/`LAST_ACK` (`v0.52.6`)

- **Критическое исправление `uci2config`:** после `--out-range=-s65536 --in-range=-s5556 --payload=all --lua-desync=ggc_stall_guard:...` теперь сбрасывается `--in-range=x --out-range=a` вместо `--out-range=x` (где `x` в `nfqws2` означает *NEVER* и выключал последующие `wssize_fixer`, `multidisorder`, `hostfakesplit` с `range_out=x0-x0`).
- **Защита `cmd_apply` от фонового сброса (`blockcheckw-helper`):** `_scan_status_stale()` проверяет активный lock `/var/run/bcw_apply_runtime.lock` (`pid` жив и возраст `<= 360` с) и использует `min(status_age, log_age)` вместо одного только возраста `status.json`, чтобы канарейка/watchdog не делали `scan_force_reset` во время длинной фазы скана или автоприменения.
- **Перехват реальных conntrack-зависаний OpenWrt (`dead_clusters.lua`):** `M.parse_conntrack_ggc()` расширен с `ESTABLISHED` на `FIN_WAIT`, `CLOSE_WAIT`, `LAST_ACK`, `CLOSE` при `orig.pkts >= 3` и `rep.bytes <= 600` (ловит потоки, где `SYN-ACK + 3 пустых ACK` дают `packets=4 bytes=240`).
- **Тесты:** добавлен `test_v0526_scan_stale_respects_active_apply_lock` и `--debug=1` проверки `range_out=a0-` в `tools/test_v050_redesign.py`, а также кейсы `LAST_ACK`/`CLOSE` (`packets=10 bytes=826 ... packets=4 bytes=240`) в `tools/test_youtube_optimizations.sh`.

## 28. Синхронизация статуса службы во время подбора и снятие залипания баннера в LuCI UI (`v0.52.7`)

- **Единый статус паузы в шапке, карточке движка и автопилоте (`main.js`):**
  - Добавлен CSS-стиль `.bcw-status-pill.paused`; `applyServiceBadgeState()` во время подбора или перебора показывает `На паузе (подбор)` / `Подбор стратегий…` / `Перебор стратегий…`, блокирует клик-запуск на время паузы и синхронно обновляет `engineStatValEl` и `renderRepairBanner()`.
  - `refreshLiveHealth()` отображает `Подбор · сторож на паузе` / `Перебор · сторож на паузе`, а `renderRepairBanner()` сбрасывает красную рамку на нейтральную бирюзовую `rgba(0, 209, 178, 0.08 / 0.45)`.
- **Мгновенное скрытие плашки после окончания/ошибки/остановки скана (`main.js`):**
  - `resetScanUI()`, `stopScan()` и обработчики `done`/`idle`/`error` в `startPolling()` сбрасывают все флаги (`activeScanInProgress`, `isRunning`, `scanRunningOnLoad`), очищают устаревший `doctorInfo`, обновляют статус службы с повторным допросом после перезапуска `nfqws2` и вызывают `getDoctor()` + `renderRepairBanner()`.
- **Тесты:** добавлен `test_v0527_scan_banner_clears_and_service_pill_syncs` в `tools/test_v050_redesign.py` (68 unittest + `node --check`).

## 29. Лечение долгих стартов и зависаний YouTube: приоритет GGC-устойчивых стратегий, строгий `dead_ggc` и аудит `Steer` (`v0.52.8`)

- **YouTube Circular и `apply_all` (`circular-builder.lua`, `blockcheckw-helper`):**
  - Приоритет выбора и сборки для YouTube перестроен: `wssize`, `multidisorder` с `fake`/`badsum`, `data_phase_shield` и `sni_shadow_overlap` ставятся в слот #1, тогда как `temporal_choke`, `hostfakesplit` и `seqovl` (которые проходят `www.youtube.com`, но массово зависают на `googlevideo.com` / `.c.youtube.com`) понижены в хвост (`prio = 80..95`).
  - Для YouTube в `circular-builder.lua` лимиты переключения сжаты до `fails=2:time=30:retrans=2`.
- **Анти-залипание GGC и conntrack (`zapret-wizard-dpi.lua`, `dead_clusters.lua`, `blockcheckw-helper`):**
  - `ggc_stall_guard` отслеживает `wiz_ggc_t0` для детекции тихого сброса `ServerHello` после TCP ACK (`now - wiz_ggc_t0 >= 2с`), а `wiz_send_client_rst` в `postrouting` NAT дополнительно шлёт upstream `TCP RST` на `ifout`.
  - `dead_clusters.lua` уточнил фильтр закрывающихся потоков до `orig.pkts >= 4, rep.pkts <= 4, rep.bytes <= 300`, `dead_clusters_core_exclude_ips()` собирает все A-записи, а `dead_clusters_conntrack_tick` проверяет до 8 IP за тик в строгом режиме `2/2` (`<= 1.3с`).
- **2-МБ гейт YouTube и аудит `Steer` (`blockcheckw-helper`, `service_overlap.lua`):**
  - `probe_youtube_video_host()` обновлена под путь `player_es6_tcl.vflset/.../base.js` (2-МБ `probe_volume_gate` снова выполняется и не пропускается как `no asset`).
  - `cmd_service_overlap_audit()` и `service_overlap.lua` научились проверять `Steer` (`/etc/zm-steer/sec/*/custom.lst` за вычетом `/etc/zm-steer/user/exclude.lst`), выявляя перехват `clients4.google.com` / `googleapis.com`.
- **Тесты:** расширен `tools/test_youtube_optimizations.sh` и добавлен `test_v0528_youtube_circular_priority_silent_stall_and_steer_overlap` в `tools/test_v050_redesign.py` (69 unittest + `test_youtube_optimizations.sh` + `test_service_overlap.sh` + `test_zapret2_v109.sh`).

## 30. Полнопоточный `--out-range=a` для `wssize_fixer`, защита слабых CPU и keepalive только на TCP 443 (`v0.52.9`)

- **Устранение конфликта `--out-range=-s34228` с `wssize_fixer` (`circular-builder.lua`, `uci2config`):**
  - `build_circular()` при наличии `wssize_fixer` в списке стратегий теперь излучает `--out-range=a` вместо `--out-range=-s34228`, чтобы `wssize_fixer` не отключался после 34 КБ исходящего трафика и успевал выполнить компенсацию окна `wsize * 2^(orig_scale-scale)` после TLS handshake.
  - `uci2config` при активном `wssize_fixer` также перезаписывает существующий `--out-range=-s34228` перед `--lua-desync=circular` на `--out-range=a`.
- **Защита слабых CPU (`etc/config/zapret2wizard`, `uci2config`, `blockcheckw-helper`):**
  - Добавлена настройка `option wssize_fixer 'auto'` (`0` / `1` / `auto`) и функция `_wssize_fixer_supported()` (учитывает архитектуру и число ядер CPU через `/proc/cpuinfo` с тестовыми override `BCW_ARCH_OVERRIDE` / `BCW_CORES_OVERRIDE`): на `aarch64`/`arm64`/`x86_64`/`amd64`/`armv7`/`armv8` с `>= 2` ядрами используется `wssize_fixer`, а на `mips`/`mipsel` или одноядерных устройствах `wssize_fixer:` откатывается на `wssize:`.
  - В `cmd_diag()` добавлена строка диагностики `Wssize Fixer:        mode=... (arch=..., cores=...)`.
- **Сужение nftables keepalive до `tcp dport 443` и отказ от принудительного выбора медленного `wssize_fixer` (`init.d/zapret2wizard`, `blockcheckw-helper`):**
  - В `apply_nft_firewall()` правило `wssize_fixer keepalive` без `ct original packets 1-25` оставлено только для `tcp dport 443`, тогда как порты `{ 80, 853, 1024-65535 }` снова фильтруются по `ct original packets 1-25`.
  - В `apply_all` (`is_better`) устранено принудительное навязывание медленных стратегий с `wssize_fixer` поверх >= 2x более быстрых `3/3` кандидатов без `wssize`.
- **Тесты:** расширены `tools/test_zapret2_v109.sh` и `tools/test_v050_redesign.py` (`test_v0529_wssize_fixer_circular_out_range_and_weak_cpu_guard` с реальным прогоном `nfqws2 --dry-run --debug=1` для `range_out=a0-a0` и проверкой даунгрейда на `mips` / 1 ядре).

## 31. Топологически-адаптивный движок `phantom_twin` v2, SABR Pulse и фикс `scale_delta` в `wssize_fixer` (`v0.53.0`)

- **Адаптивная к сетевой топологии техника `phantom_twin` v2 (`zapret-wizard-dpi.lua`):**
  - Добавлены `wiz_exact_sni()`, `wiz_estimate_hops()` (по `desync.track.incoming_ttl`) и LRU-таблица `WIZ_PT_CLEAN_IPS` для автообучения по входящему `TCP RST`.
  - **Магистральный режим (`hops > near_hops`, Mode B):** генерирует точный по длине и PQMLKEM/JA4-структуре ClientHello-близнец (`badsum`), дуальный PAWS-след (`tcp_ts=-600000` с валидной L4-КС в окне SNI), обратную нарезку заголовка записи `0x16` + SNI с призраком в зазоре и 2-байтный SABR-микросплит для первых пакетов `0x17`.
  - **Локальный режим (`hops <= 6` или после входящего `RST`, Mode A):** переходит на бесфейковый микро-disorder (изоляция первого байта `0x16` в конец + нарезка SNI) без единого фейка, исключая 40-байтные `TCP RST` локальных GGC (`95.167.58.x`, `79.133.77.x`, `188.128.79.x`).
- **Исправление `wssize_fixer` в режиме `--hostlist` (`zapret-antidpi.lua`):**
  - Расчёт `st.scale_delta` теперь выполняется только при наличии опции `TCP_KIND_SCALE` в текущем пакете (реальный `SYN`); на `ClientHello` без `SYN` `scale_delta=0`, что предотвращает ×4 переполнение `th_win` и задержки Delayed-ACK.
- **SABR Pulse и инфра-оптимизация (`zapret-wizard-dpi.lua`, `init.d/zapret2wizard`, `uci2config`, `circular-builder.lua`, `blockcheckw-helper`):**
  - `ggc_stall_guard` поднят до `sabr_ok=32768` (`uci2config`: `--in-range=-s40960`, `prenat` nftables: `tcp sport 443 ct reply packets 1-60`), лечит post-handshake зависания SABR и не делает молчаливого `VERDICT_DROP` в `postnat` без `ifin`.
  - В `circular-builder.lua` `--payload=all` ограничен конкретными data-токенами (`token_needs_all`), а приоритет YouTube отдан `wizard_phantom` (#1) с понижением `wssize` до fallback (#5). В `cmd_canary_run` добавлен 12-секундный микро-тик перехвата мёртвых GGC.
- **Тесты:** расширены `tools/test_wizard_dpi.py` (Mode A, Mode B, RST auto-learning, PQMLKEM 1800B, SABR Pulse) и `tools/test_v050_redesign.py` (`test_v0530_phantom_twin_wssize_hostlist_fix_and_sabr_pulse` с `nfqws2 --dry-run`); все 9 наборов проверок пройдены без ошибок.

## 32. Глубокая диагностика DPI, видеопотока YouTube и единая панель ТСПУ (`v0.53.1`)

- **Движок `dpi_diagnostics.lua`:** реализована чистая Lua 5.1/5.4 диагностика по мотивам `YT-DPI` v3.3 — реальный тест видеопотока YouTube через Innertube `ANDROID`/`IOS` и `256 КБ` Range с измерением TTFB, Goodput и межчанковых пауз (`>= 500 мс`), быстрый детектор `TCP16_DROP` в окне `12–24 КБ`, матрица `HTTP / TLS 1.2 / TLS 1.3` (`RST_CH` vs `RST_POST` / `PARTIAL_TLS`), раздельная сверка DNS `A` и `AAAA` с DoH и проверка стабильности маршрута (`STALE_CONTEXT`).
- **Интеграция в бэкенд (`blockcheckw-helper`, `zapret_hosts_youtube.txt`, `luci-app-blockcheckw.json`):** добавлены команды `deep_diag` и `yt_delivery`, интеграция кэша в `cmd_diag`, автоприоритет data-фазных семейств в `cmd_apply_all` при `TCP16_DROP`/`RST_POST`, домены `clients6.google.com` и `video.google.com` в YouTube-списке.
- **Единая панель диагностики (`main.js`) и CI (`tools/test_dpi_diagnostics.py`, `.github/workflows/ci.yml`):** объединены карточки `Класс ТСПУ провайдера` и `Глубокая диагностика DPI и видеопотока YouTube`, исправлено наложение колонок в таблице TLS-матрицы, добавлена кнопка `🎬 Видеопоток (GGC)` в окне замера скорости YouTube и 9 оффлайн-тестов в CI.

## 33. Приоритет dual-TLS в переборе YouTube, точечный `dead_ggc` (`/32`), ортогональный `ggc_stall_guard` и детектор `Steer` (`v0.53.2`)

- **Волновой отбор и скоринг `dual-TLS` в `cmd_apply_all` (`blockcheckw-helper`):** по итогам живой отладки на `192.168.1.1` выяснилось, что `phantom_twin` проходил скан только по `TLS 1.3`, но за счёт жёсткого приоритета `_cand_dp=3` вытеснял все `TLS 1.2 + TLS 1.3` стратегии (`wssize_fixer + multidisorder`). Теперь `cmd_apply_all` делит кандидатов на 2 round-robin волны (сначала `TLS 1.2 + TLS 1.3`, затем single-TLS), при равной стабильности `3/3` всегда отдаёт победу dual-TLS и снимает искусственный буст с `phantom_twin` поверх `wssize_fixer`, а `probe_youtube_video_host` добавляет быстрый нефатальный сигнал `tls12_ok`.
- **Точечный карантин GGC без `/24` коллапса (`dead_clusters.lua`, `blockcheckw-helper`):** добавлен параметр `no_collapse` в `M.build`, `M.merge_elements` и CLI, вычищающий старые `/24` блоки и хранящий только конкретные отказавшие `/32` IP; расширен список `dead_clusters_core_exclude_ips` и снят `strict` с `dead_clusters_conntrack_tick`. На живом роутере это убрало ложные `net::ERR_CONNECTION_REFUSED` на соседних живых GGC в Chrome.
- **Устойчивость `phantom_twin` / `ggc_stall_guard` и аудит `Steer` (`uci2config`, `zapret-wizard-dpi.lua`, `blockcheckw-helper`):** для `phantom_twin` `uci2config` выставляет `--in-range=-s4096 --out-range=a` (пропуск входящих `RST` до `WIZ_PT_CLEAN_IPS`), исправлена мутация `desync.arg`, добавлен `force_heal="1"`, а `ggc_stall_guard` на `cnt == 1` при уже активном `phantom_twin` переключается на бесфейковый `multidisorder`. В `cmd_service_overlap_audit` добавлена read-only проверка nft-наборов `Steer` (`steer-vpn`).
- **Тесты и живая верификация:** расширены `tools/test_wizard_dpi.py`, `tools/test_apply_all.py`, `tools/test_dead_clusters.py` и `tools/test_v050_redesign.py`; подтверждены 100% прохождение всех 9 наборов офлайн-тестов и живое воспроизведение обычных видео и Shorts YouTube в Chrome без зависаний и `ERR_CONNECTION_REFUSED`.
