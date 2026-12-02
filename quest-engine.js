// Synth Anatomy — クエスト（鍛える）の純粋ロジック。DOM/AudioContext非依存。
//
// クエストの種類（難しさの階段。手がかりを段々減らしていく）:
//   learn      実験: つまみを言われたとおりに動かして「触るとこうなる」を確かめる
//   guide      レシピ: 「この音にするにはこうする」を手順どおりに操作して、1つの音を完成させる
//   challenge  再現: お手本を耳で聴いて自分で作る（content-recipes.js の課題。答え合わせは recipe-engine.js）
//
// learn / guide のステップは done（条件の配列）を持ち、すべて満たすと完了になる。
//   { id, op, value, tol? }  つまみの状態を見る条件
//        is   選択肢・整数がぴったり一致
//        lte  その値以下 / gte  その値以上（「ここまで下げる・上げる」）
//        near 目標値の近く（つまみの回転量で±tol。既定は答え合わせと同じ RECIPE_DEFAULT_TOL）
//        show （lte / gte のみ・省略可）見本と手本が止まる位置。合格の境目（value）は広めに取るので、
//             指示文に書いた数字（「最小の10msに」「0%に」）と違うときに書く。範囲（以上と以下の組）は片方に書く
//   audible（つなぎ先のみ）は深さ0の線を未達とする。keep は基準音の設定や前の手順から保つ線で、新しく学ぶ操作には数えない。
//   { ev: 'play' }           そのステップ中に音を鳴らしたか（鍵盤・「いまの音を聴く」）

function questCondMet(cond, patch, events, step) {
  if (!cond) return false;
  if (cond.ev) return !!(events && events[cond.ev]);
  if (!paramById(cond.id)) return false;
  const actual = questActualId(cond.id, patch, step);
  const v = patch[actual];
  if (cond.audible) {
    const slot = actual.split('.')[0];
    if (!modWiredDest(patch, slot) || !patch[slot + '.amt']) return false;
  }
  switch (cond.op) {
    case 'is':
      return v === cond.value;
    case 'lte':
      return typeof v === 'number' && typeof cond.value === 'number' && v <= cond.value;
    case 'gte':
      return typeof v === 'number' && typeof cond.value === 'number' && v >= cond.value;
    case 'near': {
      // 答え合わせ（recipeJudgeAll）と同じ距離・同じ丸め誤差の扱いを使う。
      // 揺れの深さの「あり/なし」の食い違いを距離1とみなす決まりも、ここで引き継がれる
      const tol = cond.tol === undefined ? RECIPE_DEFAULT_TOL : cond.tol;
      return recipeParamDistance(cond.id, v, cond.value) <= tol + RECIPE_TOL_EPSILON;
    }
    default:
      return false;
  }
}

// 手順に書く枠はつなぎ先順。読む値・動かす部品はいずれも実際の枠を引く。
function questActualId(id, patch, step) {
  const [slot, field] = id.split('.');
  const slots = MOD_SLOTS[MOD_SOURCE[slot]];
  if (!slots || !patch) return id;
  const order = modSlotOrder(patch);
  const expected = {};
  for (const c of questParamConds(step)) {
    if (slots.includes(c.id.split('.')[0])) expected[c.id] = c.value;
  }
  // 片方しかつないでいないときも、合っている線を動かさずに残りを空き枠へ案内する。
  if (slots.every((s) => s + '.dst' in expected)) {
    const other = slots.find((s) => s !== slot);
    const dst = expected[slot + '.dst'], otherDst = expected[other + '.dst'];
    if (dst !== otherDst) {
      const match = slots.find((s) => modWiredDest(patch, s) === dst);
      if (match) return match + '.' + field;
      const kept = slots.find((s) => modWiredDest(patch, s) === otherDst);
      return (kept ? slots.find((s) => s !== kept) : slot) + '.' + field;
    }
    const targetOrder = modSlotOrder(expected);
    const canonical = slots.find((s) => targetOrder[s] === slot);
    return order[canonical] + '.' + field;
  }
  // 一方だけを指定した手順は、そのつなぎが入っている枠を使う。
  const wanted = expected[slot + '.dst'];
  if (wanted && wanted !== 'none') {
    const match = slots.find((s) => modWiredDest(patch, s) === wanted);
    if (match) return match + '.' + field;
    // 2本使う手順では、もう一方を先につないだ人の線を上書きしない。
    const other = step.keepDest && slots.find((s) => modWiredDest(patch, s) === step.keepDest);
    if (other) return slots.find((s) => s !== other) + '.' + field;
    if (!modWiredDest(patch, slot)) return id;
  }
  return modActualId(id, order);
}

// つまみの状態を見る条件だけを取り出す（音を鳴らす条件を除く）
function questParamConds(step) {
  return ((step && step.done) || []).filter((c) => !c.ev);
}

// 同じノブの上下限は一組として扱う。show はどちらの条件に書いてもよい。
function questShownValue(conditions) {
  const shown = conditions.find((c) => c.show !== undefined);
  return shown ? shown.show : conditions[0].value;
}

function questKnobTargets(step, patch) {
  const targets = {};
  const conds = questParamConds(step);
  for (const c of conds) {
    const def = paramById(c.id);
    if (!def || def.ui !== 'knob' || targets[c.id]) continue;
    const group = conds.filter((other) => other.id === c.id);
    if (c.keep && (!patch || group.every((cond) => questCondMet(cond, patch, null, step)))) continue;
    const at = normParam(c.id, questShownValue(group));
    let lo = at, hi = at;
    if (c.op === 'near') {
      const tol = c.tol === undefined ? RECIPE_DEFAULT_TOL : c.tol;
      lo = Math.max(0, at - tol);
      hi = Math.min(1, at + tol);
    } else if (c.op === 'gte' || c.op === 'lte') {
      const lower = group.find((bound) => bound.op === 'gte');
      const upper = group.find((bound) => bound.op === 'lte');
      lo = lower ? normParam(c.id, lower.value) : 0;
      hi = upper ? normParam(c.id, upper.value) : 1;
    }
    targets[questActualId(c.id, patch, step)] = { lo, hi, at };
  }
  return targets;
}

