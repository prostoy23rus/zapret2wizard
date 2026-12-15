//! Lightweight local UDP -> DoH (RFC 8484) forwarding proxy for OpenWrt `dnsmasq`.
//!
//! Designed to run permanently as a tiny `procd` instance alongside `nfqws2`
//! without external packages (`https-dns-proxy`) and without recursive DNS lookups:
//! all upstreams are addressed by IPv4 literal with explicit TLS SNI / `Host`.
//!
//! 32-bit/MIPS portability note: never use `AtomicU64` here (use `AtomicUsize`).

use std::collections::HashMap;
use std::io;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper::client::conn::http1;
use hyper::Request;
use hyper_util::rt::TokioIo;
use rustls::ClientConfig;
use tokio::net::UdpSocket;
use tokio::sync::Semaphore;
use tokio_rustls::TlsConnector;

use crate::config::Protocol;
use crate::network::http_client::{make_tls_config, marked_tcp_connect};

const MAX_UDP_DNS_PACKET: usize = 4096;
const MAX_DOH_RESPONSE_BYTES: usize = 16 * 1024;
const MAX_INFLIGHT_UPSTREAM: usize = 64;
const MAX_IDLE_CONNS_PER_UPSTREAM: usize = 4;
const IDLE_CONN_MAX_AGE: Duration = Duration::from_secs(45);
const MIN_CACHE_TTL_SECS: u32 = 30;
const MAX_CACHE_TTL_SECS: u32 = 1800;
const NEGATIVE_CACHE_TTL_SECS: u32 = 30;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DohUpstream {
    pub ip: String,
    pub host: String,
    pub path: String,
}

impl DohUpstream {
    /// Parse `ip:host[:path]` or `ip/host[/path]`.
    pub fn parse(spec: &str) -> Result<Self, String> {
        let s = spec.trim();
        let parts: Vec<&str> = s.splitn(3, ':').collect();
        if parts.len() < 2 {
            return Err(format!(
                "invalid upstream '{spec}': expected ip:host or ip:host:/dns-query"
            ));
        }
        let ip = parts[0].trim();
        let host = parts[1].trim();
        let path = parts
            .get(2)
            .map(|p| p.trim())
            .filter(|p| !p.is_empty())
            .unwrap_or("/dns-query");
        if ip.parse::<std::net::Ipv4Addr>().is_err() {
            return Err(format!("invalid upstream IPv4 literal '{ip}'"));
        }
        if host.is_empty() {
            return Err(format!("empty upstream host in '{spec}'"));
        }
        let norm_path = if path.starts_with('/') {
            path.to_string()
        } else {
            format!("/{path}")
        };
        Ok(Self {
            ip: ip.to_string(),
            host: host.to_string(),
            path: norm_path,
        })
    }
}

pub fn default_upstreams() -> Vec<DohUpstream> {
    vec![
        DohUpstream {
            ip: "1.1.1.1".to_string(),
            host: "cloudflare-dns.com".to_string(),
            path: "/dns-query".to_string(),
        },
        DohUpstream {
            ip: "8.8.8.8".to_string(),
            host: "dns.google".to_string(),
            path: "/dns-query".to_string(),
        },
        DohUpstream {
            ip: "9.9.9.9".to_string(),
            host: "dns.quad9.net".to_string(),
            path: "/dns-query".to_string(),
        },
        DohUpstream {
            ip: "1.0.0.1".to_string(),
            host: "cloudflare-dns.com".to_string(),
            path: "/dns-query".to_string(),
        },
    ]
}

