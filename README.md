# Zapret2Wizard

**Контроль обхода DPI/ТСПУ на OpenWrt:** движок `zapret2 (nfqws2)`, Rust-сканер стратегий и веб-интерфейс LuCI в одном комплекте. Подбирайте кандидатов под свою сеть, управляйте доменами и проверяйте результат — без установки приложений на каждом устройстве. Системные зависимости устанавливаются отдельно пакетным менеджером; после установки обычная обработка трафика не требует доступа к GitHub.

[![Version](https://img.shields.io/badge/version-0.47.5-00d1b2?style=flat-square)](https://github.com/prostoy23rus/zapret2wizard/releases)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-23.05%20|%2024.10%20|%2025.x-blue?style=flat-square)](https://openwrt.org)
[![Пакеты](https://img.shields.io/badge/packages-aarch64%20|%20armv7%20|%20x86__64%20|%20mipsel%20|%20mips-success?style=flat-square)](#поддерживаемые-архитектуры)
[![License](https://img.shields.io/badge/license-MIT-yellow?style=flat-square)](<./LICENSE>)

<p align="center">
  <a href="./docs/images/hero-render.svg"><img src="./docs/images/hero-render.svg" alt="Иллюстрация устройства Zapret2Wizard: роутер, движок, сканер и LuCI" width="1000" /></a>
</p>

<p align="center"><i>Четыре иллюстрации объясняют возможности и состояния приложения: это продуктовые схемы, не скриншоты и не результаты сетевых замеров. Нажмите на изображение, чтобы открыть его в полном размере.</i></p>

---

## Что это даёт

- **Настройка на роутере, а не на каждом устройстве.** Обработка трафика домашней сети — для телефонов, ноутбуков и ТВ, чей трафик проходит через роутер.
- **Поиск под вашу сеть.** Rust-сканер проверяет стратегии-кандидаты; перед применением выполняются дополнительные HTTP-пробы. Результат зависит от провайдера, маршрута и выбранных сервисов.
- **Вы выбираете домены.** Отдельные списки для YouTube, Discord, Twitch, X и Instagram, свои домены и глобальные исключения.
- **Управление в LuCI.** Проверка, подбор, списки, состояние службы, откат и журнал событий — в веб-интерфейсе OpenWrt.
- **Диагностика вместо догадок.** `doctor`, `selftest` и `class` помогают проверить окружение, передачу данных и реакции сети на разные приёмы.
- **Собственный контур службы.** Своя nft-таблица и очереди, автозапуск через procd и восстановление после подбора. Совместимость с конкретным туннелем и маршрутизацией всё равно нужно проверять.

## Установка

> **Автообновление:** кнопка «Обновить» в LuCI и ежедневный cron (`pkg_update --auto`, 04:40) устанавливают подписанный пакет через `apk`/`opkg` — signed feed либо versioned release asset, проверенный `RELEASE-MANIFEST`. Отключение: `uci set zapret2wizard.main.auto_update=0 && uci commit zapret2wizard`.


### Проверенная установка

**Не запускайте `curl … | sh`.** Первый скачанный shell-скрипт не является доверенной границей: при MITM он может подменить и код проверки.

Штатный безопасный путь — подписанный APK feed (OpenWrt 25.x) или versioned release bundle вместе с исходным checkout/release verifier, чей публичный ключ вы сверили заранее. У каждого нового release есть `RELEASE-MANIFEST` и `RELEASE-MANIFEST.sig`: они подписывают имя, размер и SHA-256 каждого asset.

Для автономного бандла скачайте из **одного versioned GitHub Release** bundle, `RELEASE-MANIFEST` и `RELEASE-MANIFEST.sig`; получите trusted source checkout тем способом, которому уже доверяете, затем выполните:

```sh
# <source-checkout> содержит release-keys/ и packaging/release-verify.sh
sh <source-checkout>/install.sh --release-dir /tmp/zapret2wizard-release --tag vX.Y.Z
```

Установщик сначала проверит отсоединённую подпись и hash бандла, и только затем распакует/запустит его. При отсутствии подписи, неверном hash, просроченном manifest или неверном теге он завершится до изменения системы.

### Пакетами и бандлом

**Предпочтительно:** используйте подписанный APK feed ниже. Прямой `apk add --allow-untrusted` для скачанного файла больше не является рекомендуемым путём.

Для versioned release bundle применяется проверка из предыдущего раздела. Она проверяет bundle против `RELEASE-MANIFEST` и подписи до распаковки.

Для ручной проверки любого release asset (APK/IPK/scanner/bundle) используйте verifier из trusted source checkout:

```sh
# пример: проверка файла до apk/opkg/tar
sh <source-checkout>/packaging/release-verify.sh \
  /tmp/zapret2wizard-release/RELEASE-MANIFEST \
  /tmp/zapret2wizard-release/RELEASE-MANIFEST.sig \
  <source-checkout>/release-keys/zapret2wizard-apk.pem \
  vX.Y.Z <asset-name> /tmp/zapret2wizard-release/<asset-name>
```

Только после успешной проверки используйте соответствующий package manager. Старые releases без `RELEASE-MANIFEST` намеренно не проходят этот путь.

### Репозиторий пакетов (feed)

CI публикует **только подписанный APK feed** в ветку `feed`. Если signing key отсутствует, публикация завершается ошибкой; неподписанный fallback не выпускается.

```sh
# opkg (OpenWrt <= 24.10)
ARCH=$(opkg print-architecture | awk '{print $2}' | grep -v -E "all|noarch" | head -1)
echo "src/gz zapret2wizard https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/feed/opkg/$ARCH" >> /etc/opkg/customfeeds.conf
opkg update && opkg install luci-app-blockcheckw

# apk (OpenWrt 25.x)
mkdir -p /etc/apk/keys
wget -O /etc/apk/keys/zapret2wizard-apk.pem "https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/main/release-keys/zapret2wizard-apk.pem"
ARCH=$(grep DISTRIB_ARCH /etc/openwrt_release | cut -d\' -f2)
echo "https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/feed/apk/$ARCH/packages.adb" >> /etc/apk/repositories
apk update && apk add --upgrade zapret2wizard
```

Для **apk** (OpenWrt 25.x) индекс `packages.adb` подписывается EC-ключом (`release-keys/zapret2wizard-apk.pem`); для **opkg** feed остаётся без подписи. Подробности, проверка хешей и ограничения: [docs/UPDATES-FEED.md](<./docs/UPDATES-FEED.md>).
Перед установкой бандл запускает **preflight**: проверяет платформу, nftables/nfqueue, procd, память, свободное место и средства загрузки; предупреждает о чужих движках DPI. Это предварительная проверка, а не гарантия совместимости.

При первичной настройке установщик может запустить фоновый подбор для YouTube и Discord (`autosetup`). Прогресс виден в LuCI → Службы → Zapret2Wizard; длительность зависит от сети. Отключить автоподбор в установщике: `AUTOSETUP=0 sh install.sh`.

<details>
<summary>Очистка остатков после удаления</summary>

Штатное удаление использует общий lifecycle для apk, opkg и бандла и проверяет результат, а не только запуск фоновой задачи. Если после удаления остались управляемые правила, используйте [очистку остатков](<./tools/cleanup-leftovers.sh>) **вместе с [модулем lifecycle](<./openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lifecycle.sh>)**. Одного скачанного shell-файла больше недостаточно. Если модуль уже удалён, распакуйте полные исходники на роутере:

```sh
wget -O /tmp/zapret2wizard-source.tar.gz https://github.com/prostoy23rus/zapret2wizard/archive/refs/heads/main.tar.gz
tar -xzf /tmp/zapret2wizard-source.tar.gz -C /tmp
sh /tmp/zapret2wizard-main/tools/cleanup-leftovers.sh
```

Очистка удаляет только принадлежащие приложению DNS-записи, QUIC/nft-правила и cron-задачи. Старые DNS-записи без доказанной принадлежности сохраняются: их нужно проверить вручную, а не удалять по совпадению домена. Пользовательские конфигурация и списки не являются целью очистки.

</details>

## Мёртвые кластеры googlevideo (issue #8, по умолчанию выключено)

Если на вашей линии YouTube-видео зависает на 15–20 секунд при старте и открывается
со второй попытки, ТСПУ может молча дропать SYN к части подсетей `googlevideo.com`.
Модуль сам строит карту таких IP и отдаёт клиенту мгновенный TCP RST — плеер быстрее
берёт живой узел. Сервер не подменяется: выбор кластера остаётся за Google.

В LuCI: **Сканер → карточка «☠️ Мёртвые кластеры googlevideo»**. Или по SSH:
```sh
blockcheckw-helper dead_clusters_toggle 1   # включить (карта строится в фоне)
blockcheckw-helper dead_clusters_status     # живые/мёртвые IP, подсети, время скана
blockcheckw-helper dead_clusters_scan_bg    # пересканировать сейчас
blockcheckw-helper dead_clusters_toggle 0   # выключить и снять RST-правило
```

Правила безопасности: включается только вручную; `/24` блокируется лишь при
≥2 мёртвых и 0 живых IP в подсети, одиночные мёртвые — точечно `/32`; если живых
IP не найдено вообще (сеть/YouTube лежит), карта **не меняется** (freeze).
Скан идёт раз в час (cron), IPv4/443; при остановке службы RST-таблица снимается.

## Как это работает

### Проверка и применение стратегии

<p align="center">
  <a href="./docs/images/verification-render.svg"><img src="./docs/images/verification-render.svg" alt="Схема проверки стратегии: достижимость, полнота передачи и достаточность образца" width="1000" /></a>
</p>

Сканер ищет кандидатов, а LuCI помогает проверить и применить выбранный вариант. В матрице сервисов видны стратегия, последняя проверка и списки доменов; строка раскрывает параметры и действия «Проверить» и «Подобрать заново».

HTTP-ответ, завершённая передача и достаточный контрольный образец — разные результаты. Основной и резервный пути оцениваются отдельно. Успешная проба не доказывает воспроизведение видео, а ограниченная загрузка не измеряет пропускную способность канала.

### Списки доменов

<p align="center">
  <a href="./docs/images/lists-render.svg"><img src="./docs/images/lists-render.svg" alt="Схема списков доменов: файл, привязка к стратегии, включение и состояние службы" width="1000" /></a>
</p>

Редактируйте домены прямо в LuCI: по одному в строке. Для выбранных сервисов есть отдельные списки, для остальных — свои домены; глобальные исключения задают, что обходить не нужно.

Интерфейс различает сохранённый файл, привязку к стратегии и работающую службу. Сохранение атомарное, с проверкой ошибок и устаревшей ревизии; пустой список остаётся пустым. Во время сканирования активация откладывается, а ошибка рестарта не отменяет уже сохранённый файл. Привязка списка сама по себе не подтверждает его работу в живом трафике.

### Управление службой и диагностика

<p align="center">
  <a href="./docs/images/lifecycle-render.svg"><img src="./docs/images/lifecycle-render.svg" alt="Схема управления службой: остановка, проверка состояния и повторный запуск" width="1000" /></a>
</p>

Запускайте и останавливайте службу из LuCI. Остановка снимает supervision procd и управляемые правила; обычное открытие страницы или списков не должно включать остановленную службу. При удалении общий lifecycle-модуль очищает ресурсы, принадлежащие приложению.

Кнопка «Диагностика» запускает `selftest`: версия, процессы движков, nft-таблица, flow offloading, HTTP-проба, DNS и контрольный сайт. Во вкладке «Журнал» собраны события проверок, подбора и применения, а кнопка «↩ Откат» в шапке позволяет вернуться к снимку перед последним применением или к любой из 10 проверенных конфигураций.

### История поиска и эволюция

«Эволюция» синтезирует новые комбинации, хранит геномы по провайдеру (ранжирование по нижней границе Вильсона и фактической стабильности `ok`/`fail`) и позволяет применять выбранный геном к нужному сервису из модального окна с откатом при неудачной проверке. Это способ расширить поиск, а не обещание найти рабочий вариант.

Плановое обучение использует cron: `evolve_nightly` назначен на **06:10 по времени роутера** и может пропустить прогон, если сервис здоров или занят подбором. `health_tick` вызывается каждые 30 минут; два последовательных неуспеха могут запустить эволюцию, с ограничением автозапусков раз в 6 часов.

### Каталог геномов по ASN

В [каталоге геномов](<./genomes/>) можно обмениваться комбинациями для сети провайдера. Импорт не заменяет проверку в вашей сети.

```sh
blockcheckw-helper catalog_fetch            # определить ASN автоматически
blockcheckw-helper catalog_fetch AS25490    # указать ASN вручную
```

В LuCI доступны «Каталог по ASN» и экспорт геномов. Формат каталога и порядок отправки Pull Request — в [инструкции](<./genomes/README.md>).

## Команды

```sh
blockcheckw-helper doctor      # окружение: nftables, движок, служба, права, автозапуск
blockcheckw-helper selftest    # живая проверка: статус, HTTP-код, байты, DNS, контрольный сайт
blockcheckw-helper class       # сравнение 9 базовых приёмов desync
blockcheckw-helper youtube_audit   # веб + превью + API + CDN, с подсказкой
blockcheckw-helper quic_mode fake  # fake QUIC Initial вместо глобального reject
blockcheckw-helper netcheck    # CIDR-whitelist, обрезка 16 КБ, подмена DNS
blockcheckw-helper autosetup   # подбор YouTube и Discord с нуля
blockcheckw-helper evolve      # синтез новых комбинаций + память по провайдеру (--no-apply для прогона без переключения)
blockcheckw-helper evidence --markdown  # отчёт для матрицы провайдеров
blockcheckw-helper toggle <сервис>      # включить/выключить обход для сервиса
blockcheckw-helper update               # обновление с GitHub
```

`class` сравнивает базовые приёмы и помогает выбрать направление поиска. Это ориентир по реакции сети на пробы, а не точное определение оборудования провайдера.

Разбор эталонных репозиториев и выбранных техник: [docs/ANALYSIS-2026-11.md](<./docs/ANALYSIS-2026-11.md>).

## Что проверено

### Актуальный срез 0.46.6 — подписанные release-ассеты и проверяемый installer

- На **Routerich AX3000 / OpenWrt 25.12.6** (`Ростелеком AS12389`, сканер `0.18.64`) проверены служба `nfqws2` (6 сервисов + Discord Voice STUN/Discovery), QUIC-блокировка (`bcw_quic`), автоподбор/перезапуск, `test preset_youtube` и `test builtin` (`optimal`, с авторемонтом мёртвых/фильтрующих DoH-пинов), `genome_apply` с проверкой трафика и откатом, а также Browser E2E в LuCI без ошибок JS/ubus и без горизонтального переполнения на мобильном экране.
- По отчётам сообщества в [матрице провайдеров](<./docs/PROVIDER-MATRIX.md>) подтверждена работа на **Xiaomi Mi Router 3 Pro** (`mt7621`, `mipsel_24kc`, `OpenWrt 24.10.0`, `Ростелеком AS21017`: YouTube, YouTube API, Discord, X), **netis NX32U** (`МегаФон AS12714`) и **netis N6 V2** (`Уфанет AS24955`).
- Офлайн-регрессии охватывают lifecycle (в т.ч. BusyBox `ash`), атомарный I/O списков доменов, `transfer_probe.lua` (282 утверждения), фоновые задачи, UI LuCI, ранжирование эволюции и тесты Rust-сканера.

<details>
<summary>Ограничения проверок</summary>

Ограниченная HTTP-проба в helper и замере скорости подтверждает передачу контрольного образца, но не гарантирует интерактивное воспроизведение видео или полную ёмкость канала; там, где провайдер применяет жёсткий IP-блок (например, SYN-drop на все адреса сервиса), desync-стратегии неприменимы.

</details>

Проверки сканера, службы и упаковки описаны в [CI](<./.github/workflows/ci.yml>) и [релизном пайплайне](<./.github/workflows/build.yml>); для каждой сборки на OpenWrt 25.12.6 (`apk`) и 24.10.5 (`opkg`) автоматически гоняется `e2e_clean_install.py`. Актуальные статусы запусков см. в [Actions](https://github.com/prostoy23rus/zapret2wizard/actions).

## Если обход не работает

Начните с окружения и контрольной пробы, а не со смены прав или готового рецепта:

```sh
blockcheckw-helper doctor
blockcheckw-helper selftest
blockcheckw-helper youtube_audit
```

- Сопоставьте службу, nft-правила, DNS, код HTTP и полноту передачи. Число процессов само по себе не устанавливает причину сбоя: учитывайте включённые профили и другие DPI-службы.
- Если контрольный запрос проходит, а сайт или видео — нет, проверьте запросы реального клиента и медиахосты. HTTP-успех не равен исправности браузера или воспроизведения.
- Если нужен новый вариант, запустите подбор в LuCI. Отсутствие кандидата не доказывает, что все способы исчерпаны; туннель и маршрут тоже влияют на результат.

Подробнее: [база знаний](<./docs/ZAPRET2-KNOWLEDGE.md>) и [приёмы zapret2](<./skills/zapret2-desync/SKILL.md>). При обращении в [Issues](https://github.com/prostoy23rus/zapret2wizard/issues) укажите версию пакета, модель роутера, прошивку и результаты диагностики, убрав личные данные.

## Поддерживаемые архитектуры

Движок `nfqws2` в репозитории: `aarch64`, `arm`, `x86_64`, `mips`, `mipsel`, `mips64`, `riscv64`, `ppc`.
Основная матрица [релизного пайплайна](<./.github/workflows/build.yml>) на stable `rust-std` собирает пакеты (`.apk`, `.ipk`, бандл) и тарбол сканера для `aarch64_cortex-a53`, `arm_cortex-a7` и `x86_64`; дополнительно через `cross + nightly` (`-Zbuild-std`) включена сборка для `mipsel_24kc` и `mips_24kc`. Для `mips64`, `riscv64`, `ppc` и нестандартных субтаргетов сканер можно собрать вручную по [docs/PACKAGING.md](<./docs/PACKAGING.md>) и передать в `install.sh` через `BCW_SCANNER_TARBALL`. Инструкция для локальной кросс-сборки ARM64 — в [docs/BUILD-AARCH64.md](<./docs/BUILD-AARCH64.md>).

## Устройство проекта

```
src/                     Rust-сканер blockcheckw
openwrt/
  engine/                готовые nfqws2 под 8 архитектур
  luci-app-blockcheckw/  LuCI-приложение, helper, init-скрипт, Lua-модули, fake-блобы
  version.json           текущая версия и changelog
packaging/               сборка бандла, .ipk, .apk, feed и preflight
strategies/              пресеты (YouTube, YTApi, Discord, Twitch, X, Instagram; 170+ записей)
genomes/                 каталог проверенных геномов по ASN
skills/, docs/           база знаний по zapret2, матрица провайдеров и гайды
.github/workflows/       CI (тесты + cross-check) и сборка релизов/feed
```

## Благодарности

- [bol-van/zapret2](https://github.com/bol-van/zapret2) — движок `nfqws2` и Lua-библиотеки.
- [rcd27/blockcheckw](https://github.com/rcd27/blockcheckw) — исходный сканер, который вырос в этот проект.
- [saitkul/tspu-class-test](https://github.com/saitkul/tspu-class-test) — идея матрицы «класс ТСПУ».

## Лицензия

MIT — см. [LICENSE](<./LICENSE>).
