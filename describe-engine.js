// Synth Anatomy — 「今なにが起きた？」説明パネルの文生成（純粋ロジック）。
// content-params.js と wavetables.js（ウェーブテーブルかどうか・倍音の量）を参照する。
// content-params.js の PARAMS は純粋データ制約があるため、
// 文脈依存の動的な文生成（関数）はこのファイルに分離している。
// 「全paramIdにdescribeが存在する」ことはテストで強制される。
//
// describeChange() は3要素を返す:
//   action  何をしたか   「カットオフを 8.2kHz → 3.1kHz に下げました」
//   effect  音はどうなる 「高い倍音が削られて音がこもります」
//   watch   どこを見るか 「FILTER出口のスペクトルの右側が沈むのに注目」
//   caveat  いまの設定では、そのつまみを動かしても音がほとんど変わらないときの理由（効くときは null）

// パッチ内に指定の変調配線があるか（文脈分岐用）
function describeHasRoute(patch, src, dst) {
  for (const slot of MOD_SLOTS[src]) {
    if (patch[slot + '.src'] === src && patch[slot + '.dst'] === dst && patch[slot + '.amt']) return true;
  }
  return false;
}

// paramId → (prev, next, patch) => { effect, watch } の関数表
var DESCRIBE = {
  'oscA.wave': (prev, next) => {
    const def = paramById('oscA.wave');
    const opt = def.values.find((o) => o.v === next);
    const base = opt ? opt.short + '。' : '';
    if (wtIsTable(next)) {
      return {
        effect: base + 'WT位置ノブを回すと、フィルターを使わずに波形そのものが連続変化します',
        watch: 'WT位置ノブを回しながらOSC出口の波形を見てみよう',
      };
    }
    return { effect: base + '倍音の構成が変わり、音色の素材が入れ替わります', watch: 'OSC出口のスペクトルの倍音の並びに注目' };
  },
  // 何の間を動くかは、選んでいるテーブルで決まる（wavetables.js の morph）
  'oscA.wtPos': (prev, next, patch) => {
    const wave = patch && patch['oscA.wave'];
    const path = wtIsTable(wave) ? WAVETABLES[wave].morph : 'テーブルに並んだ波形';
    return {
      effect: path + 'の間を連続移動。「削る」のではなく波形自体が変わるのがウェーブテーブルの本質です',
      watch: 'OSC出口の波形の形が滑らかに変わるのに注目',
    };
  },
  'oscA.octave': (prev, next) => ({
    effect: next > prev ? '音がオクターブ単位で高くなります' : '音がオクターブ単位で低くなります。-1〜-2はベースの定番',
    watch: 'OSC出口のスペクトルで、音の高さを示す山が移動するのに注目',
  }),
  'oscA.semi': () => ({
    effect: '音の高さが半音単位で移動します。演奏するキーに合わせる調整にも使います',
    watch: 'OSC出口のスペクトルで、音の高さを示す山が移動するのに注目',
  }),
  // ファインを動かすとサブも同じだけ動き、主波形との1オクターブの間隔を保つ。
  'oscA.fine': (prev, next) => ({
    effect: Math.abs(next) > 30
      ? '音の高さが、半音の3分の1以上ずれました。ほかの楽器と合わせると、音痴に聴こえ始める幅です'
      : '音の高さが、ごくわずかに変わります（100セントで半音1つぶん）。ほかの楽器と高さをぴったり合わせる微調整に使います',
    watch: 'OSC出口の波形の、山と山の間隔がわずかに変わるのに注目',
  }),
  'oscA.level': (prev, next) => ({
    effect: next > prev ? 'オシレーターの音量が上がります' : 'オシレーターの音量が下がります',
    watch: 'OSC出口の波形の振幅（縦の大きさ）に注目',
  }),
  'oscA.sub': (prev, next) => ({
    effect: next > prev ? '1オクターブ低いサイン波が重なり、低音が目立ちます' : '1オクターブ低いサイン波が小さくなります',
    watch: 'OSC出口のスペクトルで、元の音の半分の周波数にある山を見てみよう',
  }),
  'oscA.noise': (prev, next) => ({
    effect: next > prev ? '元の音に「サー」という音が混ざります' : '「サー」という音が弱まり、元の音が聴き取りやすくなります',
    watch: 'OSC出口のスペクトルで、いろいろな高さの成分が一緒に増減する様子を見てみよう',
  }),
  'oscA.unison': (prev, next, patch) => ({
    effect: !patch['oscA.detune'] ? '声数を変えても、主波形は1声のときと同じ響きです'
      : next === 1 ? '主波形が1声に戻り、ユニゾンによるうなりが消えます'
      : `主波形を${next}声で鳴らします。同じ鍵盤を長く押して、音が強まったり弱まったりする様子を聴いてみよう`,
    watch: '同じ鍵盤を押したまま、OSC出口の波形の大きさを見てみよう',
  }),
  'oscA.detune': (prev, next, patch) => ({
    effect: !(patch['oscA.unison'] > 1) ? '鍵盤を弾くと、元の高さの主波形が1声だけ鳴ります'
      : next === 0 ? '各声の高さがそろい、1声のときと同じ響きに戻ります'
      : prev === 0 ? '少しずつ高さの違う声が重なり、伸ばした音にうなりが生まれます'
      : next > prev ? '各声の音の高さが離れます。同じ鍵盤を長く押すと、うなりが速くなります'
        : '各声の音の高さが近づき、同じ鍵盤を押したときのうなりがゆっくりになります',
    watch: '同じ鍵盤を押したまま、OSC出口の波形の大きさを見てみよう',
  }),

  'oscB.wave': (prev, next) => ({
    effect: 'OSC Bが' + fmtValue('oscB.wave', next) + 'で鳴ります。波形を選び直すと、重ねた音の響きが変わります',
    watch: 'OSC出口のスペクトルで、倍音の並びを比べてみよう',
  }),
  'oscB.semi': (prev, next) => ({
    effect: next === 0 ? 'OSC Bが弾いた鍵盤と同じ高さで鳴ります'
      : `OSC Bが弾いた鍵盤より${Math.abs(next)}半音${next > 0 ? '上' : '下'}で鳴ります。OSC Aの高さはそのままです`,
    watch: '同じ鍵盤で聴き比べて、どちらの音が動いたか確かめてみよう',
  }),
  'oscB.level': (prev, next, patch) => {
    let effect = 'OSC AとBが今の割合で混ざります';
    if (patch['oscA.level'] === 0) {
      effect = next === 0 ? 'AとBのレベルが両方とも0%なので、鍵盤を弾いても音は出ません'
        : '今はOSC Bだけが鳴ります。鍵盤を押して、Bの音の大きさを聴き比べてみよう';
    } else if (next === 0) {
      effect = 'OSC Bの音が消え、Aだけが鳴ります';
    } else if (next > prev) {
      effect = 'Bを混ぜる割合が増え、そのぶんAの割合が下がります';
    } else if (next < prev) {
      effect = 'Bを混ぜる割合が減り、そのぶんAの割合が上がります';
    }
    return { effect, watch: 'OSC出口で、フィルターに入る前の波形を見てみよう' };
  },

  'filter.type': (prev, next) => {
    const def = paramById('filter.type');
    const opt = def.values.find((o) => o.v === next);
    return {
      effect: (opt ? opt.short + '。' : '') + '削る場所が変わると同じカットオフでも音の性格が一変します',
      watch: 'FILTER出口のスペクトルのどちら側が削られるかに注目',
    };
  },
  'filter.cutoff': (prev, next, patch) => {
    const wah = describeHasRoute(patch, 'lfo1', 'filter.cutoff')
      ? 'LFOがカットオフを揺らしているので、ワウの揺れの中心も一緒に動きます。' : '';
    // 削られる側はフィルターの種類で変わる（ローパス=上、ハイパス=下、バンドパス=上下の両方）。
    // ローパスの説明のままだと、ハイパスで鳴っている音と説明が逆になる
    if (patch['filter.type'] === 'hp12') {
      return next > prev
        ? {
          effect: (patch['oscA.noise'] > 0
            ? '低い成分が削られ、ノイズの高い成分が残ります。'
            : '低い成分が下から削られて、音が軽く薄くなります。上げきると、音がほとんど消えます。') + wah,
          watch: 'FILTER出口のスペクトルの左側（低域）が沈むのに注目',
        }
        : {
          effect: '削られていた低い成分が戻り、音に土台が戻ります。' + wah,
          watch: 'FILTER出口のスペクトルの左側が立ち上がるのに注目',
        };
    }
    if (patch['filter.type'] === 'bp12') {
      return {
        effect: (next > prev
          ? '残す場所が高いほうへ移り、細く鼻にかかった音になります。'
          : '残す場所が低いほうへ移り、細くこもった音になります。') + wah,
        watch: 'FILTER出口のスペクトルの山が左右に動くのに注目',
      };
    }
    if (next < prev) {
      return {
        effect: (patch['oscA.noise'] > 0
          ? 'カットオフより高い成分が削られ、ノイズの「サー」という音もこもります。'
          : '高い倍音が削られて、音がこもって丸くなります。') + wah,
        watch: 'FILTER出口のスペクトルの右側（高域）が沈むのに注目',
      };
    }
    return {
      effect: (patch['oscA.noise'] > 0
        ? 'カットオフが上がり、ノイズの高い成分も通るようになります。'
        : '削られていた倍音が戻り、音が明るく開きます。') + wah,
      watch: 'FILTER出口のスペクトルの右側が立ち上がるのに注目',
    };
  },
  'filter.reso': (prev, next, patch) => {
    // バンドパスのレゾナンスは「持ち上げる」のではなく、残す帯の幅を決める
    if (patch['filter.type'] === 'bp12') {
      return next > prev
        ? { effect: '残す帯が細くなり、カットオフの高さだけが鳴る、細く鋭い音になります', watch: 'FILTER出口のスペクトルの山が細くなるのに注目' }
        : { effect: '残す帯が広がり、元の音に近い鳴りへ戻ります', watch: 'FILTER出口のスペクトルの山が広がるのに注目' };
    }
    if (patch['oscA.noise'] > 0) {
      return {
        effect: next > prev
          ? 'カットオフ付近の成分が強調されます。元の波形の倍音がない高さでも、ノイズの成分にレゾナンスが効きます'
          : 'カットオフ付近の強調が弱まり、ノイズの山も低くなります',
        watch: 'FILTER出口のスペクトルで、カットオフ付近の山を見てみよう',
      };
    }
    if (next > prev) {
      const low = patch['filter.cutoff'] < 800
        ? 'カットオフが低いので「ミョン」というクセ・うなりがはっきり出ます。' : '';
      return {
        effect: 'カットオフ付近の倍音が持ち上がり、クセのある鳴りになります。' + low + '上げすぎると自己発振気味の「ピー」が乗るので注意',
        watch: 'FILTER出口のスペクトルでカットオフの位置にできる「山」に注目',
      };
    }
    return { effect: 'カットオフ付近の強調が減り、おとなしい素直な鳴りに戻ります', watch: 'スペクトルの山が平らになるのに注目' };
  },

  'ampEnv.attack': (prev, next) => ({
    effect: next > prev
      ? '立ち上がりがゆっくりになり、ふわっと現れる音に（パッド向き）'
      : '立ち上がりが鋭くなり、弾いた瞬間に鳴る音に（プラック・ベース向き）',
    watch: '鍵盤を押した瞬間、AMP出口の波形が育つ速さに注目',
  }),
  'ampEnv.decay': () => ({
    effect: '最大音量からサステインの音量へ落ち着くまでの時間が変わります',
    watch: '鍵盤を押しっぱなしにして、音量が落ち着くまでの時間に注目',
  }),
  'ampEnv.sustain': (prev, next) => {
    if (next <= 0.05) {
      return {
        effect: 'サステイン0は「押さえ続けても音が残らない」減衰音。これがプラックの土台です',
        watch: '鍵盤を押しっぱなしにしても音が消えていくのを確認',
      };
    }
    return { effect: '鍵盤を押さえている間キープされる音量が変わります', watch: '押しっぱなしにしたときの音量に注目' };
  },
  'ampEnv.release': (prev, next) => ({
    effect: next > prev ? '鍵盤を離したあとの余韻が長くなります' : '鍵盤を離すとすぐ音が止まるようになります',
    watch: '鍵盤を離した後の音の消え方に注目',
  }),

  'env2.attack': () => ({ effect: '鍵盤を押してから、つないだノブが最も大きく動くまでの時間が変わります', watch: 'ENV2の曲線の立ち上がりに注目' }),
  'env2.decay': () => ({ effect: '動きが最大になってからサステインの位置に近づく速さが変わります', watch: 'ENV2の曲線が山を過ぎて下がる部分に注目' }),
  'env2.sustain': () => ({ effect: '鍵盤を押さえている間、つないだノブが落ち着く位置が変わります', watch: '鍵盤を押し続けて青いリングの点に注目' }),
  'env2.release': () => ({ effect: '鍵盤を離してからノブが元の位置に戻る速さが変わります', watch: '鍵盤を離した後の青いリングの点に注目' }),

  'lfo1.shape': (prev, next) => {
    const def = paramById('lfo1.shape');
    const opt = def.values.find((o) => o.v === next);
    return {
      effect: (opt ? opt.short + '。' : '') + '揺れの「形」が変わります',
      watch: 'モジュレーション線の脈打ち方と音の揺れ方が同じ形になるのに注目',
    };
  },
  'lfo1.rateHz': (prev, next) => ({
    effect: next > prev ? '揺れが速くなります。20Hz近くまで上げると揺れではなく「音色」に聴こえ始めます' : '揺れがゆっくりになります',
    watch: '線の脈動テンポが音の揺れと一致しているのに注目',
  }),

  // 言葉は、画面のボタン「LFO1をノブにつなぐ」に合わせて「つなぐ」で統一する（割当・配線・変調先とは書かない）
  'mod1.src': (prev, next) => (next === 'none'
    ? { effect: 'LFO1 のつなぎを外しました。このつなぎの揺れが止まります', watch: '揺れを運ぶ線（〜▶）が消えるのを確認' }
    : { effect: 'LFO1 をつなぎました。「深さ」を上げると、揺れが現れます', watch: 'LFO1 から伸びる線（〜▶）に注目' }),
  'mod1.dst': (prev, next) => {
    const dest = MOD_DESTS.find((d) => d.id === next);
    return (next === 'none' || !dest)
      ? { effect: 'LFO1 のつなぎを外しました。このつなぎの揺れが止まります', watch: '揺れを運ぶ線（〜▶）が消えるのを確認' }
      : { effect: dest.name + 'が自動で揺れるようになります。手で回す代わりにLFOが回してくれるイメージ', watch: 'つないだノブの外周のリング（揺れの範囲）に注目' };
  },
  'mod1.amt': (prev, next) => (next === 0
    // 深さ0%は、つないでいないのと同じ（エンジンも配線なしとして扱う）。「小さくなる」ではなく「止まる」と伝える
    ? { effect: '深さが0%になり、このつなぎの揺れが止まります', watch: 'つないだノブの外周のリングが消えるのを確認' }
    : {
      effect: (Math.abs(next) > Math.abs(prev) ? '揺れ幅が大きくなります。' : '揺れ幅が小さくなります。')
        + (next < 0 ? 'マイナスなので逆方向に揺れます' : ''),
      watch: 'つないだノブの外周のリングの幅が変わるのに注目',
    }),

  'master.gain': (prev, next) => ({
    effect: next > prev ? '全体の音量が上がります。耳に優しい音量で' : '全体の音量が下がります',
    watch: 'OUTの出力メーターに注目',
  }),
};

