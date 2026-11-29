// シンセ解剖図 — UI層。
// PARAMSの宣言的定義からノブ・セレクトを自動生成し、SynthEngineと結線する。
// 鍵盤・PCキーボード入力・iOS音声解錠・設定保存はchord-labの実績パターンを踏襲。

function $(id) { return document.getElementById(id); }

// ---------- 設定の永続化（chord-lab方式: バージョン付き・壊れたデータ耐性） ----------
const STORAGE_KEY = 'synth-anatomy-settings-v1';
let settings = { v: 1, theme: 'dark', mode: 'simple', patch: null, presets: {} };
try {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    const s = JSON.parse(raw);
    if (s && s.v === 1) settings = Object.assign(settings, s);
  }
} catch {}
// 壊れたデータへの耐性: 型が崩れていたら既定値に戻す（Object.keys(null)等での初期化中断を防ぐ）
if (!settings.presets || typeof settings.presets !== 'object' || Array.isArray(settings.presets)) settings.presets = {};
if (settings.patch !== null && (typeof settings.patch !== 'object' || Array.isArray(settings.patch))) settings.patch = null;
if (settings.theme !== 'light' && settings.theme !== 'dark') settings.theme = 'dark';
// 明るさはタブごとに覚える。theme は「使う」の明るさ（既定は暗い機材風）、themeTrain は「鍛える」の
// 明るさ（既定は明るい教材風）。以前の保存データには themeTrain が無いので、既定の light になる
if (settings.themeTrain !== 'light' && settings.themeTrain !== 'dark') settings.themeTrain = 'light';
if (settings.mode !== 'simple' && settings.mode !== 'full') settings.mode = 'simple';
// view の値は以前のまま（play=使う / make=鍛える）。画面の呼び名だけを変え、保存データの移行を不要にしている
if (!['play', 'make'].includes(settings.view)) settings.view = 'play';
// recipesDone は、クエスト（実験・レシピ・再現）の完了記録 { クエストID: true }。
// 再現クエストのIDは以前の課題（レシピ）のIDと同じなので、以前の進み具合がそのまま数えられる
if (!settings.recipesDone || typeof settings.recipesDone !== 'object' || Array.isArray(settings.recipesDone)) settings.recipesDone = {};
if (!settings.onboard || typeof settings.onboard !== 'object' || Array.isArray(settings.onboard)) settings.onboard = {};
settings.introSeen = settings.introSeen === true;

let saveTimer = null;
function persistNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  // 試聴（お手本）中の一時パッチは「自分の音」ではないため保存しない。
  // 保存すると、リロード時に作りかけの音がお手本パッチで上書きされてしまう
  // 見本（アプリによる実演）の再生中も、同じ理由で保存しない
  if (!SynthEngine.auditioning && !demo.running) {
    settings.patch = SynthEngine.getPatch();
  }
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
}
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 300);
}
// iOS PWAは背景化で即凍結・破棄されることがあり、デバウンス中（300ms以内）の編集が
// 失われる。背景化・ページ離脱の瞬間は試聴を止めて自分のパッチへ戻してから即時書き込みする。
// persistNowだけでは、お手本の一時パッチ中に最新の自分の音を保存できない
window.addEventListener('pagehide', () => { stopAudition(); persistNow(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { stopAudition(); persistNow(); }
});

// ---------- ノブ・セレクトの自動生成 ----------

// 発展的パラメーター（シンプルモードでは中身だけ隠す）
const ADV_PARAMS = new Set(['oscA.octave', 'oscA.semi', 'oscA.fine', 'oscA.level']);
// ブロック → コントロール配置先のコンテナID
const BLOCK_CONTAINERS = {
  oscA: 'controls-oscA', filter: 'controls-filter', ampEnv: 'controls-ampEnv',
  lfo1: 'controls-lfo1', master: 'controls-master',
};
// mod1.src/dst は割当UI（LFO1をノブにつなぐボタン）経由で操作するため直接は描画しない。amtはLFOブロックに置く
const HIDDEN_PARAMS = new Set(['mod1.src', 'mod1.dst']);

const knobEls = new Map(); // paramId → { wrap, svg, valueArc, pointer, modRing, modDot, valueText, zeroNorm }
// セレクトがいま表示している値（paramId → 値）。お手本の再生中に選択肢を触られたとき、表示を戻すのに使う
const selectShown = new Map();
// 現在ドラッグ中のノブの終了処理。ウィンドウのフォーカス喪失時（Cmd+Tab等）に
// pointerup/pointercancelが届かず、ドラッグ状態やスコープ強調が残留するのを防ぐ
const activeKnobDrags = new Set();

function angleOf(norm) { return -135 + norm * 270; }
function polar(r, angleDeg) {
  const rad = (angleDeg - 90) * Math.PI / 180;
  return { x: 36 + r * Math.cos(rad), y: 36 + r * Math.sin(rad) };
}
function arcPath(r, a0, a1) {
  if (Math.abs(a1 - a0) < 0.5) return '';
  const lo = Math.min(a0, a1), hi = Math.max(a0, a1);
  const p0 = polar(r, lo), p1 = polar(r, hi);
  return `M ${p0.x} ${p0.y} A ${r} ${r} 0 ${hi - lo > 180 ? 1 : 0} 1 ${p1.x} ${p1.y}`;
}

function buildKnob(def) {
  const wrap = document.createElement('div');
  wrap.className = 'param knob-wrap';
  wrap.dataset.param = def.id;
  if (ADV_PARAMS.has(def.id)) wrap.dataset.adv = '1';
  const knob = document.createElement('div');
  knob.className = 'knob';
  knob.tabIndex = 0;
  knob.setAttribute('role', 'slider');
  knob.setAttribute('aria-label', def.name);
  knob.setAttribute('aria-valuemin', def.min);
  knob.setAttribute('aria-valuemax', def.max);
  knob.innerHTML = `
    <svg viewBox="0 0 72 72">
      <path class="k-track" d="${arcPath(26, -135, 135)}" stroke-width="5" fill="none"/>
      <path class="k-value" d="" stroke-width="5" fill="none"/>
      <line class="k-pointer" x1="36" y1="36" x2="36" y2="14" stroke-width="2"/>
      <path class="k-modring" d="" stroke-width="3" fill="none" visibility="hidden"/>
      <circle class="k-moddot" r="3.2" visibility="hidden"/>
    </svg>`;
  const label = document.createElement('div');
  label.className = 'p-label';
  label.textContent = def.name;
  label.title = def.short;
  const valueText = document.createElement('div');
  valueText.className = 'p-value';
  wrap.appendChild(knob);
  wrap.appendChild(label);
  wrap.appendChild(valueText);
  knobEls.set(def.id, {
    wrap, knob,
    valueArc: knob.querySelector('.k-value'),
    pointer: knob.querySelector('.k-pointer'),
    modRing: knob.querySelector('.k-modring'),
    modDot: knob.querySelector('.k-moddot'),
    valueText,
    zeroNorm: (def.type !== 'enum' && def.min < 0) ? normParam(def.id, 0) : 0,
  });
  attachKnobEvents(knob, def);
  return wrap;
}

function buildSelect(def) {
  const wrap = document.createElement('div');
  wrap.className = 'param select-wrap';
  wrap.dataset.param = def.id;
  if (ADV_PARAMS.has(def.id)) wrap.dataset.adv = '1';
  const label = document.createElement('div');
  label.className = 'p-label';
  label.textContent = def.name;
  label.title = def.short;
  const sel = document.createElement('select');
  for (const o of def.values) {
    const opt = document.createElement('option');
    opt.value = o.v;
    opt.textContent = o.name;
    opt.title = o.short;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => {
    // お手本・見本の再生中はロックしている。マウスの操作はCSSで止まるが、キーボードでは選択肢を
    // 変えられてしまうので、ここでも止めて表示を元の値へ戻す（ノブのキー操作と同じ決まり）
    // 再生中のエンジンの値はお手本の値なので、それを書き戻すと答えが見えてしまう。再生前に表示していた値へ戻す
    if (document.body.classList.contains('audition-lock')) {
      if (selectShown.has(def.id)) sel.value = selectShown.get(def.id);
      return;
    }
    const prev = SynthEngine.getPatch()[def.id];
    setParam(def.id, sel.value);
    updateReadout(def.id, prev, sel.value);
    Viz.pulseScope(def.block);
  });
  wrap.appendChild(label);
  wrap.appendChild(sel);
  return wrap;
}

function buildControls() {
  for (const def of PARAMS) {
    if (def.phase !== 1 || HIDDEN_PARAMS.has(def.id)) continue;
    const containerId = def.id === 'mod1.amt' ? 'controls-lfo1' : BLOCK_CONTAINERS[def.block];
    const container = containerId && $(containerId);
    if (!container) continue;
    container.appendChild(def.ui === 'select' ? buildSelect(def) : buildKnob(def));
  }
}

// ---------- パラメーター変更（全変更がここを通る） ----------

function setParam(id, value) {
  SynthEngine.applyParam(id, value);
  refreshParamVisual(id);
  if (id.startsWith('mod1.')) {
    renderAssigned();
    updateModRing();          // has-modクラス（非表示ノブの強制表示）を先に反映してから
    Viz.updateGeometry();     // 配線ジオメトリを計算する（非表示要素は座標が全て0になるため）
  } else if (id === 'filter.cutoff' || id === 'oscA.wtPos' || id === 'oscA.level' || id === 'oscA.fine'
      || id === 'oscA.wave') { // waveはWT位置リングの表示条件（wt.basicのときだけ音に効く）に関わる
    updateModRing();
  }
  saveSettings();
  lessonOnParamChange(id);
}

function refreshParamVisual(id) {
  const patch = SynthEngine.getPatch();
  const def = paramById(id);
  const k = knobEls.get(id);
  if (k) {
    const norm = normParam(id, patch[id]);
    k.valueArc.setAttribute('d', arcPath(26, angleOf(k.zeroNorm), angleOf(norm)));
    const p = polar(22, angleOf(norm));
    k.pointer.setAttribute('x2', p.x);
    k.pointer.setAttribute('y2', p.y);
    k.valueText.textContent = fmtValue(id, patch[id]);
    // 値の変更経路（ドラッグ・ホイール・キー・プリセット読込）はすべてここを通るため、
    // 支援技術向けの現在値もここで一元更新する
    k.knob.setAttribute('aria-valuenow', patch[id]);
    k.knob.setAttribute('aria-valuetext', fmtValue(id, patch[id]));
  }
  const sel = document.querySelector(`.param[data-param="${CSS.escape(id)}"] select`);
  if (sel && def.type === 'enum') {
    sel.value = patch[id];
    selectShown.set(id, patch[id]);
  }
}

function refreshAllVisuals() {
  for (const def of PARAMS) {
    if (def.phase === 1) refreshParamVisual(def.id);
  }
}

// ---------- ノブ操作（縦ドラッグ / Shift微調整 / ホイール / ダブルクリック初期値） ----------

const bubble = $('bubble');
let bubbleTimer = null;

function showBubble(knobEl, text) {
  clearTimeout(bubbleTimer); // ダブルクリック時の自動非表示タイマーがドラッグ中のバブルを消さないように
  const r = knobEl.getBoundingClientRect();
  bubble.hidden = false;
  bubble.innerHTML = text;
  bubble.style.left = (r.left + r.width / 2) + 'px';
  bubble.style.top = r.top + 'px';
}

let readoutTimer = 0;
function throttledReadout(id, prev, next) {
  const now = performance.now();
  if (now - readoutTimer < 150) return;
  readoutTimer = now;
  updateReadout(id, prev, next);
}

function attachKnobEvents(knob, def) {
  let dragging = false;
  let lastY = 0;
  let curNorm = 0;
  let startValue = 0;
  let dragDist = 0;   // pointerdownからの累積移動量（タップとドラッグの区別に使う）
  let lastTapAt = null; // タッチのダブルタップ検出用（未タップはnull）

  knob.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return; // 右クリック等でドラッグ状態に入らない
    if (document.body.classList.contains('assign-mode')) {
      // 割当モード中: このノブを変調先として確定する。直後のpointerupが
      // タップ扱いにならないようにする（連続タップで初期値リセットが誤爆しないように）
      dragDist = Infinity;
      if (knob.classList.contains('assignable')) assignTo(def.id);
      e.preventDefault();
      return;
    }
    dragging = true;
    dragDist = 0;
    lastY = e.clientY;
    const patch = SynthEngine.getPatch();
    startValue = patch[def.id];
    curNorm = normParam(def.id, startValue);
    Viz.snapshotGhosts();
    Viz.setScopeActive(def.block, true); // 触っている間、対応するスコープの枠を強調する
    activeKnobDrags.add(endDrag); // ウィンドウのフォーカス喪失時に強制終了できるよう登録する
    try { knob.setPointerCapture(e.pointerId); } catch {} // 環境により失敗し得るが、ドラッグ自体は続行できる
    e.preventDefault();
  });

  knob.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    // 移動量を毎イベント加算する増分方式。ドラッグ途中でShiftを押し引きしても
    // 蓄積済み移動量が再解釈されず、値がジャンプしない
    const scale = e.shiftKey ? 1440 : 180; // Shiftで1/8精度
    dragDist += Math.abs(lastY - e.clientY);
    curNorm = Math.min(1, Math.max(0, curNorm + (lastY - e.clientY) / scale));
    lastY = e.clientY;
    const v = denormParam(def.id, curNorm);
    setParam(def.id, v);
    const cur = SynthEngine.getPatch()[def.id];
    showBubble(knob, `${fmtValue(def.id, startValue)}<span class="arrow">→</span>${fmtValue(def.id, cur)}`);
    throttledReadout(def.id, startValue, cur);
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    activeKnobDrags.delete(endDrag);
    bubble.hidden = true;
    Viz.releaseGhosts();
    Viz.setScopeActive(def.block, false);
    const cur = SynthEngine.getPatch()[def.id];
    if (cur !== startValue) {
      updateReadout(def.id, startValue, cur);
      Viz.pulseScope(def.block);
    }
    lessonOnDragEnd(); // つかんでいる間は見送っていた、クエストの判定をここで行う
  };
  knob.addEventListener('pointerup', endDrag);
  knob.addEventListener('pointercancel', endDrag);

  knob.addEventListener('wheel', (e) => {
    e.preventDefault();
    const patch = SynthEngine.getPatch();
    const prev = patch[def.id];
    if (def.type === 'int') {
      // 整数ノブは正規化1/50刻みだと丸めで元に戻ってしまうため、1ステップずつ動かす
      setParam(def.id, prev + (e.deltaY < 0 ? 1 : -1));
    } else {
      const norm = normParam(def.id, prev);
      const step = (e.deltaY < 0 ? 1 : -1) / 50;
      setParam(def.id, denormParam(def.id, Math.min(1, Math.max(0, norm + step))));
    }
    throttledReadout(def.id, prev, SynthEngine.getPatch()[def.id]);
  }, { passive: false });

  const resetToDefault = () => {
    const prev = SynthEngine.getPatch()[def.id];
    setParam(def.id, def.default);
    showBubble(knob, `${fmtValue(def.id, prev)}<span class="arrow">→</span>${fmtValue(def.id, def.default)}（初期値）`);
    bubbleTimer = setTimeout(() => { bubble.hidden = true; }, 900);
    updateReadout(def.id, prev, def.default);
  };
  knob.addEventListener('dblclick', resetToDefault);

  // iOS Safariはtouch-action:none下のダブルタップでdblclickが安定発火しないため、
  // ポインターイベントから自前で検出する（350ms以内・移動6px未満の2連続タップ）。
  // マウスは従来どおりdblclickに任せる
  knob.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch' || dragDist > 6) { lastTapAt = null; return; }
    const now = performance.now();
    if (lastTapAt !== null && now - lastTapAt < 350) { lastTapAt = null; resetToDefault(); }
    else lastTapAt = now;
  });

  // キーボード操作（role="slider"の標準操作系）。値変更は既存のsetParamパスを再利用する
  knob.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // CSSのpointer-events:noneはキーボードを防げないため、試聴中ロックはここでも守る
    if (document.body.classList.contains('audition-lock')) return;
    if (document.body.classList.contains('assign-mode')) {
      if ((e.key === 'Enter' || e.key === ' ') && knob.classList.contains('assignable')) {
        e.preventDefault();
        assignTo(def.id);
      }
      return;
    }
    const prev = SynthEngine.getPatch()[def.id];
    const stepBy = (dir, coarse) => {
      if (def.type === 'int') {
        // 整数ノブは正規化刻みだと丸めで動かないことがあるため、1（粗調整は範囲の1/10）ずつ
        return prev + dir * (coarse ? Math.max(1, Math.round((def.max - def.min) / 10)) : 1);
      }
      const n = normParam(def.id, prev);
      return denormParam(def.id, Math.min(1, Math.max(0, n + dir * (coarse ? 0.2 : 1 / 50))));
    };
    let next;
    switch (e.key) {
      case 'ArrowUp': case 'ArrowRight': next = stepBy(1, false); break;
      case 'ArrowDown': case 'ArrowLeft': next = stepBy(-1, false); break;
      case 'PageUp': next = stepBy(1, true); break;
      case 'PageDown': next = stepBy(-1, true); break;
      case 'Home': next = def.min; break;
      case 'End': next = def.max; break;
      default: return;
    }
    e.preventDefault();
    setParam(def.id, next);
    throttledReadout(def.id, prev, SynthEngine.getPatch()[def.id]);
  });
}

