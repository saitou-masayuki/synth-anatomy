// Synth Anatomy — 音作りチャレンジ（診断チャレンジ）の純粋ロジック。DOM/AudioContext非依存。
//
// レシピの構造:
//   init   既定パッチとの差分（挑戦開始時に適用される）
//   target init との差分（完成形。「お手本を聴く」はこのパッチで試聴する）
// 「答え合わせ」「近さ枠」は、targetの各paramIdが持つcontent-params.jsのblock情報を使って
// 自動的にブロック単位へ集約する（ブロック一覧をコンテンツ側で手動管理する必要がない）。

var RECIPE_DEFAULT_TOL = 0.06;
// 正規化・逆正規化の浮動小数点丸めで、許容誤差ちょうどの値が
// 0.040000000000000036 のように境界をわずかに超えるのを吸収する。
// 判定幅そのものを広げないよう、正規化空間で十分小さい値に固定する。
var RECIPE_TOL_EPSILON = 1e-12;

// targetのparamIdから、関係するブロック名の一覧を重複なく返す
function recipeTargetBlocks(target) {
  const blocks = new Set();
  for (const id of Object.keys(target)) {
    const def = paramById(id);
    if (def) blocks.add(def.block);
  }
  return [...blocks];
}

// パラメーター1つぶんの正規化距離（0=完全一致、1=最大の隔たり）。
// enum/boolは「近い」が意味を持たないため、一致0・不一致1の二値として扱う
function recipeParamDistance(id, value, targetValue) {
  const def = paramById(id);
  if (def.type === 'enum' || def.type === 'bool') {
    return value === targetValue ? 0 : 1;
  }
  // 変調の深さ: mod-engine.resolveModRoutes は amt=0 のルートを「配線なし」として
  // 破棄するため、目標が揺れあり(amt≠0)なのに現在値が0では音は一切揺れない。
  // 極小目標（ビブラートの0.04等）は距離だけ見ると許容誤差内に収まってしまうので、
  // 揺れの有無の不一致は enum と同じ二値（距離1）として扱う
  if (/^mod\d+\.amt$/.test(id) && !value !== !targetValue) return 1;
  return Math.abs(normParam(id, value) - normParam(id, targetValue));
}

// お手本の音を決める全部のつまみ（既定パッチ + init + target）。
// target は「課題で動かすつまみ」だけなので、それだけと突き合わせると、課題に出てこないつまみを
// 動かした別の音（たとえばOSCのレベル0%＝無音）まで合格にしてしまう。答え合わせはこの全体と突き合わせる。
// 全体の音量は音色ではなく聴きやすさの設定なので、含めない
function recipeFullTarget(recipe) {
  const full = Object.assign(defaultPatch(), recipe.init, recipe.target);
  delete full['master.gain'];
  return full;
}

// 同じ音とみなす、WT位置のずれの上限（WTベーシックでの、つまみの回転量）。隣の波形が混ざる量から決めている:
// 2%のずれなら、隣の波形は元の1割以下の大きさ（等パワーの混合で sin(0.06×π/2) ≒ 0.09）。
// ほかのつまみの許容幅（6%）をそのまま使うと、隣の波形が3割近く混ざった別の音まで通してしまう。
// フレームの数が違うテーブルでも同じ厳しさになるよう、判定は「フレーム何枚ぶんのずれか」に直して行う
// （ベーシックは4枚なので、2% = フレーム0.06枚ぶん。recipeWtSameFrames）
var RECIPE_WT_SAME_TOL = 0.02;

function recipeWtSameFrames() {
  return (RECIPE_WT_SAME_TOL + RECIPE_TOL_EPSILON) * (WAVETABLES['wt.basic'].frames.length - 1);
}

// LFOの揺れが実際に音へ届いているか（つながっていて、深さが0でない）。
// WT位置へのつなぎは、波形がウェーブテーブルのときだけ音に効く（基本波形のままつないでも、音は揺れない）
function recipeRouteActive(patch) {
  if (patch['mod1.src'] !== 'lfo1' || !patch['mod1.dst'] || patch['mod1.dst'] === 'none' || !patch['mod1.amt']) return false;
  return patch['mod1.dst'] !== 'oscA.wtPos' || wtIsTable(patch['oscA.wave']);
}