const QUEST_BLOCK_NAMES = { oscA: 'OSC A', oscB: 'OSC B', filter: 'FILTER', ampEnv: 'ENV1', env2: 'ENV2', lfo1: 'LFO1', mod: 'LFO1', master: 'OUT' };

function questStepChips(step, patch, events) {
  const chips = [];
  const seen = new Set();
  const conds = (step && step.done) || [];
  for (const c of conds) {
    if (c.ev === 'play') {
      chips.push({ type: 'play', text: '弾く', met: questCondMet(c, patch, events, step) });
      continue;
    }
    const def = paramById(c.id);
    if (!def || c.id.endsWith('.src') || seen.has(c.id)) continue;
    seen.add(c.id);
    if (c.id.endsWith('.dst')) {
      const dest = MOD_DESTS.find((d) => d.id === c.value);
      const slot = c.id.split('.')[0];
      const label = MOD_SOURCE[slot].toUpperCase();
      const text = dest ? label + ' → ' + paramById(dest.knob).name : label + ' を外す';
      const met = conds.filter((other) => other.id === c.id || other.id === slot + '.src')
        .every((other) => questCondMet(other, patch, null, step));
      chips.push({ type: 'wire', text, met, ...(c.keep ? { kept: met } : {}), ...(slot === 'mod1' ? {} : { id: c.id }) });
      continue;
    }
    const group = conds.filter((other) => other.id === c.id);
    const met = group.every((other) => questCondMet(other, patch, null, step));
    const ambiguous = PARAMS.some((p) => p.name === def.name && p.block !== def.block
      && (!['env2', 'oscB'].includes(p.block) || conds.some((c) => c.id?.startsWith(p.block + '.'))));
    const name = ambiguous ? QUEST_BLOCK_NAMES[def.block] + ' ' + def.name : def.name;
    let text = fmtValue(c.id, questShownValue(group));
    if (group.length === 1 && c.op === 'lte') text = '↓ ' + text;
    if (group.length === 1 && c.op === 'gte') text = '↑ ' + text;
    chips.push({ type: 'param', id: c.id, name, text, met, ...(c.keep ? { kept: met } : {}) });
  }
  return chips;
}

function questStepHeadline(step) {
  return step.short || step.learned.split('。')[0];
}

// ステップの完了判定。条件が1つも無いステップは完了にしない（勝手に先へ進ませない）
function questStepMet(step, patch, events) {
  const conds = (step && step.done) || [];
  if (conds.length === 0) return false;
  return conds.every((c) => questCondMet(c, patch, events, step));
}

// ---- 手本どおりの操作 ----
// 内容の検証（「このステップを出した時点で、まだ達成済みになっていないか」）と、
// レシピの完成形（お手本の音）の導出に使う。

// ステップを手本どおりに操作したときのパッチの変更（{paramId: 値}）。
// 「以下・以上」の条件は、まだ満たしていないときだけ動かす。止める位置は show（指示文に書いた数字）、
// 無ければ合格の境目。境目で止めると、「最小（10ms）に」の見本が30msで止まるように、指示文と食い違う
function questStepChanges(step, patch) {
  const changes = {};
  const conds = questParamConds(step).filter((c) => paramById(c.id));
  const shown = {};
  for (const c of conds) {
    if (c.show !== undefined) shown[c.id] = c.show;
  }
  for (const c of conds) {
    if (c.op === 'is' || c.op === 'near') changes[c.id] = c.value;
    else if ((c.op === 'lte' || c.op === 'gte') && !questCondMet(c, patch, null, step)) {
      changes[c.id] = c.id in shown ? shown[c.id] : c.value;
    }
  }
  // 見本と自分の操作で同じ音を鳴らすため、つなぐだけで入る変調元と深さも再現する。
  // 同じステップに深さなどの条件があれば、そちらを優先する
  const actual = {};
  for (const [id, v] of Object.entries(changes)) {
    const key = questActualId(id, patch, step);
    const slot = key.split('.')[0];
    if (id.endsWith('.dst')) {
      Object.assign(actual, v === 'none' ? modUnassignChanges(slot)
        : modAssignChanges(patch, v, MOD_SOURCE[slot], [slot]));
    }
  }
  for (const [id, v] of Object.entries(changes)) actual[questActualId(id, patch, step)] = v;
  return actual;
}

// クエスト開始時のパッチ（既定パッチ + init）
function questInitPatch(quest) {
  return Object.assign(defaultPatch(), (quest && quest.init) || {});
}

// 手本どおりに進めたときの、各ステップの開始時（before）と完了時（after）のパッチ
function questWalk(quest) {
  let patch = questInitPatch(quest);
  const walk = [];
  for (const step of (quest.steps || [])) {
    const after = Object.assign({}, patch, questStepChanges(step, patch));
    walk.push({ before: patch, after });
    patch = after;
  }
  return walk;
}

// 手本どおりに最後まで進めたパッチ。レシピでは、これがお手本の音になる
function questFinalPatch(quest) {
  const walk = questWalk(quest);
  return walk.length > 0 ? walk[walk.length - 1].after : questInitPatch(quest);
}