// ---------- 説明パネル（今なにが起きた？） ----------

let srAnnounceTimer = null;
function announceStatus(message) {
  clearTimeout(srAnnounceTimer);
  srAnnounceTimer = setTimeout(() => {
    srAnnounceTimer = null;
    const status = $('srStatus');
    if (status) status.textContent = message;
  }, 300);
}

function announceReadout() {
  const action = $('roAction').textContent.trim();
  const detail = $('roDetail').textContent.trim();
  announceStatus(joinSentences(action, detail));
}

function updateReadout(id, prev, next) {
  if (prev === next) return;
  const d = describeChange(id, prev, next, SynthEngine.getPatch());
  if (!d) return;
  $('roAction').textContent = d.action;
  $('roDetail').innerHTML = readoutDetailHtml(d);
  onboardAfterFirstChange(id);
  flashReadout();
  // ドラッグ中の連続更新はannounceStatus側でまとめ、最後の説明だけを読み上げる
  announceReadout();
}

// 説明の本文。いまの設定では音が変わらないつまみを回したときは、ふだんの説明（こう変わります・ここを見ます）を
// 出すと実際の音と食い違うので、変わらない理由だけを出す
function readoutDetailHtml(d) {
  if (d.caveat) return `<span class="caveat">※ ${escapeHtml(d.caveat)}</span>`;
  return `${escapeHtml(d.effect)}　<span class="watch">見る場所: ${escapeHtml(d.watch)}</span>`;
}

// ---------- 「使う」のマイクロオンボーディング ----------
// 初回の導線を説明パネル（readout）が担う: ①初めて鳴らす→ノブへ ②初めて回す→配線へ
// ③初めて配線→鍛えるへ。describeChangeの説明は常に優先し、ここでは操作待ちの
// 初期文言の差し替えと、一度きりの追記だけを行う（進み具合はlocalStorageに永続化）

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function noteName(midi) {
  return NOTE_NAMES[midi % 12] + (Math.floor(midi / 12) - 1);
}

function onboardOnPlay(note) {
  if (lesson.view !== 'play' || SynthEngine.auditioning) return;
  // 後の段階まで済んでいる既存データも含め、完了済みの「初めて鳴らす」は再実行しない
  if (settings.onboard.played || settings.onboard.turned || settings.onboard.wired) return;
  settings.onboard.played = true;
  saveSettings();
  $('roAction').textContent = `${noteName(note)} が鳴っています`;
  $('roDetail').textContent = '鳴らしながら、FILTERのカットオフを回してみましょう。音とスペクトルが同時に変わります。';
  announceReadout();
}

function onboardAfterFirstChange(id) {
  if (lesson.view !== 'play' || settings.onboard.turned || settings.onboard.wired) return;
  settings.onboard.turned = true;
  saveSettings();
  if (!id.startsWith('mod1.')) {
    $('roDetail').innerHTML += '　次は「LFO1をノブにつなぐ」で、ノブが自動で揺れる仕掛けも作れます';
  }
}

// 「使う」から「鍛える」への案内（説明パネルの文言）。順番に身につけたい人を道のりへ誘う
const TRAIN_INVITE = '順番に身につけたいときは、上の「鍛える」でクエストに挑戦してみましょう。';

// 保存済みの進捗から、次に試す操作を説明パネルへ復元する。
// 後段の完了を優先することで、途中データでも前の案内へ巻き戻さない。
function restoreOnboardPrompt() {
  if (lesson.view !== 'play') return;
  if (settings.onboard.wired) {
    $('roAction').textContent = '音作りを続けてみよう';
    $('roDetail').textContent = `ノブを回したり、LFO1をノブにつないだり、自由に試せます。${TRAIN_INVITE}`;
  } else if (settings.onboard.turned) {
    $('roAction').textContent = 'LFO1をノブにつないでみよう';
    $('roDetail').textContent = '「LFO1をノブにつなぐ」を押すと、選んだノブを自動で揺らせます。';
  } else if (settings.onboard.played) {
    $('roAction').textContent = 'FILTERのカットオフを回してみよう';
    $('roDetail').textContent = '鍵盤を鳴らしながら回すと、音とスペクトルが同時に変わります。';
  } else {
    $('roAction').textContent = '鍵盤を弾いてみよう';
    $('roDetail').textContent = '音が出たらノブを回すと、ここに「何をしたか・音がどうなるか・どこを見るか」が表示されます。PCキーボード（A W S E D…）でも演奏できます。';
  }
  announceReadout();
}

// 説明パネルの更新を短いフラッシュで知らせる（アニメーションを毎回リスタートさせる）
function flashReadout() {
  const ro = $('readout');
  ro.classList.remove('flash');
  void ro.offsetWidth;
  ro.classList.add('flash');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- モジュレーション割当（Phase 1: クリック選択式） ----------

// 「クリックするノブ」と、つなぎ先の対応（ピッチ専用のノブは無いので、ファインに代表させる）。
// 出どころは content-params.js の MOD_DESTS[].knob。ここに手書きの写しを持つと、クエストの内容のテスト
// （光らせるノブの点検）と食い違っても気づけない
const ASSIGN_KNOB_TO_DEST = {};
// 逆引き（つなぎ先 → 実際にクリックするノブ）。課題のお手本が持つのは 'mod1.dst' の値（例: 'oscA.pitch'）で、
// 操作するノブ（'oscA.fine'）はお手本のキーに現れないので、かんたん表示で出しておくノブを決めるのに要る
const DEST_TO_ASSIGN_KNOB = {};
for (const d of MOD_DESTS) {
  ASSIGN_KNOB_TO_DEST[d.knob] = d.id;
  DEST_TO_ASSIGN_KNOB[d.id] = d.knob;
}

function enterAssignMode() {
  document.body.classList.add('assign-mode');
  for (const [knobParam] of Object.entries(ASSIGN_KNOB_TO_DEST)) {
    const k = knobEls.get(knobParam);
    if (k) k.knob.classList.add('assignable');
  }
  $('roAction').textContent = 'つなぎ先を選ぶ: 光っているノブをクリック';
  $('roDetail').textContent = 'LFO1で揺らすノブを選びます。やめるときは、Escキーか、もう一度「LFO1をノブにつなぐ」を押します。';
  announceReadout();
}

function exitAssignMode() {
  document.body.classList.remove('assign-mode');
  for (const k of knobEls.values()) k.knob.classList.remove('assignable');
}

function assignTo(knobParamId) {
  const dest = ASSIGN_KNOB_TO_DEST[knobParamId];
  if (!dest) return;
  exitAssignMode();
  // 配線の決まり（変調元=LFO1、深さ0なら0.5）は mod-engine.js の関数に一本化している。
  // クエストの手本どおりの操作（quest-engine.js）も同じ関数を使うので、画面と内容の検証が食い違わない
  const changes = modAssignChanges(SynthEngine.getPatch(), dest);
  SynthEngine.applyParam('mod1.src', changes['mod1.src']);
  SynthEngine.applyParam('mod1.amt', changes['mod1.amt']);
  setParam('mod1.dst', changes['mod1.dst']);
  refreshParamVisual('mod1.amt');
  // 同じ変調先を選び直した場合もupdateReadoutのprev===next早期returnに阻まれないよう、
  // 割当の完了は常に直接表示する（割当モードの案内文の残留防止）
  const d = describeChange('mod1.dst', 'none', dest, SynthEngine.getPatch());
  $('roAction').textContent = `LFO1 を「${describeDestName(dest)}」につなぎました`;
  if (d) $('roDetail').innerHTML = `${escapeHtml(d.effect)}　<span class="watch">見る場所: ${escapeHtml(d.watch)}</span>`;
  if (dest === 'oscA.wtPos' && SynthEngine.getPatch()['oscA.wave'] !== 'wt.basic') {
    $('roDetail').innerHTML += '　※WT位置の揺れは、波形を「WTベーシック」にすると音に効きます';
  }
  // 初めて配線できたら、次の行き先（鍛える）を一度だけ案内する
  if (!settings.onboard.wired) {
    settings.onboard.wired = true;
    saveSettings();
    if (lesson.view === 'play') {
      $('roDetail').innerHTML += `　${escapeHtml(TRAIN_INVITE)}`;
    }
  }
  announceReadout();
}

function unassign() {
  // 押した「×」は、外すと一緒に消える。キーボードで押していたら、フォーカスを「LFO1をノブにつなぐ」へ移す
  const hadFocus = $('assignedList').contains(document.activeElement);
  const prev = SynthEngine.getPatch()['mod1.dst'];
  const changes = modUnassignChanges();
  SynthEngine.applyParam('mod1.src', changes['mod1.src']);
  setParam('mod1.dst', changes['mod1.dst']);
  // つないだとき（assignTo）と同じ呼び名で知らせる。汎用の説明だと「つなぎ先を ピッチ から なし に変更」となり、
  // 画面でクリックしたノブ（ファイン）と結びつかない
  const d = describeChange('mod1.dst', prev, 'none', SynthEngine.getPatch());
  $('roAction').textContent = `LFO1 と「${describeDestName(prev)}」のつなぎを外しました`;
  if (d) $('roDetail').innerHTML = readoutDetailHtml(d);
  flashReadout();
  announceReadout();
  if (hadFocus) $('assignBtn').focus({ preventScroll: true });
}

function renderAssigned() {
  const list = $('assignedList');
  list.innerHTML = '';
  const patch = SynthEngine.getPatch();
  // 深さ0%で揺れていなくても、つなぎ先は残っている。つないである限り表示し、外すボタンも出す
  const wiredDest = modWiredDest(patch);
  if (wiredDest) {
    // つなぎ先は、クリックしたノブの名前で見せる（「ピッチ」ではなく「ファイン（ピッチ）」）
    const destName = describeDestName(wiredDest);
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.innerHTML = `LFO1 〜▶ ${escapeHtml(destName)}${patch['mod1.amt'] ? '' : '<span class="off">深さ0%（揺れていません）</span>'} <button type="button" title="つなぎを外す">×</button>`;
    const removeBtn = chip.querySelector('button');
    removeBtn.setAttribute('aria-label', `LFO1と${destName}のつなぎを外す`);
    removeBtn.addEventListener('click', unassign);
    list.appendChild(chip);
  } else {
    const hint = document.createElement('span');
    hint.style.color = 'var(--text-faint)';
    hint.textContent = 'まだつないでいません（上のボタンで、ノブにつないでみよう）';
    list.appendChild(hint);
  }
}

// ---------- モッドリング（割当先ノブの外周に揺れの範囲と現在位置を表示） ----------

let activeModKnob = null; // { knobParamId, route }

function updateModRing() {
  for (const k of knobEls.values()) {
    k.modRing.setAttribute('visibility', 'hidden');
    k.modDot.setAttribute('visibility', 'hidden');
    k.wrap.classList.remove('has-mod');
  }
  activeModKnob = null;
  const patch = SynthEngine.getPatch();
  // シンプルモードで隠れる発展ノブでも、LFO1をつないでいる間は表示する
  // （非表示のままだと変調線が座標0,0へ描かれ、揺れの確認もできないため）。
  // 深さ0%で揺れていないときも、つなぎ先のノブは出したままにする（深さを下げただけでノブが消えないように）
  const wiredDest = modWiredDest(patch);
  const wiredKnob = wiredDest ? knobEls.get(DEST_TO_ASSIGN_KNOB[wiredDest] || wiredDest) : null;
  if (wiredKnob) wiredKnob.wrap.classList.add('has-mod');
  const route = resolveModRoutes(patch).find((r) => r.src === 'lfo1');
  if (!route) return;
  const knobParamId = DEST_TO_ASSIGN_KNOB[route.dst] || route.dst;
  const k = knobEls.get(knobParamId);
  if (!k) return;
  // WT位置変調は wave=wt.basic のときだけ音に効く（audioDriveTickと同じ条件）。
  // 効いていないのにリングと現在位置ドットを描くと「音も揺れているはず」と誤解させる
  // ため描画は抑制する（has-modは残し、配線の存在と解除操作は維持する）
  if (route.dst === 'oscA.wtPos' && patch['oscA.wave'] !== 'wt.basic') return;
  const bounds = modRingBounds(route, patch);
  if (!bounds) return;
  k.modRing.setAttribute('d', arcPath(32, angleOf(bounds.lo), angleOf(bounds.hi)));
  k.modRing.setAttribute('visibility', 'visible');
  k.modDot.setAttribute('visibility', 'visible');
  activeModKnob = { knobParamId, route };
}

// 揺れの範囲（正規化空間）。cutoff/pitchはセント→実値に変換してから正規化する
function modRingBounds(route, patch) {
  const depth = Math.abs(route.amt) * route.range;
  if (route.dst === 'filter.cutoff') {
    const base = patch['filter.cutoff'];
    return {
      lo: normParam('filter.cutoff', base * Math.pow(2, -depth / 1200)),
      hi: normParam('filter.cutoff', base * Math.pow(2, depth / 1200)),
    };
  }
  if (route.dst === 'oscA.wtPos') {
    const base = patch['oscA.wtPos'];
    return { lo: normParam('oscA.wtPos', base - depth), hi: normParam('oscA.wtPos', base + depth) };
  }
  if (route.dst === 'oscA.level') {
    // レベル変調は乗算型（実効値 = レベル × (1 + 深さ×LFO)）。エンジンのトレモロノードと同じ式
    const base = patch['oscA.level'];
    return { lo: normParam('oscA.level', base * (1 - depth)), hi: normParam('oscA.level', base * (1 + depth)) };
  }
  if (route.dst === 'oscA.pitch') {
    const base = patch['oscA.fine'];
    return { lo: normParam('oscA.fine', base - depth), hi: normParam('oscA.fine', base + depth) };
  }
  return null;
}

// 毎フレーム: モッドリング上の点を実際の変調位置へ動かす（Vizのミラー値駆動）
Viz.onMirror = (mirror) => {
  if (!mirror || !activeModKnob) return;
  const k = knobEls.get(activeModKnob.knobParamId);
  if (!k) return;
  const route = activeModKnob.route;
  const patch = SynthEngine.getPatch();
  const contrib = modContribution(route, mirror.lfoVal);
  let norm;
  if (route.dst === 'filter.cutoff') {
    norm = normParam('filter.cutoff', patch['filter.cutoff'] * Math.pow(2, contrib / 1200));
  } else if (route.dst === 'oscA.wtPos') {
    norm = mirror.wtPosEffective;
  } else if (route.dst === 'oscA.level') {
    norm = normParam('oscA.level', patch['oscA.level'] * (1 + contrib));
  } else if (route.dst === 'oscA.pitch') {
    norm = normParam('oscA.fine', patch['oscA.fine'] + contrib);
  } else return;
  const p = polar(32, angleOf(norm));
  k.modDot.setAttribute('cx', p.x);
  k.modDot.setAttribute('cy', p.y);
};

// ---------- 鍵盤（chord-labのSVG鍵盤を25鍵に固定して移植） ----------

const KB_LO = 48, KB_HI = 72; // C3〜C5
const WK_W = 30, WK_H = 100, BK_W = 18, BK_H = 62;
const BLACK_PC = [1, 3, 6, 8, 10];
const kbRects = new Map();

function buildKeyboard() {
  const svg = $('kb');
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const mk = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  };
  const whiteX = new Map();
  let x = 0;
  for (let n = KB_LO; n <= KB_HI; n++) {
    if (!BLACK_PC.includes(n % 12)) { whiteX.set(n, x); x += WK_W; }
  }
  svg.setAttribute('viewBox', `0 0 ${x} ${WK_H + 4}`);
  for (const [n, wx] of whiteX) {
    const r = mk('rect', { x: wx + 0.5, y: 1, width: WK_W - 1, height: WK_H, rx: 3, class: 'wk', 'data-note': n });
    svg.appendChild(r);
    kbRects.set(n, r);
  }
  for (const [n, wx] of whiteX) {
    if (n % 12 === 0) {
      const t = mk('text', { x: wx + WK_W / 2, y: WK_H - 7, 'text-anchor': 'middle', 'font-size': 10, fill: 'var(--text-faint)' });
      t.textContent = 'C' + (Math.floor(n / 12) - 1);
      svg.appendChild(t);
    }
  }
  for (let n = KB_LO; n <= KB_HI; n++) {
    if (BLACK_PC.includes(n % 12)) {
      const prevWhiteX = whiteX.get(n - 1);
      if (prevWhiteX === undefined) continue;
      const r = mk('rect', { x: prevWhiteX + WK_W - BK_W / 2, y: 1, width: BK_W, height: BK_H, rx: 2.5, class: 'bk', 'data-note': n });
      svg.appendChild(r);
      kbRects.set(n, r);
    }
  }
}