// 音に出ない違いを、お手本と同じ書き方に直したパッチを返す（元のパッチは書き換えない）。
// 「同じ音なのに不正解」を作らないための決まりで、どれも音源の実装（synth-engine.js）に基づく:
//   1. ウェーブテーブルには、基本波形と同じ形のフレームがある（wavetables.js の frameNames）。「WTベーシック」は
//      全フレーム（サイン→三角→ノコギリ→矩形）、「WTパルス」は先頭（幅50%＝矩形）、「WT倍音」は先頭（1本＝サイン）。
//      WT位置がそのフレームのちょうど上にあれば、基本波形を選んだのと同じ音になる
//      （WT位置をLFOで揺らしている間は別の音）
//   2. 基本波形のとき、WT位置は音に出ない
//   3. LFOがどこにもつながっていない（または深さ0、または基本波形のままWT位置につないでいる）とき、
//      LFOの波形・速さ・深さ・つなぎ先は音に出ない
//   4. サステインが100%のとき、ディケイは音に出ない（下がっていく先が無い）
//   5. LFOのサインと三角は、どちらもなめらかな往復で、耳では聴き分けにくい
//   6. 深さの向き（プラス・マイナス）は、ノコギリ以外では揺れの始まりの位置がずれるだけ。LFOは鍵盤を
//      押しても最初から揺れ直さないので、音の違いにならない（ノコギリだけは、上がる・下がるが入れ替わる）
//   7. 音の高さは、オクターブ・半音・ファインの合計で決まる（オクターブ -1 と 半音 -12 は同じ高さ）。
//      合否も近さも合計で決める（合計がずれているときは、ずれの大きさを、ファイン → 半音 → オクターブの順に寄せて表す）
// tol は、高さの合計を比べるときの許容幅（つまみの回転量。ファインなら 0.04 で±8セント）
function recipeEquivalentPatch(patch, target, tol) {
  let out = patch;
  const set = (id, v) => {
    if (out === patch) out = Object.assign({}, patch);
    out[id] = v;
  };
  const want = target['oscA.wave'];
  // お手本が基本波形（ウェーブテーブルではない）のときだけ、波形とWT位置を言い換える
  const classicTarget = !!want && !wtIsTable(want);

  if (classicTarget && wtIsTable(patch['oscA.wave'])) {
    const moving = patch['mod1.src'] === 'lfo1' && patch['mod1.dst'] === 'oscA.wtPos' && !!patch['mod1.amt'];
    const same = moving ? null : wtClassicAt(patch['oscA.wave'], patch['oscA.wtPos'], recipeWtSameFrames());
    if (same) set('oscA.wave', same);
  }
  if (classicTarget && !wtIsTable(out['oscA.wave']) && 'oscA.wtPos' in target) {
    set('oscA.wtPos', target['oscA.wtPos']);
  }
  // お手本が配線の全部（つなぎ元・つなぎ先・深さ）を書いているときだけ判断する。一部しか書いていない
  // お手本では、書いていないことを「つながっていない」と読み替えない
  const targetStatesRoute = 'mod1.src' in target && 'mod1.dst' in target && 'mod1.amt' in target;
  if (targetStatesRoute && !recipeRouteActive(out) && !recipeRouteActive(target)) {
    for (const id of ['lfo1.shape', 'lfo1.rateHz', 'mod1.src', 'mod1.dst', 'mod1.amt']) {
      if (id in target) set(id, target[id]);
    }
  }
  if ('ampEnv.decay' in target && target['ampEnv.sustain'] >= 0.99 && out['ampEnv.sustain'] >= 0.99) {
    set('ampEnv.decay', target['ampEnv.decay']);
  }
  if ('lfo1.shape' in target) {
    const smooth = (shape) => shape === 'sine' || shape === 'tri';
    if (smooth(target['lfo1.shape']) && smooth(out['lfo1.shape'])) set('lfo1.shape', target['lfo1.shape']);
    const sawInvolved = target['lfo1.shape'] === 'saw' || out['lfo1.shape'] === 'saw';
    if (!sawInvolved && 'mod1.amt' in target && out['mod1.amt'] * target['mod1.amt'] < 0) {
      set('mod1.amt', -out['mod1.amt']);
    }
  }
  if ('oscA.octave' in target && 'oscA.semi' in target && 'oscA.fine' in target) {
    const cents = (p) => p['oscA.octave'] * 1200 + p['oscA.semi'] * 100 + p['oscA.fine'];
    const fine = paramById('oscA.fine');
    const allowed = (tol === undefined ? RECIPE_DEFAULT_TOL : tol) * (fine.max - fine.min);
    const diff = cents(out) - cents(target);
    // 高さは合計で比べる。合計のずれを、お手本からの決まった書き方に直す: まずファインに入るだけ入れ（最大100セント）、
    // 入りきらないぶんを半音、さらにオクターブへ回す。こうすると、同じだけずれた音は、どのノブで作っても
    // 同じ合否・同じ近さになる（ノブごとに比べると、半音1つのずれは許容幅の内側、ファイン100セントのずれは外側になり、
    // 合否が分かれる）。ファインを先に埋めるので、許容幅を超えるずれは必ずファインの違いとして現れる
    if (Math.abs(diff) <= allowed + 1e-9) {
      set('oscA.octave', target['oscA.octave']);
      set('oscA.semi', target['oscA.semi']);
      set('oscA.fine', target['oscA.fine']);
    } else {
      // ファインの端を超えるずれは、端で止める。お手本のファインが端に近いと、止めた値が許容幅に入ってしまうので、
      // お手本から遠いほうの向きへ寄せる
      const toward = clampParam('oscA.fine', target['oscA.fine'] + diff);
      const away = clampParam('oscA.fine', target['oscA.fine'] - diff);
      const far = (v) => Math.abs(v - target['oscA.fine']);
      const fineValue = far(toward) >= far(away) ? toward : away;
      // 入りきらなかったぶん（100セント単位）を、半音12個までは半音に、残りをオクターブに回す。
      // 合否はファインで決まっている。こちらは、大きくずれたときに「近づいた・遠ざかった」が分かるようにするための距離
      const sign = diff < 0 ? -1 : 1;
      const semis = Math.floor((Math.abs(diff) - far(fineValue)) / 100 + 1e-9);
      const viaSemi = Math.min(12, semis);
      const viaOctave = Math.floor((semis - viaSemi) / 12);
      set('oscA.fine', fineValue);
      set('oscA.semi', clampParam('oscA.semi', target['oscA.semi'] + sign * viaSemi));
      set('oscA.octave', clampParam('oscA.octave', target['oscA.octave'] + sign * viaOctave));
    }
  }
  return out;
}

