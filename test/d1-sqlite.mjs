// テスト用の D1（Cloudflare のデータベース）の代わり。
//
// Node.js 組み込みの SQLite（node:sqlite）に、D1 と同じ呼び方（prepare → bind → run / first）の
// 薄い皮をかぶせる。D1 の中身も SQLite なので、中継（functions/_lib/ask-relay.js）が実際に発行する
// SQL を、本物の SQLite で確かめられる。文字列の一致で動きをまねる偽物にすると、SQL から
// 「上限未満のときだけ」の条件を消しても、偽物が勝手に上限を守ってしまい、テストが気づけない。

// node:sqlite は Node.js 22.13 以降でそのまま使える（それより前は実験フラグが要る）。
// 読み込めないときは null を返し、呼び出し側がテストを飛ばす
export async function openD1() {
  let DatabaseSync;
  // 読み込むたびに出る「実験的な機能です」の警告だけを止める（テストの結果が読みにくくなるため）
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning, ...rest) => {
    const text = String((warning && warning.message) || warning);
    if (text.includes('SQLite is an experimental feature')) return;
    return emitWarning.call(process, warning, ...rest);
  };
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return null;
  } finally {
    process.emitWarning = emitWarning;
  }

  const db = new DatabaseSync(':memory:');
  const calls = [];       // 発行された SQL の記録（順番と回数を確かめるため）
  let failure = null;     // 次の呼び出しを失敗させる（D1 の障害の再現）

  function guard(sql) {
    calls.push(sql);
    if (!failure || failure.times <= 0) return;
    failure.times -= 1;
    throw new Error(failure.message);
  }

  function statement(sql, args) {
    return {
      bind: (...next) => statement(sql, next),
      async run() {
        guard(sql);
        const result = db.prepare(sql).run(...args);
        return { success: true, meta: { changes: Number(result.changes) } };
      },
      async first(column) {
        guard(sql);
        const row = db.prepare(sql).get(...args);
        if (row === undefined) return null;
        return column ? row[column] : { ...row };
      },
    };
  }

  return {
    calls,
    prepare: (sql) => statement(sql, []),
    // 次の times 回の呼び出しを、この文言の例外で失敗させる
    failWith(message, times = 1) { failure = { message, times }; },
    // 記録の表の中身（表がまだ無ければ空）
    rows() {
      try {
        return db.prepare('SELECT k, n, day FROM ask_usage ORDER BY k').all().map((row) => ({ ...row }));
      } catch {
        return [];
      }
    },
    hasTable() {
      return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ask_usage'").get();
    },
  };
}
