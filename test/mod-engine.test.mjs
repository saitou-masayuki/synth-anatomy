import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

// mod-engine.js は content-params.js の MOD_DESTS を参照するため、両方を同じ vm で評価する
const ctx = createContext({});
for (const file of ['../content-params.js', '../mod-engine.js']) {
  runInContext(readFileSync(new URL(file, import.meta.url), 'utf8'), ctx);
}
const {
  lfoValue, envValue, resolveModRoutes, modContribution, modAssignChanges, modUnassignChanges, modWiredDest,
  noteStackPush, noteStackRemove, noteHoldPress, noteHoldRelease, midiToFreq, defaultPatch,
} = ctx;

function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

// ---- LFO波形数式（音の実体とモジュレーション線の脈動が同じ式を使う） ----

test('サインLFO: 周期の要所で正しい値', () => {
  assert.ok(Math.abs(lfoValue('sine', 0, 1)) < 1e-9);
  assert.ok(Math.abs(lfoValue('sine', 0.25, 1) - 1) < 1e-9);
  assert.ok(Math.abs(lfoValue('sine', 0.75, 1) + 1) < 1e-9);
});

test('三角LFO: 0→1→0→-1→0 の往復', () => {
  assert.ok(Math.abs(lfoValue('tri', 0, 1)) < 1e-9);
  assert.ok(Math.abs(lfoValue('tri', 0.25, 1) - 1) < 1e-9);
  assert.ok(Math.abs(lfoValue('tri', 0.5, 1)) < 1e-9);
  assert.ok(Math.abs(lfoValue('tri', 0.75, 1) + 1) < 1e-9);
});

test('ノコギリLFO: Web AudioのOscillatorNodeと同じ位相規約（0始まり・前半で+1へ・後半は-1から0へ）', () => {
  // 音の実体（OscillatorNode sawtooth）と可視化ミラーの位相を一致させるため、
  // Web Audio仕様の 2*(φ - floor(φ + 0.5)) に合わせる
  assert.ok(Math.abs(lfoValue('saw', 0, 1)) < 1e-9);
  assert.ok(lfoValue('saw', 0.49, 1) > 0.9);
  assert.ok(Math.abs(lfoValue('saw', 0.5, 1) + 1) < 1e-9);
  assert.ok(Math.abs(lfoValue('saw', 0.75, 1) + 0.5) < 1e-9);
});

test('矩形LFO: 前半+1・後半-1', () => {
  assert.equal(lfoValue('square', 0.1, 1), 1);
  assert.equal(lfoValue('square', 0.6, 1), -1);
});

test('S&H LFO: 同一周期内は一定、周期が変わると変化し、決定的', () => {
  const a1 = lfoValue('sh', 3.1, 1);
  const a2 = lfoValue('sh', 3.9, 1);
  const b = lfoValue('sh', 4.1, 1);
  assert.equal(a1, a2, '同一周期内で値が変わった');
  assert.notEqual(a1, b, '周期が変わっても値が同じ');
  assert.equal(lfoValue('sh', 3.5, 1), a1, '再計算で値がブレた（非決定的）');
  assert.ok(a1 >= -1 && a1 <= 1 && b >= -1 && b <= 1);
});

test('LFOはレートに応じて周期が縮む', () => {
  // rate=2Hz なら t=0.125s が1/4周期 = サインの山
  assert.ok(Math.abs(lfoValue('sine', 0.125, 2) - 1) < 1e-9);
});

// ---- ADSR評価（音のスケジュールと可視化が同じ式を使う） ----

const ADSR = { attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3 };

test('ADSR: アタック中は直線で上昇し頂点で1', () => {
  assert.equal(envValue(ADSR, 0, null), 0);
  assert.ok(Math.abs(envValue(ADSR, 0.05, null) - 0.5) < 1e-9);
  assert.ok(Math.abs(envValue(ADSR, 0.1, null) - 1) < 1e-9);
});

test('ADSR: ディケイはサステインへ向かって単調減少', () => {
  const v1 = envValue(ADSR, 0.15, null);
  const v2 = envValue(ADSR, 0.25, null);
  assert.ok(v1 > v2, 'ディケイが減少していない');
  assert.ok(v1 < 1 && v1 > ADSR.sustain);
  // 十分時間が経てばサステイン値に収束
  assert.ok(Math.abs(envValue(ADSR, 10, null) - ADSR.sustain) < 0.01);
});