// ---------- 発音（エンジン呼び出し＋鍵の点灯＋パイプ加速） ----------

// 同じノートを複数の入力源（画面鍵盤の複数の指・PCキー）が同時に押せるため、
// 参照カウントで管理し、最後の1つが離れたときだけエンジンに伝える
const noteRefs = new Map();

function noteOn(note) {
  const n = (noteRefs.get(note) || 0) + 1;
  noteRefs.set(note, n);
  if (n > 1) return;
  SynthEngine.noteOn(note);
  const r = kbRects.get(note);
  if (r) r.classList.add('on');
  document.body.classList.add('playing');
  onboardOnPlay(note);
  questOnPlay(); // クエストの「音を鳴らして確かめる」ステップ
}

function noteOff(note) {
  const n = (noteRefs.get(note) || 0) - 1;
  if (n > 0) { noteRefs.set(note, n); return; }
  noteRefs.delete(note);
  SynthEngine.noteOff(note);
  const r = kbRects.get(note);
  if (r) r.classList.remove('on');
  if (noteRefs.size === 0) document.body.classList.remove('playing');
}

// 指（ポインター）ごとに押鍵を管理し、離した指の音だけを止める（chord-lab実績パターン）
const pointerHeld = new Map();
const pcHeld = new Map();

// 試聴フレーズへ入る前に、入力元の管理表とエンジンのノートスタックをまとめて解放する。
// 同じ音を複数入力で押していても、エンジンへは最初の1回だけnoteOnしているため
// noteRefsに残るノートごとにnoteOffを1回送れば対応が取れる
function releaseHeldPerformanceNotes() {
  const notes = [...noteRefs.keys()];
  pcHeld.clear();
  pointerHeld.clear();
  noteRefs.clear();
  for (const note of notes) {
    SynthEngine.noteOff(note);
    const r = kbRects.get(note);
    if (r) r.classList.remove('on');
  }
  document.body.classList.remove('playing');
}

function setupKeyboardInput() {
  $('kb').addEventListener('pointerdown', (e) => {
    const attr = e.target.getAttribute && e.target.getAttribute('data-note');
    if (attr === null || attr === undefined) return;
    e.preventDefault();
    const note = Number(attr);
    pointerHeld.set(e.pointerId, note);
    noteOn(note);
  });
  const releaseHeldPointer = (e) => {
    const note = pointerHeld.get(e.pointerId);
    if (note === undefined) return;
    pointerHeld.delete(e.pointerId);
    noteOff(note);
  };
  window.addEventListener('pointerup', releaseHeldPointer);
  window.addEventListener('pointercancel', releaseHeldPointer);
  // グリッサンド: 押した指を滑らせると触れた鍵に追従する
  window.addEventListener('pointermove', (e) => {
    const cur = pointerHeld.get(e.pointerId);
    if (cur === undefined) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const attr = el && el.getAttribute && el.getAttribute('data-note');
    if (attr === null || attr === undefined) return;
    const note = Number(attr);
    if (note === cur) return;
    noteOff(cur);
    pointerHeld.set(e.pointerId, note);
    noteOn(note);
  });

  // PCキーボード演奏（A・W・S…の定番マッピング、Z / X でオクターブ移動）
  const PC_KEYMAP = {
    KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7,
    KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16,
  };
  let pcBase = 60;
  document.addEventListener('keydown', (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    // Escapeはフォーカス位置に関係なく割当モードを解除する（SELECT系ガードより先に判定）
    if (e.code === 'Escape') { exitAssignMode(); return; }
    const t = e.target;
    if (t && t.tagName && /^(SELECT|INPUT|TEXTAREA)$/.test(t.tagName)) return;
    // keyupは下の別リスナーで常に受け、試聴開始前から押されていたキーも解放できるようにする
    if (document.body.classList.contains('audition-lock')) return;
    // 鍛えるの道のりの画面では、シンセ本体と鍵盤を隠している。見えない鍵盤がPCキーで鳴らないようにする
    if (document.body.classList.contains('train-home')) return;
    if (e.code === 'KeyZ') { pcBase = Math.max(24, pcBase - 12); return; }
    if (e.code === 'KeyX') { pcBase = Math.min(84, pcBase + 12); return; }
    const offset = PC_KEYMAP[e.code];
    if (offset === undefined || pcHeld.has(e.code)) return;
    const note = pcBase + offset;
    pcHeld.set(e.code, note);
    noteOn(note);
  });
  document.addEventListener('keyup', (e) => {
    const note = pcHeld.get(e.code);
    if (note === undefined) return;
    pcHeld.delete(e.code);
    noteOff(note);
  });
  // フォーカス喪失時は押鍵をすべて解放（Cmd+Tab後の鳴り残り対策）。
  // ドラッグ中のノブも同様に強制終了する（pointerup/pointercancelが届かないまま
  // dragging状態やスコープの強調表示が残留するのを防ぐ）
  window.addEventListener('blur', () => {
    releaseHeldPerformanceNotes();
    for (const endDrag of [...activeKnobDrags]) endDrag();
  });
}

// ---------- プリセット ----------

// 工場出荷プリセット: defaultPatchとの差分だけ書く
const FACTORY_PRESETS = {
  '初期状態': {},
  'プラック': {
    'ampEnv.attack': 0.002, 'ampEnv.decay': 0.4, 'ampEnv.sustain': 0, 'ampEnv.release': 0.4,
    'filter.cutoff': 2500, 'filter.reso': 0.3,
  },
  'ワウベース': {
    'oscA.octave': -1, 'filter.cutoff': 500, 'filter.reso': 0.4,
    'lfo1.shape': 'sine', 'lfo1.rateHz': 3,
    'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.6,
    'ampEnv.sustain': 1,
  },
  'WTモーション・パッド': {
    'oscA.wave': 'wt.basic', 'oscA.wtPos': 0.3,
    'ampEnv.attack': 0.6, 'ampEnv.release': 1.5, 'ampEnv.sustain': 0.9,
    'lfo1.shape': 'tri', 'lfo1.rateHz': 0.15,
    'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.6,
    'filter.cutoff': 9000,
  },
  'ビブラート・リード': {
    'oscA.wave': 'square', 'filter.cutoff': 3000,
    'lfo1.shape': 'sine', 'lfo1.rateHz': 5.5,
    'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.05,
    'ampEnv.attack': 0.02, 'ampEnv.sustain': 1,
  },
};

function renderPresetSelect() {
  const sel = $('presetSelect');
  sel.innerHTML = '';
  const ph = document.createElement('option');
  ph.value = '';
  ph.textContent = 'プリセット…';
  sel.appendChild(ph);
  const addGroup = (label, names) => {
    if (!names.length) return;
    const g = document.createElement('optgroup');
    g.label = label;
    for (const n of names) {
      const o = document.createElement('option');
      o.value = label + ':' + n;
      o.textContent = n;
      g.appendChild(o);
    }
    sel.appendChild(g);
  };
  addGroup('内蔵', Object.keys(FACTORY_PRESETS));
  addGroup('マイプリセット', Object.keys(settings.presets));
}

function applyPreset(patch) {
  // お手本・見本の再生中は、エンジンのパッチが一時的に差し替わっている。そのまま読み込むと、再生が
  // 終わったときに「再生前の音」へ戻されて、読み込んだプリセットが消える。先に再生を止めて元へ戻す
  stopAudition();
  SynthEngine.applyPatch(Object.assign(defaultPatch(), patch));
  refreshAllVisuals();
  renderAssigned();
  updateModRing();      // has-mod（非表示ノブの強制表示）を反映してから
  Viz.updateGeometry(); // 配線ジオメトリを計算する
  saveSettings();
  lessonOnParamChange(); // レシピ進行中にプリセットを読み込んだ場合、ステップ表示を実態に合わせ直す
}

function setupPresets() {
  renderPresetSelect();
  $('presetSelect').addEventListener('change', (e) => {
    const v = e.target.value;
    if (!v) return;
    const [group, name] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
    const patch = group === '内蔵' ? FACTORY_PRESETS[name] : settings.presets[name];
    if (patch) {
      applyPreset(patch);
      $('roAction').textContent = `プリセット「${name}」を読み込みました`;
      $('roDetail').textContent = 'ノブの位置を眺めてから音を鳴らすと「この音はこう作られている」が見えてきます。';
      announceReadout();
    }
    e.target.value = '';
  });
  $('presetSave').addEventListener('click', () => {
    // お手本・見本の再生中は、エンジンのパッチが一時的に差し替わっている。そのまま保存すると、
    // お手本の答えや、見本の実演途中の値がマイプリセットに入ってしまう。先に再生を止めて、自分の音へ戻す
    stopAudition();
    const name = prompt('プリセット名を入力してください');
    if (!name) return;
    settings.presets[name] = SynthEngine.getPatch();
    saveSettings();
    renderPresetSelect();
  });
  $('presetInit').addEventListener('click', () => {
    applyPreset({});
    $('roAction').textContent = '初期状態に戻しました';
    $('roDetail').textContent = 'まっさらなノコギリ波から音作りを始めましょう。';
    announceReadout();
  });
}

// ---------- 鍛える: クエスト（実験 → レシピ → 再現 の階段を、章ごとの道のりで進める） ----------
//
// 画面は2つ。挑戦していない間は「道のり」（#trainHome。シンセ本体は隠す）、挑戦中は
// 「いまやること」の帯（#questCoach）＋シンセ本体＋手順や答え合わせ（#lessonPanel）。
// 進み具合の数・つぎの一歩・地図・ランクは、すべて quest-engine.js の純粋関数に完了記録を渡して作る

const lesson = {
  view: null,        // play（使う）| make（鍛える）。初期化時に applyView が設定する
  quest: null,       // 挑戦中のクエスト（null なら道のりの画面）
  session: null,     // 実験・レシピの進行（quest-engine.js の session）。再現クエストでは null
  regressedTo: null, // レシピの最後に「ずれている」と戻されたステップ番号（表示用）
  lastLearned: null, // 直近に完了したステップの説明（「いまやること」の帯に出す）
  needPlay: false,   // つまみは合っているが、まだ音を鳴らして確かめていない（帯で「鳴らしましょう」と促す）
  stray: [],         // レシピで、手順に無いのにお手本からずれているつまみのID（あればクリアにしない）
  recipe: null,      // 再現クエストの元になる課題（content-recipes.js）
  hints: [],         // 開いたヒント（{label, text}）。一度開いたら閉じずに残す
  mismatch: null,    // 直近の答え合わせ結果（ズレているブロック名の配列）。未実施ならnull
  lastDistance: null, // 直近の答え合わせ時の全体距離（トレンド表示用）
  trend: null,       // 前回の答え合わせと比べた勢い（closer | farther | same）
  done: false,       // 挑戦中のクエストをクリアしたか
  rankUp: null,      // クリアでランクが上がったときの { from, to }
  selected: null,    // 道のりで選んでいるクエストID（null なら「つぎの一歩」）
  idleTimer: null,   // 一定時間操作が無いとヒントをそっと促す
  noteOpen: null,    // 帯の説明を「続きを読む」で開いているときの、その説明の文（文が変わったら自動で閉じる）
};

// 答え合わせで「どのあたりがズレているか」を伝える呼び名。画面のブロックの見出しに合わせる。
// mod（つなぎ先と深さ）には専用の区画が無く、LFO1 のブロックの中で操作するので、そう書く
const BLOCK_LABELS = { oscA: 'OSC A', filter: 'FILTER', ampEnv: 'ENV1', lfo1: 'LFO1', mod: 'LFO1のつなぎ先と深さ', master: 'OUT' };
const KIND_LABELS = { learn: '実験', guide: 'レシピ', challenge: '再現' };
const KIND_HINTS = {
  learn: 'ノブを動かして、何が起きるか確かめる',
  guide: '手順どおりに、1つの音を作る',
  challenge: 'お手本を耳で聴いて、自分で作る',
};
const MODE_DESCRIPTIONS = {
  play: '使う — 自由に音を作って弾く場所。鍵盤で鳴らしながらノブを回すと、下の説明パネルが解説します',
  make: '鍛える — ノブを1つ動かす実験から、耳で音を再現する課題まで、クエストを順番に進めます',
};
// ヒントラダー・近さ枠の対象となる「答え合わせ」ブロック名 → 実ラックのDOM要素id。
// modには専用のラック区画が無く、配線・深さの操作はLFO1ブロック内で行うため同じ要素にまとめる
const BLOCK_DOM_ID = { oscA: 'block-oscA', filter: 'block-filter', ampEnv: 'block-amp', lfo1: 'block-lfo1', mod: 'block-lfo1', master: 'block-out' };
const PROXIMITY_RACK_IDS = ['block-oscA', 'block-filter', 'block-amp', 'block-lfo1', 'block-out'];
const HINT_LABELS = ['聴きどころ', '注目ブロック', '具体的な操作'];
// お手本の点線の説明（レシピと再現の欄に出す）
const GHOST_NOTE = '点線＝お手本の形。「お手本」を聴くと、波形・スペクトルに点線で残り、自分の音と重ねて見比べられます。';

