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
//   { ev: 'play' }           そのステップ中に音を鳴らしたか（鍵盤・「いまの音を聴く」）

function questCondMet(cond, patch, events) {
  if (!cond) return false;
  if (cond.ev) return !!(events && events[cond.ev]);
  if (!paramById(cond.id)) return false;
  const v = patch[cond.id];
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

// つまみの状態を見る条件だけを取り出す（音を鳴らす条件を除く）
function questParamConds(step) {
  return ((step && step.done) || []).filter((c) => !c.ev);
}

// 同じノブの上下限は一組として扱う。show はどちらの条件に書いてもよい。
function questShownValue(conditions) {
  const shown = conditions.find((c) => c.show !== undefined);
  return shown ? shown.show : conditions[0].value;
}

function questKnobTargets(step) {
  const targets = {};
  const conds = questParamConds(step);
  for (const c of conds) {
    const def = paramById(c.id);
    if (!def || def.ui !== 'knob' || targets[c.id]) continue;
    const group = conds.filter((other) => other.id === c.id);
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
    targets[c.id] = { lo, hi, at };
  }
  return targets;
}

const QUEST_BLOCK_NAMES = { oscA: 'OSC A', filter: 'FILTER', ampEnv: 'ENV1', lfo1: 'LFO1', mod: 'LFO1', master: 'OUT' };

function questStepChips(step, patch, events) {
  const chips = [];
  const seen = new Set();
  const conds = (step && step.done) || [];
  for (const c of conds) {
    if (c.ev === 'play') {
      chips.push({ type: 'play', text: '弾く', met: questCondMet(c, patch, events) });
      continue;
    }
    const def = paramById(c.id);
    if (!def || c.id === 'mod1.src' || seen.has(c.id)) continue;
    seen.add(c.id);
    if (c.id === 'mod1.dst') {
      const dest = MOD_DESTS.find((d) => d.id === c.value);
      const text = dest ? 'LFO1 → ' + paramById(dest.knob).name : 'LFO1 を外す';
      const met = conds.filter((other) => other.id === c.id || other.id === 'mod1.src')
        .every((other) => questCondMet(other, patch));
      chips.push({ type: 'wire', text, met });
      continue;
    }
    const group = conds.filter((other) => other.id === c.id);
    const met = group.every((other) => questCondMet(other, patch));
    const ambiguous = PARAMS.some((p) => p.name === def.name && p.block !== def.block);
    const name = ambiguous ? QUEST_BLOCK_NAMES[def.block] + ' ' + def.name : def.name;
    let text = fmtValue(c.id, questShownValue(group));
    if (group.length === 1 && c.op === 'lte') text = '↓ ' + text;
    if (group.length === 1 && c.op === 'gte') text = '↑ ' + text;
    chips.push({ type: 'param', id: c.id, name, text, met });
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
  return conds.every((c) => questCondMet(c, patch, events));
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
    else if ((c.op === 'lte' || c.op === 'gte') && !questCondMet(c, patch)) {
      changes[c.id] = c.id in shown ? shown[c.id] : c.value;
    }
  }
  // 配線は画面の「LFO1をノブにつなぐ」で行うので、その副作用（変調元・既定の深さ）も再現する。
  // 同じステップに深さなどの条件があれば、そちらを優先する
  if ('mod1.dst' in changes) {
    const side = changes['mod1.dst'] === 'none'
      ? modUnassignChanges()
      : modAssignChanges(patch, changes['mod1.dst']);
    return Object.assign({}, side, changes);
  }
  return changes;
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
    if (!questParamConds(steps[i]).every((c) => questCondMet(c, patch))) return i;
  }
  return -1;
}

// レシピで、手順に出てこないのに完成形（お手本）からずれているつまみのID。
// レシピのゴールは「完成した音がお手本と同じ」こと。手順のつまみが合っていても、手順に出てこないつまみ
// （例: フィルターのタイプ）を動かしていれば別の音になっているので、クリアの前にこれで確かめる。
// 全体の音量は音色ではないので数えない。手順に出てくるつまみは、ステップの条件が判定するので数えない
function questStrayParams(quest, patch) {
  const final = questFinalPatch(quest);
  const stepIds = new Set();
  for (const step of (quest.steps || [])) {
    for (const c of questParamConds(step)) stepIds.add(c.id);
  }
  // 段で動くつまみ（オクターブ・半音）は、1段ずれただけで別の高さになる。回転量で比べると、半音1つ（1/24）は
  // 許容幅の内側に入ってしまうので、値そのものを比べる
  const off = (id) => (paramById(id).type === 'int'
    ? patch[id] !== final[id]
    : recipeParamDistance(id, patch[id], final[id]) > RECIPE_DEFAULT_TOL + RECIPE_TOL_EPSILON);
  return Object.keys(final).filter((id) => id !== 'master.gain' && !stepIds.has(id) && off(id));
}

