import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// describe-engine.js は content-params.js と wavetables.js（ウェーブテーブルかどうか・倍音の量）を参照するため、同じ vm で評価する
const ctx = createContext({});
for (const file of ['../content-params.js', '../wavetables.js', '../mod-engine.js', '../describe-engine.js']) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
const { PARAMS, describeChange, describeDestName, joinSentences, defaultPatch } = ctx;

// ---- 網羅性（IDの同期切れをここで検出する） ----

test('全パラメーターにdescribeが定義されている', () => {
  const patch = defaultPatch();
  for (const p of PARAMS) {
    const d = p.type === 'enum'
      ? describeChange(p.id, p.values[0].v, p.values[1].v, patch)
      : describeChange(p.id, p.default, p.max ?? p.default, patch);
    assert.ok(d, `${p.id}: describeがない`);
    assert.ok(d.action && d.action.length > 0, `${p.id}: actionが空`);
    assert.ok(d.effect && d.effect.length > 0, `${p.id}: effectが空`);
    assert.ok(d.watch && d.watch.length > 0, `${p.id}: watchが空`);
  }
});

// ---- action行: 何をしたかが値表記と方向つきで示される ----

test('数値を下げるとactionに「下げました」と両方の値が入る', () => {
  const d = describeChange('filter.cutoff', 8200, 3100, defaultPatch());
  assert.match(d.action, /カットオフ/);
  assert.match(d.action, /8\.2kHz/);
  assert.match(d.action, /3\.1kHz/);
  assert.match(d.action, /下げました/);
});

test('数値を上げるとactionに「上げました」と入る', () => {
  const d = describeChange('filter.cutoff', 500, 5000, defaultPatch());
  assert.match(d.action, /上げました/);
});

test('enumの変更はactionに「変更しました」と表示名が入る', () => {
  const d = describeChange('oscA.wave', 'saw', 'square', defaultPatch());
  assert.match(d.action, /ノコギリ/);
  assert.match(d.action, /矩形/);
  assert.match(d.action, /変更しました/);
});

// ---- effect/watch行: 音の変化と見るべき場所 ----

test('カットオフを下げるとeffectに「こもる」系の説明が出る', () => {
  const d = describeChange('filter.cutoff', 8000, 500, defaultPatch());
  assert.match(d.effect, /こも/);
  assert.match(d.watch, /FILTER/);
});

test('文脈分岐: LFOがカットオフに割当済みならワウに触れる', () => {
  const patch = defaultPatch();
  patch['mod1.src'] = 'lfo1';
  patch['mod1.dst'] = 'filter.cutoff';
  patch['mod1.amt'] = 0.5;
  const d = describeChange('filter.cutoff', 8000, 500, patch);
  assert.match(d.effect, /ワウ|揺れ/);
});

test('文脈分岐: レゾナンスを上げたときカットオフが低いとクセに触れる', () => {
  const patch = defaultPatch();
  patch['filter.cutoff'] = 300;
  const d = describeChange('filter.reso', 0.1, 0.7, patch);
  assert.match(d.effect, /クセ|うなり|ミョ/);
});

test('波形をWTにするとWT位置ノブへ誘導される', () => {
  const d = describeChange('oscA.wave', 'saw', 'wt.basic', defaultPatch());
  assert.match(d.effect + d.watch, /WT位置/);
});

test('サステインを0にするとプラックに触れる', () => {
  const d = describeChange('ampEnv.sustain', 0.8, 0, defaultPatch());
  assert.match(d.effect, /プラック|減衰/);
});

// ---- フィルターの種類に合わせた説明（ローパス以外でも、鳴っている音と説明が食い違わない） ----

function patchWith(overrides) {
  return Object.assign(defaultPatch(), overrides);
}