// つまみの条件を満たしていない最初のステップ番号（すべて満たしていれば -1）。
// レシピの最後に「途中のつまみを動かしてしまっていないか」を確かめるのに使う
function questFirstUnmetStep(quest, patch) {
  const steps = quest.steps || [];
  for (let i = 0; i < steps.length; i++) {
    if (!questParamConds(steps[i]).every((c) => questCondMet(c, patch, null, steps[i]))) return i;
  }
  return -1;
}

// レシピで、手順に出てこないのに完成形（お手本）からずれているつまみのID。
// レシピのゴールは「完成した音がお手本と同じ」こと。手順のつまみが合っていても、手順に出てこないつまみ
// （例: フィルターのタイプ）を動かしていれば別の音になっているので、クリアの前にこれで確かめる。
// 全体の音量は音色ではないので数えない。手順に出てくるつまみは、ステップの条件が判定するので数えない
function questStrayParams(quest, patch) {
  const order = modSlotOrder(patch);
  patch = modSortedPatch(patch, order);
  const finalPatch = questFinalPatch(quest);
  const finalOrder = modSlotOrder(finalPatch);
  const final = modSortedPatch(finalPatch, finalOrder);
  const stepIds = new Set();
  for (const step of (quest.steps || [])) {
    for (const c of questParamConds(step)) {
      const actual = questActualId(c.id, finalPatch, step);
      // 各元は2枠なので、入れ替えの逆向きも同じ対応になる。
      stepIds.add(modActualId(actual, finalOrder));
    }
  }
  // 段で動くつまみ（オクターブ・半音）は、1段ずれただけで別の高さになる。回転量で比べると、半音1つ（1/24）は
  // 許容幅の内側に入ってしまうので、値そのものを比べる
  const sameSingleVoice = recipeSameSingleVoice(patch, final);
  const levelOnly = recipeOscBLevelOnly(patch, final);
  const off = (id) => {
    if (sameSingleVoice && OSC_UNISON_IDS.includes(id)) return false;
    if (levelOnly && (id === 'oscB.wave' || id === 'oscB.semi')) return false;
    if (paramById(id).type === 'int') return patch[id] !== final[id];
    return recipeParamDistance(id, patch[id], final[id]) > RECIPE_DEFAULT_TOL + RECIPE_TOL_EPSILON;
  };
  return Object.keys(final).filter((id) => id !== 'master.gain' && !stepIds.has(id) && off(id)).map((id) => modActualId(id, order));
}

// クエストで触るつまみのID（重複なし）。かんたん表示で隠れているノブを、クエストの間ずっと出しておくのに使う
// （ステップごとに出し入れすると、回している最中や、回し終えた直後に、ノブが目の前から消える）。
// 配線のステップは、つなぎ先としてクリックするノブ（ピッチならファイン）も含める
function questUsedParamIds(quest, recipe) {
  const ids = new Set();
  for (const data of [quest, recipe]) {
    for (const patch of [data?.init, data?.target]) {
      for (const [id, value] of Object.entries(patch || {})) {
        if (!paramById(id)) continue;
        ids.add(id);
        const dest = id.endsWith('.dst') && MOD_DESTS.find((d) => d.id === value);
        if (dest) ids.add(dest.knob);
      }
    }
  }
  for (const step of ((quest && quest.steps) || [])) {
    for (const f of (step.focus || [])) {
      if (paramById(f)) ids.add(f);
    }
    for (const c of questParamConds(step)) {
      if (!paramById(c.id)) continue;
      ids.add(c.id);
      const dest = c.id.endsWith('.dst') ? MOD_DESTS.find((d) => d.id === c.value) : null;
      if (dest) ids.add(dest.knob);
    }
  }
  return [...ids];
}

// ---- 進行（いま何ステップ目か） ----
// session = { stepIdx: いまのステップ, reached: これまでに到達したいちばん先のステップ,
//             events: いまのステップで起きた出来事, finished: クリアしたか }
// どの関数も session を書き換えず、新しい session を返す。

function questSessionStart() {
  return { stepIdx: 0, reached: 0, events: {}, finished: false };
}

// いまのステップで出来事（音を鳴らした等）が起きたことを記録する
function questSessionEvent(session, name) {
  if (session.finished) return session;
  const events = Object.assign({}, session.events);
  events[name] = true;
  return Object.assign({}, session, { events });
}

// 音を鳴らした（鍵盤・「いまの音」・くり返し）。いまのステップのつまみの条件が満たされているときだけ、
// 「鳴らして確かめた」に数える。つまみを合わせる前に鳴らした音では、変化を聴いたことにならないため
function questSessionPlayed(quest, session, patch) {
  if (session.finished) return session;
  const step = (quest.steps || [])[session.stepIdx];
  if (!step || !questParamConds(step).every((c) => questCondMet(c, patch, null, step))) return session;
  return questSessionEvent(session, 'play');
}

// 押さえたままの音では違いが聴こえず、つまみを合わせたあとに弾き直して確かめる必要があるステップか。
// アタック・ディケイは鳴り始めてからの形、リリースは離したあとの形なので、新しく鳴らした音でしか聴けない。
// サステインやフィルターなどは、押さえたままでも変化が聴こえる
function questStepNeedsFreshNote(step) {
  return questParamConds(step).some((c) => /^(ampEnv|env2)\.(attack|decay|release)$/.test(c.id) || MOD_SOURCE[c.id.split('.')[0]] === 'env2');
}

