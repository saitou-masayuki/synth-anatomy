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

// 深さのノブはどちらも mod ブロックの部品だが、ヒントと答え合わせは動かした元ごとに知らせる。
function recipeParamBlock(id) {
  return MOD_SOURCE[id.split('.')[0]] === 'env2' ? 'env2Mod' : paramById(id)?.block;
}

// targetのparamIdから、関係するブロック名の一覧を重複なく返す
function recipeTargetBlocks(target) {
  const blocks = new Set();
  for (const id of Object.keys(target)) {
    const def = paramById(id);
    if (def) blocks.add(recipeParamBlock(id));
  }
  return [...blocks];
}

// パラメーター1つぶんの正規化距離（0=完全一致、1=最大の隔たり）。
// enum/boolは「近い」が意味を持たないため、一致0・不一致1の二値として扱う
function recipeParamDistance(id, value, targetValue) {
  const def = paramById(id);
  // ノブを追加する前に保存した音には、そのノブの値がない。音源と同じ初期値で比べる。
  if (value === undefined) value = def.default;
  if (def.type === 'enum' || def.type === 'bool') {
    return value === targetValue ? 0 : 1;
  }
  // Bの半音は1段で別の音名になる。ノブ全幅の1/48に換算すると、隣の音まで正解になる。
  if (id === 'oscB.semi') return recipePitchDistance((value - targetValue) * 100);
  if (id === 'oscB.level' && !value !== !targetValue) return 1;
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
function recipeRouteActive(patch, slot) {
  const dst = modWiredDest(patch, slot);
  return !!dst && !!patch[slot + '.amt'] && (dst !== 'oscA.wtPos' || wtIsTable(patch['oscA.wave']));

}

// 1声、またはデチューン0なら、音源は中央の1声だけを鳴らす。古い保存音は新しいノブの値を持たない。
function recipeVoiceOffsets(patch) {
  return oscUnisonOffsets(patch['oscA.unison'] ?? 1, patch['oscA.detune'] ?? 0);
}

function recipeSameSingleVoice(patch, target) {
  if (!OSC_UNISON_IDS.every((id) => id in target)) return false;
  return recipeVoiceOffsets(patch).length === 1 && recipeVoiceOffsets(target).length === 1;
}

// Bが聞こえない側には、比べられる波形も高さもない。部分的なお手本のレベルは推測しない。
function recipeOscBLevelOnly(patch, target) {
  return 'oscB.level' in target && (!patch['oscB.level'] || !target['oscB.level']);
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
//      合計が許容幅の内側なら、お手本と同じ書き方に直す。外側のときの距離も、合計のずれから求める（recipeDistances）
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
    const moving = resolveModRoutes(patch).some((route) => route.dst === 'oscA.wtPos');
    const same = moving ? null : wtClassicAt(patch['oscA.wave'], patch['oscA.wtPos'], recipeWtSameFrames());
    if (same) set('oscA.wave', same);
  }
  if (classicTarget && !wtIsTable(out['oscA.wave']) && 'oscA.wtPos' in target) {
    set('oscA.wtPos', target['oscA.wtPos']);
  }
  // お手本が配線の全部（つなぎ元・つなぎ先・深さ）を書いているときだけ判断する。一部しか書いていない
  // お手本では、書いていないことを「つながっていない」と読み替えない
  for (const [src, slots] of Object.entries(MOD_SLOTS)) {
    let sourceSilent = true;
    for (const slot of slots) {
      if (recipeRouteActive(out, slot) || recipeRouteActive(target, slot)) {
        sourceSilent = false;
        continue;
      }
      const ids = ['src', 'dst', 'amt'].map((field) => slot + '.' + field);
      if (ids.every((id) => id in target)) for (const id of ids) set(id, target[id]);
    }
    if (sourceSilent && slots.some((slot) => ['src', 'dst', 'amt'].every((f) => slot + '.' + f in target))) {
      for (const id of Object.keys(target)) if (id.startsWith(src + '.')) set(id, target[id]);
    }
  }
  for (const block of ['ampEnv', 'env2']) {
    const decay = block + '.decay', sustain = block + '.sustain';
    if (decay in target && target[sustain] >= 0.99 && out[sustain] >= 0.99) set(decay, target[decay]);
  }
  if ('lfo1.shape' in target) {
    const smooth = (shape) => shape === 'sine' || shape === 'tri';
    if (smooth(target['lfo1.shape']) && smooth(out['lfo1.shape'])) set('lfo1.shape', target['lfo1.shape']);
    const sawInvolved = target['lfo1.shape'] === 'saw' || out['lfo1.shape'] === 'saw';
    const active = MOD_SLOTS.lfo1.filter((slot) => recipeRouteActive(out, slot));
    if (!sawInvolved && active.length && active.every((slot) => out[slot + '.amt'] * target[slot + '.amt'] < 0)) {
      for (const slot of active) set(slot + '.amt', -out[slot + '.amt']);
    }
  }
  if ('oscA.octave' in target && 'oscA.semi' in target && 'oscA.fine' in target) {
    const cents = (p) => p['oscA.octave'] * 1200 + p['oscA.semi'] * 100 + p['oscA.fine'];
    const fine = paramById('oscA.fine');
    const allowed = (tol === undefined ? RECIPE_DEFAULT_TOL : tol) * (fine.max - fine.min);
    // 合計が許容幅の内側なら、お手本と同じ書き方に直す（同じ高さの、別の合わせ方）。
    // 外側のときの距離は、ノブごとではなく合計のずれから求める（recipeDistances）
    if (Math.abs(cents(out) - cents(target)) <= allowed + 1e-9) {
      set('oscA.octave', target['oscA.octave']);
      set('oscA.semi', target['oscA.semi']);
      set('oscA.fine', target['oscA.fine']);
    }
  }
  return out;
}

