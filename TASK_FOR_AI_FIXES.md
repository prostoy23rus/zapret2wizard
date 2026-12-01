# ТЕХНИЧЕСКОЕ ЗАДАНИЕ ДЛЯ РАЗРАБОТЧИКА (AI / ENGINEER)
## Исправление критических дефектов сканера, валидации и мониторинга службы zapret2wizard

---

## 1. Контекст и окружение проекта

* **Репозиторий:** `zapret2wizard` (текущая стабильная ветка `publish/0.37.10`, опубликованный релиз `v0.37.11`).
* **Архитектура проекта:**
  * **Frontend (LuCI UI):** `openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js` (чистый ES5 / LuCI API).
  * **Оркестратор (Shell / POSIX `ash` / Busybox):** `openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper`.
  * **Модули зондирования и эволюции (Lua 5.1/LuCI):**
    * `/usr/share/zapret2wizard/transfer_probe.lua`
    * `/usr/share/zapret2wizard/evolve.lua`
  * **Сканер стратегий (Rust):** бинарник `blockcheckw` (`src/` в корне репозитория).
  * **Конфигурации пресетов:** `openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json` и `strategies/zapret2_presets.json`.
* **Целевая система:** OpenWrt 25.12.x (`aarch64_cortex-a53`), менеджер пакетов `apk` (Alpine Package Keeper), бэкенд `nftables`, ядро Linux 6.12.x.
* **Сетевые условия провайдера:** ПАО «Ростелеком» (AS12389) и большинство провайдеров РФ с ТСПУ:
  * Веб-интерфейс `www.youtube.com` отдаётся напрямую без блокировок по TLS.
  * Видео-CDN `*.googlevideo.com` и `manifest.googlevideo.com` блокируются/замедляются ТСПУ (дроп пакетов / сброс соединений).

---

## 2. Перечень задач и дефектов для исправления

---

### ЗАДАЧА 1 (CRITICAL): Сканер не ищет стратегии для YouTube (выдаёт 0 стратегий / "Nothing to scan")

#### Симптомы:
При нажатии кнопки «Подобрать стратегию» для YouTube в веб-интерфейсе LuCI процесс завершается за несколько секунд с результатом: `«Стратегий не найдено» (0 шт.)` или `All protocols are available without bypass. Nothing to scan.`

#### Корневая причина (Root Cause):
1. В `zapret2_presets.json` параметр `domain` для `preset_youtube` задан как `"www.youtube.com"`.
2. Функция `cmd_start` в `blockcheckw-helper` вызывает:
   ```bash
   /usr/bin/blockcheckw scan -d www.youtube.com -p tls12,tls13
   ```
3. Сканер в `src/cmd/scan.rs` (строки 220–280) проводит предварительный тест **Baseline (без десинка)**. Так как веб-интерфейс `www.youtube.com` не блокируется ТСПУ, соединение проходит успешно по всем протоколам. Список `blocked_protocols` оказывается пустым.
4. В `src/cmd/scan.rs` (строка 277) срабатывает ранний выход:
   ```rust
   if blocked_protocols.is_empty() {
       screen.println("All protocols are available without bypass. Nothing to scan.");
       // Возвращает JSON: outcome: "not_blocked", strategies: []
       return;
   }
   ```
   Сканер возвращает 0 стратегий, даже не переходя к фазам перебора и тестирования обхода.
5. В `blockcheckw-helper` (строка 1506) автор оставил комментарий:
   ```bash
   # AI/Spotify: базовый домен может открываться без обхода, а CDN —
   # нет. Сканер по базовому домену скажет "not_blocked" и не станет
   # искать. Проверяем все эндпоинты пресета и при необходимости
   # переключаем домен сканирования на заблокированный CDN.
   ```
   Однако код переключения на заблокированный CDN так и не был реализован.

#### Что необходимо сделать:
1. В `openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper` в функции `cmd_start` (а также в `cmd_start_bg`):
   * Для `preset_youtube` (и других пресетов, где базовый домен не блокируется) реализовать проверку эндпоинтов пресета (например, `manifest.googlevideo.com` или `googlevideo.com`).
   * Если базовый домен не заблокирован (`not_blocked`), сканер должен автоматически переключать цель проверки на заблокированный CDN-домен (`googlevideo.com` / `manifest.googlevideo.com`), либо для YouTube целевым доменом сканера по умолчанию должен выступать `googlevideo.com`.
2. Синхронизировать конфигурацию в:
   * `openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/zapret2_presets.json`
   * `strategies/zapret2_presets.json`

---

### ЗАДАЧА 2 (CRITICAL): Ложноотрицательный статус YouTube в интерфейсе (всегда «недоступно» / `status: "unknown"`)

