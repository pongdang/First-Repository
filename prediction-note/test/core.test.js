const t = require("node:test"), a = require("node:assert/strict"), C = require("../core.js");
const at = (s) => C.parseDay(s);
const done = (o) => ({ direction: "up", horizonDays: 30, review: { verdict: "hit" }, ...o });

t("판정: 방향, 크기, 경계값", () => {
  const v = (n, x, y) => C.judge(n, x, y).verdict;
  a.equal(v({ direction: "up", band: 0 }, 100, 100.1), "hit");
  a.equal(v({ direction: "up", band: 0 }, 100, 100), "miss");
  a.equal(v({ direction: "up", band: 5 }, 100, 105), "hit");
  a.equal(v({ direction: "up", band: 5 }, 100, 103), "partial");
  a.equal(v({ direction: "down", band: 5 }, 100, 95), "hit");
  a.equal(v({ direction: "down", band: 5 }, 100, 103), "miss");
  a.equal(v({ direction: "flat", band: 3 }, 100, 97), "hit");
  a.equal(v({ direction: "flat", band: 3 }, 100, 105), "partial");
  a.equal(v({ direction: "flat", band: 3 }, 100, 110), "miss");
  a.equal(C.judge({ direction: "up" }, 0, 10), null);
  a.equal(C.judge({ direction: "up" }, "", 10), null);
});
t("예전 노트의 확신도와 크기를 읽는다", () => {
  a.equal(C.probOf({ confidence: 1 }), 50); a.equal(C.probOf({ confidence: 5 }), 90);
  a.equal(C.probOf({ prob: 72, confidence: 1 }), 72); a.equal(C.probOf({}), null);
  a.equal(C.bandOf({ direction: "down", magnitude: "5% 이상" }), 5);
  a.equal(C.bandOf({ direction: "flat", magnitude: "" }), 3);
});
t("문장은 실제 기한을 따른다", () => {
  a.equal(C.sentence({ target: "나스닥", direction: "up", band: 3, dueAt: at("2027-01-25") }), "나스닥, 2027년 1월 25일까지 3% 이상 오른다");
});
t("통계는 예시를 빼고, 자신감과 실제를 비교한다", () => {
  const s = C.stats([done({ prob: 90 }), done({ prob: 90, review: { verdict: "miss" } }), done({ prob: 50, example: true }), { direction: "up", dueAt: 1 }]);
  a.equal(s.n, 2); a.equal(s.rate, 50); a.equal(s.stated, 90); a.equal(s.gap, 40); a.equal(s.buckets[4].n, 2);
  a.equal(C.stats([]).rate, null);
});
t("시세 검증: 작년 기사, 미래, 출처 없음, 급변", () => {
  const T = "2026-12-26", q = { price: 100, date: "2026-12-24", currency: "USD", url: "https://x.com/a" }, p = { price: 98, date: "2026-10-09", currency: "USD" };
  const r = (o, prev = p) => C.vetQuote(prev, { ...q, ...o }, T).result;
  a.equal(r({}), "ok"); a.equal(r({ date: "2025-12-24" }), "reject"); a.equal(r({ date: "2027-01-24" }), "reject");
  a.equal(r({ date: "2026-13-40" }), "reject"); a.equal(r({ url: "" }), "reject"); a.equal(r({ url: "javascript:1" }), "reject");
  a.equal(r({ currency: "KRW" }), "reject"); a.equal(r({ price: 200 }), "ask"); a.equal(r({ price: null }), "reject");
  a.equal(r({}, { price: 98, date: "2026-12-25" }), "reject"); a.equal(r({}, null), "ok");
});
t("보유 종목: 새 시세만 덮고, 새 증권사 기록이 손수정을 이긴다", () => {
  const pf = { asOf: "2026-10-09", updatedAt: 1000, holdings: [{ symbol: "AAA", name: "가", qty: "2", avg: 10, last: 12, currency: "USD" }, { symbol: "BBB", name: "나", qty: "1", avg: 10, last: 9, currency: "USD" }] };
  const quotes = { items: { AAA: { price: 15, date: "2026-12-24", url: "https://x" }, BBB: { price: 1, date: "2026-10-01" } } };
  let h = C.holdings(pf, null, quotes);
  a.equal(h[0].value, 30); a.equal(h[0].pl, 10); a.equal(h[1].last, 9);
  a.deepEqual(C.staleSymbols(h, "2026-12-26"), ["BBB"]);
  h = C.holdings(pf, { items: [{ symbol: "AAA", name: "가", qty: 3, avg: 10, currency: "USD", at: 500 }, { symbol: "BBB", removed: true, at: 2000 }] }, null);
  a.equal(h.length, 1); a.equal(h[0].qty, 2);
  a.equal(C.holdings(null, { items: [{ symbol: "CCC", name: "다", qty: 1, avg: 5, currency: "KRW", at: 1 }] }, null)[0].value, null);
});
t("합계: 환율이 없으면 섞지 않고 빠진 개수를 알린다", () => {
  const l = [{ symbol: "A", currency: "USD", value: 10, cost: 5 }, { symbol: "B", currency: "KRW", value: 13000, cost: 13000 }];
  a.equal(C.totals(l, "KRW", 1300).value, 26000); a.equal(C.totals(l, "USD", null).left, 1); a.equal(C.totals(l, "USD", null).value, 10);
});
t("붙여넣기: 쉼표, 탭, 천 단위, 머리글", () => {
  const r = C.parseHoldings("종목,티커,수량,평단\n애플, AAPL, 3, 210.5\n삼성전자\t005930\t10\t71,200\nQQQ, 1.5, 600\n카카오, 035720, 2, 45,000원\n이상한 줄");
  a.deepEqual(r.ok.map(x => [x.symbol, x.qty, x.avg, x.currency]), [["AAPL", 3, 210.5, "USD"], ["005930", 10, 71200, "KRW"], ["QQQ", 1.5, 600, "USD"], ["035720", 2, 45000, "KRW"]]);
  a.equal(r.ok[1].name, "삼성전자"); a.deepEqual(r.bad, ["이상한 줄"]);
});
t("백업 파일을 그대로 믿지 않는다", () => {
  a.equal(C.validBackup({ notes: [] }), null);
  const b = C.validBackup({ app: "prediction-note", notes: [{ id: "a", createdAt: 1, dueAt: 2, direction: "up" }, { id: "../x", createdAt: 1, dueAt: 2, direction: "up" }] });
  a.equal(b.notes.length, 1); a.equal(b.skipped, 1);
});
