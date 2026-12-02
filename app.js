// Synth Anatomy — UI層。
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
// 明るさはタブごとに覚える。theme は「使う」、themeTrain は「鍛える」の明るさ。既定はどちらも暗い画面
// （配色を Serum 2 に寄せたため。Serum 2 は暗い画面だけ）。以前の保存データには themeTrain が無いので、dark になる
if (settings.themeTrain !== 'light' && settings.themeTrain !== 'dark') settings.themeTrain = 'dark';
if (settings.mode !== 'simple' && settings.mode !== 'full') settings.mode = 'simple';
// view の値は以前のまま（play=使う / make=鍛える）。画面の呼び名だけを変え、保存データの移行を不要にしている
if (!['play', 'make'].includes(settings.view)) settings.view = 'play';
// recipesDone は、クエスト（実験・レシピ・再現）の完了記録 { クエストID: true }。
// 再現クエストのIDは以前の課題（レシピ）のIDと同じなので、以前の進み具合がそのまま数えられる
if (!settings.recipesDone || typeof settings.recipesDone !== 'object' || Array.isArray(settings.recipesDone)) settings.recipesDone = {};
if (!settings.onboard || typeof settings.onboard !== 'object' || Array.isArray(settings.onboard)) settings.onboard = {};
settings.coachDetails = settings.coachDetails === true;
// 教材の追加前に獲得したランクを一度だけ引き継ぐ。
if (settings.rankCatalog !== 5) {
  settings.highestRank = questCarryRank(QUESTS, RECIPES, settings.recipesDone, settings.highestRank, settings.rankCatalog);
  settings.rankCatalog = 5;
}

let saveTimer = null;
function persistNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  // 試聴（お手本）中の一時パッチは「自分の音」ではないため保存しない。
  // 保存すると、リロード時に作りかけの音がお手本パッチで上書きされてしまう
  // 見本（アプリによる実演）の再生中も、同じ理由で保存しない
  if (!SynthEngine.auditioning && !demo.running) {
    settings.patch = Object.assign(SynthEngine.getPatch(), hiddenPlayParams);
  }
  try {
    // 別のタブで上がった直後に、このタブが古い設定を保存しても最高ランクを下げない。
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    settings.highestRank = questHighestRank(settings.highestRank, saved?.highestRank);
  } catch {}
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
  oscA: 'controls-oscA', oscB: 'controls-oscB', filter: 'controls-filter', ampEnv: 'controls-ampEnv',
  env2: 'controls-env2', lfo1: 'controls-lfo1', master: 'controls-master',
};
// 元と先は「ノブにつなぐ」で選び、深さのノブは各行に置く。
const HIDDEN_PARAMS = new Set(Object.keys(MOD_SOURCE).flatMap((s) => [s + '.src', s + '.dst']));