#### Симптомы:
Вкладка «Результаты» и файл `/etc/zapret2wizard/tests.json` показывают для YouTube:
`status: "unknown"`, текст: `«недоступно · 1011 КБ»`, несмотря на то, что видео открывается, а HTTP-код равен `200`.

#### Корневая причина (Root Cause):
1. В `blockcheckw-helper` (функция `cmd_test_impl`, строки 3360–3375):
   ```lua
   local sample_min = preset_key == "preset_youtube" and 1258291 or 131072 -- 1.25 МБ!
   ```
2. Роутер загружает страницу `https://www.youtube.com`. Сервер YouTube не поддерживает Range на динамической главной странице и отдаёт HTML-документ целиком (~940–1040 КБ), после чего соединение штатно завершается (`close-delimited` / `transfer_complete`).
3. В `transfer_probe.lua` проверяется:
   ```lua
   r.sample_sufficient = r.bytes_received >= sample_min ...
   ```
   Так как `1036057 < 1258291`, выставляется `sample_sufficient = false` с причиной `stall_reason = "insufficient_sample"`.
4. В результате `accessible` сбрасывается в `false`, общий статус выставляется в `"unknown"`, и интерфейс выводит ложное сообщение **«недоступно»**.

#### Что необходимо сделать:
1. В `blockcheckw-helper` в функции `cmd_test_impl`:
   * Разделить критерии проверки веб-интерфейса и потоковых видеоданных:
     * Для главной страницы `www.youtube.com` (первый узел `idx == 1`) достаточным критерием успешности считать: HTTP-код 200, штатное завершение передачи данных (`transfer_verified == true`) и разумный размер HTML-тела (например, `min_bytes >= 262144` / 256 КБ).
     * Жесткий порог 1.2 МиБ (`sample_min = 1258291`) применять **только** к потоковым медиа/CDN-запросам (`googlevideo.com`), где проверяется преодоление 1-мегабайтного троттлинга ТСПУ.
2. Убедиться, что при успешном ответе всех узлов `cmd_test preset_youtube` возвращает:
   `"all_ok": true`, `"overall_status": "optimal"`.

---

### ЗАДАЧА 3 (HIGH): Замкнутый цикл сбоев службы здоровья (`cmd_health_tick`)

#### Симптомы:
Файлы `/etc/zapret2wizard/.health_fail_youtube` непрерывно инкрементируются. Каждые два цикла мониторинга служба считает, что стратегия YouTube сломалась, и непрерывно запускает фоновую автоэволюцию `evolve --target preset_youtube`.

#### Корневая причина (Root Cause):
1. В `blockcheckw-helper` (функция `cmd_health_tick`, строки 5400–5420):
   ```bash
   if cmd_test "$tgt" "" > /tmp/bcw_health.json 2>/dev/null && grep -q '"all_ok":true' /tmp/bcw_health.json; then
       echo 0 > "/etc/zapret2wizard/.health_fail_${tgt#preset_}"
       continue
   fi
   ```
2. Из-за Задачи №2 `cmd_test` для YouTube **никогда** не возвращает `"all_ok": true`.
3. Счетчик отказов доходит до `>= 2`, файл `.health_fail_youtube` сбрасывается, но запускает тяжелый процесс `/usr/bin/blockcheckw-helper evolve`, создавая фоновую нагрузку на CPU роутера.

#### Что необходимо сделать:
1. Решение Задачи №2 устранит ложное срабатывание.
2. В `cmd_health_tick` добавить логирование причины отказа в `/tmp/bcw_health.log` для прозрачной диагностики.

---

### ЗАДАЧА 4 (MEDIUM): Неполный список целей в модальном окне «Эволюция» (LuCI UI)

#### Симптомы:
В интерфейсе LuCI в выпадающих списках панели «Эволюция» и применения генома присутствуют только две цели: YouTube и Discord. Опции Twitch, X (Twitter) и Instagram отсутствуют, хотя бэкенд их поддерживает.

#### Корневая причина (Root Cause):
В `openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js`:
* Строки 2659–2662 (`buildEvolutionPanel`):
  ```javascript
  var targetSel = E('select', { class: 'cbi-input-select' }, [
      E('option', { value: 'preset_youtube' }, 'YouTube'),
      E('option', { value: 'preset_discord' }, 'Discord')
  ]);
  ```
* Строки 2840–2843 (`showGenomeModal`): аналогично только две опции.

#### Что необходимо сделать:
Добавить в оба селектора поддерживаемые пресеты:
```javascript
E('option', { value: 'preset_youtube' }, 'YouTube'),
E('option', { value: 'preset_discord' }, 'Discord'),
E('option', { value: 'preset_twitch' }, 'Twitch'),
E('option', { value: 'preset_x' }, 'X (Twitter)'),
E('option', { value: 'preset_instagram' }, 'Instagram')
```

