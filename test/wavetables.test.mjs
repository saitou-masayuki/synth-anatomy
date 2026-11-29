import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// wavetables.js（純粋データ生成）を vm で評価する。
// 波形の選択肢（content-params.js の oscA.wave）との対応も確かめるので、同じ vm で評価する
const ctx = createContext({});
for (const file of ['../content-params.js', '../wavetables.js']) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
const { WAVETABLES, wtFrameMix } = ctx;

// vm コンテキスト（別realm）由来のオブジェクトはプロトタイプが異なり deepEqual が
// 通らないため、プレーンな同realmオブジェクトに変換してから比較する
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

// ---- テーブル構造 ----

test('教材テーブル「ベーシック」が存在し4フレーム持つ', () => {
  const t = WAVETABLES['wt.basic'];
  assert.ok(t, 'wt.basic がない');
  assert.equal(t.frames.length, 4);
  assert.equal(t.frameNames.length, 4);
});

test('全フレームがDCゼロ・同一長の倍音配列を持つ', () => {
  for (const [name, t] of Object.entries(WAVETABLES)) {
    for (const f of t.frames) {
      assert.ok(Array.isArray(f.real) && Array.isArray(f.imag), `${name}: real/imagがない`);
      assert.equal(f.real.length, f.imag.length, `${name}: real/imagの長さ不一致`);
      assert.ok(f.real.length >= 64, `${name}: 倍音数が少なすぎる`);
      assert.equal(f.real[0], 0, `${name}: DC(real[0])が非ゼロ`);
      assert.equal(f.imag[0], 0, `${name}: DC(imag[0])が非ゼロ`);
    }
  }
});

test('ベーシックのフレーム0は純粋なサイン波', () => {
  const f = WAVETABLES['wt.basic'].frames[0];
  assert.ok(Math.abs(f.imag[1] - 1) < 1e-9, '基音が1でない');
  for (let n = 2; n < f.imag.length; n++) {
    assert.equal(f.imag[n], 0, `倍音${n}が非ゼロ`);
  }
});

test('ノコギリ波フレームは全倍音、矩形波フレームは奇数倍音のみ', () => {
  const t = WAVETABLES['wt.basic'];
  const saw = t.frames[t.frameNames.indexOf('saw')];
  const square = t.frames[t.frameNames.indexOf('square')];
  assert.ok(Math.abs(saw.imag[2]) > 0, 'ノコギリ波に2倍音がない');
  assert.ok(Math.abs(saw.imag[3]) > 0, 'ノコギリ波に3倍音がない');
  assert.equal(square.imag[2], 0, '矩形波に2倍音がある');
  assert.ok(Math.abs(square.imag[3]) > 0, '矩形波に3倍音がない');
});

test('倍音振幅は次数とともに減衰する（帯域整合性）', () => {
  const t = WAVETABLES['wt.basic'];
  const saw = t.frames[t.frameNames.indexOf('saw')];
  assert.ok(Math.abs(saw.imag[1]) > Math.abs(saw.imag[8]));
  assert.ok(Math.abs(saw.imag[8]) > Math.abs(saw.imag[64]));
});

test('WAVETABLESは純粋データ（JSON往復で恒等・関数を含まない）', () => {
  const plain = JSON.parse(JSON.stringify(WAVETABLES));
  assert.deepEqual(plain, JSON.parse(JSON.stringify(plain)));
});

// ---- クロスフェード位置計算 ----

test('wtFrameMix: 端点では単一フレームになる', () => {
  assert.deepEqual(plain(wtFrameMix(0, 4)), { lo: 0, hi: 1, mix: 0 });
  assert.deepEqual(plain(wtFrameMix(1, 4)), { lo: 2, hi: 3, mix: 1 });
});

test('wtFrameMix: 中間位置は隣接2フレームの補間', () => {
  assert.deepEqual(plain(wtFrameMix(0.5, 4)), { lo: 1, hi: 2, mix: 0.5 });
  const r = wtFrameMix(1 / 3, 4);
  assert.equal(r.lo, 1);
  assert.equal(r.hi, 2);
  assert.ok(Math.abs(r.mix) < 1e-9);
});