// いまのパッチで進めるところまで進める。
// 戻り値: { session, completed: 今回完了したステップ番号の配列, regressedTo: 戻した先のステップ番号（無ければ null）,
//           stray: レシピで、手順に無いのに完成形からずれているつまみのID（あればクリアにしない） }
function questSessionAdvance(quest, session, patch) {
  if (session.finished) return { session, completed: [], regressedTo: null, stray: [] };
  const steps = quest.steps || [];
  let stepIdx = session.stepIdx;
  let reached = session.reached;
  let events = session.events;
  const completed = [];
  while (stepIdx < steps.length) {
    // 一度通過したステップ（戻されたあとのやり直し）は、つまみの状態だけで判定する。
    // 「音を鳴らす」は確かめ済みなので、鳴らし直しを求めない
    const met = stepIdx < reached
      ? questParamConds(steps[stepIdx]).every((c) => questCondMet(c, patch, null, steps[stepIdx]))
      : questStepMet(steps[stepIdx], patch, events);
    if (!met) break;
    completed.push(stepIdx);
    stepIdx += 1;
    events = {}; // 出来事の記録は、次のステップへ持ち越さない
    if (stepIdx > reached) reached = stepIdx;
  }
  let finished = false;
  let regressedTo = null;
  let stray = [];
  if (steps.length > 0 && stepIdx >= steps.length) {
    // レシピは「完成した音」がお手本と同じであることがゴール。手順の途中で前のつまみを
    // 動かしてしまっていたら、そのステップへ戻す。実験は、あえて前のステップと逆の操作を
    // させること（下げる → 上げる）があるので、最後まで進めばクリアにする
    const off = quest.kind === 'guide' ? questFirstUnmetStep(quest, patch) : -1;
    if (off >= 0) {
      stepIdx = off;
      regressedTo = off;
    } else {
      // 手順のつまみは全部合っている。手順に無いつまみがずれていたら、最後のステップにとどまって知らせる
      stray = quest.kind === 'guide' ? questStrayParams(quest, patch) : [];
      if (stray.length > 0) stepIdx = steps.length - 1;
      else finished = true;
    }
  }
  return { session: { stepIdx, reached, events, finished }, completed, regressedTo, stray };
}

// ---- 判定の予約 ----
// ステップの完了は、少し待ってから確かめる。待ち方は2とおりある。
//   つまみを動かしたとき: 手が止まるまで待つ。動かすたびに、予約を後ろへずらす
//   音を鳴らしたとき（byPlay）: 音を聴く間を置く。ただし、先に「鳴らした」ことで入っている予約は後ろへずらさない。
//     ずらすと、1周が待ち時間より短い「くり返す」の再生中は、毎周ずれ続けて判定が一度も走らない。
//     つまみを動かしたことによる予約は流用しない（つまみを合わせた直後に鳴らすと、音を聴く前に手順が進んでしまう）
// 予約は { at: 時刻(ms), byPlay: 音を鳴らしたことによる予約か }。pending = すでに入っている予約（無ければ null）。
// 戻り値 = 新しい予約
function questEvalDeadline(pending, now, delayMs, byPlay) {
  const at = now + delayMs;
  if (byPlay && pending && pending.byPlay && pending.at <= at) return { at: pending.at, byPlay: true };
  return { at, byPlay: !!byPlay };
}

// ---- 道のり（数・地図・つぎの一歩を、同じ材料から作る） ----
// 出どころを1つにして、「ゴールまで n/N」「つづきから」「地図のしるし」が食い違わないようにする。
// chapters の並びが章の順、同じ章の中は quests の並びがクエストの順。
// done は { クエストID: true }。一覧に無いIDや、どの章にも属さないクエストは数えない。

function questPathView(chapters, quests, done) {
  const doneMap = done || {};
  const rows = chapters.map((chapter, ci) => {
    const cells = quests.filter((q) => q.chapter === chapter.id).map((quest, qi) => ({
      quest,
      num: qi + 1,
      label: (ci + 1) + '-' + (qi + 1),
      state: doneMap[quest.id] ? 'done' : 'todo',
    }));
    return { chapter, cells, done: cells.filter((c) => c.state === 'done').length, total: cells.length };
  });
  // つぎの一歩 = いちばん先まで進んだクエストの、次のまだ終えていないクエスト。
  // 「最初のまだ終えていないクエスト」にすると、手前で1つ飛ばしただけで「つづきから」がいつまでも
  // そこへ引き戻す。飛ばしたクエストは地図に「まだ」のまま残り、先に残りが無くなったら、そこへ戻る
  const cells = rows.reduce((all, row) => all.concat(row.cells), []);
  let furthest = -1;
  cells.forEach((cell, i) => {
    if (cell.state === 'done') furthest = i;
  });
  const nextCell = cells.find((cell, i) => i > furthest && cell.state === 'todo')
    || cells.find((cell) => cell.state === 'todo')
    || null;
  if (nextCell) nextCell.state = 'next';
  return {
    done: rows.reduce((sum, row) => sum + row.done, 0),
    total: rows.reduce((sum, row) => sum + row.total, 0),
    next: nextCell ? nextCell.quest : null,
    rows,
  };
}

// ---- ランク ----
// クエストの難しさを D（やさしい）→ S（むずかしい）の5段で表す。地図の色分けと、
// プレイヤーの到達度（クリアしたクエストの点の合計）の両方がこの決まりを使う。

var QUEST_RANKS = ['D', 'C', 'B', 'A', 'S'];
var QUEST_RANK_POINTS = { D: 1, C: 2, B: 3, A: 4, S: 5 };
// そのランクに届くのに必要な点（全クエストの合計点に対する割合・%）。Dは最初の1点で届く。
// 道のりの順に進めたとき、どこで上がるかは docs/design.md の「データと判定」に実際の数字を書いている
var QUEST_RANK_PERCENT = { C: 15, B: 35, A: 60, S: 90 };

