// Synth Anatomy — 「Claude に聞く」の画面側の純粋ロジック（DOM にも通信にも触らない）。
//
// 役目は3つ。
//   1. 今の画面の状態（クエスト・手順・ノブの値）を、Claude に渡す文章にする
//   2. 中継（/api/ask。functions/_lib/ask-relay.js）の応答を読む
//   3. 利用者に見せる短い文を決める
//
// 送るのは「今画面に出ているもの」と「自分の音」だけ。再現クエストのお手本の値・まだ開いていないヒント・
// クリア前の種明かしは送らない（Claude が知らなければ、答えを言ってしまうことも無い）。
// content-params.js・mod-engine.js・describe-engine.js・quest-engine.js のあとに読み込む。

// 中継と同じ上限（test/ask-engine.test.mjs が、中継の値と一致することを確かめる）
var ASK_Q_MAX = 200;       // 質問の文字数
var ASK_Q_BYTES = 600;     // 質問のバイト数
var ASK_CTX_BYTES = 2400;  // 画面の状態のバイト数
var ASK_TEXT_MAX = 4000;   // 画面に出す答えの文字数（中継も出力の長さを止める。これは念のための上限）

// 利用者に見せる文。短く、何が起きたかと、次にできることだけを書く
var ASK_MESSAGES = {
  offline: 'オフラインです',
  unavailable: '今は使えません',
  busy: '混み合っています。少し待ってください',
  limit: '今日の分は終わりました',
  refusal: 'その質問には答えられません',
  too_long: '質問が長すぎます',
  empty: '答えを作れませんでした。もう一度送ってください',
  broken: '途中で切れました。もう一度送ってください',
};

function askByteLen(text) {
  return new TextEncoder().encode(String(text == null ? '' : text)).length;
}

// バイト数の上限に収める。切るときは文字の途中で切らず、切ったことが分かるよう「…」を付ける
function askClip(text, maxBytes) {
  const source = String(text == null ? '' : text);
  if (askByteLen(source) <= maxBytes) return source;
  const mark = '…';
  const room = maxBytes - askByteLen(mark);
  if (room < 0) return '';
  let out = '';
  let used = 0;
  for (const ch of source) {
    const size = askByteLen(ch);
    if (used + size > room) break;
    out += ch;
    used += size;
  }
  return out + mark;
}

// 送る前の質問の整え。空白と改行を1つにまとめ、上限の文字数・バイト数で切る（絵文字の途中では切らない）
function askCleanQuestion(text) {
  const chars = Array.from(String(text == null ? '' : text).replace(/\s+/g, ' ').trim()).slice(0, ASK_Q_MAX);
  while (chars.length && askByteLen(chars.join('')) > ASK_Q_BYTES) chars.pop();
  return chars.join('');
}

// ノブと設定の今の値を、ブロックごとの行にする。名前と値の書き方は画面と同じ（PARAMS と fmtValue）。
// つなぐ元・つなぎ先は画面に部品が無いので、LFO1 の行に「つなぎ先」として書く
function askPatchLines(patch, env2Visible, layersVisible, unisonVisible, oscBVisible) {
  const p = patch || {};
  const routes = modConnections(p);
  const legacy = routes.every((r) => r.slot === 'mod1');
  const blocks = [['oscA', 'OSC A'], ['oscB', 'OSC B'], ['filter', 'FILTER'], ['ampEnv', 'ENV1'], ['lfo1', 'LFO1'], ['env2', 'ENV2'], ['master', 'OUT']];
  const lines = [];
  for (const [block, label] of blocks) {
    if (block === 'oscB' && !oscBVisible) continue;
    const parts = PARAMS.filter((def) => def.block === block && def.id in p)
      .filter((def) => layersVisible || !OSC_LAYER_IDS.includes(def.id))
      .filter((def) => unisonVisible || !OSC_UNISON_IDS.includes(def.id))
      .map((def) => def.name + ' ' + fmtValue(def.id, p[def.id]));
    if (block === 'lfo1' && (legacy || modWiredDest(p))) {
      if ('mod1.amt' in p) parts.push('深さ ' + fmtValue('mod1.amt', p['mod1.amt']));
      const dest = modWiredDest(p);
      parts.push('つなぎ先 ' + (dest ? describeDestName(dest) : 'なし'));
    }
    if (MOD_SLOTS[block]) {
      const connections = routes.filter((r) => r.src === block);
      if (block === 'env2' && !connections.length) {
        if (!env2Visible) continue;
        parts.push('つなぎ先 なし');
      }
      for (const r of connections) {
        if (r.slot === 'mod1') continue;
        parts.push('つなぎ先 ' + describeDestName(r.dst), '深さ ' + fmtValue(r.slot + '.amt', r.amt));
      }
    }
    if (parts.length) lines.push(label + ': ' + parts.join('、'));
  }
  return lines;
}

