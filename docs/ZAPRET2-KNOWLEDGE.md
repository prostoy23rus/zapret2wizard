# Справочник по zapret2 (краткая выжимка)

Скилл с рабочими правилами: [`skills/zapret2-desync/SKILL.md`](../skills/zapret2-desync/SKILL.md).

## Источники

| Что | Ссылка |
|---|---|
| Официальное руководство zapret2 | <https://raw.githubusercontent.com/bol-van/zapret2/refs/heads/master/docs/manual.md> |
| Архив статей (llms-full) | <https://jzesawgjsz.zapret.moe/llms-full.txt> |
| Гайд по настройке | <https://zapret2-guide.pages.dev/> |
| Тест «класс ТСПУ» | <https://github.com/saitkul/tspu-class-test> |

## Что взято из руководства и применено в пресетах

| Приём | Аргументы | В пресетах с версии |
|---|---|---|
| `tcpseg` | `pos=midsld:seqovl=1`, `pos=1,sniext+1` | 0.18.25 |
| `fakedsplit` | `pos=midsld:seqovl=1` | 0.18.25 |
| `hostfakesplit` + `midhost` | `host=vk.com:midhost=midsld` | 0.18.25 |
| `rst` + `rstack` | `rst:rstack:ip_autottl=-2,3-20` | 0.18.25 |
| `syndata` + `tcp_ts_up` | `syndata:blob=fake_default_tls:tcp_ts_up` | 0.18.25 |
| `multidisorder` + `seqovl` | `pos=host+1,midsld:seqovl=1` | 0.18.25 |
| `multidisorder:pos=sld` | — | 0.18.23 |
| Чистый `fake` | `fake:blob=fake_default_tls:tcp_md5:repeats=6` | 0.18.23 |
| Клонирование CH (`TSPU 3.0`) | `tls_client_hello_clone:blob=hs1` + `fake:blob=hs1:tcp_md5:repeats=6` | 0.48.14 |
| Двойной повтор (`TSPU 3.0`) | `send:repeats=2` + `multidisorder:pos=midsld` | 0.48.14 |
| Дозированный badsum по данным | `--payload=all --lua-desync=multisplit:blob=fake_default_tls:badsum:pos=2:nodrop:repeats=4\|2` | 0.48.14 |
| Режим `circular` (`rotor`, `nld=3`) | `circular:fails=1:time=30:retrans=2:nld=3:reset` | 0.48.14 |
| Браузерный PQ ClientHello | `blockcheckw --tls-hello=browser` (`X25519MLKEM768`, 2 пакета >1400 Б) | 0.48.14 |

## Правила, которые нельзя нарушать

1. Применять только стратегию, прошедшую полную загрузку (до 256 КБ), а не короткую пробу.
2. На время подбора останавливать службу — иначе её правила искажают результат.
3. `nfqws2` работает от `daemon`: каталоги `755`, файлы списков `644`.
4. `flow offloading` выключен, иначе пакеты идут мимо nfqueue.
5. Circular-стратегия — многострочный файл, строки склеивать перед применением.
6. Перед публикацией новой стратегии проверять `nfqws2 --dry-run`.
7. В кроссовере/генерации (`evolve.lua`) ссылка `blob=hs1|hs2` допустима только вместе с `tls_client_hello_clone:blob=hs1|hs2`.

## Диагностика

```sh
blockcheckw-helper doctor              # окружение и движки
blockcheckw-helper selftest            # живая проверка сервиса
blockcheckw-helper class               # какие семейства desync пропускает ТСПУ
blockcheckw-helper netcheck            # DNS, 16KB-cap и transport_class
blockcheckw-helper transport_check [домен]  # раздельная проверка sni / ipdrop / freeze
blockcheckw-helper yt_multinode [N]    # реальные Google GGC-узлы без ISP-кэшей
```