// 道のり（数・つぎの一歩・地図）とランク。どちらも完了記録だけから毎回計算する
function pathView() {
  return questPathView(QUEST_CHAPTERS, QUESTS, settings.recipesDone);
}
function playerRank() {
  return questPlayerRank(QUESTS, RECIPES, settings.recipesDone);
}
// クエストID → 地図のマス（{ quest, num, label: '2-3', state }）
function questCell(questId, view) {
  for (const row of (view || pathView()).rows) {
    const cell = row.cells.find((c) => c.quest.id === questId);
    if (cell) return cell;
  }
  return null;
}

// タブに進み具合を表示する（数字だけでも「鍛える」の全体量が見える）
function updateNavProgress() {
  const view = pathView();
  $('progressMake').textContent = `${view.done}/${view.total}`;
}

// 初回だけ「鍛える」への案内バナーを出す（閉じるか、クエストを1つでもクリアしたら出さない）
function updateIntroBanner() {
  const anyDone = pathView().done > 0;
  const wasHidden = $('introBanner').hidden;
  $('introBanner').hidden = !(lesson.view === 'play' && !settings.introSeen && !anyDone);
  // 表示状態が変わった＝レイアウトの高さが変わったので、オーバーレイの配線座標を計算し直す
  if (wasHidden !== $('introBanner').hidden) Viz.updateGeometry();
}

// 小さなDOM生成ヘルパー
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function refreshAfterPatchApply() {
  refreshAllVisuals();
  renderAssigned();
  updateModRing();
  Viz.updateGeometry();
}

// 発展的パラメーターのうち、挑戦中のクエストで触るものは「かんたん表示」でも表示する（has-modと同じ仕組み）。
// ステップごとに出し入れすると、回している最中や回し終えた直後にノブが目の前から消えるので、
// クエストを始めてから抜けるまで出したままにする（syncTrainLayout がまとめて切り替える）
function markLessonRequiredParams(ids) {
  const idSet = new Set(ids || []);
  for (const [pid, k] of knobEls) {
    k.wrap.classList.toggle('lesson-required', idSet.has(pid));
  }
}

// targetのキーに加えて、mod1.dstの値に対応する実ノブ（割当時にクリックする対象）も含める。
// これが無いと、かんたん表示では配線先のノブ（oscA.level/oscA.fine等）が非表示のままになり、
// ヒントの通りに操作しようとしても物理的にクリックできず詰んでしまう
function lessonRequiredParamIds(target) {
  const ids = new Set(Object.keys(target));
  const destKnob = DEST_TO_ASSIGN_KNOB[target['mod1.dst']];
  if (destKnob) ids.add(destKnob);
  return [...ids];
}

// 挑戦中のクエストで触るノブ。再現は課題のお手本から、実験・レシピは手順から決める
function questVisibleParamIds() {
  if (lesson.view !== 'make' || !lesson.quest) return [];
  return lesson.recipe ? lessonRequiredParamIds(lesson.recipe.target) : questUsedParamIds(lesson.quest);
}

// ---- いま触る部品を光らせる（実験・レシピのステップ） ----

function clearQuestFocus() {
  for (const node of document.querySelectorAll('.quest-focus')) node.classList.remove('quest-focus');
}

// いまのステップの focus（つまみのID、'@assign' =「LFO1をノブにつなぐ」ボタン、'@keys' = 鍵盤）を光らせる
function applyQuestFocus() {
  clearQuestFocus();
  const q = lesson.quest;
  if (lesson.view === 'make' && q && lesson.session && !lesson.session.finished) {
    const step = q.steps[lesson.session.stepIdx];
    // 手順は終わったが、手順に無いつまみがお手本からずれている: 戻すべきつまみを光らせる
    // （配線まわりは画面に直接のつまみが無いので、「つなぐ」ボタンを光らせる）
    const focus = lesson.stray.length > 0
      ? lesson.stray.map((id) => (HIDDEN_PARAMS.has(id) ? '@assign' : id))
      : (step && step.focus) || [];
    for (const f of focus) {
      const node = f === '@assign' ? $('assignBtn')
        : f === '@keys' ? $('kbWrap')
          : document.querySelector(`.param[data-param="${CSS.escape(f)}"]`);
      if (node) node.classList.add('quest-focus');
    }
  }
  Viz.updateGeometry();
}

// ---- 試聴（お手本 / いまの音 / 聴き比べ） ----
// 音を鳴らす・パッチを一時的に差し替える処理は、すべて stopAudition() で止められるようにする
// （ページを離れる・タブを切り替える・別のクエストを始める、のどれもが stopAudition() を呼ぶ）

// お手本・見本の再生中は、シンセ本体と手順の欄を操作できないようにする（エンジンのパッチが一時的に
// 差し替わっているため）。見た目（CSS）で止めるだけだと、キーボードや読み上げからは操作できてしまうので、
// inert も付ける。ロックで手放したフォーカスは、解いたときに元のボタンへ戻す
const LOCK_TARGET_IDS = ['signalRack', 'modRack', 'lessonPanel'];
let lockFocus = null;

function setAuditionLock(on) {
  if (on === document.body.classList.contains('audition-lock')) return;
  if (on) lockFocus = document.activeElement;
  document.body.classList.toggle('audition-lock', on);
  for (const id of LOCK_TARGET_IDS) $(id).inert = on;
  if (!on) {
    const back = lockFocus;
    lockFocus = null;
    if (back && back !== document.body && document.contains(back) && document.activeElement === document.body) {
      back.focus({ preventScroll: true });
    }
  }
}

// 聴き比べの「お手本→いまの音」連結タイマー。中断漏れがあると、別の操作の最中に
// 突然2本目の再生が始まってしまうため、stopAudition()で必ず破棄する
let compareTimer = null;
// お手本ゴーストの撮影予約タイマー。試聴が中断された後に発火すると、ユーザー自身の
// 音を「お手本」として焼き付けてしまうため、これも必ず破棄する
let ghostTimer = null;
let ghostCaptureToken = 0;

// clearTimeoutより先にコールバックが実行キューへ移っていても、古い世代の撮影を
// 無効化できるようトークンも進める
function cancelTargetGhostCapture() {
  ghostCaptureToken += 1;
  clearTimeout(ghostTimer);
  ghostTimer = null;
}

// お手本再生中であることをスコープの枠色でも示す（いま映っているのはお手本の音）
function setAuditionTargetView(on) {
  document.body.classList.toggle('audition-target', on);
}

function playAuditionPhrase(audition, opts) {
  releaseHeldPerformanceNotes();
  return SynthEngine.playPhrase(audition, opts);
}

// 試聴（お手本/いまの音）・くり返し・見本を中断し、UIロックも解除する
function stopAudition() {
  clearTimeout(compareTimer);
  compareTimer = null;
  cancelTargetGhostCapture();
  setAuditionTargetView(false);
  loopOn = false;
  SynthEngine.stopPhrase();
  stopDemo(); // 見本が書き換えたパッチも、ここで元へ戻す
  setAuditionLock(false);
  syncLoopButton();
}

// お手本フレーズの最終ノートの持続部（アタックの過渡が落ち着いた頃）で
// 波形/スペクトルのスナップショットを撮る予約を入れる
function scheduleTargetGhostCapture(audition) {
  return (i) => {
    if (i !== audition.notes.length - 1) return;
    cancelTargetGhostCapture();
    const token = ghostCaptureToken;
    ghostTimer = setTimeout(() => {
      ghostTimer = null;
      // 非表示タブではタイマーが大幅に遅延し得る。お手本パッチの復元後や
      // 新しい試聴へ移った後なら、現在のAnalyserをお手本として撮影しない
      if (token !== ghostCaptureToken || !SynthEngine.auditioning || document.hidden) return;
      Viz.captureTargetGhosts();
    }, audition.dur * 500);
  };
}

// お手本のパッチ。全体の音量（master.gain）は音色ではなく聴きやすさの設定なので、
// いまの自分の設定に合わせる（お手本だけ急に大きく・小さく聴こえないように）
function auditionPatch(targetPatch) {
  return Object.assign({}, targetPatch, { 'master.gain': SynthEngine.getPatch()['master.gain'] });
}

function auditionTarget(audition, targetPatch) {
  // 再生中はエンジンのパッチがお手本に一時差し替わるため、ノブ操作をロックする
  stopAudition();
  // 一時パッチへ切り替える前に、直前まで作っていた音をデバウンスを待たず保存する
  persistNow();
  setAuditionLock(true);
  setAuditionTargetView(true);
  const started = playAuditionPhrase(audition, {
    patch: auditionPatch(targetPatch),
    onNoteOn: scheduleTargetGhostCapture(audition),
    onDone: () => {
      cancelTargetGhostCapture();
      setAuditionTargetView(false);
      setAuditionLock(false);
    },
  });
  // 音声が使えない環境では再生が始まらず、終わりの合図（onDone）も来ない。ロックだけが残らないように解く
  if (started === undefined) stopAudition();
}

function auditionCurrent(audition) {
  stopAudition();
  // 「いまの音を聴く」も、自分の音を鳴らして確かめたことに数える（音声が使えず再生が始まらなかったときは数えない）
  if (playAuditionPhrase(audition) !== undefined) questOnPlay();
}

// 音色の記憶は数秒しか持たないため、お手本→いまの音を短い間隔で連続再生して
// 差をその場で聴き比べられるようにする
function auditionCompare(audition, targetPatch) {
  stopAudition();
  persistNow();
  setAuditionLock(true);
  setAuditionTargetView(true);
  $('roAction').textContent = 'お手本を再生中…';
  $('roDetail').textContent = 'つづけて、いまの音が鳴ります。違いを探しながら聴いてみましょう。';
  announceReadout();
  const started = playAuditionPhrase(audition, {
    patch: auditionPatch(targetPatch),
    onNoteOn: scheduleTargetGhostCapture(audition),
    onDone: () => {
      cancelTargetGhostCapture();
      setAuditionTargetView(false);
      compareTimer = setTimeout(() => {
        compareTimer = null;
        $('roAction').textContent = 'つづけて、いまの音…';
        announceReadout();
        playAuditionPhrase(audition, {
          onDone: () => setAuditionLock(false),
        });
      }, 400);
    },
  });
  if (started === undefined) stopAudition(); // 音声が使えない環境で、ロックだけが残らないようにする
}

// ---- くり返し: いまの音のフレーズを鳴らし続ける ----
// ノブを回している間ずっと音が鳴っていると、「触ったらこうなる」をその場で聴ける。
// 画面の鍵盤を押さえたままマウスでノブは回せないので、片手でも音を聴きながら触れるようにする

let loopOn = false;

function setLoop(on) {
  const aud = currentAudition();
  stopAudition(); // くり返し・試聴・見本を、いったんすべて止める
  if (on && aud) {
    loopOn = true;
    releaseHeldPerformanceNotes();
    const again = () => {
      if (!loopOn) return;
      // 音声が使えない環境では再生が始まらない。押したままの見た目だけが残らないように止める
      if (SynthEngine.playPhrase(aud.audition, { onDone: again }) === undefined) {
        loopOn = false;
        return;
      }
      questOnPlay(); // くり返しの音も、自分の音を鳴らして確かめたことに数える
    };
    again();
  }
  syncLoopButton();
}

function syncLoopButton() {
  const b = $('coachLoop');
  if (!b) return;
  b.setAttribute('aria-pressed', String(loopOn));
  // 色のわずかな違いだけでは、鳴らし続けているのかどうかが分かりにくい。印（↻ / ■）でも示す
  const icon = b.querySelector('.ico');
  if (icon) icon.textContent = loopOn ? '■' : '↻';
}

// ---- 見本: いまのステップの操作を、アプリが実演する ----
// チュートリアル動画の実演のように、「こう動かすと、こう変わる」を先に見てから自分の手でやり直せる。
// 実演の間はパッチを一時的に書き換えるが、終わったら（途中で止められても）必ず元へ戻す。
// 進行（ステップの完了）には数えない

const demo = {
  running: false,
  restore: null, // 実演の前のパッチ
  timers: [],
  raf: null,
  notes: [],     // 実演が鳴らしているノート
  marked: [],    // 強調表示している部品
  ghostHeld: false, // 変更前の波形（破線）を出したままにしているか
};

function paramWrap(id) {
  return document.querySelector(`.param[data-param="${CSS.escape(id)}"]`);
}

function demoMark(node) {
  if (!node) return;
  node.classList.add('demo-moving');
  demo.marked.push(node);
}

function demoUnmark(node) {
  if (!node) return;
  node.classList.remove('demo-moving');
  demo.marked = demo.marked.filter((x) => x !== node);
}

// 実演を止めて、パッチ・表示・ロックを元へ戻す（最後まで再生したときも、途中で止めたときもここを通る）
function stopDemo() {
  if (!demo.running) return;
  demo.running = false;
  for (const t of demo.timers) clearTimeout(t);
  demo.timers = [];
  if (demo.raf !== null) cancelAnimationFrame(demo.raf);
  demo.raf = null;
  for (const n of demo.notes) SynthEngine.noteOff(n);
  demo.notes = [];
  for (const node of demo.marked) node.classList.remove('demo-moving');
  demo.marked = [];
  // 途中で止められたとき、出したままの破線を片づける（出していないのに呼ぶと、前回の破線が2秒よみがえる）
  if (demo.ghostHeld) Viz.releaseGhosts();
  demo.ghostHeld = false;
  SynthEngine.applyPatch(demo.restore);
  demo.restore = null;
  document.body.classList.remove('demo-running', 'playing');
  setAuditionLock(false);
  refreshAfterPatchApply();
  renderCoach();
}

// 時間の形（ENV1）のつまみは、鳴らしっぱなしでは違いが聴こえない。操作の前と後で1音ずつ鳴らして聴き比べる
function demoUsesEnvelope(ids) {
  return ids.some((id) => id.startsWith('ampEnv.'));
}

