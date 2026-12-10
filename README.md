# Zapret2Wizard

**Простой обход блокировок YouTube, Discord, Twitch, X и Instagram на роутере OpenWrt.**
Приложение работает на самом роутере, поэтому VPN и программы на телефонах, ноутбуках и телевизорах не нужны.

[![Version](https://img.shields.io/badge/version-0.50.1-00d1b2?style=flat-square)](https://github.com/prostoy23rus/zapret2wizard/releases)
[![OpenWrt](https://img.shields.io/badge/OpenWrt-23.05%20|%2024.10%20|%2025.x-blue?style=flat-square)](https://openwrt.org)
[![Пакеты](https://img.shields.io/badge/packages-aarch64%20|%20armv7%20|%20x86__64%20|%20mipsel%20|%20mips-success?style=flat-square)](#поддерживаемые-архитектуры)
[![License](https://img.shields.io/badge/license-MIT-yellow?style=flat-square)](<./LICENSE>)

<p align="center">
  <a href="./docs/images/hero-render.svg"><img src="./docs/images/hero-render.svg" alt="Zapret2Wizard v0.50.0: роутер OpenWrt, движок nfqws2, Rust-сканер, собственный Lua-движок и 5-вкладочный LuCI Автопилот" width="1000" /></a>
</p>

---

## Установка в одну команду

Подключитесь к роутеру по SSH (обычно `ssh root@192.168.1.1`) и выполните:

```sh
wget -O /tmp/zapret2wizard-install.sh \
  https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/main/install.sh
sh /tmp/zapret2wizard-install.sh
```

> Используется URL с `raw.githubusercontent.com`, потому что страница релизов `github.com` отдаёт HTTP-заголовок `Content-Security-Policy` длиннее 4 КБ и встроенный `uclient-fetch` (`wget`) на OpenWrt зависает по таймауту; сам `install.sh` при этом всё равно проверяет подписанный `RELEASE-MANIFEST` и `SHA-256` встроенным ключом.

Что произойдёт:

1. Скрипт сам определит модель пакетов (`apk` или `opkg`) и архитектуру роутера.
2. Скачает официальный пакет последней версии и проверит его цифровую подпись.
3. Установит сам Zapret2Wizard и недостающие зависимости.
4. В конце покажет адрес веб-интерфейса.

Установка обычно занимает 2–5 минут и требует интернет на роутере. Другие скачанные скрипты не запускаются — проверяется только подписанный пакет.

Для осторожных: SHA-256 скрипта можно сверить с файлом `SHA256SUMS` из того же [релиза](https://github.com/prostoy23rus/zapret2wizard/releases).

## Первый запуск

После установки пресеты по умолчанию выключены и очищены от старых стратегий до первого подбора, провайдер (ASN) определяется автоматически, а автоприменение и защита «Мёртвые кластеры googlevideo» уже включены:

1. Откройте LuCI: **Службы → Zapret2Wizard** (адрес: `http://<ip-роутера>/cgi-bin/luci/admin/services/blockcheckw`).
2. Вкладка **«🎛 Пульт и Сканер»**: выберите сервис (или создайте свой пресет кнопкой **«＋ Создать пресет»**) и нажмите **«⚡ Запустить поиск»** — сканер сам найдёт рабочие варианты, проверит лучшую стратегию реальной загрузкой и автоматически включит её (ручной выбор и отложенное применение также доступны, если отключить тумблер автоприменения).
3. Если нужно дообучить или сравнить комбинации под провайдера, откройте **Эволюция** и запустите подбор (при необходимости включите **«Спросить перед применением»**).
4. Проверьте YouTube и другие сервисы на телефоне или компьютере.

Коротко: **установили → нашли стратегию → она применилась и проверилась → пользуетесь**. Если ничего не найдено, это не поломка: результат зависит от провайдера и маршрута — попробуйте запустить поиск ещё раз позже или откройте [Issues](https://github.com/prostoy23rus/zapret2wizard/issues).

## Обновления

Обновления ставятся сами: каждый день в **04:40** и по кнопке **«Обновить»** в LuCI. Ставится только подписанный пакет, настройки и списки доменов сохраняются.

Отключить автоматические обновления:

```sh
uci set zapret2wizard.main.auto_update=0
uci commit zapret2wizard
```

Проверить обновление вручную:

```sh
blockcheckw-helper pkg_update
```

## Удаление

```sh
# OpenWrt 25.x
apk del zapret2wizard

# OpenWrt 24.10 и старше
opkg remove luci-app-blockcheckw
```

При полном удалении пакета очищаются конфиги, стратегии, списки доменов, временные файлы и кэш LuCI; внешние бинарники в `/opt/zapret2` сохраняются.

## Что умеет

- **Блокировки обходятся на роутере для всей домашней сети** — для телефонов, ноутбуков и ТВ.
- **Браузерный 2-пакетный TLS 1.3 ClientHello (`X25519MLKEM768`)** в Rust-сканере (`--tls-hello=browser|compact`), техники TSPU 3.0 и **собственный Lua-движок `zapret-wizard-dpi.lua`** (Family 13: `temporal_choke`, `sni_shadow_overlap`, `tls_rec_poison`, `data_phase_shield`, `poly_rotor`).
- **Определение провайдера и защита видео из коробки**: ASN определяется сразу при установке и открытии панели, а фильтр **«Мёртвые кластеры googlevideo»** включён по умолчанию.
- **Эволюция стратегий с памятью по провайдеру**: автоподбор комбинаций, подтверждение перед применением, настраиваемое ночное обучение, загрузка каталога геномов по ASN и публикация своих в GitHub в один клик (или автоматически после эволюции).
- **Подбор под вашего провайдера**: сканер проверяет варианты реальной загрузкой, не применяет сомнительный результат без проверки и при неудаче сам откатывает настройки.
- **Свои списки доменов**: отдельно для YouTube, Discord, Twitch, X и Instagram, плюс свои сайты и исключения.
- **Всё в LuCI**: проверка, живой **«📜 Журнал прогона»** во время поиска, применение, откат, журнал событий и диагностика — без командной строки.
- **Автоматическое восстановление**: после перезагрузки роутера служба запускается сама, при неудачном применении возвращается рабочая настройка.

## Если обход не работает

Выполните три проверки:

```sh
blockcheckw-helper doctor      # всё ли установлено и запущено
blockcheckw-helper selftest    # живая проверка трафика и DNS
blockcheckw-helper youtube_audit
```

Что делать дальше:

- откройте вкладку **Диагностика** в LuCI — она покажет, что именно не проходит;
- запустите подбор ещё раз: сеть и провайдерские правила меняются;
- если не помогло — создайте [issue](https://github.com/prostoy23rus/zapret2wizard/issues) и приложите версию пакета, модель роутера, прошивку и результат `doctor`/`selftest` (без личных данных).

Это не VPN: приложение обходит DPI аккуратно и не обещает анонимность или смену страны.

---

<details>
<summary><b>Для опытных: репозиторий пакетов, ручная проверка, сборка</b></summary>

### Репозиторий пакетов (feed)

CI публикует **подписанный APK feed** в ветку `feed`. Без ключа подписи публикация завершается ошибкой; неподписанный fallback не выпускается.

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

Для **apk** индекс `packages.adb` подписывается EC-ключом (`release-keys/zapret2wizard-apk.pem`); для **opkg** feed остаётся без подписи. Подробности и ограничения: [docs/UPDATES-FEED.md](<./docs/UPDATES-FEED.md>).

### Ручная проверка release-ассета

Если ставите пакет вручную из GitHub Release, проверьте его до установки:

```sh
sh <source-checkout>/packaging/release-verify.sh \
  /tmp/zapret2wizard-release/RELEASE-MANIFEST \
  /tmp/zapret2wizard-release/RELEASE-MANIFEST.sig \
  <source-checkout>/release-keys/zapret2wizard-apk.pem \
  vX.Y.Z <asset-name> /tmp/zapret2wizard-release/<asset-name>
```

Старые релизы без `RELEASE-MANIFEST` намеренно не проходят этот путь.

### Сборка и упаковка

Пакеты, бандл и feed собираются в [release-пайплайне](<./.github/workflows/build.yml>). Локальная кросс-сборка: [docs/PACKAGING.md](<./docs/PACKAGING.md>), ARM64 — [docs/BUILD-AARCH64.md](<./docs/BUILD-AARCH64.md>).

</details>

## Как это работает

### Проверка и применение стратегии

<p align="center">
  <a href="./docs/images/verification-render.svg"><img src="./docs/images/verification-render.svg" alt="Схема v0.50.0: подбор из 13 семейств, честная проверка передачи и circular, 3-уровневый Автопилот и Эволюция" width="1000" /></a>
</p>

Сканер ищет варианты, LuCI помогает проверить и применить выбранный. HTTP-ответ, полная передача данных и достаточный контрольный образец — разные результаты, поэтому успешная проба не доказывает воспроизведение видео.

Для TLS 1.3 Rust-сканер по умолчанию отправляет браузерный 2-пакетный ClientHello с постквантовым ключом `X25519MLKEM768` (переключается флагом `--tls-hello=browser|compact`), а `circular-builder.lua` поддерживает анти-адаптивный режим `rotor` (`fails=1:time=30:retrans=2`), раздельное отслеживание узлов (`nld=3`) и жадное покрытие (set-cover) по нескольким узлам Google GGC для `googlevideo.com`.

### Списки доменов

<p align="center">
  <a href="./docs/images/lists-render.svg"><img src="./docs/images/lists-render.svg" alt="Схема вкладки «Списки доменов» в v0.50.0: встроенные сервисы, создание независимых пресетов custom_* и глобальные исключения" width="1000" /></a>
</p>

Домены редактируются прямо в LuCI: по одному в строке. Ошибки сохраняются честно: пустой список остаётся пустым, а неудачный рестарт не отменяет уже сохранённый файл.

### Управление службой и диагностика

<p align="center">
  <a href="./docs/images/lifecycle-render.svg"><img src="./docs/images/lifecycle-render.svg" alt="Схема 3-уровневого Автопилота и управления службой в v0.50.0" width="1000" /></a>
</p>

Запуск и остановка — из LuCI. Кнопка «Диагностика» проверяет версию, процессы, nft-таблицу, DNS и контрольный сайт. Кнопка «↩ Откат» возвращает снимок перед последним применением или одну из 10 проверенных конфигураций.

### Автопилот и мёртвые кластеры googlevideo (включено по умолчанию)

Начиная с `v0.50.0` встроен **3-уровневый Автопилот**: на 1-м уровне `circular`/`poly_rotor` мгновенно переключают ветку внутри `nfqws2` (1–3 с); на 2-м — фоновый сторож (`canary=1`) каждые 60 с проверяет включённые пресеты, `YouTube API` (`youtubei`) и подсети `GGC`, публикует события в Центр уведомлений (`🔔`) и при двойном сбое запускает авторемонт (пауза `30 мин`, не срабатывает при падении WAN); на 3-м — кнопка **«🚑 Починить сейчас»** (`repair_now`).

Если YouTube-видео зависает на 15–20 секунд при старте, провайдер может молча дропать SYN к части подсетей `googlevideo.com`. Модуль строит карту таких IP и отдаёт клиенту быстрый TCP RST, чтобы плеер выбрал живой узел. Начиная с `v0.48.12` защита включена по умолчанию и при необходимости настраивается в разделе **«🩺 Диагностика и Система» → «☠️ Мёртвые кластеры googlevideo»**.

### История поиска и эволюция

«Эволюция» создаёт новые комбинации (включая техники TSPU 3.0 и `zapret-wizard-dpi.lua`), хранит память геномов с разбивкой и фильтрацией по каждому пресету (`by_target`, `target`), показывает живой журнал прогона с прогрессом по каждому тесту стабильности и устойчивым опросом `rpcd`, а также поддерживает модалку **«Спросить перед применением»**. Плановое обучение (**«🗓 Обучение»** с выбором произвольного времени `HH:MM`, по умолчанию `06:10`, пропускает выключенные пресеты) можно включать и отключать в UI (`cron_evolve`); `health_tick` работает каждые 30 минут.

### Каталог геномов по ASN

В [каталоге геномов](<./genomes/>) можно загружать проверенные комбинации под вашего провайдера и делиться своими:

- **Забрать готовые геномы:** кнопка **«🌐 Каталог по ASN»** во вкладке **«Эволюция»** или по SSH:
  ```sh
  blockcheckw-helper catalog_fetch            # определить ASN автоматически
  blockcheckw-helper catalog_fetch AS25490    # указать ASN вручную
  ```
- **Поделиться своими в 1 клик (начиная с `v0.48.18`):** **«📤 Опубликовать в каталог» → «⬆ Загрузить на GitHub»** или тумблер **«Автозагрузка геномов на GitHub после эволюции»** (или `blockcheckw-helper catalog_upload`). Аккаунты GitHub и Cloudflare пользователю не нужны; домашний публичный IPv4 автоматически удаляется из строки провайдера, а проверка аргументов и обновление `genomes/` происходят автоматически.

Импорт не заменяет проверку в вашей сети. Подробнее — [genomes/README.md](<./genomes/README.md>).

## Команды

```sh
blockcheckw-helper doctor        # окружение: nftables, движок, служба, права, автозапуск
blockcheckw-helper selftest      # живая проверка: статус, HTTP-код, байты, DNS, контрольный сайт
blockcheckw-helper class         # сравнение 9 базовых приёмов desync
blockcheckw-helper youtube_audit # веб + превью + API + CDN
blockcheckw-helper quic_mode fake # fake QUIC Initial вместо глобального reject
blockcheckw-helper netcheck      # CIDR-whitelist, обрезка 16 КБ, подмена DNS и transport_class
blockcheckw-helper transport_check [домен]  # раздельная диагностика sni / ipdrop / freeze
blockcheckw-helper yt_multinode [N]         # сбор и проверка реальных Google GGC-узлов без ISP-кэшей
blockcheckw-helper autosetup     # подбор YouTube и Discord с нуля
blockcheckw-helper evolve        # синтез новых комбинаций (--no-apply — без переключения)
blockcheckw-helper catalog_upload # отправить подтверждённые геномы в общий каталог GitHub
blockcheckw-helper custom_preset_list # список пользовательских пресетов custom_*
blockcheckw-helper live_health   # состояние автопилота, YouTube API и GGC-подсетей
blockcheckw-helper repair_now [пресет] # мгновенная диагностика и ремонт пресета
blockcheckw-helper evidence --markdown  # отчёт для матрицы провайдеров
blockcheckw-helper toggle <сервис>      # включить/выключить обход для сервиса
blockcheckw-helper pkg_update    # обновление подписанным пакетом
```

`class` показывает реакцию сети на пробы — это ориентир, а не точное определение оборудования провайдера. Разбор техник: [docs/ANALYSIS-2026-11.md](<./docs/ANALYSIS-2026-11.md>), журнал изменений подсистем (`0.48.10`–`0.50.1`): [docs/CHANGES-2026-12.md](<./docs/CHANGES-2026-12.md>).

## Что проверено

### Версия 0.50.0

- **Xiaomi Mi Router AX3000T / OpenWrt 25.12.6** (`aarch64_cortex-a53`, `AS25490`): живая проверка обновлённого LuCI-интерфейса в Google Chrome (`0` ошибок консоли, `page-errors` и HTTP `>= 400`) по всем 5 вкладкам («🎛 Пульт и Сканер», «🧬 Эволюция», «📋 Списки доменов», «📜 Журнал», «🩺 Диагностика и Система»), центр уведомлений `🔔`, переключение светлой/тёмной тем (в т.ч. поверх темы `footstrap`), автопилот (`canary_status` `alive: 1`, `live_health`: `YouTube`/`Discord`/`Instagram` HTTP `200`, `ytapi` `HTTP 405`), а также полный цикл создания, чтения и удаления пользовательского пресета `custom_*`.

### Версия 0.49.0

- **Xiaomi Mi Router AX3000T / OpenWrt 25.12.6** (`aarch64_cortex-a53`, `AS25490`): живой бенчмарк всех 5 техник собственного модуля `zapret-wizard-dpi.lua` (`temporal_choke`, `sni_shadow_overlap`, `tls_rec_poison`, `poly_rotor`, `data_phase_shield + tls_rec_poison`) на `www.youtube.com` (`HTTP 200`, `960–964 КБ`, `0.598s`–`1.072s`) и `workers.dev/health` (`HTTP 200`), а также (`v0.48.15`–`v0.48.18`) прямая загрузка 7 геномов в GitHub, чистый **«📜 Журнал прогона»**, `transport_check`, `netcheck`, `yt_multinode`, Family 12 TSPU 3.0, жадный `circular-builder.lua` (`rotor` + `nld=3`) и `evolve_start`/`evolve_stop`.

- **Routerich AX3000 / OpenWrt 25.12.6** (`Ростелеком AS12389`): служба `nfqws2` (6 сервисов + Discord Voice), QUIC, автоподбор и перезапуск, `test preset_youtube`, `test builtin`, `genome_apply` с проверкой и откатом, Browser E2E в LuCI без ошибок JS/ubus.
- **Установка с нуля** проверена на чистом OpenWrt 25.12.6 x86_64 (`v0.48.4`): опубликованный `install.sh` проверил подпись, поставил пакет и зависимости, helper и движок на месте (в релизах ≥ `0.48.6` включены retry загрузок и правки инсталлятора).
- **Автообновление** проверено на живом роутере цепочкой 0.46.7 → 0.47.5 (несколько последовательных обновлений подписанным пакетом, в т.ч. установленным helper-ом), служба после обновления остаётся рабочей.
- По отчётам сообщества в [матрице провайдеров](<./docs/PROVIDER-MATRIX.md>) подтверждена работа на **Xiaomi Mi Router 3 Pro** (`mt7621`, `OpenWrt 24.10.0`, `Ростелеком AS21017`), **netis NX32U** (`МегаФон AS12714`) и **netis N6 V2** (`Уфанет AS24955`).
- Офлайн-регрессии: lifecycle (включая BusyBox `ash`), атомарный I/O списков, `transfer_probe.lua`, фоновые задачи, UI LuCI, эволюция и тесты Rust-сканера.

<details>
<summary>Ограничения проверок</summary>

Ограниченная HTTP-проба подтверждает передачу контрольного образца, но не гарантирует воспроизведение видео или полную ёмкость канала. Если провайдер жёстко блокирует все адреса сервиса (SYN-drop), desync-стратегии не помогут.

</details>

Проверки сканера, службы и упаковки: [CI](<./.github/workflows/ci.yml>) и [release-пайплайн](<./.github/workflows/build.yml>). Актуальные статусы — в [Actions](https://github.com/prostoy23rus/zapret2wizard/actions).

## Поддерживаемые архитектуры

Релизы содержат пакеты (`.apk`, `.ipk`) и бандлы для пяти архитектур: `aarch64_cortex-a53`, `arm_cortex-a7`, `x86_64`, `mipsel_24kc`, `mips_24kc`.

Движок `nfqws2` в репозитории есть также для `aarch64`, `arm`, `x86_64`, `mips`, `mipsel`, `mips64`, `riscv64`, `ppc`; для нестандартных субтаргетов сканер собирается вручную по [docs/PACKAGING.md](<./docs/PACKAGING.md>).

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
cloudflare/genome-relay/ общий шлюз (Cloudflare Worker) для прямой загрузки геномов в GitHub
scripts/                 скрипты сборки, CI-проверок и слияния каталога (`merge_genome_catalog.py`)
skills/, docs/           база знаний по zapret2, матрица провайдеров и гайды
.github/workflows/       CI, сборка релизов/feed и автоприём геномов (`genome-intake.yml`)
```

## Благодарности

- [bol-van/zapret2](https://github.com/bol-van/zapret2) — движок `nfqws2` и Lua-библиотеки.
- [rcd27/blockcheckw](https://github.com/rcd27/blockcheckw) — исходный сканер, который вырос в этот проект.
- [saitkul/tspu-class-test](https://github.com/saitkul/tspu-class-test) — идея матрицы «класс ТСПУ» и техники TSPU 3.0 (`sni`/`ipdrop`/`freeze`, `tls_client_hello_clone`, `send:repeats=2`, `rotor`, мульти-узловой `circular` с `nld=3`).

## Лицензия

MIT — см. [LICENSE](<./LICENSE>).