test('1声かずれ0のときは、ノブでうなりが生まれない理由を表示する', () => {
  const single = patchWith({ 'oscA.unison': 1, 'oscA.detune': 12 });
  const soloChange = describeChange('oscA.detune', 0, 12, single);
  assert.match(soloChange.caveat, /1声/);
  assert.doesNotMatch(soloChange.effect, /離れ|速く|消え/);
  const aligned = patchWith({ 'oscA.unison': 3, 'oscA.detune': 0 });
  const alignedChange = describeChange('oscA.unison', 1, 3, aligned);
  assert.match(alignedChange.caveat, /0セント.*1声のときと同じ響き/);
  assert.match(describeChange('oscA.detune', 12, 0, aligned).effect, /1声のときと同じ響き/);
  assert.match(alignedChange.effect, /同じ響き/);
  assert.doesNotMatch(alignedChange.caveat, /2声以上にして/);
  const spread = describeChange('oscA.detune', 0, 12, { ...aligned, 'oscA.detune': 12 });
  assert.equal(spread.caveat, null);
  assert.match(spread.effect, /うなり/);
});

test('Bのレベルと音程をAから区別し、共通のフィルターを案内する', () => {
  const patch = patchWith({ 'oscA.wave': 'sine', 'oscB.wave': 'square', 'oscB.semi': -7, 'oscB.level': 0.6 });
  const pitch = describeChange('oscB.semi', 0, -7, patch);
  assert.match(pitch.action, /OSC B/);
  assert.match(pitch.effect, /7半音下/);
  assert.match(describeChange('oscB.wave', 'sine', 'square', { ...patch, 'oscB.level': 0 }).caveat, /Bのレベルが0%/);
  const filter = describeChange('filter.cutoff', 18000, 800, patch);
  assert.match(filter.watch, /AとB/);
  assert.equal(filter.caveat, null);
});

test('Bのレベルを上げ下げしたときはAの割合も案内し、Aが消音ならBだけを説明する', () => {
  const effect = (a, prev, next) => describeChange('oscB.level', prev, next,
    patchWith({ 'oscA.level': a, 'oscB.level': next })).effect;
  assert.match(effect(0.8, 0, 0.7), /Bを混ぜる割合が増え.*Aの割合が下が/);
  assert.match(effect(0.8, 0.7, 0.3), /Bを混ぜる割合が減り.*Aの割合が上が/);
  assert.match(effect(0.8, 0.7, 0), /Aだけ/);
  assert.match(effect(0, 0.4, 0.8), /Bだけ/);
  assert.match(effect(0, 0.8, 0), /両方とも0%/);
});

test('共通フィルターでは、サインが中心なら鳴っている高さごとの強さを案内する', () => {
  const base = patchWith({ 'oscA.wave': 'sine', 'oscB.wave': 'sine', 'oscB.level': 0.7 });
  for (const type of ['lp12', 'hp12', 'bp12']) {
    for (const [id, prev, next] of [['filter.type', 'bp12', type], ['filter.cutoff', 4000, 900], ['filter.reso', 0.6, 0.2]]) {
      const explain = (extra) => describeChange(id, prev, next, { ...base, 'filter.type': type, ...extra });
      for (const wave of ['sine', 'wt.basic', 'wt.harm']) {
        assert.match(explain({ 'oscA.wave': wave }).effect, /基音が中心.*高さの音/);
      }
      assert.match(explain({ 'oscA.sub': 0.6 }).effect, /サブの低い音.*どの高さ/);
      const solo = explain({ 'oscA.level': 0, 'oscA.wave': 'saw', 'oscA.noise': 1, 'oscA.sub': 1 });
      assert.match(solo.effect, /Bのサイン波だけ.*音の大きさ/);
      assert.doesNotMatch(solo.watch, /AとB/);
      for (const other of [{ 'oscA.noise': 0.7 }, { 'oscA.wave': 'saw' }, { 'oscB.wave': 'square' },
        { 'oscA.wave': 'wt.basic', 'oscA.wtPos': 0.5 }]) {
        assert.doesNotMatch(explain(other).effect, /基音|サイン波だけ/);
      }
    }
  }
});

