// Synth Anatomy — 音作りチャレンジ（診断チャレンジ）の宣言的データ。純粋データのみ（テストで強制）。
//
// 構造:
//   init      既定パッチとの差分（挑戦開始時に適用される）
//   target    init との差分（完成形。「お手本を聴く」はこのパッチで試聴し、「答え合わせ」の基準にもなる）
//   audition  試聴フレーズ {notes: MIDIノート番号列, dur: 1音の長さ秒}
//   approach  ヒント段階1。抽象的な「聴きどころ」の一言。ブロック名は明かさない
//   blockHints ヒント段階3。targetに関わる各ブロックの具体的な操作方針（{block: 文言}）。
//              対象はrecipeTargetBlocks(target)で機械的に求まるため、ここには
//              その全ブロックぶんのヒントを過不足なく用意する（test/content.test.mjsが検証）
//   insight   完成後に表示する、その音の核心となる因果関係の一言
//   tol       （任意）答え合わせの許容誤差の上書き。半音1個のズレ（正規化1/24≒0.042）を
//             区別したい課題などで、既定のRECIPE_DEFAULT_TOL(0.06)より狭める
//   usedIn    （任意）どこで使われている音か。題名の横に出す短い札（16字まで）。実在の機種・曲・身の回りの音との結びつき
//   usedFact  usedIn の根拠になる事実（80字まで）。答えの手がかりになるので、再現ではクリアしたあとに出す
//   refs      usedFact の出どころのURL（2つ以上。画面には出さない）。裏の取れた事実だけを書く
//
// ヒント段階2（「まだズレているブロック」の提示）は、recipeJudgeAll()で実行時に
// 動的に求まるため、コンテンツとしては持たない。
//
// 課題は「鍛える」の再現クエストとして出題される。どの章の何番めに出すかは content-quests.js が決める
// （ここでの並びは出題順ではない）。difficulty は再現クエストのランク（1=B / 2=A / 3=S）になる。