test('wtFrameMix: mixは常に0..1、範囲外posはクランプ', () => {
  for (const pos of [-0.5, 0, 0.25, 0.7, 1, 1.5]) {
    const r = wtFrameMix(pos, 4);
    assert.ok(r.mix >= 0 && r.mix <= 1, `pos=${pos}: mix範囲外`);
    assert.ok(r.lo >= 0 && r.hi < 4 && r.hi === r.lo + 1, `pos=${pos}: フレーム番号が不正`);
  }
});

// ===== ウェーブテーブルを増やす（2026-11-29・段階1） =====
// テーブルは4種類。音源・説明文・答え合わせ・表示が、ここの関数とデータから同じ答えを取る

const NEW_TABLES = ['wt.pulse', 'wt.harm', 'wt.vowel'];
const amp = (frame, n) => Math.hypot(frame.real[n], frame.imag[n]);
const rms = (xs) => Math.sqrt(xs.reduce((a, v) => a + v * v, 0) / xs.length);

// ---- テーブルの一覧 ----

test('ウェーブテーブルは4種類で、波形の選択肢（oscA.wave）の「wt.〜」と1対1で対応する', () => {
  assert.deepEqual(Object.keys(WAVETABLES), ['wt.basic', 'wt.pulse', 'wt.harm', 'wt.vowel']);
  const options = ctx.paramById('oscA.wave').values;
  const tableOptions = options.filter((o) => o.v.startsWith('wt.'));
  assert.deepEqual(plain(tableOptions.map((o) => o.v)), Object.keys(WAVETABLES));
  for (const o of tableOptions) {
    // 選択肢の名前は「WT」＋テーブルの短い名前。短い名前は日本語で5字まで
    assert.equal(o.name, 'WT' + WAVETABLES[o.v].name, `${o.v}: 選択肢の名前がテーブルの名前と違う`);
    assert.ok(WAVETABLES[o.v].name.length <= 5, `${o.v}: 名前が長い`);
    assert.ok(o.short && o.short.length > 0, `${o.v}: 一言の説明が無い`);
  }
  // 以前からある選択肢の値は変えない（保存した音・既存のクエストが、そのまま動く）
  assert.deepEqual(plain(options.slice(0, 5).map((o) => o.v)), ['sine', 'tri', 'saw', 'square', 'wt.basic']);
});

test('新しいテーブルは5フレーム以上', () => {
  for (const id of NEW_TABLES) {
    assert.ok(WAVETABLES[id].frames.length >= 5, `${id}: フレームが ${WAVETABLES[id].frames.length} 枚しかない`);
  }
});

test('どのテーブルも、フレームごとの短い名前・位置で起きることの一言・混ぜ方の決まりを持つ', () => {
  for (const [id, t] of Object.entries(WAVETABLES)) {
    assert.equal(t.frameLabels.length, t.frames.length, `${id}: frameLabels の数がフレームと違う`);
    assert.equal(t.frameNames.length, t.frames.length, `${id}: frameNames の数がフレームと違う`);
    for (const label of t.frameLabels) assert.ok(typeof label === 'string' && label.length > 0 && label.length <= 4, `${id}: 名前「${label}」`);
    assert.ok(typeof t.morph === 'string' && t.morph.length > 0, `${id}: morph が無い`);
    assert.ok(['power', 'linear'].includes(t.fade), `${id}: fade=${t.fade}`);
  }
});

test('ベーシックの並びと混ぜ方は以前のまま（保存した音が同じ音で鳴る）', () => {
  const t = WAVETABLES['wt.basic'];
  assert.deepEqual(plain(t.frameNames), ['sine', 'tri', 'saw', 'square']);
  assert.equal(t.fade, 'power');
});

// ---- ウェーブテーブルかどうか ----

test('wtIsTable: テーブルの値だけ true（基本波形・知らない値・オブジェクトの組み込みの名前は false）', () => {
  for (const id of Object.keys(WAVETABLES)) assert.equal(ctx.wtIsTable(id), true, id);
  for (const v of ['sine', 'tri', 'saw', 'square', 'wt.none', '', undefined, null, 'constructor', 'toString', '__proto__']) {
    assert.equal(ctx.wtIsTable(v), false, String(v));
  }
});