test('WT位置・高さ・レベルを実際に揺らすときは、基音が中心という案内を出さない', () => {
  const base = patchWith({ 'oscB.level': 0.7, 'oscB.wave': 'sine', 'oscA.wave': 'wt.basic', 'oscA.wtPos': 0 });
  const explain = (extra) => describeChange('filter.cutoff', 4000, 900, { ...base, ...extra }).effect;
  for (const [slot, src] of [['mod1', 'lfo1'], ['mod4', 'env2']]) {
    for (const dst of ['oscA.wtPos', 'oscA.pitch', 'oscA.level']) {
      const route = { [slot + '.src']: src, [slot + '.dst']: dst };
      assert.doesNotMatch(explain({ ...route, [slot + '.amt']: 0.5 }), /基音が中心/);
      assert.match(explain({ ...route, [slot + '.amt']: 0 }), /基音が中心/);
    }
  }
  assert.match(explain({ 'oscA.wave': 'sine', 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.5 }).trim(), /基音が中心/);
});

test('サイン波にサブだけを重ねたローパスでは、元の音とサブの高さを分けて説明する', () => {
  for (const wave of ['sine', 'wt.basic', 'wt.harm']) {
    const patch = patchWith({ 'oscA.wave': wave, 'oscA.sub': 0.8, 'filter.cutoff': 3000 });
    for (const d of [describeChange('filter.cutoff', 18000, 3000, patch), describeChange('filter.type', 'hp12', 'lp12', patch)]) {
      assert.equal(d.caveat, null);
      assert.match(d.effect, /元の音より十分高いと.*変化はわずか/);
      assert.match(d.effect, /レゾナンスで強まることも/);
      assert.match(d.effect, /元の音、サブの順に弱まります/);
      assert.doesNotMatch(d.effect, /高い倍音が削られ/);
    }
  }
});

test('サイン波とサブのハイパスは低いサブから、バンドパスはカットオフに近い音が残る', () => {
  const patch = patchWith({ 'oscA.wave': 'sine', 'oscA.sub': 0.5, 'filter.type': 'hp12' });
  assert.match(describeChange('filter.cutoff', 100, 800, patch).effect, /サブ、元の音の順に弱まります/);
  assert.match(describeChange('filter.reso', 0.1, 0.8, patch).effect, /カットオフに近い成分/);
  patch['filter.type'] = 'bp12';
  assert.match(describeChange('filter.type', 'hp12', 'bp12', patch).effect, /近くの音が残ります/);
});

test('サイン波でもノイズを混ぜると、高域のカットオフとレゾナンスが効く', () => {
  const patch = patchWith({ 'oscA.wave': 'sine', 'oscA.sub': 0.6, 'oscA.noise': 0.8, 'filter.cutoff': 3000 });
  const cutoff = describeChange('filter.cutoff', 18000, 3000, patch);
  assert.equal(cutoff.caveat, null);
  assert.match(cutoff.effect, /ノイズの「サー」/);
  patch['filter.cutoff'] = 18000;
  const resonance = describeChange('filter.reso', 0.1, 0.8, patch);
  assert.equal(resonance.caveat, null);
  assert.match(resonance.effect, /カットオフ付近.*強調/);
  assert.doesNotMatch(resonance.effect, /はっきり|ほとんど聴こえません/);
});

test('サブとノイズで音が出ないときは、共通の音量ノブへ案内する', () => {
  for (const id of ['oscA.sub', 'oscA.noise']) {
    const patch = patchWith({ 'oscA.level': 0, [id]: 1 });
    assert.match(describeChange(id, 0, 1, patch).caveat, /レベルが0%/);
    patch['oscA.level'] = 0.4;
    assert.equal(describeChange(id, 0, 1, patch).caveat, null);
  }
});

