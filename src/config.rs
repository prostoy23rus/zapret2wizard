use std::fmt;

/// Имя нашей nft-таблицы. Не должно совпадать с чужими: "zapret" занято zapret1,
/// "zapret2" — zapret2 (см. common/nft.sh), иначе их таблицы попадают под наш
/// cleanup и при этом не видны детекту конфликтов.
pub const DEFAULT_NFT_TABLE: &str = "blockcheckw";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DnsMode {
    Auto,
    System,
    Doh,
}

impl fmt::Display for DnsMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DnsMode::Auto => write!(f, "auto"),
            DnsMode::System => write!(f, "system"),
            DnsMode::Doh => write!(f, "doh"),
        }
    }
}

pub fn parse_dns_mode(s: &str) -> Result<DnsMode, String> {
    match s.to_lowercase().as_str() {
        "auto" => Ok(DnsMode::Auto),
        "system" => Ok(DnsMode::System),
        "doh" => Ok(DnsMode::Doh),
        _ => Err(format!(
            "unknown dns mode: '{s}'. expected: auto, system, doh"
        )),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TlsHelloProfile {
    Browser,
    Compact,
}

impl fmt::Display for TlsHelloProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TlsHelloProfile::Browser => write!(f, "browser"),
            TlsHelloProfile::Compact => write!(f, "compact"),
        }
    }
}

pub fn parse_tls_hello_profile(s: &str) -> Result<TlsHelloProfile, String> {
    match s.to_lowercase().as_str() {
        "browser" => Ok(TlsHelloProfile::Browser),
        "compact" => Ok(TlsHelloProfile::Compact),
        _ => Err(format!(
            "unknown tls-hello profile: '{s}'. expected: browser, compact"
        )),
    }
}

mod tls_hello {
    use std::sync::atomic::{AtomicBool, Ordering};

    pub(super) static BROWSER_TLS_HELLO: AtomicBool = AtomicBool::new(true);

    pub(super) fn set_browser(enabled: bool) {
        BROWSER_TLS_HELLO.store(enabled, Ordering::Relaxed);
    }

    pub(super) fn is_browser() -> bool {
        BROWSER_TLS_HELLO.load(Ordering::Relaxed)
    }
}

/// Задать профиль TLS 1.3 ClientHello (`browser` = 2-пакетный X25519MLKEM768).
pub fn set_browser_tls_hello(enabled: bool) {
    tls_hello::set_browser(enabled);
}

/// Включён ли браузерный 2-пакетный TLS 1.3 ClientHello (`X25519MLKEM768`).
pub fn browser_tls_hello() -> bool {
    tls_hello::is_browser()
}

/// КЛЮЧИ ЯДРА — пространства имён, которые задаёт тот, кто нас позвал.
///
/// Глобально, как и раскладка марки ([`crate::nfqws2::space`]), и по той же причине: очередь
/// и таблица — свойства ПРОЦЕССА, одни на весь прогон, а читают их и пайплайн, и преflight,
/// и уборщик остатков. Ставится один раз разбором командной строки, до всякой работы с ядром.
///
/// Зачем вообще: у оркестратора эти пространства уже заняты, и заняты плотно — его очереди,
/// очереди стенда, пул слотов. Умолчание, которое нельзя сдвинуть, означало бы, что подбор
/// либо встанет на чужую очередь, либо не запустится вовсе.
mod kernel_keys {
    use std::sync::atomic::{AtomicU16, Ordering};
    use std::sync::RwLock;

    pub(super) static QNUM: AtomicU16 = AtomicU16::new(200);
    pub(super) static SMOKE_BASE: AtomicU16 = AtomicU16::new(65_526);
    pub(super) static TABLE: RwLock<String> = RwLock::new(String::new());

    pub(super) fn table() -> String {
        match TABLE.read() {
            Ok(name) if !name.is_empty() => name.clone(),
            // Пусто (не задавали) или отравлен (упал сосед) — умолчание. Имя таблицы не
            // тот предмет, ради которого стоит ронять прогон.
            _ => super::DEFAULT_NFT_TABLE.to_string(),
        }
    }

    pub(super) fn set_table(name: &str) {
        if let Ok(mut slot) = TABLE.write() {
            *slot = name.to_string();
        }
    }

    pub(super) fn qnum() -> u16 {
        QNUM.load(Ordering::Relaxed)
    }

    pub(super) fn smoke_base() -> u16 {
        SMOKE_BASE.load(Ordering::Relaxed)
    }
}