function runStepDemo() {
  const q = lesson.quest;
  if (lesson.view !== 'make' || !q || !lesson.session || lesson.session.finished) return;
  const step = q.steps[lesson.session.stepIdx];
  const wasLooping = loopOn;
  stopAudition();
  exitAssignMode(); // つなぎ先を選んでいる途中で見本を始めても、選ぶ状態を残さない
  persistNow(); // 実演でパッチを書き換える前に、直前まで作っていた音を保存しておく
  const start = SynthEngine.getPatch();
  const changes = questStepChanges(step, start);
  const ids = Object.keys(changes).filter((id) => changes[id] !== start[id]);
  if (ids.length === 0) {
    // もう合っていて、実演する動きが無い。黙って何も起きないと壊れたように見えるので、理由を知らせる。
    // 鳴らしていた「くり返す」は、止めたままにしない
    $('roAction').textContent = '見本: このステップの操作は、もう合っています';
    $('roDetail').textContent = 'あとは、鍵盤か「いまの音」で音を鳴らして確かめましょう。';
    flashReadout();
    announceReadout();
    if (wasLooping) setLoop(true);
    return;
  }
  if (!SynthEngine.ensureAudio()) return;

  releaseHeldPerformanceNotes();
  demo.running = true;
  demo.restore = start;
  document.body.classList.add('demo-running');
  setAuditionLock(true);
  renderCoach();
  announceStatus('見本を再生します。ノブの動きと、音の変化を確かめてください。');

  const note = currentAudition().audition.notes[0];
  const at = (ms, fn) => {
    demo.timers.push(setTimeout(() => { if (demo.running) fn(); }, ms));
  };
  const noteOnDemo = () => {
    SynthEngine.noteOn(note);
    demo.notes.push(note);
    document.body.classList.add('playing');
  };
  const noteOffDemo = () => {
    SynthEngine.noteOff(note);
    demo.notes = demo.notes.filter((n) => n !== note);
    document.body.classList.remove('playing');
  };
  const wait = (ms) => (next) => at(ms, next);

  // つまみを、いまの値から手本の値までなめらかに回す
  const turn = (id, ms, withGhost) => (next) => {
    const wrap = paramWrap(id);
    demoMark(wrap);
    if (withGhost) {
      Viz.snapshotGhosts(); // 変更前の波形・スペクトルを破線で残し、変化を見比べられるようにする
      demo.ghostHeld = true;
    }
    const n0 = normParam(id, SynthEngine.getPatch()[id]);
    const n1 = normParam(id, changes[id]);
    const t0 = performance.now();
    const tick = () => {
      if (!demo.running) return;
      const k = Math.min(1, (performance.now() - t0) / ms);
      const eased = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      SynthEngine.applyParam(id, k < 1 ? denormParam(id, n0 + (n1 - n0) * eased) : changes[id]);
      refreshParamVisual(id);
      updateModRing(); // 揺れの範囲の輪は、つまみの位置や深さと一緒に動く
      if (k < 1) {
        demo.raf = requestAnimationFrame(tick);
      } else {
        demo.raf = null;
        if (withGhost) {
          Viz.releaseGhosts();
          demo.ghostHeld = false;
        }
        // 深さを動かし終えたら、つなぎ先の表示（深さ0%なら「揺れていません」）と、揺れを運ぶ線も合わせる
        if (id.startsWith('mod1.')) {
          renderAssigned();
          Viz.updateGeometry();
        }
        demoUnmark(wrap);
        next();
      }
    };
    demo.raf = requestAnimationFrame(tick);
  };

  // 選択肢（波形・タイプ）を切り替える
  const choose = (id) => (next) => {
    const wrap = paramWrap(id);
    demoMark(wrap);
    at(600, () => {
      SynthEngine.applyParam(id, changes[id]);
      refreshParamVisual(id);
      updateModRing();
      Viz.pulseScope(paramById(id).block);
      at(900, () => { demoUnmark(wrap); next(); });
    });
  };

  // 配線する:「LFO1をノブにつなぐ」→ つなぎ先のノブ、の順に光らせてからつなぐ
  const wire = () => (next) => {
    const dst = changes['mod1.dst'];
    const knobWrap = dst === 'none' ? null : paramWrap(DEST_TO_ASSIGN_KNOB[dst]);
    demoMark($('assignBtn'));
    at(800, () => {
      demoUnmark($('assignBtn'));
      demoMark(knobWrap);
      at(800, () => {
        demoUnmark(knobWrap);
        for (const id of ['mod1.src', 'mod1.amt', 'mod1.dst']) {
          if (id in changes) SynthEngine.applyParam(id, changes[id]);
        }
        refreshAfterPatchApply();
        next();
      });
    });
  };

  const envelope = demoUsesEnvelope(ids);
  const wiring = ids.includes('mod1.dst');
  // 鍵盤を離したあとの余韻が消えるまでの待ち時間。余韻が鳴っている間に元のパッチへ戻すと、
  // 余韻の音色が「変える前の音」に変わってしまう（リリースの長い音ほど目立つ）。
  // 音量は「リリース」の時間で約5%まで下がる（synth-engine.js の noteOff）。短く打ち切ると、リリースを
  // 最大（6秒）にしている人では余韻が2割以上残ったまま戻ってしまうので、リリースの長さだけ待つ
  const tail = (patch) => patch['ampEnv.release'] * 1000 + 400;
  const actions = [];
  for (const id of ids) {
    if (wiring && id.startsWith('mod1.')) continue; // 配線は下でまとめて実演する
    const def = paramById(id);
    if (def.type === 'enum') actions.push(choose(id));
    else actions.push(turn(id, envelope ? 900 : 1700, !envelope));
  }
  if (wiring) actions.push(wire());

  const steps = [];
  if (envelope) {
    // 操作の前に1音 → つまみを回す → 操作の後に1音。余韻が消えるまで待ってから次へ進む
    steps.push((next) => { noteOnDemo(); at(900, () => { noteOffDemo(); at(tail(start), next); }); });
    steps.push(...actions);
    steps.push(wait(300));
    steps.push((next) => {
      const now = SynthEngine.getPatch();
      const hold = Math.min(3000, Math.max(1200, (now['ampEnv.attack'] + now['ampEnv.decay']) * 1000 + 400));
      noteOnDemo();
      at(hold, () => { noteOffDemo(); at(tail(now), next); });
    });
  } else {
    // 音を鳴らしたまま、つまみを回す。回し終えたあと、変わった音を少し聴かせる
    steps.push((next) => { noteOnDemo(); at(600, next); });
    steps.push(...actions);
    steps.push(wait(wiring ? 2400 : 1400));
    steps.push((next) => { noteOffDemo(); at(tail(SynthEngine.getPatch()), next); });
  }

  let i = 0;
  const next = () => {
    if (!demo.running) return;
    const action = steps[i++];
    if (action) { action(next); return; }
    // 最後まで再生した: 起きたことを説明パネルに残してから、元の状態へ戻す
    // 配線の見本は「どこへつないだか」を説明する（副作用で入る深さ50%ではなく）
    const lastId = wiring ? 'mod1.dst' : ids[ids.length - 1];
    const d = describeChange(lastId, start[lastId], changes[lastId], SynthEngine.getPatch());
    stopAudition();
    if (d) {
      $('roAction').textContent = `見本: ${d.action}`;
      $('roDetail').innerHTML = readoutDetailHtml(d)
        + '<span class="after-demo">設定は元に戻しました。こんどは自分の手でやってみましょう。</span>';
      flashReadout();
      announceReadout();
    }
  };
  next();
}

// 挑戦中のクエストの試聴フレーズと、お手本のパッチ。
// レシピは、手順を終えた完成形がお手本になる（quest-engine.js が手順から導く）。実験にはお手本が無い
function currentAudition() {
  const q = lesson.quest;
  if (!q) return null;
  if (q.kind === 'challenge') {
    const r = lesson.recipe;
    return { audition: r.audition, target: Object.assign(defaultPatch(), r.init, r.target) };
  }
  return { audition: q.audition, target: q.kind === 'guide' ? questFinalPatch(q) : null };
}

// 試聴ボタンの並び。お手本のあるクエスト（レシピ・再現）は3つ、実験は「いまの音」だけ。
// ボタンの名前は、画面の上の帯と同じにする（本文が「いまの音」と書いたとき、どちらのボタンでも見つかるように）
const AUDITION_LABELS = { target: '♪ お手本', current: '♪ いまの音', compare: '聴き比べ' };
const AUDITION_TITLES = {
  target: 'お手本の音を聴く',
  current: 'いまの音を1回鳴らす',
  compare: 'お手本と、いまの音を、つづけて聴く',
};

function buildAuditionButtons(audition, targetPatch) {
  const buttons = [];
  const add = (cls, key, onClick) => {
    const b = el('button', cls, AUDITION_LABELS[key]);
    b.type = 'button';
    b.title = AUDITION_TITLES[key];
    b.addEventListener('click', onClick);
    buttons.push(b);
  };
  if (targetPatch) add('primary', 'target', () => auditionTarget(audition, targetPatch));
  add(targetPatch ? null : 'primary', 'current', () => auditionCurrent(audition));
  if (targetPatch) add(null, 'compare', () => auditionCompare(audition, targetPatch));
  return buttons;
}

// ---- タブの切り替えと、画面の出し分け ----

// 道のり・いまやることの帯・シンセ本体の表示を、いまの状態（タブ・挑戦中かどうか）に合わせる
function syncTrainLayout() {
  const train = lesson.view === 'make';
  const home = train && !lesson.quest;
  const wasHome = document.body.classList.contains('train-home');
  // 道のりの画面では鍵盤を隠す。押さえたままの音が、見えない鍵盤で鳴り続けないように離す
  if (home && !wasHome) releaseHeldPerformanceNotes();
  document.body.classList.toggle('train-home', home);
  $('trainHome').hidden = !home;
  $('questCoach').hidden = !(train && lesson.quest);
  $('lessonPanel').hidden = !(train && lesson.quest);
  // 挑戦中のクエストで触るノブは、かんたん表示でも出しておく（クエストを抜けたら元の表示に戻す）
  markLessonRequiredParams(questVisibleParamIds());
  // 道のりの画面ではシンセ本体を隠している。表示に戻した直後は、大きさ0のまま止まっていた
  // スコープの解像度と配線の線を合わせ直す
  if (wasHome && !home) Viz.refreshLayout();
  else Viz.updateGeometry();
}

function applyView(view) {
  const prev = lesson.view;
  if (prev === view) return;
  stopAudition();
  if (prev === 'make') {
    clearProximityFrames();
    clearQuestFocus();
    clearTimeout(lesson.idleTimer);
    cancelQuestEval();
    Viz.clearTargetGhosts(); // 「使う」へ移ったらお手本の破線は不要
  }
  exitAssignMode();
  lesson.view = view;
  settings.view = view;
  saveSettings();
  for (const [id, v] of [['viewPlay', 'play'], ['viewMake', 'make']]) {
    $(id).classList.toggle('on', view === v);
    $(id).setAttribute('aria-pressed', String(view === v));
  }
  $('modeDesc').textContent = MODE_DESCRIPTIONS[view] || '';
  applyThemeForView(); // 明るさはタブごとに覚えている
  updateIntroBanner();
  syncTrainLayout();
  renderLesson();
  if (view === 'play') restoreOnboardPrompt();
  if (view === 'make' && lesson.quest && !lesson.done) {
    if (lesson.recipe) {
      applyProximityFrames();
      armStallTimer();
    } else {
      applyQuestFocus();
      // タブを離れるときに、待っていた判定（手が止まってからの確認）を止めている。
      // 戻ってきたら、いまの状態でもう一度確かめる
      scheduleQuestEval(0);
    }
  }
  // バナー・クエストの表示切替でラックの中身（発展ノブの表示）が変わるため、
  // オーバーレイの配線座標（ENV1→AMP線・LFOモジュレーション線）を計算し直す
  Viz.updateGeometry();
}

// 描き直す前に、フォーカスのあるボタンを覚えておく。描き直すと要素が作り直されてフォーカスが消え、
// キーボードで操作している人が毎回最初からたどり直すことになるため、同じ役目のボタンへ戻す
function captureFocus(container) {
  const active = document.activeElement;
  if (!active || !container.contains(active)) return null;
  return active.id ? { id: active.id } : { tag: active.tagName, text: active.textContent };
}

function restoreFocus(container, key) {
  if (!key) return;
  const node = key.id
    ? document.getElementById(key.id)
    : [...container.querySelectorAll(key.tag)].find((n) => n.textContent === key.text);
  if (node && container.contains(node)) node.focus({ preventScroll: true });
}

function renderLesson() {
  const home = $('trainHome');
  const body = $('lessonBody');
  const homeFocus = captureFocus(home);
  const bodyFocus = captureFocus(body);
  renderTrainHome();
  renderCoach();
  body.innerHTML = '';
  if (lesson.view === 'make' && lesson.quest) {
    if (lesson.quest.kind === 'challenge') renderChallenge(body);
    else renderStepQuest(body);
  }
  restoreFocus(home, homeFocus);
  restoreFocus(body, bodyFocus);
}

// ---- 近さ枠: targetに関わる実ブロックの縁を、近づくほど太く・強く見せる（色は使わない） ----

function clearProximityFrames() {
  for (const id of PROXIMITY_RACK_IDS) resetProximity($(id));
}

function applyProximityFrames() {
  if (!lesson.recipe) { clearProximityFrames(); return; }
  const patch = SynthEngine.getPatch();
  // 枠を出すのは、課題で動かすブロックと、課題に出てこないのにお手本からずれているブロック。
  // 近さは、お手本の全体と比べて決める（答え合わせと同じ基準）
  const full = recipeFullTarget(lesson.recipe);
  const blocks = new Set(recipeTargetBlocks(lesson.recipe.target)
    .concat(recipeJudgeAll(patch, full, lesson.recipe.tol)));
  const domCloseness = {};
  for (const block of blocks) {
    const domId = BLOCK_DOM_ID[block];
    const c = recipeBlockCloseness(patch, full, block);
    // 1つのDOM要素に複数のブロックが重なる場合（mod+lfo1）は、厳しい方の近さを見せる
    domCloseness[domId] = domId in domCloseness ? Math.min(domCloseness[domId], c) : c;
  }
  for (const id of PROXIMITY_RACK_IDS) {
    const target = domCloseness[id];
    if (target === undefined) resetProximity($(id));
    else setProximity($(id), target);
  }
}

// color-mix() が使えないブラウザでは、box-shadow の指定がまるごと無効になって光が出ない。
// そのときは濃さを変えず、広がりだけを近さに合わせる
const HAS_COLOR_MIX = typeof CSS !== 'undefined' && CSS.supports
  && CSS.supports('color', 'color-mix(in srgb, red 50%, transparent)');

function setProximity(blockEl, closeness) {
  blockEl.style.borderWidth = (2 + closeness * 3.5) + 'px';
  // 光の色は基調色（テーマの変数）から作る。濃さだけを近さに合わせて変える
  const glow = HAS_COLOR_MIX
    ? `color-mix(in srgb, var(--accent-soft) ${Math.round(closeness * 50)}%, transparent)`
    : 'var(--accent-soft)';
  blockEl.style.boxShadow = closeness > 0.5
    ? `0 0 ${((HAS_COLOR_MIX ? 6 : 3) * closeness).toFixed(1)}px ${glow}`
    : 'none';
}

function resetProximity(blockEl) {
  blockEl.style.borderWidth = '';
  blockEl.style.boxShadow = '';
}

// ---- 停滞検知: しばらく操作が無く、直近の答え合わせも不一致のままなら、そっとヒントを促す ----

function armStallTimer() {
  if (lesson.idleTimer) clearTimeout(lesson.idleTimer);
  lesson.idleTimer = setTimeout(() => {
    if (lesson.recipe && !lesson.done && lesson.mismatch && lesson.mismatch.length > 0) {
      const nudge = $('stallNudge');
      if (nudge) nudge.classList.add('show');
    }
  }, 15000);
}

function resetStallTimer() {
  const nudge = $('stallNudge');
  if (nudge) nudge.classList.remove('show');
  armStallTimer();
}

// ---- 道のりの画面（ランク・つづきから・地図・選んだクエスト） ----

// ランクの印。シンセのノブの形で、外周の弧が「全クエストの点に対する、いまの点の割合」を示す
function rankEmblem(rank) {
  const frac = rank.total > 0 ? rank.points / rank.total : 0;
  const wrap = el('div', `th-emblem rank-${rank.rank}`);
  wrap.setAttribute('aria-hidden', 'true');
  wrap.innerHTML = `
    <svg viewBox="0 0 72 72">
      <path class="em-track" d="${arcPath(30, -135, 135)}" stroke-width="6"/>
      <path class="em-value" d="${arcPath(30, -135, -135 + 270 * frac)}" stroke-width="6"/>
      <circle class="em-face" cx="36" cy="36" r="21"/>
      <text class="em-letter" x="36" y="37">${rank.rank}</text>
    </svg>`;
  return wrap;
}