test('ハイパスでカットオフを上げると「下が削られて軽くなる」説明になり、見る場所はスペクトルの左側', () => {
  const d = describeChange('filter.cutoff', 300, 2000, patchWith({ 'filter.type': 'hp12', 'filter.cutoff': 2000 }));
  assert.match(d.effect, /低い成分/);
  assert.doesNotMatch(d.effect, /こも/);
  assert.match(d.watch, /左/);
});

test('ハイパスを18kHzまで上げると、ノイズを混ぜた音ではノイズの高い成分が残ると伝える', () => {
  const patch = patchWith({ 'filter.type': 'hp12', 'filter.cutoff': 18000, 'oscA.noise': 0.7 });
  const effect = () => describeChange('filter.cutoff', 2000, 18000, patch).effect;
  assert.match(effect(), /ノイズの高い成分が残ります/);
  assert.doesNotMatch(effect(), /ほとんど消え/);
  patch['oscA.noise'] = 0;
  assert.match(effect(), /音がほとんど消えます/);
  assert.doesNotMatch(effect(), /ノイズ/);
});

test('ハイパスでカットオフを下げると「低い成分が戻る」説明になる', () => {
  const d = describeChange('filter.cutoff', 2000, 300, patchWith({ 'filter.type': 'hp12', 'filter.cutoff': 300 }));
  assert.match(d.effect, /戻/);
  assert.doesNotMatch(d.effect, /こも/);
});

test('バンドパスのカットオフは「残す場所が移る」説明になり、見る場所はスペクトルの山', () => {
  const d = describeChange('filter.cutoff', 500, 2500, patchWith({ 'filter.type': 'bp12', 'filter.cutoff': 2500 }));
  assert.match(d.effect, /残す場所/);
  assert.match(d.watch, /山/);
});

test('バンドパスのレゾナンスを上げると「残す帯が細くなる」説明になる', () => {
  const d = describeChange('filter.reso', 0.1, 0.7, patchWith({ 'filter.type': 'bp12', 'filter.cutoff': 1200, 'filter.reso': 0.7 }));
  assert.match(d.effect, /細/);
});

// ---- いまの設定では効かないつまみ: 理由を添える（caveat）。効くときは付けない ----

test('ディケイ: サステインがほぼ100%のときは、変えても音が変わらない理由を添える', () => {
  const stuck = describeChange('ampEnv.decay', 0.3, 1.5, patchWith({ 'ampEnv.sustain': 1, 'ampEnv.decay': 1.5 }));
  assert.match(stuck.caveat, /サステイン/);
  const works = describeChange('ampEnv.decay', 0.3, 1.5, patchWith({ 'ampEnv.sustain': 0.3, 'ampEnv.decay': 1.5 }));
  assert.equal(works.caveat, null);
});

test('フィルター: 倍音の無い波形（サイン）のときは、効きにくい理由を添える', () => {
  const sine = patchWith({ 'oscA.wave': 'sine', 'filter.cutoff': 800 });
  assert.match(describeChange('filter.cutoff', 8000, 800, sine).caveat, /倍音/);
  assert.match(describeChange('filter.reso', 0.1, 0.6, sine).caveat, /倍音/);
  assert.match(describeChange('filter.type', 'lp12', 'hp12', sine).caveat, /倍音/);
  // ウェーブテーブルでも、位置が先頭（サイン）のままなら同じ
  const wtSine = patchWith({ 'oscA.wave': 'wt.basic', 'oscA.wtPos': 0, 'filter.cutoff': 800 });
  assert.match(describeChange('filter.cutoff', 8000, 800, wtSine).caveat, /倍音/);
  // ノコギリなら効くので付けない
  assert.equal(describeChange('filter.cutoff', 8000, 800, patchWith({ 'filter.cutoff': 800 })).caveat, null);
});

