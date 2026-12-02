// Synth Anatomy — モジュレーションの数式層（純粋ロジック。DOM/AudioContext非依存）。
//
// 二層方式の「共有される数式」がここに集まる:
//   音の実体   = synth-engine.js がこの式に従って AudioParam をスケジュールする
//   見た目     = viz.js が同じ式を毎フレーム再計算して線の脈動・モッドリングを描く
// 同じ式から音と映像を導くことで「線が光る＝音が揺れる」のズレをなくす。

// LFOの瞬時値（-1..+1）。t=経過秒、rateHz=速さ。
// S&Hは周期番号から決定的に疑似乱数を引く（再計算しても同じ値＝映像と音が一致する）。
function lfoValue(shape, t, rateHz) {
  const phase = ((t * rateHz) % 1 + 1) % 1;
  switch (shape) {
    case 'sine':
      return Math.sin(2 * Math.PI * phase);
    case 'tri':
      if (phase < 0.25) return 4 * phase;
      if (phase < 0.75) return 2 - 4 * phase;
      return 4 * phase - 4;
    case 'saw':
      // Web Audio仕様の sawtooth = 2*(φ - floor(φ + 0.5)) と同位相
      // （音の実体OscillatorNodeと可視化ミラーを一致させる）
      return 2 * (phase - Math.floor(phase + 0.5));
    case 'square':
      return phase < 0.5 ? 1 : -1;
    case 'sh': {
      const cycle = Math.floor(t * rateHz);
      const x = Math.sin(cycle * 127.1 + 311.7) * 43758.5453;
      return (x - Math.floor(x)) * 2 - 1;
    }
    default:
      return 0;
  }
}

// 音源でLFOの矩形・ノコギリを鳴らすための、倍音の係数（PeriodicWave 用。real = cos、imag = sin）。
// ブラウザの発振器の矩形・ノコギリは、角の跳ね（ギブス現象）の頂点が1になるように全体を縮めてあり、平らな部分は
// ±0.85ほどしか無い（Chrome で実測）。表示と内容は上の式（±1）で計算しているので、そのまま使うと、音だけ揺れ幅が
// 15%小さくなる（深さ50%の矩形でピッチを揺らしても、2音の間が1オクターブにならない）。
// そこで、±1の矩形・ノコギリを自前の係数で作り、正規化を止めて鳴らす（synth-engine.js）。
// 角の跳ねは、高い倍音を滑らかに絞って（ランチョスのシグマ係数）1%ほどに抑える。
// サイン・三角は発振器がそのまま±1で鳴らし、S&Hは発振器を使わないので、null を返す
function lfoWaveCoeffs(shape, harmonics) {
  if (shape !== 'square' && shape !== 'saw') return null;
  const real = new Array(harmonics + 1).fill(0);
  const imag = new Array(harmonics + 1).fill(0);
  for (let n = 1; n <= harmonics; n++) {
    const x = Math.PI * n / (harmonics + 1);
    const sigma = Math.sin(x) / x;
    if (shape === 'square') {
      // 前半+1・後半-1 = (4/π) Σ sin(2π n φ) / n（n は奇数）
      if (n % 2 === 1) imag[n] = (4 / (Math.PI * n)) * sigma;
    } else {
      // 0から+1へ上がり、-1へ落ちて0へ戻る = (2/π) Σ (-1)^(n+1) sin(2π n φ) / n
      imag[n] = (2 / (Math.PI * n)) * (n % 2 === 1 ? 1 : -1) * sigma;
    }
  }
  return { real, imag };
}

// ADSRエンベロープの瞬時値（0..1）。
// tOn=ノートオンからの経過秒、tOff=ノートオフからの経過秒（押下中はnull）。
// アタックは直線、ディケイ/リリースは指数収束（synth-engineのsetTargetAtTimeと同じ形）。
// 時定数はディケイ/リリース時間の1/3（指定時間でおよそ95%到達）。
function envHeldValue(adsr, tOn) {
  if (tOn <= 0) return 0;
  if (tOn < adsr.attack) return tOn / adsr.attack;
  const s = adsr.sustain;
  return s + (1 - s) * Math.exp(-3 * (tOn - adsr.attack) / adsr.decay);
}