// クエストのランク。実験=D、レシピ=C、再現は元の課題の difficulty（1/2/3）に応じて B/A/S
function questRank(quest, recipes) {
  if (quest.kind === 'learn') return 'D';
  if (quest.kind === 'guide') return 'C';
  const recipe = (recipes || []).find((r) => r.id === quest.recipe);
  const difficulty = recipe ? recipe.difficulty : 1;
  if (difficulty >= 3) return 'S';
  return difficulty === 2 ? 'A' : 'B';
}

// E（初期値）より前のランクは無い。古い設定や壊れた文字列も初期値として読む。
function questHighestRank(a, b) {
  return QUEST_RANKS[Math.max(QUEST_RANKS.indexOf(a), QUEST_RANKS.indexOf(b))] || 'E';
}

// 課題を足すと昇格に必要な点が増える。端末が最後に使った版の満点で、更新前のランクを引き継ぐ。
function questCarryRank(quests, recipes, done, highest, rankCatalog) {
  const beforeOscB = quests.filter((q) => (q.catalog || 0) < 5);
  if (rankCatalog === 4) return questPlayerRank(beforeOscB, recipes, done, highest).rank;
  const beforeUnison = quests.filter((q) => (q.catalog || 0) < 4);
  if (rankCatalog !== 3) {
    const beforeLayers = beforeUnison.filter((q) => q.chapter !== 'layers');
    if (!['E', ...QUEST_RANKS].includes(highest)) {
      // 最高ランクの保存が始まる前の端末には「動かす」章がなかった。
      const beforeMotion = beforeLayers.filter((q) => q.chapter !== 'motion');
      highest = questPlayerRank(beforeMotion, recipes, done).rank;
    }
    highest = questPlayerRank(beforeLayers, recipes, done, highest).rank;
  }
  return questPlayerRank(beforeUnison, recipes, done, highest).rank;
}

// プレイヤーのランク。まだ1つもクリアしていない間は E。
// 戻り値: { rank, points: いまの点, total: 満点, next: 次のランク（最高なら null）, toNext: 次のランクまでの残りの点 }
function questPlayerRank(quests, recipes, done, highest) {
  const doneMap = done || {};
  let points = 0;
  let total = 0;
  for (const quest of quests) {
    const p = QUEST_RANK_POINTS[questRank(quest, recipes)];
    total += p;
    if (doneMap[quest.id]) points += p;
  }
  if (total === 0) return { rank: questHighestRank(highest, 'E'), points: 0, total: 0, next: null, toNext: 0 };
  const need = { D: 1 };
  for (const r of Object.keys(QUEST_RANK_PERCENT)) {
    // 整数どうしを掛けてから割る（0.15 などの小数を先に掛けると、丸め誤差で必要な点が1つ増えることがある）
    need[r] = Math.max(1, Math.ceil(total * QUEST_RANK_PERCENT[r] / 100));
  }
  let earned = 'E';
  for (const r of QUEST_RANKS) {
    if (points >= need[r]) earned = r;
  }
  const rank = questHighestRank(earned, highest);
  const next = rank === 'S' ? null : QUEST_RANKS[QUEST_RANKS.indexOf(rank) + 1];
  return { rank, points, total, next, toNext: next ? need[next] - points : 0 };
}

// 画面に出す題名とねらい。再現クエストは、元の課題（レシピ）の文言をそのまま使う
// （同じ文言を2か所に書くと、片方だけ直し忘れる）
function questInfo(quest, recipes) {
  if (quest.kind === 'challenge') {
    const recipe = (recipes || []).find((r) => r.id === quest.recipe);
    return { title: recipe ? recipe.title : quest.id, goal: recipe ? recipe.goal : '' };
  }
  return { title: quest.title || quest.id, goal: quest.goal || '' };
}

// ---- 導線: 課題の1行・最初に鳴らすもの・再現の次の一手 ----
// クエストを開いた人に「何の課題で、何をすればよいか」を、1行と音で伝えるための決まり。
// 画面（app.js）は、ここが返す値のとおりに出すだけにする。

// 帯に出す「課題の1行」。再現はお手本のねらい、実験・レシピは今の手順の指示。
// クリアしたあとや、元の課題が見つからないときは空（画面に undefined を出さない）
// hidden = 今の手順が、値を伏せて耳で合わせる手順か。指示文（say）には数字が入っているので、決まった1行に替える
function questTaskLine(quest, recipes, session, hidden) {
  if (quest.kind === 'challenge') return questInfo(quest, recipes).goal;
  const step = session && !session.finished ? (quest.steps || [])[session.stepIdx] : null;
  if (!step) return '';
  return hidden ? QUEST_EAR_LINES[quest.kind] : step.say;
}

// どこで使われている音か（実在の音との結びつき）。実験・レシピはクエスト自身、再現は元の課題に書く。
// 戻り値: { tag: 短い札, fact: 事実の1文 }。書いていなければ null
function questUsedIn(quest, recipes) {
  const src = quest.kind === 'challenge' ? (recipes || []).find((r) => r.id === quest.recipe) : quest;
  if (!src || !src.usedIn) return null;
  return { tag: src.usedIn, fact: src.usedFact || '' };
}

// 事実の1文（usedFact）を出してよいか。実験・レシピは、いつ出してもよい。
// 再現は、事実が答えの手がかりになる（「2つの音を0.65秒ずつ」など）ので、クリアしたあとだけ出す
function questShowsFact(quest, cleared) {
  return quest.kind !== 'challenge' || !!cleared;
}