test('レゾナンス: カットオフが高いままのときは、聴こえにくい理由を添える', () => {
  const open = describeChange('filter.reso', 0.1, 0.7, patchWith({ 'filter.reso': 0.7 }));
  assert.match(open.caveat, /カットオフ/);
  const lowered = describeChange('filter.reso', 0.1, 0.7, patchWith({ 'filter.reso': 0.7, 'filter.cutoff': 1000 }));
  assert.equal(lowered.caveat, null);
});

test('WT位置: 波形がWTベーシックでないときは、音が変わらない理由を添える', () => {
  assert.match(describeChange('oscA.wtPos', 0, 0.6, patchWith({ 'oscA.wtPos': 0.6 })).caveat, /WTベーシック/);
  const wt = patchWith({ 'oscA.wave': 'wt.basic', 'oscA.wtPos': 0.6 });
  assert.equal(describeChange('oscA.wtPos', 0, 0.6, wt).caveat, null);
});

test('LFO1の速さ・波形・深さ: どのノブにもつながっていないときは、音が変わらない理由を添える', () => {
  const unwired = patchWith({ 'lfo1.rateHz': 8 });
  assert.match(describeChange('lfo1.rateHz', 2, 8, unwired).caveat, /つな/);
  assert.match(describeChange('lfo1.shape', 'sine', 'square', unwired).caveat, /つな/);
  assert.match(describeChange('mod1.amt', 0, 0.6, patchWith({ 'mod1.amt': 0.6 })).caveat, /つな/);
  const wired = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5, 'lfo1.rateHz': 8 });
  assert.equal(describeChange('lfo1.rateHz', 2, 8, wired).caveat, null);
  assert.equal(describeChange('mod1.amt', 0.2, 0.5, wired).caveat, null);
});

test('LFO1の速さ・波形: つながっていても深さが0%なら、音が変わらない理由を添える', () => {
  const zero = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0 });
  assert.match(describeChange('lfo1.rateHz', 2, 8, zero).caveat, /深さ/);
});

test('ディケイ: サステインが少しでも下がっていれば音は変わるので、理由を添えない（100%のときだけ）', () => {
  const almost = describeChange('ampEnv.decay', 0.3, 1.5, patchWith({ 'ampEnv.sustain': 0.95, 'ampEnv.decay': 1.5 }));
  assert.equal(almost.caveat, null);
});

test('LFO1をWT位置につないでいても、波形がWTベーシックでなければ音は揺れない理由を添える', () => {
  const saw = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.5, 'lfo1.rateHz': 8 });
  assert.match(describeChange('lfo1.rateHz', 2, 8, saw).caveat, /WTベーシック/);
  assert.match(describeChange('lfo1.shape', 'sine', 'square', saw).caveat, /WTベーシック/);
  assert.match(describeChange('mod1.amt', 0.2, 0.5, saw).caveat, /WTベーシック/);
  const wt = patchWith({ 'oscA.wave': 'wt.basic', 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.5, 'lfo1.rateHz': 8 });
  assert.equal(describeChange('lfo1.rateHz', 2, 8, wt).caveat, null);
});

test('フィルター: WT位置が先頭（サイン）でも、LFOがWT位置を揺らしていれば倍音が出るので、理由を添えない', () => {
  const moving = patchWith({
    'oscA.wave': 'wt.basic', 'oscA.wtPos': 0, 'filter.cutoff': 800,
    'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.6,
  });
  assert.equal(describeChange('filter.cutoff', 8000, 800, moving).caveat, null);
});

test('フィルター: 倍音の無い波形では、変わるのは音色ではなく音量だと伝える（ハイパスで上げると音が消えていくため）', () => {
  const sineHp = patchWith({ 'oscA.wave': 'sine', 'filter.type': 'hp12', 'filter.cutoff': 8000 });
  const d = describeChange('filter.cutoff', 300, 8000, sineHp);
  assert.match(d.caveat, /倍音/);
  assert.match(d.caveat, /音量/);
});

// ---- つなぎ先の呼び名（画面でクリックするノブの名前と、説明の言葉をそろえる） ----