// つなぎ先の呼び名。画面でクリックするノブの名前を先に出し、揺れるものの名前が違うときは添える
// （ピッチ専用のノブは無く「ファイン」をクリックしてつなぐので、「ピッチ」だけでは画面のどれか分からない）
for (const slot of MOD_SLOTS.lfo1) {
  for (const field of ['src', 'dst', 'amt']) DESCRIBE[slot + '.' + field] = DESCRIBE['mod1.' + field];
}
for (const slot of MOD_SLOTS.env2) {
  for (const field of ['src', 'dst']) {
    DESCRIBE[slot + '.' + field] = (prev, next) => ({
      effect: next === 'none' ? 'ENV2のつなぎを外しました' : '鍵盤を押すと、ENV2の曲線に沿ってつないだノブが動きます',
      watch: 'ENV2とノブを結ぶ青い線に注目',
    });
  }
  DESCRIBE[slot + '.amt'] = (prev, next) => ({
    effect: next === 0 ? '深さが0%なので、このつなぎでは音が変わりません'
      : '鍵盤を押すとノブの値が' + (next > 0 ? '上がります' : '下がります') + '。鍵盤を離すと元の位置へ戻ります',
    watch: 'つないだノブの青いリングに注目',
  });
}

function describeDestName(destId) {
  const dest = MOD_DESTS.find((d) => d.id === destId);
  if (!dest) return String(destId);
  const knob = paramById(dest.knob);
  return knob && knob.name !== dest.name ? `${knob.name}（${dest.name}）` : dest.name;
}

