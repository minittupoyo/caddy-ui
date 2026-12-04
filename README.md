# Caddy UI

Nginx Proxy Manager風のCaddy管理画面です。設定はCaddyのAdmin API(JSON)経由で反映します。

## 起動

```sh
docker compose up -d --build
```

http://localhost:81 を開き、初回に管理者アカウントを作成します。

## 機能 (UIはTabler使用)

- プロキシホスト(Basic認証、https転送先、証明書検証スキップ)
- リダイレクトホスト(301/302/307/308)
- SSL: 自動(HTTPチャレンジ) / DNSチャレンジ(ワイルドカード対応) / HTTPのみ
- DNSプロバイダ: Cloudflare, Route 53, DigitalOcean, DuckDNS, GoDaddy, Porkbun, Vultr

## DNSプロバイダの追加

1. `caddy/Dockerfile` の `xcaddy build` に `--with github.com/caddy-dns/<name>` を追加
2. `app/caddy-config.js` の `PROVIDER_TYPES` にフィールド定義を追加

## 注意

- Caddy Admin API(2019)はcompose内部ネットワークのみで公開し、ホストには公開していません
- DNSの認証情報は `ui_data` ボリューム内の `db.json` に平文で保存されます
- UIをHTTPSで公開する場合は `COOKIE_SECURE=true` に設定してください
- 管理画面(81番)は外部に直接公開せず、必要ならCaddy経由でBasic認証やIP制限をかけてください