// 見本（アプリの実演）で動かす設定のID。手本どおりの操作のうち、今の値から実際に変わるものだけ。
// 空なら、実演する動きが無い（鳴らすだけのステップ、もう合っているステップ）
function questStepDemoIds(step, patch) {
  const changes = questStepChanges(step, patch);
  return Object.keys(changes).filter((id) => changes[id] !== patch[id]);
}

// クエストを開いたとき・ステップの頭で、アプリが先に鳴らすもの。決まりはここ1か所。
//   target  開いたときに、お手本（レシピは完成形）を1回鳴らす
//   demo    手順の見本（アプリの実演）を自動で出す範囲
//             each  各ステップの頭（説明から入って、それを再現する）
//             first 最初のステップだけ
//             off   出さない（「見本」を押したときだけ）
// 実験にはお手本が無い。再現には手順が無い
var QUEST_AUTO = {
  learn: { target: false, demo: 'each' },
  guide: { target: true, demo: 'off' },
  challenge: { target: true, demo: 'off' },
};

// 開いたときに、お手本を自動で鳴らすか
function questAutoTarget(quest, rules) {
  const rule = (rules || QUEST_AUTO)[quest.kind];
  return !!rule && rule.target === true && quest.kind !== 'learn';
}

// 今のステップで、見本を自動で出すか。毎日使う人の邪魔にならないよう、出すのは必要なときだけにする。
// auto = { cleared: 開く前からクリア済みだったか, skipped: この挑戦で自動の見本を止めたか,
//          shown: この挑戦で自動の見本を出したステップ番号の配列 }
//   クリア済みのやり直し・止めたあと・見せたステップ・戻されたステップ・実演する動きが無いステップ・
//   ノブがもう合っているステップでは出さない
// stepMode = 今の手順の出し方（questStepMode）。耳で合わせる手順では出さない
// （実演は、ノブを答えの位置まで回して見せる。出すのは、ヒントの最後の段だけ）
function questAutoDemo(quest, session, auto, patch, rules, stepMode) {
  const rule = (rules || QUEST_AUTO)[quest.kind];
  const mode = rule ? rule.demo : 'off';
  if (mode !== 'each' && mode !== 'first') return false;
  if (stepMode === 'ear') return false;
  if (!session || session.finished || !auto || auto.cleared || auto.skipped) return false;
  if (session.stepIdx < session.reached) return false; // 戻されたステップ（一度は自分でできている）
  if ((auto.shown || []).includes(session.stepIdx)) return false;
  if (mode === 'first' && session.stepIdx !== 0) return false;
  const step = (quest.steps || [])[session.stepIdx];
  if (!step || questStepDemoIds(step, patch).length === 0) return false;
  // ノブがもう合格の範囲に入っている（あとは鳴らすだけ）なら出さない。手本の値とぴったり同じでなくても、
  // 合っているノブをロックして少しだけ動かして見せる意味は無い
  return !questParamConds(step).every((c) => questCondMet(c, patch, null, step));
}

// 再現の進み方: 手本 → 聴き比べ →（ノブ）→ 聴き比べ → 答え合わせ → ヒント →（ノブ）→ …
// 帯は「次に押すボタン」を1つだけ目立たせて、この順を文字に頼らずに伝える。
// flow = { heard: お手本を聴いたか, touched: ノブを動かしたか,
//          compared / checked / hinted: 最後にノブを動かしてから、聴き比べ・答え合わせ・ヒントを済ませたか }
function questFlowStart() {
  return { heard: false, touched: false, compared: false, checked: false, hinted: false };
}

// 出来事（target = お手本を聴いた / compare = 聴き比べた / check = 答え合わせ / hint = ヒントを開いた /
// change = ノブを動かした）を記録する。flow は書き換えず、新しい記録を返す
function questFlowOn(flow, event) {
  switch (event) {
    case 'target': return Object.assign({}, flow, { heard: true });
    case 'compare': return Object.assign({}, flow, { heard: true, compared: true });
    case 'check': return Object.assign({}, flow, { checked: true });
    case 'hint': return Object.assign({}, flow, { hinted: true });
    // ノブを動かすと、前の聴き比べ・答え合わせ・ヒントは古くなる
    case 'change': return Object.assign({}, flow, { touched: true, compared: false, checked: false, hinted: false });
    default: return flow;
  }
}

// 次に押すボタン。'target'（手本）| 'compare'（聴き比べ）| 'check'（答え合わせ）| 'hint'（ヒント）|
// null（押すボタンは無い = ノブを触る番）。hintsLeft = まだ開いていないヒントの数
function questFlowNext(flow, hintsLeft) {
  if (!flow.heard) return 'target';
  if (flow.checked) return !flow.hinted && hintsLeft > 0 ? 'hint' : null;
  if (!flow.compared) return 'compare';
  return flow.touched ? 'check' : null;
}

// ---- 耳で合わせる手順（2回目以降のノブは、数値を伏せる） ----
// 初めて触るノブの手順は、値つきの札とノブの目印で見せる（実験は、アプリが先に実演する）。
// 2回目以降のノブの手順は、値を伏せて、手本の音を聴いて耳で合わせる。「ヒント」を押すたびに、
// 向き → 範囲（値とノブの目印）→ 実演 の順に見える。
//   実験の手本: 今の音に、その手順を手本どおりにした変更だけを重ねた音（questStepSample）
//   レシピの手本: 完成形のまま
// 決まりはここ1か所。'ear' を 'show' に変えると、その種類は全部の手順を値つきで出す（今までどおり）
var QUEST_CLUES = { learn: 'ear', guide: 'ear' };

