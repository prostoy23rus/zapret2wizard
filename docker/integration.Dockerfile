FROM ubuntu:24.04 AS builder

ENV DEBIAN_FRONTEND=noninteractive

# ── System deps for nfqws2 + Rust ────────────────────────────────────────────
RUN apt-get -o Acquire::Retries=5 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 update \
    && apt-get -o Acquire::Retries=5 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 install -y --no-install-recommends \
    build-essential \
    pkg-config \
    nftables \
    conntrack \
    libnetfilter-queue-dev \
    libnfnetlink-dev \
    libmnl-dev \
    libcap-dev \
    libluajit-5.1-dev \
    zlib1g-dev \
    curl \
    ca-certificates \
    procps \
    iproute2 \
    && rm -rf /var/lib/apt/lists/*

# ── Rust toolchain ────────────────────────────────────────────────────────────
RUN ok=0; for i in 1 2 3; do \
        curl --proto '=https' --tlsv1.2 --connect-timeout 15 --retry 5 --retry-delay 3 --retry-all-errors -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable && ok=1 && break; \
        sleep 5; \
    done; [ "$ok" = 1 ]
ENV PATH="/root/.cargo/bin:${PATH}"

# ── Build nfqws2 from submodule source ────────────────────────────────────────
COPY reference/zapret2/nfq2/ /build/nfq2/
WORKDIR /build/nfq2
RUN make nfqws2

# Install nfqws2 + lua scripts into /opt/zapret2 (nfq2/ — туда же, куда install_bin.sh)
RUN mkdir -p /opt/zapret2/nfq2 /opt/zapret2/lua
RUN cp nfqws2 /opt/zapret2/nfq2/nfqws2
COPY reference/zapret2/lua/ /opt/zapret2/lua/

# ── Cargo fetch (cached layer) ────────────────────────────────────────────────
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src && echo 'fn main() {}' > src/main.rs \
    && ok=0; for i in 1 2 3; do cargo fetch && ok=1 && break; sleep 5; done; [ "$ok" = 1 ] \
    && rm -rf src

# ── Copy source + tests + strategies ──────────────────────────────────────────
COPY src/ src/
COPY tests/ tests/
COPY strategies/ strategies/

# ── Build test binaries (no-run = compile only) ──────────────────────────────
RUN cargo test --test e2e_infra --test parallel_benchmark --no-run 2>&1

ENTRYPOINT ["cargo", "test"]