/// Объявить ключи ядра (ставится разбором командной строки).
pub fn set_kernel_keys(qnum: u16, nft_table: &str, smoke_qnum_base: u16) {
    kernel_keys::QNUM.store(qnum, std::sync::atomic::Ordering::Relaxed);
    kernel_keys::SMOKE_BASE.store(smoke_qnum_base, std::sync::atomic::Ordering::Relaxed);
    kernel_keys::set_table(nft_table);
}

/// Боевая очередь этого прогона.
pub fn qnum() -> u16 {
    kernel_keys::qnum()
}

/// Начало диапазона дымовых очередей (длина — [`SMOKE_QUEUE_COUNT`]).
pub fn smoke_qnum_base() -> u16 {
    kernel_keys::smoke_base()
}

/// Сколько очередей в дымовом диапазоне.
pub const SMOKE_QUEUE_COUNT: u16 = 10;

/// Имя нашей nft-таблицы в этом прогоне.
pub fn nft_table() -> String {
    kernel_keys::table()
}

#[derive(Debug, Clone)]
pub struct CoreConfig {
    pub worker_count: usize,
    /// Сколько стратегий держать загруженными в одном процессе nfqws2 (#68).
    /// Не то же самое, что `worker_count`: это ёмкость плана, а `worker_count` —
    /// сколько проб этого плана летит одновременно.
    pub profiles_per_instance: usize,
    pub base_qnum: u16,
    pub nft_table: String,
    pub nfqws2_path: String,
    pub request_timeout: u64,
    pub zapret_base: String,
    pub nfqws2_uid: u32,
    pub nfqws2_gid: u32,
}

impl Default for CoreConfig {
    fn default() -> Self {
        Self {
            worker_count: 8,
            profiles_per_instance: 64,
            base_qnum: qnum(),
            nft_table: nft_table(),
            nfqws2_path: nfqws2_path("/opt/zapret2"),
            request_timeout: 2,
            // FIXME: zapret_base is hardcoded; add CLI option to override
            zapret_base: "/opt/zapret2".to_string(),
            nfqws2_uid: detect_nobody_uid(),
            nfqws2_gid: detect_nobody_gid(),
        }
    }
}

/// Потолок числа профилей в одном плане: марка профиля — младшие биты под
/// `PROFILE_MASK`, и индекс, приведённый к `u16`, на границе маски даёт ноль —
/// то есть «марки нет» (см. `nfqws2::mark::ProfileMark`).
pub const MAX_PROFILES_PER_INSTANCE: usize = crate::nfqws2::mark::PROFILE_MASK as usize;