// 音の高さ（オクターブ・半音・ファインの合計）のずれ（セント）を、距離（0..1）に直す。高さの物差しは、これ1本。
//   100セントまで: ファインのノブの回転量と同じ（100セント = 0.5）。許容幅の境目が、ほかのノブと同じ意味になる
//                  （既定の 0.06 = ±12セント、チューニングの 0.04 = ±8セント）
//   100セントより上: 0.5 から 1 へ、対数でゆっくり増やす（4オクターブで1）。大きくずれているときも、近づけば距離が縮む
// ノブごとに比べると、同じ高さの音でも合否・近さ・勢いが分かれる（半音1つのずれは許容幅の内側、ファイン100セントの
// ずれは外側）。合計のずれをファインだけに寄せると、半音1つ以上のずれが全部同じ距離になる。どちらも避ける
var RECIPE_PITCH_KNOBS = ['oscA.octave', 'oscA.semi', 'oscA.fine'];

function recipePitchDistance(diffCents) {
  const d = Math.abs(diffCents);
  if (d <= 100) return d / 200;
  return Math.min(1, 0.5 + 0.5 * Math.log2(d / 100) / Math.log2(48));
}

// お手本（target）の各つまみについて、今の音との距離を返す（{paramId: 距離}）。
// 音に出ない違いは言い換え（recipeEquivalentPatch）、高さは合計のずれから求める。答え合わせ・近さ・勢いは、すべてこれを使う。
// 高さの3つのつまみには、同じ距離（合計のずれの距離）を入れる。お手本が3つすべてを持つときだけ（一部しか持たない
// お手本では合計を決められないので、つまみごとに比べる。画面は、お手本の全体＝recipeFullTarget を渡す）
function recipeDistances(rawPatch, target, tol) {
  const targetOrder = modSlotOrder(target);
  target = modSortedPatch(target, targetOrder);
  const patch = recipeEquivalentPatch(modSortedPatch(rawPatch), target, tol);
  const out = {};
  for (const [id, targetValue] of Object.entries(target)) {
    if (paramById(id)) out[modActualId(id, targetOrder)] = recipeParamDistance(id, patch[id], targetValue);
  }
  if (recipeOscBLevelOnly(patch, target)) {
    // お手本が無音なら波形と音程は自由。お手本でBが鳴る場合、消音のままではどちらも再現できない。
    for (const id of ['oscB.wave', 'oscB.semi']) if (id in out) out[id] = target['oscB.level'] > 0 ? 1 : 0;
  }
  // ノブに保存した値ではなく、実際に鳴る声数と、中央からいちばん上の声までの幅を比べる。
  // 1声だけならどの設定でも幅は0。お手本が複数声でも、同じ音には同じ近さを返す。
  if (OSC_UNISON_IDS.every((id) => id in target)) {
    const actual = recipeVoiceOffsets(patch), wanted = recipeVoiceOffsets(target);
    out['oscA.unison'] = recipeParamDistance('oscA.unison', actual.length, wanted.length);
    out['oscA.detune'] = recipeParamDistance('oscA.detune', actual.at(-1), wanted.at(-1));
  }
  if (RECIPE_PITCH_KNOBS.every((id) => id in target)) {
    const cents = (p) => p['oscA.octave'] * 1200 + p['oscA.semi'] * 100 + p['oscA.fine'];
    const pitch = recipePitchDistance(cents(patch) - cents(target));
    for (const id of RECIPE_PITCH_KNOBS) out[id] = pitch;
  }
  return out;
}