test('ADSR: リリースは離した時点の値から0へ減衰', () => {
  const atRelease = envValue(ADSR, 10, null); // ほぼサステイン値
  const r1 = envValue(ADSR, 10, 0.01);
  const r2 = envValue(ADSR, 10, 0.15);
  assert.ok(r1 < atRelease && r2 < r1, 'リリースが減衰していない');
  assert.ok(envValue(ADSR, 10, 3) < 0.01, 'リリース後に音が残る');
});

test('ADSR: リリース中はheld値が「離した瞬間」で凍結される（音の実体と同じ軌道）', () => {
  // 実音は noteOff 時点の値から setTargetAtTime(0) で単調減衰する。
  // ミラーが tOn を進め続けて envHeldValue を再評価すると、アタック途中で離した場合に
  // 離鍵後むしろ値が上昇し、リトリガー時の setValueAtTime で音量ジャンプ（クリック）が出る
  const slow = { attack: 4, decay: 1, sustain: 0.5, release: 6 };
  const atRelease = envValue(slow, 1, null); // 1秒押鍵 → 0.25
  assert.ok(Math.abs(atRelease - 0.25) < 1e-9);
  // 離鍵1秒後（tOnは2秒に進んでいる）: 0.25 × exp(-3×1/6) ≈ 0.1516 でなければならない
  const r1 = envValue(slow, 2, 1);
  assert.ok(Math.abs(r1 - 0.25 * Math.exp(-0.5)) < 1e-6, `凍結されていない: ${r1}`);
  // リリース中は単調減少（上昇したら実音との乖離）
  assert.ok(envValue(slow, 3, 2) < r1);
});

test('ADSR: アタック途中で離しても連続的に減衰する', () => {
  const atRelease = envValue(ADSR, 0.05, null); // アタック途中 = 0.5
  const r = envValue(ADSR, 0.05, 0.001);
  assert.ok(Math.abs(r - atRelease) < 0.05, 'リリース開始で値が跳んだ');
});

// ---- モジュレーションスロット解決 ----

test('既定パッチではアクティブなルートがない', () => {
  assert.deepEqual(plain(resolveModRoutes(defaultPatch())), []);
});

test('src/dst/amtが揃うと1本のルートに解決され、MOD_DESTSの属性を持つ', () => {
  const patch = defaultPatch();
  patch['mod1.src'] = 'lfo1';
  patch['mod1.dst'] = 'filter.cutoff';
  patch['mod1.amt'] = 0.7;
  const routes = plain(resolveModRoutes(patch));
  assert.equal(routes.length, 1);
  assert.deepEqual(routes[0], {
    slot: 'mod1', src: 'lfo1', dst: 'filter.cutoff', amt: 0.7, kind: 'audio', range: 4800,
  });
});

test('srcまたはdstがnone、amtが0のスロットは無効', () => {
  const patch = defaultPatch();
  patch['mod1.src'] = 'lfo1';
  patch['mod1.dst'] = 'none';
  patch['mod1.amt'] = 0.7;
  assert.equal(resolveModRoutes(patch).length, 0);
  patch['mod1.dst'] = 'filter.cutoff';
  patch['mod1.amt'] = 0;
  assert.equal(resolveModRoutes(patch).length, 0);
});

test('modContribution: 変調元の瞬時値×深さ×振幅', () => {
  const route = { amt: 0.5, range: 4800 };
  assert.equal(modContribution(route, 1), 2400);
  assert.equal(modContribution(route, -0.5), -1200);
});

// ---- モノフォニックの後着優先ノートスタック ----

test('ノートスタック: 後着優先で、離すと前の音に戻る', () => {
  let stack = [];
  stack = noteStackPush(stack, 60);
  stack = noteStackPush(stack, 64);
  assert.equal(stack[stack.length - 1], 64, '後着が優先されていない');
  stack = noteStackRemove(stack, 64);
  assert.equal(stack[stack.length - 1], 60, '前の音に戻らない');
  stack = noteStackRemove(stack, 60);
  assert.equal(stack.length, 0);
});

test('ノートスタック: 同じノートの重複は1つにまとまる', () => {
  let stack = [];
  stack = noteStackPush(stack, 60);
  stack = noteStackPush(stack, 60);
  assert.equal(stack.length, 1);
});