test('wtSource: 基本波形はベーシックの決まった1枚、テーブルはそのテーブル（位置で読む）', () => {
  assert.equal(ctx.wtSource('sine').id, 'wt.basic');
  assert.equal(ctx.wtSource('sine').frame, 0);
  assert.equal(ctx.wtSource('square').frame, 3);
  assert.equal(ctx.wtSource('saw').table, WAVETABLES['wt.basic']);
  for (const id of Object.keys(WAVETABLES)) {
    const s = ctx.wtSource(id);
    assert.equal(s.id, id);
    assert.equal(s.table, WAVETABLES[id]);
    assert.equal(s.frame, null, `${id}: テーブルは固定のフレームを持たない`);
  }
  // 知らない値は、以前と同じくノコギリで鳴らす
  assert.equal(ctx.wtSource('unknown').frame, 2);
});

// ---- 各テーブルの中身 ----

test('パルスの表: 先頭は矩形と同じ倍音で、進むほど幅が細くなり、最後は幅10%', () => {
  const t = WAVETABLES['wt.pulse'];
  const square = WAVETABLES['wt.basic'].frames[3];
  for (let n = 0; n < square.imag.length; n++) {
    assert.ok(Math.abs(t.frames[0].real[n] - square.real[n]) < 1e-9, `倍音${n}: コサイン成分が矩形と違う`);
    assert.ok(Math.abs(t.frames[0].imag[n] - square.imag[n]) < 1e-9, `倍音${n}: サイン成分が矩形と違う`);
  }
  assert.equal(t.frameNames[0], 'square');
  assert.deepEqual(plain(t.frameNames.slice(1)), Array.from({ length: t.frames.length - 1 }, () => null));
  // 9枚・5%刻み。課題のお手本（WT位置75% = 幅20% のフレームのちょうど上）がこの並びに頼っているので、固定する
  assert.deepEqual(plain(t.frameLabels), ['50%', '45%', '40%', '35%', '30%', '25%', '20%', '15%', '10%']);
  // 上にいる時間の割合（パルスの幅）を、1周期の形から数える
  const width = (frame) => {
    const w = ctx.wtFrameWave(frame, 1000);
    const mid = (Math.max(...w) + Math.min(...w)) / 2;
    return w.filter((v) => v > mid).length / w.length;
  };
  let prev = 1;
  t.frames.forEach((frame, i) => {
    const wd = width(frame);
    assert.ok(Math.abs(wd - parseInt(t.frameLabels[i], 10) / 100) < 0.01, `フレーム${i}: 幅 ${wd} が名前「${t.frameLabels[i]}」と違う`);
    assert.ok(wd < prev, `フレーム${i}: 幅が細くなっていない`);
    prev = wd;
  });
  // 幅が50%でないパルスは、偶数番目の倍音も持つ
  assert.ok(amp(t.frames[4], 2) > 0.05);
});

test('倍音の表: k枚目は倍音がちょうどk本（1枚目はサイン、最後は8本）', () => {
  const t = WAVETABLES['wt.harm'];
  assert.equal(t.frames.length, 8);
  t.frames.forEach((frame, i) => {
    const count = frame.imag.filter((v, n) => amp(frame, n) > 1e-12).length;
    assert.equal(count, i + 1, `${i + 1}枚目の倍音の数`);
    for (let n = 1; n <= i + 1; n++) assert.ok(amp(frame, n) > 0, `${i + 1}枚目: 倍音${n}が無い`);
    assert.equal(t.frameLabels[i], (i + 1) + '本');
  });
  assert.equal(t.frameNames[0], 'sine');
  // 1枚目は、ベーシックのサインと同じ（同じ音）
  assert.deepEqual(plain(t.frames[0]), plain(WAVETABLES['wt.basic'].frames[0]));
});

test('母音の表: い・え・あ・お・うの順で、それぞれの響きの山（フォルマント）の近くの倍音が両隣より大きい', () => {
  const t = WAVETABLES['wt.vowel'];
  assert.deepEqual(plain(t.frameLabels), ['い', 'え', 'あ', 'お', 'う']);
  // 山の高さ（Hz）。基準の高さ（WT_VOWEL_BASE_HZ）で弾いたときの位置
  const formants = { 'い': [300, 2300], 'え': [480, 1900], 'あ': [780, 1200], 'お': [480, 850], 'う': [320, 1250] };
  const base = ctx.WT_VOWEL_BASE_HZ;
  assert.ok(base > 100 && base < 140, '基準の高さは鍵盤のいちばん低いド（C3）のあたり');
  t.frames.forEach((frame, i) => {
    for (const hz of formants[t.frameLabels[i]]) {
      let found = false;
      for (let n = 2; n < 40; n++) {
        if (Math.abs(n * base - hz) <= base && amp(frame, n) > amp(frame, n - 1) && amp(frame, n) > amp(frame, n + 1)) found = true;
      }
      assert.ok(found, `「${t.frameLabels[i]}」: ${hz}Hz の近くに山が無い`);
    }
    assert.ok(amp(frame, 1) > 0, '基音がある（鍵盤の高さで鳴る）');
  });
  assert.deepEqual(plain(t.frameNames), [null, null, null, null, null]);
});