// 現在のパッチをtargetと突き合わせ、許容誤差を超えてズレているブロック名だけを返す。
// パラメーター名や具体的な値は一切含めない（「答え合わせ」はどれだけ・どこがではなく
// 何個ズレているかしか教えない、という設計上の制約をここで担保する）
function recipeJudgeAll(rawPatch, target, tol) {
  const patch = recipeEquivalentPatch(rawPatch, target, tol);
  const t = tol === undefined ? RECIPE_DEFAULT_TOL : tol;
  const offBlocks = new Set();
  for (const [id, targetValue] of Object.entries(target)) {
    const def = paramById(id);
    if (!def) continue;
    if (recipeParamDistance(id, patch[id], targetValue) > t + RECIPE_TOL_EPSILON) offBlocks.add(def.block);
  }
  return [...offBlocks];
}

// target全体の平均距離（0=完全一致、1=最大の隔たり）。答え合わせの「前回より
// 近づいたか」のトレンド表示に使う。ブロック判定（最悪1件方式）とは目的が違い、
// こちらは全体の進み具合を連続値で追いたいので平均を使う
function recipeTotalDistance(rawPatch, target) {
  const patch = recipeEquivalentPatch(rawPatch, target);
  const ids = Object.keys(target).filter((id) => paramById(id));
  if (ids.length === 0) return 0;
  const sum = ids.reduce((acc, id) => acc + recipeParamDistance(id, patch[id], target[id]), 0);
  return sum / ids.length;
}

// 指定ブロックの「近さ」を0..1で返す（1=完全一致）。targetのうちそのブロックに
// 属するパラメーターだけを対象に、最も遠い1件の距離から算出する。
// recipeJudgeAll（「1つでも許容誤差を超えたらそのブロックはアウト」）と基準を揃えるため、
// 平均ではなく最大距離を使う（平均だと、大きくズレた1件が他の近い項目に薄められてしまう）。
// 対象パラメーターが無いブロック（そもそもズレようがない）は1を返す
function recipeBlockCloseness(rawPatch, target, block) {
  const patch = recipeEquivalentPatch(rawPatch, target);
  const ids = Object.keys(target).filter((id) => {
    const def = paramById(id);
    return def && def.block === block;
  });
  if (ids.length === 0) return 1;
  const maxDist = Math.max(...ids.map((id) => recipeParamDistance(id, patch[id], target[id])));
  return Math.max(0, 1 - maxDist);
}
