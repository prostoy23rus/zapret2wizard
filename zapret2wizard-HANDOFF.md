# Zapret2Wizard — отчёт и передача контекста другой модели ИИ

**Дата:** 23 ноября 2026 года, Europe/Moscow.  
**Проект:** [prostoy23rus/zapret2wizard](https://github.com/prostoy23rus/zapret2wizard).  
**Локальный репозиторий:** E:/AI/zapret2wizard.  
**Назначение:** продолжить работу без повторного аудита, потери исправлений и ошибочного отождествления локальной, опубликованной и установленной версии.

> Главный факт для продолжения: исходные исправления и README уже опубликованы. Последняя правка уведомления обновления — коммит **4c7072d**, установленный на роутере только как UI-патч, **пока не отправлен на GitHub**.

## 1. Быстрый снимок текущего состояния

| Объект | Подтверждённое состояние |
|---|---|
| Локальная ветка | publish/0.37.10 |
| Локальный HEAD | **4c7072de83e59e52ac0a05e2740de7fde6839675** |
| Удалённая main, перепроверена при подготовке отчёта | **5f9c856413f6827c523fe251330e47af9da8351a** |
| Последний публичный релиз | **v0.37.11**, не draft и не prerelease |
| Тег v0.37.11 | annotated tag 86aa03594588511762035458d27199304359ff9b → commit 74f2f4abbbe51440007ed4354c5d6285796da920 |
| Тег v0.37.10 | сохранён, не переписывался; target a06478d |
| Рабочее дерево tracked | чистое относительно локального HEAD; staged diff отсутствует |
| Предсуществующие untracked | сохранены; перечислены ниже; не включать автоматически |
| Последнее наблюдение роутера | служба running; три экземпляра nfqws2; метаданные приложения 0.37.11, но база APK 0.37.10-r3 |
| Последняя операция на устройстве | замена **только LuCI JavaScript**; без обновления пакета, рестарта службы, reboot или uninstall |

Данные о роутере — **последнее зафиксированное наблюдение этой сессии**, а не обещание неизменности устройства в будущем. В рамках подготовки этого отчёта повторное подключение и изменения роутера не выполнялись.

## 2. Запросы пользователя и выполненные этапы

1. Провести аудит всех GitHub issues и комментариев проекта версии 0.37.9.
2. Исправить все подтверждённые дефекты, используя предоставленный роутер для ограниченных проверок, сохранив пользовательскую и чужую конфигурацию.
3. Обновить GitHub и Releases.
4. Актуализировать README и заменить устаревшие скриншоты качественными рендерами. Пользователь выбрал стиль **графит + бирюза**.
5. Объяснить предложение обновления и исправить UI: показывать установленную и доступную версии, а не только целевую.
6. Составить этот отчёт для передачи другой модели.

Аудит, ремонт, публикация, README и UI-исправление выполнены. Не следует начинать весь аудит заново только потому, что часть ранних промежуточных отчётов содержит прежние статусы.

## 3. Исходный аудит и исправленные дефекты R1–R12

Аудит выполнен на baseline **b9aa19f466641d9b8ed3f820e8f626bda91124eb / 0.37.9**: прочитаны 10 issues, 59 комментариев, 17 скриншотов, предложенные diff/script; проведены изолированные воспроизведения. Исторические номера строк в исходном аудите относятся к старой ревизии, не к текущим файлам.

[Полный исходный аудит](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/REPORT.md>) — снимок **до исправлений**, его формулировки «текущий дефект» нельзя автоматически переносить на HEAD.

| ID | Что было | Что сделано |
|---|---|---|
| R1 | UI сообщал об удалении до результата, оставлял пакет/init/autostart | Общий владелец удаления, определение apk/opkg/bundle, штатные stop/disable, терминальный статус и проверка принадлежащих ресурсов |
| R2 | Stop убивал процессы, оставляя procd supervision | Публичный lifecycle через init/procd; проверяется фактическая остановка, автозапуск пользовательским Stop не отключается |
| R3 | Оборванный или недостаточный HTTP-ответ мог стать optimal | Общий transfer probe: curl exit, финальные заголовки, framing, bytes, полнота и достаточность образца раздельны |
| R4 | Speedtest придумывал объём/скорость и подменял primary успешным fallback | Только измеренные значения; неизвестные данные явно неизвестны; primary/fallback раздельны; никаких обещаний качества видео по пробе |
| R5 | В память попадал первый, а не принятый кандидат | Идентичность принятого рецепта связывает конфигурацию, стабильность, восстановление и память; откат не засчитывается как успех нового рецепта |
| R6 | auto_dns=0 не запрещал все автоматические DNS-записи | Общий владелец DNS учитывает opt-out; журнал принадлежности отделён от самого домена |
| R7 | Разные пути очищали разные QUIC/nft/DNS-ресурсы | Каноническая очистка; современная QUIC-схема; чужие и неизвестные записи не удаляются по сходству |
| R8 | Слишком широкая очистка cron затрагивала watchdog | Точные команды/маркеры приложения, а не общее слово watchdog |
| R9 | Наличие hostlist выдавалось за активную обработку | Раздельные exists/attached/enabled/service_running/runtime_verified; видимые предупреждения |
| R10 | Исключения были привязаны не ко всем управляемым профилям | Согласованная привязка глобальных исключений, включая дополнительные профили |
| R11 | Непроверяемые/неатомарные изменения списка и ложная активация | Same-directory staging + проверенная замена, revision guard, ошибки не затирают прежние байты; saved и restart отделены |
| R12 | Пустой список мог создавать некорректный JSON/счётчик | Один числовой счётчик; пустые списки возвращают count:0 и domains:[] |

Дополнительно:

- Намеренно пустые существующие списки не заполняются повторно через ensure/read; отсутствующий положительный hostlist не превращает профиль в глобальный.
- Убрано создание legacy QUIC при открытии окна списков: LuCI после Stop не возвращает сетевые эффекты.
- На реальном OpenWrt обнаружено отсутствие cksum; ревизии списков переведены на валидированный SHA-256 через доступный sha256sum. Отказ вычисления hash до commit не меняет файл и не запускает рестарт.
- Отчёты сканера изолированы через BCW_REPORT_DIR для конкретного запуска; «самый свежий» чужой отчёт из /root не выбирается.
- Первичная автонастройка учитывает только нетронутый автоматически созданный Instagram; явные пользовательские стратегии, включая disabled, сохраняются.
- Неподтверждённый случай issue #6 не объявлен исправленным. Предложение issue #8 с dead-edge/RST-/24 не реализовано. Несовместимый патч из #7 не копировался.

## 4. Канонические владельцы и важные файлы

Не добавляйте новые конкурирующие реализации той же ответственности.

| Ответственность | Основной файл |
|---|---|
| Штатный runtime start/stop | [init-скрипт](<E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard>) |
| Общий lifecycle, locks, teardown, provenance | [lifecycle.sh](<E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/lifecycle.sh>) |
| HTTP facts, completeness, policy | [transfer_probe.lua](<E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/transfer_probe.lua>) |
| Атомарное хранение и подсчёт hostlist | [hostlist_io.sh](<E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/share/zapret2wizard/hostlist_io.sh>) |
| Оркестрация, accepted candidate, DNS, hostlists, update API | [blockcheckw-helper](<E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper>) |
| LuCI, включая новую разницу версий | [main.js](<E:/AI/zapret2wizard/openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js>) |
| Изоляция отчётов Rust | [report_paths.rs](<E:/AI/zapret2wizard/src/cmd/scan/report_paths.rs>) и [scan.rs](<E:/AI/zapret2wizard/src/cmd/scan.rs>) |
| Пакеты/hooks | [build.py](<E:/AI/zapret2wizard/packaging/build.py>), [build-apk.sh](<E:/AI/zapret2wizard/packaging/build-apk.sh>), [build-ipk.sh](<E:/AI/zapret2wizard/packaging/build-ipk.sh>) |

Ранний локальный repair-коммит **462f712ca621f86164b55b94a7829e8cc41a0abf** сохранён в локальной ветке main, но **не публиковался как предок удалённой main**. Для публикации было создано чистое итоговое дерево поверх исходного remote baseline, чтобы не отправить промежуточные внутренние сведения. История не переписывалась force-push/reset/rebase; исходная локальная ветка сохранена.

## 5. GitHub: опубликованные коммиты и Releases

| Коммит | Смысл | Публикация |
|---|---|---|
| a06478d0e4c6fb3c99b3c05d6fd000e01b60d747 | Итоговые ремонты, тесты, release notes, CI, очищенные публичные записи | GitHub main; target v0.37.10 |
| 73bece1de3c91c98413d4fbfd8349eb34fcced29 | Изоляция теста timeout от встроенных applets standalone BusyBox | GitHub main |
| b96968a887d89905ce412395bb0505bd1de59d3d | Production portability fix awk в lifecycle, метаданные 0.37.11 | GitHub main |
| 74f2f4abbbe51440007ed4354c5d6285796da920 | Тест запускает приватную 0755-копию bundled engine | GitHub main; target v0.37.11 |
| 5f9c856413f6827c523fe251330e47af9da8351a | README и четыре новых SVG-рендера | Текущая удалённая main |
| 4c7072de83e59e52ac0a05e2740de7fde6839675 | Понятное уведомление установленная/доступная версия + тест + CI wiring | **Только локально**, уже развёрнуто как UI-патч на роутере |

Релизы:

- [v0.37.10](https://github.com/prostoy23rus/zapret2wizard/releases/tag/v0.37.10) сохранён без переписывания.
- [v0.37.11](https://github.com/prostoy23rus/zapret2wizard/releases/tag/v0.37.11) — latest на последней проверке публикации.
- В каждом проверенном релизе 13 assets: 3 APK + 3 IPK + 3 bundle + 3 scanner tarball + SHA256SUMS. Цели: aarch64_cortex-a53, arm_cortex-a7, x86_64.
- Все 12 записей manifest v0.37.11 проверены скачиванием; совпали также GitHub asset digests. Текст release body соответствует authored notes. Семь основных файлов опубликованного ARM64 bundle побайтово совпали с source на момент проверки.
- APK v0.37.11 ARM64: SHA-256 **ee737c9afa2a6c546b068a79a614ff90cb7c0c597ff6b68b49046b61feaf5123**. Это не hash ранее установленного локального v0.37.10-r3.

Публичные доказательства:

- [Полный CI на 74f2f4a — success](https://github.com/prostoy23rus/zapret2wizard/actions/runs/45246474740).
- [Сборка/публикация v0.37.11 — success](https://github.com/prostoy23rus/zapret2wizard/actions/runs/45247230432).
- Эти green runs **не покрывают последующий локальный 4c7072d**. Нельзя выдавать их за hosted CI нового UI-патча.
- Issues не закрывались автоматически, комментарии от пользователя не публиковались.

### Что выявил hosted CI и как исправлено

1. Ubuntu busybox-static 1.37.0-7ubuntu1 умеет находить встроенный timeout вне PATH. Отсутствие timeout в фикстуре оказалось ложной предпосылкой. Исправлен только тестовый lookup/выполнение менеджеров, рабочий bootstrap не изменялся.
2. Static BusyBox awk отвергал slash-in-bracket spelling в regexp literal. Исправлена production cron-строка: ровно три экранирования slash, без расширения принадлежности. Проверены 21 строка и одинаковые результаты system/dynamic/static awk.
3. Git хранит engine как 100644; Windows-mounted workspace делал прямой запуск возможным, чистый Linux checkout — нет. Тест теперь копирует тот же engine во временный каталог и выставляет 0755, как установщик; tracked engine не менялся.
4. Полная новая матрица прогнана из чистого git archive на Linux-файловой системе с официальным static BusyBox, а не только из Windows/WSL mount. Все семь Python suites, Lua и UI прошли.

## 6. README и новые изображения

[README](<E:/AI/zapret2wizard/README.md>) актуализирован и опубликован коммитом 5f9c856:

- Убраны ложное «без зависимостей», абсолютные обещания совместимости и универсальные диагнозы по числу процессов/HTTP000.
- Результаты на Routerich для 0.37.10-r3 отделены от более поздней 0.37.11.
- Поддержка готовых пакетов честно ограничена тремя целями; наличие engine для иных архитектур не равно готовому пакету или runtime acceptance.
- Уточнено плановое обучение: helper cron задаёт 06:10 по локальному времени роутера. **В LuCI осталась старая подпись 04:23; она не исправлялась в документационной задаче.** Это известное небольшое расхождение, а не доказательство изменения фактического cron.
- Ровно четыре уникальных кликабельных SVG в стиле графит + бирюза; это продуктовые иллюстрации, не screenshots и не доказательства сетевого успеха.

Изображения:

- [hero-render.svg](<E:/AI/zapret2wizard/docs/images/hero-render.svg>) — изометрический роутер и домашние устройства.
- [verification-render.svg](<E:/AI/zapret2wizard/docs/images/verification-render.svg>) — кандидат → передача → решение.
- [lists-render.svg](<E:/AI/zapret2wizard/docs/images/lists-render.svg>) — файл, привязка, включение и работа службы отдельно.
- [lifecycle-render.svg](<E:/AI/zapret2wizard/docs/images/lifecycle-render.svg>) — Stop → Check → Start.

SVG self-contained, без scripts/external embedded assets/персональных IP. Старые PNG не удалялись, но из README больше не используются. GitHub страница открыта настоящим Chrome: все четыре SVG загружены; проверены desktop 1440 и mobile 390, горизонтального переполнения страницы нет. На телефоне детали изображения мелкие, поэтому есть full-size links и текстовые пояснения.

## 7. Последняя UI-правка уведомления обновления

Проблема: helper уже отдавал current_version и latest_version, но баннер и кнопка показывали лишь целевую версию; пользователю было непонятно, что установлено.

Исправлено локальным коммитом **4c7072d**:

- В баннере, кнопке и подтверждении: **«Установлена: v0.37.10 → Доступна: v0.37.11»**.
- При совпадении: **«Установлена: v0.37.11 · Обновлений нет»**.
- При пустых/неверных данных или ошибке не показывается вымышленная 0.15.x и не заявляется успешная проверка.
- Свежий current_version из ответа helper обновляет подпись; latest_version не используется как установленная.
- Ошибка повторной проверки сбрасывает старый признак available и прячет устаревший баннер.
- Нажатие обновления сначала открывает сравнение/подтверждение; Cancel не запускает установку. Ранее функция подтверждения существовала, но callbacks вызывали установку напрямую.
- Длинная кнопка и строки версий переносятся на mobile.

Изменены только UI, [новый VM-тест](<E:/AI/zapret2wizard/tools/test_update_notice_ui.js>) и его запуск в [CI](<E:/AI/zapret2wizard/.github/workflows/ci.yml>). Helper, механизм сравнения номеров и пакетный менеджер не менялись. Новая версия пакета/release для этой правки не создавалась.

### Как проверена UI-правка

- Actual-source VM-тест: обе версии, свежие данные, confirmation/cancel, equal/no-update, null/empty/non-string версии, ошибка после available, отсутствие fabricated fallback.
- Соседние UI-наборы post-update/lifecycle/transfer/hostlist и node syntax check — PASS.
- Независимое source/diff review без блокирующих замечаний.
- На роутере заменён только static JavaScript с резервной копией старого файла.
- В реальном LuCI наблюдалась actual ветка «Установлена: v0.37.11 · Обновлений нет».
- Ветка обновления 0.37.10 → 0.37.11 проверена **тестовым перехватом только ответа check_update в браузере**. Это не фактическая версия устройства и не установка пакета.
- Desktop 1440 и mobile 390: сравнение видно, обрезания в проверенной строке нет; page_errors=[], mutating_commands=[].
- До/после UI deployment и после browser verification совпали hashes конфигураций и состояние procd с PID; служба не перезапускалась.

## 8. Состояние роутера: три разных вида версии

Последнее зафиксированное устройство: Routerich AX3000 v1, OpenWrt 25.12.6, kernel 6.12.112, mediatek/filogic, ARM64, Lua 5.1.5, curl 8.23.0.

**Не путать:**

1. База APK последнего чтения: **zapret2wizard-0.37.10-r3 [installed]**.
2. Метаданные приложения /usr/share/blockcheckw/version.json: **0.37.11**.
3. LuCI main.js дополнительно заменён UI-патчем из локального **4c7072d**.

Расхождение APK и метаданных подтверждено. Метаданные 0.37.11 и изменённый lifecycle уже присутствовали **до** последнего UI deployment. В этой сессии не установлено, каким именно внешним/пользовательским действием они были обновлены между прежней проверкой 0.37.10 и UI deployment. **Не приписывать этот переход последней операции: она меняла только main.js.** Runtime наблюдения не доказывают полную штатную установку APK 0.37.11.

Последние зафиксированные hashes:

| Объект устройства | SHA-256 |
|---|---|
| main.js после UI-патча | ff58f62c6f6488ec354594a93a33162d40ef8e6763d0c99e952818b7568f1723 |
| blockcheckw-helper | a09870689c110859418aaf469d0fa2588b3cefa480af448fe3684a6664cbe297 |
| lifecycle.sh последнего чтения | cbec0dc2d8e4fa35db923fb9c91926907565f3717382a1404118188a85547b00 |
| version.json перед/после UI deploy | 0b7e256f124926537a09659d002e0bfcc05c6952b278f2af67faac10ec54b6b5 |

UI-резервная копия находится во временном приватном каталоге роутера, точное место в deployment evidence. Не полагаться на /tmp после reboot; при продолжении сначала проверить наличие. Пароль и токены не включены в отчёт; получать доступ из безопасного контекста пользователя, не писать секреты в команды, файлы, logs или Git.

## 9. Что реально проверено на устройстве

Для установленного и проверявшегося 0.37.10-r3:

- Stop снимает procd supervision/движки/собственные nft-таблицы; ожидание после respawn-интервала не возвращает их. Настройка автозапуска сохранена.
- Реальный LuCI reload и открытие hostlist modal при stopped не возвращают QUIC/движки/legacy include; Start возвращает три экземпляра.
- Чужие nft-таблицы fw4, https_dns_proxy_notrack, steer сохранены.
- Lua5.1: 282 assertions; curl-loopback сохраняет код HTTP и факты передачи, не превращая HTTP error в успех.
- Private temporary test lists: clear → slow ensure → fast ensure → direct ensure сохраняет все восемь пустыми. Настоящие списки пользователя не очищались.
- User и exclusions читаются, редактор открывается. Последний исходный live read до обновления метаданных: User33/exclude631.
- Сеть, DHCP, root cron и hosts сохранены. Пользовательские recipes/enabled не заменялись; четыре плановые привязки global excludes добавлены. Firewall интерпретировался отдельно: менялась только управляемая QUIC-политика.
- Реальный YouTube check: полностью получено 941823 байта, но ниже контрольного порога — all_ok=false/playback=unknown. Успешный fallback2MiB не подменил primary failure.

Это подтверждает исправление службы и честность диагностики, **не восстановление воспроизведения YouTube**.

## 10. Матрица выполненных тестов и ограничения

Основная завершённая регрессия:

| Набор | Результат |
|---|---|
| Rust lib | 353 PASS |
| scanner report paths | 10 PASS |
| cargo fmt / clippy | PASS |
| Lifecycle | 33 PASS |
| State | 12 PASS |
| Hostlist integration | 15 PASS |
| Hostlist I/O | 18 PASS |
| Helper transfer | 12 PASS |
| Loopback transfer | 15 PASS |
| Pure Lua transfer | 282 assertions PASS |
| Engine lifecycle / helper / timeout / init | 25 / 20 / 23 / 5; sh и ash соответствующих наборов PASS |
| UI VM | lifecycle, transfer11, hostlist states/save outcomes, post-update — PASS |
| Update-notice VM | новый набор в 4c7072d — PASS |
| Clean Linux archive + official BusyBox static | все семь Python suites + Lua + три UI PASS |
| Hosted CI на 74f2f4a | success; ссылка выше |

Не выдавать за проверенное:

- Интерактивное видео, качество/ёмкость канала и все условия провайдера.
- Разрушительное удаление или reboot живого роутера.
- Полная свежая установка и hooks на всех архитектурах.
- Что наличие процесса/nft доказывает обработку конкретной ревизии hostlist.
- Power-loss durability/fsync: проверялась атомарная видимость, не потеря питания.
- Что поздние наблюдения метаданных 0.37.11 доказывают весь acceptance первоначальной 0.37.10 для новой версии.

Остаточные риски: внезапный kill операции может оставить fail-closed lock/fence; старый curl может превысить byte budget на проводе до обнаружения, но такой результат не считается успехом. Не добавлять обходные fallback-цепочки ради зелёного результата.

## 11. Артефакты и где искать доказательства

Основной приватный каталог: E:/deepseek2/zapret2wizard-issue-audit-2026-11-23. Он **не входит в Git** и может содержать персональную конфигурацию. Не публиковать целиком.

| Что нужно | Файл |
|---|---|
| Исходный аудит | [REPORT.md](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/REPORT.md>) |
| Итог исходных ремонтов | [REPAIRS.md](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/REPAIRS.md>) |
| Публикация .11 | [PUBLISH-RESULT.md](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/PUBLISH-RESULT.md>) — исторический checkpoint, не новейшая версия устройства |
| Проверенные assets .11 | [verification.json](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/published-v0.37.11/verification.json>) |
| Реальный Stop/UI/Start | [router-final-ui-lifecycle.json](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/router-final-ui-lifecycle.json>) |
| Пустые списки, real shell | [router-empty-fixture.json](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/router-empty-fixture.json>) |
| Перед/после UI deployment | [update-notice-ui-deploy.json](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/update-notice-ui-deploy.json>) |
| Actual/fixture browser evidence | [update-notice-browser.json](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/update-notice-browser.json>) |
| Неизменность runtime/config после UI проверки | [update-notice-final-check.json](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/update-notice-final-check.json>) |
| Баннер desktop/mobile | [desktop](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/update-notice-desktop.png>), [mobile](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/update-notice-mobile.png>) — **тестовый ответ версий** |
| Подтверждение, отмена без установки | [confirmation](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/update-notice-confirmation.png>) — **тестовый ответ версий** |
| Actual no-update | [actual-current](<E:/deepseek2/zapret2wizard-issue-audit-2026-11-23/update-notice-actual-current.png>) |
| Новый README на реальном GitHub | [desktop](<E:/deepseek2/readme-renders-preview/github-published-desktop.png>), [mobile](<E:/deepseek2/readme-renders-preview/github-published-mobile.png>) |

Резервные копии исходной deployment/config и package DB сохранены вне репозитория; они приватны. Не выкладывать их как assets и не разворачивать целиком на другом роутере.

## 12. Git-сохранность и запреты для продолжения

Предсуществующие untracked на момент отчёта (имена в literal-блоке, не новый deliverable):

~~~text
packaging/__pycache__/
references/
release_0.36.33.md
report_zapret2wizard_full_testing_2026-11-21.md
report_zapret2wizard_runtime_2026-11-21.md
report_zapret2wizard_summary_2026-11-21.md
~~~

Они не относятся к текущей задаче. Не использовать broad git add, git clean/reset/force-push, auto-stash или автоматический rebase. В репозитории один рабочий checkout; исходная локальная main с ремонтным коммитом сохранена, текущая ветка publish/0.37.10. Не удалять её по названию как «временную» без проверки интеграции и намерения пользователя.

Не удалять/перезагружать/сбрасывать роутер. Не менять user hostlists/стратегии ради теста. Не сохранять пароль и GitHub token в файлы, CLI arguments, отчёты или Git. Получение GitHub credentials ранее делалось через git credential helper с обработкой только в памяти.

## 13. Что следующей модели делать дальше

**Если новый запрос отсутствует — ничего дополнительно не устанавливать и не публиковать.** Отчёт — передача контекста, не разрешение на новые изменения.

Если пользователь попросит продолжить:

1. Сначала проверить git status/HEAD/remote; текущий локальный 4c7072d на один коммит впереди опубликованной main.
2. Решить с учётом запроса, публиковать ли локальный UI fix. Не заявлять, что он уже в GitHub или assets v0.37.11.
3. Перед публикацией повторить новый и соседние UI-тесты. Не переписывать существующие v0.37.10/v0.37.11; для обновлённого пакета выпустить новый patch tag по разрешённому процессу.
4. Если задача — полноценное обновление роутера, явно учесть APK/hotfile mismatch, сделать свежий backup и проверить package hooks/.apk-new/config preservation. Нельзя просто переписать version.json, чтобы скрыть несоответствие.
5. Независимо от версии продолжать различать transport reachability, completeness, sample sufficiency, playback и channel capacity.
6. Можно отдельно исправить старую подпись 04:23 в LuCI на фактические 06:10, но только в подходящем пользовательском scope; она не мешает завершённой правке уведомления.

### Минимальные безопасные команды начала (локально)

~~~powershell
git -C E:/AI/zapret2wizard status --short
git -C E:/AI/zapret2wizard log -6 --oneline
git -C E:/AI/zapret2wizard ls-remote origin refs/heads/main
~~~

### Тесты последнего UI-патча (из корня репозитория)

~~~sh
node tools/test_update_notice_ui.js
node tools/test_engine_update_ui.js
node tools/test_lifecycle_ui.js
node tools/test_transfer_ui.js
node tools/test_hostlist_integration.js
node --check openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js
~~~

## 14. Граница доверия к этому отчёту

Отчёт составлен по текущему git readback, опубликованным refs, прочитанным release notes и сохранённым результатам выполненных проверок. Исторические утверждения маркированы контекстом; поздний переход метаданных устройства не приписан неизвестному действию. Успешные тесты и наличие файлов не подменяют эксплуатационную эквивалентность и не гарантируют работу конкретного провайдера.

**Итог:** ремонт и публичная документация завершены; UI уведомления исправлен, локально закоммичен и развёрнут на роутере; единственная очевидная незавершённая публикационная возможность — отправить 4c7072d и при необходимости оформить новую версию, если это попросит пользователь.
