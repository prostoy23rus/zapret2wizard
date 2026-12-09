# Матрица проверок (актуально до 0.48.16)

Проверки выполнены на реальных роутерах после чистых пакетных установок.
Тестовые данные не заменяют проверки на других провайдерах.

## Провайдеры

| Провайдер | ASN | Платформа | Версия | Результат |
|---|---|---|---|---|
| Ростелеком | AS12389 | OpenWrt 25.12 / 24.10.5 aarch64 | 0.36.5-0.36.9 | YouTube/Discord/Instagram работают |
| МТС Москва | AS25513 | RouteRich 25.12.6 aarch64 | 0.36.9 | exact probes пройдены |

## aarch64

| Платформа | Пакет | Установка | DNS | Движки | nft |
|---|---|---|---|---|---|
| OpenWrt 25.12 | .apk | чистая | ok | 3 | 1 |
| OpenWrt 24.10.5 | .ipk | чистая | ok | 3 | 1 |

## Exact probes

### Домашний 25.12, .apk

| Сервис | output | netns |
|---|---|---|
| YouTube | 200, 889627 | не проверялся (нет kmod-veth) |
| Discord | 200, 77711 | не проверялся |
| Instagram | 200, 391513 | не проверялся |

На ПК: YouTube играет, Discord gateway 200.

### Удалённый 24.10.5, .ipk

| Сервис | output | netns |
|---|---|---|
| YouTube | 200, 878109 | 200, 881027 |
| Discord | 200, 77711 | 200, 77739 |
| Instagram | 200, 390814 | 200, 390815 |

### МТС Москва, AS25513, 25.12.6 aarch64, 0.36.9

| Сервис | output | netns |
|---|---|---|
| YouTube | 200, 1039963 + video host ok | 200, 980495 |
| Discord | 200, 77334 | 200, 77306 |
| Instagram | 200, 390671 | 200, 390700 |

Установлен `kmod-veth`; `client_probe_netns` проходит по всем трём сервисам.

## Пакеты

```
luci-app-blockcheckw_0.36.5-1_aarch64_cortex-a53.ipk: OK
zapret2wizard_0.36.5-r1_aarch64_cortex-a53.apk: OK
```

Checksums из релиза `v0.36.5` проверены.

## Baseline

- source tag: `v0.36.5`;
- baseline tag: `v0.36.5-baseline`;
- branch: `stable/v0.36.5`;
- snapshot: `/etc/zapret2wizard/baseline-0.36.5`.

## Что ещё не проверено

- Билайн/МегаФон;
- `arm_cortex-a7` и `x86_64` на реальном железе;
- чистый `.apk` на роутере без уже установленных зависимостей;
- IPv6-сеть (сейчас baseline рассчитан на IPv4-only).
## Совместимость с ZeroBlock

Проверено на RouteRich 25.12.6 aarch64, МТС AS25513, оба сервиса включены.

- ZeroBlock полностью маршрутизирует клиента через `fully_routed_ips`:
  `nft` ставит метку `0x10000`, TPROXY отправляет трафик в `127.0.0.1:2154`,
  DNS клиента подменяется на `127.0.0.42:53`.
- Такой клиент **не проходит через nfqws2** Zapret2Wizard: это не конфликт
  очередей, а другой путь обработки. Без ZeroBlock тот же клиент идёт через
  наши правила и YouTube работает.
- У ZeroBlock `Awg_multi` использует URLTest по интерфейсам. Health-check
  `gstatic.com/generate_204` может проходить на всех, но YouTube на части
  интерфейсов недоступен. Пример: `rrws_112_17` — health 143 ms, YouTube timeout;
  `rrws_192_26` — YouTube 350 ms. URLTest может выбрать плохой интерфейс.
- Исправление на роутере: оставить в `Awg_multi` только проверенные
  интерфейсы (`rrws_192_26`, `rrws_192_95`) или убрать клиента из
  `fully_routed_ips`, если он должен обрабатываться Zapret2Wizard.

Проверка через тестовый клиент 192.168.11.250, полностью routed через ZeroBlock:

| Selector | YouTube via ZeroBlock |
|---|---|
| `rrws_112_17` | timeout (000) |
| `rrws_192_26` | 200 |
| после удаления `rrws_112_17` | 200, оба сервиса включены |