---

### ЗАДАЧА 5 (MEDIUM): Рассинхронизация времени ночного обучения (UI vs cron)

#### Симптомы:
В интерфейсе отображается уведомление: *«Ночное обучение включено: 04:23, один прогон в сутки»*.
В то же время cron-задание на роутере срабатывает ровно в **06:10**.

#### Корневая причина (Root Cause):
* В `main.js` (строки 2794, 2820) захардкожено время `'04:23'`.
* В `blockcheckw-helper` (строка 5761) в функции `cmd_cron_install` прописано:
  ```bash
  ( crontab -l 2>/dev/null | grep -v 'blockcheckw-helper evolve'; echo "10 6 * * * /usr/bin/blockcheckw-helper evolve --auto >> /var/log/bcw_cron.log 2>&1" ) | crontab -
  ```

#### Что необходимо сделать:
1. Привести в соответствие текст в `main.js` к фактическому времени (`06:10`), либо:
2. Реализовать возврат фактического времени cron через команду `blockcheckw-helper evolve_status` и динамически отображать его в интерфейсе.

---

### ЗАДАЧА 6 (LOW): Кнопка «Очистить» в окне логов не очищает файл логов

#### Симптомы:
При нажатии кнопки «Очистить» в окне консоли логов текст пропадает, но при обновлении страницы или очередном тике опроса весь старый лог снова загружается.

#### Корневая причина (Root Cause):
В `main.js` (строка 2360):
```javascript
click: function() { consoleLogEl.textContent = ''; }
```
Кнопка очищает только DOM в браузере, не вызывая очистку физического файла на роутере (`/tmp/blockcheckw_run.log`).

#### Что необходимо сделать:
1. В `blockcheckw-helper` добавить команду `clear_logs` (или выполнять усечение `: > /tmp/blockcheckw_run.log`).
2. В обработчике кнопки в `main.js` вызывать `fs.exec(HELPER_BIN, ['clear_logs'])` с очисткой DOM-элемента.

---

### ЗАДАЧА 7 (MEDIUM): Окончания строк CRLF в shell-скриптах репозитория

#### Симптомы:
Скрипты `tools/test_strategy.sh`, `tools/update_strategies.sh`, `tools/strategy-diff/dump_vanilla_real.sh` при запуске в Linux/WSL/OpenWrt аварийно завершаются с ошибкой:
`line 4: $'\r': command not found`.

#### Что необходимо сделать:
1. Преобразовать окончания строк указанных файлов из CRLF (`\r\n`) в LF (`\n`).
2. Добавить правило в `.gitattributes` для принудительного сохранения `*.sh` с окончаниями LF:
   ```gitattributes
   *.sh text eol=lf
   ```

---

## 3. Критерии приёмки и валидация (Acceptance Criteria)

Перед сдачей работы необходимо выполнить полный набор тестов:

1. **Локальные автоматические тесты (должны завершаться со статусом PASS):**
   ```bash
   node --check openwrt/luci-app-blockcheckw/root/www/luci-static/resources/view/blockcheckw/main.js
   node tools/test_update_notice_ui.js
   node tools/test_engine_update_ui.js
   node tools/test_lifecycle_ui.js
   node tools/test_transfer_ui.js
   python3 tools/test_state_integration.py
   python3 tools/test_hostlist_io.py
   python3 tools/test_hostlist_integration.py
   python3 tools/test_lifecycle.py
   python3 tools/test_helper_transfer.py
   python3 tools/test_transfer_probe.py
   ```

2. **Проверка на стендовом роутере (или эмуляторе):**
   * Запуск теста YouTube:
     ```bash
     /usr/bin/blockcheckw-helper test preset_youtube
     ```
     *Результат:* `"all_ok": true`, `"overall_status": "optimal"`, `"stall_reason": "transfer_complete"`, в LuCI отображается зеленый бейдж **«проверка пройдена»**.
   * Запуск сканера YouTube:
     ```bash
     /usr/bin/blockcheckw-helper start --target preset_youtube
     ```
     *Результат:* Сканер переходит к Фазе 1 и Фазе 2 (DPI Genetic Fingerprint / Adaptive Matrix) по заблокированному CDN (`googlevideo.com`), не сбрасываясь по `not_blocked`, и находит рабочие комбинации десинка.
   * Проверка здоровья:
     ```bash
     /usr/bin/blockcheckw-helper health_tick
     ```
     *Результат:* `{"healthy": true}`, счетчик `.health_fail_youtube` равен `0`, лишние процессы `evolve` не порождаются.