#[derive(Debug, Clone)]
pub struct DnsProxyConfig {
    pub listen: String,
    pub timeout_ms: u64,
    pub cache_max: usize,
    pub upstreams: Vec<DohUpstream>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct CacheKey {
    pub qname: String,
    pub qtype: u16,
    pub qclass: u16,
}

#[derive(Debug, Clone)]
struct CacheEntry {
    wire: Vec<u8>,
    expires_at: Instant,
}

struct PooledConn {
    sender: http1::SendRequest<Full<Bytes>>,
    last_used: Instant,
}

struct ProxyState {
    upstreams: Vec<DohUpstream>,
    pools: Vec<Mutex<Vec<PooledConn>>>,
    preferred: AtomicUsize,
    tls_config: Arc<ClientConfig>,
    timeout: Duration,
    cache_max: usize,
    cache: Mutex<HashMap<CacheKey, CacheEntry>>,
    inflight: Semaphore,
}

/// Skip a DNS wire name (handling compression pointers safely) and return the next offset.
fn skip_dns_name(pkt: &[u8], mut pos: usize) -> Option<usize> {
    let mut steps = 0usize;
    while pos < pkt.len() {
        steps += 1;
        if steps > 128 {
            return None;
        }
        let len = pkt[pos];
        if len == 0 {
            return Some(pos + 1);
        }
        if (len & 0xC0) == 0xC0 {
            if pos + 2 > pkt.len() {
                return None;
            }
            return Some(pos + 2);
        }
        if (len & 0xC0) != 0 {
            return None;
        }
        let step = 1 + (len as usize);
        if pos + step > pkt.len() {
            return None;
        }
        pos += step;
    }
    None
}

/// Parse the first DNS question from a wire packet into a normalized cache key.
pub fn parse_dns_question(pkt: &[u8]) -> Option<CacheKey> {
    if pkt.len() < 12 {
        return None;
    }
    let qdcount = u16::from_be_bytes([pkt[4], pkt[5]]);
    if qdcount == 0 {
        return None;
    }
    let mut pos = 12usize;
    let mut labels: Vec<String> = Vec::new();
    let mut steps = 0usize;
    while pos < pkt.len() {
        steps += 1;
        if steps > 128 {
            return None;
        }
        let len = pkt[pos];
        if len == 0 {
            pos += 1;
            break;
        }
        if (len & 0xC0) != 0 {
            return None;
        }
        let l = len as usize;
        if pos + 1 + l > pkt.len() {
            return None;
        }
        let raw = &pkt[pos + 1..pos + 1 + l];
        let mut s = String::with_capacity(l);
        for &b in raw {
            s.push((b as char).to_ascii_lowercase());
        }
        labels.push(s);
        pos += 1 + l;
    }
    if pos + 4 > pkt.len() {
        return None;
    }
    let qtype = u16::from_be_bytes([pkt[pos], pkt[pos + 1]]);
    let qclass = u16::from_be_bytes([pkt[pos + 2], pkt[pos + 3]]);
    Some(CacheKey {
        qname: labels.join("."),
        qtype,
        qclass,
    })
}

/// Extract minimum TTL across answer RRs (clamped to `[30s, 1800s]`).
pub fn extract_min_ttl(pkt: &[u8]) -> u32 {
    if pkt.len() < 12 {
        return NEGATIVE_CACHE_TTL_SECS;
    }
    let qdcount = u16::from_be_bytes([pkt[4], pkt[5]]) as usize;
    let ancount = u16::from_be_bytes([pkt[6], pkt[7]]) as usize;
    if ancount == 0 {
        return NEGATIVE_CACHE_TTL_SECS;
    }
    let mut pos = 12usize;
    for _ in 0..qdcount {
        let Some(next) = skip_dns_name(pkt, pos) else {
            return MIN_CACHE_TTL_SECS;
        };
        if next + 4 > pkt.len() {
            return MIN_CACHE_TTL_SECS;
        }
        pos = next + 4;
    }

    let mut min_ttl: Option<u32> = None;
    for _ in 0..ancount {
        let Some(next) = skip_dns_name(pkt, pos) else {
            break;
        };
        if next + 10 > pkt.len() {
            break;
        }
        let ttl = u32::from_be_bytes([pkt[next + 4], pkt[next + 5], pkt[next + 6], pkt[next + 7]]);
        let rdlen = u16::from_be_bytes([pkt[next + 8], pkt[next + 9]]) as usize;
        if next + 10 + rdlen > pkt.len() {
            break;
        }
        min_ttl = Some(match min_ttl {
            Some(cur) => cur.min(ttl),
            None => ttl,
        });
        pos = next + 10 + rdlen;
    }

    min_ttl
        .unwrap_or(MIN_CACHE_TTL_SECS)
        .clamp(MIN_CACHE_TTL_SECS, MAX_CACHE_TTL_SECS)
}

/// Detect clearly unusable or NSDI-poisoned responses so failover can try another upstream.
pub fn is_unusable_response(resp: &[u8]) -> bool {
    if resp.len() < 12 {
        return true;
    }
    let rcode = resp[3] & 0x0F;
    // SERVFAIL (2) or REFUSED (5) -> failover to next upstream
    if rcode == 2 || rcode == 5 {
        return true;
    }
    // Detect Russian NSDI synthetic NODATA SOA (`ns1.cascadedns.local`)
    if resp
        .windows(10)
        .any(|w| w.eq_ignore_ascii_case(b"cascadedns"))
    {
        return true;
    }
    false
}

/// Build a minimal valid DNS SERVFAIL response preserving the client's txid and question.
pub fn build_servfail_response(req: &[u8]) -> Vec<u8> {
    if req.len() < 12 {
        return vec![0, 0, 0x81, 0x82, 0, 0, 0, 0, 0, 0, 0, 0];
    }
    let mut out = Vec::with_capacity(req.len());
    out.push(req[0]);
    out.push(req[1]);
    // QR=1, Opcode=from req, RD=from req
    let rd = req[2] & 0x01;
    let opcode = req[2] & 0x78;
    out.push(0x80 | opcode | rd);
    // RA=1, RCODE=2 (SERVFAIL)
    out.push(0x82);
    // Copy QDCOUNT only if we can include the question section cleanly.
    let qdcount = u16::from_be_bytes([req[4], req[5]]);
    let mut q_end = 12usize;
    let mut ok_q = true;
    for _ in 0..qdcount {
        if let Some(next) = skip_dns_name(req, q_end) {
            if next + 4 <= req.len() {
                q_end = next + 4;
                continue;
            }
        }
        ok_q = false;
        break;
    }
    if ok_q && qdcount > 0 {
        out.push(req[4]);
        out.push(req[5]);
        out.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
        out.extend_from_slice(&req[12..q_end]);
    } else {
        out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
    }
    out
}

/// Stamp client transaction ID onto a DNS wire response.
pub fn stamp_txid(mut resp: Vec<u8>, req: &[u8]) -> Vec<u8> {
    if resp.len() >= 2 && req.len() >= 2 {
        resp[0] = req[0];
        resp[1] = req[1];
    }
    resp
}

impl ProxyState {
    fn cache_get(&self, key: &CacheKey) -> Option<Vec<u8>> {
        if self.cache_max == 0 {
            return None;
        }
        let mut guard = self.cache.lock().ok()?;
        let now = Instant::now();
        if let Some(entry) = guard.get(key) {
            if entry.expires_at > now {
                return Some(entry.wire.clone());
            }
        }
        guard.remove(key);
        None
    }