const knobEls = new Map(); // paramId → { wrap, svg, valueArc, pointer, valueText, zeroNorm }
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
  knob.setAttribute('aria-label', def.block === 'oscB' ? 'OSC Bの' + def.name : def.name);
  knob.setAttribute('aria-valuemin', def.min);
  knob.setAttribute('aria-valuemax', def.max);
  knob.innerHTML = `
    <svg viewBox="0 0 72 72">
      <path class="k-track" d="${arcPath(26, -135, 135)}" stroke-width="5" fill="none"/>
      <path class="k-value" d="" stroke-width="5" fill="none"/>
      <line class="k-pointer" x1="36" y1="36" x2="36" y2="14" stroke-width="2"/>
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
  sel.setAttribute('aria-label', def.block === 'oscB' ? 'OSC Bの' + def.name : def.name);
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
    const containerId = def.block === 'mod' ? 'depth-' + def.id.split('.')[0] : BLOCK_CONTAINERS[def.block];
    const container = containerId && $(containerId);
    if (!container) continue;
    container.appendChild(def.ui === 'select' ? buildSelect(def) : buildKnob(def));
  }
}

// ---------- パラメーター変更（全変更がここを通る） ----------

function setParam(id, value) {
  SynthEngine.applyParam(id, value);
  refreshParamVisual(id);
  if (MOD_SOURCE[id.split('.')[0]]) {
    renderAssigned();
    updateModRing();          // has-modクラス（非表示ノブの強制表示）を先に反映してから
    Viz.updateGeometry();     // 配線ジオメトリを計算する（非表示要素は座標が全て0になるため）
  } else if (id === 'filter.cutoff' || id === 'oscA.wtPos' || id === 'oscA.level' || id === 'oscA.fine'
      || id === 'oscA.wave') { // waveはWT位置リングの表示条件（ウェーブテーブルのときだけ音に効く）に関わる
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

// 待っている読み上げを取り消す。クエストを抜けたあとに、前の画面の案内（「見本を再生します」など）が読まれないようにする
function cancelAnnounce() {
  clearTimeout(srAnnounceTimer);
  srAnnounceTimer = null;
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
  $('roAction').textContent = loopOn ? 'ループに合わせてノブを回してみよう' : `${noteName(note)} が鳴っています`;
  $('roDetail').textContent = '鳴らしながら、FILTERのカットオフを回してみましょう。音とスペクトルが同時に変わります。';
  announceReadout();
}

function onboardAfterFirstChange(id) {
  if (lesson.view !== 'play' || settings.onboard.turned || settings.onboard.wired) return;
  settings.onboard.turned = true;
  saveSettings();
  if (!MOD_SOURCE[id.split('.')[0]]) {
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

let assignSlot = null;
const routeRows = new Map();
let panelLayout = modPanelLayout(null);
let hiddenPlayParams = null;

function rippleOnPress(event) {
  const control = event.target.closest('button');
  if (!control || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const rect = control.getBoundingClientRect();
  control.style.setProperty('--press-x', (event.clientX - rect.left) + 'px');
  control.style.setProperty('--press-y', (event.clientY - rect.top) + 'px');
  control.classList.remove('ripple');
  void control.offsetWidth;
  control.classList.add('ripple');
}

function buildRouteRows() {
  for (const [slot, src] of Object.entries(MOD_SOURCE)) {
    const row = el('div', 'route-row');
    row.dataset.slot = slot;
    const button = el('button', 'assign-btn');
    button.type = 'button';
    if (slot === 'mod1') button.id = 'assignBtn';
    button.addEventListener('click', (event) => {
      if (assignSlot === slot) exitAssignMode();
      else {
        enterAssignMode(slot);
        if (event.detail === 0) document.querySelector('.knob.assignable')?.focus();
      }
    });
    const depth = el('div');
    depth.id = 'depth-' + slot;
    const remove = el('button', 'remove-route', '外す');
    const legacyText = el('span', 'legacy-route-name');
    remove.type = 'button';
    remove.addEventListener('click', () => unassign(slot));
    row.append(button, depth, legacyText, remove);
    row.addEventListener('pointerdown', rippleOnPress);
    $('rows-' + src).appendChild(row);
    routeRows.set(slot, { row, button, depth, remove, legacyText });
  }
}

function enterAssignMode(slot) {
  exitAssignMode();
  assignSlot = slot;
  const name = MOD_SOURCE[slot].toUpperCase();
  routeRows.get(slot).button.setAttribute('aria-pressed', 'true');
  document.body.classList.toggle('assign-env2', MOD_SOURCE[slot] === 'env2');
  document.body.classList.add('assign-mode');
  for (const [knobParam] of Object.entries(ASSIGN_KNOB_TO_DEST)) {
    const k = knobEls.get(knobParam);
    if (k) k.knob.classList.add('assignable');
  }
  Viz.refreshLayout();
  $('roAction').textContent = 'つなぎ先を選ぶ: 光っているノブをクリック';
  $('roDetail').textContent = name + 'で動かすノブを選びます。やめるときは、Escキーか、もう一度「' + routeRows.get(slot).button.textContent + '」を押します。';
  announceReadout();
}

function exitAssignMode() {
  if (!assignSlot) return;
  routeRows.get(assignSlot).button.setAttribute('aria-pressed', 'false');
  assignSlot = null;
  document.body.classList.remove('assign-mode', 'assign-env2');
  for (const k of knobEls.values()) k.knob.classList.remove('assignable');
  Viz.refreshLayout();
}

function assignTo(knobParamId) {
  const dest = ASSIGN_KNOB_TO_DEST[knobParamId];
  if (!dest) return;
  if (!assignSlot) return;
  const selected = assignSlot;
  const src = MOD_SOURCE[selected], name = src.toUpperCase();
  exitAssignMode();
  const patch = SynthEngine.getPatch();
  const existing = MOD_SLOTS[src].find((s) => panelLayout.slots.includes(s) && modWiredDest(patch, s) === dest);
  const changes = modAssignChanges(patch, dest, src, [existing || selected]);
  const slot = Object.keys(changes)[0].split('.')[0];
  SynthEngine.applyParam(slot + '.src', src);
  SynthEngine.applyParam(slot + '.amt', changes[slot + '.amt']);
  setParam(slot + '.dst', dest);
  refreshParamVisual(slot + '.amt');
  const d = describeChange(slot + '.dst', 'none', dest, SynthEngine.getPatch());
  $('roAction').textContent = name + ' を「' + describeDestName(dest) + '」につなぎました';
  if (d) $('roDetail').innerHTML = `${escapeHtml(d.effect)}　<span class="watch">見る場所: ${escapeHtml(d.watch)}</span>`;
  if (dest === 'oscA.wtPos' && !wtIsTable(SynthEngine.getPatch()['oscA.wave'])) {
    $('roDetail').innerHTML += '　※WT位置の揺れは、波形を「WTベーシック」などのウェーブテーブルにすると音に効きます';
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

function unassign(slot) {
  const { button, remove } = routeRows.get(slot);
  const hadFocus = document.activeElement === remove;
  const patch = SynthEngine.getPatch(), prev = patch[slot + '.dst'];
  const changes = modUnassignChanges(slot);
  SynthEngine.applyParam(slot + '.src', changes[slot + '.src']);
  setParam(slot + '.dst', changes[slot + '.dst']);
  const d = describeChange(slot + '.dst', prev, 'none', SynthEngine.getPatch());
  $('roAction').textContent = MOD_SOURCE[slot].toUpperCase() + ' と「' + describeDestName(prev) + '」のつなぎを外しました';
  if (d) $('roDetail').innerHTML = readoutDetailHtml(d);
  flashReadout();
  announceReadout();
  if (hadFocus) (button.closest('[hidden]') ? $('rows-' + MOD_SOURCE[slot]).querySelector('.route-row:not([hidden]) button') : button)?.focus({ preventScroll: true });
}

function renderAssigned() {
  const patch = SynthEngine.ownPatch;
  for (const [slot, { row, button, depth, remove, legacyText }] of routeRows) {
    const src = MOD_SOURCE[slot], label = src.toUpperCase() + 'をノブにつなぐ';
    const dst = modWiredDest(patch, slot);
    const name = dst && describeDestName(dst);
    const legacy = lesson.view === 'make' && slot === 'mod1' && !panelLayout.env2 && panelLayout.slots.length === 1;
    const available = MOD_SLOTS[src].filter((s) => panelLayout.slots.includes(s));
    const visible = modVisibleSlots(patch, available);
    row.hidden = !visible.includes(slot);
    row.style.order = String(visible.indexOf(slot));
    const knobName = dst && paramById(DEST_TO_ASSIGN_KNOB[dst]).name;
    button.textContent = legacy ? label : knobName || (visible[0] === slot ? label : 'もう1か所つなぐ');
    button.setAttribute('aria-label', name && !legacy ? src.toUpperCase() + 'の' + name + 'をつなぎ直す' : button.textContent);
    const knob = knobEls.get(slot + '.amt');
    const parent = legacy ? $('controls-lfo1') : depth;
    if (knob && knob.wrap.parentNode !== parent) parent.appendChild(knob.wrap);
    depth.hidden = !dst || legacy;
    legacyText.hidden = !legacy;
    row.classList.toggle('legacy-route', legacy);
    legacyText.textContent = !legacy ? '' : dst
      ? 'LFO1 → ' + name + (patch[slot + '.amt'] ? '' : '　深さ0%（揺れていません）') : 'つないでいません';
    remove.hidden = !dst;
    remove.textContent = legacy ? '外す' : '×';
    remove.setAttribute('aria-label', src.toUpperCase() + 'と' + name + 'のつなぎを外す');
    if (knob) knob.knob.setAttribute('aria-label', src.toUpperCase() + (name ? ' ' + name : '') + 'の深さ');
  }
}

// ノブに重なったつなぎは、半径を変えて一本ずつ描く。
let activeRings = [];
function updateModRing() {
  for (const { ring, dot } of activeRings) { ring.remove(); dot.remove(); }
  activeRings = [];
  for (const k of knobEls.values()) k.wrap.classList.remove('has-mod');
  const patch = SynthEngine.ownPatch, counts = {};
  for (const route of modConnections(patch)) {
    if (!panelLayout.slots.includes(route.slot)) continue;
    const k = knobEls.get(DEST_TO_ASSIGN_KNOB[route.dst]);
    k.wrap.classList.add('has-mod');
    if (!route.amt || (route.dst === 'oscA.wtPos' && !wtIsTable(patch['oscA.wave']))) continue;
    const radius = 32 - (counts[route.dst] || 0) * 3;
    counts[route.dst] = (counts[route.dst] || 0) + 1;
    const svg = k.knob.querySelector('svg');
    const ring = document.createElementNS(svg.namespaceURI, 'path');
    const dot = document.createElementNS(svg.namespaceURI, 'circle');
    const a = modRingPosition(route, patch, route.src === 'env2' ? 0 : -1);
    const b = modRingPosition(route, patch, 1);
    ring.setAttribute('d', arcPath(radius, angleOf(Math.min(a, b)), angleOf(Math.max(a, b))));
    ring.setAttribute('class', 'k-modring ' + route.src);
    dot.setAttribute('class', 'k-moddot ' + route.src);
    dot.setAttribute('r', 2);
    dot.setAttribute('visibility', 'hidden');
    svg.append(ring, dot);
    activeRings.push({ ring, dot, route, radius, patch });
  }
}

Viz.onMirror = (mirror) => {
  if (!mirror) return;
  for (const { dot, route, radius, patch } of activeRings) {
    dot.setAttribute('visibility', SynthEngine.auditioning ? 'hidden' : 'visible');
    if (SynthEngine.auditioning) continue;
    const pos = modRingPosition(route, patch, mirror.values[route.src]);
    const p = polar(radius, angleOf(pos));
    dot.setAttribute('cx', p.x);
    dot.setAttribute('cy', p.y);
  }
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
  if (noteRefs.size === 0) {
    document.body.classList.remove('playing');
    // 離したあとの余韻を聴いている間は、自動の見本を始めない（リリースの長い音を、途中で切らない）
    ownPhraseUntil = Math.max(ownPhraseUntil, performance.now() + ownTailMs());
  }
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
  // 鍵盤を離したとき（noteOff）と同じく、余韻が消える時刻を記録する（自動の見本・手本が、余韻に割り込まない）
  if (notes.length > 0) ownPhraseUntil = Math.max(ownPhraseUntil, performance.now() + ownTailMs());
}

function setupKeyboardInput() {
  $('kb').addEventListener('pointerdown', (e) => {
    const attr = e.target.getAttribute && e.target.getAttribute('data-note');
    if (attr === null || attr === undefined) return;
    e.preventDefault();
    const note = Number(attr);
    // お手本・見本の再生中は、エンジンの音が一時的に差し替わっている。そのまま鳴らすと、お手本の音色で
    // 別の高さが鳴ってしまう。先に再生を止めて自分の音へ戻してから、押された鍵を鳴らす
    if (document.body.classList.contains('audition-lock') || (loopOn && lesson.view === 'play')) stopByUser();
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
    // Escapeはフォーカス位置に関係なく割当モードを解除する（SELECT系ガードより先に判定）。
    // お手本・見本の再生中なら、それも止める（自動で鳴り始めた音を、キーボードだけで止められるようにする）
    if (e.code === 'Escape') {
      if (assignSlot) routeRows.get(assignSlot).button.focus({ preventScroll: true });
      exitAssignMode();
      // 聴き比べの後半（自分の音の番）は、エンジンの音が差し替わっていない。auditionKind でも見る
      if (loopOn || auditionKind || SynthEngine.auditioning || demo.running) stopByUser();
      return;
    }
    const t = e.target;
    if (t && t.tagName && /^(SELECT|INPUT|TEXTAREA)$/.test(t.tagName)) return;
    // 鍛えるの道のりの画面では、シンセ本体と鍵盤を隠している。見えない鍵盤がPCキーで鳴らないようにする
    if (document.body.classList.contains('train-home')) return;
    const locked = document.body.classList.contains('audition-lock');
    // keyupは下の別リスナーで常に受け、試聴開始前から押されていたキーも解放できるようにする
    if (e.code === 'KeyZ') { if (!locked) pcBase = Math.max(24, pcBase - 12); return; }
    if (e.code === 'KeyX') { if (!locked) pcBase = Math.min(84, pcBase + 12); return; }
    const offset = PC_KEYMAP[e.code];
    if (offset === undefined || pcHeld.has(e.code)) return;
    // お手本・見本の再生中に弾いたら、先に再生を止めて自分の音へ戻してから鳴らす（画面の鍵盤と同じ決まり。
    // 止めずに鳴らすと、お手本の音色で鳴ってしまう）
    if (locked || (loopOn && lesson.view === 'play')) stopByUser();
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
  const loaded = completePatch(patch);
  if (lesson.view === 'make' && lesson.quest) Object.assign(loaded, modHiddenParams(defaultPatch(), panelLayout));
  SynthEngine.applyPatch(loaded);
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
// 「いまやること」の帯（#questCoach）とシンセ本体。
// 進み具合の数・つぎの一歩・地図・ランクは、すべて quest-engine.js の純粋関数に完了記録を渡して作る

const lesson = {
  view: null,        // play（使う）| make（鍛える）。初期化時に applyView が設定する
  quest: null,       // 挑戦中のクエスト（null なら道のりの画面）
  session: null,     // 実験・レシピの進行（quest-engine.js の session）。再現クエストでは null
  regressedTo: null, // レシピの最後に「ずれている」と戻されたステップ番号（表示用）
  lastStep: null, // 直近に完了したステップの説明（「いまやること」の帯に出す）
  needPlay: false,   // つまみは合っているが、まだ音を鳴らして確かめていない（帯で「鳴らしましょう」と促す）
  stray: [],         // レシピで、手順に無いのにお手本からずれているつまみのID（あればクリアにしない）
  recipe: null,      // 再現クエストの元になる課題（content-recipes.js）
  hints: [],         // 開いたヒント（{label, text}）。一度開いたら閉じずに残す
  mismatch: null,    // 直近の答え合わせ結果（ズレているブロック名の配列）。未実施ならnull
  lastDistance: null, // 直近の答え合わせ時の全体距離（トレンド表示用）
  trend: null,       // 前回の答え合わせと比べた勢い（closer | farther | same）
  done: false,       // 挑戦中のクエストをクリアしたか
  rankUp: null,      // クリアでランクが上がったときの { from, to }
  selected: null,    // 道のりで選んでいるクエストID（null なら「次の一歩」）
  hintOpen: false,   // この挑戦でヒントを開いたか（開いたら、その場で説明の欄を見せる）
  flow: null,        // 再現の進み方の記録（quest-engine.js の questFlowStart）。「次に押すボタン」を決める。再現でなければ null
  auto: null,        // 自動の見本の記録 { cleared: 開く前からクリア済みか, skipped: 自動の見本を止めたか, shown: 出したステップ番号 }
  judged: null,      // 直近の答え合わせで、合っていた・ズレていたブロック { ok: [], off: [] }。ラックの見出しに印を出す
  clue: null,        // 今の手順の出し方と、開いたヒント { idx: 手順の番号, mode: 'play'|'show'|'ear', level: 開いたヒントの数,
                     //   dirs: 向き（開いた時点で固定）, changes: 手本で固定する設定（入った時点で決める）, heard: 手本を最後まで聴いたか }
  seen: null,        // クリア済みのクエストで触ったものの鍵（始めたときに決める。「初めてのノブか」の判断に使う）
  frames: null,      // 答え合わせをした時点の近さの枠（ランクAで使う）{ ブロックの要素のid: 近さ }
};

// 答え合わせで「どのあたりがズレているか」を伝える呼び名。画面のブロックの見出しに合わせる。
// つなぎ先と深さは、同じ箱にある波形や時間のノブとは分けて知らせる。
const BLOCK_LABELS = Object.assign({}, QUEST_BLOCK_NAMES, { mod: 'LFO1のつなぎ先と深さ', env2Mod: 'ENV2のつなぎ先と深さ' });
const KIND_LABELS = { learn: '実験', guide: 'レシピ', challenge: '再現' };
// ヒントラダー・近さ枠の対象となる「答え合わせ」ブロック名 → 実ラックのDOM要素id。
// つなぎの近さは、その深さのノブが実際にある箱の縁に出す。
const BLOCK_DOM_ID = { oscA: 'block-oscA', oscB: 'block-oscB', filter: 'block-filter', env2: 'block-env2', ampEnv: 'block-amp', lfo1: 'block-lfo1', mod: 'block-lfo1', env2Mod: 'block-env2', master: 'block-out' };
const PROXIMITY_RACK_IDS = ['block-oscA', 'block-oscB', 'block-filter', 'block-amp', 'block-env2', 'block-lfo1', 'block-out'];
// 答え合わせの結果の印（合っている・ズレ）を出すブロック。印は、直すノブがある箱の見出しに付ける
// （ENV1 のノブは「ENV1 → AMP」の箱にある）
const JUDGE_DOM_ID = { oscA: 'block-oscA', oscB: 'block-oscB', filter: 'block-filter', env2: 'block-env2', ampEnv: 'block-ampEnv', lfo1: 'block-lfo1', mod: 'block-lfo1', env2Mod: 'block-env2', master: 'block-out' };
const HINT_LABELS = ['聴きどころ', '注目ブロック', '具体的な操作'];
// 道のり（数・つぎの一歩・地図）とランク。どちらも完了記録だけから毎回計算する
function pathView() {
  return questPathView(QUEST_CHAPTERS, QUESTS, settings.recipesDone);
}
function playerRank() {
  const rank = questPlayerRank(QUESTS, RECIPES, settings.recipesDone, settings.highestRank);
  settings.highestRank = rank.rank;
  return rank;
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

// 小さなDOM生成ヘルパー
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// 「どこで使われている音か」の札。題名の横に並べるので、読み上げでは題名と続けて読まれる。
// 何の札かが分かるように、読み上げ用の前置きを付ける（見た目は ♪ の印だけ）
function usedTag(tag) {
  const node = el('span', 'used-tag');
  node.appendChild(el('span', 'sr-only', '、実在の音: '));
  node.appendChild(document.createTextNode(tag));
  return node;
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
function questVisibleParamIds() {
  if (lesson.view !== 'make' || !lesson.quest) return [];
  const ids = new Set(questUsedParamIds({ steps: lesson.quest.steps }, { target: lesson.recipe?.target }));
  // つなぐ手順があるクエストでは、つなぎ先の候補のノブを全部出す。簡単表示で、正解のノブだけが
  // 見えていると、つなぎ先を伏せても、そこで答えが分かる
  const wires = (lesson.quest.steps || []).some((step) => questParamConds(step).some((c) => c.id.endsWith('.dst')));
  if (wires) for (const knob of Object.values(DEST_TO_ASSIGN_KNOB)) ids.add(knob);
  return [...ids];
}

// ---- いま触る部品を光らせる（実験・レシピのステップ） ----

function clearQuestFocus() {
  for (const mark of document.querySelectorAll('.quest-target')) mark.remove();
  for (const wrap of document.querySelectorAll('.target-met')) wrap.classList.remove('target-met');
  for (const node of document.querySelectorAll('.quest-focus')) node.classList.remove('quest-focus');
}

// いまのステップの focus（つまみのID、'@assign' =「LFO1をノブにつなぐ」ボタン、'@keys' = 鍵盤）を光らせる
function applyQuestFocus() {
  clearQuestFocus();
  const q = lesson.quest;
  if (lesson.view === 'make' && q && !lesson.recipe && !demo.running && lesson.session && !lesson.session.finished) {
    const step = q.steps[lesson.session.stepIdx];
    // 手順は終わったが、手順に無いつまみがお手本からずれている: 戻すべきつまみを光らせる
    // （配線まわりは画面に直接のつまみが無いので、「つなぐ」ボタンを光らせる）
    let focus = lesson.stray.length > 0
      ? lesson.stray
      : (step && step.focus) || [];
    // 値を伏せている間は、手順の条件に出てこない部品を光らせない。つなぐ手順の focus には、つなぎ先のノブ
    // （正解）が入っている。光らせるのは「LFO1をノブにつなぐ」のボタンまで
    if (stepHidden()) {
      const condIds = new Set(questParamConds(step).map((c) => c.id));
      focus = focus.filter((f) => f.startsWith('@') || condIds.has(f));
    }
    // 値を伏せている手順（耳で合わせる）では、止める位置の目印を出さない
    const targets = lesson.stray.length || stepHidden() ? {} : questKnobTargets(step, SynthEngine.ownPatch);
    const conditions = questParamConds(step);
    const wireCond = conditions.find((c) => c.id.endsWith('.dst') && !c.keep);
    if (!lesson.stray.length) {
      const missing = conditions.filter((c) => c.keep && !questCondMet(c, SynthEngine.ownPatch, null, step));
      if (missing.length) focus = focus.filter((key) => key !== '@keys');
      for (const c of missing) {
        focus = focus.concat(c.id);
        if (!stepHidden() && c.id.endsWith('.dst') && DEST_TO_ASSIGN_KNOB[c.value]) focus.push(DEST_TO_ASSIGN_KNOB[c.value]);
      }
    }
    const wireId = wireCond ? questActualId(wireCond.id, SynthEngine.ownPatch, step) : 'mod1.dst';
    for (const key of focus) {
      const f = lesson.stray.length ? key : questActualId(key, SynthEngine.ownPatch, step);
      const node = f === '@assign' || HIDDEN_PARAMS.has(f) ? routeRows.get((f === '@assign' ? wireId : f).split('.')[0]).button
        : f === '@keys' ? $('kbWrap')
          : document.querySelector(`.param[data-param="${CSS.escape(f)}"]`);
      if (node) node.classList.add('quest-focus');
      const target = targets[f];
      const control = knobEls.get(f);
      if (target && control) {
        const angle = angleOf(target.at);
        const inner = polar(21, angle), outer = polar(32, angle);
        const svg = control.knob.querySelector('svg');
        const ns = svg.namespaceURI;
        const mark = document.createElementNS(ns, 'g');
        mark.setAttribute('class', 'quest-target');
        mark.setAttribute('aria-hidden', 'true');
        const arc = document.createElementNS(ns, 'path');
        arc.setAttribute('d', arcPath(30.5, angleOf(target.lo), angleOf(target.hi)));
        const tick = document.createElementNS(ns, 'line');
        tick.setAttribute('x1', inner.x);
        tick.setAttribute('y1', inner.y);
        tick.setAttribute('x2', outer.x);
        tick.setAttribute('y2', outer.y);
        mark.appendChild(arc);
        mark.appendChild(tick);
        svg.appendChild(mark);
      }
    }
  }
  Viz.updateGeometry();
}

// ---- 試聴（お手本 / いまの音 / 聴き比べ） ----
// 音を鳴らす・パッチを一時的に差し替える処理は、すべて stopAudition() で止められるようにする
// （ページを離れる・タブを切り替える・別のクエストを始める、のどれもが stopAudition() を呼ぶ）

// お手本・見本の再生中は、シンセ本体を操作できないようにする（エンジンのパッチが一時的に
// 差し替わっているため）。見た目（CSS）で止めるだけだと、キーボードや読み上げからは操作できてしまうので、
// inert も付ける。ロックで手放したフォーカスは、解いたときに元のボタンへ戻す
const LOCK_TARGET_IDS = ['signalRack', 'modRack'];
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

// いま鳴らしている試聴の種類（'target' = 手本 / 'compare' = 聴き比べ）。鳴っている間、帯のボタンを「止める」に替える
let auditionKind = null;
// 「今の音」のフレーズや、鍵盤で弾いた音の余韻が消える時刻（performance.now() の値）。それまでは、自動の見本を始めない
let ownPhraseUntil = 0;
// 今鳴っている手本が、アプリが自動で鳴らした「手順の手本の音」か（止めた人には、その挑戦の残りで自動では鳴らさない）
let autoSamplePlaying = false;

// 鍵盤を離してから、余韻が消えるまでの長さ（ミリ秒）。見本が余韻を待つ長さと同じ決まり（リリースの長さ + 0.4秒）
function ownTailMs() {
  return SynthEngine.ownPatch['ampEnv.release'] * 1000 + 400;
}

// 試聴（お手本/いまの音）・くり返し・見本を中断し、UIロックも解除する
function stopAudition() {
  clearTimeout(compareTimer);
  compareTimer = null;
  cancelAutoDemo(); // 待っている自動の見本も取り消す（自分で聴き始めた人に、あとから割り込まない）
  cancelTargetGhostCapture();
  setAuditionTargetView(false);
  loopOn = false;
  for (const key of kbRects.values()) key.classList.remove('loop-key');
  auditionKind = null;
  // 自動で鳴らした手本を途中で止めた人には、その挑戦の残りで自動では鳴らさない（「止める」・ヒント・今の音・
  // ループ・鍵盤の、どれで止めても同じ）。「手本」のボタンは、聴き終えていないので光ったまま
  if (autoSamplePlaying && lesson.auto) lesson.auto.skipped = true;
  autoSamplePlaying = false;
  ownPhraseUntil = 0;
  SynthEngine.stopPhrase();
  stopDemo(); // 見本が書き換えたパッチも、ここで元へ戻す
  setAuditionLock(false);
  syncLoopButton();
  syncAuditionButtons();
}

// 帯の「止める」・Esc・ロック中のシンセ本体へのタッチで、試聴や見本を止める。
// 自動で出した見本を止めた人は、もう分かっている。その挑戦の残りでは、自動では出さない（「見本」を押せば出る）
function stopByUser() {
  if (demo.running && demo.auto && lesson.auto) lesson.auto.skipped = true;
  stopAudition();
  cancelAnnounce(); // 「見本を再生します」などの、待っている案内を読ませない
}

// 手本・聴き比べのボタンを、鳴っている間だけ「止める」にする。帯を描き直さないので、フォーカスは動かない
function syncAuditionButtons() {
  for (const [id, kind, label] of [['coachTarget', 'target', '手本'], ['coachCompare', 'compare', '聴き比べ']]) {
    const b = $(id);
    if (!b) continue;
    const on = auditionKind === kind;
    const text = on ? '止める' : label;
    if (b.textContent !== text) b.textContent = text;
    b.setAttribute('aria-pressed', String(on));
  }
  syncFlowButtons();
}

// 再現の進み方を記録して、「次に押すボタン」を合わせ直す（決まりは quest-engine.js の questFlowOn / questFlowNext）
function noteFlow(event) {
  if (!lesson.flow) return;
  lesson.flow = questFlowOn(lesson.flow, event);
  syncFlowButtons();
}

// 再現では、次に押すボタンを1つだけ目立たせる（手本 → 聴き比べ → 答え合わせ → ヒント）。
// 押すボタンが無いときは、ノブを触る番。お手本で動かすブロックの枠を、少しの間だけ光らせて知らせる
function syncFlowButtons() {
  let next = lesson.view === 'make' && lesson.recipe && lesson.flow && !lesson.done
    ? questFlowNext(lesson.flow, HINT_LABELS.length - lesson.hints.length) : undefined;
  // 値を伏せている手順では、手本の音が課題そのもの。まだ聴いていない間は「手本」を目立たせる
  if (lesson.view === 'make' && stepHidden() && !lesson.clue.heard) next = 'target';
  for (const [id, key] of [['coachTarget', 'target'], ['coachCompare', 'compare'], ['coachCheck', 'check'], ['coachHint', 'hint']]) {
    const b = $(id);
    if (!b) continue;
    b.classList.toggle('btn-go', key === next);
    b.classList.toggle('btn-quiet', key !== next);
  }
  document.body.classList.toggle('flow-knobs', next === null && !SynthEngine.auditioning);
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

// onEnd: 最後まで鳴り終わったときに呼ぶ（途中で止められたときは呼ばない）
function auditionTarget(audition, targetPatch, onEnd) {
  // 再生中はエンジンのパッチがお手本に一時差し替わるため、ノブ操作をロックする
  stopAudition();
  // 一時パッチへ切り替える前に、直前まで作っていた音をデバウンスを待たず保存する
  persistNow();
  setAuditionLock(true);
  setAuditionTargetView(true);
  const clue = lesson.clue;
  const started = playAuditionPhrase(audition, {
    patch: auditionPatch(targetPatch),
    onNoteOn: scheduleTargetGhostCapture(audition),
    onDone: () => {
      cancelTargetGhostCapture();
      setAuditionTargetView(false);
      setAuditionLock(false);
      auditionKind = null;
      autoSamplePlaying = false;
      // 「聴いた」に数えるのは、最後まで鳴ったときだけ（途中で止めたら、「手本」を光らせたままにする）
      if (clue && lesson.clue === clue) clue.heard = true;
      syncAuditionButtons();
      if (onEnd) onEnd();
    },
  });
  // 音声が使えない環境では再生が始まらず、終わりの合図（onDone）も来ない。ロックだけが残らないように解く
  if (started === undefined) { stopAudition(); return; }
  auditionKind = 'target';
  noteFlow('target');
  syncAuditionButtons();
}

function auditionCurrent(audition) {
  stopAudition();
  // 「いまの音を聴く」も、自分の音を鳴らして確かめたことに数える（音声が使えず再生が始まらなかったときは数えない）
  if (playAuditionPhrase(audition) === undefined) return;
  // 最後の音を離す時刻 + 余韻（リリースの長さ）。フレーズの再生が返す長さは、余韻を2秒で打ち切ってあるので使わない
  // （リリースを6秒にして聴いている人の余韻に、次の見本が割り込む）
  const lastOff = ((audition.notes.length - 1) * (audition.dur + 0.08) + audition.dur) * 1000;
  ownPhraseUntil = performance.now() + lastOff + ownTailMs();
  questOnPlay();
}

// 音色の記憶は数秒しか持たないため、お手本→いまの音を短い間隔で連続再生して
// 差をその場で聴き比べられるようにする
function auditionCompare(audition, targetPatch) {
  stopAudition();
  persistNow();
  setAuditionLock(true);
  setAuditionTargetView(true);
  $('roAction').textContent = 'お手本を再生中…';
  $('roDetail').textContent = '続けて、今の音が鳴ります。違いを探しながら聴いてみましょう。';
  announceReadout();
  const started = playAuditionPhrase(audition, {
    patch: auditionPatch(targetPatch),
    onNoteOn: scheduleTargetGhostCapture(audition),
    onDone: () => {
      cancelTargetGhostCapture();
      setAuditionTargetView(false);
      compareTimer = setTimeout(() => {
        compareTimer = null;
        $('roAction').textContent = '続けて、今の音…';
        announceReadout();
        playAuditionPhrase(audition, {
          onDone: () => {
            setAuditionLock(false);
            auditionKind = null;
            noteFlow('compare'); // 自分の音まで聴き終えたときに「聴き比べた」と数える（途中で止めたら数えない）
            syncAuditionButtons();
          },
        });
      }, 400);
    },
  });
  if (started === undefined) { stopAudition(); return; } // 音声が使えない環境で、ロックだけが残らないようにする
  auditionKind = 'compare';
  noteFlow('target'); // お手本は聴き始めた
  syncAuditionButtons();
}

// ---- くり返し: いまの音のフレーズを鳴らし続ける ----
// ノブを回している間ずっと音が鳴っていると、「触ったらこうなる」をその場で聴ける。
// 画面の鍵盤を押さえたままマウスでノブは回せないので、片手でも音を聴きながら触れるようにする

let loopOn = false;
// ドとソを弾き直す。ノブを回しながら、音の立ち上がりと伸びの両方を聴ける。
const PLAY_LOOP = { notes: [72, 67, 72], dur: 0.65 };

function setLoop(on) {
  const phrase = lesson.view === 'play' ? PLAY_LOOP : currentAudition()?.audition;
  stopAudition(); // 繰り返し・試聴・見本を、いったん全て止める
  if (on && phrase) {
    loopOn = true;
    releaseHeldPerformanceNotes();
    const again = () => {
      if (!loopOn) return;
      // 音声が使えない環境では再生が始まらない。押したままの見た目だけが残らないように止める
      const playback = { onDone: again };
      if (lesson.view === 'play') {
        playback.onNoteOn = (_, note) => {
          kbRects.get(note)?.classList.add('loop-key');
          onboardOnPlay(note);
        };
        playback.onNoteOff = (_, note) => kbRects.get(note)?.classList.remove('loop-key');
      }
      if (SynthEngine.playPhrase(phrase, playback) === undefined) {
        loopOn = false;
        syncLoopButton();
        return;
      }
      questOnPlay(); // 繰り返しの音も、自分の音を鳴らして確かめたことに数える
    };
    again();
  }
  syncLoopButton();
}

function syncLoopButton() {
  $('playLoop').setAttribute('aria-pressed', String(loopOn && lesson.view === 'play'));
  $('coachLoop')?.setAttribute('aria-pressed', String(loopOn && lesson.view === 'make'));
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
  auto: false,   // アプリが自動で出した見本か（「見本」を押して出したものではない）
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
  demo.auto = false;
  SynthEngine.applyPatch(demo.restore);
  demo.restore = null;
  document.body.classList.remove('demo-running', 'playing');
  setAuditionLock(false);
  refreshAfterPatchApply();
  applyQuestFocus();
  renderCoach();
}

// 時間の形（ENV1）のつまみは、鳴らしっぱなしでは違いが聴こえない。操作の前と後で1音ずつ鳴らして聴き比べる
function demoUsesEnvelope(ids) {
  return ids.some((id) => (id.startsWith('ampEnv.') || id.startsWith('env2.') || MOD_SOURCE[id.split('.')[0]] === 'env2'));
}

// auto = アプリが自動で出す見本（ステップの頭で先に見せる）。「見本」を押したときは false
function runStepDemo(auto) {
  const q = lesson.quest;
  if (lesson.view !== 'make' || !q || !lesson.session || lesson.session.finished) return;
  const step = q.steps[lesson.session.stepIdx];
  const wasLooping = loopOn;
  stopAudition();
  exitAssignMode(); // つなぎ先を選んでいる途中で見本を始めても、選ぶ状態を残さない
  persistNow(); // 実演でパッチを書き換える前に、直前まで作っていた音を保存しておく
  const start = SynthEngine.getPatch();
  const changes = questStepChanges(step, start);
  const ids = questStepDemoIds(step, start);
  if (ids.length === 0) {
    if (auto) return; // 自動の経路では、実演する動きが無ければ黙って何もしない
    // もう合っていて、実演する動きが無い。黙って何も起きないと壊れたように見えるので、理由を知らせる。
    // 鳴らしていた「くり返す」は、止めたままにしない
    $('roAction').textContent = '見本: このステップの操作は、もう合っています';
    $('roDetail').textContent = 'あとは、鍵盤か「今の音」で音を鳴らして確かめましょう。';
    flashReadout();
    announceReadout();
    if (wasLooping) setLoop(true);
    return;
  }
  if (!SynthEngine.ensureAudio()) return;

  releaseHeldPerformanceNotes();
  demo.running = true;
  demo.auto = auto === true;
  // 見せたステップは覚えておく（同じステップで、あとから自動の見本をもう一度出さない）
  if (lesson.auto && !lesson.auto.shown.includes(lesson.session.stepIdx)) lesson.auto.shown.push(lesson.session.stepIdx);
  demo.restore = start;
  document.body.classList.add('demo-running');
  setAuditionLock(true);
  clearQuestFocus();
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
        if (MOD_SOURCE[id.split('.')[0]]) {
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
  const wire = (slot) => (next) => {
    const button = routeRows.get(slot).button;
    const dst = changes[slot + '.dst'];
    const knobWrap = dst === 'none' ? null : paramWrap(DEST_TO_ASSIGN_KNOB[dst]);
    demoMark(button);
    at(800, () => {
      demoUnmark(button);
      demoMark(knobWrap);
      at(800, () => {
        demoUnmark(knobWrap);
        // 画面でつないだときと同じ決まりで変える（深さは、0%のときだけ50%が入る。mod-engine.js の modAssignChanges）。
        // 手順が深さも指定していて、つないだだけでは合わないとき（先に深さを動かしてあった）は、
        // このあとで深さのノブを回して見せる（depthAfterWire）。見本だけが、つないだ瞬間に深さまで合わせてしまうと、
        // 同じ操作をしても進めない
        const wired = dst === 'none' ? modUnassignChanges(slot) : modAssignChanges(SynthEngine.getPatch(), dst, MOD_SOURCE[slot], [slot]);
        for (const id of Object.keys(wired)) {
          SynthEngine.applyParam(id, wired[id]);
        }
        refreshAfterPatchApply();
        next();
      });
    });
  };

  const envelope = demoUsesEnvelope(ids);
  const wires = ids.filter((id) => id.endsWith('.dst')).map((id) => id.split('.')[0]);
  const wiring = wires.length > 0;
  // 鍵盤を離したあとの余韻が消えるまでの待ち時間。余韻が鳴っている間に元のパッチへ戻すと、
  // 余韻の音色が「変える前の音」に変わってしまう（リリースの長い音ほど目立つ）。
  // 音量は「リリース」の時間で約5%まで下がる（synth-engine.js の noteOff）。短く打ち切ると、リリースを
  // 最大（6秒）にしている人では余韻が2割以上残ったまま戻ってしまうので、リリースの長さだけ待つ
  const tail = (patch) => patch['ampEnv.release'] * 1000 + 400;
  const actions = [];
  for (const id of ids) {
    if (wires.includes(id.split('.')[0])) continue; // 配線は下でまとめて実演する
    const def = paramById(id);
    if (def.type === 'enum') actions.push(choose(id));
    else actions.push(turn(id, envelope ? 900 : 1700, !envelope));
  }
  for (const slot of wires) {
    actions.push(wire(slot));
    const dst = changes[slot + '.dst'], amt = slot + '.amt';
    if (dst !== 'none' && amt in changes && changes[amt] !== modAssignChanges(start, dst, MOD_SOURCE[slot], [slot])[amt]) {
      actions.push(turn(amt, 1200, false));
    }
  }

  const steps = [];
  if (envelope) {
    // 操作の前に1音 → つまみを回す → 操作の後に1音。余韻が消えるまで待ってから次へ進む
    steps.push((next) => { noteOnDemo(); at(900, () => { noteOffDemo(); at(tail(start), next); }); });
    steps.push(...actions);
    steps.push(wait(300));
    steps.push((next) => {
      const now = SynthEngine.getPatch();
      const block = ids.some((id) => id.startsWith('env2.') || MOD_SOURCE[id.split('.')[0]] === 'env2') ? 'env2' : 'ampEnv';
      const hold = Math.min(3000, Math.max(1200, (now[block + '.attack'] + now[block + '.decay']) * 1000 + 400));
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
    const lastId = wiring ? wires.at(-1) + '.dst' : ids.at(-1);
    const d = describeChange(lastId, start[lastId], changes[lastId], SynthEngine.getPatch());
    stopAudition();
    if (d) {
      const detail = el('span');
      detail.innerHTML = readoutDetailHtml(d);
      announceStatus(joinSentences(`見本: ${d.action}`, detail.textContent,
        '設定は元に戻しました。今度は自分の手でやってみましょう。'));
    }
  };
  next();
}

// ---- 自動の見本: ステップの頭で、アプリが先に実演する（説明から入って、それを再現する） ----
// 出すかどうかの決まりは quest-engine.js の questAutoDemo（範囲は QUEST_AUTO の1か所）。
// ここは「いつ始めるか」だけを決める。自分で音を出している人・ノブをつかんでいる人には割り込まない

const AUTO_DEMO_START_MS = 700; // クエストを開いてから（課題の1行を読む間）
const AUTO_DEMO_NEXT_MS = 1400; // ステップを終えてから（結果の音と1行を確かめる間）
let autoDemoTimer = null;

function cancelAutoDemo() {
  clearTimeout(autoDemoTimer);
  autoDemoTimer = null;
}

// このステップでは、もう自動の見本を出さない（自分で触り始めた・割り込めなかった）
function skipAutoDemoForStep() {
  cancelAutoDemo();
  const s = lesson.session;
  if (lesson.auto && s && !s.finished && !lesson.auto.shown.includes(s.stepIdx)) lesson.auto.shown.push(s.stepIdx);
}

function scheduleAutoDemo(delayMs, tries) {
  cancelAutoDemo();
  const q = lesson.quest;
  if (lesson.view !== 'make' || !q || !lesson.session) return;
  const mode = lesson.clue ? lesson.clue.mode : undefined;
  // 耳で合わせる手順では、実演の代わりに、その手順の手本の音を鳴らす（決まりは questAutoSample）
  const sample = questAutoSample(q, lesson.session, lesson.auto, mode);
  if (!sample && !questAutoDemo(q, lesson.session, lesson.auto, SynthEngine.ownPatch, undefined, mode)) return;
  const stepIdx = lesson.session.stepIdx;
  autoDemoTimer = setTimeout(() => {
    autoDemoTimer = null;
    // 待っている間に、別のクエスト・別のステップへ移っていたら出さない
    if (lesson.view !== 'make' || lesson.quest !== q || !lesson.session || lesson.session.stepIdx !== stepIdx) return;
    if (document.hidden || SynthEngine.auditioning || demo.running) return;
    // ループで聴いている・つなぎ先を選んでいる途中の人には割り込まない（「見本」を押せば、いつでも出る）
    if (loopOn || document.body.classList.contains('assign-mode')) { skipAutoDemoForStep(); return; }
    // 鍵盤を押さえている・ノブをつかんでいる・「今の音」のフレーズや余韻が鳴っている間は、終わるまで待つ
    // （見本は、鳴っている音を止めて始まる。聴いている途中の音を切らない）。10秒待っても終わらなければ、出さない
    if (noteRefs.size > 0 || activeKnobDrags.size > 0 || performance.now() < ownPhraseUntil) {
      if ((tries || 0) >= 20) skipAutoDemoForStep();
      else scheduleAutoDemo(500, (tries || 0) + 1);
      return;
    }
    if (sample) {
      if (questAutoSample(q, lesson.session, lesson.auto, mode)) playStepSample();
    } else if (questAutoDemo(q, lesson.session, lesson.auto, SynthEngine.getPatch(), undefined, mode)) {
      runStepDemo(true);
    }
  }, delayMs);
}

// 耳で合わせる手順の手本の音を、アプリが自動で鳴らす（手順に入ったときに1回）
function playStepSample() {
  const aud = currentAudition();
  if (!aud || !aud.target) return;
  skipAutoDemoForStep(); // この手順では、もう自動では鳴らさない
  auditionTarget(aud.audition, aud.target);
  autoSamplePlaying = auditionKind === 'target';
}

// ---- 耳で合わせる手順（2回目以降のノブは、数値を伏せる） ----
// 出し方の決まりは quest-engine.js（questStepMode・questStepClues・questClueStages）。
// ここは、今の手順の状態（lesson.clue）を持ち、帯・ノブの目印・読み上げが同じ状態を見るようにする

// 手順が変わったら、その手順の出し方と、手本どおりの変更を決め直す（開いたヒントは、手順ごとに最初から）
function enterStep() {
  const q = lesson.quest;
  const s = lesson.session;
  if (!q || !s || s.finished) { lesson.clue = null; return; }
  if (lesson.clue && lesson.clue.idx === s.stepIdx) return;
  const step = q.steps[s.stepIdx];
  const patch = SynthEngine.ownPatch;
  let mode = questStepMode(q, s.stepIdx, lesson.seen);
  // ノブがもう合格の範囲に入っている手順は、伏せる意味が無い（あとは鳴らすだけ。手本を鳴らしてノブをロックしない）
  if (mode === 'ear' && questParamConds(step).every((c) => questCondMet(c, patch, null, step))) mode = 'show';
  // 戻された手順（一度は自分でできている）は、値つきで出す。戻された手順は、ノブが合えば鳴らさなくても進むので、
  // 伏せたままだと、回しているうちに帯が変わる位置で答えが分かる
  if (mode === 'ear' && s.stepIdx < s.reached) mode = 'show';
  // レシピの手本は完成形のまま変わらない。一度最後まで聴いていれば、次の手順でも「聴いた」ままにする
  const heard = q.kind === 'guide' && !!(lesson.clue && lesson.clue.heard);
  lesson.clue = { idx: s.stepIdx, mode, level: 0, dirs: null, changes: questStepFixed(step, patch), heard };
  // 実験の手本は手順ごとに変わる。前の手順の手本の破線を残さない（レシピの手本は完成形のままなので残す）
  if (q.kind === 'learn') Viz.clearTargetGhosts();
}

// 今の手順が、耳で合わせる手順か（ヒントで値を見せたあとも含む）
function stepEar() {
  const c = lesson.clue;
  return !!(c && c.mode === 'ear' && lesson.quest && lesson.session && !lesson.session.finished
    && lesson.session.stepIdx === c.idx && lesson.stray.length === 0);
}

// 今の手順の値を伏せているか（耳で合わせる手順で、まだ「範囲」のヒントを開いていない）
function stepHidden() {
  return stepEar() && !questClueShown(lesson.quest.steps[lesson.clue.idx], lesson.clue.level);
}

// 読み上げ用の「今の手順でやること」。値を伏せている間は、指示文の代わりに、決まった1行と触るノブの名前を読む
function taskSpeech() {
  const q = lesson.quest;
  const line = questTaskLine(q, RECIPES, lesson.session, stepHidden());
  if (!stepHidden()) return line;
  const names = stepChipsNow(q.steps[lesson.session.stepIdx]).filter((c) => c.type !== 'play' && !c.kept)
    .map((c) => c.name || c.text.split(' ')[0] + 'のつなぎ先');
  return `${line}（${names.join('、')}）`;
}

const DIR_SPEECH = { up: '上げる', down: '下げる', ok: 'そのまま' };

// 耳で合わせる手順の「ヒント」。押すたびに、向き → 範囲（値とノブの目印）→ 実演 の順に1つずつ見せる
function revealStepHint() {
  if (!stepEar()) return;
  const c = lesson.clue;
  const step = lesson.quest.steps[c.idx];
  const stages = questClueStages(step);
  if (c.level >= stages.length) return;
  stopAudition(); // 手本の再生中なら止める（向きは、自分の音の今の値から決める）
  const stage = stages[c.level];
  c.level += 1;
  if (stage === 'dir') c.dirs = questStepDirections(step, SynthEngine.ownPatch);
  renderLesson();
  if (stage === 'demo') { runStepDemo(false); return; }
  if (stage === 'dir') {
    const said = stepChipsNow(step).filter((chip) => chip.id && c.dirs[chip.id])
      .map((chip) => `${chip.name}は${DIR_SPEECH[c.dirs[chip.id]]}`);
    announceStatus(joinSentences('ヒント', said.join('、')));
  } else {
    announceStatus(joinSentences('ヒント', step.say));
    scheduleQuestEval(0); // 値を見せたので、札の印を今の状態に合わせる
  }
}

// 挑戦中のクエストの試聴フレーズと、お手本のパッチ。
// レシピは、手順を終えた完成形がお手本になる（quest-engine.js が手順から導く）
function currentAudition() {
  const q = lesson.quest;
  if (!q) return null;
  if (q.kind === 'challenge') {
    const r = lesson.recipe;
    return { audition: r.audition, target: Object.assign(defaultPatch(), r.init, r.target) };
  }
  if (q.kind === 'guide') return { audition: q.audition, target: questFinalPatch(q) };
  // 実験にお手本は無い。耳で合わせる手順の間だけ、その手順の手本の音（今の音 + 手順の変更）がある
  return { audition: q.audition, target: stepEar() ? questStepSample(lesson.clue.changes, SynthEngine.ownPatch, q.steps[lesson.clue.idx]) : null };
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
  askSync(); // クエストが替わった・道のりへ戻った・「使う」へ移ったら、「聞く」の欄を片付ける
  $('readout').hidden = train;
  // 挑戦中のクエストで触るノブは、かんたん表示でも出しておく（クエストを抜けたら元の表示に戻す）
  const used = questVisibleParamIds();
  markLessonRequiredParams(used);
  panelLayout = modPanelLayout(train ? questUsedParamIds(lesson.quest, lesson.recipe) : null);
  $('playLoop').hidden = train;
  for (const id of OSC_LAYER_IDS) knobEls.get(id).wrap.hidden = !panelLayout.layers;
  for (const id of OSC_UNISON_IDS) knobEls.get(id).wrap.hidden = !panelLayout.unison;
  $('block-oscB').hidden = !panelLayout.oscB;
  $('oscMixLabel').hidden = !panelLayout.oscB;
  $('block-env2').hidden = !panelLayout.env2;
  $('modRack').classList.toggle('motion-layout', !train || lesson.quest?.chapter === 'motion');
  renderAssigned();
  updateModRing();
  // 道のりの画面ではシンセ本体を隠している。表示に戻した直後は、大きさ0のまま止まっていた
  // スコープの解像度と配線の線を合わせ直す
  if (!home) Viz.refreshLayout();
  else Viz.updateGeometry();
}

function applyView(view) {
  const prev = lesson.view;
  if (prev === view) return;
  stopAudition();
  cancelAnnounce();
  if (prev === 'make') {
    clearProximityFrames();
    clearJudgeMarks();
    document.body.classList.remove('flow-knobs');
    clearQuestFocus();
    cancelQuestEval();
    Viz.clearTargetGhosts(); // 「使う」へ移ったらお手本の破線は不要
  }
  exitAssignMode();
  if (view === 'play' && hiddenPlayParams) {
    SynthEngine.applyPatch(hiddenPlayParams);
    hiddenPlayParams = null;
    refreshAllVisuals();
  }
  lesson.view = view;
  if (view === 'make' && lesson.quest) {
    const layout = modPanelLayout(questUsedParamIds(lesson.quest, lesson.recipe));
    hiddenPlayParams = modHiddenParams(SynthEngine.ownPatch, layout);
    SynthEngine.applyPatch(modHiddenParams(defaultPatch(), layout));
    refreshAllVisuals();
  }
  settings.view = view;
  saveSettings();
  for (const [id, v] of [['viewPlay', 'play'], ['viewMake', 'make']]) {
    $(id).classList.toggle('on', view === v);
    $(id).setAttribute('aria-pressed', String(view === v));
  }
  applyThemeForView(); // 明るさはタブごとに覚えている
  syncTrainLayout();
  renderLesson();
  if (view === 'play') restoreOnboardPrompt();
  if (view === 'make' && lesson.quest && !lesson.done) {
    if (lesson.recipe) {
      applyProximityFrames();
      applyJudgeMarks();
    } else {
      // タブを離れるときに、待っていた判定（手が止まってからの確認）を止めている。
      // 戻ってきたら、いまの状態でもう一度確かめる
      scheduleQuestEval(0);
    }
  }
  // クエストの表示切替でラックの中身（発展ノブの表示）が変わるため、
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
  const homeFocus = captureFocus(home);
  renderTrainHome();
  applyQuestFocus();
  renderCoach();
  restoreFocus(home, homeFocus);
}

// ---- 近さ枠: targetに関わる実ブロックの縁を、近づくほど太く・強く見せる（色は使わない） ----

function clearProximityFrames() {
  for (const id of PROXIMITY_RACK_IDS) resetProximity($(id));
}

// 今の音の近さ（ブロックの要素のid → 0〜1）
function proximityNow() {
  const patch = SynthEngine.ownPatch;
  // 枠を出すのは、課題で動かすブロックと、課題に出てこないのにお手本からずれているブロック。
  // 近さは、お手本の全体と比べて決める（答え合わせと同じ基準）
  const full = recipeFullTarget(lesson.recipe);
  const blocks = new Set(recipeTargetBlocks(lesson.recipe.target)
    .concat(recipeJudgeAll(patch, full, lesson.recipe.tol)));
  const domCloseness = {};
  for (const block of blocks) {
    const domId = BLOCK_DOM_ID[block];
    const c = recipeBlockCloseness(patch, full, block, lesson.recipe.tol);
    // 1つのDOM要素に複数のブロックが重なる場合（mod+lfo1）は、厳しい方の近さを見せる
    domCloseness[domId] = domId in domCloseness ? Math.min(domCloseness[domId], c) : c;
  }
  return domCloseness;
}

// 近さの枠の出し方（ランクで減らす。決まりは quest-engine.js の QUEST_PROXIMITY）
function proximityRule() {
  return lesson.recipe ? questProximityRule(questRank(lesson.quest, RECIPES)) : 'off';
}

function applyProximityFrames() {
  const rule = proximityRule();
  // live = 今の音の近さ / check = 答え合わせをした時点の近さ（動かしたブロックの分は消してある）/ off = 出さない
  const shown = rule === 'live' ? proximityNow() : (rule === 'check' && lesson.frames) || {};
  for (const id of PROXIMITY_RACK_IDS) {
    if (shown[id] === undefined) resetProximity($(id));
    else setProximity($(id), shown[id]);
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
  return state === 'done' ? 'クリア済み' : state === 'next' ? '次はここ' : 'まだ';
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
  if (rank.next) top.appendChild(el('div', 'th-rank-sub', `次のランクまで ${rank.toNext}`));
  const go = el('div', 'th-go');
  if (view.next) {
    const cell = questCell(view.next.id, view);
    const info = questInfo(view.next, RECIPES);
    const btn = el('button', 'btn-primary');
    btn.type = 'button';
    btn.id = 'thContinue';
    btn.appendChild(el('span', null, 'つづきから'));
    btn.appendChild(el('small', null, `${cell.label} ${info.title}`));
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
    const rowEl = el('div', 'th-row');
    rowEl.setAttribute('role', 'group');
    rowEl.setAttribute('aria-label', `第${i + 1}章 ${row.chapter.title}（${row.done}/${row.total} クリア）`);
    const name = el('h3', 'th-row-name');
    name.appendChild(el('span', 'num', String(i + 1)));
    name.appendChild(document.createTextNode(row.chapter.title));
    name.appendChild(el('small', null, row.chapter.tag));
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
      // 実在の音（ファミコン・曲・身の回りの音）と結びついたクエストには、左上に小さな印を付ける
      const used = questUsedIn(cell.quest, RECIPES);
      if (used) {
        const mark = el('span', 'u', '♪');
        mark.setAttribute('aria-hidden', 'true');
        b.appendChild(mark);
      }
      b.type = 'button';
      b.dataset.quest = cell.quest.id;
      b.setAttribute('aria-pressed', String(cell.quest.id === selectedId));
      b.setAttribute('aria-label',
        `${cell.label} ${KIND_LABELS[cell.quest.kind]} ${rankLetter}ランク ${info.title}${used ? '、' + used.tag : ''}（${cellStateText(cell.state)}）`);
      b.addEventListener('click', () => selectQuest(cell.quest.id));
      cells.appendChild(b);
    }
    rowEl.appendChild(cells);
    map.appendChild(rowEl);
  });
  root.appendChild(map);

  // 色と文字の意味（マスのランク＝クエストの難しさ。種類ごとに決まっている）。
  const legend = el('div', 'th-legend');
  for (const [letters, kind] of [[['D'], 'learn'], [['C'], 'guide'], [['B', 'A', 'S'], 'challenge']]) {
    const item = el('span');
    for (const letter of letters) item.appendChild(rankBadge(letter, true));
    item.appendChild(document.createTextNode(KIND_LABELS[kind]));
    legend.appendChild(item);
  }
  const real = el('span');
  real.appendChild(el('span', 'u', '♪'));
  real.appendChild(document.createTextNode('実在の音'));
  legend.appendChild(real);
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
  box.appendChild(rankBadge(rankLetter));
  const title = el('h3', 'th-detail-title');
  title.appendChild(el('span', 'num', cell.label));
  title.appendChild(document.createTextNode(info.title));
  box.appendChild(title);
  // どこで使われている音か（実在の音との結びつき）
  const used = questUsedIn(q, RECIPES);
  if (used) box.appendChild(usedTag(used.tag));
  const start = el('button', cell.state === 'next' ? 'btn-primary' : 'btn-quiet',
    cell.state === 'done' ? 'もう一度' : '始める');
  start.type = 'button';
  start.addEventListener('click', () => startQuest(q));
  box.appendChild(start);
}

// ---- 挑戦中: いまやること（画面の上に残る帯） ----

// 見本・お手本の間も、自分の音の設定を札に示す（エンジンの値は、一時的に見本やお手本へ差し替わっている）
// 耳で合わせる手順では、値と達成の印を伏せた札になる（開いたヒントの分だけ見える）
function stepChipsNow(step) {
  const patch = demo.restore || SynthEngine.ownPatch;
  if (stepEar()) return questStepClues(step, patch, lesson.session.events, lesson.clue.level, lesson.clue.dirs);
  return questStepChips(step, patch, lesson.session.events);
}

function refreshStepChips() {
  if (lesson.stray.length || demo.running || SynthEngine.auditioning) return;
  const step = lesson.quest.steps[lesson.session.stepIdx];
  syncStepChips(step, stepChipsNow(step));
}

// ドラッグ中も札と印だけを更新する。ボタンやノブを作り直すとフォーカスや操作が途切れる。
function syncStepChips(step, chips) {
  const nodes = $('questCoach').querySelectorAll('.step-chip');
  const waiting = lesson.session.stepIdx >= lesson.session.reached
    && chips.some((chip) => chip.type === 'play' && !chip.met)
    && chips.every((chip) => chip.type === 'play' || chip.met);
  lesson.needPlay = waiting && questParamConds(step).length > 0;
  const focusChanged = chips.some((chip, i) => chip.type === 'param' && 'kept' in chip
    && nodes[i] && nodes[i].hidden !== chip.kept);
  if (focusChanged && !demo.running) applyQuestFocus();
  chips.forEach((chip, i) => {
    const node = nodes[i];
    if (!node) return;
    node.classList.toggle('met', chip.met);
    node.hidden = !!chip.kept;
    node.classList.toggle('play-next', chip.type === 'play' && waiting);
    const status = node.querySelector('.sr-only');
    const label = chip.met ? '（達成）' : '（まだ）';
    if (status.textContent !== label) status.textContent = label;
    const knob = chip.id && knobEls.get(questActualId(chip.id, SynthEngine.ownPatch, step));
    if (knob) knob.wrap.classList.toggle('target-met', chip.met);
  });
  const missingKeep = chips.some((chip) => chip.kept === false);
  const cueNow = lesson.quest.playCue === 'now';
  $('coachNow')?.classList.toggle('quest-focus', cueNow && waiting && !demo.running && !SynthEngine.auditioning);
  $('kbWrap').classList.toggle('quest-focus', !cueNow && !demo.running && !missingKeep && (waiting || (step.focus || []).includes('@keys')));
  const button = $('coachDemo');
  if (button) button.hidden = !demo.running && (lesson.needPlay || chips.every((chip) => chip.met));
}

function renderCoach() {
  const box = $('questCoach');
  const focusKey = captureFocus(box);
  // 「聞く」の欄（ask.panel）は消さずに残し、ほかの部品はその手前に入れ直す。
  // 欄まで作り直すと、入力中の文字・変換中の日本語・流れている途中の答えが消える
  for (const node of [...box.childNodes]) if (node !== ask.panel) node.remove();
  const put = (node) => box.insertBefore(node, ask.panel);
  const q = lesson.quest;
  if (lesson.view !== 'make' || !q) return;
  const cell = questCell(q.id);
  const info = questInfo(q, RECIPES);
  const rank = questRank(q, RECIPES);
  const used = questUsedIn(q, RECIPES);
  box.className = `rank-${rank}`;
  const badge = rankBadge(rank);
  badge.setAttribute('aria-label', KIND_LABELS[q.kind] + ' ' + rank);
  put(badge);
  const main = el('div', 'coach-main');
  const title = el('h2', 'coach-title', `${cell.label} ${info.title}`);
  // どこで使われている音か（実在の音との結びつき）を、題名の横に短い札で出す
  if (used) title.appendChild(usedTag(used.tag));
  main.appendChild(title);
  const step = lesson.session && q.steps[lesson.session.stepIdx];
  const details = el('div', 'coach-details');
  details.id = 'coachDetails';
  let chips;
  if (lesson.done) {
    const clear = el('div', 'coach-result', 'クリア');
    if (lesson.rankUp) {
      clear.appendChild(rankBadge(lesson.rankUp.from, true));
      clear.appendChild(document.createTextNode(' → '));
      clear.appendChild(rankBadge(lesson.rankUp.to, true));
    }
    main.appendChild(clear);
    const insight = (lesson.recipe || q).insight;
    main.appendChild(el('div', 'coach-note', insight.split('。')[0]));
    // 実在の音のクエストは、クリアしたときに、その音の事実を見える所に出す（説明を開かなくても読める）
    if (used && used.fact) main.appendChild(el('div', 'coach-fact', used.fact));
    details.appendChild(el('p', null, insight));
  } else if (lesson.recipe) {
    // 課題の1行（お手本がどんな音か）。答え合わせのあとも出したままにし、結果は別の行に出す
    const task = el('div', 'coach-task');
    task.appendChild(el('span', 'task-label', 'お手本'));
    task.appendChild(document.createTextNode(questTaskLine(q, RECIPES, null)));
    main.appendChild(task);
    if (lesson.mismatch) {
      const labels = lesson.mismatch.map((b) => BLOCK_LABELS[b]);
      const trend = { closer: '近づいた', farther: '遠ざかった', same: 'ほぼ同じ' };
      main.appendChild(el('div', 'coach-result',
        `ズレ ${labels.length}: ${labels.join('・')}${lesson.trend ? '（' + trend[lesson.trend] + '）' : ''}`));
    }
  } else {
    // 課題の1行（今の手順でやること）。下の札は、その進み具合を示す
    main.appendChild(el('div', 'coach-task',
      lesson.stray.length ? '手順に無い設定を元に戻す' : questTaskLine(q, RECIPES, lesson.session, stepHidden())));
    const list = el('div', 'coach-chips');
    if (lesson.stray.length) {
      for (const name of strayNames()) list.appendChild(el('span', 'step-chip', name));
    } else {
      chips = stepChipsNow(step);
      for (const chip of chips) {
        const node = el('span', chip.hidden ? 'step-chip chip-hidden' : 'step-chip');
        if (chip.name) node.appendChild(el('span', 'chip-name', chip.name));
        node.appendChild(el('b', null, chip.text));
        node.appendChild(el('span', 'sr-only'));
        list.appendChild(node);
      }
    }
    main.appendChild(list);
    if (!lesson.stray.length && lesson.regressedTo === null) {
      if (lesson.lastStep) main.appendChild(el('div', 'coach-note', questStepHeadline(lesson.lastStep)));
      details.appendChild(el('p', null, lesson.lastStep ? lesson.lastStep.learned : q.intro));
    }
  }
  // 再現では、事実が答えの手がかりになるので、クリアするまで出さない（決まりは questShowsFact）。
  // クリアしたあとは、上の見える行に出しているので、ここには重ねて出さない
  if (used && used.fact && !lesson.done && questShowsFact(q, false)) {
    const row = el('p', 'used-fact');
    row.appendChild(el('b', null, used.tag));
    row.appendChild(document.createTextNode('　' + used.fact));
    details.appendChild(row);
  }
  for (const hint of lesson.hints) {
    const row = el('p');
    row.appendChild(el('b', null, hint.label));
    row.appendChild(document.createTextNode('　' + hint.text));
    details.appendChild(row);
  }
  put(main);

  const side = el('div', 'coach-side');
  const acts = el('div', 'coach-actions');
  const addAct = (id, label, onClick, cls) => {
    const button = el('button', cls || 'btn-quiet', label);
    button.type = 'button';
    button.id = id;
    button.addEventListener('click', onClick);
    acts.appendChild(button);
    return button;
  };
  const aud = currentAudition();
  // 鳴っている間は、同じボタンが「止める」になる（syncAuditionButtons）
  const playOrStop = (kind, play) => () => (auditionKind === kind ? stopByUser() : play());
  const flowSteps = [];
  // 手本のパッチは、押した時点で決める（実験の手本は、今の音に手順の変更を重ねたもの。帯を描いた時点の音で固定しない）
  const playTarget = () => {
    stopAudition(); // 見本の途中なら、先に元の音へ戻す
    const now = currentAudition();
    if (now && now.target) auditionTarget(now.audition, now.target);
  };
  const addTarget = () => flowSteps.push(addAct('coachTarget', '手本', playOrStop('target', playTarget)));
  const addDemo = () => addAct('coachDemo', demo.running ? '止める' : '見本', () => (demo.running ? stopByUser() : runStepDemo(false)));
  if (lesson.stray.length) {
    addAct('coachReset', '元に戻す', () => { stopAudition(); resetStrayParams(); });
    if (aud.target) addTarget();
  } else if (stepEar()) {
    // 耳で合わせる手順: 手本 → ヒント の順。見本（アプリの実演）は答えの位置まで回して見せるので、
    // ヒントを最後の段（実演）まで開いてから出す
    const stages = questClueStages(step);
    if (aud.target) addTarget();
    addAct('coachStepHint', 'ヒント', revealStepHint).disabled = lesson.clue.level >= stages.length;
    if (lesson.clue.level >= stages.length) addDemo();
  } else {
    if (step && questParamConds(step).length) addDemo();
    if (aud.target) addTarget();
  }
  if (lesson.recipe) {
    // 再現は、進む順（手本 → 聴き比べ → 答え合わせ → ヒント）に並べ、次に押すものを1つだけ目立たせる（syncFlowButtons）
    flowSteps.push(addAct('coachCompare', '聴き比べ', playOrStop('compare', () => auditionCompare(aud.audition, aud.target))));
    if (!lesson.done) {
      // 手本・聴き比べが鳴っている間に押されたら、先に止める（聴き比べの後半は、エンジンの音が差し替わって
      // いないので、auditionKind でも見る。止めないと、結果を出したあとも音が鳴り続ける）
      flowSteps.push(addAct('coachCheck', '答え合わせ', () => {
        if (auditionKind || SynthEngine.auditioning) stopAudition();
        doCheck();
      }));
      const hint = addAct('coachHint', 'ヒント', () => {
        if (auditionKind || SynthEngine.auditioning) stopAudition();
        revealNextHint();
      });
      hint.disabled = lesson.hints.length >= HINT_LABELS.length;
    }
    // 3つのボタンの間に「›」を出して、この順に進むことを示す（styles.css の .flow-step）
    for (const b of flowSteps) b.classList.add('flow-step');
  }
  addAct('coachNow', '今の音', () => auditionCurrent(aud.audition));
  addAct('coachLoop', 'ループ', () => setLoop(!loopOn)).setAttribute('aria-label', 'ループ（今の音を繰り返す）');
  if (lesson.done) {
    const next = pathView().next;
    if (next) addAct('coachNext', '次へ', () => startQuest(next), 'btn-go');
  }
  addAct('coachBack', '道のり', exitQuest);
  side.appendChild(acts);
  const progress = el('div', 'coach-progress');
  if (lesson.session) {
    const s = lesson.session;
    const dots = el('div', 'coach-dots');
    dots.setAttribute('aria-hidden', 'true');
    q.steps.forEach((_, i) => dots.appendChild(el('i', lesson.stray.length ? 'done' : stepState(s, i))));
    progress.appendChild(dots);
    progress.appendChild(el('span', 'sr-only', `ステップ ${Math.min(s.stepIdx + 1, q.steps.length)} / ${q.steps.length}`));
  }
  // 「聞く」（Claude に質問する欄を開く）と「説明」は、並べてひとまとまりにする
  const tools = el('span', 'coach-tools');
  const askBtn = el('button', 'btn-quiet coach-more', '聞く');
  askBtn.id = 'coachAskBtn';
  askBtn.type = 'button';
  askBtn.setAttribute('aria-label', '聞く（Claude に質問する）');
  askBtn.setAttribute('aria-controls', 'coachAsk');
  askBtn.setAttribute('aria-expanded', String(ask.open));
  askBtn.addEventListener('click', toggleAsk);
  tools.appendChild(askBtn);
  const more = el('button', 'btn-quiet coach-more', '説明');
  more.id = 'coachMore';
  more.type = 'button';
  more.disabled = !details.firstChild;
  // 開いても出すものが無いとき（ヒントを開く前の再現）は、ボタンごと出さない。押せないボタンのために、
  // 狭い画面で帯が1段高くなって、シンセ本体を隠していた
  more.hidden = more.disabled;
  more.setAttribute('aria-controls', details.id);
  // 説明を出すのは、「説明」を開いているとき（保存する好み）と、この挑戦でヒントを開いたとき。
  // ヒントを開いただけで保存する好みまで「開く」に変えると、次のクエストから長い文が常に出てしまう
  const showDetails = () => {
    details.hidden = more.disabled || !(settings.coachDetails || lesson.hintOpen);
    more.setAttribute('aria-expanded', String(!details.hidden));
  };
  more.addEventListener('click', () => {
    settings.coachDetails = details.hidden;
    lesson.hintOpen = false;
    showDetails();
    saveSettings();
    Viz.updateGeometry();
  });
  showDetails();
  tools.appendChild(more);
  progress.appendChild(tools);
  side.appendChild(progress);
  put(side);
  put(details);
  if (ask.open) askRefreshExample(); // 手順が進んだら、「聞く」の入力欄の例も今の手順に合わせる
  syncLoopButton();
  syncAuditionButtons(); // 「止める」の表示と、再現の「次に押すボタン」
  if (chips) syncStepChips(step, chips);
  restoreFocus(box, focusKey);
  if (focusKey && (!document.activeElement || document.activeElement === document.body
      || document.activeElement.hidden || document.activeElement.disabled)) {
    ($('coachNext') || $('coachNow')).focus({ preventScroll: true });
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

// ずれている設定の名前（例: FILTERの「タイプ」、LFO1の「速さ」）。
// つなぐ元・つなぎ先は画面に直接の部品が無いので、まとめて「LFO1のつなぎ先」と呼ぶ
function strayNames() {
  const names = lesson.stray.map((id) => {
    const src = MOD_SOURCE[id.split('.')[0]];
    if (HIDDEN_PARAMS.has(id)) return src.toUpperCase() + 'のつなぎ先';
    const def = paramById(id);
    const block = src ? src.toUpperCase() : (BLOCK_LABELS[def.block] || def.block);
    return `${block}の「${def.name}」`;
  });
  return [...new Set(names)];
}

// 手順に無いつまみを、お手本（完成形）の位置へ戻す
function resetStrayParams() {
  const q = lesson.quest;
  if (!q || !lesson.session || lesson.stray.length === 0 || SynthEngine.auditioning || demo.running) return;
  const final = modSortedPatch(questFinalPatch(q));
  const order = modSlotOrder(SynthEngine.ownPatch);
  const wanted = new Set(lesson.stray);
  for (const [id, value] of Object.entries(final)) {
    const actual = modActualId(id, order);
    if (wanted.has(actual)) setParam(actual, value);
  }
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
  enterStep(); // 手順が変わっていたら、出し方（見せる・耳で合わせる）と手本の音を決め直す
  if (r.stray.length > 0) {
    // 手順のつまみは全部合っているが、手順に無いつまみがお手本からずれている（クリアにしない）。
    // 同じ状態のまま何度も知らせない
    lesson.needPlay = false;
    lesson.regressedTo = null;
    if (prevStray.join() === r.stray.join()) return;
    renderLesson();
    flashCoach();
    announceStatus(joinSentences('手順は全部できましたが、手順に無いところが動いていて、お手本と違う音になっています', `${strayNames().join('、')}を元に戻しましょう`));
    return;
  }
  if (r.completed.length === 0 && r.regressedTo === null) {
    if (prevStray.length) renderLesson();
    else refreshStepChips();
    return;
  }
  lesson.needPlay = false;

  const lastStep = q.steps[r.completed[r.completed.length - 1]];
  if (lastStep) {
    lesson.lastStep = lastStep;
    if (lastStep.watch) Viz.pulseScope(lastStep.watch); // 説明の「どこを見るか」に合わせて表示を光らせる
  }
  lesson.regressedTo = r.regressedTo;
  if (r.session.finished) {
    completeQuest();
  }
  renderLesson();
  flashCoach();
  if (r.session.finished) {
    // 最後のステップの説明も読み上げる（クリアの知らせだけだと、最後に何が起きたかが伝わらない）
    announceStatus(joinSentences('できました', lastStep && lastStep.learned, 'クエストクリア', q.insight));
    focusCoachNext();
  } else if (r.regressedTo !== null) {
    announceStatus(joinSentences('お手本とずれているところがありました',
      `ステップ${r.regressedTo + 1}をもう一度合わせましょう`, taskSpeech()));
  } else {
    announceStatus(joinSentences('できました', lastStep.learned, `次: ${taskSpeech()}`));
    // 次のステップも、先に見本を見せる。耳で合わせる手順なら、手本の音を鳴らす（出す条件は questAutoDemo / questAutoSample）
    scheduleAutoDemo(AUTO_DEMO_NEXT_MS);
  }
}

// クリアしたとき、フォーカスが行き場を失っていたら（押していたボタンが描き直しで無くなったら）、
// つぎの行き先のボタン（帯の「つぎへ」）へ移す。フォーカスが残っているときは動かさない
// （「♪ いまの音」を Enter で続けて押している人のフォーカスを奪うと、次の Enter でクリアの画面を飛ばしてしまう）
function focusCoachNext() {
  const active = document.activeElement;
  if (active && active !== document.body && document.contains(active)) return;
  const b = $('coachNext') || $('coachBack');
  if (b) b.focus({ preventScroll: true });
}

// 鍵盤や「いまの音を聴く」で、自分の音を鳴らした（「鳴らして確かめる」ステップの完了条件）
function questOnPlay() {
  if (lesson.view !== 'make' || !lesson.quest || !lesson.session || lesson.session.finished) return;
  if (SynthEngine.auditioning || demo.running) return; // お手本・見本の再生は、自分で鳴らしたことに数えない
  // つまみを合わせたあとの音だけを「確かめた」に数える（合わせる前に鳴らした音では、変化を聴いていない）
  lesson.session = questSessionPlayed(lesson.quest, lesson.session, SynthEngine.getPatch());
  // 鳴らした瞬間に表示を切り替えず、音を聴く間を少し置いてから進める。
  // 「くり返す」は周の頭ごとにここへ来るので、先に入っている予約は後ろへずらさない
  refreshStepChips();
  scheduleQuestEval(900, true);
}

// クリアの記録。ランクが上がったら、クリアの表示で知らせる
function completeQuest() {
  const before = playerRank().rank;
  settings.recipesDone[lesson.quest.id] = true;
  const after = playerRank().rank;
  lesson.rankUp = before !== after ? { from: before, to: after } : null;
  lesson.done = true;
  lesson.frames = null;
  saveSettings();
  updateNavProgress();
  clearProximityFrames();
  clearJudgeMarks();
  markFlowTargets();
}

// ---- 再現: お手本を耳で聴いて、答え合わせとヒントを頼りに自分で作る ----

// ---- 答え合わせの結果の印: 合っていたブロックに ✓、ズレていたブロックに「ズレ」を、ラックの見出しに出す ----
// 「どこを直せば近づくか」を、帯の文字を読まなくても、直すノブのある場所で分かるようにする。
// 出すのは、答え合わせが返すブロックの名前だけ（ノブの名前や数値は明かさない。帯の「ズレ n: …」と同じ中身）

function clearJudgeMarks() {
  for (const id of new Set(Object.values(JUDGE_DOM_ID))) $(id).classList.remove('judge-ok', 'judge-off');
}

// お手本で動かすブロック（直すノブがある箱）に目印を付ける。「ノブを触る番」のとき、ここを光らせる（styles.css の flow-knobs）
function markFlowTargets() {
  const ids = new Set(lesson.view === 'make' && lesson.recipe && !lesson.done
    ? recipeTargetBlocks(lesson.recipe.target).map((b) => JUDGE_DOM_ID[b]) : []);
  for (const id of new Set(Object.values(JUDGE_DOM_ID))) $(id).classList.toggle('flow-target', ids.has(id));
}

function applyJudgeMarks() {
  clearJudgeMarks();
  if (lesson.view !== 'make' || !lesson.recipe || !lesson.judged || lesson.done) return;
  const state = {};
  // 1つの箱に2つのブロックが重なるとき（LFO1 と、つなぎ先・深さ）は、片方でもズレていれば「ズレ」
  for (const b of lesson.judged.ok) state[JUDGE_DOM_ID[b]] = 'judge-ok';
  for (const b of lesson.judged.off) state[JUDGE_DOM_ID[b]] = 'judge-off';
  for (const [id, cls] of Object.entries(state)) $(id).classList.add(cls);
}

// ノブを動かしたブロックの印は、古くなるので消す（次の答え合わせで付け直す）。id が無ければ全部消す
function staleJudgeMark(id) {
  if (!lesson.judged) return;
  const def = id ? paramById(id) : null;
  if (!def) {
    lesson.judged = null;
  } else {
    const dom = JUDGE_DOM_ID[recipeParamBlock(def.id)];
    // 動かしたノブが、ほかのブロックの判定を変えることがある（波形を基本波形に替えると、WT位置へのつなぎは音に
    // 効かなくなり、LFO1のズレが消える、など）。今の判定と食い違う印も、古いので消す。
    // 消すだけで、新しい印は付けない（新しい判定は、「答え合わせ」を押したときに出す）
    const nowOff = recipeJudgeAll(SynthEngine.ownPatch, recipeFullTarget(lesson.recipe), lesson.recipe.tol);
    lesson.judged = {
      ok: lesson.judged.ok.filter((b) => JUDGE_DOM_ID[b] !== dom && !nowOff.includes(b)),
      off: lesson.judged.off.filter((b) => JUDGE_DOM_ID[b] !== dom && nowOff.includes(b)),
    };
  }
  applyJudgeMarks();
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
  if (off.length === 0) return '今のところ近づけているようです。答え合わせしてみましょう';
  if (levelIdx === 1) return `${off.map((b) => BLOCK_LABELS[b] || b).join('、')}のあたりに注目してみて`;
  // 課題で動かすノブがずれているブロックには、課題のヒントを出す。課題に出てこないブロックがズレているときや、
  // 課題のノブは合っていて、同じブロックの別のノブだけが動いているとき（波形は合っているのに半音を動かした、など）は、
  // 決まった文言で「元に戻す」と伝える（課題のヒントを出すと、もう合っているノブを直すよう案内してしまう）
  const patch = SynthEngine.getPatch();
  const undo = 'ダブルクリック（スマートフォンではダブルタップ）で元に戻してみて';
  return off.map((b) => {
    const label = BLOCK_LABELS[b] || b;
    if (!r.blockHints[b]) return `${label}は、このお手本では最初の状態から動かしません。動かしたノブを、${undo}`;
    const kind = recipeBlockHintKind(patch, r, b);
    if (kind === 'level') return '今はOSC Bのレベルが0%です。Bのレベルを上げて、重なる音を聴いてみよう';
    if (kind === 'extra') return `${label}の、このお手本では動かさないノブが動いています。そのノブを、${undo}`;
    return r.blockHints[b];
  }).join('　/　');
}

function revealNextHint() {
  // お手本の一時パッチを、自分の音として判定しない。
  if (!lesson.recipe || lesson.done || lesson.hints.length >= HINT_LABELS.length || SynthEngine.auditioning) return;
  const levelIdx = lesson.hints.length;
  lesson.hints.push({ label: HINT_LABELS[levelIdx], text: hintTextAt(lesson.recipe, levelIdx) });
  lesson.flow = questFlowOn(lesson.flow, 'hint');
  lesson.hintOpen = true; // 開いたヒントは、その場で見せる（「説明」の開閉の好みは変えない）
  const openedHint = lesson.hints[lesson.hints.length - 1];
  renderLesson();
  announceStatus(`${openedHint.label}。${openedHint.text}`);
}

function doCheck() {
  // お手本の一時パッチを、自分の音として判定しない。
  if (!lesson.recipe || lesson.done || SynthEngine.auditioning) return;
  const off = currentMismatchBlocks();
  // 全体距離の推移から「近づいているか」の勢いを出す（2回目以降の不一致時のみ表示）
  // 距離はお手本の全体から求める（高さを合計で比べる）。平均を取るのは、課題で動かすつまみ
  const dist = recipeTotalDistance(SynthEngine.getPatch(), lesson.recipe.target, lesson.recipe.tol, recipeFullTarget(lesson.recipe));
  lesson.trend = (lesson.lastDistance === null || off.length === 0) ? null
    : (lesson.lastDistance - dist > 0.02 ? 'closer' : (dist - lesson.lastDistance > 0.02 ? 'farther' : 'same'));
  lesson.lastDistance = dist;
  lesson.mismatch = off;
  // ラックの見出しに出す印。合っている印を出すのは、お手本で動かすブロックだけ
  lesson.judged = { off: off.slice(), ok: recipeTargetBlocks(lesson.recipe.target).filter((b) => !off.includes(b)) };
  lesson.flow = questFlowOn(lesson.flow, 'check');
  // ランクAは、答え合わせをした時点の近さだけを枠に出す
  lesson.frames = proximityRule() === 'check' && off.length > 0 ? proximityNow() : null;
  if (off.length === 0) completeQuest();
  else applyProximityFrames();
  applyJudgeMarks();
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
  clearJudgeMarks();
  const recipe = q.kind === 'challenge' ? RECIPES.find((r) => r.id === q.recipe) : null;
  if (q.kind === 'challenge' && !recipe) return; // 内容の不整合（テストが検出する）。画面を壊さない
  hiddenPlayParams = null;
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
  lesson.lastStep = null;
  lesson.needPlay = false;
  lesson.stray = [];
  lesson.hints = [];
  lesson.hintOpen = false;
  lesson.mismatch = null;
  lesson.lastDistance = null;
  lesson.trend = null;
  lesson.done = false;
  lesson.rankUp = null;
  lesson.selected = null;
  lesson.flow = recipe ? questFlowStart() : null;
  lesson.judged = null;
  // クリア済みのクエストをやり直すときは、見本を自動では出さない（「見本」を押せば出る）
  lesson.auto = { cleared: !!settings.recipesDone[q.id], skipped: false, shown: [] };
  // 「初めて触るノブか」は、始めた時点の完了記録で決める（途中でクリアしても、その挑戦の間は変えない）
  lesson.seen = questSeenKeys(QUESTS, settings.recipesDone);
  lesson.clue = null;
  lesson.frames = null;
  enterStep();

  syncTrainLayout(); // 先にシンセ本体を表示してから、ノブの見た目と配線の線を合わせる
  refreshAfterPatchApply();
  renderLesson();
  if (recipe) applyProximityFrames();
  markFlowTargets();
  window.scrollTo(0, 0);
  const info = questInfo(q, RECIPES);
  announceStatus(joinSentences(`${KIND_LABELS[q.kind]}「${info.title}」を開始`,
    recipe ? 'お手本を聴いて、同じ音を作りましょう' : taskSpeech()));
  // 押したボタン（つづきから・はじめる・つぎへ）は、画面ごと消える。フォーカスを帯の最初のボタンへ移して、
  // キーボードで操作している人が画面の先頭からたどり直さなくて済むようにする
  const first = $('questCoach').querySelector('button:not([hidden]):not(:disabled)');
  if (first) first.focus({ preventScroll: true });
  // 最初に、見本の音を鳴らす（決まりは quest-engine.js の QUEST_AUTO）。「始める」のクリックが音声の許可になる。
  // 画面を描き終えたあと、いちばん最後に始める（お手本の値で画面を描かないため）
  //   再現・レシピ: お手本（レシピは完成形）を1回。鳴っている間は、帯の「手本」が「止める」になる
  //   実験: 最初のステップの見本（アプリの実演）
  if (questAutoTarget(q)) {
    const aud = currentAudition();
    auditionTarget(aud.audition, aud.target, () => scheduleAutoDemo(AUTO_DEMO_START_MS));
  } else {
    scheduleAutoDemo(AUTO_DEMO_START_MS);
  }
}

// 道のりの画面へ戻る。作った音はそのまま残る（「使う」でも続けて触れる）
function exitQuest() {
  stopAudition();
  cancelAnnounce();
  exitAssignMode();
  cancelQuestEval();
  Viz.clearTargetGhosts();
  clearProximityFrames();
  clearJudgeMarks();
  clearQuestFocus();
  lesson.quest = null;
  lesson.recipe = null;
  lesson.session = null;
  lesson.flow = null;
  lesson.judged = null;
  lesson.auto = null;
  lesson.clue = null;
  lesson.seen = null;
  lesson.frames = null;
  markFlowTargets();
  syncFlowButtons(); // 「ノブを触る番」の合図を消す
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
function lessonOnParamChange(id) {
  if (!lesson.quest || lesson.done) return;
  if (lesson.recipe) {
    // 挑戦が続いている間は、「使う」で音を変えたときも、印と聴き比べの記録を古くする
    // （「鍛える」へ戻ったときに、変える前の答え合わせの印がそのまま出ないように）
    staleJudgeMark(id); // 動かしたブロックの印は古くなる
    noteFlow('change'); // 次に押すのは「聴き比べ」
    // 答え合わせのときの枠（ランクA）は、近さが変わったブロックの分を消す（プリセットを読み込んだときも同じ）
    if (lesson.frames) lesson.frames = questFramesKept(lesson.frames, proximityNow());
    if (lesson.view === 'make') applyProximityFrames();
    return;
  }
  if (lesson.view !== 'make') return;
  skipAutoDemoForStep(); // 自分で触り始めた人には、自動の見本を出さない
  // つなぎ直すと深さの目印を付ける行も変わる。値だけを動かしたときは描き直さない。
  if (id?.endsWith('.dst') || id?.endsWith('.src')) applyQuestFocus();
  refreshStepChips();
  scheduleQuestEval(350);
}

// ---------- Claude に聞く（分からない言葉や、今の画面で起きていることを聞く） ----------
//
// 帯の「聞く」で開く欄。質問は、同じ場所の中継（/api/ask。functions/api/ask.js）を通って Claude へ届く。
// 画面には API の鍵を置かない。中継が無い場所（手元の確認用サーバーなど）・未設定・オフライン・回数の上限は、
// 欄の中の短い文で知らせる（黙って失敗しない）。
//
// 入力欄と答えの欄は、帯の描き直し（renderCoach）のたびに作り直さず、同じ要素を使い続ける。
// 作り直すと、入力中の文字・変換中の日本語・流れている途中の答えが消える。
// 文章の組み立てと応答の読み取りは ask-engine.js（純粋関数。テスト済み）。
const ASK_ENDPOINT = 'api/ask';

const ask = {
  panel: null, form: null, input: null, send: null, answer: null, text: null, note: null,
  open: false,
  questId: null,    // この欄を使っているクエスト。替わったら、中身を消して閉じる
  status: null,     // 使えるか: null（未確認）| 'checking' | 'ready' | 'limit' | 'unavailable' | 'offline'
  checkSeq: 0,      // 「使えるか」の確認の通し番号。いちばん新しい確認の結果だけを使う
  notice: false,    // 知らせに出ているのが、続く理由（使えない・オフライン・今日の分は終わり）か。使えるようになったら消す
  parked: false,    // 入力欄を止めたときに、フォーカスを「聞く」のボタンへ移した。使えるようになったら入力欄へ戻す
  busy: false,      // 答えを待っている・流れている
  composing: false, // 日本語入力の変換中
  abort: null,      // 今の通信を止めるための AbortController
};

function buildAskPanel() {
  const panel = el('div', 'coach-ask');
  panel.id = 'coachAsk';
  panel.hidden = true;
  const form = el('form', 'ask-form');
  const input = el('input', 'ask-input');
  input.id = 'askInput';
  input.type = 'text';
  input.maxLength = ASK_Q_MAX;
  input.autocomplete = 'off';
  input.enterKeyHint = 'send';
  input.setAttribute('aria-label', 'Claude に質問');
  const send = el('button', 'btn-go', '送る');
  send.id = 'askSend';
  send.type = 'submit';
  const answer = el('p', 'ask-answer');
  answer.id = 'askAnswer';
  // 答えの文字と、知らせ（待っている印・うまくいかなかった理由）は、別々の要素に出す。
  // 途中まで届いた答えを残したまま、知らせだけを消せるようにする（つながり直したときなど）
  const text = el('span', 'ask-text');
  const note = el('span', 'ask-note');
  answer.appendChild(text);
  answer.appendChild(note);
  form.appendChild(input);
  form.appendChild(send);
  panel.appendChild(form);
  panel.appendChild(answer);
  $('questCoach').appendChild(panel);
  Object.assign(ask, { panel, form, input, send, answer, text, note });

  // 送信は form の submit で受ける（Enter でも「送る」でも同じ道を通る）。
  // 日本語入力の変換を確定する Enter では送らない。Safari は確定の Enter より先に compositionend を出すので、
  // 「変換が終わった」は少し遅らせて受け取る
  input.addEventListener('compositionstart', () => { ask.composing = true; });
  input.addEventListener('compositionend', () => { setTimeout(() => { ask.composing = false; }, 0); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!ask.busy && !ask.composing) askSubmit();
  });
  // 答えが流れている間、ボタンは「止める」になる（その間は type を button にするので、Enter では止まらない）
  send.addEventListener('click', () => { if (ask.busy) askStop(); });
  // つながり直したら確かめ直し、切れたらすぐ知らせる
  window.addEventListener('offline', () => { if (ask.open && !ask.busy) askSetStatus('offline'); });
  window.addEventListener('online', () => {
    if (!ask.open || ask.status !== 'offline') return;
    ask.status = null;
    if (ask.notice) askSetNote(''); // 「オフラインです」だけを消す。途中まで届いていた答えは残す
    askRender();
    askCheck();
  });
  // こちらでフォーカスを「聞く」のボタンへ移したあと、利用者が自分でほかへ動かしたら、もう入力欄へは戻さない
  document.addEventListener('focusin', () => {
    if (document.activeElement !== $('coachAskBtn')) ask.parked = false;
  });
}

// 帯の札1つぶんの文字（名前・中身・読み上げ用の「達成／まだ」）を、画面に出ているとおりに読む
function askChipText(node) {
  if (node.hidden) return '';
  if (!node.children.length) return node.textContent.trim();
  let text = '';
  for (const part of node.children) {
    const piece = part.textContent.trim();
    if (!piece) continue;
    text += part.classList.contains('sr-only') || !text ? piece : ' ' + piece;
  }
  return text;
}

// 今の画面の状態（ask-engine.js の askContextText / askPlaceholder へ渡す）。
// ノブの値は自分の音から取る。お手本の試聴中は音源の値がお手本に、見本の最中は実演の値に差し替わっているので、
// 自分の音（SynthEngine.ownPatch。見本の最中は、始める前に控えた demo.restore）を使う。
// お手本の値・まだ開いていないヒントは、ここでは渡すが、askContextText が読まない（test/ask-engine.test.mjs）。
// 実験・レシピの「課題の1行」と札は、手順のデータから作り直さず、帯に出ている文字をそのまま読む。
// 帯の出し方が変わっても（たとえば、数値を伏せて耳で合わせる手順）、画面に出ていない数値を Claude へ送らない
function askState() {
  const q = lesson.quest;
  if (lesson.view !== 'make' || !q) return null;
  const cell = questCell(q.id);
  const bar = $('questCoach');
  const taskLine = bar.querySelector('.coach-task');
  return {
    label: cell ? cell.label : '',
    title: questInfo(q, RECIPES).title,
    kindLabel: KIND_LABELS[q.kind],
    oscBVisible: $('block-oscB')?.hidden === false,
    env2Visible: $('block-env2')?.hidden === false,
    layersVisible: $('controls-oscA')?.querySelector('[data-param="oscA.sub"]')?.hidden === false,
    unisonVisible: $('controls-oscA')?.querySelector('[data-param="oscA.unison"]')?.hidden === false,
    quest: q,
    recipe: lesson.recipe,
    session: lesson.session,
    task: taskLine && !lesson.recipe ? taskLine.textContent.trim() : '',
    chips: [...bar.querySelectorAll('.coach-chips .step-chip')].filter((node) => !node.hidden).map(askChipText).filter(Boolean),
    lastStep: lesson.lastStep,
    hideNote: lesson.regressedTo !== null || lesson.stray.length > 0,
    hints: lesson.hints,
    mismatch: lesson.mismatch ? lesson.mismatch.map((block) => BLOCK_LABELS[block]) : null,
    done: lesson.done,
    patch: demo.restore || SynthEngine.ownPatch,
  };
}

// 答えの文字を出す。必ず文字として描く（Claude の答えを HTML として解釈させない）
function askSetText(text) {
  ask.text.textContent = text;
}

// 知らせ（待っている印・うまくいかなかった理由）を出す。空なら消す。
// lasting は、続く理由（使えない・オフライン・今日の分は終わり）のとき true。使えるようになったら、その知らせだけを消す
function askSetNote(text, lasting) {
  ask.note.textContent = text;
  ask.notice = !!text && !!lasting;
  // 答えの下に知らせを足したときは、知らせが見える所まで送る（欄の高さは決まっていて、長い答えの下は隠れている）
  if (text && ask.text.textContent) ask.answer.scrollTop = ask.answer.scrollHeight;
}

// 入力欄の例を、今の手順に合わせる（帯が描き直されたときにも呼ぶ。入力中の文字とフォーカスには触らない）
function askRefreshExample() {
  ask.input.placeholder = askPlaceholder(askState());
}

// 欄の部品を、今の状態に合わせる
function askRender() {
  const blocked = askIsLasting(ask.status);
  // 使えないと分かって入力欄や「送る」を止めるとき、そこにあったフォーカスが行き場を失わないよう「聞く」のボタンへ移す
  const hadFocus = document.activeElement === ask.input || document.activeElement === ask.send;
  ask.send.textContent = ask.busy ? '止める' : '送る';
  ask.send.type = ask.busy ? 'button' : 'submit';
  ask.send.disabled = blocked && !ask.busy;
  ask.input.disabled = blocked;
  askRefreshExample();
  if (hadFocus && blocked && !ask.busy && $('coachAskBtn')) {
    $('coachAskBtn').focus({ preventScroll: true });
    ask.parked = true; // 移したことを覚える（上の focus() で届く知らせは「聞く」のボタン宛てなので、この印は消えない）
  }
}

function askSetStatus(status) {
  ask.status = status;
  if (status === 'ready') {
    // 使えるようになったら、前に出した「使えません」の知らせを消す（答えは消さない）
    if (ask.notice) askSetNote('');
  } else if (!ask.busy) {
    const text = askMessage(status);
    askSetNote(text, true);
    if (ask.open) announceStatus(text);
  }
  // 止めていた入力欄が使えるようになったら、こちらで「聞く」のボタンへ移したフォーカスを入力欄へ戻す。
  // 利用者が自分でボタンへ移動していたとき（ask.parked が偽）は、動かさない
  const giveBack = status === 'ready' && ask.open && ask.parked && document.activeElement === $('coachAskBtn');
  askRender();
  if (giveBack) ask.input.focus({ preventScroll: true });
}

// 使えるかどうかを確かめる（費用はかからない）。使えると分かったあとは、開くたびには確かめない。
// ただし、つながっていないことは、開くたびに先に見る（閉じている間に切れたことに気づけるように）
async function askCheck() {
  if (navigator.onLine === false) {
    ask.checkSeq += 1;
    askSetStatus('offline');
    return;
  }
  // 答えを待っている間は確かめない（その送信の結果で、使えるかどうかが分かる）
  if (ask.busy || ask.status === 'ready' || ask.status === 'checking') return;
  ask.status = 'checking';
  const seq = ++ask.checkSeq;
  let status;
  try {
    const res = await fetch(ASK_ENDPOINT, { cache: 'no-store', headers: { Accept: 'application/json' } });
    status = askStatusOf(res.status, res.headers.get('Content-Type'), await res.text());
  } catch (err) {
    status = navigator.onLine === false ? 'offline' : 'unavailable';
  }
  // 待っている間に、欄が片付けられた・新しい確認が始まった。古い確認の結果は使わない
  // （クエストを替えた直後に、前のクエストで始めた確認の失敗が、新しい確認の成功を打ち消さないように）
  if (seq !== ask.checkSeq || ask.status !== 'checking') return;
  askSetStatus(status);
}

function toggleAsk() {
  ask.open = !ask.open;
  ask.parked = false;
  ask.panel.hidden = !ask.open;
  const button = $('coachAskBtn');
  if (button) button.setAttribute('aria-expanded', String(ask.open));
  Viz.updateGeometry(); // 帯の高さが変わる
  if (!ask.open) return;
  askRender();
  askCheck();
  if (!ask.input.disabled) ask.input.focus({ preventScroll: true });
}

function askStop() {
  if (ask.abort) ask.abort.abort();
}

// 質問を送り、流れてくる答えを、届いた順に欄へ出す
async function askSubmit() {
  const typed = ask.input.value; // 送ったときの入力。答えを待つ間に書き換えられたら、終わっても消さない
  const q = askCleanQuestion(typed);
  if (!q || ask.busy) return;
  if (navigator.onLine === false) {
    askSetStatus('offline');
    return;
  }
  // ここから先は、この送信の結果で「使えるか」を決める。先に始めていた確認（GET）の結果は、もう使わない
  // （確認の失敗があとから届いて、答えが出たのに入力欄が止まる、という食い違いを防ぐ）
  ask.checkSeq += 1;
  if (ask.status === 'checking') ask.status = null;
  const controller = new AbortController();
  ask.abort = controller;
  ask.busy = true;
  askSetText('');
  askSetNote('…');
  askRender();
  let state = askApply(null, null);
  let stopped = false;
  let reached = false; // 中継が答えを流し始めた（設定が済んでいて、回数も残っている）
  try {
    const res = await fetch(ASK_ENDPOINT, {
      method: 'POST', cache: 'no-store', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q, ctx: askContextText(askState()) }),
    });
    const type = res.headers.get('Content-Type');
    if (!askIsStream(res.status, type) || !res.body) {
      // 流れにならなかった応答（中継の短い応答）。その理由を、そのまま使う
      state = askFailed(state, askPostFailure(res.status, type, await res.text()));
    } else {
      reached = true;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let carry = '';
      while (!state.done && !state.error) {
        const { done, value } = await reader.read();
        if (done) break;
        const fed = askFeed(carry, decoder.decode(value, { stream: true }));
        carry = fed.carry;
        for (const event of fed.events) state = askApply(state, event);
        if (state.text && ask.abort === controller) {
          askSetText(state.text);
          askSetNote('');
        }
      }
      reader.cancel().catch(() => {});
      state = askFinish(state);
    }
  } catch (err) {
    stopped = controller.signal.aborted; // 「止める」を押した・クエストを替えた
    // つながっているのに届かない・途中で切れたときは、送り直せば直ることが多いので、「途中で切れた」にする（入力欄は止めない）
    if (!stopped) state = askFailed(state, navigator.onLine === false ? 'offline' : 'broken');
  }
  if (ask.abort !== controller) return; // クエストが替わって欄が片付けられた。この答えは、もう出さない
  ask.abort = null;
  ask.busy = false;

  // 続けて送っても直らない理由（今日の分が終わった・オフライン・今は使えない）のときは、入力欄と「送る」を止める。
  // 「今は使えない」は、鍵の誤りや月の上限など、本人が直すまで続くもの。送り直すたびに今日の回数だけが減るので止める
  // （「聞く」を閉じて開き直すと、もう一度確かめる）。混雑・時間切れ・途中で切れたなどの一時的な理由では止めない
  const failed = !stopped && !!state.error;
  const lasting = failed && askIsLasting(state.error);
  if (lasting) ask.status = state.error;
  else if (reached) ask.status = 'ready'; // 答えが流れ始めたのなら、使える

  // 断られたときは、途中まで届いた文字を消して理由だけを出す。それ以外は、届いた分を残して、その下に理由を足す
  const text = failed && state.error === 'refusal' ? '' : state.text + (!failed && !stopped && state.cut ? '…' : '');
  const reason = failed ? askMessage(state.error) : '';
  askSetText(text);
  askSetNote(reason, lasting);
  // 送った質問は、答えが届いたら消す。待っている間に次の質問を書き始めていたら、それは残す
  if (!stopped && !state.error && ask.input.value === typed) ask.input.value = '';
  askRender();
  const spoken = [text, reason].filter(Boolean).join('\n');
  if (spoken) announceStatus(spoken);
}

// クエストが替わった・道のりへ戻った・「使う」へ移ったときは、通信を止めて欄を片付ける（syncTrainLayout が呼ぶ）
function askSync() {
  const id = lesson.view === 'make' && lesson.quest ? lesson.quest.id : null;
  if (id === ask.questId) return;
  ask.questId = id;
  if (ask.abort) {
    const controller = ask.abort;
    ask.abort = null;
    controller.abort();
  }
  ask.busy = false;
  ask.open = false;
  ask.parked = false;
  ask.panel.hidden = true;
  ask.input.value = '';
  askSetText('');
  askSetNote('');
  ask.checkSeq += 1; // 始めていた「使えるか」の確認の結果は、もう使わない
  if (ask.status !== 'ready') ask.status = null;
  askRender();
}

buildAskPanel();

// ---------- 表示モード（シンプル/フル）とテーマ ----------

function applyMode(mode) {
  settings.mode = mode;
  document.body.classList.toggle('simple', mode === 'simple');
  $('modeSimple').classList.toggle('on', mode === 'simple');
  $('modeFull').classList.toggle('on', mode === 'full');
  Viz.updateGeometry();
  saveSettings();
}

// 明るさはタブごとに覚える（使う = settings.theme / 鍛える = settings.themeTrain）。既定はどちらも暗い画面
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

buildRouteRows();
buildControls();
buildKeyboard();
setupKeyboardInput();
setupPresets();

SynthEngine.applyPatch(completePatch(settings.patch));
refreshAllVisuals();
renderAssigned();

document.addEventListener('pointerdown', (e) => {
  // 割当モード中に背景をクリックしたらキャンセル（ノブ・ボタンは各自で処理）
  if (!document.body.classList.contains('assign-mode')) return;
  if (e.target.closest('.knob') || e.target.closest('.assign-btn')) return;
  exitAssignMode();
});

// お手本・見本の再生中は、シンセ本体を操作できない（ロック）。その間に本体へ触った人は、もう自分で触りたい人。
// 再生を止めて、すぐ操作できるようにする（ロック中の本体は押せないので、押した合図は外側の枠に届く）
$('rackArea').addEventListener('pointerdown', () => {
  if (document.body.classList.contains('audition-lock')) stopByUser();
});

$('modeSimple').addEventListener('click', () => applyMode('simple'));
$('modeFull').addEventListener('click', () => applyMode('full'));
$('themeBtn').addEventListener('click', toggleTheme);
$('viewPlay').addEventListener('click', () => applyView('play'));
$('viewMake').addEventListener('click', () => applyView('make'));
$('playLoop').addEventListener('click', () => setLoop(!loopOn));
$('playLoop').addEventListener('pointerdown', rippleOnPress);
updateNavProgress();

applyMode(settings.mode);
applyView(settings.view); // タブに合わせた明るさ（applyThemeForView）もここで反映される
Viz.init();
updateModRing();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