test('つなぎ先の呼び名: 画面でクリックするノブの名前を先に出し、揺れるものの名前が違うときは添える', () => {
  assert.equal(describeDestName('oscA.pitch'), 'ファイン（ピッチ）');
  assert.equal(describeDestName('oscA.level'), 'レベル（OSC音量）');
  assert.equal(describeDestName('filter.cutoff'), 'カットオフ');
  assert.equal(describeDestName('oscA.wtPos'), 'WT位置');
});

test('つなぎ先の呼び名: 未知の行き先は、IDをそのまま返す（画面に undefined を出さない）', () => {
  assert.equal(describeDestName('nope.dest'), 'nope.dest');
});

test('配線の説明は、画面と同じ「つなぐ」という言葉を使う（割当・配線・変調先とは書かない）', () => {
  const patch = Object.assign(defaultPatch(), { 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5 });
  const texts = [
    describeChange('mod1.dst', 'none', 'filter.cutoff', patch),
    describeChange('mod1.dst', 'filter.cutoff', 'none', patch),
    describeChange('mod1.amt', 0.2, 0.5, patch),
    describeChange('mod1.src', 'lfo1', 'none', patch),
    describeChange('mod1.src', 'none', 'lfo1', patch),
  ].map((d) => d.action + d.effect + d.watch).join(' / ');
  assert.doesNotMatch(texts, /割当|配線|変調/);
});

// ---- 読み上げ用に文をつなぐ ----

test('文をつなぐ: 文末の「。」が二重にならない', () => {
  assert.equal(joinSentences('できました', '音が小さくなりました。', 'つぎ: 弾こう'), 'できました。音が小さくなりました。つぎ: 弾こう。');
});

test('文をつなぐ: 空の部分（null・空文字）は飛ばす', () => {
  assert.equal(joinSentences('クエストクリア', null, '', undefined, '持ち帰る一言。'), 'クエストクリア。持ち帰る一言。');
});

test('文をつなぐ: 「！」「？」で終わる文には「。」を足さない', () => {
  assert.equal(joinSentences('クリア！', 'つぎへ進みますか？'), 'クリア！つぎへ進みますか？');
});

test('文をつなぐ: 何も無ければ空文字を返す', () => {
  assert.equal(joinSentences(null, ''), '');
});

test('深さを0%にしたときは「揺れ幅が小さくなる」ではなく「揺れが止まる」と伝える', () => {
  const patch = Object.assign(defaultPatch(), { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0 });
  const d = describeChange('mod1.amt', 0.4, 0, patch);
  assert.match(d.effect, /止まります/);
  assert.doesNotMatch(d.effect, /小さくなります/);
});

// ---- ウェーブテーブルが4種類になっても、説明が実際の音と食い違わない（2026-11-29・段階1） ----

const NEW_TABLES = ['wt.pulse', 'wt.harm', 'wt.vowel'];

test('WT位置: どのウェーブテーブルでも効くので、理由を添えない', () => {
  for (const wave of NEW_TABLES) {
    const p = patchWith({ 'oscA.wave': wave, 'oscA.wtPos': 0.6 });
    assert.equal(describeChange('oscA.wtPos', 0, 0.6, p).caveat, null, wave);
  }
});

test('WT位置: 基本波形のときの理由は「ウェーブテーブルではない」と伝える（ベーシックだけが効くとは言わない）', () => {
  const caveat = describeChange('oscA.wtPos', 0, 0.6, patchWith({ 'oscA.wtPos': 0.6 })).caveat;
  assert.match(caveat, /ウェーブテーブルではない/);
  assert.doesNotMatch(caveat, /「WTベーシック」ではない/);
});