// クエストで触るつまみのID（重複なし）。かんたん表示で隠れているノブを、クエストの間ずっと出しておくのに使う
// （ステップごとに出し入れすると、回している最中や、回し終えた直後に、ノブが目の前から消える）。
// 配線のステップは、つなぎ先としてクリックするノブ（ピッチならファイン）も含める
function questUsedParamIds(quest) {
  const ids = new Set();
  for (const step of ((quest && quest.steps) || [])) {
    for (const f of (step.focus || [])) {
      if (paramById(f)) ids.add(f);
    }
    for (const c of questParamConds(step)) {
      if (!paramById(c.id)) continue;
      ids.add(c.id);
      const dest = c.id === 'mod1.dst' ? MOD_DESTS.find((d) => d.id === c.value) : null;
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
  if (!step || !questParamConds(step).every((c) => questCondMet(c, patch))) return session;
  return questSessionEvent(session, 'play');
}

// 押さえたままの音では違いが聴こえず、つまみを合わせたあとに弾き直して確かめる必要があるステップか。
// アタック・ディケイは鳴り始めてからの形、リリースは離したあとの形なので、新しく鳴らした音でしか聴けない。
// サステインやフィルターなどは、押さえたままでも変化が聴こえる
function questStepNeedsFreshNote(step) {
  return questParamConds(step).some((c) => c.id === 'ampEnv.attack' || c.id === 'ampEnv.decay' || c.id === 'ampEnv.release');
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
      ? questParamConds(steps[stepIdx]).every((c) => questCondMet(c, patch))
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

// プレイヤーのランク。まだ1つもクリアしていない間は E。
// 戻り値: { rank, points: いまの点, total: 満点, next: 次のランク（最高なら null）, toNext: 次のランクまでの残りの点 }
function questPlayerRank(quests, recipes, done) {
  const doneMap = done || {};
  let points = 0;
  let total = 0;
  for (const quest of quests) {
    const p = QUEST_RANK_POINTS[questRank(quest, recipes)];
    total += p;
    if (doneMap[quest.id]) points += p;
  }
  if (total === 0) return { rank: 'E', points: 0, total: 0, next: null, toNext: 0 };
  const need = { D: 1 };
  for (const r of Object.keys(QUEST_RANK_PERCENT)) {
    // 整数どうしを掛けてから割る（0.15 などの小数を先に掛けると、丸め誤差で必要な点が1つ増えることがある）
    need[r] = Math.max(1, Math.ceil(total * QUEST_RANK_PERCENT[r] / 100));
  }
  let rank = 'E';
  for (const r of QUEST_RANKS) {
    if (points >= need[r]) rank = r;
  }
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
function questTaskLine(quest, recipes, session) {
  if (quest.kind === 'challenge') return questInfo(quest, recipes).goal;
  const step = session && !session.finished ? (quest.steps || [])[session.stepIdx] : null;
  return step ? step.say : '';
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
function questAutoDemo(quest, session, auto, patch, rules) {
  const rule = (rules || QUEST_AUTO)[quest.kind];
  const mode = rule ? rule.demo : 'off';
  if (mode !== 'each' && mode !== 'first') return false;
  if (!session || session.finished || !auto || auto.cleared || auto.skipped) return false;
  if (session.stepIdx < session.reached) return false; // 戻されたステップ（一度は自分でできている）
  if ((auto.shown || []).includes(session.stepIdx)) return false;
  if (mode === 'first' && session.stepIdx !== 0) return false;
  const step = (quest.steps || [])[session.stepIdx];
  if (!step || questStepDemoIds(step, patch).length === 0) return false;
  // ノブがもう合格の範囲に入っている（あとは鳴らすだけ）なら出さない。手本の値とぴったり同じでなくても、
  // 合っているノブをロックして少しだけ動かして見せる意味は無い
  return !questParamConds(step).every((c) => questCondMet(c, patch));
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