    fn cache_put(&self, key: CacheKey, wire: Vec<u8>, ttl_secs: u32) {
        if self.cache_max == 0 {
            return;
        }
        if let Ok(mut guard) = self.cache.lock() {
            let now = Instant::now();
            if guard.len() >= self.cache_max {
                guard.retain(|_, v| v.expires_at > now);
                if guard.len() >= self.cache_max {
                    // Evict oldest-expiring entry (small cache, O(N) only when full).
                    if let Some(oldest_key) = guard
                        .iter()
                        .min_by_key(|(_, v)| v.expires_at)
                        .map(|(k, _)| k.clone())
                    {
                        guard.remove(&oldest_key);
                    }
                }
            }
            guard.insert(
                key,
                CacheEntry {
                    wire,
                    expires_at: now + Duration::from_secs(u64::from(ttl_secs)),
                },
            );
        }
    }

    fn pop_idle_conn(&self, idx: usize) -> Option<http1::SendRequest<Full<Bytes>>> {
        let mut pool = self.pools.get(idx)?.lock().ok()?;
        let now = Instant::now();
        while let Some(conn) = pool.pop() {
            if now.duration_since(conn.last_used) <= IDLE_CONN_MAX_AGE && conn.sender.is_ready() {
                return Some(conn.sender);
            }
        }
        None
    }