var RECIPES = [
  {
    id: 'pluck',
    title: 'プラック',
    goal: 'ポロンと弾いて消える、芯のある短い音',
    difficulty: 1,
    audition: { notes: [60, 55, 57, 64], dur: 0.35 },
    init: {},
    target: {
      'ampEnv.sustain': 0, 'ampEnv.decay': 0.4, 'ampEnv.release': 0.4,
      'ampEnv.attack': 0.002, 'filter.cutoff': 2500, 'filter.reso': 0.3,
    },
    approach: '音が鳴っている間、途中で何かが変わっていないか聴いてみましょう',
    blockHints: {
      ampEnv: 'サステインをもっと下げてみて、0に近いくらいまで。アタックも一瞬にすると弾いた感じが出ます',
      filter: 'カットオフをもっと下げてみて、少しこもるくらいまで。レゾナンスも少し上げると輪郭が出ます',
    },
    insight: 'サステインを0にすると、鍵盤を押さえ続けても音が残らなくなります。これがプラックの正体でした。',
  },
  {
    id: 'round-bass',
    title: '丸いベース',
    goal: '低くて丸い、土台を支えるベース',
    difficulty: 1,
    audition: { notes: [36, 36, 43, 41], dur: 0.45 },
    init: {},
    target: {
      'oscA.octave': -1, 'filter.cutoff': 350, 'filter.reso': 0.25,
      'ampEnv.sustain': 0.9, 'ampEnv.release': 0.15,
    },
    approach: '音の高さと、こもり具合を確かめてみましょう',
    blockHints: {
      oscA: 'オクターブをもっと下げてみて',
      filter: 'カットオフを大胆に下げてみて、こもりすぎと思うくらいまで',
      ampEnv: 'サステインを上げて、リリースを短くしてみて',
    },
    insight: 'カットオフを大胆に下げると、こもりが太さに変わります。これがベースの丸さの正体でした。',
  },
  {
    id: 'thin-hp',
    title: '薄い音',
    goal: '低音の土台を抜いた、軽くて薄い音',
    difficulty: 1,
    audition: { notes: [72, 76, 79, 76], dur: 0.4 },
    init: {},
    target: { 'filter.type': 'hp12', 'filter.cutoff': 900 },
    approach: '音の下の方（低音の土台）が、あるかないかを聴いてみましょう',
    blockHints: {
      filter: 'フィルターのタイプを変えてみて。ローパスとは逆に、下を削る方式があります。カットオフで削る量を調整します',
    },
    insight: 'ハイパスは低域を削るフィルターです。土台が消えると、同じ波形でも軽く薄い音になります。',
  },
  {
    id: 'radio',
    title: 'ラジオの音',
    goal: '古いラジオから流れてくるような、細くこもった音',
    difficulty: 1,
    audition: { notes: [60, 64, 67, 64], dur: 0.35 },
    init: {},
    target: { 'filter.type': 'bp12', 'filter.cutoff': 1200, 'filter.reso': 0.5 },
    approach: '高い成分と低い成分、どちらが残っているか——それとも両方ともないか、聴いてみましょう',
    blockHints: {
      filter: 'カットオフ付近だけを残すタイプに変えて、1kHz前後に合わせてみて。レゾナンスを上げると細さが際立ちます',
    },
    insight: 'バンドパスは真ん中だけ残すフィルターです。上も下も削れると、電話やラジオの音になります。',
    usedIn: '電話の声の帯域',
    usedFact: '電話が通す音は、およそ300Hzから3.4kHzまで。それより低い音と高い音は、届きません。',
    refs: [
      'https://en.wikipedia.org/wiki/Voice_frequency',
      'https://its.ntia.gov/publications/download/scw97b.pdf',
    ],
  },
  {
    id: 'tremolo',
    title: 'トレモロ',
    goal: '音量が周期的に揺れる、ゆらゆらした音',
    // 関わるブロックが5つ・配線も必須で、wobble/vibrato-leadと同等の複雑さのため2（ふつう）に統一
    difficulty: 2,
    audition: { notes: [64, 60, 57], dur: 1.0 },
    init: {},
    target: {
      'oscA.wave': 'tri', 'ampEnv.sustain': 1, 'ampEnv.release': 0.4,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.level',
      'lfo1.rateHz': 5, 'mod1.amt': 0.8, 'filter.cutoff': 6000,
    },
    approach: '音量が細かく揺れ続けていないか、伸ばした音でじっと聴いてみましょう',
    blockHints: {
      oscA: '波形を三角にしてみて。倍音が減って揺れが分かりやすくなります',
      ampEnv: 'サステインを上げて、音を伸ばしてみて。揺れを聴くにはまず音が続いていないと',
      mod: '「LFO1をノブにつなぐ」を押して、OSC Aの「レベル」（音量）のノブをクリックしてみて。深さは80%くらいまで上げます',
      lfo1: '速さを5Hzくらいにしてみて',
      filter: 'カットオフを少し下げて、耳あたりを整えてみて',
    },
    insight: 'LFOをOSCの音量につなぐと、音量が周期的に揺れます。これがトレモロの正体でした。',
    usedIn: 'ギターアンプのトレモロ',
    usedFact: '音量を周期的に揺らす効果がトレモロです。古いフェンダーのギターアンプでは、この効果に「Vibrato」と書かれていました。',
    refs: [
      'https://en.wikipedia.org/wiki/Tremolo',
      'https://en.wikipedia.org/wiki/Fender_Rhodes',
    ],
  },
  {
    id: 'wobble',
    title: 'ウォブルベース',
    goal: '「ワウワウ」とうなる、動きのあるベース',
    difficulty: 2,
    audition: { notes: [36, 36, 39, 43], dur: 0.55 },
    init: {},
    target: {
      'oscA.octave': -1, 'filter.cutoff': 500, 'filter.reso': 0.4,
      'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff',
      'lfo1.rateHz': 3, 'mod1.amt': 0.6, 'ampEnv.sustain': 1,
    },
    approach: '音の明るさが、周期的に開いたり閉じたりしていないか聴いてみましょう',
    blockHints: {
      oscA: 'オクターブを下げて、ベースの音域にしてみて',
      filter: 'カットオフを大胆に下げて、レゾナンスも上げてみて',
      mod: '「LFO1をノブにつなぐ」を押して、「カットオフ」のノブをクリックしてみて。深さは60%くらいに',
      lfo1: '速さを3Hzくらいにしてみて',
      ampEnv: 'サステインを上げて、鳴りっぱなしにしてみて',
    },
    insight: 'LFOをカットオフにつなぐと、フィルターが自動で開閉します。これがウォブルの正体でした。',
    usedIn: 'ダブステップのベース',
    usedFact: 'ダブステップのウォブルベースは、テンポに合わせたLFOで、ローパスフィルターのカットオフを揺らして作ります。',
    refs: [
      'https://www.soundonsound.com/techniques/dubstep-secrets',
      'https://www.musicradar.com/how-to/lfo-wobble-bass',
    ],
  },
  {
    id: 'random-wah',
    title: '気まぐれワウ',
    goal: '明るさがランダムにパッパッと切り替わる、機械じかけの音',
    difficulty: 2,
    audition: { notes: [48, 48, 51], dur: 1.2 },
    init: {},
    target: {
      'filter.cutoff': 900, 'filter.reso': 0.45, 'ampEnv.sustain': 1,
      'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.6,
      'lfo1.shape': 'sh', 'lfo1.rateHz': 6,
    },
    approach: '揺れが滑らかか、カクカクか。規則的か、ランダムかを聴いてみましょう',
    blockHints: {
      filter: 'カットオフを下げてレゾナンスを上げ、揺れがよく聞こえる土台を作ってみて',
      ampEnv: 'サステインを上げて、鳴りっぱなしにしてみて',
      mod: '「LFO1をノブにつなぐ」を押して、「カットオフ」のノブをクリックしてみて。深さは60%くらいに',
      lfo1: 'LFO1の波形を変えてみて。周期ごとにランダムな値へ飛ぶ波形があります。速さは6Hzくらい',
    },
    insight: 'LFOの波形を変えると、同じつなぎ方でも揺れの性格が一変します。S&Hは周期ごとにランダムな値へ飛ぶ波形です。',
  },
  {
    id: 'vibrato-lead',
    title: 'ビブラート・リード',
    goal: '歌うように音程が揺れるリード',
    difficulty: 2,
    audition: { notes: [67, 69, 71], dur: 0.7 },
    init: {},
    target: {
      'oscA.wave': 'square', 'filter.cutoff': 3000,
      'ampEnv.attack': 0.02, 'ampEnv.sustain': 1, 'ampEnv.release': 0.2,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.04,
      'lfo1.rateHz': 5.5,
    },
    approach: '音程がわずかに揺れていないか、伸ばした音でよく聴いてみましょう',
    blockHints: {
      oscA: '波形を矩形にしてみて',
      filter: 'カットオフを少し下げて、こもらせすぎない程度に',
      ampEnv: 'アタックをほんの少しだけつけて、サステインを上げてみて',
      mod: '「LFO1をノブにつなぐ」を押して、OSC Aの「ファイン」（音の高さ）のノブをクリックしてみて。深さはごくわずか（4%くらい）で十分です',
      lfo1: '速さを歌のビブラートくらい、5〜6Hzにしてみて',
    },
    insight: 'LFOをピッチにごくわずかにつなぐと、歌うような揺れが生まれます。これがビブラートの正体でした。',
  },
  {
    id: 'tune-up',
    title: 'チューニング',
    goal: 'ズレてしまった音の高さを、お手本とぴったり合わせる',
    difficulty: 2,
    // 既定の許容誤差(0.06)だと半音1個のズレ（正規化1/24≒0.042）が合格してしまうため狭める。
    // 0.04ならファインは±8セント（交互に聴き比べ、波形の点線と重ねれば合わせられる精度）
    tol: 0.04,
    audition: { notes: [57, 60, 64, 60], dur: 0.5 },
    init: { 'oscA.semi': 4, 'oscA.fine': -35 },
    target: { 'oscA.semi': 0, 'oscA.fine': 0 },
    approach: 'お手本と交互に聴いて、高さのズレを探してみましょう。大きなズレと、ごくわずかなズレの2段階あります',
    blockHints: {
      oscA: 'まず半音ノブで大きなズレを合わせ、次にファインノブで微調整してみて。「聴き比べ」で交互に聴き、波形の点線（お手本）と山の間隔が重なるかも手がかりになります',
    },
    insight: '半音は音程の単位、セントはその100分の1です。大きな単位で合わせてから細かい単位で詰めるのが、チューニングの基本です。',
  },
  {
    id: 'siren',
    title: 'サイレン',
    goal: '音程が繰り返しせり上がる、警報のような音',
    difficulty: 2,
    audition: { notes: [69], dur: 5 },
    init: {},
    target: {
      'ampEnv.sustain': 1,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.5,
      'lfo1.shape': 'saw', 'lfo1.rateHz': 0.6,
    },
    approach: '音程の動きが「往復」なのか「一方通行の繰り返し」なのか聴いてみましょう',
    blockHints: {
      ampEnv: 'サステインを上げて、鳴りっぱなしにしてみて',
      mod: '「LFO1をノブにつなぐ」を押して、OSC Aの「ファイン」（音の高さ）のノブをクリックしてみて。深さは50%くらい。ビブラートよりずっと深くします',
      lfo1: 'LFO1の波形を、徐々に上がって一気に戻るものにして、速さはかなりゆっくり（0.6Hzくらい）に',
    },
    insight: 'ノコギリ波のLFOは「上がって、一気に戻る」を繰り返します。音の高さに深くつなぐと、サイレンやライザー（せり上がっていく効果音）になります。',
    usedIn: 'ダブ・サイレン',
    usedFact: 'レゲエやダブで鳴らされる「ダブ・サイレン」は、1つの発振器の音程をLFOで動かす、小さなシンセです。',
    refs: [
      'https://en.wikipedia.org/wiki/Dub_siren',
      'https://www.circuitbenders.co.uk/forsale/dubsiren.html',
    ],
  },
  {
    id: 'wt-pad',
    title: 'WTモーション・パッド',
    goal: '音色そのものがゆっくり変わり続けるパッド',
    difficulty: 3,
    audition: { notes: [57], dur: 6 },
    init: {},
    target: {
      'oscA.wave': 'wt.basic', 'oscA.wtPos': 0.35,
      'ampEnv.attack': 0.6, 'ampEnv.release': 1.5, 'ampEnv.sustain': 0.9,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos',
      'lfo1.shape': 'tri', 'lfo1.rateHz': 0.15, 'mod1.amt': 0.6,
      'filter.cutoff': 9000,
    },
    approach: '音色そのものが、ゆっくり動き続けていないか聴いてみましょう',
    blockHints: {
      oscA: '波形をWTベーシックにして、WT位置を三角を少し過ぎたあたり（35%くらい）にしてみて',
      ampEnv: 'アタックとリリースを長めにして、ふわっと現れて消えるようにしてみて',
      mod: '「LFO1をノブにつなぐ」を押して、「WT位置」のノブをクリックしてみて。深さは60%くらいに',
      lfo1: '速さをかなりゆっくり（0.1〜0.2Hzくらい）にしてみて。LFO1の波形は、滑らかなもの（サインか三角）で',
      filter: 'カットオフを少しだけ下げて、まぶしさを取ってみて',
    },
    insight: 'LFOでWT位置を揺らすと、音色そのものが動き続けます。これがモーションパッドの正体でした。',
    usedIn: 'PPGのウェーブテーブル',
    usedFact: '波形の表の中を動いて音色を変えるシンセは、1978年にPPGのヴォルフガング・パルムが作ったものが最初期です。',
    refs: [
      'https://en.wikipedia.org/wiki/PPG_Wave',
      'https://en.wikipedia.org/wiki/Wavetable_synthesis',
    ],
  },
  {
    id: 'chip-bass',
    title: 'ゲーム機のベース',
    goal: '昔のゲーム機で鳴っていたような、低くて中が空洞のようなベース',
    difficulty: 1,
    audition: { notes: [48, 48, 55, 53], dur: 0.3 },
    init: {},
    target: { 'oscA.wave': 'square', 'oscA.octave': -1 },
    approach: '音の高さと、音色の中身を聴いてみましょう。明るくジリジリしているか、中が空洞のようか',
    blockHints: {
      oscA: '波形を矩形にして、オクターブを1つ下げてみて',
    },
    insight: '矩形は奇数番目の倍音だけを含む、中が空洞のような音です。同じ素材でも、オクターブで高さを変えるとメロディにもベースにもなります。',
    usedIn: 'セガのゲーム機の音源',
    usedFact: 'セガのマスターシステムやゲームギアの音源チップ（SN76489）が鳴らせるのは、矩形波3つとノイズ1つです。',
    refs: [
      'https://en.wikipedia.org/wiki/Texas_Instruments_SN76489',
      'https://www.smspower.org/Development/SN76489',
    ],
  },
  {
    id: 'laser',
    title: 'レーザービーム',
    goal: '「ピュン・ピュン」と音程が繰り返し落ちていく、SFのビーム音',
    difficulty: 2,
    audition: { notes: [72], dur: 3 },
    init: {},
    target: {
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': -1,
      'lfo1.shape': 'saw', 'lfo1.rateHz': 4,
    },
    approach: '音程が「上がっていく」のか「落ちていく」のか、どのくらいの速さで繰り返すのかを聴いてみましょう',
    blockHints: {
      mod: '「LFO1をノブにつなぐ」を押して、OSC Aの「ファイン」（音の高さ）のノブをクリック。深さはマイナス側いっぱい（-100%近く）にしてみて',
      lfo1: 'LFO1の波形を「徐々に上がって一気に戻る」ものにして、速さを4Hzくらいにしてみて',
    },
    insight: 'ノコギリ波のLFOをマイナスの深さでピッチにつなぐと、「徐々に下がって一気に戻る」揺れになります。サイレンを逆さにして速くすると、レーザーを連射しているような音になります。',
  },
  {
    id: 'soft-keys',
    title: '揺らめく鍵盤',
    goal: 'ポーンと鳴って余韻を残しながら、音量がゆらゆら揺れる鍵盤楽器のような音',
    difficulty: 3,
    // 1音を長めに鳴らす。短いと、サステインの高さに落ち着く前に次の音へ移り、ディケイとサステインを耳で決めにくい
    audition: { notes: [60, 67], dur: 2.4 },
    init: {},
    target: {
      'filter.cutoff': 1500,
      'ampEnv.decay': 1.2, 'ampEnv.sustain': 0.2, 'ampEnv.release': 0.6,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.level', 'mod1.amt': 0.35,
      'lfo1.rateHz': 4,
    },
    approach: '鳴り始めから消えるまでの音量の大きな流れと、そこに重なる細かな揺れを、別々に聴き分けてみましょう',
    blockHints: {
      filter: 'カットオフを1.5kHzくらいまで下げて、角の取れたやわらかい音にしてみて',
      ampEnv: 'サステインを20%くらいまで下げて、ディケイを1秒ちょっとに。リリースも少し長めにしてみて',
      mod: '「LFO1をノブにつなぐ」を押して、OSC Aの「レベル」（音量）のノブをクリックしてみて。深さは35%くらい（つないだ直後の50%から少し下げる）',
      lfo1: '速さを4Hzくらいにしてみて',
    },
    insight: '音量の大きな流れはENV1、細かな揺れはLFO1。役割を分けて重ねるのが、音の組み立て方です。',
  },
  {
    id: 'talking-bass',
    title: 'しゃべるベース',
    goal: '「ウォウォウォ」と口を動かしてしゃべっているような、音色そのものが動くベース',
    difficulty: 3,
    audition: { notes: [48, 48, 51, 46], dur: 0.8 },
    init: {},
    target: {
      'oscA.wave': 'wt.basic', 'oscA.wtPos': 0.5, 'oscA.octave': -1,
      'filter.cutoff': 2500,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 1,
      'lfo1.rateHz': 3.5,
    },
    approach: '揺れているのは明るさ（削り方）か、音の形そのものか。OSC出口とFILTER出口の表示も見比べてみましょう',
    blockHints: {
      oscA: '波形をWTベーシックにして、WT位置を真ん中（50%）に。オクターブも1つ下げてみて',
      filter: 'カットオフを2〜3kHzくらいまで下げてみて。フィルターは揺らしません',
      mod: '「LFO1をノブにつなぐ」を押して、「WT位置」のノブをクリック。深さを目いっぱい（100%近く）にしてみて',
      lfo1: '速さを3〜4Hzくらいにしてみて',
    },
    insight: '同じ「ワウワウ」でも、カットオフを揺らすと削り方が、WT位置を揺らすと素材の形そのものが動きます。出口の表示で、揺れの出どころを見抜けるようになりました。',
  },
  // ---- ここから、ウェーブテーブルを増やした段階（2026-11-29）で足した課題 ----
  {
    id: 'thin-pulse',
    title: '細いピコピコ音',
    goal: '昔のゲーム機のメロディのような、細く鼻にかかった高い音',
    difficulty: 1,
    audition: { notes: [60, 64, 67, 64], dur: 0.3 },
    init: {},
    // WT位置62.5% = パルスの幅25%（表の6枚目のちょうど上）。ファミコンやゲームボーイが実際に出せる幅に合わせている。
    // 0%（幅50%＝矩形と同じ音）をお手本にしない（基本波形でも作れてしまう）
    target: { 'oscA.wave': 'wt.pulse', 'oscA.wtPos': 0.625, 'oscA.octave': 1 },
    approach: '音の高さと、音色の細さを聴いてみましょう。OSC出口の波形の点線（お手本）で、山の幅も見比べられます',
    blockHints: {
      oscA: '波形をWTパルスにして、WT位置を63%くらい（幅25%）まで上げてみて。オクターブも1つ上げます',
    },
    insight: 'パルスの幅を細くすると、同じ四角い波でも細く鼻にかかった音になります。昔のゲーム機は、この幅の違いで音色を使い分けていました。',
    usedIn: 'ゲームボーイのパルス波',
    usedFact: 'ゲームボーイのパルス波は、幅を12.5%・25%・50%・75%から選べます。25%と75%は、同じ音に聴こえます。',
    refs: [
      'https://gbdev.io/pandocs/Audio_Registers.html',
      'https://en.wikipedia.org/wiki/Chiptune',
    ],
  },
  {
    id: 'pwm-pulse',
    title: 'うねるパルス',
    goal: 'パルスの幅がゆっくり行き来して、音色がうねり続ける音',
    difficulty: 2,
    audition: { notes: [57, 60], dur: 3 },
    init: {},
    // WT位置が 10%〜90% を往復する（50% ± 40%）。位置の途中は「中間の幅」ではなく、幅の違う2つのパルスを混ぜた音
    target: {
      'oscA.wave': 'wt.pulse', 'oscA.wtPos': 0.5,
      'ampEnv.sustain': 1,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.wtPos', 'mod1.amt': 0.8,
      'lfo1.rateHz': 0.8,
    },
    approach: '音色が、太くなったり細くなったりを繰り返していないか聴いてみましょう。OSC出口の波形で、山の幅の動きも見てみましょう',
    blockHints: {
      oscA: '波形をWTパルスにして、WT位置を真ん中（50%）にしてみて',
      ampEnv: 'サステインを上げて、鳴りっぱなしにしてみて',
      mod: '「LFO1をノブにつなぐ」を押して、「WT位置」のノブをクリックしてみて。深さは80%くらいに',
      lfo1: '速さを少しゆっくり（0.8Hzくらい）にしてみて',
    },
    insight: 'LFOでWT位置を揺らすと、幅の違うパルスの間を行き来して、音色そのものがうねります。パルスの幅を揺らすシンセの定番の技（PWM）に似た音です。',
    usedIn: 'シンセのPWM',
    usedFact: 'パルスの幅をLFOで揺らす機能は「PWM」と呼ばれ、Roland の Juno-106 などに付いています。',
    refs: [
      'https://www.roland.com/uk/blog/roland-icon-series-juno-106-synthesizer/',
      'https://www.soundonsound.com/techniques/synthesizing-strings-pwm-string-sounds',
    ],
  },
  // ---- ここから、実在の音と結びつけた課題（2026-11-29）。出どころは refs。旋律は、実在の曲と同じ並びにしない ----
  {
    id: 'popcorn',
    title: 'はじける音',
    goal: 'ポップコーンがはじけるような、ごく短い「ポッ」という音',
    difficulty: 1,
    // 音階を上がるだけの短いフレーズ（『ポップコーン』の旋律は使わない）
    audition: { notes: [60, 62, 64, 65, 67], dur: 0.18 },
    init: {},
    // 公開されている再現の手順（MusicRadar・Syntorial）: 矩形、サステイン0、ごく短いディケイ。
    // リリースは入れない（1音が鳴り切る長さで弾く間は、音に出ない）
    target: { 'oscA.wave': 'square', 'ampEnv.sustain': 0, 'ampEnv.decay': 0.1 },
    approach: '音の長さと、音色の中身を聴いてみましょう。お手本は、鍵盤を押さえている間ずっと鳴っているでしょうか',
    blockHints: {
      oscA: '波形を矩形にしてみて',
      ampEnv: 'サステインを0%まで下げて、ディケイを100msくらいまで短くしてみて',
    },
    insight: 'サステインを0にしてディケイを短くすると、音は「ポッ」とはじけて消えます。短さだけで、音は打楽器のように聴こえます。',
    usedIn: '『ポップコーン』風',
    usedFact: '1972年に世界でヒットした『ポップコーン』のメロディは、モーグ・シンセサイザーの、短くはじける音で演奏されています。',
    refs: [
      'https://www.musicradar.com/how-to/how-to-recreate-classic-synth-sounds-on-hardware-or-softsynths',
      'https://www.syntorial.com/preset-recipe/hot-butter-popcorn-lead/',
      'https://en.wikipedia.org/wiki/Popcorn_(instrumental)',
    ],
  },
  {
    id: 'ambulance',
    title: '救急車のサイレン',
    goal: '「ピーポー、ピーポー」と、高い音と低い音が入れ替わる救急車のサイレン',
    difficulty: 2,
    // 2つの音の間隔（深さ）と入れ替わる速さが、この音の中身。既定の許容誤差(0.06)だと深さ4〜28%（半音1つ〜7つ）で通るので狭める。
    // 0.03なら、深さ10〜22%（半音2つ半〜5つ）・速さ0.64〜0.92Hz
    tol: 0.03,
    // お手本のフレーズは、高いラ（A5 = 880Hz）。本物に近い高さ（880Hzの上下。本物より約40セント高い）で鳴る。
    // 開始状態（init）でオクターブを上げておく形にはしない: お手本に出てこないノブを最初から動かしておくと、
    // そのノブを触ったときのヒント「ダブルクリックで元に戻す」で戻る先（既定の0）が、開始状態と食い違う
    audition: { notes: [81], dur: 5 },
    init: {},
    // 決まり: 960Hzと770Hzを0.65秒ずつ（1往復1.3秒 = 0.77Hz）。2音の間隔は382セント。
    // 矩形のLFOは中心から上下へ同じ幅で動かすので、深さ16%（±192セント）で384セントになる
    target: {
      'ampEnv.sustain': 1,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.16,
      'lfo1.shape': 'square', 'lfo1.rateHz': 0.77,
    },
    approach: '音程が滑らかに動いているか、2つの高さをカクッと行き来しているかを聴いてみましょう。1往復にかかる時間も数えてみましょう',
    blockHints: {
      ampEnv: 'サステインを上げて、鳴りっぱなしにしてみて',
      mod: '「LFO1をノブにつなぐ」を押して、OSC Aの「ファイン」（音の高さ）のノブをクリックしてみて。深さは16%くらい。2つの音の間が、半音4つ分ほどになります',
      lfo1: 'LFO1の波形を、2つの値を行き来するものにして、速さを0.77Hzくらい（1.3秒で1往復）にしてみて',
    },
    insight: '矩形のLFOを音の高さにつなぐと、2つの音を行き来します。間隔は深さで、入れ替わる速さはLFO1の速さで決まります。',
    usedIn: '日本の救急車',
    usedFact: '日本の救急車の「ピーポー」は、960Hzと770Hzの2つの音を、0.65秒ずつ交互に鳴らす決まりです。',
    refs: [
      'https://www.tfd.metro.tokyo.lg.jp/content/safetyreport/000007279.pdf',
      'https://www.tfd.metro.tokyo.lg.jp/content/safetyreport/000007152.pdf',
    ],
  },
  {
    id: 'busy-tone',
    title: '話し中の音',
    goal: '電話の「ツー、ツー、ツー」という、話し中の音',
    difficulty: 2,
    // 既定の許容誤差(0.06)だと、深さ88%（休む側に音量が1割残る）・速さ1.4Hz（0.36秒ごとの切り替え）でも通る。
    // 0.03なら、深さ94%以上・速さ0.84〜1.2Hz（鳴る・休むが0.42〜0.6秒ずつ）
    tol: 0.03,
    // ソの鍵盤（G4 = 392Hz）は、決まりの400Hz±20Hzの内側
    audition: { notes: [67], dur: 5 },
    init: {},
    // 決まり: 400Hzを1分に60回の断続、鳴っている割合50%（0.5秒鳴って0.5秒休む = 矩形の1Hz）
    target: {
      'oscA.wave': 'sine', 'ampEnv.sustain': 1,
      'mod1.src': 'lfo1', 'mod1.dst': 'oscA.level', 'mod1.amt': 1,
      'lfo1.shape': 'square', 'lfo1.rateHz': 1,
    },
    approach: '音色に倍音があるか、音量が滑らかに揺れているか、スイッチのように切れているかを聴いてみましょう',
    blockHints: {
      oscA: '波形を、倍音の無いものにしてみて',
      ampEnv: 'サステインを上げて、鳴りっぱなしにしてみて',
      mod: '「LFO1をノブにつなぐ」を押して、OSC Aの「レベル」（音量）のノブをクリックしてみて。深さは目いっぱい（100%近く）に',
      lfo1: 'LFO1の波形を、2つの値を行き来するものにして、速さを1Hz（1秒に1回）にしてみて',
    },
    insight: '矩形のLFOを音量に深くつなぐと、音がスイッチのように鳴ったり止まったりします。速さ1Hzなら、0.5秒鳴って0.5秒休みます。',
    usedIn: '日本の電話',
    usedFact: '電話の話し中の音は、400Hzの音を0.5秒鳴らして0.5秒休む、と国の規則で決まっています。',
    refs: [
      'https://laws.e-gov.go.jp/law/360M50001000030',
      'https://www.ntt-west.co.jp/gisanshi/analog/pdf/analog_gisanshi_06_02.pdf',
      'https://ja.wikipedia.org/wiki/話中音',
    ],
  },
];
