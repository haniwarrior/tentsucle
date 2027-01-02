/*
 * テンつくる Nostr 対応
 *
 * - 公開サイト（allowedHosts のドメイン）をブラウザで直接開いたときだけ
 *   有効。Muse の Space は iframe 埋め込みとは限らずトップレベルで開かれる
 *   ことがあるため、iframe 判定だけでは足りない。ドメインが一致しない
 *   場所（Space など）では無効になり、UI も通信も一切出ない。
 * - 有効・無効は assets/nostr-config.js の enabled で切り替え、
 *   URL パラメータ ?nostr=0 で一時的に無効化できる（有効化の上書きはない）。
 *   このファイル自体も、index.html のローダーが公開ドメイン（と
 *   ローカル開発）で直接開かれたときだけ読み込む。Muse の Space 版には
 *   同梱されていないので、Space 内ではこのコード自体が存在しない。
 * - ログインはボタン操作時だけ。ページ読み込み時に getPublicKey は呼ばない。
 * - 署名手段は NIP-07 拡張機能と Nosskey（nosskey.app の iframe 連携、
 *   NIP-07 互換 API）。Nosskey は公式クライアント（nosskey-iframe）が
 *   npm 前提のため、ビルド無しで使えるよう同じ postMessage プロトコルを
 *   ここに最小限実装している。
 * - ハイスコアは kind:30078（平文 JSON）、スコア投稿は kind:1。
 * - ランキングは、デフォルトリレー群から kind:30078 の
 *   d タグが tentsucle:highscore のものを集め、pubkey ごとに最新1件を
 *   残してスコア降順に並べる。上位の kind:0 も取得して名前と
 *   アイコンを表示する。ログインは不要（公開データの読み取りだけ）。
 * - 記録にはゲームのバージョンが入っている。難易度変更でバージョンが
 *   上がったら、ランキングでは旧バージョンの記録を除外し、自分の
 *   ハイスコアも旧バージョンのものは「まだ記録なし」として扱う
 *   （次に記録すると同じ d タグで上書きされる）。現行バージョンは
 *   ゲーム側が setGameVersion() で渡す。
 * - リレーは kind:10002 → 署名手段の getRelays() → デフォルトの順。
 *   反応のないリレーは待たずに無視し、次回通信時に再試行する。
 *   送信の成功判定は、どれか1件でも OK が返れば成功。
 */