// ---- 同じ音を、鍵盤と試聴フレーズ（くり返し再生）が同時に押さえているとき ----

test('押さえている数: 同じ音を2つの入力が押さえたら、片方が離しても音は止めない', () => {
  let holds = {};
  holds = plain(noteHoldPress(holds, 64));      // 鍵盤が押さえた
  holds = plain(noteHoldPress(holds, 64));      // くり返しのフレーズも同じ音を鳴らした
  const first = plain(noteHoldRelease(holds, 64)); // フレーズが離した
  assert.equal(first.released, false, '鍵盤がまだ押さえているのに止めてしまう');
  const second = plain(noteHoldRelease(first.holds, 64)); // 鍵盤も離した
  assert.equal(second.released, true);
  assert.deepEqual(second.holds, {});
});

test('押さえている数: 音ごとに別々に数える', () => {
  let holds = plain(noteHoldPress({}, 60));
  holds = plain(noteHoldPress(holds, 64));
  const r = plain(noteHoldRelease(holds, 60));
  assert.equal(r.released, true);
  assert.deepEqual(r.holds, { 64: 1 });
});

test('押さえている数: 押さえていない音を離しても、止める合図として扱う（数は負にならない）', () => {
  const r = plain(noteHoldRelease({}, 72));
  assert.equal(r.released, true);
  assert.deepEqual(r.holds, {});
});

// ---- 配線の操作（「LFO1をノブにつなぐ」ボタンと、クエストの手本が同じ決まりを使う） ----

test('配線する: 変調元をLFO1にし、深さが0なら音が揺れる深さ（0.5）を入れる', () => {
  const patch = Object.assign(plain(defaultPatch()), { 'mod1.amt': 0 });
  assert.deepEqual(plain(modAssignChanges(patch, 'filter.cutoff')),
    { 'mod1.src': 'lfo1', 'mod1.dst': 'filter.cutoff', 'mod1.amt': 0.5 });
});

test('配線する: すでに付いている深さは、マイナスでも変えない', () => {
  const patch = Object.assign(plain(defaultPatch()), { 'mod1.amt': -0.4 });
  assert.deepEqual(plain(modAssignChanges(patch, 'oscA.pitch')),
    { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': -0.4 });
});

test('配線した結果は、実際に音へ効くルートとして解決される', () => {
  const patch = Object.assign(plain(defaultPatch()), modAssignChanges(defaultPatch(), 'oscA.level'));
  const routes = plain(resolveModRoutes(patch));
  assert.equal(routes.length, 1);
  assert.equal(routes[0].dst, 'oscA.level');
  assert.equal(routes[0].amt, 0.5);
});

test('配線を外す: 変調元と行き先をどちらも外す（深さはそのまま残す）', () => {
  assert.deepEqual(plain(modUnassignChanges()), { 'mod1.src': 'none', 'mod1.dst': 'none' });
});

// ---- つないであるか（深さ0%で揺れていなくても、つなぎ先は残っている） ----

test('つなぎ先: LFO1をつないでいれば、深さが0%でも、そのつなぎ先を返す', () => {
  const patch = Object.assign(plain(defaultPatch()), { 'mod1.src': 'lfo1', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0 });
  assert.equal(modWiredDest(patch), 'oscA.pitch');
  // 音に効くルートとしては数えない（深さ0%は揺れない）
  assert.equal(resolveModRoutes(patch).length, 0);
});

test('つなぎ先: つないでいない・外した・知らない行き先のときは null', () => {
  assert.equal(modWiredDest(plain(defaultPatch())), null);
  assert.equal(modWiredDest(Object.assign(plain(defaultPatch()), { 'mod1.src': 'none', 'mod1.dst': 'oscA.pitch', 'mod1.amt': 0.5 })), null);
  assert.equal(modWiredDest(Object.assign(plain(defaultPatch()), { 'mod1.src': 'lfo1', 'mod1.dst': 'none', 'mod1.amt': 0.5 })), null);
  assert.equal(modWiredDest(Object.assign(plain(defaultPatch()), { 'mod1.src': 'lfo1', 'mod1.dst': 'nope', 'mod1.amt': 0.5 })), null);
});

// ---- 音程変換 ----

test('midiToFreq: A4=440Hz、C4≈261.63Hz', () => {
  assert.equal(midiToFreq(69), 440);
  assert.ok(Math.abs(midiToFreq(60) - 261.6256) < 0.01);
});
