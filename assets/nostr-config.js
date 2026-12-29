/*
 * テンつくる Nostr 設定
 *
 * Nostr 対応の有効・無効はこのファイルで切り替える。
 * 公開版（GitHub → Cloudflare、ビルド無し）では enabled: true のまま配信し、
 * ブラウザで直接開いたときにだけ Nostr 関連 UI が出る。
 * iframe 埋め込み（Muse の Space など）では enabled の値によらず無効になる。
 * URL パラメータ ?nostr=1 / ?nostr=0 で一時的に上書きできる（逃げ道）。
 */
window.TENTSUCLE_NOSTR = {
  // Nostr 対応そのものの有効・無効
  enabled: true,

  // デフォルトリレー。ユーザーの kind:10002 が読めればそちらを最優先し、
  // 読めなければ署名手段（NIP-07 拡張 / Nosskey）の getRelays()、
  // それも無ければこのリストを使う。
  relays: [
    "wss://relay.nostr.band",
    "wss://yabu.me",
    "wss://relay-jp.haniwar.com",
    "wss://nostr.ittanmo.men",
    "wss://mrelay.nosquerade.app"
  ],

  // Nosskey の署名 iframe（NIP-07 互換 API）
  nosskeyUrl: "https://nosskey.app/#/iframe",

  // ハイスコア（kind:30078）の d タグ
  highScoreDTag: "tentsucle:highscore",

  // スコア投稿（kind:1）に入れる URL とハッシュタグ
  siteUrl: "https://tentsucle.haniwar.com",
  hashtag: "テンつくる"
};