// 現在のパッチをtargetと突き合わせ、許容誤差を超えてズレているブロック名だけを返す。
// パラメーター名や具体的な値は一切含めない（「答え合わせ」はどれだけ・どこがではなく
// 何個ズレているかしか教えない、という設計上の制約をここで担保する）
function recipeJudgeAll(rawPatch, target, tol) {
  const t = tol === undefined ? RECIPE_DEFAULT_TOL : tol;
  const offBlocks = new Set();
  for (const [id, distance] of Object.entries(recipeDistances(rawPatch, target, tol))) {
    if (distance > t + RECIPE_TOL_EPSILON) offBlocks.add(recipeParamBlock(id));
  }
  return [...offBlocks];
}

// target全体の平均距離（0=完全一致、1=最大の隔たり）。答え合わせの「前回より
// 近づいたか」のトレンド表示に使う。ブロック判定（最悪1件方式）とは目的が違い、
// こちらは全体の進み具合を連続値で追いたいので平均を使う。
// tol = 課題の許容誤差。fullTarget = お手本の全体（recipeFullTarget）。渡すと、距離はお手本の全体から求め
// （高さを合計で比べられる）、平均は target のつまみ（課題で動かすつまみ）で取る。全体で平均すると、つまみが多くて
// 1つの動きが薄まるので、数えるのは課題のつまみだけにしている
function recipeTotalDistance(rawPatch, target, tol, fullTarget) {
  const distances = recipeDistances(rawPatch, fullTarget || target, tol);
  const ids = Object.keys(target).filter((id) => id in distances);
  if (ids.length === 0) return 0;
  return ids.reduce((acc, id) => acc + distances[id], 0) / ids.length;
}

// 指定ブロックの「近さ」を0..1で返す（1=完全一致）。targetのうちそのブロックに
// 属するパラメーターだけを対象に、最も遠い1件の距離から算出する。
// recipeJudgeAll（「1つでも許容誤差を超えたらそのブロックはアウト」）と基準を揃えるため、
// 平均ではなく最大距離を使う（平均だと、大きくズレた1件が他の近い項目に薄められてしまう）。
// 対象パラメーターが無いブロック（そもそもズレようがない）は1を返す。
// tol = 課題の許容誤差（渡さないと、高さの合計が既定の幅で「同じ」とみなされ、不合格なのに近さ1になることがある）
function recipeBlockCloseness(rawPatch, target, block, tol) {
  const distances = recipeDistances(rawPatch, target, tol);
  const ids = Object.keys(distances).filter((id) => recipeParamBlock(id) === block);
  if (ids.length === 0) return 1;
  return Math.max(0, 1 - Math.max(...ids.map((id) => distances[id])));
}

// ズレているブロックへの具体的なヒントを、どちらで出すか。
//   'target' = 課題で動かすつまみがずれている（課題のヒント blockHints を出す）
//   'level'  = お手本で鳴っているBが消音なので、まずレベルを上げて聴く
//   'extra'  = 課題のつまみは合っていて、課題に出てこないつまみだけが動いている（「元に戻す」と案内する）
// 課題に出てこないブロックは、いつも 'extra'。波形は合っているのに半音だけ動かした人に、
// 「波形を矩形にしてみて」と出さないために使う
function recipeBlockHintKind(rawPatch, recipe, block) {
  const t = recipe.tol === undefined ? RECIPE_DEFAULT_TOL : recipe.tol;
  const full = recipeFullTarget(recipe);
  if (block === 'oscB' && !rawPatch['oscB.level'] && full['oscB.level'] > 0) return 'level';
  const distances = recipeDistances(rawPatch, full, recipe.tol);
  const taskOff = Object.keys(recipe.target).some((id) => {
    const def = paramById(id);
    if (!def || recipeParamBlock(id) !== block) return false;
    // ヒントは手元の操作を案内する。3声を選んで幅が0なら、声数を選び直す必要はない。
    const distance = OSC_UNISON_IDS.includes(id) && !recipeSameSingleVoice(rawPatch, full)
      ? recipeParamDistance(id, rawPatch[id], full[id]) : distances[id];
    return distance > t + RECIPE_TOL_EPSILON;
  });
  return taskOff ? 'target' : 'extra';
}