// ---- 混ぜ方（音源と表示が同じ計算を使う） ----

test('wtFadeGains: 等パワーは cos / sin、直線は 1-mix / mix', () => {
  const p = ctx.wtFadeGains('power', 0.5);
  assert.ok(Math.abs(p.lo - Math.SQRT1_2) < 1e-12 && Math.abs(p.hi - Math.SQRT1_2) < 1e-12);
  assert.deepEqual(plain(ctx.wtFadeGains('power', 0)), { lo: 1, hi: 0 });
  assert.deepEqual(plain(ctx.wtFadeGains('linear', 0.25)), { lo: 0.75, hi: 0.25 });
  assert.deepEqual(plain(ctx.wtFadeGains('linear', 1)), { lo: 0, hi: 1 });
});

test('wtFrameWave: 1周期の形を、最大の高さ1にそろえて返す（音源の PeriodicWave と同じ決まり）', () => {
  const sine = ctx.wtFrameWave(WAVETABLES['wt.basic'].frames[0], 8);
  // imag = サイン成分。先頭は0から上がる
  const expected = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];
  sine.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-9, `サイン ${i}: ${v}`));
  // real = コサイン成分。先頭が最大
  const cosFrame = ctx.wtBlankFrame();
  cosFrame.real[1] = 0.3;
  const cos = ctx.wtFrameWave(cosFrame, 4);
  [1, 0, -1, 0].forEach((v, i) => assert.ok(Math.abs(cos[i] - v) < 1e-9, `コサイン ${i}: ${cos[i]}`));
  // 倍音の大きさが違っても、最大の高さは1（音源は波形ごとに最大値でそろえる）
  for (const [id, t] of Object.entries(WAVETABLES)) {
    t.frames.forEach((frame, i) => {
      const w = ctx.wtFrameWave(frame, 1024);
      const peak = Math.max(...w.map(Math.abs));
      assert.ok(Math.abs(peak - 1) < 1e-9, `${id} フレーム${i}: 最大の高さ ${peak}`);
    });
  }
  // ノコギリは、だんだん上がって周期の真ん中で一気に下がる向き
  const saw = ctx.wtFrameWave(WAVETABLES['wt.basic'].frames[2], 64);
  assert.ok(saw[16] > 0 && saw[30] > saw[16] && saw[34] < 0 && saw[48] < 0);
});

