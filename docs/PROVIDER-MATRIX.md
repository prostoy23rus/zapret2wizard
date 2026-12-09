# Матрица провайдеров

Публичная матрица «провайдер × тип блокировки × сервис × стратегия × версия».
Отчёты присылаются через issue-шаблон «Отчёт провайдера для матрицы»;
подробности — [PROVIDER-EVIDENCE.md](PROVIDER-EVIDENCE.md).

> Отчёты — снимок на дату и версию приложения. После обновления и повторного
> подбора результат может измениться; стратегии привязаны к линии и DPI-волне.

## Записи

| Дата | ASN | Провайдер | Роутер | OpenWrt | Версия | Блокировка | Сервис | Результат | Стратегия / примечание |
|---|---|---|---|---|---|---|---|---|---|
| 2026-11-27 | AS24955 | Уфанет | netis N6 V2 | 25.12.6 | 0.37.37 | unknown | YouTube | optimal, 4.07 МБ | `--payload=tls_client_hello --lua-desync=hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000`; видео «через раз» |
| 2026-11-27 | AS24955 | Уфанет | netis N6 V2 | 25.12.6 | 0.37.37 | unknown | YouTube API | optimal, 405 | multidisorder + fake ClientHello (рабочий YTApi) |
| 2026-11-27 | AS24955 | Уфанет | netis N6 V2 | 25.12.6 | 0.37.37 | unknown | Discord | degraded, 4.3 МБ | hostfakesplit:gosuslugi.ru; голос/видео не жаловались |
| 2026-11-27 | AS24955 | Уфанет | netis N6 V2 | 25.12.6 | 0.37.37 | unknown | Instagram | degraded, 000 | circular-стратегия не сработала — нужен отдельный подбор |
| 2026-11-27 | AS24955 | Уфанет | netis N6 V2 | 25.12.6 | 0.37.37 | unknown | X | degraded, 46 КБ | circular-стратегия не сработала — нужен отдельный подбор |
| 2026-11-21 | AS25513 | МТС Москва | RouteRich 25.12.6 aarch64 | 25.12.6 | 0.36.9 | unknown | YouTube/Discord/Instagram | exact probes пройдены | netns ok |
| 2026-12-02 | AS12389 | Ростелеком | Routerich AX3000 | 25.12.6 | 0.45.2 / scanner 0.18.64 | sni_blocked | YouTube, YouTube API, Discord, Instagram, Builtin | optimal | проверено на живом роутере: YouTube (`952 КБ + 3.1 МБ`), Discord (`optimal`, `STUN-200`), YouTube API (`405`), Instagram (`200+206`); Builtin требует живого DoH (`5053`), X/Twitch не настроены |
| 2026-12-02 | AS21017 | Ростелеком | Xiaomi Mi Router 3 Pro (mt7621, mipsel_24kc) | 24.10.0 | 0.45.2 / scanner 0.18.64 | sni_blocked | YouTube | optimal, 4 076 158 Б / 200 / 81 КБ/с | `multisplit:pos=midsld:seqovl=681:seqovl_pattern=fake_default_tls`; суточный прогон без сбоев; сообществом собран `v0.18.64-mipsel` |
| 2026-12-02 | AS21017 | Ростелеком | Xiaomi Mi Router 3 Pro | 24.10.0 | 0.45.2 / scanner 0.18.64 | sni_blocked | YouTube API | optimal, 405 / 1 588 Б | `hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000` |
| 2026-12-02 | AS21017 | Ростелеком | Xiaomi Mi Router 3 Pro | 24.10.0 | 0.45.2 / scanner 0.18.64 | sni_blocked | Discord | optimal, 4 194 304 Б / 200 / STUN-200 | `hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000` / `alfabank.ru`; авто-применение в `0.45.2` проходит (`DiscordSetup.exe 206/4097`) |
| 2026-12-02 | AS21017 | Ростелеком | Xiaomi Mi Router 3 Pro | 24.10.0 | 0.45.2 / scanner 0.18.64 | sni_blocked | X | optimal, 47 КБ / 200 / 206 | `multisplit:pos=midsld:seqovl=681` или `fake+multidisorder`; авто-применение в `0.45.2` проходит (`pbs.twimg.com 206/4097`) |
| 2026-12-02 | AS21017 | Ростелеком | Xiaomi Mi Router 3 Pro | 24.10.0 | 0.45.2 / scanner 0.18.64 | ip_blocked | Instagram | degraded, 000 | подтверждённый IP-блок Meta (все A SYN-dead) — desync неприменим |
| 2026-11-29 | AS21017 | Ростелеком | Xiaomi Mi Router 3 Pro | 24.10.0 | 0.43.2 / scanner 0.12.1 | unknown | Twitch | degraded, 226 729 Б / 200 / 91 КБ/с | не заблокирован; degraded из-за 403 usher |
| 2026-11-29 | AS21017 | Ростелеком | Xiaomi Mi Router 3 Pro | 24.10.0 | 0.43.2 / scanner 0.12.1 | unknown | General/User | optimal, 96 503 Б / 200 / 6 КБ/с | `multisplit seqovl=681`; из 82 доменов: 18 без обхода, 6 DNS-sinkhole, 12 IP-блок |
| 2026-12-01 | AS12714 | MegaFon | netis NX32U (filogic, aarch64) | 25.12.6 | 0.44.5 / scanner 0.18.64 | unknown | YouTube | optimal, 4 111 571 Б / 200 / 84 КБ/с | `fakeddisorder:pos=midsld:tcp_md5` |
| 2026-12-01 | AS12714 | MegaFon | netis NX32U | 25.12.6 | 0.44.5 / scanner 0.18.64 | unknown | YouTube API | optimal, 405 / 1 588 Б | `multidisorder` + fake google blob |
| 2026-12-01 | AS12714 | MegaFon | netis NX32U | 25.12.6 | 0.44.5 / scanner 0.18.64 | unknown | Discord | degraded, 4 356 877 Б / 200 / 81 КБ/с | `hostfakesplit:host=gosuslugi.ru:tcp_ts=-600000` |
| 2026-12-01 | AS12714 | MegaFon | netis NX32U | 25.12.6 | 0.44.5 / scanner 0.18.64 | unknown | X | degraded, 46 106 Б / 200 / 36 КБ/с | circular-профиль |
| 2026-12-01 | AS12714 | MegaFon | netis NX32U | 25.12.6 | 0.44.11 / scanner 0.18.64 | unknown | Instagram | optimal, 2/2 (200 + 206) | `hostfakesplit:host=google.com:tcp_ts=-600000`; validation endpoints исправлены; dead_clusters включён |
| 2026-12-09 | AS25490 | Ростелеком (ЮТК) | Xiaomi Mi Router AX3000T (aarch64_cortex-a53) | 25.12.6 | 0.48.14–0.48.18 / scanner 0.18.64 | sni_blocked | YouTube, YouTube API, Discord | optimal (`youtube` 958 КБ, `youtubei` OK) | `wssize:wsize=1:scale=6` + `multidisorder:pos=1,midsld,1220`; Discord 38 стратегий (`fake:tcp_seq=-10000:repeats=3` + `multisplit:pos=midsld`); `yt_multinode` 4 Google EU GGC (204); подтверждена прямая загрузка 7 геномов в каталог GitHub |

> Примечание `AS21017`: перепроверено на `0.45.2` + `v0.18.64` (`seniaxls/zapret2wizard@v0.18.64-mipsel`), авто-применение Discord и X подтверждено.

Источники: issue #15 (AS24955), issue #17 (AS21017), issue #18 (AS12714), live-проверки maintainer (`AS12389`, `AS25490`).

## Как добавить

1. Обновитесь до актуальной версии (`0.48.18+`).
2. Прогоните проверки и подбор.
3. Чтобы отправить геномы в общий каталог по ASN — **Эволюция → «📤 Опубликовать в каталог» → «⬆ Загрузить на GitHub»** ([genomes/README.md](../genomes/README.md)).
4. Для таблицы выше: **Диагностика → 📤 Отчёт для матрицы** (или `blockcheckw-helper evidence --markdown`) и создайте issue по шаблону «Отчёт провайдера для матрицы».