// LFO1がWT位置を実際に揺らしているか（つながっていて、深さが0でない）
function describeWtMoving(patch) {
  return resolveModRoutes(patch).some((route) => route.dst === 'oscA.wtPos');
}

// 「倍音がほとんど無い」とみなす境目。ベーシックのWT位置がこの値のときの倍音の量（wtHarmonicRatio）より
// 少なければ、倍音の無い素材として扱う。ベーシックでは、以前と同じ「WT位置10%未満」になる。
// ほかのテーブルは、テーブルの中身で決まる（倍音の表は先頭のごく近くだけ。パルス・母音の表は当てはまらない）
var DESCRIBE_THIN_BASIC_POS = 0.1;

// 倍音がほとんど無い素材か（サイン、またはウェーブテーブルのうちサインに近い位置）。
// LFOが位置を揺らしていれば、揺れた先で倍音が出るので当てはまらない
function describeNoHighHarmonics(patch) {
  if (patch['oscA.noise'] > 0) return false;
  const wave = patch['oscA.wave'];
  if (wtIsTable(wave) && describeWtMoving(patch)) return false;
  return wtHarmonicRatio(wave, patch['oscA.wtPos']) < wtHarmonicRatio('wt.basic', DESCRIBE_THIN_BASIC_POS);
}

