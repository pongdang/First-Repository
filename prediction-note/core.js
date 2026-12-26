/* 예측노트 계산 규칙. 화면(DOM)이나 저장소를 모르는 순수 함수만 둔다. 브라우저와 Node 테스트가 함께 쓴다. */
(function (root, make) {
  if (typeof module === "object" && module.exports) module.exports = make();
  else root.Core = make();
})(typeof self !== "undefined" ? self : this, () => {
  const DAY = 86400000;
  const DIR = { up: "상승", down: "하락", flat: "횡보" };
  const VERDICT = { hit: "적중", partial: "부분 적중", miss: "빗나감" };
  const num = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v !== "string") return null;
    const s = v.replace(/[,\s₩$원주%]/g, "").replace(/^−/, "-");
    return s !== "" && Number.isFinite(Number(s)) ? Number(s) : null;
  };
  const pad = (n) => String(n).padStart(2, "0");
  /* 날짜는 항상 보는 사람의 현지 날짜로 만든다. */
  const isoDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const parseDay = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d.getTime() : null;
  };
  const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / DAY);
  const symbolOf = (s) => String(s || "").trim().toUpperCase().replace(/[^A-Z0-9.\-^=]/g, "").slice(0, 16);

  /* ---------- 예측 ---------- */
  const DEFAULT_FLAT_BAND = 3;
  /* 예전 노트는 확신도 1~5와 "5% 이상" 같은 글로 저장돼 있다. */
  function probOf(n) {
    const p = num(n.prob);
    if (p != null) return Math.min(100, Math.max(50, p));
    const c = num(n.confidence);
    return c == null ? null : 40 + Math.min(5, Math.max(1, c)) * 10;
  }
  function bandOf(n) {
    const b = num(n.band);
    if (b != null && b >= 0) return b;
    const m = /(\d+(?:\.\d+)?)\s*%/.exec(`${n.magnitude || ""}`);
    if (m) return Number(m[1]);
    return n.direction === "flat" ? DEFAULT_FLAT_BAND : 0;
  }
  function criterion(n) {
    const b = bandOf(n);
    if (n.direction === "flat") return `변동이 ±${b}% 안이면 적중`;
    const w = n.direction === "up" ? "오르면" : "내리면";
    return b > 0 ? `${b}% 이상 ${w} 적중, 방향만 맞으면 부분 적중` : `조금이라도 ${w} 적중`;
  }
  /* 문장은 늘 항목에서 만들어, 기간이나 방향을 바꿔도 어긋나지 않게 한다. */
  function sentence(n) {
    const t = (n.target || "").trim() || "이 대상";
    const d = new Date(n.dueAt), b = bandOf(n);
    const when = `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일까지`;
    if (n.direction === "flat") return `${t}, ${when} ±${b}% 안에서 횡보한다`;
    const verb = n.direction === "up" ? "오른다" : "내린다";
    return `${t}, ${when} ${b > 0 ? `${b}% 이상 ` : ""}${verb}`;
  }
  function judge(n, start, end) {
    const a = num(start), z = num(end);
    if (a == null || z == null || a <= 0 || z < 0 || !DIR[n.direction]) return null;
    const change = (z / a - 1) * 100, b = bandOf(n), eps = 1e-9;
    let verdict;
    if (n.direction === "flat") {
      const m = Math.abs(change);
      verdict = m <= b + eps ? "hit" : m <= b * 2 + eps ? "partial" : "miss";
    } else {
      const m = n.direction === "up" ? change : -change;
      verdict = m <= eps ? "miss" : m + eps >= b ? "hit" : "partial";
    }
    return { verdict, change };
  }
  function statusOf(n, now) {
    if (n.review && n.review.verdict) return n.review.verdict;
    return n.dueAt <= now ? "due" : "open";
  }

  const POINT = { hit: 1, partial: 0.5, miss: 0 };
  function group(list) {
    if (!list.length) return { n: 0, rate: null };
    return { n: list.length, rate: Math.round(list.reduce((s, x) => s + POINT[x.review.verdict], 0) / list.length * 100) };
  }
  function stats(notes) {
    const done = notes.filter(n => !n.example && n.review && n.review.verdict in POINT)
      .sort((a, b) => (a.review.checkedAt || 0) - (b.review.checkedAt || 0));
    const withP = done.filter(n => probOf(n) != null);
    const stated = withP.length ? Math.round(withP.reduce((s, n) => s + probOf(n), 0) / withP.length) : null;
    const actual = group(withP).rate;
    const buckets = [[50, 59], [60, 69], [70, 79], [80, 89], [90, 100]].map(([lo, hi]) => {
      const g = withP.filter(n => probOf(n) >= lo && probOf(n) <= hi);
      return { lo, hi, ...group(g), stated: g.length ? Math.round(g.reduce((s, n) => s + probOf(n), 0) / g.length) : null };
    });
    const by = (key, vals) => vals.map(([k, label]) => ({ label, ...group(done.filter(n => key(n) === k)) }));
    const causes = {};
    done.forEach(n => ((n.reflection && n.reflection.causes) || []).forEach(c => { causes[c] = (causes[c] || 0) + 1; }));
    return {
      done, ...group(done), hits: done.filter(n => n.review.verdict === "hit").length,
      stated, gap: stated == null ? null : stated - actual, buckets,
      byDir: by(n => n.direction, Object.entries(DIR)),
      byTerm: by(n => n.horizonDays <= 14 ? "s" : n.horizonDays <= 60 ? "m" : "l", [["s", "2주 이내"], ["m", "두 달 이내"], ["l", "그보다 길게"]]),
      causes: Object.entries(causes).sort((a, b) => b[1] - a[1]),
    };
  }

  /* ---------- 시세 검증 ---------- */
  const MAX_AGE = 30, BIG_MOVE = 0.35;
  /* 웹에서 찾은 시세를 믿기 전에 거르는 규칙. ok: 바로 반영, ask: 사람이 확인, reject: 버림 */
  function vetQuote(prev, q, today) {
    const price = num(q && q.price), age = q && parseDay(q.date) != null ? daysBetween(q.date, today) : null;
    if (price == null || price <= 0) return { result: "reject", why: "가격을 찾지 못했어요" };
    if (age == null) return { result: "reject", why: "언제 가격인지 알 수 없어요" };
    if (age < -1) return { result: "reject", why: "날짜가 미래로 적혀 있어요" };
    if (age > MAX_AGE) return { result: "reject", why: `${age}일 전 가격이라 쓰지 않았어요` };
    if (!/^https:\/\//i.test(String(q.url || ""))) return { result: "reject", why: "출처 링크가 없어요" };
    if (prev && prev.currency && q.currency && prev.currency !== q.currency) return { result: "reject", why: "통화가 달라요" };
    if (prev && prev.date && q.date < prev.date) return { result: "reject", why: "이미 더 최근 가격이 있어요" };
    if (prev && prev.price > 0 && Math.abs(price / prev.price - 1) > BIG_MOVE) return { result: "ask", why: `지난 가격과 ${Math.round(Math.abs(price / prev.price - 1) * 100)}% 차이가 나요` };
    return { result: "ok", why: "" };
  }

  /* ---------- 보유 종목 ---------- */
  /* pf: 증권사에서 읽어 온 원본, manual: 직접 넣거나 고친 종목, quotes: 나중에 찾은 시세 */
  function holdings(pf, manual, quotes) {
    const map = new Map();
    const base = (pf && pf.asOf) || null;
    ((pf && pf.holdings) || []).forEach(h => map.set(h.symbol, {
      ...h, qty: num(h.qty) || 0, avg: num(h.avg), last: num(h.last), lastDate: base, origin: "broker", currency: h.currency || pf.currency || "USD",
    }));
    ((manual && manual.items) || []).forEach(m => {
      const old = map.get(m.symbol);
      if (old && pf.updatedAt > m.at) return; /* 증권사 기록이 더 새것이면 그쪽을 따른다 */
      if (m.removed) { map.delete(m.symbol); return; }
      map.set(m.symbol, { ...(old || {}), ...m, qty: num(m.qty) || 0, avg: num(m.avg), last: num(m.last) ?? (old ? old.last : null), lastDate: num(m.last) != null ? isoDay(m.at) : old ? old.lastDate : null, origin: "manual" });
    });
    const q = (quotes && quotes.items) || {};
    return [...map.values()].map(h => {
      const x = q[h.symbol];
      const use = x && num(x.price) != null && (!h.lastDate || x.date >= h.lastDate);
      const last = use ? num(x.price) : h.last;
      const cost = h.avg != null ? h.avg * h.qty : null;
      const value = last != null ? last * h.qty : null;
      const pl = cost != null && value != null ? value - cost : null;
      return { ...h, last, lastDate: use ? x.date : h.lastDate, url: use ? x.url : null, prevLast: use ? h.last : null, cost, value, pl, rate: pl != null && cost > 0 ? pl / cost : null };
    });
  }
  function convert(v, from, to, fx) {
    if (v == null) return null;
    if (from === to) return v;
    if (!(fx > 0)) return null;
    return to === "KRW" ? v * fx : v / fx;
  }
  function totals(list, cur, fx) {
    let value = 0, cost = 0, left = 0;
    const rows = [];
    list.forEach(h => {
      const v = convert(h.value, h.currency, cur, fx), c = convert(h.cost, h.currency, cur, fx);
      if (v == null || c == null) { left++; return; }
      value += v; cost += c; rows.push({ symbol: h.symbol, name: h.name, value: v });
    });
    rows.sort((a, b) => b.value - a.value).forEach(r => { r.weight = value > 0 ? r.value / value : 0; });
    return { value, cost, pl: value - cost, rate: cost > 0 ? (value - cost) / cost : null, rows, left };
  }
  function staleSymbols(list, today, limit = 4) {
    return list.filter(h => !h.lastDate || daysBetween(h.lastDate, today) >= limit).map(h => h.symbol);
  }

  /* "종목명, 티커, 수량, 평단" 표를 읽는다. 엑셀이나 시트에서 그대로 복사한 탭 구분도 된다. */
  function parseHoldings(text) {
    const ok = [], bad = [];
    String(text || "").split(/\r?\n/).forEach(line => {
      const raw = line.trim(); if (!raw) return;
      let c = raw.includes("\t") ? raw.split("\t") : raw.split(/,(?!\d{3}(?:\D|$))/);
      c = c.map(s => s.trim()).filter(Boolean);
      const nums = [], words = [];
      c.forEach((s) => {
        const code = /^\d{6}$/.test(s) && !words.some(w => /^\d{6}$/.test(w)) && nums.length === 0;
        if (!code && num(s) != null) nums.push([num(s), s]); else words.push(s);
      });
      if (!nums.length && /종목|수량|평단|symbol|qty/i.test(raw)) return;
      if (!words.length || nums.length < 2 || nums[0][0] <= 0 || nums[1][0] <= 0) { bad.push(raw); return; }
      const code = words.find(w => /^\d{6}$/.test(w)) || words.find(w => /^[A-Za-z][A-Za-z0-9.\-]{0,9}$/.test(w));
      const name = words.find(w => w !== code) || code;
      const krw = /^\d{6}$/.test(code || "") || /[₩원]/.test(nums[1][1]);
      ok.push({ symbol: symbolOf(code) || name.slice(0, 16), name, qty: nums[0][0], avg: nums[1][0], currency: krw ? "KRW" : "USD" });
    });
    return { ok, bad };
  }

  /* ---------- 옮기기 ---------- */
  function validBackup(o) {
    if (!o || o.app !== "prediction-note" || !Array.isArray(o.notes)) return null;
    const notes = o.notes.filter(n => n && typeof n.id === "string" && /^[A-Za-z0-9_-]{1,60}$/.test(n.id) && Number.isFinite(n.createdAt) && Number.isFinite(n.dueAt) && DIR[n.direction]);
    const items = ((o.manual && o.manual.items) || []).filter(m => m && typeof m.symbol === "string" && num(m.qty) != null && (m.currency === "USD" || m.currency === "KRW"));
    return { notes, manual: { items }, skipped: o.notes.length - notes.length };
  }

  return { DAY, DIR, VERDICT, num, isoDay, parseDay, daysBetween, symbolOf, probOf, bandOf, criterion, sentence, judge, statusOf, stats, vetQuote, holdings, convert, totals, staleSymbols, parseHoldings, validBackup };
});
