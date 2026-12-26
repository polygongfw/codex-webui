FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895

ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    BUN_INSTALL_BIN=/usr/local/bin \
    SHELL=/bin/bash \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bun-node-fallback-bin

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates bubblewrap build-essential git node-gyp \
        openssh-client python3 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /home/codex

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile \
    && cd node_modules/node-pty \
    && bun run install \
    && test -f build/Release/pty.node

COPY . .
RUN bun run build

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8899) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

EXPOSE 8899
CMD ["bun", "run", "start"]