// Bが鳴るときのフィルターの聴きどころ。Aに倍音・ノイズや、ピッチ・レベルを揺らす線があれば限定しない。
function describeMixTones(patch) {
  if (patch['oscB.wave'] !== 'sine') return '';
  if (patch['oscA.level'] === 0) return '今はBのサイン波だけです。フィルターを通ると、その音の大きさがどう変わるか聴いてみよう';
  if (!describeNoHighHarmonics(patch) || resolveModRoutes(patch).some((r) => r.dst === 'oscA.pitch' || r.dst === 'oscA.level')) return '';
  return patch['oscA.sub'] > 0
    ? '今はAとBの基音に、サブの低い音も重なっています。どの高さの音が強く聞こえるか比べてみよう'
    : '今はAとBの基音が中心です。それぞれの高さの音がどれくらい強く聞こえるか比べてみよう';
}

// 主波形がサインに近く、サブだけを重ねた音。弾く高さはパッチから分からないので、
// 聴こえ方は現在のHz値で決めつけず、2つの音に対するカットオフの位置で説明する。
function describeSubFilter(id, patch) {
  const type = patch['filter.type'];
  let effect;
  if (id === 'filter.reso') {
    effect = type === 'bp12'
      ? 'レゾナンスを上げると、カットオフに近い音だけが通りやすくなります'
      : 'レゾナンスで強まるのは、カットオフに近い成分です。元の音とサブのどちらからも離れていれば、変化はわずかです';
  } else if (type === 'hp12') {
    effect = 'カットオフがサブの高さに近いと、レゾナンスで低音が強まることもあります。さらに上げるとサブ、元の音の順に弱まります';
  } else if (type === 'bp12') {
    effect = 'カットオフを元の音かサブの高さに合わせると、その近くの音が残ります。どちらからも離れると音は小さくなります';
  } else {
    effect = 'カットオフが元の音より十分高いと、サブを重ねても変化はわずかです。元の音の近くではレゾナンスで強まることもあります。さらに下げると元の音、サブの順に弱まります';
  }
  return { effect, watch: 'FILTER出口のスペクトルで、元の音とサブの山の高さを比べてみよう' };
}