function rankBadge(rankLetter, small) {
  return el('span', `rank-badge rank-${rankLetter}` + (small ? ' sm' : ''), rankLetter);
}

function cellStateText(state) {
  return state === 'done' ? 'クリア済み' : state === 'next' ? 'つぎはここ' : 'まだ';
}

function renderTrainHome() {
  const root = $('trainHome');
  root.innerHTML = '';
  if (lesson.view !== 'make' || lesson.quest) return;
  const view = pathView();
  const rank = playerRank();

  // いちばん上: ランクと、つぎの一歩
  const top = el('div', 'th-top');
  top.appendChild(rankEmblem(rank));
  // 見出しを付けておくと、読み上げで「見出しをたどる」操作ができる（画面の見た目は変えない）
  const rankLine = el('h2', `th-rank rank-${rank.rank}`);
  rankLine.innerHTML = `シンセランク <b>${rank.rank}</b>`;
  top.appendChild(rankLine);
  const sub = el('div', 'th-rank-sub');
  if (rank.rank === 'E') sub.textContent = '最初のクエストをクリアすると、D ランクになります。';
  else if (rank.next) sub.innerHTML = `つぎの ${rank.next} ランクまで、あと <b>${rank.toNext}</b> ポイント。むずかしいクエストほど、多くたまります。`;
  else sub.textContent = 'いちばん上のランクに到達しました。';
  top.appendChild(sub);
  const go = el('div', 'th-go');
  if (view.next) {
    const cell = questCell(view.next.id, view);
    const info = questInfo(view.next, RECIPES);
    const btn = el('button', 'btn-primary');
    btn.type = 'button';
    btn.id = 'thContinue';
    btn.appendChild(el('span', null, view.done === 0 ? '▶ はじめる' : '▶ つづきから'));
    btn.appendChild(el('small', null, `${cell.label} ${KIND_LABELS[view.next.kind]}「${info.title}」`));
    btn.addEventListener('click', () => startQuest(view.next));
    go.appendChild(btn);
  } else {
    go.appendChild(el('span', 'th-all', '全クエスト達成'));
  }
  const goal = el('span', 'th-goal');
  goal.innerHTML = `ゴールまで <b>${view.done}</b> / ${view.total}`;
  go.appendChild(goal);
  top.appendChild(go);
  root.appendChild(top);

  // 地図: 章ごとの行
  root.appendChild(el('h2', 'sr-only', 'クエストの地図'));
  const selectedId = lesson.selected && questCell(lesson.selected, view)
    ? lesson.selected
    : (view.next ? view.next.id : view.rows[0].cells[0].quest.id);
  const map = el('div', 'th-map');
  view.rows.forEach((row, i) => {
    const rowEl = el('div', 'th-row' + (row.total > 0 && row.done === row.total ? ' all' : ''));
    rowEl.setAttribute('role', 'group');
    rowEl.setAttribute('aria-label', `第${i + 1}章 ${row.chapter.title}（${row.done}/${row.total} クリア）`);
    const name = el('h3', 'th-row-name');
    name.appendChild(el('span', 'num', String(i + 1)));
    name.appendChild(document.createTextNode(row.chapter.title));
    name.appendChild(el('small', null, row.chapter.sub));
    rowEl.appendChild(name);
    const cells = el('div', 'th-cells');
    for (const cell of row.cells) {
      const rankLetter = questRank(cell.quest, RECIPES);
      const info = questInfo(cell.quest, RECIPES);
      const b = el('button', `th-cell rank-${rankLetter} ${cell.state}`);
      b.appendChild(el('span', 'n', String(cell.num)));
      // 難しさ（ランク）は色だけでなく、右下の文字でも示す（読み上げには aria-label で伝えている）
      const letter = el('span', 'r', rankLetter);
      letter.setAttribute('aria-hidden', 'true');
      b.appendChild(letter);
      b.type = 'button';
      b.dataset.quest = cell.quest.id;
      b.title = `${cell.label} ${KIND_LABELS[cell.quest.kind]}「${info.title}」`;
      b.setAttribute('aria-pressed', String(cell.quest.id === selectedId));
      b.setAttribute('aria-label',
        `${cell.label} ${KIND_LABELS[cell.quest.kind]} ${rankLetter}ランク ${info.title}（${cellStateText(cell.state)}）`);
      b.addEventListener('click', () => selectQuest(cell.quest.id));
      cells.appendChild(b);
    }
    rowEl.appendChild(cells);
    rowEl.appendChild(el('div', 'th-row-count', `${row.done}/${row.total}`));
    map.appendChild(rowEl);
  });
  root.appendChild(map);

  // 色と文字の意味（マスのランク＝クエストの難しさ。種類ごとに決まっている）。
  // いちばん上の「シンセランク」（自分がどこまで来たか）と同じ文字を使うので、こちらは難しさだと書いておく
  const legend = el('div', 'th-legend');
  legend.appendChild(el('span', 'th-legend-head', 'クエストの難しさ（マスの色と、右下の文字）:'));
  for (const [letters, kind] of [[['D'], 'learn'], [['C'], 'guide'], [['B', 'A', 'S'], 'challenge']]) {
    const item = el('span');
    for (const letter of letters) item.appendChild(rankBadge(letter, true));
    item.appendChild(document.createTextNode(`${KIND_LABELS[kind]}: ${KIND_HINTS[kind]}`));
    legend.appendChild(item);
  }
  root.appendChild(legend);

  const detail = el('div');
  detail.id = 'thDetail';
  root.appendChild(detail);
  placeQuestDetail(selectedId);
  renderQuestDetail(selectedId, view);
}

// 選んだクエストの説明は、そのマスがある章の行のすぐ下に置く。
// 地図と凡例の後ろに置くと、上の章のマスを選んだとき、説明が画面の外に出て「押しても何も起きない」ように見える
function placeQuestDetail(questId) {
  const detail = $('thDetail');
  const cellBtn = document.querySelector(`#trainHome .th-cell[data-quest="${CSS.escape(questId)}"]`);
  const rowEl = cellBtn && cellBtn.closest('.th-row');
  if (detail && rowEl) rowEl.after(detail);
}

// 地図でマスを選ぶ。選んだクエストの説明と「はじめる」ボタンを、その章のすぐ下に出す
function selectQuest(questId) {
  lesson.selected = questId;
  for (const b of document.querySelectorAll('#trainHome .th-cell')) {
    b.setAttribute('aria-pressed', String(b.dataset.quest === questId));
  }
  placeQuestDetail(questId);
  renderQuestDetail(questId);
  const cell = questCell(questId);
  if (!cell) return;
  const detail = $('thDetail');
  if (detail && detail.scrollIntoView) detail.scrollIntoView({ block: 'nearest' });
  const info = questInfo(cell.quest, RECIPES);
  announceStatus(joinSentences(`${cell.label} ${KIND_LABELS[cell.quest.kind]}「${info.title}」を選びました`, info.goal));
}

function renderQuestDetail(questId, view) {
  const box = $('thDetail');
  if (!box) return;
  const cell = questCell(questId, view);
  if (!cell) { box.innerHTML = ''; return; }
  const q = cell.quest;
  const info = questInfo(q, RECIPES);
  const rankLetter = questRank(q, RECIPES);
  box.className = `th-detail rank-${rankLetter}`;
  box.innerHTML = '';
  const head = el('div', 'th-detail-head');
  head.appendChild(rankBadge(rankLetter));
  head.appendChild(el('span', 'kind-tag', KIND_LABELS[q.kind]));
  const title = el('h3', 'th-detail-title');
  title.appendChild(el('span', 'num', cell.label));
  title.appendChild(document.createTextNode(info.title));
  head.appendChild(title);
  if (cell.state === 'done') head.appendChild(el('span', 'th-detail-state', '✓ クリア済み'));
  else if (cell.state === 'next') head.appendChild(el('span', 'th-detail-state', 'つぎはここ'));
  box.appendChild(head);
  box.appendChild(el('div', 'th-detail-goal', `${info.goal}（${KIND_HINTS[q.kind]}）`));
  const actions = el('div', 'th-detail-actions');
  const start = el('button', cell.state === 'next' ? 'btn-primary' : 'btn-quiet',
    cell.state === 'done' ? 'もう一度やる' : 'このクエストをはじめる');
  start.type = 'button';
  start.addEventListener('click', () => startQuest(q));
  actions.appendChild(start);
  box.appendChild(actions);
}

// ---- 挑戦中: いまやること（画面の上に残る帯） ----

function renderCoach() {
  const box = $('questCoach');
  const focusKey = captureFocus(box);
  box.innerHTML = '';
  const q = lesson.quest;
  if (lesson.view !== 'make' || !q) return;
  const cell = questCell(q.id);
  const info = questInfo(q, RECIPES);
  const rankLetter = questRank(q, RECIPES);
  box.className = `rank-${rankLetter}`;
  box.appendChild(rankBadge(rankLetter));

  const main = el('div', 'coach-main');
  main.appendChild(el('div', 'coach-title', `${cell ? cell.label + ' ' : ''}${KIND_LABELS[q.kind]}「${info.title}」`));
  let say;
  let note;
  let noteMore = null; // 説明のあとに、行を変えて添える一言（クリアしたときの「持ち帰る一言」）
  let noteClass = 'coach-note';
  if (lesson.done) {
    say = 'クリア！';
    const insight = q.kind === 'challenge' ? lesson.recipe.insight : q.insight;
    // 最後のステップの説明は、シンセ本体の下の手順の一覧にしか出ない。帯でも読めるようにする
    if (lesson.session && lesson.lastLearned) {
      note = `✓ ${lesson.lastLearned}`;
      noteMore = insight;
    } else {
      note = insight;
    }
    noteClass += ' ok';
  } else if (q.kind === 'challenge') {
    say = 'お手本を聴いて、同じ音を作りましょう';
    note = lesson.mismatch === null
      ? '「お手本」を聴く → ノブを動かす →「答え合わせ」を押す、の順に進めます。'
      : mismatchText(lesson.mismatch);
  } else {
    const step = q.steps[lesson.session.stepIdx];
    say = step.say;
    if (lesson.stray.length > 0) {
      say = '手順に無い設定を、元に戻そう';
      note = `お手本とちがう音になっています。動いているところ: ${strayNames()}。`;
      noteClass += ' warn';
    } else if (demo.running) {
      note = '見本を再生中… ノブの動きと、音・表示の変化を確かめてください。終わると元の位置に戻ります。';
    } else if (lesson.needPlay) {
      note = 'ここまでの操作は合っています。鍵盤か「いまの音」で、音を鳴らして確かめましょう。';
      noteClass += ' ok';
    } else if (lesson.regressedTo !== null) {
      note = 'お手本とずれているところがありました。このステップを、もう一度合わせましょう。';
      noteClass += ' warn';
    } else if (lesson.lastLearned) {
      note = `✓ ${lesson.lastLearned}`;
      noteClass += ' ok';
    } else {
      note = q.intro;
    }
  }
  main.appendChild(el('div', 'coach-say', say));
  const noteEl = el('div', noteClass, note);
  if (noteMore) noteEl.appendChild(el('span', 'keep', noteMore));
  main.appendChild(noteEl);
  box.appendChild(main);

  const side = el('div', 'coach-side');
  // 試聴ボタンは帯にも置く。手順や答え合わせの欄はシンセ本体の下にあり、スマートフォンでは
  // ノブを回しながら押しに行けないため
  const aud = currentAudition();
  const acts = el('div', 'coach-actions');
  const addAct = (id, label, title, onClick, cls) => {
    const b = el('button', cls || 'btn-quiet', label);
    b.type = 'button';
    b.id = id; // 描き直しのあとも、同じ役目のボタンへフォーカスを戻すための目印
    b.title = title;
    b.addEventListener('click', onClick);
    acts.appendChild(b);
  };
  // 見本: いまのステップの操作を、アプリが実演する（つまみを操作するステップだけ）
  if (lesson.session && !lesson.session.finished && lesson.stray.length > 0) {
    addAct('coachReset', '元に戻す', '手順に無い設定を、お手本の位置に戻す', resetStrayParams);
  } else if (lesson.session && !lesson.session.finished) {
    const step = q.steps[lesson.session.stepIdx];
    if (demo.running) {
      addAct('coachDemo', '■ 見本を止める', '見本の再生を止めて、元の状態に戻す', stopAudition);
    } else if (questParamConds(step).length > 0 && !lesson.needPlay) {
      // もう合っていて、あとは鳴らすだけのときは出さない（実演する動きが無く、押しても何も起きない）
      addAct('coachDemo', '▷ 見本', 'このステップの操作を、アプリが実演します（終わると元に戻ります）', runStepDemo);
    }
  }
  if (aud.target) addAct('coachTarget', AUDITION_LABELS.target, AUDITION_TITLES.target, () => auditionTarget(aud.audition, aud.target));
  addAct('coachNow', AUDITION_LABELS.current, AUDITION_TITLES.current, () => auditionCurrent(aud.audition));
  // くり返し: 鳴らし続けながらノブを回せる
  const loopBtn = el('button', 'btn-quiet');
  loopBtn.type = 'button';
  loopBtn.id = 'coachLoop';
  loopBtn.title = 'いまの音を鳴らし続ける（もう一度押すと止まります）';
  const loopIcon = el('span', 'ico');
  loopIcon.setAttribute('aria-hidden', 'true');
  loopBtn.appendChild(loopIcon);
  loopBtn.appendChild(document.createTextNode('くり返す'));
  loopBtn.addEventListener('click', () => setLoop(!loopOn));
  acts.appendChild(loopBtn);
  // 手順や答え合わせの欄はシンセ本体の下にある。次に押すボタンを、帯にも置く
  if (lesson.done) {
    const view = pathView();
    if (view.next) {
      const nextCell = questCell(view.next.id, view);
      addAct('coachNext', 'つぎへ ▶', `つぎのクエスト（${nextCell.label} ${questInfo(view.next, RECIPES).title}）を始める`,
        () => startQuest(view.next), 'btn-go');
    } else {
      addAct('coachNext', '道のりへ', '道のりの画面へ戻る', exitQuest, 'btn-go');
    }
  } else if (q.kind === 'challenge') {
    // お手本の再生中に押されたら、先に再生を止めて自分の音へ戻してから確かめる。
    // 自分の音の「くり返す」は止めない（手順の欄の「答え合わせ」と同じ動きにする）
    addAct('coachCheck', '答え合わせ', 'いまの音が、お手本と同じか確かめる', () => {
      if (SynthEngine.auditioning) stopAudition();
      doCheck();
    }, 'btn-go');
  }
  side.appendChild(acts);
  if (lesson.session) {
    const s = lesson.session;
    const dots = el('div', 'coach-dots');
    q.steps.forEach((step, i) => {
      dots.appendChild(el('i', lesson.stray.length > 0 ? 'done' : stepState(s, i)));
    });
    side.appendChild(dots);
    side.appendChild(el('div', 'coach-count',
      s.finished ? `${q.steps.length} / ${q.steps.length}` : `ステップ ${s.stepIdx + 1} / ${q.steps.length}`));
  }
  box.appendChild(side);
  syncLoopButton();

  // 狭い画面では、帯がシンセ本体を隠しすぎないよう、説明を3行で切っている（styles.css）。
  // 切れているときだけ「続きを読む」を出し、押すと帯の中で全文を読めるようにする。
  // 説明の文が変わったら（次のステップへ進んだら）、自動でたたむ
  const noteKey = noteEl.textContent;
  if (lesson.noteOpen !== noteKey) lesson.noteOpen = null;
  const open = lesson.noteOpen === noteKey;
  noteEl.classList.toggle('open', open);
  if (open || noteEl.scrollHeight > noteEl.clientHeight + 2) {
    const more = el('button', 'coach-more', open ? '▲ たたむ' : '▼ 続きを読む');
    more.type = 'button';
    more.id = 'coachMore';
    more.setAttribute('aria-expanded', String(open));
    more.addEventListener('click', () => {
      lesson.noteOpen = open ? null : noteKey;
      renderCoach();
    });
    main.appendChild(more);
  }
  restoreFocus(box, focusKey);
  // フォーカスしていたボタンが、描き直しで無くなった（見本・続きを読む・答え合わせ は、状態によって出ない）。
  // 帯の中の、いつもあるボタンへ移す。クリアしたときは「つぎへ」へ
  if (focusKey && (!document.activeElement || document.activeElement === document.body)) {
    const fallback = $('coachNext') || $('coachNow');
    if (fallback) fallback.focus({ preventScroll: true });
  }
}

