# Caddy UI

Nginx Proxy Manager風のCaddy管理画面。Dockerで動作し、DNSチャレンジに対応します。

## 起動

```sh
docker compose up -d --build            # ソースからビルド
docker compose pull && docker compose up -d   # 公開イメージ(GHCR)を使う
```

http://localhost:81 を開きます。初回セットアップのトークンは `docker compose logs ui` に出力されます。

イメージは `linux/amd64`、`linux/arm64`(Raspberry Pi 64bit OS)に対応しています。ランタイムはBunのため32bit ARMは非対応です。

## 機能

- プロキシホスト(Basic認証、https転送先)、リダイレクトホスト
- 詳細設定: プロキシホストごとにCaddyfile(`header_up`、`transport`など)を記述可能。`file_server`、`import`、`{env.*}`などは拒否します
- SSL: 自動(HTTPチャレンジ) / DNSチャレンジ(ワイルドカード対応) / HTTPのみ
- DNSプロバイダ: Cloudflare、Route 53、DigitalOcean、DuckDNS、GoDaddy、Porkbun、Vultr
- 日本語/英語

## 環境変数

| 変数 | 説明 |
|---|---|
| `UI_BIND` | 管理画面の公開アドレス。LAN内に限定するなら `127.0.0.1` など |
| `COOKIE_SECURE` | HTTPSで公開する場合に `true` |
| `TRUST_PROXY` | リバースプロキシ配下の場合に設定(例: `1`) |
| `SETUP_TOKEN` | 初回セットアップのトークンを固定 |
| `DB_ENCRYPTION_KEY` | DNS認証情報の暗号鍵(未設定なら `secret.key` を自動生成) |
| `UI_IMAGE` / `CADDY_IMAGE` | 使用するイメージ |

## セキュリティ

- DNS認証情報は暗号化して保存します。バックアップは `db.json` と `secret.key` の両方が必要です
- 初回セットアップのトークン、ログイン試行制限、サーバー側セッション(ログアウトで失効)
- Caddyの管理API(2019)は内部ネットワークのみに公開します

## 開発

- 翻訳: `app/public/locales/<code>.json`。`en.json` がソースで、Crowdinと同期します。キーは `en.json` にだけ追加します
- Crowdin: Secrets に `CROWDIN_PROJECT_ID` と `CROWDIN_PERSONAL_TOKEN` を登録します
- DNSプロバイダの追加: `caddy/Dockerfile` に `--with github.com/caddy-dns/<name>` を追加し、`app/caddy-config.js` の `PROVIDER_TYPES` に定義を追加します
