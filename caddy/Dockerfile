FROM caddy:builder AS builder
RUN xcaddy build \
    --with github.com/caddy-dns/cloudflare \
    --with github.com/caddy-dns/route53 \
    --with github.com/caddy-dns/digitalocean \
    --with github.com/caddy-dns/duckdns \
    --with github.com/caddy-dns/godaddy \
    --with github.com/caddy-dns/porkbun \
    --with github.com/caddy-dns/vultr

FROM caddy:latest
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY bootstrap.json /etc/caddy/bootstrap.json
CMD ["caddy", "run", "--config", "/etc/caddy/bootstrap.json", "--resume"]