// 帯の更新を短い点滅で知らせる（アニメーションを毎回リスタートさせる）
function flashCoach() {
  const box = $('questCoach');
  box.classList.remove('flash');
  void box.offsetWidth;
  box.classList.add('flash');
}

// ステップの表示状態。戻されたあと（stepIdx < reached）は、先のステップも「済み」のまま見せる
function stepState(session, i) {
  if (session.finished) return 'done';
  if (i === session.stepIdx) return 'now';
  return i < session.reached ? 'done' : 'todo';
}

// ---- 挑戦中の表示（共通部品） ----

// 見出し: ランク・種類・題名と、道のりへ戻るボタン
function questHead(q) {
  const cell = questCell(q.id);
  const info = questInfo(q, RECIPES);
  const rankLetter = questRank(q, RECIPES);
  const head = el('div', `quest-head rank-${rankLetter}`);
  head.appendChild(rankBadge(rankLetter));
  head.appendChild(el('span', 'kind-tag', KIND_LABELS[q.kind]));
  const h2 = el('h2');
  if (cell) h2.appendChild(el('span', 'num', cell.label));
  h2.appendChild(document.createTextNode(info.title));
  head.appendChild(h2);
  const back = el('button', 'btn-quiet', '道のりへ戻る');
  back.type = 'button';
  back.style.marginLeft = 'auto';
  back.addEventListener('click', exitQuest);
  head.appendChild(back);
  return head;
}

// クリアの表示: 持ち帰る一言・ランクアップ・つぎの行き先
function questDoneBox(insight) {
  const wrap = el('div');
  // クリア後も自由にノブを動かしてよい（できた音はそのまま使える）ため、以後の操作で
  // 実態と食い違う表示（近さ枠・光らせる部品）は残さない
  const sweep = el('div', 'sweep-line run');
  sweep.appendChild(el('div', 'sweep-fill'));
  wrap.appendChild(sweep);

  const doneBox = el('div', 'lesson-done show');
  doneBox.appendChild(el('div', 'ld-title', 'クエストクリア'));
  doneBox.appendChild(el('div', 'ld-insight', insight));
  if (lesson.rankUp) {
    const up = el('div', `ld-rank up rank-${lesson.rankUp.to}`);
    up.appendChild(document.createTextNode('ランクアップ'));
    up.appendChild(rankBadge(lesson.rankUp.from, true));
    up.appendChild(document.createTextNode('→'));
    up.appendChild(rankBadge(lesson.rankUp.to));
    doneBox.appendChild(up);
  }
  const nav = el('div', 'lesson-actions');
  nav.style.justifyContent = 'center';
  const view = pathView();
  if (view.next) {
    const cell = questCell(view.next.id, view);
    const nextBtn = el('button', 'primary', `つぎのクエストへ（${cell.label} ${questInfo(view.next, RECIPES).title}）`);
    nextBtn.type = 'button';
    nextBtn.id = 'doneNext';
    nextBtn.addEventListener('click', () => startQuest(view.next));
    nav.appendChild(nextBtn);
  }
  const homeBtn = el('button', null, '道のりへ戻る');
  homeBtn.type = 'button';
  homeBtn.addEventListener('click', exitQuest);
  nav.appendChild(homeBtn);
  const playBtn = el('button', null, 'この音のまま「使う」へ');
  playBtn.type = 'button';
  playBtn.addEventListener('click', () => applyView('play'));
  nav.appendChild(playBtn);
  doneBox.appendChild(nav);
  wrap.appendChild(doneBox);
  return wrap;
}

// ---- 実験・レシピ: 手順を1つずつ進める ----

function renderStepQuest(body) {
  const q = lesson.quest;
  const s = lesson.session;
  body.appendChild(questHead(q));
  body.appendChild(el('p', 'quest-goal', q.goal));
  body.appendChild(el('p', 'quest-intro', q.intro));

  const targetPatch = currentAudition().target;
  const actions = el('div', 'lesson-actions');
  for (const b of buildAuditionButtons(q.audition, targetPatch)) actions.appendChild(b);
  body.appendChild(actions);
  if (targetPatch && !s.finished) {
    body.appendChild(el('div', 'ghost-note', GHOST_NOTE));
  }

  if (s.finished) body.appendChild(questDoneBox(q.insight));

  const list = el('ol', 'q-steps');
  q.steps.forEach((step, i) => {
    // 手順に無いつまみがずれている間は、手順そのものは全部「済み」として見せる
    const state = lesson.stray.length > 0 ? 'done' : stepState(s, i);
    const li = el('li', `q-step ${state}` + (state === 'now' && lesson.regressedTo === i ? ' again' : ''));
    if (state === 'now') li.setAttribute('aria-current', 'step');
    li.appendChild(el('span', 'mark', state === 'done' ? '✓' : String(i + 1)));
    li.appendChild(el('div', 'say', step.say));
    if (state === 'done') li.appendChild(el('div', 'learned', step.learned));
    list.appendChild(li);
  });
  body.appendChild(list);
  if (lesson.stray.length > 0) {
    // 手順は全部できたが、手順に無いつまみが動いていて、お手本とちがう音になっている
    const warn = el('p', 'quest-note warn',
      `手順は全部できましたが、手順に無いところ（${strayNames()}）が動いていて、お手本とちがう音になっています。`);
    body.appendChild(warn);
    const reset = el('button', 'btn-primary', '手順に無い設定を元に戻す');
    reset.type = 'button';
    reset.id = 'strayReset';
    reset.addEventListener('click', resetStrayParams);
    body.appendChild(reset);
  } else if (!s.finished) {
    body.appendChild(el('p', 'quest-note',
      'ノブを動かして手を離すと、できたかどうかを自動で確かめます。光っている部品が、いま触るところです。'));
  }
}

// ずれている設定の名前（例: FILTERの「タイプ」、LFO1の「速さ」）。
// つなぐ元・つなぎ先は画面に直接の部品が無いので、まとめて「LFO1のつなぎ先」と呼ぶ
function strayNames() {
  const names = lesson.stray.map((id) => {
    if (HIDDEN_PARAMS.has(id)) return 'LFO1のつなぎ先';
    const def = paramById(id);
    const block = def.block === 'mod' ? 'LFO1' : (BLOCK_LABELS[def.block] || def.block);
    return `${block}の「${def.name}」`;
  });
  return [...new Set(names)].join('、');
}

// 手順に無いつまみを、お手本（完成形）の位置へ戻す
function resetStrayParams() {
  const q = lesson.quest;
  if (!q || !lesson.session || lesson.stray.length === 0 || SynthEngine.auditioning || demo.running) return;
  const final = questFinalPatch(q);
  for (const id of lesson.stray.slice()) setParam(id, final[id]);
  cancelQuestEval();
  evaluateQuest();
}

// つまみを動かしている最中に表示を切り替えると、指の下で画面が動いて操作しづらい。
// 手が止まってから（少し待ってから）判定する
let questEvalTimer = null;
let questEvalPending = null;    // 予約している判定 { at: 時刻（performance.now() の値）, byPlay: 音を鳴らしたことによる予約か }
let questEvalAfterDrag = false; // ノブを離すのを待っている判定があるか

function cancelQuestEval() {
  clearTimeout(questEvalTimer);
  questEvalTimer = null;
  questEvalPending = null;
  questEvalAfterDrag = false;
}

// byPlay = 音を鳴らしたことによる予約。先に「鳴らした」ことで入っている予約は、後ろへずらさない
// （ずらすと、1周が短い「くり返す」の再生中は判定が一度も走らない。決まりは quest-engine.js の questEvalDeadline）
function scheduleQuestEval(delayMs, byPlay) {
  const now = performance.now();
  const next = questEvalDeadline(questEvalTimer === null ? null : questEvalPending, now, delayMs, !!byPlay);
  clearTimeout(questEvalTimer);
  questEvalPending = next;
  questEvalTimer = setTimeout(evaluateQuest, Math.max(0, next.at - now));
}

// ノブのドラッグが終わった。つかんでいる間に見送った判定があれば、ここで確かめる
function lessonOnDragEnd() {
  if (!questEvalAfterDrag || activeKnobDrags.size > 0) return;
  questEvalAfterDrag = false;
  scheduleQuestEval(150);
}

function evaluateQuest() {
  questEvalTimer = null;
  questEvalPending = null;
  const q = lesson.quest;
  if (lesson.view !== 'make' || !q || !lesson.session || lesson.session.finished) return;
  // お手本や見本の再生中は、エンジンのパッチが一時的に差し替わっている。自分の音ではないので判定しない。
  // 待っていた判定を捨てると、再生が終わっても完了にならないままになるので、少しあとでやり直す
  if (SynthEngine.auditioning || demo.running) {
    scheduleQuestEval(500);
    return;
  }
  const patch = SynthEngine.getPatch();
  // 音が鳴っている最中（鍵盤を押さえたまま・くり返しの再生中）なら「鳴らして確かめた」に数える。
  // 鍵盤を押さえたまま次のステップへ進んだときに、押し直しを求めないため
  // ただしアタック・ディケイ・リリースは、押さえたままの音では違いが聴こえないので、弾き直しを待つ
  if (SynthEngine.playing && !questStepNeedsFreshNote(q.steps[lesson.session.stepIdx])) {
    lesson.session = questSessionPlayed(q, lesson.session, patch);
  }
  // ノブをつかんでいる間は、手を止めていても表示を切り替えない（つかんだまま手順が進むと、
  // 指の下で帯や手順が描き直される）。離したとき（lessonOnDragEnd）に確かめる。
  // 上の「鳴らして確かめた」の記録は、つかんでいる間にも付ける（鍵盤を押さえながらノブを合わせ、
  // 鍵盤を先に離した人に、もう一度鳴らすよう求めないため）
  if (activeKnobDrags.size > 0) {
    questEvalAfterDrag = true;
    return;
  }
  const r = questSessionAdvance(q, lesson.session, patch);
  lesson.session = r.session;
  const prevStray = lesson.stray;
  lesson.stray = r.stray;
  if (r.stray.length > 0) {
    // 手順のつまみは全部合っているが、手順に無いつまみがお手本からずれている（クリアにしない）。
    // 同じ状態のまま何度も知らせない
    lesson.needPlay = false;
    lesson.regressedTo = null;
    if (prevStray.join() === r.stray.join()) return;
    applyQuestFocus();
    renderLesson();
    flashCoach();
    announceStatus(joinSentences('手順は全部できましたが、手順に無いところが動いていて、お手本とちがう音になっています', `${strayNames()}を元に戻しましょう`));
    return;
  }
  const needPlay = !r.session.finished && stepWaitsForSound(q.steps[r.session.stepIdx], patch, r.session.events);
  if (r.completed.length === 0 && r.regressedTo === null) {
    // ステップは進まなかったが、「あとは鳴らすだけ」の状態に入った・抜けたときは帯の文言だけ更新する
    if (needPlay !== lesson.needPlay) {
      lesson.needPlay = needPlay;
      renderCoach();
    }
    return;
  }
  lesson.needPlay = needPlay;

  const lastStep = q.steps[r.completed[r.completed.length - 1]];
  if (lastStep) {
    lesson.lastLearned = lastStep.learned;
    if (lastStep.watch) Viz.pulseScope(lastStep.watch); // 説明の「どこを見るか」に合わせて表示を光らせる
  }
  lesson.regressedTo = r.regressedTo;
  if (r.session.finished) {
    completeQuest();
  }
  applyQuestFocus();
  renderLesson();
  flashCoach();
  if (r.session.finished) {
    // 最後のステップの説明も読み上げる（クリアの知らせだけだと、最後に何が起きたかが伝わらない）
    announceStatus(joinSentences('できました', lastStep && lastStep.learned, 'クエストクリア', q.insight));
    focusCoachNext();
  } else if (r.regressedTo !== null) {
    announceStatus(joinSentences('お手本とずれているところがありました',
      `ステップ${r.regressedTo + 1}をもう一度合わせましょう`, q.steps[r.regressedTo].say));
  } else {
    announceStatus(joinSentences('できました', lastStep.learned, `つぎ: ${q.steps[r.session.stepIdx].say}`));
  }
}

// クリアしたとき、フォーカスが行き場を失っていたら（押していたボタンが描き直しで無くなったら）、
// つぎの行き先のボタン（帯の「つぎへ」）へ移す。フォーカスが残っているときは動かさない
// （「♪ いまの音」を Enter で続けて押している人のフォーカスを奪うと、次の Enter でクリアの画面を飛ばしてしまう）
function focusCoachNext() {
  const active = document.activeElement;
  if (active && active !== document.body && document.contains(active)) return;
  const b = $('coachNext');
  if (b) b.focus({ preventScroll: true });
}

// つまみの条件はすべて満たしていて、あとは音を鳴らして確かめるだけの状態か
function stepWaitsForSound(step, patch, events) {
  const paramConds = questParamConds(step);
  return paramConds.length > 0
    && step.done.some((c) => c.ev)
    && paramConds.every((c) => questCondMet(c, patch))
    && !questStepMet(step, patch, events);
}

// 鍵盤や「いまの音を聴く」で、自分の音を鳴らした（「鳴らして確かめる」ステップの完了条件）
function questOnPlay() {
  if (lesson.view !== 'make' || !lesson.quest || !lesson.session || lesson.session.finished) return;
  if (SynthEngine.auditioning || demo.running) return; // お手本・見本の再生は、自分で鳴らしたことに数えない
  // つまみを合わせたあとの音だけを「確かめた」に数える（合わせる前に鳴らした音では、変化を聴いていない）
  lesson.session = questSessionPlayed(lesson.quest, lesson.session, SynthEngine.getPatch());
  // 鳴らした瞬間に表示を切り替えず、音を聴く間を少し置いてから進める。
  // 「くり返す」は周の頭ごとにここへ来るので、先に入っている予約は後ろへずらさない
  scheduleQuestEval(900, true);
}

// クリアの記録。ランクが上がったら、クリアの表示で知らせる
function completeQuest() {
  const before = playerRank().rank;
  settings.recipesDone[lesson.quest.id] = true;
  const after = playerRank().rank;
  lesson.rankUp = before !== after ? { from: before, to: after } : null;
  lesson.done = true;
  saveSettings();
  updateNavProgress();
  clearProximityFrames();
  if (lesson.idleTimer) clearTimeout(lesson.idleTimer);
}

// ---- 再現: お手本を耳で聴いて、答え合わせとヒントを頼りに自分で作る ----

