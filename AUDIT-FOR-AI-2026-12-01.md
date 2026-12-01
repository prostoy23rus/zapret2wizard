# Технический отчёт для ИИ-разработчиков: аудит и масштабное тестирование Zapret2Wizard

**Дата аудита:** 2026-12-01  
**Проверяемый репозиторий:** `https://github.com/prostoy23rus/zapret2wizard` (`main` = `publish/0.37.10` = `c837522`)  
**Версия релиза / сканера:** `v0.44.11` / `blockcheckw v0.18.64`  
**Живой стенд роутера:** Routerich AX3000 v1, OpenWrt `25.12.6 r33311-981c978eff`, ядро `6.12.112`, `aarch64_cortex-a53`, провайдер Ростелеком (`AS12389`, `sni_blocked`).  
**Совместимость со сторонним ПО на стенде:** рядом работает `zapret-manager-luci` (`fw4`, `https_dns_proxy_notrack`, `steer`, 9 cron-записей `# zm-*`) — все изменения и тесты обязаны сохранять его нетронутым.

---

## 1. Краткое резюме проверки

1. **Локальный контур тестирования:** 100% зелёный на текущем `c837522` (`busybox ash -n`, `luac -p`, Shell unit в `sh`/`busybox ash`, `lua5.4` 282 assertions, 10 Python-наборов, 10 Node UI-наборов, `cargo fmt`/`clippy`/`test` в WSL).
2. **Удаление и чистая переустановка через GitHub `install.sh`:** `blockcheckw-helper uninstall` отработал чисто (конфиги и сторонний `zapret-manager-luci` сохранены), `install.sh` завершился с кодом `0`, но выявил **рассинхронизацию файлового установщика с пакетным rootfs**: не ставятся `dead_clusters.lua` и `quicprobe.lua`, а `zapret2_presets.json` откатывается с `v1.3` (`2026-11-21`) на `v1.2` (`2026-11-06`).
3. **Масштабная проверка на роутере + Playwright E2E + вкладка «Эволюция»:** обнаружены `15` конкретных проблем (5 критических `P0`, 7 средних `P1`, 2 архитектурных/инфраструктурных `P2` и 1 набор неточностей в документации `PROVIDER-MATRIX.md`).
4. **Вердикт по технике «Эволюция»:** в текущем виде она **не приносит практической пользы**, а в фоне **вредит**: кнопка применения из таблицы топ-геномов не работает из-за несоответствия ключей `id`, расписание в UI противоречит `cron`, а ложный `TIMEOUT` по Discord STUN запускает холостые 15–20-минутные прогоны каждые 6 часов, забивая статистику отказов при замороженном проценте стабильности.

---

## 2. Сводная таблица задач на исправление

