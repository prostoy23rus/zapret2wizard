# Cloudflare Worker для автозагрузки геномов на GitHub

> **Обычным пользователям Zapret2Wizard ничего создавать и настраивать не нужно:** общий Worker уже развёрнут и встроен в прошивку начиная с `v0.48.18` — кнопка **«⬆ Загрузить на GitHub»** и тумблер **«Автозагрузка геномов на GitHub после эволюции»** работают сразу «из коробки» без аккаунтов GitHub и Cloudflare.
> Эта инструкция нужна только владельцам форков и мейнтейнерам при развёртывании собственного реле.

Бесплатный промежуточный шлюз (`100 000` запросов в сутки на тарифе Free): хранит GitHub-токен на сервере Cloudflare, проверяет payload, режет спам по rate-limit и запускает workflow [`.github/workflows/genome-intake.yml`](../../.github/workflows/genome-intake.yml), который валидирует и сливает геномы в `genomes/<ASN>.json` и `genomes/index.json`.

## Настройка за 3 минуты

1. **Создайте GitHub Fine-Grained Token:**
   - GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token.
   - Repository access: **Only select repositories** → `prostoy23rus/zapret2wizard`.
   - Repository permissions: **Contents → Read and write** (остальное не требуется; токен с правами только на этот репозиторий).

2. **Разверните Worker:**
   ```sh
   cd cloudflare/genome-relay
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN   # вставьте токен из шага 1
   npx wrangler deploy
   ```
   В результате вы получите URL вида `https://zapret2wizard-genome-relay.<subdomain>.workers.dev`.
   Эндпоинт загрузки: `https://zapret2wizard-genome-relay.<subdomain>.workers.dev/v1/genomes`.

3. **Подключите URL к Zapret2Wizard:**
   - В основном репозитории в `CATALOG_UPLOAD_URL_DEFAULT` ([`blockcheckw-helper`](../../openwrt/luci-app-blockcheckw/root/usr/bin/blockcheckw-helper)) уже вшит рабочий адрес `https://zapret2wizard-genome-relay.genome-relay.workers.dev/v1/genomes`.
   - Для форков: обновите `GITHUB_REPO` в `wrangler.toml` и `CATALOG_UPLOAD_URL_DEFAULT` перед релизом, либо укажите свой адрес вручную в LuCI: **Эволюция → «⚙ Адрес Worker»**.