Вывод: для совместной работы нужно исправлять выбор интерфейса в ZeroBlock;
Zapret2Wizard не должен и не может применять desync к уже tproxy-нутому трафику.
### OnePlus .107 и ZeroBlock

- `.107` не входит в `fully_routed_ips`, но ZeroBlock tproxy-ит его
  Google/Telegram через community-списки FPTN; в цепочке соединения видно
  `FPTN__section`, а не nfqws2.
- Прямой тест FPTN SOCKS (127.0.0.2:20180) открывает YouTube: 200/204.
- Нормальный клиент через netns (без ZeroBlock tproxy) проходит через нашу
  службу: YouTube 200 при обоих включённых сервисах.
- Исторические per-client логи 18:00-02:00 на роутере не сохраняются:
  logread начинается после перезагрузки, ZeroBlock API хранит только
  daemon-события с 00:00 без IP клиента. Для разбора нужен live trace.
### OnePlus .107: pcap разбора YouTube (02:30–02:34)

- DNS для `www.youtube.com`, `i.ytimg.com`, `googlevideo.com`
  возвращает реальные IP (212.188.x, 142.251.x), не fakeip.
- TCP до CDN `212.188.35.205/208`, `212.188.37.46` устанавливается,
  данные идут (SYN-ACK, TLS, payload).
- `youtubei.googleapis.com` (108.177.14.102, 142.251.127.198) — reset/timeout;
  приложение не может инициализировать API.
- С полностью выключенными ZeroBlock и Zapret2Wizard этот IP тоже
  недоступен (timeout), то есть это блокировка MTS, а не пересечение сервисов.
- `cmd_fix_ytapi` проверяет API через `curl` **на самом роутере**, а не через
  путь LAN-клиента/очередь nfqws2; поэтому все кандидаты ошибочно получают
  `api=000` и YTApi отключается. Это баг проекта.
- AWG-интерфейсы `rrws_192_26/95` открывают и YouTube (200), и API (405):
  маршрутизация клиента через AWG является рабочим обходом.

## Жизненный цикл: удаление → reboot → переустановка (0.37.24, закрытие #10)

Проверено 2026-11-26 на Routerich AX3000, OpenWrt 25.12.6, aarch64 (apk), пакет `zapret2wizard` 0.37.24-r3.