    fn push_idle_conn(&self, idx: usize, sender: http1::SendRequest<Full<Bytes>>) {
        if !sender.is_ready() {
            return;
        }
        if let Some(m) = self.pools.get(idx) {
            if let Ok(mut pool) = m.lock() {
                let now = Instant::now();
                pool.retain(|c| {
                    now.duration_since(c.last_used) <= IDLE_CONN_MAX_AGE && c.sender.is_ready()
                });
                if pool.len() < MAX_IDLE_CONNS_PER_UPSTREAM {
                    pool.push(PooledConn {
                        sender,
                        last_used: now,
                    });
                }
            }
        }
    }

    async fn open_doh_conn(&self, up: &DohUpstream) -> Option<http1::SendRequest<Full<Bytes>>> {
        let addr: SocketAddr = format!("{}:443", up.ip).parse().ok()?;
        let tcp = marked_tcp_connect(addr, 0).await.ok()?;
        let _ = tcp.set_nodelay(true);
        let connector = TlsConnector::from(Arc::clone(&self.tls_config));
        let server_name = rustls::pki_types::ServerName::try_from(up.host.clone()).ok()?;
        let tls = connector.connect(server_name, tcp).await.ok()?;
        let (sender, conn) = http1::handshake(TokioIo::new(tls)).await.ok()?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        Some(sender)
    }

    async fn send_on_conn(
        &self,
        sender: &mut http1::SendRequest<Full<Bytes>>,
        up: &DohUpstream,
        doh_query: &[u8],
    ) -> Option<Vec<u8>> {
        let request = Request::builder()
            .method(hyper::Method::POST)
            .uri(&up.path)
            .header("Host", &up.host)
            .header("Content-Type", "application/dns-message")
            .header("Accept", "application/dns-message")
            .header("Content-Length", doh_query.len().to_string())
            .header("Connection", "keep-alive")
            .header("User-Agent", "blockcheckw")
            .body(Full::new(Bytes::copy_from_slice(doh_query)))
            .ok()?;

        let response = sender.send_request(request).await.ok()?;
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return None;
        }
        let mut body = response.into_body();
        let mut collected = Vec::with_capacity(512);
        while let Some(frame) = body.frame().await {
            let frame = frame.ok()?;
            if let Some(chunk) = frame.data_ref() {
                collected.extend_from_slice(chunk);
                if collected.len() >= MAX_DOH_RESPONSE_BYTES {
                    collected.truncate(MAX_DOH_RESPONSE_BYTES);
                    break;
                }
            }
        }
        Some(collected)
    }

    async fn query_upstream_keepalive(&self, idx: usize, doh_query: &[u8]) -> Option<Vec<u8>> {
        let up = self.upstreams.get(idx)?;
        // 1. Fast path: reuse an already-open keep-alive TLS connection (no handshake!).
        if let Some(mut sender) = self.pop_idle_conn(idx) {
            if let Ok(Some(resp)) =
                tokio::time::timeout(self.timeout, self.send_on_conn(&mut sender, up, doh_query))
                    .await
            {
                self.push_idle_conn(idx, sender);
                return Some(resp);
            }
            // Connection may have been closed by peer while idle — fall through to fresh connect.
        }

        // 2. Fresh TCP + TLS + HTTP/1.1 connection, then park it in the keep-alive pool.
        let work = async {
            let mut sender = self.open_doh_conn(up).await?;
            let resp = self.send_on_conn(&mut sender, up, doh_query).await?;
            self.push_idle_conn(idx, sender);
            Some(resp)
        };
        tokio::time::timeout(self.timeout, work)
            .await
            .ok()
            .flatten()
    }

