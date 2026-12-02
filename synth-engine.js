// Synth Anatomy — オーディオエンジン（Web Audio層）。
// テスト済みの純粋ロジック（content-params / wavetables / mod-engine）の薄いラッパー。
// 音の実体と可視化ミラーが同じ数式を使うよう、エンベロープの現在値や
// LFO位相はすべて mod-engine.js の関数で計算する。
//
// 信号グラフ（Phase 1・モノフォニック）:
//   各声の主波形（同じ音程で2フレームを読む）→ 声ごとの音量 → 共通のWTクロスフェード → 主波形の音量 ┐
//   1オクターブ下のサイン波／ホワイトノイズ ┴→ oscMix（Aのレベル×混合量）→ trem ┐
//   OSC B（鍵盤の高さ＋Bの半音）→ Bの混合量 ┴→[TAP osc]→ BiquadFilter →[TAP filter]→ ampGain(ENV1)
//        →[TAP amp]→ masterGain →[TAP out]→ ソフトクリッパー → コンプレッサー → 出力
//   LFO1（±1）または ENV2（定数1 × エンベロープ）→ 各枠の深さ → 対象AudioParam

var SynthEngine = (() => {
  let ctx = null;
  let nodes = null;        // 音声ノード一式（初期化後に有効）
  let pwCache = {};        // 'テーブルID:フレーム番号' → PeriodicWave のキャッシュ
  let noiseBuffer = null;
  // 現在オシレーターに載っている PeriodicWave。フレーム番号ではなく波形そのもので覚える
  // （テーブルが複数あるので、番号が同じでもテーブルが違えば別の波形。番号で比べると差し替えを飛ばしてしまう）
  const frameWaves = [null, null];
  // 0番は元の音を出す発振器。偶数声にして音量が0になっても元の音程で位相を進める。
  const mainVoices = [];
  const oscBVoices = new Map(); // 波形の切り替え中は、消えかけの波もフェードが終わるまで保持する
  let retireTimer = null;
  const VOICE_SMOOTHING = 0.01;
  const VOICE_FADE_TIME = VOICE_SMOOTHING * 8;
  let modNodes = [];       // アクティブな変調 { dg, route }（配線し直しで破棄）
  let driveTimer = null;   // S&H・wtPos変調の音側駆動タイマー（rAF停止中も動く）
  let patch = defaultPatch();
  let noteStack = [];
  let noteHolds = {};      // ノート → 押さえている入力の数（鍵盤と試聴フレーズが同じ音を押さえることがある）
  let currentNote = null;
  const envelopes = {
    ampEnv: { on: null, off: null }, env2: { on: null, off: null },
  };
  let routes = [];
  let releaseTimer = null;
  let voiceActive = false;
  // LFO位相アキュムレーター: レート変更してもOscillatorNodeの位相連続性と一致させる
  let lfoPhase = { phase0: 0, tRef: 0 };

  const LFO_OSC_TYPE = { sine: 'sine', tri: 'triangle', saw: 'sawtooth', square: 'square' };
  // 矩形・ノコギリは、発振器の組み込みの波ではなく、±1の波を自前の係数で作って鳴らす。組み込みの波は、
  // 平らな部分が±0.85ほどしか無く、表示・説明（±1の式）より揺れ幅が小さくなる（mod-engine.js の lfoWaveCoeffs）
  const LFO_WAVE_HARMONICS = 1024;
  const lfoWaves = {};

  function applyLfoShape(osc, shape) {
    if (shape === 'sh') return; // S&Hは発振器を使わない（shSrc）
    const coeffs = lfoWaveCoeffs(shape, LFO_WAVE_HARMONICS);
    if (!coeffs) {
      osc.type = LFO_OSC_TYPE[shape] || 'sine';
      return;
    }
    if (!lfoWaves[shape]) {
      lfoWaves[shape] = ctx.createPeriodicWave(new Float32Array(coeffs.real), new Float32Array(coeffs.imag), { disableNormalization: true });
    }
    osc.setPeriodicWave(lfoWaves[shape]);
  }

  function ensureAudio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC({ latencyHint: 'interactive' });
      buildGraph();
      ctx.addEventListener('statechange', audioStateChanged);
    }
    if (ctx.state === 'closed') return false;
    // 'suspended'（自動再生制限）だけでなく、iOSの 'interrupted'（電話・Siri等による
    // 中断）からも復帰させる。running 以外はすべて復帰を試みる（chord-lab実績パターン）
    if (ctx.state !== 'running') {
      try { ctx.resume(); } catch {}
    }
    return true;
  }

  function makeAnalyser() {
    const a = ctx.createAnalyser();
    a.fftSize = 2048;
    a.smoothingTimeConstant = 0.6;
    // スペクトル表示の範囲。既定（-100〜-30dB）のままだと、基音やその近くの倍音が上限に張り付いて
    // 同じ高さに並び、レゾナンスで持ち上がった「山」や、波形ごとの倍音の大きさの違いが見えない。
    // 上限を0dBまで広げ、説明文の「どこを見るか」が、実際に見える形と合うようにする
    a.minDecibels = -90;
    a.maxDecibels = 0;
    return a;
  }

  function getPW(tableId, frameIdx) {
    const key = tableId + ':' + frameIdx;
    if (!pwCache[key]) {
      const f = WAVETABLES[tableId].frames[frameIdx];
      // 正規化は既定のまま（波形ごとに最大の高さを1にそろえる）。表示（wavetables.js の wtFrameWave）も同じ決まり
      pwCache[key] = ctx.createPeriodicWave(Float32Array.from(f.real), Float32Array.from(f.imag));
    }
    return pwCache[key];
  }

  function buildGraph() {
    const t = ctx.currentTime;
    const n = {};
    n.noteHz = ctx.createConstantSource(); // 鍵盤・オクターブ・半音の変化は全声とサブで同時に適用
    n.noteHz.offset.value = 440;
    n.gLo = ctx.createGain();
    n.gHi = ctx.createGain();
    n.mainLevel = ctx.createGain();
    n.oscMix = ctx.createGain();
    n.pitchMod = ctx.createGain(); // 主波形と、あとから加えるサブに同じピッチ変調を届ける
    n.trem = ctx.createGain(); // レベル変調用（基準1。深さの合計を加える）
    n.tapOsc = makeAnalyser();
    n.filter = ctx.createBiquadFilter();
    n.tapFilter = makeAnalyser();
    n.ampGain = ctx.createGain();
    n.tapAmp = makeAnalyser();
    n.masterGain = ctx.createGain();
    n.tapOut = makeAnalyser();
    n.clip = ctx.createWaveShaper();
    n.comp = ctx.createDynamicsCompressor();

    // 聴覚保護のソフトクリッパー（tanh）。レゾナンス自励発振などの突発ピークを丸める
    const N = 1024;
    const curve = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = (i / (N - 1)) * 2 - 1;
      curve[i] = Math.tanh(1.8 * x) / Math.tanh(1.8);
    }
    n.clip.curve = curve;
    n.clip.oversample = '2x';
    n.comp.threshold.value = -10;
    n.comp.knee.value = 10;
    n.comp.ratio.value = 4;
    n.comp.attack.value = 0.003;
    n.comp.release.value = 0.25;

    n.gLo.connect(n.mainLevel);
    n.gHi.connect(n.mainLevel);
    n.mainLevel.connect(n.oscMix);
    n.oscMix.connect(n.trem);
    n.trem.connect(n.tapOsc);
    n.trem.connect(n.filter);
    n.filter.connect(n.tapFilter);
    n.filter.connect(n.ampGain);
    n.ampGain.connect(n.tapAmp);
    n.ampGain.connect(n.masterGain);
    n.masterGain.connect(n.tapOut);
    n.masterGain.connect(n.clip);
    n.clip.connect(n.comp);
    n.comp.connect(ctx.destination);

    n.ampGain.gain.value = 0;
    n.oscMix.gain.value = patch['oscA.level'] * oscMixLevels(patch['oscB.level']).a;
    n.trem.gain.value = 1;
    n.masterGain.gain.value = patch['master.gain'];

    // LFO1: 通常波形はOscillatorNode（±1のオーディオレート）、S&HはConstantSourceを
    // audioDriveTick()（タイマー駆動ミラー）で更新する
    n.lfoOsc = ctx.createOscillator();
    n.lfoOsc.frequency.value = patch['lfo1.rateHz'];
    applyLfoShape(n.lfoOsc, patch['lfo1.shape']);
    n.shSrc = ctx.createConstantSource();
    n.shSrc.offset.value = 0;

    n.noteHz.start(t);
    n.lfoOsc.start(t);
    n.shSrc.start(t);
    lfoPhase = { phase0: 0, tRef: t };

    nodes = n;
    applyWave(patch['oscA.wave'], true);
    applyUnison(true);
    applyLayerLevels(true);
    applyFilter();
    applyModRouting(); // 末尾のupdateDriveTimer()が必要ならタイマーを起動する
  }

  // S&H・wtPos変調は音そのものを駆動するため、可視化のrAF（非表示タブで停止）とは
  // 独立したタイマーで回す。ただし常時回すと無操作時もAudioParamスケジュールを
  // 積み続けてバッテリーを消費するため、必要な間だけ起動する。
  function needsAudioDrive() {
    const drivesShAudio = patch['lfo1.shape'] === 'sh'
      && routes.some((r) => r.src === 'lfo1' && r.kind === 'audio');
    const drivesWtPos = wtIsTable(patch['oscA.wave'])
      && routes.some((r) => r.kind === 'control' && r.dst === 'oscA.wtPos');
    return drivesShAudio || drivesWtPos;
  }

  function updateDriveTimer() {
    const need = ctx.state === 'running' && voiceActive && needsAudioDrive();
    if (need && driveTimer === null) driveTimer = setInterval(audioDriveTick, 1000 / 60);
    else if (!need && driveTimer !== null) { clearInterval(driveTimer); driveTimer = null; }
  }

  // 休止中は音源の時計が進まない。タイマーを止め、再開後に残りのフェードと余韻を待つ。
  function audioStateChanged() {
    if (ctx.state === 'closed') {
      voiceActive = false;
      stopPhrase();
      noteStack = [];
      noteHolds = {};
      currentNote = null;
      ctx.removeEventListener('statechange', audioStateChanged);
    }
    retireVoices();
    finishRelease();
    updateDriveTimer();
  }

  // ---- パラメーター適用 ----

  function smoothSet(param, v, smoothing) {
    param.setTargetAtTime(v, ctx.currentTime, smoothing || 0.01);
  }

  function createMainVoice(offset, weight) {
    const time = ctx.currentTime;
    const frames = [nodes.gLo, nodes.gHi].map((mix, index) => {
      const osc = ctx.createOscillator();
      osc.frequency.value = 0;
      nodes.noteHz.connect(osc.frequency);
      osc.detune.value = patch['oscA.fine'] + offset;
      nodes.pitchMod.connect(osc.detune);
      if (frameWaves[index]) osc.setPeriodicWave(frameWaves[index]);
      const volume = ctx.createGain();
      volume.gain.value = weight;
      osc.connect(volume).connect(mix);
      osc.start(time);
      return { osc, volume };
    });
    return { frames, offset, weight, retireAt: null };
  }

  // フェード中にノブを戻したら同じ声を再利用する。AもBも、停止を待つタイマーは全体で1つ。
  function retireAfterFade(voice) {
    if (voice.retireAt !== null) return;
    voice.retireAt = ctx.currentTime + VOICE_FADE_TIME;
    if (retireTimer === null && ctx.state === 'running') retireTimer = setTimeout(retireVoices, VOICE_FADE_TIME * 1000);
  }

  function retireVoices() {
    clearTimeout(retireTimer);
    retireTimer = null;
    const closed = ctx.state === 'closed';
    if (!closed && ctx.state !== 'running') return;
    let next = Infinity;
    function expired(voice) {
      if (closed) return true;
      if (voice.retireAt === null) return false;
      const remaining = voice.retireAt - ctx.currentTime;
      if (remaining <= 0) return true;
      next = Math.min(next, remaining);
      return false;
    }
    for (let slot = closed ? 0 : 1; slot < mainVoices.length; slot++) {
      const voice = mainVoices[slot];
      if (!voice || !expired(voice)) continue;
      for (const { osc, volume } of voice.frames) {
        nodes.noteHz.disconnect(osc.frequency);
        nodes.pitchMod.disconnect(osc.detune);
        osc.stop();
        osc.disconnect();
        volume.disconnect();
      }
      mainVoices[slot] = null;
    }
    for (const [wave, voice] of oscBVoices) {
      if (!expired(voice)) continue;
      voice.osc.stop();
      voice.osc.disconnect();
      voice.volume.disconnect();
      oscBVoices.delete(wave);
    }
    if (Number.isFinite(next)) retireTimer = setTimeout(retireVoices, Math.max(10, next * 1000));
  }

  function applyUnison(immediate = false) {
    const offsets = voiceActive ? oscUnisonOffsets(patch['oscA.unison'], patch['oscA.detune']) : [0];
    // 中央の次に、外側の2声から順に対で置く。声数を変えても外側の声を鳴らし直さない。
    const slots = [offsets.length % 2 ? 0 : null];
    for (let pair = 0; pair < Math.floor(offsets.length / 2); pair++) {
      slots.push(offsets[pair], offsets[offsets.length - 1 - pair]);
    }
    for (let slot = 0; slot < Math.max(mainVoices.length, slots.length); slot++) {
      const offset = slots[slot] ?? null;
      const weight = offset === null ? 0 : 1 / offsets.length;
      let voice = mainVoices[slot];
      if (!voice) {
        if (offset === null && slot !== 0) continue;
        voice = mainVoices[slot] = createMainVoice(offset ?? 0, immediate ? weight : 0);
      }
      if (offset !== null && offset !== voice.offset) {
        voice.offset = offset;
        for (const { osc } of voice.frames) smoothSet(osc.detune, patch['oscA.fine'] + offset, VOICE_SMOOTHING);
      }
      if (voice.weight !== weight) {
        voice.weight = weight;
        for (const { volume } of voice.frames) smoothSet(volume.gain, weight, VOICE_SMOOTHING);
      }
      if (offset !== null) voice.retireAt = null;
      else if (slot !== 0) retireAfterFade(voice);
    }
  }

  function applyOscB(freshNote = false) {
    const levels = oscMixLevels(patch['oscB.level']);
    const selected = voiceActive && levels.b > 0 ? patch['oscB.wave'] : null;
    if (selected && !oscBVoices.has(selected)) {
      const osc = ctx.createOscillator();
      const src = wtSource(selected);
      osc.setPeriodicWave(getPW(src.id, src.frame));
      osc.frequency.value = midiToFreq(currentNote + patch['oscB.semi']);
      const volume = ctx.createGain();
      volume.gain.value = freshNote && !oscBVoices.size ? levels.b : 0;
      osc.connect(volume);
      volume.connect(nodes.tapOsc);
      volume.connect(nodes.filter);
      osc.start();
      oscBVoices.set(selected, { osc, volume, retireAt: null });
    }
    for (const [wave, voice] of oscBVoices) {
      if (wave === selected) {
        voice.retireAt = null;
        smoothSet(voice.volume.gain, levels.b, VOICE_SMOOTHING);
      } else if (voice.retireAt === null) {
        smoothSet(voice.volume.gain, 0, VOICE_SMOOTHING);
        retireAfterFade(voice);
      }
    }
  }

  function createNoise() {
    if (!noiseBuffer) {
      noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const samples = noiseBuffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    source.loop = true;
    return source;
  }

  function createSub() {
    const source = ctx.createOscillator();
    source.type = 'sine';
    source.frequency.value = 0;
    nodes.noteHz.connect(source.frequency);
    source.detune.value = patch['oscA.fine'] - 1200;
    nodes.pitchMod.connect(source.detune);
    return source;
  }

  function applyLayerLevels(immediate = false) {
    const levels = oscLayerLevels(patch['oscA.sub'], patch['oscA.noise']);
    const smoothing = paramById('oscA.sub').smoothing;
    const setLevel = (gain, value) => {
      if (immediate) gain.value = value;
      else smoothSet(gain, value, smoothing);
    };
    setLevel(nodes.mainLevel.gain, levels.main);
    for (const layer of ['sub', 'noise']) {
      if (!nodes[layer] && levels[layer] > 0) {
        const source = layer === 'sub' ? createSub() : createNoise();
        const volume = ctx.createGain();
        volume.gain.value = 0;
        source.connect(volume).connect(nodes.oscMix);
        source.onended = () => {
          source.disconnect();
          volume.disconnect();
          if (layer === 'sub') {
            nodes.noteHz.disconnect(source.frequency);
            nodes.pitchMod.disconnect(source.detune);
          }
        };
        nodes[layer] = { source, volume };
        source.start();
      }
      if (!nodes[layer]) continue;
      const { source, volume } = nodes[layer];
      setLevel(volume.gain, levels[layer]);
      if (levels[layer] === 0) {
        // 十分に音量が下がってから止める。すぐに上げ直したときは新しい音を並行して立ち上げる。
        source.stop(ctx.currentTime + smoothing * 8);
        nodes[layer] = null;
      }
    }
  }

  function setFrameWave(index, wave) {
    if (wave === frameWaves[index]) return;
    frameWaves[index] = wave;
    for (const voice of mainVoices) {
      if (voice) voice.frames[index].osc.setPeriodicWave(wave);
    }
  }

  function applyWave(v, immediate) {
    const src = wtSource(v);
    if (src.frame === null) {
      // ウェーブテーブル: WT位置で読む（どのテーブルでも同じ経路）
      applyWtPos(patch['oscA.wtPos'], immediate);
      return;
    }
    // クラシック波形 = 教材テーブル「ベーシック」の単一フレーム（音・波形・スペクトルの出所を統一）
    setFrameWave(0, getPW(src.id, src.frame));
    if (immediate) {
      nodes.gLo.gain.value = 1;
      nodes.gHi.gain.value = 0;
    } else {
      smoothSet(nodes.gLo.gain, 1, 0.015);
      smoothSet(nodes.gHi.gain, 0, 0.015);
    }
  }

  // いま選んでいるウェーブテーブルを、WT位置で読む（波形がウェーブテーブルのときだけ呼ぶ）
  function applyWtPos(pos, immediate) {
    const src = wtSource(patch['oscA.wave']);
    const table = src.table;
    const { lo, hi, mix } = wtFrameMix(pos, table.frames.length);
    // 各声の2基に、偶数と奇数のフレームを振り分ける。
    // 境界をまたぐとき波形を差し替えるのは常にゲイン0側のオシレーターになり、
    // 鳴っている側のsetPeriodicWaveによるクリック・誤った音色遷移が出ない
    const loIsEven = lo % 2 === 0;
    const evenFrame = loIsEven ? lo : hi;
    const oddFrame = loIsEven ? hi : lo;
    // 混ぜ方はテーブルごと（wavetables.js の fade）。ベーシックは等パワー（中間位置で音量が凹まない）。
    // 隣どうしがよく似た新しいテーブルは、等パワーだと途中でふくらむので直線。表示も同じ wtFadeGains を使う
    const g = wtFadeGains(table.fade, mix);
    const gEven = loIsEven ? g.lo : g.hi;
    const gOdd = loIsEven ? g.hi : g.lo;
    setFrameWave(0, getPW(src.id, evenFrame));
    setFrameWave(1, getPW(src.id, oddFrame));
    const smoothing = paramById('oscA.wtPos').smoothing;
    if (immediate) {
      nodes.gLo.gain.value = gEven;
      nodes.gHi.gain.value = gOdd;
    } else {
      smoothSet(nodes.gLo.gain, gEven, smoothing);
      smoothSet(nodes.gHi.gain, gOdd, smoothing);
    }
  }

  function filterQFromReso(type, reso) {
    // BiquadFilterのQはLP/HPではdB解釈、BPでは無次元。教育上の安全のため上限は控えめ
    if (type === 'bp12') return 0.5 + reso * 9.5;
    return reso * 22;
  }

  function applyFilter() {
    const map = { lp12: 'lowpass', hp12: 'highpass', bp12: 'bandpass' };
    nodes.filter.type = map[patch['filter.type']] || 'lowpass';
    smoothSet(nodes.filter.frequency, patch['filter.cutoff'], 0.01);
    smoothSet(nodes.filter.Q, filterQFromReso(patch['filter.type'], patch['filter.reso']), 0.01);
  }

  function lfoSourceNode() {
    return patch['lfo1.shape'] === 'sh' ? nodes.shSrc : nodes.lfoOsc;
  }

  // モジュレーション配線の全再構築（スロット変更・LFO波形変更時）
  function applyModRouting() {
    // depthGainの出力だけでなく、変調元→depthGainの入力側も切断する
    // （出力だけ切ると旧GainNodeが変調元に保持され続けてリークする）
    for (const { src, dg } of modNodes) {
      src.disconnect(dg);
      dg.disconnect();
    }
    modNodes = [];
    routes = resolveModRoutes(patch);
    // 波形整形ノードの入力で全枠を足し、その合計だけを±1へ収める。
    // trem.gain の基準は1なので、倍率は従来と同じ0〜2。
    const needLevel = voiceActive && routes.some((r) => r.dst === 'oscA.level');
    if (needLevel && !nodes.levelLimit) {
      nodes.levelLimit = ctx.createWaveShaper();
      nodes.levelLimit.curve = new Float32Array([-1, 0, 1]);
      nodes.levelLimit.connect(nodes.trem.gain);
    } else if (!needLevel && nodes.levelLimit) {
      nodes.levelLimit.disconnect();
      nodes.levelLimit = null;
    }
    const needEnv = voiceActive && routes.some((r) => r.src === 'env2' && r.kind === 'audio');
    if (needEnv && !nodes.env2Gain) {
      nodes.env2Gain = ctx.createGain();
      nodes.env2Source = ctx.createConstantSource();
      nodes.env2Source.offset.value = 1;
      nodes.env2Source.connect(nodes.env2Gain);
      scheduleEnvelope('env2', ctx.currentTime);
      nodes.env2Source.start();
    } else if (!needEnv && nodes.env2Gain) {
      nodes.env2Source.stop();
      nodes.env2Source.disconnect();
      nodes.env2Gain.disconnect();
      nodes.env2Source = nodes.env2Gain = null;
    }
    for (const route of routes) {
      if (!voiceActive || route.kind === 'control') continue;
      const src = route.src === 'env2' ? nodes.env2Gain : lfoSourceNode();
      const dg = ctx.createGain();
      dg.gain.value = modContribution(route, 1);
      src.connect(dg);
      if (route.dst === 'filter.cutoff') {
        dg.connect(nodes.filter.detune); // セント単位 = 音楽的（対数）スケールの変調
      } else if (route.dst === 'oscA.pitch') {
        dg.connect(nodes.pitchMod);
      } else if (route.dst === 'oscA.level') {
        // 共通の入力で合計してから±1に収め、レベル倍率の基準1に加える。
        dg.connect(nodes.levelLimit);
      }
      modNodes.push({ src, dg, route });
    }
    // WT位置を揺らすつなぎが無い（外した・深さを0にした・手本やプリセットの読み込みで無くなった）ときは、
    // ノブの位置で読み直す。揺らしている間は audioDriveTick が「揺れた先の位置」を載せているので、そのままだと、
    // 止めたあとも揺れの途中の位置が音源に残る（表示はノブの位置へ戻るのに、音だけが違う）。
    // パッチをまとめて読み込むとき（applyPatch）も、項目の順番に関係なく、最後はここで正しい位置になる
    if (wtIsTable(patch['oscA.wave']) && (!voiceActive || !wtPosModRoute())) applyWtPos(patch['oscA.wtPos']);
    updateDriveTimer(); // 配線の増減・S&H⇔通常波形の切替でタイマーの要否が変わる
  }

  function currentAdsr(block) {
    return envelopeAdsr(patch, block);
  }

  function currentEnvValue(block, t) {
    const e = envelopes[block];
    if (e.on === null || t < e.on) return 0;
    const adsr = currentAdsr(block);
    if (e.off !== null && t >= e.off) return e.offValue * Math.exp(-3 * (t - e.off) / adsr.release);
    if (e.edited !== null && t >= e.edited) {
      return adsr.sustain + (e.editValue - adsr.sustain) * Math.exp(-3 * (t - e.edited) / adsr.decay);
    }
    return envValue(adsr, t - e.on, null);
  }

  // 発音中につなぎ直した場合も、進行中の位置から同じ軌道を再開する。
  function scheduleEnvelope(block, t) {
    const node = block === 'env2' ? nodes.env2Gain : nodes.ampGain;
    if (!node) return;
    const e = envelopes[block], adsr = currentAdsr(block), g = node.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(currentEnvValue(block, t), t);
    if (e.on === null) return;
    if (e.off !== null) {
      g.setTargetAtTime(0, t, adsr.release / 3);
      return;
    }
    const peak = e.on + adsr.attack;
    if (e.edited === null && peak > t) g.linearRampToValueAtTime(1, peak);
    g.setTargetAtTime(adsr.sustain, e.edited === null ? Math.max(t, peak) : t, adsr.decay / 3);
  }

  // 音源の時計で余韻を待つ。画面を閉じてAudioContextが休んでも早く切らない。
  function finishRelease() {
    clearTimeout(releaseTimer);
    if (ctx.state !== 'running' || !voiceActive || noteStack.length) return;
    const env = envelopes.ampEnv;
    const end = env.off + currentAdsr('ampEnv').release * 4;
    const remaining = end - ctx.currentTime;
    if (remaining > 0) {
      releaseTimer = setTimeout(finishRelease, Math.max(50, remaining * 1000));
    } else {
      voiceActive = false;
      applyUnison();
      applyOscB();
      applyModRouting();
    }
  }

  function noteFrequency(note) {
    return midiToFreq(note + patch['oscA.octave'] * 12 + patch['oscA.semi']);
  }

  // glide=true（発音中の音程移動）のときだけ短い平滑化をかける。
  // 無音からの新規ノートまで平滑化すると立ち上がりにピッチスイープ（チャープ）が乗るため
  function setFrequency(pitch, freq, glide) {
    const t = ctx.currentTime;
    if (glide) {
      pitch.setTargetAtTime(freq, t, 0.005);
    } else {
      pitch.cancelScheduledValues(t);
      pitch.setValueAtTime(freq, t);
    }
  }

  function setOscBPitch(note, glide) {
    const freq = midiToFreq(note + patch['oscB.semi']);
    for (const { osc } of oscBVoices.values()) setFrequency(osc.frequency, freq, glide);
  }

  function setPitch(note, glide) {
    setFrequency(nodes.noteHz.offset, noteFrequency(note), glide);
    setOscBPitch(note, glide);
    currentNote = note;
  }

  // ---- 公開API ----

  function noteOn(note) {
    if (!ensureAudio()) return;
    noteHolds = noteHoldPress(noteHolds, note);
    noteStack = noteStackPush(noteStack, note);
    const t = ctx.currentTime;
    clearTimeout(releaseTimer);
    setPitch(note, currentEnvValue('ampEnv', t) > 0.01);
    for (const [block, e] of Object.entries(envelopes)) {
      const cur = currentEnvValue(block, t);
      e.on = t - cur * currentAdsr(block).attack;
      e.off = e.edited = null;
      scheduleEnvelope(block, t);
    }
    if (!voiceActive) {
      voiceActive = true;
      applyUnison();
      applyOscB(true);
      applyModRouting();
    }
    if (needsAudioDrive()) audioDriveTick();
  }

  function noteOff(note) {
    if (!ctx) return;
    // 別の入力（鍵盤か試聴フレーズ）が同じ音をまだ押さえていれば、音は止めない
    const hold = noteHoldRelease(noteHolds, note);
    noteHolds = hold.holds;
    if (!hold.released) return;
    noteStack = noteStackRemove(noteStack, note);
    if (noteStack.length > 0) {
      // 後着優先: 残っている一番新しい鍵にレガートで戻る（エンベロープは継続）
      if (note === currentNote) setPitch(noteStack[noteStack.length - 1], true);
      return;
    }
    const t = ctx.currentTime;
    for (const [block, e] of Object.entries(envelopes)) {
      e.offValue = currentEnvValue(block, t);
      e.off = t;
      scheduleEnvelope(block, t);
    }
    finishRelease();
  }

  function applyParam(id, value) {
    const def = paramById(id);
    if (!def) return;
    if (id === 'oscB.wave' && !def.values.some((wave) => wave.v === value)) return;
    if (id === 'oscB.level' && !Number.isFinite(value)) return;
    if (OSC_UNISON_IDS.includes(id) || id === 'oscB.semi') {
      if (!Number.isFinite(value)) return;
      value = Math.round(value);
    }
    value = def.type === 'float' || def.type === 'int' ? clampParam(id, value) : value;
    const prev = patch[id];
    const [block, field] = id.split('.');
    const e = envelopes[block];
    const t = ctx ? ctx.currentTime : 0;
    const held = e && currentEnvValue(block, t);
    patch[id] = value;
    if (!nodes || ctx.state === 'closed') return;
    if (prev === value) return;
    if (e) {
      if (e.on === null) return;
      if (e.off === null) {
        e.editValue = held;
        e.edited = t;
      } else {
        if (field !== 'release') return;
        e.offValue = held;
        e.off = t;
      }
      scheduleEnvelope(block, t);
      if (block === 'ampEnv' && e.off !== null) finishRelease();
      return;
    }
    if (MOD_SOURCE[block]) {
      const m = field === 'amt' && modNodes.find((x) => x.route.slot === block);
      // 既存の線はゲインだけを滑らかに変える。深さ0との行き来では、音声ノード自体を外す・作る必要がある。
      if (m && value !== 0) {
        m.route.amt = value;
        smoothSet(m.dg.gain, modContribution(m.route, 1), def.smoothing);
      } else {
        applyModRouting();
      }
      return;
    }
    switch (id) {
      case 'oscA.wave':
        applyWave(value);
        updateDriveTimer(); // wtPosルートが実際に音へ効く波形かどうかが変わる
        break;
      case 'oscA.wtPos':
        // 変調中はaudioDriveTickが実効値で更新するため、手動値の直接適用はしない
        if (wtIsTable(patch['oscA.wave']) && !wtPosModRoute()) applyWtPos(value);
        break;
      case 'oscA.octave':
      case 'oscA.semi':
        if (currentNote !== null) setFrequency(nodes.noteHz.offset, noteFrequency(currentNote), true);
        break;
      case 'oscA.fine':
        for (const voice of mainVoices) {
          if (!voice) continue;
          for (const { osc } of voice.frames) smoothSet(osc.detune, value + voice.offset, def.smoothing);
        }
        if (nodes.sub) smoothSet(nodes.sub.source.detune, value - 1200, def.smoothing);
        break;
      case 'oscA.unison':
      case 'oscA.detune': applyUnison(); break;
      case 'oscA.sub':
      case 'oscA.noise': applyLayerLevels(); break;
      case 'oscA.level':
      case 'oscB.level':
        smoothSet(nodes.oscMix.gain, patch['oscA.level'] * oscMixLevels(patch['oscB.level']).a, def.smoothing);
        if (id === 'oscB.level') applyOscB();
        break;
      case 'oscB.semi':
        if (currentNote !== null) setOscBPitch(currentNote, true);
        break;
      case 'oscB.wave': applyOscB(); break;
      case 'filter.type':
      case 'filter.cutoff':
      case 'filter.reso': applyFilter(); break;
      case 'lfo1.shape': {
        applyLfoShape(nodes.lfoOsc, value);
        applyModRouting(); // S&H⇔通常波形で変調元ノードが替わる
        break;
      }
      case 'lfo1.rateHz': {
        // 「旧レート」で現在位相を確定してからアンカーを切り直す（patchは既に新値のため
        // mirrorLfoPhase()は使えない）。周波数は即時切替にして、OscillatorNodeの位相
        // 連続性とミラー計算を厳密に一致させる（平滑化すると収束期間ぶんの位相差が残留する）
        const t = ctx.currentTime;
        lfoPhase.phase0 = lfoPhase.phase0 + (t - lfoPhase.tRef) * prev;
        lfoPhase.tRef = t;
        nodes.lfoOsc.frequency.cancelScheduledValues(t);
        nodes.lfoOsc.frequency.setValueAtTime(value, t);
        break;
      }
      case 'master.gain': smoothSet(nodes.masterGain.gain, value, def.smoothing); break;
    }
  }

  // wtPos宛のアクティブな変調ルート（control-rate）を返す
  function wtPosModRoute() {
    return routes.find((r) => r.kind === 'control' && r.dst === 'oscA.wtPos') || null;
  }

  // ---- 試聴フレーズ再生（レシピの目標音・クイズのA/B聴き比べ用） ----

  let phraseTimers = [];
  let phraseNotes = new Set();
  let restorePatch = null; // 一時差し替え前のパッチ。中断時に必ず復元するため、タイマーとは別に保持する

  // 再生中の一時パッチ差し替えが有効かどうか（UIロックの判定に使う）
  function auditioning() {
    return restorePatch !== null;
  }

  function stopPhrase() {
    for (const t of phraseTimers) clearTimeout(t);
    phraseTimers = [];
    for (const n of phraseNotes) noteOff(n);
    phraseNotes.clear();
    // 保留中の一時パッチがあれば、途中で打ち切られても必ずここで復元する。
    // タイマーだけに任せると、再生中に別の操作で中断されたとき復元処理ごと消えてしまい、
    // 作業中の音がお手本パッチのまま固定されてしまう
    if (restorePatch) {
      applyPatch(restorePatch);
      restorePatch = null;
    }
  }

  // audition: { notes: MIDIノート番号列, dur: 1音の長さ秒 }
  // opts.patch: 一時的に差し替えるパッチ（再生後に元へ戻す）。opts.onDone: 完了コールバック。
  // opts.onNoteOn(i, note): 各ノートの発音タイミングで呼ぶ（お手本ゴーストの撮影予約などに使う）
  function playPhrase(audition, opts) {
    if (!ensureAudio()) return;
    stopPhrase();
    const o = opts || {};
    if (o.patch) {
      restorePatch = getPatch();
      applyPatch(o.patch);
    }
    const dur = audition.dur;
    const gap = 0.08;
    audition.notes.forEach((note, i) => {
      phraseTimers.push(setTimeout(() => {
        phraseNotes.add(note);
        noteOn(note);
        if (o.onNoteOn) o.onNoteOn(i, note);
      }, i * (dur + gap) * 1000));
      phraseTimers.push(setTimeout(() => {
        phraseNotes.delete(note);
        noteOff(note);
        if (o.onNoteOff) o.onNoteOff(i, note);
      }, (i * (dur + gap) + dur) * 1000));
    });
    // リリースの尾が鳴り終わってからパッチを戻す（戻しが早いと余韻の音色が変わってしまう）
    const tail = Math.min(2, (o.patch || patch)['ampEnv.release'] || 0.3);
    const total = (audition.notes.length * (dur + gap) + tail) * 1000 + 60;
    phraseTimers.push(setTimeout(() => {
      if (restorePatch) { applyPatch(restorePatch); restorePatch = null; }
      if (o.onDone) o.onDone();
    }, total));
    return total;
  }

  function applyPatch(dict) {
    for (const [id, v] of Object.entries(dict)) applyParam(id, v);
  }

  function getPatch() {
    return Object.assign({}, patch);
  }

  // 自分の音のパッチ。お手本の試聴中（一時的にお手本へ差し替えている間）も、差し替える前のパッチを返す。
  // 画面が「自分の設定」を描くのに使う（試聴中に getPatch() で描くと、お手本の値＝答えが見えてしまう）
  function getOwnPatch() {
    return Object.assign({}, restorePatch || patch);
  }

  // LFOの未ラップ位相（S&Hの周期番号にも使うため 0..1 に折り返さない）
  function mirrorLfoPhase(t) {
    return lfoPhase.phase0 + (t - lfoPhase.tRef) * patch['lfo1.rateHz'];
  }

  // 実際に「聴こえている」時刻。可視化はこの時刻でミラー計算する
  // （iOS/Bluetoothでは出力遅延が100ms超あり、補正しないと線の脈動と音がズレる）
  function audibleTime() {
    if (!ctx) return 0;
    return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
  }

  // 音側の変調駆動（buildGraph後は独立タイマーで常時動く。rAF停止中も凍結しない）。
  // S&HのConstantSource更新とwtPos変調適用を ctx.currentTime 基準（=これから鳴る音）で行う
  function audioDriveTick() {
    if (!nodes) return;
    const tNow = ctx.currentTime;
    const lfoValNow = lfoValue(patch['lfo1.shape'], mirrorLfoPhase(tNow), 1);
    if (patch['lfo1.shape'] === 'sh') {
      nodes.shSrc.offset.setTargetAtTime(lfoValNow, tNow, 0.002);
    }
    if (wtPosModRoute() && wtIsTable(patch['oscA.wave'])) {
      applyWtPos(modulatedWtPos(patch, routes, { lfo1: lfoValNow, env2: currentEnvValue('env2', tNow) }));
    }
  }

  // 可視化用ミラー（viz.jsの単一rAFループから毎フレーム呼ばれる。副作用なし）。
  // 「聴こえている時刻」（出力遅延を引いた過去）で評価するため、線の脈動と音が一致する
  function controlTick() {
    if (!ctx) return null;
    const tAud = audibleTime();
    const lfoPhaseNow = mirrorLfoPhase(tAud);
    const lfoVal = lfoValue(patch['lfo1.shape'], lfoPhaseNow, 1);
    const values = { lfo1: lfoVal, env2: currentEnvValue('env2', tAud) };
    const envMirror = (block) => {
      const { on, off } = envelopes[block];
      return { envVal: currentEnvValue(block, tAud), envT: on === null ? null : tAud - on,
        envOffT: off === null || off >= tAud ? null : tAud - off };
    };
    return { ...envMirror('ampEnv'), env2: envMirror('env2'), values, lfoVal, lfoPhase: lfoPhaseNow,
      wtPosEffective: modulatedWtPos(patch, routes, values), routes };
  }

  return {
    ensureAudio,
    noteOn,
    noteOff,
    playPhrase,
    stopPhrase,
    get auditioning() { return auditioning(); },
    applyParam,
    applyPatch,
    getPatch,
    get ownPatch() { return getOwnPatch(); },
    controlTick,
    audibleTime,
    get taps() { return nodes ? { osc: nodes.tapOsc, filter: nodes.tapFilter, amp: nodes.tapAmp, out: nodes.tapOut } : null; },
    get ready() { return !!nodes && ctx.state !== 'closed'; },
    get playing() { return noteStack.length > 0; },
    get audioCtx() { return ctx; },
  };
})();