// 今の画面の状態を、Claude に渡す文章にする。
//
// state（app.js が今の画面から組み立てる）:
//   label / title / kindLabel  地図の番号（2-1）・題名・種類（実験 / レシピ / 再現）
//   quest      挑戦中のクエスト（content-quests.js の1件）
//   recipe     再現クエストの課題（content-recipes.js の1件。実験・レシピでは null）
//   session    実験・レシピの進行（{ stepIdx, events }）
//   task       帯に出ている「課題の1行」（実験・レシピ。app.js が、画面に出ている文字を読んで渡す）
//   chips      帯に出ている札の文字の配列（同上。「カットオフ 1kHz（まだ）」など）
//   lastStep   直前に終えた手順（その説明が画面に出ている）
//   hideNote   説明の文（直前に分かったこと・導入）を、画面が出していないとき true
//   hints      開いたヒント（[{ label, text }]）
//   mismatch   答え合わせで出たズレ（ブロックの呼び名の配列。まだなら null）
//   done       クリアしたか
//   patch      自分の音（お手本の試聴中・見本の最中でも、自分の設定のほう）
//
// ここで読むのは、上のうち「画面に出ているもの」だけ。
// recipe.target（お手本の値）・recipe.approach / blockHints（まだ開いていないヒント）・
// 先の手順・今の手順を終えたあとに出る説明は読まない。クリア後の一言は、クリアしたあとだけ。
// 今の手順の指示文（step.say）と札も、ここでは手順のデータから作らない（数値を伏せて見せている手順では、
// データには数値が入っている）。帯に出ている文字（task / chips）だけを使う。
// 再現のねらい（recipe.goal）は、帯の「お手本」の行に出ているので送る。実在の音の札は、題名の横にいつも出ているので送る。
// その音の事実は、再現ではクリアしたあとだけ（答えの手がかりになる。決まりは quest-engine.js の questShowsFact）。
// 長い説明は最後に置き、上限を超えるときはそこから切る（ノブの状態は残す）
function askContextText(state) {
  if (!state || !state.quest) return '';
  const q = state.quest;
  const head = [];
  const tail = [];
  head.push('クエスト: ' + [state.label, state.title].filter(Boolean).join(' ')
    + (state.kindLabel ? '（' + state.kindLabel + '）' : ''));
  // どこで使われている音か（実験・レシピはクエスト自身、再現は元の課題に書いてある）
  const used = questUsedIn(q, state.recipe ? [state.recipe] : []);
  if (used) head.push('実在の音: ' + used.tag);
  if (state.done) {
    head.push('状態: クリア');
    const insight = (state.recipe || q).insight;
    if (insight) tail.push('クリア後の一言: ' + insight);
  } else if (state.recipe || q.kind === 'challenge') {
    head.push('やること: お手本を耳で聴いて、同じ音を作る');
    if (state.recipe && state.recipe.goal) head.push('お手本: ' + state.recipe.goal);
    if (state.mismatch && state.mismatch.length) {
      head.push('答え合わせ: ズレ ' + state.mismatch.length + '（' + state.mismatch.join('・') + '）');
    }
  } else {
    if (state.task) head.push('今の手順: ' + state.task);
    if (state.chips && state.chips.length) head.push('札: ' + state.chips.join('／'));
    if (!state.hideNote) {
      if (state.lastStep && state.lastStep.learned) tail.push('直前に分かったこと: ' + state.lastStep.learned);
      else if (q.intro) tail.push('導入: ' + q.intro);
    }
  }
  if (used && used.fact && questShowsFact(q, !!state.done)) tail.push('その音が使われている所: ' + used.fact);
  for (const hint of state.hints || []) tail.push('開いたヒント: ' + hint.label + ' ' + hint.text);
  return askClip(head.concat(askPatchLines(state.patch, state.env2Visible, state.layersVisible, state.unisonVisible, state.oscBVisible), tail).join('\n'), ASK_CTX_BYTES);
}

// 入力欄の例。Claude へ送られることが分かるようにし、今の手順で触るノブの名前を例に使う
function askPlaceholder(state) {
  let name = 'LFO';
  const q = state && state.quest;
  const step = q && !state.recipe && !state.done && state.session && q.steps && q.steps[state.session.stepIdx];
  if (step) {
    const chips = questStepChips(step, state.patch || {}, {});
    const knob = chips.find((c) => c.type === 'param');
    if (knob) name = paramById(knob.id).name;
    else if (chips.some((c) => c.type === 'wire' && c.text.startsWith('ENV2') && !c.kept)) name = 'ENV2';
  }
  return 'Claude に質問（例: ' + name + 'とは？）';
}

// ---------- 中継の応答を読む ----------