    async fn resolve_upstream(&self, req: &[u8]) -> Option<Vec<u8>> {
        let _permit = self.inflight.acquire().await.ok()?;
        if self.upstreams.is_empty() {
            return None;
        }
        // RFC 8484 §4.1: zero txid in DoH payload for better upstream caching.
        let mut doh_query = req.to_vec();
        if doh_query.len() >= 2 {
            doh_query[0] = 0;
            doh_query[1] = 0;
        }

        let count = self.upstreams.len();
        let start = self.preferred.load(Ordering::Relaxed) % count;

        for offset in 0..count {
            let idx = (start + offset) % count;
            if let Some(resp) = self.query_upstream_keepalive(idx, &doh_query).await {
                if !is_unusable_response(&resp) {
                    if offset != 0 {
                        self.preferred.store(idx, Ordering::Relaxed);
                    }
                    return Some(resp);
                }
            }
        }
        None
    }
}

async fn handle_packet(
    socket: Arc<UdpSocket>,
    state: Arc<ProxyState>,
    req: Vec<u8>,
    peer: std::net::SocketAddr,
) {
    if req.len() < 12 {
        return;
    }
    let key = parse_dns_question(&req);
    if let Some(ref k) = key {
        if let Some(cached) = state.cache_get(k) {
            let reply = stamp_txid(cached, &req);
            let _ = socket.send_to(&reply, peer).await;
            return;
        }
    }

    let reply = match state.resolve_upstream(&req).await {
        Some(raw) => {
            if let Some(k) = key {
                let ttl = extract_min_ttl(&raw);
                state.cache_put(k, raw.clone(), ttl);
            }
            stamp_txid(raw, &req)
        }
        None => build_servfail_response(&req),
    };
    let _ = socket.send_to(&reply, peer).await;
}

