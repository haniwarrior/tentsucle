# テンつくる (tentsucle)

上下左右で合わせて10にする落ちものパズル。1〜9の数字ペアが落ちてきて、隣同士の合計が10になると消える。ten（10）と tentacle（触手）の掛け言葉。

- 公開版: https://tentsucle.haniwar.com
- ビルド無しの静的サイト。`index.html` と `assets/` をそのまま配信するだけ。

## 遊び方

- 上下左右の隣と合わせて10になると、その組み合わせの数字が消える。組み合わせが重なったら関わる数字は全部消える。
- 着地すると数字はばらばらになってそれぞれ下まで落ちる。消えたあと上から落ちてきてまた10になると連鎖。
- 回転は、出てきたときに右側にある数字を中心に回る。縦の状態で回る側だけふさがっていたらペア全体が反対側へ1マスずれて回り、左右どちらもふさがっていたら上下が入れ替わる。
- 積み上がるほど、上の方の数字と合わせて10になる数字が出やすくなる。
- 消すほどレベルが上がって落下が速くなる。レベル11・21・31…ではいったんレベル5・15・25相当の速さに戻る。最高速は出現から一番下まで0.1秒。着地してから固定されるまでの猶予は速くなっても変わらない。
- 操作: 画面ボタン、またはキーボード（←→ 移動 / ↑・X 回転 / ↓ 速く落とす / Space 一気に落とす / P 一時停止）。

## Nostr 対応

公開ドメイン（tentsucle.haniwar.com、ローカル開発では localhost）をブラウザで直接開いたときだけ、`assets/nostr-config.js` と `assets/nostr.js` が読み込まれて有効になる。iframe 埋め込みでは読み込まれない。Muse の Space 版にはこの2ファイルを同梱していないため、Space 内では外部ストレージ連携そのものが存在せず、Nostr 関連 UI も通信も出ない（Space 版へ同期するときは2ファイルを戻さないこと）。

- ログインはボタン操作時だけ。署名手段は NIP-07 拡張機能と [Nosskey](https://nosskey.app)（iframe 連携、NIP-07 互換 API）。
- ハイスコアを kind:30078（`d` タグ: `tentsucle:highscore`、平文 JSON）に保存する。記録項目はスコア・消したペア数・最大連鎖・到達レベル・プレイ時間・達成日時・ゲームのバージョン。
- ゲームオーバー後にスコアを kind:1 で投稿できる。
- 使用リレーは、ユーザーの kind:10002 が利用できれば最優先、できなければ署名手段の `getRelays()`、それもできなければデフォルト（relay.nostr.band / yabu.me / relay-jp.haniwar.com / nostr.ittanmo.men / mrelay.nosquerade.app）。反応のないリレーは待たずに無視し、次回通信時に再試行する。送信はどれか1件でも OK が返れば成功。
- 未ログイン時はハイスコアを記録しない。セッションは保存しないので、ページを開くたびにログインし直す。

### 設定

`assets/nostr-config.js` が単独の設定ファイル。

- `enabled: false` にすると Nostr 対応そのものを無効化できる。
- URL パラメータ `?nostr=0` で公開ドメインでも一時的に無効化できる。公開ドメイン以外で有効化する上書きはない。
- デフォルトリレー、Nosskey の URL、`d` タグ、投稿に入れる URL・ハッシュタグもここで変えられる。

### デプロイ時の注意（Cloudflare Pages / Workers）

- そのまま静的配信でよい。`_headers` に Nosskey のパスキー利用に必要な `Permissions-Policy` を書いてある。
- CSP を付ける場合は `frame-src https://nosskey.app` と `connect-src` にリレー（`wss:`）の許可が要る。

## 構成

```
index.html                  ゲーム本体
assets/nostr-config.js      Nostr 設定（有効・無効の切り替えはここ）
assets/nostr.js             Nostr 対応（ログイン・リレー通信・記録・投稿）
assets/manifest.webmanifest PWA manifest
assets/icon.svg             アイコン原本（favicon 用 SVG）
assets/icon-maskable.svg    アイコン原本（maskable、セーフゾーン内配置）
assets/icon-192.png         PWA アイコン 192px（SVG だけだと PWA / iOS で表示されない）
assets/icon-512.png         PWA アイコン 512px
assets/icon-maskable-512.png PWA maskable アイコン 512px
assets/apple-touch-icon.png iOS ホーム画面用 180px
_headers                    Cloudflare 用ヘッダ（Permissions-Policy）
```

## ライセンス

MIT License（[LICENSE](LICENSE)）