| ID | Приоритет | Область | Файл / символ | Суть проблемы |
|---|---|---|---|---|
| `BUG-01` | **P0** | Конкурентность | `blockcheckw-helper:3348` (`cmd_apply`) | `echo $` вместо `echo $$` — невалидный PID-файл блокировки |
| `BUG-02` | **P0** | Эволюция / Apply | `evolve.lua:215-240,576-588,730-751`; `blockcheckw-helper:6370-6410`; `main.js:3443-3484` | `genome_args`/`genome_apply` всегда возвращают «геном не найден», не включают `.enabled`, не поддерживают `preset_youtubei` и не откатывают `uci2config` |
| `BUG-03` | **P0** | Мониторинг / Discord | `*zapret2_presets.json`; `blockcheckw-helper:3869-3890,6148-6214,6954-6962`; `evolve.lua:401-417` | `stun.l.google.com:19302` (`TIMEOUT`) валит `preset_discord`, запускает `evolve` каждые 6 ч и замораживает `stability` при росте `fail` |
| `BUG-04` | **P0** | Установщик / Обновление | `install.sh:324-475`; `blockcheckw-helper:7458-7590,7888-7900`; `main.js:3650-3750` | `install.sh` не качает `dead_clusters.lua` и `quicprobe.lua`, берёт `presets v1.2`, не ставит `bcw-deadggc` cron; `cmd_update` пропускает 83 файла; UI скрывает ошибку `module missing` |
| `BUG-05` | **P0** | CLI / JSON | `blockcheckw-helper:6360-6365` (`cmd_youtube_audit`) vs `quic_reject.sh` | Невалидный JSON `"reject":?` при отсутствии `firewall.reject_quic.enabled` |
| `BUG-06` | **P1** | Эволюция / UI & Lua | `evolve.lua:605-609` vs `blockcheckw-helper:6592`; `main.js:3396-3408` | В UI `ночной: ... 04:23` противоречит cron `06:10`; нет кнопки остановки эволюции |
| `BUG-07` | **P1** | UI / Speedtest | `main.js:5440-5445` | В окне замера скорости выводится литеральный текст `null` (`279620 Б/с.null`) |
| `BUG-08` | **P1** | UI / Дашборд | `main.js:1408-1413` | Счётчик «Доменов под обходом» суммирует отключённые списки (`447` вместо `371`) |
| `BUG-09` | **P1** | Instagram проверки | `blockcheckw-helper:1355,3463,4025,4324`; `main.js:302-304,311` | Остались устаревшие ссылки на `gateway.instagram.com` в тестах и памяти |
| `BUG-10` | **P1** | UI / Батч-перебор | `main.js:2357-2386,2435` | Красная кнопка `⏹ Остановить` (`btnBatchStop`) видна в простое |
| `BUG-11` | **P1** | Helper / `cmd_info` | `blockcheckw-helper:6000-6008` (`_info_json_shell`) | `services.youtubei.domain_count` всегда `0` для `ytapi_hostlist` |
| `BUG-12` | **P1** | ФС / Очистка | `blockcheckw-helper:8122-8208`; `lifecycle.sh` | Накопление каталогов `/var/run/bcw_jobs/*` (73+ шт.) и `/var/run/bcw_start.lock` |
| `BUG-13` | **P2** | Алгоритм Эволюции | `evolve.lua:59-178`; `blockcheckw-helper:6968-6995` | Узкий DSL, оценка по длине HTML, нет пользы от эволюции без доработки |
| `BUG-14` | **P2** | Browser E2E / CI | `tools/browser_longjobs.cjs`; `main.js:109-146` | Таймаут `60s` при запуске сразу после `browser_failure.cjs` (одиночный прогон: `5.44s`) |
| `BUG-15` | **Docs** | Матрица провайдеров | `docs/PROVIDER-MATRIX.md:19,29,35,37,41`; релизы `mipsel` | Дубликаты текста, устаревшие примечания/версии, урезанные параметры стратегии, нет `AS25513` |

---

## 3. Детальные задания на исправление