pub fn validate_parallelism(
    worker_count: usize,
    profiles_per_instance: usize,
) -> Result<(), String> {
    if worker_count == 0 {
        return Err(
            "--workers 0 (may have come from saved configuration, not just the flag): \
             the probe semaphore will never hand out a permit, and the process will hang \
             forever — AFTER the NFQUEUE rules are already in place"
                .to_string(),
        );
    }
    if profiles_per_instance == 0 {
        return Err(
            "--profiles-per-instance 0: a plan with no profiles cannot test anything".to_string(),
        );
    }
    if profiles_per_instance > MAX_PROFILES_PER_INSTANCE {
        return Err(format!(
            "--profiles-per-instance {profiles_per_instance} exceeds the ceiling of \
             {MAX_PROFILES_PER_INSTANCE}: the profile number does not fit in the mark"
        ));
    }
    if worker_count > profiles_per_instance {
        return Err(format!(
            "--workers {worker_count} exceeds --profiles-per-instance {profiles_per_instance} \
             (--workers may have come from saved configuration, not just the flag): \
             the plan cannot serve that many probes at once. Fix: raise \
             --profiles-per-instance to at least {worker_count} (ceiling {MAX_PROFILES_PER_INSTANCE}), \
             or pass -w to reset the saved --workers value"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod parallelism_tests {
    use super::validate_parallelism;

    #[test]
    fn workers_may_not_exceed_loaded_profiles() {
        assert!(validate_parallelism(1024, 512).is_err());
    }

    #[test]
    fn zero_workers_is_rejected() {
        let err = validate_parallelism(0, 1024).expect_err("0 воркеров обязано быть ошибкой");
        assert!(
            err.contains("0"),
            "сообщение должно называть нулевое значение: {err}"
        );
    }

    #[test]
    fn profiles_may_not_outgrow_the_mark() {
        use super::MAX_PROFILES_PER_INSTANCE;
        assert!(validate_parallelism(8, MAX_PROFILES_PER_INSTANCE).is_ok());
        assert!(validate_parallelism(8, MAX_PROFILES_PER_INSTANCE + 1).is_err());
        assert!(validate_parallelism(8, 0).is_err());
    }

    #[test]
    fn defaults_are_consistent() {
        let c = super::CoreConfig::default();
        assert!(validate_parallelism(c.worker_count, c.profiles_per_instance).is_ok());
        assert_eq!(c.profiles_per_instance, 64);
    }
}

impl CoreConfig {
    /// Окружение для запуска движка.
    pub fn nfqws2_env(&self) -> crate::nfqws2::plan::Env {
        let mut lua = vec![
            format!("{}/lua/zapret-lib.lua", self.zapret_base).into(),
            format!("{}/lua/zapret-antidpi.lua", self.zapret_base).into(),
        ];
        let wiz = format!("{}/lua/zapret-wizard-dpi.lua", self.zapret_base);
        if std::path::Path::new(&wiz).is_file() {
            lua.push(wiz.into());
        }
        crate::nfqws2::plan::Env {
            binary: self.nfqws2_path.clone().into(),
            lua,
            uid: self.nfqws2_uid,
            gid: self.nfqws2_gid,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Protocol {
    Http,
    HttpsTls12,
    HttpsTls13,
}

impl Protocol {
    pub fn all() -> Vec<Protocol> {
        vec![Protocol::Http, Protocol::HttpsTls12, Protocol::HttpsTls13]
    }

    pub fn port(self) -> u16 {
        match self {
            Protocol::Http => 80,
            Protocol::HttpsTls12 | Protocol::HttpsTls13 => 443,
        }
    }

    pub fn test_func_name(self) -> &'static str {
        match self {
            Protocol::Http => "http_test_http",
            Protocol::HttpsTls12 => "http_test_https_tls12",
            Protocol::HttpsTls13 => "http_test_https_tls13",
        }
    }
}

impl fmt::Display for Protocol {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Protocol::Http => write!(f, "HTTP"),
            Protocol::HttpsTls12 => write!(f, "HTTPS/TLS1.2"),
            Protocol::HttpsTls13 => write!(f, "HTTPS/TLS1.3"),
        }
    }
}

/// Detect uid for "nobody" user. Falls back to 65534 (standard on most Linux distros).
fn detect_nobody_uid() -> u32 {
    nix::unistd::User::from_name("nobody")
        .ok()
        .flatten()
        .map(|u| u.uid.as_raw())
        .unwrap_or(65534)
}

/// Detect gid for "nobody" user. Falls back to 65534.
fn detect_nobody_gid() -> u32 {
    nix::unistd::User::from_name("nobody")
        .ok()
        .flatten()
        .map(|u| u.gid.as_raw())
        .unwrap_or(65534)
}

/// Путь к движку внутри zapret2 (#68).
///
/// Архитектуру выбирает install_bin.sh: он кладёт в `nfq2/` ссылку на
/// подходящий `binaries/<arch>/nfqws2` (или на `binaries/my`), а самосборка
/// оставляет бинарь прямо там. Свой перебор `binaries/linux-*` промахивался
/// мимо всего, что не релиз, — поэтому не выбираем, а берём выбранное.
pub fn nfqws2_path(zapret_base: &str) -> String {
    format!("{zapret_base}/nfq2/nfqws2")
}

pub fn parse_protocols(s: &str) -> Result<Vec<Protocol>, String> {
    let mut protocols = Vec::new();
    for token in s.split(',') {
        let token = token.trim();
        let protocol = match token {
            "http" => Protocol::Http,
            "tls12" => Protocol::HttpsTls12,
            "tls13" => Protocol::HttpsTls13,
            _ => {
                return Err(format!(
                    "unknown protocol: '{token}'. expected: http, tls12, tls13"
                ))
            }
        };
        protocols.push(protocol);
    }
    if protocols.is_empty() {
        return Err("no protocols specified".to_string());
    }
    Ok(protocols)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_nft_table_does_not_collide_with_foreign_ones() {
        // issue #66: имя "zapret" принадлежит zapret1
        for foreign in ["zapret", "zapret2", "fw4"] {
            assert_ne!(DEFAULT_NFT_TABLE, foreign);
        }
        assert_eq!(CoreConfig::default().nft_table, DEFAULT_NFT_TABLE);
    }

    #[test]
    fn test_parse_protocols_all() {
        let result = parse_protocols("http,tls12,tls13").unwrap();
        assert_eq!(result.len(), 3);
        assert_eq!(result[0], Protocol::Http);
        assert_eq!(result[1], Protocol::HttpsTls12);
        assert_eq!(result[2], Protocol::HttpsTls13);
    }

    #[test]
    fn test_parse_protocols_single() {
        let result = parse_protocols("tls13").unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0], Protocol::HttpsTls13);
    }

    #[test]
    fn test_parse_protocols_with_spaces() {
        let result = parse_protocols("http, tls12").unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0], Protocol::Http);
        assert_eq!(result[1], Protocol::HttpsTls12);
    }

    #[test]
    fn test_parse_protocols_unknown() {
        let result = parse_protocols("http,quic");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("quic"));
    }

    #[test]
    fn test_protocol_all() {
        let all = Protocol::all();
        assert_eq!(all.len(), 3);
    }

    #[test]
    fn test_parse_dns_mode_valid() {
        assert_eq!(parse_dns_mode("auto").unwrap(), DnsMode::Auto);
        assert_eq!(parse_dns_mode("system").unwrap(), DnsMode::System);
        assert_eq!(parse_dns_mode("doh").unwrap(), DnsMode::Doh);
        assert_eq!(parse_dns_mode("DOH").unwrap(), DnsMode::Doh);
        assert_eq!(parse_dns_mode("Auto").unwrap(), DnsMode::Auto);
    }

    #[test]
    fn test_parse_dns_mode_invalid() {
        assert!(parse_dns_mode("plain").is_err());
        assert!(parse_dns_mode("").is_err());
    }

    #[test]
    fn test_dns_mode_display() {
        assert_eq!(DnsMode::Auto.to_string(), "auto");
        assert_eq!(DnsMode::System.to_string(), "system");
        assert_eq!(DnsMode::Doh.to_string(), "doh");
    }

    #[test]
    fn test_tls_hello_profile_parsing_and_default() {
        assert_eq!(
            parse_tls_hello_profile("browser").unwrap(),
            TlsHelloProfile::Browser
        );
        assert_eq!(
            parse_tls_hello_profile("COMPACT").unwrap(),
            TlsHelloProfile::Compact
        );
        assert!(parse_tls_hello_profile("legacy").is_err());
        assert_eq!(TlsHelloProfile::Browser.to_string(), "browser");
        assert_eq!(TlsHelloProfile::Compact.to_string(), "compact");
        assert!(browser_tls_hello());
    }

    #[test]
    fn env_carries_both_lua_scripts_and_the_binary() {
        let config = CoreConfig::default();
        let env = config.nfqws2_env();
        assert_eq!(env.lua.len(), 2, "движку нужны обе библиотеки");
        assert!(env.lua[0].to_string_lossy().ends_with("zapret-lib.lua"));
        assert!(env.lua[1].to_string_lossy().ends_with("zapret-antidpi.lua"));
        // binary — путь к самому бинарю, а не к каталогу zapret_base: если
        // конверсия перепутает поля, здесь бы прошёл каталог вместо файла.
        assert_eq!(
            env.binary,
            std::path::PathBuf::from(&config.nfqws2_path),
            "env.binary обязан быть путём к бинарю nfqws2, а не к zapret_base"
        );
        assert_eq!(env.uid, config.nfqws2_uid);
        assert_eq!(env.gid, config.nfqws2_gid);
    }

    #[test]
    fn env_includes_wizard_dpi_lua_when_present() {
        let tag = format!("bcw_wiz_env_{}", std::process::id());
        let base = std::env::temp_dir().join(tag);
        let lua_dir = base.join("lua");
        std::fs::create_dir_all(&lua_dir).unwrap();
        let wiz = lua_dir.join("zapret-wizard-dpi.lua");
        std::fs::write(&wiz, "-- mock\n").unwrap();

        let config = CoreConfig {
            zapret_base: base.to_string_lossy().into_owned(),
            ..CoreConfig::default()
        };
        let env = config.nfqws2_env();
        assert_eq!(env.lua.len(), 3);
        let p = env.lua[2].to_string_lossy();
        assert!(p.ends_with("zapret-wizard-dpi.lua"));

        let _ = std::fs::remove_dir_all(&base);
    }
}

#[cfg(test)]
mod nfqws2_path_tests {
    use super::nfqws2_path;

    /// #68: движок берётся из `nfq2/`, где его оставил install_bin.sh, — не из
    /// `binaries/linux-*`, куда не попадает самосборка.
    #[test]
    fn engine_is_taken_from_nfq2() {
        assert_eq!(nfqws2_path("/opt/zapret2"), "/opt/zapret2/nfq2/nfqws2");
    }
}