// 値を伏せている間に、帯へ出す1行。指示文（say）の代わり。どのノブかは、下の札（「カットオフ ?」）が示す
var QUEST_EAR_LINES = { learn: '手本と同じ音にして、弾こう', guide: '手本の音に近づけて、弾こう' };

// 「触ったことがあるか」を数える鍵。ノブはIDごと、選択肢（波形・タイプ）とつなぎ先は値ごと。
// 矩形を初めて選ぶ手順は、波形の部品を前に触っていても「初めて」になる（聴いたことの無い音は、耳では選べない）
function questCondKey(cond) {
  const def = paramById(cond.id);
  return def && def.type === 'enum' ? cond.id + '=' + cond.value : cond.id;
}

// 手順で触るものの鍵（重複なし）。つなぐ元（mod1.src）は、画面に部品が無いので数えない
function questStepKeys(step) {
  const conds = questParamConds(step).filter((c) => paramById(c.id) && !c.keep && !c.id.endsWith('.src'));
  return [...new Set(conds.map(questCondKey))];
}

// クリア済みのクエスト（実験・レシピ）で触ったものの鍵。done は { クエストID: true }
function questSeenKeys(quests, done) {
  const seen = new Set();
  for (const quest of quests) {
    if (!(done || {})[quest.id]) continue;
    for (const step of (quest.steps || [])) {
      for (const key of questStepKeys(step)) seen.add(key);
    }
  }
  return [...seen];
}

// 手順の出し方。'play' 鳴らすだけ / 'show' 値つきで見せる / 'ear' 値を伏せて耳で合わせる。
// seen = クリア済みのクエストで触ったものの鍵（questSeenKeys）。今のクエストの前の手順で触ったものも数える。
// 何度目でも見せる手順:
//   音量（手本の音量は、自分の設定に合わせて鳴らす。音量の違いは、手本では聴けない）
//   noEffect（動かしても音が変わらないことを確かめる手順。耳では合わせられない）
//   clues が 'show' のクエスト（原因を探す・操作そのものを覚える、など。値を読むことに意味がある）
//   高さのノブ（オクターブ・半音・ファイン）を2つ以上使う手順（同じ高さを別の組み合わせで作れる。
//     「半音0・ファイン+100」と「半音+1・ファイン0」は同じ音なので、耳では、どちらのノブをどれだけかを決められない）
//   答えが、画面に出ている言葉に書いてある手順（questAnswerNamed）
function questStepMode(quest, i, seen, rules) {
  const step = (quest.steps || [])[i];
  const keys = step ? questStepKeys(step) : [];
  if (keys.length === 0) return 'play';
  if ((rules || QUEST_CLUES)[quest.kind] !== 'ear' || quest.clues === 'show' || step.noEffect) return 'show';
  if (keys.includes('master.gain')) return 'show';
  if (keys.filter((key) => RECIPE_PITCH_KNOBS.includes(key)).length >= 2) return 'show';
  const known = new Set(seen || []);
  for (let j = 0; j < i; j++) {
    for (const key of questStepKeys(quest.steps[j])) known.add(key);
  }
  if (!keys.every((key) => known.has(key))) return 'show';
  return questAnswerNamed(quest, i) ? 'show' : 'ear';
}

// text に answer が書いてあるか。「100%」の中の「0%」や「1500Hz」の中の「500Hz」のように、
// 数字の途中から始まる一致は数えない
function questTextHas(text, answer) {
  const numeric = /^[0-9.+\-−]/.test(answer);
  let from = 0;
  for (;;) {
    const at = text.indexOf(answer, from);
    if (at < 0) return false;
    if (!(numeric && at > 0 && /[0-9.]/.test(text[at - 1]))) return true;
    from = at + 1;
  }
}

// 手順の答え（見せる手順なら札に出る値。「矩形」「500Hz」「カットオフ」）が、その手順の間に画面へ出ている言葉
// （題名・実在の音の札と事実・導入・直前の手順の説明）に書いてあるか。
// 書いてあるなら伏せない。札だけ「?」にしても、横に答えが出ていては意味が無い。
// 数えるのは、その手順で動かす設定だけ（もう合っている波形の名前が説明に出ていても、答えではない）
function questAnswerNamed(quest, i) {
  const step = quest.steps[i];
  const walk = questWalk(quest)[i];
  const moving = new Set(questStepDemoIds(step, walk.before));
  const texts = [quest.title, quest.usedIn, quest.usedFact, quest.intro, i > 0 ? quest.steps[i - 1].learned : '']
    .filter(Boolean).join('\n');
  return questStepChips(step, walk.after, {}).some((chip) => {
    if (chip.type === 'play') return false;
    if (!moving.has(questActualId(chip.id || 'mod1.dst', walk.before, step))) return false;
    return questTextHas(texts, chip.text.replace(/^[↑↓] /, '').replace(/^(LFO1|ENV2) → /, ''));
  });
}

// ヒントの段（押すたびに1つ進む）。'dir' 向き / 'range' 値とノブの目印 / 'demo' 実演。
// 選択肢とつなぎ先には向きが無いので、最初の段を省く
function questClueStages(step) {
  const stages = ['range', 'demo'];
  return Object.keys(questKnobTargets(step)).length > 0 ? ['dir'].concat(stages) : stages;
}

// 値を見せてよいか。level = 開いたヒントの数。範囲まで開いたら、見せる手順と同じ出し方にする
function questClueShown(step, level) {
  return level > questClueStages(step).indexOf('range');
}

