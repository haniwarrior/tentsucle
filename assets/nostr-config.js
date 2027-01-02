/*
 * テンつくる Nostr 設定
 *
 * Nostr 対応の有効・無効はこのファイルで切り替える。
 * 公開版（GitHub → Cloudflare、ビルド無し）では enabled: true のまま配信し、
 * allowedHosts のドメインをブラウザで直接開いたときにだけ Nostr 関連 UI が出る。
 * Muse の Space は iframe 埋め込みとは限らないため、ドメイン判定で無効化する。
 * iframe 埋め込みでも enabled の値によらず無効になる。
 * URL パラメータ ?nostr=0 で一時的に無効化できる（有効化の上書きはない）。
 * このファイルと nostr.js は Muse の Space 版には同梱しないこと
 * （Space のバンドルに外部ストレージ連携コードがあると公開できない）。
 * 公開版リポジトリの assets/ にだけ置く。
 */
window.TENTSUCLE_NOSTR = {
  // Nostr 対応そのものの有効・無効
  enabled: true,

  // Nostr を有効にするドメイン（公開サイトとローカル開発用）。
  // ここに無いドメイン（Muse の Space など）では無効になる。
  allowedHosts: ["tentsucle.haniwar.com", "localhost", "127.0.0.1"],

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

  // ランキングに表示する人数（上位何人まで）
  rankingLimit: 10,

  // スコア投稿（kind:1）に入れる URL とハッシュタグ
  siteUrl: "https://tentsucle.haniwar.com",
  hashtag: "テンつくる"
};
