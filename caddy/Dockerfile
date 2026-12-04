# xcaddyはビルド側のCPUでクロスコンパイルする(Raspberry Pi等でも事前ビルド済みを利用可能)
FROM --platform=$BUILDPLATFORM caddy:2-builder AS builder
ARG TARGETOS
ARG TARGETARCH
ARG TARGETVARIANT
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH GOARM=${TARGETVARIANT#v} xcaddy build \
    --with github.com/caddy-dns/cloudflare \
    --with github.com/caddy-dns/route53 \
    --with github.com/caddy-dns/digitalocean \
    --with github.com/caddy-dns/duckdns \
    --with github.com/caddy-dns/godaddy \
    --with github.com/caddy-dns/porkbun \
    --with github.com/caddy-dns/vultr

FROM caddy:2
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY bootstrap.json /etc/caddy/bootstrap.json
CMD ["caddy", "run", "--config", "/etc/caddy/bootstrap.json", "--resume"]