/// Run the UDP -> DoH forwarding server until SIGINT / SIGTERM.
pub async fn run_dns_proxy(cfg: DnsProxyConfig) -> io::Result<()> {
    let upstreams = if cfg.upstreams.is_empty() {
        default_upstreams()
    } else {
        cfg.upstreams
    };
    let socket = Arc::new(UdpSocket::bind(&cfg.listen).await?);
    let local_addr = socket.local_addr()?;
    eprintln!(
        "[blockcheckw-doh] listening on udp://{} ({} upstreams, cache={})",
        local_addr,
        upstreams.len(),
        cfg.cache_max
    );

    let pools = (0..upstreams.len())
        .map(|_| Mutex::new(Vec::with_capacity(MAX_IDLE_CONNS_PER_UPSTREAM)))
        .collect();
    let state = Arc::new(ProxyState {
        upstreams,
        pools,
        preferred: AtomicUsize::new(0),
        tls_config: make_tls_config(Protocol::HttpsTls12),
        timeout: Duration::from_millis(cfg.timeout_ms.clamp(500, 15_000)),
        cache_max: cfg.cache_max,
        cache: Mutex::new(HashMap::new()),
        inflight: Semaphore::new(MAX_INFLIGHT_UPSTREAM),
    });

    let mut sigterm = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let mut buf = vec![0u8; MAX_UDP_DNS_PACKET];

    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                eprintln!("[blockcheckw-doh] received SIGINT, shutting down");
                break;
            }
            _ = sigterm.recv() => {
                eprintln!("[blockcheckw-doh] received SIGTERM, shutting down");
                break;
            }
            res = socket.recv_from(&mut buf) => {
                match res {
                    Ok((n, peer)) if n >= 12 => {
                        let pkt = buf[..n].to_vec();
                        let sock = Arc::clone(&socket);
                        let st = Arc::clone(&state);
                        tokio::spawn(async move {
                            handle_packet(sock, st, pkt, peer).await;
                        });
                    }
                    Ok(_) => continue,
                    Err(e) => {
                        eprintln!("[blockcheckw-doh] recv error: {e}");
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_query(domain: &str, txid: [u8; 2], qtype: u16) -> Vec<u8> {
        let mut p = vec![
            txid[0], txid[1], 0x01, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ];
        for label in domain.split('.') {
            p.push(label.len() as u8);
            p.extend_from_slice(label.as_bytes());
        }
        p.push(0);
        p.extend_from_slice(&qtype.to_be_bytes());
        p.extend_from_slice(&1u16.to_be_bytes());
        p
    }

    #[test]
    fn parses_question_case_insensitively() {
        let q = sample_query("RuTracker.ORG", [0xAB, 0xCD], 1);
        let key = parse_dns_question(&q).expect("valid DNS query");
        assert_eq!(key.qname, "rutracker.org");
        assert_eq!(key.qtype, 1);
        assert_eq!(key.qclass, 1);
    }

    #[test]
    fn detects_nsdi_cascadedns_and_servfail_as_unusable() {
        let mut resp = sample_query("rutracker.org", [0, 0], 1);
        resp[2] = 0x81;
        resp[3] = 0x80; // NOERROR
        assert!(!is_unusable_response(&resp));

        // Append SOA label containing cascadedns
        resp.extend_from_slice(b"\x03ns1\x0acascadedns\x05local\x00");
        assert!(is_unusable_response(&resp));

        // SERVFAIL
        let sf = build_servfail_response(&sample_query("rutracker.org", [0x12, 0x34], 1));
        assert_eq!(&sf[0..2], &[0x12, 0x34]);
        assert_eq!(sf[3] & 0x0F, 2);
        assert!(is_unusable_response(&sf));
    }

    #[test]
    fn extracts_and_clamps_min_ttl_with_compression() {
        let mut pkt = sample_query("rutracker.org", [0x11, 0x22], 1);
        pkt[2] = 0x81;
        pkt[3] = 0x80;
        pkt[6] = 0x00;
        pkt[7] = 0x02; // 2 answers
                       // Answer 1: compressed pointer 0xC0 0x0C, type A, class IN, TTL 300, IP 172.67.182.196
        pkt.extend_from_slice(&[0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01]);
        pkt.extend_from_slice(&300u32.to_be_bytes());
        pkt.extend_from_slice(&[0x00, 0x04, 172, 67, 182, 196]);
        // Answer 2: TTL 90
        pkt.extend_from_slice(&[0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01]);
        pkt.extend_from_slice(&90u32.to_be_bytes());
        pkt.extend_from_slice(&[0x00, 0x04, 104, 21, 32, 39]);

        assert_eq!(extract_min_ttl(&pkt), 90);
    }

    #[test]
    fn stamps_client_txid_and_parses_upstream_specs() {
        let req = sample_query("example.com", [0xDE, 0xAD], 1);
        let res = stamp_txid(sample_query("example.com", [0x00, 0x00], 1), &req);
        assert_eq!(&res[0..2], &[0xDE, 0xAD]);

        let u = DohUpstream::parse("1.1.1.1:cloudflare-dns.com").unwrap();
        assert_eq!(u.ip, "1.1.1.1");
        assert_eq!(u.host, "cloudflare-dns.com");
        assert_eq!(u.path, "/dns-query");
        assert!(DohUpstream::parse("not-an-ip:cloudflare-dns.com").is_err());
    }

    #[test]
    fn default_upstreams_are_literal_ipv4() {
        for u in default_upstreams() {
            assert!(u.ip.parse::<std::net::Ipv4Addr>().is_ok());
            assert!(!u.host.is_empty());
            assert!(u.path.starts_with('/'));
        }
    }
}
