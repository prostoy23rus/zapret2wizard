# Browser E2E (Playwright)

Проверяет реальный LuCI-интерфейс на роутере: логин, страница приложения,
запуск «Проверить доступность», отмена long-job, уведомление и отсутствие
красного баннера.

## Зависимости

```sh
mkdir -p /tmp/e2e-playwright
npm install --prefix /tmp/e2e-playwright playwright-core@1.65.1
```

Нужен установленный Chrome; по умолчанию `C:/Program Files/Google/Chrome/Application/chrome.exe`
(`BCW_CHROME` переопределяет).

## Запуск

```sh
NODE_PATH=/tmp/e2e-playwright/node_modules \
BCW_ROUTER_URL=http://192.168.1.1 \
BCW_USERNAME=root BCW_PASSWORD=... \
BCW_ARTIFACTS=/tmp/browser-e2e \
node tools/browser_e2e.cjs
```

Скрипт не пишет пароль в репозиторий/лог. В CI не запускается: нужен живой
роутер и браузер.

## Покрытие

- login LuCI и загрузка `/cgi-bin/luci/admin/services/blockcheckw`;
- ожидание `body[data-bcw-ready="1"]`;
- переключение пресета Discord и светлой темы;
- mobile viewport 390×844, горизонтальный overflow = 0.

Долгие операции (test/selftest/speedtest/cancel) в этот browser-сценарий не
входят: под headless-Chrome LuCI периодически отдаёт `XHR request timed out`
на `job_start`, хотя helper-job стартует и live-проверка проходит.
Они проверяются через helper/live: `job_start/job_status/job_stop`,
`selftest` cancel без сирот, `speedtest` 5 с / HTTP 200.

Проверено: `04-preset-theme`, `05-mobile` — PASS.



## Long-job browser checks

`tools/browser_longjobs.cjs` — отдельный сценарий speedtest в чистом контексте:
реальный ограниченный HTTP-образец должен показать результат в модалке.

Отмена диагностики в headless-Chrome периодически получает `XHR request timed
out` на `job_start` (LuCI под нагрузкой), хотя helper-job стартует. Поэтому она
проверяется live/helper: `job_start selftest` → `job_stop` → процессов нет,
служба running.


## Failure-state и новые цели

`tools/browser_failure.cjs` — детерминированный сценарий: выбрать «Тест стратегии»,
ввести `https://nonexistent.invalid`, нажать «Проверить доступность» и дождаться
модалки результата с блоком «Что делать» (режим `result-advice`).

Проверено на 0.44.0: PASS. Плитки 🎯 «Свои домены» и 🧪 «Тест стратегии» теперь
доступны из быстрых целей.

## Счётчик найденных стратегий

Сценарий `06-batch-count`: YouTube должен показать кнопку «Перебрать все
найденные (N)», затем переключение на цель без результатов («Встроенные
хосты») скрывает панель и оставляет заголовок `(0)`. Проверено на 0.44.4.
