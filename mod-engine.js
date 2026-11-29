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

// パッチ（平坦な辞書）からアクティブなモジュレーションルートを解決する。
// スロットは mod1..mod4 の固定4本（Phase 1で定義済みなのは mod1 のみ）。
// src/dst が none、または深さ0のスロットは配線なしとして無視する。
function resolveModRoutes(patch) {
  const routes = [];
  for (const slot of ['mod1', 'mod2', 'mod3', 'mod4']) {
    const src = patch[slot + '.src'];
    const dst = patch[slot + '.dst'];
    const amt = patch[slot + '.amt'];
    if (!src || src === 'none' || !dst || dst === 'none' || !amt) continue;
    const dest = MOD_DESTS.find((d) => d.id === dst);
    if (!dest) continue;
    routes.push({ slot, src, dst, amt, kind: dest.kind, range: dest.range });
  }
  return routes;
}

// LFO1がつないである行き先（つないでいなければ null）。深さは見ない。
// 深さ0%は音が揺れない（resolveModRoutes は捨てる）が、つなぎ先は残っている。画面の「つないである」表示は
// こちらで決める（深さを0%にしただけで「まだつないでいません」と出ると、実際の状態と食い違う）
function modWiredDest(patch) {
  const dst = patch['mod1.dst'];
  if (patch['mod1.src'] !== 'lfo1' || !dst || dst === 'none') return null;
  return MOD_DESTS.some((d) => d.id === dst) ? dst : null;
}

// ルート1本の寄与量 = 変調元の瞬時値 × 深さ × 変調先の実振幅。
// cutoff/pitchはセント単位（detune経由）、wtPos/levelはそのままの単位。
function modContribution(route, srcValue) {
  return srcValue * route.amt * route.range;
}

// 「LFO1をノブにつなぐ」で配線したときのパッチの変更（{paramId: 値}）。
// 変調元をLFO1にし、深さが0のときだけ、音が揺れて分かる深さ（0.5）を入れる
// （深さ0の配線は resolveModRoutes が「配線なし」として捨てるため、つないだのに揺れない状態を作らない）。
// 画面の配線操作（app.js）と、クエストの手本どおりの操作（quest-engine.js）が同じ決まりを使う
var MOD_ASSIGN_DEFAULT_AMT = 0.5;

function modAssignChanges(patch, dest) {
  return {
    'mod1.src': 'lfo1',
    'mod1.dst': dest,
    'mod1.amt': patch['mod1.amt'] || MOD_ASSIGN_DEFAULT_AMT,
  };
}

// 配線を外したときのパッチの変更。深さは残す（つなぎ直したときに元の揺れ幅へ戻れる）
function modUnassignChanges() {
  return { 'mod1.src': 'none', 'mod1.dst': 'none' };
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