(function () {
  "use strict";

  var DEFAULTS = {
    enabled: true,
    // Nostr を有効にするドメイン（公開サイトとローカル開発用）。
    // ここに無いドメイン（Muse の Space など）では無効になる。
    allowedHosts: ["tentsucle.haniwar.com", "localhost", "127.0.0.1"],
    relays: [
      "wss://relay.nostr.band",
      "wss://yabu.me",
      "wss://relay-jp.haniwar.com",
      "wss://nostr.ittanmo.men",
      "wss://mrelay.nosquerade.app"
    ],
    nosskeyUrl: "https://nosskey.app/#/iframe",
    highScoreDTag: "tentsucle:highscore",
    rankingLimit: 10,
    siteUrl: "https://tentsucle.haniwar.com",
    hashtag: "テンつくる"
  };
  var config = {};
  var raw = window.TENTSUCLE_NOSTR || {};
  Object.keys(DEFAULTS).forEach(function (key) {
    config[key] = raw[key] !== undefined ? raw[key] : DEFAULTS[key];
  });

  function computeEnabled() {
    var param = null;
    try {
      param = new URLSearchParams(window.location.search).get("nostr");
    } catch (e) { /* ignore */ }
    if (param === "0") return false;
    if (config.enabled === false) return false;
    try {
      if (window.self !== window.top) return false; // iframe 埋め込みでは無効
    } catch (e) {
      return false;
    }
    // Space はトップレベルで開かれることがあるので、公開ドメイン以外では
    // 無効にする。
    var hosts = config.allowedHosts;
    if (hosts && hosts.length) {
      var host = (window.location.hostname || "").toLowerCase();
      var allowed = hosts.some(function (h) {
        return String(h).toLowerCase() === host;
      });
      if (!allowed) return false;
    }
    return true;
  }

  var api = {
    enabled: computeEnabled(),
    session: null,      // { method: "nip07" | "nosskey", pubkey, npubShort }
    highScore: undefined, // undefined: 未取得 / null: 記録なし（旧バージョン含む） / object: 記録
    highScoreError: false,
    highScoreOutdated: false, // 旧バージョンの記録だけがあるとき true
    busy: null,         // 進行中ラベル（例: "ログイン中…"）
    status: null,       // { text, kind: "info"|"success"|"error", link?: {href,label} }
    onChange: null,     // ゲーム側が再描画用に差し込む
    login: login,
    logout: logout,
    refetchHighScore: refetchHighScore,
    saveHighScore: saveHighScore,
    postScore: postScore,
    isHighScore: isHighScore,
    fetchRanking: fetchRanking,
    setGameVersion: setGameVersion,
    formatPlayTime: formatPlayTime,
    hasExtension: function () { return !!window.nostr; }
  };
  window.TentsucleNostr = api;
  if (!api.enabled) return;

  var gameVersion = null;   // 現行バージョン（ゲーム側が setGameVersion で渡す）
  var signer = null;        // { getPublicKey, signEvent, getRelays? }
  var relays = null;        // { read: [...], write: [...] } ログイン時に解決
  var nosskeyClient = null; // 一度作ったらページが生きている間ずっと保持する

  function notify() {
    if (typeof api.onChange === "function") api.onChange();
  }
  function setStatus(text, kind, link) {
    api.status = text ? { text: text, kind: kind || "info", link: link || null } : null;
  }

  /* ---------- 小物 ---------- */

  function formatPlayTime(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    if (h > 0) return h + "時間" + m + "分" + s + "秒";
    if (m > 0) return m + "分" + s + "秒";
    return s + "秒";
  }

  // npub 表示用の bech32 エンコード（NIP-19）
  function npubOf(hex) {
    var CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    var bytes = [];
    for (var i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
    // 8bit -> 5bit
    var acc = 0, bits = 0, data = [];
    bytes.forEach(function (b) {
      acc = (acc << 8) | b;
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        data.push((acc >> bits) & 31);
      }
    });
    if (bits > 0) data.push((acc << (5 - bits)) & 31);
    function polymod(values) {
      var chk = 1;
      var gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
      values.forEach(function (v) {
        var top = chk >> 25;
        chk = ((chk & 0x1ffffff) << 5) ^ v;
        for (var j = 0; j < 5; j++) if ((top >> j) & 1) chk ^= gen[j];
      });
      return chk;
    }
    var hrp = "npub";
    var hrpExpand = [];
    for (var k = 0; k < hrp.length; k++) hrpExpand.push(hrp.charCodeAt(k) >> 5);
    hrpExpand.push(0);
    for (k = 0; k < hrp.length; k++) hrpExpand.push(hrp.charCodeAt(k) & 31);
    var pm = polymod(hrpExpand.concat(data).concat([0, 0, 0, 0, 0, 0])) ^ 1;
    var checksum = [];
    for (k = 0; k < 6; k++) checksum.push((pm >> (5 * (5 - k))) & 31);
    return hrp + "1" + data.concat(checksum).map(function (d) { return CHARSET[d]; }).join("");
  }

  // イベント id が内容のハッシュと合うか確認する（リレーの偽装対策）。
  // SubtleCrypto が無い環境では確認を省略する。
  function verifyEventId(event) {
    if (!window.crypto || !crypto.subtle || !window.TextEncoder) {
      return Promise.resolve(true);
    }
    var serialized = JSON.stringify([
      0, event.pubkey, event.created_at, event.kind, event.tags, event.content
    ]);
    return crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(serialized))
      .then(function (buf) {
        var hex = Array.prototype.map
          .call(new Uint8Array(buf), function (b) {
            return ("0" + b.toString(16)).slice(-2);
          })
          .join("");
        return hex === event.id;
      })
      .catch(function () { return true; });
  }

  /* ---------- リレー通信（最小限の WebSocket クライアント） ---------- */

  function normalizeRelayUrl(url) {
    if (typeof url !== "string") return null;
    var u = url.trim();
    if (!/^wss?:\/\//i.test(u)) return null;
    return u.replace(/\/+$/, "");
  }
  function dedupeUrls(urls, cap) {
    var seen = {};
    var out = [];
    (urls || []).forEach(function (u) {
      var n = normalizeRelayUrl(u);
      if (n && !seen[n]) {
        seen[n] = true;
        out.push(n);
      }
    });
    return cap ? out.slice(0, cap) : out;
  }

  // 複数リレーへ REQ を送り、イベントを集める。全リレーの応答は待たない:
  // 最初の EOSE から少し待って締めるか、全体のタイムアウトで締める。
  // 戻り値は { events, responded }。responded は EOSE かイベントを返した
  // リレー数で、0 なら「記録なし」ではなく「取得失敗」と区別できる。
  function queryRelays(urls, filter, options) {
    options = options || {};
    return new Promise(function (resolve) {
      var targets = dedupeUrls(urls, 12);
      if (targets.length === 0) { resolve({ events: [], responded: 0 }); return; }
      var subId = "tentsucle-" + Math.random().toString(36).slice(2, 10);
      var events = [];
      var seenIds = {};
      var respondedUrls = {};
      var remaining = targets.length;
      var finished = false;
      var sockets = [];
      var graceTimer = null;
      var hardTimer = setTimeout(finish, options.timeoutMs || 4500);

      function finish() {
        if (finished) return;
        finished = true;
        clearTimeout(hardTimer);
        if (graceTimer) clearTimeout(graceTimer);
        sockets.forEach(function (ws) {
          try { ws.send(JSON.stringify(["CLOSE", subId])); } catch (e) { /* ignore */ }
          try { ws.close(); } catch (e) { /* ignore */ }
        });
        resolve({
          events: events,
          responded: Object.keys(respondedUrls).length
        });
      }
      function oneDone() {
        remaining--;
        if (remaining <= 0) finish();
      }
      function onEose() {
        if (!graceTimer) graceTimer = setTimeout(finish, options.graceMs || 700);
        oneDone();
      }

      targets.forEach(function (url) {
        var ws;
        try {
          ws = new WebSocket(url);
        } catch (e) {
          oneDone();
          return;
        }
        sockets.push(ws);
        var done = false;
        function markDone(eose) {
          if (done) return;
          done = true;
          if (eose) onEose(); else oneDone();
        }
        ws.onopen = function () {
          try { ws.send(JSON.stringify(["REQ", subId, filter])); }
          catch (e) { markDone(false); }
        };
        ws.onmessage = function (msg) {
          var data;
          try { data = JSON.parse(msg.data); } catch (e) { return; }
          if (!Array.isArray(data)) return;
          if (data[0] === "EVENT" && data[1] === subId && data[2] && data[2].id) {
            respondedUrls[url] = true;
            if (!seenIds[data[2].id]) {
              seenIds[data[2].id] = true;
              events.push(data[2]);
            }
          } else if ((data[0] === "EOSE" || data[0] === "CLOSED") && data[1] === subId) {
            if (data[0] === "EOSE") respondedUrls[url] = true;
            markDone(data[0] === "EOSE");
          }
        };
        ws.onerror = function () { markDone(false); };
        ws.onclose = function () { markDone(false); };
      });
    });
  }

  // 署名済みイベントを複数リレーへ送る。1件でも OK が返れば成功。
  function publishToRelays(urls, event) {
    return new Promise(function (resolve, reject) {
      var targets = dedupeUrls(urls, 12);
      if (targets.length === 0) {
        reject(new Error("送信先リレーがありません"));
        return;
      }
      var remaining = targets.length;
      var accepted = 0;
      var finished = false;
      var sockets = [];
      var graceTimer = null;
      var hardTimer = setTimeout(finish, 7000);

      function finish() {
        if (finished) return;
        finished = true;
        clearTimeout(hardTimer);
        if (graceTimer) clearTimeout(graceTimer);
        sockets.forEach(function (ws) {
          try { ws.close(); } catch (e) { /* ignore */ }
        });
        if (accepted > 0) resolve({ accepted: accepted });
        else reject(new Error("どのリレーからも受け付けられませんでした"));
      }
      function oneDone() {
        remaining--;
        if (remaining <= 0) finish();
      }

      targets.forEach(function (url) {
        var ws;
        try {
          ws = new WebSocket(url);
        } catch (e) {
          oneDone();
          return;
        }
        sockets.push(ws);
        var done = false;
        function markDone() {
          if (done) return;
          done = true;
          oneDone();
        }
        ws.onopen = function () {
          try { ws.send(JSON.stringify(["EVENT", event])); }
          catch (e) { markDone(); }
        };
        ws.onmessage = function (msg) {
          var data;
          try { data = JSON.parse(msg.data); } catch (e) { return; }
          if (Array.isArray(data) && data[0] === "OK" && data[1] === event.id) {
            if (data[2] === true) {
              accepted++;
              // 他のリレーにも届くよう少しだけ待ってから締める
              if (!graceTimer) graceTimer = setTimeout(finish, 400);
            }
            markDone();
          }
        };
        ws.onerror = markDone;
        ws.onclose = markDone;
      });
    });
  }

  /* ---------- リレー解決: kind:10002 → getRelays() → デフォルト ---------- */

  function relaysFromKind10002(event) {
    var read = [];
    var write = [];
    (event.tags || []).forEach(function (tag) {
      if (!Array.isArray(tag) || tag[0] !== "r") return;
      var url = normalizeRelayUrl(tag[1]);
      if (!url) return;
      if (tag[2] === "read") read.push(url);
      else if (tag[2] === "write") write.push(url);
      else { read.push(url); write.push(url); }
    });
    return { read: dedupeUrls(read, 10), write: dedupeUrls(write, 10) };
  }

  function relaysFromMap(map) {
    var read = [];
    var write = [];
    Object.keys(map || {}).forEach(function (url) {
      var flags = map[url] || {};
      if (flags.read) read.push(url);
      if (flags.write) write.push(url);
    });
    return { read: dedupeUrls(read, 10), write: dedupeUrls(write, 10) };
  }

  function usableRelays(set) {
    return set && (set.read.length > 0 || set.write.length > 0);
  }
  function fillMissing(set) {
    // 片方だけ指定されている場合は、もう片方も同じ集合で補う
    if (set.read.length === 0) set.read = set.write.slice();
    if (set.write.length === 0) set.write = set.read.slice();
    return set;
  }

  function resolveRelays(pubkey) {
    // まずデフォルトリレーに kind:10002 を聞く
    return queryRelays(config.relays, {
      kinds: [10002],
      authors: [pubkey],
      limit: 1
    }).then(function (result) {
      var mine = result.events.filter(function (e) {
        return e.kind === 10002 && e.pubkey === pubkey;
      });
      mine.sort(function (a, b) { return b.created_at - a.created_at; });
      if (mine.length > 0) {
        var set = relaysFromKind10002(mine[0]);
        if (usableRelays(set)) return fillMissing(set);
      }
      // kind:10002 が使えなければ署名手段に聞く（失敗したらデフォルト）
      if (signer && typeof signer.getRelays === "function") {
        return Promise.resolve()
          .then(function () { return signer.getRelays(); })
          .then(function (map) {
            var fromSigner = relaysFromMap(map);
            if (usableRelays(fromSigner)) return fillMissing(fromSigner);
            throw new Error("empty");
          })
          .catch(function () {
            return { read: dedupeUrls(config.relays), write: dedupeUrls(config.relays) };
          });
      }
      return { read: dedupeUrls(config.relays), write: dedupeUrls(config.relays) };
    });
  }

  /* ---------- ハイスコア（kind:30078） ---------- */

  function setGameVersion(version) {
    gameVersion = typeof version === "string" && version ? version : null;
  }
  // 現行バージョンの記録かどうか。バージョンが渡されていないときは
  // 絞り込まない（旧 index.html と組み合わさった場合の互換用）。
  function isCurrentVersion(data) {
    return !gameVersion || (data && data.version === gameVersion);
  }

  function fetchHighScore() {
    // 読み取りは解決済みリレーにデフォルトも足して取りこぼしを減らす
    var urls = dedupeUrls(relays.read.concat(config.relays), 12);
    return queryRelays(urls, {
      kinds: [30078],
      authors: [api.session.pubkey],
      "#d": [config.highScoreDTag],
      // limit: 1 だと古い記録しか返さないリレーで最新を取り違えるので、
      // 少し多めに集めてこちらで最新を選ぶ
      limit: 20
    }).then(function (result) {
      if (result.responded === 0) {
        throw new Error("リレーから応答がありませんでした");
      }
      var mine = result.events.filter(function (e) {
        return e.kind === 30078 && e.pubkey === api.session.pubkey &&
          (e.tags || []).some(function (t) {
            return Array.isArray(t) && t[0] === "d" && t[1] === config.highScoreDTag;
          });
      });
      mine.sort(function (a, b) { return b.created_at - a.created_at; });
      if (mine.length === 0) return null;
      return verifyEventId(mine[0]).then(function (ok) {
        if (!ok) return null;
        var data;
        try { data = JSON.parse(mine[0].content); } catch (e) { return null; }
        if (!data || typeof data.score !== "number") return null;
        if (!isCurrentVersion(data)) {
          // 旧バージョンの記録は現行のハイスコアとしては扱わない。
          // 次に記録すれば同じ d タグで上書きされる。
          api.highScoreOutdated = true;
          return null;
        }
        return data;
      });
    });
  }

  function refreshHighScore() {
    api.highScoreError = false;
    api.highScoreOutdated = false;
    return fetchHighScore()
      .then(function (data) {
        api.highScore = data;
      })
      .catch(function () {
        api.highScore = undefined;
        api.highScoreError = true;
      });
  }

  // true: ハイスコア更新 / false: 違う / null: まだ分からない（未ログイン・未取得）
  function isHighScore(score) {
    if (!api.session || api.highScore === undefined) return null;
    if (!(score > 0)) return false;
    if (api.highScore === null) return true;
    return score > api.highScore.score;
  }


  /* ---------- ランキング（kind:30078 の収集 + kind:0） ---------- */

  function isHexPubkey(pubkey) {
    return typeof pubkey === "string" && /^[0-9a-f]{64}$/i.test(pubkey);
  }
  function hasHighScoreDTag(event) {
    return (event.tags || []).some(function (t) {
      return Array.isArray(t) && t[0] === "d" && t[1] === config.highScoreDTag;
    });
  }
  // pubkey ごとに最新1件だけ残す（kind:30078 / kind:0 はどちらも
  // 置き換え可能なイベントなので、古いものは superseded として捨てる。
  // 最新が旧バージョンや壊れた内容なら、その人は載らない）。
  function latestByPubkey(events) {
    var byPubkey = {};
    events.forEach(function (event) {
      var pubkey = event.pubkey.toLowerCase();
      var current = byPubkey[pubkey];
      if (!current || event.created_at > current.created_at ||
          (event.created_at === current.created_at && event.id > current.id)) {
        byPubkey[pubkey] = event;
      }
    });
    return byPubkey;
  }
  function saneCount(value, max) {
    return typeof value === "number" && isFinite(value) &&
      value >= 0 && value <= max ? Math.floor(value) : null;
  }
  // ランキングに載せる記録として妥当か確かめて、表示用の形にする。
  // スコアは自己申告なので偽造自体は防げないが、壊れた値や
  // 旧バージョン、別ゲームの記録はここで落とす。
  function parseRankingRecord(event) {
    var data;
    try { data = JSON.parse(event.content); } catch (e) { return null; }
    if (!data || typeof data !== "object") return null;
    if (data.game !== undefined && data.game !== "tentsucle") return null;
    if (!isCurrentVersion(data)) return null;
    var score = saneCount(data.score, 10000000);
    if (score === null || score <= 0) return null;
    return {
      pubkey: event.pubkey.toLowerCase(),
      score: score,
      pairs: saneCount(data.pairs, 1000000),
      maxChain: saneCount(data.maxChain, 100000),
      level: saneCount(data.level, 100000),
      playTimeSec: saneCount(data.playTimeSec, 100000000),
      achievedAt: typeof data.achievedAt === "string" ? data.achievedAt : null,
      version: typeof data.version === "string" ? data.version : null,
      createdAt: event.created_at,
      name: null,
      picture: null,
      event: event
    };
  }

  // 上位ユーザーの kind:0 を取得して名前とアイコンを付ける。
  // 取れなくてもランキング自体は表示できる（npub 短縮表示に落とす）ので、
  // ここでの失敗は握りつぶす。
  function attachProfiles(entries) {
    if (entries.length === 0) return Promise.resolve(entries);
    var wanted = {};
    entries.forEach(function (entry) { wanted[entry.pubkey] = entry; });
    return queryRelays(config.relays, {
      kinds: [0],
      authors: entries.map(function (entry) { return entry.pubkey; })
    }, { graceMs: 900, timeoutMs: 5000 }).then(function (result) {
      var profiles = result.events.filter(function (e) {
        return e.kind === 0 && isHexPubkey(e.pubkey) &&
          wanted[e.pubkey.toLowerCase()];
      });
      var latest = latestByPubkey(profiles);
      return Promise.all(Object.keys(latest).map(function (pubkey) {
        var event = latest[pubkey];
        return verifyEventId(event).then(function (ok) {
          if (!ok) return;
          var data;
          try { data = JSON.parse(event.content); } catch (e) { return; }
          if (!data || typeof data !== "object") return;
          var entry = wanted[pubkey];
          var name = typeof data.display_name === "string" && data.display_name.trim()
            ? data.display_name
            : (typeof data.name === "string" ? data.name : "");
          name = name.trim().slice(0, 50);
          if (name) entry.name = name;
          if (typeof data.picture === "string" &&
              /^https:\/\//i.test(data.picture) && data.picture.length < 500) {
            entry.picture = data.picture;
          }
        });
      })).then(function () { return entries; });
    }).catch(function () { return entries; });
  }

  // デフォルトリレー群から全員のハイスコアを集めてランキングにする。
  // ログイン不要。戻り値はスコア降順の配列で、各要素は
  // { pubkey, npubShort, name, picture, score, pairs, maxChain, level,
  //   playTimeSec, achievedAt, version, createdAt }。
  // どのリレーからも応答がなければ reject する（「記録なし」と区別する）。
  function fetchRanking() {
    return queryRelays(config.relays, {
      kinds: [30078],
      "#d": [config.highScoreDTag],
      limit: 500
    }, { graceMs: 1200, timeoutMs: 6000 }).then(function (result) {
      if (result.responded === 0) {
        throw new Error("リレーから応答がありませんでした");
      }
      var candidates = result.events.filter(function (e) {
        return e.kind === 30078 && isHexPubkey(e.pubkey) && hasHighScoreDTag(e);
      });
      var latest = latestByPubkey(candidates);
      var entries = [];
      Object.keys(latest).forEach(function (pubkey) {
        var entry = parseRankingRecord(latest[pubkey]);
        if (entry) entries.push(entry);
      });
      // リレーが他人の pubkey を騙って偽のスコアを返していないか、
      // イベント id が内容のハッシュと合うものだけ残す。
      return Promise.all(entries.map(function (entry) {
        return verifyEventId(entry.event).then(function (ok) {
          return ok ? entry : null;
        });
      })).then(function (verified) {
        entries = verified.filter(function (entry) { return !!entry; });
        entries.sort(function (a, b) {
          if (b.score !== a.score) return b.score - a.score;
          return a.createdAt - b.createdAt; // 同点は先に達成した方を上に
        });
        var limit = saneCount(config.rankingLimit, 100) || 10;
        entries = entries.slice(0, limit);
        return attachProfiles(entries).then(function () {
          return entries.map(function (entry) {
            var npub = npubOf(entry.pubkey);
            return {
              pubkey: entry.pubkey,
              npubShort: npub.slice(0, 12) + "…" + npub.slice(-4),
              name: entry.name,
              picture: entry.picture,
              score: entry.score,
              pairs: entry.pairs,
              maxChain: entry.maxChain,
              level: entry.level,
              playTimeSec: entry.playTimeSec,
              achievedAt: entry.achievedAt,
              version: entry.version,
              createdAt: entry.createdAt
            };
          });
        });
      });
    });
  }

  /* ---------- 署名手段 ---------- */

  function nip07Signer() {
    if (!window.nostr) return null;
    return {
      getPublicKey: function () { return window.nostr.getPublicKey(); },
      signEvent: function (event) { return window.nostr.signEvent(event); },
      getRelays: typeof window.nostr.getRelays === "function"
        ? function () { return window.nostr.getRelays(); }
        : null
    };
  }

  /*
   * Nosskey iframe クライアント（nosskey-iframe プロトコル互換の最小実装）。
   * iframe は初回のログイン操作時に作り、以後ページが生きている間は
   * 作り直さない（Storage Access の許可を保つため）。
   */
  function getNosskeyClient() {
    if (nosskeyClient) return nosskeyClient.promise;

    var dark = window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    var url;
    try {
      var u = new URL(config.nosskeyUrl);
      u.searchParams.set("embedded", "1");
      u.searchParams.set("theme", dark ? "purple-dark" : "purple-light");
      u.searchParams.set("lang", "ja");
      url = u.toString();
    } catch (e) {
      url = config.nosskeyUrl;
    }
    var origin = new URL(url).origin;

    var overlay = document.createElement("div");
    overlay.className = "nosskey-overlay";
    overlay.setAttribute("aria-hidden", "true");

    var iframe = document.createElement("iframe");
    iframe.src = url;
    iframe.title = "Nosskey";
    iframe.setAttribute(
      "allow",
      "publickey-credentials-get; publickey-credentials-create"
    );
    iframe.style.display = "none";
    // テーマに合わせた背景（承認ダイアログ表示時の白フラッシュ対策）
    iframe.style.background = dark ? "#131318" : "#ffffff";
    overlay.appendChild(iframe);
    document.body.appendChild(overlay);

    var pending = {};
    var readyResolve = null;
    var readyPromise = new Promise(function (resolve) { readyResolve = resolve; });
    var isReady = false;

    function applyVisibility(visible) {
      iframe.style.display = visible ? "block" : "none";
      overlay.classList.toggle("visible", !!visible);
      if (visible) overlay.removeAttribute("aria-hidden");
      else overlay.setAttribute("aria-hidden", "true");
    }

    window.addEventListener("message", function (event) {
      if (event.source !== iframe.contentWindow) return;
      if (event.origin && event.origin !== origin) return;
      var data = event.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "nosskey:ready") {
        if (!isReady) {
          isReady = true;
          readyResolve();
        }
      } else if (data.type === "nosskey:visibility") {
        applyVisibility(data.visible === true);
      } else if (data.type === "nosskey:response" && typeof data.id === "string") {
        var entry = pending[data.id];
        if (!entry) return;
        delete pending[data.id];
        clearTimeout(entry.timer);
        if (data.error) {
          var err = new Error(data.error.message || "Nosskey エラー");
          err.code = data.error.code;
          entry.reject(err);
        } else {
          entry.resolve(data.result);
        }
      }
    });

    function request(method, params) {
      return readyPromise.then(function () {
        return new Promise(function (resolve, reject) {
          var id = window.crypto && crypto.randomUUID
            ? crypto.randomUUID()
            : "tentsucle-" + Date.now().toString(36) + "-" +
              Math.random().toString(36).slice(2, 10);
          var timer = setTimeout(function () {
            delete pending[id];
            var err = new Error("Nosskey の応答がタイムアウトしました");
            err.code = "TIMEOUT";
            reject(err);
          }, 60000);
          pending[id] = { resolve: resolve, reject: reject, timer: timer };
          var message = { type: "nosskey:request", id: id, method: method };
          if (params) message.params = params;
          iframe.contentWindow.postMessage(message, origin);
        });
      });
    }

    var client = {
      getPublicKey: function () { return request("getPublicKey"); },
      getRelays: function () { return request("getRelays"); },
      signEvent: function (event) {
        return request("signEvent", { event: event });
      }
    };

    // ready() には公式クライアント同様タイムアウトが無いので、ここで付ける
    var promise = Promise.race([
      readyPromise.then(function () { return client; }),
      new Promise(function (_, reject) {
        setTimeout(function () {
          reject(new Error("Nosskey を読み込めませんでした"));
        }, 15000);
      })
    ]).catch(function (err) {
      // 読み込めなかった場合だけ片付けて、次回クリックで再試行できるようにする
      nosskeyClient = null;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      throw err;
    });

    nosskeyClient = { promise: promise };
    return promise;
  }

  function describeError(err) {
    if (err && err.code === "NO_KEY") {
      return {
        text: "Nosskey のパスキーが見つかりません。nosskey.app で作成してから、もう一度試してね。",
        link: { href: "https://nosskey.app", label: "nosskey.app を開く" }
      };
    }
    if (err && err.code === "USER_REJECTED") {
      return { text: "リクエストが拒否されました。" };
    }
    if (err && err.code === "RATE_LIMITED") {
      return { text: "失敗が続いたので少し待ってから試してね。" };
    }
    if (err && err.code === "TIMEOUT") {
      return { text: "タイムアウトしました。ダイアログが開いたままなら閉じて、もう一度試してね。" };
    }
    var message = err && err.message ? String(err.message) : String(err);
    return { text: message };
  }

  /* ---------- ログイン / ログアウト ---------- */

  function login(method) {
    if (api.busy) return Promise.resolve();
    api.busy = "ログイン中…";
    setStatus(null);
    notify();

    var signerPromise;
    if (method === "nosskey") {
      signerPromise = getNosskeyClient();
    } else {
      var s = nip07Signer();
      signerPromise = s
        ? Promise.resolve(s)
        : Promise.reject(new Error(
            "NIP-07 拡張機能が見つかりません。拡張機能を入れるか、Nosskey でログインしてね。"
          ));
    }

    return signerPromise
      .then(function (resolvedSigner) {
        signer = resolvedSigner;
        return signer.getPublicKey();
      })
      .then(function (pubkey) {
        if (typeof pubkey !== "string" || !/^[0-9a-f]{64}$/i.test(pubkey)) {
          throw new Error("公開鍵を取得できませんでした");
        }
        pubkey = pubkey.toLowerCase();
        var npub = npubOf(pubkey);
        api.session = {
          method: method,
          pubkey: pubkey,
          npub: npub,
          npubShort: npub.slice(0, 12) + "…" + npub.slice(-4)
        };
        api.highScore = undefined;
        api.highScoreError = false;
        api.highScoreOutdated = false;
        api.busy = "リレーを確認中…";
        notify();
        return resolveRelays(pubkey);
      })
      .then(function (resolved) {
        relays = resolved;
        api.busy = "ハイスコアを取得中…";
        notify();
        return refreshHighScore();
      })
      .then(function () {
        if (api.highScoreError) {
          setStatus("ログインしたよ。でもハイスコアを取得できなかった。", "error");
        } else if (api.highScore) {
          setStatus("ログインしたよ。", "success");
        } else {
          setStatus("ログインしたよ。ハイスコアはまだ記録されていないよ。", "success");
        }
      })
      .catch(function (err) {
        signer = null;
        api.session = null;
        relays = null;
        var described = describeError(err);
        setStatus(described.text, "error", described.link);
      })
      .then(function () {
        api.busy = null;
        notify();
      });
  }

  function logout(force) {
    if (api.busy && !force) return;
    // Nosskey の iframe は残す（作り直すと許可プロンプトが繰り返されるため）
    signer = null;
    api.session = null;
    relays = null;
    api.highScore = undefined;
    api.highScoreError = false;
    api.highScoreOutdated = false;
    setStatus(null);
    notify();
  }

  function refetchHighScore() {
    if (api.busy || !api.session) return Promise.resolve();
    api.busy = "ハイスコアを取得中…";
    notify();
    return resolveRelays(api.session.pubkey)
      .then(function (resolved) {
        relays = resolved;
        return refreshHighScore();
      })
      .then(function () {
        if (api.highScoreError) {
          setStatus("ハイスコアを取得できなかった。", "error");
        } else {
          setStatus(null);
        }
      })
      .catch(function (err) {
        var described = describeError(err);
        setStatus(described.text, "error", described.link);
      })
      .then(function () {
        api.busy = null;
        notify();
      });
  }

  /* ---------- 署名して送信 ---------- */

  function signAndPublish(unsigned) {
    // pubkey / id / sig は渡さない（署名手段側に付けてもらう）
    var event = {
      kind: unsigned.kind,
      created_at: Math.floor(Date.now() / 1000),
      tags: unsigned.tags,
      content: unsigned.content
    };
    return signer.signEvent(event).then(function (signed) {
      if (!signed || signed.pubkey !== api.session.pubkey) {
        // アカウントが切り替わっていたら、そのイベントは捨てて再ログインを促す
        logout(true);
        throw new Error("アカウントが切り替わっているみたい。再ログインしてね。");
      }
      return publishToRelays(relays.write, signed);
    });
  }

  function saveHighScore(result) {
    if (api.busy || !api.session) return Promise.resolve(false);
    api.busy = "ハイスコアを記録中…";
    setStatus(null);
    notify();
    var record = {
      game: "tentsucle",
      score: result.score,
      pairs: result.pairs,
      maxChain: result.maxChain,
      level: result.level,
      playTimeSec: result.playTimeSec,
      achievedAt: new Date().toISOString(),
      version: result.version
    };
    return signAndPublish({
      kind: 30078,
      tags: [
        ["d", config.highScoreDTag],
        ["alt", "テンつくるのハイスコア"]
      ],
      content: JSON.stringify(record)
    })
      .then(function () {
        api.highScore = record;
        api.highScoreError = false;
        api.highScoreOutdated = false;
        setStatus("ハイスコアを記録したよ。", "success");
        return true;
      })
      .catch(function (err) {
        var described = describeError(err);
        setStatus("記録できなかった。" + described.text, "error", described.link);
        return false;
      })
      .then(function (ok) {
        api.busy = null;
        notify();
        return ok;
      });
  }

  function postScore(result, isHigh) {
    if (api.busy || !api.session) return Promise.resolve(false);
    api.busy = "スコアを投稿中…";
    setStatus(null);
    notify();
    var firstLine = isHigh
      ? "テンつくるでハイスコア、" + result.score.toLocaleString("ja-JP") + "点を記録しました！"
      : "テンつくるで" + result.score.toLocaleString("ja-JP") + "点を記録しました！";
    var content = [
      firstLine,
      "消したペア数：" + result.pairs,
      "最大連鎖数：" + result.maxChain,
      "到達レベル：" + result.level,
      "プレイ時間：" + formatPlayTime(result.playTimeSec),
      config.siteUrl,
      "#" + config.hashtag
    ].join("\n");
    return signAndPublish({
      kind: 1,
      tags: [
        ["t", config.hashtag],
        ["r", config.siteUrl]
      ],
      content: content
    })
      .then(function () {
        setStatus("スコアを投稿したよ。", "success");
        return true;
      })
      .catch(function (err) {
        var described = describeError(err);
        setStatus("投稿できなかった。" + described.text, "error", described.link);
        return false;
      })
      .then(function (ok) {
        api.busy = null;
        notify();
        return ok;
      });
  }
})();
