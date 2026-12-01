# Релиз 0.36.33: Auto-load veth модуля

**Дата:** 2026-11-21  
**Commit:** 3f68076  
**Tag:** v0.36.33

---

## Изменения

### ✓ Основное изменение: Auto-load veth

**Файл:** `openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard`  
**Строка:** 244

```bash
# Load veth kernel module for client_probe_netns
modprobe veth 2>/dev/null || logger -t zapret2wizard "veth module load failed"
```

**Назначение:**
- Модуль `veth` необходим для `client_probe_netns` — функции тестирования обхода DPI от имени клиента через временный network namespace
- До этого требовался ручной `modprobe veth` после каждого boot
- При неудаче загрузки пишется сообщение в syslog

**Контекст:**
- Модуль уже был в зависимостях Makefile с версии 0.36.21 (`+kmod-veth`)
- Runtime-тестирование выявило, что модуль не загружается автоматически
- Приоритет: **HIGH** (из report_zapret2wizard_runtime_2026-11-21.md)

---

### ✓ Обновлены версии

| Файл | Старая | Новая |
|------|--------|-------|
| Makefile | 0.36.32 | 0.36.33 |
| openwrt/version.json | 0.36.32 | 0.36.33 |
| root/.../version.json | 0.36.32 | 0.36.33 |
| README.md badge | 0.36.32 | 0.36.33 |

---

### ✓ CHANGELOG обновлён

Добавлена запись:

```markdown
## [0.36.33] (2026-11-21)

### Исправлено
- AUTO-LOAD VETH: Модуль veth загружается автоматически при старте
- LOGGER: При неудаче загрузки пишется лог в syslog

### Примечания
- Модуль был в зависимостях с 0.36.21, но не загружался
- Рекомендуется reboot после обновления
```

---

## Git

**Коммит:** `3f68076`  
**Пуш:** ✓ успешен в `origin/main`  
**Тег:** `v0.36.33` создан и запушен

**Изменённые файлы (6):**
1. `CHANGELOG.md`
2. `README.md`
3. `openwrt/luci-app-blockcheckw/Makefile`
4. `openwrt/luci-app-blockcheckw/root/etc/init.d/zapret2wizard`
5. `openwrt/luci-app-blockcheckw/root/usr/share/blockcheckw/version.json`
6. `openwrt/version.json`

---

## Тестирование

### Статус: ⚠ ТРЕБУЕТ ПРОВЕРКИ

**Необходимо:**
1. Обновить роутер 192.168.1.1 на 0.36.33
2. Перезагрузить роутер: `reboot`
3. Проверить загрузку veth: `lsmod | grep veth`
4. Проверить client_probe_netns: `blockcheckw-helper youtube_audit`
5. Проверить syslog на предмет "veth module load failed"

**Ожидаемый результат:**
```
# lsmod | grep veth
veth                   28672  0
```

---

## Дальнейшие шаги

### Немедленно

1. **Обновить домашний роутер**
   - Адрес: 192.168.1.1
   - Пароль: 891821233Wq
   - Метод: установка через SSH или LuCI

2. **Проверить работу veth после boot**

### Среднесрочно (0.37.x)

3. **Активировать DNS pin** (MEDIUM priority)
4. **Воспроизвести Issue #3** (не применяется стратегия)
5. **Проверить YouTube на phone** (Issue #1)

### Долгосрочно

6. Auto-ensure для X/Twitch
7. Модульные тесты

---

## Ссылки

- **Commit:** https://github.com/prostoy23rus/zapret2wizard/commit/3f68076
- **Tag:** https://github.com/prostoy23rus/zapret2wizard/releases/tag/v0.36.33
- **Отчёты тестирования:**
  - `report_zapret2wizard_full_testing_2026-11-21.md`
  - `report_zapret2wizard_runtime_2026-11-21.md`
  - `report_zapret2wizard_summary_2026-11-21.md`

---

**Составил:** Kiro AI Agent  
**Дата:** 2026-11-21
