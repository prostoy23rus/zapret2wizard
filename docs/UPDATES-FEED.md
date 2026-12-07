# Репозиторий пакетов (feed)

CI автоматически публикует индексы пакетов в ветку **`feed`** при каждом теге `v*`.
Это позволяет обновлять Zapret2Wizard штатными средствами OpenWrt, а не скачиванием файлов вручную.

База: `https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/feed`

Для apk указывается база `.../feed/apk` — apk сам добавляет каталог архитектуры;
для opkg путь включает архитектуру явно (`.../feed/opkg/<arch>`).

Архитектуры: `aarch64_cortex-a53`, `arm_cortex-a7`, `x86_64`, `mipsel_24kc`, `mips_24kc` (те же, что в релизах).

## OpenWrt 24.10 и старше (opkg)

**Важно:** opkg feed не имеет криптографической подписи индекса. Не используйте его как доверенный автоматический канал. Скачайте versioned IPK, `RELEASE-MANIFEST` и `RELEASE-MANIFEST.sig` из одного release; проверьте IPK verifier-ом из trusted source checkout, затем выполните `opkg install`/`opkg upgrade`.

```sh
# Сначала выполнить release-verify.sh, как описано в README.
opkg install --force-overwrite /tmp/luci-app-blockcheckw_<version>_<arch>.ipk
```

## OpenWrt 25.x / apk (подписанный индекс)

Сначала установите публичный ключ (один раз):
```sh
mkdir -p /etc/apk/keys
wget -O /etc/apk/keys/zapret2wizard-apk.pem \
  "https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/main/release-keys/zapret2wizard-apk.pem"
```

После установки ключа добавьте **прямую ссылку на подписанный `packages.adb`** (архитектура — из `DISTRIB_ARCH`):
```sh
ARCH=$(grep DISTRIB_ARCH /etc/openwrt_release | cut -d\' -f2)
echo "https://raw.githubusercontent.com/prostoy23rus/zapret2wizard/feed/apk/$ARCH/packages.adb" \
  >> /etc/apk/repositories
apk update
apk add --upgrade zapret2wizard
```

Почему не `--allow-untrusted`: индекс `packages.adb` подписан EC-ключом
(SHA256 публичного ключа: `3983f89f80d9168ec822c0721b72d48dd7d60b97103bd8eedb0e649431f5dbe1`), apk проверяет подпись индекса;
пакеты проверяются по хешам из индекса. Workflow не публикует APK feed без `APK_SIGN_KEY`; отсутствие ключа — ошибка публикации, а не приглашение к `--allow-untrusted`.

`.apk`-файлы в feed лежат под каноническими именами `<name>-<version>.apk`.

## Проверка и откат

```sh
# После APK-feed обновления: apk сам проверил packages.adb.
blockcheckw-helper info
blockcheckw-helper test preset_youtube
```

`SHA256SUMS` в движущейся feed-ветке не является подписью и не заменяет release manifest. Для ручного IPK/APK/bundle используйте `release-verify.sh` из trusted source checkout до установки.

Если обновление не подошло — переустановите пакет/бандл нужной версии со страницы релиза
или верните конфигурацию через «Откат» (`.last_good_config` / проверенные снимки — они сохраняются).

## Как это устроено

- `.github/workflows/build.yml`, job `feed`: после сборки пакетов на тег генерирует
  `opkg/<arch>/Packages` и `apk/<arch>/APKINDEX.tar.gz` скриптом `packaging/build-feed.py`;
- индексы и пакеты пушатся в ветку `feed` (force-push, там только артефакты);
- `SHA256SUMS` и `index.json` лежат в корне ветки;
- архитектура и версия определяются из имён артефактов, ничего вручную заполнять не нужно.

## Ограничения

- APK release-feed публикуется только с подписью `packages.adb`; workflow завершится ошибкой, если отсутствует `APK_SIGN_KEY`. Публичный ключ — `release-keys/zapret2wizard-apk.pem`;
- feed собирается только на теги, промежуточные push в `main` туда не попадают;
- одна версия на архитектуру: обновление идёт «вперёд», откат — вручную из релиза;
- перед обновлением службы с активным подбором дождитесь завершения (или остановите поиск).
