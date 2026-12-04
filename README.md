# Caddy UI

Nginx Proxy Manager風のCaddy管理画面です。設定はCaddyのAdmin API(JSON)経由で反映します。

## 起動

```sh
docker compose up -d --build
```

http://localhost:81 を開き、初回に管理者アカウントを作成します(セットアップトークンは `docker compose logs ui` に出力されます)。

### 事前ビルド済みイメージ (Raspberry Piなど)

GitHub ActionsがGHCRに、複数CPU向けのイメージを公開します。`xcaddy`のビルドが不要なので、Raspberry Piでも数十秒で起動できます。

| 環境 | プラットフォーム |
|---|---|
| PC / サーバー | `linux/amd64` |
| Raspberry Pi 3/4/5 (64bit OS) | `linux/arm64` |
| Raspberry Pi (32bit OS) | `linux/arm/v7` |

```sh
docker compose pull
docker compose up -d
```

イメージ名は `UI_IMAGE` / `CADDY_IMAGE` で変更できます(既定は `ghcr.io/minittupoyo/caddy-ui` と `ghcr.io/minittupoyo/caddy-ui-caddy`の`latest`)。タグは `latest`(main)、`vX.Y.Z`(リリース)、`sha-<commit>`です。

> 初回公開後、GitHubのパッケージ設定(Package settings → Change visibility)でPublicにすると、認証なしでpullできます。

### 自分でマルチアーキテクチャをビルド

Dockerfileはターゲット側のCPUで`RUN`を実行しないため、QEMUなしでクロスビルドできます。

```sh
docker buildx build --platform linux/amd64,linux/arm64,linux/arm/v7 -t <registry>/caddy-ui:latest --push app
docker buildx build --platform linux/amd64,linux/arm64,linux/arm/v7 -t <registry>/caddy-ui-caddy:latest --push caddy
```

## 機能 (UIはTabler使用)

- プロキシホスト(Basic認証、https転送先、証明書検証スキップ)
- リダイレクトホスト(301/302/307/308)
- SSL: 自動(HTTPチャレンジ) / DNSチャレンジ(ワイルドカード対応) / HTTPのみ
- DNSプロバイダ: Cloudflare, Route 53, DigitalOcean, DuckDNS, GoDaddy, Porkbun, Vultr

## 多言語対応

初回はブラウザの言語設定に従い、ナビバー(ログイン画面は右上)のセレクタで切り替えられます。

- 翻訳ファイルは `app/public/locales/<code>.json` (フラットなキー/値)。`en.json` がソースで、`ja.json` などが翻訳です
- `locales/` に `<code>.json` を置くと、言語セレクタに自動で追加されます (`lang.name` が表示名)
- サーバーのエラーはメッセージではなくキー(`err.*`)で返し、クライアントが翻訳します
- 未翻訳のキーは英語にフォールバックします

### Crowdin

`crowdin.yml` と `.github/workflows/crowdin.yml` で連携します。

1. Crowdinでプロジェクトを作成し、ソース言語を English にします
2. GitHubのリポジトリに Secrets `CROWDIN_PROJECT_ID` と `CROWDIN_PERSONAL_TOKEN` を登録します
3. 初回のみ、既存の日本語訳を取り込みます

   ```sh
   export CROWDIN_PROJECT_ID=... CROWDIN_PERSONAL_TOKEN=...
   crowdin upload sources && crowdin upload translations -l ja
   ```

以降は `en.json` を変更して `main` に入ると、ソースがCrowdinへ送られます。翻訳は週次(または手動実行)で取得され、PR(`l10n_crowdin`ブランチ)になります。キーを追加するときは `en.json` にだけ追加してください。

## DNSプロバイダの追加

1. `caddy/Dockerfile` の `xcaddy build` に `--with github.com/caddy-dns/<name>` を追加
2. `app/caddy-config.js` の `PROVIDER_TYPES` にフィールド定義(ラベルは英語)を追加
3. 英語以外のラベルが必要なら `en.json` に `field.<provider>.<key>` を追加

## セキュリティ

- 管理画面のセッションはサーバー側で管理します。ログアウト、パスワード変更(他の端末)で失効し、Cookieは`HttpOnly`/`SameSite=Strict`(HTTPS時は`__Host-`/`Secure`)です
- 初回セットアップには、`docker compose logs ui` に出力される**セットアップトークン**が必要です(最初にアクセスした人が管理者になるのを防ぎます)。`SETUP_TOKEN`で固定することもできます
- ログインはIP単位とアカウント単位で試行回数を制限します。リバースプロキシ配下では`TRUST_PROXY`を設定してください
- DNSの認証情報は`db.json`にAES-256-GCMで暗号化して保存し、鍵は同じボリュームの`secret.key`(または`DB_ENCRYPTION_KEY`)です。バックアップには`db.json`と`secret.key`の両方が必要です
- CSP、`X-Frame-Options`、同一オリジン検証などのヘッダーを付与し、APIのレスポンスはキャッシュさせません
- コンテナは、UIが非root・読み取り専用ルート・不要なケーパビリティなし、Caddyは`NET_BIND_SERVICE`のみで動作します
- Caddyの管理API(2019)は内部ネットワークにのみ公開します
- 管理画面を自分のLANだけに閉じるには、`UI_BIND=127.0.0.1`(または固定IP)を設定します

## 注意

- Caddy Admin API(2019)はcompose内部ネットワークのみで公開し、ホストには公開していません
- UIをHTTPSで公開する場合は `COOKIE_SECURE=true` に設定してください
- 管理画面(81番)は外部に直接公開せず、必要ならCaddy経由でBasic認証やIP制限をかけてください