// 倍音の無い音にフィルターをかけても、音色（倍音のバランス）は変わらない。変わるのは音量で、
// ローパスなら音の高さより下まで下げたとき、ハイパスなら音の高さより上まで上げたときに、音そのものが小さくなる
var DESCRIBE_NO_HARMONICS = '今の波形は倍音がほとんど無いので、フィルターを動かしても音色はあまり変わらず、変わるのは主に音量です。ノコギリや矩形にすると違いがはっきりします';
var DESCRIBE_LFO_WT_OFF = 'LFO1 は WT位置につながっていますが、波形がウェーブテーブルではないので、音は揺れません。波形を「WTベーシック」などにすると効きます';

// いまの設定では、そのつまみを動かしても音がほとんど変わらないとき、その理由を返す（効くときは null）。
// 「回したのに何も変わらない」は初心者がいちばん迷う場面なので、黙って流さず理由を伝える。
// patch は変更後のパッチ。
// 境目（サステイン99%以上・カットオフ8kHz超・ベーシックのWT位置10%未満にあたる倍音の量）は、test/quests-content.test.mjs の
// 「聴こえる状態か」の点検（70%超・6kHz超・15%未満にあたる量）と、わざと変えてある。ここは「変わりません」と言い切るので、
// 確実にそう言えるときだけ出す。点検は、教える手順がはっきり聴こえるかを見るので、怪しい範囲も問題にする
// （docs/design.md「この音源で本当に起きること」の表）。そろえようとして片方を動かさないこと
function describeCaveat(id, patch) {
  const [block, field] = id.split('.');
  if (block === 'oscA' && field !== 'level' && patch['oscA.level'] === 0 && patch['oscB.level'] > 0) {
    return '今はOSC Bだけが鳴っています。Aの変化を聴くにはOSC Aのレベルを上げてみよう';
  }
  const source = MOD_SOURCE[block] || (MOD_SLOTS[block] && block);
  if (source && (MOD_SLOTS[block] || field === 'amt')) {
    const name = source.toUpperCase();
    const routes = modConnections(patch).filter((r) => r.src === source && (!MOD_SOURCE[block] || r.slot === block));
    if (!routes.length) return name + ' が' + (MOD_SOURCE[block] ? 'この枠でノブに' : 'どのノブにも')
      + 'つながっていないので、音は変わりません。「' + name + 'をノブにつなぐ」でつなぐと効きます';
    const active = routes.filter((r) => r.amt);
    if (!active.length) return name + ' はつながっていますが、深さが0%なので音は揺れません。「深さ」を上げると効きます';
    if (active.every((r) => r.dst === 'oscA.wtPos') && !wtIsTable(patch['oscA.wave'])) return DESCRIBE_LFO_WT_OFF.replace('LFO1', name);
    if (id === 'env2.decay' && patch['env2.sustain'] === 1) return 'サステインが100%なので、ディケイを変えても音は変わりません';
  }
  switch (id) {
    case 'oscB.wave':
    case 'oscB.semi':
      return patch['oscB.level'] === 0 ? 'OSC Bのレベルが0%なので、今はBの音が聴こえません。Bのレベルを上げてみよう' : null;
    case 'oscA.unison':
      if (patch['oscA.level'] === 0) return 'OSC Aのレベルを上げて音を鳴らしてみよう';
      if (patch['oscA.detune']) return null;
      return patch['oscA.unison'] > 1 ? 'デチューンが0セントなので、1声のときと同じ響きです。少し上げて聴き比べてみよう'
        : '今は1声でデチューンは0セントです。うなりを聴くには、2声以上にしてデチューンを少し上げてみよう';
    case 'oscA.detune':
      if (patch['oscA.level'] === 0) return 'OSC Aのレベルを上げて音を鳴らしてみよう';
      return !(patch['oscA.unison'] > 1) ? '今は1声なので、デチューンを回しても音は変わりません。ユニゾンを2声以上にすると違いを聴けます' : null;
    case 'ampEnv.decay':
      // 「変わらない」と言えるのは100%のときだけ（95%でも、下がり方は少し変わる）
      return patch['ampEnv.sustain'] >= 0.99
        ? '今はサステインが100%なので、ディケイを変えても音は変わりません（下がっていく先が無いため）。サステインを下げると効きます'
        : null;
    case 'filter.cutoff':
    case 'filter.type':
      return describeNoHighHarmonics(patch) ? DESCRIBE_NO_HARMONICS : null;
    case 'filter.reso':
      if (describeNoHighHarmonics(patch)) return DESCRIBE_NO_HARMONICS;
      return !patch['oscA.noise'] && patch['filter.type'] === 'lp12' && patch['filter.cutoff'] > 8000
        ? 'カットオフが高い位置にあるので、レゾナンスの変化はほとんど聴こえません。カットオフを下げてから試すと、クセがはっきりします'
        : null;
    case 'oscA.wtPos':
      // WT位置が効くのは、波形がウェーブテーブル（WT〜）のときだけ
      return !wtIsTable(patch['oscA.wave'])
        ? '今の波形はウェーブテーブルではないので、WT位置を回しても音は変わりません。波形を「WTベーシック」などにすると効きます'
        : null;
    case 'oscA.sub':
    case 'oscA.noise':
      return patch['oscA.level'] === 0
        ? 'OSC Aのレベルが0%なので、Aの音は出ません。Aのレベルを上げて鳴らしてみよう'
        : null;
    default:
      return null;
  }
}

