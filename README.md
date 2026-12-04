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

## 注意

- Caddy Admin API(2019)はcompose内部ネットワークのみで公開し、ホストには公開していません
- DNSの認証情報は `ui_data` ボリューム内の `db.json` に平文で保存されます
- UIをHTTPSで公開する場合は `COOKIE_SECURE=true` に設定してください
- 管理画面(81番)は外部に直接公開せず、必要ならCaddy経由でBasic認証やIP制限をかけてください