### BUG-01 [P0]: Повреждённый PID в lock-директории `cmd_apply()`
- **Где:** [`openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L3326-L3354), строка `3348`:
  ```sh
  echo $ > "$lock/pid" 2>/dev/null || true
  ```
- **Причина и эффект:** регрессия из коммита `ca5177a`. В `$lock/pid` записывается буквальный символ `$` вместо PID текущего процесса (`$$`). При параллельном вызове `cmd_apply()` проверка `kill -0 "$pid"` (`kill -0 $`) всегда возвращает ошибку, второй процесс считает блокировку «протухшей», сносит `/var/run/bcw_apply_runtime.lock` (`rm -rf "$lock"`) и накладывается на переключение UCI/`nfqws2` первого процесса.
- **Что исправить:**
  1. Заменить `echo $ > "$lock/pid"` на `printf '%s\n' "$$" > "$lock/pid"`.
  2. Добавить unit-тест (например, в `tools/test_engine_helper.sh` или `tests/`), проверяющий, что `$lock/pid` содержит числовой PID.

---

### BUG-02 [P0]: Сломанное применение геномов из таблицы «Топ геномов» (`genome_args` / `genome_apply`)
- **Где:**
  - [`openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua#L215-L240): `merged_genomes()` (строки `224-228`), `mode_status()` (строки `576-588`), `mode_args()` (строки `730-751`).
  - [`openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L6370-L6410): `cmd_genome_args()`, `cmd_genome_apply()`.
  - [`openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js#L3443-L3485): `showGenomeModal()`.
- **Воспроизведение на роутере:**
  `evolve_status` возвращает `top[1].id` как полную строку аргументов `--payload=tls_client_hello ...`, после чего:
  ```sh
  /usr/bin/blockcheckw-helper genome_args "<top[1].id>"
  # Фактический вывод: {"ok":false,"error":"геном не найден"}
  ```
  Любой клик «Применить» в модальном окне генома в UI гарантированно падает с `✗ Не удалось применить`.
- **Root cause:**
  1. `merged_genomes()` складывает записи в таблицу по ключу `g.args` (`merged[a] = g`), а `mode_status()` формирует `top[#top + 1] = { id = id, ... }` из ключей `merged` (т.е. кладёт в `id` строку `args`). При этом `prov.genomes` в `genomes.json` проиндексирован по `hash(args)` (`32066f5b`), и `mode_args()` ищет `(prov.genomes or {})[id]`.
  2. Кроме того, `cmd_genome_apply()` в `blockcheckw-helper`:
     - не устанавливает `uci set "$pkg.$sec.enabled=1"`;
     - не поддерживает `preset_youtubei` (`YTApi`);
     - пишет скрипт вслепую и перезапускает службу в фоне без вызова `uci2config`/проверки и отката (в отличие от `cmd_apply`);
     - `sed` на строке `6390` обрезает `args`, если внутри аргументов появятся экранированные кавычки.
  3. В `mode_args()` не проверяются `sibling_providers(db, provider)`, хотя `merged_genomes()` подтягивает геномы из родственных бакетов (тогда даже с правильным `hash(args)` геном из родственного ключа не найдётся в `db.providers[provider].genomes`).
- **Что исправить:**
  1. В `evolve.lua`: в `mode_status()` всегда отдавать `id = hash(g.args)` (и при необходимости проверять `merged` / `hash`), а в `mode_args()` искать по `prov.genomes[id]`, затем по `sibling_providers`, затем fallback по совпадению `hash(args) == id` (или `g.args == id` для совместимости).
  2. В `blockcheckw-helper` (`cmd_genome_apply`): поддержать `preset_youtubei|youtubei -> YTApi`, выставлять `enabled=1`, использовать общий безопасный путь применения (`uci2config` + snapshot/rollback или вызов `cmd_apply` без повторной поломки рабочей конфигурации) и корректный разбор JSON через `luci.jsonc`.
  3. В `main.js` (`showGenomeModal`): добавить `preset_youtubei` в `targetSel` и передавать хэш-`id`.

---

### BUG-03 [P0]: Ложная тревога `health_tick` по STUN и замороженная `stability` в `evolve.lua`
- **Где:**
  - [`openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json#L178-L184) и [`strategies/zapret2_presets.json`](file:///E:/AI/zapret2wizard/strategies/zapret2_presets.json#L168-L173).
  - [`openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L3867-L3890): блок `if ep.type == "stun"` и `required`.
  - [`openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L6148-L6214): `cmd_health_tick()`.
  - [`openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L6954-L6962) + [`evolve.lua`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua#L401-L417): `mode_update()`.
- **Фактические данные со стенда:**
  - `/usr/bin/blockcheckw-helper test preset_discord` проходит 6 из 7 проверок (`discord.com 200`, `/api 200`, `cdn.discordapp.com 200`, `DiscordSetup.exe 206`, `googlevideo.com 200`, `volume 4194304 B`), но падает исключительно `stun://stun.l.google.com:19302` (`TIMEOUT / 0.015s`, `required: true`), выставляя `all_ok: false`, `overall_status: "degraded"`.
  - В результате `/tmp/bcw_health.log` и `/tmp/bcw_evolve.log` показали, что `health_tick` каждые ~6 часов (throttle `21600s`) фиксировал 2 «сбоя» по `preset_discord`, сбрасывал L1-память и запускал `evolve --target preset_discord` на 15–20 минут вхолостую (`19 из 24` прогонов дали `stable=0`).
  - Когда `cmd_evolve` не подтверждал ни одного кандидата (`apply_rc != 0` или `!bcw_apply_accepted`), он писал `id|0|0|0|0` (`runs=0`, `okruns=0`). В `evolve.lua:403-414` условие `if g.runs > 0` при `v.runs = 0` не обновляло `g.stability`, но увеличивало `g.fail`. Поэтому в UI топ-1 геном имел `ОК 7/23` (`ok=7, fail=16`) при замороженной `Стаб. 92%`, а топ-3 — `ОК 5/20` при `Стаб. 100%`.
- **Что исправить:**
  1. Пометить `stun://stun.l.google.com:19302` в `preset_discord` как `"optional": true` (или проверять несколькими STUN-серверами Discord/Cloudflare/Google с учётом, что UDP-STUN на части сетей не отвечает с роутера, даже если веб/API/CDN Discord работают полностью; либо проверять отдельно контур `BlockcheckW_Discord_Voice`, а не сносить TCP-стратегию `BlockcheckW_Discord` из-за UDP STUN).
  2. В `cmd_health_tick()`: не запускать ночную/аварийную `evolve` для `preset_discord`, если HTTP/CDN-эндпоинты Discord (`required` HTTP) прошли успешно, а не прошёл только UDP STUN.
  3. В `cmd_evolve()` и `evolve.lua` (`mode_update`): при провале `bcw_apply_accepted` или таймауте писать `runs=1, okruns=0` (`${id}|0|0|1|0`), чтобы `g.stability` честно пересчитывалась от реальных попыток (либо отдельно отображать `ok / (ok + fail)` и консистентно считать `stability`).

---

### BUG-04 [P0]: Дрейф `install.sh` и `cmd_update()` относительно пакетного rootfs
- **Где:**
  - [`install.sh`](file:///E:/AI/zapret2wizard/install.sh#L324-L475) (особенно строки `348-360`).
  - [`blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L7458-L7590) (`cmd_update()`) и строки `7888-7900` (`cmd_dead_clusters_scan_impl()`).
  - [`main.js`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js#L3650-L3750) (`buildDeadClustersCard()`).
- **Что показала проверка переустановки с GitHub:**
  1. Из `94` файлов в `openwrt/luci-app-blockcheckw/root/` (включая `56` блобов из `openwrt/fakes.list`) установщик `install.sh` вообще не скачивает `2` модуля:
     - `usr/share/zapret2wizard/dead_clusters.lua`
     - `usr/share/zapret2wizard/quicprobe.lua`
  2. `install.sh` не вызывает `dead_clusters_cron_install` (`bcw-deadggc`), даже если в UCI уже включён `dead_clusters='1'`.
  3. На строке `356` `install.sh` качает [`strategies/zapret2_presets.json`](file:///E:/AI/zapret2wizard/strategies/zapret2_presets.json) (`v1.2`, `2026-11-06`, SHA-256 `33ce4d43...`) вместо актуального пакетного [`openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json) (`v1.3`, `2026-11-21`, SHA-256 `57282fee...`).
  4. На роутере сразу после `install.sh` вызов `blockcheckw-helper dead_clusters_scan` падает с `exit=1` и пишет в `/tmp/bcw_dead_clusters.log` строку `module missing`, не обновляя `dead_clusters.meta`. Поэтому карточка в UI при нажатии «Пересканировать» продолжает показывать старое зелёное состояние без ошибки.
  5. `cmd_update()` обновляет только `11` файлов и пропускает `83` файла rootfs (`12` скриптов/модулей включая `evolve.lua`, `strategy_memory.lua`, `dead_clusters.lua`, `quicprobe.lua`, `transfer_probe.lua`, `uci2config`, `quic_reject.sh`, `baseline_*.sh`, `hostlist_io.sh`, `version.json`, плюс `56` fake-блобов, `8` ipset-файлов, `7` `zapret-*.lua`).
  6. По Issue `#17` (роутеры `mipsel`): ассет `blockcheckw-linux-mipsel.tar.gz` отсутствует в релизах, начиная с `v0.15`, из-за чего `install.sh` откатывается на старый `v0.12.1` через зеркало.
- **Что исправить:**
  1. Добавить загрузку `dead_clusters.lua` и `quicprobe.lua` в `install.sh` и `cmd_update()` (а также вынести полный перечень синхронизируемых файлов в единый манифест или автогенерируемый список, чтобы `tests/` проверяли `install.sh` и `cmd_update()` на 100% покрытие `openwrt/luci-app-blockcheckw/root/` — по аналогии с `test_lifecycle_packaging.py`).
  2. Синхронизировать [`strategies/zapret2_presets.json`](file:///E:/AI/zapret2wizard/strategies/zapret2_presets.json) или переключить `install.sh:356` на `openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json`. Добавить автотест на идентичность/актуальность файлов.
  3. В `install.sh`: при `dead_clusters=1` в UCI восстанавливать cron-задачу (`bcw-deadggc`), и по возможности ставить сам `luci-app-blockcheckw` через настроенный feed (`apk` / `opkg`), а не только ручной раскладкой.
  4. В `cmd_dead_clusters_scan_impl()` (`blockcheckw-helper:7891-7892`): при отсутствии `lua` или `dead_clusters.lua` записывать `error="module_missing"` в `dead_clusters.meta` (а в `main.js:3661-3672` добавить понятную расшифровку `module_missing`), чтобы UI не молчал.
  5. Добавить сборку/публикацию `mipsel` (если поддерживается целевой матрицей) либо явно зафиксировать статус архитектуры в совместимости `install.sh` и `README.md`.

---

### BUG-05 [P0]: Невалидный JSON в `cmd_youtube_audit` (`"reject":?`)
- **Где:** [`blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L6360-L6365) vs [`quic_reject.sh`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/quic_reject.sh#L9-L47):
  ```sh
  qr=$(uci -q get firewall.reject_quic.enabled); [ -n "$qr" ] || qr=?
  ...
  printf '... "quic":{"mode":"%s","reject":%s}}\n' "$qm" "$qr"
  ```
- **Воспроизведение на роутере:**
  ```json
  {"ok":true,"score":4,"total":4,...,"quic":{"mode":"auto","reject":?}}
  ```
  Любой строгий `JSON.parse()` (включая браузер и тесты) падает с `SyntaxError`.
- **Причина:** `quic_reject.sh` создаёт секцию `firewall.bcw_quic` и таблицу `nft inet bcw_quic`, а `firewall.reject_quic.enabled` отсутствует — срабатывает fallback `qr=?` без кавычек.
- **Что исправить:**
  1. Проверять реальное наличие правила (`nft list table inet bcw_quic >/dev/null 2>&1` или `firewall.reject_quic.enabled`), возвращая валидный JSON boolean (`true`/`false`) или корректную строку в кавычках (`null` / `true` / `false`).
  2. Покрыть `cmd_youtube_audit` проверкой через `json.loads` в Python/Shell тестах.

---

### BUG-06 [P1]: Неверное время следующего запуска в UI (`04:23` вместо `06:10`) и отсутствие кнопки остановки эволюции
- **Где:**
  - [`evolve.lua`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua#L605-L609): захардкожено `hour = 4, min = 23, sec = 0`.
  - [`blockcheckw-helper`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L6592): cron ставит `10 6 * * *`.
  - [`main.js`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js#L3401-L3408): текст описывает `06:10`, а `summary` строкой выше рисует `ночной: 02.12 04:23`.
- **Что исправить:**
  1. Выровнять расчёт `next_run` в `evolve.lua` (`hour = 6, min = 10` или читать реальную запись `bcw-evolve` из `/etc/crontabs/root`).
  2. Добавить на вкладку «Эволюция» кнопку отмены/остановки запущенного фонового прогона (`running == true`).

---

### BUG-07 [P1]: Текст `null` в модальном окне замера скорости (`279620 Б/с.null`)
- **Где:** [`main.js`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js#L5438-L5445):
  ```js
  E('div', { ... }, [
      E('strong', ..., 'Наблюдение (воспроизведение неизвестно):'),
      E('span', {}, (parsed.verdict || '') + ' Бюджет: ' + (parsed.budgetcap || 0) + ' Б; предел скорости: ' + (parsed.speed_cap_bytes_per_sec || 0) + ' Б/с.'),
      parsed.fallback ? E('p', {}, ...) : null
  ]),
  ```
- **Эффект (подтверждено скриншотом `speedtest-modal.png`):** массив детей в `E('div', ...)` не очищен `.filter(Boolean)`, из-за чего OpenWrt `E()` преобразует `null` в текстовую ноду: `... предел скорости: 279620 Б/с.null`.
- **Что исправить:** добавить `.filter(Boolean)` к дочернему массиву (и заодно проверить другие аналогичные `E(..., [ ... ? ... : null ])` в `main.js`).

---

### BUG-08 [P1]: Счётчик «Доменов под обходом» включает выключенные сервисы
- **Где:** [`main.js`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js#L1408-L1413):
  ```js
  ((zapretInfo && zapretInfo.hostlists) || []).forEach(function(h) {
      if (h && h.key !== 'exclude' && h.domains_count) totalDomains += h.domains_count;
  });
  ```
- **Эффект:** на дашборде отображается `447`, хотя реально включено `371` (`youtube: 214`, `discord: 70`, `instagram: 55`, `user: 31`, `ytapi: 1`), а `x` (`30`) и `twitch` (`46`) выключены (`enabled: false`).
- **Что исправить:** фильтровать по `(h.enabled && h.attached)` (или разделять `активных: 371 · всего в списках: 447`).

---

### BUG-09 [P1]: Устаревшие ссылки на `gateway.instagram.com`
- **Где:**
  - [`blockcheckw-helper:1355`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L1355) (fallback `domain="gateway.instagram.com"`), [`3463`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L3463) (`cmd_apply_impl`), [`4025`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L4025) (`target_domain` для памяти стратегий и `health_tick`), [`4324`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L4324) (`cmd_speedtest` `fallback_endpoint`).
  - [`main.js:302-304,311`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js#L302-L312) (`PRESET_DEFS['preset_instagram']`).
- **Эффект:** хотя в `0.44.8` `validation_endpoints` Instagram перевели на `www.instagram.com` и `favicon`, память стратегий (`L1/L2`) и `speedtest` fallback всё ещё привязаны к `gateway.instagram.com` (в UI видны баны по `gateway.instagram.com`). При этом сам домен `gateway.instagram.com` в списке обхода (`line 401`, `zapret_hosts_instagram.txt`) разумно оставить.
- **Что исправить:** заменить `gateway.instagram.com` на `www.instagram.com` в `1355`, `3463`, `4025`, `4324` и `main.js:302-311`.

---

### BUG-10 [P1]: Кнопка `⏹ Остановить` (`btnBatchStop`) видна в простое
- **Где:** [`main.js:2357-2386,2435`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js#L2357-L2386).
- **Причина:** `btnBatchStop` создаётся без `display: none`, а `updateBatchUI()` при показе `batchBar` (`display: 'flex'`) не скрывает `btnBatchStop` (`initBatchFromStatus()` делает `btnBatchStop.style.display = ''`, но начального `none` нет).
- **Что исправить:** задать `display: none` в начальном стиле `btnBatchStop` и сбрасывать в `none` в `updateBatchUI()` / по завершении перебора.

---

### BUG-11 [P1]: `_info_json_shell()` отдаёт `domain_count: 0` для `YTApi` (`ytapi_hostlist`)
- **Где:** [`blockcheckw-helper:6002-6008`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L6000-L6008):
  ```sh
  case "$hl" in
      list_hosts_*) ...
  ```
- **Эффект:** на системах без Lua-модуля `uci` (например, OpenWrt `25.12` из-под `apk`) работает `_info_json_shell()`. Поскольку секция `YTApi` привязана к `hostlist=ytapi_hostlist`, а не `list_hosts_*`, для `services.youtubei.domain_count` возвращается `0`, хотя `hostlists[ytapi].domains_count` возвращает `1`.
- **Что исправить:** читать путь hostlist через `uci -q get "zapret2wizard.$hl.path"` (с fallback на `list_hosts_*`).

---

### BUG-12 [P1]: Накопление `/var/run/bcw_jobs/*` и остатки при `uninstall`
- **Где:** [`blockcheckw-helper:8122-8208`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper#L8122-L8208) (`cmd_job_start` / `cmd_job_status`) и `lifecycle.sh` (`uninstall`).
- **Наблюдение:** на роутере скопилось `73+` каталогов в `/var/run/bcw_jobs/` (`cancel2`, `doctor_*`, `selftest_*`, `speedtest_*`, `test_*`), а после `uninstall` остались `/var/run/bcw_jobs/` и `/var/run/bcw_start.lock`.
- **Что исправить:** добавить TTL/лимит ротации завершённых джобов в `/var/run/bcw_jobs/` (например, чистить старые `done`-задачи старше `1 ч` или держать последние `20`) и удалять `/var/run/bcw_jobs` и `/var/run/bcw_*.lock` при `uninstall`.

---

### BUG-13 [P2]: Почему техника «Эволюция» сейчас не приносит пользы (и что менять)
- **Наблюдения с роутера:**
  - Пространство генов в [`evolve.lua:59-106`](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/evolve.lua#L59-L106) поддерживает только `--payload=tls_client_hello`, 7 `POS`, 5 `FAKE_STYLES`, 6 `HOSTS`, `wssize` и `:seqovl=1`. Сложные рабочие техники (`--out-range`, `--in-range`, `circular`, `tls_mod=rnd,dupsid,sni=...`, `seqovl=681`, `blob_tls_clienthello_*`, `preset_youtubei`, QUIC/UDP) отбрасываются при парсинге.
  - В живом ограниченном прогоне на `preset_youtube` (`4 мин 55 с`, `--count 4 --verify 2 --tests 1`) эволюция просто перепроверила 2 уже известных верхних генома (`945229` Б и `947610` Б) и выбрала кандидата #2 исключительно по случайному колебанию размера динамического HTML `www.youtube.com` (`2.3 КБ`), не открыв ни одной новой стратегии.
  - После `fix(helper): ytapi` / пресетов рабочие стратегии уже лежат в `zapret2_presets.json` и подбираются быстрым сканером/форумными рецептами лучше и без остановки обхода на 15–20 минут.
- **Рекомендации для доработки:**
  1. Убрать выбор победителя по «максимуму байт HTML» (`www.youtube.com` всегда колеблется на ±5 КБ); оценивать стабильность прохождения многоуровневого теста (HTTP 200 + `googlevideo` reachability + 2×2 МБ `volume` без stall/retrans).
  2. Не запускать эволюцию автоматически в фоне, если сервис здоровый по HTTP/CDN или уже имеет стабильный `optimal` пресет (особенно с учётом `BUG-03`).
  3. Либо расширить грамматику (`tls_mod`, `seqovl`, `--out-range`, именные `blob_*`), либо перепозиционировать/упростить модуль в честный периодический verifier + cross-check кандидатов без мусорного мутатора.

---

### BUG-14 [P2]: Нестабильность `tools/browser_longjobs.cjs` при последовательном прогоне
- **Наблюдение:** при пакетном запуске сразу после `tools/browser_failure.cjs` сценарий `tools/browser_longjobs.cjs` упал по таймауту `60000 ms` на ожидании `'Измеренная скорость'`, хотя `speedtest` на роутере завершился (`rc=0`), а при повторном одиночном запуске `browser_longjobs.cjs` прошёл за **`5.44 s`**.
- **Что проверить:** убедиться, что `browser_failure.cjs` не оставляет активных фоновых задач перед выходом, а `main.js` (`runLongHelper` + `cmd_job_start`) не теряет статус завершения `job_status` / не блокируется на `rpcd` при быстром переоткрытии вкладки.

---

### BUG-15 [Docs]: Исправления в `docs/PROVIDER-MATRIX.md`
- **Где:** [`docs/PROVIDER-MATRIX.md`](file:///E:/AI/zapret2wizard/docs/PROVIDER-MATRIX.md) (строки `19, 29, 35, 37, 41`).
- **Что исправить:**
  1. **Строка `37`:** удалить дублирующийся хвост `issue #18 (AS12714). issue #17 (AS21017).`.
  2. **Строка `29`:** обновить статус `AS21017` по факту комментария `seniaxls` от `2026-11-30` в issue `#17` (перепроверка на `0.44.5` + `scanner v0.18.64`, подтверждены фиксы `0.44.2`, а проблемы `0.44.5` исправлены в `0.44.6`/`0.44.7`; остаётся открытым вопрос `mipsel`-релиза с `v0.15`).
  3. **Строка `35`:** дополнить стратегию `AS12714` для Instagram полным параметром `:tcp_ts=-600000` (согласно issue `#18`: `hostfakesplit:host=google.com:tcp_ts=-600000`) и отметить, что у автора отчёта был включён `dead_clusters`.
  4. **Строка `41`:** заменить `сейчас 0.38.7+` на `0.44.11`.
  5. **Строка `19` и полнота матрицы:** обновить запись `AS12389` с `0.38.7` на фактическую проверку `0.44.11` (`YouTube`, `YouTube API`, `Instagram`, `Builtin` — `optimal`; `Discord` — `degraded` только из-за STUN UDP; `X`/`Twitch` не настроены) и рассмотреть перенос профиля `МТС Москва (AS25513)` из [`docs/TEST-MATRIX.md`](file:///E:/AI/zapret2wizard/docs/TEST-MATRIX.md).

---

## 4. Справка по выполненным проверкам (база для регрессий после правок)

| Контур | Что проверялось | Результат до правок |
|---|---|---|
| Локальные автотесты (WSL + Windows) | `busybox ash -n`, `luac -p`, Shell (`sh`/`ash`), `test_transfer_probe.lua` (`282`), Python (`10/10`), Node UI (`10/10`), Rust `cargo fmt`/`clippy`/`test` (`353+41+12`) | **100% PASS** |
| Переустановка с GitHub | `blockcheckw-helper uninstall` -> `curl install.sh \| sh` | **Exit 0**, но выявлены `BUG-04` (`dead_clusters.lua`, `quicprobe.lua`, `presets v1.2`) |
| Роутер CLI (`0.44.11`) | `conflicts`, `selftest`, `netcheck`, `speedtest`, `test *` | `YouTube`, `YTApi`, `Instagram`, `Builtin` = **optimal**; `youtube_audit` = `BUG-05`; `Discord` = `BUG-03`; `dead_clusters_scan` = `BUG-04` |
| Playwright E2E (Chrome) | `browser_e2e.cjs`, `browser_failure.cjs`, `browser_longjobs.cjs`, ручной аудит UI | `e2e` & `failure` PASS; `longjobs` PASS отдельно (`5.44 s`), flake в серии (`BUG-14`); UI баги `BUG-07`, `BUG-08`, `BUG-10` |
| Эволюция (`evolve.lua` + UI) | Статический разбор + `genome_args` + UI + прогон `preset_youtube` (`4m55s`) | Выявлены `BUG-02`, `BUG-03`, `BUG-06`, `BUG-13` |