test('wtWaveAt: フレームのちょうど上ではそのフレームの形、間は隣の2枚を混ぜた形', () => {
  const N = 64;
  const close = (a, b, msg) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${msg} [${i}] ${v} vs ${b[i]}`));
  for (const [id, t] of Object.entries(WAVETABLES)) {
    const last = t.frames.length - 1;
    close(ctx.wtWaveAt(id, 0, N), ctx.wtFrameWave(t.frames[0], N), `${id} 0%`);
    close(ctx.wtWaveAt(id, 1, N), ctx.wtFrameWave(t.frames[last], N), `${id} 100%`);
    // 0枚目と1枚目のちょうど真ん中
    const a = ctx.wtFrameWave(t.frames[0], N), b = ctx.wtFrameWave(t.frames[1], N);
    const g = ctx.wtFadeGains(t.fade, 0.5);
    close(ctx.wtWaveAt(id, 0.5 / last, N), a.map((v, i) => g.lo * v + g.hi * b[i]), `${id} 中間`);
  }
  // 基本波形は、WT位置に関係なくその波形
  close(ctx.wtWaveAt('square', 0.37, N), ctx.wtFrameWave(WAVETABLES['wt.basic'].frames[3], N), '矩形');
  close(ctx.wtWaveAt('sine', 1, N), ctx.wtFrameWave(WAVETABLES['wt.basic'].frames[0], N), 'サイン');
});

test('新しいテーブルは、隣のフレームと混ぜても音量がへこまない・ふくらまない（±1.5dB）', () => {
  // 位置の途中は、隣の2枚を混ぜた音。倍音の向きがそろっていないと、途中で打ち消し合って音量が波打つ。
  // 混ぜ方を等パワーにすると、よく似た隣どうしでは約3dBふくらむ（だから新しいテーブルは直線で混ぜる）
  for (const id of NEW_TABLES) {
    const t = WAVETABLES[id];
    for (let i = 0; i + 1 < t.frames.length; i++) {
      const last = t.frames.length - 1;
      const mid = rms(ctx.wtWaveAt(id, (i + 0.5) / last, 512));
      const ends = (rms(ctx.wtWaveAt(id, i / last, 512)) + rms(ctx.wtWaveAt(id, (i + 1) / last, 512))) / 2;
      const db = 20 * Math.log10(mid / ends);
      assert.ok(Math.abs(db) <= 1.5, `${id} ${t.frameLabels[i]}→${t.frameLabels[i + 1]}: 中間の音量が ${db.toFixed(2)}dB ずれる`);
    }
  }
});

test('どのフレームも、ノコギリと比べて極端に小さな音にならない（-6dB まで）', () => {
  const saw = rms(ctx.wtWaveAt('saw', 0, 512));
  for (const id of NEW_TABLES) {
    WAVETABLES[id].frames.forEach((frame, i) => {
      const db = 20 * Math.log10(rms(ctx.wtFrameWave(frame, 512)) / saw);
      assert.ok(db >= -6, `${id} ${WAVETABLES[id].frameLabels[i]}: ノコギリより ${db.toFixed(1)}dB`);
    });
  }
});

// ---- 倍音の量（「フィルターを動かしても音色が変わらない素材か」の判断に使う） ----

test('wtSpectrumAt: その位置で鳴る音の、倍音ごとの大きさ', () => {
  const sine = ctx.wtSpectrumAt('sine', 0.5);
  assert.ok(Math.abs(sine[1] - 1) < 1e-9);
  assert.ok(sine.slice(2).every((v) => v === 0));
  // ベーシックの0%はサイン、100%は矩形（偶数番目が無い）
  assert.ok(ctx.wtSpectrumAt('wt.basic', 0).slice(2).every((v) => v < 1e-12));
  const sq = ctx.wtSpectrumAt('wt.basic', 1);
  assert.ok(sq[2] < 1e-12 && sq[3] > 0.1);
  // 倍音の表の100%は8本
  const h = ctx.wtSpectrumAt('wt.harm', 1);
  assert.equal(h.filter((v) => v > 1e-9).length, 8);
});

test('wtHarmonicRatio: 基音に対する、2番目より上の倍音の量。サインは0で、倍音が増えるほど大きい', () => {
  assert.equal(ctx.wtHarmonicRatio('sine', 0), 0);
  assert.equal(ctx.wtHarmonicRatio('wt.basic', 0), 0);
  assert.equal(ctx.wtHarmonicRatio('wt.harm', 0), 0);
  assert.ok(ctx.wtHarmonicRatio('tri', 0) > 0.1);
  assert.ok(ctx.wtHarmonicRatio('saw', 0) > ctx.wtHarmonicRatio('tri', 0));
  // ベーシックは、サインから三角へ進むあいだ、位置とともに増え続ける（境目を位置で決められる）
  let prev = -1;
  for (let pos = 0; pos <= 0.33; pos += 0.01) {
    const r = ctx.wtHarmonicRatio('wt.basic', pos);
    assert.ok(r > prev, `位置 ${pos}`);
    prev = r;
  }
  // パルスと母音の表は、どの位置でも倍音が多い
  for (const pos of [0, 0.3, 0.7, 1]) {
    assert.ok(ctx.wtHarmonicRatio('wt.pulse', pos) > 0.3, `パルス ${pos}`);
    assert.ok(ctx.wtHarmonicRatio('wt.vowel', pos) > 0.3, `母音 ${pos}`);
  }
});

// ---- 基本波形と同じ音になる位置（答え合わせで「同じ音なのに不正解」を出さないため） ----

test('wtClassicAt: 位置が「基本波形と同じ形のフレーム」のちょうど上なら、その波形のIDを返す', () => {
  const TOL = 0.06; // フレーム0.06枚ぶん（ベーシックならノブの回転量で2%）
  assert.equal(ctx.wtClassicAt('wt.basic', 0, TOL), 'sine');
  assert.equal(ctx.wtClassicAt('wt.basic', 0.33, TOL), 'tri');
  assert.equal(ctx.wtClassicAt('wt.basic', 0.667, TOL), 'saw');
  assert.equal(ctx.wtClassicAt('wt.basic', 0.985, TOL), 'square');
  assert.equal(ctx.wtClassicAt('wt.basic', 0.94, TOL), null);
  assert.equal(ctx.wtClassicAt('wt.basic', 0.5, TOL), null);
  // 新しいテーブルは、基本波形と同じ形のフレームだけ（パルスの幅50%＝矩形、倍音1本＝サイン）
  assert.equal(ctx.wtClassicAt('wt.pulse', 0, TOL), 'square');
  assert.equal(ctx.wtClassicAt('wt.pulse', 0.005, TOL), 'square');
  assert.equal(ctx.wtClassicAt('wt.pulse', 0.02, TOL), null);
  assert.equal(ctx.wtClassicAt('wt.pulse', 1, TOL), null);
  assert.equal(ctx.wtClassicAt('wt.harm', 0, TOL), 'sine');
  assert.equal(ctx.wtClassicAt('wt.harm', 1, TOL), null);
  for (const pos of [0, 0.25, 0.5, 0.75, 1]) assert.equal(ctx.wtClassicAt('wt.vowel', pos, TOL), null);
  assert.equal(ctx.wtClassicAt('saw', 0, TOL), null);
});

// ---- 表示（全フレームを重ねて並べ、今の位置を目立たせる） ----

test('wtNearestFrame: 位置にいちばん近いフレームの番号', () => {
  assert.equal(ctx.wtNearestFrame(0, 4), 0);
  assert.equal(ctx.wtNearestFrame(0.33, 4), 1);
  assert.equal(ctx.wtNearestFrame(0.49, 4), 1);
  assert.equal(ctx.wtNearestFrame(0.51, 4), 2);
  assert.equal(ctx.wtNearestFrame(1, 9), 8);
  assert.equal(ctx.wtNearestFrame(-1, 9), 0);
  assert.equal(ctx.wtNearestFrame(2, 9), 8);
});

test('wtStackLayout: 手前（0枚目）は左下、奥（最後）は右上に並び、どのフレームも表示の中に収まる', () => {
  for (const [w, h] of [[220, 96], [120, 64], [343, 64]]) {
    for (const count of [4, 5, 8, 9]) {
      const L = ctx.wtStackLayout(count, 0.5, w, h);
      assert.equal(L.frames.length, count);
      assert.ok(L.waveW > w * 0.4 && L.amp >= 6, `${w}x${h}: 波が小さすぎる`);
      for (let i = 0; i < count; i++) {
        const f = L.frames[i];
        assert.ok(f.x >= 0 && f.x + L.waveW <= w + 1e-9, `${w}x${h} ${count}枚の${i}: 横にはみ出す`);
        assert.ok(f.y - L.amp >= 0 && f.y + L.amp <= h + 1e-9, `${w}x${h} ${count}枚の${i}: 縦にはみ出す`);
        if (i > 0) {
          assert.ok(f.x > L.frames[i - 1].x, '奥ほど右');
          assert.ok(f.y < L.frames[i - 1].y, '奥ほど上');
        }
      }
    }
  }
});

test('wtStackLayout: 今の位置は、0%なら手前のフレーム、100%なら奥のフレームに重なり、間はその間を進む', () => {
  const at = (pos) => ctx.wtStackLayout(5, pos, 200, 80);
  const base = at(0);
  assert.deepEqual(plain(at(0).now), plain(base.frames[0]));
  assert.deepEqual(plain(at(1).now), plain(base.frames[4]));
  assert.deepEqual(plain(at(0.5).now), plain(base.frames[2]));
  const q = at(0.125).now; // 0枚目と1枚目のちょうど真ん中
  assert.ok(Math.abs(q.x - (base.frames[0].x + base.frames[1].x) / 2) < 1e-9);
  assert.ok(Math.abs(q.y - (base.frames[0].y + base.frames[1].y) / 2) < 1e-9);
  // 範囲の外は端に止める
  assert.deepEqual(plain(at(-0.5).now), plain(base.frames[0]));
  assert.deepEqual(plain(at(1.5).now), plain(base.frames[4]));
});
