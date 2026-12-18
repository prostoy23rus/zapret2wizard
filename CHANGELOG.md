# Changelog

## [0.53.2] (2026-12-18)
- **Приоритет dual-TLS стратегий YouTube в переборе (`blockcheckw-helper`):**
  - В `cmd_apply_all` кандидаты из `cmd_results` теперь упорядочиваются в 2 волны: сначала стратегии с подтверждённой поддержкой **`TLS 1.2 + TLS 1.3`**, и только затем single-TLS (`TLS 1.3`-only). При равной стабильности (`s_ok == best_ok`) dual-TLS кандидат всегда побеждает single-TLS, а с `phantom_twin` снят искусственный приоритет (`_cand_dp=3`) поверх `wssize_fixer` (`_cand_dp=2`), чтобы TLS1.3-only `phantom_twin` не вытеснял стабильный dual-TLS `wssize_fixer + multidisorder`.
  - В `probe_youtube_video_host` добавлен быстрый нефатальный сигнал `tls12_ok` по живому рукопожатию TLS 1.2 к `www.youtube.com`, уточняющий статус dual-TLS во время живого перебора.
- **Точечный `/32` карантин `dead_ggc` без схлопывания в `/24` (`dead_clusters.lua`, `blockcheckw-helper`):**
  - В `dead_clusters.lua` (`M.build`, `M.merge_elements` и CLI `build`/`merge`) добавлен режим `no_collapse`: в `table inet dead_ggc` попадают только конкретные отказавшие IP `/32`, а устаревшие `/24` подсети автоматически вычищаются при слиянии; в `blockcheckw-helper` расширен список `dead_clusters_core_exclude_ips` и снят `strict` с `dead_clusters_conntrack_tick`. Это устранило массовые `net::ERR_CONNECTION_REFUSED` по живым соседним GGC-узлам.
- **Устойчивость `phantom_twin` / `ggc_stall_guard` и детектор nft-перехвата `Steer` (`uci2config`, `zapret-wizard-dpi.lua`, `blockcheckw-helper`):**
  - В `uci2config` для `phantom_twin` вместо `--in-range=x` выставляется `--in-range=-s4096 --out-range=a`, позволяя входящим `TCP RST` достигать авто-обучения `WIZ_PT_CLEAN_IPS`.
  - В `zapret-wizard-dpi.lua` убрана мутация таблицы `desync.arg` в `phantom_twin`, добавлен `force_heal="1"`, а `ggc_stall_guard` при `cnt == 1` после `phantom_twin` ортогонально переключается на бесфейковый `multidisorder:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1` вместо повторного вызова `phantom_twin`.
  - В `cmd_service_overlap_audit` добавлена read-only проверка nft-наборов `Steer` (`steer-vpn`) для выявления скрытого увода `googleapis.com` / `google.com` в VPN-туннель.

## [0.53.1] (2026-12-18)
- **Движок глубокой диагностики DPI и видеопотока YouTube (`dpi_diagnostics.lua`, `blockcheckw-helper`):**
  - Добавлен реальный тест доставки видеопотока YouTube (`yt_delivery`): динамическое извлечение `INNERTUBE_API_KEY`, запрос `ANDROID`/`IOS` потока с `videoplayback` на GGC (с честным откатом на `base.js` при `CIPHER_REQUIRED`), потоковое скачивание `Range: 0-262143` чанками без буферизации в tmpfs с замером **TTFB**, **Goodput**, **End-to-End Mbps**, максимальной паузы между чанками и счётчика залипаний (`>= 500 мс`), плюс автоповтор при замедлении и проверка `/generate_204` на активном GGC-узле.
  - Добавлен быстрый детектор `TCP16_DROP` (окно `12288–24576` Б с защитой от ложных срабатываний на штатном EOF `TCP16_INCONCLUSIVE`), матрица `HTTP / TLS 1.2 / TLS 1.3` с разделением фазы сброса (`RST_CH` / `DRP_CH` vs `RST_POST` / `DRP_POST` / `PARTIAL_TLS`), раздельная сверка DNS `A` и `AAAA` с DoH (`DIFFERENT_POOL` vs `SPOOF_SUSPECT` / `DOH_BLOCK`) и контроль стабильности маршрута (`STALE_CONTEXT`).
  - В `cmd_apply_all` (`ORDLUA`) добавлена адаптивная приоритизация data-фазных семейств (`phantom_twin` → `wssize` → `data_phase_shield`), если `deep_diag` зафиксировал `TCP16_DROP` или `RST_POST`/`DRP_POST`; результаты `deep_diag` включены в `cmd_diag`, в `zapret_hosts_youtube.txt` добавлены `clients6.google.com` и `video.google.com`, обновлены права RPCD ACL.
- **Единая панель диагностики ТСПУ и YouTube (`main.js`, `test_dpi_diagnostics.py`):**
  - Карточки `Класс ТСПУ провайдера` и `Глубокая диагностика DPI и видеопотока YouTube` объединены в одну компактную панель `#bcw-deep-diag-card` с тремя раздельными кнопками запуска (`Быстрая диагностика ~15 с`, `Видеопоток YouTube ~5 с`, `Класс ТСПУ (34 теста) ~2 мин`), спойлером результатов классификатора ТСПУ, исправленной вёрсткой таблицы TLS-матрицы и кнопкой `🎬 Видеопоток (GGC)` в модалке замера скорости YouTube; в CI добавлен набор из 9 тестов `tools/test_dpi_diagnostics.py`.

## [0.53.0] (2026-12-18)
- **Новый движок `phantom_twin` v2 (`zapret-wizard-dpi.lua`, `circular-builder.lua`, `blockcheckw-helper`):** адаптивная к сетевой топологии техника обхода ТСПУ с двумя режимами:
  - **На магистральных узлах (`hops > 6`):** отправляет точный по длине и расширениям клон браузерного `ClientHello` (сохраняющий PQMLKEM `X25519MLKEM768` / JA4) с RFC-валидным маскирующим SNI (`wiz_exact_sni`), дуальный PAWS-след (`tcp_ts=-600000`) и обратную нарезку заголовка записи `0x16` + SNI со встроенным ложным SNI-призраком в зазоре.
  - **На локальных GGC (`hops <= 6` или автообучение по входящему `TCP RST`):** мгновенно переключается в **бесфейковый микро-disorder** с изоляцией первого байта `0x16` в конец, устраняя 40-байтные `TCP RST` на городских кеш-серверах (задержка TLS-хендшейка на локальных GGC упала с `224–261 мс` до `15–20 мс`, а на `www.youtube.com` — с `394–445 мс` до `110–145 мс`).
  - **Защита фазы SABR:** выполняет 2-байтный forward micro-split первых пакетов AppData (`0x17`, `sabr_split=2`), после чего отключает перехват (`instance_cutoff_shim`) с 0% нагрузки CPU.
- **Апгрейд `ggc_stall_guard` (SABR Pulse) и фикс `wssize_fixer` (`zapret-antidpi.lua`, `init.d/zapret2wizard`, `uci2config`, `blockcheckw-helper`):**
  - В `wssize_fixer` исправлен расчёт `st.scale_delta`: компенсация окна теперь включается только при реальной модификации `TCP_KIND_SCALE` на пакете `SYN` (исключает порчу `th_win` ×4 в режиме `--hostlist`).
  - `ggc_stall_guard` поднят до `sabr_ok=32768` (`--in-range=-s40960`, в `prenat` nftables `tcp sport 443 ct reply packets 1-60`), умеет лечить post-handshake зависания SABR и больше не сбрасывает поток без `RST` в `postnat`-режиме; в `cmd_canary_run` добавлен 12-секундный микро-тик перехвата мёртвых GGC из `conntrack`; в `circular-builder.lua` `--payload=all` привязан строго к токенам data-фазы (`token_needs_all`).

## [0.52.9] (2026-12-17)
- **Устранение обрыва `wssize_fixer` в Circular (`circular-builder.lua`, `uci2config`):** при использовании `wssize_fixer` в Circular-связке теперь выставляется `--out-range=a` вместо `--out-range=-s34228` (плюс `uci2config` автоматически правит `--out-range=-s34228` → `--out-range=a` при активном `wssize_fixer`), чтобы `wssize_fixer` видел соединение до конца TCP-потока и восстанавливал `wsize * 2^(orig_scale-scale)` без потери скорости после 34 КБ.
- **Защита слабых CPU (`etc/config/zapret2wizard`, `uci2config`, `blockcheckw-helper`):** добавлена опция `option wssize_fixer 'auto'` (`0`/`1`/`auto`), которая автоматически активирует `wssize_fixer` на `aarch64`/`arm64`/`x86_64`/`amd64`/`armv7`/`armv8` с `>= 2` ядрами CPU, а на слабых роутерах (`mips`/`mipsel` или `1` ядро) откатывает `wssize_fixer:` на обычный `wssize:` с `--out-range=-s34228`. В `cmd_diag` добавлена строка `Wssize Fixer:`.
- **Сужение keepalive-правил nftables и балансировка `apply_all` (`init.d/zapret2wizard`, `blockcheckw-helper`):** правило `wssize_fixer keepalive` без `ct original packets 1-25` ограничено только `tcp dport 443`, а порты `{ 80, 853, 1024-65535 }` возвращены под `ct original packets 1-25`; в `apply_all` медленные `wssize_fixer`-стратегии не навязываются поверх >= 2x более быстрых 3/3 кандидатов без `wssize`.

## [0.52.8] (2026-12-17)
- **Устранение долгих стартов и зависаний YouTube в Circular (`circular-builder.lua`, `blockcheckw-helper`):** живая проверка на GGC-узлах (`googlevideo.com` / `.c.youtube.com`) показала, что `temporal_choke` и `hostfakesplit` / `seqovl` проходят на `www.youtube.com`, но регулярно зависают на `ServerHello` у видео-кластеров. Для YouTube `circular-builder.lua` и `apply_all` теперь ставят в приоритет `wssize_fixer`, `multidisorder+fake` и `data_phase_shield`, а `circular` использует `fails=2:time=30:retrans=2`.
- **Перехват тихих post-ACK зависаний GGC и строгий `dead_ggc` (`zapret-wizard-dpi.lua`, `dead_clusters.lua`, `blockcheckw-helper`):**
  - `ggc_stall_guard` дополнен таймером `wiz_ggc_t0 >= 2с` на случай, когда TCP-ACK на `ClientHello` пришёл без ретрансмитов, а `ServerHello` отброшен ТСПУ; `wiz_send_client_rst` в режиме `postrouting` NAT теперь также отправляет upstream `TCP RST` через `ifout`.
  - `dead_clusters.lua` сузил фильтр `FIN_WAIT`/`CLOSE_WAIT`/`LAST_ACK`/`CLOSE` до `rep.bytes <= 300`, `dead_clusters_core_exclude_ips()` исключает все A-записи фронтенда Google, а `dead_clusters_conntrack_tick` проверяет до `8` IP за тик в строгом режиме `2/2` (`<= 1.3с`), мгновенно отправляя нестабильные `.c.youtube.com` кластеры в `table inet dead_ggc`.
- **Восстановление 2-МБ гейта YouTube и аудит `Steer` (`blockcheckw-helper`, `service_overlap.lua`):** обновлена маска `base.js` (`player_es6_tcl.vflset`) в `probe_youtube_video_host()`, а анализатор конфликтов сервисов научился проверять активные списки `Steer` (`/etc/zm-steer/sec/*/custom.lst`) с учётом пользовательских исключений `/etc/zm-steer/user/exclude.lst`.

## [0.52.7] (2026-12-17)
- **Синхронизация статуса службы во время подбора и перебора (`main.js`):** добавлен статус `.bcw-status-pill.paused` (`На паузе (подбор)` / `Подбор стратегий…` / `Перебор стратегий…`) в шапке, синхронизированы карточка движка (`⏸ На паузе (подбор)`) и бейдж автопилота (`Подбор · сторож на паузе`), заблокирован случайный запуск по клику на приостановленную пилюлю, а сам баннер `renderRepairBanner()` при скане перекрашен в нейтрально-бирюзовый стиль вместо красного.
- **Устранение залипания баннера «Идёт подбор» после завершения скана (`main.js`):** `resetScanUI()`, `stopScan()` и ветки завершения `startPolling()` (`done` / `idle` / `error`) теперь сбрасывают `scanRunningOnLoad` и устаревший `doctorInfo`, мгновенно убирают плашку и дотягивают актуальный статус службы + `getDoctor()`.

## [0.52.6] (2026-12-17)
- **Исправление применения стратегий (`uci2config`):** исправлена критическая регрессия `v0.52.5`, при которой после `--lua-desync=ggc_stall_guard` сбрасывался диапазон `--out-range=x` вместо `--out-range=a`, из-за чего все последующие функции обхода (`wssize_fixer`, `multidisorder`, `hostfakesplit` и др.) получали `range_out=x0-x0` и не срабатывали на реальном трафике `nfqws2`.
- **Защита автоприменения от преждевременного сброса (`blockcheckw-helper`):** `_scan_status_stale()` теперь проверяет активный lock `/var/run/bcw_apply_runtime.lock` (`pid` жив и возраст lock ≤ 360 с) и свежесть лога прогона (`min(status_age, log_age)`), поэтому долгий подбор или `cmd_apply` больше не обрывается фоновой проверкой канарейки с ложным статусом «Подбор сброшен / Новых рабочих стратегий нет».
- **Расширенный перехват мёртвых GGC в conntrack (`dead_clusters.lua`):** `parse_conntrack_ggc` теперь распознаёт реальные пост-SYN зависания OpenWrt в состояниях `FIN_WAIT`, `CLOSE_WAIT`, `LAST_ACK` и `CLOSE` (`orig.pkts >= 3` и `rep.bytes <= 600` при ответных `SYN-ACK` + пустых `ACK`), добавляя недоступные кластеры в `table inet dead_ggc` для мгновенного `TCP RST`.

## [0.52.5] (2026-12-17)
- **feat(lua,youtube):** в собственный Lua-движок ([zapret-wizard-dpi.lua](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lua/zapret-wizard-dpi.lua)) внедрена новая техника реального времени **`ggc_stall_guard`** (3-уровневая защита от многоминутных зависаний YouTube «белым колёсиком» на зарубежных/резервных GGC-узлах, где ТСПУ пропускает `TCP SYN-ACK`, а затем глухо дропает TLS по IP-адресу):
  - на 1-м ретрансмите при `<=1600 Б` ответа от сервера выполняет ортогональное самолечение в текущем потоке (`sni_shadow_overlap`);
  - на 2-м ретрансмите мгновенно отправляет клиенту локальный `TCP RST` (`rawsend_dissect` + `TH_RST`), благодаря чему плеер YouTube SABR/ExoPlayer перепрыгивает на рабочий GGC-узел за ~50 мс вместо 2–5 минут ожидания;
  - после 2 подтверждённых провалов кладёт мёртвый IP в оперативный Lua-карантин `WIZ_GGC_STALL_IPS` (до 256 IP, TTL `600 с`) — последующие запросы отбиваются `RST` за ~1 мс; при получении `>4 КБ` ответа страж отключается (`instance_cutoff_shim`) с 0% нагрузки на поток.
- **feat(ggc,conntrack):** модернизирован перехватчик мёртвых GGC-кластеров ([dead_clusters.lua](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/dead_clusters.lua), [init.d/zapret2wizard](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard)):
  - `parse_hosts()` теперь извлекает не только `*.googlevideo.com`, но и `rrN---sn-*.c.youtube.com`;
  - при старте службы включается `net.netfilter.nf_conntrack_acct=1`, а `parse_conntrack_ggc()` помимо `SYN_SENT`/`[UNREPLIED]` выявляет зависшие в `ESTABLISHED` потоки с пост-SYN TLS-blackhole (`orig packets >= 2`, `reply packets <= 2`, `reply bytes <= 1600`) без ложных срабатываний на живых сессиях.
- **perf(youtube,uci2config,ui,diag):**
  - генератор [uci2config](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/uci2config) автоматически обновляет голый `--lua-desync=wssize:` в профилях YouTube на `--lua-desync=wssize_fixer:` (возвращает нормальный TCP Window Scale после рукопожатия вместо постоянного 4× занижения и активирует TCP keepalive) и подключает `ggc_stall_guard` при включённой опции `zapret2wizard.main.ggc_stall_guard='1'` ([etc/config/zapret2wizard](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/etc/config/zapret2wizard));
  - в полосу «⚡ Автозащита YouTube» ([main.js](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js)) добавлен чип **`🛡 Анти-залипание GGC`**;
  - в диагностическом отчёте ([blockcheckw-helper](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper)) исправлен `Reject-QUIC Status` (проверяет реальную активную таблицу `inet bcw_quic`) и добавлена строка `GGC Stall Guard:`.