test('LFO1をWT位置につないだとき: どのウェーブテーブルでも揺れるので、理由を添えない', () => {
  for (const wave of NEW_TABLES) {
    const p = patchWith({ 'oscA.wave': wave, 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.5, 'lfo1.rateHz': 8 });
    assert.equal(describeChange('lfo1.rateHz', 2, 8, p).caveat, null, wave);
    assert.equal(describeChange('lfo1.shape', 'sine', 'square', p).caveat, null, wave);
    assert.equal(describeChange('mod1.amt', 0.2, 0.5, p).caveat, null, wave);
  }
  // 基本波形のままなら揺れない。理由は「ウェーブテーブルではない」
  const saw = patchWith({ 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.5 });
  assert.match(describeChange('mod1.amt', 0.2, 0.5, saw).caveat, /ウェーブテーブルではない/);
});

test('波形をどのウェーブテーブルにしても、WT位置ノブへ誘導される', () => {
  for (const wave of NEW_TABLES) {
    const d = describeChange('oscA.wave', 'saw', wave, patchWith({ 'oscA.wave': wave }));
    assert.match(d.effect + d.watch, /WT位置/, wave);
  }
});

test('WT位置の説明は、選んでいるテーブルで「何の間を動くか」を言う', () => {
  const effect = (wave) => describeChange('oscA.wtPos', 0, 0.6, patchWith({ 'oscA.wave': wave, 'oscA.wtPos': 0.6 })).effect;
  assert.match(effect('wt.basic'), /サイン→三角→ノコギリ→矩形/);
  assert.match(effect('wt.pulse'), /パルスの幅/);
  assert.doesNotMatch(effect('wt.pulse'), /サイン→三角/);
  assert.match(effect('wt.harm'), /倍音1本→8本/);
  assert.match(effect('wt.vowel'), /い→え→あ→お→う/);
});

test('フィルター: 倍音の表の先頭（倍音1本＝サイン）は、倍音の無い素材として理由を添える', () => {
  const first = patchWith({ 'oscA.wave': 'wt.harm', 'oscA.wtPos': 0, 'filter.cutoff': 800 });
  assert.match(describeChange('filter.cutoff', 8000, 800, first).caveat, /倍音/);
  // 少し進めば2本目の倍音が入るので、付けない（ベーシックの「10%未満」をそのまま当てはめない）
  const second = patchWith({ 'oscA.wave': 'wt.harm', 'oscA.wtPos': 0.05, 'filter.cutoff': 800 });
  assert.equal(describeChange('filter.cutoff', 8000, 800, second).caveat, null);
});

test('フィルター: パルスと母音の表は、先頭でも倍音が多いので理由を添えない', () => {
  for (const wave of ['wt.pulse', 'wt.vowel']) {
    const p = patchWith({ 'oscA.wave': wave, 'oscA.wtPos': 0, 'filter.cutoff': 800 });
    assert.equal(describeChange('filter.cutoff', 8000, 800, p).caveat, null, wave);
    assert.equal(describeChange('filter.reso', 0.1, 0.6, p).caveat, null, wave);
  }
});

test('フィルター: ベーシックの境目は、以前と同じ WT位置10%（10%未満は倍音の無い素材）', () => {
  const at = (pos) => describeChange('filter.cutoff', 8000, 800, patchWith({ 'oscA.wave': 'wt.basic', 'oscA.wtPos': pos, 'filter.cutoff': 800 })).caveat;
  assert.match(at(0.099), /倍音/);
  assert.equal(at(0.1), null);
  assert.equal(at(0.2), null);
});

test('ENV2が効かない理由は同じ元の2本とも見て決める', () => {
  const p = defaultPatch();
  const reason = () => describeChange('env2.attack', 0.01, 0.1, p).caveat;
  assert.match(reason(), /ENV2.*つながっていない/);
  Object.assign(p, { 'mod4.src': 'env2', 'mod4.dst': 'filter.cutoff' });
  assert.match(reason(), /深さが0%/);
  p['mod4.amt'] = -0.5;
  assert.equal(reason(), null);
  assert.match(describeChange('mod4.amt', 0, -0.5, p).effect, /下が/);
});