// 変更1件の説明文を生成する（説明パネルの駆動源）
function describeChange(id, prev, next, patch) {
  const p = paramById(id);
  if (!p) return null;
  const name = p.block === 'oscB' || (p.block === 'oscA' && patch['oscB.level'] > 0)
    ? (p.block === 'oscB' ? 'OSC B' : 'OSC A') + 'の' + p.name : p.name;
  let action;
  if (p.type === 'enum' || p.type === 'bool') {
    action = name + 'を ' + fmtValue(id, prev) + ' から ' + fmtValue(id, next) + ' に変更しました';
  } else {
    const dir = next > prev ? '上げました' : next < prev ? '下げました' : '設定しました';
    action = name + 'を ' + fmtValue(id, prev) + ' → ' + fmtValue(id, next) + ' に' + dir;
  }
  if (p.block === 'filter' && patch['oscB.level'] > 0) {
    const type = patch['filter.type'];
    const effect = id === 'filter.reso'
      ? (type === 'bp12' ? 'レゾナンスを上げると、通る音の範囲が狭くなります' : 'カットオフに近い音の成分が、レゾナンスを上げるほど強調されます')
      : { lp12: 'カットオフより高い成分が削られます', hp12: 'カットオフより低い成分が削られます', bp12: 'カットオフに近い高さの成分が残ります' }[type];
    const tones = describeMixTones(patch);
    const watch = patch['oscA.level'] === 0 || tones ? 'OSC出口とFILTER出口で、同じ位置にある山の高さを比べてみよう'
      : 'OSC出口とFILTER出口を比べて、AとBを混ぜた音のどの成分が変わったか見てみよう';
    return { action, effect: tones ? effect + '。' + tones : effect, watch, caveat: null };
  }
  if (p.block === 'filter' && patch['oscA.sub'] > 0 && describeNoHighHarmonics(patch)) {
    return { action, ...describeSubFilter(id, patch), caveat: null };
  }
  const fn = DESCRIBE[id];
  const detail = fn ? fn(prev, next, patch) : { effect: p.short, watch: '音の変化を聴き比べてみよう' };
  return { action, effect: detail.effect, watch: detail.watch, caveat: describeCaveat(id, patch) };
}

// 読み上げ用に、文をつなぐ。空の部分は飛ばし、文末の「。」が二重にならないようにする
// （説明文は「。」で終わるものと終わらないものが混ざっていて、そのままつなぐと「。。」と読まれる）
function joinSentences(...parts) {
  return parts
    .map((p) => (p === null || p === undefined ? '' : String(p).trim().replace(/。+$/, '')))
    .filter(Boolean)
    .map((p) => (/[！？!?]$/.test(p) ? p : p + '。'))
    .join('');
}