function renderChallenge(body) {
  const r = lesson.recipe;
  const targetFull = currentAudition().target;
  body.appendChild(questHead(lesson.quest));
  body.appendChild(el('p', 'quest-goal', r.goal));

  const actions = el('div', 'lesson-actions');
  for (const b of buildAuditionButtons(r.audition, targetFull)) actions.appendChild(b);
  body.appendChild(actions);

  if (lesson.done) {
    body.appendChild(questDoneBox(r.insight));
    return;
  }

  // お手本ゴーストの説明（ノブの目標値は明かさず、音の指紋だけを見せている）
  body.appendChild(el('div', 'ghost-note', GHOST_NOTE));

  // 答え合わせ（いつでも押せる。ブロック単位のズレ件数だけを返し、パラメーター名や数値は明かさない）
  const checkRow = el('div', 'check-row');
  const checkBtn = el('button', 'check-btn', '答え合わせ');
  checkBtn.type = 'button';
  checkBtn.id = 'checkBtn';
  checkBtn.addEventListener('click', doCheck);
  const feedback = el('span', 'check-feedback',
    lesson.mismatch === null ? 'まだ答え合わせをしていません' : mismatchText(lesson.mismatch));
  checkRow.appendChild(checkBtn);
  checkRow.appendChild(feedback);
  body.appendChild(checkRow);

  const hintArea = el('div', 'hint-area');
  const hintBtn = el('button', 'hint-btn', hintButtonLabel());
  hintBtn.type = 'button';
  hintBtn.id = 'hintBtn';
  hintBtn.disabled = lesson.hints.length >= 3;
  hintBtn.addEventListener('click', revealNextHint);
  hintArea.appendChild(hintBtn);
  const nudge = el('div', 'stall-nudge', '行き詰まったら、ヒントを見てみましょう');
  nudge.id = 'stallNudge';
  hintArea.appendChild(nudge);
  const hintList = el('div', 'hint-list');
  for (const h of lesson.hints) {
    const item = el('div', 'hint-item');
    item.innerHTML = `<b>ヒント${lesson.hints.indexOf(h) + 1}: ${escapeHtml(h.label)}</b>${escapeHtml(h.text)}`;
    hintList.appendChild(item);
  }
  hintArea.appendChild(hintList);
  body.appendChild(hintArea);
}

function hintButtonLabel() {
  const n = lesson.hints.length;
  return n >= 3 ? 'ヒントを見る（3/3・すべて開きました）' : `ヒントを見る（${n + 1}/3）`;
}

// 現在のパッチをtargetと突き合わせ、ズレているブロック名（表示用ラベル）を返す。
// レシピが tol を持つ場合はそちらを優先する（チューニング課題など、既定より厳しい判定）
function currentMismatchBlocks() {
  if (!lesson.recipe) return [];
  // 課題で動かすつまみ（target）だけでなく、お手本の全体と突き合わせる。課題に出てこないつまみを
  // 動かした別の音（たとえばOSCのレベル0%＝無音）を、合格にしないため
  return recipeJudgeAll(SynthEngine.getPatch(), recipeFullTarget(lesson.recipe), lesson.recipe.tol);
}

// トレンド（前回の答え合わせとの比較）。どのパラメーターがどれだけ、は明かさず勢いだけ伝える
const TREND_TEXT = {
  closer: '前回より近づいています',
  farther: '前回より遠ざかっています',
  same: '前回からあまり変わっていません',
};

function mismatchText(off) {
  if (off.length === 0) return 'ズレなし';
  let s = `ズレているところが、あと ${off.length} か所あります: ${off.map((b) => BLOCK_LABELS[b] || b).join('、')}`;
  if (lesson.trend) s += `。${TREND_TEXT[lesson.trend]}`;
  return s;
}

// ヒント段階ごとの文言。段階0=抽象的な聴きどころ（レシピ固定）、段階1=注目ブロック名
// （その時点の答え合わせ結果から動的に生成）、段階2=ブロックごとの具体的な操作方針。
// 一度生成した文言は開いた時点で固定し、以後ノブを動かしても変わらない
function hintTextAt(r, levelIdx) {
  if (levelIdx === 0) return r.approach;
  const off = currentMismatchBlocks();
  if (off.length === 0) return 'いまのところ近づけているようです。答え合わせしてみましょう';
  if (levelIdx === 1) return `${off.map((b) => BLOCK_LABELS[b] || b).join('、')}のあたりに注目してみて`;
  // 課題に出てこないブロックがズレているときは、決まった文言で「動かさない」ことを伝える
  return off.map((b) => r.blockHints[b]
    || `${BLOCK_LABELS[b] || b}は、このお手本では最初の状態から動かしません。動かしたノブを、ダブルクリック（スマートフォンではダブルタップ）で元に戻してみて`).join('　/　');
}

function revealNextHint() {
  // CSSのpointer-events:noneに加え、二重の安全策としてJS側でもガードする
  // （お手本再生中はエンジンのパッチが一時的に差し替わっており、正しい判定ができない）
  if (!lesson.recipe || lesson.hints.length >= 3 || SynthEngine.auditioning) return;
  resetStallTimer();
  const levelIdx = lesson.hints.length;
  lesson.hints.push({ label: HINT_LABELS[levelIdx], text: hintTextAt(lesson.recipe, levelIdx) });
  const openedHint = lesson.hints[lesson.hints.length - 1];
  renderLesson();
  announceStatus(`${openedHint.label}。${openedHint.text}`);
}

function doCheck() {
  // CSSのpointer-events:noneに加え、二重の安全策としてJS側でもガードする
  // （お手本再生中はエンジンのパッチが一時的に差し替わっており、正しい判定ができない）
  if (!lesson.recipe || lesson.done || SynthEngine.auditioning) return;
  resetStallTimer();
  const off = currentMismatchBlocks();
  // 全体距離の推移から「近づいているか」の勢いを出す（2回目以降の不一致時のみ表示）
  const dist = recipeTotalDistance(SynthEngine.getPatch(), lesson.recipe.target);
  lesson.trend = (lesson.lastDistance === null || off.length === 0) ? null
    : (lesson.lastDistance - dist > 0.02 ? 'closer' : (dist - lesson.lastDistance > 0.02 ? 'farther' : 'same'));
  lesson.lastDistance = dist;
  lesson.mismatch = off;
  if (off.length === 0) completeQuest();
  renderLesson();
  if (off.length === 0) flashCoach();
  announceStatus(off.length === 0
    ? joinSentences('答え合わせ', 'クエストクリア', lesson.recipe.insight)
    : joinSentences('答え合わせ', mismatchText(off)));
  if (off.length === 0) focusCoachNext();
}

// ---- クエストの開始と終了 ----

function startQuest(q) {
  stopAudition();
  exitAssignMode(); // キーボードで「つなぐ」を押したまま別のクエストへ移ると、つなぎ先を選ぶ状態が残ってノブが動かなくなる
  cancelQuestEval();
  Viz.clearTargetGhosts(); // 前のクエストのお手本が残っていると混ざって見えるため消す
  clearProximityFrames();
  const recipe = q.kind === 'challenge' ? RECIPES.find((r) => r.id === q.recipe) : null;
  if (q.kind === 'challenge' && !recipe) return; // 内容の不整合（テストが検出する）。画面を壊さない
  const init = (recipe ? recipe.init : q.init) || {};
  const patch = Object.assign(defaultPatch(), init);
  // 全体の音量は音色ではなく聴きやすさの設定。クエストを始めるたびに既定へ戻すと、
  // 自分で合わせた音量が毎回変わってしまうので、クエストが指定しない限り引き継ぐ
  if (!('master.gain' in init)) patch['master.gain'] = SynthEngine.getPatch()['master.gain'];
  SynthEngine.applyPatch(patch);

  lesson.quest = q;
  lesson.recipe = recipe;
  lesson.session = recipe ? null : questSessionStart(q);
  lesson.regressedTo = null;
  lesson.lastLearned = null;
  lesson.needPlay = false;
  lesson.stray = [];
  lesson.hints = [];
  lesson.mismatch = null;
  lesson.lastDistance = null;
  lesson.trend = null;
  lesson.done = false;
  lesson.rankUp = null;
  lesson.selected = null;
  lesson.noteOpen = null;

  syncTrainLayout(); // 先にシンセ本体を表示してから、ノブの見た目と配線の線を合わせる
  refreshAfterPatchApply();
  renderLesson();
  if (recipe) {
    applyProximityFrames();
    armStallTimer();
  } else {
    applyQuestFocus();
  }
  window.scrollTo(0, 0);
  const info = questInfo(q, RECIPES);
  $('roAction').textContent = `${KIND_LABELS[q.kind]}「${info.title}」を開始`;
  $('roDetail').textContent = recipe
    ? 'お手本を聴いて、どこがどう違うか自分の耳で確かめてみましょう。'
    : '画面の上の帯に出る指示を、1つずつ進めます。光っている部品が、いま触るところです。';
  announceStatus(joinSentences(`${KIND_LABELS[q.kind]}「${info.title}」を開始`,
    recipe ? 'お手本を聴いて、同じ音を作りましょう' : q.steps[0].say));
  // 押したボタン（つづきから・はじめる・つぎへ）は、画面ごと消える。フォーカスを帯の最初のボタンへ移して、
  // キーボードで操作している人が画面の先頭からたどり直さなくて済むようにする
  const first = $('questCoach').querySelector('button');
  if (first) first.focus({ preventScroll: true });
}

// 道のりの画面へ戻る。作った音はそのまま残る（「使う」でも続けて触れる）
function exitQuest() {
  stopAudition();
  exitAssignMode();
  cancelQuestEval();
  Viz.clearTargetGhosts();
  clearProximityFrames();
  clearQuestFocus();
  if (lesson.idleTimer) clearTimeout(lesson.idleTimer);
  lesson.quest = null;
  lesson.recipe = null;
  lesson.session = null;
  lesson.done = false;
  lesson.rankUp = null;
  lesson.selected = null;
  syncTrainLayout();
  renderLesson();
  window.scrollTo(0, 0);
  // 全クエストを終えたあとは「つづきから」が無い。そのときは、地図で選ばれているマスへ移す
  const next = $('thContinue') || document.querySelector('#trainHome .th-cell[aria-pressed="true"]');
  if (next) next.focus({ preventScroll: true });
}

// ノブが動くたびに呼ばれる。再現は答え合わせやヒントの内容を変えず、近さ枠（実ブロックの縁の強調）
// だけをその場で更新する。実験・レシピは、手が止まってからステップの完了を確かめる
function lessonOnParamChange() {
  if (lesson.view !== 'make' || !lesson.quest || lesson.done) return;
  if (lesson.recipe) {
    resetStallTimer();
    applyProximityFrames();
  } else {
    scheduleQuestEval(350);
  }
}

// ---------- 表示モード（シンプル/フル）とテーマ ----------

function applyMode(mode) {
  settings.mode = mode;
  document.body.classList.toggle('simple', mode === 'simple');
  $('modeSimple').classList.toggle('on', mode === 'simple');
  $('modeFull').classList.toggle('on', mode === 'full');
  Viz.updateGeometry();
  saveSettings();
}

// 明るさはタブごとに覚える（使う = settings.theme / 鍛える = settings.themeTrain）。
// 既定は「使う」が暗い機材風、「鍛える」が明るい教材風で、どちらのタブにいるかがひと目で分かる
function applyThemeForView() {
  const root = document.documentElement;
  root.dataset.theme = lesson.view === 'make' ? settings.themeTrain : settings.theme;
  Viz.invalidateThemeCache(); // スコープ描画色のキャッシュを新テーマで引き直させる
  // ホーム画面に追加したとき、端末の上端（ステータスバー）の色も画面に合わせる
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim());
}

// いま開いているタブの明るさだけを切り替える
function toggleTheme() {
  const key = lesson.view === 'make' ? 'themeTrain' : 'theme';
  settings[key] = settings[key] === 'dark' ? 'light' : 'dark';
  applyThemeForView();
  saveSettings();
}

// ---------- iOS対策: 最初のユーザー操作で音声を解錠（chord-lab実績トリック） ----------

let audioUnlocked = false;
function silentWavUrl() {
  const sr = 8000, n = sr / 2, b = new ArrayBuffer(44 + n * 2), d = new DataView(b);
  const writeStr = (o, t) => { for (let i = 0; i < t.length; i++) d.setUint8(o + i, t.charCodeAt(i)); };
  writeStr(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); writeStr(8, 'WAVE'); writeStr(12, 'fmt ');
  d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
  d.setUint32(24, sr, true); d.setUint32(28, sr * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true);
  writeStr(36, 'data'); d.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
}
let silentAudioEl = null; // 参照を保持し、無音ループがGCで止まらないようにする
function unlockAudio() {
  if (!SynthEngine.ensureAudio()) return;
  if (audioUnlocked) return;
  audioUnlocked = true;
  try {
    silentAudioEl = new Audio(silentWavUrl());
    silentAudioEl.loop = true;
    silentAudioEl.volume = 0.001;
    silentAudioEl.setAttribute('playsinline', '');
    silentAudioEl.play().then(() => {
      ['pointerdown', 'touchend', 'mousedown', 'keydown'].forEach((ev) => document.removeEventListener(ev, unlockAudio));
    }).catch(() => { audioUnlocked = false; silentAudioEl = null; });
  } catch { audioUnlocked = false; silentAudioEl = null; }
}
['pointerdown', 'touchend', 'mousedown', 'keydown'].forEach((ev) => document.addEventListener(ev, unlockAudio, { passive: true }));

// バックグラウンドや音声中断から戻ったとき、自動で音を復帰させる
function resumeAudioIfNeeded() {
  const ctx = SynthEngine.audioCtx;
  if (ctx && ctx.state !== 'running') {
    try { ctx.resume(); } catch {}
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) resumeAudioIfNeeded(); });
window.addEventListener('pageshow', resumeAudioIfNeeded);
window.addEventListener('focus', resumeAudioIfNeeded);

// ---------- 初期化 ----------

buildControls();
buildKeyboard();
setupKeyboardInput();
setupPresets();

if (settings.patch) SynthEngine.applyPatch(settings.patch);
refreshAllVisuals();
renderAssigned();

$('assignBtn').addEventListener('click', () => {
  if (document.body.classList.contains('assign-mode')) exitAssignMode();
  else enterAssignMode();
});
document.addEventListener('pointerdown', (e) => {
  // 割当モード中に背景をクリックしたらキャンセル（ノブ・ボタンは各自で処理）
  if (!document.body.classList.contains('assign-mode')) return;
  if (e.target.closest('.knob') || e.target.closest('#assignBtn')) return;
  exitAssignMode();
});

// 画面の幅が変わると（ウィンドウを縮める・端末を回す）、帯の説明が3行で切れるかどうかも変わる。
// 「続きを読む」を出すかどうかを測り直す
let coachResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(coachResizeTimer);
  coachResizeTimer = setTimeout(() => {
    if (lesson.view === 'make' && lesson.quest) renderCoach();
  }, 200);
});

$('modeSimple').addEventListener('click', () => applyMode('simple'));
$('modeFull').addEventListener('click', () => applyMode('full'));
$('themeBtn').addEventListener('click', toggleTheme);
$('viewPlay').addEventListener('click', () => applyView('play'));
$('viewMake').addEventListener('click', () => applyView('make'));
$('introGo').addEventListener('click', () => {
  settings.introSeen = true;
  saveSettings();
  applyView('make');
});
$('introClose').addEventListener('click', () => {
  settings.introSeen = true;
  saveSettings();
  updateIntroBanner();
});
updateNavProgress();

applyMode(settings.mode);
applyView(settings.view); // タブに合わせた明るさ（applyThemeForView）もここで反映される
Viz.init();
updateModRing();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