function envValue(adsr, tOn, tOff) {
  if (tOff === null || tOff === undefined) return envHeldValue(adsr, tOn);
  // リリースは「離した瞬間の値」から減衰する（音の実体の setTargetAtTime(0) と同じ軌道）。
  // tOn は進み続けるため、離鍵時点 tOn - tOff で held 値を凍結して評価する
  const heldAtRelease = envHeldValue(adsr, tOn - tOff);
  return heldAtRelease * Math.exp(-3 * tOff / adsr.release);
}

// 深さ0は一時的に動きを止める操作。つなぎ先を残せば、同じ深さのノブを戻すだけで聴き比べられる。
function modWiredDest(patch, slot = 'mod1') {
  if (patch[slot + '.src'] !== MOD_SOURCE[slot]) return null;
  const dst = patch[slot + '.dst'];
  return MOD_DESTS.some((d) => d.id === dst) ? dst : null;
}

// 深さ0でもつなぎ自体は残る。行と線の表示はこの一覧を使う。
function modConnections(patch) {
  const routes = [];
  for (const [slot, src] of Object.entries(MOD_SOURCE)) {
    const dst = modWiredDest(patch, slot);
    if (!dst) continue;
    const { kind, range } = MOD_DESTS.find((d) => d.id === dst);
    routes.push({ slot, src, dst, amt: patch[slot + '.amt'] || 0, kind, range });
  }
  return routes;
}

// つないだ順に枠を移し替えると、操作中のノブまで移ってしまう。表示の順だけを決める。
function modVisibleSlots(patch, slots) {
  const wired = slots.filter((slot) => modWiredDest(patch, slot));
  const free = slots.find((slot) => !wired.includes(slot));
  return free ? [...wired, free] : wired;
}

// 音源は寄与がない線に音声ノードを作らない。画面は深さを戻せるよう modConnections を使う。
function resolveModRoutes(patch) {
  return modConnections(patch).filter((r) => r.amt !== 0);
}

function modContribution(route, srcValue) {
  return srcValue * route.amt * route.range;
}

function modulatedWtPos(patch, routes, values) {
  let pos = patch['oscA.wtPos'];
  for (const route of routes) {
    if (route.dst === 'oscA.wtPos') pos += modContribution(route, values[route.src]);
  }
  return clampParam('oscA.wtPos', pos);
}

// ノブ1個の外周で、各つなぎが動かす範囲と現在位置を示す。
function modRingPosition(route, patch, value) {
  const amount = modContribution(route, value);
  switch (route.dst) {
    case 'filter.cutoff': return normParam(route.dst, patch[route.dst] * 2 ** (amount / 1200));
    case 'oscA.pitch': return normParam('oscA.fine', patch['oscA.fine'] + amount);
    case 'oscA.level': return normParam(route.dst, patch[route.dst] * (1 + amount));
    case 'oscA.wtPos': return normParam(route.dst, patch[route.dst] + amount);
  }
}

// つないだ瞬間に動きが聴こえるよう、深さが0の枠には50%を入れる。調整済みの値はつなぎ直しても引き継ぐ。
var MOD_ASSIGN_DEFAULT_AMT = 0.5;
function modAssignChanges(patch, dest, src = 'lfo1', allowed = MOD_SLOTS[src]) {
  const slots = MOD_SLOTS[src].filter((slot) => allowed.includes(slot));
  const slot = slots.find((s) => modWiredDest(patch, s) === dest)
    || slots.find((s) => !modWiredDest(patch, s)) || slots.at(-1);
  if (!slot) return {};
  return { [slot + '.src']: src, [slot + '.dst']: dest,
    [slot + '.amt']: patch[slot + '.amt'] || MOD_ASSIGN_DEFAULT_AMT };
}

// 行を外しても深さは残す。次につなぐとき、直前に聴いた深さから続けられる。
function modUnassignChanges(slot = 'mod1') {
  return { [slot + '.src']: 'none', [slot + '.dst']: 'none' };
}