// 中継の短い応答（JSON）を読む。中継の目印（ask: 1）が無いものは、中継の応答として扱わない。
// 関数が載っていない公開先は、どの住所にも 200 でトップページ（HTML）を返す。
// 手元の確認用サーバー（python3 -m http.server）は 404 や 501 を返す。どれも「使えない」に落とす
function askReadReply(contentType, bodyText) {
  if (typeof contentType !== 'string' || !/^application\/json\b/i.test(contentType.trim())) return null;
  let data;
  try {
    data = JSON.parse(bodyText);
  } catch (e) {
    return null;
  }
  return data && typeof data === 'object' && !Array.isArray(data) && data.ask === 1 ? data : null;
}

// 中継が返す種類を、画面で使う種類にまとめる（知らない種類は「使えない」）
function askErrorKind(code) {
  if (code === 'limit_day' || code === 'limit_person') return 'limit';
  return Object.prototype.hasOwnProperty.call(ASK_MESSAGES, code) ? code : 'unavailable';
}

// 使えるかどうかの確認（GET）の結果: 'ready' | 'limit' | 'unavailable'
function askStatusOf(status, contentType, bodyText) {
  const data = askReadReply(contentType, bodyText);
  if (!data) return 'unavailable';
  if (status === 200 && data.ok === true) return 'ready';
  return askErrorKind(data.error) === 'limit' ? 'limit' : 'unavailable';
}

// 質問（POST）の応答が、答えの流れかどうか
function askIsStream(status, contentType) {
  return status === 200 && typeof contentType === 'string' && /^application\/x-ndjson\b/i.test(contentType.trim());
}

// 流れにならなかった応答の理由: 'limit' | 'busy' | 'too_long' | 'unavailable'
function askPostFailure(status, contentType, bodyText) {
  const data = askReadReply(contentType, bodyText);
  if (!data) return 'unavailable';
  const kind = askErrorKind(data.error);
  return kind === 'limit' || kind === 'busy' || kind === 'too_long' ? kind : 'unavailable';
}

// 届いた文字列を、行（1行に1つの JSON）に分ける。行の途中で切れて届いた分は carry に残し、次の分とつなげる
function askFeed(carry, chunk) {
  const parts = (String(carry || '') + String(chunk || '')).split('\n');
  const rest = parts.pop();
  const events = [];
  for (const part of parts) {
    if (!part.trim()) continue;
    try {
      const event = JSON.parse(part);
      if (event && typeof event === 'object' && !Array.isArray(event)) events.push(event);
    } catch (e) {
      // 壊れた行は読み飛ばす
    }
  }
  return { carry: rest, events: events };
}

// 答えの流れの中で届く失敗のうち、そのまま画面の種類として使うもの（中継の askSseToNdjson が流す種類）
var ASK_STREAM_ERRORS = ['busy', 'refusal', 'empty'];

// 1行ぶんを答えの状態に足す。state = { text, done, cut, error }。終わったあと・エラーのあとの行は無視する。
// ここへ渡すのは、答えの流れの行だけ（流れにならなかった応答の理由は askFailed で入れる）
function askApply(state, event) {
  const s = state || { text: '', done: false, cut: false, error: null };
  if (!event || s.done || s.error) return s;
  if (typeof event.t === 'string') {
    const room = ASK_TEXT_MAX - Array.from(s.text).length;
    const add = room > 0 ? Array.from(event.t).slice(0, room).join('') : '';
    return { text: s.text + add, done: false, cut: false, error: null };
  }
  if (event.done === true) return { text: s.text, done: true, cut: event.cut === true, error: null };
  if (typeof event.error === 'string') {
    // 流れが始まったあとの失敗（時間切れ・接続が切れた・Claude API の一時的な不具合）は、送り直せば直ることが多い。
    // 答えの文字が届く前でも、「今は使えません」（本人が直すまで続く失敗。入力欄を止める）にはせず、「途中で切れた」にする
    return askFailed(s, ASK_STREAM_ERRORS.indexOf(event.error) !== -1 ? event.error : 'broken');
  }
  return s;
}

// 答えの状態を、失敗で終わらせる。kind は画面の種類（ASK_MESSAGES の鍵）。届いていた文字は残す
function askFailed(state, kind) {
  const s = state || askApply(null, null);
  return { text: s.text, done: false, cut: false, error: askErrorKind(kind) };
}

// 流れが終わったときの仕上げ。終わりの合図もエラーも無いまま終わったら、「途中で切れた」
function askFinish(state) {
  const s = state || askApply(null, null);
  return s.done || s.error ? s : askFailed(s, 'broken');
}

// 続けて送っても直らない失敗か（今日の分が終わった・オフライン・今は使えない）。画面は、入力欄と「送る」を止める
function askIsLasting(kind) {
  return kind === 'limit' || kind === 'offline' || kind === 'unavailable';
}

function askMessage(code) {
  return ASK_MESSAGES[askErrorKind(code)];
}