// 向きのヒント。今の値から見て、合格の位置がどちらにあるか（'up' 上げる / 'down' 下げる / 'ok' もう合っている）。
// 画面は、開いた時点の向きを出し続ける（回すたびに決め直すと、矢印が反転する位置で答えが分かる）
function questStepDirections(step, patch) {
  const dirs = {};
  const targets = questKnobTargets(step);
  const conds = questParamConds(step);
  for (const id of Object.keys(targets)) {
    if (conds.filter((c) => c.id === id).every((c) => questCondMet(c, patch, null, step))) dirs[id] = 'ok';
    else dirs[id] = normParam(id, patch[questActualId(id, patch, step)]) < targets[id].at ? 'up' : 'down';
  }
  return dirs;
}

const QUEST_DIR_TEXT = { up: '↑', down: '↓', ok: 'そのまま' };

// 帯に出す札。耳で合わせる手順では、値を「?」にする（level = 開いたヒントの数、dirs = 開いた時点の向き）。
// 伏せている間は、達成の印（met）も出さない。回しながら印を見れば、耳を使わずに合わせられてしまうため
function questStepClues(step, patch, events, level, dirs) {
  const chips = questStepChips(step, patch, events);
  if (questClueShown(step, level || 0)) return chips;
  return chips.map((chip) => {
    if (chip.type === 'play') return { type: 'play', text: chip.text, met: false }; // 「弾く」は伏せるものが無い。印だけ出さない
    if (chip.type === 'wire') return { ...chip, text: chip.text.split(' ')[0] + ' → ?', met: false, hidden: true };
    if ('kept' in chip) return chip; // 比較の前提は、外れたときだけ正しい値を示す。耳で当てる対象とは別。
    const dir = dirs ? dirs[chip.id] : undefined;
    return { type: 'param', id: chip.id, name: chip.name, text: QUEST_DIR_TEXT[dir] || '?', met: false, hidden: true };
  });
}

// 耳で合わせる手順の手本で、固定する設定。手順に入った時点で決める（「以下・以上」の手順は、今の値で止める位置が変わるため）。
// 手順の条件に出てくる設定は、全部を固定する。もう合っている設定は、入った時点の値のまま
// （固定しないと、あとでその設定を動かした人の手本が、手順の条件から外れる。手本どおりにしても進めなくなる）
function questStepFixed(step, patch) {
  const fixed = {};
  for (const c of questParamConds(step)) {
    if (paramById(c.id)) fixed[questActualId(c.id, patch, step)] = patch[questActualId(c.id, patch, step)];
  }
  Object.assign(fixed, questStepChanges(step, patch));
  // 深さの手本には、入った時点で動かしていた先も覚える。外してから手本を聴き直しても音が動く。
  for (const slot of Object.keys(MOD_SOURCE)) {
    if (slot + '.amt' in fixed && !(slot + '.dst' in fixed) && modWiredDest(patch, slot)) {
      fixed[slot + '.dst'] = patch[slot + '.dst'];
      fixed[slot + '.src'] = MOD_SOURCE[slot];
    }
  }
  return fixed;
}

// 耳で合わせる手順の、手本の音。今の音に、その手順で固定する設定（questStepFixed）を重ねる。
// 手順に出てこないノブは今の音に従うので、前の手順で寄り道していても、手本と今の音の違いはその手順の分だけになる
function questStepSample(fixed, livePatch, step) {
  const sample = { ...livePatch };
  const done = Object.entries(fixed).filter(([id]) => id.endsWith('.dst'))
    .map(([id, value]) => ({ id, value }));
  const wiring = { done, keepDest: step?.keepDest };
  for (const [id, value] of Object.entries(fixed)) {
    // 手本を聴くまでにつなぎ直していたら、現在のつなぎ先に合わせて値を重ねる。
    const routed = (id.split('.')[0] + '.dst') in fixed;
    sample[routed ? questActualId(id, livePatch, wiring) : id] = value;
  }
  return sample;
}

// 耳で合わせる手順に入ったとき、その手順の手本の音を自動で鳴らすか。実験だけ
// （レシピの手本は完成形のまま。開いたときに1回鳴らしているので、手順ごとには鳴らさない）。
// クリア済みのやり直しでも鳴らす（手本の音が、課題そのものなので）。止めた人・もう鳴らした手順では鳴らさない
function questAutoSample(quest, session, auto, stepMode) {
  if (quest.kind !== 'learn' || stepMode !== 'ear') return false;
  if (!session || session.finished || !auto || auto.skipped) return false;
  return !(auto.shown || []).includes(session.stepIdx);
}

// ---- 再現の「近さの枠」（ブロックの縁が、お手本に近いほど太く光る） ----
// 難しいランクほど、手がかりを減らす。
//   live   ノブを回すたびに変わる
//   check 「答え合わせ」を押した時点の近さだけを出す（そのあと動かしたブロックの枠は、古いので消す）
//   off    出さない
var QUEST_PROXIMITY = { B: 'live', A: 'check', S: 'off' };

function questProximityRule(rank) {
  return QUEST_PROXIMITY[rank] || 'off';
}

// 答え合わせの時点の枠（frames = { ブロックの要素のid: 近さ }）のうち、今の近さ（now）と変わっていないものだけを残す。
// 音を変えたブロックの古い近さを見せない。動かしたノブが、ほかのブロックの近さを変えることもある
// （波形を基本波形に替えると、WT位置へのつなぎは音に効かなくなる）ので、動かしたノブではなく、近さそのもので決める
function questFramesKept(frames, now) {
  const kept = {};
  for (const id of Object.keys(frames || {})) {
    if (now[id] !== undefined && Math.abs(now[id] - frames[id]) < 1e-9) kept[id] = frames[id];
  }
  return kept;
}
