'use strict';
'require view';
'require fs';
'require ui';

// footstrap (и некоторые другие темы) гасят .alert-message CSS-анимацией,
// а LuCI удаляет уведомление только по transitionend. Из-за этого кнопка
// «Закрыть» у уведомлений не работает: fade-out добавляется, но событие
// не приходит и баннер остаётся висеть. Страховка: снимаем уведомление по
// animationend/transitionend, по появлению fade-out (MutationObserver) и
// таймером — что сработает раньше.
if (!window._bcwNotifyFix && typeof ui !== 'undefined' && ui && typeof ui.addNotification === 'function') {
	window._bcwNotifyFix = true;
	var _bcwOrigAddNotification = ui.addNotification;
	ui.addNotification = function() {
		var msg = _bcwOrigAddNotification.apply(ui, arguments);
		if (!msg || !msg.classList || !msg.addEventListener) return msg;
		var drop = function(ev) {
			if (ev && ev.target !== msg) return;
			if (!msg.classList.contains('fade-out')) return;
			if (msg.parentNode) msg.parentNode.removeChild(msg);
		};
		msg.addEventListener('animationend', drop);
		msg.addEventListener('transitionend', drop);
		try {
			if (typeof MutationObserver === 'function') {
				new MutationObserver(function() {
					if (msg.classList.contains('fade-out')) window.setTimeout(drop, 700);
				}).observe(msg, { attributes: true, attributeFilter: ['class'] });
			}
		} catch (e) {}
		return msg;
	};
}

var HELPER_BIN = '/usr/bin/blockcheckw-helper';
var isRunning = false;
var pollInterval = null;
var logPollInterval = null;
var currentTarget = 'preset_youtube';
var currentMode = 'smart';
var doCircular = 'off';
var autoApply = true;
var activeScanInProgress = false;
var activeLogTab = 'scanner';
var autoLogScroll = true;
var lastResults = [];
var lastCircular = '';
var zapretServicesData = {};
var zapretAllStrategies = [];

function parseHelperJson(res) {
	if (res && res.stdout) {
		try { return JSON.parse(res.stdout); } catch (e) {}
	}
	return null;
}

// ubus/uhttpd прерывает file.exec примерно через 30 с, а длинные проверки
// легально идут 45–240 с (issue #14). P0.1: job_start/job_status + отмена.
var activeLongJobButton = null;
var longJobRunning = false;

function longJobTitle(args) {
	var map = {
		test: 'проверку доступности',
		selftest: 'диагностику',
		speedtest: 'замер скорости',
		youtube_audit: 'проверку YouTube',
		deep_diag: 'глубокую диагностику DPI и видеопотока YouTube',
		yt_delivery: 'проверку видеопотока YouTube (GGC)',
		service_overlap_audit: 'проверку пересечений со службами',
		strategy_compare: 'сравнение стратегий',
		fix_ytapi: 'починку API YouTube',
		repair_now: 'авторемонт сервиса',
		install_engine: 'установку движка',
		genome_apply: 'применение генома',
		catalog_fetch: 'загрузку каталога',
		catalog_upload: 'загрузку геномов на GitHub',
		evolve_import: 'импорт геномов'
	};
	return map[args[0]] || 'проверку';
}

function removeLongJobButton() {
	if (activeLongJobButton && activeLongJobButton.parentNode)
		activeLongJobButton.parentNode.removeChild(activeLongJobButton);
	activeLongJobButton = null;
}

function showLongJobCancel(name, args, onStop) {
	removeLongJobButton();
	var title = longJobTitle(args);
	var btn = E('button', {
		class: 'cbi-button cbi-button-negative',
		style: 'position:fixed;right:20px;bottom:20px;z-index:100000;padding:10px 16px;border-radius:8px;font-weight:600;box-shadow:0 6px 24px rgba(0,0,0,.45);',
		'aria-label': 'Отменить выполняемую проверку',
		type: 'button'
	}, '⏹ Отменить ' + title);
	btn.addEventListener('click', function() {
		if (btn.disabled) return;
		btn.disabled = true;
		btn.textContent = '⏹ Отмена…';
		// Set the flag before RPC: the status poll can observe the kill first.
		onStop();
		fs.exec(HELPER_BIN, ['job_stop', '--name', name]).catch(function() {
			btn.disabled = false;
			btn.textContent = '⏹ Отменить ' + title;
			ui.addNotification(null, E('p', {}, 'Не удалось отменить проверку'), 'warning');
		});
	});
	document.body.appendChild(btn);
	activeLongJobButton = btn;
	longJobRunning = true;
}

function runLongHelper(args, timeoutSec) {
	var name = String(args[0] || 'job').replace(/[^A-Za-z0-9._-]/g, '_') + '_' +
		Date.now() + '_' + Math.floor(Math.random() * 100000);
	var tmo = parseInt(timeoutSec, 10) || 180;
	var polls = 0;
	var cancelled = false;
	var finished = false;
	var startError = null;
	function finish() {
		if (finished) return;
		finished = true;
		longJobRunning = false;
		removeLongJobButton();
	}
	return new Promise(function(resolve, reject) {
		function fail(err) { finish(); reject(err); }
		// Кнопка отмены и polling не зависят от ответа job_start: rpcd может
		// «висеть» на запросе, хотя job уже запустился и завершился.
		showLongJobCancel(name, args, function() { cancelled = true; });
		fs.exec(HELPER_BIN, ['job_start', '--name', name, '--timeout', String(tmo), '--'].concat(args)).then(function(res) {
			var st = parseHelperJson(res) || {};
			if (!st.started && !st.busy) startError = new Error(st.error || 'не удалось запустить');
		}).catch(function(err) { startError = err; });
		var transientErrors = 0;
		function poll() {
			fs.exec(HELPER_BIN, ['job_status', '--name', name]).then(function(r) {
				var st = parseHelperJson(r) || {};
				if (st.running) {
					if (++polls > Math.max(130, Math.ceil(tmo / 2) + 20)) { fail(new Error('таймаут фоновой проверки')); return; }
					setTimeout(poll, 2000);
					return;
				}
				if (st.output !== undefined || st.code !== undefined || st.error) {
					finish();
					if (cancelled) {
						ui.addNotification(null, E('p', {}, 'Проверка отменена'), 'info');
						resolve({ stdout: '', code: -1, cancelled: true, job: name });
					} else resolve({ stdout: st.output || '', code: st.code || 0, job: name });
					return;
				}
				// job ещё не появился в /var/run: ждём появления или явной ошибки запуска.
				if (++polls > 20) { fail(startError || new Error('не удалось запустить фоновую проверку')); return; }
				if (cancelled && polls > 2) { finish(); resolve({ stdout: '', code: -1, cancelled: true, job: name }); return; }
				setTimeout(poll, 1000);
			}).catch(function(err) {
				// rpcd/uhttpd штатно перезапускаются post-install'ом обновления:
				// фоновый job продолжает работу, поэтому временный обрыв RPC не
				// должен превращать успешное обновление в «ошибку».
				if (/SessionError|Login session is expired|session.*expired|Object not found|-32000|timed out|timeout|NetworkError|Failed to fetch|Connection failed|XHR request aborted|aborted by browser|Bad Gateway|Service Unavailable|\b50[234]\b/i.test(String((err && err.message) || err || '')) && ++transientErrors <= 30) {
					setTimeout(poll, 2000);
					return;
				}
				fail(err);
			});
		}
		setTimeout(poll, 400);
	});
}// Переключатель в стиле iOS: используется для настроек Circular и авто-применения.
function makeToggleSwitch(checked, onChange, ariaLabel) {
	var sw = E('span', {
		class: 'bcw-switch' + (checked ? ' on' : ''),
		role: 'switch',
		tabindex: '0',
		'aria-label': ariaLabel || '',
		'aria-checked': checked ? 'true' : 'false',
		click: function(e) {
			e.preventDefault();
			set(!sw.classList.contains('on'));
		},
		keydown: function(e) {
			if (e.key === ' ' || e.key === 'Enter') {
				e.preventDefault();
				set(!sw.classList.contains('on'));
			}
		}
	}, [E('span', { class: 'bcw-switch-dot' })]);
	function paint(v) {
		sw.classList.toggle('on', !!v);
		sw.setAttribute('aria-checked', v ? 'true' : 'false');
	}
	function set(v) {
		paint(v);
		if (onChange) onChange(!!v);
	}
	sw.setChecked = set;
	// Silent state sync: render/status polling must never re-fire onChange.
	sw.setSilent = paint;
	return sw;
}

var PRESET_DEFS = {
	'builtin': {
		name: 'Встроенные хосты (33)',
		label: 'Встроенные хосты (33)',
		icon: '🌐',
		domain: 'rutracker.org',
		domainsText: '33 хоста, 17 провайдеров (Rutracker, Pornhub, TorProject, BBC и др.)',
		test_url: 'https://rutracker.org',
		key: 'builtin',
		port: '80,443',
		hint: {
			title: 'Встроенные хосты (33 сайта, 17 провайдеров)',
			summary: 'Комплексный профиль для обхода блокировок Рунета по широкому спектру популярных заблокированных ресурсов.',
			details: [
				{ title: '🎯 Что тестируется', text: '33 домена заблокированных ресурсов (Rutracker, Pornhub, TorProject, BBC, Meduza, LinkedIn, Soundcloud и др.) на портах 80 (HTTP) и 443 (HTTPS).' },
				{ title: '🛡️ Секция Zapret2', text: 'Запись zapret2.BlockcheckW_General (список list_hosts_general). Защищает весь общий заблокированный веб-трафик домашней сети.' },
				{ title: '💡 Универсальность', text: 'Подобранная стратегия находит «золотую середину» против алгоритмов ТСПУ вашего интернет-провайдера, открывая сразу сотни сайтов.' }
			]
		}
	},
	'preset_youtube': {
		name: 'Предустановленный список YouTube (3)',
		label: 'YouTube (3)',
		icon: '📺',
		domain: 'www.youtube.com',
		domainsText: 'googlevideo.com (CDN), i.ytimg.com (превью), youtube.com, manifest.googlevideo.com',
		test_url: 'https://www.youtube.com',
		key: 'preset_youtube',
		port: '443',
		hint: {
			title: 'YouTube (видеопотоки, превью, веб-плеер)',
			summary: 'Специализированный режим для полного обхода троттлинга (замедления) и блокировки YouTube на смартфонах, Smart TV и ПК.',
			details: [
				{ title: '🎯 Что тестируется', text: 'googlevideo.com (CDN видеопотоков 1080p-4K), i.ytimg.com (обложки и аватары), youtube.com (веб-интерфейс и API).' },
				{ title: '🛡️ Секция Zapret2', text: 'Создает или дополняет секцию zapret2.BlockcheckW_YouTube (список list_hosts_youtube). При нахождении новой стратегии создается отдельная версия (BlockcheckW_YouTube_2...) без затирания старой.' },
				{ title: '📱 Смартфоны и Smart TV', text: 'Приложения YouTube на смартфонах и ТВ по умолчанию используют протокол QUIC (UDP 443). Роутер автоматически отклоняет QUIC мгновенным ICMP Unreachable (правило Reject-QUIC: target=REJECT), предотвращая 6–10 секундную задержку черного экрана и переводя плеер на защищенный TCP TLS.' },
				{ title: '🌐 Google Global Cache (GGC)', text: 'YouTube направляет видеопоток на локальные кеширующие сервера провайдеров (GGC). Замер скорости автоматически определяет узел, оператора и город. При зависании видео на 19–25 сек (Cache Miss) Zapret2 с Circular-связкой защищает обходные каналы к центральным ЦОД.' },
				{ title: '⚙️ Рекомендация', text: 'Используйте связку «Турбо» + «Circular авто-ротация». Circular объединит fake-split и disorder для надежной работы без буферизации.' }
			]
		}
	},
	'preset_youtubei': {
		name: 'YouTube API (youtubei.googleapis.com)',
		label: 'YouTube API',
		icon: '🧩',
		domain: 'youtubei.googleapis.com',
		domainsText: 'youtubei.googleapis.com — API приложения YouTube',
		test_url: 'https://youtubei.googleapis.com/',
		key: 'preset_youtubei',
		port: '443',
		hint: {
			title: 'YouTube API (youtubei.googleapis.com)',
			summary: 'Отдельная цель для API-шлюза приложения YouTube. Нужна, когда видео-CDN открывается, а приложение показывает ошибку или бесконечную загрузку.',
			details: [
				{ title: '🎯 Что тестируется', text: 'youtubei.googleapis.com — API инициализации приложения YouTube. Проверка идёт через клиентский netns, а не локальным curl роутера.' },
				{ title: '🛡️ Секция Zapret2', text: 'Создаёт секцию zapret2wizard.YTApi (hostlist ytapi_hostlist) и исключает youtubei из основной YouTube-секции.' },
				{ title: '📱 Зачем', text: 'Если страница YouTube открывается, а приложение не грузит видео/ленту, чаще всего блокируется именно API-хост.' }
			]
		}
	},
	'preset_discord': {
		name: 'Предустановленный список Discord (3)',
		label: 'Discord (3)',
		icon: '💬',
		domain: 'discord.com',
		domainsText: 'discord.com, gateway.discord.gg (голос), cdn.discordapp.com (медиа), stable.dl2.discordapp.net',
		test_url: 'https://discord.com',
		key: 'preset_discord',
		port: '443',
		hint: {
			title: 'Discord (голосовые каналы, шлюзы, текст и медиа)',
			summary: 'Профиль для восстановления работы Discord: устранение бесконечного подключения RTC («Подключение к голосовому каналу...») и загрузки картинок.',
			details: [
				{ title: '🎯 Что тестируется', text: 'gateway.discord.gg (сигнальный сервер голоса и вебсокетов), discord.com (авторизация/API), cdn.discordapp.com (медиафайлы, аватарки, вложения).' },
				{ title: '🛡️ Секция Zapret2', text: 'Запись zapret2.BlockcheckW_Discord (список list_hosts_discord). Использует L7 фильтрацию пакетов tls discord.' },
				{ title: '💡 Особенность работы', text: 'DPI провайдеров глушит первый TLS ClientHello при установлении голосового RTC соединения. Стратегия расщепляет SNI gateway.discord.gg.' }
			]
		}
	},
	'preset_twitch': {
		name: 'Предустановленный список Twitch (3)',
		label: 'Twitch (3)',
		icon: '🎮',
		domain: 'twitch.tv',
		domainsText: 'twitch.tv, static-cdn.jtvnw.net, usher.ttvnw.net (стримы)',
		test_url: 'https://twitch.tv',
		key: 'preset_twitch',
		port: '443',
		hint: {
			title: 'Twitch (прямые трансляции, стримы 1080p60 и чат)',
			summary: 'Оптимизирован для обхода замедления прямых эфиров Twitch, предотвращения постоянной буферизации и зависания плеера.',
			details: [
				{ title: '🎯 Что тестируется', text: 'twitch.tv (портал), static-cdn.jtvnw.net (стили, скрипты, смайлы), usher.ttvnw.net (видео-плейлисты HLS и сегменты трансляций).' },
				{ title: '🛡️ Секция Zapret2', text: 'Запись zapret2.BlockcheckW_Twitch (список list_hosts_twitch).' },
				{ title: '⚡ Рекомендация', text: 'Для стабильного стриминга без фризов рекомендуется использовать Circular авто-ротацию со сплитом в начале SNI (pos=1 или pos=midsld).' }
			]
		}
	},
	'preset_x': {
		name: 'Предустановленный список X (3)',
		label: 'X / Twitter (3)',
		icon: '🐦',
		domain: 'x.com',
		domainsText: 'x.com, api.x.com, pbs.twimg.com (медиа)',
		test_url: 'https://x.com',
		key: 'preset_x',
		port: '443',
		hint: {
			title: 'X / Twitter (лента твитов, медиа и авторизация)',
			summary: 'Профиль для восстановления доступа к X (бывший Twitter) в браузере и официальном мобильном приложении на смартфонах.',
			details: [
				{ title: '🎯 Что тестируется', text: 'x.com (веб-версия), api.x.com (API синхронизации ленты и авторизации), pbs.twimg.com (хостинг фото и видео).' },
				{ title: '🛡️ Секция Zapret2', text: 'Запись zapret2.BlockcheckW_X (список list_hosts_x).' },
				{ title: '💡 Особенность', text: 'Серверы X строго проверяют целостность TLS ClientHello — наилучшие результаты показывают стратегии fake-split и multisplit.' }
			]
		}
	},
	'preset_instagram': {
		name: 'Предустановленный список Instagram (2)',
		label: 'Instagram (2)',
		icon: '📸',
		domain: 'www.instagram.com',
		domainsText: 'www.instagram.com, static.cdninstagram.com',
		test_url: 'https://www.instagram.com/',
		key: 'preset_instagram',
		port: '443',
		hint: {
			title: 'Instagram (лента, Stories, Reels и Direct)',
			summary: 'Разблокировка Instagram: быстрая загрузка контента в ленте, публикация и просмотр историй и личных сообщений.',
			details: [
				{ title: '🎯 Что тестируется', text: 'www.instagram.com (основной веб-интерфейс), static.cdninstagram.com (CDN медиа-файлов).' },
				{ title: '🛡️ Секция Zapret2', text: 'Запись zapret2.BlockcheckW_Instagram (список list_hosts_instagram).' },
				{ title: '📱 Совет по смартфонам', text: 'Для работы приложения убедитесь, что в телефоне в настройках сети выключен «Частный DNS-сервер» провайдера (должен стоять «Автоматически» или IP роутера).' }
			]
		}
	},
	'tcp16': {
		name: 'Лимит данных (16 КБ)',
		label: 'Лимит данных (16 КБ)',
		icon: '⚡',
		domain: 'discord.com',
		domainsText: 'реальный хост, который режется по объёму (discord.com)',
		test_url: 'https://discord.com',
		key: 'tcp16',
		port: '443',
		hint: {
			title: 'Лимит данных (16 КБ)',
			summary: 'Скрытый зонд: подбор стратегии против обрезки ответа на ~16 КБ.',
			details: [
				{ title: '🎯 Что тестируется', text: 'Стратегия проверяется на реальном хосте, который в РФ отдаёт ~15 КБ и обрывается (discord.com). Если десинк держит такую загрузку — он справится и с другими страницами, которые режут по объёму.' },
				{ title: '🛡️ Секция Zapret2', text: 'Запись zapret2.BlockcheckW_TCP16.' },
				{ title: '🔬 Когда полезно', text: 'Когда тяжелые страницы зависают на середине загрузки: проверка показывает, ломает ли стратегия ограничение по объёму.' },
				{ title: '🙈 Почему скрыто', text: 'Это диагностическая техника, а не сервис. В интерфейсе её нет; запуск — blockcheckw-helper start --target tcp16.' }
			]
		}
	},
	'domains': {
		name: 'Свои домены',
		label: 'Свои домены',
		icon: '🎯',
		domain: 'rutracker.org',
		domainsText: 'Пользовательский список доменов для поиска обхода',
		test_url: 'https://rutracker.org',
		key: 'domains',
		port: '80,443',
		hint: {
			title: 'Свои домены (Пользовательский список)',
			summary: 'Индивидуальный подбор стратегии обхода для любых конкретных сайтов, указанных вами вручную.',
			details: [
				{ title: '📝 Как использовать', text: 'Введите один или несколько доменов через пробел в поле ввода выше (например: notion.so rutracker.org canva.com).' },
				{ title: '🛡️ Секция Zapret2', text: 'Создает персональную стратегию zapret2.BlockcheckW_Custom. Правила Zapret2 будут применены точечно только к введенным адресам.' },
				{ title: '💡 Формат ввода', text: 'Указывайте только чистые имена доменов без протокола https://, портов или слэшей страниц.' }
			]
		}
	},
	'test_strategy': {
		name: 'Тест стратегии',
		label: 'Тест стратегии',
		icon: '🧪',
		domain: 'rutracker.org',
		domainsText: 'Проверка работы существующей стратегии Zapret2 на ресурсе',
		test_url: 'https://rutracker.org',
		key: 'test_strategy',
		port: '443',
		hint: {
			title: 'Тест стратегии (Проверка без сканирования)',
			summary: 'Экспресс-диагностика: проверка доступности любого ресурса через уже сохраненную на роутере конфигурацию Zapret2.',
			details: [
				{ title: '⚡ Как работает', text: 'Роутер отправляет реальный HTTP/HTTPS запрос (curl) с эмуляцией TLS ClientHello браузера и выводит точный код ответа (200 OK, 302 Redirect) и время отклика.' },
				{ title: '🔍 Выбор адреса', text: 'Адрес автоматически подставляется под выбранную стратегию (для YouTube — googlevideo.com, для Discord — gateway.discord.gg), либо вы можете указать любой свой URL.' },
				{ title: '🚀 Кнопки управления', text: 'Нажмите [ 🌐 Проверить доступность ] для моментальной проверки. Кнопку [ ⚡ Запустить поиск ] нажимайте только если хотите заново подобрать стратегию с нуля.' }
			]
		}
	}
};

function checkHelperStatus() {
	return fs.exec(HELPER_BIN, ['status']).then(function(res) {
		// Код возврата RPC на части сборок приходит строкой, а stdout при этом
		// валидный — разбираем вывод, а не верим коду.
		var out = (res && res.stdout) ? String(res.stdout) : '';
		var s = out.indexOf('{');
		var f = out.lastIndexOf('}');
		if (s >= 0 && f > s) {
			try { return JSON.parse(out.slice(s, f + 1)); } catch (e) {
				__r.parseError = String(e).slice(0, 120);
			}
		}
		// 'unknown', а не 'idle': иначе один сбойный ответ RPC выглядел как
		// «подбор завершён, ничего не найдено».
		return { status: 'unknown', percent: 0, phase: '', strategies: [] };
	}).catch(function() {
		return { status: 'unknown', percent: 0, phase: '', strategies: [] };
	});
}

function getZapretInfo() {
	// Не полагаемся на код возврата RPC: на части сборок он приходит строкой,
	// а stdout при этом валидный. Просто пытаемся разобрать JSON.
	return fs.exec(HELPER_BIN, ['info']).then(function(res) {
		var out = (res && res.stdout) ? res.stdout : '';
		var s = out.indexOf('{');
		var f = out.lastIndexOf('}');
		if (s >= 0 && f > s) {
			var body = out.slice(s, f + 1);
			try { return JSON.parse(body); } catch (e) {}
		}
		return { zapret2_running: 'unknown', services: {}, all_strategies: [] };
	}).catch(function() {
		return { zapret2_running: 'unknown', services: {}, all_strategies: [] };
	});
}

// Самодиагностика службы (движок, nft, конфигурация, служба).
function withTimeout(promise, ms, fallback) {
	return Promise.race([
		promise,
		new Promise(function(resolve) { setTimeout(function() { resolve(fallback); }, ms); })
	]);
}

function getDoctor() {
	return withTimeout(fs.exec(HELPER_BIN, ['doctor', '--json']), 20000, null).then(function(res) {
		if (!res) return null;
		var out = (res && res.stdout) ? res.stdout : '';
		var line = out.split('\n').filter(function(l) { return l.trim().charAt(0) === '{'; }).pop();
		if (!line) return null;
		try { return JSON.parse(line); } catch (e) { return null; }
	}).catch(function() { return null; });
}

function getMetrics() {
	return fs.exec(HELPER_BIN, ['metrics']).then(function(res) {
		if (res && res.code == 0 && res.stdout) {
			try {
				var parsed = JSON.parse(res.stdout);
				if (parsed && typeof parsed === 'object') {
					return { tests: parsed.tests || {}, history: parsed.history || [] };
				}
			} catch (e) {}
		}
		return { tests: {}, history: [] };
	}).catch(function() {
		return { tests: {}, history: [] };
	});
}

function getLogs() {
	return fs.exec(HELPER_BIN, ['logs']).then(function(res) {
		if (res && res.code == 0 && res.stdout) {
			try {
				return JSON.parse(res.stdout);
			} catch (e) {
				// helper может вывести служебные строки до JSON — берём объект целиком
				var s = res.stdout.indexOf('{');
				var f = res.stdout.lastIndexOf('}');
				if (s >= 0 && f > s) {
					try { return JSON.parse(res.stdout.slice(s, f + 1)); } catch (e2) {}
				}
			}
		}
		return { scanner_log: '', zapret2_log: '', daemons: '' };
	}).catch(function() {
		return { scanner_log: '', zapret2_log: '', daemons: '' };
	});
}

// Missing metadata is not an old installed release.
function updateVersionLabel(value) {
	return typeof value === 'string' && value.trim() ? 'v' + value.trim().replace(/^v/, '') : 'не определена';
}

function updateVersionSummary(current, latest) {
	return E('div', {
		class: 'bcw-update-versions', role: 'status',
		style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 10px 0; font-size: 14px; line-height: 1.5;'
	}, [
		E('span', {}, ['Установлена: ', E('strong', {}, updateVersionLabel(current))]),
		E('span', { 'aria-hidden': 'true', style: 'color: #abb2bf;' }, '→'),
		E('span', {}, ['Доступна: ', E('strong', { style: 'color: #00d1b2;' }, updateVersionLabel(latest))])
	]);
}

function checkVersion() {
	return fs.exec(HELPER_BIN, ['check_update']).then(function(res) {
		if (res && res.code == 0 && res.stdout) {
			try {
				return JSON.parse(res.stdout);
			} catch (e) {
				// helper может вывести служебные строки до JSON — берём объект целиком
				var s = res.stdout.indexOf('{');
				var f = res.stdout.lastIndexOf('}');
				if (s >= 0 && f > s) {
					try { return JSON.parse(res.stdout.slice(s, f + 1)); } catch (e2) {}
				}
			}
		}
		return { success: false, current_version: null, has_update: false };
	}).catch(function() {
		return { success: false, current_version: null, has_update: false };
	});
}

function formatBlockType(bType) {
	if (!bType || bType.trim() === '') return 'Определение...';
	switch (bType) {
		case 'sni_blocked':
			return '🛡️ SNI blocked (DPI блокировка по SNI — обходится Zapret2)';
		case 'throttled':
			return '⚠️ DPI Throttling (Искусственное замедление скорости до 16-20 KB)';
		case 'not_blocked':
			return '✅ Доступен без обхода (не блокируется на вашей линии)';
		case 'ip_blocked':
			return '❌ IP blocked (блокировка адреса / дроп SYN — требуется VPN)';
		case 'syn_blocked':
			return '❌ SYN blocked (пакеты глушатся у провайдера, но хост жив)';
		case 'dns_failed':
			return '⚠️ DNS Failed (ошибка разрешения имени / отравление DNS)';
		case 'host_dead':
			return '💀 Хост недоступен / выключен';
		default:
			return bType;
	}
}

function initModalBackdropHandler() {
	var overlay = document.getElementById('modal_overlay');
	if (overlay) {
		overlay.style.cursor = 'pointer';

		if (!overlay._bcw_click_bound) {
			overlay._bcw_click_bound = true;
			overlay.addEventListener('click', function(e) {
				if (e.target === overlay) {
					ui.hideModal();
				}
			});
		}

		if (!overlay._bcw_observer_bound && window.MutationObserver) {
			overlay._bcw_observer_bound = true;
			var observer = new MutationObserver(function() {
				if (!document.body.classList.contains('modal-overlay-active')) return;
				var modal = overlay.querySelector('.modal');
				if (!modal) return;
				var h4 = modal.querySelector('h4');
				if (!h4 || h4.querySelector('.bcw-modal-close-btn')) return;

				var closeBtn = E('button', {
					class: 'bcw-modal-close-btn',
					type: 'button',
					title: 'Закрыть окно (Esc)',
					click: function(e) {
						e.stopPropagation();
						ui.hideModal();
					}
				}, '✕');
				h4.appendChild(closeBtn);
			});
			observer.observe(overlay, { childList: true, subtree: true });
		}
	}

	if (!window._bcw_esc_bound) {
		window._bcw_esc_bound = true;
		window.addEventListener('keydown', function(e) {
			if ((e.key === 'Escape' || e.keyCode === 27) && document.body.classList.contains('modal-overlay-active')) {
				ui.hideModal();
			}
		});
	}
}

function bcwShowModal(titleText, bodyNodes, actions) {
	initModalBackdropHandler();

	var closeBtn = E('button', {
		class: 'bcw-modal-close-btn',
		type: 'button',
		title: 'Закрыть окно (Esc)',
		click: function(e) {
			e.stopPropagation();
			ui.hideModal();
		}
	}, '✕');

	var titleEl = E('div', {
		style: 'display: flex; align-items: center; justify-content: space-between; width: 100%; gap: 10px;'
	}, [
		(typeof titleText === 'string') ? E('span', { style: 'font-weight: bold; font-size: 15px; color: var(--bcw-text-title);' }, titleText) : titleText,
		closeBtn
	]);

	var allChildren = Array.isArray(bodyNodes) ? bodyNodes.slice() : [bodyNodes];
	if (actions && actions.length > 0) {
		allChildren.push(E('div', {
			class: 'right bcw-modal-actions',
			style: 'margin-top: 16px; display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; align-items: center; max-width: 100%; box-sizing: border-box;'
		}, actions));
	}

	var dlg = ui.showModal(titleEl, allChildren);
	return dlg;
}

function getConflicts() {
	return withTimeout(fs.exec(HELPER_BIN, ['conflicts']), 8000, null).then(function(res) {
		var out = (res && res.stdout) ? res.stdout : '';
		var line = out.split('\n').filter(function(l) { return l.trim().charAt(0) === '{'; }).pop();
		if (!line) return null;
		try { return JSON.parse(line); } catch (e) { return null; }
	}).catch(function() { return null; });
}

// Карточка конфликтов: отключить/удалить чужой zapret или оставить.
function bcwConflictBanner(c) {
	if (!c) return null;
	var foreign = (c.engines && c.engines.foreign) || 0;
	var tables = (c.tables || '').trim();
	var pkgs = (c.packages || '').trim();
	var disabledByUs = (c.disabled_by_us || '').trim();
	var running = c.conflict_running || foreign > 0 || tables.length > 0 || disabledByUs.length > 0;
	if (!running) return null;
	// Старый «Скрыть» больше не должен прятать конфликт навсегда:
	// иначе сторонний Zapret2 остаётся незамеченным.
	try { localStorage.removeItem('bcw_conflicts_ignored'); } catch (e) {}
	try { if (sessionStorage.getItem('bcw_conflicts_ignored') === '1') return null; } catch (e) {}

	function act(action) {
		if (action === 'disable' && !confirm('Отключить сторонние обходы DPI? Оставьте активным только один обход для вашего трафика.')) return;
		fs.exec(HELPER_BIN, ['conflicts_resolve', '--action', action]).then(function() {
			if (action === 'keep') { try { sessionStorage.setItem('bcw_conflicts_ignored', '1'); } catch (e) {} }
			location.reload();
		}).catch(function() {});
	}

	var details = [];
	if (tables) details.push('nft: ' + tables);
	if (pkgs) details.push('пакеты: ' + pkgs);
	if (foreign) details.push('движков: ' + foreign);
	if (disabledByUs) details.push('отключены: ' + disabledByUs);

	return E('div', {
		class: 'bcw-card',
		style: 'border:1px solid #d97706; background:rgba(217,119,6,.08); margin-bottom:14px;'
	}, [
		E('div', { style: 'font-weight:bold; color:#d97706; margin-bottom:6px;' }, '⚠ Найдены сторонние обходы DPI'),
		E('div', { style: 'font-size:13px; line-height:1.45;' }, 'Трафиком должен владеть только один обход DPI: одновременные движки конфликтуют по очередям и маркировкам, поэтому поиск/применение стратегий могут давать ложные результаты. Отключение выполняется только по явной кнопке ниже; пакеты не удаляются, чтобы не потерять движок nfqws2.'),
		details.length ? E('div', { style: 'font-size:12px; opacity:.8; margin-top:6px;' }, details.join(' · ')) : null,
		E('div', { style: 'display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;' }, [
			E('button', { class: 'btn cbi-button cbi-button-action', type: 'button', click: function() { act('disable'); } }, 'Отключить'),
			E('button', { class: 'btn cbi-button', type: 'button', click: function() { act('keep'); } }, 'Скрыть')
		])
	]);
}

return view.extend({
	load: function() {
		// Сначала создаём списки доменов (на чистой установке их ещё нет),
		// иначе info вернёт нулевые счётчики и статусы «не настроен».
		function ensureHostlists() {
			return fs.exec(HELPER_BIN, ['ensure_hostlists']).catch(function() {});
		}
		// Служба могла перезапускаться (подбор, установка): первый отчёт бывает пустым.
		// Делаем несколько попыток, иначе страница остаётся с нулями.
		function getZapretInfoRetry(left) {
			return getZapretInfo().then(function(info) {
				if (info && info.zapret2_running && info.zapret2_running !== 'unknown') return info;
				if (left <= 0) return info;
				return new Promise(function(resolve) {
					setTimeout(resolve, 1500);
				}).then(function() {
					return getZapretInfoRetry(left - 1);
				});
			});
		}

		function getApplyAllStatus() {
			return fs.exec(HELPER_BIN, ['apply_all_status']).then(parseHelperJson).catch(function() { return null; });
		}

		// Hostlists are ensured in the background: the page renders from status/info
		// and must not wait for a potentially slow helper write.
		ensureHostlists().catch(function() {});
		return Promise.all([
			checkHelperStatus(),
			getZapretInfoRetry(3),
			getMetrics(),
			Promise.resolve(null), // doctor is slow; load it after first paint
			getConflicts(),
			getApplyAllStatus()
		]);
	},

	render: function(data) {
		var statusData = data[0] || {};
		var zapretInfo = data[1] || {};
		var metricsData = data[2] || { tests: {}, history: [] };
		var doctorInfo = data[3] || null;
		var conflictsData = data[4] || null;
		var applyAllData = data[5] || null;
		var batchApplyRunning = !!(applyAllData && applyAllData.running);
		var scanRunningOnLoad = !!(statusData && statusData.status === 'running');
		var repairPollTimer = null, repairPollBusy = false;
		var logsData = { scanner_log: 'Загрузка логов...', zapret2_log: 'Загрузка логов...', daemons: '' };
		var curVer = typeof zapretInfo.version === 'string' && zapretInfo.version.trim() ? zapretInfo.version.trim() : null;
		var versionInfo = {
			current_version: curVer,
			has_update: false,
			changelog: zapretInfo.changelog || []
		};

		zapretServicesData = zapretInfo.services || {};
		zapretAllStrategies = zapretInfo.all_strategies || [];
		var lastAppliedResult = (statusData && statusData.apply_result) ? statusData.apply_result : null;

		var container = E('div', { class: 'cbi-map bcw-wrapper' });

		// Scoped Styles & Theme System
		var styleSheet = E('style', {}, [
			'/* BlockcheckW Unified Dashboard Styles & Theme System */\n' +
			'#modal_overlay { cursor: pointer !important; }\n' +
			'#modal_overlay .modal { cursor: default !important; position: relative !important; max-width: min(680px, calc(100vw - 24px)) !important; box-sizing: border-box !important; overflow-x: hidden !important; }\n' +
			'.bcw-modal-actions { display: flex !important; flex-wrap: wrap !important; gap: 8px !important; justify-content: flex-end !important; align-items: center !important; width: 100% !important; max-width: 100% !important; box-sizing: border-box !important; }\n' +
			'.bcw-modal-actions > button { max-width: 100%; box-sizing: border-box; }\n' +
			'#modal_overlay .modal > h4 { display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 12px !important; width: 100% !important; box-sizing: border-box !important; }\n' +
			'.bcw-modal-close-btn { background: transparent !important; border: none !important; color: var(--bcw-text-muted) !important; font-size: 20px !important; font-weight: bold !important; line-height: 1 !important; cursor: pointer !important; padding: 4px 10px !important; border-radius: 6px !important; margin-left: auto !important; transition: all 0.15s ease !important; outline: none !important; min-width: 36px !important; min-height: 36px !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; }\n' +
			'.bcw-modal-close-btn:hover { color: var(--bcw-text-title) !important; background: var(--bcw-bg-card-sub) !important; }\n' +
			'.bcw-modal-close-btn:active { background: var(--bcw-border-divider) !important; transform: scale(0.95) !important; }\n' +
			'@keyframes bcwPulseGlow { 0% { box-shadow: 0 0 0 0 rgba(0, 209, 178, 0.6); } 70% { box-shadow: 0 0 0 12px rgba(0, 209, 178, 0); } 100% { box-shadow: 0 0 0 0 rgba(0, 209, 178, 0); } }\n' +
			'.bcw-highlight-pulse { animation: bcwPulseGlow 1.2s 2 ease-out !important; border-color: #00d1b2 !important; }\n' +
			'.bcw-applied-banner { animation: bcwFadeIn 0.3s ease; }\n' +
			'@keyframes bcwFadeIn { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }\n' +
			'\n' +
			'/* Theme Variables: Footstrap Reference & GitHub Primer Design System */\n' +
			'.bcw-wrapper, .bcw-wrapper[data-theme="dark"], body[data-bcw-theme="dark"] {\n' +
			'  --bcw-font-sans: var(--fs-font-sans, "Manrope", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);\n' +
			'  --bcw-font-mono: var(--fs-font-mono, "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace);\n' +
			'  --bcw-bg-card: var(--fs-panel, #22272e);\n' +
			'  --bcw-bg-card-sub: var(--fs-panel2, #2d333b);\n' +
			'  --bcw-bg-card-inner: var(--fs-panel2, #2d333b);\n' +
			'  --bcw-border-card: var(--fs-border, #444c56);\n' +
			'  --bcw-border-sub: var(--fs-border, #373e47);\n' +
			'  --bcw-border-divider: var(--fs-hairline-color, rgba(255, 255, 255, 0.08));\n' +
			'  --bcw-text-title: var(--fs-text, #f0f6fc);\n' +
			'  --bcw-text-main: var(--fs-dim, #adbac7);\n' +
			'  --bcw-text-muted: var(--fs-faint, #768390);\n' +
			'  --bcw-accent: var(--fs-accent, #569df5);\n' +
			'  --bcw-accent-soft: var(--fs-accent-soft, rgba(86, 157, 245, 0.14));\n' +
			'  --bcw-on-accent: var(--fs-on-accent, #10151c);\n' +
			'  --bcw-good: var(--fs-good, #5aad5d);\n' +
			'  --bcw-good-soft: var(--fs-good-soft, rgba(90, 173, 93, 0.14));\n' +
			'  --bcw-on-good: var(--fs-on-good, #10151c);\n' +
			'  --bcw-warn: var(--fs-warn, #c79128);\n' +
			'  --bcw-warn-soft: var(--fs-warn-soft, rgba(199, 145, 40, 0.14));\n' +
			'  --bcw-danger: var(--fs-danger, #ea7a74);\n' +
			'  --bcw-danger-soft: var(--fs-danger-soft, rgba(234, 122, 116, 0.14));\n' +
			'  --bcw-on-danger: var(--fs-on-danger, #10151c);\n' +
			'  --bcw-track: var(--fs-track, #373e47);\n' +
			'  --bcw-radius-lg: var(--fs-radius-lg, 12px);\n' +
			'  --bcw-radius: var(--fs-radius, 10px);\n' +
			'  --bcw-radius-sm: var(--fs-radius-sm, 8px);\n' +
			'  --bcw-radius-pill: 999px;\n' +
			'  --bcw-btn-bg: var(--fs-panel2, #2d333b);\n' +
			'  --bcw-btn-color: var(--bcw-text-title);\n' +
			'  --bcw-btn-border: var(--fs-border, #444c56);\n' +
			'  --bcw-btn-hover-bg: #373e47;\n' +
			'  --bcw-btn-hover-color: #ffffff;\n' +
			'  --bcw-tile-bg: var(--fs-panel2, #2d333b);\n' +
			'  --bcw-tile-border: var(--fs-border, #444c56);\n' +
			'  --bcw-tile-color: var(--bcw-text-main);\n' +
			'  --bcw-tile-hover-bg: #373e47;\n' +
			'  --bcw-tile-active-bg: var(--bcw-accent-soft);\n' +
			'  --bcw-tile-active-color: var(--bcw-accent);\n' +
			'  --bcw-code-bg: #161b22;\n' +
			'  --bcw-code-color: #7ee787;\n' +
			'  --bcw-code-border: #30363d;\n' +
			'  --bcw-chk-bg: #1c2128;\n' +
			'  --bcw-chk-border: #444c56;\n' +
			'  --bcw-select-bg: var(--fs-panel2, #2d333b);\n' +
			'  --bcw-select-color: #f0f6fc;\n' +
			'  --bcw-select-border: var(--fs-border, #444c56);\n' +
			'  --bcw-hint-bg: rgba(86, 157, 245, 0.08);\n' +
			'  --bcw-hint-border: rgba(86, 157, 245, 0.25);\n' +
			'  --bcw-hint-item-bg: rgba(0, 0, 0, 0.22);\n' +
			'  --bcw-card-shadow: 0 1px 3px rgba(0, 0, 0, 0.16), 0 1px 2px rgba(0, 0, 0, 0.12);\n' +
			'}\n' +
			'\n' +
			'/* Theme Variables: Light Theme (GitHub Primer Light) */\n' +
			'.bcw-wrapper[data-theme="light"], body[data-bcw-theme="light"] {\n' +
			'  --bcw-font-sans: var(--fs-font-sans, "Manrope", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);\n' +
			'  --bcw-font-mono: var(--fs-font-mono, "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace);\n' +
			'  --bcw-bg-card: #ffffff;\n' +
			'  --bcw-bg-card-sub: #f6f8fa;\n' +
			'  --bcw-bg-card-inner: #f6f8fa;\n' +
			'  --bcw-border-card: #d0d7de;\n' +
			'  --bcw-border-sub: #e1e4e8;\n' +
			'  --bcw-border-divider: rgba(0, 0, 0, 0.08);\n' +
			'  --bcw-text-title: #1f2328;\n' +
			'  --bcw-text-main: #33383d;\n' +
			'  --bcw-text-muted: #57606a;\n' +
			'  --bcw-accent: #0969da;\n' +
			'  --bcw-accent-soft: rgba(9, 105, 218, 0.1);\n' +
			'  --bcw-on-accent: #ffffff;\n' +
			'  --bcw-good: #1a7f37;\n' +
			'  --bcw-good-soft: rgba(26, 127, 55, 0.1);\n' +
			'  --bcw-on-good: #ffffff;\n' +
			'  --bcw-warn: #946300;\n' +
			'  --bcw-warn-soft: rgba(148, 99, 0, 0.1);\n' +
			'  --bcw-danger: #cf222e;\n' +
			'  --bcw-danger-soft: rgba(207, 34, 46, 0.1);\n' +
			'  --bcw-on-danger: #ffffff;\n' +
			'  --bcw-track: #eaeef2;\n' +
			'  --bcw-radius-lg: var(--fs-radius-lg, 12px);\n' +
			'  --bcw-radius: var(--fs-radius, 10px);\n' +
			'  --bcw-radius-sm: var(--fs-radius-sm, 8px);\n' +
			'  --bcw-radius-pill: 999px;\n' +
			'  --bcw-btn-bg: #f6f8fa;\n' +
			'  --bcw-btn-color: #1f2328;\n' +
			'  --bcw-btn-border: #d0d7de;\n' +
			'  --bcw-btn-hover-bg: #eaeef2;\n' +
			'  --bcw-btn-hover-color: #0969da;\n' +
			'  --bcw-tile-bg: #ffffff;\n' +
			'  --bcw-tile-border: #d0d7de;\n' +
			'  --bcw-tile-color: #24292f;\n' +
			'  --bcw-tile-hover-bg: #f3f6fc;\n' +
			'  --bcw-tile-active-bg: rgba(9, 105, 218, 0.1);\n' +
			'  --bcw-tile-active-color: #0969da;\n' +
			'  --bcw-code-bg: #f6f8fa;\n' +
			'  --bcw-code-color: #116329;\n' +
			'  --bcw-code-border: #d0d7de;\n' +
			'  --bcw-chk-bg: #ffffff;\n' +
			'  --bcw-chk-border: #8c959f;\n' +
			'  --bcw-select-bg: #ffffff;\n' +
			'  --bcw-select-color: #1f2328;\n' +
			'  --bcw-select-border: #d0d7de;\n' +
			'  --bcw-hint-bg: rgba(9, 105, 218, 0.06);\n' +
			'  --bcw-hint-border: rgba(9, 105, 218, 0.22);\n' +
			'  --bcw-hint-item-bg: #ffffff;\n' +
			'  --bcw-card-shadow: 0 1px 3px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04);\n' +
			'}\n' +
			'\n' +
			'.bcw-wrapper { width: 100%; max-width: 100%; box-sizing: border-box; overflow-x: hidden; }\n' +
			'.bcw-wrapper * { box-sizing: border-box; }\n' +
			'.bcw-container { display: flex; flex-direction: column; gap: 16px; margin-top: 8px; width: 100%; max-width: 100%; overflow-x: hidden; }\n' +
			'.bcw-card { background: var(--bcw-bg-card); border: 1px solid var(--bcw-border-card); border-radius: var(--bcw-radius-lg); padding: 20px 22px; box-shadow: var(--bcw-card-shadow); width: 100%; max-width: 100%; overflow-x: hidden; color: var(--bcw-text-main); font-family: var(--bcw-font-sans); transition: background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease; }\n' +
			'.bcw-status-pill { display: inline-flex; align-items: center; gap: 7px; padding: 3px 12px; font-size: 11.5px; font-weight: 600; border-radius: var(--bcw-radius-pill); border: 1px solid transparent; line-height: 1.2; letter-spacing: -0.01em; }\n' +
			'.bcw-status-pill.online { background: var(--bcw-good-soft); color: var(--bcw-good); border-color: color-mix(in srgb, var(--bcw-good) 35%, transparent); }\n' +
			'.bcw-status-pill.offline { background: var(--bcw-danger-soft); color: var(--bcw-danger); border-color: color-mix(in srgb, var(--bcw-danger) 35%, transparent); }\n' +
			'.bcw-status-pill.paused { background: var(--bcw-warn-soft); color: var(--bcw-warn); border-color: color-mix(in srgb, var(--bcw-warn) 35%, transparent); }\n' +
			'.bcw-status-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; box-shadow: 0 0 6px currentColor; }\n' +
			'.bcw-status-pill.online .bcw-status-dot { animation: bcwDotPulse 2s infinite ease-in-out; }\n' +
			'@keyframes bcwDotPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(0.85); } }\n' +
			'.bcw-progressbar-track { background: var(--bcw-track); border-radius: var(--bcw-radius-pill); height: 8px; width: 100%; overflow: hidden; margin: 12px 0; border: none; }\n' +
			'.bcw-progressbar-fill { background: var(--bcw-accent); height: 100%; border-radius: var(--bcw-radius-pill); transition: width 0.3s cubic-bezier(0.4, 0, 0.2, 1); }\n' +
			'.bcw-card-header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid var(--bcw-border-divider); width: 100%; }\n' +
			'.bcw-spoiler-header:hover { background: var(--bcw-bg-card-sub); border-radius: 6px; }\n' +
			'.bcw-spoiler-btn { background: var(--bcw-btn-bg) !important; color: var(--bcw-btn-color) !important; border: 1px solid var(--bcw-btn-border) !important; }\n' +
			'.bcw-spoiler-btn:hover { background: var(--bcw-btn-hover-bg) !important; color: var(--bcw-btn-hover-color) !important; border-color: #3273dc !important; }\n' +
			'.bcw-card-title { font-size: 15px; font-weight: bold; margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--bcw-text-title); line-height: 1.4; word-break: break-word; }\n' +
			'.bcw-header-title { color: var(--bcw-text-title); }\n' +
			'.bcw-header-sub { color: var(--bcw-text-muted); }\n' +
			'\n' +
			'/* Header Action Elements */\n' +
			'.bcw-header-item { height: 32px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 0 10px; font-size: 12px; font-weight: 600; border-radius: 7px; box-sizing: border-box; line-height: 1; white-space: nowrap; transition: all 0.15s ease; border: 1px solid var(--bcw-btn-border); }\n' +
			'.bcw-header-btn { background: var(--bcw-btn-bg); color: var(--bcw-btn-color); cursor: pointer; text-decoration: none; }\n' +
			'.bcw-header-btn:hover { background: var(--bcw-btn-hover-bg); color: var(--bcw-btn-hover-color); border-color: var(--bcw-accent); }\n' +
			'.bcw-header-badge { background: var(--bcw-btn-bg); color: var(--bcw-btn-color); }\n' +
			'\n' +
			'/* Theme Selector & Unified Selects */\n' +
			'.bcw-theme-select { width: auto !important; min-width: 0 !important; max-width: 140px; appearance: none; -webkit-appearance: none; -moz-appearance: none; padding-right: 24px !important; padding-left: 10px !important; background-image: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'8\' height=\'5\'%3E%3Cpath d=\'M0 0l4 4 4-4z\' fill=\'%23888888\'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 8px center; background-size: 8px 5px; cursor: pointer; font-weight: 600; outline: none; }\n' +
			'.bcw-theme-select option { background: var(--bcw-bg-card); color: var(--bcw-text-title); }\n' +
			'\n' +
			'/* Finder Mode Tiles Grid */\n' +
			'.bcw-tiles-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 10px; width: 100%; margin-top: 4px; }\n' +
			'.bcw-tile-btn { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 12px 8px; border-radius: var(--bcw-radius); background: var(--bcw-tile-bg); border: 1px solid var(--bcw-tile-border); color: var(--bcw-tile-color); cursor: pointer; transition: all 0.15s ease; user-select: none; text-align: center; min-height: 68px; box-sizing: border-box; font-family: var(--bcw-font-sans); }\n' +
			'.bcw-tile-btn:hover { background: var(--bcw-tile-hover-bg); border-color: #61afef; color: var(--bcw-text-title); transform: translateY(-2px); box-shadow: 0 4px 12px rgba(0,0,0,0.18); }\n' +
			'.bcw-tile-btn.active { background: var(--bcw-tile-active-bg); border-color: var(--bcw-accent); color: var(--bcw-accent); font-weight: bold; box-shadow: 0 0 0 1px var(--bcw-accent), 0 4px 14px rgba(86, 157, 245, 0.22); }\n' +
			'.bcw-tile-icon { font-size: 20px; line-height: 1; margin-bottom: 5px; }\n' +
			'.bcw-tile-name { font-size: 12px; line-height: 1.25; font-weight: 600; }\n' +
			'.bcw-select { box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; height: 36px; padding: 0 28px 0 12px; font-size: 12.5px; font-weight: 600; border-radius: 8px; background-color: var(--bcw-select-bg); color: var(--bcw-select-color); border: 1px solid var(--bcw-select-border); outline: none; cursor: pointer; transition: all 0.15s ease; appearance: none; -webkit-appearance: none; -moz-appearance: none; background-image: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'9\' height=\'6\'%3E%3Cpath d=\'M0 0l4.5 5L9 0z\' fill=\'%238b949e\'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 10px center; background-size: 9px 6px; }\n' +
			'.bcw-select:hover, .bcw-select:focus { border-color: var(--bcw-accent); box-shadow: 0 0 0 2px var(--bcw-accent-soft); }\n' +
			'.bcw-target-summary { margin-top: 14px; padding: 12px 14px; border-radius: 6px; background: var(--bcw-bg-card-sub); border: 1px solid var(--bcw-border-sub); display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; width: 100%; }\n' +
			'\n' +
			'/* Mode Hints Box */\n' +
			'.bcw-hint-box { margin-top: 14px; padding: 14px 16px; border-radius: 6px; background: var(--bcw-hint-bg); border: 1px solid var(--bcw-hint-border); border-left: 4px solid #61afef; display: flex; flex-direction: column; gap: 8px; font-size: 13px; line-height: 1.5; width: 100%; }\n' +
			'.bcw-hint-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: bold; color: #61afef; font-size: 14px; }\n' +
			'.bcw-hint-summary { color: var(--bcw-text-title); font-size: 13px; font-weight: 500; word-break: break-word; }\n' +
			'.bcw-hint-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; margin-top: 6px; padding-top: 10px; border-top: 1px solid var(--bcw-border-divider); width: 100%; }\n' +
			'.bcw-hint-item { display: flex; flex-direction: column; justify-content: flex-start; gap: 4px; background: var(--bcw-hint-item-bg); padding: 10px 14px; border-radius: 6px; border: 1px solid var(--bcw-border-sub); height: 100%; box-sizing: border-box; width: 100%; }\n' +
			'.bcw-hint-item-title { font-weight: bold; font-size: 12px; color: #98c379; display: flex; align-items: center; gap: 6px; }\n' +
			'.bcw-hint-item-text { font-size: 12px; color: var(--bcw-text-main); line-height: 1.45; word-break: break-word; }\n' +
			'\n' +
			'/* Test Strategy Hint Callout */\n' +
			'.bcw-test-hint-box { margin-top: 10px; padding: 12px 14px; background: var(--bcw-hint-bg); border: 1px solid var(--bcw-hint-border); border-left: 4px solid #3273dc; border-radius: 6px; font-size: 13px; line-height: 1.5; color: var(--bcw-text-main); }\n' +
			'\n' +
			'/* Custom Bulletproof Checkbox (Immune to theme cascade conflicts) */\n' +
			'.bcw-chk-wrap { display: inline-flex !important; align-items: center !important; gap: 10px !important; cursor: pointer !important; user-select: none !important; position: relative !important; }\n' +
			'.bcw-chk-input { position: absolute !important; opacity: 0 !important; width: 0 !important; height: 0 !important; margin: 0 !important; pointer-events: none !important; appearance: none !important; -webkit-appearance: none !important; border: none !important; background: none !important; }\n' +
			'.bcw-chk-input::before, .bcw-chk-input::after { content: none !important; display: none !important; width: 0 !important; height: 0 !important; border: none !important; }\n' +
			'.bcw-chk-box { width: 20px !important; height: 20px !important; min-width: 20px !important; min-height: 20px !important; border-radius: 6px !important; border: 1.5px solid var(--bcw-chk-border) !important; background: var(--bcw-chk-bg) !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; transition: all 0.2s ease !important; box-sizing: border-box !important; position: relative !important; }\n' +
			'.bcw-chk-wrap:hover .bcw-chk-box { border-color: #00d1b2 !important; }\n' +
			'.bcw-chk-input:checked + .bcw-chk-box { background: #00d1b2 !important; border-color: #00d1b2 !important; box-shadow: 0 0 10px rgba(0, 209, 178, 0.4) !important; }\n' +
			'.bcw-chk-input:checked + .bcw-chk-box::after { content: \"\" !important; display: block !important; width: 5px !important; height: 9px !important; border: solid #091a18 !important; border-width: 0 2.5px 2.5px 0 !important; transform: rotate(45deg) translate(-1px, -1px) !important; }\n' +
			'\n' +
			'/* Unified Actions Grid (Equal Size) */\n' +
			'.bcw-actions-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; width: 100%; margin-top: 14px; }\n' +
			'.bcw-action-btn { height: 44px; box-sizing: border-box; padding: 0 16px; font-size: 13.5px; font-weight: bold; border-radius: 8px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 8px; transition: all 0.2s ease; line-height: 1.2; text-align: center; white-space: nowrap; border: 1px solid transparent; user-select: none; width: 100%; }\n' +
			'.bcw-action-btn-primary { background: var(--bcw-accent); color: var(--bcw-on-accent); border-color: transparent; box-shadow: 0 1px 3px rgba(0,0,0,0.12); }\n' +
			'.bcw-action-btn-primary:hover { filter: brightness(1.08); box-shadow: 0 4px 14px rgba(86, 157, 245, 0.35); transform: translateY(-1px); }\n' +
			'.bcw-action-btn-stop { background: var(--bcw-danger); color: var(--bcw-on-danger); border-color: transparent; box-shadow: 0 1px 3px rgba(0,0,0,0.12); }\n' +
			'.bcw-action-btn-stop:hover { filter: brightness(1.08); box-shadow: 0 4px 14px rgba(234, 122, 116, 0.35); transform: translateY(-1px); }\n' +
			'.bcw-action-btn-secondary { background: var(--bcw-btn-bg); border-color: var(--bcw-btn-border); color: var(--bcw-btn-color); }\n' +
			'.bcw-action-btn-secondary:hover { background: var(--bcw-btn-hover-bg); color: var(--bcw-btn-hover-color); border-color: #3273dc; transform: translateY(-1px); }\n' +
			'.bcw-action-btn-speed { background: var(--bcw-btn-bg); border-color: var(--bcw-btn-border); color: #61afef; }\n' +
			'.bcw-action-btn-speed:hover { background: rgba(97, 175, 239, 0.15); border-color: #61afef; color: #61afef; transform: translateY(-1px); box-shadow: 0 0 12px rgba(97, 175, 239, 0.25); }\n' +
			'.bcw-param-hint { font-size: 11.5px; opacity: 0.85; line-height: 1.45; word-break: normal; overflow-wrap: break-word; color: var(--bcw-text-muted); }\n' +
			'\n' +
			'/* Legacy / General Action Buttons */\n' +
			'.bcw-action-bar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; padding-top: 4px; width: 100%; }\n' +
			'.bcw-btn-launch, .bcw-btn-stop, .bcw-btn-secondary { height: 36px; box-sizing: border-box; padding: 0 16px; font-size: 13px; font-weight: 600; border-radius: 8px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: all 0.2s; line-height: 1; white-space: nowrap; border: 1px solid transparent; }\n' +
			'.bcw-btn-launch { background: var(--bcw-accent); color: var(--bcw-on-accent); border-color: var(--bcw-accent); box-shadow: 0 2px 8px rgba(86,157,245,0.25); }\n' +
			'.bcw-btn-launch:hover { filter: brightness(1.08); box-shadow: 0 4px 14px rgba(86,157,245,0.35); transform: translateY(-1px); }\n' +
			'.bcw-btn-stop { background: #ff3860; color: #fff; border-color: #ff3860; box-shadow: 0 2px 8px rgba(255,56,96,0.25); }\n' +
			'.bcw-btn-stop:hover { background: #ff4d73; box-shadow: 0 0 14px rgba(255,56,96,0.4); }\n' +
			'.bcw-btn-secondary { background: var(--bcw-btn-bg); border-color: var(--bcw-btn-border); color: var(--bcw-btn-color); }\n' +
			'.bcw-btn-secondary:hover { background: var(--bcw-btn-hover-bg); color: var(--bcw-btn-hover-color); border-color: #3273dc; }\n' +
			'\n' +
			'/* Utility Buttons */\n' +
			'.bcw-btn-sm { height: 32px; padding: 0 14px; font-size: 12px; font-weight: 600; border-radius: 6px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; box-sizing: border-box; cursor: pointer; transition: all 0.2s; white-space: nowrap; line-height: 1; }\n' +
			'\n' +
			'/* Strategy Card Item */\n' +
			'.bcw-strat-item { background: var(--bcw-bg-card-sub); border: 1px solid var(--bcw-border-sub); padding: 14px; border-radius: 6px; display: flex; flex-direction: column; gap: 8px; width: 100%; box-sizing: border-box; }\n' +
			'\n' +
			'/* Code and Console Boxes */\n' +
			'.bcw-code-box { box-sizing: border-box; background: var(--bcw-code-bg); color: var(--bcw-code-color); padding: 12px 14px; border-radius: 6px; font-size: 11.5px; font-family: "SF Mono", "Consolas", "Courier New", monospace; line-height: 1.45; white-space: pre-wrap; word-break: break-all; overflow-wrap: anywhere; margin: 0; max-height: 250px; overflow-y: auto; overflow-x: hidden; width: 100%; max-width: 100%; border: 1px solid var(--bcw-code-border); }\n' +
			'.bcw-log-tabs { display: flex; flex-wrap: wrap; gap: 8px; width: 100%; }\n' +
			'.bcw-log-tab-btn { height: 32px; padding: 0 14px; font-size: 12px; font-weight: 500; cursor: pointer; border-radius: 6px; border: 1px solid var(--bcw-btn-border); background: var(--bcw-btn-bg); color: var(--bcw-btn-color); transition: all 0.2s; display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; line-height: 1; }\n' +
			'.bcw-log-tab-btn.active { background: #3273dc; color: #fff; border-color: #3273dc; font-weight: bold; }\n' +
			'.bcw-line-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 8px; width: 100%; }\n' +
			'.bcw-form-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 12px; width: 100%; }\n' +
			'.bcw-form-label { font-weight: bold; min-width: 140px; font-size: 13px; color: var(--bcw-text-main); }\n' +
			'\n' +
			'/* Light Theme Specific Fine-Tuning */\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-action-btn-primary, .bcw-wrapper[data-theme="light"] .bcw-btn-launch { background: #0969da; border-color: #0969da; color: #ffffff; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-action-btn-primary:hover, .bcw-wrapper[data-theme="light"] .bcw-btn-launch:hover { background: #0550ae; border-color: #0550ae; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-active-spoiler-arrow, .bcw-wrapper[data-theme="light"] .bcw-spoiler-arrow { color: #0969da !important; }\n' +
			'.bcw-wrapper[data-theme="light"] [style*="color: #abb2bf"], .bcw-wrapper[data-theme="light"] [style*="color:#abb2bf"] { color: var(--bcw-text-main) !important; }\n' +
			'.bcw-wrapper[data-theme="light"] [style*="color: #e5e9f0"], .bcw-wrapper[data-theme="light"] [style*="color:#e5e9f0"] { color: var(--bcw-text-title) !important; }\n' +
			'.bcw-wrapper[data-theme="light"] [style*="background: #252830"], .bcw-wrapper[data-theme="light"] [style*="background: #282c34"], .bcw-wrapper[data-theme="light"] [style*="background: rgba(255,255,255,0.03)"], .bcw-wrapper[data-theme="light"] [style*="background: rgba(0,0,0,0.25)"], .bcw-wrapper[data-theme="light"] [style*="background: rgba(0, 0, 0, 0.25)"] { background: var(--bcw-bg-card-sub) !important; border-color: var(--bcw-border-sub) !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-services-hub-card, .bcw-wrapper[data-theme="light"] .bcw-tiles-grid { background: #ffffff !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-tile-btn { background: #ffffff !important; color: #1f2328 !important; border-color: #e1e4e8 !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-tile-btn:hover { background: #f3f6fc !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-tile-btn.active { background: #eaf2ff !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-tile-name { color: #1f2328 !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-tile-meta { color: #57606a !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-tile-icon { background: #f6f8fa !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-btn-secondary, .bcw-wrapper[data-theme="light"] .bcw-header-btn, .bcw-wrapper[data-theme="light"] .bcw-btn-sm:not(.cbi-button-negative):not(.cbi-button-action) { background: #f6f8fa !important; color: #1f2328 !important; border-color: #d0d7de !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-btn-secondary:hover, .bcw-wrapper[data-theme="light"] .bcw-header-btn:hover { background: #eaeef2 !important; color: #0969da !important; border-color: #0969da !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-btn-danger-outline { color: #cf222e !important; border-color: rgba(207, 34, 46, 0.35) !important; background: #fff5f5 !important; }\n' +
			'.bcw-wrapper[data-theme="light"] select, .bcw-wrapper[data-theme="light"] input[type="text"], .bcw-wrapper[data-theme="light"] input[type="url"], .bcw-wrapper[data-theme="light"] input[type="time"], .bcw-wrapper[data-theme="light"] textarea { background-color: #ffffff !important; color: #1f2328 !important; border-color: #d0d7de !important; }\n' +
			'.bcw-wrapper[data-theme="light"] select option { background: #ffffff !important; color: #1f2328 !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-group-hdr { background: #f6f8fa !important; color: #57606a !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-hl-row { background: transparent !important; color: #1f2328 !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-hl-row.active { background: rgba(9, 105, 218, 0.1) !important; color: #0969da !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-filter-pill { background: #f6f8fa !important; color: #24292f !important; border-color: #d0d7de !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-filter-pill.active { background: #0969da !important; color: #ffffff !important; border-color: #0969da !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-main-tab:not(.active) { background: transparent !important; color: #24292f !important; }\n' +
			'.bcw-wrapper[data-theme="light"] .bcw-main-tab:not(.active):hover { background: #f3f6fc !important; color: #1f2328 !important; }\n' +
			'\n' +
			'/* Modal Theme Support */\n' +
			'body[data-bcw-theme="light"] #modal_overlay .modal { background: #ffffff !important; color: #24292f !important; border: 1px solid #d0d7de !important; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15) !important; }\n' +
			'body[data-bcw-theme="light"] #modal_overlay .modal h4 { color: #1f2328 !important; border-bottom: 1px solid #e1e4e8 !important; }\n' +
			'body[data-bcw-theme="light"] .bcw-modal-close-btn { color: #57606a !important; }\n' +
			'body[data-bcw-theme="light"] .bcw-modal-close-btn:hover { color: #1f2328 !important; background: rgba(0, 0, 0, 0.08) !important; }\n' +
			'body[data-bcw-theme="light"] #modal_overlay [style*="color: #abb2bf"], body[data-bcw-theme="light"] #modal_overlay [style*="color:#abb2bf"] { color: #57606a !important; }\n' +
			'body[data-bcw-theme="light"] #modal_overlay [style*="color: #e5e9f0"], body[data-bcw-theme="light"] #modal_overlay [style*="color:#e5e9f0"] { color: #24292f !important; }\n' +
			'body[data-bcw-theme="light"] #modal_overlay [style*="background: #282c34"], body[data-bcw-theme="light"] #modal_overlay [style*="background: rgba(255,255,255,0.03)"] { background: #f6f8fa !important; border-color: #d0d7de !important; }\n' +
			'body[data-bcw-theme="light"] #modal_overlay [style*="background: #1c2027"] { background: #eaeef2 !important; color: #0969da !important; }\n' +
			'\n' +
			'/* Responsive Overhaul */\n' +
			'@media (max-width: 1050px) {\n' +
			'  .bcw-actions-grid { grid-template-columns: repeat(2, 1fr); }\n' +
			'}\n' +
			'@media (max-width: 600px) {\n' +
			'  .bcw-actions-grid { grid-template-columns: 1fr; }\n' +
			'  .bcw-action-bar { flex-direction: column; width: 100%; }\n' +
			'  .bcw-action-bar button { width: 100%; justify-content: center; }\n' +
			'}\n' +
			'@media (max-width: 600px) {\n' +
			'  .bcw-card { padding: 12px 14px; border-radius: 6px; }\n' +
			'  .bcw-card-header { flex-direction: column; align-items: stretch; gap: 10px; }\n' +
			'  .bcw-card-header > div:last-child { width: 100%; display: flex; flex-wrap: wrap; gap: 8px; }\n' +
			'  .bcw-card-header > div:last-child button, .bcw-card-header > div:last-child a, .bcw-card-header > div:last-child select { width: 100%; justify-content: center; }\n' +
			'  .bcw-header-title { font-size: 16px !important; }\n' +
			'  .bcw-header-sub { font-size: 11.5px !important; }\n' +
			'  .bcw-header-actions { width: 100% !important; gap: 6px !important; margin-top: 10px !important; }\n' +
			'  .bcw-header-actions .bcw-header-item { flex: 1 1 calc(50% - 6px); justify-content: center; font-size: 11px; padding: 0 6px; }\n' +
			'  .bcw-tiles-grid { grid-template-columns: repeat(auto-fill, minmax(105px, 1fr)); gap: 8px; }\n' +
			'  .bcw-tile-btn { padding: 10px 4px; min-height: 58px; }\n' +
			'  .bcw-tile-icon { font-size: 18px; }\n' +
			'  .bcw-tile-name { font-size: 11px; }\n' +
			'  .bcw-hint-box { padding: 10px 12px; }\n' +
			'  .bcw-hint-grid { grid-template-columns: 1fr; gap: 8px; }\n' +
			'  .bcw-target-summary { flex-direction: column; align-items: flex-start; gap: 8px; }\n' +
			'  .bcw-form-row { flex-direction: column; align-items: stretch; gap: 6px; }\n' +
			'  .bcw-form-label { min-width: 0; }\n' +
			'  .bcw-quick-urls { margin-left: 0 !important; }\n' +
			'  .bcw-versions-bar { flex-direction: column !important; align-items: stretch !important; gap: 8px !important; }\n' +
			'  .bcw-versions-bar select { width: 100% !important; max-width: 100% !important; }\n' +
			'  .bcw-versions-actions { display: flex !important; gap: 8px !important; width: 100% !important; }\n' +
			'  .bcw-versions-actions button { flex: 1 1 50% !important; justify-content: center !important; }\n' +
			'  .bcw-line-grid { grid-template-columns: 1fr; }\n' +
			'  .bcw-log-tab-btn { flex: 1 1 calc(33.3% - 6px); padding: 0 6px; font-size: 11px; justify-content: center; text-align: center; }\n' +
			'  .bcw-log-controls { width: 100%; justify-content: space-between; }\n' +
			'  .bcw-code-box { font-size: 11px; padding: 10px 12px; }\n' +
			'  .bcw-strat-header { flex-direction: column; align-items: stretch !important; }\n' +
			'  .bcw-strat-apply-btn { width: 100% !important; height: 36px !important; }\n' +
			'}\n'
		]);
		container.appendChild(styleSheet);
		var tabStyles = E('style');
		tabStyles.textContent = [
			'.bcw-main-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:4px 0 14px;padding:6px;background:var(--bcw-bg-card);border:1px solid var(--bcw-border-card);border-radius:12px;}',
			'.bcw-main-tab{min-height:36px;padding:0 14px;border-radius:9px;border:1px solid transparent;background:transparent;color:var(--bcw-text-main);cursor:pointer;font-size:13px;font-weight:600;font-family:inherit;display:inline-flex;align-items:center;gap:6px;transition:all .15s ease;}',
			'.bcw-main-tab:hover{background:var(--bcw-bg-card-sub);color:var(--bcw-text-title);}',
			'.bcw-main-tab.active{background:var(--bcw-accent);border-color:var(--bcw-accent);color:var(--bcw-on-accent);box-shadow:0 2px 10px rgba(86,157,245,.28);}',
			'.bcw-wrapper[data-theme="light"] .bcw-main-tab.active{color:#fff;}',
			'@media(max-width:720px){.bcw-main-tab{flex:1 1 calc(50% - 6px);justify-content:center;padding:0 8px;font-size:12px;}}',
			'.bcw-autopilot-pill{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 10px;border-radius:999px;font-size:11.5px;font-weight:600;border:1px solid var(--bcw-border-sub);background:var(--bcw-bg-card-sub);color:var(--bcw-text-main);cursor:pointer;white-space:nowrap;transition:all .15s ease;text-box:trim-both cap alphabetic;}',
			'.bcw-autopilot-pill.ok{background:var(--bcw-good-soft);color:var(--bcw-good);border-color:color-mix(in srgb,var(--bcw-good) 35%,transparent);}',
			'.bcw-autopilot-pill.warn{background:var(--bcw-warn-soft);color:var(--bcw-warn);border-color:color-mix(in srgb,var(--bcw-warn) 40%,transparent);}',
			'.bcw-autopilot-pill.err{background:var(--bcw-danger-soft);color:var(--bcw-danger);border-color:color-mix(in srgb,var(--bcw-danger) 40%,transparent);}',
			'.bcw-mini-action-btn{flex-shrink:0;height:24px;min-height:24px;padding:0 9px;border-radius:6px;font-size:11px;font-weight:600;font-family:inherit;line-height:1;display:inline-flex;align-items:center;justify-content:center;gap:4px;cursor:pointer;white-space:nowrap;border:1px solid var(--bcw-accent);background:var(--bcw-accent);color:var(--bcw-on-accent);transition:all .15s ease;}',
			'.bcw-mini-action-btn:hover{filter:brightness(1.08);}',
			'.bcw-wrapper[data-theme="light"] .bcw-mini-action-btn{background:#0969da;border-color:#0969da;color:#ffffff;}',
			'.bcw-svc-edit-btn{width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;border:1px solid var(--bcw-border-sub);border-radius:6px;font-size:12px;color:var(--bcw-text-muted);background:transparent;transition:all .15s ease;}',
			'.bcw-svc-edit-btn:hover{border-color:var(--bcw-accent);color:var(--bcw-text-title);background:var(--bcw-bg-card-sub);}',
			'.bcw-notif-wrap{position:relative;display:inline-flex;}',
			'.bcw-notif-btn{position:relative;min-width:34px;padding:0 10px;}',
			'.bcw-notif-badge{position:absolute;top:-5px;right:-5px;min-width:17px;height:17px;padding:0 4px;border-radius:999px;background:#e5605c;color:#fff;font-size:10px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,.35);}',
			'.bcw-notif-popover{position:fixed;left:8px;top:48px;width:360px;max-width:calc(100vw - 16px);max-height:420px;display:flex;flex-direction:column;background:var(--bcw-bg-card);border:1px solid var(--bcw-border-card);border-radius:12px;box-shadow:0 14px 36px rgba(0,0,0,.45);z-index:9500;overflow:hidden;}',
			'.bcw-notif-hdr{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--bcw-border-divider);font-weight:700;font-size:13px;color:var(--bcw-text-title);}',
			'.bcw-notif-list{overflow-y:auto;flex:1 1 auto;min-height:0;max-height:340px;padding:6px;}',
			'.bcw-notif-item{display:flex;gap:10px;padding:9px 10px;border-radius:8px;border-bottom:1px solid var(--bcw-border-divider);font-size:12px;line-height:1.4;}',
			'.bcw-notif-item:last-child{border-bottom:0;}',
			'.bcw-notif-item.unread{background:var(--bcw-accent-soft);}',
			'.bcw-group-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:36px;padding:6px 12px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:var(--bcw-text-muted);background:var(--bcw-bg-card-sub);border-bottom:1px solid var(--bcw-border-divider);overflow:hidden;}',
			'.bcw-group-hdr > span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
			'.bcw-live-chip{font-size:11px;padding:3px 9px;border-radius:999px;font-weight:600;white-space:nowrap;border:1px solid var(--bcw-border-divider);color:var(--bcw-text-muted);line-height:1.15;text-box:trim-both cap alphabetic;}',
			'.bcw-live-chip.ok{background:rgba(53,192,122,.12);color:#35c07a;border-color:rgba(53,192,122,.35);}',
			'.bcw-live-chip.warn{background:rgba(240,177,63,.12);color:#f0b13f;border-color:rgba(240,177,63,.35);}',
			'.bcw-live-chip.err{background:rgba(229,96,92,.12);color:#e5605c;border-color:rgba(229,96,92,.35);}',
			'.bcw-console-grid{display:grid;grid-template-columns:340px minmax(0,1fr);gap:16px;align-items:start;}',
			'@media(max-width:980px){.bcw-console-grid{grid-template-columns:1fr;}}',
			'.bcw-ws-box{background:var(--bcw-bg-card);border:1px solid var(--bcw-border-card);border-radius:12px;padding:16px 18px;display:flex;flex-direction:column;gap:12px;}',
			'.bcw-yt-strip{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px;border-radius:8px;background:rgba(0,209,178,.08);border:1px solid rgba(0,209,178,.28);font-size:12px;}',
			'.bcw-pill-row{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 10px;}',
			'.bcw-filter-pill{padding:5px 11px;border-radius:999px;border:1px solid var(--bcw-border-sub);background:var(--bcw-bg-card-sub);color:var(--bcw-text-main);font-size:12px;font-weight:600;cursor:pointer;transition:all .15s;}',
			'.bcw-filter-pill:hover{border-color:var(--bcw-accent);color:var(--bcw-text-title);}',
			'.bcw-filter-pill.active{background:var(--bcw-accent);border-color:var(--bcw-accent);color:var(--bcw-on-accent);}',
			'.bcw-wrapper[data-theme="light"] .bcw-filter-pill.active{color:#fff;}',
			'.bcw-hl-layout{display:grid;grid-template-columns:280px minmax(0,1fr);gap:16px;align-items:start;}',
			'@media(max-width:860px){.bcw-hl-layout{grid-template-columns:1fr;}}',
			'.bcw-hl-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;border-bottom:1px solid var(--bcw-border-divider);cursor:pointer;font-size:12.5px;}',
			'.bcw-hl-row:hover{background:var(--bcw-bg-card-sub);}',
			'.bcw-hl-row.active{background:var(--bcw-accent-soft);box-shadow:inset 3px 0 0 var(--bcw-accent);font-weight:600;}',
			'.bcw-diag-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:stretch;}',
			'@media(max-width:900px){.bcw-diag-grid{grid-template-columns:1fr;}}',
			'.bcw-diag-card{padding:18px 20px !important;margin:0 !important;display:flex;flex-direction:column;gap:12px;min-width:0;}',
			'.bcw-diag-card-full{grid-column:1 / -1;}',
			'.bcw-diag-card-hdr{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0;}',
			'.bcw-diag-card-title{margin:0;font-size:14.5px;font-weight:700;color:var(--bcw-text-title);display:inline-flex;align-items:center;gap:7px;line-height:1.3;min-width:0;}',
			'.bcw-diag-card-desc{font-size:12.5px;color:var(--bcw-text-muted);line-height:1.5;margin:0;}',
			'.bcw-diag-card-footer{margin-top:auto;padding-top:12px;border-top:1px solid var(--bcw-border-divider);display:flex;flex-wrap:wrap;align-items:center;gap:8px;}',
			'.bcw-diag-btn{height:36px;min-height:36px;padding:0 14px;border-radius:8px;font-size:12.5px;font-weight:600;font-family:inherit;display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;cursor:pointer;text-decoration:none;white-space:nowrap;line-height:1;transition:all .15s ease;border:1px solid var(--bcw-btn-border);background:var(--bcw-btn-bg);color:var(--bcw-btn-color);}',
			'.bcw-diag-btn:hover:not(:disabled){background:var(--bcw-btn-hover-bg);color:var(--bcw-btn-hover-color);border-color:var(--bcw-accent);transform:translateY(-1px);}',
			'.bcw-diag-btn:disabled{opacity:.55;cursor:not-allowed;transform:none;}',
			'.bcw-diag-btn-primary{background:var(--bcw-accent);border-color:var(--bcw-accent);color:var(--bcw-on-accent);box-shadow:0 2px 8px rgba(86,157,245,.25);}',
			'.bcw-diag-btn-primary:hover:not(:disabled){filter:brightness(1.08);background:var(--bcw-accent);border-color:var(--bcw-accent);color:var(--bcw-on-accent);box-shadow:0 4px 12px rgba(86,157,245,.35);}',
			'.bcw-diag-btn-danger{color:var(--bcw-danger);border-color:color-mix(in srgb,var(--bcw-danger) 40%,transparent);background:var(--bcw-danger-soft);}',
			'.bcw-diag-btn-danger:hover:not(:disabled){background:var(--bcw-danger);border-color:var(--bcw-danger);color:var(--bcw-on-danger);}',
			'.bcw-diag-btn-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;width:100%;}',
			'.bcw-diag-btn-grid .bcw-diag-btn{width:100%;}',
			'.bcw-wrapper[data-theme="light"] .bcw-diag-btn:not(.bcw-diag-btn-primary):not(.bcw-diag-btn-danger), body[data-bcw-theme="light"] .bcw-diag-btn:not(.bcw-diag-btn-primary):not(.bcw-diag-btn-danger){background:#f6f8fa;color:#1f2328;border-color:#d0d7de;}',
			'.bcw-wrapper[data-theme="light"] .bcw-diag-btn:not(.bcw-diag-btn-primary):not(.bcw-diag-btn-danger):hover:not(:disabled){background:#eaeef2;color:#0969da;border-color:#0969da;}',
			'.bcw-wrapper[data-theme="light"] .bcw-diag-btn-primary{background:#0969da;border-color:#0969da;color:#ffffff;}',
			'.bcw-wrapper[data-theme="light"] .bcw-diag-btn-primary:hover:not(:disabled){background:#0550ae;border-color:#0550ae;color:#ffffff;}',
			'.bcw-wrapper[data-theme="light"] .bcw-diag-btn-danger{color:#cf222e;border-color:rgba(207,34,46,.35);background:#fff5f5;}',
			'.bcw-wrapper[data-theme="light"] .bcw-diag-btn-danger:hover:not(:disabled){background:#cf222e;border-color:#cf222e;color:#ffffff;}',
			'.bcw-tspu-proto-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;}',
			'.bcw-tspu-proto-box{background:var(--bcw-bg-card-sub);border:1px solid var(--bcw-border-sub);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;min-width:0;}',
			'.bcw-tspu-notes{background:var(--bcw-bg-card-sub);border:1px solid var(--bcw-border-sub);border-radius:10px;padding:10px 14px;font-size:12px;color:var(--bcw-text-main);line-height:1.5;}',
			'.bcw-evo-spoiler{margin-top:10px;background:var(--bcw-bg-card-sub);border:1px solid var(--bcw-border-sub);border-radius:10px;overflow:hidden;}',
			'.bcw-evo-spoiler>summary{list-style:none;cursor:pointer;padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:13px;font-weight:700;color:var(--bcw-text-title);user-select:none;transition:background .15s ease;}',
			'.bcw-evo-spoiler>summary::-webkit-details-marker{display:none;}',
			'.bcw-evo-spoiler>summary:hover{background:var(--bcw-bg-card-inner);}',
			'.bcw-evo-spoiler-title{display:inline-flex;align-items:center;gap:8px;}',
			'.bcw-evo-spoiler-title::before{content:"▸";display:inline-block;font-size:11px;color:var(--bcw-text-muted);transition:transform .15s ease;}',
			'.bcw-evo-spoiler[open]>summary .bcw-evo-spoiler-title::before{transform:rotate(90deg);}',
			'.bcw-evo-spoiler-body{padding:12px 14px;border-top:1px solid var(--bcw-border-divider);display:flex;flex-direction:column;gap:10px;}'
		].join('\n');
		container.appendChild(tabStyles);


		// Layout Wrapper
		var mainLayout = E('div', { class: 'bcw-container' });
		container.appendChild(mainLayout);

		// Header Section (Footstrap Status Pill)
		var isServiceRunning = (zapretInfo.zapret2_running === 'running');
		var zapretBadgeEl = E('span', {
			class: 'bcw-header-item bcw-status-pill ' + (isServiceRunning ? 'online' : 'offline'),
			style: 'height:30px;padding:0 10px;',
			title: isServiceRunning ? 'Служба Zapret2Wizard активна и фильтрует трафик' : 'Служба Zapret2Wizard остановлена'
		}, [
			E('span', { class: 'bcw-status-dot' }),
			E('span', {}, isServiceRunning ? 'Служба активна' : 'Остановлена')
		]);

		// Footstrap & LuCI Theme Auto-Detection Engine
		var THEME_KEY = 'bcw_theme_mode';

		var themeSelectEl = E('select', {
			class: 'bcw-header-item bcw-header-btn bcw-theme-select',
			id: 'bcw-theme-select',
			title: 'Цветовая палитра интерфейса (Footstrap / GitHub Primer)',
			change: function() {
				applyUserThemeChoice(this.value);
			}
		}, [
			E('option', { value: 'auto' }, '🌓 Тема: Авто'),
			E('option', { value: 'dark' }, '🌙 Тёмная'),
			E('option', { value: 'light' }, '☀️ Светлая')
		]);

		function getEffectiveTheme(choice) {
			if (choice === 'dark' || choice === 'light') return choice;
			try {
				if (document.documentElement.getAttribute('data-darkmode') === 'true' ||
				    document.body.getAttribute('data-darkmode') === 'true' ||
				    (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
					return 'dark';
				}
			} catch(e) {}
			return 'light';
		}

		function updateAppliedTheme() {
			var choice = themeSelectEl.value || 'auto';
			var effective = getEffectiveTheme(choice);

			container.setAttribute('data-theme', effective);
			try {
				document.body.setAttribute('data-bcw-theme', effective);
			} catch(e) {}
		}

		function applyUserThemeChoice(choice) {
			if (choice !== 'light' && choice !== 'dark') choice = 'auto';
			try {
				localStorage.setItem(THEME_KEY, choice);
			} catch(e) {}
			themeSelectEl.value = choice;
			updateAppliedTheme();
		}

		var initialTheme = 'auto';
		try {
			initialTheme = localStorage.getItem(THEME_KEY) || 'auto';
			if (initialTheme !== 'dark' && initialTheme !== 'light' && initialTheme !== 'auto') {
				initialTheme = 'auto';
			}
		} catch(e) {}
		themeSelectEl.value = initialTheme;
		updateAppliedTheme();

		// Real-time listener for Footstrap theme toggles without page reload
		if (window.matchMedia) {
			try {
				window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function() {
					if (themeSelectEl.value === 'auto') updateAppliedTheme();
				});
			} catch(e) {}
		}
		if (window.MutationObserver) {
			try {
				var themeObs = new MutationObserver(function() {
					if (themeSelectEl.value === 'auto') updateAppliedTheme();
				});
				themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-darkmode'] });
			} catch(e) {}
		}

		var btnCheckUpdate = E('button', {
			class: 'bcw-diag-btn',
			id: 'bcw-btn-check-update',
			style: 'width:100%;justify-content:flex-start;height:auto;min-height:36px;padding:7px 12px;white-space:normal;text-align:left;line-height:1.35;',
			title: 'Автоматическая проверка обновлений...',
			click: function() {
				if (updateCheckStatus.checked && updateCheckStatus.has_update) {
					confirmRunUpdate(updateCheckStatus.latest_version);
				} else {
					doCheckUpdate(true);
				}
			}
		}, [
			E('span', {}, '🔄'),
			document.createTextNode(' Установлена: ' + updateVersionLabel(curVer) + ' · Проверка обновлений…')
		]);

		// Явное управление службой: запуск, остановка, перезапуск.
		function svcAction(action) {
			return fs.exec(HELPER_BIN, ['service', action]).then(function(res) {
				var state = parseHelperJson(res);
				if (!state || state.ok !== true) throw new Error(state && state.error || 'Состояние службы не подтверждено');
				var label = { start: 'запущена', stop: 'остановлена', restart: 'перезапущена' }[action] || 'изменена';
				ui.addNotification(null, E('p', {}, 'Служба ' + label), 'info');
				setTimeout(function() { location.reload(); }, 1500);
			}).catch(function() {
				ui.addNotification(null, E('p', {}, 'Не удалось выполнить действие'), 'danger');
			});
		}

		function rollbackConfig() {
			fs.exec(HELPER_BIN, ['restore_good']).then(function(res) {
				var ok = false;
				try { ok = JSON.parse(res.stdout || '{}').ok === true; } catch(e) {}
				if (ok) {
					ui.addNotification(null, E('p', {}, 'Возвращена последняя рабочая конфигурация. Служба перезапускается.'), 'info');
					setTimeout(function() { location.reload(); }, 2000);
				} else {
					ui.addNotification(null, E('p', {}, 'Нет сохранённой рабочей конфигурации — сначала примените стратегию.'), 'warning');
				}
			}).catch(function() {
				ui.addNotification(null, E('p', {}, 'Не удалось вернуть конфигурацию'), 'danger');
			});
		}

		function confirmStopService() {
			bcwShowModal('Остановить службу?', [
				E('p', { style: 'font-size:13px;color:#abb2bf;' }, 'Обход DPI перестанет работать для всех устройств в сети до следующего запуска. Стратегии и списки доменов сохранятся.')
			], [
				E('button', { class: 'cbi-button cbi-button-negative', click: function() { ui.hideModal(); svcAction('stop'); } }, 'Остановить'),
				E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Отмена')
			]);
		}

		var btnSvcStart = E('button', {
			class: 'bcw-header-item bcw-header-btn',
			title: 'Запустить службу Zapret2Wizard',
			click: function() { svcAction('start'); }
		}, [E('span', {}, '▶'), ' Запустить']);

		var btnSvcStop = E('button', {
			class: 'bcw-header-item bcw-header-btn',
			style: 'color:#e06c75;',
			title: 'Полностью остановить службу',
			click: function() { confirmStopService(); }
		}, [E('span', {}, '⏻'), ' Остановить']);

		var btnSvcRestart = E('button', {
			class: 'bcw-header-item bcw-header-btn',
			title: 'Перезапустить службу',
			click: function() { svcAction('restart'); }
		}, [E('span', {}, '⟳'), ' Перезапустить']);

		var btnDiagnostics = E('button', {
			class: 'bcw-diag-btn',
			title: 'Проверить состояние службы: служба, движок, nft, живая проверка',
			click: function() { showDiagnosticsModal(); }
		}, [
			E('span', {}, '🩺'),
			' Диагностика'
		]);

		var btnRollback = E('button', {
			class: 'bcw-header-item bcw-header-btn',
			title: 'Откатить к прежней конфигурации или выбрать из проверенных снимков',
			click: function() { showRollbackModal(); }
		}, [
			E('span', {}, '↩'),
			' Откат'
		]);

		var btnFeedback = E('a', {
			class: 'bcw-diag-btn',
			href: 'https://github.com/prostoy23rus/zapret2wizard/issues',
			target: '_blank',
			title: 'Сообщить об ошибке или предложить улучшение на GitHub'
		}, [
			E('span', {}, '💬'),
			' Баг-репорты / Идеи'
		]);

		var btnUninstall = E('button', {
			class: 'bcw-diag-btn bcw-diag-btn-danger',
			title: 'Полностью удалить Zapret2Wizard с роутера',
			click: function() { confirmUninstall(); }
		}, [
			E('span', {}, '🗑'),
			' Удалить службу'
		]);

		var btnHostlists = E('button', {
			class: 'bcw-header-item bcw-header-btn',
			title: 'Просмотр и правка списков доменов, которые обходит служба',
			click: function() { showHostlistsModal(zapretInfo.hostlists); }
		}, [
			E('span', {}, '📋'),
			'Списки доменов'
		]);

		// Центр уведомлений и живой статус автопилота
		var liveHealthData = { canary_enabled: (zapretInfo.canary_enabled !== false), canary_interval: zapretInfo.canary_interval || 60, services: {} };
		var notifState = { unread: 0, items: [], open: false };

		var autopilotPillEl = E('span', {
			id: 'bcw-autopilot-pill',
			class: 'bcw-autopilot-pill ' + (isServiceRunning ? 'ok' : 'err'),
			title: 'Фоновый сторож доступности (проверка каждые 60 с)',
			click: function() { switchMainTab('diagnostics'); }
		}, [
			E('span', { class: 'bcw-status-dot' }),
			E('span', {}, isServiceRunning ? 'Автопилот активен' : 'Служба остановлена')
		]);

		var notifBadgeEl = E('span', { class: 'bcw-notif-badge', style: 'display:none;' }, '0');
		var notifListEl = E('div', { class: 'bcw-notif-list' }, [
			E('div', { style: 'padding:14px;font-size:12px;color:var(--bcw-text-muted);text-align:center;' }, 'Событий пока нет')
		]);
		var notifPopoverEl = E('div', { class: 'bcw-notif-popover', style: 'display:none;' }, [
			E('div', { class: 'bcw-notif-hdr' }, [
				E('span', {}, '🔔 События автопилота'),
				E('button', {
					class: 'bcw-btn-sm cbi-button cbi-button-neutral',
					style: 'height:24px;padding:0 8px;font-size:11px;',
					click: function(e) {
						e.stopPropagation();
						fs.exec(HELPER_BIN, ['notifications_clear']).then(function() {
							notifState.items = [];
							notifState.unread = 0;
							renderNotificationsPopover();
						}).catch(function() {});
					}
				}, 'Очистить')
			]),
			notifListEl
		]);
		var btnNotifEl = E('button', {
			type: 'button',
			class: 'bcw-header-item bcw-header-btn bcw-notif-btn',
			title: 'Уведомления и действия автопилота',
			'aria-expanded': 'false',
			click: function(e) {
				e.stopPropagation();
				setNotifOpen(!notifState.open);
				if (notifState.open && notifState.unread > 0) {
					fs.exec(HELPER_BIN, ['notifications_read']).then(function() {
						notifState.unread = 0;
						notifState.items.forEach(function(it) { it.read = true; });
						renderNotificationsPopover();
					}).catch(function() {});
				}
			}
		}, [E('span', {}, '🔔'), notifBadgeEl]);
		function positionNotifPopover() {
			if (!notifPopoverEl || !btnNotifEl || !notifState.open) return;
			var rect = btnNotifEl.getBoundingClientRect();
			var vw = window.innerWidth || document.documentElement.clientWidth || 1024;
			var vh = window.innerHeight || document.documentElement.clientHeight || 768;
			var margin = 8;
			var popW = Math.min(360, Math.max(220, vw - margin * 2));
			var left = rect.right - popW;
			if (left < margin) left = rect.left;
			left = Math.max(margin, Math.min(left, vw - popW - margin));
			var belowTop = rect.bottom + 8;
			var availBelow = vh - belowTop - margin;
			var availAbove = rect.top - margin - 8;
			if (availBelow < 200 && availAbove > availBelow) {
				notifPopoverEl.style.top = 'auto';
				notifPopoverEl.style.bottom = Math.max(margin, Math.round(vh - rect.top + 8)) + 'px';
				notifPopoverEl.style.maxHeight = Math.max(140, Math.min(420, Math.floor(availAbove))) + 'px';
			} else {
				notifPopoverEl.style.bottom = 'auto';
				notifPopoverEl.style.top = Math.max(margin, Math.round(belowTop)) + 'px';
				notifPopoverEl.style.maxHeight = Math.max(140, Math.min(420, Math.floor(availBelow))) + 'px';
			}
			notifPopoverEl.style.width = Math.round(popW) + 'px';
			notifPopoverEl.style.left = Math.round(left) + 'px';
			notifPopoverEl.style.right = 'auto';
		}
		function setNotifOpen(open) {
			notifState.open = !!open;
			notifPopoverEl.style.display = notifState.open ? 'flex' : 'none';
			btnNotifEl.setAttribute('aria-expanded', notifState.open ? 'true' : 'false');
			if (notifState.open) positionNotifPopover();
		}
		var notifWrapEl = E('div', { class: 'bcw-notif-wrap' }, [btnNotifEl, notifPopoverEl]);
		try {
			document.addEventListener('click', function(ev) {
				if (notifState.open && notifWrapEl && !notifWrapEl.contains(ev.target)) {
					setNotifOpen(false);
				}
			});
			document.addEventListener('keydown', function(ev) {
				if (notifState.open && (ev.key === 'Escape' || ev.key === 'Esc')) {
					setNotifOpen(false);
				}
			});
			window.addEventListener('resize', function() {
				if (notifState.open) positionNotifPopover();
			}, { passive: true });
			window.addEventListener('scroll', function() {
				if (notifState.open) positionNotifPopover();
			}, { passive: true });
		} catch (e) {}

		function renderNotificationsPopover() {
			if (notifBadgeEl) {
				notifBadgeEl.textContent = String(notifState.unread || 0);
				notifBadgeEl.style.display = (notifState.unread > 0) ? 'inline-flex' : 'none';
			}
			if (!notifListEl) return;
			notifListEl.innerHTML = '';
			if (!notifState.items || !notifState.items.length) {
				notifListEl.appendChild(E('div', { style: 'padding:16px;font-size:12px;color:var(--bcw-text-muted);text-align:center;' }, 'Пока всё спокойно — новых инцидентов нет.'));
				return;
			}
			notifState.items.forEach(function(it) {
				var dot = it.level === 'ok' ? '🟢' : (it.level === 'warn' ? '🟡' : (it.level === 'error' ? '🔴' : '🔵'));
				var dt = new Date((it.ts || 0) * 1000);
				var tm = ('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2);
				notifListEl.appendChild(E('div', { class: 'bcw-notif-item' + (it.read ? '' : ' unread') }, [
					E('span', { style: 'font-size:13px;line-height:1.2;' }, dot),
					E('div', { style: 'min-width:0;flex:1;' }, [
						E('div', { style: 'font-weight:600;color:var(--bcw-text-title);display:flex;justify-content:space-between;gap:6px;' }, [
							E('span', {}, it.title || 'Событие'),
							E('span', { style: 'font-size:11px;color:var(--bcw-text-muted);font-weight:400;' }, tm)
						]),
						it.detail ? E('div', { style: 'color:var(--bcw-text-main);margin-top:2px;' }, it.detail) : null
					].filter(Boolean))
				]));
			});
		}

		function refreshNotifications() {
			return fs.exec(HELPER_BIN, ['notifications_get']).then(function(res) {
				var d = parseHelperJson(res);
				if (d && d.ok) {
					notifState.unread = d.unread || 0;
					notifState.items = Array.isArray(d.items) ? d.items : [];
					renderNotificationsPopover();
				}
			}).catch(function() {});
		}

		var headerRightActions = E('div', {
			class: 'bcw-header-actions',
			style: 'display: flex; align-items: center; justify-content: flex-end; margin-left: auto; gap: 6px; flex-wrap: wrap;'
		}, [
			notifWrapEl,
			themeSelectEl,
			btnSvcRestart,
			isServiceRunning ? btnSvcStop : btnSvcStart,
			btnRollback
		]);

		var headerCard = E('div', { class: 'bcw-card', style: 'padding: 12px 16px; overflow: visible;' }, [
			E('div', { style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px 12px;' }, [
				E('div', { style: 'display:flex; flex-wrap:wrap; align-items:center; gap:8px 10px; min-width:0;' }, [
					E('div', { style: 'min-width:0;' }, [
						E('h2', { class: 'bcw-header-title', style: 'margin: 0; font-size: 17px; display: flex; align-items: center; gap: 7px; line-height: 1.2;' }, [
							'⚡ Zapret2Wizard',
							curVer ? E('span', { class: 'bcw-chip', style: 'font-size:10.5px;padding:2px 7px;' }, 'v' + curVer.replace(/^v/, '')) : null
						].filter(Boolean)),
						E('div', { class: 'bcw-header-sub', style: 'font-size: 11.5px; opacity: 0.78; margin-top: 2px;' }, [
							'Автономный обход DPI с самовосстановлением'
						])
					]),
					autopilotPillEl,
					zapretBadgeEl
				]),
				headerRightActions
			])
		]);
		var conflictsBanner = bcwConflictBanner(conflictsData);
		if (conflictsBanner) mainLayout.appendChild(conflictsBanner);
		mainLayout.appendChild(headerCard);
		// Статус службы мог измениться после подбора (она останавливается на время скана).
		// Обновляем бейдж и, если служба поднялась, перечитываем данные страницы.
		function applyServiceBadgeState(running) {
			isServiceRunning = !!running;
			if (zapretBadgeEl) {
				var scanActive = !!(activeScanInProgress || isRunning || scanRunningOnLoad);
				var batchActive = !!batchApplyRunning;
				zapretBadgeEl.textContent = '';
				zapretBadgeEl.appendChild(E('span', { class: 'bcw-status-dot' }));
				if (scanActive) {
					zapretBadgeEl.className = 'bcw-header-item bcw-status-pill paused';
					zapretBadgeEl.appendChild(E('span', {}, isServiceRunning ? 'Подбор стратегий…' : 'На паузе (подбор)'));
					zapretBadgeEl.title = isServiceRunning
						? 'Идёт подбор и проверка стратегии в Zapret2'
						: 'Служба временно приостановлена на время подбора — после завершения поднимется автоматически';
				} else if (batchActive) {
					zapretBadgeEl.className = 'bcw-header-item bcw-status-pill paused';
					zapretBadgeEl.appendChild(E('span', {}, 'Перебор стратегий…'));
					zapretBadgeEl.title = 'Идёт перебор стратегий — служба временно перезапускается';
				} else {
					zapretBadgeEl.className = 'bcw-header-item bcw-status-pill ' + (isServiceRunning ? 'online' : 'offline');
					zapretBadgeEl.appendChild(E('span', {}, isServiceRunning ? 'Служба активна' : 'Остановлена'));
					zapretBadgeEl.title = isServiceRunning ? 'Служба активна и фильтрует трафик' : 'Служба остановлена — нажмите, чтобы запустить';
				}
			}
			if (typeof engineStatValEl !== 'undefined' && engineStatValEl && typeof refreshStatsCounts === 'function') {
				refreshStatsCounts();
			}
			if (typeof repairCard !== 'undefined' && repairCard && typeof renderRepairBanner === 'function') {
				renderRepairBanner();
			}
		}
		function refreshServiceBadge(reloadOnStart) {
		    getZapretInfo().then(function(info) {
		        var running = (info.zapret2_running === 'running');
		        var wasOnline = zapretBadgeEl.classList.contains('online');
		        applyServiceBadgeState(running);
		        // Скан на время останавливает службу, потом поднимает её. Раньше
		        // здесь был location.reload() — страница мигала и теряла прокрутку
		        // прямо во время подбора. Обновляемся тихо, без перезагрузки.
		        if (running && !wasOnline && reloadOnStart) { softRefreshAfterScan(); }
		    }).catch(function() {});
		}
		// Тихое обновление после подбора: перечитываем результаты и лог,
		// не перезагружая страницу и не сбрасывая прокрутку/вкладку.
		function softRefreshAfterScan() {
			try { if (typeof loadResultsForTarget === 'function') loadResultsForTarget(currentTarget); } catch (e) {}
			try { if (typeof refreshLogs === 'function') refreshLogs(); } catch (e) {}
			try { if (typeof loadTspuReport === 'function') loadTspuReport(); } catch (e) {}
			try { if (typeof refreshLiveHealth === 'function') refreshLiveHealth(); } catch (e) {}
		}
		zapretBadgeEl.style.cursor = 'pointer';
		zapretBadgeEl.addEventListener('click', function() {
		    if (zapretBadgeEl.classList.contains('online') || zapretBadgeEl.classList.contains('paused')) { return; }
		    fs.exec('/etc/init.d/zapret2wizard', ['start']).then(function() {
		        setTimeout(function() { location.reload(); }, 1500);
		    }).catch(function() {});
		});
		setInterval(function() { refreshServiceBadge(true); }, 20000);
		document.addEventListener('visibilitychange', function() {
		    if (!document.hidden) { refreshServiceBadge(true); }
		});


		// Update Notification Banner (Dynamic)
		var updateBannerCard = E('div', {
			class: 'bcw-card',
			style: 'padding: 14px 20px; background: rgba(0, 209, 178, 0.08); border: 1px solid #00d1b2; display: none;'
		});
		mainLayout.appendChild(updateBannerCard);

		// ── Полоса состояния (вариант «Пульт») ──
		var dashStyles = E('style');
		dashStyles.textContent = [
			'.bcw-dash-row{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:16px;align-items:start;}',
			'.bcw-dash-row > *{min-width:0;}',
			'.bcw-dash-row .bcw-actions-grid{display:flex;flex-direction:column;gap:8px;}',
			'.bcw-dash-row .bcw-action-btn{width:100%;justify-content:center;}',
			'.bcw-header-actions .bcw-header-btn,.bcw-header-actions .bcw-status-pill{font-size:12px;padding:0 10px;height:32px;min-height:32px;}',
			'.bcw-header-actions .bcw-theme-select{font-size:12px;padding:0 24px 0 9px;height:32px;min-height:32px;}',
			'@media(max-width:1000px){.bcw-dash-row{grid-template-columns:1fr;}}',
			'.bcw-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 16px;}',
			'@media(max-width:900px){.bcw-stats{grid-template-columns:repeat(2,minmax(0,1fr));}}',
			'.bcw-stat{background:var(--bcw-bg-card,#171c24);border:1px solid var(--bcw-border-divider,#2a313d);border-radius:10px;padding:12px 14px;}',
			'.bcw-stat .k{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--bcw-text-muted,#93a0b4);}',
			'.bcw-stat .v{margin-top:5px;font-size:14px;font-weight:600;color:var(--bcw-text-title,#e7ecf3);}',
			'.bcw-tiles-grid{display:flex;flex-direction:column;gap:0;margin:0;}',
			'.bcw-tile-btn{display:grid;grid-template-columns:34px minmax(0,1fr) auto auto;gap:12px;align-items:center;padding:12px 16px;border:0;border-bottom:1px solid var(--bcw-border-divider,#2a313d);border-radius:0;background:transparent;cursor:pointer;}',
			'.bcw-tile-btn:last-child{border-bottom:0;}',
			'.bcw-tile-btn:hover{background:var(--bcw-bg-card-sub,#1d232d);}',
			'.bcw-tile-btn.active{background:rgba(76,141,255,.10);box-shadow:inset 3px 0 0 #4c8dff;}',
			'.bcw-tile-icon{width:30px;height:30px;border-radius:8px;background:var(--bcw-bg-card-sub,#1d232d);display:grid;place-items:center;font-size:15px;}',
			'.bcw-tile-text{min-width:0;text-align:left;}',
			'.bcw-tile-name{font-weight:600;font-size:13.5px;color:var(--bcw-text-title,#e7ecf3);text-align:left;}',
			'.bcw-tile-meta{font-size:11.5px;color:var(--bcw-text-muted,#93a0b4);margin-top:1px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
			'.bcw-chip{font-size:11.5px;padding:3px 9px;border-radius:999px;border:1px solid var(--bcw-border-divider,#2a313d);color:var(--bcw-text-muted,#93a0b4);white-space:nowrap;}',
			'.bcw-chip.ok{color:#35c07a;border-color:rgba(53,192,122,.35);background:rgba(53,192,122,.10);}',
			'.bcw-chip.warn{color:#f0b13f;border-color:rgba(240,177,63,.35);background:rgba(240,177,63,.10);}',
			'.bcw-matrix-sum{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:14px 0 2px;}',
			'@media(max-width:900px){.bcw-matrix-sum{grid-template-columns:repeat(2,minmax(0,1fr));}}',
			'.bcw-matrix-box{background:var(--bcw-bg-card-sub,#1d232d);border:1px solid var(--bcw-border-divider,#2a313d);border-radius:10px;padding:11px 14px;}',
			'.bcw-matrix-box .k{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--bcw-text-muted,#93a0b4);}',
			'.bcw-matrix-box .v{margin-top:4px;font-weight:600;font-size:14px;color:var(--bcw-text-title,#e7ecf3);}',
			'.bcw-matrix-table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px;}',
			'.bcw-matrix-table th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--bcw-text-muted,#93a0b4);font-weight:500;padding:10px 12px;border-bottom:1px solid var(--bcw-border-divider,#2a313d);}',
			'.bcw-matrix-table td{padding:11px 12px;border-bottom:1px solid var(--bcw-border-divider,#2a313d);vertical-align:middle;}',
			'.bcw-matrix-row{cursor:pointer;}',
			'.bcw-matrix-row:hover td{background:var(--bcw-bg-card-sub,#1d232d);}',
			'.bcw-matrix-name{font-weight:600;display:flex;align-items:center;gap:8px;color:var(--bcw-text-title,#e7ecf3);}',
			'.bcw-matrix-strategy{font-family:ui-monospace,monospace;font-size:12px;color:#9db8e0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:360px;}',
			'.bcw-matrix-chev{color:var(--bcw-text-muted,#93a0b4);}',
			'.bcw-matrix-exp td{background:var(--bcw-bg-card-sub,#1d232d);}',
			'.bcw-matrix-details{display:grid;grid-template-columns:1fr 240px;gap:14px;padding:4px 0 8px;}',
			'@media(max-width:1000px){.bcw-matrix-details{grid-template-columns:1fr;}}',
			'.bcw-matrix-code{margin:0;background:#0c1016;border:1px solid var(--bcw-border-divider,#2a313d);border-radius:9px;padding:12px;font:12px/1.5 ui-monospace,monospace;color:#a9bcd8;white-space:pre-wrap;}',
			'.bcw-matrix-actions{display:flex;flex-direction:column;gap:8px;}',
			'.bcw-matrix-check{font-size:12.5px;color:var(--bcw-text-muted,#93a0b4);white-space:nowrap;}',
			'#bcw-target-section{padding:0!important;border:0!important;background:transparent!important;}',
			'#bcw-target-section > .bcw-target-summary,#bcw-target-section > #bcw-compact-summary{display:none!important;}',
			'#bcw-target-section > .bcw-card{margin:0!important;}',
			'.bcw-dash-row{display:block!important;}',
			'.bcw-quick-actions{margin:0 0 12px!important;}',
			'.bcw-quick-actions .bcw-actions-grid{display:grid!important;grid-template-columns:repeat(auto-fit,minmax(178px,1fr))!important;gap:8px!important;}',
			'@media(max-width:600px){.bcw-quick-actions .bcw-actions-grid{grid-template-columns:1fr!important;}}',
			'.bcw-quick-actions .bcw-action-btn{width:100%!important;min-width:0!important;height:38px!important;min-height:38px!important;font-size:12.5px!important;padding:0 12px!important;overflow:hidden!important;text-overflow:ellipsis!important;}',
			'.bcw-services-hub-card{padding:0!important;}',
			'#bcw-active-strat-card .bcw-card-header{padding:10px 12px 4px!important;margin:0!important;}',
			'#bcw-active-strat-card .bcw-card-header .bcw-header-sub{display:none!important;}',
			'#bcw-active-strat-card .bcw-card-header button{height:26px!important;font-size:11px!important;padding:0 8px!important;}',
			'.bcw-matrix-table th,.bcw-matrix-table td{padding:7px 9px!important;}',
			'.bcw-matrix-table th{font-size:10px!important;}',
			'.bcw-matrix-name{font-size:12.5px!important;}',
			'.bcw-matrix-strategy{max-width:250px!important;font-size:11px!important;}',
			'.bcw-matrix-row.active td{background:rgba(76,141,255,.10);}',
			'.bcw-line-params-box,.bcw-dpi-fingerprint-row{display:none!important;}',
			'.bcw-applied-banner{display:none!important;}',
			'#bcw-scan-card{padding:10px!important;}',
			'#bcw-scan-card .bcw-actions-grid{display:grid!important;grid-template-columns:1fr 1fr!important;gap:6px!important;}',
			'#bcw-scan-card .bcw-action-btn{width:auto!important;min-height:34px!important;font-size:12px!important;padding:0 8px!important;}',
			'#bcw-scan-card .bcw-action-btn:first-child{grid-column:span 2;}',
			'.bcw-stats{margin-bottom:10px!important;}',
			'.bcw-stat{padding:9px 12px!important;}',
			'#bcw-results-card{padding:10px!important;margin-bottom:10px!important;}',
			'.bcw-matrix-status-cell{display:flex;align-items:center;gap:10px;}',
			'.bcw-switch{width:36px;height:20px;border-radius:999px;background:var(--bcw-bg-card-sub,#1d232d);border:1px solid var(--bcw-border-divider,#2a313d);position:relative;cursor:pointer;display:inline-block;vertical-align:middle;transition:.15s;}',
			'.bcw-switch.on{background:rgba(53,192,122,.25);border-color:rgba(53,192,122,.5);}',
			'.bcw-switch .bcw-switch-dot{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#93a0b4;transition:.15s;}',
			'.bcw-switch.on .bcw-switch-dot{left:18px;background:#35c07a;}',
			'.bcw-switch-busy{opacity:.5;pointer-events:none;}',
			'.bcw-switch.disabled{opacity:.4;cursor:not-allowed;}',
			'.bcw-history{display:flex;flex-direction:column;}',
			'.bcw-history-row{display:grid;grid-template-columns:56px 28px minmax(0,1fr);gap:10px;align-items:center;padding:12px 16px;border-top:1px solid var(--bcw-border-divider,#2a313d);}',
			'.bcw-history-time{font-size:12px;color:var(--bcw-text-muted,#93a0b4);font-variant-numeric:tabular-nums;}',
			'.bcw-history-icon{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;font-size:13px;}',
			'.bcw-history-icon.ok{background:rgba(53,192,122,.15);color:#35c07a;}',
			'.bcw-history-icon.info{background:rgba(76,141,255,.15);color:#4c8dff;}',
			'.bcw-history-text{font-size:13px;}',
			'.bcw-history-empty{padding:18px 16px;color:var(--bcw-text-muted,#93a0b4);font-size:13px;}'
		].join('\n');
		container.appendChild(dashStyles);

		function blockTypeHuman(t) {
			if (!t) return 'не проверялось';
			var map = { sni_blocked: 'SNI blocked', throttled: 'лимит скорости', not_blocked: 'не заблокирован', ip_blocked: 'по IP', dns_blocked: 'по DNS' };
			return map[t] || String(t).replace(/_/g, ' ');
		}

		// Время и объём последней проверки сервиса: «19:52 · 966 КБ».
		function fmtLastTest(key) {
			var t = (metricsData.tests || {})[key];
			if (!t || !t.time) return '—';
			var d = new Date(t.time * 1000);
			var hh = ('0' + d.getHours()).slice(-2);
			var mm = ('0' + d.getMinutes()).slice(-2);
			var kb = Math.floor((t.size || 0) / 1024);
			return hh + ':' + mm + (kb > 0 ? ' · ' + kb + ' КБ' : '');
		}
		var providerStatEl = E('div', { class: 'v', title: (statusData && statusData.isp) ? statusData.isp : '' }, 'не определён');
		var providerSubEl = E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);margin-top:3px;' }, blockTypeHuman(statusData && statusData.block_type));
		var enabledCountValEl = E('div', { class: 'v' }, '0 из 0');
		var enabledSubValEl = E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);margin-top:3px;' }, 'Сторож: проверка каждые 60 с');
		var totalDomainsValEl = E('div', { class: 'v' }, '0');
		var totalDomainsSubEl = E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);margin-top:3px;' }, 'в активных списках');
		var engineStatValEl = E('div', { class: 'v' }, isServiceRunning ? 'nfqws2 активен' : 'nfqws2 остановлен');
		var scheduleSubValEl = E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);margin-top:3px;' }, '🗓 Обучение: загрузка…');

		function refreshStatsCounts() {
			var enabledCount = 0, liveOk = 0, totalTargets = 0, totalDomains = 0;
			var svcAll = (zapretInfo && zapretInfo.services) || {};
			var counted = {};
			var keys = ['preset_youtube', 'preset_discord', 'preset_instagram', 'preset_x', 'preset_twitch', 'builtin'];
			((zapretInfo && zapretInfo.custom_presets) || []).forEach(function(cp) {
				if (cp && cp.id) keys.push(cp.id);
			});
			keys.forEach(function(k) {
				if (counted[k]) return;
				counted[k] = true;
				totalTargets++;
				var s = svcAll[k] || svcAll[k.replace(/^preset_/, '')];
				if (s && s.enabled) {
					enabledCount++;
					var lh = liveHealthData && liveHealthData.services ? liveHealthData.services[k] : null;
					if (!lh || lh.ok) liveOk++;
				}
			});
			((zapretInfo && zapretInfo.hostlists) || []).forEach(function(h) {
				if (h && h.key !== 'exclude' && h.domains_count && h.enabled !== false && h.attached !== false) totalDomains += h.domains_count;
			});
			enabledCountValEl.textContent = enabledCount + ' из ' + totalTargets + (enabledCount > 0 ? (' · живых ' + liveOk) : '');
			totalDomainsValEl.textContent = String(totalDomains);
			var scanActive = !!(activeScanInProgress || isRunning || scanRunningOnLoad);
			if (scanActive) {
				engineStatValEl.textContent = isServiceRunning ? '⏳ Проверка (подбор)' : '⏸ На паузе (подбор)';
			} else if (batchApplyRunning) {
				engineStatValEl.textContent = '⏳ Перебор стратегий';
			} else {
				engineStatValEl.textContent = isServiceRunning ? '✓ nfqws2 активен' : '⏹ Остановлен';
			}
		}
		refreshStatsCounts();

		function refreshLiveHealth() {
			return fs.exec(HELPER_BIN, ['live_health']).then(function(res) {
				var d = parseHelperJson(res);
				if (!d) return;
				liveHealthData = d;
				var svcs = d.services || {};
				var total = 0, okN = 0, repairN = 0, failN = 0;
				Object.keys(svcs).forEach(function(k) {
					total++;
					var it = svcs[k] || {};
					if (it.state === 'repairing') repairN++;
					else if (it.ok) okN++;
					else failN++;
				});
				if (autopilotPillEl) {
					var cls = 'bcw-autopilot-pill ';
					var label = '';
					if (activeScanInProgress || isRunning || scanRunningOnLoad) {
						cls += 'warn'; label = 'Подбор · сторож на паузе';
					} else if (batchApplyRunning) {
						cls += 'warn'; label = 'Перебор · сторож на паузе';
					} else if (!isServiceRunning) {
						cls += 'err'; label = 'Служба остановлена';
					} else if (!d.canary_enabled) {
						cls += ''; label = 'Сторож выключен';
					} else if (d.wan_ok === false) {
						cls += 'warn'; label = 'Нет доступа к WAN';
					} else if (repairN > 0) {
						cls += 'warn'; label = 'Авторемонт сервиса…';
					} else if (failN > 0) {
						cls += 'warn'; label = 'Сбой у ' + failN + ' из ' + total;
					} else if (total > 0) {
						var ago = d.updated_at ? Math.max(0, Math.floor(Date.now() / 1000) - d.updated_at) : null;
						cls += 'ok';
						label = 'Автопилот: ' + okN + '/' + total + ' OK' + (ago !== null && ago < 300 ? (' · ' + ago + ' с назад') : '');
					} else {
						cls += 'ok'; label = 'Автопилот активен (60 с)';
					}
					autopilotPillEl.className = cls;
					autopilotPillEl.innerHTML = '';
					autopilotPillEl.appendChild(E('span', { class: 'bcw-status-dot' }));
					autopilotPillEl.appendChild(E('span', {}, label));
				}
				if (enabledSubValEl) {
					var iv = d.canary_interval || 60;
					enabledSubValEl.textContent = d.canary_enabled ? ('Сторож активен · раз в ' + iv + ' с') : 'Фоновый сторож выключен';
				}
				refreshStatsCounts();
				if (typeof renderTargetTiles === 'function') renderTargetTiles();
				if (typeof updateYtAutoStrip === 'function') updateYtAutoStrip();
				if (typeof updateOverlapBadge === 'function') updateOverlapBadge();
			}).catch(function() {});
		}

		var statsStrip = E('div', { class: 'bcw-stats' }, [
			E('div', { class: 'bcw-stat' }, [
				E('div', { class: 'k' }, 'Провайдер и DPI'),
				providerStatEl,
				providerSubEl
			]),
			E('div', { class: 'bcw-stat' }, [
				E('div', { class: 'k' }, 'Живых сервисов'),
				enabledCountValEl,
				enabledSubValEl
			]),
			E('div', { class: 'bcw-stat' }, [
				E('div', { class: 'k' }, 'Доменов под обходом'),
				totalDomainsValEl,
				totalDomainsSubEl
			]),
			E('div', { class: 'bcw-stat' }, [
				E('div', { class: 'k' }, 'Движок и обучение'),
				engineStatValEl,
				scheduleSubValEl
			])
		]);
		mainLayout.appendChild(statsStrip);

		// ── Баннер самовосстановления: не хватает движка или служба не готова ──
		var repairCard = E('div', {
			class: 'bcw-card',
			style: 'display: none; margin-bottom: 16px; padding: 14px 18px; background: rgba(229, 96, 92, 0.10); border: 1px solid #e5605c;'
		});
		mainLayout.appendChild(repairCard);

		function renderRepairBanner() {
			// Во время подбора/перебора служба остановлена намеренно — это не ошибка
			if (activeScanInProgress || isRunning || scanRunningOnLoad || batchApplyRunning) {
				repairCard.style.display = 'block';
				repairCard.style.background = 'rgba(0, 209, 178, 0.08)';
				repairCard.style.borderColor = 'rgba(0, 209, 178, 0.45)';
				repairCard.innerHTML = '';
				var bannerTitle = (activeScanInProgress || isRunning || scanRunningOnLoad)
					? (isServiceRunning ? '⏳ Идёт подбор — проверка стратегии в службе' : '⏳ Идёт подбор — служба временно приостановлена')
					: '⏳ Идёт перебор стратегий — служба временно перезапускается';
				repairCard.appendChild(E('div', { style: 'font-weight:600;color:#00d1b2;font-size:14px;' }, bannerTitle));
				repairCard.appendChild(E('div', { style: 'font-size:12.5px;color:var(--bcw-text-muted);margin-top:4px;' },
					'После завершения служба поднимется автоматически; при остановке вернётся прежняя конфигурация.'));
				return;
			}
			if (!doctorInfo || doctorInfo.ok) { repairCard.style.display = 'none'; return; }
			var failed = (doctorInfo.checks || []).filter(function(c) { return c && !c.ok; });
			if (!failed.length) { repairCard.style.display = 'none'; return; }

			var CRITICAL_CHECKS = ['nftables', 'наши движки', 'движок nfqws2', 'служба', 'nft-таблица', 'конфигурация', 'автозапуск'];
			var criticalFailed = failed.filter(function(c) { return CRITICAL_CHECKS.indexOf(c.name) >= 0; });
			var onlyWarnings = criticalFailed.length === 0;
			repairCard.style.background = onlyWarnings ? 'rgba(255, 183, 77, 0.10)' : 'rgba(229, 96, 92, 0.10)';
			repairCard.style.borderColor = onlyWarnings ? '#ffb74d' : '#e5605c';

			var engineFailed = failed.some(function(c) { return c.name === 'движок nfqws2'; });
			var nodes = [
				E('div', { style: 'font-weight: 600; color: ' + (onlyWarnings ? '#ffb74d' : '#e5605c') + '; font-size: 14px;' },
					onlyWarnings ? '⚠ Обход работает, но есть замечания' : '⚠ Служба не готова к работе'),
				E('div', { style: 'font-size: 12.5px; color: var(--bcw-text-muted); margin-top: 4px;' },
					failed.map(function(c) { return c.name + ': ' + c.detail + (c.hint ? ' — ' + c.hint : ''); }).join(' · '))
			];

			// Частая путаница: при остановленной службе сайты могут открываться,
			// если трафик заворачивает туннель — он не зависит от zapret.
			if (!isServiceRunning) {
				nodes.push(E('div', { style: 'font-size: 12px; color: var(--bcw-text-muted); margin-top: 6px;' },
					'Если сайты всё равно открываются — трафик может идти через туннель: он работает независимо от этой службы.'));
			}

			if (engineFailed) {
				nodes.push(E('button', {
					class: 'bcw-btn-launch',
					style: 'margin-top: 10px; padding: 8px 16px; font-size: 13px;',
					click: function() {
						var self = this;
						self.disabled = true;
						self.textContent = '⏳ Скачиваю движок nfqws2...';
						runLongHelper(['install_engine'], 180).then(function(res) {
						if (res.cancelled) { self.disabled = false; self.textContent = '⏹ Установка отменена'; return; }
							var out = null;
							try { out = JSON.parse(res.stdout); } catch (e) {}
							if (out && out.success) {
								self.textContent = '✓ Движок установлен, перезагружаю страницу...';
								setTimeout(function() { location.reload(); }, 1500);
							} else {
								self.disabled = false;
								self.textContent = '✗ Не удалось скачать — повторите или поставьте вручную';
							}
						}).catch(function() {
							self.disabled = false;
							self.textContent = '✗ Ошибка установки';
						});
					}
				}, '🛠 Установить движок nfqws2'));
			}

			var kmodFailed = failed.some(function(c) { return c.name === 'модуль nfnetlink_queue' || c.name === 'модуль nft_queue'; });
			if (kmodFailed) {
				nodes.push(E('button', {
					class: 'bcw-btn-launch',
					style: 'margin-top: 10px; padding: 8px 16px; font-size: 13px;',
					click: function() {
						var self = this;
						self.disabled = true;
						self.textContent = '⏳ Ставлю модули ядра... (до 2 минут)';
						fs.exec(HELPER_BIN, ['kmods_install_bg']).then(function() {
							var tries = 0;
							function poll() {
								tries++;
								fs.exec(HELPER_BIN, ['kmods_status']).then(function(r) {
									var st = null; try { st = JSON.parse(r.stdout); } catch (e) {}
									if (st && !st.running) {
										if (st.nfnetlink_queue && st.nft_queue) {
											self.textContent = '✓ Модули загружены, обновляю...';
											setTimeout(function() { location.reload(); }, 1200);
										} else {
											self.disabled = false;
											self.textContent = '✗ ' + (st.nft_queue ? 'nfnetlink_queue' : 'nft_queue') + ' не установлен — см. /tmp/bcw_kmods.log';
										}
										return;
									}
									if (tries > 40) { self.disabled = false; self.textContent = '✗ Долго — проверьте /tmp/bcw_kmods.log'; return; }
									self.textContent = '⏳ Ставлю модули ядра... (' + (tries * 3) + ' с)';
									setTimeout(poll, 3000);
								}).catch(function() { setTimeout(poll, 3000); });
							}
							setTimeout(poll, 2000);
						}).catch(function() { self.disabled = false; self.textContent = '✗ Ошибка вызова helper'; });
					}
				}, '🛠 Установить модули nfqueue'));
			}

			repairCard.innerHTML = '';
			repairCard.appendChild(E('div', {}, nodes));
			repairCard.style.display = 'block';
		}

		function scheduleRepairPoll() {
			if (repairPollTimer) return;
			repairPollTimer = setTimeout(function() {
				repairPollTimer = null;
				refreshRepairStatus();
			}, 10000);
		}

		var doctorRefreshTimer = null;
		function scheduleDoctorRefresh(delay) {
			if (doctorRefreshTimer) clearTimeout(doctorRefreshTimer);
			if (longJobRunning) {
				doctorRefreshTimer = setTimeout(function() { scheduleDoctorRefresh(5000); }, 5000);
				return;
			}
			doctorRefreshTimer = setTimeout(function() {
				if (longJobRunning) { scheduleDoctorRefresh(5000); return; }
				getDoctor().then(function(d) { doctorInfo = d; renderRepairBanner(); }).catch(function() {});
			}, delay);
		}
		function refreshRepairStatus() {
			if (repairPollBusy) return;
			repairPollBusy = true;
			Promise.all([getDoctor(), getZapretInfo(), checkHelperStatus()]).then(function(a) {
				doctorInfo = a[0];
				zapretInfo = a[1] || {};
				statusData = a[2] || {};
				isServiceRunning = zapretInfo.zapret2_running === 'running';
				scanRunningOnLoad = !!(statusData && statusData.status === 'running');
				applyServiceBadgeState(isServiceRunning);
				if (repairCard.style.display !== 'none' || scanRunningOnLoad || batchApplyRunning) scheduleRepairPoll();
			}).catch(function() {
				scheduleRepairPoll();
			}).then(function() {
				repairPollBusy = false;
			});
		}

		applyServiceBadgeState(isServiceRunning);
		renderRepairBanner();

		// Встроенные сервисы, пользовательские пресеты доменов и инструменты
		var BUILTIN_CHIPS = [
			{ id: 'preset_youtube', icon: '📺', name: 'YouTube', group: 'builtin' },
			{ id: 'preset_discord', icon: '💬', name: 'Discord', group: 'builtin' },
			{ id: 'preset_instagram', icon: '📸', name: 'Instagram', group: 'builtin' },
			{ id: 'preset_x', icon: '𝕏', name: 'X (Twitter)', group: 'builtin' },
			{ id: 'preset_twitch', icon: '🎮', name: 'Twitch', group: 'builtin' }
		];
		var STARTER_USER_CHIPS = [
			{ id: 'builtin', icon: '🌐', name: 'Общие сайты', group: 'user', builtinUser: true }
		];
		var TOOL_CHIPS = [
			{ id: 'test_strategy', icon: '🧪', name: 'Тест стратегии', group: 'tool' }
		];
		var quickChipsList = [];

		function syncCustomPresetsIntoDefs() {
			if (PRESET_DEFS['builtin']) {
				PRESET_DEFS['builtin'].name = 'Общие сайты';
				PRESET_DEFS['builtin'].label = 'Общие сайты';
			}
			Object.keys(PRESET_DEFS).forEach(function(k) {
				if (k.indexOf('custom_') === 0) delete PRESET_DEFS[k];
			});
			quickChipsList = BUILTIN_CHIPS.concat(STARTER_USER_CHIPS);
			var customList = (zapretInfo && Array.isArray(zapretInfo.custom_presets)) ? zapretInfo.custom_presets : [];
			customList.forEach(function(cp) {
				if (!cp || !cp.id) return;
				var cname = cp.name || cp.id;
				var cicon = cp.icon || '🌐';
				PRESET_DEFS[cp.id] = {
					name: cname,
					label: cname,
					icon: cicon,
					domain: cp.probe_domain || '',
					domainsText: (cp.domains_count || 0) + ' доменов · отдельный пресет',
					test_url: cp.probe_domain ? ('https://' + cp.probe_domain) : '',
					key: cp.id,
					port: '80,443',
					custom: true
				};
				quickChipsList.push({ id: cp.id, icon: cicon, name: cname, group: 'user', custom: true });
			});
			quickChipsList = quickChipsList.concat(TOOL_CHIPS);
		}
		syncCustomPresetsIntoDefs();

		var chipButtonsMap = {};
		var tilesGridEl = E('div', { class: 'bcw-tiles-grid' });

		var hlCounts = {};
		function refreshHlCountsMap() {
			hlCounts = {};
			((zapretInfo && zapretInfo.hostlists) || []).forEach(function(h) {
				if (h && h.key) hlCounts[h.key] = h.domains_count;
			});
		}
		refreshHlCountsMap();
		function rowKeyOf(id) {
			if (id === 'builtin') return 'builtin';
			if (String(id).indexOf('custom_') === 0) return id;
			return String(id).replace(/^preset_/, '');
		}
		function rowHostlistKey(id) {
			if (id === 'builtin') return 'user';
			if (id === 'preset_youtubei') return 'ytapi';
			if (id === 'domains' || id === 'test_strategy') return null;
			if (String(id).indexOf('custom_') === 0) return id;
			return String(id).replace(/^preset_/, '');
		}
		function openStrategyEditor(targetId, current, name) {
			var ta = E('textarea', {
				style: 'width:100%;height:110px;font-family:monospace;font-size:11px;background:#14161a;color:#abb2bf;border:1px solid #383e4a;border-radius:6px;padding:8px;box-sizing:border-box;resize:vertical;',
				placeholder: '--payload=tls_client_hello --lua-desync=multisplit:pos=midsld'
			}, current || '');

			bcwShowModal('✎ Стратегия nfqws2 — ' + (name || targetId), [
				E('div', { style: 'font-size:12px;color:#abb2bf;margin-bottom:8px;' },
					'Аргументы для nfqws2. Должны содержать --lua-desync. После сохранения служба перезапустится.'),
				ta
			], [
				E('button', {
					class: 'cbi-button cbi-button-action',
					click: function() {
						var val = (ta.value || '').trim();
						if (!val) { ui.addNotification(null, E('p', {}, 'Пустая стратегия'), 'warning'); return; }
						fs.exec(HELPER_BIN, ['strategy_set', targetId, val]).then(function(res) {
							var out = null;
							try { out = JSON.parse(res.stdout); } catch(e) {}
							if (out && out.ok) {
								ui.hideModal();
								ui.addNotification(null, E('p', {}, '⏳ Стратегия сохраняется, служба перезапускается…'), 'info');
								setTimeout(function() { location.reload(); }, 12000);
							} else {
								ui.addNotification(null, E('p', {}, '✗ ' + ((out && out.error) || 'ошибка')), 'danger');
							}
						}).catch(function() { ui.addNotification(null, E('p', {}, '✗ Ошибка вызова'), 'danger'); });
					}
				}, 'Сохранить и применить'),
				E('button', {
					class: 'cbi-button cbi-button-neutral',
					click: function() { ta.focus(); ta.select(); try { document.execCommand('copy'); } catch(e) {} }
				}, 'Копировать'),
				E('button', {
					class: 'cbi-button cbi-button-neutral',
					click: function() { ui.hideModal(); }
				}, 'Закрыть')
			]);
			setTimeout(function() { ta.focus(); ta.select(); }, 150);
		}

		function shortStrategyTag(scriptStr) {
			var s = String(scriptStr || '').toLowerCase();
			if (!s.trim()) return '';
			if (s.indexOf('circular') !== -1) return 'Circular';
			if (s.indexOf('wssize_fixer') !== -1) return 'wssize_fixer';
			if (s.indexOf('data_phase_shield') !== -1) return 'data_shield';
			if (s.indexOf('poly_rotor') !== -1) return 'poly_rotor';
			if (s.indexOf('temporal_choke') !== -1) return 'temporal_choke';
			if (s.indexOf('tls_rec_poison') !== -1) return 'rec_poison';
			if (s.indexOf('sni_shadow_overlap') !== -1) return 'sni_shadow';
			if (s.indexOf('hostfakesplit') !== -1) return 'hostfake';
			if (s.indexOf('wssize') !== -1) return 'wssize';
			if (s.indexOf('fakeddisorder') !== -1) return 'fakeddisorder';
			if (s.indexOf('multidisorder') !== -1) return 'multidisorder';
			if (s.indexOf('multisplit') !== -1) return 'multisplit';
			if (s.indexOf('fake:') !== -1) return 'fake';
			return 'настроена';
		}

		function rowMetaOf(ch) {
			var key = rowHostlistKey(ch.id);
			var parts = [];
			if (key && hlCounts[key] !== undefined) parts.push(hlCounts[key] + ' доменов');
			var svc = (zapretInfo && zapretInfo.services) ? zapretInfo.services[rowKeyOf(ch.id)] : null;
			if (svc && svc.script && String(svc.script).trim()) {
				var tag = shortStrategyTag(svc.script);
				if (tag) parts.push(tag);
			}
			if (ch.id === 'domains') parts.push('свой домен или список');
			if (ch.id === 'test_strategy') parts.push('ручная проверка строки десинка');
			if (!parts.length) parts.push('—');
			return parts.join(' · ');
		}
		function rowChipOf(ch) {
			var key = rowKeyOf(ch.id);
			var svc = (zapretInfo && zapretInfo.services) ? zapretInfo.services[key] : null;
			if (ch.id === 'domains' || ch.id === 'test_strategy') return null;
			if (!svc || !svc.script || !String(svc.script).trim()) return { cls: 'mute', text: 'не настроен' };
			if (svc.enabled) {
				if (!isServiceRunning) return { cls: 'warn', text: 'служба выкл.' };
				var lh = (liveHealthData && liveHealthData.services) ? liveHealthData.services[ch.id] : null;
				if (lh) {
					if (lh.state === 'repairing') return { cls: 'warn', text: '🔧 чинится' };
					if (lh.ok) return { cls: 'ok', text: '✓ ' + (lh.code || '200') + ' · ' + (lh.time_s ? lh.time_s.toFixed(1) + 'с' : 'OK') };
					return { cls: 'err', text: '⚠ сбой' };
				}
				return { cls: 'ok', text: 'защищён' };
			}
			return { cls: 'warn', text: 'выключен' };
		}

		// Переключатель обхода: включить/выключить стратегию, не удаляя её.
		function toggleService(key, el) {
			el.classList.add('bcw-switch-busy');
			fs.exec(HELPER_BIN, ['toggle', key]).then(function(res) {
				el.classList.remove('bcw-switch-busy');
				var out = null;
				try { out = JSON.parse(res.stdout); } catch (e) {}
				if (!out || !out.success) {
					ui.addNotification(null, E('p', {}, 'Не удалось переключить обход: ' + ((out && out.error) || 'ошибка')), 'error');
					return;
				}
				if (out.enabled) el.classList.add('on'); else el.classList.remove('on');
				ui.addNotification(null, E('p', {}, out.enabled ? 'Обход включён' : 'Обход выключен'), 'info');
			}).catch(function() {
				el.classList.remove('bcw-switch-busy');
			});
		}

		function serviceSwitchFor(targetId) {
			var key = rowKeyOf(targetId);
			var svc = (zapretInfo && zapretInfo.services) ? zapretInfo.services[key] : null;
			if (targetId === 'domains' || targetId === 'test_strategy') return null;
			if (!svc || !svc.script || !String(svc.script).trim()) {
				return E('span', {
					class: 'bcw-switch disabled',
					title: 'Сначала примените найденную стратегию — после этого появится переключатель',
					click: function(e) { e.stopPropagation(); ui.addNotification(null, E('p', {}, 'Для этого сервиса ещё нет применённой стратегии: выберите её в найденных и нажмите «Применить».'), 'warning'); }
				}, [E('span', { class: 'bcw-switch-dot' })]);
			}
			return E('span', {
				class: 'bcw-switch' + (svc.enabled ? ' on' : ''),
				title: svc.enabled
					? 'Обход DPI включён. Выключение отключает обход, но не блокирует сайт.'
					: 'Обход DPI выключен. Включить десинк для этого сервиса.',
				click: function(e) { e.stopPropagation(); toggleService(key, this); }
			}, [E('span', { class: 'bcw-switch-dot' })]);
		}

		function showCreatePresetModal(onCreated) {
			var nameInp = E('input', {
				type: 'text',
				class: 'cbi-input-text',
				placeholder: 'Например: Telegram Web, AI-сервисы, Стриминг',
				style: 'width:100%;height:36px;padding:0 10px;box-sizing:border-box;'
			});
			var iconSel = E('select', { class: 'cbi-input-select', style: 'height:36px;' }, [
				E('option', { value: '✈️' }, '✈️ Telegram / Мессенджеры'),
				E('option', { value: '🤖' }, '🤖 AI / ChatGPT / Claude'),
				E('option', { value: '🌐', selected: 'selected' }, '🌐 Сайты и порталы'),
				E('option', { value: '🎬' }, '🎬 Стриминг / Кино'),
				E('option', { value: '🎮' }, '🎮 Игры / Лаунчеры'),
				E('option', { value: '💼' }, '💼 Работа / Инструменты')
			]);
			var domainsTa = E('textarea', {
				rows: 5,
				spellcheck: 'false',
				placeholder: 'web.telegram.org\nt.me\ncdn-telegram.org\ncomments.app',
				style: 'width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;background:#14161a;color:#e5e9f0;border:1px solid #383e4a;border-radius:6px;padding:8px;'
			});
			var statusMsg = E('div', { style: 'font-size:12px;color:#e5c07b;margin-top:8px;' }, '');
			var createBtn = E('button', {
				class: 'cbi-button cbi-button-action',
				click: function() {
					var nm = (nameInp.value || '').trim();
					if (!nm) { statusMsg.textContent = '⚠ Введите название пресета'; nameInp.focus(); return; }
					var parsedDom = parseDomainTokens(domainsTa.value || '');
					if (!parsedDom.domains.length) { statusMsg.textContent = '⚠ Укажите хотя бы один валидный домен (например web.telegram.org)'; domainsTa.focus(); return; }
					createBtn.disabled = true;
					statusMsg.textContent = '⏳ Создаю пресет…';
					fs.exec(HELPER_BIN, [
						'custom_preset_create',
						'--name', nm,
						'--icon', iconSel.value || '🌐',
						'--domains', parsedDom.domains.join(' ')
					]).then(function(res) {
						var out = parseHelperJson(res);
						if (!out || !out.ok || !out.preset) {
							createBtn.disabled = false;
							statusMsg.textContent = '✗ ' + ((out && out.error) || 'не удалось создать пресет');
							return;
						}
						return getZapretInfo().then(function(info) {
							zapretInfo = info || {};
							zapretServicesData = zapretInfo.services || {};
							zapretAllStrategies = zapretInfo.all_strategies || [];
							refreshHlCountsMap();
							syncCustomPresetsIntoDefs();
							renderTargetTiles();
							refreshStatsCounts();
							if (typeof refreshEvoTargets === 'function') refreshEvoTargets();
							if (typeof refreshHostlistsTab === 'function') refreshHostlistsTab();
							ui.hideModal();
							selectTarget(out.preset.id);
							if (onCreated) onCreated(out.preset);
							ui.addNotification(null, E('p', {}, '✓ Пресет «' + out.preset.name + '» создан (' + parsedDom.domains.length + ' дом.)'), 'info');
						});
					}).catch(function(err) {
						createBtn.disabled = false;
						statusMsg.textContent = '✗ Ошибка: ' + err;
					});
				}
			}, '✓ Создать пресет');

			bcwShowModal('＋ Новый пресет доменов', [
				E('div', { style: 'font-size:12.5px;color:#abb2bf;margin-bottom:10px;line-height:1.45;' },
					'Пресет получит свой отдельный список доменов и свою собственную стратегию nfqws2 — независимо от других сервисов.'),
				E('div', { style: 'display:grid;grid-template-columns:1fr 180px;gap:8px;margin-bottom:10px;' }, [
					E('div', {}, [
						E('div', { style: 'font-size:11.5px;color:#abb2bf;margin-bottom:4px;' }, 'Название'),
						nameInp
					]),
					E('div', {}, [
						E('div', { style: 'font-size:11.5px;color:#abb2bf;margin-bottom:4px;' }, 'Значок'),
						iconSel
					])
				]),
				E('div', { style: 'font-size:11.5px;color:#abb2bf;margin-bottom:4px;' }, 'Домены (по одному в строке или через пробел — https:// очистится сам)'),
				domainsTa,
				statusMsg
			], [
				createBtn,
				E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Отмена')
			]);
			setTimeout(function() { nameInp.focus(); }, 100);
		}

		function confirmDeleteCustomPreset(id) {
			var pDef = PRESET_DEFS[id] || {};
			if (!id || id.indexOf('custom_') !== 0) return;
			bcwShowModal('Удалить пресет «' + (pDef.name || id) + '»?', [
				E('p', { style: 'font-size:13px;color:#abb2bf;line-height:1.5;' },
					'Будут удалены список доменов и стратегия nfqws2 этого пресета.')
			], [
				E('button', {
					class: 'cbi-button cbi-button-negative',
					click: function() {
						ui.hideModal();
						fs.exec(HELPER_BIN, ['custom_preset_delete', '--id', id]).then(function(res) {
							var out = parseHelperJson(res);
							if (!out || !out.ok) {
								ui.addNotification(null, E('p', {}, '✗ ' + ((out && out.error) || 'не удалось удалить пресет')), 'danger');
								return;
							}
							return getZapretInfo().then(function(info) {
								zapretInfo = info || {};
								zapretServicesData = zapretInfo.services || {};
								zapretAllStrategies = zapretInfo.all_strategies || [];
								refreshHlCountsMap();
								syncCustomPresetsIntoDefs();
								renderTargetTiles();
								refreshStatsCounts();
								if (typeof refreshEvoTargets === 'function') refreshEvoTargets();
								if (typeof refreshHostlistsTab === 'function') refreshHostlistsTab();
								if (currentTarget === id) selectTarget('preset_youtube');
								ui.addNotification(null, E('p', {}, '🗑 Пресет удалён'), 'info');
							});
						}).catch(function() { ui.addNotification(null, E('p', {}, '✗ Ошибка удаления пресета'), 'danger'); });
					}
				}, '🗑 Удалить'),
				E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Отмена')
			]);
		}

		function renderTargetTiles() {
			if (!tilesGridEl) return;
			tilesGridEl.innerHTML = '';
			chipButtonsMap = {};

			function appendChipRow(ch) {
				var chip = rowChipOf(ch);
				var liveCls = chip ? (chip.cls === 'ok' ? 'ok' : (chip.cls === 'err' ? 'err' : (chip.cls === 'warn' ? 'warn' : ''))) : '';
				var children = [
					E('div', { class: 'bcw-tile-icon' }, ch.icon),
					E('div', { class: 'bcw-tile-text' }, [
						E('div', { class: 'bcw-tile-name' }, ch.name),
						E('div', { class: 'bcw-tile-meta' }, rowMetaOf(ch))
					])
				];
				var right = E('span', { style: 'margin-left:auto; display:inline-flex; align-items:center; gap:6px;' });
				right.appendChild(chip
					? E('span', { class: 'bcw-live-chip ' + liveCls, style: 'min-width:74px; text-align:center;' }, chip.text)
					: E('span', { style: 'min-width:74px;' }));
				var svcForEdit = (zapretInfo && zapretInfo.services) ? zapretInfo.services[rowKeyOf(ch.id)] : null;
				if (ch.id !== 'test_strategy') {
					right.appendChild(E('span', {
						class: 'bcw-svc-edit-btn',
						title: 'Изменить стратегию nfqws2',
						click: function(e) {
							e.stopPropagation();
							openStrategyEditor(ch.id, svcForEdit ? svcForEdit.script : '', ch.name);
						}
					}, '✎'));
				}
				var sw = serviceSwitchFor(ch.id);
				if (sw) right.appendChild(sw);
				else right.appendChild(E('span', { style: 'width: 36px; display: inline-block;' }));
				children.push(right);
				var btn = E('div', {
					class: 'bcw-tile-btn' + (currentTarget === ch.id ? ' active' : ''),
					click: function() { selectTarget(ch.id); }
				}, children);
				chipButtonsMap[ch.id] = btn;
				tilesGridEl.appendChild(btn);
			}

			tilesGridEl.appendChild(E('div', { class: 'bcw-group-hdr' }, [
				E('span', {}, 'Встроенные сервисы')
			]));
			quickChipsList.filter(function(c) { return c.group === 'builtin'; }).forEach(appendChipRow);

			tilesGridEl.appendChild(E('div', { class: 'bcw-group-hdr' }, [
				E('span', {}, 'Мои пресеты доменов'),
				E('button', {
					type: 'button',
					class: 'bcw-mini-action-btn',
					title: 'Создать новый пресет доменов',
					click: function(e) { e.stopPropagation(); showCreatePresetModal(); }
				}, '＋ Создать')
			]));
			quickChipsList.filter(function(c) { return c.group === 'user'; }).forEach(appendChipRow);

			tilesGridEl.appendChild(E('div', { class: 'bcw-group-hdr' }, [
				E('span', {}, 'Инструменты')
			]));
			quickChipsList.filter(function(c) { return c.group === 'tool'; }).forEach(appendChipRow);
		}
		renderTargetTiles();

		var customDomainInput = E('input', {
			type: 'text',
			class: 'cbi-input-text',
			placeholder: 'rutracker.org',
			value: 'rutracker.org',
			style: 'width: 100%; max-width: 380px; height: 38px; font-size: 14px; padding: 0 12px; box-sizing: border-box;'
		});

		// URL/строку из Telegram приводим к чистому домену; мусор отбрасываем.
		function normalizeDomainToken(v) {
			var t = String(v || '').trim().toLowerCase();
			var pref = '';
			var pm = /^([!^]+)/.exec(t);
			if (pm) {
				pref = pm[1];
				t = t.slice(pref.length);
				if (pref.length > 2 || pref === '!!' || pref === '^^') return '';
			}
			t = t.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0].split(':')[0];
			t = t.replace(/^\.+|\.+$/g, '');
			return t ? (pref + t) : '';
		}
		function parseDomainTokens(raw) {
			var out = [], skipped = 0;
			String(raw || '').split(/[\s,;]+/).forEach(function(t) {
				if (!t || !String(t).trim()) return;
				var d = normalizeDomainToken(t);
				if (!d) { skipped++; return; }
				var host = d.replace(/^[!^]{1,2}/, '');
				if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) { skipped++; return; }
				if (out.indexOf(d) === -1) out.push(d);
			});
			return { domains: out, skipped: skipped };
		}
		// Добавляет введённые домены в постоянный список «Общие сайты».
		function addDomainsToGeneral() {
			var raw = (customDomainInput.value || '').trim();
			if (!raw) {
				ui.addNotification(null, E('p', {}, 'Введите хотя бы один домен'), 'warning');
				return;
			}
			var parsedInput = parseDomainTokens(raw);
			var toAdd = parsedInput.domains;
			if (!toAdd.length) {
				ui.addNotification(null, E('p', {}, 'Не нашёл валидных доменов. Вставьте домены без https://, например web.telegram.org api.telegram.org'), 'warning');
				return;
			}
			fs.exec(HELPER_BIN, ['read_hostlist', 'user']).then(function(res) {
				var parsed = null;
				try { parsed = JSON.parse(res.stdout); } catch (e) {}
				if (!parsed || !parsed.success || !Array.isArray(parsed.domains)) {
					throw new Error((parsed && parsed.error) || 'не удалось прочитать текущий список');
				}
				var merged = parsed.domains.slice();
				toAdd.forEach(function(d) { if (merged.indexOf(d) === -1) merged.push(d); });
				var writeArgs = ['write_hostlist', 'user'];
				if (parsed.revision) writeArgs.push('--revision', String(parsed.revision));
				return fs.exec(HELPER_BIN, writeArgs.concat(merged));
			}).then(function(res) {
				var parsedWrite = null;
				try { parsedWrite = JSON.parse(res.stdout); } catch (e) {}
				var ok = !!(parsedWrite && parsedWrite.success);
				var msg = ok ? ('Домены добавлены в «Общие сайты»: ' + toAdd.join(', ')) : ('Не удалось добавить домены' + (parsedWrite && parsedWrite.error ? ': ' + parsedWrite.error : ''));
				if (ok && parsedInput.skipped > 0) msg += ' (пропущено мусора: ' + parsedInput.skipped + ')';
				ui.addNotification(null, E('p', {}, msg), ok ? (parsedInput.skipped ? 'warning' : 'info') : 'error');
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, 'Не удалось добавить домены: ' + (err && err.message ? err.message : 'ошибка чтения/записи')), 'error');
			});
		}

		var customDomainRow = E('div', { style: 'display:none;' });
		var testUrlInput = E('input', {
			type: 'text',
			class: 'cbi-input-text',
			style: 'width: 100%; max-width: 420px; height: 36px; font-size: 13px; font-family: monospace; padding: 0 12px; box-sizing: border-box;',
			value: 'https://googlevideo.com',
			placeholder: 'https://googlevideo.com или любой URL'
		});

		function guessUrlForStrategy(name) {
			var n = (name || '').toLowerCase();
			if (n.indexOf('tube') !== -1) return 'https://googlevideo.com';
			if (n.indexOf('discord') !== -1) return 'https://discord.com';
			if (n.indexOf('twitch') !== -1) return 'https://twitch.tv';
			if (n.indexOf('_x') !== -1 || n.indexOf('twitter') !== -1) return 'https://x.com';
			if (n.indexOf('instagram') !== -1) return 'https://www.instagram.com';
			return 'https://rutracker.org';
		}

		// Test Strategy Mode Dropdown
		var testStrategySelectEl = E('select', {
			class: 'bcw-select',
			style: 'width: 100%; max-width: 380px;',
			change: function(e) {
				var chosen = e.target.value;
				if (!chosen) return;
				var found = zapretAllStrategies.find(function(s) { return s.section === chosen; });
				if (found) {
					testUrlInput.value = guessUrlForStrategy(found.section);
					if (typeof wsStratPreviewEl !== 'undefined' && wsStratPreviewEl) wsStratPreviewEl.textContent = found.script || '# Скрипт стратегии пуст';
					updateSummaryBox();
				}
			}
		}, [
			E('option', { value: '' }, '-- Выберите стратегию для теста --')
		]);

		zapretAllStrategies.forEach(function(st) {
			testStrategySelectEl.appendChild(E('option', { value: st.section }, st.section + (st.enabled ? ' [Включена]' : ' [Отключена]')));
		});

		var FAMILY13_TEMPLATES = [
			{ name: 'temporal_choke', args: '--payload=tls_client_hello --lua-desync=temporal_choke:split_pos=1,midsld:gap_ms=4' },
			{ name: 'sni_shadow_overlap', args: '--payload=tls_client_hello --lua-desync=sni_shadow_overlap:split_pos=sniext+1:seqovl=4' },
			{ name: 'data_phase_shield', args: '--payload=tls_client_hello --out-range=-d12 --lua-desync=data_phase_shield:pos=1,midsld:ttl_fake=3' },
			{ name: 'tls_rec_poison', args: '--payload=tls_client_hello --lua-desync=tls_rec_poison:pos=1,midsld:badsum' },
			{ name: 'poly_rotor', args: '--payload=tls_client_hello --lua-desync=poly_rotor:fails=2:maxtime=12' }
		];
		var family13BarEl = E('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;' },
			FAMILY13_TEMPLATES.map(function(t) {
				return E('button', {
					type: 'button',
					class: 'bcw-filter-pill',
					title: t.args,
					click: function() {
						openStrategyEditor(testStrategySelectEl.value || 'builtin', t.args, 'Семейство 13: ' + t.name);
					}
				}, '⚡ ' + t.name);
			})
		);

		var testStrategyHintBox = E('div', {
			class: 'bcw-test-hint-box'
		}, [
			E('strong', { style: 'color: #61afef;' }, 'ℹ️ Песочница и Семейство 13: '),
			E('span', {}, 'Выберите сохранённую запись или шаблон lua-desync ниже (zapret-wizard-dpi.lua) и нажмите «🌐 Проверить доступность».')
		]);

		var testStrategyRow = E('div', {
			style: 'display: none; padding: 12px 14px; background: var(--bcw-bg-card-sub); border-radius: 8px; border: 1px solid var(--bcw-border-sub);'
		}, [
			E('div', { class: 'bcw-form-row' }, [
				E('label', { class: 'bcw-form-label' }, 'Стратегия Zapret2:'),
				testStrategySelectEl
			]),
			E('div', { class: 'bcw-form-row' }, [
				E('label', { class: 'bcw-form-label' }, 'Тестовый адрес / URL:'),
				testUrlInput
			]),
			E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);margin-top:4px;' }, 'Быстрая вставка шаблонов Семейства 13 (custom Lua DPI):'),
			family13BarEl,
			testStrategyHintBox
		]);

		// Summary & Right Workspace Card
		var summaryTitleEl = E('strong', { style: 'color: var(--bcw-text-title); font-size: 16px;' }, '📺 YouTube');
		var summaryDescEl = E('div', { style: 'font-size: 12px; color: var(--bcw-text-muted); margin-top: 2px;' }, 'googlevideo.com, i.ytimg.com, youtube.com');
		var summaryStatusBadgeEl = E('span', { class: 'bcw-live-chip ok' }, '✓ Настроено');
		var lastOverlapAuditData = null;
		var lastDohStatusData = null;
		var summaryDohBadgeEl = E('button', {
			type: 'button',
			class: 'bcw-live-chip ok',
			style: 'display:none;cursor:pointer;',
			title: 'Встроенный DoH-мост защищает домены активных пресетов от DNS-блокировок НСДИ. Нажмите для настройки.',
			click: function() {
				if (typeof switchMainTab === 'function') switchMainTab('diag');
				setTimeout(function() {
					var el = document.getElementById('bcw-doh-bypass-card');
					if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
				}, 80);
			}
		}, '🛡 DoH');
		function updateDohBadge() {
			if (!summaryDohBadgeEl) return;
			var st = lastDohStatusData;
			if (!st || !st.enabled || !st.running || !(st.domains_count > 0)) {
				summaryDohBadgeEl.style.display = 'none';
				return;
			}
			var secObj = (typeof findStrategyForTarget === 'function' && currentTarget) ? findStrategyForTarget(currentTarget) : null;
			var isActivePreset = !!(secObj && secObj.enabled);
			if (!isActivePreset) {
				summaryDohBadgeEl.style.display = 'none';
				return;
			}
			summaryDohBadgeEl.style.display = 'inline-flex';
			summaryDohBadgeEl.textContent = '🛡 DoH (' + (st.mode === 'blocked' ? 'авто' : 'все') + ')';
		}
		var summaryOverlapBadgeEl = E('button', {
			type: 'button',
			class: 'bcw-live-chip warn',
			style: 'display:none;cursor:pointer;border:1px solid rgba(229,192,123,0.45);background:rgba(229,192,123,0.12);',
			title: 'Открыть отчёт о пересечениях со сторонними службами в Диагностике',
			click: function() {
				if (typeof switchMainTab === 'function') switchMainTab('diag');
				setTimeout(function() {
					var el = document.getElementById('bcw-overlap-card');
					if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
				}, 80);
			}
		}, '');
		function updateOverlapBadge() {
			if (!summaryOverlapBadgeEl) return;
			var byT = (lastOverlapAuditData && lastOverlapAuditData.summary && lastOverlapAuditData.summary.by_target)
				|| (liveHealthData && liveHealthData.service_overlap && liveHealthData.service_overlap.by_target)
				|| null;
			var info = (byT && currentTarget) ? byT[currentTarget] : null;
			if (!info || !info.status || info.status === 'clean') {
				summaryOverlapBadgeEl.style.display = 'none';
				updateDohBadge();
				return;
			}
			summaryOverlapBadgeEl.style.display = 'inline-flex';
			if (info.status === 'partial_conflict') {
				summaryOverlapBadgeEl.className = 'bcw-live-chip bad';
				summaryOverlapBadgeEl.style.borderColor = 'rgba(224,108,117,0.55)';
				summaryOverlapBadgeEl.style.background = 'rgba(224,108,117,0.14)';
				summaryOverlapBadgeEl.textContent = '⚠ Конфликт с прокси (' + (info.proxy_count || 1) + ')';
			} else if (info.status === 'dns_issue') {
				summaryOverlapBadgeEl.className = 'bcw-live-chip warn';
				summaryOverlapBadgeEl.style.borderColor = 'rgba(229,192,123,0.5)';
				summaryOverlapBadgeEl.style.background = 'rgba(229,192,123,0.12)';
				summaryOverlapBadgeEl.textContent = '⚠ DNS-блокировка (' + (info.dns_count || 1) + ')';
			} else if (info.status === 'full_tunnel') {
				summaryOverlapBadgeEl.className = 'bcw-live-chip warn';
				summaryOverlapBadgeEl.style.borderColor = 'rgba(229,192,123,0.45)';
				summaryOverlapBadgeEl.style.background = 'rgba(229,192,123,0.10)';
				summaryOverlapBadgeEl.textContent = '↪ Весь пресет в туннеле';
			} else {
				summaryOverlapBadgeEl.style.display = 'none';
			}
			updateDohBadge();
		}

		var wsStratPreviewEl = E('pre', {
			class: 'bcw-code-box',
			style: 'max-height:72px;font-size:11.5px;padding:8px 10px;'
		}, '—');
		var activeCodeEl = wsStratPreviewEl;
		var activeMetaBadgesEl = E('div', { style: 'display:none;' });

		var ytAutoStripEl = E('div', { class: 'bcw-yt-strip', style: 'display:none;' }, [
			E('strong', { style: 'color:#00d1b2;' }, '⚡ Автозащита YouTube:'),
			E('span', {}, 'веб + API (youtubei) + GGC + сторож 60 с')
		]);
		function updateYtAutoStrip() {
			if (!ytAutoStripEl) return;
			if (currentTarget !== 'preset_youtube') {
				ytAutoStripEl.style.display = 'none';
				return;
			}
			ytAutoStripEl.style.display = 'flex';
			var lh = liveHealthData || {};
			var apiOk = !(lh.ytapi && lh.ytapi.ok === false);
			var ggcCnt = (lh.dead_ggc && typeof lh.dead_ggc.blocked_count === 'number') ? lh.dead_ggc.blocked_count : null;
			var ggcEn = !(lh.dead_ggc && lh.dead_ggc.enabled === false);
			var iv = lh.canary_interval || 60;
			var geo = lh.yt_geo || null;
			ytAutoStripEl.innerHTML = '';
			ytAutoStripEl.appendChild(E('strong', { style: 'color:#00d1b2;' }, '⚡ Автозащита YouTube:'));
			ytAutoStripEl.appendChild(E('span', { class: 'bcw-live-chip ' + (apiOk ? 'ok' : 'warn') },
				apiOk ? ('API (youtubei) OK' + (lh.ytapi && lh.ytapi.code ? ' · HTTP ' + lh.ytapi.code : '')) : 'API чинится…'));
			if (geo && geo.mismatch && geo.api_gl && geo.web_gl) {
				ytAutoStripEl.appendChild(E('span', {
					class: 'bcw-live-chip warn',
					title: geo.warning || 'youtubei.googleapis.com идёт через сторонний прокси/туннель — это вызывает рекламу и зарубежные GGC'
				}, '⚠ API регион ' + geo.api_gl + ' ≠ ' + geo.web_gl + ' (прокси/реклама)'));
			}
			ytAutoStripEl.appendChild(E('span', { class: 'bcw-live-chip' },
				'GGC: ' + (!ggcEn ? 'выкл' : (ggcCnt !== null ? (ggcCnt + ' правил RST') : 'активно'))));
			ytAutoStripEl.appendChild(E('span', {
				class: 'bcw-live-chip ok',
				title: 'Встроенный страж в nfqws2 против пост-SYN TLS-blackhole на зарубежных GGC: ретрансмит #1 — авто-смена приёма, #2 — мгновенный локальный RST и карантин IP на 10 мин'
			}, '🛡 Анти-залипание GGC'));
			ytAutoStripEl.appendChild(E('span', { class: 'bcw-live-chip ok' }, 'сторож ' + iv + ' с'));
		}

		// Встроенный редактор доменов и выбора пробы для «Общие сайты» и custom_* пресетов
		var wsDomainsTa = E('textarea', {
			rows: 5,
			spellcheck: 'false',
			placeholder: 'По одному домену в строке, например:\nweb.telegram.org\nt.me\ncdn-telegram.org',
			style: 'width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;background:var(--bcw-code-bg);color:var(--bcw-text-title);border:1px solid var(--bcw-border-sub);border-radius:8px;padding:8px 10px;'
		});
		var wsProbeSel = E('select', { class: 'cbi-input-select', style: 'height:32px;min-width:240px;' }, [
			E('option', { value: '' }, 'Авто (первый SNI-заблокированный)')
		]);
		var wsDomainsStatusEl = E('span', { style: 'font-size:12px;color:var(--bcw-text-muted);' }, '');
		var wsDomainsRevision = null;
		var wsDomainsLoadedFor = null;

		function refreshWsProbeOptions(domains, chosenProbe) {
			var cur = (chosenProbe !== undefined) ? chosenProbe : (wsProbeSel.value || '');
			wsProbeSel.innerHTML = '';
			wsProbeSel.appendChild(E('option', { value: '' }, 'Авто (первый SNI-заблокированный)'));
			(domains || []).forEach(function(d) {
				if (!d || String(d).charAt(0) === '^') return;
				wsProbeSel.appendChild(E('option', { value: d }, d));
			});
			wsProbeSel.value = cur || '';
		}

		function loadWorkspaceDomains(targetId) {
			var hlKey = rowHostlistKey(targetId);
			if (!hlKey) return;
			wsDomainsLoadedFor = targetId;
			wsDomainsRevision = null;
			wsDomainsStatusEl.textContent = '⏳ Читаю домены…';
			fs.exec(HELPER_BIN, ['read_hostlist', hlKey]).then(function(res) {
				if (wsDomainsLoadedFor !== targetId) return;
				var out = parseHelperJson(res);
				if (out && out.success) {
					wsDomainsRevision = typeof out.revision === 'string' ? out.revision : null;
					var doms = Array.isArray(out.domains) ? out.domains : [];
					wsDomainsTa.value = doms.join('\n');
					var pDef = PRESET_DEFS[targetId] || {};
					var savedProbe = (targetId === 'builtin') ? (zapretInfo.builtin_probe_domain || '') : (pDef.domain || '');
					refreshWsProbeOptions(doms, savedProbe);
					wsDomainsStatusEl.textContent = 'Доменов: ' + doms.length;
				} else {
					wsDomainsStatusEl.textContent = 'Список пока пуст';
				}
			}).catch(function() {
				if (wsDomainsLoadedFor === targetId) wsDomainsStatusEl.textContent = 'Ошибка чтения списка';
			});
		}

		var btnSaveWsDomains = E('button', {
			type: 'button',
			class: 'bcw-btn-sm cbi-button cbi-button-action',
			style: 'height:32px;',
			click: function() {
				var targetId = currentTarget;
				var hlKey = rowHostlistKey(targetId);
				if (!hlKey) return;
				var parsed = parseDomainTokens(wsDomainsTa.value || '');
				var doms = parsed.domains;
				var self = this;
				self.disabled = true;
				wsDomainsStatusEl.textContent = '⏳ Сохраняю домены и применяю…';
				var args = ['write_hostlist', hlKey];
				if (wsDomainsRevision) args.push('--revision', wsDomainsRevision);
				args = args.concat(doms.length ? doms : ['--empty']);
				var probeVal = wsProbeSel.value || '';
				fs.exec(HELPER_BIN, args).then(function(res) {
					var out = parseHelperJson(res);
					if (!out || out.saved !== true) {
						throw new Error((out && out.error) || 'не удалось сохранить список');
					}
					wsDomainsRevision = out.revision || null;
					return fs.exec(HELPER_BIN, ['custom_preset_update', '--id', targetId, '--probe-domain', probeVal]);
				}).then(function() {
					return getZapretInfo();
				}).then(function(info) {
					zapretInfo = info || {};
					zapretServicesData = zapretInfo.services || {};
					refreshHlCountsMap();
					syncCustomPresetsIntoDefs();
					renderTargetTiles();
					refreshStatsCounts();
					updateSummaryBox();
					refreshWsProbeOptions(doms, probeVal);
					wsDomainsStatusEl.textContent = '✓ Сохранено: ' + doms.length + ' дом.';
					ui.addNotification(null, E('p', {}, '✓ Список доменов сохранён и перезапущен'), 'info');
				}).catch(function(err) {
					wsDomainsStatusEl.textContent = '✗ ' + (err && err.message ? err.message : 'ошибка');
					ui.addNotification(null, E('p', {}, '✗ ' + (err && err.message ? err.message : 'ошибка сохранения')), 'danger');
				}).then(function() {
					self.disabled = false;
				});
			}
		}, '💾 Сохранить домены');

		var presetDomainsRow = E('div', {
			style: 'display:none;padding:12px 14px;background:var(--bcw-bg-card-sub);border-radius:8px;border:1px solid var(--bcw-border-sub);'
		}, [
			E('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px;' }, [
				E('strong', { style: 'font-size:12.5px;color:var(--bcw-text-title);' }, 'Домены в этом пресете'),
				wsDomainsStatusEl
			]),
			wsDomainsTa,
			E('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:8px;' }, [
				E('span', { style: 'font-size:12px;color:var(--bcw-text-muted);' }, 'Домен для пробы:'),
				wsProbeSel,
				btnSaveWsDomains
			])
		]);

		var btnRepairNow = E('button', {
			type: 'button',
			class: 'bcw-diag-btn',
			style: 'height:30px;min-height:30px;padding:0 11px;font-size:12px;',
			title: 'Проверить сервис и автоматически восстановить при сбое',
			click: function() {
				var self = this;
				var tgt = currentTarget;
				if (!tgt || tgt === 'test_strategy') return;
				self.disabled = true;
				self.textContent = '⏳ Ремонт…';
				runLongHelper(['repair_now', tgt], 300).then(function(res) {
					self.disabled = false;
					self.textContent = '🚑 Починить сейчас';
					if (res && res.cancelled) return;
					var out = parseHelperJson(res) || {};
					ui.addNotification(null, E('p', {}, (out.ok ? '✓ ' : '⚠ ') + (out.message || 'Проверка завершена')), out.ok ? 'info' : 'warning');
					refreshLiveHealth();
					refreshNotifications();
					getZapretInfo().then(function(info) {
						if (!info) return;
						zapretInfo = info;
						zapretServicesData = info.services || {};
						refreshHlCountsMap();
						syncCustomPresetsIntoDefs();
						updateSummaryBox();
						renderTargetTiles();
						refreshStatsCounts();
					}).catch(function() {});
				}).catch(function() {
					self.disabled = false;
					self.textContent = '🚑 Починить сейчас';
					ui.addNotification(null, E('p', {}, '✗ Не удалось выполнить авторемонт'), 'danger');
				});
			}
		}, '🚑 Починить сейчас');

		var btnWsEditStrat = E('button', {
			type: 'button',
			class: 'bcw-diag-btn',
			style: 'height:30px;min-height:30px;padding:0 11px;font-size:12px;',
			click: function() {
				var key = rowKeyOf(currentTarget);
				var svc = (zapretInfo && zapretInfo.services) ? zapretInfo.services[key] : null;
				var pDef = PRESET_DEFS[currentTarget] || {};
				openStrategyEditor(currentTarget, svc ? svc.script : '', pDef.name || currentTarget);
			}
		}, '✎ Редактировать');

		var btnWsDeletePreset = E('button', {
			type: 'button',
			class: 'bcw-diag-btn bcw-diag-btn-danger',
			style: 'height:30px;min-height:30px;padding:0 11px;font-size:12px;display:none;',
			click: function() { confirmDeleteCustomPreset(currentTarget); }
		}, '🗑 Удалить пресет');

		var workspaceCard = E('div', { id: 'bcw-workspace-card', class: 'bcw-ws-box' }, [
			E('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px 14px;' }, [
				E('div', { style: 'flex:1 1 280px;min-width:0;' }, [
					E('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						summaryTitleEl,
						summaryStatusBadgeEl,
						summaryDohBadgeEl,
						summaryOverlapBadgeEl
					]),
					summaryDescEl
				]),
				E('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex-shrink:0;' }, [
					btnRepairNow,
					btnWsEditStrat,
					btnWsDeletePreset
				])
			]),
			wsStratPreviewEl,
			ytAutoStripEl,
			presetDomainsRow,
			testStrategyRow
		]);

		var targetSummaryBox = E('div', { class: 'bcw-target-summary', style: 'display:none;' });
		var targetSectionCard = E('div', { id: 'bcw-target-section', class: 'bcw-card', style: 'padding:0;overflow:hidden;' }, [
			tilesGridEl,
			customDomainRow,
			targetSummaryBox
		]);
		mainLayout.appendChild(targetSectionCard);

		// Circular-связка перенесена в отдельный конструктор (из найденных и перебранных стратегий).
		// В обычном скане передаём --circular 0 для быстрого подбора чистой одиночной стратегии.
		function circArg() {
			if (doCircular === 'force') return 'force';
			if (doCircular === 'off') return '0';
			return '1';
		}

		// Автоприменение: пользователь сам решает, писать ли найденную
		// стратегию в конфигурацию. По умолчанию включено для совместимости.
		var autoApplyHintEl = E('div', {
			class: 'bcw-param-hint',
			style: 'margin-top: 4px; font-size: 12px; color: #abb2bf;'
		}, autoApply ? 'Включено: найденная стратегия будет применена и проверена автоматически.' : 'Выключено: стратегия будет только найдена и показана — примените её вручную.');
		try {
			var savedAuto = localStorage.getItem('bcw_auto_apply');
			if (savedAuto === '1') autoApply = true;
			else if (savedAuto === '0') autoApply = false;
		} catch (x) {}
		// Подсказка должна соответствовать уже загруженному состоянию switch.
		if (autoApplyHintEl) {
			autoApplyHintEl.textContent = autoApply ? 'Включено: найденная стратегия будет применена и проверена автоматически.' : 'Выключено: стратегия будет только найдена и показана — примените её вручную.';
		}
		var chkAutoApply = makeToggleSwitch(autoApply, function(v) {
			autoApply = v;
			try { localStorage.setItem('bcw_auto_apply', autoApply ? '1' : '0'); } catch (x) {}
			if (autoApplyHintEl) {
				autoApplyHintEl.textContent = autoApply ? 'Включено: найденная стратегия будет применена и проверена автоматически.' : 'Выключено: стратегия будет только найдена и показана — примените её вручную.';
			}
		}, 'Автоматически применять найденную стратегию');
		var autoApplyToggleBox = E('div', {
			style: 'display: flex; flex-direction: column; gap: 4px; padding: 12px 16px; background: var(--bcw-bg-card-inner); border: 1px solid var(--bcw-border-sub); border-radius: 8px;'
		}, [
			E('div', {
				class: 'bcw-chk-wrap',
				style: 'margin: 0;'
			}, [
				chkAutoApply,
				E('span', { style: 'font-weight: 600; font-size: 13.5px; color: var(--bcw-text-title);' }, 'Автоматически применять найденную стратегию')
			]),
			autoApplyHintEl
		]);

		var btnStartScan = E('button', {
			class: 'bcw-action-btn bcw-action-btn-primary',
			click: function() { startScan(); }
		}, [
			E('span', {}, '⚡'),
			E('span', {}, 'Запустить поиск')
		]);

		var btnStopScan = E('button', {
			class: 'bcw-action-btn bcw-action-btn-stop',
			style: 'display: none;',
			click: function() { stopScan(); }
		}, [
			E('span', {}, '⏹'),
			E('span', {}, 'Остановить')
		]);

		var btnTestConn = E('button', {
			class: 'bcw-action-btn bcw-action-btn-secondary',
			click: function() { testActiveConnection(); }
		}, [
			E('span', {}, '🌐'),
			E('span', {}, 'Проверить доступность')
		]);

		var btnSpeedTest = E('button', {
			class: 'bcw-action-btn bcw-action-btn-speed',
			title: 'Замер реальной скорости потокового видео и выявление DPI-троттлинга',
			click: function() { runSpeedTest(); }
		}, [
			E('span', {}, '⚡'),
			E('span', {}, 'Замер скорости')
		]);

		var btnScanSettings = E('button', {
			class: 'bcw-action-btn bcw-action-btn-secondary',
			title: 'Показать/скрыть настройки подбора',
			click: function() {
				if (!unifiedScanCard) return;
				unifiedScanCard.style.display = (unifiedScanCard.style.display === 'none' || !unifiedScanCard.style.display) ? 'block' : 'none';
			}
		}, [
			E('span', {}, '⚙'),
			E('span', {}, 'Настройки')
		]);

		var actionsGridEl = E('div', { class: 'bcw-actions-grid' }, [
			btnStartScan,
			btnStopScan,
			btnTestConn,
			btnSpeedTest,
			btnScanSettings
		]);
		var quickActionsBar = E('div', { class: 'bcw-quick-actions' }, [actionsGridEl]);

		// P0.5: first-run guidance. Shown only when there is no scan result yet and
		// no scan was started; any action or explicit dismiss retires it.
		var firstRunCard = null;
		var onboardDone = false;
		try { onboardDone = localStorage.getItem('bcw_onboarding_done') === '1'; } catch (e) {}
		var freshStatus = !statusData.status || statusData.status === 'idle' || statusData.status === 'unknown';
		if (!onboardDone && freshStatus) {
			function retireOnboarding() {
				try { localStorage.setItem('bcw_onboarding_done', '1'); } catch (e) {}
				if (firstRunCard) firstRunCard.style.display = 'none';
			}
			firstRunCard = E('div', { class: 'bcw-card', style: 'width:100%; margin:0 0 14px; border-left:4px solid var(--bcw-accent); background:linear-gradient(90deg, rgba(50,115,220,.12), transparent 70%);' }, [
				E('div', { style: 'display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap;' }, [
					E('div', {}, [
						E('h3', { class: 'bcw-card-title', style: 'margin:0; font-size:15px;' }, '🚀 Первый запуск: с чего начать'),
						E('div', { style: 'font-size:12.5px; opacity:.85; margin-top:4px;' }, 'Проверьте текущую конфигурацию, затем подберите стратегию под вашего провайдера. Провайдер и тип блокировки определятся автоматически.')
					]),
					E('button', { class: 'bcw-btn-sm cbi-button cbi-button-neutral', type: 'button', click: retireOnboarding }, 'Скрыть')
				]),
				E('div', { style: 'display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;' }, [
					E('button', { class: 'cbi-button cbi-button-action', type: 'button', click: function() { retireOnboarding(); testActiveConnection(); } }, '🌐 Проверить доступность'),
					E('button', { class: 'cbi-button cbi-button-action', type: 'button', click: function() { retireOnboarding(); startScan(); } }, '⚡ Запустить поиск'),
					E('button', { class: 'cbi-button cbi-button-neutral', type: 'button', click: function() { retireOnboarding(); showDiagnosticsModal(); } }, '🩺 Диагностика')
				]),
				E('div', { style: 'font-size:12px; opacity:.75; margin-top:10px;' }, 'Поиск может занять 10–40 минут. Во время поиска служба временно останавливается — это нормально.')
			]);
		}
		mainLayout.insertBefore(quickActionsBar, targetSectionCard);
		if (firstRunCard) mainLayout.insertBefore(firstRunCard, quickActionsBar);

		// Active Strategy Inspector Card
		// Active Services & Protection Hub (Variant 1: Footstrap Unified Dashboard)
		var servicesHubGridEl = E('div', {
			class: 'bcw-services-hub-grid',
			style: 'display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; margin-top: 14px; width: 100%;'
		});

		var servicesHubCard = E('div', {
			id: 'bcw-active-strat-card',
			class: 'bcw-card bcw-services-hub-card',
			style: 'width: 100%; border-left: 4px solid var(--bcw-accent);'
		}, [
			E('div', { class: 'bcw-card-header', style: 'display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;' }, [
				E('div', {}, [
					E('h3', { class: 'bcw-card-title', style: 'margin: 0; font-size: 15px; display: flex; align-items: center; gap: 8px;' }, [
						E('span', {}, '🛡️'),
						'Что применяется сейчас'
					]),
					E('div', { class: 'bcw-header-sub', style: 'font-size: 12.5px; opacity: 0.85; margin-top: 3px;' },
						'Нажмите на строку, чтобы раскрыть стратегию и действия'
					)
				]),
				E('div', { style: 'display: flex; align-items: center; gap: 8px;' }, [
					E('button', {
						type: 'button',
						class: 'bcw-btn-sm cbi-button cbi-button-neutral',
						style: 'height: 32px; font-size: 12px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px;',
						click: function() {
							var self = this;
							self.disabled = true;
							self.textContent = '⏳ Обновление...';
							getZapretInfo().then(function(info) {
								zapretInfo = info || {};
								zapretServicesData = zapretInfo.services || {};
								zapretAllStrategies = zapretInfo.all_strategies || [];
								updateSummaryBox();
								updateActiveStrategyDisplay();
								self.disabled = false;
								self.textContent = '🔄 Обновить';
							});
						}
					}, [ '🔄 Обновить' ])
				])
			]),
			servicesHubGridEl
		]);

		var activeStratCard = servicesHubCard;

		// Progress Monitor Card (Hidden when idle)
		var progressBarEl = E('div', {
			style: 'background: linear-gradient(90deg, #3273dc, #00d1b2); height: 100%; width: 0%; transition: width 0.3s ease;'
		});
		var progressTextEl = E('span', {}, 'Инициализация...');
		var progressPercentEl = E('span', { style: 'font-weight: bold;' }, '0%');
		var progressPhaseEl = E('h3', { class: 'bcw-card-title', style: 'color: #00d1b2;' }, 'Прогресс сканирования');

		// Бренды провайдеров: geo-IP базы отдают юрлицо (АО «ЮТК»), а не бренд.
		function prettyProvider(raw) {
			var brands = {
				'25490': 'Ростелеком', '12389': 'Ростелеком', '42610': 'Ростелеком', '42682': 'Ростелеком',
				'8359': 'МТС', '25513': 'МТС',
				'3216': 'Билайн', '8402': 'Билайн', '42683': 'Билайн',
				'31133': 'МегаФон', '31200': 'МегаФон',
				'9049': 'ЭР-Телеком', '50479': 'ЭР-Телеком'
			};
			if (!raw) return 'не определён';
			var m = String(raw).match(/AS(\d+)/i);
			if (!m) return raw;
			var brand = brands[m[1]];
			if (!brand) return raw;
			var legal = String(raw).replace(/^AS\d+\s*/, '').split('|')[0].trim();
			return brand + ' · AS' + m[1] + (legal ? ' (' + legal + ')' : '');
		}

		var ispValEl = E('span', { style: 'color: #61afef; font-weight: 600;', title: statusData.isp || '' }, prettyProvider(statusData.isp) || 'Определение...');
		var blockTypeValEl = E('span', { style: 'color: #e5c07b; font-weight: 600;' }, formatBlockType(statusData.block_type));
		if (statusData && statusData.isp && String(statusData.isp).trim()) {
			providerStatEl.textContent = prettyProvider(statusData.isp);
			providerStatEl.title = statusData.isp;
		} else {
			providerStatEl.textContent = 'Определяю…';
			fs.exec(HELPER_BIN, ['provider_detect']).then(function(res) {
				var d = parseHelperJson(res);
				if (d && d.ok && d.isp) {
					statusData = statusData || {};
					statusData.isp = d.isp;
					var pretty = prettyProvider(d.isp);
					providerStatEl.textContent = pretty;
					providerStatEl.title = d.isp;
					ispValEl.textContent = pretty;
					ispValEl.title = d.isp;
				} else {
					providerStatEl.textContent = 'не определён';
				}
			}).catch(function() {
				if (!statusData || !statusData.isp) providerStatEl.textContent = 'не определён';
			});
		}

		var dpiFingerprintBadgesEl = E('span', {
			style: 'display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center;'
		}, [
			E('span', { style: 'color: var(--bcw-text-muted); font-style: italic;' }, 'Определяется во время подбора...')
		]);

		var dpiFingerprintRowEl = E('div', {
			class: 'bcw-dpi-fingerprint-row',
			style: 'margin-top: 10px; padding-top: 8px; border-top: 1px dashed var(--bcw-border-sub); display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap;'
		}, [
			E('div', { style: 'font-weight: 600; color: #61afef; display: flex; align-items: center; gap: 5px; min-width: 175px;' }, [
				E('span', {}, '🧬'),
				'DPI-профиль (уязвимости):'
			]),
			dpiFingerprintBadgesEl
		]);

		var lineParamsBoxEl = E('div', {
			class: 'bcw-line-params-box',
			style: 'margin-top: 14px; padding: 12px 16px; background: var(--bcw-bg-card-sub); border-radius: 6px; border: 1px solid var(--bcw-border-sub); font-size: 13px;'
		}, [
			E('div', { style: 'font-weight: bold; color: #00d1b2; margin-bottom: 8px; display: flex; align-items: center; gap: 6px;' }, [
				E('span', {}, '📡'),
				'Исходные параметры линии и блокировки:'
			]),
			E('div', { class: 'bcw-line-grid' }, [
				E('div', {}, [
					E('strong', { style: 'color: var(--bcw-text-muted);' }, 'Провайдер: '),
					ispValEl
				]),
				E('div', {}, [
					E('strong', { style: 'color: var(--bcw-text-muted);' }, 'Тип блокировки: '),
					blockTypeValEl
				])
			]),
			dpiFingerprintRowEl
		]);

		var progressTimerEl = E('span', { style: 'font-size: 13px; color: #61afef; margin-left: 10px; font-weight: normal;' }, '');
		var btnCopyDiagOnError = E('button', {
			class: 'cbi-button cbi-button-action bcw-btn-diag-copy',
			style: 'display: none; margin-top: 14px; height: 38px; padding: 0 16px; font-size: 13px; font-weight: bold; background: #3273dc; color: #fff; border-color: #3273dc; align-items: center; justify-content: center; gap: 6px; cursor: pointer; border-radius: 6px;',
			click: function() { copyDiagnosticReport(); }
		}, '📋 Скопировать диагностический отчёт (GitHub / Telegram)');

		
		var monitorSuccessAlertEl = E('div', {
			class: 'bcw-applied-banner',
			style: 'display: none; margin: 12px 0 6px 0; background: rgba(0, 209, 178, 0.1); border: 1.5px solid #00d1b2; border-radius: 8px; padding: 14px 16px;'
		}, [
			E('div', { style: 'display: flex; align-items: flex-start; gap: 12px;' }, [
				E('span', { style: 'font-size: 24px; line-height: 1;' }, '🚀'),
				E('div', { style: 'flex: 1;' }, [
					E('div', { style: 'display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;' }, [
						E('strong', { style: 'color: #00d1b2; font-size: 14px;' }, 'Стратегия уже загружена в Zapret2Wizard и активна!'),
						E('span', { class: 'badge cbi-color-green', style: 'font-weight: bold;' }, '✓ Zapret2Wizard перезапущен')
					]),
					E('p', { style: 'margin: 6px 0 0 0; font-size: 13px; color: #e5e9f0; line-height: 1.5;' },
						'Служба уже перезапущена и прямо сейчас применяет обход для всех устройств в сети. ' +
						'Для моментальной проверки нажмите кнопку «Проверить доступность» выше.'
					)
				])
			])
		]);

		var scanLogStateEl = E('span', {
			id: 'bcw-scan-logstate',
			style: 'font-size: 11px; color: #00d1b2; font-weight: 600;'
		}, '');

		var scanLogPreEl = E('pre', {
			id: 'bcw-scan-log',
			style: 'max-height: 220px; overflow: auto; margin: 6px 0 0; padding: 10px; background: #0c1016; border: 1px solid var(--bcw-border-divider); border-radius: 8px; font: 11px/1.45 ui-monospace, monospace; color: #cfe0ff; white-space: pre-wrap;'
		}, '');

		var scanLogWrapEl = E('div', {
			id: 'bcw-scan-logwrap',
			style: 'margin-top: 12px; display: none;'
		}, [
			E('div', { style: 'display: flex; align-items: center; justify-content: space-between; gap: 8px;' }, [
				E('div', { style: 'font-weight: bold; font-size: 13px;' }, '📜 Журнал прогона'),
				scanLogStateEl
			]),
			scanLogPreEl
		]);

		var monitorCard = E('div', {
			class: 'bcw-monitor-section',
			style: 'display: none; margin-top: 16px; padding-top: 16px; border-top: 1px solid rgba(255,255,255,0.08);'
		}, [
			E('div', { class: 'bcw-card-header', style: 'display: flex; align-items: center; justify-content: space-between; border-bottom: none; margin-bottom: 8px; padding-bottom: 0;' }, [
				E('div', { style: 'display: flex; align-items: center; flex-wrap: wrap; gap: 6px;' }, [
					progressPhaseEl,
					progressTimerEl
				])
			]),
			E('div', { class: 'bcw-progressbar-track' }, [
				progressBarEl
			]),
			E('div', { style: 'display: flex; justify-content: space-between; font-size: 13px; opacity: 0.9;' }, [
				progressTextEl,
				progressPercentEl
			]),
			scanLogWrapEl,
			monitorSuccessAlertEl,
			lineParamsBoxEl,
			btnCopyDiagOnError
		]);

		var unifiedScanCard = E('div', { id: 'bcw-scan-card', class: 'bcw-card', style: 'display:none;' }, [
			autoApplyToggleBox,
			monitorCard
		]);
		mainLayout.appendChild(unifiedScanCard);

		var circularCard = { style: {} };

		// Individual Working Strategies Section (Collapsible Spoiler)
		var isStrategiesExpanded = false;
		var uniqueStrategiesCount = 0;
		var strategiesListEl = E('div', { style: 'display: none; flex-direction: column; gap: 12px; margin-top: 14px;' });

		var btnToggleStrategies = E('button', {
			type: 'button',
			class: 'bcw-btn-sm cbi-button cbi-button-neutral bcw-spoiler-btn',
			style: 'height: 30px; padding: 0 12px; font-size: 12px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; border-radius: 6px;'
		}, [
			E('span', { class: 'bcw-spoiler-icon' }, '▼'),
			E('span', { class: 'bcw-spoiler-text' }, 'Развернуть')
		]);

		var resultsCardHeader = E('div', {
			class: 'bcw-card-header bcw-spoiler-header',
			style: 'cursor: pointer; user-select: none; margin-bottom: 0px; padding-bottom: 0px; border-bottom: none; display: flex; align-items: center; justify-content: space-between; transition: all 0.2s;'
		}, [
			E('div', { style: 'display: flex; align-items: center; gap: 10px; flex-wrap: wrap;' }, [
				E('span', { class: 'bcw-spoiler-arrow', style: 'display: inline-block; transition: all 0.2s; font-size: 13px; color: #61afef;' }, '▶'),
				E('h3', { class: 'bcw-card-title', style: 'margin: 0;' }, 'Найденные рабочие стратегии'),
				E('span', { class: 'badge cbi-color-blue bcw-strats-count-badge', style: 'display:none;' }, '0 шт.')
			]),
			E('div', { style: 'display: flex; align-items: center; gap: 8px;' }, [
				btnToggleStrategies
			])
		]);

		function updateSpoilerUI() {
			var arrowEl = resultsCardHeader.querySelector('.bcw-spoiler-arrow');
			var btnTextEl = btnToggleStrategies.querySelector('.bcw-spoiler-text');
			var btnIconEl = btnToggleStrategies.querySelector('.bcw-spoiler-icon');
			var count = uniqueStrategiesCount || 0;

			if (isStrategiesExpanded) {
				strategiesListEl.style.display = 'flex';
				resultsCardHeader.style.marginBottom = '14px';
				resultsCardHeader.style.paddingBottom = '10px';
				resultsCardHeader.style.borderBottom = '1px solid rgba(255,255,255,0.07)';
				if (arrowEl) {
					arrowEl.textContent = '▼';
					arrowEl.style.color = '#98c379';
				}
				if (btnTextEl) btnTextEl.textContent = 'Свернуть';
				if (btnIconEl) btnIconEl.textContent = '▲';
			} else {
				strategiesListEl.style.display = 'none';
				resultsCardHeader.style.marginBottom = '0px';
				resultsCardHeader.style.paddingBottom = '0px';
				resultsCardHeader.style.borderBottom = 'none';
				if (arrowEl) {
					arrowEl.textContent = '▶';
					arrowEl.style.color = '#61afef';
				}
				if (btnTextEl) btnTextEl.textContent = count > 0 ? ('Развернуть (' + count + ')') : 'Развернуть';
				if (btnIconEl) btnIconEl.textContent = '▼';
			}
		}

		function toggleStrategiesSpoiler() {
			isStrategiesExpanded = !isStrategiesExpanded;
			updateSpoilerUI();
		}

		function expandStrategiesSpoiler() {
			isStrategiesExpanded = true;
			updateSpoilerUI();
		}

		resultsCardHeader.addEventListener('click', function(e) {
			toggleStrategiesSpoiler();
		});

		btnToggleStrategies.addEventListener('click', function(e) {
			e.stopPropagation();
			toggleStrategiesSpoiler();
		});

		// ===== issue #12: перебор всех найденных (A) + история хороших конфигураций (B) =====
		function truncArgs(s, n) {
			s = String(s || '');
			return s.length > n ? s.slice(0, n) + '…' : s;
		}

		function batchTargetLabel() {
			var d = PRESET_DEFS[currentTarget];
			return (d && d.name) || currentTarget;
		}

		function batchTargetSupported() {
			if (String(currentTarget).indexOf('custom_') === 0) return true;
			return ['preset_youtube', 'preset_discord', 'preset_twitch', 'preset_x', 'preset_instagram', 'builtin'].indexOf(currentTarget) !== -1;
		}

		var batchInfoEl = E('div', { style: 'font-size: 12px; color: var(--bcw-text-muted, #abb2bf); line-height: 1.5;' }, '');
		var batchWinnersEl = E('div', {
			id: 'bcw-batch-winners',
			style: 'display: none; flex-basis: 100%; margin-top: 6px; padding: 10px 12px; background: rgba(35, 209, 96, 0.06); border: 1px solid rgba(35, 209, 96, 0.30); border-radius: 8px;'
		}, '');
		var batchLogEl = E('div', {
			id: 'bcw-batch-log',
			style: 'display: none; flex-basis: 100%; max-height: 220px; overflow-y: auto; margin-top: 4px; padding: 8px 10px; background: #0c1016; border: 1px solid var(--bcw-border-divider, rgba(255,255,255,0.12)); border-radius: 6px; font: 11px/1.5 ui-monospace, monospace; color: #cfe0ff;'
		}, '');
		var batchRunId = '';
		var lastBatchStatus = null;
		var lastRenderedUniqueStrats = [];
		var selectedCircStrats = [];
		var selectedCircCheckboxes = {};

		function batchModeLabel(mode) {
			if (mode === 'best') return 'лучшая по скорости';
			if (mode === 'circular') return 'сборка Circular (топ-3)';
			return 'до 3/3';
		}

		function isCircSelected(args) {
			return selectedCircStrats.indexOf(args) !== -1;
		}

		function updateCircBuildBtn() {
			if (!btnBuildCircSelected) return;
			var n = selectedCircStrats.length;
			var total = uniqueStrategiesCount || 0;
			var hasWinners = !!(lastBatchStatus && lastBatchStatus.target === currentTarget && Array.isArray(lastBatchStatus.entries) &&
				lastBatchStatus.entries.filter(isFullBatchPass).length >= 2);
			var show = (total >= 2 || n > 0 || hasWinners) && batchTargetSupported();
			btnBuildCircSelected.style.display = show ? '' : 'none';
			if (n >= 2) {
				btnBuildCircSelected.textContent = '🔄 Собрать Circular (' + n + ')';
				btnBuildCircSelected.title = 'Собрать Circular-связку из ' + n + ' отмеченных стратегий';
			} else if (n === 1) {
				btnBuildCircSelected.textContent = '🔄 Собрать Circular (1/2+)';
				btnBuildCircSelected.title = 'Отметьте ещё минимум 1 стратегию (или нажмите для автовыбора топ-3 разных семейств)';
			} else {
				btnBuildCircSelected.textContent = '🔄 Собрать Circular';
				btnBuildCircSelected.title = 'Собрать Circular-связку из найденных стратегий (или отметьте галочками 2–6 нужных)';
			}
			if (btnClearCircSelected) {
				btnClearCircSelected.style.display = n > 0 ? '' : 'none';
			}
		}

		function resetCircSelection() {
			selectedCircStrats = [];
			selectedCircCheckboxes = {};
			updateCircBuildBtn();
		}

		function toggleCircSelection(args, checked) {
			var idx = selectedCircStrats.indexOf(args);
			if (checked) {
				if (idx === -1) {
					if (selectedCircStrats.length >= 6) {
						ui.addNotification(null, E('p', {}, 'В одну Circular-связку можно добавить максимум 6 стратегий.'), 'warning');
						var boxesMax = selectedCircCheckboxes[args] || [];
						boxesMax.forEach(function(cb) { cb.checked = false; });
						return;
					}
					selectedCircStrats.push(args);
				}
			} else {
				if (idx !== -1) selectedCircStrats.splice(idx, 1);
			}
			var boxes = selectedCircCheckboxes[args] || [];
			var nowChecked = isCircSelected(args);
			boxes.forEach(function(cb) { cb.checked = nowChecked; });
			updateCircBuildBtn();
		}

		function registerCircCheckbox(args, cb) {
			var arr = selectedCircCheckboxes[args] || [];
			arr = arr.filter(function(el) { return el && el.isConnected; });
			arr.push(cb);
			selectedCircCheckboxes[args] = arr;
			cb.checked = isCircSelected(args);
		}

		function pickDiverseStrats(list, maxN) {
			maxN = maxN || 3;
			var picked = [];
			var seenArgs = {};
			var seenFam = {};
			(list || []).forEach(function(item) {
				if (picked.length >= maxN) return;
				var a = typeof item === 'string' ? item : (item && item.args ? item.args : '');
				if (!a || seenArgs[a]) return;
				var fam = (typeof item === 'object' && item && item.fam) ? item.fam : stratFamilyOf(a);
				if (!seenFam[fam]) {
					seenFam[fam] = true;
					seenArgs[a] = true;
					picked.push(a);
				}
			});
			if (picked.length < 2) {
				(list || []).forEach(function(item) {
					if (picked.length >= Math.min(2, maxN)) return;
					var a = typeof item === 'string' ? item : (item && item.args ? item.args : '');
					if (!a || seenArgs[a]) return;
					seenArgs[a] = true;
					picked.push(a);
				});
			}
			return picked;
		}

		function openCircularBuilderModal(strats, exactMode, targetOverride, subtitleHint) {
			var tgt = targetOverride || currentTarget;
			var list = (strats || []).filter(function(s) { return s && String(s).trim(); }).slice(0, 6);
			if (list.length < 2) {
				ui.addNotification(null, E('p', {}, 'Для сборки Circular-связки нужно минимум 2 стратегии. Отметьте галочками 2–6 карточек.'), 'warning');
				return;
			}

			var modeSel = E('select', { class: 'cbi-input-select', style: 'width: 100%; height: 32px;' }, [
				E('option', { value: 'loop', selected: 'selected' }, '🔄 Циклическая ротация (рекомендуется)'),
				E('option', { value: 'rotor' }, '⚡ Быстрая ротация TSPU 3.0 (fails=1, time=30)'),
				E('option', { value: 'final' }, '🎯 С финальной стратегией (остановиться на последней)')
			]);
			var failsSel = E('select', { class: 'cbi-input-select', style: 'width: 100%; height: 32px;' }, [
				E('option', { value: '2' }, '2 сбоя подряд'),
				E('option', { value: '3', selected: 'selected' }, '3 сбоя подряд (рекомендуется)'),
				E('option', { value: '4' }, '4 сбоя подряд')
			]);

			var famCounts = {};
			list.forEach(function(s) {
				var f = stratFamilyOf(s);
				famCounts[f] = (famCounts[f] || 0) + 1;
			});
			var hasDupFam = Object.keys(famCounts).some(function(k) { return famCounts[k] > 1; });

			var slotsWrap = E('div', { style: 'display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0;' },
				list.map(function(s, i) {
					var f = stratFamilyOf(s);
					var isDup = famCounts[f] > 1;
					return E('span', {
						class: 'badge',
						title: s,
						style: isDup
							? 'background: rgba(229,192,123,0.18); color: #e5c07b; border: 1px solid rgba(229,192,123,0.45); font-weight: 600;'
							: 'background: rgba(97,175,239,0.16); color: #61afef; border: 1px solid rgba(97,175,239,0.35); font-weight: 600;'
					}, '#' + (i + 1) + ' ' + f);
				})
			);

			var statusLine = E('div', { style: 'font-size: 12px; color: #abb2bf; margin: 6px 0;' }, '⏳ Собираю Circular-связку…');
			var previewPre = E('pre', {
				class: 'bcw-code-box',
				style: 'max-height: 220px; overflow: auto; font-size: 11px; line-height: 1.45; white-space: pre-wrap; word-break: break-all;'
			}, '…');

			var builtArgs = '';
			var btnApplyCirc = E('button', {
				class: 'cbi-button cbi-button-action',
				disabled: 'disabled',
				click: function() {
					if (!builtArgs) return;
					var argsToApply = builtArgs;
					ui.hideModal();
					applyStrategyFromCard(argsToApply, btnBuildCircSelected || this, tgt);
				}
			}, '⚡ Проверить и применить связку');
			var btnCopyCirc = E('button', {
				class: 'cbi-button cbi-button-neutral',
				disabled: 'disabled',
				click: function() {
					if (!builtArgs) return;
					copyWinnerText(builtArgs, this);
				}
			}, '📋 Скопировать');

			function rebuildPreview() {
				var md = modeSel.value || 'loop';
				var fl = md === 'rotor' ? '1' : (failsSel.value || '3');
				var mt = md === 'rotor' ? '15' : '20';
				failsSel.disabled = (md === 'rotor');
				builtArgs = '';
				btnApplyCirc.disabled = true;
				btnCopyCirc.disabled = true;
				statusLine.style.color = '#abb2bf';
				statusLine.textContent = '⏳ Собираю Circular-связку…';
				var cmd = ['circular_build', '--target', tgt, '--fails', fl, '--maxtime', mt, '--mode', md, '--count', String(list.length)];
				if (exactMode) cmd.push('--exact');
				list.forEach(function(s) { cmd.push('--strat', s); });
				fs.exec(HELPER_BIN, cmd).then(function(res) {
					var out = parseHelperJson(res) || {};
					var outScript = out.script || out.args || '';
					if (!(out.ok || out.success) || !outScript) {
						statusLine.style.color = '#ff3860';
						statusLine.textContent = '✗ ' + (out.error || 'Не удалось собрать Circular-связку');
						previewPre.textContent = (res && (res.stderr || res.stdout)) || 'Ошибка сборки';
						return;
					}
					builtArgs = String(outScript).trim();
					previewPre.textContent = builtArgs;
					statusLine.style.color = '#3fb950';
					statusLine.textContent = '✓ Готово: слотов ' + (out.slots || list.length) +
						' · fails=' + (out.fails || fl) + ' · maxtime=' + (out.maxtime || mt) + 'с · nld=' + (out.nld || 2) +
						' · режим: ' + (out.mode || md);
					btnApplyCirc.disabled = false;
					btnCopyCirc.disabled = false;
				}).catch(function(err) {
					statusLine.style.color = '#ff3860';
					statusLine.textContent = '✗ Ошибка вызова helper: ' + err;
				});
			}

			modeSel.addEventListener('change', rebuildPreview);
			failsSel.addEventListener('change', rebuildPreview);

			var tgtLabel = (PRESET_DEFS[tgt] && PRESET_DEFS[tgt].name) || tgt;
			bcwShowModal('🔄 Конструктор Circular-связки — ' + tgtLabel, [
				E('p', { style: 'font-size: 12.5px; color: #abb2bf; line-height: 1.5; margin: 0 0 6px 0;' },
					subtitleHint || 'nfqws2 будет автоматически переключаться между выбранными стратегиями при деградации или блокировке текущей. При применении выполняется живая проверка трафика с автооткатом при сбое.'),
				E('div', { style: 'font-size: 12px; font-weight: 600; color: var(--bcw-text-title, #e5e9f0);' },
					'Выбранные слоты (' + list.length + '):'),
				slotsWrap,
				hasDupFam ? E('div', { style: 'font-size: 11.5px; color: #e5c07b; margin-bottom: 8px;' },
					'⚠ Среди выбранных есть стратегии из одного семейства приёмов. Для максимальной устойчивости лучше комбинировать разные семейства.') : '',
				E('div', { style: 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; margin: 10px 0;' }, [
					E('div', {}, [
						E('div', { style: 'font-size: 11.5px; font-weight: 600; margin-bottom: 4px;' }, 'Режим ротации:'),
						modeSel
					]),
					E('div', {}, [
						E('div', { style: 'font-size: 11.5px; font-weight: 600; margin-bottom: 4px;' }, 'Порог переключения:'),
						failsSel
					])
				]),
				statusLine,
				previewPre
			], [
				btnApplyCirc,
				btnCopyCirc,
				E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')
			]);

			rebuildPreview();
		}

		var btnBatchStop = E('button', {
			type: 'button',
			class: 'bcw-diag-btn bcw-diag-btn-danger',
			style: 'height: 32px; min-height: 32px; padding: 0 12px; font-size: 12px; display: none;',
			click: function() {
				btnBatchStop.disabled = true;
				batchInfoEl.textContent = '⏹ Останавливаю после текущего кандидата (текущая проверка не прерывается)…';
				var stopArgs = ['apply_all_stop'];
				if (batchRunId) { stopArgs.push('--id', batchRunId); }
				fs.exec(HELPER_BIN, stopArgs).catch(function() {});
			}
		}, '⏹ Остановить');
		var btnBatchApply = E('button', {
			type: 'button',
			class: 'bcw-diag-btn bcw-diag-btn-primary',
			style: 'height: 32px; min-height: 32px; padding: 0 13px; font-size: 12px;',
			title: 'Применить и проверить найденные стратегии с чередованием приёмов DPI',
			click: function() { confirmBatchApply(); }
		}, '🔁 Перебрать все найденные');
		var btnBuildCircSelected = E('button', {
			id: 'bcw-btn-build-circular',
			type: 'button',
			class: 'bcw-diag-btn',
			style: 'height: 32px; min-height: 32px; padding: 0 12px; font-size: 12px; display: none; border-color: rgba(97,175,239,0.5); color: #61afef;',
			title: 'Собрать Circular-связку из выбранных или лучших найденных стратегий',
			click: function() {
				if (selectedCircStrats.length >= 2) {
					openCircularBuilderModal(selectedCircStrats.slice(), true, currentTarget,
						'Сборка Circular-связки из ' + selectedCircStrats.length + ' выбранных вами стратегий в точном порядке. При применении выполняется живая проверка с автооткатом.');
					return;
				}
				var autoPicked = pickDiverseStrats(lastRenderedUniqueStrats, 3);
				if (autoPicked.length >= 2) {
					openCircularBuilderModal(autoPicked, true, currentTarget,
						'Автовыбор топ-' + autoPicked.length + ' найденных стратегий из разных семейств приёмов. Чтобы выбрать вручную — раскройте список и отметьте галочками 2–6 нужных карточек.');
				} else {
					expandStrategiesSpoiler();
					ui.addNotification(null, E('p', {}, 'Отметьте галочками от 2 до 6 стратегий для сборки Circular-связки.'), 'info');
				}
			}
		}, '🔄 Собрать Circular');
		var btnClearCircSelected = E('button', {
			type: 'button',
			class: 'bcw-diag-btn',
			style: 'height: 32px; min-height: 32px; padding: 0 9px; font-size: 12px; display: none;',
			title: 'Снять выделение со всех стратегий',
			click: function() {
				Object.keys(selectedCircCheckboxes).forEach(function(k) {
					(selectedCircCheckboxes[k] || []).forEach(function(cb) { cb.checked = false; });
				});
				selectedCircStrats = [];
				updateCircBuildBtn();
			}
		}, '✕');
		var batchBar = E('div', {
			style: 'display: none; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; padding: 12px 14px; background: var(--bcw-bg-card-sub); border: 1px solid var(--bcw-border-sub); border-radius: 10px;'
		}, [btnBatchApply, btnBuildCircSelected, btnClearCircSelected, btnBatchStop, batchInfoEl, batchWinnersEl, batchLogEl]);

		var applyAllPoller = null;
		function renderBatchToScanMonitor(st) {
			if (!st || !unifiedScanCard || !monitorCard) return;
			var hasData = !!(st.running || st.result || (st.log && String(st.log).trim()) || (Array.isArray(st.entries) && st.entries.length));
			if (!hasData) return;
			unifiedScanCard.style.display = '';
			monitorCard.style.display = 'block';
			if (scanLogWrapEl) scanLogWrapEl.style.display = '';
			if (btnCopyDiagOnError) btnCopyDiagOnError.style.display = 'none';
			if (lineParamsBoxEl) lineParamsBoxEl.style.display = 'none';
			if (progressTimerEl) progressTimerEl.textContent = '';

			var i = st.index || 0;
			var total = st.total || 0;
			var pct = 0;
			if (st.running || st.result === 'running') {
				pct = total > 0 ? Math.min(98, Math.max(5, Math.round(((Math.max(i - 1, 0) + 0.35) / total) * 100))) : 8;
				if (progressPhaseEl) {
					progressPhaseEl.textContent = 'Перебор стратегий (' + batchModeLabel(st.mode) + '): ' + i + '/' + total;
					progressPhaseEl.style.color = '#00d1b2';
				}
				if (progressBarEl) progressBarEl.style.background = 'linear-gradient(90deg, #3273dc, #00d1b2)';
				if (progressTextEl) progressTextEl.textContent = 'Проверяю ' + i + '/' + total + (st.best_stab ? (' · лидер ' + (st.best_fam || '') + ' ' + st.best_stab) : '');
				if (monitorSuccessAlertEl) monitorSuccessAlertEl.style.display = 'none';
				if (scanLogStateEl) { scanLogStateEl.textContent = '● идёт перебор'; scanLogStateEl.style.color = '#00d1b2'; }
			} else if (st.result === 'applied') {
				pct = 100;
				if (progressPhaseEl) { progressPhaseEl.textContent = 'Перебор завершён'; progressPhaseEl.style.color = '#23d160'; }
				if (progressBarEl) progressBarEl.style.background = '#23d160';
				if (progressTextEl) progressTextEl.textContent = st.message || 'Стратегия применена и проверена';
				if (monitorSuccessAlertEl) monitorSuccessAlertEl.style.display = 'block';
				if (scanLogStateEl) { scanLogStateEl.textContent = '✓ завершён'; scanLogStateEl.style.color = '#98c379'; }
			} else if (st.result === 'stopped') {
				pct = total > 0 ? Math.min(99, Math.round((i / total) * 100)) : 0;
				if (progressPhaseEl) { progressPhaseEl.textContent = 'Перебор остановлен'; progressPhaseEl.style.color = '#e5c07b'; }
				if (progressBarEl) progressBarEl.style.background = '#e5c07b';
				if (progressTextEl) progressTextEl.textContent = st.message || 'Перебор остановлен пользователем';
				if (monitorSuccessAlertEl) monitorSuccessAlertEl.style.display = 'none';
				if (scanLogStateEl) { scanLogStateEl.textContent = '⏹ остановлен'; scanLogStateEl.style.color = '#e5c07b'; }
			} else {
				pct = 100;
				if (progressPhaseEl) { progressPhaseEl.textContent = 'Перебор не дал замены'; progressPhaseEl.style.color = '#ff3860'; }
				if (progressBarEl) progressBarEl.style.background = '#ff3860';
				if (progressTextEl) progressTextEl.textContent = st.message || 'Ни одна стратегия не подтвердилась';
				if (monitorSuccessAlertEl) monitorSuccessAlertEl.style.display = 'none';
				if (scanLogStateEl) { scanLogStateEl.textContent = '✗ ошибка'; scanLogStateEl.style.color = '#ff3860'; }
			}
			if (progressBarEl) progressBarEl.style.width = pct + '%';
			if (progressPercentEl) progressPercentEl.textContent = pct + '%';

			if (scanLogPreEl && st.log && String(st.log).trim() !== '') {
				var nearBottom = (scanLogPreEl.scrollHeight - scanLogPreEl.scrollTop - scanLogPreEl.clientHeight) < 36;
				scanLogPreEl.textContent = String(st.log).trim();
				if (nearBottom || ((st.running || st.result === 'running') && scanLogPreEl.scrollTop === 0)) {
					scanLogPreEl.scrollTop = scanLogPreEl.scrollHeight;
				}
			}
		}

		function copyWinnerText(text, btn) {
			var prev = btn.textContent;
			function flash() {
				btn.textContent = '✓';
				setTimeout(function() { btn.textContent = prev; }, 1200);
			}
			if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
				navigator.clipboard.writeText(text).then(flash).catch(function() {});
				return;
			}
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.focus();
			ta.select();
			try { if (document.execCommand('copy')) flash(); } catch (e) {}
			document.body.removeChild(ta);
		}

		function parseStabOk(stabStr) {
			var m = String(stabStr || '').match(/^(\d+)/);
			return m ? (parseInt(m[1], 10) || 0) : 0;
		}

		function isFullBatchPass(e) {
			if (!e || e.status !== 'ok' || !e.args) return false;
			var m = String(e.stab || '').match(/^(\d+)\s*\/\s*(\d+)$/);
			if (m) {
				var okN = parseInt(m[1], 10) || 0;
				var totN = parseInt(m[2], 10) || 0;
				return totN > 0 && okN >= totN;
			}
			return true;
		}

		function renderBatchWinners(st) {
			if (!st || !batchWinnersEl) return;
			if (st.target && st.target !== currentTarget) {
				batchWinnersEl.style.display = 'none';
				return;
			}
			var entries = Array.isArray(st.entries) ? st.entries : [];
			var passed = entries.filter(isFullBatchPass);
			var unstableHidden = entries.filter(function(e) {
				return e && e.args && !isFullBatchPass(e) && (e.status === 'unstable' || parseStabOk(e.stab) > 0);
			}).length;
			if (!passed.length) {
				batchWinnersEl.style.display = 'none';
				return;
			}
			passed.sort(function(a, b) {
				var aOk = parseStabOk(a.stab);
				var bOk = parseStabOk(b.stab);
				if (aOk !== bOk) return bOk - aOk;
				var aMs = (a.ms && a.ms > 0) ? a.ms : 999999;
				var bMs = (b.ms && b.ms > 0) ? b.ms : 999999;
				if (aMs !== bMs) return aMs - bMs;
				return (a.idx || 0) - (b.idx || 0);
			});

			var targetForApply = st.target || currentTarget;
			var lockBtns = !!(st.running || batchApplyRunning);

			var btnBuildFromWinners = passed.length >= 2 ? E('button', {
				type: 'button',
				class: 'bcw-diag-btn bcw-diag-btn-primary',
				style: 'height: 30px; min-height: 30px; padding: 0 12px; font-size: 12px;',
				disabled: lockBtns ? 'disabled' : null,
				title: lockBtns ? 'Дождитесь окончания перебора' : 'Собрать Circular-связку из подтверждённых 3/3 победителей разных семейств',
				click: function() {
					var picked = pickDiverseStrats(passed, 3);
					openCircularBuilderModal(picked, true, targetForApply,
						'Сборка Circular-связки из лучших подтверждённых 3/3 кандидатов перебора (топ-' + picked.length + ' разных семейств). Все эти стратегии прошли полную живую проверку.');
				}
			}, '🔄 Собрать Circular из победителей') : null;

			while (batchWinnersEl.firstChild) batchWinnersEl.removeChild(batchWinnersEl.firstChild);
			batchWinnersEl.appendChild(E('div', {
				style: 'display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px;'
			}, [
				E('div', { style: 'display: flex; flex-direction: column; gap: 2px;' }, [
					E('div', { style: 'font-size: 13px; font-weight: 700; color: #3fb950;' },
						'🏆 Подтверждённые кандидаты перебора (' + passed.length + ' из ' + entries.length + ' · только 3/3)'),
					E('div', { style: 'font-size: 11.5px; color: var(--bcw-text-muted, #8b949e);' },
						(unstableHidden > 0 ? ('скрыто нестабильных (<3/3): ' + unstableHidden + ' · ') : '') +
						'отсортированы по скорости · отметьте галочками 2–6 для ручной Circular-связки')
				]),
				btnBuildFromWinners
			].filter(Boolean)));

			var listWrap = E('div', { style: 'display: flex; flex-direction: column; gap: 8px;' });

			passed.forEach(function(e, rank) {
				var statusBadge = E('span', {
					class: 'bcw-live-chip ok',
					style: 'font-weight: 700;'
				}, '✓ ' + (e.stab || '3/3'));

				var famBadge = E('span', {
					class: 'bcw-chip',
					style: 'background: rgba(97,175,239,0.12); color: #61afef; border-color: rgba(97,175,239,0.3); font-size: 11px; padding: 2px 8px;'
				}, e.fam || 'other');

				var speedText = (e.ms && e.ms > 0) ? (e.ms + ' мс') : '';
				var sizeText = (e.bytes && e.bytes >= 512) ? (Math.round(e.bytes / 102.4) / 10 + ' КБ') : '';
				var metricStr = [speedText, sizeText].filter(Boolean).join(' · ');

				var wChk = E('input', {
					type: 'checkbox',
					style: 'width: 15px; height: 15px; cursor: pointer; accent-color: #569df5; margin: 0;',
					title: 'Отметить для сборки Circular-связки',
					change: function() { toggleCircSelection(e.args, this.checked); }
				});
				registerCircCheckbox(e.args, wChk);

				var btnCopy = E('button', {
					type: 'button',
					class: 'bcw-diag-btn',
					style: 'height: 28px; min-height: 28px; padding: 0 9px; font-size: 12px;',
					title: 'Скопировать аргументы стратегии',
					click: function() { copyWinnerText(e.args, this); }
				}, '📋');

				var btnApply = E('button', {
					type: 'button',
					class: 'bcw-diag-btn bcw-diag-btn-primary',
					style: 'height: 28px; min-height: 28px; padding: 0 11px; font-size: 12px;',
					disabled: lockBtns ? 'disabled' : null,
					title: lockBtns ? 'Дождитесь окончания перебора' : 'Применить и проверить эту стратегию',
					click: function() { applyStrategyFromCard(e.args, this, targetForApply); }
				}, '⚡ Применить');

				listWrap.appendChild(E('div', {
					style: 'padding: 10px 12px; border-radius: 8px; background: var(--bcw-bg-card, #161b22); border: 1px solid ' + (rank === 0 ? 'rgba(63,185,80,0.45)' : 'var(--bcw-border-sub, rgba(255,255,255,0.1))') + ';'
				}, [
					E('div', { style: 'display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 7px;' }, [
						E('div', { style: 'display: flex; align-items: center; gap: 7px; flex-wrap: wrap;' }, [
							wChk,
							E('strong', { style: 'font-size: 12.5px; color: var(--bcw-text-title);' }, '#' + (rank + 1) + ' (шаг #' + (e.idx || '?') + ')'),
							rank === 0 ? E('span', { class: 'bcw-live-chip ok', style: 'font-weight: 700;' }, '★ лидер') : null,
							statusBadge,
							famBadge,
							metricStr ? E('span', { style: 'font-size: 11.5px; color: var(--bcw-text-muted, #abb2bf);' }, metricStr) : null
						].filter(Boolean)),
						E('div', { style: 'display: flex; align-items: center; gap: 6px;' }, [btnCopy, btnApply])
					]),
					E('div', {
						style: 'padding: 7px 10px; border-radius: 6px; background: var(--bcw-code-bg, #0c1016); border: 1px solid var(--bcw-code-border, rgba(255,255,255,0.06)); color: var(--bcw-code-color, #cfe0ff); font: 11.5px/1.45 var(--bcw-font-mono, ui-monospace, monospace); word-break: break-all; user-select: text;'
					}, e.args)
				]));
			});

			batchWinnersEl.appendChild(listWrap);
			batchWinnersEl.style.display = 'block';
			updateCircBuildBtn();
		}

		function renderBatchEntries(st) {
			if (!st) return;
			lastBatchStatus = st;
			renderBatchWinners(st);
			if (st.target && st.target !== currentTarget) {
				batchLogEl.style.display = 'none';
				return;
			}
			var entries = Array.isArray(st.entries) ? st.entries : [];
			var metaParts = [];
			if (st.mode === 'best') metaParts.push('режим: лучшая из N');
			else if (st.mode === 'circular') metaParts.push('режим: сборка Circular (топ-3 семейств)');
			if (st.skipped_banned > 0) metaParts.push('пропущено из бана: ' + st.skipped_banned);
			if (st.skipped_active > 0) metaParts.push('пропущена текущая');
			if (st.best_stab) metaParts.push('лидер: ' + (st.best_fam ? (st.best_fam + ' ') : '') + st.best_stab + (st.best_ms > 0 ? (' · ' + st.best_ms + ' мс') : ''));
			if (!entries.length && !metaParts.length) return;
			while (batchLogEl.firstChild) batchLogEl.removeChild(batchLogEl.firstChild);
			if (metaParts.length) {
				batchLogEl.appendChild(E('div', { style: 'color: #8b949e; margin-bottom: 4px; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 3px;' }, metaParts.join(' · ')));
			}
			entries.forEach(function(e) {
				var icon = '✗', color = '#f85149', badge = 'отказ';
				if (e.status === 'ok') {
					icon = '✓'; color = '#3fb950';
					badge = (e.stab || '3/3') + (e.ms > 0 ? (' · ' + e.ms + ' мс') : '');
				} else if (e.status === 'unstable') {
					icon = '◐'; color = '#e5c07b';
					badge = (e.stab || '?') + (e.ms > 0 ? (' · ' + e.ms + ' мс') : '');
				} else if (e.status === 'timeout') {
					icon = '⏱'; color = '#d29922';
					badge = e.note || 'таймаут';
				} else if (e.note) {
					badge = e.note;
				}
				batchLogEl.appendChild(E('div', {
					title: e.args || '',
					style: 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis;'
				}, [
					E('span', { style: 'color:' + color + '; font-weight:600;' }, icon + ' #' + (e.idx || '') + ' [' + (e.fam || 'other') + '] ' + badge),
					E('span', { style: 'color:#8b949e;' }, '  ' + truncArgs(e.args || '', 88))
				]));
			});
			batchLogEl.style.display = 'block';
			if (st.running) batchLogEl.scrollTop = batchLogEl.scrollHeight;
		}
		function updateBatchUI() {
			var count = uniqueStrategiesCount || 0;
			if (count > 0 && batchTargetSupported()) {
				batchBar.style.display = 'flex';
				btnBatchApply.style.display = '';
				btnBatchApply.textContent = '🔁 Перебрать все найденные (' + count + ')';
				updateCircBuildBtn();
				if (lastBatchStatus && lastBatchStatus.target && lastBatchStatus.target !== currentTarget) {
					batchWinnersEl.style.display = 'none';
					batchLogEl.style.display = 'none';
				} else if (lastBatchStatus && lastBatchStatus.target === currentTarget) {
					renderBatchEntries(lastBatchStatus);
				}
			} else {
				batchBar.style.display = 'none';
				btnBatchStop.style.display = 'none';
			}
		}

		function confirmBatchApply() {
			var count = uniqueStrategiesCount || 0;
			if (!count) return;
			var modeSelect = E('select', { class: 'cbi-input-select', style: 'width:100%;margin-top:8px;' }, [
				E('option', { value: 'fast', selected: 'selected' }, '⚡ До первой стабильной (3/3) — быстрее'),
				E('option', { value: 'best' }, '🏆 Лучшая по скорости (проверить все N и выбрать лидера)'),
				E('option', { value: 'circular' }, '🔄 Собрать Circular-связку из проверенных (топ-3 разных семейств)')
			]);
			var limitSelect = E('select', { class: 'cbi-input-select', style: 'width:100%;margin-top:8px;' }, [
				E('option', { value: '10', selected: 'selected' }, '10 кандидатов — быстрый перебор (~15–30 мин)'),
				E('option', { value: '20' }, '20 кандидатов — шире охват'),
				E('option', { value: String(count) }, 'все ' + count + ' — полный прогон')
			]);
			bcwShowModal('Перебрать найденные стратегии?', [
				E('p', { style: 'font-size: 13px; line-height: 1.5;' },
					'Для «' + batchTargetLabel() + '» найдено ' + count + ' вариантов. Кандидаты чередуются по разным семействам DPI (по 1 лучшему от каждого приёма), забаненные и текущая стратегия пропускаются.'),
				E('p', { style: 'font-size: 12px; color: #e5c07b; line-height: 1.5;' },
					'Служба перезапускается при каждой попытке (лимит 4 мин/кандидат, контроль стабильности 3/3). При остановке или провале возвращается исходный конфиг с рестартом службы.'),
				E('div', { style: 'font-size: 12px; font-weight: 600; margin-top: 8px;' }, 'Режим перебора:'),
				modeSelect,
				E('div', { style: 'font-size: 12px; font-weight: 600; margin-top: 8px;' }, 'Количество кандидатов:'),
				limitSelect
			], [
				E('button', { class: 'cbi-button cbi-button-action', click: function() { var lim = parseInt(limitSelect.value, 10) || 10; var md = modeSelect.value || 'fast'; ui.hideModal(); beginBatchApply(lim, md); } }, 'Начать перебор'),
				E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Отмена')
			]);
		}

		function beginBatchApply(limit, mode) {
			batchApplyRunning = true;
			applyServiceBadgeState(isServiceRunning);
			batchRunId = '';
			btnBatchApply.disabled = true;
			btnBatchStop.disabled = false;
			btnBatchStop.style.display = '';
			lastBatchStatus = null;
			batchWinnersEl.style.display = 'none';
			while (batchWinnersEl.firstChild) batchWinnersEl.removeChild(batchWinnersEl.firstChild);
			batchLogEl.style.display = 'none';
			while (batchLogEl.firstChild) batchLogEl.removeChild(batchLogEl.firstChild);
			batchInfoEl.textContent = '⏳ Запускаю перебор (' + batchModeLabel(mode) + ')…';
			if (unifiedScanCard && monitorCard && scanLogWrapEl && scanLogPreEl) {
				unifiedScanCard.style.display = '';
				monitorCard.style.display = 'block';
				scanLogWrapEl.style.display = '';
				if (monitorSuccessAlertEl) monitorSuccessAlertEl.style.display = 'none';
				if (btnCopyDiagOnError) btnCopyDiagOnError.style.display = 'none';
				if (lineParamsBoxEl) lineParamsBoxEl.style.display = 'none';
				if (progressPhaseEl) { progressPhaseEl.textContent = 'Перебор стратегий (' + batchModeLabel(mode) + ')'; progressPhaseEl.style.color = '#00d1b2'; }
				if (progressBarEl) { progressBarEl.style.background = 'linear-gradient(90deg, #3273dc, #00d1b2)'; progressBarEl.style.width = '5%'; }
				if (progressPercentEl) progressPercentEl.textContent = '5%';
				if (progressTextEl) progressTextEl.textContent = 'Подготовка списка кандидатов…';
				if (scanLogStateEl) { scanLogStateEl.textContent = '● идёт перебор'; scanLogStateEl.style.color = '#00d1b2'; }
				scanLogPreEl.textContent = 'Запуск перебора найденных стратегий…';
			}
			var batchArgs = ['apply_all_bg', '--target', currentTarget, '--mode', mode || 'fast'];
			if (limit > 0) batchArgs.push('--limit', String(limit));
			fs.exec(HELPER_BIN, batchArgs).then(function(res) {
				var out = parseHelperJson(res) || {};
				if (!out.success) {
					batchApplyRunning = false;
					applyServiceBadgeState(isServiceRunning);
					batchInfoEl.textContent = '✗ ' + (out.error || 'не удалось запустить перебор');
					if (scanLogStateEl) { scanLogStateEl.textContent = '✗ ошибка'; scanLogStateEl.style.color = '#ff3860'; }
					if (scanLogPreEl) scanLogPreEl.textContent = 'Ошибка запуска перебора: ' + (out.error || 'неизвестно');
					btnBatchApply.disabled = false;
					btnBatchStop.style.display = 'none';
					return;
				}
				batchRunId = out.id || '';
				pollBatchApply(0);
			}).catch(function() {
				batchApplyRunning = false;
				applyServiceBadgeState(isServiceRunning);
				batchInfoEl.textContent = '✗ ошибка вызова helper';
				btnBatchApply.disabled = false;
				btnBatchStop.style.display = 'none';
			});
		}

		function initBatchFromStatus(st) {
			if (!st || !st.running) return;
			if (!batchRunId && st.run_id) batchRunId = 'applyall_' + st.run_id;
			batchBar.style.display = 'flex';
			btnBatchApply.disabled = true;
			btnBatchStop.disabled = false;
			btnBatchStop.style.display = '';
			var i = st.index || 0, total = st.total || 0;
			batchInfoEl.textContent = '⏳ Перебор продолжается после перезагрузки: ' + i + '/' + total +
				(st.current ? (' · ' + truncArgs(st.current, 80)) : '');
			renderBatchEntries(st);
			renderBatchToScanMonitor(st);
			pollBatchApply(0);
		}

		function pollBatchApply(iter) {
			if (applyAllPoller) clearTimeout(applyAllPoller);
			applyAllPoller = setTimeout(function() {
				var stArgs = ['apply_all_status'];
				if (batchRunId) stArgs.push('--id', batchRunId);
				fs.exec(HELPER_BIN, stArgs).then(function(res) {
					var st = parseHelperJson(res) || {};
					renderBatchEntries(st);
					renderBatchToScanMonitor(st);
					if (st.running || st.result === 'running') {
						var i = st.index || 0, total = st.total || 0;
						batchInfoEl.textContent = '⏳ Проверяю ' + i + '/' + total +
							(st.best_stab ? (' · лидер ' + (st.best_fam || '') + ' ' + st.best_stab) : '') +
							(st.current ? (' · ' + truncArgs(st.current, 80)) : '');
						if (iter > 2400) {
							batchInfoEl.textContent = '⚠ Перебор идёт слишком долго — можно нажать «Остановить».';
							applyAllPoller = null;
							return;
						}
						pollBatchApply(iter + 1);
						return;
					}
					btnBatchStop.style.display = 'none';
					btnBatchApply.disabled = false;
					var done = st.result || '';
					if (done === 'applied') {
						batchInfoEl.textContent = '✓ ' + (st.message || 'стратегия применена и проверена');
						ui.addNotification(null, E('p', {}, '✓ Найдена работающая стратегия: ' + (st.message || '')), 'info');
					} else if (done === 'stopped') {
						batchInfoEl.textContent = '⏹ ' + (st.message || 'перебор остановлен');
					} else if (done === 'interrupted') {
						batchInfoEl.textContent = '⚠ ' + (st.message || 'перебор прерван');
					} else if (done === 'failed') {
						batchInfoEl.textContent = '⚠ ' + (st.message || 'ни одна стратегия не подтвердилась');
						ui.addNotification(null, E('p', {}, '⚠ Ни одна из найденных стратегий не подтвердилась — прежняя конфигурация сохранена.'), 'warning');
					} else {
						batchInfoEl.textContent = '— статус перебора: ' + (done || 'неизвестен');
					}
					applyAllPoller = null;
					batchApplyRunning = false;
					batchRunId = '';
					renderBatchEntries(st);
					applyServiceBadgeState(isServiceRunning);
					getDoctor().then(function(d) { doctorInfo = d; if (typeof renderRepairBanner === 'function') renderRepairBanner(); }).catch(function() {});
					setTimeout(function() {
						getZapretInfo().then(function(info) {
							if (!info) return;
							zapretInfo = info;
							updateSummaryBox();
							updateActiveStrategyDisplay();
							applyServiceBadgeState(info.zapret2_running === 'running');
							loadResultsForTarget(currentTarget);
						}).catch(function() {});
					}, 1500);
				}).catch(function() { pollBatchApply(iter + 1); });
			}, 2000);
		}

		function showRollbackModal() {
			bcwShowModal('↩ Откат конфигурации', [E('p', { class: 'spinning' }, 'Загружаю доступные точки отката…')]);
			fs.exec(HELPER_BIN, ['good_history']).then(function(res) {
				var d = parseHelperJson(res) || {};
				var entries = d.entries || [];
				var hasLast = d.has_last_good !== false;
				var lastStamp = '';
				if (d.last_good_ts && d.last_good_ts > 0) {
					var ldt = new Date(d.last_good_ts * 1000);
					lastStamp = ('0' + ldt.getDate()).slice(-2) + '.' + ('0' + (ldt.getMonth() + 1)).slice(-2) + ' ' +
						('0' + ldt.getHours()).slice(-2) + ':' + ('0' + ldt.getMinutes()).slice(-2);
				}
				var rows = [
					E('div', { style: 'display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 10px 12px; border: 1px solid rgba(97,175,239,0.4); background: rgba(97,175,239,0.08); border-radius: 6px; margin-bottom: 12px;' }, [
						E('div', { style: 'min-width: 0; flex: 1;' }, [
							E('div', { style: 'font-size: 13px; font-weight: bold; color: #e5e9f0;' },
								'Перед последним применением' + (lastStamp ? (' · ' + lastStamp) : '')),
							E('div', { style: 'font-size: 11.5px; color: #abb2bf; margin-top: 2px;' },
								hasLast
									? 'Автоснимок конфигурации прямо перед последней сменой стратегии (1 шаг назад).'
									: 'Снимок ещё не создан — появится после первого применения стратегии.')
						]),
						E('button', {
							class: 'cbi-button cbi-button-action',
							style: 'height: 29px; padding: 0 12px; font-size: 12px; white-space: nowrap;',
							disabled: !hasLast,
							click: function() {
								ui.hideModal();
								rollbackConfig();
							}
						}, '↩ Быстрый откат')
					]),
					E('div', { style: 'font-size: 12.5px; font-weight: bold; color: #abb2bf; margin: 4px 0 8px 0;' },
						'Проверенные конфигурации (до 10 последних)')
				];
				if (!entries.length) {
					rows.push(E('p', { style: 'font-size: 12.5px; color: #abb2bf; line-height: 1.5;' },
						'Пока пусто. Запись попадает сюда только после успешного применения и подтверждения трафика.'));
				}
				entries.forEach(function(e) {
					var dt = new Date((e.ts || 0) * 1000);
					var stamp = ('0' + dt.getDate()).slice(-2) + '.' + ('0' + (dt.getMonth() + 1)).slice(-2) + ' ' +
						('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2);
					var tgt = (PRESET_DEFS[e.target] && PRESET_DEFS[e.target].name) || e.target || '—';
					rows.push(E('div', { style: 'display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 8px 10px; border: 1px solid var(--bcw-border-sub); border-radius: 6px; margin-bottom: 6px;' }, [
						E('div', { style: 'min-width: 0; flex: 1;' }, [
							E('div', { style: 'font-size: 12px; color: #e5e9f0;' }, tgt + ' · ' + stamp +
								(e.bytes ? (' · ' + Math.round(e.bytes / 1024) + ' КБ') : '') +
								(e.http_code ? (' · HTTP ' + e.http_code) : '')),
							E('div', { style: 'font-family: monospace; font-size: 11px; color: #abb2bf; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, truncArgs(e.script, 120))
						]),
						E('button', {
							class: 'cbi-button cbi-button-action',
							style: 'height: 27px; padding: 0 10px; font-size: 11.5px; white-space: nowrap;',
							click: function() {
								fs.exec(HELPER_BIN, ['good_history_restore', e.id]).then(function(r2) {
									var ok = parseHelperJson(r2) || {};
									if (ok.ok) {
										ui.hideModal();
										ui.addNotification(null, E('p', {}, '↩ Конфигурация восстановлена. Служба перезапускается.'), 'info');
										setTimeout(function() { location.reload(); }, 2000);
									} else {
										ui.addNotification(null, E('p', {}, 'Не удалось восстановить: ' + (ok.error || 'ошибка')), 'danger');
									}
								}).catch(function() { ui.addNotification(null, E('p', {}, 'Ошибка восстановления конфигурации'), 'danger'); });
							}
						}, 'Вернуть')
					]));
				});
				ui.hideModal();
				bcwShowModal('↩ Откат конфигурации', rows, [
					E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')
				]);
			}).catch(function() { ui.hideModal(); ui.addNotification(null, E('p', {}, 'Не удалось загрузить точки отката'), 'danger'); });
		}

		function showCompareModal(args) {
			bcwShowModal('Сравнение с текущей стратегией', [E('p', { class: 'spinning' }, 'Собираю данные…')]);
			runLongHelper(['strategy_compare', '--target', currentTarget, '--args', args], 180).then(function(res) {
				if (res.cancelled) { ui.hideModal(); return; }
				var d = parseHelperJson(res) || {};
				if (!d.ok) { ui.hideModal(); ui.addNotification(null, E('p', {}, 'Не удалось собрать сравнение'), 'danger'); return; }
				var cur = d.current || {}, cand = d.candidate || {};
				function memRow(mem) {
					mem = mem || {};
					var parts = ['✓' + (mem.ok || 0) + ' / ✗' + (mem.fail || 0)];
					if (mem.ewma) parts.push(mem.ewma + ' мс');
					if (mem.best) parts.push(Math.round((mem.best || 0) / 1024) + ' КБ');
					return parts.join(' · ');
				}
				var last = cur.last_apply;
				var rows = [
					E('div', { style: 'font-weight: bold; color: #61afef; font-size: 13px; margin-bottom: 4px;' }, 'Что применяется сейчас'),
					E('pre', { style: 'max-height: 80px; overflow: auto; font-size: 11px; background: #0c1016; padding: 8px; border-radius: 6px; white-space: pre-wrap;' }, cur.script || '—'),
					E('div', { style: 'font-size: 12px; color: #c8ccd4; margin: 6px 0 14px; line-height: 1.5;' },
						'Память по этой стратегии: ' + memRow(cur.memory) +
						(last ? (' · последнее применение: ' + (last.all_ok ? '✓ подтверждено' : '✗ не подтверждено') + (last.http_code ? (' (HTTP ' + last.http_code + ')') : '')) : ' · ещё не применялась')),
					E('div', { style: 'font-weight: bold; color: #98c379; font-size: 13px; margin-bottom: 4px;' }, 'Кандидат из поиска'),
					E('pre', { style: 'max-height: 80px; overflow: auto; font-size: 11px; background: #0c1016; padding: 8px; border-radius: 6px; white-space: pre-wrap;' }, cand.args || '—'),
					E('div', { style: 'font-size: 12px; color: #c8ccd4; margin-top: 6px; line-height: 1.5;' },
						'Память по кандидату: ' + memRow(cand.memory) +
						((cand.memory && ((cand.memory.ok || 0) + (cand.memory.fail || 0)) > 0) ? '' : ' (ещё не применялся — данных пока нет)')),
					E('p', { style: 'font-size: 11.5px; color: #abb2bf; margin-top: 10px; line-height: 1.5;' },
						'Точные метрики кандидата (объём, стабильность) появятся после его применения — они записываются в историю проверенных конфигураций.')
				];
				ui.hideModal();
				bcwShowModal('Сравнение с текущей стратегией', rows, [
					E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')
				]);
			}).catch(function() { ui.hideModal(); ui.addNotification(null, E('p', {}, 'Ошибка сравнения'), 'danger'); });
		}
		var resultsCard = E('div', { id: 'bcw-results-card', class: 'bcw-card', style: 'display: none;' }, [
			resultsCardHeader,
			batchBar,
			strategiesListEl
		]);

		// Active Strategy in Zapret2 (Placed right below scanner controls/progress)
		// Старая карточка «что применяется сейчас» больше не нужна: она внутри Сканера.
		if (activeStratCard && activeStratCard.parentNode) activeStratCard.parentNode.removeChild(activeStratCard);
		// Список найденных стратегий обязан быть в документе. Раньше resultsCard
		// просто удаляли, и найденные профили некуда было выводить: счётчик
		// «найдено 44» был, а списка и кнопок «Применить» — нет.
		// ===== Класс ТСПУ провайдера (tspu_class) =====
		var tspuPollActive = false;
		var tspuStartTs = 0;
		var tspuDetailsEl = null;
		var tspuMetaPillEl = E('span', { class: 'bcw-live-chip', style: 'display:none;' }, '');
		var btnTspuRun = E('button', {
			type: 'button',
			id: 'bcw-tspu-run-btn',
			class: 'bcw-diag-btn',
			title: 'Активный прогон 34-стратегического каталога (~2 мин, приостановит службу на время проверки)',
			click: function() { startTspuClass(); }
		}, '🧬 Класс ТСПУ (34 теста)');
		var tspuBodyEl = E('div', { style: 'display: flex; flex-direction: column; gap: 12px;' }, [
			E('div', { class: 'bcw-diag-card-desc' }, 'Отчёт пока не сформирован. Нажмите «🧬 Класс ТСПУ (34 теста)», чтобы проверить реакцию сети на нарезку, фейки и фулинг.')
		]);
		var tspuCard = E('div', { id: 'bcw-tspu-card', style: 'display:none;' }, []);

		function fmtTspuResult(d) {
			if (!d || d.ok !== true) {
				return {
					ok: false,
					error: (d && d.error) || 'Классификация ещё не выполнялась',
					protos: [],
					notes: [],
					domain: (d && d.domain) || '',
					time: (d && d.time) || 0,
					catalog: (d && d.catalog) || 34,
					matched: (d && d.matched) || 0
				};
			}
			var protos = [];
			var allNotes = [];
			var seenNotes = {};
			function pushNote(n) {
				var s = String(n || '').trim();
				if (!s || seenNotes[s]) return;
				seenNotes[s] = true;
				allNotes.push(s);
			}
			['tls12', 'tls13'].forEach(function(key) {
				var p = d[key];
				if (!p) return;
				var label = (key === 'tls12') ? 'TLS 1.2' : 'TLS 1.3';
				var stableCount = Array.isArray(p.stable) ? p.stable.length : 0;
				protos.push({
					key: key,
					label: label,
					verdict: p.verdict || 'не определён',
					stableCount: stableCount,
					reco: p.reco || null,
					recoArgs: p.reco_args || null
				});
				if (Array.isArray(p.notes)) {
					p.notes.forEach(pushNote);
				}
			});
			if (Array.isArray(d.notes)) {
				d.notes.forEach(pushNote);
			}
			return {
				ok: true,
				error: null,
				protos: protos,
				notes: allNotes.slice(0, 8),
				domain: d.domain || '',
				time: Number(d.time) || 0,
				catalog: Number(d.catalog) || 34,
				matched: Number(d.matched) || 0
			};
		}

		function buildTspuDetailsHint() {
			return E('details', { style: 'margin-top: 2px;' }, [
				E('summary', { style: 'cursor: pointer; color: var(--bcw-text-muted); font-size: 12px; font-weight: 600;' }, '🎥 Видео тормозит, а сайт работает? Как проверить узел видеопотока'),
				E('div', { style: 'color: var(--bcw-text-muted); font-size: 12px; padding: 6px 0 0; line-height: 1.5;' },
					'Видео идёт с отдельных узлов *.googlevideo.com — ТСПУ часто фильтрует их жёстче сайта. ' +
					'Откройте видео → F12 → Network → в фильтр введите googlevideo → наведите на запрос videoplayback → ' +
					'скопируйте узел до /videoplayback (например, rr1---sn-xxxx.googlevideo.com) → запустите «Определить класс ТСПУ» с этим узлом. ' +
					'Красные ERR_CONNECTION_ABORTED на videoplayback — прямой признак, что узел нужно проверять отдельно.')
			]);
		}

		function renderTspuProgress(percent, phase) {
			if (tspuDetailsEl) tspuDetailsEl.setAttribute('open', 'open');
			var pct = Math.max(5, Math.min(98, Number(percent) || 15));
			var elapsed = tspuStartTs ? (' · ' + formatDuration(Date.now() - tspuStartTs)) : '';
			tspuMetaPillEl.className = 'bcw-live-chip warn';
			tspuMetaPillEl.textContent = '⏳ В процессе' + elapsed;
			tspuMetaPillEl.style.display = 'inline-flex';
			tspuBodyEl.innerHTML = '';
			tspuBodyEl.appendChild(E('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12.5px;color:var(--bcw-text-title);font-weight:600;' }, [
				E('span', {}, '⏳ ' + (phase || 'Классификация ТСПУ...')),
				E('span', { style: 'color:var(--bcw-accent);' }, pct + '%' + elapsed)
			]));
			tspuBodyEl.appendChild(E('div', { class: 'bcw-progressbar-track', style: 'margin:0;' }, [
				E('div', { class: 'bcw-progressbar-fill', style: 'width:' + pct + '%;' })
			]));
		}

		function loadTspuReport() {
			return fs.exec(HELPER_BIN, ['tspu_class_report']).then(function(res) {
				var d = null;
				try { d = JSON.parse(res.stdout); } catch (e) {}
				var r = fmtTspuResult(d);
				tspuBodyEl.innerHTML = '';
				if (!r.ok) {
					tspuMetaPillEl.style.display = 'none';
					if (r.error && !/не выполнялась/i.test(r.error)) {
						tspuBodyEl.appendChild(E('div', { style: 'color: var(--bcw-danger); font-size: 12.5px;' }, '⚠ ' + r.error));
					} else {
						tspuBodyEl.appendChild(E('div', { class: 'bcw-diag-card-desc' }, 'Отчёт пока не сформирован. Нажмите «🧬 Класс ТСПУ (34 теста)», чтобы проверить реакцию сети на нарезку, фейки и фулинг.'));
					}
					return;
				}
				if (tspuDetailsEl) tspuDetailsEl.setAttribute('open', 'open');
				var timeStr = '';
				if (r.time > 0) {
					try {
						var dt = new Date(r.time * 1000);
						timeStr = ('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2) + ' ' + ('0' + dt.getDate()).slice(-2) + '.' + ('0' + (dt.getMonth() + 1)).slice(-2);
					} catch (e) {}
				}
				tspuMetaPillEl.className = 'bcw-live-chip ok';
				tspuMetaPillEl.textContent = (r.domain || '—') + (timeStr ? (' · ' + timeStr) : '') + ' · каталог ' + r.catalog;
				tspuMetaPillEl.style.display = 'inline-flex';

				if (r.protos.length) {
					var protoGrid = E('div', { class: 'bcw-tspu-proto-grid' });
					r.protos.forEach(function(p) {
						var passChip = E('span', { class: 'bcw-live-chip ' + (p.stableCount > 0 ? 'ok' : 'warn') }, p.stableCount + '/' + r.catalog);
						var boxChildren = [
							E('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;' }, [
								E('strong', { style: 'font-size:13px;color:var(--bcw-text-title);' }, p.label),
								passChip
							]),
							E('div', { style: 'color:var(--bcw-text-main);font-size:12.5px;line-height:1.45;' }, p.verdict)
						];
						if (p.recoArgs) {
							var copyBtn = E('button', {
								type: 'button',
								class: 'bcw-diag-btn',
								style: 'height:32px;min-height:32px;padding:0 10px;flex-shrink:0;',
								title: 'Скопировать рекомендованную стратегию',
								click: function() { copyWinnerText(p.recoArgs, this); }
							}, '📋');
							boxChildren.push(E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);font-weight:600;' }, 'Рекомендация' + (p.reco ? (' (строка #' + p.reco + ')') : '') + ':'));
							boxChildren.push(E('div', { style: 'display:flex;align-items:stretch;gap:6px;' }, [
								E('div', { class: 'bcw-code-box', style: 'font-size:11px;padding:7px 9px;margin:0;flex:1 1 auto;' }, p.recoArgs),
								copyBtn
							]));
						}
						protoGrid.appendChild(E('div', { class: 'bcw-tspu-proto-box' }, boxChildren));
					});
					tspuBodyEl.appendChild(protoGrid);
				}

				if (r.notes.length) {
					var ul = E('ul', { style: 'margin:6px 0 0 18px;padding:0;display:flex;flex-direction:column;gap:3px;' });
					r.notes.forEach(function(n) { ul.appendChild(E('li', {}, n)); });
					tspuBodyEl.appendChild(E('div', { class: 'bcw-tspu-notes' }, [
						E('div', { style: 'font-weight:700;color:var(--bcw-text-title);font-size:12.5px;' }, '💡 Наблюдения классификатора'),
						ul
					]));
				}
			}).catch(function() { if (!loadTspuReport._retried) { loadTspuReport._retried = true; setTimeout(loadTspuReport, 2500); } });
		}

		function pollTspuClass(domainLabel) {
			if (tspuPollActive) return Promise.resolve(null);
			tspuPollActive = true;
			btnTspuRun.disabled = true;
			btnTspuRun.textContent = '⏳ Классификация…';
			return new Promise(function(resolve) {
				var tries = 0;
				function step() {
					fs.exec(HELPER_BIN, ['tspu_class_status']).then(function(r) {
						var st = null;
						try { st = JSON.parse(r.stdout); } catch (e) {}
						if (!st || st.state === 'running') {
							tries++;
							if (tries > 200) {
								tspuPollActive = false;
								btnTspuRun.disabled = false;
								btnTspuRun.textContent = '🧬 Класс ТСПУ (34 теста)';
								tspuBodyEl.innerHTML = '';
								tspuBodyEl.appendChild(E('div', { style: 'color:var(--bcw-warn);font-size:12.5px;' }, '⚠ Превышено время ожидания классификации.'));
								resolve(null);
								return;
							}
							renderTspuProgress(st && st.percent, (st && st.phase) ? st.phase : ('Классификация ТСПУ: ' + (domainLabel || '')));
							setTimeout(step, 2500);
						} else {
							tspuPollActive = false;
							btnTspuRun.disabled = false;
							btnTspuRun.textContent = '🧬 Класс ТСПУ (34 теста)';
							if (st.state === 'error') {
								tspuMetaPillEl.className = 'bcw-live-chip err';
								tspuMetaPillEl.textContent = '✗ Ошибка';
								tspuMetaPillEl.style.display = 'inline-flex';
								tspuBodyEl.innerHTML = '';
								tspuBodyEl.appendChild(E('div', { style: 'color:var(--bcw-danger);font-size:12.5px;font-weight:600;' }, '✗ ' + (st.phase || 'Ошибка классификации ТСПУ')));
							} else {
								loadTspuReport();
								try { if (typeof refreshLiveHealth === 'function') refreshLiveHealth(); } catch (e) {}
							}
							resolve(st);
						}
					}).catch(function() {
						tries++;
						if (tries > 200) {
							tspuPollActive = false;
							btnTspuRun.disabled = false;
							btnTspuRun.textContent = '🧬 Класс ТСПУ (34 теста)';
							resolve(null);
							return;
						}
						setTimeout(step, 2500);
					});
				}
				step();
			});
		}

		function initTspuCard() {
			return fs.exec(HELPER_BIN, ['tspu_class_status']).then(function(r) {
				var st = null;
				try { st = JSON.parse(r.stdout); } catch (e) {}
				if (st && st.state === 'running') {
					tspuStartTs = Date.now();
					renderTspuProgress(st.percent, st.phase);
					pollTspuClass('');
				} else {
					loadTspuReport();
				}
			}).catch(function() { loadTspuReport(); });
		}

		function startTspuClass() {
			if (tspuPollActive) {
				ui.addNotification(null, E('p', {}, '⏳ Классификация ТСПУ уже выполняется'), 'info');
				return;
			}
			var defDom = (PRESET_DEFS[currentTarget] && PRESET_DEFS[currentTarget].domain) || 'www.youtube.com';
			var domInput = E('input', {
				type: 'text',
				class: 'cbi-input-text',
				value: defDom,
				placeholder: 'www.youtube.com',
				style: 'width:100%;margin-top:6px;'
			});
			var errEl = E('div', { style: 'color:var(--bcw-danger);font-size:12px;margin-top:6px;display:none;' }, '');
			var pillsRow = E('div', { class: 'bcw-pill-row', style: 'margin-top:8px;' });
			['www.youtube.com', 'www.instagram.com', 'discord.com'].forEach(function(sample) {
				pillsRow.appendChild(E('button', {
					type: 'button',
					class: 'bcw-filter-pill',
					click: function() { domInput.value = sample; errEl.style.display = 'none'; }
				}, sample));
			});
			bcwShowModal('🧬 Определить класс ТСПУ', [
				E('div', { style: 'font-size:13px;color:var(--bcw-text-main);line-height:1.5;' },
					'Введите домен для прогона 34 диагностических стратегий. Прогон занимает 1–3 минуты; служба Zapret2Wizard автоматически остановится на время проверки и поднимется сразу после неё.'),
				domInput,
				pillsRow,
				errEl
			], [
				E('button', {
					type: 'button',
					class: 'cbi-button cbi-button-apply',
					click: function() {
						var dom = String(domInput.value || '').trim();
						if (!dom || !/^[A-Za-z0-9.-]+$/.test(dom)) {
							errEl.textContent = '✗ Некорректный домен';
							errEl.style.display = 'block';
							return;
						}
						ui.hideModal();
						tspuStartTs = Date.now();
						btnTspuRun.disabled = true;
						btnTspuRun.textContent = '⏳ Классификация…';
						renderTspuProgress(5, 'Останавливаю службу и запускаю классификацию: ' + dom);
						fs.exec(HELPER_BIN, ['tspu_class', dom, 'bg']).then(function(res) {
							var started = parseHelperJson(res) || {};
							if (!started.ok && !(started.error && /уже/i.test(started.error))) {
								btnTspuRun.disabled = false;
								btnTspuRun.textContent = '🧬 Определить класс ТСПУ';
								ui.addNotification(null, E('p', {}, '✗ ' + (started.error || 'не удалось запустить')), 'danger');
								loadTspuReport();
								return;
							}
							pollTspuClass(dom);
						}, function() {
							pollTspuClass(dom);
						});
					}
				}, 'Запустить'),
				E('button', { type: 'button', class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Отмена')
			]);
			try { domInput.focus(); domInput.select(); } catch (e) {}
		}

		if (resultsCard) {
			if (resultsCard.parentNode) resultsCard.parentNode.removeChild(resultsCard);
			// Список стратегий — во всю ширину под блоком сканера: внутри узкой
			// правой колонки (380px) карточки с аргументами нечитаемы.
			resultsCard.style.marginTop = '4px';
			resultsCard.style.width = '100%';
			mainLayout.appendChild(resultsCard);
		}

		// Live Logs and Diagnostics Monitor Card
		var consoleLogEl = E('pre', {
			class: 'bcw-code-box',
			style: 'height: 230px; font-size: 12px; line-height: 1.45;'
		}, logsData.scanner_log || 'Ожидание запуска сканера...');

		var chkAutoScroll = E('input', {
			type: 'checkbox',
			checked: autoLogScroll,
			style: 'cursor: pointer;',
			change: function(e) { autoLogScroll = e.target.checked; }
		});

		var logTabButtons = {};
		var logTabs = [
			{ id: 'scanner', title: '⚡ Лог Zapret2Wizard' },
			{ id: 'zapret2', title: '🛡️ Системный лог Zapret2' },
			{ id: 'daemons', title: '⚙️ Демоны nfqws2' }
		];

		var logTabsBar = E('div', { class: 'bcw-log-tabs' });
		logTabs.forEach(function(tb) {
			var btn = E('button', {
				class: 'bcw-log-tab-btn' + (activeLogTab === tb.id ? ' active' : ''),
				click: function() { switchLogTab(tb.id); }
			}, tb.title);
			logTabButtons[tb.id] = btn;
			logTabsBar.appendChild(btn);
		});

		var logCard = E('div', { class: 'bcw-card' }, [
			E('div', { class: 'bcw-card-header' }, [
				E('h3', { class: 'bcw-card-title' }, '📋 Мониторинг и логи службы'),
				E('div', { class: 'bcw-log-controls', style: 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center;' }, [
					E('label', { style: 'font-size: 12px; display: flex; align-items: center; gap: 4px; cursor: pointer;' }, [
						chkAutoScroll,
						E('span', {}, 'Автоскролл')
					]),
					E('button', {
						class: 'bcw-btn-sm cbi-button cbi-button-neutral',
						style: 'height: 32px; padding: 0 12px; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; gap: 4px;',
						click: function() { refreshLogs(); }
					}, '🔄 Обновить'),
					E('button', {
						class: 'bcw-btn-sm cbi-button cbi-button-reset',
						style: 'height: 32px; padding: 0 12px; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; gap: 4px;',
						click: function() {
							var clearLogView = function() {
								consoleLogEl.textContent = '';
								consoleLogEl.removeAttribute('data-raw');
							};
							fs.exec(HELPER_BIN, ['clear_logs']).then(clearLogView).catch(clearLogView);
						}
					}, '🗑 Очистить'),
					E('button', {
						class: 'bcw-btn-sm cbi-button cbi-button-action bcw-btn-diag-copy-header',
						style: 'height: 32px; padding: 0 12px; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; gap: 4px; background: #3273dc; color: #fff; border-color: #3273dc; font-weight: 600;',
						click: function() { copyDiagnosticReport(); }
					}, '📋 Скопировать диагностический отчёт')
				])
			]),
			logTabsBar,
			E('div', { style: 'margin-top: 10px;' }, [
				E('input', {
					class: 'cbi-input-text',
					type: 'text',
					placeholder: 'Фильтр по тексту лога…',
					style: 'width: 100%; margin-bottom: 8px;',
					input: function() { applyLogFilter(); }
				}),
				consoleLogEl
			])
		]);
		mainLayout.appendChild(logCard);

		var logFilterEl = logCard.querySelector('input[placeholder^="Фильтр"]');
		function applyLogFilter() {
			var raw = consoleLogEl.getAttribute('data-raw');
			if (raw === null) { raw = consoleLogEl.textContent; consoleLogEl.setAttribute('data-raw', raw); }
			var q = (logFilterEl && logFilterEl.value || '').trim().toLowerCase();
			if (!q) { consoleLogEl.textContent = raw; return; }
			consoleLogEl.textContent = raw.split('\n').filter(function(line) {
				return line.toLowerCase().indexOf(q) !== -1;
			}).join('\n');
		}
		// Основные вкладки страницы: собираются из уже готовых карточек,
		// чтобы не переписывать логику их построения.
		var MAIN_TAB_KEY = 'bcw_main_tab';

		var compactSummaryEl = null;
		var historyFilterKind = 'all';
		var historyFilterBar = E('div', { class: 'bcw-pill-row', style: 'margin:0 0 10px;' });
		function renderHistoryFilterBar() {
			historyFilterBar.innerHTML = '';
			[
				['all', 'Все события'],
				['autopilot', '🤖 Автопилот и сторож'],
				['scan', '🔍 Поиск стратегий'],
				['apply', '⚡ Применения']
			].forEach(function(pair) {
				historyFilterBar.appendChild(E('button', {
					type: 'button',
					class: 'bcw-filter-pill' + (historyFilterKind === pair[0] ? ' active' : ''),
					click: function() { historyFilterKind = pair[0]; renderHistoryFilterBar(); rebuildHistory(); }
				}, pair[1]));
			});
		}
		var historyListEl = E('div', { class: 'bcw-history' });
		var historyCard = E('div', { class: 'bcw-card' }, [
			E('div', { class: 'bcw-card-header' }, [
				E('h3', { class: 'bcw-card-title' }, '📜 Лента событий и автопилота'),
				E('div', { style: 'display:flex; gap:8px; align-items:center;' }, [
					E('span', { class: 'bcw-live-chip' }, 'последние 60 событий'),
					E('button', {
						type: 'button',
						class: 'bcw-diag-btn',
						style: 'height:30px;min-height:30px;padding:0 11px;font-size:12px;',
						click: function() {
							var btn = this;
							btn.disabled = true;
							getMetrics().then(function(m) {
								metricsData = m;
								rebuildHistory();
								btn.disabled = false;
							});
						}
					}, '🔄 Обновить')
				])
			]),
			historyFilterBar,
			historyListEl
		]);
		renderHistoryFilterBar();

		function rebuildHistory() {
			if (!historyListEl) return;
			var names = { youtube: 'YouTube', discord: 'Discord', instagram: 'Instagram', x: 'X (Twitter)', twitch: 'Twitch', general: 'Общие сайты', youtubei: 'YouTube API' };
			if (typeof PRESET_DEFS !== 'undefined') {
				Object.keys(PRESET_DEFS).forEach(function(k) {
					if (PRESET_DEFS[k] && PRESET_DEFS[k].name) names[k] = PRESET_DEFS[k].name;
				});
			}
			historyListEl.innerHTML = '';
			var rawItems = (metricsData.history || []);
			var items = rawItems.filter(function(ev) {
				if (historyFilterKind === 'all') return true;
				var k = ev.type || '';
				if (historyFilterKind === 'autopilot') return k === 'autopilot' || k === 'canary' || k === 'repair_now';
				if (historyFilterKind === 'scan') return k.indexOf('scan') === 0 || k === 'tspu_class' || k === 'test';
				if (historyFilterKind === 'apply') return k === 'apply' || k === 'toggle';
				return true;
			});
			if (!items.length) {
				historyListEl.appendChild(E('div', { class: 'bcw-history-empty' }, 'Событий в этой категории пока нет.'));
				return;
			}
			items.forEach(function(ev) {
				var d = new Date((ev.t || 0) * 1000);
				var hh = ('0' + d.getHours()).slice(-2);
				var mm = ('0' + d.getMinutes()).slice(-2);
				var kind = ev.type || 'event';
				var icon = kind === 'test' ? '✓' : (kind === 'apply' ? '⚡' : (kind === 'autopilot' || kind === 'repair_now' ? '🤖' : (kind === 'scan_done' ? '🏁' : (kind === 'canary' ? '🛡️' : '🔍'))));
				var cls = (kind === 'test' || kind === 'scan_done' || kind === 'repair_now') ? 'ok' : 'info';
				historyListEl.appendChild(E('div', { class: 'bcw-history-row' }, [
					E('div', { class: 'bcw-history-time' }, hh + ':' + mm),
					E('div', { class: 'bcw-history-icon ' + cls }, icon),
					E('div', { class: 'bcw-history-text' }, (names[ev.target] ? names[ev.target] + ' — ' : '') + (ev.text || kind))
				]));
			});
		}
		rebuildHistory();

		// Объявлено ДО mainTabDefs: buildMemoryPanel() ниже присваивает сюда
		// функцию обновления. Раньше `var memoryPanelRefresh = null` шёл
		// ПОСЛЕ сборки панели и обнулял её — панель «Память стратегий» не
		// обновлялась при переключении вкладки и после эволюции.
		var memoryPanelRefresh = null;
		var lastEvoRunning = false;
		var evoConfirm = false;
		var evoSuggestionShown = false;
		var evoStartBtn = null;
		var evoStopBtn = null;
		var evoMemoryFilter = 'all';
		var refreshEvoTargets = null;

		var mainTabDefs = [
			{ id: 'scan', label: '🎛 Пульт и Сканер', nodes: [targetSectionCard, unifiedScanCard] },
			{ id: 'evolve', label: '🧬 Эволюция', nodes: [buildEvolutionPanel(), buildMemoryPanel()] },
			{ id: 'hostlists', label: '📋 Списки доменов', nodes: [] },
			{ id: 'history', label: '📜 Журнал', nodes: [historyCard, logCard] },
			{ id: 'diagnostics', label: '🩺 Диагностика и Система', nodes: [] }
		];

		var mainTabBar = E('div', { class: 'bcw-main-tabs' });
		var mainTabPanels = {};

		mainTabDefs.forEach(function(def) {
			var panel = E('div', {
				class: 'bcw-main-panel',
				'data-tab': def.id,
				style: 'display: none;'
			});
			def.nodes.forEach(function(node) {
				if (!node) return;
				if (node.parentNode) node.parentNode.removeChild(node);
				panel.appendChild(node);
			});
			mainTabPanels[def.id] = panel;
		});

		// «Пульт»: две колонки — слева список сервисов и моих пресетов, справа контекст + сканер.
		var scanPanel = mainTabPanels['scan'];
		if (scanPanel && scanPanel.children.length >= 2) {
			var consoleGrid = E('div', { class: 'bcw-console-grid' });
			var dashLeft = E('div', {});
			var dashRight = E('div', { style: 'display:flex;flex-direction:column;gap:14px;min-width:0;' });
			var cards = Array.prototype.slice.call(scanPanel.children);
			while (scanPanel.firstChild) scanPanel.removeChild(scanPanel.firstChild);
			if (cards[0]) dashLeft.appendChild(cards[0]);
			if (typeof workspaceCard !== 'undefined' && workspaceCard) {
				if (workspaceCard.parentNode) workspaceCard.parentNode.removeChild(workspaceCard);
				dashRight.appendChild(workspaceCard);
			}
			if (typeof quickActionsBar !== 'undefined' && quickActionsBar) {
				if (quickActionsBar.parentNode) quickActionsBar.parentNode.removeChild(quickActionsBar);
				dashRight.appendChild(quickActionsBar);
			}
			if (cards[1]) {
				cards[1].style.display = 'block';
				dashRight.appendChild(cards[1]);
			}
			consoleGrid.appendChild(dashLeft);
			consoleGrid.appendChild(dashRight);
			scanPanel.appendChild(consoleGrid);
			if (typeof resultsCard !== 'undefined' && resultsCard) {
				if (resultsCard.parentNode) resultsCard.parentNode.removeChild(resultsCard);
				scanPanel.appendChild(resultsCard);
			}
		}

// -------- Вкладка «Эволюция»: запуск, история поколений, топ геномов --------
		// Кэш доменов и баны (L1/L2): активные привязки доменов и быстрый сброс банов.
		function buildMemoryPanel() {
			var root = E('div', { class: 'bcw-card', style: 'padding: 0; margin-top: 14px; overflow: hidden;' });
			var memBadge = E('span', { class: 'bcw-live-chip' }, 'загрузка…');
			var stats = E('div', { style: 'font-size: 12px; color: var(--bcw-text-muted);' }, 'Загрузка...');
			var list = E('div', { style: 'display: flex; flex-direction: column; gap: 6px;' });
			var bansBox = E('div', { style: 'margin-top: 8px;' });
			var refreshBtn = E('button', { type: 'button', class: 'bcw-diag-btn', style: 'height: 30px; min-height: 30px; font-size: 12px;' }, '🔄 Обновить');
			var unbanBtn = E('button', { type: 'button', class: 'bcw-diag-btn', style: 'height: 30px; min-height: 30px; font-size: 12px; display: none;' }, '🧹 Сбросить баны');
			var clearBtn = E('button', { type: 'button', class: 'bcw-diag-btn bcw-diag-btn-danger', style: 'height: 30px; min-height: 30px; font-size: 12px;' }, '🗑 Очистить кэш');
			var updatedEl = E('div', { style: 'font-size: 11px; color: var(--bcw-good);' }, '');

			function doUnbanAll(btn) {
				if (btn) btn.disabled = true;
				fs.exec(HELPER_BIN, ['memory_unban_all']).then(function(res) {
					var out = null;
					try { out = JSON.parse(String((res && res.stdout) || '{}')); } catch (e) {}
					if (out && out.ok) {
						ui.addNotification(null, E('p', {}, '🧹 Сброшено банов: ' + (out.cleared || 0) + ' — при следующем подборе эти стратегии снова будут проверяться'), 'info');
					} else {
						ui.addNotification(null, E('p', {}, 'Не удалось сбросить баны'), 'warning');
					}
					load();
				}).catch(function() {
					ui.addNotification(null, E('p', {}, 'Не удалось сбросить баны'), 'danger');
				}).then(function() {
					if (btn) btn.disabled = false;
				});
			}

			function renderBansSummary(nb) {
				bansBox.innerHTML = '';
				if (!nb) return;
				var inlineUnban = E('button', {
					type: 'button',
					class: 'bcw-diag-btn',
					style: 'height: 28px; min-height: 28px; font-size: 11.5px; white-space: nowrap;',
					click: function() { doUnbanAll(inlineUnban); }
				}, '🧹 Сбросить баны (' + nb + ')');
				bansBox.appendChild(E('div', {
					style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border:1px solid var(--bcw-border-sub);border-radius:8px;background:var(--bcw-bg-card);'
				}, [
					E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);line-height:1.45;' },
						'⛔ Временных банов неудачных вариантов: ' + nb + ' (автоочистка через 7 суток). Если провайдер сменил правила — сбросьте баны, чтобы перепроверить их снова.'),
					inlineUnban
				]));
			}

			function render(d) {
				d = d || {};
				var domains = d.domains || {};
				var subnets = d.subnets || {};
				var banned = d.banned || {};
				var keys = Object.keys(domains);
				var nb = 0; Object.keys(banned).forEach(function(k) { nb += (banned[k] || []).length; });
				stats.textContent = 'Активных доменов в кэше: ' + keys.length + ' · подсетей: ' + Object.keys(subnets).length + ' · банов: ' + nb + ' · TTL 7 суток';
				memBadge.textContent = 'доменов: ' + keys.length + (nb ? (' · банов: ' + nb) : '');
				memBadge.className = 'bcw-live-chip' + (keys.length ? ' ok' : '');
				unbanBtn.style.display = nb > 0 ? '' : 'none';
				list.innerHTML = '';
				if (!keys.length) {
					list.appendChild(E('div', { style: 'font-size: 12.5px; color: var(--bcw-text-muted);' }, 'Кэш доменов пуст: записи появятся после успешного применения стратегий.'));
					renderBansSummary(nb);
					return;
				}
				keys.sort();
				keys.slice(0, 80).forEach(function(dom) {
					var e = domains[dom] || {};
					var bad = (banned[dom] || []).length;
					var ok = !!e.verified;
					var rec = String(e.recipe || '');
					if (rec.length > 90) rec = rec.slice(0, 90) + '…';
					var btn = E('button', { type: 'button', class: 'bcw-btn-secondary', style: 'height: 26px; font-size: 11.5px; white-space: nowrap;' }, 'Забыть');
					btn.addEventListener('click', function() {
						btn.disabled = true;
						fs.exec(HELPER_BIN, ['memory_forget', dom]).then(function(res) {
							var ok = false;
							try { var out = JSON.parse(String((res && res.stdout) || '{}')); ok = !!(out && out.ok); } catch (e) {}
							if (!ok) { ui.addNotification(null, E('p', {}, 'Не удалось забыть ' + dom), 'warning'); btn.disabled = false; return; }
							load();
						}).catch(function() { ui.addNotification(null, E('p', {}, 'Не удалось забыть ' + dom), 'danger'); btn.disabled = false; });
					});
					list.appendChild(E('div', { style: 'display: grid; grid-template-columns: minmax(0,1fr) 110px 90px; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--bcw-border-sub); border-radius: 6px;' }, [
						E('div', {}, [
							E('div', { style: 'font-weight: 600; font-size: 12.5px;' }, dom),
							E('div', { style: 'font-family: monospace; font-size: 11px; color: #98c379; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;', title: String(e.recipe || '') }, rec || '—')
						]),
						E('div', { style: 'font-size: 11px; text-align: right; color: ' + (ok ? '#98c379' : '#e5c07b') + ';' }, (ok ? '✓ проверена' : '⚠ переобучение') + (bad ? ' · бан ' + bad : '')),
						btn
					]));
				});
				renderBansSummary(nb);
			}

			function load() {
				refreshBtn.disabled = true;
				refreshBtn.classList.add('bcw-busy');
				updatedEl.textContent = '⏳ обновляю…';
				fs.exec(HELPER_BIN, ['memory_dump']).then(function(res) {
					var d = null;
					try { d = JSON.parse((res && res.stdout) ? String(res.stdout).trim() : '{}'); } catch (e) {}
					if (!d) { stats.textContent = 'Не удалось разобрать ответ памяти'; updatedEl.textContent = '✗ ошибка'; return; }
					render(d);
					var t = new Date();
					var hh = ('0' + t.getHours()).slice(-2), mm = ('0' + t.getMinutes()).slice(-2), ss = ('0' + t.getSeconds()).slice(-2);
					updatedEl.textContent = '✔ обновлено ' + hh + ':' + mm + ':' + ss;
				}).catch(function() {
					stats.textContent = 'Не удалось прочитать память';
					updatedEl.textContent = '✗ ошибка';
				}).then(function() {
					refreshBtn.disabled = false;
					refreshBtn.classList.remove('bcw-busy');
				});
			}
			refreshBtn.addEventListener('click', function(e) { if (e && e.preventDefault) e.preventDefault(); if (e && e.stopPropagation) e.stopPropagation(); load(); });
			unbanBtn.addEventListener('click', function(e) { if (e && e.preventDefault) e.preventDefault(); if (e && e.stopPropagation) e.stopPropagation(); doUnbanAll(unbanBtn); });
			clearBtn.addEventListener('click', function(e) {
				if (e && e.preventDefault) e.preventDefault();
				if (e && e.stopPropagation) e.stopPropagation();
				if (!confirm('Очистить кэш доменов и баны (L1/L2)?\n\nБудут удалены привязки доменов, подсетей и временные баны. База проверенных стратегий провайдера не затрагивается.')) return;
				clearBtn.disabled = true;
				fs.exec(HELPER_BIN, ['memory_clear']).then(function(res) {
					var ok = true;
					try { var out = JSON.parse(String((res && res.stdout) || '{}')); ok = !!(out && out.ok); } catch (e) {}
					if (ok) ui.addNotification(null, E('p', {}, '🧹 Кэш доменов и баны очищены'), 'info');
					else ui.addNotification(null, E('p', {}, 'Не удалось очистить кэш'), 'warning');
					load();
				}).catch(function() {
					ui.addNotification(null, E('p', {}, 'Не удалось очистить кэш'), 'danger');
				}).then(function() { clearBtn.disabled = false; });
			});
			memoryPanelRefresh = load;
			var memSpoiler = E('details', { id: 'bcw-mem-spoiler', class: 'bcw-evo-spoiler', style: 'margin:0;border:0;border-radius:0;background:transparent;' }, [
				E('summary', {}, [
					E('span', { class: 'bcw-evo-spoiler-title' }, [
						E('span', {}, '⚙ Кэш доменов и баны (L1/L2)'),
						memBadge
					]),
					E('div', { style: 'display:flex;gap:8px;align-items:center;' }, [refreshBtn, unbanBtn, clearBtn])
				]),
				E('div', { class: 'bcw-evo-spoiler-body' }, [
					E('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;' }, [stats, updatedEl]),
					list,
					bansBox
				])
			]);
			root.appendChild(memSpoiler);
			return root;
		}

		function buildEvolutionPanel() {
			var root = E('div', { id: 'bcw-evo-root', class: 'bcw-card', style: 'padding: 18px;' });

			var summary = E('div', { id: 'bcw-evo-summary', style: 'font-size: 12px; color: #abb2bf; margin-top: 4px;' }, 'Загрузка...');
			var schedPill = E('span', { id: 'bcw-evo-sched-pill', class: 'bcw-live-chip', style: 'cursor:pointer;' }, '🗓 Обучение: загрузка…');
			function evoPresetOptions() {
				var opts = [
					['preset_youtube', '📺 YouTube'],
					['preset_discord', '💬 Discord'],
					['preset_instagram', '📸 Instagram'],
					['preset_x', '𝕏 X (Twitter)'],
					['preset_twitch', '🎮 Twitch'],
					['builtin', '🌐 Общие сайты']
				];
				var cps = (typeof zapretInfo !== 'undefined' && zapretInfo && Array.isArray(zapretInfo.custom_presets)) ? zapretInfo.custom_presets : [];
				cps.forEach(function(cp) {
					if (cp && cp.id) opts.push([cp.id, (cp.icon || '🌐') + ' ' + (cp.name || cp.id)]);
				});
				return opts;
			}
			var targetSel = E('select', { id: 'bcw-evo-target', class: 'bcw-select', style: 'height: 36px; width: auto; min-width: 170px; font-size: 12.5px;' }, []);
			refreshEvoTargets = function() {
				var prev = targetSel.value || 'preset_youtube';
				targetSel.innerHTML = '';
				evoPresetOptions().forEach(function(o) {
					targetSel.appendChild(E('option', { value: o[0] }, o[1]));
				});
				targetSel.value = prev;
				if (!targetSel.value) targetSel.value = 'preset_youtube';
			};
			refreshEvoTargets();
			targetSel.addEventListener('change', function() {
				evoMemoryFilter = targetSel.value || 'all';
				refreshEvolution();
			});
			var startBtn = E('button', { type: 'button', class: 'bcw-diag-btn bcw-diag-btn-primary' }, '🧬 Запустить эволюцию');
			var stopBtn = E('button', { type: 'button', class: 'bcw-diag-btn bcw-diag-btn-danger', disabled: 'disabled', style: 'display: none;' }, '⏹ Отменить эволюцию');
			evoStartBtn = startBtn;
			evoStopBtn = stopBtn;
			var nightBtn = E('button', { type: 'button', class: 'bcw-diag-btn' }, '🗓 Обучение');
			var exportBtn = E('button', { type: 'button', class: 'bcw-diag-btn' }, '⬇ Экспорт геномов');
			var importBtn = E('button', { type: 'button', class: 'bcw-diag-btn' }, '⬆ Импорт');
			var catalogBtn = E('button', { id: 'bcw-evo-catalog-btn', type: 'button', class: 'bcw-diag-btn' }, '🌐 Каталог по ASN');
			var publishBtn = E('button', { type: 'button', class: 'bcw-diag-btn' }, '📤 Опубликовать в каталог');
			schedPill.addEventListener('click', function() { nightBtn.click(); });

			catalogBtn.addEventListener('click', function() {
				catalogBtn.disabled = true;
				runLongHelper(['catalog_fetch'], 90).then(function(res) {
					catalogBtn.disabled = false;
					if (res && res.cancelled) return;
					var out = null;
					try { out = JSON.parse(res.stdout); } catch (e) {}
					if (out && out.ok) {
						ui.addNotification(null, E('p', {}, 'Из каталога добавлено: ' + out.imported + ', всего: ' + out.total), 'info');
						refreshEvolution();
					} else {
						// ASN не определился — спросим вручную
						var asnInput = E('input', { type: 'text', class: 'cbi-input-text', placeholder: 'AS25490', style: 'width:100%;' });
						var availText = (out && out.available) ? (' Доступны в каталоге: ' + out.available) : '';
						var st = E('div', { style: 'font-size:12px;color:#abb2bf;margin-top:8px;' }, ((out && out.error) || '') + availText);
						var okBtn = E('button', { class: 'cbi-button cbi-button-action' }, 'Загрузить');
						okBtn.addEventListener('click', function() {
							var v = (asnInput.value || '').trim();
							if (!v) return;
							okBtn.disabled = true;
							st.textContent = '⏳ Загружаю...';
							runLongHelper(['catalog_fetch', v], 90).then(function(r2) {
								okBtn.disabled = false;
								if (r2 && r2.cancelled) { st.textContent = 'Отменено'; return; }
								var o2 = null;
								try { o2 = JSON.parse(r2.stdout); } catch (e) {}
								if (o2 && o2.ok) {
									ui.hideModal();
									ui.addNotification(null, E('p', {}, 'Из каталога добавлено: ' + o2.imported + ', всего: ' + o2.total), 'info');
									refreshEvolution();
								} else {
									var av2 = (o2 && o2.available) ? (' Доступны: ' + o2.available) : '';
									st.textContent = '✗ ' + ((o2 && o2.error) || 'не найдено') + av2;
								}
							}).catch(function() { okBtn.disabled = false; st.textContent = '✗ ошибка'; });
						});
						bcwShowModal('🌐 Каталог геномов', [
							E('p', { style: 'font-size:12px;color:#abb2bf;' }, 'Укажите ASN вашего провайдера (например, AS25490). Геномы скачиваются из общего каталога проекта.'),
							asnInput, st
						], [okBtn, E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')]);
					}
				}).catch(function() { catalogBtn.disabled = false; });
			});


			publishBtn.addEventListener('click', function() {
				publishBtn.disabled = true;
				fs.exec(HELPER_BIN, ['catalog_publish']).then(function(res) {
					publishBtn.disabled = false;
					var out = null;
					try { out = JSON.parse(String((res && res.stdout) || '{}')); } catch (e) {}
					if (!out || !out.ok) {
						ui.addNotification(null, E('p', {}, 'Не удалось подготовить файл каталога: ' + ((out && out.error) || 'ошибка')), 'warning');
						return;
					}
					var ta = E('textarea', {
						readonly: 'readonly',
						style: 'width:100%;height:170px;font-family:monospace;font-size:11px;background:#14161a;color:#abb2bf;border:1px solid #383e4a;border-radius:6px;padding:8px;box-sizing:border-box;resize:vertical;'
					}, out.content || '');
					var idxObj = {};
					idxObj[out.asn] = out.index_entry;
					var idxTa = E('textarea', {
						readonly: 'readonly',
						style: 'width:100%;height:84px;font-family:monospace;font-size:11px;background:#14161a;color:#abb2bf;border:1px solid #383e4a;border-radius:6px;padding:8px;box-sizing:border-box;resize:vertical;margin-top:6px;'
					}, JSON.stringify(idxObj, null, 2));
					var urlInput = E('input', {
						type: 'url',
						placeholder: 'https://zapret2wizard-genome-relay.<аккаунт>.workers.dev/v1/genomes',
						value: out.upload_url || '',
						style: 'width:100%;margin-top:4px;padding:6px 8px;background:#14161a;color:#e5e9f0;border:1px solid #383e4a;border-radius:6px;font-family:monospace;font-size:11.5px;box-sizing:border-box;'
					});
					var urlRow = E('div', { style: 'margin-top:8px;' }, [
						E('div', { style: 'font-size:11.5px;color:#abb2bf;' }, 'Адрес сервиса публикации (Cloudflare Worker):'),
						urlInput
					]);
					var uploadStatusEl = E('div', { style: 'font-size:12px;margin-top:8px;min-height:16px;' }, '');
					var info = E('div', { style: 'font-size:12px;color:#abb2bf;margin-bottom:8px;line-height:1.5;' },
						'Файл: ' + out.target + ' · геномов: ' + out.count + (out.sha256 ? (' · sha256: ' + String(out.sha256).slice(0, 16) + '…') : '') +
						'. Публичный IP очищается автоматически — данные отправляются напрямую в GitHub-каталог.');
					var uploadBtn = E('button', { class: 'cbi-button cbi-button-action', click: function() {
						var u = String(urlInput.value || '').trim();
						if (!u) {
							uploadStatusEl.style.color = '#e06c75';
							uploadStatusEl.textContent = '✗ Укажите HTTPS URL Cloudflare Worker (см. cloudflare/genome-relay/README.md)';
							urlInput.focus();
							return;
						}
						uploadBtn.disabled = true;
						uploadStatusEl.style.color = '#61afef';
						uploadStatusEl.textContent = '⏳ Отправляю геномы ' + out.asn + ' на GitHub…';
						var saveP = (u !== String(out.upload_url || '').trim())
							? fs.exec(HELPER_BIN, ['catalog_upload_config_set', '--url', u])
							: Promise.resolve();
						saveP.then(function() {
							return runLongHelper(['catalog_upload', '--url', u], 60);
						}).then(function(r2) {
							uploadBtn.disabled = false;
							var d2 = null;
							try { d2 = JSON.parse(String((r2 && r2.stdout) || '{}')); } catch (e) {}
							if (d2 && d2.ok) {
								ui.hideModal();
								ui.addNotification(null, E('p', {}, '✓ Геномы ' + out.asn + ' (' + (d2.count || out.count) + ' шт.) отправлены на GitHub — каталог обновится через ~30 с'), 'info');
							} else {
								uploadStatusEl.style.color = '#e06c75';
								uploadStatusEl.textContent = '✗ ' + ((d2 && d2.error) || 'ошибка загрузки на GitHub');
							}
						}).catch(function(err) {
							uploadBtn.disabled = false;
							uploadStatusEl.style.color = '#e06c75';
							uploadStatusEl.textContent = '✗ Ошибка сети или таймаут: ' + (err && err.message ? err.message : 'нет ответа');
						});
					} }, '⬆ Загрузить на GitHub');
					bcwShowModal('📤 Публикация в каталог (' + out.asn + ')', [
						info, ta, idxTa, urlRow, uploadStatusEl,
						E('div', { style: 'font-size:11.5px;color:#98c379;margin-top:6px;line-height:1.5;' },
							'Нажмите «⬆ Загрузить на GitHub» — серверный бот проверит аргументы nfqws2 и объединит геномы в ' + out.target + ' автоматически.')
					], [
						uploadBtn,
						E('button', { class: 'cbi-button cbi-button-neutral', click: function() {
							var blob = new Blob([out.content || ''], { type: 'application/json' });
							var a = document.createElement('a');
							a.href = URL.createObjectURL(blob);
							a.download = out.target.split('/').pop();
							document.body.appendChild(a);
							a.click();
							setTimeout(function() { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
						} }, '⬇ JSON'),
						E('button', { class: 'cbi-button cbi-button-neutral', click: function() {
							try { ta.focus(); ta.select(); document.execCommand('copy'); ui.addNotification(null, E('p', {}, 'Скопировано'), 'info'); } catch (e) {}
						} }, 'Копировать'),
						E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')
					]);
				}).catch(function() { publishBtn.disabled = false; ui.addNotification(null, E('p', {}, 'Ошибка вызова helper'), 'danger'); });
			});

			exportBtn.addEventListener('click', function() {
				fs.exec(HELPER_BIN, ['evolve_export', '1']).then(function(res) {
					var text = (res && res.stdout) ? res.stdout : '';
					var data = null;
					try { data = JSON.parse(text); } catch (e) {}
					if (!data || !data.genomes) {
						ui.addNotification(null, E('p', {}, 'Нет геномов для экспорта — запустите эволюцию'), 'warning');
						return;
					}
					var blob = new Blob([text], { type: 'application/json' });
					var a = document.createElement('a');
					a.href = URL.createObjectURL(blob);
					a.download = 'bcw-genomes-' + (data.provider || 'provider') + '.json';
					document.body.appendChild(a);
					a.click();
					setTimeout(function() { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
					ui.addNotification(null, E('p', {}, 'Экспортировано геномов: ' + data.count), 'info');
				}).catch(function() {});
			});

			importBtn.addEventListener('click', function() {
				var ta = E('textarea', {
					style: 'width:100%;height:220px;font-family:monospace;font-size:11px;background:#14161a;color:#abb2bf;border:1px solid #383e4a;border-radius:6px;padding:8px;box-sizing:border-box;',
					placeholder: 'Вставьте JSON, полученный от другого пользователя (или укажите URL ниже)'
				});
				var urlInput = E('input', {
					type: 'text', class: 'cbi-input-text', placeholder: 'https://example.com/bcw-genomes.json',
					style: 'width:100%;margin-top:8px;'
				});
				var status = E('div', { style: 'font-size:12px;color:#abb2bf;margin-top:8px;' }, '');
				var btn = E('button', { class: 'cbi-button cbi-button-action' }, 'Импортировать');
				btn.addEventListener('click', function() {
					status.textContent = '⏳ Импортирую...';
					var src = urlInput.value.trim();
					if (src) {
						runLongHelper(['evolve_import', src], 60).then(function(res) {
							if (res && res.cancelled) { status.textContent = 'Отменено'; return; }
							var out = null;
							try { out = JSON.parse(res.stdout); } catch (e) {}
							status.textContent = out && out.ok
								? '✓ Импортировано: ' + out.imported + ', обновлено: ' + out.updated + ', всего: ' + out.total + (out.rejected ? (', отклонено: ' + out.rejected) : '')
								: '✗ ' + ((out && out.error) || 'ошибка импорта');
							if (out && out.ok) { refreshEvolution(); setTimeout(function() { ui.hideModal(); }, 1200); }
						}).catch(function() { status.textContent = '✗ ошибка вызова helper'; });
						return;
					}
					var text = (ta.value || '').trim();
					if (!text) { status.textContent = '✗ вставьте JSON или URL'; return; }
					fs.write('/tmp/bcw_import.json', text).then(function() {
						return fs.exec(HELPER_BIN, ['evolve_import', '/tmp/bcw_import.json']);
					}).then(function(res) {
						var out = null;
						try { out = JSON.parse(res.stdout); } catch (e) {}
						status.textContent = out && out.ok
							? '✓ Импортировано: ' + out.imported + ', обновлено: ' + out.updated + ', всего: ' + out.total + (out.rejected ? (', отклонено: ' + out.rejected) : '')
							: '✗ ' + ((out && out.error) || 'ошибка импорта');
						if (out && out.ok) { refreshEvolution(); setTimeout(function() { ui.hideModal(); }, 1200); }
					}).catch(function() { status.textContent = '✗ не удалось записать файл'; });
				});
				bcwShowModal('⬆ Импорт геномов', [
					E('p', { style: 'font-size:12px;color:#abb2bf;' }, 'Геномы — это готовые рабочие комбинации для конкретного провайдера. Импорт добавляет их в память и не меняет текущую стратегию.'),
					ta, urlInput, status
				], [btn, E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')]);
			});


			startBtn.addEventListener('click', function() {
				startBtn.disabled = true;
				evoSuggestionShown = false;
				summary.textContent = evoConfirm
					? '⏳ Запускаю эволюцию (спрошу перед применением)...'
					: '⏳ Запускаю эволюцию...';
				fs.exec(HELPER_BIN, ['evolve_start', targetSel.value, evoConfirm ? '1' : '0']).then(function(res) {
					var out = null;
					try { out = JSON.parse(res.stdout); } catch (e) {}
					if (out && out.success) {
						lastEvoRunning = true;
						evoPollRetry = 0;
						summary.textContent = '✓ Эволюция запущена. Прогресс — ниже.';
						stopBtn.style.display = '';
						stopBtn.disabled = false;
						startBtn.disabled = true;
						setTimeout(refreshEvolution, 1500);
					} else {
						summary.textContent = '✗ ' + ((out && out.error) || 'не удалось запустить');
						startBtn.disabled = false;
					}
				}).catch(function() {
					summary.textContent = '✗ ошибка вызова helper';
					startBtn.disabled = false;
				});
			});

			stopBtn.addEventListener('click', function() {
				stopBtn.disabled = true;
				fs.exec(HELPER_BIN, ['evolve_stop']).then(function() {
					ui.addNotification(null, E('p', {}, 'Эволюция остановлена.'), 'info');
					stopBtn.disabled = false;
					refreshEvolution();
				}).catch(function() {
					stopBtn.disabled = false;
				});
			});

			function isPresetEnabledOnPanel(pid) {
				if (typeof zapretServicesData === 'undefined' || !Array.isArray(zapretServicesData)) return null;
				var secMap = {
					preset_youtube: 'BlockcheckW_YouTube',
					preset_discord: 'BlockcheckW_Discord',
					preset_instagram: 'BlockcheckW_Instagram',
					preset_x: 'BlockcheckW_X',
					preset_twitch: 'BlockcheckW_Twitch',
					builtin: 'BlockcheckW_General'
				};
				var sec = secMap[pid] || '';
				if (!sec && pid.indexOf('custom_') === 0) sec = 'BlockcheckW_Custom_' + pid.slice(7);
				if (!sec) return null;
				var svc = zapretServicesData.find(function(s) { return s && (s.section === sec || s.id === pid); });
				return svc ? !!svc.enabled : false;
			}

			function fmtNightlyReason(nl) {
				if (!nl || !nl.ts) return '';
				var rMap = {
					'service healthy': 'пропущено (сервис здоров)',
					'busy': 'пропущено (шёл другой скан)',
					'no enabled targets': 'пропущено (нет включённых пресетов из списка)',
					'service stopped': 'пропущено (служба остановлена)',
					'already ran today': 'уже выполнялось сегодня',
					'unhealthy': 'запущено (обнаружен сбой)',
					'sunday': 'запущено (профилактика в воскресенье)',
					'daily': 'запущено (ежедневный режим)'
				};
				var why = rMap[nl.reason] || nl.reason || (nl.result === 'started' ? 'запущено' : 'пропущено');
				var tgt = nl.target ? (' · ' + presetTitleOf(nl.target)) : '';
				return fmtStamp(nl.ts) + tgt + ' — ' + why;
			}

			function showNightSettings() {
				bcwShowModal('🗓 Обучение по расписанию', [E('p', { class: 'spinning' }, 'Загружаю расписание…')]);
				fs.exec(HELPER_BIN, ['evolve_night_get']).then(function(res) {
					var d = null; try { d = JSON.parse(String((res && res.stdout) || '')); } catch (e) {}
					if (!d) d = { hour: 6, minute: 10, targets: 'preset_youtube preset_discord', mode: 'weekly' };
					var initMode = (d.mode === 'daily') ? 'daily' : 'weekly';
					var enabledCb = E('input', { type: 'checkbox', checked: (d.enabled !== false) ? 'checked' : null });
					var initH = (d.hour !== undefined && d.hour !== null && d.hour !== '') ? d.hour : 6;
					var initM = (d.minute !== undefined && d.minute !== null && d.minute !== '') ? d.minute : 10;
					var timeEl = E('input', { type: 'time', class: 'cbi-input-text', value: (String(initH).padStart(2,'0') + ':' + String(initM).padStart(2,'0')), style: 'height:36px;width:140px;' });
					var modeSel = E('select', { class: 'cbi-input-select', style: 'height:36px;max-width:100%;' }, [
						E('option', { value: 'weekly', selected: initMode === 'weekly' ? 'selected' : null }, 'При сбое + профилактика по воскресеньям (рекомендуется)'),
						E('option', { value: 'daily', selected: initMode === 'daily' ? 'selected' : null }, 'Ежедневно в указанное время (искать быстрее/стабильнее)')
					]);
					modeSel.value = initMode;
					var selected = String(d.targets || 'preset_youtube preset_discord').trim().split(/\s+/);
					var options = evoPresetOptions();
					var boxes = [];
					var grid = E('div', { style: 'display:grid;grid-template-columns:repeat(2,minmax(180px,1fr));gap:8px 14px;margin:12px 0;' });
					options.forEach(function(o) {
						var cb = E('input', { type: 'checkbox', checked: selected.indexOf(o[0]) !== -1 ? 'checked' : null });
						boxes.push({ el: cb, value: o[0] });
						var stPanel = isPresetEnabledOnPanel(o[0]);
						var statusNote = (stPanel === false)
							? E('span', { style: 'font-size:10.5px;color:#e5c07b;margin-left:4px;' }, '(выкл)')
							: null;
						grid.appendChild(E('label', { style: 'display:flex;align-items:center;gap:6px;font-size:13px;color:#e5e9f0;cursor:pointer;' }, [cb, ' ' + o[1], statusNote].filter(Boolean)));
					});
					var st = E('div', { style: 'font-size:12px;color:#abb2bf;margin-top:6px;line-height:1.45;' },
						'Обучение запускается только для пресетов, включённых на Пульте. В режиме «При сбое + Вс» здоровый сервис в будни не перезапускается.');
					var lastRunStr = fmtNightlyReason(d.last_run);
					var lastRunBox = lastRunStr
						? E('div', { style: 'font-size:11.5px;color:#98c379;margin-top:8px;padding:7px 10px;border-radius:6px;background:rgba(152,195,121,0.08);border:1px solid rgba(152,195,121,0.22);' }, 'Последний автозапуск cron: ' + lastRunStr)
						: null;
					ui.hideModal();
					bcwShowModal('🗓 Обучение по расписанию', [
						E('label', { style: 'display:flex;align-items:center;gap:8px;font-size:13px;color:#e5e9f0;cursor:pointer;margin-bottom:12px;' }, [enabledCb, ' Включить обучение по расписанию (cron)']),
						E('div', { style: 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;' }, [E('strong', {}, 'Время запуска:'), timeEl]),
						E('div', { style: 'display:flex;flex-direction:column;gap:4px;margin-bottom:8px;' }, [E('strong', {}, 'Режим запуска:'), modeSel]),
						E('strong', { style: 'display:block;margin-top:10px;' }, 'Пресеты в ротации:'),
						grid, st, lastRunBox
					].filter(Boolean), [
						E('button', { class: 'cbi-button cbi-button-action', click: function() {
							var parts = (timeEl.value || '06:10').split(':');
							var hh = parseInt(parts[0], 10), mm = parseInt(parts[1], 10);
							if (isNaN(hh) || isNaN(mm)) { ui.addNotification(null, E('p', {}, 'Некорректное время'), 'warning'); return; }
							var tgt = boxes.filter(function(b) { return b.el.checked; }).map(function(b) { return b.value; });
							if (!tgt.length) tgt = ['preset_youtube','preset_discord'];
							var cmdArgs = ['evolve_night_set', '--enabled', enabledCb.checked ? '1' : '0'];
							if (modeSel.value === 'daily' || modeSel.value !== initMode) {
								cmdArgs.push('--mode', modeSel.value);
							}
							cmdArgs = cmdArgs.concat([String(hh), String(mm)]).concat(tgt);
							fs.exec(HELPER_BIN, cmdArgs).then(function(r2) {
								var out = null; try { out = JSON.parse(String((r2 && r2.stdout) || '')); } catch (e) {}
								if (out && out.success) { ui.hideModal(); ui.addNotification(null, E('p', {}, '✓ Расписание обучения сохранено (' + String(hh).padStart(2,'0') + ':' + String(mm).padStart(2,'0') + ')'), 'info'); refreshEvolution(); }
								else ui.addNotification(null, E('p', {}, '✗ Не удалось сохранить'), 'warning');
							}).catch(function() { ui.addNotification(null, E('p', {}, '✗ Ошибка сохранения'), 'danger'); });
						} }, 'Сохранить'),
						E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')
					]);
				}).catch(function() { ui.hideModal(); ui.addNotification(null, E('p', {}, 'Не удалось загрузить расписание'), 'danger'); });
			}
			nightBtn.addEventListener('click', showNightSettings);
			var evoFilterBar = E('div', { id: 'bcw-evo-filter-pills', class: 'bcw-pill-row', style: 'margin:0;' });
			var top = E('div', { id: 'bcw-evo-top' });
			var logBox = E('pre', {
				id: 'bcw-evo-log',
				style: 'max-height: 220px; overflow: auto; margin: 0; padding: 10px; background: #0c1016; border: 1px solid var(--bcw-border-divider); border-radius: 8px; font: 11px/1.45 ui-monospace, monospace; color: #cfe0ff; white-space: pre-wrap;'
			}, '');
			var evoMemBadge = E('span', { id: 'bcw-evo-mem-badge', class: 'bcw-live-chip' }, '0');
			var evoLogBadge = E('span', { id: 'bcw-evo-log-badge', class: 'bcw-live-chip' }, '');
			var logWrap = E('details', { id: 'bcw-evo-logwrap', class: 'bcw-evo-spoiler', style: 'display: none;' }, [
				E('summary', {}, [
					E('span', { class: 'bcw-evo-spoiler-title' }, [
						E('span', {}, '📜 Журнал прогона'),
						evoLogBadge
					])
				]),
				E('div', { class: 'bcw-evo-spoiler-body' }, [logBox])
			]);

			root.appendChild(E('div', { style: 'display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center;' }, [
				E('div', {}, [
					E('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
						E('span', { style: 'font-weight: bold; font-size: 15px; color: var(--bcw-text-title);' }, '🧬 Эволюция стратегий'),
						schedPill
					]),
					summary
				]),
				E('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' }, [targetSel, startBtn, stopBtn, nightBtn, catalogBtn])
			]));
			var evoDescBlock = E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);line-height:1.5;' },
				'Синтезирует и проверяет новые комбинации приёмов DPI на основе вашего провайдера и сохранённых результатов скана, сохраняя только подтверждённые стратегии.');
			var evoTimingBlock = E('div', { style: 'font-size:11.5px;color:var(--bcw-warn);line-height:1.5;' },
				'⏱ Прогон идёт в фоне: проверяются до 6 лучших семейств после TLS-пробы, в журнале виден heartbeat каждые ~20 с. Страницу закрывать не нужно.');
			// issue #12: «спросить перед применением» — после прогона
			// показываем найденную стратегию и спрашиваем, применять ли её.
			try { var savedEvoConfirm = localStorage.getItem('bcw_evo_confirm'); evoConfirm = (savedEvoConfirm === '1'); } catch (x) {}
			var evoConfirmHint = E('div', { class: 'bcw-param-hint', style: 'margin-top: 4px; font-size: 12px; color: var(--bcw-text-muted);' },
				evoConfirm ? 'Включено: после прогона покажем найденную стратегию и спросим, применять ли её.' : 'Выключено: лучшая стабильная стратегия применяется автоматически.');
			var chkEvoConfirm = makeToggleSwitch(evoConfirm, function(v) {
				evoConfirm = v;
				try { localStorage.setItem('bcw_evo_confirm', v ? '1' : '0'); } catch (x) {}
				evoConfirmHint.textContent = v ? 'Включено: после прогона покажем найденную стратегию и спросим, применять ли её.' : 'Выключено: лучшая стабильная стратегия применяется автоматически.';
			}, 'Спросить перед применением');
			var evoConfirmBox = E('div', { style: 'display: flex; flex-direction: column; gap: 4px; padding: 10px 14px; background: var(--bcw-bg-card); border: 1px solid var(--bcw-border-sub); border-radius: 8px;' }, [
				E('div', { class: 'bcw-chk-wrap', style: 'margin: 0;' }, [
					chkEvoConfirm,
					E('span', { style: 'font-weight: 600; font-size: 13px; color: var(--bcw-text-title);' }, 'Спросить перед применением (эволюция)')
				]),
				evoConfirmHint
			]);
			var evoAutoUpload = false;
			var evoUploadUrl = '';
			var evoAutoUploadHint = E('div', { class: 'bcw-param-hint', style: 'margin-top: 4px; font-size: 12px; color: var(--bcw-text-muted);' },
				'Выключено: загрузка на GitHub вручную по кнопке «Опубликовать в каталог».');
			function updateAutoUploadHint(on, url) {
				if (on) {
					evoAutoUploadHint.textContent = url
						? ('Включено: после успешной эволюции рабочие геномы отправляются на GitHub автоматически (без вашего IP).')
						: ('Включено, но не задан адрес Worker — нажмите «⚙ Адрес Worker».');
				} else {
					evoAutoUploadHint.textContent = 'Выключено: загрузка на GitHub вручную по кнопке «Опубликовать в каталог».';
				}
			}
			var chkEvoAutoUpload = makeToggleSwitch(false, function(v) {
				evoAutoUpload = !!v;
				updateAutoUploadHint(evoAutoUpload, evoUploadUrl);
				fs.exec(HELPER_BIN, ['catalog_upload_config_set', '--auto-upload', evoAutoUpload ? '1' : '0']).then(function(r) {
					var d = null;
					try { d = JSON.parse(String((r && r.stdout) || '{}')); } catch (e) {}
					if (d && d.ok) {
						evoAutoUpload = !!d.auto_upload;
						evoUploadUrl = d.upload_url || evoUploadUrl;
						updateAutoUploadHint(evoAutoUpload, evoUploadUrl);
					}
				}).catch(function() {});
			}, 'Автозагрузка геномов на GitHub');
			var btnWorkerUrl = E('button', {
				type: 'button',
				class: 'bcw-diag-btn',
				style: 'margin-left:auto;height:28px;min-height:28px;padding:0 10px;font-size:11.5px;'
			}, '⚙ Адрес Worker');
			btnWorkerUrl.addEventListener('click', function() {
				var inp = E('input', {
					type: 'url',
					value: evoUploadUrl || '',
					placeholder: 'https://zapret2wizard-genome-relay.<аккаунт>.workers.dev/v1/genomes',
					style: 'width:100%;padding:6px 8px;background:#14161a;color:#e5e9f0;border:1px solid #383e4a;border-radius:6px;font-family:monospace;font-size:12px;box-sizing:border-box;'
				});
				bcwShowModal('⚙ Адрес сервиса публикации', [
					E('div', { style: 'font-size:12px;color:#abb2bf;margin-bottom:8px;line-height:1.5;' },
						'Укажите HTTPS URL вашего Cloudflare Worker (инструкция: cloudflare/genome-relay/README.md).'),
					inp
				], [
					E('button', { class: 'cbi-button cbi-button-action', click: function() {
						var u = String(inp.value || '').trim();
						fs.exec(HELPER_BIN, ['catalog_upload_config_set', '--url', u]).then(function(r) {
							var d = null;
							try { d = JSON.parse(String((r && r.stdout) || '{}')); } catch (e) {}
							if (d && d.ok) {
								evoUploadUrl = d.upload_url || '';
								updateAutoUploadHint(evoAutoUpload, evoUploadUrl);
								ui.hideModal();
								ui.addNotification(null, E('p', {}, '✓ Адрес Worker сохранён'), 'info');
							} else {
								ui.addNotification(null, E('p', {}, '✗ ' + ((d && d.error) || 'некорректный URL')), 'warning');
							}
						}).catch(function() { ui.addNotification(null, E('p', {}, '✗ Ошибка сохранения'), 'danger'); });
					} }, 'Сохранить'),
					E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')
				]);
			});
			var evoAutoUploadBox = E('div', { style: 'display: flex; flex-direction: column; gap: 4px; padding: 10px 14px; background: var(--bcw-bg-card); border: 1px solid var(--bcw-border-sub); border-radius: 8px;' }, [
				E('div', { class: 'bcw-chk-wrap', style: 'margin: 0; display:flex; align-items:center; gap:8px; flex-wrap:wrap;' }, [
					chkEvoAutoUpload,
					E('span', { style: 'font-weight: 600; font-size: 13px; color: var(--bcw-text-title);' }, 'Автозагрузка геномов на GitHub после эволюции'),
					btnWorkerUrl
				]),
				evoAutoUploadHint
			]);
			fs.exec(HELPER_BIN, ['catalog_upload_config_get']).then(function(r) {
				var d = null;
				try { d = JSON.parse(String((r && r.stdout) || '{}')); } catch (e) {}
				if (d && d.ok) {
					evoAutoUpload = !!d.auto_upload;
					evoUploadUrl = d.upload_url || '';
					if (typeof chkEvoAutoUpload.setSilent === 'function') chkEvoAutoUpload.setSilent(evoAutoUpload);
					updateAutoUploadHint(evoAutoUpload, evoUploadUrl);
				}
			}).catch(function() {});

			var evoMemSpoiler = E('details', { id: 'bcw-evo-mem-spoiler', class: 'bcw-evo-spoiler', open: 'open' }, [
				E('summary', {}, [
					E('span', { class: 'bcw-evo-spoiler-title' }, [
						E('span', {}, '🏆 Проверенные стратегии провайдера'),
						evoMemBadge
					])
				]),
				E('div', { class: 'bcw-evo-spoiler-body' }, [evoFilterBar, top])
			]);
			var evoCfgSpoiler = E('details', { id: 'bcw-evo-cfg-spoiler', class: 'bcw-evo-spoiler' }, [
				E('summary', {}, [
					E('span', { class: 'bcw-evo-spoiler-title' }, '⚙ Параметры, публикация на GitHub и импорт/экспорт')
				]),
				E('div', { class: 'bcw-evo-spoiler-body' }, [
					evoDescBlock,
					evoTimingBlock,
					E('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, [publishBtn, exportBtn, importBtn]),
					evoConfirmBox,
					evoAutoUploadBox
				])
			]);

			root.appendChild(evoMemSpoiler);
			root.appendChild(logWrap);
			root.appendChild(evoCfgSpoiler);
			return root;
		}

		function fmtStamp(ts) {
			if (!ts) return '—';
			var d = new Date(ts * 1000);
			return ('0' + d.getDate()).slice(-2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' +
				('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
		}

		function showGenomeModal(g) {
			var ta = E('textarea', {
				readonly: 'readonly',
				style: 'width:100%;height:120px;font-family:monospace;font-size:11px;background:#14161a;color:#abb2bf;border:1px solid #383e4a;border-radius:6px;padding:8px;box-sizing:border-box;resize:vertical;'
			}, g.args || '');

			var targetOpts = [
				['preset_youtube', '📺 YouTube'],
				['preset_discord', '💬 Discord'],
				['preset_twitch', '🎮 Twitch'],
				['preset_x', '𝕏 X (Twitter)'],
				['preset_instagram', '📸 Instagram'],
				['preset_youtubei', '🧩 YouTube API'],
				['builtin', '🌐 Общие сайты']
			];
			var cps = (typeof zapretInfo !== 'undefined' && zapretInfo && Array.isArray(zapretInfo.custom_presets)) ? zapretInfo.custom_presets : [];
			cps.forEach(function(cp) {
				if (cp && cp.id) targetOpts.push([cp.id, (cp.icon || '🌐') + ' ' + (cp.name || cp.id)]);
			});
			var targetSel = E('select', { class: 'cbi-input-select', style: 'height:32px;margin-top:8px;' },
				targetOpts.map(function(o) { return E('option', { value: o[0] }, o[1]); })
			);
			var defTgt = g.target || (evoMemoryFilter !== 'all' && evoMemoryFilter !== '_untagged' ? evoMemoryFilter : 'preset_youtube');
			targetSel.value = defTgt;
			if (!targetSel.value) targetSel.value = 'preset_youtube';

			function applyBtnLabel() {
				var d = PRESET_DEFS[targetSel.value];
				return 'Применить к «' + ((d && d.name) || targetSel.value) + '»';
			}

			var okN = g.ok || 0, failN = g.fail || 0, totalN = okN + failN;
			var okLabel = totalN > 0 ? ('OK ' + okN + '/' + totalN) : ('OK ' + okN);
			var stats = E('div', { style: 'font-size:12px;color:#abb2bf;margin-bottom:8px;' },
				okLabel + ' · стабильность ' + (g.stability || 0) + '% · лучший ' +
				Math.round((g.best || 0) / 1024) + ' КБ · ' + fmtStamp(g.last));
			var applyNote = E('div', { style: 'font-size:12px;color:#e5c07b;margin-top:8px;min-height:18px;' }, '');
			var applyBtn = E('button', {
				class: 'cbi-button cbi-button-action',
				click: function() {
					applyBtn.disabled = true;
					applyBtn.textContent = '⏳ Проверяю…';
					applyNote.style.color = '#e5c07b';
					applyNote.textContent = '⏳ Применяю стратегию и проверяю трафик (до 2 мин)…';
					runLongHelper(['genome_apply', g.id, targetSel.value], 180).then(function(res) {
						applyBtn.disabled = false;
						applyBtn.textContent = applyBtnLabel();
						if (res && res.cancelled) {
							applyNote.style.color = '#abb2bf';
							applyNote.textContent = 'Отменено пользователем.';
							return;
						}
						var out = parseHelperJson(res) || {};
						if (out && (out.queued || out.applied)) {
							ui.hideModal();
							ui.addNotification(null, E('p', {}, out.queued ? '⏳ Применяю стратегию в фоне…' : '✓ Стратегия применена'), 'info');
							setTimeout(function() { location.reload(); }, out.queued ? 12000 : 1200);
						} else {
							var errMsg = (out && out.error) || 'Не удалось применить стратегию';
							applyNote.style.color = '#e5605c';
							applyNote.textContent = '✗ ' + errMsg;
							ui.addNotification(null, E('p', {}, '✗ ' + errMsg), 'warning');
						}
					}).catch(function(e) {
						applyBtn.disabled = false;
						applyBtn.textContent = applyBtnLabel();
						var msg = (e && e.message) ? e.message : 'Ошибка применения';
						applyNote.style.color = '#e5605c';
						applyNote.textContent = '✗ ' + msg;
						ui.addNotification(null, E('p', {}, '✗ ' + msg), 'danger');
					});
				}
			}, applyBtnLabel());
			targetSel.addEventListener('change', function() {
				if (!applyBtn.disabled) applyBtn.textContent = applyBtnLabel();
			});

			bcwShowModal('🧬 Стратегия генома', [
				stats,
				ta,
				E('div', { style: 'font-size:12px;color:#abb2bf;margin-top:10px;' }, 'Применить к сервису:'),
				targetSel,
				applyNote
			], [
				applyBtn,
				E('button', {
					class: 'cbi-button cbi-button-neutral',
					click: function() {
						ta.focus();
						ta.select();
						try { document.execCommand('copy'); ui.addNotification(null, E('p', {}, 'Скопировано'), 'info'); } catch (e) {}
					}
				}, 'Копировать'),
				E('button', {
					class: 'cbi-button cbi-button-neutral',
					click: function() { ui.hideModal(); }
				}, 'Закрыть')
			]);
			setTimeout(function() { ta.focus(); ta.select(); }, 150);
		}

		function shortArgs(a) {
			if (!a) return '—';
			return a.length > 92 ? a.slice(0, 92) + '…' : a;
		}

		// issue #12: модалка «найдена стратегия — применить?».
		function showSuggestionModal(sug) {
			var label = (PRESET_DEFS[sug.target] && PRESET_DEFS[sug.target].name) || sug.target || '—';
			var body = [
				E('p', { style: 'font-size:13px;line-height:1.5;' }, 'Эволюция нашла стабильную стратегию для «' + label + '» и (по настройке «Спросить перед применением») не стала применять её автоматически.'),
				E('div', { style: 'font-size:12px;color:#abb2bf;margin:4px 0 10px;' }, 'Объём: ' + Math.round((sug.bytes || 0) / 1024) + ' КБ · стабильных: ' + (sug.stable || 0) + ' · проверено: ' + (sug.checked || 0)),
				E('pre', { style: 'max-height:140px;overflow:auto;font-size:11px;background:#0c1016;padding:8px;border-radius:6px;white-space:pre-wrap;' }, sug.args || ''),
				E('p', { style: 'font-size:11.5px;color:#e5c07b;margin-top:10px;line-height:1.5;' }, 'Применение займёт 2–4 минуты и перезапустит службу. Текущая конфигурация сохранена и останется, если вы откажетесь.')
			];
			bcwShowModal('Найдена стратегия — применить?', body, [
				E('button', { class: 'cbi-button cbi-button-action', click: function() {
					ui.hideModal();
					startApplyCore(sug.target, sug.args).then(function(out) {
						fs.exec(HELPER_BIN, ['evolve_suggestion_clear']).catch(function() {});
						if (!out) { ui.addNotification(null, E('p', {}, '✗ Не удалось запустить применение'), 'danger'); return null; }
						if (out.success && out.all_ok) ui.addNotification(null, E('p', {}, '✓ Найденная стратегия применена и проверена: ' + label), 'info');
						else if (out.rolled_back) ui.addNotification(null, E('p', {}, '⚠ Стратегия не подтвердилась — прежняя конфигурация сохранена'), 'warning');
						else ui.addNotification(null, E('p', {}, '⚠ Стратегия записана, но проверка не пройдена'), 'warning');
						return getZapretInfo().catch(function() { return null; });
					}).then(function(info) {
						if (info) { zapretInfo = info; updateSummaryBox(); updateActiveStrategyDisplay(); }
						refreshEvolution();
					}).catch(function() { ui.addNotification(null, E('p', {}, '⚠ Применение/опрос прерваны'), 'warning'); });
				} }, 'Применить сейчас'),
				E('button', { class: 'cbi-button cbi-button-neutral', click: function() {
					ui.hideModal();
					fs.exec(HELPER_BIN, ['evolve_suggestion_clear']).catch(function() {});
					ui.addNotification(null, E('p', {}, 'Стратегия не применена — оставлена текущая конфигурация'), 'info');
				} }, 'Оставить текущую')
			]);
		}

		var evoPollTimer = null;
		var evoPollRetry = 0;
		var lastEvoStatus = null;
		var SHORT_PRESET_NAMES = {
			preset_youtube: '📺 YouTube',
			preset_discord: '💬 Discord',
			preset_instagram: '📸 Instagram',
			preset_x: '𝕏 X (Twitter)',
			preset_twitch: '🎮 Twitch',
			preset_youtubei: '🧩 YouTube API',
			builtin: '🌐 Общие сайты'
		};
		function presetTitleOf(k) {
			if (!k || k === '_untagged') return 'Общие / ранние';
			if (SHORT_PRESET_NAMES[k]) return SHORT_PRESET_NAMES[k];
			var d = (typeof PRESET_DEFS !== 'undefined') ? PRESET_DEFS[k] : null;
			return (d && (d.icon ? (d.icon + ' ' + d.name) : d.name)) || k;
		}
		function fmtProviderLabel(raw) {
			var s = String(raw || '').trim();
			if (!s || s === 'default' || s === 'auto_unknown') return 'не определён';
			var asnM = s.match(/(AS\d+)/i);
			var asn = asnM ? asnM[1].toUpperCase() : '';
			// Отрезаем старые хвосты с IP, городом и block_type (для обратной совместимости)
			var clean = s
				.replace(/\|.*$/, '')
				.replace(/_?\d+\.\d+\.\d+\.\d+.*$/, '')
				.replace(/_(sni_blocked|ip_blocked|http_blocked|dns_spoofed|clean|unknown)$/i, '');
			if (asn) clean = clean.replace(new RegExp('^' + asn + '[_\\s-]*', 'i'), '');
			clean = clean.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
			if (clean && asn) return clean + ' (' + asn + ')';
			return clean || asn || s;
		}
		function renderEvoMemory(st) {
			if (!st) return;
			var filterBarEl = document.getElementById('bcw-evo-filter-pills');
			if (filterBarEl) {
				filterBarEl.innerHTML = '';
				var byT = st.by_target || {};
				var pillKeys = ['all'];
				Object.keys(byT).forEach(function(k) {
					if (k !== '_untagged' && pillKeys.indexOf(k) === -1) pillKeys.push(k);
				});
				var evoSel = document.getElementById('bcw-evo-target');
				if (evoSel && evoSel.value && pillKeys.indexOf(evoSel.value) === -1) pillKeys.push(evoSel.value);
				if (byT._untagged) pillKeys.push('_untagged');
				if (pillKeys.indexOf(evoMemoryFilter) === -1) evoMemoryFilter = 'all';

				pillKeys.forEach(function(pk) {
					var cnt = (pk === 'all') ? (st.total_genomes || (st.top ? st.top.length : 0)) : (byT[pk] || 0);
					var lbl = (pk === 'all') ? ('Все (' + cnt + ')') : (presetTitleOf(pk) + ' (' + cnt + ')');
					filterBarEl.appendChild(E('button', {
						type: 'button',
						class: 'bcw-filter-pill' + (evoMemoryFilter === pk ? ' active' : ''),
						click: function() { evoMemoryFilter = pk; renderEvoMemory(lastEvoStatus); }
					}, lbl));
				});
			}

			var top = document.getElementById('bcw-evo-top');
			if (top) {
				top.innerHTML = '';
				var allRows = Array.isArray(st.top) ? st.top : [];
				var memBadgeEl = document.getElementById('bcw-evo-mem-badge');
				if (memBadgeEl) {
					var totalProv = st.total_genomes || allRows.length;
					memBadgeEl.textContent = String(totalProv) + (st.failed_count ? (' · отсеяно ' + st.failed_count) : '');
					memBadgeEl.className = 'bcw-live-chip' + (totalProv > 0 ? ' ok' : '');
				}
				var filteredRows = allRows.filter(function(g) {
					if (evoMemoryFilter === 'all') return true;
					var ts = Array.isArray(g.targets) ? g.targets : (g.target ? [g.target] : []);
					if (evoMemoryFilter === '_untagged') return ts.length === 0;
					return ts.indexOf(evoMemoryFilter) !== -1;
				});
				if (!filteredRows.length) {
					if (allRows.length) {
						top.appendChild(E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);' },
							'Для этого пресета пока нет отдельных проверенных стратегий — выберите «Все» или запустите эволюцию.'));
					} else {
						var asnMatch = String(st.provider || '').match(/(AS\d+)/i);
						var asnLbl = asnMatch ? (' для ' + asnMatch[1].toUpperCase()) : '';
						var loadCatCta = E('button', {
							type: 'button',
							class: 'bcw-diag-btn bcw-diag-btn-primary',
							style: 'height:32px;min-height:32px;font-size:12px;margin-top:8px;',
							click: function() {
								var b = document.getElementById('bcw-evo-catalog-btn');
								if (b) b.click();
							}
						}, '🌐 Загрузить готовые' + asnLbl + ' из каталога');
						top.appendChild(E('div', { style: 'padding:12px 14px;border:1px dashed var(--bcw-border-sub);border-radius:8px;font-size:12.5px;color:var(--bcw-text-muted);line-height:1.5;' }, [
							E('div', {}, 'Для вашего провайдера пока нет сохранённых стратегий эволюции. Запустите эволюцию или загрузите готовые рабочие комбинации из общего каталога по ASN.'),
							loadCatCta
						]));
					}
				} else {
					var tbl = E('table', { class: 'table', style: 'width:100%;font-size:12px;' });
					tbl.appendChild(E('tr', {}, [
						E('th', {}, '#'), E('th', {}, 'Пресет'), E('th', {}, 'Стратегия'), E('th', {}, 'OK'), E('th', {}, 'Стаб.'),
						E('th', {}, 'Лучший'), E('th', {}, 'Когда'), E('th', {}, '')
					]));
					filteredRows.forEach(function(g, i) {
						var gTgt = g.target || (Array.isArray(g.targets) && g.targets[0]) || '';
						tbl.appendChild(E('tr', {}, [
							E('td', {}, String(i + 1)),
							E('td', {}, E('span', { class: 'bcw-chip', style: 'font-size:11px;' }, presetTitleOf(gTgt))),
							E('td', { style: 'font-family:monospace;font-size:11px;cursor:pointer;', title: 'Открыть и применить стратегию', click: function() { showGenomeModal(g); } }, shortArgs(g.args) + ' ⋯'),
							E('td', {}, g.ok + '/' + (g.ok + g.fail)),
							E('td', {}, (g.stability || 0) + '%'),
							E('td', {}, Math.round((g.best || 0) / 1024) + ' КБ'),
							E('td', {}, fmtStamp(g.last)),
							E('td', { style: 'text-align:right;white-space:nowrap;' }, E('button', {
								type: 'button',
								class: 'bcw-btn-secondary',
								style: 'height:24px;padding:0 8px;font-size:11px;',
								click: function() { showGenomeModal(g); }
							}, '⚡ Применить'))
						]));
					});
					top.appendChild(tbl);
				}
			}
		}
		function refreshEvolution() {
			function scheduleEvoPoll(ms) {
				if (evoPollTimer) clearTimeout(evoPollTimer);
				evoPollTimer = setTimeout(refreshEvolution, ms || 4000);
			}
			fs.exec(HELPER_BIN, ['evolve_status']).then(function(res) {
				var st = null;
				try { st = JSON.parse(res.stdout); } catch (e) {}
				if (!st) {
					if (lastEvoRunning && evoPollRetry < 15) {
						evoPollRetry++;
						scheduleEvoPoll(4000);
					}
					return;
				}
				evoPollRetry = 0;
				lastEvoStatus = st;

				var summary = document.getElementById('bcw-evo-summary');
				var schedH = (st.schedule && st.schedule.hour != null && st.schedule.hour !== '') ? st.schedule.hour : 6;
				var schedM = (st.schedule && st.schedule.minute != null && st.schedule.minute !== '') ? st.schedule.minute : 10;
				var schedMode = (st.schedule && st.schedule.mode === 'daily') ? 'ежедневно' : 'при сбое + Вс';
				var schedLabel = (st.schedule && st.schedule.enabled)
					? ('в ' + String(schedH).padStart(2, '0') + ':' + String(schedM).padStart(2, '0') + ' (' + schedMode + ')')
					: 'выкл';
				var schedPillEl = document.getElementById('bcw-evo-sched-pill');
				if (schedPillEl) {
					schedPillEl.textContent = '🗓 Обучение: ' + schedLabel;
					schedPillEl.className = 'bcw-live-chip ' + ((st.schedule && st.schedule.enabled) ? 'ok' : '');
				}
				if (typeof scheduleSubValEl !== 'undefined' && scheduleSubValEl) {
					scheduleSubValEl.textContent = '🗓 Обучение: ' + schedLabel;
				}
				if (summary) {
					var live = st.running || (typeof st.log_age_sec === 'number' && st.log_age_sec <= 20);
					var runState = '';
					if (live) {
						runState = ' · ⏳ ' + (st.phase || 'выполняется');
						if (st.progress_total) runState += ' (' + (st.progress_done || 0) + '/' + st.progress_total + ')';
						if (!st.running) runState += ' (по журналу)';
					}
					var nlText = '';
					if (st.nightly_last && st.nightly_last.ts) {
						var rShort = {
							'service healthy': 'сервис здоров',
							'busy': 'шёл другой скан',
							'no enabled targets': 'нет вкл. пресетов',
							'service stopped': 'служба остановлена',
							'unhealthy': 'авторемонт',
							'sunday': 'Вс-профилактика',
							'daily': 'ежедневно'
						};
						var nr = rShort[st.nightly_last.reason] || st.nightly_last.reason || '';
						nlText = ' · cron ' + fmtStamp(st.nightly_last.ts) + (nr ? (' (' + nr + ')') : '');
					}
					summary.textContent = 'Провайдер: ' + fmtProviderLabel(st.provider) +
						' · проверенных: ' + (st.total_genomes || 0) +
						' · прогон: ' + fmtStamp(st.last_run) +
						' · след. обучение: ' + fmtStamp(st.next_run) +
						nlText +
						(st.corrupt ? ' · ⚠ повреждённый genomes.json перенесён в резерв' : '') +
						runState;
				}

				renderEvoMemory(st);

				// журнал прогона: показываем только если он есть (во время работы раскрываем спойлер)
				fs.read('/tmp/bcw_evolve.log').then(function(txt) {
					var wrap = document.getElementById('bcw-evo-logwrap');
					var pre = document.getElementById('bcw-evo-log');
					var logBadgeEl = document.getElementById('bcw-evo-log-badge');
					if (!wrap || !pre) return;
					var body = (txt || '').trim();
					if (body) {
						var lines = body.split('\n');
						pre.textContent = lines.slice(-60).join('\n');
						wrap.style.display = '';
						if (live) { try { wrap.open = true; } catch (e) {} }
						if (logBadgeEl) {
							logBadgeEl.textContent = live ? '⏳ идёт прогон' : (lines.length + ' строк');
							logBadgeEl.className = 'bcw-live-chip ' + (live ? 'warn' : 'ok');
						}
					} else {
						wrap.style.display = 'none';
					}
				}).catch(function() {
					var wrap = document.getElementById('bcw-evo-logwrap');
					if (wrap) wrap.style.display = 'none';
				});

				// Память стратегий меняется после прогона эволюции — обновляем
				// панель сразу, как только прогон завершился.
				if (!st.running && lastEvoRunning && typeof memoryPanelRefresh === 'function') memoryPanelRefresh();
				lastEvoRunning = !!st.running;
				if (evoStopBtn) {
					var isLive = !!(st.running || live);
					evoStopBtn.style.display = isLive ? '' : 'none';
					evoStopBtn.disabled = !isLive;
				}
				if (evoStartBtn) evoStartBtn.disabled = !!(st.running || live);
				// issue #12: эволюция в режиме «спросить» оставляет предложение.
				if (!live && !evoSuggestionShown) {
					fs.exec(HELPER_BIN, ['evolve_suggestion']).then(function(r2) {
						var sug = null;
						try { sug = JSON.parse(String((r2 && r2.stdout) || '{}')); } catch (e) {}
						if (sug && sug.exists) { evoSuggestionShown = true; showSuggestionModal(sug); }
					}).catch(function() {});
				}
				if (live) {
					scheduleEvoPoll(4000);
				}
			}).catch(function() {
				if (lastEvoRunning && evoPollRetry < 15) {
					evoPollRetry++;
					scheduleEvoPoll(5000);
				}
			});
		}

		// -------- Встроенный обход DNS-блокировок (DoH-мост RFC 8484) --------
		function buildDohBypassCard() {
			var sw = makeToggleSwitch(true, function(v) { saveConfig(v ? '1' : '0', modeSel.value, cfCleanSw.checked ? '1' : '0'); }, 'Встроенный обход DNS (DoH)');
			var cfCleanSw = makeToggleSwitch(true, function(v) { saveConfig(sw.checked ? '1' : '0', modeSel.value, v ? '1' : '0'); }, 'Cloudflare Clean-Edge');
			var modeSel = E('select', { class: 'bcw-select', id: 'bcw-doh-mode-select' }, [
				E('option', { value: 'all' }, 'Все домены активных пресетов (рекомендуется)'),
				E('option', { value: 'blocked' }, 'Только DNS-заблокированные (авто)')
			]);
			var statusEl = E('div', { style: 'font-size:12.5px;line-height:1.5;margin-bottom:6px;' }, 'Загрузка состояния…');
			var detailEl = E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);line-height:1.45;' }, '');
			var syncBtn = E('button', { type: 'button', class: 'bcw-diag-btn', id: 'bcw-doh-sync-btn' }, '🔄 Синхронизировать DNS');
			var busy = false;

			function render(st) {
				lastDohStatusData = st || null;
				updateDohBadge();
				if (!st || !st.ok) {
					statusEl.style.color = '#e06c75';
					statusEl.textContent = '✗ Нет ответа helper';
					return;
				}
				sw.setSilent(!!st.enabled);
				cfCleanSw.setSilent(st.cf_clean !== false);
				modeSel.value = (st.mode === 'blocked') ? 'blocked' : 'all';
				if (!st.binary_supported) {
					statusEl.style.color = '#e5c07b';
					statusEl.textContent = '⚠ Бинарник blockcheckw не поддерживает dns-proxy — обновите пакет';
				} else if (!st.enabled) {
					statusEl.style.color = '#abb2bf';
					statusEl.textContent = '⚪ Выключено · используется штатный DNS роутера';
				} else if (st.running) {
					statusEl.style.color = '#98c379';
					statusEl.textContent = '✅ DoH-мост активен (127.0.0.1:' + (st.port || 5354) + ') · защищено доменов: ' + (st.domains_count || 0);
				} else {
					statusEl.style.color = '#e5c07b';
					statusEl.textContent = '⚠ Включено, но процесс DoH-моста не запущен (перезапустите службу)';
				}
				var parts = [];
				parts.push('режим: ' + (st.mode === 'blocked' ? 'только заблокированные' : 'все домены активных пресетов'));
				parts.push('апстримы: 1.1.1.1 / 8.8.8.8 / 9.9.9.9');
				if (st.cf_clean !== false) {
					parts.push('Cloudflare Clean-Edge: ' + (st.cf_edges ? st.cf_edges.split(',').slice(0, 2).join(', ') : 'автоподбор'));
				} else {
					parts.push('Cloudflare Clean-Edge: выкл');
				}
				if (st.skipped_foreign > 0) parts.push('пропущено чужих правил: ' + st.skipped_foreign);
				detailEl.textContent = parts.join(' · ');
				syncBtn.disabled = busy || !st.enabled;
				modeSel.disabled = busy || !st.enabled;
				cfCleanSw.disabled = busy || !st.enabled;
			}

			function refresh() {
				fs.exec(HELPER_BIN, ['doh_status']).then(function(res) {
					var st = null; try { st = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
					render(st);
				}).catch(function() { render(null); });
			}

			function saveConfig(enVal, modeVal, cfCleanVal) {
				if (busy) return;
				busy = true;
				sw.classList.add('bcw-switch-busy');
				syncBtn.disabled = true;
				modeSel.disabled = true;
				cfCleanSw.disabled = true;
				var args = ['doh_config_set', '--enabled', enVal, '--mode', modeVal];
				if (cfCleanVal !== undefined && cfCleanVal !== null) {
					args.push('--cf-clean', cfCleanVal);
				}
				fs.exec(HELPER_BIN, args).then(function(res) {
					busy = false;
					sw.classList.remove('bcw-switch-busy');
					var st = null; try { st = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
					if (st && st.ok) {
						render(st);
						ui.addNotification(null, E('p', {}, enVal === '1'
							? ('🛡 Обход DNS (DoH) обновлён · доменов под защитой: ' + (st.domains_count || 0))
							: '⚪ Встроенный обход DNS (DoH) выключен'), 'info');
					} else {
						ui.addNotification(null, E('p', {}, '⚠ Не удалось обновить настройки DoH'), 'warning');
						refresh();
					}
				}).catch(function() {
					busy = false;
					sw.classList.remove('bcw-switch-busy');
					refresh();
				});
			}

			modeSel.addEventListener('change', function() {
				saveConfig(sw.checked ? '1' : '0', modeSel.value, cfCleanSw.checked ? '1' : '0');
			});

			syncBtn.addEventListener('click', function() {
				if (busy) return;
				busy = true;
				syncBtn.disabled = true;
				syncBtn.textContent = '⏳ Синхронизирую…';
				fs.exec(HELPER_BIN, ['doh_sync']).then(function(res) {
					busy = false;
					syncBtn.textContent = '🔄 Синхронизировать DNS';
					var out = null; try { out = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
					if (out && out.ok) {
						ui.addNotification(null, E('p', {}, '✓ DNS синхронизирован · под DoH-защитой доменов: ' + (out.domains_count || 0)), 'info');
					}
					refresh();
				}).catch(function() {
					busy = false;
					syncBtn.textContent = '🔄 Синхронизировать DNS';
					refresh();
				});
			});

			var card = E('div', { class: 'bcw-card bcw-diag-card', id: 'bcw-doh-bypass-card' }, [
				E('div', { class: 'bcw-diag-card-hdr' }, [
					E('h3', { class: 'bcw-diag-card-title' }, '🛡 Встроенный обход DNS (DoH)'),
					sw
				]),
				E('div', { class: 'bcw-diag-card-desc' },
					'Обходит DNS-цензуру провайдера и НСДИ (ns1.cascadedns.local / ERR_NAME_NOT_RESOLVED) для доменов и всех поддоменов включённых пресетов через собственный локальный DoH-мост (RFC 8484). Автоматически перенаправляет проблемные подсети Cloudflare (104.21/172.67, Error 522 / обрыв 16 КБ) на живые Anycast-узлы и фильтрует ECH/HTTPS-записи. Чужие правила steer / Podkop / AdGuardHome и российские сайты не затрагиваются.'),
				E('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:8px;' }, [
					E('span', { style: 'font-size:12.5px;color:var(--bcw-text-main);font-weight:500;' }, 'Режим:'),
					modeSel
				]),
				E('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-bottom:8px;' }, [
					E('span', { style: 'font-size:12px;color:var(--bcw-text-muted);' }, 'Cloudflare Clean-Edge (обход 522 / 16 КБ для RuTracker и др.):'),
					cfCleanSw
				]),
				statusEl,
				detailEl,
				E('div', { class: 'bcw-diag-card-footer' }, [syncBtn])
			]);
			setTimeout(refresh, 900);
			return card;
		}

		// -------- Проверка YouTube: измерение без вмешательства --------
		// issue #8: googlevideo dead clusters (default off) — fast TCP RST instead of
		// 20s SYN-drop timeouts. The map is built by helper (watch pages -> DNS ->
		// TCP:443, 2 attempts); /24 only when >=2 dead and 0 alive.
		function buildDeadClustersCard() {
			var sw = makeToggleSwitch(false, function(v) { setEnabled(v); }, "Фильтр мёртвых кластеров googlevideo");
			var statusEl = E("div", { style: "font-size:12.5px;line-height:1.5;margin-bottom:6px;" }, "Загрузка состояния…");
			var detailEl = E("div", { style: "font-size:11.5px;color:var(--bcw-text-muted);line-height:1.45;" }, "");
			var listEl = E("div", { style: "font-family:ui-monospace,monospace;font-size:11px;color:#abb2bf;margin-top:6px;white-space:pre-wrap;max-height:110px;overflow:auto;" }, "");
			var scanBtn = E("button", { type: "button", class: "bcw-diag-btn" }, "🔄 Пересканировать");
			var running = false, pollTimer = null, wantPoll = null, card;
			function fmtTs(ts) {
				if (!ts) return "—";
				try { return new Date(ts * 1000).toLocaleString(); } catch (e) { return String(ts); }
			}
			function errText(code) {
				switch (String(code || "")) {
					case "": return "";
					case "no_alive": return " живых IP не найдено — карта не изменена (freeze)";
					case "no_hosts": return " не удалось собрать хосты — карта не изменена";
					case "no_pairs": return " DNS не дал IP — карта не изменена";
					case "nft_failed": return " nft-правило не применилось";
					case "service_stopped": return " служба остановлена — правило не применялось";
					case "build_failed": return " ошибка сборки карты";
					case "module_missing": return " модуль dead_clusters.lua не установлен — обновите службу";
					case "lua_missing": return " интерпретатор lua не найден";
					default: return " " + code;
				}
			}
			function render(st) {
				if (!st) { statusEl.style.color = "#e06c75"; statusEl.textContent = "✗ Нет ответа helper"; return; }
				running = !!st.running;
				sw.setSilent(!!st.enabled);
				var txt;
				if (st.running) txt = "⏳ Сканирую googlevideo-подсети…";
				else if (!st.enabled) txt = "⚪ Выключено · по умолчанию не фильтруем";
				else if (st.error) txt = "⚠ Включено, но" + errText(st.error);
				else if (st.elements_count > 0) txt = "✅ Включено · мёртвых IP: " + st.dead + " · живых: " + st.alive + " · правил: " + st.elements_count;
				else txt = "✅ Включено · мёртвых IP пока нет (" + st.alive + " живых проверено)";
				statusEl.textContent = txt;
				statusEl.style.color = st.error ? "#e5c07b" : (st.enabled ? "#98c379" : "#abb2bf");
				var parts = [];
				parts.push("таблица nft: " + (st.nft_active ? "активна" : "нет"));
				parts.push("элементов: " + (st.elements_count || 0));
				parts.push("подсетей /24: " + (st.subnets || 0));
				parts.push("скан: " + fmtTs(st.last_scan));
				if (st.duration) parts.push("за " + st.duration + " с");
				if (st.frozen) parts.push("freeze активен");
				detailEl.textContent = parts.join(" · ");
				var items = st.elements || [];
				listEl.textContent = items.length ? items.join("\n") : (st.enabled && st.elements_count === 0 ? "Активных подсетей нет — правило не создаётся." : "");
				scanBtn.disabled = !st.enabled || st.running;
				if (st.running) { if (pollTimer) clearTimeout(pollTimer); pollTimer = setTimeout(refresh, 4000); }
			}
			function watchScan() {
				if (wantPoll) clearInterval(wantPoll);
				var n = 0;
				wantPoll = setInterval(function() {
					n++;
					refresh();
					if (n >= 20) { clearInterval(wantPoll); wantPoll = null; }
				}, 3000);
			}
			function refresh() {
				fs.exec(HELPER_BIN, ["dead_clusters_status"]).then(function(res) {
					var st = null; try { st = JSON.parse((res && res.stdout) || "{}"); } catch (e) {}
					render(st);
				}).catch(function() { render(null); });
			}
			function setEnabled(v) {
				sw.classList.add("bcw-switch-busy");
				fs.exec(HELPER_BIN, ["dead_clusters_toggle", v ? "1" : "0"]).then(function(res) {
					sw.classList.remove("bcw-switch-busy");
					var out = null; try { out = JSON.parse((res && res.stdout) || "{}"); } catch (e) {}
					if (!out || !out.success) {
						ui.addNotification(null, E("p", {}, "Не удалось переключить фильтр мёртвых кластеров: " + ((out && out.error) || "ошибка")), "warning");
						sw.setSilent(!v);
						return;
					}
					ui.addNotification(null, E("p", {}, v ? "Фильтр мёртвых кластеров включён; карта строится в фоне" : "Фильтр мёртвых кластеров выключен, RST-правило снято"), "info");
					refresh();
					if (v) watchScan();
				}).catch(function() { sw.classList.remove("bcw-switch-busy"); });
			}
			scanBtn.addEventListener("click", function() {
				scanBtn.disabled = true;
				fs.exec(HELPER_BIN, ["dead_clusters_scan_bg"]).then(function(res) {
					var out = null; try { out = JSON.parse((res && res.stdout) || "{}"); } catch (e) {}
					if (out && out.busy) ui.addNotification(null, E("p", {}, "Скан уже выполняется"), "info");
					refresh();
					watchScan();
				}).catch(function() { refresh(); });
			});
			card = E("div", { class: "bcw-card bcw-diag-card", id: "bcw-dead-clusters-card" }, [
				E("div", { class: "bcw-diag-card-hdr" }, [
					E("h3", { class: "bcw-diag-card-title" }, "☠️ Мёртвые кластеры googlevideo"),
					sw
				]),
				E("div", { class: "bcw-diag-card-desc" },
					"Если видео или Shorts зависают на старте: ТСПУ дропает SYN/TLS к части googlevideo-узлов. Модуль находит мёртвые и тормозящие (>1.8 с TLS) IP как плановым сканом, так и на лету из conntrack, и мгновенно отвечает RST, чтобы плеер переключился на живой узел."),
				statusEl, detailEl, listEl,
				E("div", { class: "bcw-diag-card-footer" }, [scanBtn])
			]);
			// Не трогаем helper во время первого рендера: страница должна
			// отрисоваться сразу даже на медленном rpcd/скане.
			setTimeout(refresh, 1200);
			return card;
		}

		function buildAuditCard() {
			var auditOut = E('div', { id: 'bcw-audit-out', style: 'font-size: 12.5px; line-height: 1.5; display: none;' });
			var auditBtn = E('button', {
				type: 'button',
				class: 'bcw-diag-btn bcw-diag-btn-primary', id: 'bcw-audit-btn',
				click: function() {
					var self = this;
					self.disabled = true;
					auditOut.style.display = 'block';
					auditOut.textContent = '⏳ Проверяю YouTube (веб, превью, API, CDN)...';
					auditOut.style.color = 'var(--bcw-text-muted)';
					runLongHelper(['youtube_audit'], 120).then(function(res) {
						if (res.cancelled) { self.disabled = false; auditOut.textContent = '⏹ Проверка отменена'; auditOut.style.color = 'var(--bcw-warn)'; return; }
						self.disabled = false;
						var d = null;
						try { d = JSON.parse(res.stdout); } catch (e) {}
						if (!d) { auditOut.textContent = '✗ Не удалось получить ответ'; auditOut.style.color = 'var(--bcw-danger)'; return; }
						var isWarn = (!d.ok) || (d.geo && d.geo.mismatch) || d.advice === 'data_phase_hint';
						var summary = (isWarn ? '⚠ ' : '✓ ') + (d.advice_text || '') + ' (' + d.score + '/' + d.total + ')';
						if (d.geo && d.geo.web_gl && d.geo.api_gl) {
							summary += '\nРегион: веб=' + d.geo.web_gl + ', API(youtubei)=' + d.geo.api_gl +
								(d.geo.api_conn_ms ? (' · TCP ' + d.geo.api_conn_ms + ' мс / TLS ' + (d.geo.api_tls_ms || 0) + ' мс') : '');
						}
						if (d.data_phase_protected === true) {
							summary += '\nЗащита потока (Shorts/Onesie): активна (wssize / data_phase_shield)';
						}
						auditOut.style.whiteSpace = 'pre-line';
						auditOut.textContent = summary;
						auditOut.style.color = isWarn ? 'var(--bcw-warn)' : 'var(--bcw-good)';
					}).catch(function() {
						self.disabled = false;
						auditOut.textContent = '✗ Ошибка проверки';
						auditOut.style.color = 'var(--bcw-danger)';
					});
				}
			}, '▶ Проверить YouTube');
			var card = E('div', { class: 'bcw-card bcw-diag-card', id: 'bcw-audit-card' }, [
				E('div', { class: 'bcw-diag-card-hdr' }, [
					E('h3', { class: 'bcw-diag-card-title' }, '📺 Проверка YouTube')
				]),
				E('div', { class: 'bcw-diag-card-desc' },
					'Проверяет веб, превью, API и CDN. Ничего не меняет и чужие службы не трогает.'),
				auditOut,
				E('div', { class: 'bcw-diag-card-footer' }, [auditBtn])
			]);
			return card;
		}

		function buildServiceOverlapCard() {
			var scopeCb = E('input', { type: 'checkbox', style: 'margin:0;cursor:pointer;' });
			var metaEl = E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, '');
			var bodyEl = E('div', { style: 'display:flex;flex-direction:column;gap:8px;' }, '');
			var runBtn = E('button', { type: 'button', class: 'bcw-diag-btn bcw-diag-btn-primary', id: 'bcw-overlap-btn' }, '🔍 Проверить пересечения');

			function copyPlain(text, okMsg) {
				function done() { ui.addNotification(null, E('p', {}, '✓ ' + okMsg), 'info'); }
				function fallback() {
					try {
						var ta = document.createElement('textarea');
						ta.value = text;
						ta.style.position = 'fixed';
						ta.style.opacity = '0';
						document.body.appendChild(ta);
						ta.select();
						document.execCommand('copy');
						document.body.removeChild(ta);
						done();
					} catch (e) {
						ui.addNotification(null, E('p', {}, 'Не удалось скопировать в буфер'), 'warning');
					}
				}
				if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(text).then(done).catch(fallback);
				} else {
					fallback();
				}
			}

			function statusMeta(st) {
				switch (st) {
					case 'partial_conflict': return { icon: '🔴', cls: 'bad', border: 'rgba(224,108,117,0.45)', bg: 'rgba(224,108,117,0.08)' };
					case 'dns_issue': return { icon: '🟠', cls: 'warn', border: 'rgba(229,192,123,0.45)', bg: 'rgba(229,192,123,0.08)' };
					case 'full_tunnel': return { icon: '🟡', cls: 'warn', border: 'rgba(229,192,123,0.35)', bg: 'rgba(229,192,123,0.06)' };
					default: return { icon: '🟢', cls: 'ok', border: 'var(--bcw-border-sub)', bg: 'transparent' };
				}
			}

			function domainIcon(st) {
				if (st === 'direct') return '🟢';
				if (st === 'proxy' || st === 'fakeip') return '🔴';
				if (st === 'tunnel') return '🟡';
				if (st === 'dns_blocked') return '🟠';
				return '⚪';
			}

			function renderOverlap(d) {
				metaEl.innerHTML = '';
				bodyEl.innerHTML = '';
				if (!d || !d.ok) {
					metaEl.textContent = (d && d.cached === false)
						? 'Проверка ещё не запускалась — нажмите «🔍 Проверить пересечения».'
						: '✗ Не удалось выполнить проверку пересечений.';
					return;
				}
				lastOverlapAuditData = d;
				if (typeof updateOverlapBadge === 'function') updateOverlapBadge();

				var svcs = d.detected_services || [];
				if (svcs.length) {
					metaEl.appendChild(E('span', { style: 'font-weight:600;color:var(--bcw-text-main);' }, 'На роутере найдены:'));
					svcs.forEach(function(s) {
						metaEl.appendChild(E('span', { class: 'bcw-live-chip' }, s.name + (s.detail ? (' · ' + s.detail) : '')));
					});
				} else {
					metaEl.appendChild(E('span', { class: 'bcw-live-chip ok' }, 'Сторонних прокси/туннелей не обнаружено'));
				}
				var sm = d.summary || {};
				if (sm.conflicts > 0) metaEl.appendChild(E('span', { class: 'bcw-live-chip bad' }, '🔴 конфликтов: ' + sm.conflicts));
				if (sm.dns_issues > 0) metaEl.appendChild(E('span', { class: 'bcw-live-chip warn' }, '🟠 DNS: ' + sm.dns_issues));
				if (sm.full_tunnel > 0) metaEl.appendChild(E('span', { class: 'bcw-live-chip warn' }, '🟡 в туннеле: ' + sm.full_tunnel));
				if (sm.clean > 0) metaEl.appendChild(E('span', { class: 'bcw-live-chip ok' }, '🟢 чисто: ' + sm.clean));
				if (d.checked_at) {
					try {
						metaEl.appendChild(E('span', { style: 'margin-left:auto;font-size:11px;' }, 'проверено: ' + new Date(d.checked_at * 1000).toLocaleTimeString()));
					} catch (e) {}
				}

				var presets = d.presets || [];
				if (!presets.length) {
					bodyEl.appendChild(E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);' }, 'Нет включённых пресетов для проверки. Включите пресет или поставьте галочку «Проверять все пресеты».'));
					return;
				}

				presets.forEach(function(p) {
					var m = statusMeta(p.status);
					var det = E('details', {
						style: 'border:1px solid ' + m.border + ';background:' + m.bg + ';border-radius:10px;padding:8px 12px;'
					});
					if (p.status === 'partial_conflict' || p.status === 'dns_issue') det.setAttribute('open', 'open');

					var sum = E('summary', {
						style: 'cursor:pointer;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;font-weight:600;color:var(--bcw-text-title);list-style:none;'
					}, [
						E('span', {}, m.icon + ' ' + p.name + (p.enabled ? '' : ' (выкл)')),
						E('span', { class: 'bcw-live-chip ' + m.cls, style: 'font-weight:500;' }, p.status_label || p.status)
					]);
					det.appendChild(sum);

					var rowsWrap = E('div', { style: 'margin-top:8px;display:flex;flex-direction:column;gap:4px;font-size:12px;' });
					(p.domains || []).forEach(function(dom) {
						rowsWrap.appendChild(E('div', {
							style: 'display:flex;flex-wrap:wrap;gap:6px;align-items:baseline;font-family:ui-monospace,monospace;font-size:11.5px;padding:3px 6px;border-radius:6px;background:rgba(0,0,0,0.14);'
						}, [
							E('span', {}, domainIcon(dom.status)),
							E('span', { style: 'font-weight:600;color:var(--bcw-text-title);min-width:190px;' }, dom.domain),
							E('span', { style: 'color:var(--bcw-text-main);' }, dom.via || dom.status),
							dom.detail ? E('span', { style: 'color:var(--bcw-text-muted);' }, '· ' + dom.detail) : ''
						]));
					});
					det.appendChild(rowsWrap);

					if (p.advice) {
						det.appendChild(E('div', { style: 'margin-top:8px;font-size:12px;color:var(--bcw-text-main);line-height:1.45;' }, p.advice));
					}

					var excl = p.exclude_domains || [];
					if (excl.length && p.status !== 'clean') {
						var btnCopyList = E('button', {
							type: 'button',
							class: 'bcw-btn-sm cbi-button cbi-button-neutral',
							click: function() {
								copyPlain(excl.join('\n'), 'Скопировано ' + excl.length + ' доменов для исключений прокси/DNS');
							}
						}, '📋 Скопировать домены (' + excl.length + ')');
						var btnCopySingbox = E('button', {
							type: 'button',
							class: 'bcw-btn-sm cbi-button cbi-button-neutral',
							click: function() {
								var rule = JSON.stringify({ domain_suffix: excl, outbound: 'direct' }, null, 2);
								copyPlain(rule, 'Скопировано JSON-правило direct для sing-box / Podkop');
							}
						}, '{} JSON (sing-box)');
						det.appendChild(E('div', { style: 'margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;' }, [btnCopyList, btnCopySingbox]));
					}
					bodyEl.appendChild(det);
				});
			}

			runBtn.addEventListener('click', function() {
				runBtn.disabled = true;
				runBtn.textContent = '⏳ Проверяю пересечения…';
				metaEl.textContent = '⏳ Анализирую dnsmasq, конфиги прокси, маршруты и TCP/TLS-задержки…';
				bodyEl.innerHTML = '';
				var args = ['service_overlap_audit'];
				if (scopeCb.checked) args.push('--all');
				runLongHelper(args, 90).then(function(res) {
					runBtn.disabled = false;
					runBtn.textContent = '🔍 Проверить пересечения';
					if (res && res.cancelled) { metaEl.textContent = '⏹ Проверка отменена'; return; }
					var d = null;
					try { d = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
					renderOverlap(d);
				}).catch(function() {
					runBtn.disabled = false;
					runBtn.textContent = '🔍 Проверить пересечения';
					metaEl.textContent = '✗ Ошибка запуска проверки';
				});
			});

			setTimeout(function() {
				fs.exec(HELPER_BIN, ['service_overlap_audit', '--cached-only']).then(function(res) {
					var d = null;
					try { d = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
					if (d && d.ok) renderOverlap(d);
					else metaEl.textContent = 'Нажмите «🔍 Проверить пересечения», чтобы найти домены пресетов, попадающие в Podkop / sing-box / Xray / PBR / AdGuardHome.';
				}).catch(function() {});
			}, 1500);

			return E('div', { class: 'bcw-card bcw-diag-card bcw-diag-card-full', id: 'bcw-overlap-card' }, [
				E('div', { class: 'bcw-diag-card-hdr' }, [
					E('h3', { class: 'bcw-diag-card-title' }, '🔀 Пересечения со сторонними службами'),
					E('label', { style: 'display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--bcw-text-muted);cursor:pointer;' }, [
						scopeCb,
						'Проверять все пресеты (включая выключенные)'
					])
				]),
				E('div', { class: 'bcw-diag-card-desc' },
					'Находит домены ваших пресетов, которые перехватываются сторонним прокси, VPN-туннелем или DNS-фильтром на роутере (Podkop, sing-box, Xray, PBR, AdGuardHome) и вызывают рекламу в РФ, мёртвые GGC или залипание видео. Строго read-only — чужие службы не изменяет.'),
				metaEl,
				bodyEl,
				E('div', { class: 'bcw-diag-card-footer' }, [runBtn])
			]);
		}

		var triggerDeepYtProbe = null;

		function buildDeepDpiDiagCard() {
			var statusChip = E('span', { class: 'bcw-live-chip' }, 'Не проверялось');
			var metaEl = E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);display:flex;flex-wrap:wrap;gap:6px;align-items:center;' }, '');
			var bodyEl = E('div', { style: 'display:flex;flex-direction:column;gap:10px;' }, '');
			var runFullBtn = E('button', { type: 'button', class: 'bcw-diag-btn bcw-diag-btn-primary', id: 'bcw-deep-diag-btn' }, '▶ Быстрая диагностика (~15 с)');
			var runYtBtn = E('button', { type: 'button', class: 'bcw-diag-btn', id: 'bcw-yt-delivery-btn' }, '🎬 Видеопоток YouTube (~5 с)');

			function badgeClsForOverall(st) {
				if (st === 'OK' || st === 'DELIVERY_OK' || st === 'FALLBACK_OK') return 'ok';
				if (st === 'DELIVERY_SLOW' || st === 'FALLBACK_SLOW' || st === 'PARTIAL_TLS' || st === 'STALE_CONTEXT') return 'warn';
				return 'bad';
			}

			function overallLabel(st) {
				var m = {
					OK: '✓ Аномалий не найдено',
					STALE_CONTEXT: '⚠ Маршрут изменился во время теста',
					SPOOF_SUSPECT: '🔴 Подозрение на подмену DNS',
					TCP16_DROP: '🔴 Обрыв TCP 16–20 КБ (ТСПУ)',
					DPI_POST_HS: '🔴 Сброс после TLS handshake (RST_POST)',
					DPI_BLOCK: '🔴 Сброс TLS после ClientHello (RST_CH)',
					DELIVERY_STALLS: '🟠 Залипание видеопотока (паузы >= 500 мс)',
					DELIVERY_SLOW: '🟡 Медленный видеопоток GGC',
					DELIVERY_BLOCKED: '🔴 Видеопоток YouTube заблокирован',
					DELIVERY_OK: '✓ Видеопоток GGC в норме',
					FALLBACK_OK: '✓ Резервный тест статики OK',
					FALLBACK_SLOW: '🟡 Низкая скорость (fallback)',
					FALLBACK_STALLS: '🟠 Паузы на статике (fallback)',
					FALLBACK_FAIL: '🔴 Ошибка fallback-проверки',
					PARTIAL_TLS: '🟡 Частичная блокировка TLS (1.2 vs 1.3)'
				};
				return m[st] || st || 'Неизвестно';
			}

			function tcp16Meta(st) {
				if (st === 'TCP16_OK') return { cls: 'ok', text: '✓ TCP 16–20 КБ: OK (порог >= 32 КБ пройден)' };
				if (st === 'TCP16_DROP') return { cls: 'bad', text: '🔴 TCP 16–20 КБ: ОБРЫВ В ОКНЕ 12–24 КБ' };
				if (st === 'TCP16_INCONCLUSIVE') return { cls: 'warn', text: '⚪ TCP 16–20 КБ: короткий EOF (не ТСПУ)' };
				return { cls: 'bad', text: '🔴 TCP 16–20 КБ: ошибка соединения' };
			}

			function shortCell(st) {
				if (st === 'TCP_TIMEOUT') return 'TIMEOUT';
				return st || '?';
			}

			function cellStyle(st) {
				if (st === 'OK') return 'color:#4ec9b0;font-weight:600;';
				if (st === 'RST_POST' || st === 'DRP_POST' || st === 'RST_CH' || st === 'DRP_CH' || st === 'TCP_RST' || st === 'SPOOF_SUSPECT' || st === 'DOH_BLOCK')
					return 'color:#f44747;font-weight:700;';
				if (st === 'DIFFERENT_POOL' || st === 'PARTIAL_TLS' || st === 'TLS_ALERT')
					return 'color:#dcdcaa;font-weight:600;';
				return 'color:var(--bcw-text-muted);';
			}

			function renderYoutubeSection(yt) {
				if (!yt) return null;
				var okCls = badgeClsForOverall(yt.status);
				var modeText = yt.stream_mode === 'videoplayback'
					? ('Реальный видеопоток (' + (yt.extraction_source || 'innertube') + ')')
					: ('Fallback-статика (' + (yt.extraction_status || 'CIPHER_REQUIRED') + ')');
				var ggcText = yt.ggc_cluster
					? (yt.ggc_cluster + (yt.ggc_204_ms != null ? (' · /generate_204: ' + yt.ggc_204_ms + ' мс') : ''))
					: 'не определён';
				return E('div', {
					style: 'border:1px solid var(--bcw-border-sub);border-radius:10px;padding:12px 14px;background:rgba(0,0,0,0.12);display:flex;flex-direction:column;gap:8px;'
				}, [
					E('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;' }, [
						E('div', { style: 'font-size:13px;font-weight:700;color:var(--bcw-text-title);' }, '🎬 Доставка видео YouTube (256 КБ Range)'),
						E('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;' }, [
							E('span', { class: 'bcw-live-chip ' + okCls }, overallLabel(yt.status)),
							E('span', { class: 'bcw-live-chip' }, modeText)
						])
					]),
					E('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;' }, [
						E('div', { style: 'background:rgba(0,0,0,0.18);border-radius:6px;padding:8px 10px;' }, [
							E('div', { style: 'font-size:11px;color:var(--bcw-text-muted);' }, 'TTFB'),
							E('div', { style: 'font-size:14px;font-weight:700;color:var(--bcw-text-title);' }, String(yt.ttfb_ms || 0) + ' мс')
						]),
						E('div', { style: 'background:rgba(0,0,0,0.18);border-radius:6px;padding:8px 10px;' }, [
							E('div', { style: 'font-size:11px;color:var(--bcw-text-muted);' }, 'Goodput (чистая)'),
							E('div', { style: 'font-size:14px;font-weight:700;color:var(--bcw-text-title);' }, String(yt.median_goodput_mbps || yt.goodput_mbps || 0) + ' Мбит/с')
						]),
						E('div', { style: 'background:rgba(0,0,0,0.18);border-radius:6px;padding:8px 10px;' }, [
							E('div', { style: 'font-size:11px;color:var(--bcw-text-muted);' }, 'Макс. пауза'),
							E('div', { style: 'font-size:14px;font-weight:700;color:' + ((yt.max_gap_ms || 0) >= 500 ? '#f44747' : 'var(--bcw-text-title)') + ';' }, String(yt.max_gap_ms || 0) + ' мс')
						]),
						E('div', { style: 'background:rgba(0,0,0,0.18);border-radius:6px;padding:8px 10px;' }, [
							E('div', { style: 'font-size:11px;color:var(--bcw-text-muted);' }, 'Залипания (>=500мс)'),
							E('div', { style: 'font-size:14px;font-weight:700;color:' + ((yt.stall_count || 0) > 0 ? '#f44747' : 'var(--bcw-text-title)') + ';' }, String(yt.stall_count || 0) + ' (' + String(yt.samples_count || 1) + ' пробы)')
						])
					]),
					E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);display:flex;flex-wrap:wrap;gap:12px;' }, [
						E('span', {}, 'GGC: ' + ggcText),
						E('span', { style: 'font-family:ui-monospace,monospace;' }, 'Узел: ' + (yt.stream_host || '—')),
						E('span', {}, 'HTTP ' + String(yt.http_code || 0) + ' · ' + String(yt.bytes || 0) + ' Б')
					])
				]);
			}

			function renderDeepDiag(d, isYtOnly) {
				metaEl.innerHTML = '';
				bodyEl.innerHTML = '';
				if (!d || !d.ok) {
					statusChip.className = 'bcw-live-chip warn';
					statusChip.textContent = 'Ошибка';
					metaEl.textContent = '✗ Не удалось выполнить глубокую диагностику.';
					return;
				}
				var overall = isYtOnly ? (d.status || 'UNKNOWN') : (d.overall_status || 'OK');
				statusChip.className = 'bcw-live-chip ' + badgeClsForOverall(overall);
				statusChip.textContent = overallLabel(overall);

				if (d.checked_at) {
					try {
						metaEl.appendChild(E('span', { style: 'font-size:11.5px;' }, 'Проверено: ' + new Date(d.checked_at * 1000).toLocaleTimeString()));
					} catch (e) {}
				}

				if (isYtOnly) {
					var ytCard = renderYoutubeSection(d);
					if (ytCard) bodyEl.appendChild(ytCard);
					return;
				}

				if (d.context_stable === false) {
					metaEl.appendChild(E('span', { class: 'bcw-live-chip warn' }, '⚠ Контекст маршрута/стратегии менялся во время теста'));
				} else {
					metaEl.appendChild(E('span', { class: 'bcw-live-chip ok' }, 'Маршрут стабилен'));
				}

				var ytNode = renderYoutubeSection(d.youtube_delivery);
				if (ytNode) bodyEl.appendChild(ytNode);

				if (d.tcp16) {
					var tm = tcp16Meta(d.tcp16.status);
					bodyEl.appendChild(E('div', {
						style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 12px;border:1px solid var(--bcw-border-sub);border-radius:8px;background:rgba(0,0,0,0.1);font-size:12px;'
					}, [
						E('span', { class: 'bcw-live-chip ' + tm.cls }, tm.text),
						E('span', { style: 'color:var(--bcw-text-muted);font-family:ui-monospace,monospace;' },
							String(d.tcp16.bytes || 0) + ' Б · ' + (d.tcp16.host || '—'))
					]));
				}

				if (d.tls_matrix && Array.isArray(d.tls_matrix.rows) && d.tls_matrix.rows.length) {
					var rs = d.tls_matrix.rst_stats || {};
					var hasTlsIssue = (rs.rst_ch || 0) + (rs.drp_ch || 0) + (rs.rst_post || 0) + (rs.drp_post || 0) + (rs.partial_tls || 0) > 0;
					var tlsDet = E('details', {
						style: 'border:1px solid var(--bcw-border-sub);border-radius:10px;padding:8px 12px;'
					});
					if (hasTlsIssue) tlsDet.setAttribute('open', 'open');
					tlsDet.appendChild(E('summary', {
						style: 'cursor:pointer;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12.5px;font-weight:600;color:var(--bcw-text-title);list-style:none;'
					}, [
						E('span', {}, '🛡 Матрица HTTP / TLS 1.2 / TLS 1.3 (RST_CH vs RST_POST)'),
						E('span', { class: 'bcw-live-chip ' + ((rs.rst_ch || 0) > 0 ? 'bad' : 'ok') }, 'RST_CH: ' + (rs.rst_ch || 0)),
						E('span', { class: 'bcw-live-chip ' + ((rs.rst_post || 0) > 0 ? 'bad' : 'ok') }, 'RST_POST: ' + (rs.rst_post || 0)),
						E('span', { class: 'bcw-live-chip ' + ((rs.partial_tls || 0) > 0 ? 'warn' : 'ok') }, 'TLS част.: ' + (rs.partial_tls || 0))
					]));
					var tlsRows = E('div', { style: 'margin-top:8px;display:flex;flex-direction:column;gap:4px;' });
					d.tls_matrix.rows.forEach(function(r) {
						tlsRows.appendChild(E('div', {
							style: 'display:grid;grid-template-columns:minmax(150px,1.4fr) minmax(96px,auto) minmax(96px,auto) minmax(96px,auto) minmax(105px,auto);gap:8px;align-items:center;font-family:ui-monospace,monospace;font-size:11.5px;padding:4px 8px;border-radius:6px;background:rgba(0,0,0,0.14);overflow-x:auto;'
						}, [
							E('span', { style: 'color:var(--bcw-text-title);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, r.host),
							E('span', { style: cellStyle(r.http) + 'white-space:nowrap;' }, 'HTTP:' + shortCell(r.http)),
							E('span', { style: cellStyle(r.tls12) + 'white-space:nowrap;' }, '1.2:' + shortCell(r.tls12)),
							E('span', { style: cellStyle(r.tls13) + 'white-space:nowrap;' }, '1.3:' + shortCell(r.tls13)),
							E('span', { style: cellStyle(r.verdict === 'OK' ? 'OK' : 'RST_CH') + 'white-space:nowrap;' }, r.verdict || '')
						]));
					});
					tlsDet.appendChild(tlsRows);
					bodyEl.appendChild(tlsDet);
				}

				if (d.dns_compare && Array.isArray(d.dns_compare.rows) && d.dns_compare.rows.length) {
					var ds = d.dns_compare.summary || {};
					var hasDnsIssue = (ds.spoof_suspect || 0) > 0 || (ds.doh_block || 0) > 0;
					var dnsDet = E('details', {
						style: 'border:1px solid var(--bcw-border-sub);border-radius:10px;padding:8px 12px;'
					});
					if (hasDnsIssue) dnsDet.setAttribute('open', 'open');
					dnsDet.appendChild(E('summary', {
						style: 'cursor:pointer;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12.5px;font-weight:600;color:var(--bcw-text-title);list-style:none;'
					}, [
						E('span', {}, '🌐 DNS A / AAAA: Системный vs DoH'),
						E('span', { class: 'bcw-live-chip ' + ((ds.spoof_suspect || 0) > 0 ? 'bad' : 'ok') }, 'Подмена: ' + (ds.spoof_suspect || 0)),
						E('span', { class: 'bcw-live-chip ' + ((ds.doh_block || 0) > 0 ? 'warn' : 'ok') }, 'DoH блок: ' + (ds.doh_block || 0)),
						E('span', { class: 'bcw-live-chip' }, 'CDN-пулы: ' + (ds.different_pool || 0))
					]));
					var dnsRows = E('div', { style: 'margin-top:8px;display:flex;flex-direction:column;gap:4px;' });
					d.dns_compare.rows.forEach(function(r) {
						var sysStr = (r.system && r.system.length) ? r.system.slice(0, 2).join(',') : '—';
						var dohStr = (r.doh && r.doh.length) ? r.doh.slice(0, 2).join(',') : '—';
						dnsRows.appendChild(E('div', {
							style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;font-family:ui-monospace,monospace;font-size:11.5px;padding:4px 8px;border-radius:6px;background:rgba(0,0,0,0.14);'
						}, [
							E('span', { style: 'color:var(--bcw-text-title);font-weight:600;min-width:170px;' }, r.host + ' [' + r.type + ']'),
							E('span', { style: cellStyle(r.status) }, r.status),
							E('span', { style: 'color:var(--bcw-text-muted);' }, 'sys=' + sysStr + ' · doh=' + dohStr)
						]));
					});
					dnsDet.appendChild(dnsRows);
					bodyEl.appendChild(dnsDet);
				}

				if (Array.isArray(d.recommendations) && d.recommendations.length) {
					var recWrap = E('div', {
						style: 'padding:10px 12px;border-left:3px solid var(--bcw-accent);background:rgba(86,157,245,0.08);border-radius:6px;font-size:12px;color:var(--bcw-text-main);display:flex;flex-direction:column;gap:4px;'
					}, [E('strong', { style: 'color:var(--bcw-text-title);' }, 'Рекомендации:')].concat(
						d.recommendations.map(function(txt) { return E('div', {}, '• ' + txt); })
					));
					bodyEl.appendChild(recWrap);
				}
			}

			function runDeep(mode) {
				var isYt = (mode === 'yt_delivery');
				runFullBtn.disabled = true;
				runYtBtn.disabled = true;
				statusChip.className = 'bcw-live-chip';
				statusChip.textContent = isYt ? '⏳ Замер видеопотока…' : '⏳ Идёт диагностика…';
				metaEl.textContent = isYt
					? '⏳ Извлекаю поток YouTube (Innertube) и замеряю 256 КБ чанками на GGC…'
					: '⏳ Проверяю GGC-видеопоток, TCP 16–20 КБ, TLS 1.2/1.3 (RST_CH/RST_POST) и DNS A/AAAA vs DoH…';
				var args = isYt ? ['yt_delivery'] : ['deep_diag'];
				runLongHelper(args, isYt ? 45 : 90).then(function(res) {
					runFullBtn.disabled = false;
					runYtBtn.disabled = false;
					if (res && res.cancelled) {
						statusChip.className = 'bcw-live-chip warn';
						statusChip.textContent = 'Отменено';
						metaEl.textContent = '⏹ Диагностика отменена пользователем.';
						return;
					}
					var d = null;
					try { d = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
					renderDeepDiag(d, isYt);
				}).catch(function() {
					runFullBtn.disabled = false;
					runYtBtn.disabled = false;
					statusChip.className = 'bcw-live-chip bad';
					statusChip.textContent = 'Ошибка';
					metaEl.textContent = '✗ Ошибка запуска глубокой диагностики';
				});
			}

			triggerDeepYtProbe = function() { runDeep('yt_delivery'); };
			runFullBtn.addEventListener('click', function() { runDeep('deep_diag'); });
			runYtBtn.addEventListener('click', function() { runDeep('yt_delivery'); });

			setTimeout(function() {
				fs.exec(HELPER_BIN, ['deep_diag', '--cached-only']).then(function(res) {
					var d = null;
					try { d = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
					if (d && d.ok) renderDeepDiag(d, false);
					else metaEl.textContent = 'Нажмите «▶ Быстрая диагностика (~15 с)» для проверки видеопотока YouTube, TCP 16–20 КБ, TLS и DNS без остановки службы — или «🧬 Класс ТСПУ (34 теста)» для глубокого профиля ТСПУ.';
				}).catch(function() {});
			}, 1700);

			tspuDetailsEl = E('details', {
				style: 'border:1px solid var(--bcw-border-sub);border-radius:10px;padding:10px 12px;background:rgba(0,0,0,0.08);'
			}, [
				E('summary', {
					style: 'cursor:pointer;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;font-size:12.5px;font-weight:600;color:var(--bcw-text-title);list-style:none;'
				}, [
					E('span', {}, '🧬 Класс ТСПУ провайдера (каталог 34 стратегий · приостанавливает службу)'),
					tspuMetaPillEl
				]),
				E('div', { style: 'margin-top:10px;' }, [tspuBodyEl])
			]);

			return E('div', { class: 'bcw-card bcw-diag-card bcw-diag-card-full', id: 'bcw-deep-diag-card' }, [
				E('div', { class: 'bcw-diag-card-hdr' }, [
					E('h3', { class: 'bcw-diag-card-title' }, '🔬 Диагностика ТСПУ, DPI и видеопотока YouTube'),
					statusChip
				]),
				E('div', { class: 'bcw-diag-card-desc' },
					'Быстрая диагностика (~15 с, поверх работающей службы): видеопоток YouTube (256 КБ чанками, TTFB и залипания >= 500 мс), детектор TCP 16–20 КБ, матрица TLS (RST_CH / RST_POST) и сверка DNS A/AAAA с DoH. Классификатор ТСПУ (~2 мин, с паузой службы) прогоняет 34-стратегический каталог для определения типа фильтрации.'),
				metaEl,
				bodyEl,
				tspuDetailsEl,
				E('div', { class: 'bcw-diag-card-footer' }, [runFullBtn, runYtBtn, btnTspuRun])
			]);
		}

		function switchMainTab(id) {
			if (!mainTabPanels[id]) id = 'scan';
			mainTabDefs.forEach(function(def) {
				var panel = mainTabPanels[def.id];
				if (!panel) return;
				panel.style.display = (def.id === id) ? '' : 'none';
				var btn = mainTabBar.querySelector('[data-main-tab="' + def.id + '"]');
				if (btn) {
					if (def.id === id) btn.classList.add('active');
					else btn.classList.remove('active');
				}
			});
			try { localStorage.setItem(MAIN_TAB_KEY, id); } catch (e) {}
			if (id === 'evolve') {
				refreshEvolution();
				if (typeof memoryPanelRefresh === 'function') memoryPanelRefresh();
			}
		}

		mainTabDefs.forEach(function(def) {
			mainTabBar.appendChild(E('button', {
				class: 'bcw-main-tab',
				'data-main-tab': def.id,
				click: function() { switchMainTab(def.id); }
			}, def.label));
		});

		mainLayout.appendChild(mainTabBar);
		mainTabDefs.forEach(function(def) {
			mainLayout.appendChild(mainTabPanels[def.id]);
		});

		var initialMainTab = 'scan';
		try { initialMainTab = localStorage.getItem(MAIN_TAB_KEY) || 'scan'; } catch (e) {}
		switchMainTab(initialMainTab);

		// -------- Вкладка «📋 Списки доменов» (единый источник правды) --------
		var refreshHostlistsTab = null;
		(function() {
			var hlPanel = mainTabPanels['hostlists'];
			if (!hlPanel) return;
			var hlSidebarEl = E('div', { style: 'background:var(--bcw-bg-card);border:1px solid var(--bcw-border-card);border-radius:12px;overflow:hidden;' });
			var hlEditorEl = E('div', { class: 'bcw-ws-box' });
			var selectedHlKey = 'youtube';
			var curRev = null;

			function hlIconOf(key) {
				var map = { youtube: '📺', discord: '💬', instagram: '📸', x: '𝕏', twitch: '🎮', ytapi: '🧩', user: '🌐', exclude: '🚫' };
				if (map[key]) return map[key];
				var p = PRESET_DEFS[key];
				return (p && p.icon) || '🌐';
			}

			function buildEditorFor(hl) {
				hlEditorEl.innerHTML = '';
				if (!hl) {
					hlEditorEl.appendChild(E('div', { style: 'color:var(--bcw-text-muted);font-size:13px;' }, 'Выберите список слева.'));
					return;
				}
				var count = hl.domains_count || 0;
				var isOk = hl.exists === true && hl.attached === true && hl.enabled === true && hl.service_running === true && count > 0;
				var stateText = hl.exists !== true ? 'Файл отсутствует или недоступен' :
					hl.attached !== true ? 'Список не привязан к стратегии' :
					hl.enabled !== true ? 'Привязанная стратегия выключена' :
					hl.service_running !== true ? 'Служба не запущена' :
					count === 0 ? 'Список пуст — домены не выбраны' : 'Стратегия включена; служба запущена';

				var ta = E('textarea', {
					rows: 10,
					spellcheck: 'false',
					style: 'width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;background:var(--bcw-code-bg);color:var(--bcw-text-title);border:1px solid var(--bcw-border-sub);border-radius:8px;padding:10px;'
				}, '');
				var stLine = E('div', { style: 'font-size:12px;color:var(--bcw-text-muted);' }, '⏳ Загружаю домены…');
				var btnSave = E('button', {
					type: 'button',
					class: 'bcw-diag-btn bcw-diag-btn-primary',
					click: function() {
						if (curRev === null) { stLine.textContent = '⚠ Подождите загрузки списка'; return; }
						var doms = parseDomainTokens(ta.value || '').domains;
						btnSave.disabled = true;
						stLine.textContent = '⏳ Сохраняю список и перезапускаю службу…';
						fs.exec(HELPER_BIN, ['write_hostlist', hl.key, '--revision', curRev].concat(doms.length ? doms : ['--empty'])).then(function(res) {
							var out = parseHelperJson(res);
							if (!out || out.saved !== true) throw new Error((out && out.error) || 'ошибка сохранения');
							curRev = out.revision || null;
							return getZapretInfo().then(function(info) {
								zapretInfo = info || {};
								zapretServicesData = zapretInfo.services || {};
								refreshHlCountsMap();
								syncCustomPresetsIntoDefs();
								renderTargetTiles();
								refreshStatsCounts();
								refreshHostlistsTab();
								ui.addNotification(null, E('p', {}, '✓ Список «' + hl.name + '» сохранён (' + out.count + ' дом.)'), 'info');
							});
						}).catch(function(err) {
							stLine.textContent = '✗ ' + (err && err.message ? err.message : 'ошибка');
							ui.addNotification(null, E('p', {}, '✗ ' + stLine.textContent), 'danger');
						}).then(function() { btnSave.disabled = false; });
					}
				}, '💾 Сохранить и применить');

				var btnScanThis = (hl.key !== 'exclude' && hl.key !== 'ytapi') ? E('button', {
					type: 'button',
					class: 'bcw-diag-btn',
					click: function() {
						var target = (hl.key === 'user') ? 'builtin' : (hl.key.indexOf('custom_') === 0 ? hl.key : ('preset_' + hl.key));
						selectTarget(target);
						switchMainTab('scan');
					}
				}, '🔍 Подобрать стратегию для этого списка') : null;

				var isResettable = (['youtube', 'discord', 'instagram', 'x', 'twitch', 'user', 'exclude'].indexOf(hl.key) !== -1);
				var btnResetDefault = isResettable ? E('button', {
					type: 'button',
					class: 'bcw-diag-btn',
					title: 'Заменить текущий список компактным оптимальным списком из поставки (без лишних доменов)',
					click: function() {
						if (!window.confirm('Заменить список «' + hl.name + '» оптимальным набором доменов по умолчанию? Пользовательские правки в этом списке будут заменены.')) return;
						btnResetDefault.disabled = true;
						stLine.textContent = '⏳ Восстанавливаю оптимальный список…';
						fs.exec(HELPER_BIN, ['reset_hostlist', hl.key]).then(function(res) {
							var out = parseHelperJson(res);
							if (!out || out.ok !== true) throw new Error((out && out.error) || 'ошибка сброса');
							return getZapretInfo().then(function(info) {
								zapretInfo = info || {};
								zapretServicesData = zapretInfo.services || {};
								refreshHlCountsMap();
								syncCustomPresetsIntoDefs();
								renderTargetTiles();
								refreshStatsCounts();
								refreshHostlistsTab();
								ui.addNotification(null, E('p', {}, '✓ Список «' + hl.name + '» обновлён до оптимального (' + out.count + ' дом.)'), 'info');
							});
						}).catch(function(err) {
							stLine.textContent = '✗ ' + (err && err.message ? err.message : 'ошибка');
							ui.addNotification(null, E('p', {}, '✗ ' + stLine.textContent), 'danger');
						}).then(function() { btnResetDefault.disabled = false; });
					}
				}, '↺ Оптимальный список') : null;

				var btnDelete = (hl.key.indexOf('custom_') === 0) ? E('button', {
					type: 'button',
					class: 'bcw-diag-btn bcw-diag-btn-danger',
					click: function() { confirmDeleteCustomPreset(hl.key); }
				}, '🗑 Удалить пресет') : null;

				hlEditorEl.appendChild(E('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;' }, [
					E('div', {}, [
						E('div', { style: 'font-size:15px;font-weight:700;color:var(--bcw-text-title);' }, hlIconOf(hl.key) + ' ' + hl.name),
						E('div', { style: 'font-size:11.5px;font-family:monospace;color:var(--bcw-text-muted);' }, hl.file)
					]),
					E('span', { class: 'bcw-live-chip ' + (isOk ? 'ok' : 'warn') }, stateText + ' · ' + count + ' дом.')
				]));
				hlEditorEl.appendChild(ta);
				hlEditorEl.appendChild(E('div', { style: 'font-size:11.5px;color:var(--bcw-text-muted);line-height:1.4;' },
					'Поддерживаются префиксы zapret2: !sub.domain.com — исключить поддомен из этого списка · ^domain.com — только точный домен без поддоменов'));
				hlEditorEl.appendChild(E('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;' }, [btnSave, btnScanThis, btnResetDefault, btnDelete, stLine].filter(Boolean)));

				fs.exec(HELPER_BIN, ['read_hostlist', hl.key]).then(function(res) {
					var out = parseHelperJson(res);
					if (out && out.success) {
						curRev = typeof out.revision === 'string' ? out.revision : null;
						ta.value = (out.domains || []).join('\n');
						stLine.textContent = 'Доменов: ' + out.count + ' · по одному в строке';
					} else {
						stLine.textContent = '✗ ' + ((out && out.error) || 'не удалось прочитать список');
					}
				}).catch(function() { stLine.textContent = '✗ Ошибка чтения'; });
			}

			refreshHostlistsTab = function() {
				var all = (zapretInfo && Array.isArray(zapretInfo.hostlists)) ? zapretInfo.hostlists : [];
				hlSidebarEl.innerHTML = '';

				function addGroup(title, items, withCreateBtn) {
					hlSidebarEl.appendChild(E('div', { class: 'bcw-group-hdr' }, [
						E('span', {}, title),
						withCreateBtn ? E('button', {
							type: 'button',
							class: 'bcw-mini-action-btn',
							click: function(e) { e.stopPropagation(); showCreatePresetModal(); }
						}, '＋ Создать') : null
					].filter(Boolean)));
					items.forEach(function(h) {
						hlSidebarEl.appendChild(E('div', {
							class: 'bcw-hl-row' + (selectedHlKey === h.key ? ' active' : ''),
							click: function() {
								selectedHlKey = h.key;
								refreshHostlistsTab();
							}
						}, [
							E('span', {}, hlIconOf(h.key) + ' ' + h.name),
							E('span', { class: 'bcw-chip', style: 'font-size:11px;' }, String(h.domains_count || 0))
						]));
					});
				}

				var builtins = all.filter(function(h) { return ['youtube', 'ytapi', 'discord', 'instagram', 'x', 'twitch'].indexOf(h.key) !== -1; });
				var customUsers = all.filter(function(h) { return h.key === 'user' || (h.key && h.key.indexOf('custom_') === 0); });
				var excludes = all.filter(function(h) { return h.key === 'exclude'; });

				addGroup('Встроенные сервисы', builtins, false);
				addGroup('Мои пресеты доменов', customUsers, true);
				addGroup('Глобальные исключения', excludes, false);

				var chosen = all.find(function(h) { return h.key === selectedHlKey; }) || all[0];
				if (chosen) {
					selectedHlKey = chosen.key;
					buildEditorFor(chosen);
				}
			};

			hlPanel.appendChild(E('div', { class: 'bcw-hl-layout' }, [hlSidebarEl, hlEditorEl]));
			refreshHostlistsTab();
		})();

		// -------- Вкладка «🩺 Диагностика и Система» --------
		(function() {
			var diagPanel = mainTabPanels['diagnostics'];
			if (!diagPanel) return;

			var canarySw = makeToggleSwitch(liveHealthData.canary_enabled !== false, function(v) {
				fs.exec(HELPER_BIN, ['canary_config_set', '--enabled', v ? '1' : '0', '--interval', String(canaryIvSel.value || 60)]).then(function(r) {
					var out = parseHelperJson(r);
					if (out && out.ok) {
						ui.addNotification(null, E('p', {}, v ? '✓ Фоновый сторож включён' : 'Фоновый сторож выключен'), 'info');
						refreshLiveHealth();
					}
				}).catch(function() {});
			}, 'Фоновый сторож доступности');

			var canaryIvSel = E('select', {
				class: 'bcw-select',
				style: 'height:36px;width:auto;min-width:225px;max-width:100%;font-size:12.5px;',
				change: function() {
					fs.exec(HELPER_BIN, ['canary_config_set', '--interval', String(canaryIvSel.value || 60)]).then(function() {
						refreshLiveHealth();
					}).catch(function() {});
				}
			}, [
				E('option', { value: '60' }, 'каждые 60 с (рекомендуется)'),
				E('option', { value: '180' }, 'каждые 3 мин'),
				E('option', { value: '300' }, 'каждые 5 мин')
			]);
			canaryIvSel.value = String(liveHealthData.canary_interval || 60);

			var btnFixYtApiDiag = E('button', {
				type: 'button',
				class: 'bcw-diag-btn',
				click: function() {
					btnFixYtApiDiag.disabled = true;
					runLongHelper(['fix_ytapi', '--deep'], 600).then(function(res) {
						btnFixYtApiDiag.disabled = false;
						if (res && res.cancelled) return;
						var out = parseHelperJson(res);
						if (out && out.success) ui.addNotification(null, E('p', {}, '✓ API YouTube (youtubei) открывается'), 'info');
						else ui.addNotification(null, E('p', {}, '⚠ API YouTube открыть не удалось'), 'warning');
						refreshLiveHealth();
					}).catch(function() { btnFixYtApiDiag.disabled = false; });
				}
			}, '🔧 Починить API YouTube');

			var autopilotCard = E('div', { class: 'bcw-card bcw-diag-card' }, [
				E('div', { class: 'bcw-diag-card-hdr' }, [
					E('h3', { class: 'bcw-diag-card-title' }, '🤖 Автопилот и фоновые проверки'),
					canarySw
				]),
				E('div', { class: 'bcw-diag-card-desc' },
					'Каждые N секунд лёгкая проверка опрашивает включённые пресеты, API YouTube (youtubei) и при двойном сбое запускает авторемонт. Ручные кнопки перенесены сюда для чистоты пульта.'),
				E('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;' }, [
					E('span', { style: 'font-size:12.5px;color:var(--bcw-text-main);font-weight:500;' }, 'Интервал сторожа:'),
					canaryIvSel
				]),
				E('div', { class: 'bcw-diag-card-footer' }, [btnFixYtApiDiag])
			]);

			var btnRollbackDiag = E('button', {
				type: 'button',
				class: 'bcw-diag-btn',
				title: 'Откатить к прежней конфигурации или выбрать из проверенных снимков',
				click: function() { showRollbackModal(); }
			}, [
				E('span', {}, '↩'),
				' Откат'
			]);

			var toolsCard = E('div', { class: 'bcw-card bcw-diag-card' }, [
				E('div', { class: 'bcw-diag-card-hdr' }, [
					E('h3', { class: 'bcw-diag-card-title' }, '🩺 Диагностика и Система')
				]),
				btnCheckUpdate,
				E('div', { class: 'bcw-diag-btn-grid' }, [
					btnDiagnostics,
					btnRollbackDiag,
					btnFeedback
				]),
				E('div', { class: 'bcw-diag-card-footer', style: 'justify-content:space-between;' }, [
					E('span', { style: 'font-size:12px;color:var(--bcw-text-muted);' }, 'Опасная зона: полное удаление службы с роутера'),
					btnUninstall
				])
			]);

			var _dohCard = null;
			try { _dohCard = buildDohBypassCard(); } catch (e) {}
			var _deadCard = null;
			try { _deadCard = buildDeadClustersCard(); } catch (e) {}
			var _auditCard = null;
			try { _auditCard = buildAuditCard(); } catch (e) {}
			var _overlapCard = null;
			try { _overlapCard = buildServiceOverlapCard(); } catch (e) {}
			var _deepDiagCard = null;
			try { _deepDiagCard = buildDeepDpiDiagCard(); } catch (e) {}
			if (tspuCard && tspuCard.parentNode) tspuCard.parentNode.removeChild(tspuCard);

			var grid = E('div', { class: 'bcw-diag-grid' }, [
				autopilotCard,
				toolsCard,
				_dohCard,
				_deadCard,
				_auditCard,
				_deepDiagCard,
				_overlapCard
			].filter(Boolean));
			diagPanel.appendChild(grid);
		})();

		// Diagnostic and Duration Helpers
		var scanStartTime = null;
		var scanTimerInterval = null;
		var lastProgressChangeTime = Date.now();
		var lastPercentVal = -1;
var lastScanPercent = 0;
		var doneRefreshRequested = false;

		function formatDuration(ms) {
			if (!ms || ms < 0) return '00:00';
			var totalSec = Math.floor(ms / 1000);
			var min = Math.floor(totalSec / 60);
			var sec = totalSec % 60;
			return (min < 10 ? '0' + min : min) + ':' + (sec < 10 ? '0' + sec : sec);
		}

		function showDiagnosticModal(reportText) {
			var ta = E('textarea', {
				style: 'width: 100%; height: 320px; font-family: monospace; font-size: 11px; background: #14161a; color: #abb2bf; border: 1px solid #383e4a; border-radius: 4px; padding: 8px; box-sizing: border-box; resize: vertical;',
				readonly: 'readonly'
			}, reportText);

			bcwShowModal('📋 Диагностический отчёт для GitHub / Telegram', [
				E('p', { style: 'font-size: 13px; margin-bottom: 8px; color: #e5e9f0;' }, 'Выделите текст ниже и скопируйте его, чтобы прикрепить к обращению на GitHub или в Telegram:'),
				ta
			], [
				E('button', {
					class: 'cbi-button cbi-button-action',
					style: 'background: #00d1b2; color: #000; font-weight: bold;',
					click: function() {
						ta.focus();
						ta.select();
						var copied = false;
						try { copied = document.execCommand('copy'); } catch (e) {}
						if (copied) {
							ui.addNotification(null, E('p', {}, '✓ Скопировано в буфер обмена!'), 'info');
						} else {
							ui.addNotification(null, E('p', {}, 'Текст выделен, но браузер запретил буфер обмена. Нажмите Ctrl+C (Cmd+C).'), 'warning');
						}
					}
				}, 'Выделить и скопировать'),
				E('button', {
					class: 'cbi-button cbi-button-neutral',
					click: function() { ui.hideModal(); }
				}, 'Закрыть')
			]);
			setTimeout(function() { ta.focus(); ta.select(); }, 100);
		}

		function copyDiagnosticReport() {
			var btns = document.querySelectorAll('.bcw-btn-diag-copy, .bcw-btn-diag-copy-header');
			btns.forEach(function(b) { b.textContent = '⏳ Сбор данных...'; });

			withTimeout(fs.exec(HELPER_BIN, ['diag', '--json']), 20000, null).then(function(res) {
				var reportText = '';
				if (!res) {
					ui.addNotification(null, E('p', {}, 'Диагностика не ответила за 20 секунд. Проверьте службу и журнал /tmp/bcw_engine_repair.log, затем повторите. Если движок несовместим — нажмите 🩺 Починить движок.'), 'danger');
					btns.forEach(function(b) { b.textContent = '📋 Скопировать диагностический отчёт'; });
					return;
				}
				if (res && res.stdout) {
					try {
						var d = JSON.parse(res.stdout);
						reportText = d.report || res.stdout;
					} catch(e) {
						reportText = res.stdout;
					}
				}
				if (!reportText || reportText.trim() === '') reportText = 'Ошибка получения диагностического отчета.';

				if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(reportText).then(function() {
						ui.addNotification(null, E('p', {}, '✓ Диагностический отчёт скопирован в буфер обмена! Вы можете вставить его в обращение на GitHub или в Telegram.'), 'info');
						btns.forEach(function(b) { b.textContent = '✓ Скопировано!'; });
						setTimeout(function() {
							btns.forEach(function(b) { b.textContent = '📋 Скопировать диагностический отчёт'; });
						}, 3000);
					}).catch(function() {
						showDiagnosticModal(reportText);
						btns.forEach(function(b) { b.textContent = '📋 Скопировать диагностический отчёт'; });
					});
				} else {
					showDiagnosticModal(reportText);
					btns.forEach(function(b) { b.textContent = '📋 Скопировать диагностический отчёт'; });
				}
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, 'Ошибка сбора диагностического отчёта: ' + err), 'danger');
				btns.forEach(function(b) { b.textContent = '📋 Скопировать диагностический отчёт'; });
			});
		}

		// Business Logic Functions

		function showServiceParamsModal(svc, sData) {
			initModalBackdropHandler();
			var isDiscord = (svc.key === 'discord' || svc.targetId === 'preset_discord');
			var badges = [
				E('span', { class: 'badge', style: 'background: var(--bcw-bg-card-sub); border: 1px solid var(--bcw-border-sub); color: var(--bcw-text-title); font-size: 11.5px;' }, 'Раздел: zapret2wizard.' + (sData.section || svc.uciBase)),
				E('span', { class: 'badge', style: 'background: var(--bcw-bg-card-sub); border: 1px solid var(--bcw-border-sub); color: var(--bcw-text-title); font-size: 11.5px;' }, 'Порт: ' + (sData.port || '443')),
				sData.enabled ?
					E('span', { class: 'bcw-status-pill online' }, [ E('span', { class: 'bcw-status-dot' }), E('span', {}, '✓ Включен в службе') ]) :
					E('span', { class: 'bcw-status-pill offline' }, [ E('span', { class: 'bcw-status-dot' }), E('span', {}, '✗ Отключен') ]),
				sData.is_circular ?
					E('span', { class: 'badge', style: 'background: rgba(86, 157, 245, 0.15); color: var(--bcw-accent); border: 1px solid rgba(86, 157, 245, 0.3); font-size: 11.5px;' }, '🔄 Circular-связка') :
					E('span', { class: 'badge', style: 'background: var(--bcw-bg-card-sub); border: 1px solid var(--bcw-border-sub); color: var(--bcw-text-muted); font-size: 11.5px;' }, '⚡ Одиночная')
			];

			if (isDiscord && sData.dual_circuit && sData.voice_circuit) {
				var vc = sData.voice_circuit;
				badges.push(E('span', {
					class: 'badge',
					style: 'background: rgba(88, 101, 242, 0.2); color: #7289da; border: 1px solid rgba(88, 101, 242, 0.4); font-size: 11.5px;'
				}, '🎙️ VoiceFlow UDP: ' + (vc.enabled ? '✓ Активен' : '✗ Отключен') + ' (' + vc.section + ', ' + vc.port + ')'));
			}

			var scriptText = sData.script || '# Стратегия не настроена';
			if (isDiscord && sData.dual_circuit && sData.voice_circuit && sData.voice_circuit.script) {
				scriptText = '# [Контур 1: TCP 443 — Чат, WebSockets & API (' + sData.section + ')]\n' + sData.script +
					'\n\n# [Контур 2: VoiceFlow UDP 50000-65535, 19294-19344 — WebRTC Voice & STUN (' + sData.voice_circuit.section + ')]\n' + sData.voice_circuit.script;
			}

			var codeBox = E('pre', {
				class: 'bcw-code-box',
				style: 'max-height: 280px; margin: 12px 0;'
			}, scriptText);

			var copyBtn = E('button', {
				class: 'bcw-btn-sm cbi-button cbi-button-action',
				style: 'height: 36px; padding: 0 16px; font-size: 13px; font-weight: bold; border-radius: var(--bcw-radius);',
				click: function() {
					var self = this;
					navigator.clipboard.writeText(scriptText).then(function() {
						self.textContent = '✓ Скопировано!';
						setTimeout(function() { self.textContent = '📋 Скопировать параметры'; }, 2000);
					}).catch(function() {
						ui.addNotification(null, E('p', {}, 'Выделите текст и нажмите Ctrl+C'), 'info');
					});
				}
			}, [ '📋 Скопировать параметры' ]);

			var closeBtn = E('button', {
				class: 'bcw-btn-sm cbi-button cbi-button-neutral',
				style: 'height: 36px; padding: 0 16px; font-size: 13px; border-radius: var(--bcw-radius);',
				click: function() { ui.hideModal(); }
			}, [ 'Закрыть' ]);

			var modalBody = [
				E('div', { style: 'display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; align-items: center;' }, badges),
				E('div', { style: 'font-size: 12.5px; color: var(--bcw-text-muted); margin-bottom: 6px;' }, 'Активные параметры запуска nfqws2 для данного сервиса:'),
				codeBox
			];

			if (sData.versions && sData.versions.length > 1) {
				var vSelect = E('select', {
					class: 'bcw-select',
					style: 'height: 34px; font-size: 12px;'
				});
				sData.versions.forEach(function(v) {
					var opt = E('option', { value: v.section }, v.section + (v.enabled ? ' (✓ Активна)' : ' (Отключена)'));
					if (v.section === sData.section) opt.selected = true;
					vSelect.appendChild(opt);
				});
				vSelect.addEventListener('change', function(e) {
					var targetSec = e.target.value;
					var foundVer = sData.versions.find(function(item) { return item.section === targetSec; });
					if (foundVer && foundVer.script) {
						codeBox.textContent = foundVer.script;
					}
				});
				modalBody.push(E('div', {
					style: 'margin-top: 10px; padding: 10px 14px; background: var(--bcw-bg-card-sub); border-radius: var(--bcw-radius); border: 1px solid var(--bcw-border-sub); display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;'
				}, [
					E('span', { style: 'font-size: 12px; font-weight: 600;' }, '📁 Другие сохранённые версии (' + sData.versions.length + '):'),
					vSelect
				]));
			}

			bcwShowModal('🛡️ Контур защиты: ' + svc.name, modalBody, [ copyBtn, closeBtn ]);
		}

		var SERVICES_CONFIG = [
			{ key: 'youtube', altKey: 'preset_youtube', name: 'YouTube', icon: '📺', uciBase: 'BlockcheckW_YouTube', desc: 'Видеопотоки, превью и плеер', hostlistKey: 'youtube', targetId: 'preset_youtube', portDefault: 'TCP 443' },
			{ key: 'discord', altKey: 'preset_discord', name: 'Discord', icon: '💬', uciBase: 'BlockcheckW_Discord', desc: 'Чат, медиа и голосовые шлюзы', hostlistKey: 'discord', targetId: 'preset_discord', portDefault: 'TCP 443 + UDP' },
			{ key: 'instagram', altKey: 'preset_instagram', name: 'Instagram', icon: '📸', uciBase: 'BlockcheckW_Instagram', desc: 'Лента, Stories, Reels и CDN', hostlistKey: 'instagram', targetId: 'preset_instagram', portDefault: 'TCP 443' },
			{ key: 'youtubei', altKey: 'preset_youtubei', name: 'YouTube API', icon: '🧩', uciBase: 'YTApi', desc: 'API приложения YouTube', hostlistKey: 'ytapi', targetId: 'preset_youtubei', portDefault: 'TCP 443' }
		];

		function updateActiveStrategyDisplay() {
			if (!servicesHubGridEl) return;
			servicesHubGridEl.innerHTML = '';
			servicesHubGridEl.className = 'bcw-matrix';
			servicesHubGridEl.style.display = 'block';
			servicesHubGridEl.style.gridTemplateColumns = '1fr';
			servicesHubGridEl.style.gap = '0';

			var enabledSvc = 0, configuredSvc = 0, totalDomains = 0;
			SERVICES_CONFIG.forEach(function(svc) {
				var sData = zapretServicesData[svc.key] || zapretServicesData[svc.altKey] || {};
				var configured = !!(sData && sData.script && String(sData.script).trim() !== '');
				if (configured) configuredSvc++;
				if (configured && sData.enabled) enabledSvc++;
				var hl = (zapretInfo.hostlists || []).find(function(h) { return h.key === svc.hostlistKey; });
				if (hl && hl.domains_count) totalDomains += hl.domains_count;
			});

			// Компактная сводка в шапке единого списка
			if (compactSummaryEl) {
				compactSummaryEl.textContent = 'С обходом: ' + enabledSvc + ' из ' + SERVICES_CONFIG.length +
					' · стратегий: ' + configuredSvc +
					' · доменов: ' + totalDomains +
					' · служба: ' + ((zapretInfo.zapret2_running === 'running') ? 'активна' : 'остановлена');
			}
			if (typeof renderTargetTiles === 'function') renderTargetTiles();
			return;

			function sumBox(k, v) {
				return E('div', { class: 'bcw-matrix-box' }, [
					E('div', { class: 'k' }, k),
					E('div', { class: 'v' }, v)
				]);
			}
			servicesHubGridEl.appendChild(E('div', { class: 'bcw-matrix-sum' }, [
				sumBox('Сервисов с обходом', enabledSvc + ' из ' + SERVICES_CONFIG.length),
				sumBox('Стратегий настроено', String(configuredSvc)),
				sumBox('Доменов охвачено', String(totalDomains)),
				sumBox('Служба', (zapretInfo.zapret2_running === 'running') ? 'активна' : 'остановлена')
			]));

			var tbody = E('tbody', {});

			SERVICES_CONFIG.forEach(function(svc) {
				var sData = zapretServicesData[svc.key] || zapretServicesData[svc.altKey] || {};
				var configured = !!(sData && sData.script && String(sData.script).trim() !== '');
				var isRunning = configured && sData.enabled;
				var hl = (zapretInfo.hostlists || []).find(function(h) { return h.key === svc.hostlistKey; });
				var domainCount = hl ? hl.domains_count : 0;

				var scriptFull = configured ? String(sData.script).trim() : '';
				var scriptShort = scriptFull.replace(/\s+/g, ' ');
				if (scriptShort.length > 68) scriptShort = scriptShort.slice(0, 68) + '…';

				var statusChip = isRunning
					? E('span', { class: 'bcw-chip ok' }, 'работает')
					: (configured
						? E('span', { class: 'bcw-chip warn' }, 'выключен')
						: E('span', { class: 'bcw-chip' }, 'не настроен'));

				var chev = E('span', { class: 'bcw-matrix-chev' }, '▸');

				var detailsRow = E('tr', { class: 'bcw-matrix-exp', style: 'display: none;' }, [
					E('td', { colspan: '6' }, [
						E('div', { class: 'bcw-matrix-details' }, [
							E('pre', { class: 'bcw-matrix-code' }, configured ? scriptFull : 'Стратегия ещё не подобрана — запустите подбор.'),
							E('div', { class: 'bcw-matrix-actions' }, [
								E('button', {
									type: 'button',
									class: 'bcw-btn-sm cbi-button cbi-button-neutral',
									click: function(e) { e.stopPropagation(); showServiceParamsModal(svc, sData); }
								}, '📋 Параметры / Код'),
								E('button', {
									type: 'button',
									class: 'bcw-btn-sm cbi-button cbi-button-neutral',
									click: function(e) {
										e.stopPropagation();
										selectTarget(svc.targetId);
										testActiveConnection();
									}
								}, '✓ Проверить'),
								E('button', {
									type: 'button',
									class: 'bcw-btn-sm cbi-button cbi-button-action',
									click: function(e) {
										e.stopPropagation();
										selectTarget(svc.targetId);
										var el = document.querySelector('.bcw-dash-row') || document.querySelector('.bcw-tiles-grid');
										if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
									}
								}, '▶ Подобрать заново')
							])
						])
					])
				]);

				var row = E('tr', {
					class: 'bcw-matrix-row',
					click: function() {
						selectTarget(svc.targetId);
						var open = detailsRow.style.display !== 'none';
						detailsRow.style.display = open ? 'none' : '';
						chev.textContent = open ? '▸' : '▾';
					}
				}, [
					E('td', {}, [
						E('div', { class: 'bcw-matrix-name' }, [
							E('span', { style: 'font-size: 15px;' }, svc.icon),
							svc.name
						])
					]),
					E('td', {}, [
						E('div', { class: 'bcw-matrix-strategy' }, configured ? scriptShort : '—')
					]),
					E('td', { class: 'bcw-matrix-check' }, fmtLastTest(svc.key)),
					E('td', {}, String(domainCount)),
					E('td', {}, [
						E('div', { class: 'bcw-matrix-status-cell' }, [
							statusChip,
							serviceSwitchFor(svc.targetId) || E('span')
						])
					]),
					E('td', {}, [chev])
				]);

				if (currentTarget === svc.targetId) row.classList.add('active');
				tbody.appendChild(row);
				tbody.appendChild(detailsRow);
			});

			var tableEl = E('table', { class: 'bcw-matrix-table' }, [
				E('thead', {}, [
					E('tr', {}, [
						E('th', { style: 'width: 22%;' }, 'Сервис'),
						E('th', { style: 'width: 30%;' }, 'Стратегия'),
						E('th', { style: 'width: 14%;' }, 'Проверка'),
						E('th', { style: 'width: 10%;' }, 'Домены'),
						E('th', { style: 'width: 18%;' }, 'Статус'),
						E('th', { style: 'width: 6%;' }, '')
					])
				]),
				tbody
			]);
			servicesHubGridEl.appendChild(tableEl);
		}

		function selectSavedVersion(sec) {
			var pDef = PRESET_DEFS[currentTarget] || PRESET_DEFS['builtin'];
			var targetKey = pDef.key || currentTarget;
			var sData = zapretServicesData[targetKey];
			if (!sData || !sData.versions) return;

			var v = sData.versions.find(function(item) { return item.section === sec; });
			if (!v) return;

			if (activeCodeEl) activeCodeEl.textContent = v.script;
			if (activeMetaBadgesEl) activeMetaBadgesEl.innerHTML = '';

			var secBadge = E('span', { class: 'badge', style: 'background: #3e4451; color: #fff; font-size: 11px;' }, 'Раздел: zapret2.' + v.section);
			var portBadge = E('span', { class: 'badge', style: 'background: #3e4451; color: #fff; font-size: 11px;' }, 'Порт: ' + v.port);
			var statusBadge = v.enabled ?
				E('span', { class: 'badge cbi-color-green', style: 'font-size: 11px;' }, '✓ Включена') :
				E('span', { class: 'badge cbi-color-red', style: 'font-size: 11px;' }, '✗ Отключена');
			var circBadge = v.is_circular ?
				E('span', { class: 'badge cbi-color-blue', style: 'font-size: 11px;' }, '🔄 Circular-связка') :
				E('span', { class: 'badge', style: 'background: #485060; color: #fff; font-size: 11px;' }, '⚡ Одиночная');

			activeMetaBadgesEl.appendChild(secBadge);
			activeMetaBadgesEl.appendChild(portBadge);
			activeMetaBadgesEl.appendChild(statusBadge);
			activeMetaBadgesEl.appendChild(circBadge);

			if (sData.versions_count && sData.versions_count > 1) {
				var verCountBadge = E('span', { class: 'badge', style: 'background: #4b5263; color: #61afef; font-size: 11px;' }, '📁 Всего записей: ' + sData.versions_count);
				activeMetaBadgesEl.appendChild(verCountBadge);
			}

			if (!v.enabled) {
				btnActivateVersion.style.display = 'inline-flex';
				btnActivateVersion.textContent = '⚡ Активировать ' + v.section;
				btnDeleteVersion.style.display = 'inline-flex';
			} else {
				btnActivateVersion.style.display = 'none';
				btnDeleteVersion.style.display = 'none';
			}
		}

		function activateSelectedVersion() {
			var chosenSec = versionsSelectEl ? versionsSelectEl.value : null;
			if (!chosenSec) return;

			bcwShowModal('Активация стратегии', [
				E('p', { class: 'spinning' }, 'Переключение на запись ' + chosenSec + ' в Zapret2...')
			]);

			fs.exec(HELPER_BIN, ['activate', '--target', currentTarget, '--section', chosenSec]).then(function(res) {
				ui.hideModal();
				var parsed = null;
				try { parsed = JSON.parse(res.stdout); } catch(e) {}
				if (parsed && parsed.success) {
					getZapretInfo().then(function(info) {
						zapretInfo = info || zapretInfo;
						zapretServicesData = info.services || {};
						zapretAllStrategies = info.all_strategies || [];
						updateSummaryBox();
						updateActiveStrategyDisplay();
						applyServiceBadgeState(info.zapret2_running === 'running');
					});
					refreshLogs();
					lastAppliedResult = parsed;

					showStrategyAppliedModal({
						section: chosenSec,
						isAuto: false,
						connected: true
					});
				} else {
					ui.addNotification(null, E('p', {}, 'Ошибка активации: ' + (parsed ? parsed.error : res.stderr)), 'danger');
				}
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', {}, 'Ошибка активации: ' + err), 'danger');
			});
		}

		function deleteSelectedVersion() {
			var chosenSec = versionsSelectEl ? versionsSelectEl.value : null;
			if (!chosenSec) return;

			if (!confirm('Вы уверены, что хотите удалить сохранённую запись ' + chosenSec + ' из конфигурации Zapret2?')) {
				return;
			}

			bcwShowModal('Удаление стратегии', [
				E('p', { class: 'spinning' }, 'Удаление записи ' + chosenSec + ' из Zapret2...')
			]);

			fs.exec(HELPER_BIN, ['delete_strategy', chosenSec]).then(function(res) {
				ui.hideModal();
				var parsed = null;
				try { parsed = JSON.parse(res.stdout); } catch(e) {}
				if (parsed && parsed.success) {
					ui.addNotification(null, E('p', {}, '✓ Запись ' + chosenSec + ' удалена.'), 'info');
					getZapretInfo().then(function(info) {
						zapretInfo = info || zapretInfo;
						zapretServicesData = info.services || {};
						zapretAllStrategies = info.all_strategies || [];
						updateSummaryBox();
						updateActiveStrategyDisplay();
					});
					refreshLogs();
				} else {
					ui.addNotification(null, E('p', {}, 'Ошибка удаления: ' + (parsed ? parsed.error : res.stderr)), 'danger');
				}
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', {}, 'Ошибка: ' + err), 'danger');
			});
		}

		function updateModeHint() {
			// Mode hint box removed for a cleaner, compact interface
		}

		function updateSummaryBox() {
			var pDef = PRESET_DEFS[currentTarget] || PRESET_DEFS['builtin'] || {};
			summaryTitleEl.textContent = (pDef.icon || '🌐') + ' ' + (pDef.name || currentTarget);
			summaryDescEl.textContent = pDef.domainsText || pDef.domain || '';
			var isCustomOrUser = (currentTarget === 'builtin' || String(currentTarget).indexOf('custom_') === 0);
			if (typeof btnWsDeletePreset !== 'undefined' && btnWsDeletePreset) {
				btnWsDeletePreset.style.display = (String(currentTarget).indexOf('custom_') === 0) ? 'inline-flex' : 'none';
			}
			if (typeof btnRepairNow !== 'undefined' && btnRepairNow) {
				btnRepairNow.style.display = (currentTarget === 'test_strategy') ? 'none' : 'inline-flex';
			}
			if (typeof btnWsEditStrat !== 'undefined' && btnWsEditStrat) {
				btnWsEditStrat.style.display = (currentTarget === 'test_strategy') ? 'none' : 'inline-flex';
			}
			if (typeof presetDomainsRow !== 'undefined' && presetDomainsRow) {
				presetDomainsRow.style.display = isCustomOrUser ? 'block' : 'none';
			}
			if (typeof testStrategyRow !== 'undefined' && testStrategyRow) {
				testStrategyRow.style.display = (currentTarget === 'test_strategy') ? 'block' : 'none';
			}
			if (typeof updateYtAutoStrip === 'function') updateYtAutoStrip();
			if (typeof updateOverlapBadge === 'function') updateOverlapBadge();

			if (currentTarget === 'test_strategy') {
				var chosen = testStrategySelectEl.value;
				var found = zapretAllStrategies.find(function(s) { return s.section === chosen; });
				if (found) {
					summaryTitleEl.textContent = '🧪 Тест стратегии: zapret2.' + found.section;
					summaryDescEl.textContent = 'Порт: ' + found.port + ' • ' + (found.is_circular ? 'Circular-связка' : 'Одиночная стратегия');
					summaryStatusBadgeEl.className = 'bcw-live-chip ' + (found.enabled ? 'ok' : 'err');
					summaryStatusBadgeEl.textContent = found.enabled ? '✓ Включена в Zapret2' : '✗ Отключена в Zapret2';
					if (wsStratPreviewEl) wsStratPreviewEl.textContent = found.script || '—';
				} else {
					summaryStatusBadgeEl.className = 'bcw-live-chip';
					summaryStatusBadgeEl.textContent = 'Выберите стратегию выше';
					if (wsStratPreviewEl) wsStratPreviewEl.textContent = 'Выберите сохранённую стратегию или шаблон Семейства 13 ниже';
				}
			} else {
				var sKey = rowKeyOf(currentTarget);
				var sData = zapretServicesData[sKey] || zapretServicesData[pDef.key || currentTarget];
				if (wsStratPreviewEl) {
					wsStratPreviewEl.textContent = (sData && sData.script && String(sData.script).trim()) ? String(sData.script).trim() : 'Стратегия ещё не настроена — нажмите «⚡ Запустить поиск»';
				}
				if (sData && sData.enabled) {
					if ((currentTarget === 'preset_discord' || currentTarget === 'discord') && sData.dual_circuit && sData.voice_circuit && sData.voice_circuit.enabled) {
						summaryStatusBadgeEl.className = 'bcw-live-chip ok';
						summaryStatusBadgeEl.textContent = '🎙️ Dual-Circuit: TCP + Voice UDP';
					} else {
						summaryStatusBadgeEl.className = 'bcw-live-chip ok';
						summaryStatusBadgeEl.textContent = sData.is_circular ? ('🔄 Circular (' + sData.section + ')') : ('✓ Активна (' + sData.section + ')');
					}
				} else if (sData && sData.script && String(sData.script).trim()) {
					summaryStatusBadgeEl.className = 'bcw-live-chip warn';
					summaryStatusBadgeEl.textContent = 'Выключена (' + (sData.section || '—') + ')';
				} else {
					summaryStatusBadgeEl.className = 'bcw-live-chip';
					summaryStatusBadgeEl.textContent = 'Не настроено';
				}
			}

			updateModeHint();
		}

		function selectTarget(targetId) {
			currentTarget = targetId;

			// Найденные стратегии всегда начинаются свёрнутыми при смене пресета:
			// раскрываются только явным кликом по заголовку/кнопке.
			isStrategiesExpanded = false;
			resetCircSelection();
			updateSpoilerUI();

			// Update chips
			quickChipsList.forEach(function(ch) {
				var b = chipButtonsMap[ch.id];
				if (b) {
					if (ch.id === targetId) b.classList.add('active');
					else b.classList.remove('active');
				}
			});

			if (customDomainRow) customDomainRow.style.display = 'none';
			testStrategyRow.style.display = (targetId === 'test_strategy' ? 'block' : 'none');

			if (targetId === 'test_strategy' && !testStrategySelectEl.value) {
				var defStrat = zapretAllStrategies.find(function(s) { return s.enabled; }) || zapretAllStrategies[0];
				if (defStrat) {
					testStrategySelectEl.value = defStrat.section;
					testUrlInput.value = guessUrlForStrategy(defStrat.section);
				}
			}

			if (targetId === 'builtin' || String(targetId).indexOf('custom_') === 0) {
				loadWorkspaceDomains(targetId);
			}

			updateSummaryBox();
			updateActiveStrategyDisplay();
			loadResultsForTarget(targetId);
		}

		function switchCircularMode(isCirc) {
			// Совместимость со статусом; по умолчанию 'off', Circular собирается в конструкторе.
			if (typeof isCirc === 'boolean') doCircular = isCirc ? 'auto' : 'off';
			else doCircular = (isCirc === 'force' || isCirc === 'auto') ? isCirc : 'off';
		}

		function switchLogTab(tabId) {
			activeLogTab = tabId;
			logTabs.forEach(function(tb) {
				var b = logTabButtons[tb.id];
				if (b) {
					if (tb.id === tabId) b.classList.add('active');
					else b.classList.remove('active');
				}
			});
			refreshLogs();
		}

		function refreshLogs() {
			return getLogs().then(function(lg) {
				var text = '';
				if (activeLogTab === 'scanner') {
					text = lg.scanner_log || 'Лог сканера пуст. Запустите поиск.';
				} else if (activeLogTab === 'zapret2') {
					text = lg.zapret2_log || 'Лог Zapret2 пуст.';
				} else if (activeLogTab === 'daemons') {
					text = lg.daemons || 'Активные процессы nfqws2 не обнаружены.';
				}
				consoleLogEl.textContent = text;
				consoleLogEl.setAttribute('data-raw', text);
				try { applyLogFilter(); } catch (e) {}
				if (autoLogScroll) {
					consoleLogEl.scrollTop = consoleLogEl.scrollHeight;
				}
			});
		}

		function copyActiveStrategy() {
			if (activeCodeEl && activeCodeEl.textContent) {
				navigator.clipboard.writeText(activeCodeEl.textContent).then(function() {
					ui.addNotification(null, E('p', {}, '✓ Стратегия скопирована в буфер обмена!'), 'info');
				}).catch(function() {
					ui.addNotification(null, E('p', {}, 'Выделите текст и скопируйте вручную.'), 'warning');
				});
			}
		}

		
		function showStrategyAppliedModal(opts) {
			opts = opts || {};
			var isAuto = opts.isAuto !== false;
			var targetDef = PRESET_DEFS[currentTarget] || PRESET_DEFS['builtin'] || {};
			var currentService = zapretServicesData[currentTarget] || {};
			var currentActive = currentService.active || {};

			var defSec = (currentTarget === 'preset_youtube') ? 'BlockcheckW_YouTube' :
			             (currentTarget === 'preset_discord') ? 'BlockcheckW_Discord' :
			             (currentTarget === 'preset_x') ? 'BlockcheckW_X' :
			             (currentTarget === 'preset_instagram') ? 'BlockcheckW_Instagram' :
			             (currentTarget === 'preset_twitch') ? 'BlockcheckW_Twitch' :
			             (currentTarget === 'builtin') ? 'BlockcheckW_General' :
			             ('BlockcheckW_' + currentTarget.replace(/[^a-zA-Z0-9_]/g, '_'));

			var candidateSec = (opts && opts.section) ||
			                   (opts && opts.applyResult && opts.applyResult.section) ||
			                   currentActive.section ||
			                   (currentService && currentService.section) ||
			                   defSec;
			var sectionName = (candidateSec && candidateSec !== 'undefined' && candidateSec !== 'null') ? candidateSec : defSec;

			var targetLabel = targetDef.name || targetDef.label || currentTarget;
			if (currentTarget === 'domains') {
				var d = customDomainInput ? customDomainInput.value.trim() : '';
				if (d) targetLabel = 'Домен ' + d;
			}

			var httpCode = (opts.applyResult && opts.applyResult.http_code) || opts.httpCode || null;
			var circUsed = opts.circularUsed === true;
			var modeText = circUsed
				? '🔄 Circular, ' + (opts.circularMembers || 0) + ' техн. / ' + (opts.stabilityCircular || '')
				: '⚡ Одиночная' + (opts.stabilitySingle ? ' / ' + opts.stabilitySingle : '');
			var codeNum = parseInt(httpCode || '0', 10) || 0;
			// «000» — ответа нет: успехом это считать нельзя.
			var netOk = codeNum > 0;
			var isConnected = netOk;

			var body = [
				E('div', {
					style: 'background: rgba(0, 209, 178, 0.12); border: 1.5px solid #00d1b2; border-radius: 8px; padding: 14px 16px; margin-bottom: 14px;'
				}, [
					E('div', { style: 'display: flex; align-items: center; gap: 10px; font-weight: bold; font-size: 15px; color: #00d1b2;' }, [
						E('span', { style: 'font-size: 24px; line-height: 1;' }, '🚀'),
						E('span', {}, netOk ? 'Вам ничего не нужно настраивать — всё уже работает!' : 'Стратегия сохранена, но ресурс не ответил')
					]),
					E('p', { style: 'margin: 8px 0 0 0; font-size: 13px; color: #e5e9f0; line-height: 1.5;' },
						'Найденная стратегия уже ' + (isAuto ? 'автоматически' : 'успешно') + ' сохранена в конфигурацию роутера, а служба Zapret2 перезапущена. ' +
						'Обход блокировок уже активен для всех подключенных устройств в домашней сети (телефоны, компьютеры, Smart TV).'
					)
				]),

				E('div', {
					style: 'background: #1c2027; border: 1px solid #282c34; border-radius: 6px; padding: 12px 14px; margin-bottom: 14px; font-size: 13px; display: flex; flex-direction: column; gap: 8px;'
				}, [
					E('div', { style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px;' }, [
						E('span', { style: 'color: #abb2bf;' }, '🎯 Направление:'),
						E('strong', { style: 'color: #61afef;' }, targetLabel)
					]),
					E('div', { style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px;' }, [
						E('span', { style: 'color: #abb2bf;' }, '📁 Запись в Zapret2:'),
						E('code', { style: 'background: #282c34; padding: 2px 6px; border-radius: 4px; color: #98c379; font-weight: bold; font-size: 12px;' }, 'zapret2.' + sectionName)
					]),
					E('div', { style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px;' }, [
						E('span', { style: 'color: #abb2bf;' }, '⚙️ Статус службы:'),
						E('span', { style: 'color: #98c379; font-weight: bold;' }, '✓ Zapret2 перезапущен и активен')
					]),
					E('div', { style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px;' }, [
						E('span', { style: 'color: #abb2bf;' }, '🧩 Режим:'),
						E('span', { style: 'color: #61afef; font-weight: bold;' }, modeText)
					]),
					netOk ? E('div', { style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px;' }, [
						E('span', { style: 'color: #abb2bf;' }, '🌐 Проверка сети:'),
						E('span', { style: 'color: #98c379; font-weight: bold;' }, '✓ Ресурс отвечает (HTTP ' + httpCode + ')')
					]) : E('div', { style: 'display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px;' }, [
						E('span', { style: 'color: #abb2bf;' }, '🌐 Проверка сети:'),
						E('span', { style: 'color: #e5605c; font-weight: bold;' }, '✗ Ответа нет' + (httpCode ? ' (HTTP ' + httpCode + ')' : '') + ' — обход не подтверждён')
					])
				].filter(Boolean)),

				E('div', { style: 'font-size: 13px; line-height: 1.5; color: #abb2bf;' }, [
					E('strong', { style: 'color: #e5e9f0; display: block; margin-bottom: 6px;' }, '💡 Как проверить работу прямо сейчас:'),
					E('div', { style: 'display: flex; flex-direction: column; gap: 4px; padding-left: 4px;' }, [
						E('div', {}, '1. Откройте нужный сервис (например, видео на YouTube) на телефоне или ПК.'),
						E('div', {}, '2. Если вкладка уже была открыта — обновите её (на ПК: Ctrl + F5).'),
						E('div', {}, '3. Или нажмите кнопку проверки ниже, чтобы роутер сам выполнил проверочный сетевой запрос.')
					])
				])
			];

			var actions = [
				E('button', {
					class: 'cbi-button cbi-button-action',
					style: 'background: #3273dc; color: #fff; font-weight: bold; padding: 6px 16px;',
					click: function() {
						ui.hideModal();
						testActiveConnection();
					}
				}, '🌐 Проверить доступность'),
				E('button', {
					class: 'cbi-button cbi-button-positive',
					style: 'background: #00d1b2; color: #000; font-weight: bold; padding: 6px 18px;',
					click: function() {
						ui.hideModal();
						var activeCard = document.getElementById('bcw-active-strat-card') || document.querySelector('.bcw-card-active-strat');
						if (activeCard) {
							if (typeof expandActiveStratSpoiler === 'function') {
								expandActiveStratSpoiler();
							}
							activeCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
							activeCard.classList.add('bcw-highlight-pulse');
							setTimeout(function() { activeCard.classList.remove('bcw-highlight-pulse'); }, 2500);
						}
					}
				}, '✓ Отлично, понятно!')
			];

			bcwShowModal('🎉 Стратегия успешно активирована в Zapret2!', body, actions);
		}

		function showManualStrategiesFoundModal(count, opts) {
			opts = opts || {};
			var failed = opts.failed === true;
			var body = [
				E('div', {
					style: 'background: rgba(255, 183, 77, 0.12); border: 1.5px solid #ffb74d; border-radius: 8px; padding: 14px 16px; margin-bottom: 14px;'
				}, [
					E('div', { style: 'display: flex; align-items: center; gap: 10px; font-weight: bold; font-size: 15px; color: #ffb74d;' }, [
						E('span', { style: 'font-size: 24px; line-height: 1;' }, '⚠️'),
						E('span', {}, failed
							? 'Внимание: автоприменение не подтвердилось'
							: 'Внимание: стратегия ещё НЕ загружена в Zapret2!')
					]),
					E('p', { style: 'margin: 8px 0 0 0; font-size: 13px; color: #e5e9f0; line-height: 1.5;' },
						'Поиск успешно завершён, найдено рабочих стратегий: ' + count + '. ' +
						(failed
							? 'Автоматически выбранная стратегия не подтвердила трафик — прежняя настройка возвращена. Выберите другой вариант из списка ниже.'
							: 'Так как включен ручной режим применения, стратегия пока не активирована на роутере.')
					)
				]),

				E('div', { style: 'font-size: 13px; line-height: 1.5; color: #abb2bf;' }, [
					E('strong', { style: 'color: #e5e9f0; display: block; margin-bottom: 6px;' }, '👉 Чтобы активировать обход:'),
					E('p', {}, 'Ниже — что нашлось при подборе. Применить нужный вариант можно через ✎ у строки сервиса: вставьте аргументы в поле стратегии.'),
				])
			];

			var actions = [
				E('button', {
					class: 'cbi-button cbi-button-action',
					style: 'background: #3273dc; color: #fff; font-weight: bold; padding: 6px 18px;',
					click: function() {
						ui.hideModal();
						if (resultsCard) {
							if (typeof expandStrategiesSpoiler === 'function') {
								expandStrategiesSpoiler();
							}
							resultsCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
						}
					}
				}, '👇 Выбрать стратегию из списка')
			];

			bcwShowModal('🔍 Найдено рабочих стратегий: ' + count, body, actions);
		}

		// issue #6: несовместимый/чужой nfqws2 больше не тупик. Helper сам
		// запускает восстановление движка, а UI ждёт его и повторяет подбор.
		function waitEngineRepairThenRetry(allowRetry) {
			var tries = 0;
			progressPhaseEl.textContent = 'Восстанавливаю совместимый движок nfqws2…';
			progressPhaseEl.style.color = '#e5c07b';
			progressTextEl.textContent = 'Текущий движок несовместим с прошивкой или обновлением. Идёт автоматическое восстановление — обычно 1–2 минуты, ничего нажимать не нужно.';
			progressBarEl.style.width = '15%';
			progressPercentEl.textContent = '15%';
			function finishWithError(text) {
				resetScanUI();
				ui.addNotification(null, E('p', {}, text), 'danger');
			}
			function poll() {
				fs.exec(HELPER_BIN, ['engine_repair_status']).then(function(res) {
					var st = parseHelperJson(res) || {};
					if (st.state === 'done') {
						ui.addNotification(null, E('p', {}, '✓ Движок восстановлен — запускаю подбор заново'), 'info');
						if (allowRetry !== false) { startScan(true); } else { resetScanUI(); }
						return;
					}
					if (st.state === 'error') {
						finishWithError('Не удалось восстановить движок: ' + (st.error || st.message || 'неизвестная ошибка') + '. Выполните blockcheckw-helper engine_repair по SSH или откройте Диагностика → журнал проверки.');
						return;
					}
					if (++tries < 90) { setTimeout(poll, 2000); return; }
					finishWithError('Восстановление движка не завершилось за 3 минуты. Проверьте /tmp/bcw_engine_repair.log и повторите поиск.');
				}).catch(function() {
					if (++tries < 90) { setTimeout(poll, 2000); return; }
					finishWithError('Не удалось получить статус восстановления движка. Проверьте службу и повторите поиск.');
				});
			}
			poll();
		}

		function startScan(repairRetried) {
			var domain = '';
			var probeDom = '';
			if (currentTarget === 'domains') {
				domain = customDomainInput.value.trim();
				if (!domain) {
					ui.addNotification(null, E('p', {}, 'Пожалуйста, укажите домен для проверки!'), 'danger');
					return;
				}
				domain = domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
			} else if (currentTarget === 'builtin' || String(currentTarget).indexOf('custom_') === 0) {
				var taParsed = wsDomainsTa ? parseDomainTokens(wsDomainsTa.value || '') : { domains: [] };
				var scanDoms = taParsed.domains.filter(function(x) { return x.charAt(0) !== '!'; }).map(function(x) { return x.replace(/^\^+/, ''); });
				if (scanDoms.length > 0) domain = scanDoms.join(' ');
				if (String(currentTarget).indexOf('custom_') === 0 && !domain && !(PRESET_DEFS[currentTarget] && PRESET_DEFS[currentTarget].domain)) {
					ui.addNotification(null, E('p', {}, 'Добавьте хотя бы один домен в пресет перед поиском!'), 'warning');
					return;
				}
				if (wsProbeSel && wsProbeSel.value) probeDom = wsProbeSel.value;
			}

			btnStartScan.style.display = 'none';
			btnStopScan.style.display = 'inline-flex';
			if (unifiedScanCard) unifiedScanCard.style.display = 'block';
			monitorCard.style.display = 'block';
			circularCard.style.display = 'none';
			resultsCard.style.display = 'none';
			isStrategiesExpanded = false;
			resetCircSelection();
			updateSpoilerUI();
			btnCopyDiagOnError.style.display = 'none';
			monitorSuccessAlertEl.style.display = 'none';
			activeScanInProgress = true;
			ispValEl.textContent = 'Определение...';
			blockTypeValEl.textContent = 'Определение...';
			dpiFingerprintBadgesEl.innerHTML = '';
			dpiFingerprintBadgesEl.appendChild(E('span', { style: 'color: var(--bcw-text-muted); font-style: italic;' }, 'Определяется во время подбора...'));

			progressBarEl.style.background = 'linear-gradient(90deg, #3273dc, #00d1b2)';
			progressPhaseEl.textContent = 'Запуск подбора...';
			progressPhaseEl.style.color = '#00d1b2';
			progressBarEl.style.width = '10%';
			progressPercentEl.textContent = '10%';
			progressTextEl.textContent = 'Инициализация подбора стратегий...';
			if (scanLogWrapEl) scanLogWrapEl.style.display = '';
			if (scanLogStateEl) {
				scanLogStateEl.textContent = '● идёт запись';
				scanLogStateEl.style.color = '#00d1b2';
			}
			if (scanLogPreEl) scanLogPreEl.textContent = 'Запуск подбора стратегий…';

			var helperArgs = [
				'start_bg',
				'--target', currentTarget,
				'--mode', currentMode,
				'--circular', circArg(),
				'--auto-apply', autoApply ? '1' : '0',
				'--workers', '2'
			];
			if (domain) {
				helperArgs.push('--domain', domain);
			}
			if (probeDom) {
				helperArgs.push('--probe-domain', probeDom);
			}

			isRunning = true;
			applyServiceBadgeState(false);
			scanStartTime = Date.now();
			lastProgressChangeTime = Date.now();
			lastPercentVal = 10;
			lastScanPercent = 0;
			progressTimerEl.textContent = '⏱ 00:00';

			if (scanTimerInterval) clearInterval(scanTimerInterval);
			scanTimerInterval = setInterval(function() {
				if (isRunning && scanStartTime) {
					progressTimerEl.textContent = '⏱ ' + formatDuration(Date.now() - scanStartTime);
				}
			}, 1000);

			fs.exec(HELPER_BIN, helperArgs).then(function(res) {
				if (res && res.stdout) {
					try {
						var parsed = JSON.parse(res.stdout);
						if (parsed.error) {
							// Параллельный запуск — НЕ наш скан: не присваиваем чужой прогресс,
							// результаты и Apply принадлежат владельцу запуска.
							if (parsed.busy || /уже/i.test(parsed.error)) {
								var foreignInfo = (parsed.target && parsed.target !== currentTarget) ? (' (цель: ' + parsed.target + (parsed.domain ? ', ' + parsed.domain : '') + ')') : '';
								ui.addNotification(null, E('p', {}, 'Подбор уже идёт' + foreignInfo + ' — дождитесь завершения; результаты принадлежат запустившему его.'), 'warning');
								resetScanUI();
								return;
							}
							if (parsed.repairing) {
								ui.addNotification(null, E('p', {}, parsed.error || 'Движок nfqws2 восстанавливается…'), 'info');
								waitEngineRepairThenRetry(!repairRetried);
								return;
							}
							// Старый helper (до 0.37.25) отдаёт текст без repairing.
							if (!repairRetried && /движок|nfqws2|filter-mark/i.test(parsed.error)) {
								ui.addNotification(null, E('p', {}, 'Движок nfqws2 несовместим — запускаю восстановление…'), 'info');
								fs.exec(HELPER_BIN, ['engine_repair_bg']).catch(function() {}).then(function() { waitEngineRepairThenRetry(true); });
								return;
							}
							ui.addNotification(null, E('p', {}, 'Ошибка запуска: ' + parsed.error), 'danger');
							resetScanUI();
							return;
						}
					} catch(e) {}
				}
				startPolling();
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, 'Ошибка запуска сканера: ' + err), 'danger');
				resetScanUI();
			});
		}

		function stopScan() {
			activeScanInProgress = false;
			scanRunningOnLoad = false;
			fs.exec(HELPER_BIN, ['stop']).then(function() {
				ui.addNotification(null, E('p', {}, 'Сканирование остановлено пользователем.'), 'info');
				resetScanUI();
				refreshLogs();
				setTimeout(function() {
					refreshServiceBadge(false);
					getDoctor().then(function(d) { doctorInfo = d; renderRepairBanner(); }).catch(function() {});
				}, 2000);
			});
		}

		function resetScanUI(keepMonitor) {
			isRunning = false;
			activeScanInProgress = false;
			scanRunningOnLoad = false;
			if (unifiedScanCard && !keepMonitor) unifiedScanCard.style.display = 'none';
			if (pollInterval) {
				clearInterval(pollInterval);
				pollInterval = null;
			}
			if (scanTimerInterval) {
				clearInterval(scanTimerInterval);
				scanTimerInterval = null;
			}
			btnStartScan.style.display = 'inline-flex';
			btnStopScan.style.display = 'none';
			applyServiceBadgeState(isServiceRunning);
			renderRepairBanner();
		}

		function startPolling() {
			if (pollInterval) clearInterval(pollInterval);
			var pollTicks = 0;
			pollInterval = setInterval(function() {
				pollTicks++;
				checkHelperStatus().then(function(st) {
					// Сбойный ответ RPC (status: unknown) — не повод объявлять
					// подбор завершённым «с нулём»: просто ждём следующий опрос.
					if (!st || st.status === 'unknown') return;
					updateProgressUI(st);
					if (st.status === 'running') {
						if (pollTicks % 3 === 0) refreshServiceBadge(false);
					}
					if (st.status === 'done' || st.status === 'idle') {
						var wasActive = activeScanInProgress;
						activeScanInProgress = false;
						scanRunningOnLoad = false;
						doctorInfo = null;
						resetScanUI(true);
						getZapretInfo().then(function(info) {
							zapretInfo = info || zapretInfo;
							zapretServicesData = info.services || {};
							zapretAllStrategies = info.all_strategies || [];
							updateSummaryBox();
							updateActiveStrategyDisplay();
							applyServiceBadgeState(info.zapret2_running === 'running');
							getDoctor().then(function(d) { doctorInfo = d; renderRepairBanner(); }).catch(function() {});
							if (info.zapret2_running !== 'running') {
								setTimeout(function() {
									refreshServiceBadge(false);
									getDoctor().then(function(d) { doctorInfo = d; renderRepairBanner(); }).catch(function() {});
								}, 3000);
							}
						});
						refreshLogs();

						var stratsCount = (st.strategies && Array.isArray(st.strategies)) ? st.strategies.length : 0;
						var hasStrategies = stratsCount > 0;

						var isAutoApplied = (st.auto_applied === true) || (st.apply_result && st.apply_result.success === true);
						if (st.apply_result) {
							lastAppliedResult = st.apply_result;
						}
						if (isAutoApplied) {
							monitorSuccessAlertEl.style.display = 'block';
						}

						if (wasActive) {
							if (isAutoApplied) {
								showStrategyAppliedModal({
									isAuto: true,
									section: (st.apply_result && st.apply_result.section) || null,
									applyResult: st.apply_result,
									connected: st.apply_result ? st.apply_result.connected : true,
									httpCode: st.apply_result ? st.apply_result.http_code : null,
									circularUsed: st.circular_used === true || st.circular_used === 1,
									circularMembers: st.circular_members,
									stabilitySingle: st.stability_single,
									stabilityCircular: st.stability_circular
								});
							} else if (hasStrategies) {
								showManualStrategiesFoundModal(stratsCount, {
									failed: !!(st.apply_warning || st.apply_restored)
								});
							} else {
								var isIpBlocked = (st.block_type === 'ip_blocked' || st.block_type === 'syn_blocked');
								var isNotBlocked = (st.block_type === 'not_blocked');
								var modalTitleCls = isIpBlocked ? 'cbi-color-red' : ((isNotBlocked || st.current_ok) ? 'cbi-color-green' : 'cbi-color-yellow');
								var modalTitleTxt = isIpBlocked
									? '⚠️ Обнаружена IP-блокировка (SYN/TLS drop)'
									: (isNotBlocked
										? '✓ Домен открывается без обхода'
										: (st.current_ok ? '✓ Текущая стратегия работает' : '⚠️ Новых рабочих стратегий нет'));
								var modalDetails = [
									E('div', {}, 'Проверено вариантов: ' + (st.tried || st.total || 0) + ' · найдено профилей: ' + (st.scan_found !== undefined ? st.scan_found : stratsCount)),
									E('div', {}, 'Тип блокировки: ' + formatBlockType(st.block_type || 'не определён')),
									E('div', {}, st.scan_limited ? 'Скан остановлен по лимиту времени — стратегий могло не хватить.' : 'Перебор завершён полностью.')
								];
								if ((st.target === 'builtin' || st.target === 'general') && !st.current_ok && !isNotBlocked) {
									modalDetails.push(E('div', { style: 'margin-top:6px; color:#e5c07b;' }, 'Общие сайты проверяются по домену-представителю (например rutracker.org за Cloudflare). Выберите в списке не-Cloudflare домен (linkedin.com, medium.com, proton.me) или скопируйте рабочую стратегию от X/Discord/YouTube через ✎ Редактировать.'));
								}
								if (isNotBlocked) {
									modalDetails.push(E('div', { style: 'margin-top:6px; color:#3fb950;' },
										'Проверенный домен уже отвечает напрямую без блокировки DPI — сканеру нечего обходить. Если другой сайт из списка заблокирован, выберите именно его в поле «Домен для пробы».'));
								} else if (isIpBlocked) {
									modalDetails.push(E('div', { style: 'margin-top:6px; color:#ff6b81;' },
										'Провайдер блокирует сам IP-адрес сервера (TCP/TLS не устанавливается ещё до SNI). Стратегии DPI не обходят IP-блок. Попробуйте «🚑 Починить сейчас» для смены edge-IP через DoH; если заблокирована вся подсеть сервиса — потребуется VPN/туннель.'));
								} else {
									modalDetails.push(E('div', { style: 'margin-top:6px;' }, (st.scan_found > 0 && stratsCount === 0)
										? 'Сканер нашёл рабочие профили, но применение не подтвердилось. Откройте строку сервиса через ✎ и вставьте стратегию вручную.'
										: (st.current_ok ? 'Сервис открывается с текущей стратегией — менять нечего.' : 'Проверьте доступность домена и повторите поиск; при повторе перебор идёт по расширенной матрице.')));
								}
								bcwShowModal('Результат поиска', [
									E('p', { class: modalTitleCls, style: 'font-weight: bold; font-size: 14px;' }, modalTitleTxt),
									E('div', { style: 'font-size: 13px; color: #abb2bf; margin-top: 8px;' }, modalDetails)
								], [
									E('button', {
										class: 'cbi-button cbi-button-neutral',
										click: function() { ui.hideModal(); }
									}, 'Закрыть')
								]);
							}
						}
					} else if (st.status === 'error') {
						activeScanInProgress = false;
						scanRunningOnLoad = false;
						doctorInfo = null;
						resetScanUI(true);
						ui.addNotification(null, E('p', {}, st.phase || 'Ошибка сканирования. Проверьте домен и логи.'), 'danger');
						refreshLogs();
						refreshServiceBadge(false);
						getDoctor().then(function(d) { doctorInfo = d; renderRepairBanner(); }).catch(function() {});
					}
				});
			}, 1500);
		}

		function updateProgressUI(st) {
			var pct = st.percent || 0;
			// Сканер идёт в два этапа (probe → adaptive); не откатываем полоску
			// назад между этапами — иначе кажется, что результаты потерялись.
			if (st.status === 'running' && activeScanInProgress) {
				if (pct < lastScanPercent) pct = lastScanPercent;
				else lastScanPercent = pct;
			} else if (st.status === 'done') {
				pct = 100;
				lastScanPercent = 100;
			}
			progressBarEl.style.width = pct + '%';
			progressPercentEl.textContent = pct + '%';
			progressTextEl.textContent = st.phase || '';

			if (pct !== lastPercentVal) {
				lastPercentVal = pct;
				lastProgressChangeTime = Date.now();
			}

			if (st.status === 'done') {
				progressPhaseEl.textContent = 'Сканирование завершено';
				progressPhaseEl.style.color = '#00d1b2';
				progressBarEl.style.background = '#00d1b2';
				btnCopyDiagOnError.style.display = 'none';
				if (st.auto_applied || (st.apply_result && st.apply_result.success)) {
					monitorSuccessAlertEl.style.display = 'block';
				}
				// После подбора перечитываем конфигурацию: иначе строки сервисов
				// остаются «не настроен», пока не перезагрузишь страницу.
				if (!doneRefreshRequested) {
					doneRefreshRequested = true;
					getZapretInfo().then(function(info) {
						zapretInfo = info || {};
						try { updateSummaryBox(); } catch (e) {}
						try { updateActiveStrategyDisplay(); } catch (e) {}
						try { renderTargetTiles(); } catch (e) {}
						try { refreshStatsCounts(); } catch (e) {}
					});
				}
			} else if (st.status === 'error') {
				progressPhaseEl.textContent = 'Ошибка сканирования';
				progressPhaseEl.style.color = '#ff3860';
				progressBarEl.style.background = '#ff3860';
				btnCopyDiagOnError.style.display = 'inline-flex';
			} else if (st.status === 'running') {
				progressBarEl.style.background = 'linear-gradient(90deg, #3273dc, #00d1b2)';
				// Stall protection: show diagnostic button if no progress for > 180s
				if (Date.now() - lastProgressChangeTime > 180000) {
					btnCopyDiagOnError.style.display = 'inline-flex';
				} else {
					btnCopyDiagOnError.style.display = 'none';
				}
			}

			if (st.isp && st.isp.trim() !== '') {
				var pIsp = prettyProvider(st.isp);
				ispValEl.textContent = pIsp; ispValEl.title = st.isp || '';
				if (providerStatEl) { providerStatEl.textContent = pIsp; providerStatEl.title = st.isp || ''; }
			}
			if (st.block_type && st.block_type.trim() !== '') {
				blockTypeValEl.textContent = formatBlockType(st.block_type);
			}

			if (st.dpi_fingerprint && Array.isArray(st.dpi_fingerprint.vulns) && st.dpi_fingerprint.vulns.length > 0) {
				dpiFingerprintBadgesEl.innerHTML = '';
				var badgeColors = {
					geneva: '#00d1b2',
					hostfake: '#61afef',
					seqovl: '#e5c07b',
					multidisorder: '#c678dd',
					fake: '#98c379',
					oob: '#e06c75',
					syndata: '#d19a66',
					wssize: '#56b6c2',
					multisplit: '#4fa6ed'
				};
				st.dpi_fingerprint.vulns.forEach(function(v) {
					var label = (st.dpi_fingerprint.labels && st.dpi_fingerprint.labels[v]) || v;
					var color = badgeColors[v] || '#00d1b2';
					dpiFingerprintBadgesEl.appendChild(E('span', {
						class: 'badge',
						style: 'background: rgba(255,255,255,0.06); border: 1px solid ' + color + '; color: ' + color + '; font-size: 11px; padding: 2px 7px; border-radius: 4px; font-weight: 600;'
					}, '✓ ' + label));
				});
			}

			if (scanLogPreEl && st.log && String(st.log).trim() !== '') {
				var nearBottom = (scanLogPreEl.scrollHeight - scanLogPreEl.scrollTop - scanLogPreEl.clientHeight) < 36;
				scanLogPreEl.textContent = String(st.log).trim();
				if (scanLogWrapEl) scanLogWrapEl.style.display = '';
				if (nearBottom || (st.status === 'running' && scanLogPreEl.scrollTop === 0)) {
					scanLogPreEl.scrollTop = scanLogPreEl.scrollHeight;
				}
			}
			if (scanLogStateEl) {
				if (st.status === 'running') {
					scanLogStateEl.textContent = '● идёт запись';
					scanLogStateEl.style.color = '#00d1b2';
				} else if (st.status === 'done') {
					scanLogStateEl.textContent = '✓ завершён';
					scanLogStateEl.style.color = '#98c379';
				} else if (st.status === 'error') {
					scanLogStateEl.textContent = '✗ ошибка';
					scanLogStateEl.style.color = '#ff3860';
				}
			}
			if (activeLogTab === 'scanner' && st.log) {
				consoleLogEl.textContent = st.log;
				if (autoLogScroll) consoleLogEl.scrollTop = consoleLogEl.scrollHeight;
			}

			if (st.circular && st.circular.trim() !== '') {
				lastCircular = st.circular;
			}

			// Список принадлежит той цели, для которой шёл подбор: иначе при
			// переключении YouTube/Discord показывались бы чужие результаты.
			if (st.strategies && st.strategies.length > 0 && (!st.target || st.target === currentTarget)) {
				lastResults = st.strategies;
				renderStrategyCards(st.strategies);
				resultsTargetLoaded = currentTarget;
			}
		}

		// Свой список для каждой цели: берём сохранённый результат из службы.
		var resultsTargetLoaded = null;
		function loadResultsForTarget(target) {
			if (!target || target === 'test_strategy') return;
			resultsTargetLoaded = target;
			// Сразу скрываем панель перебора от предыдущей цели, пока грузим новую.
			uniqueStrategiesCount = 0;
			updateBatchUI();
			fs.exec(HELPER_BIN, ['results', target]).then(function(res) {
				var d = null;
				try { d = JSON.parse(res.stdout); } catch (e) {}
				if (resultsTargetLoaded !== target) return; // цель уже переключили
				var list = (d && Array.isArray(d.strategies)) ? d.strategies : [];
				lastResults = list;
				if (list.length > 0) {
					renderStrategyCards(list);
				} else {
					uniqueStrategiesCount = 0;
					strategiesListEl.innerHTML = '';
					var label = (PRESET_DEFS[target] && PRESET_DEFS[target].name) || target;
					resultsCard.style.display = 'block';
					isStrategiesExpanded = false;
					var titleEl = resultsCard.querySelector('.bcw-card-title');
					if (titleEl) titleEl.textContent = 'Найденные рабочие стратегии (0)';
					var badge = resultsCard.querySelector('.bcw-strats-count-badge');
					if (badge) badge.textContent = '0 шт.';
					updateBatchUI();
					strategiesListEl.appendChild(E('div', { style: 'padding: 12px 14px; color: #abb2bf; font-size: 13px; line-height: 1.5;' },
						'Для «' + label + '» ещё нет сохранённых результатов подбора — нажмите «Запустить поиск», чтобы найти стратегии именно для этого сервиса.'));
					updateSpoilerUI();
				}
			}).catch(function() {});
		}

		function pluralRu(n, one, few, many) {

			var a = Math.abs(n) % 100, b = a % 10;
			if (a > 10 && a < 20) return many;
			if (b > 1 && b < 5) return few;
			if (b === 1) return one;
			return many;
		}

		function stratFamilyOf(args) {
			var m = /--lua-desync=([a-z_]+)/.exec(args || '');
			return m ? m[1] : 'прочее';
		}

		// Применение через фоновую задачу: сама операция с проверкой видео
		// может идти дольше таймаута LuCI RPC, поэтому UI опрашивает статус.
		// Применение в фоне + опрос статуса. Отдельная функция, чтобы её
		// могли использовать и карточки стратегий, и модалка «найдена стратегия».
		function startApplyCore(target, args) {
			return fs.exec(HELPER_BIN, ['apply_bg', '--target', target, '--script', args]).then(function(res) {
				var started = parseHelperJson(res) || {};
				if (!started.success) return null;
				return started;
			}, function() {
				// rpcd может оборвать вызов по таймауту, хотя фоновый apply уже
				// стартовал. Не считаем это ошибкой — опрашиваем apply_status.
				return { started: true, rpc_timeout: true, id: null };
			}).then(function(started) {
				if (!started || !started.started) return null;
				var runId = started.id || null;
				return new Promise(function(resolve, reject) {
					var tries = 0;
					function poll() {
						var cargs = runId ? ['apply_status', '--id', runId] : ['apply_status'];
						fs.exec(HELPER_BIN, cargs).then(function(r) {
							var out = parseHelperJson(r) || {};
							if (out.pending) {
								tries++;
								if (tries > 150) { reject(new Error('превышено время применения')); return; }
								setTimeout(poll, 2000);
							} else {
								if (runId && out) out.run_id = runId;
								resolve(out);
							}
						}).catch(function() {
							// rpcd может быть кратковременно занят перезапуском службы.
							tries++;
							if (tries > 150) { reject(new Error('статус применения недоступен')); return; }
							setTimeout(poll, 2000);
						});
					}
					poll();
				});
			});
		}
		// issue #3: понятная причина, почему стратегия не оставлена в конфигурации.
		function applyFailureSummary(out) {
			out = out || {};
			var lines = [];
			var rolled = out.rolled_back === true;
			var isHelperErr = out.success === false && !rolled;
			var title = isHelperErr
				? 'Стратегия не применена'
				: (rolled ? 'Стратегия не подтвердилась — возвращена прежняя конфигурация'
				          : 'Стратегия записана, но трафик не подтверждён');
			if (out.error) {
				lines.push({ label: 'Ошибка helper', value: out.error });
			} else if (isHelperErr) {
				lines.push({ label: 'Ошибка helper', value: 'неизвестная ошибка' });
			}
			var cp = out.client_probe || {};
			var video = cp.video || {};
			var vcode = video.video_code || video.code || '';
			var vstate = video.verification_state || '';
			if (vcode || vstate || video.transfer_verified != null) {
				var vtext = vcode ? ('код ' + vcode) : 'код —';
				if (vstate) vtext += ', ' + vstate;
				if (video.transfer_verified === true) vtext += ', передача подтверждена';
				if (video.transfer_verified === false) vtext += ', передача не подтверждена';
				lines.push({ label: 'Видео-хост googlevideo', value: vtext });
				if (String(vcode) === '000') {
					lines.push({ label: 'Вероятная причина', value: 'ТСПУ рвёт видеопоток; стратегия не прошла проверку объёма. Нужна другая техника (fakeddisorder / fake+multisplit и т.п.).' });
				}
			}
			var api = cp.api || out.api || {};
			var acode = api.code || api.status || '';
			if (acode) lines.push({ label: 'API YouTube (youtubei)', value: String(acode) });
			var md = out.multi_domain || {};
			if (md.overall_status) lines.push({ label: 'Проверка доменов', value: String(md.overall_status) + (md.http_code ? ' (HTTP ' + md.http_code + ')' : '') });
			var st = out.stall_reason || video.stall_reason || '';
			if (st) lines.push({ label: 'Причина остановки', value: String(st) });
			if (rolled) lines.push({ label: 'Что сделано', value: 'Прежняя рабочая конфигурация восстановлена, служба перезапущена.' });
			if (out.run_id) lines.unshift({ label: 'Run ID', value: String(out.run_id) });
			if (!lines.length && out.message) lines.push({ label: 'Причина', value: String(out.message) });
			if (!lines.length) lines.push({ label: 'Результат', value: 'Подробности: /tmp/blockcheckw_apply_result.json и раздел «Диагностика».' });
			return { title: title, rolledBack: rolled, isHelperErr: isHelperErr, lines: lines };
		}

		function showApplyFailureModal(opts) {
			opts = opts || {};
			var out = opts.applyResult || {};
			var sum = applyFailureSummary(out);
			var label = opts.label || (PRESET_DEFS[currentTarget] && PRESET_DEFS[currentTarget].name) || currentTarget;
			var body = [
				E('div', { style: 'background: rgba(229,96,92,0.12); border: 1.5px solid #e5605c; border-radius: 8px; padding: 12px 14px; margin-bottom: 12px;' }, [
					E('div', { style: 'font-weight: bold; color: #e5605c; font-size: 14px;' }, '✗ ' + sum.title),
					E('p', { style: 'margin: 6px 0 0 0; font-size: 12.5px; color: #e5e9f0; line-height: 1.5;' },
						'Направление: ' + label + '. ' + (sum.rolledBack
							? 'Чтобы не оставить вас без обхода, служба вернулась к предыдущей рабочей стратегии.'
							: (sum.isHelperErr
								? 'Применение не запускалось — текущая конфигурация не изменена.'
								: 'Стратегия сохранена в конфигурации, но подтвердить трафик не удалось.')))
				]),
				E('div', { style: 'background: #1c2027; border: 1px solid #282c34; border-radius: 6px; padding: 10px 12px; margin-bottom: 12px; font-size: 12.5px; display: flex; flex-direction: column; gap: 6px;' },
					sum.lines.map(function(row) {
						return E('div', { style: 'display: flex; justify-content: space-between; gap: 12px; align-items: flex-start;' }, [
							E('span', { style: 'color: #abb2bf; flex: 0 0 auto;' }, row.label + ':'),
							E('span', { style: 'color: #e5e9f0; text-align: right; word-break: break-word;' }, row.value)
						]);
					})),
				E('div', { style: 'font-size: 12.5px; line-height: 1.5; color: #abb2bf;' }, 'Что попробовать: выбрать другую стратегию из списка найденных (другое семейство приёмов), проверить доступность или открыть «Диагностику». Если ничего не помогает — «Откат» вернёт конфигурацию перед последним применением (или выберите проверенный снимок через «Откат» в шапке).')
			];
			var modalBtnStyle = 'height: 34px; min-height: 34px; padding: 0 12px; font-size: 12px;';
			var actions = [
				(opts.retry ? E('button', { type: 'button', class: 'bcw-diag-btn bcw-diag-btn-primary', style: modalBtnStyle, click: function() { ui.hideModal(); try { opts.retry(); } catch (e) {} } }, '🔁 Повторить') : null),
				E('button', { type: 'button', class: 'bcw-diag-btn', style: modalBtnStyle, click: function() { ui.hideModal(); testActiveConnection(); } }, '🌐 Проверить'),
				E('button', { type: 'button', class: 'bcw-diag-btn', style: modalBtnStyle, click: function() { ui.hideModal(); showDiagnosticsModal(); } }, '📋 Диагностика'),
				E('button', { type: 'button', class: 'bcw-diag-btn', style: modalBtnStyle, click: function() { ui.hideModal(); rollbackConfig(); } }, '↩ Откат'),
				E('button', { type: 'button', class: 'bcw-diag-btn', style: modalBtnStyle, click: function() { ui.hideModal(); } }, 'Закрыть')
			].filter(Boolean);
			bcwShowModal('✗ Стратегия не применена — ' + label, body, actions);
		}

		function applyStrategyFromCard(args, btn, targetOverride) {
			var tgt = targetOverride || currentTarget;
			var label = (PRESET_DEFS[tgt] && PRESET_DEFS[tgt].name) || tgt;
			var isYtTarget = (tgt === 'preset_youtube' || tgt === 'youtube');
			var oldText = btn.textContent;
			btn.disabled = true;
			btn.textContent = isYtTarget ? '⏳ Применяю и проверяю видео...' : '⏳ Применяю и проверяю...';
			startApplyCore(tgt, args).then(function(out) {
				if (!out) {
					ui.addNotification(null, E('p', {}, '✗ Не удалось запустить применение'), 'danger');
					return null;
				}
				if (out.success && out.all_ok) {
					ui.addNotification(null, E('p', {}, (isYtTarget ? '✓ Стратегия применена и проверена, видео-хост доступен: ' : '✓ Стратегия применена и проверена: ') + label), 'info');
				} else {
					var shortMsg = out.rolled_back
						? '⚠ Стратегия не прошла проверку — прежняя конфигурация восстановлена. Открыл подробности.'
						: (!out.success
							? ('✗ Не удалось применить: ' + (out.error || 'ошибка'))
							: '⚠ Стратегия записана, но трафик не подтвердился. Открыл подробности.');
					ui.addNotification(null, E('p', {}, shortMsg), (out.success || out.rolled_back) ? 'warning' : 'danger');
					showApplyFailureModal({ applyResult: out, label: label, retry: function() { applyStrategyFromCard(args, btn, tgt); } });
				}
				return getZapretInfo().catch(function() { return null; });
			}).then(function(info) {
				if (!info) {
					ui.addNotification(null, E('p', {}, 'Результат применения получен; обновите страницу, если данные не обновились.'), 'warning');
					return;
				}
				zapretInfo = info;
				updateSummaryBox();
				updateActiveStrategyDisplay();
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, '⚠ Применение/опрос статуса прерван: ' + err), 'warning');
			}).then(function() {
				btn.disabled = false;
				btn.textContent = oldText;
			});
		}
		function renderStrategyCards(strategies) {
			resultsCard.style.display = 'block';
			strategiesListEl.innerHTML = '';

			// Deduplicate strategies and collect supported protocols
			var uniqueStrats = [];
			var seen = {};
			var families = {};

			(strategies || []).forEach(function(strat) {
				var sText = (typeof strat === 'string') ? strat : (strat.args || JSON.stringify(strat));
				if (!sText || sText.trim() === '') return;
				sText = sText.trim();

				if (!seen[sText]) {
					var item = {
						args: sText,
						protocols: []
					};
					if (typeof strat === 'object') {
						if (Array.isArray(strat.protocols)) {
							item.protocols = strat.protocols.slice();
						} else if (strat.protocol) {
							item.protocols.push(strat.protocol.replace(/^HTTPS\//, ''));
						}
					}
					seen[sText] = item;
					families[stratFamilyOf(sText)] = true;
					uniqueStrats.push(item);
				} else {
					if (typeof strat === 'object') {
						var toAdd = [];
						if (Array.isArray(strat.protocols)) {
							toAdd = strat.protocols;
						} else if (strat.protocol) {
							toAdd = [strat.protocol.replace(/^HTTPS\//, '')];
						}
						toAdd.forEach(function(p) {
							if (seen[sText].protocols.indexOf(p) === -1) {
								seen[sText].protocols.push(p);
							}
						});
					}
				}
			});

			var familyCount = Object.keys(families).length;
			uniqueStrategiesCount = uniqueStrats.length;
			lastRenderedUniqueStrats = uniqueStrats.slice();
			updateCircBuildBtn();
			var resultsTitle = resultsCard.querySelector('.bcw-card-title');
			if (resultsTitle) {
				resultsTitle.textContent = 'Найденные рабочие стратегии (' + uniqueStrategiesCount + ' ' +
					pluralRu(uniqueStrategiesCount, 'вариант', 'варианта', 'вариантов') + ', ' + familyCount + ' ' +
					pluralRu(familyCount, 'приём', 'приёма', 'приёмов') + ')';
			}
			var badgeEl = resultsCard.querySelector('.bcw-strats-count-badge');
			if (badgeEl) {
				badgeEl.textContent = uniqueStrategiesCount + ' шт.';
			}
			updateSpoilerUI();
			updateBatchUI();

			uniqueStrats.forEach(function(strat, idx) {
				var sText = strat.args;
				var protoBadgeText = '';
				if (strat.protocols && strat.protocols.length > 0) {
					protoBadgeText = strat.protocols.join(' + ');
				}

				var sChk = E('input', {
					type: 'checkbox',
					style: 'width: 15px; height: 15px; cursor: pointer; accent-color: #61afef; margin: 0;',
					title: 'Отметить для сборки Circular-связки',
					change: function() { toggleCircSelection(sText, this.checked); }
				});
				registerCircCheckbox(sText, sChk);

				var card = E('div', {
					class: 'bcw-strat-item',
					style: 'display: flex; flex-direction: column; gap: 8px; width: 100%; box-sizing: border-box;'
				}, [
					E('div', { class: 'bcw-strat-header', style: 'display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;' }, [
						E('div', { style: 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap;' }, [
							sChk,
							E('span', { class: 'badge cbi-color-green', style: 'font-weight: bold;' }, '#' + (idx + 1) + ' 100% Работает'),
							protoBadgeText ? E('span', { class: 'badge cbi-color-blue', style: 'font-weight: 600;' }, '🌐 ' + protoBadgeText) : '',
							E('strong', { style: 'color: #61afef; font-size: 12.5px;' }, 'Одиночная стратегия'),
							E('span', { class: 'badge bcw-strat-family', style: 'background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.12); color: #98c379; font-size: 11px; font-weight: 600;' }, stratFamilyOf(sText)),
						]),
						E('div', { style: 'margin-left: auto; display: flex; align-items: center; gap: 8px;' }, [
							E('button', {
								class: 'bcw-btn-sm cbi-button cbi-button-neutral',
								style: 'height: 28px; padding: 0 10px; font-size: 12px;',
								title: 'Скопировать аргументы стратегии',
								click: function(ev) { if (ev) ev.stopPropagation(); copyWinnerText(sText, this); }
							}, '📋'),
							E('button', {
								class: 'bcw-btn-sm cbi-button cbi-button-action',
								style: 'height: 28px; padding: 0 12px; font-size: 12px; font-weight: 600; white-space: nowrap;',
								title: 'Применить эту стратегию к выбранному сервису',
								click: function() { applyStrategyFromCard(sText, this); }
							}, '⚡ Применить')
						])
					]),
					E('pre', {
						class: 'bcw-code-box',
						style: 'max-height: 140px;'
					}, sText)
				]);
				strategiesListEl.appendChild(card);
			});
		}

		function testActiveConnection() {
			var pDef = PRESET_DEFS[currentTarget] || PRESET_DEFS['builtin'] || {};
			var url = pDef.test_url || 'https://rutracker.org';
			if (currentTarget === 'domains') {
				var d = customDomainInput.value.trim();
				if (d) {
					if (!/^https?:\/\//i.test(d)) d = 'https://' + d;
					url = d;
				}
			} else if (currentTarget === 'builtin' || String(currentTarget).indexOf('custom_') === 0) {
				var chosenP = (wsProbeSel && wsProbeSel.value) || pDef.domain || '';
				if (!chosenP && wsDomainsTa) {
					var pTokens = parseDomainTokens(wsDomainsTa.value || '').domains.filter(function(x) { return x.charAt(0) !== '!'; });
					if (pTokens.length) chosenP = pTokens[0].replace(/^\^+/, '');
				}
				if (chosenP) url = /^https?:\/\//i.test(chosenP) ? chosenP : ('https://' + chosenP);
			} else if (currentTarget === 'test_strategy') {
				var u = testUrlInput.value.trim();
				if (u) {
					if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
					url = u;
				}
			}

			var chosenStratName = (currentTarget === 'test_strategy') ? testStrategySelectEl.value : null;
			var stratObj = chosenStratName ? zapretAllStrategies.find(function(s) { return s.section === chosenStratName; }) : null;

			bcwShowModal('Комплексная проверка доступности', [
				E('p', { class: 'spinning' }, 'Отправка проверочных сетевых запросов и замер передачи данных к ' + (pDef.label || currentTarget) + '...')
			]);

			runLongHelper(['test', currentTarget, url]).then(function(res) {
				if (res.cancelled) { ui.hideModal(); return; }
				ui.hideModal();
				var parsed = null;
				try { parsed = JSON.parse(res.stdout); } catch(e) {}
				if (!parsed) {
					var rawHint = String(res.stdout || '').trim();
					ui.addNotification(null, E('p', {}, rawHint ? 'Не удалось проанализировать ответ проверки.' : 'Не удалось проанализировать ответ проверки (пустой ответ helper — проверьте Диагностику).'), 'danger');
					return;
				}
				if (parsed.error || parsed.overall_status === 'error') {
					ui.addNotification(null, E('p', {}, 'Ошибка проверки: ' + (parsed.error || 'неизвестная ошибка')), 'danger');
					return;
				}

				var isAllOk = parsed.all_ok === true;
				var isAccessible = parsed.accessible === true;
				var statusType = parsed.overall_status || (isAllOk ? 'optimal' : isAccessible ? 'degraded' : 'blocked');

				var bannerColor = (statusType === 'optimal') ? '#00d1b2' :
				                  (statusType === 'degraded') ? '#f59e0b' : '#94a3b8';
				var bannerBg = (statusType === 'optimal') ? 'rgba(0, 209, 178, 0.12)' :
				               (statusType === 'degraded') ? 'rgba(245, 158, 11, 0.12)' : 'rgba(239, 68, 68, 0.12)';
				var bannerIcon = (statusType === 'optimal') ? '🟢' :
				                 (statusType === 'degraded') ? '🟡' : '⚪';
				var bannerTitle = (statusType === 'optimal') ? 'Требования проверки выполнены (не тест воспроизведения)' :
				                  (statusType === 'degraded') ? 'Часть требований не подтверждена' :
				                  'Результат неизвестен / передача не подтверждена';

				var rows = [];
				if (parsed.endpoints && Array.isArray(parsed.endpoints)) {
					parsed.endpoints.forEach(function(ep) {
						var epOk = ep.accessible === true;
						var speedText = ep.speed_kbs > 1024 ? ((ep.speed_kbs / 1024).toFixed(1) + ' МБ/с') : (ep.speed_kbs + ' КБ/с');
						rows.push(E('div', {
							style: 'display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; background: rgba(0,0,0,0.2); border-radius: 6px; margin-bottom: 6px; font-size: 13px; flex-wrap: wrap; gap: 8px;'
						}, [
							E('div', { style: 'display: flex; flex-direction: column; gap: 2px;' }, [
								E('strong', { style: 'color: #e5e9f0;' }, ep.name),
								E('span', { style: 'font-size: 11px; color: #abb2bf;' }, ep.url)
							]),
							E('div', { style: 'display: flex; align-items: center; gap: 8px;' }, [
								epOk ? E('span', { class: 'badge cbi-color-green', style: 'font-size: 11px;' }, '✓ HTTP ' + ep.http_code) :
								       (ep.truncated ? E('span', { class: 'badge cbi-color-amber', style: 'font-size: 11px; background: #d19a66; color: #000; font-weight: bold;' }, '⚠️ Неполный ответ') :
								                       E('span', { class: 'badge cbi-color-red', style: 'font-size: 11px;' }, 'Не подтверждено, код ' + ep.http_code + ' / ' + (ep.stall_reason || 'unknown'))),
								ep.size_bytes > 0 ? E('span', { style: 'font-size: 11px; color: #61afef; font-weight: bold;' }, ep.size_bytes + ' Б / ' + speedText) : null,
								ep.time_sec ? E('span', { style: 'font-size: 11px; color: #5c6370;' }, ep.time_sec + 'с') : null
							].filter(Boolean))
						]));
					});
				}

				var adviceText = !isServiceRunning ? 'Служба остановлена. Запустите её и повторите проверку.' :
					(statusType === 'degraded') ? 'Служба работает, но часть запросов не подтвердилась. Проверьте диагностику или запустите подбор другой стратегии.' :
					(statusType === 'blocked' || statusType === 'unknown') ? 'Доступ не подтверждён. Проверьте диагностику; если служба работает — подберите другую стратегию.' : '';
				var modalBody = [
					E('div', {
						style: 'background: ' + bannerBg + '; border: 1.5px solid ' + bannerColor + '; border-radius: 8px; padding: 12px 16px; margin-bottom: 14px;'
					}, [
						E('div', { style: 'display: flex; align-items: center; gap: 8px; font-weight: bold; font-size: 14px; color: ' + bannerColor + ';' }, [
							E('span', { style: 'font-size: 20px;' }, bannerIcon),
							E('span', {}, bannerTitle)
						]),
						E('p', { style: 'margin: 6px 0 0 0; font-size: 12px; color: #e5e9f0; line-height: 1.4;' }, parsed.message)
					]),
					adviceText ? E('div', {
						style: 'padding: 10px 12px; background: rgba(97, 175, 239, 0.10); border-left: 3px solid #61afef; border-radius: 4px; font-size: 12.5px; color: #e5e9f0; line-height: 1.45; margin-bottom: 12px;'
					}, [E('strong', { style: 'color: #61afef;' }, 'Что делать: '), adviceText]) : null,
					E('div', { style: 'margin-bottom: 12px; font-weight: bold; color: #61afef; font-size: 13px;' }, '🌐 Проверенные эндпоинты и передача данных:'),
					E('div', { style: 'max-height: 240px; overflow-y: auto; margin-bottom: 14px;' }, rows),
					stratObj && !stratObj.enabled ? E('div', {
						style: 'padding: 8px 12px; background: rgba(229, 192, 123, 0.15); border-left: 3px solid #e5c07b; border-radius: 4px; font-size: 12px; color: #e5c07b; margin-bottom: 10px;'
					}, '⚠️ Внимание: стратегия zapret2.' + stratObj.section + ' сейчас отключена в Zapret2, трафик идет без неё.') : null
				].filter(Boolean);

				var modalButtons = [];
				if (!isServiceRunning) {
					modalButtons.push(E('button', {
						class: 'cbi-button cbi-button-action',
						style: 'padding: 6px 16px; font-size: 13px; font-weight: bold;',
						click: function() { ui.hideModal(); svcAction('start'); }
					}, '▶ Запустить службу'));
				}
				modalButtons.push(E('button', {
					class: 'cbi-button cbi-button-neutral',
					style: 'padding: 6px 16px; font-size: 13px;',
					click: function() { ui.hideModal(); showDiagnosticsModal(); }
				}, '🩺 Диагностика'));
				if (!isAllOk) {
					modalButtons.push(E('button', {
						class: 'cbi-button cbi-button-action',
						style: 'padding: 6px 16px; font-size: 13px; font-weight: bold;',
						click: function() {
							ui.hideModal();
							startScan();
						}
					}, '⚡ Запустить поиск рабочей стратегии'));
				}
				modalButtons.push(E('button', {
					class: 'cbi-button cbi-button-neutral',
					style: 'padding: 6px 16px; font-size: 13px;',
					click: function() { ui.hideModal(); }
				}, 'Закрыть'));

				bcwShowModal('Результаты проверки: ' + (pDef.label || currentTarget), modalBody, modalButtons);
			}).catch(function() {
				ui.hideModal();
				var why = isServiceRunning ?
					'Проверка не выполнилась. Откройте диагностику и проверьте журнал helper.' :
					'Служба остановлена — проверка недоступна. Запустите службу Zapret2Wizard и повторите проверку.';
				var btns = [];
				if (!isServiceRunning) {
					btns.push(E('button', { class: 'cbi-button cbi-button-action', click: function() { ui.hideModal(); svcAction('start'); } }, '▶ Запустить службу'));
				}
				btns.push(E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); showDiagnosticsModal(); } }, '🩺 Диагностика'));
				btns.push(E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть'));
				bcwShowModal('Не удалось выполнить проверку', [
					E('p', { style: 'font-size:13px; color:#e5e9f0; line-height:1.5;' }, why)
				], btns);
			});
		}

		function runSpeedTest() {
			var pDef = PRESET_DEFS[currentTarget] || PRESET_DEFS['builtin'] || {};
			var url = pDef.test_url || 'https://www.youtube.com';
			if (currentTarget === 'domains') {
				var d = customDomainInput.value.trim();
				if (d) {
					if (!/^https?:\/\//i.test(d)) d = 'https://' + d;
					url = d;
				}
			} else if (currentTarget === 'test_strategy') {
				var u = testUrlInput.value.trim();
				if (u) {
					if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
					url = u;
				}
			}

			bcwShowModal('⚡ Ограниченный HTTP-образец', [
				E('div', { style: 'text-align: center; padding: 18px 10px;' }, [
					E('p', { class: 'spinning', style: 'font-size: 15px; font-weight: bold; color: #61afef;' },
						'Проверка передачи HTTP-данных к ' + (pDef.name || currentTarget) + '...'),
					E('p', { style: 'font-size: 12px; color: #abb2bf; margin-top: 6px;' },
						'Ограниченный объём, время и скорость запроса. Воспроизведение и причина сетевых ошибок не определяются.')
				])
			]);

			runLongHelper(['speedtest', currentTarget, url], 120).then(function(res) {
				if (res.cancelled) { ui.hideModal(); return; }
				ui.hideModal();
				var parsed = null;
				try { parsed = JSON.parse(res.stdout); } catch(e) {}
				if (!parsed) {
					ui.addNotification(null, E('p', {}, 'Не удалось проанализировать ответ замера скорости.'), 'danger');
					return;
				}

				var isThrottled = parsed.throttled === true;
				var isSuccess = parsed.success === true;
				var badgeColor = isThrottled ? '#ef4444' : (parsed.rating_badge === 'cbi-color-green' ? '#00d1b2' : '#f59e0b');
				var bannerBg = isThrottled ? 'rgba(239, 68, 68, 0.12)' : (parsed.rating_badge === 'cbi-color-green' ? 'rgba(0, 209, 178, 0.12)' : 'rgba(245, 158, 11, 0.12)');
				var icon = isThrottled ? '🔴' : (parsed.rating === '4k' ? '🚀' : parsed.rating === '2k' ? '🟢' : '🟡');

				var speedVal = parsed.speed_known === false ? 'Не измерено' : (parsed.speed_mbs > 0 ? (parsed.speed_mbs + ' МБ/с') : (parsed.speed_kbs + ' КБ/с'));
				var speedMbps = parsed.speed_known === false ? '' : (parsed.speed_mbps != null ? (parsed.speed_mbps + ' Мбит/с') : '');
				var connectText = parsed.connect_known === false ? 'Не измерено' : (parsed.latency_ms || 0) + ' мс';
				var volumeText = (parsed.bytes_known === false ? 'Объём не измерен' : (parsed.size_mb || '0') + ' МБ') + ' / ' + (parsed.elapsed_known === false ? 'время не измерено' : (parsed.total_time_sec || '0') + 'с');

				var modalBody = [
					E('div', {
						style: 'background: ' + bannerBg + '; border: 1.5px solid ' + badgeColor + '; border-radius: 8px; padding: 16px; margin-bottom: 16px; text-align: center;'
					}, [
						E('div', { style: 'font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: #abb2bf; font-weight: 600;' }, 'Измеренная скорость образца (ограничена бюджетом)'),
						E('div', { style: 'font-size: 32px; font-weight: 900; color: ' + badgeColor + '; margin: 6px 0;' }, speedVal),
						speedMbps ? E('div', { style: 'font-size: 14px; color: #abb2bf; font-weight: 600;' }, '≈ ' + speedMbps) : null,
						E('div', { style: 'display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; padding: 4px 14px; border-radius: 20px; background: rgba(0,0,0,0.25); font-weight: bold; font-size: 13px; color: ' + badgeColor + ';' }, [
							E('span', {}, icon),
							E('span', {}, parsed.rating_title || parsed.rating)
						])
					].filter(Boolean)),

					E('div', {
						style: 'display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 16px;'
					}, [
						E('div', { style: 'background: rgba(0,0,0,0.2); border-radius: 6px; padding: 10px; text-align: center;' }, [
							E('div', { style: 'font-size: 11px; color: #abb2bf;' }, 'TCP connect'),
							E('div', { style: 'font-size: 15px; font-weight: bold; color: #e5e9f0; margin-top: 4px;' }, connectText)
						]),
						E('div', { style: 'background: rgba(0,0,0,0.2); border-radius: 6px; padding: 10px; text-align: center;' }, [
							E('div', { style: 'font-size: 11px; color: #abb2bf;' }, 'Время отклика (TTFB)'),
							E('div', { style: 'font-size: 15px; font-weight: bold; color: #e5e9f0; margin-top: 4px;' }, parsed.ttfb_known === false ? 'Не измерено' : (parsed.ttfb_ms || 0) + ' мс')
						]),
						E('div', { style: 'background: rgba(0,0,0,0.2); border-radius: 6px; padding: 10px; text-align: center;' }, [
							E('div', { style: 'font-size: 11px; color: #abb2bf;' }, 'Объем теста'),
							E('div', { style: 'font-size: 15px; font-weight: bold; color: #e5e9f0; margin-top: 4px;' }, volumeText)
						])
					]),

					parsed.ggc_mapping ? E('div', {
						style: 'background: rgba(0,0,0,0.25); border: 1px solid var(--bcw-border-sub); border-radius: 6px; padding: 10px 14px; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;'
					}, [
						E('div', { style: 'display: flex; align-items: center; gap: 10px;' }, [
							E('span', { style: 'font-size: 18px;' }, '🌐'),
							E('div', {}, [
								E('div', { style: 'font-size: 11px; color: #abb2bf;' }, 'Маршрутизация Google Global Cache (GGC):'),
								E('div', { style: 'font-size: 13px; font-weight: bold; color: #e5e9f0;' },
									(parsed.ggc_mapping.cluster || 'Неизвестен') + ' (' + (parsed.ggc_mapping.operator || 'Google CDN') + ' • ' + (parsed.ggc_mapping.city || 'Регион') + ')')
							])
						]),
						E('span', {
							class: 'badge ' + (parsed.ggc_mapping.is_local ? 'cbi-color-green' : 'cbi-color-amber'),
							style: 'font-size: 11px; padding: 4px 10px; font-weight: 600;'
						}, parsed.ggc_mapping.is_local ? '✓ Локальный узел РФ' : '⚠️ Резервный ЦОД (Европа)')
					]) : null,

					E('div', {
						style: 'padding: 12px 14px; background: rgba(0,0,0,0.2); border-left: 3px solid ' + badgeColor + '; border-radius: 6px; font-size: 13px; line-height: 1.5; color: #e5e9f0; margin-bottom: 14px;'
					}, [
						E('strong', { style: 'display: block; margin-bottom: 4px; color: ' + badgeColor + ';' },
							'Наблюдение (воспроизведение неизвестно):'),
						E('span', {}, (parsed.verdict || '') + ' Бюджет: ' + (parsed.budgetcap || 0) + ' Б; предел скорости: ' + (parsed.speed_cap_bytes_per_sec || 0) + ' Б/с.'),
						parsed.fallback ? E('p', {}, 'Резервный узел: ' + (parsed.fallback.endpoint_id || '') + ' — ' + (parsed.fallback.reason || 'unknown') + '. Не заменяет основной результат.') : null
					].filter(Boolean)),

					E('div', { style: 'font-size: 11px; color: #5c6370; text-align: center;' },
						'Тестовый узел: ' + (parsed.test_name || '') + ' (' + (parsed.test_endpoint || '') + ')'),
					(isThrottled || !isSuccess || parsed.speed_known === false) ? E('div', {
						style: 'padding: 10px 12px; background: rgba(245, 158, 11, 0.12); border-left: 3px solid #f59e0b; border-radius: 4px; font-size: 12.5px; color: #e5e9f0; line-height: 1.45; margin-top: 8px;'
					}, [E('strong', { style: 'color: #f59e0b;' }, 'Что делать: '), isThrottled ?
						'Провайдер ограничивает скорость образца. Запустите подбор другой стратегии или проверьте диагностику; замер не подтверждает воспроизведение.' :
						'Замер не дал измеримого результата. Проверьте диагностику и повторите замер; если ограничение повторяется — подберите другую стратегию.']) : null
				].filter(Boolean);

				var modalButtons = [
					E('button', {
						class: 'cbi-button cbi-button-neutral',
						style: 'padding: 6px 16px;',
						click: function() { ui.hideModal(); }
					}, 'Закрыть'),
					E('button', {
						class: 'cbi-button cbi-button-neutral',
						style: 'padding: 6px 16px; margin-left: 8px;',
						click: function() { runSpeedTest(); }
					}, '🔄 Повторить замер')
				];

				modalButtons.push(E('button', {
					class: 'cbi-button cbi-button-neutral',
					style: 'padding: 6px 16px; margin-left: 8px;',
					click: function() { ui.hideModal(); showDiagnosticsModal(); }
				}, '🩺 Диагностика'));
				if (currentTarget === 'preset_youtube' || currentTarget === 'youtube') {
					modalButtons.push(E('button', {
						class: 'cbi-button cbi-button-neutral',
						style: 'padding: 6px 16px; margin-left: 8px;',
						click: function() {
							ui.hideModal();
							if (typeof switchMainTab === 'function') switchMainTab('diagnostics');
							setTimeout(function() {
								var el = document.getElementById('bcw-deep-diag-card');
								if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
								if (typeof triggerDeepYtProbe === 'function') triggerDeepYtProbe();
							}, 120);
						}
					}, '🎬 Видеопоток (GGC)'));
				}
				if (isThrottled || !isSuccess) {
					modalButtons.push(E('button', {
						class: 'cbi-button cbi-button-action',
						style: 'background: #00d1b2; color: #081a17; font-weight: bold; padding: 6px 18px; margin-left: 8px;',
						click: function() {
							ui.hideModal();
							startScan();
						}
					}, '⚡ Запустить подбор рабочей стратегии'));
				}

				bcwShowModal('Результаты замера скорости: ' + (pDef.name || currentTarget), modalBody, modalButtons);
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', {}, 'Ошибка при выполнении замера скорости: ' + err), 'danger');
			});
		}

		function formatChangelogList(changelog) {
			var items = [];
			if (Array.isArray(changelog)) {
				items = changelog;
			} else if (typeof changelog === 'string' && changelog.trim()) {
				if (changelog.indexOf('\n') !== -1) {
					items = changelog.split('\n');
				} else if (changelog.indexOf(';') !== -1) {
					items = changelog.split(';');
				} else if (changelog.indexOf('•') !== -1) {
					items = changelog.split('•');
				} else {
					items = [changelog];
				}
			}

			items = items.map(function(s) {
				return (typeof s === 'string') ? s.replace(/^[-*•\s]+/, '').trim() : '';
			}).filter(function(s) {
				return s.length > 0;
			});

			if (items.length === 0) {
				return [E('li', { style: 'color: #abb2bf; font-size: 13px;' }, 'Улучшения стабильности и оптимизация работы службы.')];
			}

			return items.map(function(item) {
				return E('li', {
					style: 'margin-bottom: 8px; color: #e5e9f0; line-height: 1.45; font-size: 13px; display: flex; align-items: flex-start; gap: 8px;'
				}, [
					E('span', { style: 'color: #00d1b2; font-weight: bold; flex-shrink: 0;' }, '✓'),
					E('span', {}, item)
				]);
			});
		}

		function showWhatsNewModal(info, isPostUpdate) {
			var ver = info.current_version || '0.15.1';
			var date = info.current_release_date || info.release_date || '31.10.2026';
			var list = formatChangelogList(info.current_changelog || info.changelog);
			var title = isPostUpdate ? ('🎉 Служба успешно обновлена до v' + ver + '!') : ('Что нового в Zapret2Wizard v' + ver);

			bcwShowModal(title, [
				E('div', { style: 'border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 12px; margin-bottom: 14px;' }, [
					E('div', { style: 'font-size: 16px; font-weight: bold; color: #00d1b2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
						isPostUpdate ? '🚀 Обновление успешно установлено' : ('🎉 Релиз v' + ver),
						E('span', { class: 'badge cbi-color-green', style: 'font-size: 11px;' }, 'v' + ver)
					]),
					E('div', { style: 'font-size: 12px; color: #abb2bf; margin-top: 4px;' }, 'Дата релиза: ' + date + ' • Репозиторий: ' + (info.repo || 'prostoy23rus/zapret2wizard') + ' (ветка main)')
				]),
				E('div', { style: 'font-size: 14px; font-weight: bold; color: #61afef; margin-bottom: 8px;' }, '📋 Список внесённых изменений и нововведений:'),
				E('ul', { style: 'list-style: none; padding: 12px 14px; margin: 0 0 16px 0; max-height: 320px; overflow-y: auto; background: rgba(0,0,0,0.25); border-radius: 6px; border: 1px solid #383e4a;' }, list),
				E('div', { style: 'background: rgba(0, 209, 178, 0.06); border: 1px solid rgba(0, 209, 178, 0.2); border-radius: 6px; padding: 10px 14px; font-size: 12px; color: #abb2bf;' }, [
					E('strong', { style: 'color: #00d1b2;' }, '🛡️ Защита настроек: '),
					'Все ваши настроенные стратегии в Zapret2 сохранены и продолжают работать в штатном режиме.'
				])
			], [
				E('button', {
					class: 'cbi-button cbi-button-action',
					style: 'padding: 6px 18px; font-size: 13px; font-weight: bold;',
					click: function() { ui.hideModal(); }
				}, '👍 Отлично, понятно')
			]);
		}

		var updateCheckStatus = {
			checked: false,
			has_update: false,
			latest_version: curVer
		};
		// Не показываем одно и то же уведомление дважды подряд.
		var lastNoUpdateNotifyAt = 0;

		function confirmRunUpdate(targetVer) {
			bcwShowModal('Обновление службы Zapret2Wizard', [
				E('div', { style: 'margin-bottom: 14px;' }, [
					E('div', { style: 'font-size: 16px; font-weight: bold; color: #00d1b2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
						'Доступно обновление',
						E('span', { class: 'badge cbi-color-blue', style: 'font-size: 11px;' }, 'Обновление приложения')
					]),
					updateVersionSummary(curVer, targetVer),
					E('p', { style: 'margin-top: 10px; color: #e5e9f0; line-height: 1.5;' },
						'Обновить службу Zapret2Wizard до версии v' + targetVer + ' прямо сейчас? Все настроенные стратегии в Zapret2 будут сохранены.'
					)
				])
			], [
				E('button', {
					class: 'cbi-button',
					click: function() { ui.hideModal(); }
				}, 'Отмена'),
				E('button', {
					class: 'cbi-button cbi-button-action',
					style: 'font-weight: bold;',
					click: function() {
						ui.hideModal();
						doRunUpdate(targetVer);
					}
				}, '🚀 Установить обновление v' + targetVer)
			]);
		}

		function showUpdateBanner(info) {
			updateBannerCard.innerHTML = '';
			var nextVer = info.latest_version;
			var installedVer = Object.prototype.hasOwnProperty.call(info, 'current_version') ? info.current_version : curVer;
			var releaseDate = info.release_date ? ' (' + info.release_date + ')' : '';
			var repoName = info.repo || 'prostoy23rus/zapret2wizard';

			var changelogNodes = [];
			var rawList = info.changelog || [];
			if (Array.isArray(rawList) && rawList.length > 0) {
				var displayItems = rawList.slice(0, 3);
				var ul = E('ul', { style: 'list-style: none; padding: 6px 0 0 0; margin: 8px 0 0 0; font-size: 12.5px; color: #abb2bf; display: flex; flex-direction: column; gap: 4px;' });
				displayItems.forEach(function(item) {
					ul.appendChild(E('li', { style: 'display: flex; gap: 6px; align-items: flex-start;' }, [
						E('span', { style: 'color: #00d1b2; font-weight: bold;' }, '•'),
						E('span', {}, item)
					]));
				});
				if (rawList.length > 3) {
					ul.appendChild(E('li', { style: 'color: #61afef; font-size: 11px; margin-top: 2px;' }, '+ ещё ' + (rawList.length - 3) + ' улучшений...'));
				}
				changelogNodes.push(ul);
			}

			updateBannerCard.appendChild(E('div', {
				style: 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 14px;'
			}, [
				E('div', { style: 'flex: 1 1 auto; min-width: 0;' }, [
					E('div', { style: 'font-size: 15px; font-weight: bold; color: #00d1b2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;' }, [
						'Доступно обновление Zapret2Wizard',
						E('span', { style: 'font-size: 12px; font-weight: normal; color: #828997;' }, releaseDate)
					]),
					updateVersionSummary(installedVer, nextVer),
					E('div', { style: 'font-size: 13px; color: #e5e9f0; margin-top: 4px;' }, 'Изменения в доступной версии:'),
					changelogNodes.length > 0 ? E('div', {}, changelogNodes) : null,
					E('div', { style: 'font-size: 11px; color: #abb2bf; margin-top: 6px;' }, 'Репозиторий: ' + repoName + ' (GitHub Release)')
				].filter(Boolean)),
				E('div', { style: 'display: flex; flex-wrap: wrap; gap: 10px; align-items: center;' }, [
					E('button', {
						class: 'bcw-btn-launch',
						style: 'padding: 8px 18px; font-size: 13px;',
						click: function() { confirmRunUpdate(nextVer); }
					}, '🚀 Обновить до v' + nextVer),
					E('button', {
						class: 'bcw-btn-secondary',
						style: 'padding: 8px 14px; font-size: 13px;',
						click: function() { updateBannerCard.style.display = 'none'; }
					}, 'Скрыть')
				])
			]));
			updateBannerCard.style.display = 'block';
		}

		function applyUpdateResult(parsed, isManual) {
			updateCheckStatus.checked = true;
			if (parsed && Object.prototype.hasOwnProperty.call(parsed, 'current_version')) curVer = parsed.current_version;
			if (!parsed || !parsed.success || updateVersionLabel(curVer) === 'не определена' || updateVersionLabel(parsed.latest_version) === 'не определена') {
				updateCheckStatus.has_update = false;
				updateBannerCard.style.display = 'none';
				btnCheckUpdate.innerHTML = '';
				btnCheckUpdate.appendChild(E('span', {}, '🔄'));
				btnCheckUpdate.appendChild(document.createTextNode(' Установлена: ' + updateVersionLabel(curVer) + ' · Проверить обновления'));
				btnCheckUpdate.title = 'Установлена: ' + updateVersionLabel(curVer) + '. Проверка обновлений не завершена; нажмите, чтобы повторить.';
				btnCheckUpdate.style.borderColor = 'var(--bcw-btn-border)';
				btnCheckUpdate.style.background = 'var(--bcw-btn-bg)';
				btnCheckUpdate.style.color = 'var(--bcw-text-main)';
				if (isManual) {
					ui.addNotification(null, E('p', {}, 'Не удалось проверить обновления: ' + (parsed && parsed.error ? parsed.error : 'данные о версиях недоступны')), 'warning');
				}
				return;
			}

			if (parsed.has_update) {
				updateCheckStatus.has_update = true;
				updateCheckStatus.latest_version = parsed.latest_version;
				btnCheckUpdate.innerHTML = '';
				btnCheckUpdate.appendChild(E('span', { style: 'color: var(--bcw-accent);' }, '🚀'));
				btnCheckUpdate.appendChild(document.createTextNode(' Установлена: ' + updateVersionLabel(curVer) + ' → Доступна: ' + updateVersionLabel(parsed.latest_version)));
				btnCheckUpdate.title = 'Установлена: ' + updateVersionLabel(curVer) + '. Доступна: ' + updateVersionLabel(parsed.latest_version) + '. Нажмите для обновления.';
				btnCheckUpdate.style.borderColor = 'var(--bcw-accent)';
				btnCheckUpdate.style.background = 'var(--bcw-accent-soft)';
				btnCheckUpdate.style.color = 'var(--bcw-text-title)';

				showUpdateBanner(parsed);
			} else {
				updateCheckStatus.has_update = false;
				updateCheckStatus.latest_version = parsed.current_version || curVer;
				btnCheckUpdate.innerHTML = '';
				btnCheckUpdate.appendChild(E('span', { style: 'color: var(--bcw-good); font-weight: bold;' }, '✓'));
				btnCheckUpdate.appendChild(document.createTextNode(' Установлена: ' + updateVersionLabel(curVer) + ' · Обновлений нет'));
				btnCheckUpdate.title = 'Установлена: ' + updateVersionLabel(curVer) + '. Доступна: ' + updateVersionLabel(parsed.latest_version) + '. Обновлений нет; нажмите для повторной проверки.';
				btnCheckUpdate.style.borderColor = 'color-mix(in srgb, var(--bcw-good) 40%, transparent)';
				btnCheckUpdate.style.background = 'var(--bcw-good-soft)';
				btnCheckUpdate.style.color = 'var(--bcw-text-title)';

				updateBannerCard.style.display = 'none';

				if (isManual && (Date.now() - lastNoUpdateNotifyAt > 8000)) {
					lastNoUpdateNotifyAt = Date.now();
					ui.addNotification(null, E('p', {}, 'Установлена: ' + updateVersionLabel(curVer) + '. Доступна: ' + updateVersionLabel(parsed.latest_version) + '. Обновлений не требуется.'), 'info');
				}
			}
		}

		function doCheckUpdate(isManual) {
			if (isManual) {
				btnCheckUpdate.innerHTML = '';
				btnCheckUpdate.appendChild(E('span', {}, '🔄'));
				btnCheckUpdate.appendChild(document.createTextNode(' Проверка...'));
			}

			fs.exec(HELPER_BIN, ['check_update']).then(function(res) {
				var parsed = null;
				try { parsed = JSON.parse(res.stdout); } catch(e) {}
				applyUpdateResult(parsed, isManual);
			}).catch(function(err) {
				applyUpdateResult({ success: false, error: err }, isManual);
			});
		}
		function doRunUpdate(targetVer) {
			bcwShowModal('Обновление службы Zapret2Wizard', [
				E('p', { class: 'spinning', style: 'font-size: 14px; font-weight: bold;' }, 'Проверка подписи и установка обновления...'),
				E('div', { style: 'font-size: 12px; color: #abb2bf; margin-top: 10px; line-height: 1.6;' }, [
					'1. Скачивание подписанного пакета из GitHub Release',
					E('br'),
					'2. Проверка подписи и SHA-256',
					E('br'),
					'3. Установка пакета и обновление интерфейса (страница перезагрузится)'
				])
			]);

			runLongHelper(['pkg_update'], 360).then(function(res) {
				if (res.cancelled) { ui.hideModal(); ui.addNotification(null, E('p', {}, 'Обновление отменено.'), 'info'); return; }
				var parsed = null;
				try { parsed = JSON.parse(res.stdout); } catch(e) {}

				if (parsed && parsed.success) {
					try {
						localStorage.setItem('bcw_just_updated', '1');
					} catch(e) {}

					var _okText = parsed.updated === false
						? ('Уже установлена актуальная версия ' + (parsed.version || ''))
						: ('Служба обновлена до версии ' + (parsed.version || '') + (parsed.method ? ' (' + parsed.method + ')' : ''));
					bcwShowModal('Обновление успешно выполнено', [
						E('p', { class: 'cbi-color-green', style: 'font-size: 16px; font-weight: bold;' }, '✓ ' + _okText),
						E('p', { style: 'margin-top: 8px;' }, 'Интерфейс автоматически перезагрузится через 2 секунды...')
					], [
						E('button', {
							class: 'btn cbi-button-action',
							click: function() { location.reload(); }
						}, 'Перезагрузить сейчас')
					]);
					setTimeout(function() {
						location.reload();
					}, 2000);
				} else {
					if (parsed && parsed.error_code === 'verified_release_required') {
						bcwShowModal('Проверенное обновление', [
							E('p', { class: 'cbi-color-blue', style: 'font-weight: bold; font-size: 14px;' }, 'Онлайн-обновление из ветки отключено ради безопасности.'),
							E('p', {}, 'Используйте подписанный APK feed или versioned release bundle с RELEASE-MANIFEST и подписью.'),
							E('code', { style: 'display:block;background:#1c2027;padding:6px 10px;border-radius:4px;color:#61afef;font-size:12px;margin-top:4px;' }, 'apk update && apk add --upgrade zapret2wizard')
						], [E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')]);
						return;
					}
					bcwShowModal('Ошибка обновления', [
						E('p', { class: 'cbi-color-red', style: 'font-weight: bold; font-size: 14px;' }, '✗ Не удалось обновить компоненты:'),
						E('pre', { class: 'bcw-code-box', style: 'color: #e06c75; margin: 10px 0;' }, parsed && parsed.error ? parsed.error : (res.stderr || res.stdout || 'Неизвестная ошибка')),
						E('p', { style: 'font-size: 12px; color: #abb2bf; margin-top: 8px;' }, '💡 Вы также можете обновить службу вручную через терминал роутера командой:'),
						E('code', { style: 'display: block; background: #1c2027; padding: 6px 10px; border-radius: 4px; color: #61afef; font-size: 12px; margin-top: 4px;' }, 'blockcheckw-helper pkg_update')
					], [
						E('button', {
							class: 'cbi-button cbi-button-neutral',
							style: 'padding: 6px 18px;',
							click: function() { ui.hideModal(); }
						}, 'Закрыть')
					]);
				}
			}).catch(function(err) {
				var emsg = String(err || '');
				if (/SessionError|Login session is expired|session.*expired|Object not found|-32000|timed out|timeout|NetworkError|Failed to fetch|Connection failed|XHR request aborted|aborted by browser|Bad Gateway|Service Unavailable|\b50[234]\b/i.test(emsg)) {
					// rpcd штатно перезапускается при установке пакета. Не объявляем
					// успех вслепую: проверяем фактическую версию через helper.
					var attempts = 0;
					var target = String(targetVer || '').replace(/^v/, '');
					bcwShowModal('Проверяю результат обновления', [
						E('p', { class: 'spinning', style: 'font-size: 14px; font-weight: bold;' }, 'Интерфейс перезапускал rpcd. Проверяю установленную версию...'),
						E('pre', { class: 'bcw-code-box', style: 'font-size: 11px; color: #abb2bf; margin-top: 8px;' }, emsg)
					]);
					function verifyVersion() {
						fs.exec(HELPER_BIN, ['info']).then(function(res) {
							var info = parseHelperJson(res) || {};
							var installed = String(info.version || '').replace(/^v/, '');
							if (target && installed === target) {
								try { localStorage.setItem('bcw_just_updated', '1'); } catch(e) {}
								bcwShowModal('Обновление установлено', [
									E('p', { class: 'cbi-color-green', style: 'font-weight: bold; font-size: 15px;' }, '✓ Установлена версия ' + installed),
									E('p', { style: 'margin-top: 8px;' }, 'Страница перезагрузится, чтобы показать новый интерфейс.')
								], [
									E('button', { class: 'cbi-button cbi-button-action', click: function() { location.reload(); } }, 'Перезагрузить')
								]);
								setTimeout(function() { location.reload(); }, 1800);
								return;
							}
							if (++attempts >= 12) {
								bcwShowModal('Не удалось подтвердить обновление', [
									E('p', { class: 'cbi-color-red', style: 'font-weight: bold;' }, 'Связь с LuCI прервалась, версия не подтверждена.'),
									E('p', { style: 'margin-top: 8px;' }, 'Установлена версия: ' + (installed || 'неизвестно') + '. Перезагрузите страницу и проверьте баннер обновления. Если версия прежняя — повторите обновление или выполните по SSH: blockcheckw-helper pkg_update.'),
									E('pre', { class: 'bcw-code-box', style: 'font-size: 11px; color: #abb2bf; margin-top: 8px;' }, emsg)
								], [
									E('button', { class: 'cbi-button cbi-button-action', click: function() { location.reload(); } }, 'Перезагрузить'),
									E('button', { class: 'cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть')
								]);
								return;
							}
							setTimeout(verifyVersion, 2000);
						}).catch(function() {
							if (++attempts >= 12) {
								ui.hideModal();
								ui.addNotification(null, E('p', {}, 'Связь с LuCI не восстановилась. Перезагрузите страницу и проверьте версию.'), 'warning');
								return;
							}
							setTimeout(verifyVersion, 2000);
						});
					}
					setTimeout(verifyVersion, 1500);
					return;
				}
				bcwShowModal('Ошибка сети', [
					E('p', { class: 'cbi-color-red', style: 'font-weight: bold; font-size: 14px;' }, '✗ Сбой при выполнении команды обновления:'),
					E('pre', { class: 'bcw-code-box', style: 'color: #e06c75; margin: 10px 0;' }, emsg)
				], [
					E('button', {
						class: 'cbi-button cbi-button-neutral',
						style: 'padding: 6px 18px;',
						click: function() { ui.hideModal(); }
					}, 'Закрыть')
				]);
			});
		}

		// Диагностика: selftest в модальном окне с копированием результата.
		function showDiagnosticsModal() {
			var pre = E('pre', { style: 'max-height: 460px; overflow: auto; margin: 0; padding: 12px; background: #0c1016; border: 1px solid var(--bcw-border-divider); border-radius: 8px; font: 12px/1.5 ui-monospace, monospace; color: #cfe0ff; white-space: pre-wrap;' }, 'Собираю отчёт…');
			var copyBtn = E('button', {
				class: 'btn cbi-button cbi-button-action',
				click: function() {
					var text = pre.textContent || '';
					function selectFallback() {
						var r = document.createRange();
						r.selectNodeContents(pre);
						var s = window.getSelection();
						s.removeAllRanges();
						s.addRange(r);
						var copied = false;
						try { copied = document.execCommand('copy'); } catch (e) {}
						if (copied) ui.addNotification(null, E('p', {}, '✓ Скопировано в буфер обмена!'), 'info');
						else ui.addNotification(null, E('p', {}, 'Текст выделен. Браузер запретил буфер обмена — нажмите Ctrl+C (Cmd+C).'), 'warning');
					}
					if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText) {
						navigator.clipboard.writeText(text).then(function() {
							ui.addNotification(null, E('p', {}, '✓ Скопировано в буфер обмена!'), 'info');
						}).catch(selectFallback);
					} else {
						selectFallback();
					}
				}
			}, '📋 Скопировать');
			var closeBtn = E('button', { class: 'btn cbi-button cbi-button-neutral', click: function() { ui.hideModal(); } }, 'Закрыть');
			var matrixBtn = E('button', {
				class: 'btn cbi-button cbi-button-neutral',
				click: function() {
					var self = this; self.disabled = true;
					fs.exec(HELPER_BIN, ['evidence', '--markdown']).then(function(res) {
						var text = (res && res.stdout) ? res.stdout.trim() : '';
						if (!text) { ui.addNotification(null, E('p', {}, 'Не удалось подготовить отчёт для матрицы'), 'danger'); return; }
						ui.hideModal();
						showDiagnosticModal(text);
					}).catch(function(err) {
						ui.addNotification(null, E('p', {}, 'Ошибка подготовки отчёта: ' + err), 'danger');
					}).then(function() { self.disabled = false; });
				}
			}, '📤 Отчёт для матрицы');
			bcwShowModal('🩺 Диагностика службы', [pre], [copyBtn, matrixBtn, closeBtn]);
			runLongHelper(['selftest']).then(function(res) {
				if (res && res.cancelled) { pre.textContent = '⏹ Проверка отменена'; return; }
				pre.textContent = (res && res.stdout) ? res.stdout.trim() : 'Нет ответа от helper';
			}).catch(function() { pre.textContent = 'Ошибка вызова helper'; });
		}

		function showHostlistsModal(hostlists) {
			function allowedHostlists(arr) {
				// Показываем все реально существующие списки, включая user,
				// exclude, x, twitch и ytapi. Раньше жёсткий фильтр скрывал их.
				return (arr || []).filter(function(h) { return h && h.key; });
			}
			var lists = allowedHostlists(hostlists || zapretInfo.hostlists);

			if (!lists || lists.length === 0) {
				lists = [
					{ key: 'youtube', name: 'YouTube', file: '/etc/zapret2wizard/ipset/zapret_hosts_youtube.txt', domains_count: 0, uci_configured: true },
					{ key: 'discord', name: 'Discord', file: '/etc/zapret2wizard/ipset/zapret_hosts_discord.txt', domains_count: 0, uci_configured: true },
					{ key: 'instagram', name: 'Instagram', file: '/etc/zapret2wizard/ipset/zapret_hosts_instagram.txt', domains_count: 0, uci_configured: true },
					{ key: 'user', name: 'Общие сайты (User)', file: '/etc/zapret2wizard/ipset/zapret_hosts_user.txt', domains_count: 0, uci_configured: true },
					{ key: 'exclude', name: 'Исключения (не обходить)', file: '/etc/zapret2wizard/ipset/zapret_hosts_user_exclude.txt', domains_count: 0, uci_configured: true }
				];
			}

			var listContainer = E('div', { id: 'bcw-hostlists-container' });

			function buildRow(hl) {
				var count = hl.domains_count || 0;
				var isOk = hl.exists === true && hl.attached === true && hl.enabled === true && hl.service_running === true && count > 0;
				var stateText = hl.exists !== true ? 'Файл отсутствует или недоступен' :
					hl.attached !== true ? 'Список не привязан к стратегии' :
					hl.enabled !== true ? 'Привязанная стратегия выключена' :
					hl.service_running !== true ? 'Служба не запущена' :
					count === 0 ? 'Список пуст — домены не выбраны' : 'Стратегия включена; служба запущена';
				var warning = E('div', { role: 'status', style: 'font-size: 12px; margin-top: 6px; color: #e5c07b;' },
					(isOk ? '' : '⚠ ') + stateText + (isOk ? '. Обработка конкретного домена не проверена.' : '. Сохранение списка само по себе не включает обход.'));
				var revision = null;
				var status = E('div', { role: 'status', 'aria-live': 'polite', style: 'font-size: 12px; margin-top: 6px; color: #abb2bf;' }, '');
				var area = E('textarea', {
					rows: 6,
					spellcheck: 'false',
					style: 'width: 100%; box-sizing: border-box; font-family: monospace; font-size: 12px; background: #1b1f27; color: #e5e9f0; border: 1px solid #383e4a; border-radius: 6px; padding: 8px;'
				});

				var editor = E('div', { style: 'display: none; margin-top: 10px;' }, [
					E('div', { style: 'font-size: 12px; color: #abb2bf; margin-bottom: 6px;' },
						'По одному домену в строке. Префикс «^» исключает поддомен. Сохранение и готовность службы проверяются отдельно.'),
					area,
					E('div', { style: 'margin-top: 8px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;' }, [
						E('button', {
							class: 'bcw-btn-launch',
							style: 'height: 32px; font-size: 12.5px;',
							click: function() {
								var self = this;
								var domains = (area.value || '').split('\n').map(function(s) {
									return s.trim();
								}).filter(function(s) {
									return s.length > 0;
								});
								self.disabled = true;
								status.textContent = '⏳ Сохраняю и перезапускаю службу...';
								if (revision === null) { status.textContent = '✗ Сначала прочитайте список повторным нажатием «Изменить».'; self.disabled = false; return; }
								fs.exec(HELPER_BIN, ['write_hostlist', hl.key, '--revision', revision].concat(domains.length ? domains : ['--empty'])).then(function(res) {
									var out = parseHelperJson(res);
									if (!out || out.saved !== true || out.success !== true || out.restart_verified !== true) {
										if (out && out.saved === true) {
											revision = out.revision || null;
											status.textContent = '⚠ Список сохранён, но готовность службы не подтверждена. ' + (out.error || out.restart || 'Проверьте службу.');
											ui.addNotification(null, E('p', {}, status.textContent), 'warning');
										} else status.textContent = '✗ Список не сохранён: ' + ((out && out.error) || 'не удалось подтвердить запись; перечитайте список');
										return null;
									}
									revision = out.revision || null;
									status.textContent = '✓ Записано: ' + out.written + ', пропущено: ' + out.skipped + ', всего: ' + out.count;
									return getZapretInfo().then(function(info) {
										zapretInfo = info || {};
										try { updateSummaryBox(); } catch (e) {}
										lists = allowedHostlists(zapretInfo.hostlists || lists);
										renderAll();
										ui.addNotification(null, E('p', {}, '✓ Список «' + hl.name + '» сохранён; готовность службы подтверждена. Обработка доменов не проверялась.'), 'info');
									});
								}).catch(function(err) {
									status.textContent = '✗ Ошибка: ' + err;
								}).then(function() {
									self.disabled = false;
								});
							}
						}, '💾 Сохранить'),
						E('button', {
							class: 'bcw-btn-secondary',
							style: 'height: 32px; font-size: 12.5px;',
							click: function() { editor.style.display = 'none'; }
						}, 'Отмена'),
						status
					])
				]);

				var btnEdit = E('button', {
					class: 'bcw-btn-secondary',
					style: 'height: 30px; font-size: 12px; min-width: 116px; justify-content: center;',
					click: function() {
						var opening = (editor.style.display === 'none');
						editor.style.display = opening ? 'block' : 'none';
						if (!opening) return;
						revision = null;
						status.textContent = '⏳ Читаю список...';
						fs.exec(HELPER_BIN, ['read_hostlist', hl.key]).then(function(res) {
							var out = parseHelperJson(res);
							if (out && out.success) {
								revision = typeof out.revision === 'string' ? out.revision : null;
								area.value = (out.domains || []).join('\n');
								status.textContent = 'Доменов: ' + out.count + ' — правьте и сохраняйте';
							} else {
								status.textContent = '✗ ' + ((out && out.error) || 'не удалось прочитать список');
							}
						}).catch(function(err) {
							status.textContent = '✗ Ошибка: ' + err;
						});
					}
				}, '✏️ Изменить');

				return E('div', {
					style: 'padding: 10px 14px; background: rgba(255,255,255,0.03); border: 1px solid #383e4a; border-radius: 6px; margin-bottom: 8px;'
				}, [
					E('div', { style: 'display: grid; grid-template-columns: minmax(0,1fr) 160px 128px; align-items: center; column-gap: 12px;' }, [
						E('div', { style: 'min-width: 0;' }, [
							E('div', { style: 'font-weight: bold; color: #e5e9f0; font-size: 13px; display: flex; align-items: center; gap: 6px;' }, [
								E('span', { style: 'color: ' + (isOk ? '#98c379' : '#e5c07b') }, isOk ? '✓' : '⚠️'),
								hl.name
							]),
							E('div', { style: 'font-size: 11.5px; color: #abb2bf; font-family: monospace; margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, hl.file)
						]),
						E('div', { style: 'text-align: right;' }, [
							E('div', { style: 'font-weight: bold; color: ' + (count > 0 ? '#98c379' : '#e06c75') + '; font-size: 13px;' },
								count + ' доменов'),
							E('div', { style: 'font-size: 11px; white-space: nowrap; color: ' + (hl.uci_configured === false ? '#e5c07b' : '#61afef') + ';' },
								stateText)
						]),
						E('div', { style: 'display: flex; justify-content: flex-end;' }, [ btnEdit ])
					]),
					warning,
					(hl.key === 'user' ? E('div', { role: 'note', style: 'margin-top: 8px; padding: 8px 10px; background: rgba(229,192,123,0.10); border: 1px solid rgba(229,192,123,0.35); border-radius: 6px; font-size: 12px; color: #e5c07b; line-height: 1.5;' }, [
						E('div', {}, 'Этот список применяется только стратегией «Встроенные хосты» (BlockcheckW_General). Добавить домены и перезапустить службу недостаточно.'),
						E('button', { class: 'bcw-btn-launch', style: 'height: 30px; font-size: 12px; margin-top: 8px;', click: function() {
							ui.hideModal();
							selectTarget('builtin');
							ui.addNotification(null, E('p', {}, 'Цель «Встроенные хосты» выбрана. Нажмите «Запустить поиск», чтобы подобрать и применить для неё стратегию — домены из «Общих сайтов» начнут обрабатываться.'), 'info');
							window.scrollTo(0, 0);
						} }, '🎯 Подобрать стратегию для этих сайтов')
					]) : null),
					editor
				].filter(Boolean));
			}

			function renderAll() {
				listContainer.innerHTML = '';
				(lists || []).forEach(function(hl) {
					listContainer.appendChild(buildRow(hl));
				});
			}

			renderAll();

			var refreshBtn = E('button', {
				class: 'bcw-btn-launch',
				style: 'height: 38px; font-size: 13px;',
				click: function() {
					var self = this;
					self.disabled = true;
					self.textContent = '⏳ Проверка и восстановление...';
					fs.exec(HELPER_BIN, ['ensure_hostlists']).then(function(res) {
						var out = parseHelperJson(res);
						if (!out || !Array.isArray(out.hostlists) || (typeof res.code === 'number' && res.code !== 0)) throw new Error((out && out.error) || 'состояние списков не получено');
						return getZapretInfo();
					}).then(function(info) {
						zapretInfo = info || {};
						lists = allowedHostlists(zapretInfo.hostlists || lists);
						renderAll();
						ui.addNotification(null, E('p', {}, 'Состояние списков обновлено. Активность смотрите отдельно в каждой строке.'), 'info');
					}).catch(function(err) {
						ui.addNotification(null, E('p', {}, 'Ошибка проверки: ' + err), 'danger');
					}).then(function() {
						self.disabled = false;
						self.textContent = '🔄 Проверить и восстановить сейчас';
					});
				}
			}, [ '🔄 Проверить и восстановить сейчас' ]);

			var closeBtn = E('button', {
				class: 'bcw-btn-secondary',
				style: 'height: 38px; font-size: 13px;',
				click: function() { ui.hideModal(); }
			}, [ 'Закрыть' ]);

			bcwShowModal('📋 Списки доменов Zapret2', [
				E('div', { style: 'margin-bottom: 14px; font-size: 13px; color: #abb2bf; line-height: 1.5;' }, [
					'Списки лежат в ',
					E('code', { style: 'color: #98c379;' }, '/etc/zapret2wizard/ipset/'),
					'. Кнопка «Изменить» открывает редактор: правки сохраняются в файл и применяются перезапуском службы. ',
					'Список «Общие сайты (User)» применяется только стратегией «Встроенные хосты» (BlockcheckW_General): без неё домены из User не участвуют в обходе. «Исключения» отключают обход для указанных доменов в привязанных стратегиях. Фактическая обработка конкретного домена здесь не проверяется.'
				]),
				listContainer
			], [ refreshBtn, closeBtn ]);
		}

		function confirmUninstall() {
			bcwShowModal('Удаление Zapret2Wizard с роутера', [
				E('p', { style: 'font-weight: bold; color: #ff3860; font-size: 14px;' }, '⚠️ Вы действительно хотите полностью удалить Zapret2Wizard с роутера?'),
				E('div', { style: 'margin: 12px 0; font-size: 13px; line-height: 1.5; color: #abb2bf;' }, [
					E('p', {}, 'Будут полностью удалены:'),
					E('ul', { style: 'margin-left: 20px; margin-top: 6px;' }, [
						E('li', {}, 'Исполняемый файл сканера /usr/bin/blockcheckw'),
						E('li', {}, 'Веб-интерфейс OpenWrt LuCI и пункт в меню служб'),
						E('li', {}, 'Вспомогательные скрипты и база пресетов'),
						E('li', {}, 'Служба, автозапуск, принадлежащие приложению правила DNS/QUIC и задания cron')
					]),
					E('p', { style: 'margin-top: 10px; color: #e06c75;' }, '⚠ Все настройки, стратегии, списки доменов, история и результаты подбора Zapret2Wizard будут полностью удалены.')
				])
			], [
				E('button', {
					class: 'cbi-button cbi-button-neutral',
					click: function() { ui.hideModal(); }
				}, 'Отмена'),
				E('button', {
					class: 'cbi-button cbi-button-negative',
					style: 'background: #e06c75; color: #fff; font-weight: bold;',
					click: function() {
						ui.hideModal();
						doUninstallService();
					}
				}, '🗑 Да, удалить Zapret2Wizard')
			]);
		}

		function doUninstallService() {
			bcwShowModal('Удаление службы...', [
				E('p', { class: 'spinning', role: 'status' }, 'Остановка службы и проверка удаления пакета…')
			]);
			var attempts = 0;
			function pollRemoval(operation) {
				return fs.read('/tmp/blockcheckw_uninstall.json').then(function(text) {
					var status = JSON.parse(text);
					if (status.operation !== operation) throw new Error('Получен статус другого удаления');
					if (status.status === 'done' && status.success === true) {
						try { localStorage.removeItem('bcw_auto_apply'); localStorage.removeItem('bcw_just_updated'); } catch (e) {}
						bcwShowModal('Удаление завершено', [
							E('p', { role: 'status' }, '✓ Служба, пакет и все данные Zapret2Wizard полностью удалены.')
						]);
						setTimeout(function() { window.location.href = L.url('admin/status/overview'); }, 2500);
						return;
					}
					if (status.status === 'error') throw new Error(status.error || 'Удаление не завершено');
					if (++attempts >= 120) throw new Error('Результат удаления не подтверждён. Проверьте журнал /tmp/blockcheckw_uninstall.json перед повтором.');
					return new Promise(function(resolve) { setTimeout(resolve, 1000); }).then(function() { return pollRemoval(operation); });
				});
			}
			fs.exec(HELPER_BIN, ['uninstall']).then(function(res) {
				var parsed = parseHelperJson(res);
				if (!parsed || parsed.started !== true || !parsed.operation) throw new Error(parsed && parsed.error || res.stderr || 'Удаление не запущено');
				return pollRemoval(parsed.operation);
			}).catch(function(err) {
				ui.hideModal();
				ui.addNotification(null, E('p', {}, 'Удаление не подтверждено: ' + err), 'danger');
			});
		}

		// Старый updater довозит новый helper, но не умеет запускать проверку ABI.
		// Продолжаем обновление новым кодом после перезагрузки страницы, без второго клика.
		function finishRuntimeUpdate() {
			var attempts = 0;
			ui.addNotification(null, E('p', {}, 'Файлы обновлены. Проверяю совместимость движка и Lua…'), 'info');
			function pollRuntime() {
				fs.exec(HELPER_BIN, ['engine_repair_status']).then(function(res) {
					var d = parseHelperJson(res) || {};
					if (d.state === 'done') {
						localStorage.removeItem('bcw_just_updated');
						ui.addNotification(null, E('p', {}, '✓ Обновление проверено: движок и Lua готовы к подбору.'), 'info');
						return;
					}
					if (d.state === 'error') {
						localStorage.removeItem('bcw_just_updated');
						ui.addNotification(null, E('p', {}, 'Не удалось завершить проверку обновления: ' + (d.error || d.message || 'см. диагностику')), 'danger');
						return;
					}
					if (++attempts < 120) setTimeout(pollRuntime, 3000);
					else ui.addNotification(null, E('p', {}, 'Проверка обновления ещё не завершена. Статус: Диагностика, журнал проверки движка.'), 'warning');
				}).catch(function() {
					if (++attempts < 120) setTimeout(pollRuntime, 3000);
					else ui.addNotification(null, E('p', {}, 'Не удалось получить статус проверки движка. Обновите страницу, чтобы повторить проверку.'), 'warning');
				});
			}
			fs.exec(HELPER_BIN, ['engine_repair_bg']).then(function(res) {
				var started = parseHelperJson(res);
				if (!started || !started.success) {
					ui.addNotification(null, E('p', {}, 'Не удалось запустить проверку движка: ' + ((started && started.error) || res.stderr || 'повторите обновление страницы')), 'danger');
					return;
				}
				setTimeout(pollRuntime, 1000);
			})
				.catch(function() { setTimeout(pollRuntime, 1000); });
		}
		try {
			if (localStorage.getItem('bcw_just_updated') === '1') finishRuntimeUpdate();
		} catch(e) {}

		// Show update banner if new version is already detected
		if (versionInfo && versionInfo.has_update) {
			showUpdateBanner(versionInfo);
		}

		// Fetch logs immediately in background so initial page render is instant
		setTimeout(function() {
			refreshLogs();
		}, 80);

		// Check for updates asynchronously without blocking page render
		setTimeout(function() {
			doCheckUpdate(false);
		}, 600);

		// Initial In-Memory Render
		if (currentTarget === 'builtin' || String(currentTarget).indexOf('custom_') === 0) {
			loadWorkspaceDomains(currentTarget);
		}
		updateSummaryBox();
		updateActiveStrategyDisplay();

		// Periodic background refreshers
		logPollInterval = setInterval(function() {
			if (!isRunning) {
				refreshLogs();
			}
		}, 5000);
		setTimeout(function() {
			refreshLiveHealth();
			refreshNotifications();
			refreshEvolution();
		}, 350);
		setInterval(function() {
			if (!isRunning) {
				refreshLiveHealth();
				refreshNotifications();
			}
		}, 30000);

		// Initial check if background scan is already running or has previous diagnosis
		if (statusData.status === 'running') {
			activeScanInProgress = true;
			if (unifiedScanCard) unifiedScanCard.style.display = 'block';
			monitorCard.style.display = 'block';
			btnStartScan.style.display = 'none';
			btnStopScan.style.display = 'inline-flex';
			updateProgressUI(statusData);
			startPolling();
			// Баннер мог отрисоваться раньше с красным «служба не готова»;
			// во время подбора он должен быть нейтральным (служба остановлена намеренно).
			applyServiceBadgeState(isServiceRunning);
			renderRepairBanner();
		} else if (statusData.status === 'done' && (statusData.isp || statusData.block_type || statusData.log)) {
			if (unifiedScanCard) unifiedScanCard.style.display = 'block';
			monitorCard.style.display = 'block';
			updateProgressUI(statusData);
		}

		// Список найденных стратегий свой для каждой цели: при открытии страницы
		// показываем сохранённый результат именно для выбранного сервиса.
		if (!statusData.target || statusData.target !== currentTarget) {
			loadResultsForTarget(currentTarget);
		}

		// Класс ТСПУ (если уже считался или запущен) — при каждой загрузке
		try { if (typeof initTspuCard === 'function') initTspuCard(); } catch (e) {}

		if (batchApplyRunning) {
			setTimeout(function() { initBatchFromStatus(applyAllData); }, 50);
		} else if (applyAllData && applyAllData.target && Array.isArray(applyAllData.entries) && applyAllData.entries.length) {
			setTimeout(function() {
				lastBatchStatus = applyAllData;
				if (applyAllData.target === currentTarget) {
					renderBatchEntries(applyAllData);
					renderBatchToScanMonitor(applyAllData);
				}
			}, 80);
		}
		renderRepairBanner();
		if (scanRunningOnLoad || batchApplyRunning || repairCard.style.display !== 'none') scheduleRepairPoll();

		if (document && document.body) document.body.setAttribute('data-bcw-ready', '1');
		scheduleDoctorRefresh(10000);
		return container;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