- **test(ci):** расширены тесты [tools/test_youtube_optimizations.sh](file:///e:/AI/zapret2wizard/tools/test_youtube_optimizations.sh) и добавлен `test_v0525_ggc_stall_guard_post_syn_blackhole_and_wssize_upgrade` в [tools/test_v050_redesign.py](file:///e:/AI/zapret2wizard/tools/test_v050_redesign.py) с проверкой реальным бинарником `nfqws2 v1.0.9 --dry-run`.

## [0.52.4] (2026-12-16)
- **feat(dns,cf):** во встроенный DoH-мост `blockcheckw dns-proxy` ([src/network/dns_proxy.rs](file:///e:/AI/zapret2wizard/src/network/dns_proxy.rs), [src/main.rs](file:///e:/AI/zapret2wizard/src/main.rs)) добавлен автономный **Cloudflare Clean-Edge** с самопроверкой:
  - при старте и каждые 15 минут (или через 20 с, если WAN ещё не поднялся) прокси параллельно проверяет пул из 8 Anycast-узлов Cloudflare (`188.114.96-99.3`, `162.159.135-138.42`) 32-килобайтной HTTPS-пробой (`speed.cloudflare.com/__down?bytes=32768`, гарантированно выше порога 16-КБ обрыва ТСПУ) и выбирает быстрейшие узлы из **двух независимых `/16` подсетей**;
  - A-записи доменов, попадающих в деградированные/блокируемые Free-tier подсети Cloudflare **`104.21.0.0/16`** и **`172.67.0.0/16`** (например `rutracker.org`, `static.rutracker.cc`, `bt*.t-ru.org`, где на Ростелекоме было `0/8` и Cloudflare Error 522 / таймаут), перезаписываются in-place в DNS-пакете на проверенные чистые Anycast-IP (`8/8 HTTP 200`, `97 КБ` за `~0.48 с`); не-Cloudflare домены не затрагиваются, а при недоступности всех кандидатов включается безопасный passthrough.
- **feat(dns,ech):** в `blockcheckw dns-proxy` добавлена фильтрация записей **`HTTPS` (type 65)** / **`SVCB` (type 64)** и Free-tier **`AAAA` (`2606:4700:3030::/44`)** (чистый RFC `NOERROR NODATA` за `0.3 мс`):
  - браузеры больше не получают `ech=...cloudflare-ech.com...` (блокируется ТСПУ и скрывает настоящий SNI от `hostlist` в `nfqws2`), `alpn=h3` (прыжок в QUIC мимо TCP-стратегий) и `ipv4hint`/`ipv6hint` на проблемные `104.21/172.67`.
- **feat(init,helper,ui):** добавлена опция `zapret2wizard.main.doh_cf_clean='1'` ([etc/config/zapret2wizard](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/etc/config/zapret2wizard), [init.d/zapret2wizard](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard)), флаги `--cf-state-file` / `--no-cf-clean-edge` / `--no-strip-https-rr`, поля `cf_clean` и `cf_edges` в `doh_status` / диагностическом отчёте ([blockcheckw-helper](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper)) и тумблер с живыми чистыми IP в карточке DoH ([main.js](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js)).
- **test(ci):** добавлены 3 Rust unit-теста в `src/network/dns_proxy.rs` (366 lib + 2 CLI) и `test_v0524_doh_cf_clean_edge_wiring_and_ui` в `tools/test_v050_redesign.py` (80 Python + 11 JS + все shell-тесты + живой e2e-прогон на `rutracker.org`).

## [0.52.3] (2026-12-16)
- **perf(dns,rust):** в встроенный DoH-мост `blockcheckw dns-proxy` ([src/network/dns_proxy.rs](file:///e:/AI/zapret2wizard/src/network/dns_proxy.rs)) добавлен per-upstream **HTTP/1.1 Keep-Alive пул TLS-соединений**:
  - до 4 повторно используемых соединений на апстрим (`IDLE_CONN_MAX_AGE = 45s`), `TCP_NODELAY`, автоматическое переподключение при закрытии сокета сервером и 32-bit/MIPS-совместимость (`AtomicUsize`);
  - живой замер: холодный DNS-запрос ускорен в **5 раз** (`~235 мс → ~47 мс`, кэш `~0.2 мс`).
- **feat(hostlists):** оптимизированы встроенные списки доменов пресетов (issue #26, идея `Katrovsky`) и расширена экосистема RuTracker / Kinozal:
  - `zapret_hosts_youtube.txt`: `214 → 25` доменов (ядро YouTube + Android/Smart TV/Shorts/аватары; убраны ~150 неиспользуемых региональных `youtube.zw`/`youtube.ug` и чрезмерно широкие `google.com`/`googleapis.com`/`googleusercontent.com`/`gstatic.com`/`play.google.com`);
  - `zapret_hosts_discord.txt`: `70 → 25` чистых официальных корневых доменов (ядро + `discordcdn.com`, `discordstatus.com`, `discord.app`, `discordsez.com`, `discord.me`);
  - `zapret_hosts_instagram.txt`: `55 → 14` доменов (убраны сторонние спам-домены накруток и избыточные поддомены);
  - `zapret_hosts_x.txt`: `30 → 11`, `zapret_hosts_twitch.txt`: `46 → 43`;
  - `zapret_hosts_user.txt` («Общие сайты»): `33 → 36` — добавлены `t-ru.org` (торрент-трекеры `bt.t-ru.org`–`bt4.t-ru.org` и `static.t-ru.org`), `rutracker.wiki` и `kinozal.guru`.
- **feat(hostlists,ui):**
  - добавлена однократная мягкая миграция `_hostlists_compact_migrate()` в `cmd_hostlists_merge()` ([blockcheckw-helper](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper)) — убирает старый мусор и дописывает `t-ru.org`/`rutracker.wiki`/`kinozal.guru`, сохраняя вручную добавленные домены пользователя;
  - добавлена команда `reset_hostlist <target>` и кнопка **«↺ Оптимальный список»** во вкладке «Списки доменов» ([main.js](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js)) для сброса любого встроенного списка к эталонному составу.
- **test(ci):** добавлен регрессионный тест `test_v0523_compact_hostlists_migration_and_reset` в `tools/test_v050_redesign.py`.

## [0.52.2] (2026-12-16)
- **fix(scan,doh):** исправлено зависание поиска стратегий на `5% · Подготовка сканирования` при включённом DoH-мосте ([blockcheckw-helper](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper)):
  - ранее `is_scanner_running()` (`pidof blockcheckw` / `pgrep -x blockcheckw`), `cmd_start()` и `cmd_stop()` (`killall -9 blockcheckw`) принимали постоянно запущенный демон `/usr/bin/blockcheckw dns-proxy` за активный скан — из-за чего `cmd_start` сразу выходил без записи в лог, а `cmd_status` навечно держал статус `running 5%`;
  - введён единый хелпер `_scanner_pids()`, строго исключающий `*dns-proxy*` из проверки, очистки лока и остановки сканера.
- **fix(dns,openwrt25):** исправлено применение DoH-маршрутизации `dnsmasq` на **OpenWrt 24.10 / 25.12** (`_doh_conf_dir()` в `blockcheckw-helper`, `lifecycle.sh`, `init.d/zapret2wizard`):
  - вместо жёсткого `/tmp/dnsmasq.d` (который `dnsmasq` на OpenWrt 25.12 игнорирует) теперь читается реальная директива `conf-dir=` из `/tmp/etc/dnsmasq.conf*` / `/var/etc/dnsmasq.conf*` (например `/tmp/dnsmasq.cfg01411c.d`);
  - при синхронизации снимаются устаревшие собственные per-domain записи (`#5053`/`#5055`/`#5353`/`#1253`) из журнала `dns-owned` и сбрасывается 1-часовой кэш `bcw_service_overlap.json`, чтобы старое предупреждение `⚠ DNS-блокировка` не висело после починки.
- **fix(ui,diag):** в `main.js` бейдж `🛡 DoH` обновляется независимо от статуса пересечений; в диагностический отчёт добавлена строка `DoH Bypass:`.
- **test(ci):** добавлен регрессионный тест `test_v0522_scanner_ignores_dns_proxy_and_openwrt25_confdir` в `tools/test_v050_redesign.py`.

## [0.52.1] (2026-12-15)
- **fix(ci,init):** исправлены замечания CI (`cargo fmt` в `src/network/dns_proxy.rs`, `clippy::too_many_arguments` на `post_https_bytes` в `src/network/http_client.rs`, и полная изоляция блока DoH-прокси от режима `BCW_ENGINE_ONLY=1` в `/etc/init.d/zapret2wizard` для `tools/test_engine_init.sh`).

## [0.52.0] (2026-12-15)
- **feat(dns,rust):** в бинарник `/usr/bin/blockcheckw` встроен собственный лёгкий локальный **UDP → DoH (RFC 8484) мост** (`blockcheckw dns-proxy`, `src/network/dns_proxy.rs`, `post_https_bytes` в `src/network/http_client.rs`):
  - работает на уже вкомпиленных `tokio` + `rustls` + `hyper` без новых зависимостей и переносим на все 5 архитектур OpenWrt (32-bit/MIPS-safe, без `AtomicU64`);
  - шлёт RFC 8484 `application/dns-message` напрямую по IPv4 на пул `1.1.1.1` (`cloudflare-dns.com`) → `8.8.8.8` (`dns.google`) → `9.9.9.9` (`dns.quad9.net`) → `1.0.0.1` без DNS-рекурсии, с in-memory TTL-кэшем (до 2048 записей), автопереключением апстримов и отсевом НСДИ-заглушек (`ns1.cascadedns.local` / `SERVFAIL` / `REFUSED`);
  - запускается до `require_root()` и до `acquire_instance_lock()`, поэтому никогда не мешает параллельной работе сканера `blockcheckw scan`.
- **feat(init,dnsmasq,lifecycle):** автономная интеграция DoH-обхода в OpenWrt (`init.d/zapret2wizard`, `lifecycle.sh`, `blockcheckw-helper`, `etc/config/zapret2wizard`):
  - отдельный `procd`-инстанс `doh` на `127.0.0.1:5354` (с автоподбором свободного порта `5354..5364`) при `zapret2wizard.main.doh_bypass=1` (включён по умолчанию);
  - генерация точечного drop-in `/tmp/dnsmasq.d/zapret2wizard-doh.conf` со строками `server=/<домен>/127.0.0.1#<порт>` (автоматически покрывает все поддомены: `forum.rutracker.org`, `api.openai.com` и др.);
  - режим по умолчанию **`all`** (**«Все домены активных пресетов»**), также доступен режим `blocked` (только DNS-заблокированные);
  - сохраняет неприкосновенность чужих правил (`steer`, `Podkop`, `HomeProxy`, `Passwall`, `PBR`, `AdGuardHome`), глобальных исключений и российских сайтов; снимает устаревшие собственные `208.67.222.222#5353` записи; автоматически синхронизируется после `apply`, `write_hostlist` и старта службы, временно снимается на паузе скана и полностью удаляется при остановке/удалении пакета (`bcw_lifecycle_dns_cleanup`).
- **feat(ui):** в `main.js` добавлена карточка **«🛡 Встроенный обход DNS (DoH)»** во вкладке «Диагностика и Система» (тумблер, выбор режима, живой статус порта и числа доменов, кнопка «🔄 Синхронизировать DNS») и бейдж **`🛡 DoH`** в шапке активных пресетов на Пульте.
- **test(ci):** добавлены 5 Rust unit-тестов в `src/network/dns_proxy.rs` и регрессионный тест `test_v0520_builtin_doh_bypass_sync_foreign_preservation_and_ui` в `tools/test_v050_redesign.py`.

## [0.51.6] (2026-12-15)
- **fix(builtin,apply):** исправлен провал применения найденных стратегий для **«Общих сайтов» (`builtin`) и пользовательских пресетов (`custom_*`)** (`Проверка доменов: degraded (HTTP 000)`):
  - при автовыборе заблокированного домена пробы в `cmd_start` (до Фазы 1, при `open_or_soft` и перед авто-применением) выбранный домен сразу сохраняется в UCI (`builtin_probe_domain` / `probe_domain`) через `_bcw_persist_probe_domain`;
  - убран хардкод `rutracker.org` из `cmd_test` (`dns_doh_repair_dead_pins`), `cmd_test_impl`, `client_probe_output` и `client_probe_netns` — теперь все проверки и ремонт DNS используют реально просканированный `target_domain "builtin"`;
  - в `cmd_apply_impl` для `builtin|general` добавлен `ensure_preset_hostlist "builtin"`, чтобы секция `list_hosts_user` всегда присутствовала в UCI и `uci2config` не пропускал `BlockcheckW_General` через `--skip`;
  - для общих и пользовательских сайтов (`builtin`, `domains`, `custom_*`) в `cmd_test_impl` и клиентском probe включён `allow_4xx` (`< 500` при завершённом TLS+HTTP ответе), чтобы WAF/Cloudflare `HTTP 403/404` не вызывали ложный откат рабочей стратегии (реальный блок ТСПУ `HTTP 000`/timeout по-прежнему строго отклоняется).
- **fix(scan,merge):** в слиянии результатов (`OUTPUT_SCAN`) стратегии с `--payload=http_req` (без `tls_client_hello`/`--payload=all`/`--new`) теперь честно помечаются `HTTP` (а не ложным `HTTP + TLS1.3`), выносятся в конец списка ниже TLS-стратегий и исключаются из Фазы 3 (`check`), HTTPS авто-применения и перебора (`cmd_apply_all`).
- **fix(ui):** в `main.js` исправлен вылет кнопок футера за левый край модальных окон (`bcwShowModal` / `.bcw-modal-actions` с `flex-wrap: wrap; max-width: 100%`), переведены кнопки в `showApplyFailureModal` на компактный единый `.bcw-diag-btn`, устранена обрезка кнопки `＋ Создать` в сайдбаре «Мои пресеты доменов» (`.bcw-group-hdr > span` + `flex-shrink: 0`), а также убрано упоминание видео при применении не-YouTube пресетов.
- **test(ci):** добавлен тест `test_v0516_builtin_apply_probe_domain_http_req_and_modal_wrap` в `tools/test_v050_redesign.py`.

## [0.51.5] (2026-12-15)
- **feat(scan,builtin):** реализован умный мульти-доменный подбор для **«Общих сайтов» (`builtin`) и пользовательских пресетов (`custom_*`)** (issue #25):
  - добавлены `_bcw_is_cf_ip`, `_bcw_pick_blocked_domain_from_list`, `_bcw_persist_probe_domain` — если выбранный домен открывается без обхода (`open_or_soft`, как `nnmclub.to`), helper автоматически переключается на первый реально SNI-заблокированный домен из этого же списка (предпочитая не-Cloudflare IP); если весь список открывается без обхода — честно завершается со статусом `not_blocked`;
  - если Фаза 1 на первом домене (например `rutracker.org` за Cloudflare) дала `0` стратегий, helper до запуска 10-минутной Фазы 2 автоматически проверяет до **2 резервных заблокированных доменов** из списка (с приоритетом не-Cloudflare IP) и при успехе закрепляет рабочий домен пробы в UCI (`builtin_probe_domain` / `probe_domain`).
- **feat(dpi,scan):** усилен корпус проб Фазы 1 ([blockcheckw-helper](file:///e:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper)):
  - добавлен **Cross-Preset Seed** (`_bcw_collect_cross_preset_seeds`): рабочие одиночные стратегии других включённых пресетов этого же роутера (`X`, `Discord`, `YouTube`, `Instagram`, `Twitch`) подсеваются в начало Фазы 1;
  - добавлена **Family 14** — Cloudflare-safe чистые `multisplit`/`multidisorder` без fooling (`pos=1,midsld`, `pos=2,midsld`, `pos=midsld`, `seqovl=652`), классические `zapret1`-связки `badseq` + `multidisorder:pos=1,midsld` и фиксированный low-TTL sweep (`ip_ttl=4..7`);
  - добавлены реальные HTTP-пробы (`curl_test_http`) для пресетов с активным протоколом `http`.
- **fix(ui):** в `main.js` исправлен наезд кнопки «🌐 Проверить доступность» на «⚡ Запустить поиск» при ширине окна ~1080px (`repeat(auto-fit, minmax(178px, 1fr))` + `overflow: hidden`); в модалке «Результат поиска» добавлена честная обработка `block_type = not_blocked` («✓ Домен открывается без обхода»).
- **test(ci):** добавлен тест `test_v0515_builtin_multidomain_cross_seed_and_cf_probes` в `tools/test_v050_redesign.py`.

## [0.51.4] (2026-12-15)
- **fix(apply,lock):** устранён вечный deadlock замка `/var/run/bcw_apply_runtime.lock` (issue #20 — «Применение стратегии уже выполняется» навсегда до перезагрузки роутера):
  - добавлен zero-fork хелпер `_bcw_cur_pid_into` (чтение реального PID подоболочки из `/proc/self/stat`) — ранее `cmd_apply()` писал в `$lock/pid` переменную `$$`, которая в BusyBox `ash` внутри подоболочек/пайпов равна PID родителя (включая вечный фоновый демон сторожа `cmd_canary_run` и цикл `cmd_apply_all`);
  - добавлен timestamp `$lock/ts` и автоснятие протухшего замка (старше 360 с, с мёртвым или переиспользованным чужим PID, либо пустого старше 5 с), а также гарантированная подчистка замка в родителе после выхода подоболочки; при реальной занятости в тексте ошибки показывается длительность текущего применения.
- **fix(scan,apply_all):**
  - авто-применение после скана (`cmd_start`) теперь ждёт до 15 с завершения параллельного фонового `apply`, пишет точную причину отказа каждого кандидата в журнал прогона и сразу прерывает цикл при занятом замке / конфликте DPI вместо бессмысленного перебора кандидатов 2 и 3;
  - `_apply_all_run_apply` при таймауте кандидата дополнительно завершает дочерний подпроцесс `apply`, если его PPID совпадает с убиваемой подоболочкой.
- **fix(ui):** в модалке `showApplyFailureModal` (`main.js`) при отказе `cmd_apply` на входе (`isHelperErr`) больше не пишется ложное «Стратегия сохранена в конфигурации, но подтвердить трафик не удалось» — вместо этого выводится честное «Применение не запускалось — текущая конфигурация не изменена».
- **test(ci):** добавлен регрессионный тест `test_cmd_apply_lock_subshell_pid_and_stale_ttl` в `tools/test_v050_redesign.py` (проверка реального subshell PID после `SIGKILL`, автоснятия stale-лока по TTL и отказа при живом замке).

## [0.51.3] (2026-12-15)
- **fix(ui,batch):** в блоке «🏆 Подтверждённые кандидаты перебора» (`main.js`, `isFullBatchPass`) теперь отображаются **строго стратегии, прошедшие полную проверку `3/3`** — нестабильные (`1/3`, `2/3`) скрываются из карточек и не попадают в «🔄 Собрать Circular из победителей» (в подзаголовке указывается счётчик скрытых нестабильных, если они были). Также скрыто бессмысленное `· 0 КБ` при маленьких ответах (`< 512 Б`).
- **fix(ui):** комплексно приведён в порядок интерфейс всех 5 вкладок LuCI:
  - **Верхняя шапка:** компактный селектор темы (`width: auto`), лаконичный статус-бейдж «Служба активна» и выровненные отступы — шапка больше не ломается лесенкой на две строки;
  - **Сайдбар сервисов и списков доменов:** вместо обрезанного `70 доменов · --...` выводится короткое имя активного приёма (`shortStrategyTag`: `Circular`, `hostfake`, `wssize_fixer`, `fake` и др.); аккуратные компактные кнопки `.bcw-mini-action-btn` («＋ Создать пресет» / «＋ Создать») и выровненные иконки `✎`;
  - **Пульт и Сканер:** кнопки «🚑 Починить сейчас» и «✎ Редактировать» выровнены в правом верхнем углу карточки стратегии; 4 основные кнопки под карточкой выстроены в ровную адаптивную CSS-сетку одинаковой высоты (`38px`); убран лишний дублирующий бейдж `43 шт.` в заголовке «Найденные рабочие стратегии»; кнопки панели перебора и карточек победителей приведены к единому стилю `.bcw-diag-btn`;
  - **Эволюция, Списки доменов, Журнал, Диагностика:** убрана двойная рамка вокруг «⚙ Кэш доменов и баны (L1/L2)», добавлена стрелка-шеврон ко всем `.bcw-select` (`YouTube`, `Интервал сторожа`), выровнены отступы кнопок в «Диагностика и Система» (`.bcw-diag-btn-grid`) и унифицированы кнопки в «Списки доменов» и «Журнал».

## [0.51.2] (2026-12-15)
- **fix(evolve):** исправлена генерация ключа провайдера в `evolve.lua` (`mode_provider`) — убраны динамический IP-адрес, город и изменчивый `block_type` (теперь стабильный ключ вида `AS12389_PJSC_Rostelecom`, без обнуления базы геномов при смене IP у провайдера; старые записи того же ASN и счётчик отсеянных бесшовно объединяются через `sibling_providers`).
- **feat(evolve,cron):** переработано и сделано прозрачным обучение по расписанию (`cmd_evolve_nightly`, `cmd_evolve_night_get`, `cmd_evolve_night_set`):
  - добавлен выбор режима `evolve_mode` (`--mode weekly|daily`): **«При сбое + профилактика по воскресеньям (рекомендуется)»** или **«Ежедневно в указанное время»**;
  - каждый автозапуск или пропуск cron теперь фиксируется в `/etc/zapret2wizard/.evolve_nightly_last.json` и отображается в шапке Эволюции и в модалке настроек расписания (например: `15.12 04:00 · YouTube — пропущено (сервис здоров)`);
  - `preset_youtubei` (YouTube API) исключён из Эволюции и ротации cron (у него отдельный авторемонт в Автопилоте); в модалке расписания пресеты, выключенные на Пульте, явно помечаются `(выкл)`.
- **feat(memory):** в `strategy_memory.lua` и `blockcheckw-helper` добавлена команда `unban_all` / `memory_unban_all` — сброс временных 7-суточных банов неудачных вариантов в один клик без стирания привязок доменов и проверенных стратегий провайдера.
- **feat(ui):** переосмыслена вкладка **«🧬 Эволюция»** в `main.js`:
  - человекочитаемое имя провайдера (например, `PJSC Rostelecom (AS12389)`) вместо технической строки с IP;
  - кнопка **«🌐 Каталог по ASN»** вынесена в верхнюю панель действий, а кнопка «⏹ Отменить эволюцию» скрыта в режиме простоя и появляется только во время прогона;
  - блок **«🏆 Проверенные стратегии провайдера»** открыт сразу по умолчанию, в строках добавлена явная кнопка **«⚡ Применить»**, а при пустой базе — прямая кнопка загрузки готовых стратегий для вашего ASN из каталога;
  - убраны некликабельный блок «📈 История поколений» и двухэкранные списки «Топ рецептов» / «Последние неудачные рецепты» в L1/L2 (оставлен компактный спойлер **«⚙ Кэш доменов и баны (L1/L2)»** с доменами и кнопкой **«🧹 Сбросить баны»**).
- **test(ci):** расширены тесты `tools/test_v050_redesign.py` и `tools/test_evolution_ui.js` (проверка очистки IP в `mode_provider`, `strategy_memory.lua unban_all`, `cmd_evolve_nightly` с `--mode` и `.evolve_nightly_last.json`, а также обновлённого UI вкладки Эволюция).

## [0.51.1] (2026-12-15)
- **fix(dns,lifecycle):** в `lifecycle.sh` добавлены `bcw_lifecycle_dns_replace_owned()` и `bcw_lifecycle_dns_remove_owned()` — ранее `bcw_lifecycle_dns_add()` отказывался перезаписывать даже собственный устаревший пин из `/etc/zapret2wizard/dns-owned`, навсегда замораживая заблокированный по IP адрес в `dnsmasq`; теперь собственные протухшие пины корректно заменяются или снимаются, а пользовательские записи (не из `dns-owned`) по-прежнему неприкосновенны.
- **fix(dns,scan,autopilot):** единый механизм ремонта IP-блокировки (`_dns_doh4_all`, `_dns_ip_passes_neutral_tls`, `dns_pick_live_edge_ip`, `dns_fix_target_ip`) для **всех пресетов** (`Instagram`, `Discord`, `X`, `Twitch`, `YouTube`, `Общие сайты`, пользовательские пресеты):
  - сбор свежих IPv4 через DoH (`1.1.1.1/dns-query`, `8.8.8.8/resolve`) + расширенные пулы разных подсетей CDN (`31.13.*`, `157.240.224.*`, `163.70.*`, `162.159.*`, `172.66.*`, `151.101.*`) с отсечением Fake-IP (`198.18.0.0/15`);
  - проверка каждого кандидата реальным **TLS handshake с нейтральным SNI (`www.cloudflare.com`, `time_appconnect > 0`)**, достоверно отличающая SNI-блок от IP-блока;
  - при отсутствии живых IP собственный мёртвый пин снимается (возврат к системному DoH/`https_dns_proxy`) вместо принудительного хардкода мёртвого `157.240.205.174`;
  - автоматический вызов `dns_fix_target_ip` в pre-flight перед сканом (`cmd_start`) и на Этапе 1 Автопилота (`_canary_auto_heal`) при обнаружении `ip_blocked` на любом пресете.
- **fix(ui):** в модалке «Результат поиска» ([main.js](file:///E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js)) убран вывод буквального `null` и добавлена честная диагностика при `block_type = ip_blocked` вместо ложного сообщения «✓ Текущая стратегия работает».
- **test(ci):** добавлен набор офлайн-тестов `tools/test_dns_edge_repair.sh` (`sh` + `busybox ash`) в `.github/workflows/ci.yml`.

## [0.51.0] (2026-12-14)
- **feat(engine):** встроенный движок `nfqws2` (все 8 архитектур OpenWrt: `arm`, `arm64`, `mips`, `mips64`, `mipsel`, `ppc`, `riscv64`, `x86_64`) и стандартные скрипты `zapret-*.lua` обновлены с `zapret2 v1.0.7` до **`zapret2 v1.0.9`** (проверено по официальному `sha256sum.txt`):
  - исправления ядра `nfqws2`: пересчёт `ip_len`/`ip6_len` во фрагментах (`ipfrag2`), запрет нулевой UDP checksum (`0x0000` → `0xFFFF`), фиксы `conntrack`/`OOB`/`unaligned read` и `luaL_error`;
  - `zapret-auto.lua`: новый `standard_success_detector` (не-DPI HTTP-ответы сразу засчитываются как успех, меньше ложных переключений в Circular), починенный `stopif`, `is_dpi_redirect` для IP/IPv6/без-SLD;
  - оптимизация CPU (`if b_debug then DLOG(...) end` во всех `zapret-*.lua`).
- **feat(dpi,nftables,evolve):** внедрены новые техники обхода **`zapret2 v1.0.9`**:
  - **`wssize_fixer`** (обход как `wssize` + автоматическое восстановление полной скорости скачивания): добавлен в корпус проб, Фазу 2, рейтинг YouTube (`yt_data_tier=2`, приоритет выше обычного `wssize`), `circular-builder.lua` (с сохранением `--payload=all`) и `evolve.lua` (заодно исправлен порядок `--payload=` в `build_genome` при генерации `wssize`);
  - в `init.d/zapret2wizard` добавлен автоматический keepalive-режим nftables для TCP `80, 443` (без ограничения `ct original packets 1-25`), который включается **только** когда в активных стратегиях используется `wssize_fixer` (нулевая лишняя нагрузка CPU для остальных стратегий);
  - **`-#hs1` (отрицательная длина блоба):** добавлены пробы и мутации `tls_client_hello_clone:blob=hs1` + `fake:blob=hs1:tcp_seq=-#hs1:badsum|tcp_md5` в Family 12 (TSPU 3.0) и `evolve.lua`; символ `#` разрешён в белом списке `--lua-desync=` (`scripts/merge_genome_catalog.py` и `cloudflare/genome-relay/worker.js`).
- **feat(hostlists,check):**
  - в `_hl_collect`/`_hl_mutate` (`blockcheckw-helper`) и `parseDomainTokens` + редакторе вкладки «📋 Списки доменов» (`main.js`) поддержаны префиксы `zapret2`: **`!домен`** (локальное исключение поддомена внутри списка) и **`^домен`** (строго без поддоменов), при этом `probe_domain` и запуск скана безопасно отфильтровывают `!`-записи;
  - `uci2config --check` теперь дополнительно выполняет `nfqws2 --dry-run` и выводит предупреждения `zapret2 v1.0.8+` о недостижимых/пустых профилях.
- **test(ci):** добавлен набор офлайн-тестов `tools/test_zapret2_v109.sh` (29 проверок под `sh` и `busybox ash`) в `.github/workflows/ci.yml`, обновлён Lua-мок `tools/test_wizard_dpi.py` (`u8add`/`u16add`/`u32add`).

## [0.50.9] (2026-12-14)
- **feat(circular,lua,helper,ui):** реализован полноценный **Конструктор Circular-связки** из найденных и перебранных стратегий:
  - 3-й режим в модальном окне «🔁 Перебрать найденные стратегии» (`--mode circular`): перебор по разным семействам DPI с ранним выходом после 3 подтверждённых `3/3` стратегий, автосборка через `circular-builder.lua`, живая проверка и автооткат на лучшего одиночного лидера, если связка не прошла проверку;
  - кнопка **«🔄 Собрать Circular из победителей»** в 1 клик прямо в шапке «🏆 Подтверждённые кандидаты перебора»;
  - ручная сборка галочками `☑` (2–6 стратегий из списка найденных и/или победителей перебора) + кнопка **«🔄 Собрать Circular»** с модалкой предпросмотра (`cmd_circular_build`, выбор режима `loop` / `rotor` / `final` и порога `fails`, сохранение `--payload=all` и `nld=3` для YouTube, применение с живой проверкой и автооткатом);
  - `circular-builder.lua` получил 9-й аргумент `exact` (точное сохранение порядка и выбора пользователя) и безопасный fallback при отсутствии `luci.jsonc`.
- **refactor(ui):** убрана бесполезная кнопка `⚖️` («Сравнение с текущей стратегией») в карточках найденных стратегий — заменена на чекбокс выбора для Circular + кнопку `📋` (копирование); убран выпадающий список «Circular-связка» с главной карточки Пульта (обычный скан теперь чистый и быстрый с `--circular 0`).
- **fix(ui,update):** `runLongHelper` и `doRunUpdate` теперь распознают `XHR request aborted` / `aborted by browser` / `502-504` во время перезапуска `rpcd`/`uhttpd` при обновлении и переходят к проверке реального статуса воркера вместо ложного диалога «Ошибка сети».
- **test(ci):** добавлен набор офлайн-тестов `tools/test_circular_builder_modes.sh` (`sh` + `busybox ash`) в `.github/workflows/ci.yml`.

## [0.50.8] (2026-12-14)
- **fix(canary,helper):** добавлен `_canary_post_op_grace()` (сброс счётчиков `/tmp/bcw_canary_fails.*` + 20-секундный grace period в `cmd_canary_run` после `restart_dpi_service`), исключающий ложные срабатывания авторемонта на соседних пресетах сразу после завершения скана или перезапуска службы.
- **fix(canary,ui):** добавлен `_canary_lh_mark_target()` — после успешного (или неуспешного) завершения Этапа 1/2/3 авторемонта и починки `youtubei` статус пресета в `bcw_live_health.json` немедленно обновляется с `repairing` на `ok`/`fail` без 60-секундного зависания бейджа «чинится» / «Авторемонт сервиса…».
- **fix(instagram,dns):** `dns_fix_instagram_locked()` больше не пинит вслепую один `57.144.248.34` (который периодически дропается в `SYN_SENT` на Ростелекоме), а выбирает первый реально отвечающий по TCP Meta-edge из свежего DNS (`1.1.1.1`/`8.8.8.8`) и резервного пула (`157.240.205.174` и др.).
- **test(ci):** расширен `tools/test_youtube_optimizations.sh` проверками grace-периода, мгновенного сброса `repairing → ok` и выбора живого Meta IP.

## [0.50.7] (2026-12-14)
- **feat(overlap,lua,helper):** добавлен read-only аудит пересечений пресетов со сторонними службами роутера (`service_overlap.lua` + `blockcheckw-helper service_overlap_audit [--all|--cached|--cached-only]`) — анализирует правила `dnsmasq` (`nftset`/`ipset`/`address`), конфиги Podkop/sing-box/PBR/HomeProxy/Passwall, туннельные интерфейсы (`tun*`/`wg*`/`awg*`/`singtun*`), Fake-IP (`198.18.0.0/15`), DNS-блокировки (`0.0.0.0`/`127.0.0.1`/`NXDOMAIN`), аномалии TPROXY (`TCP ≤ 25 мс / TLS ≥ 150 мс`) и гео-рассинхрон `youtubei`; классифицирует каждый пресет на `partial_conflict`, `dns_issue`, `full_tunnel` и `clean`.
- **feat(ui,autopilot,diag):** во вкладке «🩺 Диагностика и Система» добавлена полноширинная карточка **«🔀 Пересечения со сторонними службами»** с переключателем «Проверять все пресеты», детализацией по доменам и копированием исключений в 1 клик (список доменов + JSON `domain_suffix` `outbound: direct` для sing-box/Podkop); на «🎛 Пульт и Сканер» добавлен кликабельный бейдж `⚠ Конфликт с прокси`; Автопилот обновляет кэш раз в час только при наличии сторонних служб, а `cmd_diag` включает сводку в диагностический отчёт.
- **test(ci):** добавлен набор офлайн-тестов `tools/test_service_overlap.sh` (`sh` + `busybox ash`) в `.github/workflows/ci.yml`.

## [0.50.6] (2026-12-14)
- **feat(dead_clusters,autopilot):** апгрейд модуля «Мёртвые кластеры googlevideo 2.0» (`dead_clusters.lua` + `blockcheckw-helper`) — добавлен пассивный перехват зависших `SYN_SENT`/`[UNREPLIED]` подключений к Google GGC (`:443`) из `/proc/net/nf_conntrack` в 60-секундном цикле Автопилота (`dead_clusters_conntrack_tick`) с исключением базовых Google web/API IP, самовосстанавливающимся слиянием (`merge`) и расширенной пробой `dead_clusters_probe` по **TCP + TLS ≤ 1.8 с** (отсекает SYN-drop, TLS-дроп и тормозящие GGC-узлы); исправлен счётчик `dead_ggc.blocked_count` в `bcw_live_health.json` (ранее читал несуществующий `dead_ggc.txt`).
- **feat(youtube,ranking,evolve):** защита data-фазы YouTube против обрывов Shorts/Onesie (`ERR_INCOMPLETE_CHUNKED_ENCODING`) — приоритет стратегий с `wssize`/`data_phase_shield` при автовыборе, round-robin переборе (`apply_all`) и в рейтинге `evolve.lua`, плюс дополнительная проверка GGC TLS/latency (`generate_204`, ≤ 2.5 с) в `probe_youtube_video_host`.
- **feat(diagnostics,ui):** добавлен детектор гео-рассинхрона и стороннего прокси на `youtubei.googleapis.com` (`cmd_yt_geo_check`, декодирование 2-байтного кода страны из `visitorData` в чистом Lua 5.1 + контроль аномалии `TCP < 25 мс / TLS >= 150 мс`) — встроен в `youtube_audit`, Автопилот (кэш 30 мин + уведомление), `doctor` и полосу `⚡ Автозащита YouTube` в LuCI (`main.js`).
- **fix(init,doctor):** удалены неработающие межтабличные правила `flow add @ft` из `init.d/zapret2wizard`, добавлено предупреждение в `syslog` и точные инструкции по отключению software/hardware Flow Offloading в `cmd_doctor`.
- **test(ci):** добавлен набор офлайн-тестов `tools/test_youtube_optimizations.sh` в `.github/workflows/ci.yml`.

## [0.50.5] (2026-12-14)
- **fix(results,helper):** найденные рабочие стратегии перенесены из временного `/tmp/bcw_results` в постоянное хранилище `/etc/zapret2wizard/results` (атомарная запись + авто-миграция со старого пути); повторный скан с `0` совпадений больше не затирает ранее сохранённый список стратегий пресета.
- **fix(ui,tspu):** полностью переработана вкладка «🩺 Диагностика и Система» — единая 2-колоночная сетка карточек и кнопок (`.bcw-diag-grid`, `.bcw-diag-card`, `.bcw-diag-btn`), полноширинная карточка **«🧬 Класс ТСПУ провайдера»** без вертикального сжатия заголовка и дублирующих кнопок, исправлен вывод заметок классификатора (`tls12.notes`/`tls13.notes`), добавлено модальное окно выбора домена, прогресс-бар и FD-безопасный фоновый запуск `cmd_tspu_class` с защитой от устаревшего статуса.
- **feat(autopilot,helper):** усовершенствован Автопилот — проба `_canary_probe_url` проверяет передачу до 32 КБ, отсекает `5xx`/пустые ответы и перепроверяет сбой через 2 с, для YouTube дополнительно контролируется CDN `i.ytimg.com`, исправлен ложный статус `СБОЙ` при выключенном YouTube; `_canary_auto_heal` переведён на 3-ступенчатую эскалацию (Этап 1: DNS/NFT/рестарт → Этап 2: переключение на проверенный резерв из `genomes.json`/результатов → Этап 3: прицельная эволюция с 2-часовым cooldown при неудаче), добавлено авто-поднятие упавшего сторожа в `cmd_live_health`/`cmd_health_tick`.
- **feat(evolve,ui):** оптимизирована Эволюция (`evolve.lua` + `blockcheckw-helper`) — провалившиеся новые кандидаты (`ok=0`) не засоряют память проверенных геномов (хранятся в 24ч `failed`-кэше, старые записи `ok=0` автовычищаются), `mode_gen` приоритизирует проверенные геномы целевого пресета, `cmd_evolve` подсевает стратегии из `/etc/zapret2wizard/results/<target>.json`, `mode_shortlist` чередует семейства DPI round-robin (`--verify 6`), добавлен ранний выход при недостижимой стабильности и выбор лидера по стабильности → объёму → скорости; разделы вкладки «🧬 Эволюция» и «Память стратегий (L1/L2)» убраны под компактные спойлеры `<details class="bcw-evo-spoiler">`.
- **test(ci):** расширены офлайн-тесты `tools/test_v050_redesign.py` и `tools/test_apply_all.py`.

## [0.50.4] (2026-12-13)

### fix(lifecycle): мёртвый policy-lock блокировал службу

- `bcw_policy.lock` теперь содержит pid владельца; lock с мёртвым pid или
  устаревший legacy-lock (>120 c) автоматически эвиктится.
- Исправлены симптомы: Start/Restart/Stop и кнопки LuCI «зависали» без
  эффекта, удаление пакета не срабатывало, автообновление считало систему
  занятой, а procd показывал `active with no instances`.
- `pkg_update_busy` проверяет живого владельца, а не только наличие каталога.
- Регрессии: stale-lock эвикция, мёртвый и живой pid в lifecycle-тестах.



## [0.50.3] (2026-12-11)
- **feat(apply_all,helper):** переработан алгоритм «Перебрать найденные стратегии» — round-robin чередование по семействам DPI, пропуск забаненных и активной стратегии, режимы `fast` (до первой 3/3) и `best` (проверить N и выбрать лидера по скорости), лимит 240 с/кандидат с heartbeat каждые 20 с, пауза canary на время перебора (`/var/run/bcw_applyall.lock`) и защита от бана при таймауте/инфра-сбое.
- **fix(apply_all,helper):** гарантированный перезапуск службы и ожидание `nft`-таблицы `zapret2wizard` при откате (`apply_all_cleanup`), игнор собственной таблицы `bcwprobe` и `--qnum=65302` в `_scan_foreign_conflicts()`, авто-создание `/var/run/bcw_ops` в `cmd_apply_bg`/`cmd_apply_all_bg`, ретрай (2 попытки с паузой 3 с) и автоматический fallback на уже активного проверенного кандидата при сбое переприменения лидера, плюс согласование `run_id` (`${id#applyall_}`) и закрытие FD `3..9`.
- **feat(ui):** в модальном окне перебора добавлен выбор режима (`fast`/`best`), живой поток лога перебора в «Журнале прогона» (`renderBatchToScanMonitor`) и отдельная панель **«🏆 Подтверждённые кандидаты перебора»** (`#bcw-batch-winners`, `renderBatchWinners`) с сортировкой по стабильности и скорости и кнопками `📋` / `⚡ Применить` для каждого кандидата.
- **fix(ui):** исправлено выравнивание правой панели шапки (`.bcw-header-actions`) и переведено всплывающее окно «🔔 События автопилота» на viewport-aware позиционирование (`positionNotifPopover`), исключающее обрезание за левым краем экрана при переносе элементов шапки.
- **test(ci):** добавлен набор из 5 офлайн-тестов `tools/test_apply_all.py` в `.github/workflows/ci.yml`.

## [0.50.2] (2026-12-11)
- **feat(scan,helper):** добавлен 5-секундный `diagnose_block_type()` (pre-flight диагноз `ip_blocked` / `sni_blocked` / `data_throttle` / `open_or_soft`) с приоритизацией data-фазы при дросселировании; в Фазе 1 добавлено покрытие `tls12` для семейств 10–13 и строгая фильтрация корпуса под активные протоколы домена.
- **feat(scan,fingerprint):** отпечаток DPI (`probe_eval`) и адаптивный генератор Фазы 2 (`generate_adaptive_corpus`) расширены на семейства `ipfrag`, `reverse`, TSPU 3.0 (`clone`, `send_echo`, `data_badsum`) и все 5 приёмов Wizard Lua DPI (`wizard_temporal`, `wizard_shadow`, `wizard_recpoison`, `wizard_poly`, `wizard_shield`), а также используют измеренный `fake_ttl` и вычитают уже проверенных кандидатов Фазы 1.
- **fix(scan,ranking):** верификация реальной передачи данных (`blockcheckw check` Фазы 3) включена для пресетов `custom_*`, `domains`, Instagram, X и Twitch; отбор топ-3 кандидатов ранжируется по `verified` → `coverage` → числу протоколов → `EWMA`-скорости из памяти с полной классификацией семейств.
- **fix(circular,evolve):** в `circular-builder.lua` добавлено отдельное семейство `ipfrag` и динамическое переключение `--payload=all` для `data_phase_shield`, `badsum:pos=2:nodrop` и `wssize`; в `evolve.lua` убран сброс `hostfakesplit` в связке со `split`, `wssize` вынесен до `--payload=`, а data-фаза принудительно ставит `--payload=all`.
- **test(ci):** добавлен набор из 7 офлайн-тестов `tools/test_selection_algorithm.py` в `.github/workflows/ci.yml`.

## [0.50.1] (2026-12-10)
- **fix(init,helper):** закрыт унаследованный файловый дескриптор `1000` (`procd_zapret2wizard.lock`) в фоновых подпроцессах `init.d/zapret2wizard` и `cmd_canary_start_locked`/`cmd_canary_run`, устранивший вечную блокировку `/etc/init.d/zapret2wizard status|start|stop|restart`; в `cmd_diag()` статус `zapret2wizard`/`zeroblock` защищён `timeout 3` с быстрым фоллбэком по `nfqws2` (исправлено зависание «📋 Скопировать диагностический отчёт» > 20 с и восстановление службы после скана).
- **fix(scan,dns):** добавлен `_domain_resolvable_ipv4()`, исправлен `target_domain()` (разделено присваивание `_slug` и пути hostlist + фильтрация голых IPv4-строк) и обновлена петля автовыбора пробы в `cmd_start()` (пропуск неразрешаемых доменов и `curl rc=6`), что устраняет `ERROR: DNS resolve failed` на пресетах со списками доменов и IP (включая `custom_*`).
- **fix(canary):** `cmd_canary_run()` пропускает замеры во время `/tmp/bcw_scan_paused`, `/var/run/bcw_scan.lock`, `bcw_engine_repair.lock` и `bcw_apply_runtime.lock`, не фиксируя ложных сбоев.
- **test(ci):** расширен `tools/test_v050_redesign.py` проверками закрытия `fd 1000`, паузы canary, `target_domain` и `_domain_resolvable_ipv4`.

## [0.50.0] (2026-12-10)
- **feat(ui):** полный редизайн веб-интерфейса LuCI (`main.js`): шапка с индикатором Автопилота, центр уведомлений `🔔` с непрочитанным бейджем, 4 KPI-карточки и 5 вкладок («🎛 Пульт и Сканер», «🧬 Эволюция», выделенная «📋 Списки доменов», «📜 Журнал», «🩺 Диагностика и Система») с переключением тёмной/светлой палитры, изолированной от сторонних тем (включая `footstrap`).
- **feat(presets,helper):** пресет «Мои пресеты доменов» переработан: удалён конфликтующий «Свои домены», добавлено создание независимых пресетов `custom_*` (**«＋ Создать пресет»**) с собственным файлом hostlist и отдельной стратегией `BlockcheckW_Custom_<slug>`; `cmd_start_bg` синхронно проверяет цель и сбрасывает `blockcheckw_status.json` / `blockcheckw_run.log` до запуска фона (устранён повтор старых результатов); поддержаны мульти-доменный ввод, `--probe-domain` и автовыбор SNI-пробы.
- **feat(autopilot,init):** внедрено 3-уровневое самовосстановление (`canary=1`, интервал `60 с` включены по умолчанию в `/etc/init.d/zapret2wizard`, `live_health`, `notifications_get/read/clear`), авторемонт 2-го уровня после 2 сбоев подряд с cooldown `30 мин` (включая проверку `youtubei` API и GGC) и кнопка мгновенного ремонта 3-го уровня **«🚑 Починить сейчас»** (`repair_now`).
- **feat(evolve,lua):** ночное обучение переименовано в **«🗓 Обучение»** с произвольным выбором времени `<input type="time">` (`evolve_night_set --time HH:MM`) и вкл/выкл тумблером; в `evolve.lua` добавлена атрибуция геномов по пресетам (`target`, `targets`, `by_target`), а в UI — фильтры по пресетам (`Все`, пресеты, «Общие / ранние») и прицельный `genome_apply`.
- **test(ci):** добавлены офлайн-тесты [test_v050_redesign.py](tools/test_v050_redesign.py) в `.github/workflows/ci.yml`, обновлены `test_evolution_ui.js` и `test_audit_fixes.py`.

## [0.49.0] (2026-12-09)
- **feat(dpi,lua):** добавлен собственный программируемый Lua-модуль `zapret-wizard-dpi.lua` (Этапы 1 и 2, совместим с Lua 5.1/LuaJIT/5.4 и не меняет длину TCP-потока): `temporal_choke` (задержка головы через `timer_set`), `sni_shadow_overlap` (теневой браузерный ClientHello с белым SNI и перекрытием), `tls_rec_poison` (framing-десинк на уровне TLS-записей `appdata`/`ccs`/`splitrec`), `data_phase_shield` (защита пост-хендшейка с автоотключением `instance_cutoff_shim`) и `poly_rotor` (полиморфная ротация 4 веток на каждый поток с LRU до 256 хостов).
- **feat(scanner,helper,evolve,circular):** интеграция **Family 13** в корпус `blockcheckw-helper`, ортогональная классификация в `circular-builder.lua`, наследование и мутации в `evolve.lua`, автоматическое подключение `--lua-init=@.../zapret-wizard-dpi.lua` в `init.d/zapret2wizard`, `engine.sh` и Rust-сканере `src/config.rs`.
- **test(ci):** добавлен набор офлайн-тестов `tools/test_wizard_dpi.py` в `.github/workflows/ci.yml`.

## [0.48.18] (2026-12-09)
- **feat(evolve,catalog,ui):** в окне публикации геномов кнопка «⬇ Скачать файл» заменена на основную **«⬆ Загрузить на GitHub»**, а в блок «Эволюция стратегий» добавлен тумблер **«Автозагрузка геномов на GitHub после эволюции»** и настройка адреса Worker (`catalog_upload`, `catalog_upload_config_get/set`, `CATALOG_UPLOAD_URL_DEFAULT`).
- **feat(catalog,ci):** добавлено безсерверное реле Cloudflare Worker (`cloudflare/genome-relay/`) + workflow `.github/workflows/genome-intake.yml` и объединитель `scripts/merge_genome_catalog.py` для автоматической валидации аргументов `nfqws2` и обновления `genomes/<ASN>.json` и `genomes/index.json` прямо в `main`.
- **fix(evolve,privacy,helper):** домашний публичный IPv4 автоматически удаляется из строки провайдера при экспорте, публикации и слиянии; добавлен авто-обход ТСПУ для `*.workers.dev` при таймауте/сбросе TLS (`_catalog_ensure_host_bypass`).

## [0.48.17] (2026-12-09)
- **fix(install,opkg):** удалён неподдерживаемый в OpenWrt `opkg` флаг `--force-architecture` из `install.sh` и `blockcheckw-helper` (`pkg_update_install_file`) — вместо него передаётся штатный `--add-arch <arch>:5` только при несовпадении `DISTRIB_ARCH` и архитектуры пакета (исправляет установку и обновление на OpenWrt 24.10 / `mipsel_24kc` из issue #21).

## [0.48.16] (2026-12-09)
- **fix(helper):** `write_status()` сделан безопасным под `set -u` (`${1:-idle}` .. `${4:-}`), защищена запись `$PID_FILE`, а циклы прогресса Фазы 1 и Фазы 2 переведены на `_bcw_proc_alive()` через `/proc/$pid/status` (с распознаванием зомби `State: Z` без вызова `kill -0`).

## [0.48.15] (2026-12-09)
- **feat(scan,ui):** под полосой прогресса обычного поиска стратегий по пресету добавлен живой «📜 Журнал прогона» (`#bcw-scan-logwrap`) с индикатором статуса записи, умной автопрокруткой и сохранением карточки после завершения/ошибки или перезагрузки страницы.
- **feat(scan,helper):** добавлена функция `format_scan_log_tail()`, обновляющая `status.log` из `/tmp/blockcheckw_run.log` при каждом опросе (очистка ANSI-кодов, удаление многострочного JSON-отчёта и `neighbours`, сворачивание ndjson-прогресса в одну строку); Фаза 1 переведена на фоновый запуск с `--progress` (15% → 34%) и читаемые метки этапов.

## [0.48.14] (2026-12-09)
- **feat(scanner,tls):** в Rust-сканере `blockcheckw` добавлен глобальный флаг `--tls-hello=browser|compact` (по умолчанию `browser`): TLS 1.3 ставит `X25519MLKEM768` первым и отправляет браузерный 2-пакетный ClientHello (>1400 Б).
- **feat(tspu3,helper,evolve,circular):** внедрены этапы 1 и 2 (`Family 12 TSPU 3.0`: `tls_client_hello_clone:blob=hs1/hs2`, `send:repeats=2`, `--payload=all` `badsum:pos=2:nodrop:repeats=2|4`; раздельная классификация `sni` / `ipdrop` / `freeze` в `transport_check` и `netcheck`; режим `rotor` `fails=1:time=30:retrans=2` и `nld=3`; фильтрация ISP-кэшей по ASN15169 Google-префиксам в `dead_clusters.lua google_nodes`, команда `yt_multinode` в `blockcheckw-helper` и жадный set-cover в `circular-builder.lua`).
- **fix(evolve,ui):** добавлен retry-механизм `evoPollRetry`/`scheduleEvoPoll` в `refreshEvolution()` при кратковременных ошибках `rpcd`/пустом stdout и построчный прогресс `тест стабильности t/N` в `cmd_evolve`.

## [0.48.13] (2026-12-09)
- **fix(evolve,ui):** исправлен `ReferenceError` в `refreshEvolution()` — восстановлены автоопрос каждые 4 с, состояние кнопок Старт/Стоп и модалка подтверждения «Спросить перед применением»; добавлен тумблер включения ночного обучения (`cron_evolve`), асинхронный `runLongHelper` для `catalog_fetch` и URL-импорта, таймаут `fix_ytapi --deep` увеличен до 600 с, убран лишний стартовый вызов `memory_dump`.
- **fix(evolve,helper):** `_scan_status_stale()` больше не считает живую эволюцию (`/tmp/bcw_evolve.running`) зависшим сканом и защищает её от `SIGKILL` из `health_tick`/`scan_busy`; в `cmd_evolve_start` добавлены проверка `scan_busy` и `setsid`-отвязка от `rpcd`; пробные применения больше не перезаписывают `.last_good_config` и не плодят `.bak.*`; при `applied=0` служба перезапускается на восстановленном конфиге, перед `fix_ytapi --deep` чисто освобождается `bcw_scan.lock`; `cmd_evolve_nightly` пропускает выключенные пресеты.
- **fix(memory,evolve):** исправлен порядок аргументов `mem filter` в `blockcheckw-helper`, счётчик `ban` и добавлена атомарная запись в `strategy_memory.lua`; в `evolve.lua` исправлено имя blob (`blob_tls_clienthello_www_google_com`), флаг `no_quarantine` для не-JSON файлов в `read_json()`, текстовый fallback `shortlist` для `--out-range=...` и слияние `history`/экспорта по родственным ключам провайдера.

## [0.48.12] (2026-12-08)
- **fix(uninstall):** исправлен deadlock `pre-deinstall`/`timeout` при удалении через `apk` (`bcw_lifecycle_remove` больше не захватывает повторно `bcw_policy.lock`, добавлена BusyBox-совместимая обёртка `bcw_lifecycle_run_bounded`), а также добавлена полная очистка конфигов, стратегий, списков доменов, `/tmp` и кэша LuCI при удалении службы (внешние бинарники в `/opt/zapret2` сохраняются).
- **feat(defaults):** пресеты по умолчанию выключены и не содержат старых стратегий до первого подбора (включаются автоматически после нахождения рабочей стратегии); автоприменение найденной стратегии и защита «Мёртвые кластеры googlevideo» включены по умолчанию.
- **feat(provider):** автоопределение провайдера выполняется сразу в `postinstall` и при открытии панели, если провайдер ещё не определён.

## [0.48.11] (2026-12-08)

### fix(deps,helper,ui): добавлен Lua-рантайм в зависимости APK/IPK/SDK и явная диагностика

- В `packaging/dependencies.json`, `build-apk.sh`, `build-ipk.sh`, `build.py` и `Makefile` добавлены обязательные зависимости `lua`, `luci-lib-jsonc`, `luci-lib-nixio`, `libuci-lua` (~301 КБ суммарно), без которых на чистом OpenWrt 24.10/25.12 падали `test`, подбор, эволюция и часть `info`.
- В `blockcheckw-helper` (`cmd_test_impl`, `cmd_doctor`, `cmd_selftest`) и `main.js` добавлена явная ошибка/диагностика при отсутствии `lua` или модулей `luci.jsonc`/`nixio`/`uci`.
- В `tools/e2e_clean_install.py` добавлена строгая проверка наличия установленных файлов Lua-рантайма.


## [0.48.10] (2026-12-08)

### fix(install): обход 4 КБ ограничения заголовков uclient-fetch на OpenWrt

- В `install.sh` на чистом роутере (`[ -z "$ROOT" ]`) кроме `openssl-util` автоматически доустанавливаются `curl ca-bundle`, чтобы загрузки `RELEASE-MANIFEST` и `.apk`/`.ipk` не упирались в буфер заголовков 4096 байт встроенного `uclient-fetch` из-за длинного `Content-Security-Policy` ответа `github.com`.
- В `README.md` и Usage-шапке `install.sh` однокомандная установка переведена на `https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/main/install.sh`.


## [0.48.9] (2026-12-08)

### fix(ci,e2e): исправление прогона CI и публикации APK/IPK feed

- Параметризован путь lock (`BCW_SCAN_LOCK_DIR`/`BCW_SCAN_ACTIVE_FILE`) в `scan_force_reset` и `tools/test_scan_reset_owned.sh` для прохождения `openwrt-scripts` под непривилегированным пользователем на GitHub Actions.
- В `tools/e2e_clean_install.py` строгий контроль (`root:root` и наличие `release-verify.sh`/`release-public.pem`) применяется только к тестируемому пакету, а не к базовому `v0.46.5` при проверке обновления.


## [0.48.8] (2026-12-08)

### fix(ui): устойчивый polling и fallback при перезапуске rpcd

- Обработка `RPCError -32000: Object not found` и временных сетевых сбоев (`NetworkError`, `Failed to fetch`, `Connection failed`) в `runLongHelper` как транзиентных повторов.
- Перевод этих ошибок в `.catch()` обновления на проверку фактической установленной версии (`verifyVersion`) вместо ложного окна «Ошибка сети».


## [0.48.7] (2026-12-08)

### fix(audit): исправление проблем упаковки, установщика, helper, эволюции и LuCI (AUD-01..AUD-16)

- **Упаковка (APK/IPK):** выставление владельца `0:0` через `fakeroot` в `build-apk.sh`, закрытие FD `3..9` в `post-install`, включение `release-verify.sh` и `release-public.pem` в `build-ipk.sh`.
- **Установка и обновление:** в `install.sh` заменён несовместимый `wget --tries` на BusyBox-совместимый цикл, добавлен `apk update` и скачивание по тегу; в `pkg_update` исправлены маппинг архитектур, очистка временных файлов и блокировка параллельного запуска.
- **Helper и инициация:** исправлены JSON-ответ `cmd_job_status`, закрытие FD и `job_kill_env`, поддержка `--pause-others` и таблиц `mangle` в префлайте, строгий HTTPS/TLS в `catalog_fetch`/`evolve_import`, изоляция глоббинга в hostlist, `setsid`/process-group в canary и согласована очистка PID с `procd`.
- **Эволюция, пресеты и UI:** трим PID в `genomes_lock`, проверка `cron_evolve`/crontab и allowlist `is_safe_nfqws_args` в `evolve.lua`; `allow_4xx` для Twitch `usher.ttvnw.net`; масштабирование таймаута `runLongHelper`, строгий `addDomainsToGeneral` и честное отображение отката в LuCI.


## [0.48.6] (2026-12-08)

### fix(update): retry сетевых операций

- Скачивание `RELEASE-MANIFEST` и пакета, а также запрос latest tag
  повторяются при обрывах GitHub (до 3 попыток).



## [0.48.5] (2026-12-08)

### fix(update): устойчивый интерфейс обновления

- Post-install перезапускает rpcd; LuCI-polling теперь переживает
  временный обрыв RPC и не показывает ложный SessionError.
- Если сессия всё же оборвалась, UI проверяет фактическую версию через
  helper и показывает «Обновление установлено» только при совпадении,
  иначе — честное «не удалось подтвердить».



## [0.48.4] (2026-12-08)

### fix(install): строгий TLS для --root opkg

- Убран оставшийся `--no-check-certificate` во втором opkg-пути
  (`--root` без musl-загрузчика); release integrity test зелёный.



## [0.48.3] (2026-12-08)

### fix(install): строгий TLS в opkg-пути

- Убран `--no-check-certificate` из `opkg update/install`; проверка
  TLS не отключается. Release integrity test обновлён под встроенную
  проверку RELEASE-MANIFEST.



## [0.48.2] (2026-12-08)

### fix(install): надёжность автоустановки

- `install.sh --root DIR` для автоматического clean-install теста на
  официальном OpenWrt rootfs (apk/opkg запускаются из rootfs).
- Bounded retries (curl/wget) при сетевых сбоях GitHub.
- Clean-install проверен на чистом OpenWrt 25.12.6 x86_64: подпись,
  зависимости, пакет и helper установлены.



## [0.48.1] (2026-12-08)

### fix(ci): публикация install.sh

- Release job копировал install.sh из неверного пути; исправлено,
  теперь one-command installer публикуется в GitHub Release.



## [0.48.0] (2026-12-08)

### feat(install): автоматическая установка одной командой

- `install.sh` стал self-contained: определяет arch/apk/opkg, ставит
  `openssl-util`, качает `RELEASE-MANIFEST`+`.sig`, проверяет встроенным
  pinned-ключом, выбирает пакет, проверяет SHA-256 и ставит его.
- Скрипт публикуется в GitHub Release (`install.sh`), включён в SHA256SUMS
  и release manifest, покрыт CI-контрактом.
- README: простая установка одной командой.



## [0.47.5] (2026-12-08)

### fix(hostlist): чтение staging

- При разбиении доменов по пробелам сохранён прежний контракт:
  ошибка чтения/поиска (rc>1) по-прежнему валит сохранение, а не
  маскируется как «домен не найден».



## [0.47.4] (2026-12-08)

### fix(update): success при отсутствии обновлений

- Release-путь, обнаруживший актуальную версию, возвращает
  `{"success":true,"updated":false}` вместо ошибочного статуса; cron не
  пишет ложную ошибку «уже обновлено».



## [0.47.3] (2026-12-08)

### fix(update): выбор release asset

- Исправлен awk-фильтр asset по архитектуре (`_${arch}.apk/.ipk`),
  из-за которого release-путь падал и обновление уходило в feed-fallback.



## [0.47.2] (2026-12-08)

### fix(update): release-путь первичен

- Обновление сначала ставит versioned release asset (github assets не кэшируются,
  как raw.githubusercontent), feed используется как резерв.
- Исправлен приоритет shell-операторов при выборе метода.



## [0.47.1] (2026-12-08)

### fix(update): устойчивость feed и cron на upgrade

- Ненулевой `apk update` (DPI-сбой raw.githubusercontent) больше не блокирует
  feed-путь: обновление продолжается по локальному индексу, при неудаче —
  release-fallback.
- `post-upgrade` (apk) и `postinstall` (opkg) теперь устанавливают cron
  `bcw-autoupdate`, поэтому автообновление включается и при upgrade.



## [0.47.0] (2026-12-08)

### feat(update): автоматическое обновление

- Кнопка «Обновить» и ежедневный cron теперь ставят **подписанный пакет**
  через `apk`/`opkg`, а не заменяют файлы: feed-путь использует signed index,
  fallback — versioned release asset, проверенный `RELEASE-MANIFEST`.
- В payload добавлены `release-verify.sh` и pinned публичный ключ;
  `openssl-util` добавлен в зависимости для проверки manifest.
- Ежедневный `pkg_update --auto` (04:40, отключается `uci set zapret2wizard.main.auto_update=0`).
- UI показывает версию и «уже актуально» вместо fail-closed ошибки.



## [0.46.7] (2026-12-08)

### fix(hostlist): пробелы разделяют домены

- Вставка `web.telegram.org api.telegram.org` одной строкой больше не
  склеивает адреса в один: `_hl_collect` разбивает строку по пробелам/табам,
  проверяет каждый токен и сохраняет отдельные записи.
- `_hl_collect` сделан безопасным при `set -e` у вызывающего shell.



## [0.46.6] (2026-12-08)

### security(P0): проверяемая цепочка release/install

- Versioned release публикует подписанные `RELEASE-MANIFEST` и `RELEASE-MANIFEST.sig`; manifest связывает tag, commit, размер и SHA-256 всех assets.
- Корневой installer больше не является `curl | sh`: проверяет versioned bundle до распаковки/исполнения.
- CI отказывается публиковать unsigned feed/release без `APK_SIGN_KEY`.
- Неподписанное branch-update из LuCI и автозагрузка executable движка отключены; используйте подписанный APK feed или проверенный bundle.
- Добавлены офлайн regression-тесты проверки подписи, hash, tag и expiry.



## [0.46.5] (2026-12-05)

### fix(apply): сторонние DPI и домены

- `cmd_apply_impl` проверяет сторонние queue-таблицы/чужие nfqws2 и не
  применяет кандидата, пока включён Forkop/zapret — иначе все 26 могут
  «не подтвердиться» из-за чужого перехвата.
- «Свои домены» нормализуют URL: `https://web.telegram.org/...` →
  `web.telegram.org`; мусор пропускается с предупреждением, а не молча.
- Уведомление показывает, какие домены добавлены и сколько пропущено.



## [0.46.4] (2026-12-03)

### fix(update): SessionError после обновления

- `cmd_update` больше не перезапускает rpcd синхронно: рестарт через 8 с,
  после того как UI успевает прочитать `success` из job.
- UI при `SessionError`/`Login session is expired` показывает «Обновление
  выполнено» с кнопкой перезагрузки, а не страшную «Ошибка сети».



## [0.46.3] (2026-12-03)

### fix(scan): зависшие локи и сторонние DPI

- `_scan_status_stale` + `scan_force_reset`: если статус done/error или
  лок старше 180 с, осиротевшие helper/сканер-процессы убиваются, лок снимается.
- `scan_busy` и гонка за лок используют автосброс: больше нет вечного
  «Подбор уже выполняется» после зависшего скана.
- `scan_preflight` теперь явно останавливается при сторонних queue-таблицах
  (например Forkop) или чужих nfqws2, вместо 0 стратегий.
- `Forkop` добавлен в список конфликтов и `--pause-others`.



## [0.46.2] (2026-12-03)

### fix(scan): шире очистка stale scanner

- Убираем ppid-фильтр: любой `nfqws2 --uid=65534` при отсутствии
  `/var/run/bcw_scan.lock` считается осиротевшим и убивается перед preflight.
- Закрывает #19: такой процесс перехватывал baseline и давал 0 стратегий.



## [0.46.1] (2026-12-03)

### fix(scan): stale scanner engine

- Осиротевший `nfqws2 --uid=65534 --qnum=...` (часто ppid=1 после старого
  скана) перехватывал baseline, и любой подбор давал 0 стратегий.
- `scan_preflight` перед сканом убивает такие scanner-движки; активные
  движки wizard (`--user=daemon`) не затрагиваются.



## [0.46.0] (2026-12-03)

### fix(ui): обновление в фоне + панель эволюции

- `doRunUpdate` теперь вызывает `update` через `runLongHelper` (job_start/
  job_status), поэтому 30-секундный XHR-таймаут rpcd больше не показывает
  ложную «Ошибка сети».
- Панель «Эволюция»: ночные настройки в модалке с чекбоксами; кнопка
  «⏹ Отменить эволюцию» всегда видна и активируется сразу после запуска.



## [0.45.9] (2026-12-03)

### fix(ui): аккуратная панель эволюции

- Ночные настройки вынесены в модалку «🕓 Ночное обучение»: время и
  чекбоксы пресетов вместо тесного мультиселекта.
- Кнопка «⏹ Отменить эволюцию» всегда видна; активируется сразу после
  запуска, не дожидаясь polling-статуса.



## [0.45.8] (2026-12-03)

### fix(ui): мультиселект ночных пресетов

- Убрано текстовое поле `preset_*`: ночные цели выбираются multi-select,
  как и выпадающий список для ручного запуска.



## [0.45.7] (2026-12-03)

### feat(evolve): настройка ночного обучения

- Ночной прогон теперь берёт время из `main.evolve_hour`/`main.evolve_minute`
  и список целей из `main.evolve_targets` (по умолчанию YouTube + Discord).
- В панели «Эволюция» добавлены поля времени и пресетов, кнопка «Сохранить ночное».
- `next_run` в `evolve_status` читается из реальной cron-записи `bcw-evolve`.
- Отмена после запуска уже доступна кнопкой «⏹ Остановить эволюцию» (и
  `blockcheckw-helper evolve_stop`).



## [0.45.6] (2026-12-03)

### fix(evolve): домен для YouTube API

- `cmd_evolve` не маппил `preset_youtubei`/`youtubei`/`ytapi` и подбирал
  стратегии по `www.youtube.com`. Теперь использует `youtubei.googleapis.com`;
  Instagram и builtin тоже приведены к доменам target_domain.



## [0.45.5] (2026-12-02)

### fix(ui/jobs): polling не ждёт job_start RPC

- `runLongHelper` запускает `job_status`-polling сразу, не дожидаясь ответа
  `job_start` (rpcd мог «висеть», хотя job уже завершился).
- `browser_e2e` batch-count больше не привязан к пустому builtin; проверяет,
  что счётчик не остался от предыдущей цели.



## [0.45.4] (2026-12-02)

### fix(ui/jobs): единый откат и устойчивый polling

- Шапка: одна кнопка «↩ Откат» открывает быстрый откат к снимку перед
  последним применением и список до 10 проверенных конфигураций;
  дублирующая «🕘 История» удалена.
- Нижняя вкладка переименована из «🕘 История» в «📋 Журнал».
- `runLongHelper` больше не зависает, если `job_start` RPC оборвался после
  фактического старта: сразу проверяет `job_status` и продолжает polling.



## [0.45.3] (2026-12-02)

### Стабилизация helper/UI, эволюции, DNS, установщика и mipsel/mips CI

- **genome_apply & youtubei (`NEW-01`)**: `cmd_genome_apply` читает результат `cmd_apply` через `BCW_APPLIED_JSON` и `luci.jsonc`; добавлены цели `youtubei`/`preset_youtubei`/`ytapi` и `tcp16` в `_strategy_section`, `cmd_apply_impl`, `cmd_start`, `ensure_preset_hostlist`; модальное окно эволюции в `main.js` переведено на асинхронный `runLongHelper`.
- **youtube_audit & QUIC (`NEW-02`)**: `quic.reject` отслеживает живую таблицу `inet bcw_quic` и `firewall.reject_quic.enabled=1`.
- **BusyBox фоновые задачи (`NEW-03`)**: заменён неподдерживаемый `stat -c %Y` на `_file_mtime()` (`date -r` + `nixio.fs.stat`); `cmd_job_start` и `job_prune_done` корректно очищают старые директории; убран retry-костыль в `tools/browser_longjobs.cjs`.
- **Обновление и права (`NEW-04`)**: `cmd_update` работает с `umask 022` и `chmod 644/755`, скачивает `lua/zapret-*.lua`, списки `ipset/*.txt`, недостающие fake-блобы и сохраняет cron `# bcw-deadggc`; `strategies/zapret2_presets.json` синхронизирован с пакетной копией.
- **Эволюция и ранжирование (`NEW-05`, `BUG-13`)**: единый `genome_score` (граница Вильсона + стабильность), согласованный пересчёт `effective_stability` при битых `runs/okruns` (`(runs - okruns) < fail` или `total > runs`), сохранение DSL (`--payload=all`, `--out-range`, `seqovl`, `circular`) и поддержка `--no-apply`/`--dry-run` в `cmd_evolve`.
- **DNS и метрики (`NEW-06`, `NEW-07`)**: авторемонт неработающих/фильтрующих per-domain DoH-пинов (`dns_doh_repair_dead_pins` + fallback в `dns_alt_ensure_locked`); дедупликация `preset_youtubei` → `youtubei`.
- **Issue #17 (`mipsel`) и CI/установщик**: передача `--no-conflict-cleanup` при поддержке сканером, проверка `/proc/net/netfilter/nfnetlink_queue` в `pick_scan_qnum`, продвижение подтверждённого `rec_recipe` до `save_results`, `BCW_SCANNER_TARBALL` в `install.sh`, неблокирующая сборка `mipsel_24kc` / `mips_24kc` в `build.yml`, `tools/test_audit_fixes.py` в `ci.yml`, обновление `README.md`, `PACKAGING.md` и `PROVIDER-MATRIX.md`.



## [0.45.2] (2026-12-02)

### fix(evolve): честная сортировка топ-геномов

- Победитель выбирается по `ok` и `stability`, а не по случайному размеру
  HTML www.youtube.com; `best` остаётся справочно.



## [0.45.1] (2026-12-02)

### Завершение аудита 2026-12-01

- `genome_apply` идёт общим безопасным `cmd_apply` (снимок/verify/rollback).
- `install.sh` отказывается ставить старый сканер v0.12.x для mipsel; статус mipsel зафиксирован в README.
- `browser_longjobs` повторяет speedtest при флейке серийного запуска.
- В PROVIDER-MATRIX добавлен AS25513 (МТС Москва).
- Добавлен `tools/test_apply_lock.sh` (PID-файл блокировки).



## [0.45.0] (2026-12-01)

### Аудит 2026-12-01: P0/P1 исправления

- **BUG-01** `cmd_apply`: PID-файл блокировки записывается через `printf "$$"`.
- **BUG-02** Эволюция: `mode_status` отдаёт `hash(args)`; `mode_args` ищет hash + sibling-бакеты; `genome_apply` поддерживает `preset_youtubei`, ставит `enabled=1`, парсит JSON через `luci.jsonc` и вызывает `uci2config`.
- **BUG-03** Discord STUN помечен optional; провал `apply` пишет `runs=1` вместо `0` для честного stability.
- **BUG-04** `install.sh` и `cmd_update` теперь ставят `dead_clusters.lua`, `quicprobe.lua` и пакетную копию presets; dead_clusters пишет `module_missing` в meta.
- **BUG-05** `youtube_audit` отдаёт валидный boolean для `quic.reject`.
- **BUG-06** `next_run` эволюции = 06:10; добавлена кнопка остановки эволюции.
- **BUG-07/08/10** UI: `null` в speedtest, активный счётчик доменов, скрытие кнопки остановки батча.
- **BUG-09** устаревшие `gateway.instagram.com` заменены на `www.instagram.com`.
- **BUG-11** `domain_count` YTApi читает путь через UCI.
- **BUG-12** ротация завершённых job в `/var/run/bcw_jobs`; uninstall чистит runtime-lock.
- **BUG-15** PROVIDER-MATRIX приведена к 0.44.11/0.45.0.

**Осталось:** mipsel-сборка сканера (BUG-04), архитектура эволюции (BUG-13), flake browser_longjobs (BUG-14).



## [0.44.11] (2026-12-01)

### fix(helper): восстановление после битых 0.44.9/0.44.10

- 0.44.9/0.44.10 содержали повреждённый helper (дублирование хвоста и
  Syntax error) из-за JS-подстановки `$`.
- Helper восстановлен из 0.44.8; добавлены только force-пины Instagram
  перед `test` и обновление Discord-пинов.



## [0.44.10] (2026-12-01)

### fix(helper): синтаксис после 0.44.9

- В 0.44.9 строка `enabled` проверки Instagram была повреждена подстановкой
  `$` и helper не запускался (`Syntax error`).
- Строка восстановлена; перед `test preset_instagram` пины Meta
  принудительно применяются.



## [0.44.9] (2026-12-01)

### fix(test): Instagram DNS-пины перед проверкой

- `test preset_instagram` не вызывал `dns_fix_instagram`; если пины Meta
  терялись, `www.instagram.com` не резолвился и тест давал `curl_exit_6`.
- Перед тестом Instagram пины принудительно восстанавливаются (force),
  Discord — тоже обновляется.



## [0.44.8] (2026-12-01)

### fix(test): Instagram validation endpoints

- `gateway.instagram.com` и `static.cdninstagram.com` — корни, отдают 404
  (или не резолвятся) и валят `test preset_instagram`.
- Проверка идёт на `www.instagram.com/` и реальный favicon; на живом
  роутере оба отдают 200.



## [0.44.7] (2026-12-01)

### fix(packaging): CDN endpoints в пакетной копии presets

- 0.44.6 поправил `strategies/zapret2_presets.json`, но пакет ставит
  `openwrt/.../zapret2_presets.json`; фикс Discord/X не доезжал.
- Обе копии синхронизированы: Discord использует реальный DiscordSetup.exe,
  X — реальное изображение pbs.twimg.com.



## [0.44.6] (2026-12-01)

### fix(apply): stale lock и CDN-корни (AS21017, issue #17)

- `/var/run/bcw_apply_runtime.lock` теперь содержит pid; пустой/мёртвый
  каталог удаляется, живой процесс по-прежнему блокирует второй apply.
- Discord required endpoint использует реальный объект `DiscordSetup.exe`,
  X — реальное изображение pbs.twimg.com вместо корня, который отдаёт 404/400.
- Добавлен отчёт MegaFon AS12714 в матрицу провайдеров (#18).



## [0.44.5] (2026-11-30)

### fix(ui): прогресс сканера и пустой builtin

- Полоска больше не откатывается на второй этап (probe → adaptive).
- При нулевом результате для «Встроенных хостов» показывается причина:
  один домен-представитель может быть недоступен у провайдера.



## [0.44.4] (2026-11-30)

### fix(ui): чужой счётчик в «Перебрать все найденные»

- При переключении на пресет без найденных стратегий панель перебора
  оставалась с числом от предыдущего пресета.
- При загрузке новой цели счётчик сбрасывается и панель скрывается; для
  пустого результата вызывается `updateBatchUI()`.



## [0.44.3] (2026-11-30)

### fix(dns): не падать на умершем DoH-резолвере

- `scan_dns_mode` теперь считает DNS-сбоем `timed out`/`no servers`/
  `connection refused`, а не только NXDOMAIN/SERVFAIL.
- `dns_doh_ensure` проверяет текущий per-domain маршрут: залипший
  `127.0.0.1#5055` удаляется и переназначается на живой 5053, при
  необходимости — обратно на 5055.
- Ошибка DNS в статусе теперь содержит подсказку проверить
  `https-dns-proxy`/DoH на роутере.



## [0.44.2] (2026-11-30)

### fix(install): AS21017 installer-дефекты

- `install.sh` теперь копирует `tspu_catalog.txt` и `tspu_classifier.lua`,
  поэтому «Каталог ТСПУ не найден» после ручной установки не появляется.
- `AUTOSETUP=0` больше не пересоздаёт cron-строки `bcw-evolve`/`bcw-health`.
- Добавлены UCI opt-out: `zapret2wizard.main.cron_evolve=0` и
  `cron_health=0`; `cron_install` удаляет строки и не добавляет их обратно.



## [0.44.1] (2026-11-30)

### P0.5: понятный результат замера скорости

- Для `throttled`/неуспешного/неизмеренного замера добавлен блок «Что делать»
  и кнопка «🩺 Диагностика». Обычный успешный замер не меняется.



## [0.44.0] (2026-11-30)

### P0.5: доступ к «Своим доменам» и «Тесту стратегии»

- Эти режимы были в коде, но отсутствовали в быстрых плитках целей —
  пользователь не мог их выбрать.
- Добавлены плитки 🎯 «Свои домены» и 🧪 «Тест стратегии»; открываются
  существующие поля ввода домена/URL и выбор строки десинка.



## [0.43.9] (2026-11-29)

### fix(ui): понятная ошибка проверки при остановленной службе

- Раньше вместо объяснения было только «Не удалось выполнить комплексную
  сетевую проверку».
- Теперь открывается модалка с причиной и действиями: «▶ Запустить службу»,
  «🩺 Диагностика», «Закрыть».



## [0.43.8] (2026-11-29)

### P0.5: понятные состояния неудачной проверки

- Для degraded/blocked и остановленной службы в модалке результатов появился
  блок «Что делать» с конкретным следующим шагом.
- Добавлены действия «▶ Запустить службу» и «🩺 Диагностика»; при неудаче
  остаётся «⚡ Запустить поиск рабочей стратегии».



## [0.43.7] (2026-11-29)

### P0.5: ленивый doctor без конкуренции RPC

- Doctor больше не входит в `load()` и не запускается сразу после рендера:
  он стартует через 10 с, а при активной long-job — переносится.
- Так первый рендер остаётся быстрым, а `job_start` проверок/отмены не
  конкурирует с фоновой диагностикой.



## [0.43.6] (2026-11-29)

### fix(ui): стабильный рендер важнее фонового doctor

- Фоновый doctor-job создавал постоянные короткие RPC и мог блокировать
  `job_start`/speedtest (`XHR request timed out` в браузере).
- Doctor возвращён в `load()`; non-blocking `ensureHostlists` и
  `data-bcw-ready` маркер сохранены. Это медленнее на первом рендере, но
  убирает конкуренцию RPC.



## [0.43.5] (2026-11-29)

### fix(ui): фоновый doctor не блокирует действия

- Прямой `getDoctor()` после первого рендера занимал RPC-очередь и мог
  задерживать `job_start` кнопки «Проверить доступность» — кнопка отмены
  появлялась с большой задержкой.
- Doctor теперь запускается как background job (`job_start`/`job_status`),
  поэтому быстрый первый рендер сохранён, а проверки доступности и отмена
  реагируют сразу.



## [0.43.4] (2026-11-29)

### P0.5: ещё быстрее первый рендер

- `ensureHostlists()` больше не блокирует `load()`: списки создаются в фоне,
  страница строится по status/info. Это ещё ~2 с на первом открытии.
- В конце render выставляется `body[data-bcw-ready="1"]`; browser E2E ждёт
  этот маркер, а не просто появление кнопки — устраняет флейк клика до
  завершения инициализации.



## [0.43.3] (2026-11-29)

### P0.5: первый рендер без ожидания doctor

- `getDoctor()` убран из критического `load()`: страница строится по status/info,
  а doctor + repair-баннер догружаются после первого рендера.
- Измерено до: app load ~9.5 с, batched RPC ~6.5 с. Цель — убрать ожидание,
  не ухудшая баннер неисправностей (он обновляется фоновым refresh).



## [0.43.2] (2026-11-29)

### fix(ui): карточка первого запуска не появлялась

- `mainLayout.insertBefore(firstRunCard, quickActionsBar)` вызывался до того,
  как `quickActionsBar` стал child-узлом `mainLayout` — DOMException
  NotFoundError. Карточка теперь вставляется после панели действий.



## [0.43.1] (2026-11-29)

### fix(ui): карточка первого запуска не показывалась

- Условие `noResults` зависело от структуры `statusData.strategies` и могло быть
  ложным даже при пустом статусе. Теперь карточка показывается при
  `status` = idle/unknown (и не скрыта пользователем).



## [0.43.0] (2026-11-29)

### P0.5: первый запуск

- На главной появляется карточка «🚀 Первый запуск: с чего начать», если ещё нет
  результатов скана и поиск не запускался: «Проверить доступность»,
  «Запустить поиск», «Диагностика».
- Карточка скрывается после действия или кнопкой «Скрыть» (localStorage),
  не мешает опытным пользователям.



## [0.42.3] (2026-11-29)

### fix(ui): гонка отмены long-job

- Браузерный E2E показал: после отмены появлялось «Не удалось проанализировать
  ответ проверки». `cancelled` выставлялся только после ответа `job_stop`,
  а polling успевал завершиться раньше и отдавал пустой stdout как ошибку.
- Теперь флаг отмены выставляется сразу по клику; UI показывает
  «Проверка отменена», без ложной ошибки.



## [0.42.2] (2026-11-29)

### fix(job): отмена `test` оставляла helper-субпроцессы

- Браузерный E2E поймал: после отмены «Проверки доступности» (`test`)
  оставались `/bin/sh blockcheckw-helper test ...` процессы, хотя `selftest`
  очищался. Причина — helper-потомки успевали выйти из process group.
- Каждая job получает `BCW_ACTIVE_JOB=<name>` в окружении; `job_stop` после
  group/tree kill добивает процессы по этому тегу. Сервисные `nfqws2` и
  `procd` не затрагиваются (фильтр по cmdline).
- Browser E2E: отмена `test` → 0 helper-процессов, служба running, test optimal.



## [0.42.1] (2026-11-29)

### UI: обратная связь после отмены long-job

- После отмены длинной проверки показывается уведомление «Проверка отменена»;
  модалка прогресса закрывается, ложной ошибки нет.

- Добавлен `tools/browser_e2e.cjs` — Playwright-сценарий: логин в LuCI,
  страница приложения, запуск проверки, отмена, проверка уведомления и
  отсутствия красного баннера. Требует роутер и Chrome, запускается вручную.



## [0.42.0] (2026-11-29)

### P0.1: отмена long-job

- Пока выполняется длинная проверка, UI показывает кнопку «⏹ Отменить проверку»;
  она вызывает `job_stop` и закрывает прогресс без ложной ошибки.
- `job_stop` теперь пишет pid самого wrapper, TERM/KILL идут по process group
  И всему дереву процессов; wrapper по TERM гасит группу. До этого убивалась
  только обёртка, а `timeout`/`selftest` оставались сиротами.
- Live: отмена `selftest` не оставляет процессов, служба остаётся running,
  test optimal.



## [0.41.0] (2026-11-29)

### P0.1: оставшиеся долгие helper-действия через job

- На `job_start`/`job_status` переведены: «Проверить YouTube» (`youtube_audit`),
  сравнение стратегий (`strategy_compare`), «Починить API YouTube» (`fix_ytapi --deep`,
  до 2–3 минут) и установка движка (`install_engine`).

- Раньше эти кнопки могли получить обрыв RPC через ~30 с при медленной сети;
  теперь выполнение фоновое, UI опрашивает статус.



## [0.40.1] (2026-11-29)

### fix(pkg): clean reinstall после uninstall не поднимал службу

- `pre-deinstall` создаёт fail-closed маркер `/var/run/bcw_service.removing`
  и останавливает службу. После удаления пакета маркер никто не убирает;
  повторная установка выполняла post-install restart, но init отказывался
  стартовать → `active with no instances`, 0 nfqws2, test degraded.
- post-install/postinst (apk, ipk, SDK) теперь удаляют stale
  `bcw_service.removing`/`bcw_service.stopped` перед restart: установка пакета
  — это явный старт службы.
- Live-проверка: clean uninstall → install 0.40.1 → nfqws2 запущены, test optimal.



## [0.40.0] (2026-11-29)

### P0.1: «Замер скорости» через job-фреймворк

- Кнопка «Замер скорости» теперь запускает `speedtest` через
  `job_start`/`job_status` с таймаутом 120 с и опросом статуса,
  а не синхронным `file.exec`. На медленной линии/большом образце
  больше нет обрыва RPC через ~30 с.
- `test`/`selftest` уже работают через тот же механизм (0.39.x).



## [0.39.1] (2026-11-28)

### fix(CI): E2E clean-install workflow

- Шаг E2E использовал heredoc `python3 - <<PY` внутри `run: |`; строки
  Python без отступа завершали YAML-блок, workflow становился невалидным
  (jobs=0, релиз/tag build не запускались).
- Заменено на однострочный `python3 -c`; YAML проверен `yaml.safe_load`,
  тег 0.39.1 перезапускает полный build + E2E-шаг.



## [0.39.0] (2026-11-28)

### P0.1: единый фоновый job-фреймворк

- В helper добавлены `job_start`, `job_status`, `job_stop`, `job_list`
  (`/var/run/bcw_jobs/<name>`: pid, таймаут, stdout/stderr, код, done).
- UI `test`/`selftest` используют `job_*` вместо отдельных `*_bg` обёрток:
  длинная команда не упирается в ~30-секундный таймаут ubus/uhttpd.
- Офлайн-тест `tools/test_job_framework.py` (завершение, ненулевой код,
  занятое имя, timeout=124) в CI.

### P0.3: E2E clean install/update/uninstall

- Добавлен `tools/e2e_clean_install.py`: официальный OpenWrt 25.12 x86_64
  rootfs, `apk --root` (musl loader), установка зависимостей и пакета,
  проверка версии/файлов, обновление с предыдущей версии и удаление без
  остатков.
- На тег в CI feed-job запускается E2E clean install x86_64 apk;
  локально проверено: 0.38.7 → 0.38.8 → uninstall, `ok:true`.
- Следующая матрица: opkg/24.10, aarch64 через QEMU, реальные роутеры.



## [0.38.8] (2026-11-28)

### fix(UI): красный баннер после «Перебрать все найденные»

- Причина: батч-перебор по очереди перезапускает службу; после завершения
  UI один раз проверял doctor и мог показать «Служба не готова», даже когда
  служба уже поднялась (а после F5 баннер вообще не перепроверялся).
- Исправлено: при видимом баннере/идущем скане/батче UI раз в 10 с
  перезапрашивает doctor + info + status, обновляет состояние и снимает
  красный баннер, когда служба снова running.
- После F5 распознаётся `status: running` и показывается нейтральное
  «идёт подбор/перебор», а не ложная авария.
- Текущее состояние после батча Instagram: 10 кандидатов не подтвердились,
  прежний конфиг восстановлен, служба running, `test preset_youtube` = optimal.



## [0.38.7] (2026-11-27)

### fix(issue #14): проверки не упираются в 30-секундный таймаут LuCI

- Причина: ubus/uhttpd обрывает `file.exec` примерно через 30 с (`-T 30`),
  а `test`/`selftest` на живой линии занимают 45–120 с. UI получал
  «Ошибка вызова helper» / «Не удалось выполнить комплексную сетевую проверку»
  даже когда helper продолжал работать (и оставался осиротевшим).
- Добавлены фоновые команды helper: `test_bg`, `test_bg_status`,
  `selftest_bg`, `selftest_bg_status` с `timeout 180`.
- UI «Проверить доступность» и «Диагностика» теперь запускают фоновую
  проверку и опрашивают статус каждые 2 с: RPC-вызовы короткие, результат
  приходит после завершения (до 4 минут).
- Проверено через ubus на OpenWrt 25.12.6: статус-вызовы <1 с, тест
  завершается и отдаёт JSON, осиротевших процессов нет.


## [0.38.6] (2026-11-27)

### fix(batch): перебор найденных стратегий

- Перед стартом сохраняется исходный `/etc/config/zapret2wizard`; при
  остановке, ошибке или прерывании он восстанавливается (раньше оставалась
  последняя неподтверждённая стратегия — `test` мог стать degraded).
- После завершения/прерывания служба гарантированно поднимается, если была
  запущена до перебора.
- UI: выбор лимита **10 / 20 / все** (по умолчанию 10) с оценкой времени;
  50 кандидатов × 2–4 минуты больше не запускаются «молча на часы».
- После обновления страницы UI переподхватывает запущенный перебор
  (`apply_all_status`) и показывает прогресс/«Остановить»; баннер
  «Служба не готова» на время перебора заменяется пояснением о перезапуске.
- Проверено: остановка перебора возвращает прежнюю конфигурацию, `test` = optimal.


## [0.38.5] (2026-11-27)

### fix(scan): фоновый YTApi-фикс переживает завершение скана

- Фоновый `fix_ytapi` теперь запускается через `setsid`/`nohup` и сам снимает
  `/tmp/bcw_ytapi_bg.lock` через trap; раньше lock мог остаться после выхода
  родительского скана и блокировать следующие починки.
- Перед запуском stale-lock без живого PID удаляется.
- Контрольный прогон 0.38.4: скан дошёл до `done/100%` («Найдено 50,
  применена и проверена»), YTApi-починка шла отдельно; `test` = optimal.


## [0.38.4] (2026-11-27)

### fix(scan): зависание на 90% «Применяю лучшую стратегию»

- Причина: кандидат уже применён и подтверждён (`apply_result.all_ok=true`),
  но `start` синхронно вызывал `cmd_fix_ytapi`: перезапуск службы и до 5
  кандидатов YTApi × 2 пробы. Скан висел на 90% 10+ минут.
- Исправлено: после успешного авто-применения YTApi-починка уходит в
  **фон** (`sleep 5`, lock `/tmp/bcw_ytapi_bg.lock`, `timeout 90`); скан
  сразу пишет финальный статус. Пробы YTApi ограничены 20 с, перезапуски
  службы внутри починки — 20 с.
- Проверено на роутере: стратегия применена, `test preset_youtube` = optimal;
  временный `nfqws2`/`bcwprobe` после прогона не остаются.
- Примечание: старый зависший прогон можно остановить без потери стратегии —
  она уже записана в UCI и проверена; повторный скан не обязателен.


## [0.38.3] (2026-11-27)

### fix: медленное открытие LuCI после 0.38.x

- Карточка «Мёртвые кластеры» больше не вызывает helper во время первого
  рендера: статус запрашивается через 1.2 с после отрисовки; ошибка построения
  карточки не может сломать страницу (try/catch).
- `dead_clusters_toggle` стал идемпотентным: повторная установка того же
  значения не делает `uci commit`, перезапуск cron и пересборку nft. Это важно
  для старой закэшированной вкладки LuCI: её цикл больше не заваливает router
  запросами и не тормозит открытие страницы.
- Сам UI-цикл был исправлен в 0.38.1 (silent setSilent); после обновления нужен
  Ctrl+F5, иначе браузер продолжит исполнять старый `main.js` из кэша.


## [0.38.2] (2026-11-27)

### UI: «Найденные рабочие стратегии» не раскрываются сами

- Причина: в `loadResultsForTarget()` для пустых результатов принудительно
  выставлялось `isStrategiesExpanded = true`; при смене пресета поле
  «Найденные рабочие стратегии» открывалось само.
- Теперь `selectTarget()` всегда сбрасывает список в свёрнутое состояние, а
  пустые результаты не форсируют раскрытие. Развернуть можно кликом по
  заголовку или кнопке «Развернуть».
- Регрессия: `tools/test_results_spoiler_ui.js` в CI.


## [0.38.1] (2026-11-27)

### fix(UI): бесконечный цикл тумблера «Мёртвые кластеры»

- Причина: `makeToggleSwitch.setChecked()` вызывал `onChange`, а `render()`
  опрашивал статус каждые 3 с и снова вызывал `setChecked` → toggle → helper →
  новое уведомление «Фильтр включён», и так бесконечно.
- Исправлено: добавлен `setSilent` (только перерисовка без `onChange`); render и
  откат при ошибке используют его. Пользовательские клики по-прежнему вызывают
  `onChange` ровно один раз.
- Регрессия: `tools/test_dead_clusters_ui.js` в CI (silent sync, клик ровно
  один вызов, откат без обратного toggle).


## [0.38.0] (2026-11-27)

### Мёртвые кластеры googlevideo (issue #8)

- Новый модуль (по умолчанию **выключен**): сканирует свежие watch-страницы,
  резолвит `sn-*.googlevideo.com`, проверяет TCP:443 двумя попытками и строит
  карту мёртвых IP.
- Nft-таблица `inet dead_ggc` (forward, prio -5): `ip daddr @dead tcp dport 443
  reject with tcp reset` — мгновенный RST вместо 20-секундного SYN-таймаута.
- Безопасность: `/24` только при ≥2 мёртвых и 0 живых; одиночные — `/32`;
  при отсутствии живых IP карта не меняется (freeze); лимит элементов;
  IPv4/443; таблица снимается при Stop/выключении.
- LuCI-карточка в «Сканере»: тумблер, счётчики живых/мёртвых, активные
  подсети, время скана, кнопка «Пересканировать»; фон-скан + статус.
- Cron раз в час (`# bcw-deadggc`), команды helper:
  `dead_clusters_toggle|status|scan_bg|apply_state`; сохранение карты между
  перезапусками и быстрое восстановление правила при старте.
- Lua-модуль `dead_clusters.lua` (парсинг хостов, правило /24 vs /32) +
  офлайн-тесты `tools/test_dead_clusters.py` в CI.
- Проверено live на Routerich AX3000/OpenWrt 25.12.6: скан 17 хостов / 17
  живых / 0 мёртвых на РТК (правило не создаётся, служба и `test` остались
  optimal); синтетическое правило на TEST-NET проверено. Эффект на AS21017
  ждёт подтверждения репортера issue #8.


## [0.37.37] (2026-11-27)

### fix: speedtest после 0.37.36

- В Lua-блок `cmd_speedtest` при правке 0.37.36 попали shell-комментарии `#`;
  Lua падал с `unexpected symbol near '#'` при любом speedtest. Заменено на `--`.
- Обновлены production-тесты `tools/test_helper_transfer.py` под новый primary
  `www.youtube.com`: полная страница 0.98–1 МиБ проходит (порог 600 КБ), а
  побайтовый кап на youtube ловится клиентским объёмным гейтом `base.js` 3.1 МБ.
- CI снова зелёный; функциональность 0.37.36 не менялась.


## [0.37.36] (2026-11-27)

### issue #7: мёртвый test.googlevideo.com убран, проверка снова измеряет поток

- `test.googlevideo.com` перестал резолвиться (NXDOMAIN), из-за чего
  primary-эндпоинт «Проверить» для YouTube всегда падал на fallback
  `dl.google.com`, а объёмный гейт googlevideo не работал.
- Теперь primary-эндпоинт — полная страница `www.youtube.com` (Range
  игнорируется, ~0.9 МБ; порог 600 КБ); побайтовый кап ~1 МБ на youtube.com
  ловится клиентским объёмным гейтом `base.js` (3 МБ, 2×2 МБ) — как и раньше.
- Из hostlist удалён мёртвый `test.googlevideo.com`; комментарии про канарейку
  исправлены.
- Регрессия `test_cut_at_one_mib_is_not_verified` остаётся в CI.



## [0.37.35] (2026-11-27)

### issue #7: кап на googlevideo CDN больше не выглядит «optimal»

- Клиентская проверка/apply для YouTube теперь качает **2-МБ объект
  `test.googlevideo.com` с объявленным `Content-Length`** через тот же
  временный nfqws (две попытки). Обрыв ниже объявленного размера = побайтовый
  кап на видео-CDN; результат `cdn_volume` попадает в JSON, а при провале
  `all_ok=false` и честное сообщение (раньше объём проверялся только на
  www.youtube.com/base.js).
- Добавлен регрессионный тест `test_cut_at_one_mib_is_not_verified`: сервер
  объявляет 2 МиБ, отдаёт 1 МиБ и закрывается — `transfer_verified=false`,
  `termination=partial`, то есть проверка не может назвать это «optimal».
- Это закрывает остаток #7 применительно к капу на googlevideo; полное
  воспроизведение видео по-прежнему не заявляется (`playback: unknown`).


## [0.37.34] (2026-11-27)

### CI: стабильная сборка apk-tools

- В CI вместо `git clone` GitHub используется tarball (`codeload.github.com`),
  с fallback на GitLab-архив — на раннере периодически приходил 403.

### feed: подпись packages.adb

- Генератор feed при наличии `APK_SIGN_KEY` собирает подписанный v3-индекс
  `packages.adb` через host-apk OpenWrt ImageBuilder (`mkndx --sign`), проверяет
  подпись `adbdump --keys-dir`; unsigned `APKINDEX.tar.gz` остаётся для
  совместимости.
- Публичный ключ: `release-keys/zapret2wizard-apk.pem`; после установки в
  `/etc/apk/keys/` apk обновляется без `--allow-untrusted`.


## [0.37.33] (2026-11-27)

### feed: исправления после 0.37.32

- Генератор: `--no-apk-index` и подпись `packages.adb` больше не конфликтуют
  (в 0.37.32 ветка `else` случайно привязалась к signing-блоку — CI и unsigned
  индекс ломались).
- CI: host-apk из ImageBuilder копируется в `host-apk/staging_dir/host`,
  чтобы обёртка нашла `../lib/ld-linux-x86-64.so.2`; подпись `packages.adb`
  снова собирается и проверяется `adbdump`.
- Пользовательские файлы не менялись.


## [0.37.32] (2026-11-27)

### feed: подписанный packages.adb (OpenWrt 25 apk)

- CI подписывает v3-индекс `packages.adb` EC-ключом (`apk mkndx --sign` из
  host-apk OpenWrt ImageBuilder) при наличии секрета `APK_SIGN_KEY`;
  публичный ключ — `release-keys/zapret2wizard-apk.pem`.
- После установки ключа в `/etc/apk/keys/` и прямой ссылки на `packages.adb`
  обновление идёт через `apk update && apk add --upgrade zapret2wizard`
  **без** `--allow-untrusted`.
- Подпись индекса проверяется в CI (`apk adbdump --keys-dir ...`) и на живом
  роутере; при отсутствии секрета feed собирается без подписи (fallback).
- `docs/UPDATES-FEED.md` и README обновлены.


## [0.37.31] (2026-11-27)

### feed: канонические имена apk-пакетов

- apk-клиент строит ссылку на пакет как `<name>-<version>.apk`, а релизные файлы
  называются `name_version_arch.apk`; в feed теперь копируется каноническое имя,
  поэтому `apk upgrade` скачивает пакет, а не получает 404/`unexpected end of file`.
- База apk-репозитория — `.../feed/apk` (apk сам добавляет каталог архитектуры);
  для opkg путь по-прежнему включает архитектуру явно.
- Документация `docs/UPDATES-FEED.md` и README обновлены.


## [0.37.30] (2026-11-27)

### feed: исправлена генерация apk-индекса

- `apk index` в apk-tools 3 проверяет подписи пакетов; для неподписанных
  пакетов он падал с `UNTRUSTED signature`. Теперь индексация идёт с глобальным
  `--allow-untrusted` (как и установка; подпись — следующий шаг).
- Публикация ветки `feed` выполняется только на теги `v*`; для проверки
  генерации можно запустить workflow `build` вручную (`workflow_dispatch`) —
  индексы соберутся, ветка не тронется.
- Это исправление загрузки feed после 0.37.29; пользовательские файлы не менялись.


## [0.37.29] (2026-11-27)

### P0-аудит: репозиторий пакетов (feed)

- При каждом теге `v*` CI публикует ветку **`feed`** с индексами:
  `opkg/<arch>/Packages` (OpenWrt <= 24.10) и `apk/<arch>/APKINDEX.tar.gz`
  (OpenWrt 25.x) для `aarch64_cortex-a53`, `arm_cortex-a7`, `x86_64`, плюс
  сами пакеты и `SHA256SUMS`.
- Индексы генерирует `packaging/build-feed.py`; apk-индекс — штатным `apk index`
  (apk-tools 3.0.5 в CI).
- Обновление теперь можно делать штатным `opkg upgrade` / `apk upgrade`
  (инструкции: `docs/UPDATES-FEED.md`, раздел в README).
- Пакеты пока **не подписаны** — для apk нужен `--allow-untrusted`;
  подпись и ключи — следующий шаг.
- Регрессия `tools/test_feed.py` в CI (сборка синтетического `.ipk` формата
  OpenWrt 24.10, проверка Packages/SHA256SUMS/index.json).


## [0.37.28] (2026-11-27)

### P0-аудит: отчёт для публичной матрицы провайдеров

- `blockcheckw-helper evidence [--json|--markdown]` — приватный отчёт для матрицы
  «провайдер × тип блокировки × стратегия × версия»: модель и версии, ASN, тип
  блокировки, включённые сервисы и выбранные стратегии, последние проверки,
  **количество** доменов в списках, геномы и хорошие конфигурации.
- **Чего в отчёте нет:** содержимого списков (включая пользовательские), IP,
  DNS-запросов и любых персональных данных; телеметрии нет — отправка только вручную.
- Панель: «Диагностика» → **📤 Отчёт для матрицы** (копирование в один клик).
- Для сообщества: шаблон issue «Отчёт провайдера для матрицы»,
  `docs/PROVIDER-EVIDENCE.md` и раздел в `TEST-MATRIX.md`.
- CI: новый `tools/test_evidence_ui.js`; исправлен абсолютный Windows-путь в
  `tools/test_apply_feedback_ui.js` (из-за него падал `openwrt-scripts`).


## [0.37.27] (2026-11-27)

### issues #3/#4/#5: понятные списки доменов и причины отказа применения

- «Списки доменов»: у строки **«Общие сайты (User)»** появилось явное пояснение,
  что список применяется только стратегией **«Встроенные хосты»** (`BlockcheckW_General`),
  и кнопка **«🎯 Подобрать стратегию для этих сайтов»** — закрывает окно, переключает
  цель сканера на «Встроенные хосты» и подсказывает запустить поиск. Без этой
  стратегии домены из User не участвуют в обходе (частая причина «добавил — не работает»).
- В шапке окна списков теперь сказано про роль User и «Исключений».
- При неудачном применении стратегии открывается **модалка с причиной**: ошибка helper,
  код видео-хоста googlevideo (`000` = ТСПУ рвёт видеопоток — нужна другая техника),
  статус проверки доменов и API, что именно сделано (откат/сохранение). Кнопки:
  «Повторить попытку», «Проверить доступность», «Диагностика», «Откат», «Закрыть».
- Регрессии: `tools/test_apply_feedback_ui.js` (причины отказа + маркеры CTA),
  живой цикл `read_hostlist`/`write_hostlist` с ревизией и `restart_verified`;
  подбор для цели `builtin` стартует (rutracker.org) и корректно останавливается.


## [0.37.26] (2026-11-27)

### issue #6: почему восстановление движка не срабатывало (root cause)

- Найдено на живом apk-роутере: `nfqws2` сбрасывает привилегии до `nobody` и
  не может прочитать Lua из staged-каталога `mktemp` (режим 0700). Поэтому
  `engine_repair` скачивал совместимый движок, но всегда отклонял его на
  `--dry-run` с «LUA file ... not accessible», оставляя чужой движок.
- Фикс: staged-каталог восстановления и `new-lua` делаются traversable
  (`chmod 755`, файлы `644`) до валидации — ровно как production-каталоги Lua.
- Фоновое восстановление движка больше не наследует `flock` запуска подбора
  (`exec 9>&-`), поэтому повторный поиск сразу после восстановления не падает
  с «Подбор уже запускается».
- Регрессии: проверки прав staged-Lua и освобождения flock в
  `tools/test_engine_helper.sh`.


## [0.37.25] (2026-11-27)

### issue #6: несовместимый движок больше не блокирует поиск

- Симптом: «Поиск не запускается: нет движка nfqws2 / модулей», в логе
  `Движок не поддерживает обязательный --filter-mark`; кнопка «Починить движок»
  отсутствовала, диагностика могла не отвечать.
- Причина: на роутере мог оказаться чужой/старый `nfqws2` (из zapret2/старой
  сборки). Штатный восстановитель (`engine_repair`) умел это чинить, но
  подбор стратегий не запускал его и просто падал с текстом ошибки.
- Фикс: `scan_preflight` классифицирует отказ движка (`error_code=engine`), а
  `start_bg` вместо тупика запускает восстановление в фоне и отвечает
  `repairing:true`. UI показывает прогресс «Восстанавливаю движок…», ждёт
  `engine_repair_status` и автоматически повторяет подбор после успеха; при
  ошибке — понятное сообщение и точная команда.
- `doctor` проверяет движок с бюджетом 3 с (не висит на чужом бинарнике) и
  подсказывает «Починить движок» / `blockcheckw-helper engine_repair`.
- Отчёт «Диагностика» ограничен 20 секундами с понятной ошибкой вместо
  зависания.
- Регрессии: новый тест `tools/test_engine_repair_ui.js` (retry/error flow),
  расширен `tools/test_engine_helper.sh` (классификация engine + JSON-безопасность).


## [0.37.24] (2026-11-26)

### Уведомления не закрывались (footstrap и подобные темы)

- Симптом: после «🩺 Починить API YouTube» появлялся баннер «✓ API YouTube
  (youtubei) открывается», кнопка «Закрыть» не срабатывала — баннер висел.
- Причина: LuCI удаляет `.alert-message` только по событию `transitionend`,
  а темы навроде **footstrap** гасят его CSS-*анимацией* (`animation:fade-out`);
  `transitionend` не приходит, узел остаётся в DOM. Это не наш код, но лечится
  на нашей стороне.
- Фикс: в `main.js` обёрнут `ui.addNotification`: уведомление снимается по
  `animationend`, `transitionend`, а также по появлению класса `fade-out`
  (MutationObserver + таймер) — независимо от того, чем тема гасит баннер.
  Обычные уведомления без fade-out не затрагиваются.
- Проверено VM-тестом (animationend, mutation+таймер, «нормальное не удаляется»).


## [0.37.23] (2026-11-25)

- `catalog_fetch`: если для указанного ASN нет файла в каталоге, ответ содержит
  список доступных ASN из `genomes/index.json` (раньше список был пуст из-за
  некорректной передачи пути в lua-парсер).
- Каталог: добавлены геномы **AS12389** (13 проверенных стратегий Ростелеком/RTK);
  `genomes/index.json` обновлён.


## [0.37.22] (2026-11-25)

### issue #12: подтверждение эволюции, force-Circular, каталог

- **Эволюция: «спросить перед применением».** Новый тумблер в панели
  эволюции. В этом режиме прогон находит лучшую стабильную стратегию, но не
  применяет её: возвращает прежнюю рабочую конфигурацию и сохраняет
  предложение. После прогона панель показывает модалку «Найдена стратегия —
  применить?» с объёмом, стабильностью и рецептом; кнопки «Применить сейчас»
  / «Оставить текущую». Применение идёт обычным фоновым путём с проверкой.
- **Circular: три режима в UI** — «Авто» (служба решает), «Всегда»
  (принудительно, helper уже поддерживал `force`), «Выкл». Выбор сохраняется
  в браузере и передаётся в подбор как `--circular 1|force|0`.
- **Каталог по ASN: публикация.** Кнопка «📤 Опубликовать в каталог» готовит
  `genomes/AS<ASN>.json`, запись для `genomes/index.json` и sha256, показывает
  содержимое, даёт скачать/скопировать. Автоотправки нет — пользователь сам
  добавляет файл в репозиторий (PR) или пересылает мейнтейнеру.
- `catalog_fetch`: если для ASN файла нет, ответ содержит список доступных
  ASN из `genomes/index.json`.
- Каталог проекта пополнен: `genomes/AS12389.json` (13 проверенных геномов
  Ростелеком/RTK) + запись в `genomes/index.json`.

Проверено live: эволюция с `--confirm 1` (предложение создано, конфиг
восстановлен, лог «ждёт подтверждения»), `evolve_suggestion_apply` (фоновый
apply → accepted, предложение очищено, служба running, тест optimal),
`catalog_publish`/`catalog_export` (13 геномов), VM-тест UI (режимы Circular,
модалка предложения, применение). Полный набор тестов PASS.


## [0.37.21] (2026-11-25)

### issue #12 (A): «Перебрать все найденные»

- В окне «Найденные рабочие стратегии» появилась кнопка **«🔁 Перебрать все
  найденные (N)»**: helper применяет кандидатов из сохранённых результатов
  поиска по очереди, каждый — с полной проверкой (страница/видео-хост/объёмный
  гейт). Остановка на первой подтверждённой стратегии; провалившиеся
  помечаются в памяти как неудачные; прежняя конфигурация сохраняется.
- Прогресс `N/M` и текущий кандидат видны в панели, кнопка «⏹ Остановить»
  завершает перебор после текущей проверки (её не прерывает).
- Финальный статус (applied / failed / stopped / interrupted) сохраняется и
  показывается в UI.

### issue #12 (B): история проверенных конфигураций и сравнение

- При каждом **успешном** применении сохраняется конфигурация (`.uci`-снимок) и
  метаданные: сервис, время, стратегия, HTTP-код, объём, секция. Хранятся
  последние 10 уникальных конфигураций (дубли по стратегии схлопываются).
- Кнопка **«🕘 История»** в шапке: список с датой/сервисом/объёмом/стратегией и
  кнопкой «Вернуть» — восстановление конфигурации из истории с перезапуском
  службы.
- Кнопка **«⚖️»** у каждой найденной стратегии: сравнение с текущей — рецепты,
  статистика памяти (✓/✗, EWMA, лучший объём) и последнее применение. Точные
  метрики кандидата появляются после его применения (пишутся в историю).

Проверено: helper-команды `apply_all/apply_all_bg/apply_all_status/apply_all_stop`,
`good_history/good_history_restore`, `strategy_compare`; live — перебор с
провалом кандидата (откат, финальный статус `failed`), история и возврат,
сравнение; UI — VM-тест сценариев; полный локальный набор тестов PASS.


## [0.37.20] (2026-11-25)

### Эволюция: «зависла» на самом деле работала

- **Регрессия 0.37.19:** в маркер PID писалось `$` вместо `$$`
  (`echo $ > /tmp/bcw_evolve.running`), поэтому `evolve_status` возвращал
  `running:false`, UI переставал опрашивать статус — журнал выглядел
  замершим (13 минут без изменений), хотя прогон шёл (в логе были кандидаты
  1–4). Исправлено; также исправлены `echo $ > scan.lock/pid` и имена
  временных страниц (`page.$` → `page.$$`).
- **UI больше не зависит только от маркера:** `evolve_status` отдаёт
  `log_age_sec`, и опрос продолжается, пока журнал свежий (< 20 с).
- **Честный прогноз длительности:** 2–4 мин на кандидата (3 теста),
  при 12 кандидатах — обычно 20–40 минут; в журнале и подсказке панели.
- **Проверка YouTube устойчивее к волнам DPI:** запрос страницы watch —
  2 попытки, robots видео-хоста — 3 попытки с паузами, чтобы одна волна не
  отбраковывала рабочего кандидата.
- Найдено при разборе: у занимающего кандидата проверка может длиться
  2–4 минуты — это нормально, heartbeat в журнале каждые 20 с.


## [0.37.19] (2026-11-24)

### «На ПК работает, на телефоне нет»: API YouTube (youtubei)

- Приложение YouTube ходит не в `www.youtube.com`, а в
  `youtubei.googleapis.com` — отдельный SNI, который на живых сетях режется
  TLS-фильтром (TCP открывается, handshake — нет). Эволюция и поиск
  проверяют только `www.youtube.com`, поэтому видео на ПК может работать,
  а приложение на телефоне — нет.
- `fix_ytapi` раньше подбирал только `hostfakesplit`, который этот фильтр не
  пробивает, и проверял кандидата ненадёжным одноразовым пробником. Теперь:
  сначала проверяется текущий профиль (рабочий не трогаем), затем
  перебираются кандидаты начиная с fake-SNI (`sni=rzd.ru` + multidisorder),
  проверка — через `test preset_youtubei` (честный путь), при неудаче
  быстрых кандидатов запускается точечный подбор (scan) для youtubei; если
  не помогло — восстанавливается прежний профиль.
- Эволюция после прогона один раз чинит/проверяет API (`fix_ytapi --deep`).
- `test preset_youtube` теперь содержит необязательную проверку «API YouTube
  (youtubei)»: её провал не валит общий статус, но виден в списке —
  «видео идёт, приложение — нет» больше не немая ситуация.
- В UI добавлена кнопка «🩺 Починить API YouTube».

### Эволюция: журнал и устойчивость

- Журнал прогона: баннер с прогнозом длительности, этапы с метками времени,
  счётчик «кандидат N/M», heartbeat каждые ~20 с («ещё проверяется»),
  время каждого кандидата и итоговая строка «прошло Xм Yс; проверено N/N;
  стабильных K». Прогресс-фаза и N/M отображаются в шапке панели.
- Лимит 300 с на кандидата: зависшая проверка прерывается, рабочий конфиг
  восстанавливается из снимка, прогон продолжается; тест стабильности —
  лимит 240 с.
- Исправлена утечка временного nfqws при проверке (setsid-обёртка не убивала
  процесс, очередь оставалась занятой → следующие пробы висели до таймаутов).
  Перед стартом очередь зачищается, после старта проверяется bind.
- Исправлено сравнение PID в локе пробы (раньше сравнивалось с литералом `$`).


## [0.37.18] (2026-11-24)

### UI: раздел «Память стратегий (L1/L2)»

- **Панель не обновлялась.** `var memoryPanelRefresh = null` объявлялся
  ПОСЛЕ сборки панели (`buildMemoryPanel()` вызывается в литерале
  `mainTabDefs`) и затирал назначенную функцию — переключение на вкладку
  «Эволюция» и завершение прогона эволюции не обновляли память. Теперь
  переменная объявлена до сборки; завершившийся прогон эволюции сам
  обновляет панель.
- **Кнопки без обратной связи.** «Обновить» работала, но не давала видимой
  реакции: disable на время RPC + метка «✔ обновлено HH:MM:SS», ошибки
  чтения показываются в статистике. «Очистить память» получила уведомление
  об успехе и уточнённый confirm (память эволюции/геномы не затрагивается).
  «Забыть» сообщает об ошибке, если домен не удалось удалить.

Проверено: VM-тест панели (обновление данных, clear, forget), живые команды
`memory_dump/​memory_stats/​memory_forget/​memory_clear` на роутере, полный
локальный набор тестов — PASS.


## [0.37.17] (2026-11-24)

### Эволюция: «0 рабочих стратегий» при рабочей памяти (issue #11)

- **Вечный лок пробы.** `_probe_cleanup` удалял каталог лока через `rm -f` —
  каталог оставался навсегда. Следующая проверка видела «живой» PID из
  лока и возвращала `probe busy` → подтверждение кандидатов всегда
  проваливалось → эволюция писала «0 рабочих стратегий», хотя стратегия
  работала. Теперь `rm -rf`, а лок снимается, если владелец мёртв, это наш
  же шелл или лок старше 180 с.
- **Память по разным ключам провайдера.** Ключ строится из строки ISP и
  `block_type`; из-за смены источника ISP (fallback из
  `/etc/zapret2wizard/provider`) ранее найденные стратегии оказались в
  старых бакетах (`AS12389`, `auto_unknown`), а эволюция читала только
  новый (`ASN_AS12389_sni_blocked`) → генерировались лишь случайные
  кандидаты. Теперь бакеты того же ASN (+ `auto`/`default`/`unknown`)
  объединяются и «усыновляются» в текущий ключ (`gen`/`update`/`status`).
- **Применённая стратегия всегда в корпусе эволюции** (seed из uci): это
  известная рабочая база, и отчёт больше не говорит «0 рабочих», когда в
  конфиге стоит рабочая стратегия.


## [0.37.16] (2026-11-24)

### Эволюция и подбор: остаток issue #9

- `evolve` по умолчанию подтверждает **всех** прошедших пробу кандидатов
  (до 12 за прогон), а не только топ-3: подтверждение включает объёмный
  гейт, итог ранжируется по добытым байтам. Ночной прогон и ручной запуск
  переведены на `--verify 0` (все).
- Порядок кандидатов с равным coverage перемешивается в каждом прогоне
  (энтропия из `/dev/urandom`), чтобы разорвать петлю «memory seed → тот же
  победитель». Для тестов/CI `BCW_CANDIDATE_SEED=0` отключает перемешивание.
  Провалившиеся на проверке рецепты банятся в памяти — они выпадают из
  корпуса и из seed при следующем прогоне.
- Discord: страница входа ~78 КБ больше не бракуется порогом выборки 128 КБ
  (объём канала проверяется гейтом), а сообщение об успехе больше не
  перезаписывает реальную ошибку проверки.


## [0.37.15] (2026-11-24)

### Объёмный гейт кандидатов (issue #9) + регрессия поиска (issue #11)

- Сканер подтверждает кандидатов по 16-КБ ответу корня, а побайтовый кап
  провайдера (~1 МБ/флоу) выглядит штатным концом HTTP. Добавлен объёмный
  гейт: `test`/применение через временный nfqws качают 2×2 МБ статики
  (`base.js` плеера YouTube / installer Discord) с объявленным
  `Content-Length`; усечение = кап. Без подтверждённого объёма кандидат не
  принимается, статус `degraded`, а при капе выдаётся честный вердикт:
  «против этого DPI стратегий нет».
- Скан YouTube: подмена домена на видео-CDN теперь только когда база
  открыта. При заблокированной базе сканируется база, как до 0.37.13 —
  иначе подбор уходил на `googlevideo.com`, где стратегий нет, и поиск
  выдавал 0 результатов (#11).
- Discord: страница входа (~78 КБ) больше не бракуется порогом выборки
  128 КБ; объём канала проверяется новым гейтом.


## [0.37.14] (2026-11-24)

### Вставка стратегии с переносами строк + честная проверка видео-хоста

- Вставка стратегии из форумного поста (несколько строк) ломала панель: значение
  с переносами попадало в uci, `info` отдавал JSON с сырыми переносами, JS-парсер
  падал — UI показывал «остановлен / 0 из 0 / все не настроено», хотя служба
  работала. Теперь `strategy_set` и `apply` нормализуют переносы в пробелы, а
  сборщик `info` экранирует/нормализует управляющие символы.
- Проверка YouTube: полный URL видеопотока curl-ом непроверяем (Google отдаёт 403
  из-за невычисленного n-параметра), поэтому проверяется сам видео-хост через
  обход по HTTP-ответу. Ложный degraded при рабочей стратегии устранён.
- В корпус `preset_youtube` добавлена стратегия из сообщества: fake с подменой
  SNI на разрешённый домен (rzd.ru) + multidisorder — обходит фильтр
  «IP локального кэша + 443» на Ростелекоме.


## [0.37.13] (2026-11-24)

### YouTube: реальная проверка видеопотока (регрессия после 0.37.12)

- Симптом: после обновления страница и превью YouTube открываются, а видео не
  воспроизводится; статус показывает «оптимально», провайдер — «не определён».
- Причина: провайдер блокирует видео-хосты rr*.googlevideo.com и
  test.googlevideo.com, тогда как www.youtube.com и manifest.googlevideo.com
  открыты. Скан подбирал стратегии по базовому домену, а проверка после
  применения считала «видео-CDN» достижимым по 404-ответу манифеста —
  стратегия для реального видеопотока не проверялась вовсе.
- Скан: канарейка живой видео-хост rr*.googlevideo.com из страницы просмотра (запасные канарейки: googlevideo.com, manifest);
  при недоступности подбор переключается на видео-CDN независимо
  от состояния базового домена (канарейки-константы ненадёжны: корни
  googlevideo.com и manifest отвечают даже при режущемся видео).
- Проверка: `test` и применение стратегии теперь прогоняют через временный
  nfqws реальный URL видеопотока videoplayback (хост из страницы просмотра,
  4-МБ диапазон, порог выборки); без подтверждения видеопотока статус — degraded, а
  кандидат при применении откатывается. health_tick видит поломку видео и
  запускает переобучение.
- Провайдер: при ротации журнала подборки ISP берётся из
  /etc/zapret2wizard/provider (cmd_asn/cmd_provider_save).


## [0.37.12] (2026-11-24)

### YouTube: сканер и статус (задачи аудита 1-3)

- Сканер: если базовый домен пресета отвечает без обхода, а CDN-кандидат
  (googlevideo.com / manifest.googlevideo.com) недоступен, подбор переключается
  на заблокированный CDN вместо раннего выхода not_blocked.
- Статус: главная страница YouTube отдаётся целиком (~1 МБ, close-delimited) и
  засчитывается как полная передача от 256 КБ; порог 1.2 МиБ остаётся только
  для CDN/медиа. Устранено ложное «недоступно · 1011 КБ» при работающем видео.
- health_tick записывает причину отказа каждого сервиса в /tmp/bcw_health.log
  и больше не запускает автоэволюцию YouTube из-за ложного срабатывания.

### UI и скрипты (задачи 4-7)

- В панели «Эволюция» и окне применения генома добавлены Twitch, X (Twitter),
  Instagram.
- Время ночного обучения в интерфейсе приведено к фактическому cron 06:10.
- Кнопка «Очистить» в окне логов обнуляет физический журнал через
  blockcheckw-helper clear_logs, а не только DOM.
- tools/test_strategy.sh, tools/update_strategies.sh,
  tools/strategy-diff/dump_vanilla_real.sh переведены на LF; пресеты YouTube
  синхронизированы между openwrt/ и strategies/.

### Проверка

- Локально: node-тесты UI, python-тесты под WSL, shell-регрессии — все PASS.
- Живой роутер: test preset_youtube → all_ok:true, optimal, transfer_complete,
  1 043 135 байт; скан → 49 стратегий, служба восстановлена; health_tick →
  счётчик YouTube 0; clear_logs обнуляет журнал.

## [0.37.9] (2026-11-22)

- Живая проверка выявила пропущенную зависимость: на части OpenWrt нет timeout
  ни как отдельной команды, ни как BusyBox-апплета. В0.37.8 проверка совместимости
  поэтому завершалась ошибкой; рабочий движок оставался исправным.
- coreutils-timeout добавлена в метаданные всех пакетов. Установщик и обновление
  проверяют/доустанавливают её общим ограниченным по времени вызовом до замены runtime.
  Ошибка пакетного менеджера не запускает замену движка или бесполезный откат.
- Добавлены автономные тесты отсутствующей команды, apk/opkg, отказа/зависания установки.
- На Routerich ARM64/OpenWrt25.12.6: после установки зависимости engine_repair done,
  doctor ok (15 проверок); полный builtin поиск —21 стратегия, служба снова running,
  rutracker.org —200/96 503байта/0.58с. Контрольные суммы конфигураций службы, DHCP,
  firewall, network и hosts не изменились. NanoPi автора issue отдельно не проверен.


## [0.37.8] (2026-11-22)

### Issue #6: несовместимый nfqws2 после обновления

- Общий модуль engine.sh проверяет реальную поддержку --filter-mark и выполняет
  --dry-run со всеми семью поставляемыми Lua-модулями. Help с кодом 1 допустим,
  если движок действительно вывел необходимые параметры; таймауты ограничены.
- Установщик, helper и init используют единый механизм и канонический движок
  /usr/bin/nfqws2. Устаревший путь сканера /opt/zapret2/nfq2/nfqws2 согласуется
  с ним; прежний файл или ссылка сохраняются в резервной копии.
- Обновление с кнопки автоматически запускает проверку новым helper. При переходе
  со старого updater её продолжает новый интерфейс после перезагрузки страницы:
  второй клик и ручные команды не требуются. Результат проверки виден в UI.
- Скачанный движок сначала проверяется с подготовленным комплектом Lua и только
  затем устанавливается атомарно. Ошибка загрузки/запуска/перезапуска вызывает откат.
- Engine-only restart использует существующую сгенерированную конфигурацию и не
  запускает миграции стратегий, DNS/QUIC/hostlist-оптимизации или чужие службы.
- Doctor проверяет возможности фактически используемых движка и Lua, а не только
  наличие исполняемого файла. Исходный ERROR сканера больше не теряется из-за регистра.
- После неудачной первой фазы поиск завершается с точной причиной, без бесполезной
  второй фазы. Операции замены runtime, поиска и применения разделены засованными секциями.
- Добавлены автономные регрессии жизненного цикла, helper, init и post-update UI.
  Проверки на NanoPi автора issue и живое обновление домашнего роутера в этом выпуске
  не заявляются: повторное SSH-подключение остановлено из-за изменившегося host key.


## [0.37.7] (2026-11-22)

### Поиск «Встроенные хосты» доведён до конца (end-to-end)

- **Проблема:** сканер подтверждал рукопожатие, но ТСПУ резал поток после него —
  верх списка занимали «полурабочие» стратегии (8 КБ и стоп), а рабочие были внизу.
  Клики «Применить» по топу откатывались гейтом
- **Фаза 3 — check:** после скана топ-8 кандидатов прогоняются через `blockcheckw check`
  (реальная передача данных, M=3, потолок 3 с, deadline 90 с, take 6) — подтверждённые
  стратегии переставляются вперёд списка и помечаются `verified`. Только для цели
  builtin/general: для YouTube/Discord гейт проверяет видео сам
- **Apply builtin:** client_probe принимал только тела > 1000 байт, а rutracker.org
  отвечает 301-redirect (162 байта) → рабочая стратегия откатывалась. Для builtin
  порог 0: редирект — валидный ответ, данные проверяет multi_domain (96 КБ)

### Проверено на живом роутере (Ростелеком AS12389)

- Скан builtin: 23 найдено → check: 12 подтверждено (34.7 с)
- Топ списка — `hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000`
- Apply: `all_ok: true`, `rolled_back: false`
- Живой curl: rutracker.org → 200, 96 503 байта за 0.57 с
## [0.37.6] (2026-11-22)

### Обновление с кнопки само доводит модули ядра (issue #6)

- После установки файлов `cmd_update` делает modprobe и проверяет nfnetlink_queue/nft_queue;
  если модулей нет — запускает `kmods_install` в фоне (apk/opkg → официальный фид OpenWrt
  как резерв) и поднимает службу после установки
- В ответе обновления появляется «Модули ядра доустанавливаются в фоне»,
  ход: `blockcheckw-helper kmods_status`, журнал: `/tmp/bcw_kmods.log`
- Ручные `apk add kmod-*` после обновления больше не нужны
## [0.37.5] (2026-11-22)

### Issues: #6 (не запускался поиск на 25.x) и #5 (apply встроенных хостов)

- **kmod-зависимости в пакетах** (Makefile/build-ipk/build.py/build-apk): добавлены
  `kmod-nfnetlink-queue` и `kmod-nft-queue`. На чистом OpenWrt 25.x их не было,
  подбор падал с «нет движка nfqws2, модулей nfqueue или nftables»
- **Doctor больше не висит**: чужие init-скрипты и `conflicts` обёрнуты в `timeout` —
  «Ошибка вызова helper» из issue #6 устранена
- **Конкретная причина сбоя подбора**: exit code 6 теперь показывает деталь из
  предполётной проверки («нет /opt/zapret2/lua/zapret-lib.lua», «модуль nfnetlink_queue...»),
  а не общий текст
- **Apply «Встроенные хосты»** (issue #5): `client_probe_output`/`client_probe_netns`
  трактовали цель `builtin` как имя хоста → «no A record» → вечный откат.
  Теперь резолвят `rutracker.org` (как `target_domain`)
- **UI**: для не-YouTube целей откат показывает «Стратегия не подтвердила трафик»,
  а не вводящее в заблуждение «не подняла видео»
## [0.37.4] (2026-11-21)

### Кнопки карточки «Класс ТСПУ» не срабатывали

- Причина: LuCI строит элементы как `addEventListener(key, attr[key])` — ключ
  `onclick` регистрировал слушатель события "onclick" (которого не существует),
  поэтому клики молча игнорировались. Конвенция LuCI — ключ `click`
- Заменено `onclick:` → `click:` для обеих кнопок (Определить класс ТСПУ,
  Мониторинг доступности)
- Проверено кликами в реальном браузере: мониторинг запускается/останавливается,
  классификатор обрабатывает ввод (валидация домена)

### Счётчики мониторинга доступности

- `"fail":00` → `"fail":0`: `grep -c ... || echo 0` печатал ноль дважды
  (grep выводит 0 и возвращает код 1)
## [0.37.3] (2026-11-21)

- Переименовано: «Канарейка» → «Мониторинг доступности» во всех пользовательских
  надписях (кнопка, уведомления, история, логи, комментарии init.d)
- Внутренние команды `canary_*` и ключ UCI `main.canary` не менялись (программные
  идентификаторы, пользователю не видны)
## [0.37.2] (2026-11-21)

### Карточка «Класс ТСПУ» теперь действительно показывается

- Две причины молчаливого скрытия карточки:
  1) функции карточки были объявлены внутри блока `if (resultsCard) { }` — в strict
     mode это блочная видимость, из `render()` они не видны, вызовы на старте страницы
     пропускались `typeof`-защитой. Перенесены на уровень `render()`
  2) при удалении отладочного кода вычистилась строка `JSON.parse(res.stdout)` —
     `d` оставался null и функция молча выходила. Восстановлено
- Добавлен ретрай: при сбое RPC-вызова на старте (rpc-burst страницы) отчёт
  перезапрашивается через 2.5 с
- Проверено в реальном браузере 3/3: карточка видна, вердикты TLS 1.2/1.3 рендерятся

### Классификатор ТСПУ: текстовый формат сканера

- Сканер `blockcheckw scan -o` пишет НЕ JSON, а текстовый файл:
  `# HTTPS/TLS1.2 — 8 strategies` + строки `--payload=...`
- `tspu_classifier.lua` теперь понимает оба формата (JSON и текст)
- Реальный результат на роутере (Ростелеком AS12389, www.youtube.com):
  TLS 1.2 → L2 (нарезка только с фейком), TLS 1.3 → L0- (нарезка без фейков)
## [0.37.1] (2026-11-21)

### КРИТИЧНО: страница не открывалась после 0.37.0

- `ReferenceError: startTspuClass is not defined` — функции карточки «Класс ТСПУ» оказались
  вложены в `pluralRu()` вместо области видимости `render()`. DOM-кнопки ссылались на
  функции из другой области видимости, `render()` падал, LuCI показывал «Загрузка страницы...»
- Функции перенесены в область `render()` (рядом с DOM-блоком карточки); проверено парсером
  acorn: все 5 функций — прямые потомки `render`, страница загружается в браузере

### Самообновление службы: закрыт разрыв

- `cmd_update` раньше обновлял только 6 файлов — `init.d` и `/usr/share/zapret2wizard/*`
  оставались старыми. Из-за этого после обновления с 0.36.x не было:
  modprobe veth (фикс 0.36.33), хуков канарейки, каталога и классификатора ТСПУ
- Теперь скачиваются и ставятся: `/etc/init.d/zapret2wizard`, `tspu_catalog.txt`,
  `tspu_classifier.lua`, с проверками целостности (старые рабочие файлы не затираются битыми)
- `modprobe veth` выполняется сразу при обновлении — client_probe_netns работает без перезагрузки

### Проверено на живом роутере

- Routerich AX3000 / RouteRich 25.12.6: страница открывается, ошибок в консоли нет,
  карточка «Класс ТСПУ» в DOM, канарейка отвечает, классификатор запускается
## [0.37.0] (2026-11-21)

### Классификатор «КЛАСС ТСПУ» (порт saitkul/tspu-class-test v2.5)

- Новый модуль `tspu_classifier.lua` + каталог `tspu_catalog.txt` (34 стратегии, 8 групп): чистые нарезки, голые фейки, фейк+нарезка, двухпакетный hello, 7-точечный шред, badsum-пара, payload=all, клон-фейк, send-эхо
- Команда `blockcheckw-helper tspu_class <домен>`: прогон каталога через сканер, вердикт L0-/L0/L2/особый/аномалия отдельно по TLS 1.2 и TLS 1.3, рекомендация минимально достаточной строки
- Служба на время классификации останавливается и возвращается сторожем (как при подборе)
- Кнопка «Определить класс ТСПУ» в UI: живой статус, вердикт по протоколам, готовая строка рекомендации
- Логика вердикта протестирована на 12 сценариях, включая реальный профиль RouteRich (L0-)

### Канарейка: фоновый контроль живости стратегии

- Команды `canary_start/canary_stop/canary_status/canary_log`: curl раз в N секунд (60–3600, по умолчанию 300) через живую службу
- История ОК/СБОЙ в `/tmp/bcw_canary.log` с ротацией 256 КБ; СБОЙ пишется в историю событий
- Пропуск проверок во время подбора/классификации; стоп при остановке службы
- Кнопка в карточке класса ТСПУ: 🟢 ОК / 🔴 СБОЙ / ⏳, счётчики ОК/СБОЙ
- Управление из init.d: `uci set zapret2wizard.main.canary=1` (по умолчанию выключена)

### Пресеты: новые механики (поддержаны zapret-antidpi.lua)

- Клон-фейк (`tls_client_hello_clone:blob=hs32/33` + fake): сильный фулинг, где обычные фейки детектируются
- Send-эхо (`send:repeats=2` + multidisorder): копии hello серверу, шум для DPI
- Badsum-пара (`badsum:pos=2:nodrop:repeats=2/4`) + 7-точечный шред — механика дробилки
- `payload=all` двухсторонний шред (режется и ServerHello)
- Двухпакетный hello `multisplit:pos=1` (имитация kyber-браузеров)
- Новый пресет «Универсальная лестница» (communityTemplate): подтверждён сообществом на флапающих ТСПУ RouteRich 25.12.6
- presets.json 1.2 → 1.3; builtin 30→41, youtube 37→48 стратегий

### Валидатор: предупреждения в результатах скана

- `desync function ... does not exist`: стратегии шли БЕЗ обхода — результаты по ним не считаются
- `working without bypass`: домен открывается без обхода — прохождение стратегий может ничего не доказывать
- Предупреждения пишутся в `warnings` блок scan.json

### UI

- Карточка «Класс ТСПУ провайдера» с вердиктами TLS 1.2/1.3 и строками рекомендаций
- Инструкция DevTools → googlevideo (проверка узла видеопотока отдельно от сайта)
- ACL: доступ к классификатору, каталогу и файлам канарейки

### Сборка

- Новые файлы (`tspu_catalog.txt`, `tspu_classifier.lua`) автоматически входят в .ipk/.apk: build.py копирует всё дерево root/
## [0.36.33] (2026-11-21)

### Исправлено
- **AUTO-LOAD VETH:** Модуль `veth` теперь загружается автоматически при старте службы через `modprobe` в `start()`. Это решает проблему с `client_probe_netns`, который требовал ручной загрузки модуля после boot. Модуль необходим для тестирования обхода DPI от имени клиента через временный network namespace.
- **LOGGER:** При неудачной загрузке veth записывается сообщение в syslog через `logger -t zapret2wizard`.

### Примечания
- Модуль veth уже был в зависимостях Makefile с версии 0.36.21 (`+kmod-veth`), но не загружался автоматически.
- После обновления на 0.36.33 рекомендуется перезагрузка роутера или ручной `/etc/init.d/zapret2wizard restart` для применения auto-load.

## [0.36.32] (2026-11-21)

* подсказка авто-применения обновляется после чтения `localStorage`; 
* switch и текст больше не расходятся при загрузке страницы.

## [0.36.31] (2026-11-21)

* Circular и автоприменение теперь switch-переключатели; 
* клик/Enter/Space и `aria-checked`; 
* состояние автоприменения сохраняется в localStorage.

## [0.36.30] (2026-11-21)

* `_hostlist_path` понимает ключ `user_exclude`; 
* редактор «Исключения (не обходить)» открывает `zapret_hosts_user_exclude.txt` без `Unknown hostlist target`.

## [0.36.29] (2026-11-21)

* `_hostlist_path` знает `ytapi`, `preset_youtubei` и `auto`; 
* редактор YouTube API открывает `zapret_hosts_ytapi.txt` вместо ошибки.

## [0.36.28] (2026-11-21)

* предупреждение User-списка учитывает наличие именно `BlockcheckW_General`, а не fallback `Routerich_circular`.

## [0.36.27] (2026-11-21)

* User-список явно сообщает, настроена ли цель «Встроенные хосты»; 
* если цель не настроена, показывается предупреждение, что домены User не обходятся.

## [0.36.26] (2026-11-22)

* в shell-fallback `info` всем hostlist-ам возвращены человекочитаемые имена и пути; 
* `User` и `Исключения` больше не отображаются как `user`/`user_exclude`; 
* цель «Встроенные хосты» доступна в UI и backend.

## [0.36.25] (2026-11-21)

### Hostlists / issue #4, #5

* LuCI показывает все списки, включая `User`, `Exclude`, `X`, `Twitch`, `YTApi`; 
* цель «Встроенные хосты» добавлена в быстрые цели сканера; 
* backend принимает `builtin/general` для scan и apply; 
* в списке User добавлена подсказка, какой целью он применяется.

## [0.36.24] (2026-11-20)

### Issue #3

* UI больше не показывает «XHR request timed out» при ручном применении, если rpcd оборвал первичный вызов — переходит к опросу `apply_status`; 
* `apply_bg` пишет маркер старта и умеет запускаться без `setsid`; 
* `apply_status` возвращает явную ошибку, если фоновый apply не стартовал.

## [0.36.23] (2026-11-19)

* эволюция использует ASN при любом `auto_*` provider; 
* исправлен fallback, найденный на живом статусе `auto_sni_blocked`.

## [0.36.22] (2026-11-19)

### QA v2

* установщик обрезает CIDR-маску у `network.lan.ipaddr`; 
* эволюция определяет провайдера через `cmd_asn` (`AS12389`), а не `auto_unknown`; 
* backend сканера принимает цели `preset_x` и `preset_twitch`; 
* добавлен отчёт повторного аудита.

## [0.36.21] (2026-11-18)

* ротация `/tmp/blockcheckw_run.log` после 256 КБ; 
* цели сканера X (Twitter) и Twitch в LuCI; 
* `kmod-veth` в зависимостях пакета для client-path аудита.

## [0.36.20] (2026-11-18)

* YouTube API добавлен в `services` и список сервисов LuCI; 
* hostlist `ytapi_hostlist` учитывается в информации и UI; 
* переключатель YouTube API работает через `toggle youtubei`.

## [0.36.19] (2026-11-18)

### YouTube API

* отдельная цель сканера `preset_youtubei` для `youtubei.googleapis.com`; 
* кнопка «YouTube API» в LuCI; 
* результат сканирования применяется в отдельную секцию `YTApi` с hostlist `ytapi_hostlist`; 
* основная YouTube-секция исключает API-домен, чтобы не было двойной обработки; 
* проверка YTApi идёт клиентским путём, с fallback через output-очередь; 
* исправлена коллизия/дублирование hostlist при повторном apply.

## [0.36.18] (2026-11-18)

### ASN и установщик

* fallback ASN корректно извлекает `AS12389`, а не `AS` из слова `ASN`; 
* установщик при DNS-сбое откатывает только сетевую конфигурацию; 
* QA-аудит: см. 0.36.17.

## [0.36.17] (2026-11-18)

### Аудит QA

* `prune_services` больше не удаляет X/Twitch/YTApi/QUIC и DNS-пины Instagram; 
* в output-зонде добавлен filter `mark 0x40000000`, устранён самозахват пакетов и ложный откат; 
* `youtube_audit` и `fix_ytapi` используют клиентский путь; есть fallback через output-очередь без `kmod-veth`; 
* DNS-пины идемпотентны: при неизменном IP нет commit/flash и рестарта dnsmasq; 
* исправлены `res.code === 0` в LuCI, fallback ASN и вывод offloading в selftest.

## [0.36.16] (2026-11-17)

### Установщик

* при DNS-сбое откатывается только `dhcp`/`network`/`firewall`, а не helper/main.js/version/config службы; 
* после откатa сетевой конфигурации dnsmasq проверяется повторно; 
* установка больше не оставляет рабочий nfqws2 с пустым UI и старой версией helper.

## [0.36.15] (2026-11-17)

### YTApi

* проверка API YouTube теперь идёт клиентским путём через netns, а не через локальный curl роутера, который обходит nfqws2; 
* `client_probe_netns` принимает `--allow-4xx` для API-ответов 405; 
* исправлен ложный отказ YTApi на МТС.

## [0.36.14] (2026-11-16)

### Фоновое применение

* `apply_bg` запускается в отдельной сессии через `setsid`; 
* закрываются унаследованные fd 3..9 — `LuCI fs.exec` больше не ждёт фоновый apply и не даёт XHR timeout; 
* проверено через реальный `fs.exec` в LuCI: ответ за ~100 мс, результат apply остаётся в `/tmp/bcw_apply_result.json`.

## [0.36.13] (2026-11-16)

### Списки доменов

* после «Проверить и восстановить» показывается тот же набор списков; 
* X/Twitch/User не возвращаются в интерфейс; 
* сохранение списка не меняет состав окна.

## [0.36.12] (2026-11-16)

### Apply UX

* ошибка обновления LuCI после успешного/откаченного apply больше не маскируется под XHR timeout; 
* при откате показывается код видео-хоста `googlevideo`; 
* сообщение предлагает выбрать другую стратегию или нажать «Откат».

## [0.36.11] (2026-11-16)

### UI-надёжность

* копирование диагностики на HTTP выделяет текст и предлагает Ctrl+C; 
* опрос статуса apply повторяется при кратковременном XHR timeout rpcd; 
* toggle ждёт готовности nfqws2/nft.

## [0.36.10] (2026-11-16)

### Toggle и конфликты

* toggle ждёт готовности nfqws2/nft, не оставляя службу с 0 движков; 
* баннер конфликтов не скрывается навсегда; 
* копирование на HTTP сразу открывает окно с выделенным текстом.

## [0.36.9] (2026-11-16)

### Стабильность UI

* применение стратегии выполняется в фоне; UI опрашивает статус и не ловит XHR timeout; 
* toggle всегда работает с zapret2wizard, а не со старым zapret2; 
* конфликт-резолвер не удаляет пакеты чужих обходов (только отключает); 
* копирование диагностики сообщает, если браузер запретил clipboard.

## [0.36.8] (2026-11-16)

### Видео-путь YouTube

* `client_probe` проверяет реальный `googlevideo`-хост; 
* apply-gate отбрасывает стратегии, которые открывают превью, но не поднимают видео; 
* автоприменение по-прежнему выключено по умолчанию.

## [0.36.7] (2026-11-16)

### Безопасный скан

* автоприменение стратегии по умолчанию выключено; 
* пользователь сам применяет выбранную стратегию; 
* чекбокс автоприменения сохраняется в браузере; 
* исправлен автоприменённый YouTube-профиль, ломавший видео.

## [0.36.6] (2026-11-16)

### Исправления по issues

* `parseHelperJson` вынесен в общую область — применение стратегии больше не падает с ReferenceError; 
* добавлен переключатель «Автоматически применять найденную стратегию»; 
* добавлен `auto_dns=0` для отказа от автоматических DNS-пинов/оптимизаций; 
* очистка удаляет DNS-пины Discord/Instagram, filter-AAAA и cron-задачи.

## [0.36.5] (2026-11-14)

### Discord edge

* DNS-пин Discord переведён на 162.159.136.232; 
* edge 162.159.135.232 отдавал обрезанный ~15 КБ ответ; 
* пакетный postinst ждёт runtime и проверяет DNS.

## [0.36.4] (2026-11-14)

### Пакетная установка

* postinst .ipk/.apk ждёт готовности nfqws2 и таблицы; 
* применяет DNS-пины и проверяет резолвер; 
* релизы содержат SHA256SUMS; 
* проверены .ipk на 24.10 и .apk на 25.12.

## [0.36.3] (2026-11-14)

### DNS после установки

* установщик вызывает `dns_fix_discord` и `dns_fix_instagram`; 
* DNS-пины применяются до финальной проверки; 
* уменьшен риск временного `127.0.0.1`.

## [0.36.2] (2026-11-14)

### DNS lock

* `safe_dns_restart` сериализует перезапуски dnsmasq через lock; 
* optimize/health/init больше не перезаписывают бэкап DHCP друг друга; 
* устранена причина временной потери DNS после установки.

## [0.36.1] (2026-11-14)

### Исправление установки

* `ensure_ytapi` не перезапускает службу повторно при каждом старте:
  проверяется уже созданный профиль и ставится маркер одной попытки;
* установщик ждёт появления nfqws2 и таблицы до 45 секунд;
* после установки проверяется DNS; при сбое восстанавливаются
  предыдущие config/helper/init/main.js и конфигурация dnsmasq;
* устранён ложный успех установки при `engines=0` на OpenWrt 24.10.

## [0.36.0] (2026-11-14)

### Instagram + безопасный DNS

* Instagram снова в службе: отдельная стратегия, hostlist и DNS-пины;
* `filter-AAAA` включается только при отсутствии глобального IPv6;
* все перезапуски dnsmasq идут через `safe_dns_restart`: бэкап, проверка,
  автоматический откат при отсутствии DNS;
* проверено на телефоне: лента Instagram открывается; YouTube/Discord работают.

## [0.35.4] (2026-11-13)

### Компактный дашборд

* только YouTube и Discord, строки на всю ширину;\n* быстрые действия и «Настройки» сверху;\n* панель подбора скрыта до запуска.\n
## [0.35.3] (2026-11-13)

### Целостность UI

* установщик проверяет размер и хвостовой маркер `main.js`;
* частично скачанный интерфейс перекачивается и больше не даёт `SyntaxError`.

## [0.35.2] (2026-11-13)

### Компактный интерфейс

* YouTube и Discord — одной колонкой на всю ширину;
* быстрые действия «Запустить / Проверить / Замер» сверху;
* прогресс и настройки сканера скрыты до запуска;
* убраны дублирующие карточки и пустая правая колонка.
## [0.35.1] (2026-11-13)

### Только две цели

* backend возвращает ошибку для любых target, кроме YouTube/Discord.

## [0.35.0] (2026-11-13)

### Только YouTube и Discord

* из службы удалены Instagram, Twitch, X/Twitter, General и custom-цели;
* `prune_services` оставляет только YouTube, Discord и голосовую секцию;
* удалены Instagram DNS-пины и видимые списки доменов;
* UI показывает только две цели.

## [0.34.10] (2026-11-13)

### Probe: DNS retry

* клиентский probe повторяет резолв до 4 раз;
* ложный `no A record` сразу после restart/apply устранён.

## [0.34.9] (2026-11-13)

### P0: клиентский путь

* `client_probe` — output-очередь nfqws, полный ответ/порог байт;
* `client_probe_netns` — временный netns+veth, трафик через forward;
* `cmd_apply` не применяет стратегию, если клиентский probe не прошёл;
* stale-lock прошлого probe очищается автоматически;
* приёмочный netns-тест требует `kmod-veth`.

## [0.34.8] (2026-11-13)

### Откат последней рабочей конфигурации

* перед `apply` и при первом старте сохраняется `/etc/zapret2wizard/.last_good_config`;
* новая кнопка «Откат» возвращает конфигурацию и перезапускает службу;
* если бэкапа нет — понятное предупреждение, без изменения настроек.

## [0.34.7] (2026-11-13)

### Установщик: целостность helper

* helper проверяется через `sh -n`; частично скачанный файл перекачивается;
* таймаут загрузки helper увеличен до 60 с, повторной — до 120 с;
* при повреждении установка останавливается с понятной ошибкой,
  а не оставляет неработающую службу.

## [0.34.6] (2026-11-13)

### DNS/CDN: кандидаты вместо магических IP

* пул кандидатов на сервис; проверяется полный ответ (размер тела),
  а не только HTTP-заголовок;
* динамические A-записи из 1.1.1.1 идут первыми, статические edge — fallback;
* при отсутствии рабочего кандидата сохраняется last-known-good пин;
* добавлена диагностическая команда `dns_pool`.

## [0.34.5] (2026-11-13)

### Discord: рабочий Cloudflare edge

* `discord.com`, `discordapp.com`, `gateway.discord.gg` пиннятся на
  `162.159.136.232`; соседние `162.159.13x` обрывают HTML на ~16–19 КБ;
* полная страница входа Discord и CSS-ассеты загружаются без ошибок;
* DNS-пин обновляется при старте и в health_tick.

## [0.34.4] (2026-11-13)

### UI подбора

* повторный клик «Запустить поиск» при уже идущем скане больше не
  показывает ошибку и не сбрасывает прогресс на 10%;
* UI подхватывает существующий скан и продолжает polling.

## [0.34.3] (2026-11-13)

### Instagram: стабильный DNS-пин

* `www.instagram.com`, `instagram.com`, `i.instagram.com` и `cdninstagram.com`
  пиннятся на `31.13.72.53`;
* динамическая проверка с роутера убрана: она шла мимо forward-очереди
  nfqws и могла выбрать медленный/недоступный IP;
* лента с картинками проверена в headless Edge.

## [0.34.2] (2026-11-13)

### Instagram DNS

* пин `www.instagram.com`, `instagram.com`, `i.instagram.com` и `cdninstagram.com`
  на проверенный Meta-IP;
* порядок кандидатов: сначала рабочий 31.13.72.53, затем остальные;
* лента Instagram с картинками проверена в headless Edge.

## [0.34.1] (2026-11-13)

### Discord, Instagram и остановка подбора

* Discord: дефолт `hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000`;
  проверены `discord.com` и `/api/v9/gateway` (200);
* Instagram: DNS-пин `instagram.com`, `i.instagram.com` и `cdninstagram.com`
  работает и без DoH; добавлен рабочий Meta-IP, лента с картинками открывается;
* `cmd_stop` больше не убивает сам себя до очистки pause/restart —
  после «Остановить подбор» служба поднимается.

## [0.34.0] (2026-11-13)

### YouTube: fakeddisorder и отказ от DNS-подмены

* дефолтная стратегия YouTube — `fakeddisorder:pos=midsld:tcp_md5`;
  проверено на реальном `videoplayback`: видео играет без WARP/Amnezia;
* убрана автоматическая `address=/googlevideo.com/<edge>` — она ломала
  подписанные CDN-URL (`404`/спиннер);
* при старте старые подмены удаляются (`gv_clear`), а старая дефолтная
  circular-стратегия один раз мигрируется на fakeddisorder;
* ручной `gv_fix` остался только как диагностика.

## [0.33.1] (2026-11-13)

### Чистая 25.12: gv_fix при старте

На чистом OpenWrt 25.12 dnsmasq для `rr1---...googlevideo.com` отдавал
только IPv6 AAAA, поэтому fresh install не получал A-адрес видео-CDN.

* `gv_fix` запускается при старте службы отдельно от `optimize_dns`;
* чистая установка сразу получает рабочий A-адрес googlevideo.

## [0.33.0] (2026-11-13)

### Сторонние обходы: обнаружение и отключение

* `blockcheckw-helper conflicts` теперь показывает сторонние init-службы,
  чужие `nfqws/nfqws2`, nft-таблицы с `queue` и пакеты;
* при старте служба автоматически делает `stop` + `disable` чужим
  `zapret2`/`zapret`/`zapret-manager`/`blockcheck` и гасит их движки,
  не удаляя пакеты;
* в LuCI появляется баннер «Найдены сторонние обходы» с кнопками
  «Отключить», «Удалить пакеты», «Скрыть»;
* после отключения служба проверяет остатки движков/таблиц и пишет
  предупреждение в лог;
* `conflicts_resolve --action disable|remove|keep` — API для UI.

## [0.32.1] (2026-11-13)

### auto выбирает reject при YouTube

Раньше `quic_mode=auto` делал короткую пробу UDP/443 и при живом QUIC
оставлял его. Но служба десинхронизирует только TCP, а телефонный YouTube
продолжал висеть на QUIC.

* при активной `BlockcheckW_YouTube`/`youtube`/`BlockcheckW_General`
  `auto` сразу выбирает `reject`;
* ранняя таблица `bcw_quic` ставится автоматически;
* для сетей без YouTube-стратегии остаётся проба QUIC.

## [0.32.0] (2026-11-13)

### Ранний Reject-QUIC для всех устройств

Штатное fw4-правило `Reject-QUIC` стоит после `ct state established accept`,
поэтому уже открытые UDP/443-потоки его обходят. Телефон продолжал висеть
на QUIC, пока ПК работал по TCP.

* отдельная таблица `inet bcw_quic` с `hook forward priority -10` режет
  UDP/443 до проверки established;
* правило ставится через `/etc/bcw_quic_reject.sh` + firewall include и
  переживает `fw4 reload` и перезагрузку;
* `quic_mode=reject/allow` применяет/снимает таблицу при старте и остановке;
* helper `quic_mode` и `stop` синхронизируют таблицу.

Проверено на домашнем роутере: `remove → absent`, `apply → applied`,
`fw4 reload → applied`.

## [0.31.1] (2026-11-13)

### gv_fix: убрана петля с собственным override

После установки `optimize_dns` видел `address=/googlevideo.com/<ip>`,
считал DNS здоровым и снимал override — возвращался мёртвый 87.245.x.
Теперь канарейка спрашивается у upstream-резолвера (default gateway),
а не у dnsmasq; повторный вызов идемпотентен.

Проверено: `gv_fix` → 142.251.143.142, второй вызов `existing`;
PC-плеер играет (currentTime 14.9 c, buffered 48 c).

## [0.31.0] (2026-11-13)

### Медленный старт YouTube: мёртвый GGC в DNS

На Rostelecom `rr1---...googlevideo.com` резолвится в `87.245.223.44`
(GGC), который не отвечает на SYN: плеер минутами висит на буферизации.
Все DoH/ISP-резолверы отдают тот же адрес.

* `gv_fix` проверяет канареечный CDN-хост и, если его IP недостижим,
  добавляет `address=/googlevideo.com/<рабочий Google-edge>`;
* вызывается из `optimize_dns` (старт службы) и `health_tick`;
* если канарейка снова достижима, override снимается;
* команда `gv_fix` для ручной проверки.

Проверено: `gv_fix` выбрал 142.251.127.102, PC-плеер играет
(currentTime 14.9 c, buffered 48 c).

## [0.30.0] (2026-11-13)

### Векторы из youtubeUnblock в корпусе

* **ipfrag**: `multisplit` + `ipfrag:ipfrag_pos_tcp=32`, `ipfrag_disorder`,
  `send:ipfrag` — DPI, собирающий TCP, но не IP, ломается на фрагментах;
* **syndata**: вместо 16 нулей отправляется fake ClientHello
  (`blob=fake_default_tls`/`blob_tls_clienthello_www_google_com`,
  `tls_mod=sni=www.google.com`);
* **oob**: варианты `urp=b/e` + `char=0x00`/`byte=0`;
* **reverse/delay**: `multidisorder:pos=midsld,1` и
  `multisplit:pos=midsld:send:delay=50`;
* адаптивный корпус распознаёт `ipfrag`/`reverse` и добавляет варианты.

Проверено на домашнем роутере: YouTube-скан — 49 кандидатов, 0 ошибок,
42 стратегии; в результаты вошли новый syndata-fake-CH и обратный
`multidisorder`. ipfrag/oob на этом провайдере не прошли, но остаются в
корпусе для других сетей.

## [0.29.2] (2026-11-13)

### Очистка памяти на уже пропатченных установках

`purge_removed_presets` использовал один маркер: если секции AI/Spotify уже
были удалены, очистка памяти больше не запускалась. Теперь память чистится
по отдельному маркеру `.removed_ai_spotify.mem`.

## [0.29.1] (2026-11-13)

### Память удалённых пресетов

* `purge_removed_presets` удаляет из `strategy_memory.json` домены и баны
  chatgpt/openai/claude/gemini/spotify/scdn и т.п.;
* `memory_forget` теперь снимает и бан-записи домена (кнопка «Забыть»
  очищает полностью).

## [0.29.0] (2026-11-13)

### AI-сервисы и Spotify удалены

Пресеты не оправдали себя: базовые домены открываются без обхода, а
блокировки CDN/API носят гео-характер и не лечатся DPI-десинком.

* убраны плитки, цели сканера, списки доменов, эндпоинты и секции
  `BlockcheckW_AI` / `BlockcheckW_Spotify`;
* из UI убраны выборы целей, история и карточки сервисов;
* `purge_removed_presets` при обновлении удаляет старые секции
  (`BlockcheckW_AI*`, `BlockcheckW_Spotify*`, `list_hosts_ai`,
  `list_hosts_spotify`) и файлы списков;
* остались: YouTube, Discord, Twitch, X, Instagram, встроенные хосты,
  «Свои домены».

## [0.28.2] (2026-11-13)

### Плитки: статус и переключатель без перезагрузки

После скана/применения плитка AI оставалась «выключен», пока не
перезагрузишь страницу: обработчики обновляли `zapretServicesData`, но не
`zapretInfo`, а финальный обработчик не перерисовывал плитки.

* `zapretInfo` обновляется во всех обработчиках (скан, activate/delete,
  обновление, применение);
* финальный обработчик скана вызывает `updateSummaryBox()` — плитки
  перерисовываются сразу;
* сервис без применённой стратегии показывает «не настроен» и неактивный
  переключатель с подсказкой (вместо пустого места);
* «Свои домены» по-прежнему без переключателя.

Проверено: AI — «защищён» и включённый switch; Spotify — «не настроен» и
disabled-switch; после применения стратегии оба обновляются на месте.

## [0.28.1] (2026-11-13)

### AI/Spotify: скан по заблокированному CDN

Сканер blockcheckw решает «not_blocked» по одному домену. У AI/Spotify
базовый домен (chatgpt.com / open.spotify.com) открывается, а CDN — нет,
поэтому подбор завершался нулём стратегий.

* перед сканом AI/Spotify проверяются все эндпоинты пресета;
* если базовый домен доступен, а эндпоинт заблокирован, домен сканирования
  переключается на него (`gemini.google.com`, `i.scdn.co`);
* если доступны все эндпоинты — статус «сервис доступен без обхода»,
  без ложного «ничего не подошло».

Проверено: Spotify — 29 стратегий (i.scdn.co), AI — 44
(gemini.google.com), служба после обоих сканов 3 движка.

## [0.28.0] (2026-11-13)

### Полная очистка следов при удалении/остановке (issue #1)

После удаления z2w оставались DNS-переадресации `/googlevideo.com/
127.0.0.1#5053`, `/ytimg.com/...`, `/ggpht.com/...` и правило Reject-QUIC.
Если DoH-прокси уже не работал, YouTube открывался, но видео не грузилось
(CDN не резолвился), а Reject-QUIC блокировал UDP/443 даже через ZeroBlock.

* `cleanup_leftovers`: удаляет наши DNS-записи (5053/5055/alt-порты),
  Instagram-пины, правило `firewall.reject_quic`, nft-таблицу;
* `uninstall` вызывает очистку **всегда**, а не только с `--remove-quic`;
* `init stop` снимает Reject-QUIC (внутренняя остановка на время скана —
  через `BCW_INTERNAL_STOP=1` — правило не трогает);
* команда `helper cleanup`;
* `tools/cleanup-leftovers.sh` — для тех, кто уже удалил службу.

Проверено: синтетические записи + Reject-QUIC → cleanup удалил всё,
служба после restart снова 3 движка/nft, YouTube audit 4/4; отдельно
проверено, что `init stop` выключает Reject-QUIC.

## [0.27.3] (2026-11-13)

### Вечный «Подбор уже выполняется»

Причина: скан держит лок через процесс-сторож `sleep 7200`. Если скан
убивали (UI, kill, перезагрузка страницы), сторож оставался жить, лок с его
PID выглядел активным — и любой новый запуск навсегда получал «Подбор уже
выполняется».

* в лок теперь пишется `scan_pid` — PID shell-скана;
* `_scan_lock_alive` проверяет именно скан/сканер, а не sleep-сторож;
* осиротевший сторож гасится, лок снимается автоматически;
* `stop` явно убивает keeper и удаляет лок.

Проверено: синтетический лок со `sleep 7200` → Twitch-скан стартовал и
нашёл 11 стратегий, X — 2; лок после завершения пуст, служба 3 движка.

## [0.27.2] (2026-11-13)

### Авто-откат неудачного apply

* перед изменением `apply` снимает копии `/etc/config/zapret2` и
  `/etc/config/zapret2wizard`;
* если проверка трафика не прошла (`all_ok=false`), конфиги возвращаются,
  служба перезапускается, в ответе `rolled_back:true`;
* UI показывает предупреждение «прежняя конфигурация восстановлена»;
* успешное применение возвращает `rolled_back:false` и прежнее сообщение.

Проверено: заведомо слабый кандидат на X → `all_ok:false`,
`rolled_back:true`, конфиг совпал с исходным, 3 движка; повторное
применение рабочей YouTube-стратегии → `all_ok:true`, `rolled_back:false`.

## [0.27.1] (2026-11-13)

### Исправления после полного теста

* `_svc_stop`: остановка службы перед подбором ограничена 8 секундами —
  раньше `init stop` мог зависнуть, и скан навсегда застревал на
  «Инициализация 10%»;
* `quic_mode` при старте службы запускается в фоне: сетевая UDP-проба
  больше не блокирует init start;
* `optimize_dns` сериализован через lock — параллельные копии не дёргают
  dnsmasq и не пиннят Instagram;
* `selftest`: повтор живой проверки через 3 с, если служба ещё поднималась;
* README: версия 0.27.1, AI/Spotify в перечне сервисов; PACKAGING: ссылка на
  bundle из последнего релиза вместо несуществующего dist 0.18.9;
  удалён устаревший `dist/zapret2wizard-0.18.65-...tar.gz`.

Проверено: discord-скан после фикса прошёл (23 стратегии), X — 2,
Instagram — 38; служба после каждого скана возвращается (3 движка).

## [0.27.0] (2026-11-13)

### Мягкие баны: TTL, счётчик и бейджи

* бан-записи живут 7 суток (`BAN_TTL`); просроченные не участвуют в
  фильтрации корпуса и не помечаются в топе;
* повторный бан того же рецепта увеличивает `fails` вместо создания дубля;
* в топе скрываются только «уверенные» баны (`fails >= 2`), одиночный бан
  показывается строкой с пометкой `⛔ бан: домен`;
* успешное применение (`memory put ... 1`) снимает бан с этого рецепта;
* при скрытии выводится «Скрыто уверенных банов: N».

Проверено: один бан виден с бейджем, второй — скрыт со счётчиком;
просроченный бан фильтр не удаляет (`removed:0`); успешный `put` снимает бан.

## [0.26.1] (2026-11-13)

### Забаненные рецепты скрыты из топа

* блок «🏆 Топ рецептов по success-rate» больше не показывает рецепты,
  забаненные хотя бы для одного домена;
* они по-прежнему видны в «⛔ Последние неудачные рецепты» с причиной,
  доменом и временем;
* проверено: badrecipe исчез из топа, но остался в списке неудачных.

## [0.26.0] (2026-11-13)

### Скорость в score и причины бана

* score ранжирования = Laplace-успех × скоростной вес
  `0.5 + 0.5 × min(1, 1000/EWMA)`: при равном успехе быстрый рецепт
  (300 мс) идёт раньше медленного (3000 мс);
* бан-записи стали структурными: `{h, args, reason, ts}`; старые строковые
  записи по-прежнему понимаются фильтром;
* helper передаёт причины: «применение не подтвердилось» и
  «circular не прошла проверку»;
* в панели памяти добавлен блок «⛔ Последние неудачные рецепты»:
  рецепт, причина, домен и время; топ рецептов тоже считает score со
  скоростью.

Проверено: fast 300 мс обошёл slow2 3000 мс при равном 2/0; фильтр удалил
забаненный рецепт; панель показала причину «применение не подтвердилось».

## [0.25.0] (2026-11-13)

### EWMA-отсечение и топ рецептов

* у рецепта появился `ewma` (мс): при успешном применении замеряется
  `time_sec` и обновляется по формуле 30/70;
* `ewma_filter`: рецепты с EWMA > 3000 мс и ≥2 замерами вырезаются из
  probe- и adaptive-корпуса (порог можно менять);
* в панели памяти — блок «🏆 Топ рецептов по success-rate»: score,
  ✓/✗ и EWMA;
* команда `memory_ewma <файл> [порог_ms]`.

Проверено: fast (300 мс) остался, slow (6000 мс) удалён из корпуса;
панель показала два домена, две подсети и топ рецептов.

## [0.24.0] (2026-11-13)

### P2 доработки: L3, все сервисы, панель памяти

* **L3-ранжирование**: и probe-, и adaptive-корпус сортируются по
  success-rate рецептов из памяти (Laplace-сглаживание), строки-комментарии
  остаются сверху; проверено: good → первым, bad → вторым;
* **health_tick по всем сервисам**: перебирает включённые секции
  (YouTube, Discord, Twitch, X, Instagram, AI, Spotify), ведёт счётчик
  сбоев на сервис; после двух — `mem fail` для домена, снятие /24 и
  запуск эволюции этого сервиса (один прогон за тик);
* **UI**: на вкладке «Эволюция» появилась панель «Память стратегий (L1/L2)»
  — домены, подсети, баны, статус проверки, кнопки «Забыть» у домена,
  «Обновить» и «Очистить память»; панель обновляется при открытии вкладки;
* команды `memory_forget`, `memory_rank`.

Проверено на роутере: rank переставил кандидатов; health_tick обошёл 5
включённых сервисов за 47 с, при втором сбое — relearn:1 и старт эволюции;
панель памяти показала 2 домена/1 подсеть и корректные статусы.

## [0.23.0] (2026-11-13)

### P2: память стратегий (L1/L2/L3)

* **L1**: домен → проверенная стратегия, TTL 7 суток;
* **L2**: та же /24 подсеть → стратегия соседнего хоста;
* **L3**: статистика рецептов (успехи/неудачи) для ранжирования;
* **бан-маска**: неудачные для домена рецепты исключаются из следующих
  подборов (до 32 записей);
* при подборе seed из памяти ставится первым в корпус, забаненные
  кандидаты вырезаются;
* успешное применение записывает домен+/24, провал — банит кандидатов;
* `health_tick`: два сбоя домена подряд → стратегия помечается
  непроверенной, /24 снимается, запускается переобучение;
* `doctor` показывает «память стратегий: N доменов, M банов»;
* команды `memory_stats`, `memory_dump`, `memory_clear`, `memory_fail`.

Проверено на роутере: put → L1+L2, get по домену даёт L1, по соседнему
хосту той же /24 — L2, два fail → stale и очистка /24, filter вырезает
забаненный кандидат, seed виден в логе подбора, при провале применения
бан-маска записалась (2 записи).

## [0.22.0] (2026-11-13)

### Новые пресеты: AI-сервисы и Spotify / аудио

* **AI-сервисы**: chatgpt.com, openai.com, claude.ai, anthropic.com,
  gemini.google.com, copilot.microsoft.com, perplexity.ai, deepseek.com,
  huggingface.co, openrouter.ai и CDN; список 354 домена;
* **Spotify / аудио**: open.spotify.com, api.spotify.com, scdn.co,
  pscdn.co, soundcloud.com, sndcdn.com и медиа-CDN; список 55 доменов;
* плитки в UI, цели подбора, проверка доступности, сохранение результатов
  по каждому пресету; кнопка «Применить» работает и для них;
* окно списков доменов показывает 9 разделов (AI и Spotify добавлены),
  автообновление списков объединяет новые домены с правками пользователя;
* HOSTLISTS_REV поднят — на существующих установках разделы
  list_hosts_ai/list_hosts_spotify создаются при обновлении;
* проверено на роутере: подбор AI — 40 стратегий, Spotify — 40,
  служба после обоих подборов running, 3 движка, 9 строк в списках.

## [0.21.6] (2026-11-12)

### P0: проверка верификации, DNS и подсказок

* 16-КБ cap: для эндпоинтов с ожидаемым объёмом ≥32 КБ curl ждёт 20 с,
  а таймаут с частично принятым телом 14–32 КБ классифицируется как
  `16k_cap` (раньше `-m 6` обрывал проверку и это выглядело как 000);
  проверено синтетическим сервером: 20 000 Б, пауза 20 с → `16k_cap`;
* `health_tick` перепроверяет закреплённые IP Instagram при каждом тике,
  не дожидаясь ночной эволюции;
* команда `dns_alt <домен>` для диагностики fallback-резолвера;
  работоспособность `77.88.8.8:1253` проверена на живом ISP;
* при выборе сервиса без сохранённых результатов показывается подсказка
  «запустите поиск» вместо пустой карточки;
* кнопка «Применить» проверена кликом в браузере: смена стратегии, тост
  «применена и проверена», затем состояние восстановлено.

## [0.21.5] (2026-11-12)

### Ряд карандашей в плитках сервисов

У строки «Свои домены» нет переключателя, поэтому её карандаш уезжал
правее остальных. Теперь под переключатель зарезервирован фиксированный
слот (38 px), даже если его нет: все карандаши стоят в одной колонке
(проверено в браузере — x=862 у всех семи строк).

## [0.21.4] (2026-11-12)

### Интерфейс: списки, вкладки и быстрое применение стратегий

* «Списки доменов» теперь в одном ряду с вкладками Сканер/История/
  Эволюция/Логи (кнопка справа), из шапки убрана;
* в «Найденных стратегиях» у каждой карточки кнопка «Применить»:
  стратегия применяется и проверяется для выбранного сервиса
  (YouTube → YouTube, Discord → Discord и т. д.);
* окно списков — сетка: счётчики и кнопки «Изменить» в одной колонке,
  длинный путь обрезается многоточием (кнопки больше не «гуляют»);
* в плитках сервисов бейдж, карандаш и переключатель выровнены справа.

Проверено в браузере на роутере: 7 кнопок «Изменить» на одной координате,
40 карточек с кнопкой «Применить», применение к Twitch: all_ok=true,
служба running, 3 движка.

## [0.21.3] (2026-11-12)

### Слияние списков без дублей

Старые /etc-списки приезжали с CRLF, из-за чего union не видел совпадений
и добавлял те же домены второй раз (Discord 70 → 134).

* hostlists_merge снимает \r, приводит к нижнему регистру и схлопывает
  дубли с сохранением порядка;
* обновление при установке и старте службы объединяет поставку с /etc,
  правки пользователя сохраняются;
* итоговые списки: YouTube 214, Discord 70, X 30, Instagram 55, Twitch 46.

Проверено на домашнем роутере: списки обновились, дубли ушли, служба
running, аудит 4/4, подбор находит 40 стратегий.

## [0.21.2] (2026-11-12)

### Полные списки доменов для сервисов службы

Списки были заметно беднее, чем в tachyon-lists: YouTube 50 против 182+,
Twitch 6, Instagram 12, X 10. Добавлены домены только для тех сервисов,
которые есть в службе (новых пресетов нет).

* YouTube 50 → 214, Twitch 6 → 46, Instagram 12 → 55, X 10 → 30,
  Discord 65 → 70;
* слияние при обновлении: поставка объединяется с текущими /etc-списками,
  правки и дополнения пользователя сохраняются;
* user.txt и user_exclude.txt при обновлении не перезаписываются;
* installer теперь перекачивает сервисные списки (раньше пропускал, если
  файл уже есть, поэтому обновления не доезжали).

Проверено на домашнем роутере: списки в UI обновились, служба running,
аудит 4/4, подбор находит стратегии.

## [0.21.1] (2026-11-12)

### Два подбора одновременно и «служба не работает»

На живом роутере в 04:12 UI запустил подбор, а в 04:23 cron запустил
ночную эволюцию и health-тест — три скана одновременно, каждый
останавливал службу. Итог: два helper-процесса, два сканера, служба
остановлена, nft-таблицы нет, страница показывает «не готова».

* старт подбора сериализован flock в start_bg; лок подбора берётся
  первым делом, пустой pid только что созданного лока не считается
  устаревшим (2 с grace), keeper снимается на выходе;
* evolve_nightly, health_tick и evolve уважают scan_busy(): во время
  подбора пропускаются, эволюция сама берёт лок и в trap поднимает службу;
* ночная эволюция перенесена с 04:23 на 06:10; cron_install удаляет
  старые bcw-bypass, bcw-health, bcw-evolve;
* optimize_dns при старте службы выполняется в фоне;
* страница при открытии во время подбора перерисовывает баннер как
  «идёт подбор», а не «служба не готова».

Проверено на домашнем роутере: два старта → один принят, evolve во время
подбора отклонён, после подбора служба running, 3 движка, nft на месте.

## [0.21.0] (2026-11-12)

### Идеи tachyon-desync в подборе и проверке

Разобрали Tachyon Desync (24 TCP/6 UDP рецепта, AdaptiveBrain, гейты
верификации) и взяли то, что решает наши реальные проблемы.

* **Верификация потока**: обрезка на ~16 КБ (14–32 КБ и ожидание ≥5 с)
  теперь помечается как провал с причиной `cap16`; недобор тела —
  `short_body`; короткие чистые транзакции (64 Б…32 КБ, ожидаемый объём)
  не считаются обрывом. Аудит YouTube возвращает `ok/reason` по каждому
  пункту и советует перезапуск подбора при cap16.
* **AutoTTL**: команда `ttl_probe <домен>` измеряет дистанцию хопов и
  выдаёт `fake_ttl`; в корпус добавляются кандидаты с `ip_ttl=<ttl>`,
  чтобы фейк проходил ТСПУ, но умирал до сервера.
* **Корпус**: семейство 10 — DataNoAck (PSH без ACK),
  7-точечный multidisorder + tcp_md5, seqovl=210, bin_noise + triple L4,
  tcp_ts_up; семейство 11 — кандидаты с измеренным TTL.
* **DNS без DoH**: если DoH-прокси нет, заблокированные домены резолвятся
  через нестандартные порты 77.88.8.8#1253 / 208.67.222.222#5353.
* Списки Instagram/YouTube/Discord дополнены недостающими хостами.

Проверено на домашнем роутере (RouteRich): doctor OK, ttl_probe
www.youtube.com → 6 хопов/TTL 4, test 3/3, подбор 31 стратегия,
аудит 4/4.

## [0.20.2] (2026-11-12)

### Lua для nfqws2: сканер снова проходит предполётную проверку

nfqws2 из /opt/zapret2/nfq2 ищет библиотеки в /opt/zapret2/lua, а
установщик клал их только в /usr/share/zapret2wizard/lua. Раскладка
создавалась только при старте службы и только если /opt/zapret2/lua ещё
не существует: если там оставался реальный (пустой) каталог от старой
установки, симлинк не создавался и сканер падал с
«LUA file '/opt/zapret2/lua/zapret-lib.lua' not accessible».

* install.sh сразу после установки Lua создаёт /opt/zapret2/lua: симлинк
  на каталог, а если там уже реальный каталог — симлинки на каждый .lua
  (идемпотентно);
* helper ensure_lua повторяет это при старте службы и перед подбором, так
  что раскладка чинится и на уже установленных системах;
* doctor проверяет /opt/zapret2/lua/zapret-lib.lua и подсказывает, что
  делать, если файла нет.

Проверено на роутере: пустой /opt/zapret2/lua → ensure_lua восстанавливает
7 ссылок, nfqws2 с --lua-init запускается, подбор идёт.

## [0.20.1] (2026-11-12)

### YTApi: API YouTube больше не остаётся без обхода

На роутере (RouteRich 24.10.6, Екатеринбург) подбор YouTube находил
33–37 стратегий, но аудит показывал api 000 и советовал «примените YTApi»,
а профиля YTApi в конфиге не было: он создаётся только при авто-применении
стратегии. Если пользователь запускал подбор без авто-применения — API
оставался закрытым.

* при старте службы helper создаёт YTApi, если YouTube-стратегия включена,
  а API не отвечает (lock защищает от рекурсии при restart);
* fix_ytapi больше не отключает YTApi после одной пробы 000: ждёт
  готовности движка (wait_dpi_ready) и проверяет кандидата до 5 раз;
* при неудаче снимается hostlist_exclude=hl_ytapi с основной стратегии,
  чтобы API не остался вне обхода;
* проверено на роутере: YTApi создан автоматически, аудит 4/4 три раза
  подряд, служба running, 3 движка.

## [0.20.0] (2026-11-12)

### Instagram: DNS и рабочие IP

Стратегии находились, но сайт не открывался по двум причинам, не связанным
с DPI-обходом:

1. Провайдер отдаёт NXDOMAIN на instagram.com — клиент не может даже
   разрезолвить имя;
2. часть IP Instagram блокируется на уровне сети (31.13.72.174 и др. не
   отвечают ни с каким SNI), DPI-обход такие адреса не спасает.

* заблокированные домены (instagram.com, cdninstagram.com, discord.com,
  twitch.tv, x.com) резолвятся через локальный DoH; если штатный
  https-dns-proxy сам фильтрует домен, поднимается второй instance на
  cloudflare (127.0.0.1:5055) и домен переключается на него;
* перед подбором и при старте службы проверяются IP Instagram, рабочий
  закрепляется для www.instagram.com и instagram.com через dnsmasq
  address= (51.13.71.174 и др.);
* проверено: www.instagram.com 302, instagram.com 301, i.instagram.com 404,
  graph.instagram.com 400, scontent.cdninstagram.com 204.

## [0.19.9] (2026-11-12)

### Установщик сам ставит зависимости

* при отсутствии модулей nfqueue вызывает blockcheckw-helper kmods_install,
  затем напрямую opkg update + install (или apk update + add)
  kmod-nfnetlink-queue и kmod-nft-queue, после чего modprobe;
* доустанавливает пакет nftables, если нет команды nft;
* проверка модулей/модулей и nftables идёт после попытки установки, а не
  до неё — раньше установщик мог выйти с ошибкой, хотя пакеты было чем
  поставить; при реальном отсутствии kmod в фиде теперь точная команда.

## [0.19.8] (2026-11-12)

### Подсказка в самой ошибке

* текст ошибки предполётной проверки сразу содержит рекомендацию:
  «nfqws2; переустановите службу…», «модуль nfnetlink_queue; opkg install
  kmod-nfnetlink-queue» и т. п.;
* остальное — из 0.19.7: проверка запуска движка и модулей nfqueue при
  установке, DoH для NXDOMAIN, тихое обновление UI, диагностика стратегий.

## [0.19.7] (2026-11-12)

### Понятная ошибка вместо «предполётная проверка не прошла»

Новый пользователь поставил службу, нажал «Запустить поиск» и получил
общее сообщение «нет движка nfqws2, модулей nfqueue или nftables» — без
подсказки, что именно ставить.

* helper проверяет перед подбором движок (в том числе что он запускается),
  модули nfnetlink_queue/nft_queue (с modprobe) и nftables; в ошибке
  перечислено конкретное и подсказка по пакету;
* install.sh после установки движка проверяет его запуск; если движка нет
  или он не для этой архитектуры — установка останавливается с командой
  ручной установки;
* если модули nfqueue не загружаются, установщик прямо пишет
  «opkg install kmod-nfnetlink-queue kmod-nft-queue» и выходит, вместо
  установки неработающей службы.

## [0.19.6] (2026-11-12)

### Диагностика видит стратегии

В отчёте было «Configured Zapret2 Strategies (UCI): (none configured)»,
хотя стратегии есть: диагностика искала option name/strategy, а в конфиге
хранятся script/enabled/hostlist.

* в выборку добавлены script, enabled, hostlist;
* блок «Active blockcheckw processes» переименован в «Active scanner
  processes»;
* остальное — из 0.19.4–0.19.5: DoH для доменов с NXDOMAIN, тихое
  обновление UI без перезагрузки, правильные имена ассетов сканера.

## [0.19.5] (2026-11-12)

### Имена ассетов сканера

В 0.19.4 архив сканера попал в релиз как blockcheckw-linux-linux-arm64.tar.gz
(движок уже содержит префикс linux-), поэтому установщик не находил файл и
снова уходил на старый апстрим.

* имена исправлены: blockcheckw-linux-arm64.tar.gz, blockcheckw-linux-arm.tar.gz,
  blockcheckw-linux-x86_64.tar.gz — ровно то, что просит install.sh;
* остальное из 0.19.4: подбор через DoH на доменах с NXDOMAIN, тихое
  обновление страницы без перезагрузки, условный --profiles-per-instance.

## [0.19.4] (2026-11-12)

### Подбор на заблокированных по DNS доменах

Instagram не сканировался: провайдер отдаёт NXDOMAIN на instagram.com, и
сканер падал с «DNS resolve failed» ещё до проверки стратегий.

* если системный DNS вернул NXDOMAIN/SERVFAIL, подбор автоматически идёт
  через DoH (--dns doh) — домен резолвится по HTTPS, блокировка DNS не
  мешает;
* --profiles-per-instance ставится только если сборка сканера его знает
  (старые сборки падали на неизвестном аргументе);
* страница LuCI больше не перезагружается во время подбора: после
  остановки/запуска службы обновляются результаты и лог, прокрутка и
  выбранная вкладка сохраняются;
* в релиз добавлены blockcheckw-linux-<arch>.tar.gz — установщик берёт
  актуальный сканер, а не старый v0.12.1 с апстрима.

Проверено на OpenWrt 24.10.5 aarch64 (Rostelecom): подбор Instagram
находит 26 стратегий, служба возвращается, 3 движка.

## [0.19.3] (2026-11-11)

### Установщик, который не оставляет полуустановку

Проверка на удалённом OpenWrt 24.10.5 показала: после установки через SSH
служба не запускалась — файлы на месте, а /etc/init.d/zapret2wizard и
/etc/config/zapret2wizard отсутствуют, при этом скрипт печатал «успешно».

* критичные файлы качаются с повтором (fetch_req), после загрузки —
  проверка целостности; при нехватке подтягивается автономный бандл с
  релиза, иначе внятная ошибка и код 1;
* install.sh один раз резолвит SHA последнего коммита main и качает всё
  по нему — конец рассинхрону версий из-за кэша jsDelivr;
* kill завершившегося фонового процесса и проверка отсутствующего
  hotplug-файла больше не роняют скрипт под set -e;
* youtube_audit ждёт движки после restart и повторяет пробу при 000;
* старые названия BlockcheckW в установщике и интерфейсе заменены на
  Zapret2Wizard; служебные имена секций UCI сохранены.

## [0.19.2] (2026-11-11)

### Без конфликтов: служба больше не трогает чужое

На роутере с ZeroBlock служба уводила домены из туннеля, останавливала чужие
прокси на время подбора и убивала чужие движки. Теперь она живёт только в
своей таблице и своих очередях.

* удалён прямой маршрут целиком — код, карточка в LuCI, cron-строка,
  hotplug и опции `route_*` в конфиге. Именно он правил чужие списки и
  nft-цепочки, из-за него YouTube уходил из работающего туннеля;
* подбор больше не останавливает ZeroBlock, sing-box, mihomo, xray,
  openclash и passwall и не убивает чужие `nfqws2`. Если тестовый домен
  завёрнут в туннель, подбор честно отказывается и просит либо остановить
  службу вручную, либо запустить с `--pause-others 1` (явное согласие);
* служба управляет только своими движками: очереди 300/65300/65301.
  Раньше `stop`/`status` цепляли любой `nfqws2` в системе — из-за этого
  служба могла считать себя запущенной при чужом движке и гасить его;
* `doctor` больше не проверяет «обход туннелей» — этой подсистемы нет;
* аудит YouTube остался отдельной карточкой: измеряет веб, превью, API и
  CDN, ничего не меняет; после перезапуска он ждёт появления движков и
  повторяет пробу при 000, чтобы на медленном канале не показывать
  ложные 3/4;
* **установщик больше не оставляет службу без init.d и конфига**: при
  обрыве загрузки set -e ронял install.sh до chmod/enable/start, а скрипт
  всё равно печатал «успешно». Теперь критичные файлы качаются с повтором,
  после загрузки проверяется целостность, при нехватке подтягивается
  автономный бандл с релиза, иначе — внятная ошибка и выход с кодом 1.

Проверено на RouteRich 25.12.6 (МТС, ZeroBlock): YouTube идёт через
zapret2wizard, видео 2 МБ за 9 с, ZeroBlock продолжает работать и не
останавливается.

## [0.19.1] (2026-11-11)

### Найденные стратегии: без дублей и без устаревшей кнопки

Список результатов выглядел раздутым — 58 «уникальных» при 76 записях в отчёте
скана, — а в каждой строке осталась кнопка «Применить в Zapret2» из тех времён,
когда применение было ручным.

* merge фаз подбора больше не оставляет дубликаты: одинаковые args схлопываются,
  протоколы одного профиля собираются в одну строку (TLS1.2 + TLS1.3); в отчёте
  теперь 58 записей вместо 76, circular и evolve не получают копий;
* у каждой строки — бейдж приёма (hostfakesplit, fake, multidisorder…), в
  заголовке «58 вариантов, 11 приёмов» вместо «100% проверено»;
* кнопки «Применить в Zapret2» убраны: подбор применяет стратегию сам, а
  точечная замена делается через ✎ у строки сервиса. Заодно удалён мёртвый код
  ручного режима (applyStrategy, switchApplyMode);
* модалка после подбора больше не отправляет жать зелёную кнопку — она
  показывает, что нашлось, и куда идти за заменой;
* автовключение прямого маршрута при обновлении отменено: на MTS+zeroblock
  старых правил не было, а включённый маршрут увёл YouTube из работающего
  туннеля напрямую — и он перестал открываться. Теперь после обновления
  маршрут выключен и включается только явно; аудит не пугает жёлтым, когда
  маршрут выключен осознанно;
* аудит YouTube больше не показывает сырые коды советов: route_enable стал
  понятным «прямой маршрут не подтверждён — пересоберите набор», а когда все
  проверки прошли, но маршрут не подтверждён, строка жёлтая (предупреждение),
  а не красная (ошибка);
* проверка маршрута в nft-исполнении смотрит все адреса домена, а не первый:
  у CDN их несколько, и первый мог не попасть в набор — рабочий маршрут
  считался неподтверждённым;
* найденные стратегии теперь хранятся по цели: при переключении
  YouTube/Discord/Twitch/… показывается свой список, а не результат
  последнего подбора. Если для сервиса ещё не искали — карточка скрыта,
  а не показывает чужие строки.

## [0.19.0] (2026-11-10)

### Прямой маршрут вместо ZeroBlock: списки, nft и честный подбор

Роутер без ZeroBlock — это норма: маршрутизацией занимается какой-нибудь
оркестратор туннеля (mihomo, sing-box, v2rayA, своя nft-сборка), и служба не
должна быть привязана к конкретному названию. Она и не привязана.

**Два исполнения, оба локальные:**

1. **Списковые исключения** — пишем домены в родной список оркестратора,
   который он сам читает. Список не зашит: служба автоопределяет его по
   `/etc/*/spec.json` (там перечислены `domains_file`/`prefixes_file`),
   а если спеки нет — путь и команды перечитывания задаются в UCI
   (`route_list_*`). Домены, а не IP: работают IPv4, IPv6, QUIC и клиенты с
   DoH; перезапуск службы и reload firewall ничего не ломают. Управляемый
   блок помечен маркерами, правки пользователя и банки сохраняются, откат —
   снять галочку.
2. **Любой nft-оркестратор** — наборы `bcw_route4`/`bcw_route6` и правило
   `return` **до** первой маркировки в base-цепочке (а не в начале цепочки).
   Фильтры интерфейсов/адресов оркестратора остаются в силе, IPv6 поддержан.

**Что ещё изменилось:**

* домены маршрута отделены от широких hostlist: `route/youtube.lst` — это
  путь YouTube (youtube.com, googlevideo, ytimg, youtubei, jnn-pa), без
  `google.com` и Gemini. Раньше `youtubei.googleapis.com` вообще не попадал
  в исключения, потому что его hostlist назывался `hl_ytapi`, а не
  `list_hosts_*`;
* резолв для nft-исполнения починен под busybox: разбираются `Address 1:`,
  `Address:` и AAAA, отбрасываются 127.0.0.1/::1; появились IPv6-наборы;
* «сторож» больше не сканирует весь ruleset каждые 8 секунд — проверяет
  только свои цепочки, пересматривает цели раз в 10 минут и не переписывает
  список, если он не изменился;
* маршрут включается только явно: `main.route_enabled` (галочка в карточке
  или `bypass enable`). `init`, hotplug и cron вызывают `bypass_sync sync`
  и не воскрешают выключенное состояние; старая строка `bypass_sync enable`
  в crontab переписывается на `sync` автоматически. Единственное исключение —
  обновление с 0.18.x: там переключателя не было, поэтому его отсутствие в
  конфиге и есть признак обновления — маршрут включается один раз, чтобы
  YouTube не уехал обратно в туннель (на остатки старой версии полагаться
  нельзя: prerm старого пакета успевает удалить её nft-правила и состояние);
* подбор стратегий временно выключает службу, которой принадлежит список
  (её имя берётся из найденной спеки), как раньше sing-box/mihomo: иначе
  замер идёт через туннель и «рабочая» стратегия — это туннель.
  Остановка службы на время подбора больше не снимает исключения;
* `doctor` и карточка в LuCI понимают исполнение: для списков показывают
  «доменов напрямую» и результат проверки, для nft — правила и IP.
  В карточке есть выбор исполнения (авто/список/nft) и кнопка «Проверить
  YouTube», переключение снимает ставший лишним блок/правила;
* `blockcheckw-helper youtube_audit` — одна команда: веб, превью, API,
  googlevideo CDN + проверка маршрута, с подсказкой, что чинить;
* `quic_mode=fake` — не режем UDP/443 глобально, а подмешиваем fake QUIC
  Initial из `quic_initial_www_google_com.bin` перед настоящим (техника
  Flowseal). QUIC остаётся живым, DPI видит «чужой» Initial; если не
  помогло — `quic_mode=reject`, как раньше;
* `netcheck` — дешёвая сетевая классификация в духе dpi-checkers:
  CIDR-whitelist (`max.ru/ya.ru/vk.ru` против обычных сайтов), обрезка
  ответа на ~16 КБ, подмена DNS (локальный резолвер против `1.1.1.1`);
  возвращает `blocking` и подсказку, без внешних API;
* в подбор добавлены эталонные связки RU 2026 (Flowseal, Zapret-Manager) в
  синтаксисе zapret2: `multisplit:pos=1:seqovl=681` с реальным ClientHello
  `www.google.com` и `ip_id=zero`, `hostfakesplit`, `multidisorder` по
  SNI/host/midsld, `fake+tcp_md5`, `fakeddisorder`. Исправлена битая строка
  позиций `pos=1,slectv+1,...`, из-за которой часть прогонов тратилась зря;
* профиль YouTube по умолчанию (свежая установка) сразу собран из этих
  связок с `circular`-переключением, а не из случайных `pos=1,midsld`.

### Обновление

`opkg install --force-overwrite` / `apk add --allow-untrusted` как обычно.
Конфиг `/etc/config/zapret2wizard` — conffile: существующие стратегии не
теряются. Чтобы включить прямой маршрут на уже установленной службе:

```sh
blockcheckw-helper bypass enable     # применить (список или nft — сам определит)
blockcheckw-helper bypass status     # backend, домены, правила, проверка
blockcheckw-helper youtube_audit     # что именно не работает
```

## [0.18.84] (2026-11-10)

### Задержка Shorts: медленный desync именно для API-хоста

Замеры `adb` + `YT.mlplayer` на живом телефоне (OnePlus 15):

| Сценарий | Время до `onPreparing` |
|---|---|
| без обхода | **0.49 с** |
| обход + API `hostfakesplit:host=www.google.com` | **4.29 с** |
| обход + API `hostfakesplit:host=gosuslugi.ru` | **2.20 с** |

То есть задержка не в DNS и не в видео-хостах, а в стратегии desync для `youtubei.googleapis.com`: fake-пакет с SNI `www.google.com` дольше «раскачивает» API-запрос Shorts. Без обхода API на некоторых сетях вообще недоступен (`yti=000`), поэтому просто выключить его нельзя.

* `fix_ytapi` теперь пробует `hostfakesplit:host=gosuslugi.ru` первым — это на ~2 с быстрее при открытии Shorts;
* на домашнем роутере выставлена эта пара: main `multidisorder:pos=1,midsld` + API `hostfakesplit:gosuslugi`, `www=200`, `yti=405`.

## [0.18.83] (2026-11-10)

### Задержка Shorts: медленный DNS видео-хостов и политика QUIC

Замеры на живом RouteRich показали: TCP-обход быстрый (TLS 0.22 с, страница 0.52 с), а вот DNS для уникальных `rr*.googlevideo.com` через `dns-failsafe` занимал **0.9–1.4 с** (сначала ждёт медленный upstream, потом DoH). Несколько таких запросов на один Shorts и дают 3–5 с.

* `optimize_dns`: для `googlevideo.com`, `ytimg.com`, `ggpht.com` добавляется `server=/<dom>/127.0.0.1#5053` (DoH) и кэш dnsmasq 2000; проверено — 60 мс вместо 1.3 с;
* `quic_mode`: пробник QUIC Version Negotiation (`quicprobe.lua`) решает, разрешать UDP/443 или резать его; при reject снимается `icmp_ratelimit`, чтобы падение на TCP было мгновенным;
* обе операции вызываются при старте службы и не трогают DNS, если DoH-прокси не слушает 5053.

## [0.18.82] (2026-11-10)

### Потерянный +x на uci2config (главная причина «стратегия применилась, но не работает»)

На RouteRich 25.12.6 (apk) файл `/usr/share/zapret2wizard/uci2config` установился с режимом `0644`. `cmd_apply` проверял `[ -x ... ]`, молча пропускал пересборку, и движок продолжал работать по старому профилю — при этом в UCI уже была новая стратегия.

* в `build-apk.sh` явный `chmod 755` для uci2config/helper/init.d перед упаковкой;
* в post-install (.apk/.ipk) — повторный chmod;
* `init.d` при старте сам выставляет `+x`, если пакет потерял режим.

Включает исправление 0.18.81 (YTApi для приложения YouTube).

## [0.18.81] (2026-11-10)

### YouTube-приложение: отдельный SNI `youtubei.googleapis.com`

На МТС (AS25513) браузер и ТВ работали, а приложение нет. Причина: приложение ходит в `youtubei.googleapis.com`, и этот SNI блокируется отдельно — обычный профиль для `www.youtube.com` его не спасал.

* добавлена секция `YTApi` со своим hostlist (`youtubei.googleapis.com`) и desync; основной профиль исключает этот хост через `hostlist_exclude`;
* после поиска/применения стратегии для YouTube helper сам подбирает рабочую технику для API (`hostfakesplit:host=www.google.com` или `gosuslugi.ru`), проверяет `youtubei` и `www` и оставляет рабочую;
* ручная команда: `blockcheckw-helper fix_ytapi`.

Проверено на живом роутере: `www.youtube.com` — 200, `youtubei.googleapis.com` — 405 (доступен), приложение после этого открывается.

## [0.18.80] (2026-11-10)

### Ложный «blocked/000» в selftest и нулевая стабильность

В `cmd_test` после JSON проверки печаталась строка метрик. Все вызывающие берут `cmd_test | tail -1` и получали именно её — без `all_ok` и `http_code`. Из-за этого:

* `selftest` показывал «blocked, 000, 0 байт» при реально работающем YouTube;
* `cmd_stability` считала все прогоны неудачными, и служба принимала неверное решение о Circular.

Исправлено: `record_test_metrics` вызывается **до** печати JSON. Проверено на живом RouteRich 25.12.6: `selftest` показывает `получено байт: 873246`, `blockcheckw-helper test` — `optimal` и 200/206.

## [0.18.79] (2026-11-10)

### Восстановление отсутствующих модулей, даже если пакет «уже установлен»

Проверка официального пути вскрыла ещё одну дыру: если пакет `kmod-*` числится в базе, но файл `.ko` отсутствует, `opkg install` отвечает «installed in root is up to date» и ничего не восстанавливает. На живом тесте с удалёнными `nfnetlink_queue.ko`/`nft_queue.ko` это оставляло службу без движков.

* для opkg добавлен `--force-reinstall` (и в локальной попытке, и при установке скачанного пакета);
* для apk — цепочка `apk add --force-overwrite` → `apk fix` → прямое `tar -xzf` пакета в `/`, если файла модуля всё равно нет;
* официальный фид OpenWrt (0.18.78) остаётся резервом, когда в фиде провайдера пакета нет.

Проверено на RouteRich: удалены оба `.ko` → `kmods_install` → `opkg update`, установка `kmod-nfnetlink-queue`/`kmod-nft-queue` с `--force-reinstall` → `NFQ_OK`, `NFTQ_OK`, 3 движка, nft-таблица, YouTube 200.

## [0.18.78] (2026-11-10)

### kmod ставятся автоматически даже если их нет в фиде провайдера

До этого `kmods_install` умел только `apk add`/`opkg install` из настроенных фидов. На RouteRich 25.12.6 (kernel 6.12.112) в фиде не оказалось `kmod-nft-queue` — и установка честно упиралась в «not found».

Теперь есть резервный путь: по данным `/etc/openwrt_release` (`DISTRIB_RELEASE`, `DISTRIB_TARGET`) и `uname -r` helper находит каталог `kmods/<vermagic>` официального фида OpenWrt, скачивает нужные `.apk`/`.ipk` и ставит их с `--allow-untrusted` / `--force-depends`, после чего делает `modprobe`.

Диагностика: `blockcheckw-helper kmods_resolve 25.12.6 mediatek/filogic 6.12.112` — показывает каталог и имена пакетов без установки. Проверено на реальном фиде:

```
https://downloads.openwrt.org/releases/25.12.6/targets/mediatek/filogic/kmods/6.12.112-1-f0a7348f9cb959e1bf4d0447669b031e/
kmod-nft-queue-6.12.112-r1.apk
kmod-nfnetlink-queue-6.12.112-r1.apk
```

Ограничение остаётся одно: если вендор собрал ядро с другим vermagic, официальный модуль не загрузится — тогда в `/tmp/bcw_kmods.log` будет ошибка загрузки, и нужен kmod из фида вендора. Но теперь это видно, а не «not found» без вариантов.

## [0.18.77] (2026-11-10)

### «Служба активна, но правил нет» — устранено; установка kmod больше не вешает UI

На RouteRich 25.12.6 (kernel 6.12.112) повторилась другая грань той же проблемы: движки nfqws2 запущены (nfnetlink_queue подгрузился), а `nft-таблица отсутствует` — в ядре не было `nft_queue`, поэтому `nft -f` не мог применить правило `queue`. Итог: «служба активна», YouTube не работает, а кнопка «Установить модули nfqueue» висела на `apk`/`opkg`.

Что сделано:

* `apply_nft_firewall` сохраняет stderr в `/tmp/bcw_nft_apply.log` и проверяет, что таблица реально создана;
* `start_service` при неудаче **не поднимает движки** и пишет в syslog: `nft: правила не применены: …` — больше нет «активна, но нет правил»;
* `kmods_install` ограничен 90 секундами (watchdog), для apk есть повтор после `apk update`;
* новые команды `kmods_install_bg` (запуск в фоне, лог `/tmp/bcw_kmods.log`) и `kmods_status` (`running`, `nfnetlink_queue`, `nft_queue`, последняя строка лога);
* кнопка «🛠 Установить модули nfqueue» теперь запускает установку в фоне и опрашивает статус с прогрессом до 2 минут, затем перезагружает страницу или показывает причину;
* подсказки doctor подставляют `apk add` на 25.12 и `opkg install` на 24.10.

Проверено на RouteRich (6.6) с удалённым `nft_queue`:

```
start → engines=0 table=0
syslog: nft: правила не применены: table inet zapret2wizard … нет nft_queue
syslog: служба не запущена: nft-таблица не создана
после modprobe: engines=3 table=1, YouTube 200
```

## [0.18.76] (2026-11-10)

### Хотфикс к 0.18.75: не вызывать opkg/apk из postinst

В 0.18.75 postinst вызывал `kmods_install`, а тот — `opkg install`/`apk add` **внутри** уже работающего менеджера пакетов. В лучшем случае это упиралось в его же lock, в худшем — подвешивало установку.

* `kmods_modprobe` — только `modprobe`, вызывается из postinst (.ipk/.apk) и безопасен;
* `kmods_install` — с доустановкой kmod (сначала без `opkg update`, при неудаче один update), вызывается из UI-кнопки и install.sh, где блокировки нет.

Логика проверки и подсказок из 0.18.75 не менялась.

## [0.18.75] (2026-11-10)

### «Нет движка nfqws2 или nftables» на чистом роутере — это отсутствие модулей ядра

С другого роутера (192.168.111.1) пришёл отчёт: подбор падает за 9 секунд, в логе `ERROR: nfqws2 exited immediately (code 1): nfq_unbind_pf(AF_INET): Invalid argument`, selftest показывает 0 движков и 0 nft-таблиц, YouTube `000`, при этом обычный сайт открывается.

Причина: в ядре нет `nfnetlink_queue`. Наш `.ipk`/`.apk`/бандл **не содержит kmod-пакеты** (они привязаны к версии ядра), а на чистом роутере `kmod-nfnetlink-queue` и `kmod-nft-queue` не установлены. Воспроизведено на RouteRich удалением файла модуля: тот же `nfq_unbind_pf(AF_INET): Invalid argument`, и всё возвращается после `modprobe`.

Что сделано:

* `doctor` проверяет `nfnetlink_queue` (через `/proc/net/netfilter/nfnetlink_queue`) и `nft_queue` (пробным правилом `queue` в одноразовой таблице) с подсказками;
* новая команда `blockcheckw-helper kmods_install` — `modprobe`, затем `opkg`/`apk` установка нужных kmod;
* установщики (bundle, ipk postinst, apk post-install, install.sh) вызывают её до запуска службы;
* `init.d` при старте делает `modprobe nfnetlink_queue` и `nft_queue`;
* ошибка подбора теперь точная: «Нет модуля ядра nfnetlink_queue. Установите: opkg install kmod-nfnetlink-queue && modprobe nfnetlink_queue»;
* в UI у критичных проверок показываются подсказки и кнопка «Установить модули nfqueue»;
* `selftest` больше не пишет «служба: работает» при нуле движков (раньше `pgrep -f` ловил обёртки сканера).

Проверено на RouteRich: при удалённом модуле doctor — `модуль nfnetlink_queue FAIL`, подбор — точная ошибка про kmod; после восстановления — `3` движка, YouTube 200, оба модуля OK.

## [0.18.74] (2026-11-09)

### Эволюция: почему падала и что теперь работает

Симптом с экрана: «Ошибка: не удалось сгенерировать кандидатов», в журнале — 12 кандидатов, проверка по 3, тестов 3, и сразу ошибка. Память при этом содержала 68 геномов.

Причина — плавающая ошибка в `evolve.lua`: функция `crossover` вызывала `random_of`, объявленную **ниже** неё. Lua резолвит имя при компиляции, поэтому вызов уходил в глобал `nil`, и генератор падал на первом же кроссовере, где срабатывала мутация (шанс ~1/3 на кроссовер). Чем больше геномов в памяти, тем чаще падение — на 68 геномах и 12 кандидатах это почти гарантированный отказ.

Проверено стресс-тестом на RouteRich: до фикса **20 из 60** запусков `evolve.lua gen` падали с `attempt to call global 'random_of'`, после — **0 из 60**.

Что ещё исправлено, чтобы эволюция была рабочей, а не «иногда запускается»:

* `random_of` объявлена до `crossover`, а сам кроссовер обёрнут в `pcall` — один кривой геном больше не обнуляет поколение;
* helper подсевает в корпус **проверенные стратегии последнего поиска** (до 6) и добавляет их в кандидаты — эволюция не стартует с нуля;
* скан эволюции запускается как обычный: `--auto`, свободная очередь NFQUEUE, изолированный `HOME`, `--timeout 600`;
* ошибка генератора теперь попадает в вывод и `/tmp/bcw_evolve.log` (плюс один автоматический ретрай);
* счётчик «стратегий прошло пробу» понимает и JSON, и текстовый отчёт сканера;
* в панели «Эволюция» появилось короткое пояснение, как и когда её запускать.

Контрольный прогон на RouteRich (`--count 4 --verify 1 --tests 1`):

```
проба (scan), очередь 400 → стратегий прошло пробу: 5
OK 1/1 · 971 КБ · wssize+hostfakesplit+multisplit
память: total 79, learned 1
Применена новая стратегия; служба поднята, 3 движка, YouTube 200
```

До этого полный прогон (`--count 6 --verify 2 --tests 2`) дал два стабильных кандидата 2/2 (873 КБ и 976 КБ), `total 77, learned 2`.

## [0.18.73] (2026-11-09)

### Хотфикс: в 0.18.72 правила обхода туннелей не вставлялись вообще

При добавлении лога ошибок в `bp_sync` переменная `BP_LOG` не была объявлена: `nft insert` перенаправлял stderr в пустой путь и падал с `can't create : nonexistent directory`, а `|| true` скрывал это. Итог — `bypass status` показывал `rules: 0`, и баннер снова был бы прав, но уже по нашей вине.

* `BP_LOG=/tmp/bcw_bypass.log` объявлен рядом с остальными BP-константами;
* проверено на RouteRich: `bypass enable` → `count=6` правил, `bypass status` → `rules: 3`, YouTube 200;
* doctor по-прежнему самовосстанавливает покрытие и показывает «цепочек N из M».

Ставить поверх 0.18.72 обязательно: в ней обход туннелей не применялся.

## [0.18.72] (2026-11-09)

### «Служба не готова к работе» из-за обхода туннелей — ложная тревога и самовосстановление

На другом роутере (MTS, ZeroBlock) после подбора появился красный баннер «Служба не готова к работе» с единственной претензией «обход туннелей: правила не применяются», хотя служба работала, движки были живы, YouTube отдавал 200. Причины:

* правила исключения доменов из туннелей сносятся при reload firewall или при перезапуске ZeroBlock, а doctor успевал прочитать ruleset в этот момент;
* `bp_sync` глотал ошибки `nft insert` (`2>/dev/null || true`), поэтому поломка была невидима;
* UI считал любую проваленную проверку критичной и писал «не готова», хотя реально не хватало лишь исключений из туннеля.

Что сделано:

* doctor перед вердиктом сам запускает `bp_sync` в быстром режиме (`BCW_BP_FAST=1`, без скачивания диапазонов) и проверяет покрытие по каждой цепочке: «цепочек N из M», а не «есть хоть одно правило»;
* ошибки вставки nft-правила пишутся в `/tmp/bcw_bypass.log` и показываются в detail/hint;
* добавлен hotplug-хук `/etc/hotplug.d/firewall/90-zapret2wizard-bypass` — после `reload firewall` правила возвращаются автоматически;
* `bypass enable` поднимает сторож, если тот умер;
* в UI критичными остались только nftables/движки/nft-таблица/конфигурация/служба; обход туннелей — жёлтое замечание «Обход работает, но есть замечания» с кнопкой «Переприменить обход туннелей».

Проверено на RouteRich: правила удалены вручную (`bcw-bypass` → 0), вызов doctor восстановил 3 из 3 цепочек, `bypass status` — `rules: 3`, YouTube 200.

## [0.18.71] (2026-11-09)

### Гайды RouteRich: новый skill и техники из эталонной связки

Изучены три документа RouteRich (`zapret2-finder`, ZeroBlock v0.8.5-r105, Soft Matrix Guide). Добавлен skill **`routerich-guides`**: режимы и опции finder, уровни сканирования, чтение `fixed/broken`, рецепты для 256 МБ; архитектура ZeroBlock, файлы и UCI; совместимость с zapret2 по метке `0x40000000` и `desync_bypass`; полный контракт soft-матриц routing/decision с шаблонами и правилами валидации. Skill `zapret2-desync` дополнен разделом про circular.

Из эталонной 9-стратегийной связки Routerich перенесено то, что реально работает:

* **`nld=2`** — состояние circular ключуется доменом 2-го уровня: у YouTube десятки `*.googlevideo.com`, и без этого каждый хост начинал ротацию заново;
* **`retrans=3`** вместо 2 — одиночная потеря в Wi-Fi больше не считается блокировкой DPI;
* **`--payload` после circular** — оркестратор видит все протоколы и общее состояние хоста, фильтр пейлоада действует только на стратегии;
* до **4 техник** в связке (было 3) с сохранением правила «одна техника на семейство»;
* в корпус подбора добавлено семейство 8: `seqovl_pattern=0x16030300` (перекрытие под валидный TLS-заголовок), `seqovl_pattern=fake_default_tls`, маркеры `seqovl=sniext+1`, `ip_id=rnd|zero`, `hostfakesplit:host=...:tcp_md5:midhost=midsld:disorder_after`, `tcpseg:pos=0,midsld`, `fakeddisorder+ip_autottl`.

На RouteRich расширенный корпус дал **53 стратегии вместо 46** (в отчёте появились 8 строк с `seqovl_pattern`); одиночная 3/3 → circular не включён. Проверено отдельно: `circular:nld=2` и `multidisorder:pos=midsld:seqovl=sniext+1:seqovl_pattern=0x16030300` применяются, `all_ok`, YouTube 200.

## [0.18.70] (2026-11-09)

### Circular: разобрана логика, связка наконец применяется, решение принимает служба

Проверка показала: галочка «Собрать Circular-связку» собирала текст, показывала его в статусе — и **никогда не применяла**. Применялась обычная одиночная стратегия, а поле `circular` служило только для отображения.

Как circular работает на самом деле (zapret-auto.lua):

* состояние живёт на **хост** и хранит номер текущей стратегии между соединениями;
* номер меняется, когда детектор неудач насчитал `fails` событий за `time` секунд;
* неудача — 2+ ретрансмиссии в исходящем направлении, входящий RST или HTTP-редирект DPI;
* circular вызывается на входящих до relative sequence 5556 (для RST и детектора успеха), а `--out-range` должен оставаться широким — по нему считаются ретрансмиссии;
* `reset` отправляет RST ретрансмиттеру, чтобы не ждать десятки секунд.

Что исправлено:

* **связка применяется** через `cmd_apply` и проверяется тестом трафика, а не просто показывается;
* параметры: `circular:fails=2:time=15:retrans=2:reset` — в старом коде стоял `maxtime`, которого circular не знает, поэтому работал дефолт 60 с; ротация занимала минуту;
* состав: 3 техники **разных семейств** из отчёта сканера (порядок — ранг сканера), UDP/STUN-техники исключены из TLS-связки, теги `strategy=N` проставляются по действиям одной стратегии;
* **решение принимает служба**, а не пользователь: после авто-применения одиночной стратегии выполняется 3 независимых проверки трафика. Связка собирается только если одиночная не прошла проверку или стабильна меньше 3/3. Иначе в статус уходит `circular_used: 0` и причина «одиночная стабильна (3/3) — связка не нужна»;
* если связка показала результат хуже одиночной — автоматический откат на одиночную, в статусе `stability_single` / `stability_circular` и причина;
* `--circular force` — принудительный режим для диагностики, `0` — полностью выключить;
* статус больше не объявляет «done 100%», пока жив лок подбора: раньше сторож принимал фазу применения (shell, а не бинарь сканера) за смерть процесса и рисовал пустой результат;
* в окне применения появилась строка «Режим: ⚡ Одиночная / 3/3» или «🔄 Circular, 3 техн. / 3/3».

Проверено на RouteRich:

```
авто:  подбор 46 стратегий → одиночная 3/3 → circular_used=0,
       причина «одиночная стабильна (3/3) — связка не нужна»
force: подбор 45 → связка 3 техник → 3/3, apply_result all_ok,
       в uci лежит --lua-desync=circular:fails=2:time=15:retrans=2:reset, YouTube 200
```

## [0.18.69] (2026-11-09)

### Список найденных стратегий — во всю ширину

В 0.18.65 список вернулся в интерфейс, но рендерился внутрь правой колонки шириной 380px: аргументы переносились на три строки, половина экрана пустовала. Теперь карточка «Найденные рабочие стратегии» живёт в общем потоке под блоком Сканера и занимает всю ширину; у каждой стратегии — своя кнопка «Применить в Zapret2».

Проверено на RouteRich: после подбора из LuCI на странице 43 карточки, у каждой кнопка применения.

## [0.18.68] (2026-11-09)

### Подбор больше не убивает сам себя при авто-применении

Нашлось на живом прогоне: скан находил 27–31 профиль, начинал авто-применение, а в интерфейсе оставалось «ничего не найдено». Причина — `init.d/zapret2wizard`:

* `start_service` вызывает `guard_conflicts` → `kill_orphan_scans`, который бьёт по cmdline `blockcheckw-helper start` и `blockcheckw check`;
* авто-применение само перезапускает службу, то есть запускает `start_service` — и убивает подбор, который это применение и делает;
* заодно удалялся `/var/run/bcw_scan.lock`, из-за чего второй подбор мог стартовать поверх первого.

Теперь `kill_orphan_scans` уважает живой лок подбора: если `/var/run/bcw_scan.lock/pid` жив, осиротевших процессов нет и трогать нечего.

Проверено после исправления:

```
подбор            → done, 100%, scan_found: 27, strategies: 27
авто-применение   → все 27 в статусе, apply_result: all_ok true, http 200
YouTube           → HTTP 200
```

## [0.18.67] (2026-11-09)

### .ipk снова ставится, установка не зависает

* OpenWrt 24.10 публикует `.ipk` как gzip(tar) с `./debian-binary`, `./control.tar.gz`, `./data.tar.gz`. `packaging/build-ipk.sh` собирал классический `ar`, и opkg отвечал `pkg_init_from_file: Malformed package file` — то есть `.ipk` не устанавливался вообще.
* `postinst` и установщики перезапускали службу без ограничения времени: на занятом procd/ubus-lock `init.d restart` залипал, и `opkg install` (а также установка из бандла) висела минутами. Теперь перезапуск ограничен `timeout 20`, а в `install.sh` — с фоновым fallback.
* Фоновых детей в `postinst` нет: они наследовали fd-блокировку opkg, и следующая установка падала с «Could not lock /var/lock/opkg.lock».

Содержимое продукта не менялось относительно 0.18.65/0.18.66.

## [0.18.66] (2026-11-09)

### Сборка: релиз больше не тащит пакеты прошлых версий

В релизе v0.18.65 рядом с новыми файлами лежали `zapret2wizard_0.18.64-…apk` и бандл 0.18.64: `dist/` хранится в репозитории, и воркфлоу загружал всё, что там было. Плюс `.ipk` для opkg в CI не собирался вообще — пользователю opkg-роутера предлагался файл предыдущей версии под текущим тегом.

* `dist/` очищается перед сборкой — в релиз попадают только файлы текущей версии;
* CI собирает `.ipk` штатным `ar` (`packaging/build-ipk.sh`) для всех матричных архитектур;
* старые файлы 0.18.64 убраны из репозитория.

Содержимое продукта не менялось относительно 0.18.65 — это исправление поставки.

## [0.18.65] (2026-11-09)

### «Сканер ничего не находит» — найдена и устранена причина

Подбор находил десятки рабочих профилей (в логе — «Found 44 working strategies»), но в интерфейс уходил ноль. Поток данных рвался в трёх местах:

1. **Кандидаты вырезались регуляркой по несуществующему формату.** Список для авто-применения собирался через `grep '^--'` по JSON-отчёту, где аргументы лежат в поле `"args": "--..."`. Строк, начинающихся с `--`, там нет → `best` всегда пустой → авто-применение не запускалось.
2. **Найденный список затирался.** Внутри блока применения объявлялся `local strats_json="[]"` — та же переменная функции, но уже с пустым значением. К моменту `write_status` в статусе оставалось `"strategies": []`.
3. **Список некуда было выводить.** `resultsCard` со списком стратегий удалялся из DOM (`removeChild`) — счётчик «найдено 44» на странице был, а списка и кнопок «Применить в Zapret2» не было.

### Что сделано

* Кандидаты читаются из JSON (`args`) и из vanilla-отчёта (`... : nfqws2 --...`), по одному на семейство техник (до 3 попыток).
* Список найденных стратегий больше не затирается и всегда попадает в статус.
* Применение идёт через `cmd_apply`: ожидание готовности службы (движки + nft-таблица, до 25 с) и 3 проверки трафика вместо `sleep 10` и одной попытки.
* Если ни одна стратегия не подтвердила трафик — возвращается конфиг, который был до подбора, а в статус пишется честное предупреждение. Непроверенная стратегия больше не выдаётся за рабочую.
* Список стратегий снова виден: карточка «Найденные рабочие стратегии» встроена в блок Сканера.
* LuCI: сбойный ответ RPC больше не выглядит как «подбор завершён, ничего не найдено» (`status: unknown` вместо `idle`).

### Чтобы работало не только на одном роутере

* Очередь NFQUEUE выбирается динамически — первый свободный номер из 400–499; жёсткий `--qnum 400` конфликтовал с чужими движками и «слепил» пробы.
* Подбор запускается с изолированным `$HOME`: «память прошлых запусков» (`~/.config/blockcheckw/config.json` — `domain_list`, `dns`) больше не перебивает параметры, заданные продуктом.
* Резервная копия конфига берётся из реального пакета (`zapret2wizard` или `zapret2`), а не из жёсткого `/etc/config/zapret2`.

### Проверено на RouteRich (OpenWrt 24.10, aarch64)

```
подбор из LuCI      → done, 100%, scan_found: 44, strategies: 44
авто-применение     → hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000
проверка трафика    → all_ok: true, 3/3 эндпоинта
YouTube             → HTTP 200, 975 КБ
повторный подбор    → те же 44, применено и проверено снова
```

## [0.18.35] (2026-11-09)

### Интерфейс снова показывает реальные цифры
* В резервном отчёте info при нулевом количестве доменов grep -c возвращал код 1, и в JSON попадал перевод строки ("domains_count":0\n0). JSON становился невалидным, getZapretInfo() уходил в fallback — страница показывала «остановлен», «0 из 0» и «не настроен».
* getZapretInfo больше не зависит от кода возврата RPC: разбирается первый валидный JSON в stdout.
* README переписан: новые скриншоты (панель, результаты, списки доменов, история, диагностика), актуальные способы установки и таблица проверенных роутеров.

## [0.18.32] (2026-11-09)

### Универсальная установка
* **.apk для OpenWrt 25.x.** Собирается pk mkpkg (apk-tools 3), ставится pk add --allow-untrusted; конфиг со стратегиями сохраняется как conffile. Проверено на Cudy WR3000E (25.12.5): установка, post-install, служба running.
* **preflight.sh** — проверка до установки: прошивка, архитектура, nftables, nfqueue, procd, RAM (≥60 МБ), место (≥3 МБ), curl/wget, apk/opkg, чужие движки DPI. При фатальных проблемах установка останавливается; SKIP_PREFLIGHT=1 — обойти.
* **autosetup** — при первом запуске (нет стратегий) в фоне подбираются YouTube и Discord; прогресс виден в интерфейсе.
* **CI** (.github/workflows/build.yml) — сканер под 6 архитектур и пакеты под них, артефакты и релиз.

## [0.18.29] (2026-11-09)

### Счётчик доменов на минимальных сборках
* Резервный info (без Lua-модуля uci) теперь отдаёт hostlists, поэтому «Доменов под обходом» считается: на Cudy — 735, сервисов 5 из 5, бейдж «активен».
* Проверено headless-браузером: строки сервисов показывают «защищён» и число доменов, переключатели включены.

## [0.18.28] (2026-11-09)

### Интерфейс на минимальных сборках OpenWrt
* info использовал Lua-модуль uci, которого нет на чистом OpenWrt 25.12 с apk. Функция падала молча, интерфейс показывал «0 сервисов», «0 доменов» и «не настроен» при работающей службе.
* Добавлен резервный сборщик отчёта через uci CLI: сервисы, стратегии, домены, версия, статус. Lua-путь остаётся основным там, где модуль есть.

## [0.18.27] (2026-11-09)

### Интерфейс показывает реальный статус
* Бейдж «Zapret2Wizard остановлен» оставался на экране, даже когда служба уже работала: страница брала статус один раз при загрузке. Теперь он обновляется каждые 20 секунд и при возврате на вкладку; при переходе «остановлен → активен» страница перечитывает данные.
* Клик по бейджу запускает службу.
* После подъёма службы счётчики «сервисов включено» и домены перестают показывать нули.

## [0.18.26] (2026-11-09)

### Служба больше не остаётся выключенной после подбора
* Подбор останавливает службу для чистоты проб. Если скан завершался нулём или прерывался (перезагрузка страницы, kill), восстановление могло не сработать — пользователь оставался без обхода, а интерфейс показывал «0 сервисов».
* Добавлен маркер /tmp/bcw_scan_paused: пока он есть, info и 	est поднимают службу сами.
* Фоновый сторож подбора возвращает службу даже при аварийном завершении скана.

## [0.18.25] (2026-11-09)

### Знания zapret2 как скилл
* skills/zapret2-desync/SKILL.md — устройство nfqws2, таблица техник и fooling-опций, позиции, алгоритм выбора стратегии, класс ТСПУ → рекомендация, шесть типовых причин «служба работает, а обхода нет».
* docs/ZAPRET2-KNOWLEDGE.md — краткий справочник со ссылками на manual.md, llms-full.txt и zapret2-guide.
* Из руководства добавлены в пресеты: 	cpseg, akedsplit, hostfakesplit:midhost, st:rstack, syndata:tcp_ts_up, multidisorder с seqovl. Все проверены 
fqws2 --dry-run.
* class теперь печатает класс провайдера и рекомендованное семейство стратегий.

## [0.18.23] (2026-11-09)

### Приёмы из tspu-class-test
* Добавлены в пресеты YouTube и «Свои домены»: multidisorder:pos=sld, чистый ake без нарезки (ake:blob=fake_default_tls:tcp_md5:repeats=6), ake с named-блобом ake_default_tls и ip_autottl, а также комбинация ake + multidisorder на named-блобе.
* Новая команда lockcheckw-helper class — матрица из 9 базовых приёмов: показывает, какие механики пропускает ТСПУ, и восстанавливает прежнюю стратегию после теста.

## [0.18.20] (2026-11-09)

### Обрывки стратегий больше не применяются
* lockcheckw_circular.txt — это один набор аргументов, разбитый на строки. Код брал первые две строки как отдельные стратегии и применял --out-range=-s34228 или --payload=tls_client_hello, после чего обход не работал. Теперь строки склеиваются в одну стратегию.
* В pply добавлена проверка: стратегия без --lua-desync/--new/--filter отклоняется с ошибкой.

## [0.18.19] (2026-11-08)

### Тест замечает обрыв потока
* Если запрошено ≥ 100 КБ, а получено меньше половины — ответ считается обрезанным, стратегия отклоняется. Раньше остановка на 16 КБ проходила как успех.
* Авто-применение перебирает до 10 кандидатов и останавливается на первом с ll_ok: true.

## [0.18.18] (2026-11-08)

### Проверка видит обрезку ответа
* Диапазоны alidation_endpoints подняты с 16 КБ до 256 КБ (0-262143). Раньше запрос ограничивался 16 КБ, поэтому «16-КБ блок» выглядел как успешная загрузка: стратегия считалась рабочей, а страница на самом деле обрезалась.
* На Cudy WR3000E (OpenWrt 25.12.5) после исправлений: YouTube — 874 КБ, Discord — 170 КБ, оба 200.

## [0.18.17] (2026-11-08)

### Почему обход «молчал» и что исправлено
* **Права каталогов.** /etc/zapret2wizard и /etc/zapret2wizard/ipset создавались с правами 700, а 
fqws2 работает от пользователя daemon. Движок падал на ile_open_test: Permission denied, основной экземпляр (очередь 300) не поднимался — служба показывала unning (2/3), трафик шёл мимо десинка. Теперь prepare_environment выставляет 755 на каталоги и 644 на файлы списков/lua/fake.
* **Пробы пересекались со службой.** На время подбора служба останавливается, иначе её собственные правила искажают результаты сканера.
* **Применялась непроверенная стратегия.** Перед применением кандидаты проверяются через lockcheckw check (реальная передача данных); первой применяется стратегия с working: true.

Проверено на роутере Cudy WR3000E (OpenWrt 25.12.5, провайдер Provodov.net): до исправления — unning (2/3), YouTube 000; после — 3 экземпляра, YouTube 200, 874 КБ за 1.9 с.

## [0.18.16] (2026-11-08)

### Недостающие fake-блобы
* Раньше install.sh скачивал только 23 fake-блоба из 56. Если стратегия ссылается на отсутствующий блоб, основной экземпляр 
fqws2 не поднимается: очередь остаётся без обработчика, пакеты проходят мимо десинка — сервис «работает», а обхода нет.
* Теперь список берётся из openwrt/fakes.list (56 файлов), загружается целиком.
* doctor проверяет число запущенных наших экземпляров 
fqws2; selftest дополнительно показывает ошибки lua и отсутствующие блобы.

## [0.18.15] (2026-11-08)

### Совместимость с ускорением потока
* Служба при старте отключает low_offloading и low_offloading_hw в конфиге firewall. При включённом ускорении ядро пропускает установленные потоки мимо nfqueue, и десинк фактически не применяется — обход «молчит», хотя служба запущена.
* doctor и selftest показывают состояние flow offloading.

## [0.18.14] (2026-11-08)

### Честная диагностика
* В шапке появилась кнопка **«🩺 Диагностика»**: открывает отчёт selftest (служба, движки, nft, стратегии, lua/fake, списки, живая проверка сервиса) с кнопкой «Скопировать».
* Исправлено ложное «Ресурс успешно отвечает (HTTP 000)»: код 000 означает отсутствие ответа — теперь показывается красным «Ответа нет, обход не подтверждён».
* Заголовок окна после подбора не обещает успех, если проверка не прошла.

## [0.18.13] (2026-11-08)

### Диагностика и обновление интерфейса
* lockcheckw-helper selftest — компактный отчёт: версия, состояние службы, число движков, nft-таблица, стратегии, lua-модули, fake-блобов, домены и живая проверка выбранного сервиса (статус, HTTP-код, объём).
* После завершения подбора интерфейс перечитывает конфигурацию: строки сервисов и матрица обновляются без перезагрузки страницы.

## [0.18.12] (2026-11-08)

### Права на файлы при установке
* chmod +x для helper и chmod 644 для main.js выполняются сразу после скачивания, а не в конце установки. Раньше при обрыве на main.js скрипт выходил раньше и helper оставался неисполняемым («Permission denied»).
* Перед проверкой размеров права на helper выставляются ещё раз, чтобы doctor был доступен даже при неудачной установке.

## [0.18.11] (2026-11-08)

### Установка
* etch_file сначала использует обычный адрес aw.githubusercontent.com, и только потом пиннинг IP: у ряда провайдеров адреса GitHub недоступны, из-за чего helper и main.js не скачивались, а установка продолжалась молча.
* После скачивания модулей установщик проверяет размер helper (>= 50 КБ) и main.js (>= 100 КБ); при провале печатает ошибку и команды установки автономного бандла, после чего выходит.

## [0.18.10] (2026-11-08)

### Защита от битого обновления
* update проверяет размер и содержимое main.js (не меньше 100 КБ, есть iew.extend), helper (не меньше 50 КБ, шебанг #!/bin/sh) и ersion.json. При неполной загрузке обновление отменяется, прежние файлы остаются рабочими.
* Установщик бандла проверяет размер main.js и отменяется, ничего не изменяя.
* Бандл собирается в формате GNU tar — совместимее с busybox-таром на разных прошивках.

## [0.18.9] (2026-11-08)

### Автономный пакет
* packaging/build.py собирает бандл dist/zapret2wizard-<ver>-<arch>-bundle.tar.gz: внутри LuCI-приложение, helper, сканер lockcheckw, движок 
fqws2, конфиг, init-скрипт, Lua-модули, fake-блобы и списки доменов. Установка без интернета.
* packaging/build-ipk.sh собирает штатный .ipk (GNU ar + conffiles + postinst/prerm).
* Установщик бандла не перетирает существующий /etc/config/zapret2wizard со стратегиями.
* docs/PACKAGING.md — сборка и установка обоих форматов.

## [0.18.8] (2026-11-08)

### Полная сборка с движком
* Бинарники 
fqws2 добавлены в репозиторий (openwrt/engine/nfqws2-<архитектура>): arm64, arm, x86_64, mips, mipsel, mips64, riscv64, ppc. Установка идёт по raw-каналу — он доступен там, где github.com с релизами блокируется.
* install_engine и install.sh сначала пробуют репозиторий, затем архив zapret2 с зеркалами.
* update берёт ersion.json через GitHub API: версия после обновления действительно меняется, повторного предложения того же обновления нет.

## [0.18.7] (2026-11-08)

### Самовосстановление в интерфейсе
* Если служба не готова, в верхней части страницы появляется красный баннер со списком причин (движок 
fqws2, служба, nft-таблица, конфигурация) и кнопкой **«Установить движок nfqws2»**.
* Кнопка запускает install_engine, после успеха страница перезагружается уже с рабочим движком.
* lockcheckw-helper doctor --json — режим только-JSON для интерфейса.

## [0.18.6] (2026-11-08)

### Проверка обновлений
* Версия теперь запрашивается и через GitHub API (Accept: application/vnd.github.raw), который не кэшируется CDN; результат сравнивается с raw-файлом и берётся более свежий. Раньше после релиза проверка могла минутами показывать старую версию.
* Убраны дубли уведомления «установлена последняя версия» (повтор не чаще одного раза в 8 секунд).

## [0.18.5] (2026-11-08)

### Самовосстановление движка
* Новая команда lockcheckw-helper install_engine: скачивает 
fqws2 под архитектуру роутера, кладёт в /usr/bin/nfqws2, создаёт симлинк /opt/zapret2/nfq2/nfqws2 и делает бинарник исполняемым.
* Загрузка с трёх зеркал (GitHub, ghproxy.net, gh-proxy.com), три попытки, проверка размера (не меньше 50 КБ) и запасное извлечение из полного архива, если 	ar --wildcards не сработал.
* Повторный вызов идемпотентен: если движок уже есть, возвращает lready:true.

## [0.18.4] (2026-11-08)

### Списки доменов
* Исправлено: на чистой установке info читал счётчики раньше, чем создавались файлы, поэтому в интерфейсе было «0 доменов» и предупреждения, хотя редактор показывал содержимое. Теперь ensure_hostlists выполняется до чтения данных.
* Полные списки разворачиваются из /usr/share/zapret2wizard/ipset (43/66/10/9/6 доменов), а не минимальные наборы из встроенных значений.

## [0.18.3] (2026-11-08)

### Установка из коробки
* 
fqws2 качается с трёх зеркал (GitHub, ghproxy.net, gh-proxy.com), до трёх попыток на зеркало, с проверкой размера бинарника (не меньше 50 КБ) — раньше при обрыве создавался пустой файл.
* Если ядро так и не установилось, install.sh печатает готовые команды для ручной установки и завершается с ошибкой, а не рапортует об успехе.
* Служба при старте пишет в лог понятную причину и отсылает к lockcheckw-helper doctor.

## [0.18.2] (2026-11-08)

### Диагностика
* Новая команда lockcheckw-helper doctor: проверяет nft, движок 
fqws2, сканер lockcheckw, конфигурацию, число стратегий, состояние службы, nft-таблицу, автозапуск и чужие движки. Печатает список с подсказками и итоговый JSON ("ok":true|false).
* Понятные сообщения об ошибках сканирования: код 6 больше не «Код ошибки 6», а объяснение про отсутствие движка или nftables со ссылкой на doctor.

## [0.18.1] (2026-11-08)

### Совместимость и приоритет
* При старте служба останавливает и отключает конфликтующие zapret2, zapret, zapret-manager, lockcheck — они больше не перехватывают наши очереди после перезагрузки.
* Чужие движки 
fqws/
fqws2 освобождают очередь: свои определяются по пути zapret2wizard в командной строке (через /proc/*/comm, устойчиво к busybox {имя}).
* Новая команда lockcheckw-helper conflicts — отчёт: конфликтующие службы, свои и чужие движки, наличие nft-таблицы, автозапуск.
* install.sh: после установки включает автозапуск (enable), перезапускает службу и печатает отчёт о конфликтах.

## [0.18.0] (2026-11-08)

### Интерфейс
* «Пульт»: полоса состояния (провайдер, тип блокировки, сервисы, домены) и список сервисов строками вместо плиток.
* Переключатель обхода у каждого сервиса — включение и выключение без удаления стратегии.
* Вкладка «Результаты»: матрица «сервис — стратегия — проверка — домены — статус», клик раскрывает код стратегии и действия.
* Вкладка «История»: журнал подбора и проверок.
* Фильтр по тексту в логах службы.
* Редактор списков доменов; свои домены добавляются в «Общие сайты» одной кнопкой.
* Убраны лишние заголовки и рекламные подписи на странице; «Тест стратегии» удалён из списка целей.

### Ядро и служба
* Сканер: HTTPS-проба через ограниченный GET (BodyMode::LimitedTo) вместо HEAD — меньше ложных «рабочих» стратегий.
* Исправлено: служба восстанавливается, если после скана исчезла таблица nft, но процессы nfqws2 остались.
* 	cp16 переориентирован на реальный хост (discord.com) и убран из интерфейса как скрытая техника.
* Новые команды helper: 	oggle (включить/выключить обход) и metrics (метрики проверок и история).

### Сборка и документация
* Кросс-сборка под aarch64 musl через WSL: scripts/wsl-setup.sh, scripts/wsl-build.sh, scripts/wsl-verify.sh.
* docs/BUILD-AARCH64.md — рецепт сборки и установки бинаря на роутер.
* docs/ROUTE-DIRECT.md — прямой маршрут для сервисов, которые обслуживает zapret.

## [0.17.0] (2026-11-08)

### 🌟 All-in-One Autonomous DPI Bypass Suite (Слияние Zapret2 и Zapret2Wizard)

* **Единая автономная служба**: Zapret2 и Zapret2Wizard объединены в одну самодостаточную систему без необходимости установки сторонних пакетов.
* **Автономный init-скрипт `/etc/init.d/zapret2wizard`**: управление жизненным циклом (start/stop/restart/reload), procd-оркестрация многоинстансных процессов (main queue 300, discord_media queue 65300, stun queue 65301) и прямое управление таблицей nftables `table inet zapret2wizard`.
* **Ядро десинхронизации nfqws2**: автоматическая потоковая загрузка и установка предварительно скомпилированного бинарника `nfqws2` для любых процессорных архитектур (`arm64`, `x86_64`, `arm`, `mips`, `mipsel`, `riscv64`, `ppc`).
* **Встроенный пакет Lua-модулей и Fake-пакетов**: перенесены все ключевые библиотеки десинхронизации (`zapret-lib`, `zapret-antidpi`, `zapret-auto`, `zapret-obfs`) и база бинарных фейков (`quic_initial`, `stun`, `tls_clienthello_gosuslugi_ru`, `tls_clienthello_sberbank_ru`, `tls_clienthello_vk_com`, `zero_*.bin`).
* **Полная независимость службы**: zapret2wizard использует собственную конфигурацию `/etc/config/zapret2wizard`, свои списки `/etc/zapret2wizard/ipset/` и собственную nftables таблицу `table inet zapret2wizard`. Остановка или удаление `zapret2` не влияет на работу `zapret2wizard`.


## [0.12.1](https://github.com/rcd27/blockcheckw/compare/v0.12.0...v0.12.1) (2026-10-12)


### Bug Fixes

* **clippy:** цикл из одного элемента - линт stable 1.99 (CI) ([0db1f45](https://github.com/rcd27/blockcheckw/commit/0db1f4514339807c309ab2cee46d76d24cd059f9))
* **nfqws2:** stderr движка на боевом пути перехватывается хвостом ([#95](https://github.com/rcd27/blockcheckw/issues/95)) ([4135ef9](https://github.com/rcd27/blockcheckw/commit/4135ef9bcd195c04596c316372a801704d627300))

## [0.12.0](https://github.com/rcd27/blockcheckw/compare/v0.11.4...v0.12.0) (2026-09-19)


### ⚠ BREAKING CHANGES

* **embedded:** пространства имён ядра задаются ключами, встроенный режим — своим флагом
* **report:** исход прогона — алгебра вместо inconclusive, отчёт версионирован и атомарен

### Features

* **check:** подтверждённые стратегии отдаются потоком, прогресс машиночитаем ([1529c06](https://github.com/rcd27/blockcheckw/commit/1529c06cabba8d3afa8a0398e0398af6057616e2))
* **embedded:** наблюдение отделено от вмешательства, синтаксис args версионирован ([8e7e9ab](https://github.com/rcd27/blockcheckw/commit/8e7e9abdab6cf6a8ddb1c6ace83ad749174a2cb0))
* **embedded:** подборщик умирает вместе с заказчиком и снимает свои остатки при входе ([bc7403d](https://github.com/rcd27/blockcheckw/commit/bc7403d3b52b5333ee9ab7a071a2c25fc894e903))
* **embedded:** пространства имён ядра задаются ключами, встроенный режим — своим флагом ([1e23502](https://github.com/rcd27/blockcheckw/commit/1e235022192b99ef1168a2cb8fd37d0bc2c63677))
* **report:** исход прогона — алгебра вместо inconclusive, отчёт версионирован и атомарен ([f7c8aad](https://github.com/rcd27/blockcheckw/commit/f7c8aad63894671f3e96643c9b26e0a1b98cc7f3))


### Bug Fixes

* **check:** контроль без десинка несёт марку процесса — типом, а не соглашением ([3c8ee82](https://github.com/rcd27/blockcheckw/commit/3c8ee824ca3b7710bc2447cc19c6410468696810))
* **cli:** отказ по раскладке и потолку профиля — до запроса пароля, а не после ([094102b](https://github.com/rcd27/blockcheckw/commit/094102b041cdcbd04f0896af3c4dd2a93e0a0c01))
* **dns:** резолв идёт своим помеченным сокетом, а не внешним curl ([09e48bc](https://github.com/rcd27/blockcheckw/commit/09e48bce0e91d5a1db830aa4e5255fcd012d7250))
* **space:** потолок профиля выводится из полосы соседа, а не совпадает с ней числом ([43c0e42](https://github.com/rcd27/blockcheckw/commit/43c0e42857587a47836fc17a6186254cde8dc647))
* **space:** раскладка марки — по факту машины, план не заезжает в приборную полосу соседа ([9e2e96d](https://github.com/rcd27/blockcheckw/commit/9e2e96d6c34583a128a57dd038b789b15dbe9fb1))
* во встроенном режиме контроль и эталон несут собственную марку процесса ([3f5a001](https://github.com/rcd27/blockcheckw/commit/3f5a001ccb6c2f210ee10846476a4c921475ba54))

## [0.11.4](https://github.com/rcd27/blockcheckw/compare/v0.11.3...v0.11.4) (2026-09-16)


### Features

* **check:** терпение пробы — оператором сроков reflex: тишина 1 с вместо слепых 6 с на запрос ([02ef875](https://github.com/rcd27/blockcheckw/commit/02ef875c12db650f699b02ffaeb4627cc38c104d))


### Bug Fixes

* **test:** скрипт-заглушку nfqws2 пишет отдельный процесс — гонка ETXTBSY с fork соседнего теста ([9cf72f6](https://github.com/rcd27/blockcheckw/commit/9cf72f6b593343b48b4437b8abb8c265d0b3f762))

## [0.11.3](https://github.com/rcd27/blockcheckw/compare/v0.11.2...v0.11.3) (2026-09-15)


### Features

* **check:** итог рабочих стратегий на экран — JSON в терминал не льётся ([8997e30](https://github.com/rcd27/blockcheckw/commit/8997e302b6e634ea72b060c57d5cdaa1921ee70f))


### Bug Fixes

* **check:** working без --reference-via — полноту тела свидетельствует сервер, эталон HTTP снимается по HTTP ([69e7193](https://github.com/rcd27/blockcheckw/commit/69e7193fa6ad4663eb293610f54c0f22648fc826))

## [0.11.2](https://github.com/rcd27/blockcheckw/compare/v0.11.1...v0.11.2) (2026-09-15)


### Bug Fixes

* **nfqws2:** бинарь из nfq2/, а не из binaries/linux-* — самосборка и не-релизные установки не находились ([c03d96f](https://github.com/rcd27/blockcheckw/commit/c03d96fd607e97851a2721affb8c09f804371ea1))


### Performance Improvements

* **nft:** в очередь только первые 10 исходящих пакетов соединения — ct original packets ([881abe1](https://github.com/rcd27/blockcheckw/commit/881abe12259ae8dee22e7f8b60fce51740a283b9))

## [0.11.1](https://github.com/rcd27/blockcheckw/compare/v0.11.0...v0.11.1) (2026-09-12)


### Bug Fixes

* **deps:** пин reflex на 08bc0b4 — AtomicU64 в тестовых часах уносил mips, mipsel и ppc ([ebf597e](https://github.com/rcd27/blockcheckw/commit/ebf597eb6260c865c70408c3f2e33161a45a46c5))

## [0.11.0](https://github.com/rcd27/blockcheckw/compare/v0.10.0...v0.11.0) (2026-09-12)


### ⚠ BREAKING CHANGES

* **check:** --passes больше не игнорируется, а реально повторяет байтовую ось (M раз вместо одного). --probe-path сменил умолчание с /robots.txt на / (байтовая ось, главная). Появился новый флаг --identity-path (умолчание /robots.txt, ось подлинности). working в JSON больше не проекция круга судеб, а частота полной доставки == M/M. У VerifiedStrategy/CheckedStrategy новое поле median_share.
* **check:** смысл поля `working` изменился. Было «круг сузился ровно до Good», стало «канал прошёл и не опровергнут». Стратегия, чья подлинность не установлена из-за отсутствия эталона, теперь считается рабочей, а не отбрасывается. проба ходит не в корень домена, а в `/robots.txt` (меняется флагом `--probe-path`). Отчёты, сравниваемые с прежними, меряют другой объект. `--take N` сменил смысл вместе с `working` — останавливает поиск после N прошедших. На линии без эталона он прежде не мог сработать вовсе.
* **check:** `check` судит судьбу цели, а не факт прихода байтов. 1. Стратегия, у которой стояла галочка, может её потерять — если приводила цель    к `Mirage` (блок-страница, заглушка CDN) или `Trap`. Это исправление, а    выглядит как регрессия. 2. Порядок выдачи меняется: судьба вместо длины строки аргументов. Простота    понижена до тай-брейкера. 3. `--passes` игнорируется (флаг оставлен с предупреждением: у людей есть    скрипты). Голосовать 3-из-3 было по чему, пока вердикт был булев. 4. `working` перестало быть основанием и стало производным от судьбы:    `working = (fate == Good)`. Поле сохранено — по нему работает пайп    `universal → check`. 5. Появился третий исход вместо двух: «не наблюдали». Потребитель JSON, читающий    `working` как булево, увидит `false` — и это неверно; рядом стоит    `observed: "Unobserved"`, и читать надо его. 6. `check` идёт дольше: разговоры длинные, а не один GET.
* **check:** --passes устарел — голосовать по булеву больше не по чему
* **verdict:** check ранжирует по судьбе цели, а не по длине аргументов

### Features

* **check:** --passes устарел — голосовать по булеву больше не по чему ([1857fa7](https://github.com/rcd27/blockcheckw/commit/1857fa7b5400b032312b8fd4334b6a4daad57cb7))
* **check:** мера байтов вместо одной пробы — две оси, M повторов ([abfbade](https://github.com/rcd27/blockcheckw/commit/abfbade4288f3ce98fca03da959b9223d73b33d0))
* **diagnostics:** причина провала пробы с фазой, на которой он случился ([3b39eec](https://github.com/rcd27/blockcheckw/commit/3b39eec3a91dac5d53ce794f8829c225534e9221))
* **verdict:** check ранжирует по судьбе цели, а не по длине аргументов ([89c7d94](https://github.com/rcd27/blockcheckw/commit/89c7d94c61be584c162e5be91c8395b7cc61ca3a))
* **verdict:** контроль без десинка и темп сервировки в отчёте check ([77f50a1](https://github.com/rcd27/blockcheckw/commit/77f50a1e0bfc003600cca8d8f6f7eb6050506304))
* **verdict:** просадка канала прибором вместо эвристики 16КБ ([da9fbcb](https://github.com/rcd27/blockcheckw/commit/da9fbcb3e065e6831fb68f3dfdd8d9337e66f870))
* **verdict:** словарь судьбы цели из парка reflex ([38e1c21](https://github.com/rcd27/blockcheckw/commit/38e1c2160af58fe815dd19da8e179860a2b5aae5))
* **verdict:** сокет отличает молчание цели от нашего нетерпения ([e0df328](https://github.com/rcd27/blockcheckw/commit/e0df328fce819b87fb1c4884c21d83413c9413ca))
* **verdict:** сужение круга судеб активной пробой ([f400837](https://github.com/rcd27/blockcheckw/commit/f4008372e76e6702ed22dd484c7c8fe495db6771))
* **verdict:** эталон ответа через чистый egress для отделения Mirage ([8a36b1c](https://github.com/rcd27/blockcheckw/commit/8a36b1cc84654e934e5ad8dc8bd3dce7f33accbb))


### Bug Fixes

* **check:** вердикт о канале отделён от вердикта о подлинности ([8c3e460](https://github.com/rcd27/blockcheckw/commit/8c3e4605dca20a35f85ef94a3078d412880ffbf9))
* **check:** рабочая стратегия не может отсутствовать в выдаче ([f5dd02a](https://github.com/rcd27/blockcheckw/commit/f5dd02aaf7d463b8b4bd7a67063ff351572dad90))
* **check:** труба от сокета до экрана подключена до конца ([9737913](https://github.com/rcd27/blockcheckw/commit/97379138c2ed54aca500422bd2bc9f653a610387))

## [0.10.0](https://github.com/rcd27/blockcheckw/compare/v0.9.5...v0.10.0) (2026-09-07)


### ⚠ BREAKING CHANGES

* **performance:** требуется nfqws2 >= v1.0.5 (zapret2 8b50962). Старая сборка не понимает --filter-mark, преflight отказывает с кодом 6.

### Features

* **performance:** один инстанс nfqws2 с профилями вместо процесса на стратегию ([3df1f68](https://github.com/rcd27/blockcheckw/commit/3df1f68c7a5fa6fc4f229d7ae15499433bb7bbbc))

## [0.9.5](https://github.com/rcd27/blockcheckw/compare/v0.9.4...v0.9.5) (2026-09-05)


### Bug Fixes

* **environment:** снос чужих таблиц и рулсетов FIXES [#66](https://github.com/rcd27/blockcheckw/issues/66) ([d9692e3](https://github.com/rcd27/blockcheckw/commit/d9692e328cd0844108f38d57860c02bf8fae4654))

## [0.9.4](https://github.com/rcd27/blockcheckw/compare/v0.9.3...v0.9.4) (2026-08-23)


### Bug Fixes

* **cleanup:** восстановлено сетевое состояние при повторном Ctrl+C ([#82](https://github.com/rcd27/blockcheckw/issues/82)) ([4caabb7](https://github.com/rcd27/blockcheckw/commit/4caabb77121e967d8214f761101e96f51a482c46))
* **compat:** исправлен поиск nfqws2 через BusyBox pgrep ([#77](https://github.com/rcd27/blockcheckw/issues/77)) ([52bef70](https://github.com/rcd27/blockcheckw/commit/52bef70acd3a208e6555c1aee34ce6e219715191))
* **installer:** добавлена совместимая с BusyBox проверка SHA256 ([#84](https://github.com/rcd27/blockcheckw/issues/84)) ([6eb1d92](https://github.com/rcd27/blockcheckw/commit/6eb1d92ad8916606ddd6f618cd38c39099c1d25c))
* **installer:** исправлен выбор MIPS-архитектуры ([#83](https://github.com/rcd27/blockcheckw/issues/83)) ([dc16c60](https://github.com/rcd27/blockcheckw/commit/dc16c6064e236424e45fbc64ef74681f01c3cfc6))
* **report:** унифицирован формат timestamp в check ([#79](https://github.com/rcd27/blockcheckw/issues/79)) ([b4208a1](https://github.com/rcd27/blockcheckw/commit/b4208a16ca9c7b96de2e8fe54fc98aba9846fea9))
* **system:** сохранено значение tcp_tw_reuse ([#81](https://github.com/rcd27/blockcheckw/issues/81)) ([9add2d4](https://github.com/rcd27/blockcheckw/commit/9add2d4970e3308ddf4cb454b0753d68ca67d9a5))
* **upgrade:** добавлено обновление через POSIX sh ([#78](https://github.com/rcd27/blockcheckw/issues/78)) ([2633467](https://github.com/rcd27/blockcheckw/commit/263346709ebcda408f746d627c80c9f0e25b7fc7))


### Performance Improvements

* **dns:** исключены повторные запуски отсутствующего getent ([#80](https://github.com/rcd27/blockcheckw/issues/80)) ([9a74f94](https://github.com/rcd27/blockcheckw/commit/9a74f949a02724fc1d0eef09d583b6296e3d47d5))

## [0.9.3](https://github.com/rcd27/blockcheckw/compare/v0.9.2...v0.9.3) (2026-08-22)


### Bug Fixes

* **config:** добавлены проверки архитектур, FIXES [#66](https://github.com/rcd27/blockcheckw/issues/66) ([168ef31](https://github.com/rcd27/blockcheckw/commit/168ef312d1dc31d2b6f8c17a0629429b3a404733))
* **config:** нэйминг для `bcw` правил, исключающий конфликты ([6ef57dc](https://github.com/rcd27/blockcheckw/commit/6ef57dc6c8c926f52d8dba29f52ea52cd068e7a7))
* **config:** проверки на конфликтующие nft правила ([482d46d](https://github.com/rcd27/blockcheckw/commit/482d46d83d48c55c9caf3e4d6769d1190a509e20))

## [0.9.2](https://github.com/rcd27/blockcheckw/compare/v0.9.1...v0.9.2) (2026-07-12)


### Bug Fixes

* завершать nfqws2 при прерывании через Ctrl+C ([#62](https://github.com/rcd27/blockcheckw/issues/62)) ([5fcd746](https://github.com/rcd27/blockcheckw/commit/5fcd746bc0e7153dad7b6001d066a38fa3a7ef26))

## [0.9.1](https://github.com/rcd27/blockcheckw/compare/v0.9.0...v0.9.1) (2026-07-10)


### Features

* dev-контейнер для e2e (bcw + zapret2) ([60bd91d](https://github.com/rcd27/blockcheckw/commit/60bd91d01a98676a710761b14b58d50a7d135473))


### Bug Fixes

* baseline HTTPS проверяет передачу данных, а не только хендшейк ([#60](https://github.com/rcd27/blockcheckw/issues/60)) ([1837357](https://github.com/rcd27/blockcheckw/commit/18373573c3f8d55bdc1feb79cf8964d3560bab6e))
* baseline пишет «DPI data limit» вместо timeout при троттлинге ([#60](https://github.com/rcd27/blockcheckw/issues/60)) ([d0e5e8a](https://github.com/rcd27/blockcheckw/commit/d0e5e8af9d0a46d7de9b06b3abf1da13c3f3c55a))

## [0.9.0](https://github.com/rcd27/blockcheckw/compare/v0.8.10...v0.9.0) (2026-06-27)


### ⚠ BREAKING CHANGES

* **scan:** BlockType переименован Available→NotBlocked и Dead→HostDead. Команда `status` теперь выдаёт block_type "not_blocked" (было "available") и UI-текст "not blocked"/"host dead". Парсеры status-JSON, ждущие "available", сломаются. ScanReport получил поля block_type и dns_spoofed (аддитивно).

### Features

* **scan:** block_type + dns_spoofed в ScanReport — сетевой вердикт блокировки ([7060ca5](https://github.com/rcd27/blockcheckw/commit/7060ca5165067ffd392a0b55d0b0bc5593c38fad))

## [0.8.10](https://github.com/rcd27/blockcheckw/compare/v0.8.9...v0.8.10) (2026-06-11)


### Features

* --no-conflict-cleanup — embedded-режим, чужие nft-таблицы/nfqws2 не трогать ([7cfacf3](https://github.com/rcd27/blockcheckw/commit/7cfacf3228926c20b938889333b712ea5458275c))


### Bug Fixes

* восстановить сборку main — проброс blocked в write_scan_reports ([#49](https://github.com/rcd27/blockcheckw/issues/49)) ([87e1aff](https://github.com/rcd27/blockcheckw/commit/87e1aff6b3ba802ba70731422788a4dbc01dd504))
* сборка main — проброс blocked в write_scan_reports ([#49](https://github.com/rcd27/blockcheckw/issues/49)) ([8376984](https://github.com/rcd27/blockcheckw/commit/8376984fd0741bd708d8998bcd8b39484a0c07e4))

## [0.8.9](https://github.com/rcd27/blockcheckw/compare/v0.8.8...v0.8.9) (2026-06-08)


### Bug Fixes

* **check:** warn что --workers не влияет на check — последовательная верификация by design ([#33](https://github.com/rcd27/blockcheckw/issues/33)) ([aae465e](https://github.com/rcd27/blockcheckw/commit/aae465e9d457912a469cb2d71aa086acf3f74b68))
* **check:** which ищет по $PATH сам — на busybox/OpenWrt внешней which нет ([#44](https://github.com/rcd27/blockcheckw/issues/44)) ([567cdae](https://github.com/rcd27/blockcheckw/commit/567cdaebe8374db78e4b4f3194afeb4eee9230fd))
* **scan:** не терять стратегии при Ctrl+C/таймауте — sink + snapshot в отчёт ([#41](https://github.com/rcd27/blockcheckw/issues/41), [#2](https://github.com/rcd27/blockcheckw/issues/2)) ([d1f9e94](https://github.com/rcd27/blockcheckw/commit/d1f9e94c2fc2af0f856e74878f7fadbc2cb8563e))
* which/$PATH ([#44](https://github.com/rcd27/blockcheckw/issues/44)), resilience скана ([#41](https://github.com/rcd27/blockcheckw/issues/41),[#2](https://github.com/rcd27/blockcheckw/issues/2)), --workers warn ([#33](https://github.com/rcd27/blockcheckw/issues/33)) + node24 actions ([4817671](https://github.com/rcd27/blockcheckw/commit/4817671179c4364cd944bd768bda6d4f02690805))

## [0.8.8](https://github.com/rcd27/blockcheckw/compare/v0.8.7...v0.8.8) (2026-05-27)


### Bug Fixes

* **build:** OTEL за опциональной feature otel — чинит release под -Zbuild-std (tonic/tower не тянутся на mips/ppc/riscv) ([e94b10e](https://github.com/rcd27/blockcheckw/commit/e94b10e8dc3c9b19d4c31dec8a75f67c66742b72))

## [0.8.7](https://github.com/rcd27/blockcheckw/compare/v0.8.6...v0.8.7) (2026-05-26)


### Features

* layered tracing init (stderr-fmt + OTLP env-gated) ([68332fe](https://github.com/rcd27/blockcheckw/commit/68332fea0d9ada925e483cad3cc70a3b6a4dcb8e))
* span'ы bcw.check + bcw.check.strategy (status/reason) ([ea5c216](https://github.com/rcd27/blockcheckw/commit/ea5c21675dd3eae79041ec805150d27aae7e8a0d))
* span'ы bcw.scan / bcw.baseline / bcw.scan.protocol с исходами ([308b539](https://github.com/rcd27/blockcheckw/commit/308b539f20c60d63d2733a45ce17e805b9b90172))
* tracing_otel — OTLP init (env-gated) + parent из TRACEPARENT ([5bb821c](https://github.com/rcd27/blockcheckw/commit/5bb821cce6896baf2a92919b1c82c870739e0bb3))
* корневой span bcw.root под TRACEPARENT демона ([5617494](https://github.com/rcd27/blockcheckw/commit/56174945d7aca4409b21b48d0597b5e5f7b56309))


### Bug Fixes

* **clippy:** sort_by → sort_by_key(Reverse) — unnecessary_sort_by ([26f8c00](https://github.com/rcd27/blockcheckw/commit/26f8c00ce5491d6dc1aac08913eca3107b4d2834))
* **clippy:** sort_by → sort_by_key(Reverse) — unnecessary_sort_by ([ee76900](https://github.com/rcd27/blockcheckw/commit/ee769005aa3c59b03a90b2260818bd7f54cfc4ee))
* code-review — graceful OTLP, единый стежок, found на early-return ([70c8e38](https://github.com/rcd27/blockcheckw/commit/70c8e381fa15246e938c36a21b891df57fbc35b5))
* force_flush OTLP-буфера до выхода blockcheckw ([69665f4](https://github.com/rcd27/blockcheckw/commit/69665f4bfb46a7d774e6dc982e13825106c99837))
* единый trace в standalone — conditional set_parent от env ([d2451ac](https://github.com/rcd27/blockcheckw/commit/d2451ac8df895a5716d4d649a10d70052d2a1ba5))
* форс blockcheckw=info в EnvFilter — span'ы не зависят от RUST_LOG демона ([08189aa](https://github.com/rcd27/blockcheckw/commit/08189aa79b5d9c8ed0f1736296875720e4a62f02))

## [0.8.6](https://github.com/rcd27/blockcheckw/compare/v0.8.5...v0.8.6) (2026-04-04)


### Features

* **via:** обработка --via флага теперь включает в себя http+socks5 IPV4 ([df13615](https://github.com/rcd27/blockcheckw/commit/df13615e04d4455dfe70e35684aa01b7e4a4ee1a))

## [0.8.5](https://github.com/rcd27/blockcheckw/compare/v0.8.4...v0.8.5) (2026-03-31)


### Features

* **status:** добавлен --via ([6c4fe36](https://github.com/rcd27/blockcheckw/commit/6c4fe364ba4cc05f43e98d14b850553625649501))
* **status:** переработан UI ([a803ea6](https://github.com/rcd27/blockcheckw/commit/a803ea69cee790bd771054219377c6cb77b8a567))

## [0.8.4](https://github.com/rcd27/blockcheckw/compare/v0.8.3...v0.8.4) (2026-03-29)


### Bug Fixes

* **benchmark:** невернеая рекомендация по количеству воркеров ([0cba1d0](https://github.com/rcd27/blockcheckw/commit/0cba1d06e63d4a4df53b7fe75b66174097db8479)), closes [#27](https://github.com/rcd27/blockcheckw/issues/27)
* **core:** обработка SIGTERM ([a8240e3](https://github.com/rcd27/blockcheckw/commit/a8240e3affeb480d63aee35fdd523f0ef47c23d6))

## [0.8.3](https://github.com/rcd27/blockcheckw/compare/v0.8.2...v0.8.3) (2026-03-27)


### Features

* **versioning:** --upgrade для скачивания новой версии ([bd401ff](https://github.com/rcd27/blockcheckw/commit/bd401ff731eb891f6b3043c85e3218e98ed269b6))

## [0.8.2](https://github.com/rcd27/blockcheckw/compare/v0.8.1...v0.8.2) (2026-03-26)


### Features

* **status:** диагностика доступности доменов (SNI/IP/DNS) ([4c17cb1](https://github.com/rcd27/blockcheckw/commit/4c17cb1fb8ee9483e22175e165f02a421c7770ff))

## [0.8.1](https://github.com/rcd27/blockcheckw/compare/v0.8.0...v0.8.1) (2026-03-26)


### Bug Fixes

* **check:** проверка на 16+ КБ при прогоне стратегий ([706c7e4](https://github.com/rcd27/blockcheckw/commit/706c7e452557c8e663f5fdcc32039410da3d583e)), closes [#19](https://github.com/rcd27/blockcheckw/issues/19)

## [0.8.0](https://github.com/rcd27/blockcheckw/compare/v0.7.1...v0.8.0) (2026-03-26)


### ⚠ BREAKING CHANGES

* **ux:** pipe/TTL режим для всего приложения
* **universal:** новый брут-форс для N доменов
* **check:** радикальное упрощение фичи. Без сканов. early-exit
* **ux:** отказ от интерпретации/ранжирования стратегий
* авто-определение `nobody uid/gid`, убран хардкод
* panic hook без timeout мог уводить роутеры в reboot
* **nfqws2:** killall nfqws2 заменён на sertvice stop/start (systemd / init.d), fallback без сервиса + gracefull exit с восстановлением
* **check:** добавлен entry-point в приложение, проверка vanilla списков "рабочих" стратегий на предмет РЕАЛЬНОЙ передачи данных

### Features

* **check:** добавлен entry-point в приложение, проверка vanilla списков "рабочих" стратегий на предмет РЕАЛЬНОЙ передачи данных ([9c877da](https://github.com/rcd27/blockcheckw/commit/9c877da8352caaaba5c58fb12a5982be5ff38968))
* **check:** радикальное упрощение фичи. Без сканов. early-exit ([a9dd5ab](https://github.com/rcd27/blockcheckw/commit/a9dd5ab7344aa7e1744eb5dd7058b7342c649f0b))
* **completions:** добавление автокомплит зависимостей ([b696430](https://github.com/rcd27/blockcheckw/commit/b69643083fc663588f67458234cbcbfb160c80be))
* **completions:** реализация CLI completions ([84732e0](https://github.com/rcd27/blockcheckw/commit/84732e076a47a8b75f7c3759974973bca826d0a2))
* **completions:** увеличено кол-во портов для воркера ([0969b45](https://github.com/rcd27/blockcheckw/commit/0969b45dae774f8c9f2fd1a58af333b15fe9209e))
* **completions:** цветная схема для completeioins ([f0b5be9](https://github.com/rcd27/blockcheckw/commit/f0b5be999bbeb9ed6fa5709895aa9b2bc09847fd))
* data-transfer проверка на реальную передачу данных, а не просто HANDSHAKE ([c1cca73](https://github.com/rcd27/blockcheckw/commit/c1cca73f5de41d050e74937fcc6e941d307098bc))
* **docs:** QUICKSTART.md, версия утилиты ([efaad40](https://github.com/rcd27/blockcheckw/commit/efaad40420835e9a19b15d09a4e7fc512fae0b58))
* **error-prone:** валидация CLI аргументов ([f9fd623](https://github.com/rcd27/blockcheckw/commit/f9fd623c1bbce0d81724d7fa6e579733117b073a))
* **error-prone:** проверка жизни nfqws2 при старте, если упал, то отображаем это соответственно, без магических sleep(100) ([c04ea7c](https://github.com/rcd27/blockcheckw/commit/c04ea7caec73a69fdbede83afeac24189ad4c655))
* **error-prone:** проверка на наличие запущенного процесса `blockcheckw` ([0e43a7a](https://github.com/rcd27/blockcheckw/commit/0e43a7a3c7c3084884f7756de27926086501ceb1))
* **nfqws2:** killall nfqws2 заменён на sertvice stop/start (systemd / init.d), fallback без сервиса + gracefull exit с восстановлением ([55647e0](https://github.com/rcd27/blockcheckw/commit/55647e0c3eff847d5c17fe82f2ef4e697bf0bf7d))
* **proxy:** глобальный флаг --via: возможность сканирования через прокси ([9bab176](https://github.com/rcd27/blockcheckw/commit/9bab1764226c976536f04e063f8aa30a986d0de6))
* **report:** blockcheckw_report.txt по окончании прогона ([d2b260c](https://github.com/rcd27/blockcheckw/commit/d2b260cd205e1c7a159bd2e365f6eb6cff1a73cb))
* **test:** тестовый режим прогона blockcheckw ([c643c83](https://github.com/rcd27/blockcheckw/commit/c643c83c2de245405a8cba43d783c04e515725a1))
* **ux:** check_prerequisites на наличие необходимого окружения ([e9a7c07](https://github.com/rcd27/blockcheckw/commit/e9a7c07bd103f0ae760b16f2135ac33ca8f243e2))
* **ux:** pipe/TTL режим для всего приложения ([3a38d58](https://github.com/rcd27/blockcheckw/commit/3a38d58fda236473f3b3e294a2a24cd332486e17))
* **ux:** второй прогон, правки по UI ([46f6e0e](https://github.com/rcd27/blockcheckw/commit/46f6e0eed8f8ce8c3e4b2a280d81c6bbd6ef65ba))
* **ux:** добавлена обработка повторного CTRL+C для force quit ([d4e907c](https://github.com/rcd27/blockcheckw/commit/d4e907c26f25222a00c82cfd60aefe309b667225))
* **ux:** путь обывателя + правки - улучшение UX ([df83bbb](https://github.com/rcd27/blockcheckw/commit/df83bbb412eacf31f0693878c45f350ebfcc6664))
* **ux:** сохранение/восстановление nft таблиц между прогонами blockcheckw ([370aacf](https://github.com/rcd27/blockcheckw/commit/370aacf3df32a25391e60da30184f3762b97fd86))


### Bug Fixes

* **build:** недостающие файлы ([97ee04d](https://github.com/rcd27/blockcheckw/commit/97ee04d4c6dbf30994e927750b8f921e37582933))
* **check:** немного свой пайплайн для CHECK, отличающийся от SCAN ([0122d9d](https://github.com/rcd27/blockcheckw/commit/0122d9d109e35df2b64509d590de3c4d5f7356dd))
* **ci-cd:** локальная проверка CI ([21a3856](https://github.com/rcd27/blockcheckw/commit/21a385673a4d9e2f5de8ef05450e35e046f66fa5))
* **ci-cd:** прикрепление бинарей к релизу ([0f39318](https://github.com/rcd27/blockcheckw/commit/0f393184d4096518fde3f44c54b93c0167014445))
* **ci-cd:** прогон e2e в контейнере на CI ([7cbc718](https://github.com/rcd27/blockcheckw/commit/7cbc7182bdc70495cb6c06d85372baf8234461f5))
* **completions:** определение BusyBox + автоустановка completions в install.sh ([3a12f3e](https://github.com/rcd27/blockcheckw/commit/3a12f3ea4d3fab97b380b265d0734720b5dc0ac6))
* **core:** дублирование RegEx вызовов ([0dfc1fb](https://github.com/rcd27/blockcheckw/commit/0dfc1fb499c671122debe97a38214a151b1e41e5))
* **core:** обработка "неудачного" setrlimit, chowm ([4a914cc](https://github.com/rcd27/blockcheckw/commit/4a914cc4dbe9c77b8f0dafc4f7f8aca2ee01cf83))
* **dns:** кэширование DNS ([9c8bfa4](https://github.com/rcd27/blockcheckw/commit/9c8bfa4ebf5445669ce5f3c761417468113889bd))
* **docs:** правки QUICKSTART и READMDE ([a6682bb](https://github.com/rcd27/blockcheckw/commit/a6682bb96cb6215bb6863290f506f715d2c581dd))
* **docs:** разделение readme и quickstart ([df9f568](https://github.com/rcd27/blockcheckw/commit/df9f5689418e4543d288a5fc80fa5140ba1cf986))
* **e2e:** интеграционный тест в контейнере ([5b7bd48](https://github.com/rcd27/blockcheckw/commit/5b7bd48a547d97d442ed6912d71b3bd5c1803b32))
* **fp:** вынос сайд-эффекта ([fa9374b](https://github.com/rcd27/blockcheckw/commit/fa9374b259a82132e788f0c0c00e67a0eaaf1b5e))
* **multiplatform:** AtomicU64 -&gt; AtomicUSize для поддержки 32-битных платформ ([c86204f](https://github.com/rcd27/blockcheckw/commit/c86204f450e3092bea6845f8e1a34ddcf77e3c4c))
* panic hook без timeout мог уводить роутеры в reboot ([a1f98f5](https://github.com/rcd27/blockcheckw/commit/a1f98f58485c3ab82e1e4687d181256bc354c7d8))
* **performance:** ненужные копирования строк между воркерами ([a0ad7d9](https://github.com/rcd27/blockcheckw/commit/a0ad7d9b1c22c3fed2a54f5bd43c3cea62ce30dc))
* **pipe:** отчёты - до падения ([3844654](https://github.com/rcd27/blockcheckw/commit/3844654df10e6b076441ad450098311942a68a4a))
* **ranking:** переделана система ранжирования, теперь производительность + простота ([57f6e4a](https://github.com/rcd27/blockcheckw/commit/57f6e4a999d9fa4c39898abc7d1e41049068fda6))
* **review:** праввки по ревью: убраны unsafe и unwrap везде, где можно ([57345f6](https://github.com/rcd27/blockcheckw/commit/57345f680ac16bdfcfdca85cdaba383c39b04deb))
* **scan:** verify и data-scan убраны из pipeline, как ломающие нахождение стратегий: TIME_WAIT на порту приводил к false negative ([7ac478e](https://github.com/rcd27/blockcheckw/commit/7ac478ee89054a2dd8293abb8bcab6043eae8f92))
* **scan:** форматированный отчёт после SCAN ([09d5735](https://github.com/rcd27/blockcheckw/commit/09d573599c1524066f7c86e4b6f4f6d0679fcfd1))
* **strategies:** оптимизация генерации стратегий, приведение к vanilla-style ([868fe6b](https://github.com/rcd27/blockcheckw/commit/868fe6b6e3dd27d9257e5f86416ca05e59e09442))
* **strategy:** генерация стратегий tls12 1:1 с ваниллой ([e776fb8](https://github.com/rcd27/blockcheckw/commit/e776fb8be4421ba767a359c0f2d71748278a6c08))
* **ui:** более информативный progress-bar ([0ea9a80](https://github.com/rcd27/blockcheckw/commit/0ea9a809bb9037aeee9f2d39069c30d4f7c81e77))
* **universal:** новый брут-форс для N доменов ([18f0267](https://github.com/rcd27/blockcheckw/commit/18f02678b191d0f35c08ce4bf55e83fb3c19cb82))
* **ux:** ещё одна попытка написать ранжирование для страт, но это туфта ([c61e6f8](https://github.com/rcd27/blockcheckw/commit/c61e6f8f36c28d5cba739aab4d0dd8dbc0d9640c))
* **ux:** отказ от интерпретации/ранжирования стратегий ([11eb4d9](https://github.com/rcd27/blockcheckw/commit/11eb4d92162f5b139bb81be462018fdb55a4ffd5))
* **zapret2:** перезапуск сервиса при panic! ([9e92b56](https://github.com/rcd27/blockcheckw/commit/9e92b56744f616acf0e0d19fe00dd3c7cb0bf997))
* авто-определение `nobody uid/gid`, убран хардкод ([d8daf8d](https://github.com/rcd27/blockcheckw/commit/d8daf8d21655d4ddf91bde16c65ce607bd70e1de))

## [0.7.1](https://github.com/rcd27/blockcheckw/compare/v0.7.0...v0.7.1) (2026-03-25)


### Features

* **proxy:** глобальный флаг --via: возможность сканирования через прокси ([9bab176](https://github.com/rcd27/blockcheckw/commit/9bab1764226c976536f04e063f8aa30a986d0de6))


### Bug Fixes

* **ci-cd:** прогон e2e в контейнере на CI ([7cbc718](https://github.com/rcd27/blockcheckw/commit/7cbc7182bdc70495cb6c06d85372baf8234461f5))
* **completions:** определение BusyBox + автоустановка completions в install.sh ([3a12f3e](https://github.com/rcd27/blockcheckw/commit/3a12f3ea4d3fab97b380b265d0734720b5dc0ac6))
* **pipe:** отчёты - до падения ([3844654](https://github.com/rcd27/blockcheckw/commit/3844654df10e6b076441ad450098311942a68a4a))
* **review:** праввки по ревью: убраны unsafe и unwrap везде, где можно ([57345f6](https://github.com/rcd27/blockcheckw/commit/57345f680ac16bdfcfdca85cdaba383c39b04deb))

## [0.7.0](https://github.com/rcd27/blockcheckw/compare/v0.6.0...v0.7.0) (2026-03-22)


### ⚠ BREAKING CHANGES

* **ux:** pipe/TTL режим для всего приложения

### Features

* **ux:** pipe/TTL режим для всего приложения ([3a38d58](https://github.com/rcd27/blockcheckw/commit/3a38d58fda236473f3b3e294a2a24cd332486e17))


### Bug Fixes

* **build:** недостающие файлы ([97ee04d](https://github.com/rcd27/blockcheckw/commit/97ee04d4c6dbf30994e927750b8f921e37582933))

## [0.6.0](https://github.com/rcd27/blockcheckw/compare/v0.5.0...v0.6.0) (2026-03-22)


### ⚠ BREAKING CHANGES

* **universal:** новый брут-форс для N доменов

### Bug Fixes

* **universal:** новый брут-форс для N доменов ([18f0267](https://github.com/rcd27/blockcheckw/commit/18f02678b191d0f35c08ce4bf55e83fb3c19cb82))

## [0.5.0](https://github.com/rcd27/blockcheckw/compare/v0.4.0...v0.5.0) (2026-03-22)


### ⚠ BREAKING CHANGES

* **check:** радикальное упрощение фичи. Без сканов. early-exit

### Features

* **check:** радикальное упрощение фичи. Без сканов. early-exit ([a9dd5ab](https://github.com/rcd27/blockcheckw/commit/a9dd5ab7344aa7e1744eb5dd7058b7342c649f0b))
* **ux:** сохранение/восстановление nft таблиц между прогонами blockcheckw ([370aacf](https://github.com/rcd27/blockcheckw/commit/370aacf3df32a25391e60da30184f3762b97fd86))


### Bug Fixes

* **scan:** форматированный отчёт после SCAN ([09d5735](https://github.com/rcd27/blockcheckw/commit/09d573599c1524066f7c86e4b6f4f6d0679fcfd1))
* **zapret2:** перезапуск сервиса при panic! ([9e92b56](https://github.com/rcd27/blockcheckw/commit/9e92b56744f616acf0e0d19fe00dd3c7cb0bf997))

## [0.4.0](https://github.com/rcd27/blockcheckw/compare/v0.3.2...v0.4.0) (2026-03-22)


### ⚠ BREAKING CHANGES

* **ux:** отказ от интерпретации/ранжирования стратегий

### Bug Fixes

* **ux:** ещё одна попытка написать ранжирование для страт, но это туфта ([c61e6f8](https://github.com/rcd27/blockcheckw/commit/c61e6f8f36c28d5cba739aab4d0dd8dbc0d9640c))
* **ux:** отказ от интерпретации/ранжирования стратегий ([11eb4d9](https://github.com/rcd27/blockcheckw/commit/11eb4d92162f5b139bb81be462018fdb55a4ffd5))

## [0.3.2](https://github.com/rcd27/blockcheckw/compare/v0.3.1...v0.3.2) (2026-03-21)


### Features

* **ux:** второй прогон, правки по UI ([46f6e0e](https://github.com/rcd27/blockcheckw/commit/46f6e0eed8f8ce8c3e4b2a280d81c6bbd6ef65ba))
* **ux:** путь обывателя + правки - улучшение UX ([df83bbb](https://github.com/rcd27/blockcheckw/commit/df83bbb412eacf31f0693878c45f350ebfcc6664))

## [0.3.1](https://github.com/rcd27/blockcheckw/compare/v0.3.0...v0.3.1) (2026-03-21)


### Features

* **docs:** QUICKSTART.md, версия утилиты ([efaad40](https://github.com/rcd27/blockcheckw/commit/efaad40420835e9a19b15d09a4e7fc512fae0b58))


### Bug Fixes

* **docs:** разделение readme и quickstart ([df9f568](https://github.com/rcd27/blockcheckw/commit/df9f5689418e4543d288a5fc80fa5140ba1cf986))
* **fp:** вынос сайд-эффекта ([fa9374b](https://github.com/rcd27/blockcheckw/commit/fa9374b259a82132e788f0c0c00e67a0eaaf1b5e))
* **performance:** ненужные копирования строк между воркерами ([a0ad7d9](https://github.com/rcd27/blockcheckw/commit/a0ad7d9b1c22c3fed2a54f5bd43c3cea62ce30dc))

## [0.3.0](https://github.com/rcd27/blockcheckw/compare/v0.2.2...v0.3.0) (2026-03-21)


### ⚠ BREAKING CHANGES

* авто-определение `nobody uid/gid`, убран хардкод
* panic hook без timeout мог уводить роутеры в reboot
* **nfqws2:** killall nfqws2 заменён на sertvice stop/start (systemd / init.d), fallback без сервиса + gracefull exit с восстановлением

### Features

* **error-prone:** валидация CLI аргументов ([f9fd623](https://github.com/rcd27/blockcheckw/commit/f9fd623c1bbce0d81724d7fa6e579733117b073a))
* **error-prone:** проверка жизни nfqws2 при старте, если упал, то отображаем это соответственно, без магических sleep(100) ([c04ea7c](https://github.com/rcd27/blockcheckw/commit/c04ea7caec73a69fdbede83afeac24189ad4c655))
* **error-prone:** проверка на наличие запущенного процесса `blockcheckw` ([0e43a7a](https://github.com/rcd27/blockcheckw/commit/0e43a7a3c7c3084884f7756de27926086501ceb1))
* **nfqws2:** killall nfqws2 заменён на sertvice stop/start (systemd / init.d), fallback без сервиса + gracefull exit с восстановлением ([55647e0](https://github.com/rcd27/blockcheckw/commit/55647e0c3eff847d5c17fe82f2ef4e697bf0bf7d))
* **ux:** check_prerequisites на наличие необходимого окружения ([e9a7c07](https://github.com/rcd27/blockcheckw/commit/e9a7c07bd103f0ae760b16f2135ac33ca8f243e2))
* **ux:** добавлена обработка повторного CTRL+C для force quit ([d4e907c](https://github.com/rcd27/blockcheckw/commit/d4e907c26f25222a00c82cfd60aefe309b667225))


### Bug Fixes

* **core:** дублирование RegEx вызовов ([0dfc1fb](https://github.com/rcd27/blockcheckw/commit/0dfc1fb499c671122debe97a38214a151b1e41e5))
* **core:** обработка "неудачного" setrlimit, chowm ([4a914cc](https://github.com/rcd27/blockcheckw/commit/4a914cc4dbe9c77b8f0dafc4f7f8aca2ee01cf83))
* **dns:** кэширование DNS ([9c8bfa4](https://github.com/rcd27/blockcheckw/commit/9c8bfa4ebf5445669ce5f3c761417468113889bd))
* panic hook без timeout мог уводить роутеры в reboot ([a1f98f5](https://github.com/rcd27/blockcheckw/commit/a1f98f58485c3ab82e1e4687d181256bc354c7d8))
* авто-определение `nobody uid/gid`, убран хардкод ([d8daf8d](https://github.com/rcd27/blockcheckw/commit/d8daf8d21655d4ddf91bde16c65ce607bd70e1de))

## [0.2.2](https://github.com/rcd27/blockcheckw/compare/v0.2.1...v0.2.2) (2026-03-21)


### Bug Fixes

* **ci-cd:** прикрепление бинарей к релизу ([0f39318](https://github.com/rcd27/blockcheckw/commit/0f393184d4096518fde3f44c54b93c0167014445))
* **multiplatform:** AtomicU64 -&gt; AtomicUSize для поддержки 32-битных платформ ([c86204f](https://github.com/rcd27/blockcheckw/commit/c86204f450e3092bea6845f8e1a34ddcf77e3c4c))

## [0.2.1](https://github.com/rcd27/blockcheckw/compare/v0.2.0...v0.2.1) (2026-03-21)


### Bug Fixes

* **check:** немного свой пайплайн для CHECK, отличающийся от SCAN ([0122d9d](https://github.com/rcd27/blockcheckw/commit/0122d9d109e35df2b64509d590de3c4d5f7356dd))
* **ci-cd:** локальная проверка CI ([21a3856](https://github.com/rcd27/blockcheckw/commit/21a385673a4d9e2f5de8ef05450e35e046f66fa5))

## [0.2.0](https://github.com/rcd27/blockcheckw/compare/v0.1.9...v0.2.0) (2026-03-21)


### ⚠ BREAKING CHANGES

* **check:** добавлен entry-point в приложение, проверка vanilla списков "рабочих" стратегий на предмет РЕАЛЬНОЙ передачи данных

### Features

* **check:** добавлен entry-point в приложение, проверка vanilla списков "рабочих" стратегий на предмет РЕАЛЬНОЙ передачи данных ([9c877da](https://github.com/rcd27/blockcheckw/commit/9c877da8352caaaba5c58fb12a5982be5ff38968))
* **completions:** добавление автокомплит зависимостей ([b696430](https://github.com/rcd27/blockcheckw/commit/b69643083fc663588f67458234cbcbfb160c80be))
* **completions:** реализация CLI completions ([84732e0](https://github.com/rcd27/blockcheckw/commit/84732e076a47a8b75f7c3759974973bca826d0a2))
* **completions:** увеличено кол-во портов для воркера ([0969b45](https://github.com/rcd27/blockcheckw/commit/0969b45dae774f8c9f2fd1a58af333b15fe9209e))
* **completions:** цветная схема для completeioins ([f0b5be9](https://github.com/rcd27/blockcheckw/commit/f0b5be999bbeb9ed6fa5709895aa9b2bc09847fd))
* data-transfer проверка на реальную передачу данных, а не просто HANDSHAKE ([c1cca73](https://github.com/rcd27/blockcheckw/commit/c1cca73f5de41d050e74937fcc6e941d307098bc))
* **report:** blockcheckw_report.txt по окончании прогона ([d2b260c](https://github.com/rcd27/blockcheckw/commit/d2b260cd205e1c7a159bd2e365f6eb6cff1a73cb))
* **test:** тестовый режим прогона blockcheckw ([c643c83](https://github.com/rcd27/blockcheckw/commit/c643c83c2de245405a8cba43d783c04e515725a1))


### Bug Fixes

* **ranking:** переделана система ранжирования, теперь производительность + простота ([57f6e4a](https://github.com/rcd27/blockcheckw/commit/57f6e4a999d9fa4c39898abc7d1e41049068fda6))
* **scan:** verify и data-scan убраны из pipeline, как ломающие нахождение стратегий: TIME_WAIT на порту приводил к false negative ([7ac478e](https://github.com/rcd27/blockcheckw/commit/7ac478ee89054a2dd8293abb8bcab6043eae8f92))
* **strategies:** оптимизация генерации стратегий, приведение к vanilla-style ([868fe6b](https://github.com/rcd27/blockcheckw/commit/868fe6b6e3dd27d9257e5f86416ca05e59e09442))
* **strategy:** генерация стратегий tls12 1:1 с ваниллой ([e776fb8](https://github.com/rcd27/blockcheckw/commit/e776fb8be4421ba767a359c0f2d71748278a6c08))
* **ui:** более информативный progress-bar ([0ea9a80](https://github.com/rcd27/blockcheckw/commit/0ea9a809bb9037aeee9f2d39069c30d4f7c81e77))

## [0.1.9](https://github.com/greynet-systems/blockcheckw/compare/v0.1.8...v0.1.9) (2026-03-10)


### Bug Fixes

* **ci/cd:** замена зеркал для musl-тулчейнов ([224ed7d](https://github.com/greynet-systems/blockcheckw/commit/224ed7d0d79222ad12cf3792001e60a561fddca7))

## [0.1.8](https://github.com/greynet-systems/blockcheckw/compare/v0.1.7...v0.1.8) (2026-03-10)


### Bug Fixes

* **ci/cd:** ошибка скачивания musl-toolchain ([5dc0ef3](https://github.com/greynet-systems/blockcheckw/commit/5dc0ef3efe468deb49e71b330aaa854fc41a68a8))

## [0.1.7](https://github.com/greynet-systems/blockcheckw/compare/v0.1.6...v0.1.7) (2026-03-10)


### Bug Fixes

* **ci/cd:** вынос отдельного билда `build-musl-cross` для ppc, riscv64 платформ ([17f3d2f](https://github.com/greynet-systems/blockcheckw/commit/17f3d2f35cca59c0ae7621206448d2a608f3ea13))

## [0.1.6](https://github.com/greynet-systems/blockcheckw/compare/v0.1.5...v0.1.6) (2026-03-10)


### Bug Fixes

* **ci/cd:** переход обратно к cross-билду, разделённому на две части ([48dca73](https://github.com/greynet-systems/blockcheckw/commit/48dca7303a359a2c6dc93da9a3bc9db456f8138e))

## [0.1.5](https://github.com/greynet-systems/blockcheckw/compare/v0.1.4...v0.1.5) (2026-03-10)


### Bug Fixes

* **ci/cd:** отказ от Cross.toml, добавление build-no-docker для двух платформ ([c4cb004](https://github.com/greynet-systems/blockcheckw/commit/c4cb004dd031dcf52b9804f78e93509e90da9ca9))

## [0.1.4](https://github.com/greynet-systems/blockcheckw/compare/v0.1.3...v0.1.4) (2026-03-10)


### Bug Fixes

* **ci/cd:** build-std - это булевый флаг ([dfd46ef](https://github.com/greynet-systems/blockcheckw/commit/dfd46ef26d8191ea82b17a22bf8a7079447f02a8))

## [0.1.3](https://github.com/greynet-systems/blockcheckw/compare/v0.1.2...v0.1.3) (2026-03-10)


### Bug Fixes

* **ci/cd:** добавление `nightly` тулчейна для архитектур без дефолтного std ([e40871e](https://github.com/greynet-systems/blockcheckw/commit/e40871ea9eb31eff711f111743032e69241ba3f7))

## [0.1.2](https://github.com/greynet-systems/blockcheckw/compare/v0.1.1...v0.1.2) (2026-03-10)


### Features

* **benchmark:** US-benchmark ([1f0ecad](https://github.com/greynet-systems/blockcheckw/commit/1f0ecadd636552c63defcc4ade0e8f2fa492157b))
* **benchmark:** вынос бэнчмарка в отдельное место ([a837277](https://github.com/greynet-systems/blockcheckw/commit/a837277728310e42091e31f47ce582a1889b4b21))
* **benchmark:** нагрузочный тест для определения оптимального количества воркеров ([2976cc6](https://github.com/greynet-systems/blockcheckw/commit/2976cc6c36a78436ebb1984f4f109270f808016f))
* **doh:** проверка DNS spoofing перед прогоном + верификация(дополнительные прогоны) для найденных стратегий ([739479a](https://github.com/greynet-systems/blockcheckw/commit/739479aae82ae730b460ef04f4dd917fe7824801))
* **panic:** graceful откат nft таблиц, если что-то пошло не так ([89408a3](https://github.com/greynet-systems/blockcheckw/commit/89408a3c640ba6278a871c33a9d9f86178ae815c))
* **port:** базовое решение портировано из прототипа ([2382843](https://github.com/greynet-systems/blockcheckw/commit/23828437f61be3cfd797a5d6e8c90d3e561ed6a2))
* **rank:** оценка стратегий после верификации ([41d1740](https://github.com/greynet-systems/blockcheckw/commit/41d1740c0c7b8e09b11abc0fd541973eef438695))
* **runner:** ProgressBar для отображения состояния проверки ([dbe8444](https://github.com/greynet-systems/blockcheckw/commit/dbe8444b9bc6e2da441271a46093f3dfd9c0dbcc))
* **scan:** запуск сканирования, prod режим ([b1357b1](https://github.com/greynet-systems/blockcheckw/commit/b1357b1eaa0d49380a8a0d98ec93b0a7d5619a70))
* **scan:** симпатичный вывод с цветами и прочей мишурой ([5b88a26](https://github.com/greynet-systems/blockcheckw/commit/5b88a26bac261fbb496b681bb4d824220391552f))
* **strategy:** генерация стратегий ([4a65dc6](https://github.com/greynet-systems/blockcheckw/commit/4a65dc69821517fcee564ede2ce8ddb7adc1bde3))
* **ui:** абстракция для UI ([12da7bf](https://github.com/greynet-systems/blockcheckw/commit/12da7bf405b9b112c097ef0fb544fde756ac12e0))


### Bug Fixes

* **ci/cd:** изменение workflow для корректной сборки бинарей ([494f8fb](https://github.com/greynet-systems/blockcheckw/commit/494f8fb85d835e63e836028ef99a96d2264d3c1b))
* **ci/cd:** конфиг-файлы release-please ([fd1cfff](https://github.com/greynet-systems/blockcheckw/commit/fd1cfffbae7fd3f82184b18672152c8c29652929))
* **feat:** ISP парсинг ([f67183a](https://github.com/greynet-systems/blockcheckw/commit/f67183a2d9bdb57aba6fbc3d66495e3734c6034e))
* **ui:** info-bar с данными по ISP ([a7e8d33](https://github.com/greynet-systems/blockcheckw/commit/a7e8d332b3fd7a72060082b6e08a7b910fde681e))
* **ui:** разделитель между vanilla output и прогресс баром ([2fb4941](https://github.com/greynet-systems/blockcheckw/commit/2fb4941e5e0ead655793bac0cf2b87d1c40eaa99))

## [0.1.1](https://github.com/greynet-systems/blockcheckw/compare/blockcheckw-v0.1.0...blockcheckw-v0.1.1) (2026-03-10)


### Features

* **benchmark:** US-benchmark ([1f0ecad](https://github.com/greynet-systems/blockcheckw/commit/1f0ecadd636552c63defcc4ade0e8f2fa492157b))
* **benchmark:** вынос бэнчмарка в отдельное место ([a837277](https://github.com/greynet-systems/blockcheckw/commit/a837277728310e42091e31f47ce582a1889b4b21))
* **benchmark:** нагрузочный тест для определения оптимального количества воркеров ([2976cc6](https://github.com/greynet-systems/blockcheckw/commit/2976cc6c36a78436ebb1984f4f109270f808016f))
* **doh:** проверка DNS spoofing перед прогоном + верификация(дополнительные прогоны) для найденных стратегий ([739479a](https://github.com/greynet-systems/blockcheckw/commit/739479aae82ae730b460ef04f4dd917fe7824801))
* **panic:** graceful откат nft таблиц, если что-то пошло не так ([89408a3](https://github.com/greynet-systems/blockcheckw/commit/89408a3c640ba6278a871c33a9d9f86178ae815c))
* **port:** базовое решение портировано из прототипа ([2382843](https://github.com/greynet-systems/blockcheckw/commit/23828437f61be3cfd797a5d6e8c90d3e561ed6a2))
* **rank:** оценка стратегий после верификации ([41d1740](https://github.com/greynet-systems/blockcheckw/commit/41d1740c0c7b8e09b11abc0fd541973eef438695))
* **runner:** ProgressBar для отображения состояния проверки ([dbe8444](https://github.com/greynet-systems/blockcheckw/commit/dbe8444b9bc6e2da441271a46093f3dfd9c0dbcc))
* **scan:** запуск сканирования, prod режим ([b1357b1](https://github.com/greynet-systems/blockcheckw/commit/b1357b1eaa0d49380a8a0d98ec93b0a7d5619a70))
* **scan:** симпатичный вывод с цветами и прочей мишурой ([5b88a26](https://github.com/greynet-systems/blockcheckw/commit/5b88a26bac261fbb496b681bb4d824220391552f))
* **strategy:** генерация стратегий ([4a65dc6](https://github.com/greynet-systems/blockcheckw/commit/4a65dc69821517fcee564ede2ce8ddb7adc1bde3))
* **ui:** абстракция для UI ([12da7bf](https://github.com/greynet-systems/blockcheckw/commit/12da7bf405b9b112c097ef0fb544fde756ac12e0))


### Bug Fixes

* **ci/cd:** конфиг-файлы release-please ([fd1cfff](https://github.com/greynet-systems/blockcheckw/commit/fd1cfffbae7fd3f82184b18672152c8c29652929))
* **feat:** ISP парсинг ([f67183a](https://github.com/greynet-systems/blockcheckw/commit/f67183a2d9bdb57aba6fbc3d66495e3734c6034e))
* **ui:** info-bar с данными по ISP ([a7e8d33](https://github.com/greynet-systems/blockcheckw/commit/a7e8d332b3fd7a72060082b6e08a7b910fde681e))
* **ui:** разделитель между vanilla output и прогресс баром ([2fb4941](https://github.com/greynet-systems/blockcheckw/commit/2fb4941e5e0ead655793bac0cf2b87d1c40eaa99))