// 比較用の順番から実際の枠を引く。空きは末尾。同じ先の枠は深さでそろえる。
function modSlotOrder(patch) {
  const order = {};
  const rank = (slot) => {
    const src = patch[slot + '.src'];
    if (src !== undefined && src !== MOD_SOURCE[slot]) return MOD_DESTS.length;
    const i = MOD_DESTS.findIndex((d) => d.id === patch[slot + '.dst']);
    return i < 0 ? MOD_DESTS.length : i;
  };
  for (const slots of Object.values(MOD_SLOTS)) {
    const sorted = [...slots].sort((a, b) => rank(a) - rank(b)
      || (rank(a) < MOD_DESTS.length ? patch[a + '.amt'] - patch[b + '.amt'] : 0));
    slots.forEach((slot, i) => { order[slot] = sorted[i]; });
  }
  return order;
}

function modActualId(id, order) {
  const [slot, field] = id.split('.');
  return order[slot] ? order[slot] + '.' + field : id;
}

function modSortedPatch(patch, order = modSlotOrder(patch)) {
  const sorted = { ...patch };
  for (const [slot, actual] of Object.entries(order)) {
    if (slot === actual) continue;
    for (const field of ['src', 'dst', 'amt']) {
      const id = slot + '.' + field, from = actual + '.' + field;
      if (from in patch) sorted[id] = patch[from];
      else delete sorted[id];
    }
  }
  return sorted;
}

// モノフォニックの後着優先ノートスタック。
// 押している鍵を古い順に保持し、末尾（最後に押した鍵）が発音対象。
// 途中の鍵を離すと1つ前の鍵に戻る（レガート演奏の定番挙動）。
function noteStackPush(stack, note) {
  return stack.filter((n) => n !== note).concat(note);
}

function noteStackRemove(stack, note) {
  return stack.filter((n) => n !== note);
}

// 同じ音を、複数の入力（鍵盤と、試聴フレーズ・くり返し再生）が同時に押さえることがある。
// 離す合図は入力ごとに来るので、押さえている数を数え、最後の1つが離したときだけ音を止める
// （数えないと、くり返し再生のフレーズが音を離した瞬間に、鍵盤で押さえている同じ音まで止まる）。
// holds は { ノート番号: 押さえている数 }。どちらの関数も holds を書き換えず、新しいものを返す
function noteHoldPress(holds, note) {
  const next = Object.assign({}, holds);
  next[note] = (next[note] || 0) + 1;
  return next;
}

// 戻り値: { holds, released: 音を止めてよいか（最後の1つが離した） }。
// 押さえていない音を離した場合も、止める合図として扱う（数は負にしない）
function noteHoldRelease(holds, note) {
  const next = Object.assign({}, holds);
  const n = (next[note] || 0) - 1;
  if (n > 0) {
    next[note] = n;
    return { holds: next, released: false };
  }
  delete next[note];
  return { holds: next, released: true };
}

// MIDIノート番号 → 周波数（A4=69=440Hz）
function midiToFreq(m) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

function envelopeAdsr(patch, block) {
  return { attack: patch[block + '.attack'], decay: patch[block + '.decay'],
    sustain: patch[block + '.sustain'], release: patch[block + '.release'] };
}

// 「使う」は全枠、「鍛える」は手順・初期値・目標に出てくる枠だけ。
function modPanelLayout(usedIds) {
  const used = usedIds && new Set(usedIds.map((id) => id.split('.')[0]));
  const slots = Object.keys(MOD_SOURCE).filter((slot) => !used || used.has(slot));
  // 従来のクエストでは、最初から触れたLFO1の1本目を同じ位置に残す。
  if (used && !used.has('env2') && !slots.length) slots.push(MOD_SLOTS.lfo1[0]);
  const layers = !usedIds || OSC_LAYER_IDS.some((id) => usedIds.includes(id));
  const unison = !usedIds || OSC_UNISON_IDS.some((id) => usedIds.includes(id));
  return { slots, layers, unison, oscB: !used || used.has('oscB'), env2: !used || used.has('env2') || slots.some((slot) => MOD_SOURCE[slot] === 'env2') };
}

function modHiddenParams(patch, layout) {
  const hidden = {};
  for (const [id, value] of Object.entries(patch)) {
    const block = id.split('.')[0];
    const hiddenOsc = (!layout.layers && OSC_LAYER_IDS.includes(id)) || (!layout.unison && OSC_UNISON_IDS.includes(id));
    if (hiddenOsc || (block === 'oscB' && !layout.oscB) || (block === 'env2' && !layout.env2) || (MOD_SOURCE[block] && !layout.slots.includes(block))) {
      hidden[id] = value;
    }
  }
  return hidden;
}
