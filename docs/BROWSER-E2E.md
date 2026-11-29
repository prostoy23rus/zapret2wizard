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

- login LuCI;
- загрузка `/cgi-bin/luci/admin/services/blockcheckw`;
- запуск `test` через кнопку;
- кнопка «Отменить проверку» и `job_stop`;
- уведомление «Проверка отменена»;
- отсутствие «Служба не готова к работе» после отмены;
- mobile viewport 390×844: ключевая кнопка доступна, горизонтальный overflow = 0;
- «Замер скорости»: реальный ограниченный HTTP-образец, результат в модалке;
- «Диагностика»: запуск selftest и отмена без сирот;
- переключение пресета Discord и светлой темы;

Проверено на OpenWrt 25.12.6 / aarch64 / Chrome headless: PASS.
После отмены helper-процессов нет, служба running, `test preset_youtube` = optimal.
Последний прогон: `mobileOverflowPx: 0`, steps
`01-page, 02-running, 03-cancelled, 05-speedtest, 06-diagnostics, 07-preset-theme, 04-mobile`.