| Шаг | Результат |
|---|---|
| `helper uninstall` (путь кнопки LuCI) | `status=done, success=true` |
| После удаления | пакета нет; init.d/rc.d/меню/ACL/helper/сканер/UI удалены; nfqws2 нет; nft `zapret2wizard`/`bcw_quic` удалены; cron `# bcw-*` удалён |
| Пользовательские данные | `/etc/config/zapret2wizard` и `/etc/zapret2wizard` (genomes, memory, good_history) сохранены |
| **Reboot** | автозапуска нет: пакет отсутствует, nfqws2 не стартовал, cron/nft чистые (#10 не воспроизводится) |
| Reinstall `.apk` 0.37.24-r3 (sha256 сверен) | служба running (300/65300/65301), стратегия из конфига применилась, `test preset_youtube` = optimal |

Причина исходного бага (0.37.9): удаление было `rm -f`-скриптом без disable и удаления пакета. Начиная с 0.37.10 — проверяемый lifecycle (`lifecycle.sh`).

## issue #6: самовосстановление несовместимого движка (0.37.26, live)

Проверено 2026-11-27 на Routerich AX3000, OpenWrt 25.12.6, aarch64 (apk), пакет `zapret2wizard` 0.37.26-r3.

| Шаг | Результат |
|---|---|
| `/usr/bin/nfqws2` заменён на несовместимый бинарник без `--filter-mark` | `start_bg` → `{"repairing":true}`, панель показывает восстановление |
| `engine_repair_status` | `running` → `done`; движок восстановлен (sha256 совпал), `/opt/zapret2/nfq2/nfqws2` — корректный симлинк |
| Служба после восстановления | `running` (300/65300/65301) |
| Повторный `start_bg` | `started:true`, подбор пошёл; `stop` → служба `running`, `test preset_youtube` = optimal |

Причина, найденная live: `nfqws2` сбрасывает uid и не мог читать Lua из staged-каталога `mktemp` (0700) — скачанный движок отклонялся. Исправлено в 0.37.26 (staged `755`/`644` + освобождение flock).

## Списки доменов и цель «Встроенные хосты» (0.37.27, live)

Проверено 2026-11-27 на Routerich AX3000, OpenWrt 25.12.6, aarch64 (apk), 0.37.27.

| Проверка | Результат |
|---|---|
| `read_hostlist user` | `count:33`, `revision:<sha256 64 hex>`, домены возвращаются |
| `write_hostlist user --revision <sha256> …` | `saved:true`, `restart:"verified"`, `restart_verified:true` |
| Откат записи (исходный список) | hash совпал с исходным, 33 домена |
| `start_bg --target builtin` | подбор пошёл: «Фаза 1: Экспресс-тест векторов DPI (rutracker.org), target=builtin» |
| `stop` после подбора | служба running (300/65300/65301), `test preset_youtube` = optimal |
| 0.37.27 UI | у «Общих сайтов (User)» есть пояснение и кнопка «🎯 Подобрать стратегию для этих сайтов»; при отказе применения — модалка с причиной |

## Матрица провайдеров: как добавить свой отчёт

Отчёт готовится в панели: **Диагностика → 📤 Отчёт для матрицы** (или по SSH:
`blockcheckw-helper evidence --markdown`). Он приватный: без доменов и IP, без телеметрии —
только модель/версии, ASN, количество доменов и выбранные стратегии.
Отправка — через шаблон issue **«Отчёт провайдера для матрицы»**; подробности: `docs/PROVIDER-EVIDENCE.md`.

### Текущие записи

| Провайдер | ASN | Платформа | Версия | Результат |
|---|---|---|---|---|
| Ростелеком | AS12389 | Routerich AX3000, OpenWrt 25.12.6 aarch64 (apk) | 0.37.27 | YouTube optimal (200, 4.07 МБ, 72 КБ/с); встроенные хосты: подбор стартует; Discord degraded (200, 4.36 МБ); hostlist read/write с revision + restart_verified |
| МТС Москва | AS25513 | RouteRich 25.12.6 aarch64 | 0.36.9 | exact probes пройдены (YouTube/Discord/Instagram, netns ok) |

После любых изменений стратегий присылайте новый отчёт с датой и версией: у провайдеров бывают «волны».

## Репозиторий (feed): обновление пакетом (0.37.31, live)

Проверено 2026-11-27 на Routerich AX3000, OpenWrt 25.12.6, aarch64 (apk).

| Шаг | Результат |
|---|---|
| Добавлен `https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/feed/apk` в `/etc/apk/repositories` | `apk update --allow-untrusted` → 11183 пакета, наш индекс найден |
| `apk add --allow-untrusted --upgrade zapret2wizard` | 0.37.28-r3 → **0.37.31-r3** из feed, без ручных файлов |
| После обновления | служба running (300/65300/65301), `test preset_youtube` = optimal, `evidence` показывает app 0.37.31 / pkg 0.37.31-r3 |
| Восстановление | строка feed удалена, `apk update` чистый; пакет 0.37.31-r3 остался |

opkg-индекс (`feed/opkg/<arch>/Packages`) и apk-индекс (`feed/apk/<arch>/APKINDEX.tar.gz`) генерируются CI на каждый тег; база feed: `https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/feed`. Пакеты пока без подписи (`--allow-untrusted`), подпись — следующий шаг.

## Подписанный feed: доверие apk (0.37.34, live)

Проверено 2026-11-27 на Routerich AX3000, OpenWrt 25.12.6, aarch64 (apk).

| Шаг | Результат |
|---|---|
| Публичный ключ в `/etc/apk/keys/zapret2wizard-apk.pem` | 178 байт, EC P-256 |
| `apk adbdump --keys-dir /etc/apk/keys packages.adb` | `# sig v00 h04 ...: OK` |
| `apk update` **без** `--allow-untrusted` | подпись индекса проверена, 11183 пакета |
| `apk add --upgrade zapret2wizard` **без** `--allow-untrusted` | 0.37.31-r3 → **0.37.34-r3** из подписанного feed |
| После обновления | служба running (300/65300/65301), `test preset_youtube` = optimal, evidence app 0.37.34 |

Публичный ключ: `release-keys/zapret2wizard-apk.pem` (SHA256 `3983f89f80d9168ec822c0721b72d48dd7d60b97103bd8eedb0e649431f5dbe1`). Приватный ключ хранится только в GitHub Actions secret `APK_SIGN_KEY` и локальном бэкапе вне репозитория.

## issue #7/#9: честная проверка потока (0.37.35–0.37.36, live)

| Проверка | Результат |
|---|---|
| `test preset_youtube` (0.37.36) | `all_ok=true`, `optimal`; эндпоинты: страница 200/943386, объёмный гейт 206/3112260, видео-хост googlevideo 200 |
| Мёртвый `test.googlevideo.com` | NXDOMAIN (проверено router/1.1.1.1/8.8.8.8) — в 0.37.36 удалён из проверки и hostlist; primary теперь полная страница www.youtube.com |
| Объёмный гейт | 2×3.1 МБ `base.js` с Content-Length через временный nfqws; обрыв = `volume_capped`, `all_ok=false` |
| Регрессия обрыва | `test_cut_at_one_mib_is_not_verified`: 2 МиБ объявлено, 1 МиБ доставлено → `transfer_verified=false`, `termination=partial` |
| Сканер кандидатов | `check` использует полную передачу (`BodyMode::Unlimited`, M=3), не 16 КБ |

Граница: фактическое воспроизведение видео не заявляется (`playback: unknown`); видео-CDN-кап, не затрагивающий www, публичным статическим объектом не измеряется (test.googlevideo мёртв, videoplayback требует poToken).

## issue #8: мёртвые кластеры googlevideo (0.38.0, live)

| Шаг | Результат |
|---|---|
| `dead_clusters_status` (выключено) | `{"enabled":false,"elements":[],"last_scan":0}` |
| Синтетическое правило 203.0.113.0/24 | `nft list table inet dead_ggc` → set + `forward` prio -5, `reject with tcp reset` |
| Реальный скан на РТК | 17 хостов, 17 живых, 0 мёртвых, 27 с; правило не создаётся |
| Cron | `# bcw-deadggc` в `/etc/crontabs/root`, раз в час |
| Служба | `test preset_youtube` = optimal, all_ok=true, служба running |
| Freeze/правило /24 | покрыто офлайн-тестами `tools/test_dead_clusters.py` (9 тестов) |

Граница: эффект «видео с первого раза» проверяется на линии с SYN-drop (AS21017); на РТК мёртвых IP не обнаружено, поэтому RST-правило не активно. Управление: LuCI-карточка или `dead_clusters_toggle 1/0`.

## P0.1: единый job-фреймворк (0.39.1, live + CI)

| Проверка | Результат |
|---|---|
| `job_start/job_status` на роутере | `test preset_youtube`: start 0 мс, завершение 38 с, `code=0`, результат `optimal` |
| Speedtest UI | `speedtest preset_youtube`: job завершился за 5 с, `code=0`, JSON с `http_code=200` |
| youtube_audit | job завершился за 10 с, `code=0`, score 4/4 |
| fix_ytapi --deep | job завершился за 3 с, `code=0`, success=true |
| service after jobs | running, 3 nfqws2, test optimal |
| Отмена long-job (`job_stop`) | selftest отменён через 3 с: `stopped:true`, процессов-сирот нет, служба running, test optimal |
| UI-путь | `test`/`selftest` запускаются через `job_*` и опрос статуса — без 30-с RPC-таймаута |
| Офлайн-тесты | `tools/test_job_framework.py`: завершение, nonzero, busy, timeout=124 |
| Версия | 0.42.0: те же операции через job + кнопка «Отменить проверку»; job_stop гасит process group/дерево |

## P0.3: E2E clean install (0.40.1)

| Матрица | Результат |
|---|---|
| OpenWrt 25.12.6, x86_64, apk | clean install 0.39.1, upgrade с 0.38.8, uninstall — PASS |
| OpenWrt 24.10.5, x86_64, opkg | clean install 0.39.1 + зависимости, remove — PASS |
| OpenWrt 25.12.6, aarch64_cortex-a53, apk | ImageBuilder + QEMU: install 0.38.8 → upgrade 0.39.1 → uninstall — PASS |
| OpenWrt 25.12.6, arm_cortex-a7, apk | ImageBuilder `mediatek/mt7629` + QEMU: install 0.38.8 → upgrade 0.39.1 → uninstall — PASS |
| **Реальный роутер**, aarch64, apk | `apk del 0.40.1` → `apk add` из signed feed: marker after del → absent after install, 3 nfqws2, nft table, test optimal — PASS |

Найденный live-баг 0.40.0: `pre-deinstall` оставлял fail-closed
`/var/run/bcw_service.removing`; после повторной установки init отказывал в
старте (`active with no instances`). Исправлено в **0.40.1**: post-install
apk/ipk/SDK удаляет stale `bcw_service.removing`/`stopped` перед restart.

## P0.1: единый job-фреймворк (0.40.0, live)

| Проверка | Результат |
|---|---|
| `test` через job | 38 с, `code=0`, `optimal` |
| `selftest` через job | работает, без 30-с RPC-таймаута |
| `speedtest` через job | 5 с, `code=0`, JSON `http_code=200` |
| Офлайн-тесты | `tools/test_job_framework.py`: complete/nonzero/busy/timeout=124 |

## P0.1: единый job-фреймворк (0.39.1, live + CI)

| Проверка | Результат |
|---|---|
| `job_start/job_status` на роутере | `test preset_youtube`: start 0 мс, завершение 38 с, `code=0`, результат `optimal` |
| UI-путь | `test`/`selftest` через `job_*` и опрос статуса — без 30-с RPC-таймаута |
| Офлайн-тесты | `tools/test_job_framework.py`: завершение, nonzero, busy, timeout=124 |

## P0.3: миграция конфига и восстановление после битого пакета (0.40.1)

| Сценарий | apk/25.12 | opkg/24.10 |
|---|---|---|
| upgrade со старым `/etc/config/zapret2wizard` + sentinel | PASS | PASS |
| невалидный пакет отвергнут, рабочая версия и helper целы | PASS | PASS |
| удаление после отказа — без остатков | PASS | PASS |
| CI foreign matrix (aarch64/armv7) с `--failure-test` | PASS (dispatch v0.40.1) | PASS (dispatch v0.40.1) |

Ограничение: имитация битого файла/сбоя до транзакции; реальная потеря сети
на этапе скачивания и прерывание посреди записи требуют отдельного теста на железе.


## P0.4: Browser E2E (0.42.3)

| Сценарий | Результат |
|---|---|
| Playwright: login → app → «Проверить доступность» → отмена | PASS |
| Уведомление «Проверка отменена», без красного баннера | PASS |
| После отмены helper-процессов нет, служба running, test optimal | PASS |
| Mobile viewport 390×844, overflow 0 | PASS |
| Speedtest result modal | PASS |
| Diagnostics selftest cancel | PASS |
| Preset switch (Discord) + light theme | PASS |

Скрипт: [tools/browser_e2e.cjs](tools/browser_e2e.cjs), инструкция: [docs/BROWSER-E2E.md](docs/BROWSER-E2E.md).
CI не запускает: требуется живой роутер и браузер.

## P0.5: онбординг первого запуска (0.43.2)

| Проверка | Результат |
|---|---|
| Пустой статус (idle) → карточка «Первый запуск» | PASS |
| Кнопки «Проверить доступность», «Запустить поиск», «Диагностика» | PASS |
| «Скрыть» → карточка исчезает и не возвращается после reload | PASS |
| Повторный запуск с результатами скана → карточка не показывается | PASS |

Найденная особенность: страница LuCI может загружаться дольше 5 с
(`getDoctor` до 20 с), поэтому ранняя проверка DOM давала ложный отрицательный
результат. Browser E2E должен ждать появления кнопки до 30 с.

## P0.5: ускорение первого рендера (0.43.3)

| Метрика | До | После |
|---|---|---|
| app load (Playwright, 3 запуска) | ~9.5–10.5 с | **6.4–7.3 с** |
| batched RPC `load()` | ~6.5 с | doctor вынесен в фон |

- `getDoctor()` убран из критического `load()`; repair-баннер обновляется
  фоновым `refreshRepairStatus()` после отрисовки.
- Проверено: служба running, nfqws2 3, `test preset_youtube` = optimal.
- Browser E2E в этом прогоне поймал флейк кнопки отмены (job запускался,
  кнопка не появилась в отведённое окно); это тестовая нестабильность,
  live job_stop/очистка проверены ранее. Нужен отдельный детерминированный сценарий.

## P0.5: первый рендер и browser E2E (0.43.5)

| Проверка | Результат |
|---|---|
| app load до оптимизаций | ~9.5–10.5 с |
| app load после 0.43.3–0.43.5 | **~7.1–8.1 с** (лучший прогон 6.4 с) |
| doctor вынесен в background job | да, не держит RPC-очередь |
| Browser E2E: отмена диагностики | PASS |
| Browser E2E: preset Discord, light theme, mobile 390×844 | PASS |
| Live speedtest после E2E-сбоя | PASS, 5 с, HTTP 200 |

Известный флейк: speedtest-сценарий в одном прогоне после отмены диагностики
получил `XHR request timed out`; live job speedtest при этом проходит. Нужен
изолированный browser-контекст на каждый сценарий.

## P0.4/P0.5: итог browser E2E и откат оптимизации (0.43.6)

| Проверка | Результат |
|---|---|
| Browser UI smoke: login → page ready → preset Discord → light theme → mobile | PASS |
| Browser E2E с долгими job (test/selftest/speedtest) | нестабилен: LuCI `XHR request timed out` на `job_start` под headless Chrome |
| Live/helper test/selftest/speedtest и отмена | PASS, без сирот, speedtest 5 с HTTP 200 |

Оптимизация первого рендера 0.43.3–0.43.5 (background doctor) откачена в
0.43.6 из-за конкуренции RPC с job_start. Стабильность важнее секунд загрузки.
Нужен отдельный дизайн фоновой диагностики (например, без частого polling).

## P0.5: ленивый doctor и E2E (0.43.7)

| Проверка | Результат |
|---|---|
| app load (3 прогона) | **6.4–6.6 с** |
| Browser speedtest result | PASS, 5.5 с |
| Browser UI smoke (preset/theme/mobile) | PASS |
| Live diagnostics cancel | PASS (job_stop, без сирот) |
| Headless diagnostics cancel | флейк `XHR timeout` на `job_start`; не автоматизируем |

Doctor запускается лениво через 10 с и откладывается, пока активна long-job;
это вернуло быстрый первый рендер без конкуренции с job_start.

## P0.5: успешные/неудачные состояния (0.43.8–0.43.9)

| Проверка | Результат |
|---|---|
| Экран неуспешной проверки: «Что делать» + «Запустить службу»/«Диагностика» | реализовано (0.43.9) |
| При остановленной службе проверка показывает объяснение вместо generic-ошибки | код готов; browser-проверка не завершилась: сам test долго идёт без службы |
| Нормальная проверка | PASS, optimal; служба running, 3 nfqws2 |
| Первый рендер | ~6.4–6.6 с (ленивый doctor) |

Для детерминированной проверки failure-состояния нужен быстрый отказ (например,
невалидный URL/domain), а не остановка службы.

## P0.5: попытка детерминированного failure-теста

- Остановка службы не даёт быстрый результат: `test` продолжает идти, UI
  показывает отменяемую модалку; автоматический тест не дожидается failure.
- Быстрый отказ через невалидный URL в текущем UI недоступен из быстрых плиток:
  плитки содержат только builtin/YouTube/Discord/Instagram/Youtubei/X/Twitch;
  режимы «Свои домены»/«Тест стратегии» не выводятся в quick tiles.
- Для проверки модалки 0.43.9 нужен test-only hook или отдельная кнопка/URL;
  код реализован, продуктовая проверка обычного сценария — optimal.

## P0.5: failure-state проверен (0.44.0)

| Сценарий | Результат |
|---|---|
| «Тест стратегии» + `https://nonexistent.invalid` → модалка с «Что делать» | **PASS** (`result-advice`) |
| Плитки «Свои домены» / «Тест стратегии» доступны | PASS |
| Служба после теста | running, 3 nfqws2, test optimal |

Скрипт: `tools/browser_failure.cjs`.

## P0.5: скорость и новые цели (0.44.1)

| Проверка | Результат |
|---|---|
| Плитки «Свои домены»/«Тест стратегии» | PASS, доступны |
| Failure-state по невалидному URL | PASS (`result-advice`, блок «Что делать») |
| Обычный speedtest | PASS, 5.45 с |
| Speedtest throttled/unknown: «Что делать» + диагностика | реализовано (0.44.1) |

Служба после тестов: running, 3 nfqws2, test optimal.

## 0.44.2: installer/AS21017 (live)

| Проверка | Результат |
|---|---|
| `/usr/share/zapret2wizard/tspu_catalog.txt` + `tspu_classifier.lua` после установки | PASS |
| `cron_evolve=0`/`cron_health=0` → `cron_install` удаляет строки | PASS (none) |
| Возврат `1` → строки `bcw-evolve`/`bcw-health` восстанавливаются | PASS |
| `AUTOSETUP=0` не трогает cron в `install.sh` | исправлено (syntax + logic) |
| Служба после проверок | running, 3 nfqws2, test optimal |

AS21017 отчёт добавлен в PROVIDER-MATRIX; в #17 запрошена перепроверка на 0.44.2 и сканере 0.18.64.

## 0.44.4: счётчик «Перебрать все найденные»

| Сценарий | Результат |
|---|---|
| YouTube (есть стратегии) → «Перебрать все найденные (46)» видна | PASS |
| Переключение на «Встроенные хосты» (0) → кнопка скрыта, заголовок `(0)` | PASS |
| Browser E2E `06-batch-count` | PASS |

Причина: при пустом результате `uniqueStrategiesCount` обнулялся, но
`updateBatchUI()` не вызывался; панель держала число от прошлой цели.


## 0.45.0 live-проверка (Routerich AX3000, AS12389)

| Проверка | Результат |
|---|---|
| `test preset_discord` | **optimal** (STUN optional, остальные required 200/206) |
| `youtube_audit` | валидный JSON, `"quic":{"reject":false}` |
| `info` → `youtubei.domain_count` | **1** |
| `evolve_status` → top.id = hash(args); `genome_args` | **ok**, args найдены |
| `dead_clusters_status` | enabled, 17 alive / 0 dead, error пустой |
| Служба | running, 3 nfqws2 |


## 0.46.6: подписанные release-ассеты, Epic B/C runtime-транзакции (2026-12-08)

| Проверка | Результат |
|---|---|
| CI release v0.46.6 | `RELEASE-MANIFEST` + `.sig` опубликованы вместе с `.apk`/`.ipk`/bundle/scanner |
| Completeness gate | workflow проверяет наличие всех заявленных архитектур (aarch64/arm/x86_64/mipsel/mips) |
| Upgrade E2E | apk 0.46.5→0.46.6 и opkg 0.46.5→0.46.6 с config sentinel — PASS локально |
| Apply per-run ids / owned reset / busy identity / atomic genomes | офлайн регрессии в `tools/test_apply_run_id.py`, `test_scan_reset_owned.sh`, `test_genomes_atomic.py` |


## 0.48.6: аудит и фиксы кросс-устройств (2026-12-08)

| Проверка | Результат |
|---|---|
| Локальный прогон (JS 10 + Shell `sh`/`ash` 9×2 + Lua + Python 17 + Rust 406) | PASS (`0` падений) |
| Routerich AX3000 (OpenWrt 25.12.6, `AS12389`, `v0.48.6-r3`) | `doctor ok`, `youtube_audit 4/4`, `test` `youtube`/`youtubei`/`discord`/`instagram`/`x` optimal; `browser_e2e`/`failure`/`longjobs` PASS |
| Исправленные дефекты аудита (`AUD-01`..`AUD-16`) | `fakeroot` в `build-apk.sh`, верификатор в `build-ipk.sh`, `preset_youtubei` `client_probe_output` fallback (#21), arch-маппинг и interlock в `pkg_update`, `uclient-fetch` цикл в `install.sh`, `job_status` JSON/FD, `preset_twitch` `allow_4xx` (#17), UI откатов и `evolve.lua` lock/allowlist |


## 0.48.10–0.48.16: TSPU 3.0, эволюция, живой журнал прогона и стабильность CI (2026-12-09)

| Проверка | Результат |
|---|---|
| Rust CI (`fmt`, `clippy` default + `otel`, `357` lib + `41` bin + `10` integration тестов, PQ ClientHello `>1400` Б) | PASS |
| OpenWrt offline-регрессии (`busybox ash -n`, `luac5.4`, `node --check`, 12 JS VM тестов, `test_engine_helper.sh` под `sh`/`ash`, Python 15+12+35+10+8+5+3+8) | PASS |
| `Xiaomi Mi Router AX3000T / OpenWrt 25.12.6` (`aarch64_cortex-a53`, `AS25490`) | Живая проверка `transport_check`, `netcheck`, `yt_multinode` (4 узла Google `204`), Family 12 TSPU 3.0, жадного `circular-builder.lua` (`rotor` + `nld=3`), `evolve_start`/`evolve_stop`, чистого `blockcheckw-helper status` без JSON-отчёта и `--progress` в `blockcheckw` |
| GitHub Actions на `bac5f9a` (`test`, `openwrt-scripts`, `check-exotic`, `integration`, 5× `scanner` + `package`) | PASS (все зелёные перед `v0.48.16`) |
