/* 화면. 계산은 core.js, 저장은 store.js, Claude 호출은 ai.js에 있다. */
(() => {
  const C = Core, { DAY, DIR, VERDICT } = C;
  const MISS = ["이미 가격에 반영됐다", "다른 변수가 더 컸다", "기간이 너무 짧았다", "근거가 약했다", "뉴스를 잘못 해석했다"];
  const HIT = ["근거가 정확했다", "다른 이유로 맞았다", "운이 따랐다", "시장이 예상대로 반응했다"];
  const S = { store: null, live: null, notes: [], docs: {}, loaded: false, busy: "", note: "", filter: "all", q: "", week: null, open: null, dirty: false, ctl: null, undo: null };
  const $ = (s) => document.querySelector(s);
  const main = $("#main");

  /* ---------- 작은 도구 ---------- */
  function el(tag, a, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(a || {})) {
      if (v == null || v === false) continue;
      if (k === "text") n.textContent = v; else if (k === "class") n.className = v; else if (k === "value") n.value = v; else if (k === "checked") n.checked = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? "" : v);
    }
    n.append(...kids.flat(3).filter(c => c != null && c !== false));
    return n;
  }
  const btn = (label, onclick, cls = "btn", more) => el("button", { type: "button", class: cls, onclick, ...more }, label);
  const go = (h) => { if (location.hash === "#" + h) show(); else location.hash = h; };
  const day = (ms, year) => { const d = new Date(ms); return `${year || d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + "년 " : ""}${d.getMonth() + 1}월 ${d.getDate()}일`; };
  const dayS = (iso) => C.parseDay(iso) == null ? "날짜 모름" : day(C.parseDay(iso));
  const today = () => C.isoDay(Date.now());
  const pct = (r, d = 1) => r == null ? "–" : `${r > 0.00005 ? "+" : r < -0.00005 ? "−" : ""}${Math.abs(r * 100).toFixed(d)}%`;
  const tone = (v) => v > 0.004 ? "up" : v < -0.004 ? "down" : "";
  const money = (v, cur, sign) => {
    if (v == null) return "–";
    const s = v < -0.004 ? "−" : sign && v > 0.004 ? "+" : "", a = Math.abs(v);
    return cur === "KRW" ? `${s}${Math.round(a).toLocaleString("ko-KR")}원` : `${s}$${a.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  const qty = (q) => `${Number(q.toFixed(4)).toLocaleString("ko-KR", { maximumFractionDigits: 4 })}주`;
  const link = (url, text) => /^https:\/\//i.test(String(url || "")) ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text) : null;
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (_) { return "링크"; } };
  let tt;
  function toast(text, undo) {
    const t = $("#toast"), b = t.querySelector("button");
    t.querySelector("span").textContent = text; b.hidden = !undo; b.onclick = () => { t.hidden = true; undo(); };
    t.hidden = false; clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, undo ? 8000 : 4000);
  }
  /* 쓰다 만 글은 이 브라우저에 남겨, 새로고침이나 새 버전에도 사라지지 않게 한다. */
  const D = (() => {
    const K = "pnote-fields-v1"; let m = {};
    try { m = JSON.parse(localStorage.getItem(K) || "{}") || {}; } catch (_) {}
    const put = () => { try { localStorage.setItem(K, JSON.stringify(m)); } catch (_) {} };
    return { get: (k, d) => k in m ? m[k] : d, set(k, v) { m[k] = v; put(); }, clear(p) { for (const k in m) if (k.startsWith(p)) delete m[k]; put(); } };
  })();
  const input = (id, init, a = {}) => {
    const { oninput, tag = "input", ...rest } = a;
    return el(tag, { id, value: D.get(id, init ?? ""), autocomplete: "off", ...rest, oninput: (e) => { D.set(id, e.target.value); if (oninput) oninput(e); } });
  };
  const field = (id, label, node, hint) => el("div", { class: "field" }, el("label", { for: id, text: label }), node, hint ? el("small", { text: hint }) : null);
  function dialog(title, ...body) {
    const d = $("#dlg"); d.replaceChildren(el("h2", { text: title }), ...body.flat().filter(Boolean)); if (!d.open) d.showModal(); return d;
  }
  const closeDlg = () => $("#dlg").close();

  const FAIL = { quota_exceeded: "저장 공간이 가득 찼어요. 오래된 예측을 지운 뒤 다시 저장해 주세요.", resource_exhausted: "잠시 요청이 많았어요. 조금 뒤 다시 저장해 주세요." };
  /* 저장이 막힌 사람(보기만 허용된 링크)은 이 브라우저 저장으로 바꾼다. */
  async function save(job) {
    try { await job(S.store); return true; } catch (e) {
      if (S.store.mode === "private" && e && ["invalid_argument", "revoked", "not_granted"].includes(e.code)) {
        S.store = S.live = Store.local(); S.store.watch(receive);
        try { await job(S.store); toast("이 링크에서는 저장 권한이 없어 이 브라우저에 저장했어요."); return true; } catch (_) {}
      }
      toast(FAIL[e && e.code] || "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요."); return false;
    }
  }

  /* ---------- 데이터 읽기 ---------- */
  const isDemo = () => S.store && S.store.mode === "demo";
  const settings = () => S.docs.settings || {};
  const fx = () => {
    const a = S.docs.quotes && S.docs.quotes.fx, b = S.docs.current && S.docs.current.fx && { rate: C.num(S.docs.current.fx.rate), date: String(S.docs.current.fx.at || "").slice(0, 10) };
    return [a, b].filter(x => x && x.rate > 0).sort((x, y) => x.date < y.date ? 1 : -1)[0] || null;
  };
  const rate = () => { const f = fx(); return f ? f.rate : null; };
  const list = () => C.holdings(S.docs.current, S.docs.manual, S.docs.quotes);
  function cur() {
    const l = list();
    if (!rate() && l.length) return l.filter(h => h.currency === "KRW").length * 2 >= l.length ? "KRW" : "USD";
    let old = null; try { old = localStorage.getItem("pnote-cur"); } catch (_) {}
    return settings().cur || (old === "USD" ? "USD" : "KRW");
  }
  const M = (v, from, sign) => { const c = C.convert(v, from, cur(), rate()); return c == null ? money(v, from, sign) : money(c, cur(), sign); };
  const status = (n) => C.statusOf(n, Date.now());
  /* 예전 노트는 적힌 문장을 그대로 보여 주되, 기간이 실제 기한과 다르면 새로 만든 문장을 쓴다. */
  function title(n) {
    const m = /(\d+)\s*일\s*(안|내|이내)/.exec(n.statement || "");
    return n.v >= 2 || !n.statement || (m && Number(m[1]) !== n.horizonDays) ? C.sentence(n) : n.statement;
  }
  const left = (n) => Math.max(0, C.daysBetween(today(), C.isoDay(n.dueAt)));

  /* ---------- 시세 새로 고침 ---------- */
  async function refresh(auto) {
    if (S.busy) return;
    if (isDemo()) { toast("예시에서는 시세를 찾지 않아요."); return; }
    if (!AI.web) { if (!auto) toast("이 화면에서는 웹 검색을 쓸 수 없어요. 종목을 눌러 현재가를 직접 고쳐 주세요."); return; }
    const all = list(), T = today();
    let todo = all.filter(h => C.staleSymbols([h], T).length);
    if (!todo.length && !auto) todo = all.filter(h => h.lastDate !== T);
    todo = todo.slice(0, 30);
    if (!todo.length) { toast("모든 시세가 최신이에요."); return; }
    const q = structuredClone(S.docs.quotes || {}); q.items ||= {}; q.ask = {}; q.miss = {}; q.triedAt = Date.now();
    const f = fx(), needFx = all.some(h => h.currency === "USD");
    S.ctl = new AbortController(); let ok = 0, err = null;
    for (let i = 0; i < todo.length; i += 5) {
      const part = todo.slice(i, i + 5);
      S.busy = `시세를 찾는 중이에요. ${todo.length}개 중 ${Math.min(i + 5, todo.length)}개째, 묶음마다 1분쯤 걸려요.`; render();
      try {
        const got = await AI.quotes(part, needFx && i === 0, S.ctl.signal);
        const by = {}; (Array.isArray(got) ? got : []).forEach(x => { if (x && typeof x === "object") by[String(x.symbol || "").toUpperCase()] = x; });
        const x = by["KRW=X"];
        if (x && C.vetQuote(f && { price: f.rate, date: f.date, currency: "KRW" }, x, T).result === "ok") q.fx = { rate: C.num(x.price), date: x.date, url: x.url };
        part.forEach(h => {
          const r = by[h.symbol.toUpperCase()];
          if (!r) { q.miss[h.symbol] = "최근 종가를 찾지 못했어요"; return; }
          const v = C.vetQuote({ price: h.last, date: h.lastDate, currency: h.currency }, r, T);
          const item = { price: C.num(r.price), date: r.date, url: r.url };
          if (v.result === "ok") { q.items[h.symbol] = item; ok++; } else if (v.result === "ask") q.ask[h.symbol] = { ...item, why: v.why }; else q.miss[h.symbol] = v.why;
        });
      } catch (e) { if (!e || e.code !== "invalid_json") { err = e; break; } part.forEach(h => { q.miss[h.symbol] = "답을 읽지 못했어요"; }); }
      if (!await save(s => s.setDoc("quotes", q))) break;
    }
    S.busy = ""; S.ctl = null;
    if (ok) {
      S.docs.quotes = q; const t = C.totals(list(), "USD", rate() || 1300);
      const pts = ((S.docs.history && S.docs.history.points) || []).filter(p => p.d !== T);
      await save(s => s.setDoc("history", { points: [...pts, { d: T, rate: t.rate }].slice(-400) }));
      if (settings().auto == null) await save(s => s.setDoc("settings", { ...settings(), auto: true }));
    }
    render();
    const m = err ? AI.say(err) : ok ? `${todo.length}개 중 ${ok}개를 새 시세로 바꿨어요.` : "새 시세를 찾지 못했어요. 종목마다 이유를 적어 뒀어요.";
    if (m) toast(m);
  }

  /* ---------- 공통 조각 ---------- */
  const NAME = { up: "오른다", down: "내린다", flat: "횡보한다" };
  function noteRow(n) {
    const s = status(n), t = s === "open" ? `${left(n)}일 남음` : s === "due" ? "확인할 차례" : VERDICT[s];
    const sub = [n.example ? "예시" : "", C.probOf(n) != null ? `${C.probOf(n)}% 확신` : "", s === "open" || s === "due" ? `${day(n.dueAt)} 확인` : (n.review.actual || `${day(n.review.checkedAt || n.dueAt)} 확인`)].filter(Boolean).join(", ");
    const done = Math.min(100, Math.max(2, (Date.now() - n.createdAt) / Math.max(1, n.dueAt - n.createdAt) * 100));
    return el("a", { class: "item", href: "#n-" + n.id },
      el("span", { class: "ln" }, el("span", { class: "ttl", text: title(n) }), el("span", { class: "tag " + s, text: t })),
      el("small", { text: sub }), s === "open" ? el("span", { class: "track" }, el("i", { style: `width:${done}%` })) : null);
  }
  const head = (t, ...right) => el("div", { class: "top" }, el("h1", { text: t }), right.length ? el("div", { class: "acts" }, right) : null);
  const empty = (t, s, ...a) => el("div", { class: "empty" }, el("h2", { text: t }), el("p", { text: s }), el("div", { class: "acts" }, a));
  const bar = (label, w, val, cls, mark) => el("div", { class: "hb" }, el("span", { text: label }), el("span", { class: "t" }, el("i", { class: cls, style: `width:${Math.max(0, Math.min(100, w))}%` }), mark != null ? el("u", { style: `left:calc(${mark}% - 1px)` }) : null), el("span", { text: val }));
  const seg = (items, val, pick, label) => el("div", { class: "seg", role: "group", "aria-label": label }, items.map(([k, t, c]) => btn(t, () => pick(k), c || "", { "aria-pressed": String(k === val) })));
  const busyLine = () => S.busy ? el("p", { class: "msg" }, S.busy, " ", btn("그만 찾기", () => S.ctl && S.ctl.abort(), "text")) : null;

  /* ---------- 오늘 ---------- */
  function home(root) {
    const due = S.notes.filter(n => status(n) === "due").sort((a, b) => a.dueAt - b.dueAt);
    const open = S.notes.filter(n => status(n) === "open").sort((a, b) => a.dueAt - b.dueAt);
    const l = list(), asked = (S.docs.quotes && S.docs.quotes.ask) || {}, stale = C.staleSymbols(l, today()).filter(k => !asked[k]);
    const blank = S.notes.filter(n => !n.example && n.review && n.review.verdict && !(n.reflection && (n.reflection.lesson || n.reflection.mine)));
    if (!S.notes.length && !l.length) {
      root.append(el("div", { class: "todo" }, el("h1", { text: "내 투자 판단이 맞았는지, 숫자로 남겨 보세요" }),
        el("p", { text: "생각을 적으면 기한이 있는 예측으로 정리하고, 그날이 되면 실제 값과 맞춰 봐요." }),
        el("div", { class: "acts", style: "margin-top:18px" }, el("a", { class: "btn", href: "#write" }, "첫 예측 쓰기"), btn("예시로 둘러보기", startDemo))),
        el("div", { class: "cols" }, el("section", { class: "flush" }, el("h2", { text: "이렇게 쌓여요" }), el("dl", { class: "facts" },
          el("dt", { text: "쓰기" }), el("dd", { text: "대상, 방향, 기한, 확신을 정해요. 말로 적은 메모를 Claude가 정리해 줘요." }),
          el("dt", { text: "확인하기" }), el("dd", { text: "시작 값과 끝 값을 넣으면 정해 둔 기준대로 판정돼요. 결과를 보고 기준을 바꿀 수 없어요." }),
          el("dt", { text: "돌아보기" }), el("dd", { text: "70% 확신한 예측이 정말 열 번 중 일곱 번 맞는지 보여 줘요." }))),
        el("section", { class: "flush" }, el("h2", { text: "가진 주식도 함께" }), el("p", { class: "sub", text: "표를 붙여 넣거나 증권 앱 화면을 캡처해 넣으면 돼요. 증권사 연결은 필요 없어요." }), el("p", {}, el("a", { href: "#stocks" }, "내 주식 넣기")))));
      return;
    }
    const jobs = [];
    due.slice(0, 4).forEach(n => { const late = C.daysBetween(C.isoDay(n.dueAt), today()); jobs.push([n.target || title(n), late > 0 ? `기한이 ${late}일 지났어요` : "오늘이 기한이에요", el("a", { class: "btn", href: "#n-" + n.id }, "확인하기")]); });
    if (due.length > 4) jobs.push([`확인할 예측 ${due.length - 4}개 더`, "", btn("모두 보기", () => { S.filter = "due"; go("notes"); })]);
    if (stale.length) {
      const old = l.filter(h => h.lastDate).map(h => h.lastDate).sort()[0];
      jobs.push([`시세가 오래된 종목 ${stale.length}개`, S.busy || (old ? `가장 오래된 가격은 ${dayS(old)} 종가예요` : "아직 가격이 없는 종목이 있어요"), btn(S.busy ? "찾는 중" : "시세 찾기", () => refresh(), "btn", { disabled: !!S.busy })]);
    }
    const ask = Object.keys((S.docs.quotes && S.docs.quotes.ask) || {}).map(k => l.find(h => h.symbol === k)).filter(Boolean);
    if (ask.length) jobs.push([`가격이 많이 달라진 종목 ${ask.length}개`, `${ask.map(h => h.name).join(", ")}: 맞는지 봐 주세요`, el("a", { class: "btn", href: "#stocks" }, "확인하기")]);
    if (blank.length) jobs.push([`돌아보지 않은 결과 ${blank.length}개`, blank[0].target || "", el("a", { class: "btn", href: "#n-" + blank[0].id }, "교훈 적기")]);
    root.append(el("div", { class: "todo" }, el("h1", { text: jobs.length ? `지금 할 일 ${jobs.length}개` : "오늘은 할 일이 없어요" }),
      jobs.length ? el("ul", {}, jobs.map(([t, s, a]) => el("li", {}, el("span", {}, el("b", { text: t }), s ? el("small", { text: s }) : null), a)))
        : el("p", { text: open.length ? `다음 확인은 ${day(open[0].dueAt)}, ${open[0].target || "예측"}이에요.` : "새로 든 생각이 있다면 예측으로 남겨 보세요." })));

    const st = C.stats(S.notes), right = el("div");
    if (l.length) {
      const t = C.totals(l, cur(), rate());
      right.append(el("section", {}, el("div", { class: "sh" }, el("h2", { text: "내 주식" }), el("a", { href: "#stocks" }, "자세히")),
        el("p", { class: "big", text: money(t.value, cur()) }), el("p", {}, "산 값보다 ", el("b", { class: tone(t.pl), text: `${money(t.pl, cur(), true)} (${pct(t.rate)})` })),
        el("p", { class: "sub", text: ageText(l) })));
    }
    right.append(el("section", {}, el("div", { class: "sh" }, el("h2", { text: "적중률" }), el("a", { href: "#review" }, "자세히")),
      st.n ? [el("p", { class: "big", text: st.rate + "%" }), el("p", { text: `확인한 ${st.n}개 중 ${st.hits}개가 맞았어요.` }), dots(st.done)] : el("p", { class: "sub", text: "첫 결과를 확인하면 여기에 나타나요." })));
    root.append(el("div", { class: "cols" }, el("div", {}, el("section", {}, el("div", { class: "sh" }, el("h2", { text: `진행 중인 예측 ${open.length}개` }), el("a", { href: "#notes" }, "모두 보기")),
      open.length ? open.slice(0, 6).map(noteRow) : el("p", { class: "sub", text: "진행 중인 예측이 없어요." }))), right));
  }
  const dots = (done) => { const d = done.slice(-12); return el("p", { class: "dots", role: "img", "aria-label": "최근 결과: " + d.map(n => VERDICT[n.review.verdict]).join(", ") }, d.map(n => el("i", { class: n.review.verdict }))); };
  function ageText(l) {
    const d = l.map(h => h.lastDate).filter(Boolean).sort(), a = d[0], z = d[d.length - 1];
    if (!a) return "아직 가격이 없어요.";
    return a === z ? `${dayS(z)} 종가 기준` : `종목마다 기준일이 달라요: ${dayS(a)}부터 ${dayS(z)}까지`;
  }

  /* ---------- 예측 목록 ---------- */
  function notes(root) {
    const count = (f) => S.notes.filter(f).length;
    const F = [["all", `전체 ${S.notes.length}`], ["open", `진행 중 ${count(n => status(n) === "open")}`], ["due", `확인할 차례 ${count(n => status(n) === "due")}`], ["done", `끝남 ${count(n => n.review && n.review.verdict)}`]];
    const box = el("div");
    const draw = () => {
      const q = S.q.trim().toLowerCase(), rank = { due: 0, open: 1 };
      const r = S.notes.filter(n => { const s = status(n); return (S.filter === "all" || S.filter === s || (S.filter === "done" && s in VERDICT)) && (!q || [title(n), n.target, n.symbol, n.news, n.reason, n.thought, n.reflection && n.reflection.lesson].join(" ").toLowerCase().includes(q)); })
        .sort((a, b) => (rank[status(a)] ?? 2) - (rank[status(b)] ?? 2) || (status(a) in VERDICT ? b.dueAt - a.dueAt : a.dueAt - b.dueAt));
      box.replaceChildren(...(r.length ? r.map(noteRow) : [empty(S.notes.length ? "맞는 예측이 없어요" : "아직 예측이 없어요", S.notes.length ? "검색어나 분류를 바꿔 보세요." : "뉴스를 보고 든 생각부터 적어 보세요.", S.notes.length ? null : el("a", { class: "btn main", href: "#write" }, "예측 쓰기"))]));
    };
    root.append(head("예측"), el("div", { class: "field" }, seg(F, S.filter, (k) => { S.filter = k; render(true); }, "분류")),
      el("div", { class: "field" }, el("input", { id: "q", type: "search", value: S.q, placeholder: "대상, 근거, 교훈에서 찾기", "aria-label": "예측 검색", oninput: (e) => { S.q = e.target.value; draw(); } })), box);
    draw();
  }

  /* ---------- 예측 쓰기 ---------- */
  function write(root, editId) {
    const old = editId && S.notes.find(n => n.id === editId), P = editId ? `e-${editId}-` : "w-";
    const v = (k) => D.get(P + k, init[k] ?? "");
    const init = old ? { thought: old.thought, news: old.news, newsurl: old.newsUrl, newstext: old.newsText, target: old.target, symbol: old.symbol, dir: old.direction, band: C.bandOf(old), due: C.isoDay(old.dueAt), prob: C.probOf(old) ?? 70, reason: old.reason, kill: old.kill, base: old.base ? old.base.price : "" }
      : { dir: "", band: "", due: C.isoDay(Date.now() + 30 * DAY), prob: 70 };
    const set = (k, x) => { D.set(P + k, x); const n = document.getElementById(P + k); if (n) n.value = x; };
    const cand = () => { const d = v("dir"), due = C.parseDay(v("due")); const b = C.num(v("band")); return { target: v("target").trim(), direction: d, band: b != null && b >= 0 ? b : d === "flat" ? 3 : 0, dueAt: due == null ? null : due + DAY - 1000 }; };
    const msg = el("p", { class: "msg", role: "status" }), ask = el("p", { class: "msg", role: "status" }), prev = el("div", { class: "preview" });
    const dirs = el("div"), whens = el("div"), probT = el("output", { for: P + "prob" });
    function sync() {
      const n = cand();
      dirs.replaceChildren(seg([["up", "오른다", "u"], ["down", "내린다", "d"], ["flat", "횡보한다"]], n.direction, (k) => { D.set(P + "dir", k); sync(); }, "방향"));
      const days = C.parseDay(v("due")) == null ? null : C.daysBetween(today(), v("due"));
      whens.replaceChildren(seg([[7, "1주"], [30, "1개월"], [90, "3개월"], [180, "6개월"]], days, (k) => { set("due", C.isoDay(Date.now() + k * DAY)); sync(); }, "기간"));
      const p = Number(v("prob")); probT.textContent = `${p}%, ${p < 60 ? "반반에 가까워요" : p < 70 ? "조금 기울었어요" : p < 80 ? "열 번 중 일곱 번은 맞을 것 같아요" : p < 90 ? "꽤 자신 있어요" : "거의 확실해요"}`;
      prev.replaceChildren(el("p", { text: n.target && n.direction && n.dueAt ? C.sentence(n) : "대상과 방향을 정하면 여기에 예측 문장이 만들어져요" }), el("small", { text: n.direction ? C.criterion(n) : "맞았는지 가를 기준도 함께 정해져요" }));
    }
    const I = (k, a) => input(P + k, init[k], { oninput: sync, ...a });
    const tidy = btn("Claude로 정리하기", async () => {
      const thought = v("thought").trim(); if (!thought) { ask.className = "msg err"; ask.textContent = "메모를 먼저 적어 주세요."; return; }
      tidy.disabled = true; ask.className = "msg"; ask.textContent = "메모를 읽고 정리하는 중이에요. 보통 10~40초 걸려요.";
      try {
        const r = await AI.organize({ thought, news: v("news"), newsText: v("newstext") });
        if (!r || typeof r !== "object") throw { code: "invalid_json" };
        ["target", "reason", "kill"].forEach(k => { if (typeof r[k] === "string" && r[k]) set(k, r[k]); });
        if (r.symbol) set("symbol", C.symbolOf(r.symbol));
        if (DIR[r.direction]) D.set(P + "dir", r.direction);
        if (C.num(r.band) != null && C.num(r.band) >= 0) set("band", C.num(r.band));
        if (C.num(r.horizonDays) > 0) set("due", C.isoDay(Date.now() + Math.min(3650, Math.round(C.num(r.horizonDays))) * DAY));
        ask.textContent = typeof r.question === "string" && r.question ? `아래에 채웠어요. 한 가지 더 생각해 보세요: ${r.question}` : "아래에 채웠어요. 맞는지 확인하고 고쳐 주세요."; sync();
      } catch (e) { ask.className = "msg err"; ask.textContent = AI.say(e); } finally { tidy.disabled = false; }
    });
    const mic = btn("말로 적기", () => {}, "btn", { hidden: true });
    setupMic(mic, () => document.getElementById(P + "thought"), (t) => { set("thought", `${v("thought")}${v("thought") ? " " : ""}${t}`); }, ask);
    const own = list();
    const submit = btn(old ? "고친 내용 저장" : "예측 저장하기", async () => {
      const n = cand(), fail = !n.target ? "무엇을 예측하는지 적어 주세요." : !DIR[n.direction] ? "방향을 골라 주세요." : n.dueAt == null || n.dueAt <= Date.now() + 3600000 * 24 && v("due") <= today() ? "내일 이후 날짜를 골라 주세요." : C.num(v("band")) == null && String(v("band")).trim() ? "변화 폭은 숫자로 적어 주세요." : "";
      if (fail) { msg.className = "msg err"; msg.textContent = fail; return; }
      const now = Date.now(), at = old ? old.createdAt : now, id = old ? old.id : now.toString(36) + Math.random().toString(36).slice(2, 7), base = C.num(v("base"));
      const doc = { ...(old || {}), v: 2, createdAt: at, updatedAt: now, news: v("news").trim(), newsUrl: v("newsurl").trim(), newsText: v("newstext").trim().slice(0, 50000), thought: v("thought").trim(), statement: C.sentence(n), target: n.target, symbol: C.symbolOf(v("symbol")), direction: n.direction, band: n.band, prob: Number(v("prob")), confidence: Math.round((Number(v("prob")) - 40) / 10), horizonDays: C.daysBetween(C.isoDay(at), v("due")), dueAt: n.dueAt, reason: v("reason").trim(), kill: v("kill").trim(), base: base > 0 ? { price: base, date: C.isoDay(at) } : null, review: null, reflection: null };
      delete doc.id; submit.disabled = true;
      if (await save(s => s.setNote(id, doc))) { D.clear(P); toast(`저장했어요. ${day(n.dueAt)}이 지나면 확인할 차례로 알려 드려요.`); go(old ? "n-" + id : "home"); }
      submit.disabled = false;
    }, "btn main wide");
    root.append(el("div", { class: "narrow" }, head(old ? "예측 고치기" : "예측 쓰기"),
      field(P + "thought", "무슨 생각이 들었나요?", I("thought", { tag: "textarea", rows: 4, placeholder: "예: 금리가 더 오르면 기술주가 부담스러워서 나스닥이 한 달 안에 빠질 것 같다" })),
      el("details", { class: "field", open: !!(v("news") || v("newsurl")) }, el("summary", { text: "본 뉴스 붙이기" }), el("div", { style: "margin-top:12px" }, field(P + "news", "뉴스 한 줄", I("news")), field(P + "newsurl", "링크", I("newsurl", { inputmode: "url", placeholder: "https://" })), field(P + "newstext", "기사 본문", I("newstext", { tag: "textarea", rows: 4 })))),
      el("div", { class: "acts" }, AI.on ? tidy : null, mic), ask,
      el("section", { style: "margin-top:22px" }, el("h2", { text: "맞았는지 확인할 수 있게 정하기" }),
        el("div", { class: "two" }, field(P + "target", "무엇이", I("target", { list: "own", placeholder: "예: 나스닥 종합지수", onchange: (e) => { const h = own.find(x => x.name === e.target.value); if (h) set("symbol", h.symbol); } })), field(P + "symbol", "종목 코드 (있으면)", I("symbol", { placeholder: "예: AAPL, 005930", autocapitalize: "characters" }))),
        el("datalist", { id: "own" }, own.map(h => el("option", { value: h.name }))),
        el("div", { class: "field" }, el("span", { class: "lab", text: "어떻게 될까요?" }), dirs),
        field(P + "band", "얼마나 (%)", I("band", { inputmode: "decimal", placeholder: "비워 두면 방향만 봐요. 횡보는 ±3%로 봐요" })),
        el("div", { class: "field" }, el("label", { for: P + "due", text: "언제까지" }), whens, el("div", { style: "margin-top:8px" }, I("due", { type: "date", min: C.isoDay(Date.now() + DAY) }))),
        el("div", { class: "field" }, el("label", { for: P + "prob", text: "맞을 확률은 얼마일까요?" }), I("prob", { type: "range", min: 50, max: 95, step: 5 }), el("p", { class: "sub" }, probT)),
        field(P + "reason", "그렇게 보는 근거", I("reason", { tag: "textarea", rows: 2 })),
        field(P + "kill", "이런 일이 생기면 내 생각이 틀린 것", I("kill", { tag: "textarea", rows: 2, placeholder: "예: 연준이 금리를 내리는데도 지수가 계속 빠진다" }), "미리 적어 두면 나중에 핑계를 대기 어려워요."),
        field(P + "base", "지금 값 (알면)", I("base", { inputmode: "decimal" }), "비워 두면 확인할 때 시작일의 값을 찾아요."),
        prev, msg, submit)));
    sync();
  }
  async function setupMic(b, target, add, msg) {
    const d = window.claude && window.claude.use ? await claude.use("dictation").catch(() => null) : null; if (!d || !b.isConnected) return;
    let on = false; b.hidden = false; const offs = [];
    const say = (t) => { msg.className = "msg"; msg.textContent = t; };
    offs.push(d.onPartial(({ text }) => { if (b.isConnected) say(text); }), d.onFinal(({ text }) => { if (b.isConnected) { add(text); say("듣고 있어요."); } }), d.onState(({ state }) => { on = state === "listening"; b.textContent = on ? "그만 말하기" : "말로 적기"; if (!on && b.isConnected) say(""); }));
    b.onclick = () => { if (on) d.stop(); else d.start().catch((e) => { if (e && e.code === "not_granted") b.hidden = true; say("마이크를 쓸 수 없어요. 글로 적어 주세요."); }); };
    addEventListener("hashchange", () => { if (on) d.stop(); offs.forEach(f => typeof f === "function" && f()); }, { once: true });
  }

  /* ---------- 예측 하나 ---------- */
  function detail(root, id) {
    const n = S.notes.find(x => x.id === id);
    if (!n) { root.append(empty("예측을 찾을 수 없어요", "지워졌거나 다른 사람의 노트에 있는 예측이에요.", el("a", { class: "btn", href: "#notes" }, "목록으로"))); return; }
    const s = status(n), done = s in VERDICT, r = n.review;
    if (done && r.seen === false && !n._seen) { n._seen = true; save(x => x.patchNote(id, { review: { seen: true } })); }
    const fact = (k, v) => v ? [el("dt", { text: k }), el("dd", {}, v)] : null;
    const L = el("div"), R = el("div");
    root.append(el("div", { class: "top" }, el("div", {}, el("p", { class: "sub", text: `${n.example ? "예시, " : ""}${day(n.createdAt)}에 쓴 예측` }), el("h1", { text: title(n) }))), el("div", { class: "cols" }, L, R));
    if (done) L.append(el("section", {}, el("p", { class: "big", text: { hit: "맞았어요", partial: "절반만 맞았어요", miss: "빗나갔어요" }[s] }), r.actual ? el("p", { style: "font-weight:650", text: r.actual }) : null, r.summary ? el("p", { class: "prose", text: r.summary }) : null,
      el("p", { class: "sub", text: `${day(r.checkedAt || n.dueAt)}에 확인` }), (Array.isArray(r.sources) ? r.sources : []).map(u => link(u, host(u))).filter(Boolean).flatMap((a, i) => [i ? ", " : "출처: ", a])));
    else if (s === "due") L.append(judgeBox(n));
    else L.append(el("section", {}, el("p", { class: "big", text: `${left(n)}일 남았어요` }), el("p", { class: "sub", text: `${day(n.dueAt)}까지` }), el("span", { class: "track" }, el("i", { style: `width:${Math.min(100, Math.max(2, (Date.now() - n.createdAt) / (n.dueAt - n.createdAt) * 100))}%` }))));
    if (done && !n.example) L.append(reflect(n));
    R.append(el("section", {}, el("h2", { text: "예측 내용" }), el("dl", { class: "facts" },
      fact("판정 기준", C.criterion(n) + (n.band == null && !n.magnitude && n.direction === "flat" ? " (따로 정하지 않아 기본값을 써요)" : "")), fact("확신", C.probOf(n) != null ? C.probOf(n) + "%" : ""), fact("확인일", day(n.dueAt, true)), fact("시작 값", n.base ? `${n.base.price.toLocaleString("ko-KR")} (${dayS(n.base.date)})` : ""),
      fact("근거", n.reason), fact("틀렸다고 볼 신호", n.kill), fact("본 뉴스", n.news), fact("뉴스 링크", link(n.newsUrl, host(n.newsUrl)) || n.newsUrl), fact("처음 메모", n.thought !== n.statement ? n.thought : "")),
      n.newsText ? el("details", {}, el("summary", { text: "뉴스 본문" }), el("p", { class: "prose", text: n.newsText })) : null));
    const log = n.log || [], ta = input(`log-${id}`, "", { tag: "textarea", rows: 2, placeholder: "예: 실적은 좋았는데 주가는 그대로다" });
    R.append(el("section", {}, el("h2", { text: "중간 메모" }), log.map(x => el("p", { style: "margin-bottom:10px" }, el("small", { text: day(x.at) }), el("br"), x.text)), done ? (log.length ? null : el("p", { class: "sub", text: "남긴 메모가 없어요." })) :
      [el("div", { class: "field" }, el("label", { for: `log-${id}`, text: "그사이 달라진 생각" }), ta), btn("메모 남기기", async () => { const t = ta.value.trim(); if (t && await save(x => x.patchNote(id, { log: [...log, { at: Date.now(), text: t }] }))) { D.clear(`log-${id}`); ta.value = ""; render(true); } })]));
    const fresh = !done && !n.example && Date.now() - n.createdAt < DAY;
    R.append(el("section", {}, el("div", { class: "acts" }, fresh ? btn("고치기", () => go("e-" + id)) : null, btn("글로 복사", () => copy(shareOne(n), "예측을 복사했어요. 금액은 들어 있지 않아요.")),
      btn("지우기", async () => { const { id: _, _seen, ...keep } = n; if (await save(x => x.deleteNote(id))) { go("notes"); toast("예측을 지웠어요.", () => save(x => x.setNote(id, keep))); } })),
      fresh ? el("p", { class: "sub", text: "쓴 지 하루가 지나면 예측은 고칠 수 없어요. 생각이 바뀌면 중간 메모에 남겨요." }) : null));
  }

  function judgeBox(n) {
    const P = `j-${n.id}-`, msg = el("p", { class: "msg", role: "status" }), out = el("div"), srcs = el("p", { class: "sub" });
    const a = input(P + "a", n.base ? n.base.price : "", { inputmode: "decimal", oninput: draw }), z = input(P + "z", "", { inputmode: "decimal", oninput: draw });
    const urls = () => D.get(P + "url", []);
    function draw() {
      const j = C.judge(n, a.value, z.value);
      out.replaceChildren(j ? el("p", { style: "font-size:20px;font-weight:700;margin:4px 0 12px", text: `${pct(j.change / 100, 2)}, ${VERDICT[j.verdict]}이에요` }) : el("p", { class: "sub", text: "두 값을 넣으면 정해 둔 기준으로 바로 판정해요." }));
      srcs.replaceChildren(...urls().map(u => link(u, host(u))).filter(Boolean).flatMap((x, i) => [i ? ", " : "출처: ", x]));
      ok.disabled = !j;
    }
    async function finish(review) {
      if (await save(s => s.patchNote(n.id, { review: { ...review, checkedAt: Date.now(), seen: true } }))) { D.clear(P); render(true); scrollTo(0, 0); }
    }
    const ok = btn("이 결과로 저장", () => {
      const j = C.judge(n, a.value, z.value); if (!j) return;
      const f = (x) => C.num(x).toLocaleString("ko-KR", { maximumFractionDigits: 4 });
      finish({ verdict: j.verdict, start: C.num(a.value), end: C.num(z.value), change: j.change, actual: `${f(a.value)} → ${f(z.value)} (${pct(j.change / 100, 2)})`, summary: D.get(P + "note", ""), sources: urls(), by: urls().length ? "web" : "me" });
    }, "btn main");
    const find = btn("웹에서 두 값 찾기", async () => {
      find.disabled = true; msg.className = "msg"; msg.textContent = "두 날짜의 값을 찾는 중이에요. 1~2분 걸릴 수 있어요.";
      try {
        const r = await AI.outcome(n), good = (x) => x && C.num(x.value) > 0 && /^https:\/\//i.test(String(x.url || "")) && C.parseDay(x.date) != null;
        /* 요청한 날짜에서 많이 벗어난 값은 넣지 않는다. 월간 통계를 생각해 45일까지 본다. */
        const near = (x, ms) => good(x) && Math.abs(C.daysBetween(x.date, C.isoDay(ms))) <= 45;
        const st = near(r && r.start, n.createdAt) ? r.start : null, en = near(r && r.end, n.dueAt) ? r.end : null, put = (node, k, x) => { node.value = x; D.set(P + k, String(x)); };
        if (st && !n.base) put(a, "a", C.num(st.value));
        if (en) put(z, "z", C.num(en.value));
        D.set(P + "url", [st && !n.base && st.url, en && en.url].filter(Boolean)); D.set(P + "note", en ? String((r && r.note) || "").slice(0, 600) : "");
        msg.textContent = [st || en ? `찾은 값: ${[st && `시작 ${st.value} (${dayS(st.date)})`, en && `끝 ${en.value} (${dayS(en.date)})`].filter(Boolean).join(", ")}. 출처를 열어 맞는지 확인해 주세요.` : "믿을 만한 값을 찾지 못했어요.", r && r.note].filter(Boolean).join(" ");
        draw();
      } catch (e) { msg.className = "msg err"; msg.textContent = AI.say(e); } finally { find.disabled = false; }
    });
    const why = input(P + "why", "", { tag: "textarea", rows: 2, placeholder: "무엇을 보고 판단했나요?" });
    const sec = el("section", {}, el("h2", { text: "실제로는 어떻게 됐나요?" }), el("div", { class: "box" },
      AI.web && !isDemo() ? el("div", { class: "field" }, find) : null, msg,
      el("div", { class: "two" }, field(P + "a", `${day(n.createdAt)} 값`, a), field(P + "z", `${day(n.dueAt)} 값`, z)), srcs, out, ok),
      el("details", { style: "margin-top:16px" }, el("summary", { text: "숫자로 확인하기 어려운 예측이에요" }), el("div", { style: "margin-top:12px" }, field(P + "why", "판단한 이유", why),
        el("div", { class: "acts" }, Object.entries(VERDICT).map(([k, t]) => btn(t, () => { if (!why.value.trim()) { toast("판단한 이유를 먼저 적어 주세요."); why.focus(); return; } finish({ verdict: k, actual: "", summary: why.value.trim(), by: "me" }); }))))));
    draw(); return sec;
  }

  function reflect(n) {
    const P = `r-${n.id}-`, ref = n.reflection || {}, miss = n.review.verdict !== "hit";
    let picked = D.get(P + "c", ref.causes || []);
    const chips = el("div", { class: "seg field" }), msg = el("p", { class: "msg", role: "status" }), guide = el("p", { class: "prose", text: ref.guide || "" }), gbox = el("div", { class: "box field", hidden: !ref.guide }, guide);
    const draw = () => chips.replaceChildren(...(miss ? MISS : HIT).map(c => btn(c, () => { picked = picked.includes(c) ? picked.filter(x => x !== c) : [...picked, c]; D.set(P + "c", picked); draw(); }, "", { "aria-pressed": String(picked.includes(c)) })));
    draw();
    const mine = input(P + "mine", ref.mine, { tag: "textarea", rows: 3 }), lesson = input(P + "lesson", ref.lesson, { placeholder: "예: 모두가 예상한 뉴스는 이미 가격에 들어 있다" });
    const ask = btn("Claude에게 물어보기", async () => {
      if (S.coach) { S.coach.abort(); return; }
      const ctl = S.coach = new AbortController(); ask.textContent = "그만"; msg.className = "msg"; msg.textContent = "생각하는 중이에요."; 
      try { const t = await AI.coach(n, picked, (x) => { gbox.hidden = false; guide.textContent = x; msg.textContent = ""; }, ctl.signal); guide.textContent = t; await save(s => s.patchNote(n.id, { reflection: { guide: t } })); msg.textContent = ""; }
      catch (e) { msg.className = "msg err"; msg.textContent = AI.say(e); } finally { S.coach = null; ask.textContent = "다시 물어보기"; }
    });
    return el("section", {}, el("h2", { text: n.review.verdict === "partial" ? "무엇이 모자랐을까요?" : miss ? "왜 빗나갔을까요?" : "왜 맞았을까요?" }), chips, AI.on && !isDemo() ? el("div", { class: "field" }, ask) : null, msg, gbox,
      field(P + "mine", "내 생각", mine), field(P + "lesson", "다음에 기억할 한 줄", lesson),
      btn(ref.savedAt ? "다시 저장" : "돌아보기 저장", async () => { if (await save(s => s.patchNote(n.id, { reflection: { causes: picked, mine: mine.value.trim(), lesson: lesson.value.trim(), savedAt: Date.now() } }))) { D.clear(P); toast("저장했어요. 돌아보기에 모아 둘게요."); render(true); } }, "btn main"));
  }

  /* ---------- 내 주식 ---------- */
  function stocks(root) {
    const l = list(), q = S.docs.quotes || {}, pf = S.docs.current, c = cur(), R = rate(), T = today();
    if (!l.length) { root.append(head("내 주식"), empty("가진 주식을 넣어 보세요", "표를 붙여 넣거나 증권 앱의 보유 종목 화면을 캡처해 넣으면 돼요. 시세는 웹에서 찾아 새로 고쳐요.", btn("종목 넣기", addDialog, "btn main"), S.notes.length || isDemo() ? null : btn("예시로 둘러보기", startDemo))); return; }
    const t = C.totals(l, c, R), stale = C.staleSymbols(l, T);
    root.append(head("내 주식", btn(S.busy ? "찾는 중" : "시세 찾기", () => refresh(), "btn main", { disabled: !!S.busy }), btn("종목 넣기", addDialog)));
    root.append(busyLine() || "");
    const ask = Object.entries(q.ask || {}).filter(([s]) => l.some(h => h.symbol === s));
    if (ask.length) root.append(el("section", { class: "flush" }, el("h2", { text: "가격이 많이 달라 확인이 필요해요" }), ask.map(([s, x]) => { const h = l.find(y => y.symbol === s); return el("div", { class: "item" }, el("p", {}, `${h.name}: ${money(h.last, h.currency)} → ${money(x.price, h.currency)}. ${x.why}. `, link(x.url, "출처 보기")), el("div", { class: "acts" },
      btn("이 가격으로 바꾸기", () => settle(s, x)), btn("쓰지 않기", () => settle(s, null)))); })));
    const L = el("div"), Rr = el("div");
    root.append(el("div", { class: "cols" }, L, Rr));
    L.append(el("section", {}, el("p", { class: "big", text: money(t.value, c) }), el("p", { style: "font-size:18px" }, "산 값보다 ", el("b", { class: tone(t.pl), text: `${money(t.pl, c, true)} (${pct(t.rate)})` })),
      el("p", { class: "sub", text: ageText(l) + (stale.length ? `. ${stale.length}개는 오래된 가격이에요.` : ".") }),
      pf && pf.asOf ? el("p", { class: "sub", text: `수량과 평균 단가는 ${dayS(pf.asOf)} 증권사 기록이에요. 그 뒤에 사고판 것은 종목을 눌러 고쳐 주세요.` }) : null,
      t.left ? el("p", { class: "msg err", text: `가격이나 환율이 없어 합계에서 뺀 종목이 ${t.left}개 있어요.` }) : null,
      R ? el("div", { style: "margin-top:12px;max-width:220px" }, seg([["KRW", "원화"], ["USD", "달러"]], c, (k) => save(s => s.setDoc("settings", { ...settings(), cur: k })).then(() => render(true)), "표시 통화")) : null));
    L.append(el("section", { class: "hold" }, el("h2", { text: `가진 종목 ${l.length}개` }), [...l].sort((a, b) => (C.convert(b.value, b.currency, c, R) ?? 0) - (C.convert(a.value, a.currency, c, R) ?? 0)).map(h => {
      const old = stale.includes(h.symbol), d = el("details", { open: S.open === h.symbol, ontoggle: () => { if (d.open) S.open = h.symbol; else if (S.open === h.symbol) S.open = null; } },
        el("summary", {}, el("span", {}, el("b", { text: h.name }), el("small", { text: qty(h.qty) })),
          el("span", {}, money(h.last, h.currency), el("small", {}, el("span", { class: old ? "old" : "", text: h.lastDate ? dayS(h.lastDate) : "가격 없음" }))),
          el("span", {}, el("b", { text: M(h.value, h.currency) }), el("small", { class: tone(h.pl), text: h.pl == null ? "" : `${pct(h.rate)}` }))),
        el("div", { class: "more" }, el("dl", { class: "facts" }, [["손익", h.pl == null ? "" : M(h.pl, h.currency, true)], ["평균 단가", money(h.avg, h.currency)], ["투자한 돈", M(h.cost, h.currency)], ["판 손익", h.realized ? M(h.realized, h.currency, true) : ""], ["처음 산 날", h.firstBuy ? dayS(h.firstBuy) : ""], ["시세 출처", h.url ? link(h.url, host(h.url)) : h.origin === "broker" ? "증권사 기록" : "직접 입력"], ["지난 검색", old && q.miss && q.miss[h.symbol]]].filter(x => x[1]).map(([k, v]) => [el("dt", { text: k }), el("dd", {}, v)])),
          predsOf(h).map(noteRow),
          h.trades && h.trades.length ? el("details", { class: "field", style: "border:0" }, el("summary", { style: "display:list-item;padding:8px 0", text: `최근 거래 ${Math.min(8, h.trades.length)}건` }), h.trades.slice(0, 8).map(x => el("p", { class: "trade" }, el("span", { text: x.d }), el("b", { class: x.side === "BUY" ? "up" : "down", text: x.side === "BUY" ? "삼" : "팖" }), el("span", { text: `${qty(C.num(x.qty) || 0)}, ${money(x.price, h.currency)}` })))) : null,
          el("div", { class: "acts" }, btn("고치기", () => editDialog(h)), btn("이 종목 예측 쓰기", () => { D.set("w-target", h.name); D.set("w-symbol", h.symbol); go("write"); }))));
      return d;
    })));

    const top = t.rows[0], rows = t.rows.slice(0, 7), rest = t.rows.slice(7).reduce((s, x) => s + x.weight, 0), mx = Math.max(...t.rows.map(x => x.weight), rest, .01);
    if (top) Rr.append(el("section", {}, el("h2", { text: `${top.name} 비중이 ${Math.round(top.weight * 100)}%로 가장 커요` }), el("div", { class: "rows" }, rows.map(x => bar(x.name, x.weight / mx * 100, (x.weight * 100).toFixed(1) + "%")), rest ? bar(`나머지 ${t.rows.length - 7}개`, rest / mx * 100, (rest * 100).toFixed(1) + "%") : null)));
    const pts = [pf && pf.total && pf.asOf ? { d: pf.asOf, rate: C.num(pf.total.rate) } : null, ...((S.docs.history && S.docs.history.points) || [])].filter(p => p && p.rate != null);
    const z = l.map(h => h.lastDate).filter(Boolean).sort().pop(); if (z && t.rate != null && (!pts.length || z > pts[pts.length - 1].d)) pts.push({ d: z, rate: t.rate });
    if (pts.length > 1) Rr.append(trend(pts));
    if (pf && pf.weeks && pf.weeks.length) Rr.append(weeks(pf, l));
    if (pf && pf.realized && pf.realized.length) Rr.append(el("section", {}, el("h2", { text: "모두 판 종목" }), el("div", { class: "rows" }, pf.realized.slice(0, 12).map(x => el("div", { class: "sh", style: "margin:0" }, el("span", {}, x.name || x.symbol, " ", el("small", { text: x.lastSell ? dayS(x.lastSell) : "" })), el("b", { class: tone(x.realized), text: M(x.realized, x.currency, true) }))))));
    root.append(el("p", { class: "sub", style: "padding:20px 0", text: `배당과 살 때의 환율은 손익에 넣지 않았어요.${R ? ` 원화는 1달러 ${R.toLocaleString("ko-KR", { maximumFractionDigits: 1 })}원(${dayS(fx().date)})으로 바꿨어요.` : ""}` }));
  }
  const predsOf = (h) => S.notes.filter(n => !n.example && ((n.symbol && n.symbol === h.symbol) || (!n.symbol && h.name && (n.target || "").includes(h.name))));
  function settle(s, x) { const q = structuredClone(S.docs.quotes); delete q.ask[s]; if (x) (q.items ||= {})[s] = { price: x.price, date: x.date, url: x.url }; else (q.miss ||= {})[s] = "찾은 가격을 쓰지 않았어요"; save(st => st.setDoc("quotes", q)).then(() => render(true)); }

  function trend(pts) {
    const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"), out = el("p", { class: "sub" });
    svg.setAttribute("class", "line"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", pts.map(p => `${dayS(p.d)} ${pct(p.rate)}`).join(", "));
    const say = (p) => { out.textContent = `${dayS(p.d)}, 산 값보다 ${pct(p.rate)}`; };
    const draw = () => {
      const w = svg.clientWidth || 320, h = 170, a = C.parseDay(pts[0].d), z = C.parseDay(pts[pts.length - 1].d) || a + 1, ys = pts.map(p => p.rate).concat(0), lo = Math.min(...ys), hi = Math.max(...ys), sp = hi - lo || .01;
      const X = (p) => 8 + (C.parseDay(p.d) - a) / ((z - a) || 1) * (w - 16), Y = (v) => 14 + (hi - v) / sp * (h - 28), mk = (t, o) => { const e = document.createElementNS(NS, t); for (const k in o) e.setAttribute(k, o[k]); svg.append(e); return e; };
      svg.replaceChildren(); svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      mk("line", { x1: 0, x2: w, y1: Y(0), y2: Y(0), stroke: "var(--mid)", "stroke-width": 1 });
      mk("path", { d: pts.map((p, i) => `${i ? "L" : "M"}${X(p)} ${Y(p.rate)}`).join(""), fill: "none", stroke: "var(--ink)", "stroke-width": 2, "stroke-linejoin": "round" });
      const last = pts[pts.length - 1], dot = mk("circle", { r: 5, fill: "var(--ink)", stroke: "var(--bg)", "stroke-width": 2, cx: X(last), cy: Y(last.rate) });
      const at = (e) => { const x = e.clientX - svg.getBoundingClientRect().left, p = pts.reduce((b, q) => Math.abs(X(q) - x) < Math.abs(X(b) - x) ? q : b); dot.setAttribute("cx", X(p)); dot.setAttribute("cy", Y(p.rate)); say(p); };
      svg.onpointermove = at; svg.onpointerdown = at;
    };
    const ro = new ResizeObserver(draw); ro.observe(svg); say(pts[pts.length - 1]);
    return el("section", {}, el("h2", { text: "수익률이 움직인 길" }), svg, el("div", { class: "axis" }, el("span", { text: dayS(pts[0].d) }), el("span", { text: dayS(pts[pts.length - 1].d) })), out, el("p", { class: "sub", text: "시세를 새로 고칠 때마다 점이 하나씩 늘어요. 가로선은 산 값이에요." }));
  }
  function weeks(pf, l) {
    const w = pf.weeks, i = S.week == null ? w.length - 1 : S.week, x = w[i], mx = Math.max(...w.map(k => Math.abs(k.pl)), 1), cm = Math.max(...(x.items || []).map(k => Math.abs(k.pl)), .01), nm = Object.fromEntries([...(pf.realized || []), ...l].map(h => [h.symbol, h.name]));
    return el("section", {}, el("h2", { text: "주마다 번 돈" }), el("p", { class: "sub", text: `증권사 기록이 있는 ${dayS(w[w.length - 1].end)}까지예요.` }),
      el("div", { class: "weeks" }, w.map((k, j) => btn([el("span", {}, k.pl >= 0 ? el("i", { class: "u", style: `height:${k.pl / mx * 100}%` }) : null), el("span", {}, k.pl < 0 ? el("i", { class: "d", style: `height:${-k.pl / mx * 100}%` }) : null)], () => { S.week = j; render(true); }, "", { "aria-pressed": String(i === j), "aria-label": `${dayS(k.end)} 주 ${M(k.pl, "USD", true)}`, title: `${dayS(k.end)} 주 ${M(k.pl, "USD", true)}` }))),
      el("div", { class: "axis" }, el("span", { text: dayS(w[0].end) }), el("span", { text: dayS(w[w.length - 1].end) })),
      el("p", { style: "margin-top:12px" }, `${dayS(x.start)}부터 ${dayS(x.end)}까지 `, el("b", { class: tone(x.pl), text: `${M(x.pl, "USD", true)} (${pct(x.rate)})` })),
      el("div", { class: "rows" }, (x.items || []).map(k => { const p = Math.abs(k.pl) / cm * 50; return el("div", { class: "hb" }, el("span", { text: nm[k.symbol] || k.symbol }), el("span", { class: "t mid" }, el("i", { class: k.pl >= 0 ? "u" : "d", style: k.pl >= 0 ? `left:50%;width:${p}%` : `right:50%;width:${p}%` })), el("span", { text: M(k.pl, "USD", true) })); })));
  }

  async function putItems(items) {
    const now = Date.now(), keep = ((S.docs.manual && S.docs.manual.items) || []).filter(m => !items.some(x => x.symbol === m.symbol));
    return save(s => s.setDoc("manual", { items: [...keep, ...items.map(x => ({ ...x, at: now }))] }));
  }
  function editDialog(h) {
    const f = {}, I = (k, label, v, a) => { f[k] = el("input", { id: "x-" + k, value: v ?? "", ...a }); return field("x-" + k, label, f[k]); }, msg = el("p", { class: "msg err" });
    dialog(h.name, el("div", { class: "two" }, I("qty", "수량", h.qty, { inputmode: "decimal" }), I("avg", `평균 단가 (${h.currency === "KRW" ? "원" : "달러"})`, h.avg, { inputmode: "decimal" })), I("last", "현재가 (바꿀 때만)", "", { inputmode: "decimal", placeholder: h.last == null ? "" : String(h.last) }), msg,
      el("div", { class: "acts" }, btn("저장", async () => {
        const q = C.num(f.qty.value), a = C.num(f.avg.value), p = C.num(f.last.value);
        if (!(q > 0) || !(a > 0) || (f.last.value.trim() && !(p > 0))) { msg.textContent = "0보다 큰 숫자로 적어 주세요."; return; }
        if (p == null && h.lastDate) { /* 가격은 그대로 두고 수량만 고칠 때, 원래 날짜의 시세를 잃지 않는다 */
          const qs = structuredClone(S.docs.quotes || {}); (qs.items ||= {})[h.symbol] ||= { price: h.last, date: h.lastDate, url: h.url || "" }; await save(s => s.setDoc("quotes", qs)); }
        if (await putItems([{ symbol: h.symbol, name: h.name, currency: h.currency, qty: q, avg: a, last: p }])) { closeDlg(); toast("고쳤어요."); render(true); }
      }, "btn main"), btn("목록에서 빼기", async () => { const before = structuredClone(S.docs.manual || { items: [] }); if (await putItems([{ symbol: h.symbol, removed: true }])) { closeDlg(); render(true); toast(`목록에서 뺐어요: ${h.name}`, () => save(s => s.setDoc("manual", before)).then(() => render(true))); } }), btn("닫기", closeDlg, "text")));
  }
  function addDialog() {
    const ta = input("add-text", "", { tag: "textarea", rows: 6, placeholder: "애플, AAPL, 3, 210.5\n삼성전자, 005930, 10, 71200" }), msg = el("p", { class: "msg", role: "status" });
    const file = el("input", { id: "add-img", type: "file", accept: "image/png,image/jpeg,image/webp", multiple: true, onchange: async () => { if (file.files.length) await run(() => AI.readHoldings({ images: [...file.files].slice(0, 4) })); } });
    async function run(job) {
      msg.className = "msg"; msg.textContent = "읽는 중이에요. 보통 10~40초 걸려요.";
      try { const r = await job(); const rows = (Array.isArray(r) ? r : []).filter(x => x && (x.name || x.symbol)); if (!rows.length) throw { code: "invalid_json" }; confirmRows(rows); } catch (e) { msg.className = "msg err"; msg.textContent = AI.say(e); }
    }
    dialog("종목 넣기", el("p", { class: "sub", text: "한 줄에 하나씩 이름, 코드, 수량, 평균 단가를 적어요. 엑셀에서 복사해 붙여도 돼요." }), el("div", { class: "field", style: "margin-top:10px" }, el("label", { for: "add-text", text: "종목 표" }), ta),
      AI.images && !isDemo() ? el("div", { class: "field" }, el("label", { for: "add-img", text: "또는 증권 앱 화면 캡처" }), file, el("small", { text: "사진은 읽기 위해 Claude에게 보내고 노트에는 저장하지 않아요. 계좌번호는 가리고 올려 주세요." })) : null, msg,
      el("div", { class: "acts" }, btn("다음", () => {
        const text = ta.value.trim(); if (!text) { msg.className = "msg err"; msg.textContent = "종목을 적어 주세요."; return; }
        const p = C.parseHoldings(text);
        if (p.ok.length && !p.bad.length) confirmRows(p.ok); else if (AI.on && !isDemo()) run(() => AI.readHoldings({ text })); else { msg.className = "msg err"; msg.textContent = `읽지 못한 줄: ${p.bad.slice(0, 3).join(" / ")}`; }
      }, "btn main"), btn("닫기", closeDlg, "text")));
  }
  function confirmRows(rows) {
    const msg = el("p", { class: "msg err" }), F = [["name", "이름"], ["symbol", "코드"], ["qty", "수량"], ["avg", "평균 단가"]];
    const eds = rows.slice(0, 60).map((x, i) => { const f = {}, node = el("div", { class: "edit" }, F.map(([k, t]) => el("label", {}, t, f[k] = el("input", { id: `c-${i}-${k}`, value: x[k] ?? "", inputmode: k === "qty" || k === "avg" ? "decimal" : null }))),
      el("label", {}, "통화", f.currency = el("select", { id: `c-${i}-cur` }, el("option", { value: "USD", text: "달러" }), el("option", { value: "KRW", text: "원" }))), el("div", { style: "align-self:end" }, btn("이 줄 빼기", () => { f.off = true; node.remove(); }, "text")));
      f.currency.value = x.currency === "KRW" ? "KRW" : "USD"; f.last = C.num(x.last); return { f, node }; });
    dialog("이대로 넣을까요?", el("p", { class: "sub", text: "이미 있는 종목은 새 값으로 바뀌어요." }), eds.map(e => e.node), msg, el("div", { class: "acts" }, btn("넣기", async () => {
      const out = [];
      for (const { f } of eds) { if (f.off) continue; const name = f.name.value.trim(), q = C.num(f.qty.value), a = C.num(f.avg.value); if (!name || !(q > 0) || !(a > 0)) { msg.textContent = `${name || "이름이 없는 종목"}의 수량과 평균 단가를 확인해 주세요.`; return; } out.push({ symbol: C.symbolOf(f.symbol.value) || name.slice(0, 16), name, qty: q, avg: a, last: f.last > 0 ? f.last : null, currency: f.currency.value }); }
      if (out.length && await putItems(out)) { D.clear("add-"); closeDlg(); toast(`${out.length}개를 넣었어요.`); go("stocks"); render(true); }
    }, "btn main"), btn("닫기", closeDlg, "text")));
  }

  /* ---------- 돌아보기 ---------- */
  function review(root) {
    const s = C.stats(S.notes), few = s.n < 10;
    if (!s.n) { root.append(head("돌아보기"), empty("아직 확인한 예측이 없어요", "결과를 하나 확인할 때마다 적중률, 자신감의 정확도, 자주 하는 실수가 여기에 쌓여요.", S.notes.some(n => status(n) === "due") ? btn("확인할 예측 보기", () => { S.filter = "due"; go("notes"); }, "btn main") : null, isDemo() ? null : btn("예시로 둘러보기", startDemo))); return; }
    const g = s.gap, t = few ? `확인한 ${s.n}개 중 ${s.hits}개가 맞았어요` : g > 7 ? `생각보다 ${g}%p 덜 맞아요` : g < -7 ? `생각보다 ${-g}%p 더 맞아요` : "자신한 만큼 맞히고 있어요";
    root.append(head(t, btn("요약 복사", () => copy(shareAll(s), "요약을 복사했어요. 금액은 들어 있지 않아요."))));
    if (few) root.append(el("p", { class: "sub", text: `아직 ${s.n}개라 우연의 몫이 커요. 10개가 넘으면 흐름을 믿을 만해져요.` }));
    const L = el("div"), R = el("div"); root.append(el("div", { class: "cols" }, L, R));
    L.append(el("section", {}, el("h2", { text: "자신한 만큼 맞았나" }), s.stated != null ? el("p", {}, `평균 ${s.stated}% 자신했고, 실제로는 ${s.rate}% 맞았어요.`) : null, dots(s.done),
      el("div", { class: "rows" }, s.buckets.filter(b => b.n).map(b => bar(`${b.lo}~${b.hi}% 확신`, b.rate, `${b.rate}% (${b.n}개)`, "", b.stated))), el("p", { class: "sub", text: "막대는 실제 적중률, 노란 눈금은 그때 적은 확신이에요. 부분 적중은 반으로 쳐요." })));
    const lessons = S.notes.filter(n => n.reflection && n.reflection.lesson).sort((a, b) => (b.reflection.savedAt || 0) - (a.reflection.savedAt || 0));
    L.append(el("section", {}, el("h2", { text: "내가 적은 교훈" }), lessons.length ? lessons.map(n => el("a", { class: "item", href: "#n-" + n.id }, el("span", { class: "ttl", text: n.reflection.lesson }), el("small", { text: `${n.target || "예측"}, ${VERDICT[n.review && n.review.verdict] || ""}` }))) : el("p", { class: "sub", text: "결과 화면에서 한 줄 교훈을 적으면 모여요." })));
    const part = (h, a) => el("section", {}, el("h2", { text: h }), el("div", { class: "rows" }, a.filter(x => x.n).map(x => bar(x.label, x.rate, `${x.rate}% (${x.n}개)`))));
    R.append(part("방향별 적중률", s.byDir), part("기간별 적중률", s.byTerm));
    if (s.causes.length) R.append(el("section", {}, el("h2", { text: "자주 고른 이유" }), el("div", { class: "rows" }, s.causes.slice(0, 6).map(([k, v]) => el("div", { class: "sh", style: "margin:0" }, k, el("b", { text: v + "번" }))))));
  }

  /* ---------- 관리 ---------- */
  function prefs(root) {
    const m = S.store ? S.store.mode : "local", W = { owner: "내 claude.ai 계정에 저장돼요. 이 페이지를 공유해도 내 예측과 주식은 다른 사람에게 보이지 않아요.", private: "내 claude.ai 계정의 개인 공간에 저장돼요. 이 페이지를 만든 사람도 볼 수 없어요.", local: "지금 쓰는 브라우저에만 저장돼요. 브라우저 기록을 지우면 사라지니 가끔 백업해 주세요.", demo: "예시라서 저장되지 않아요." };
    const file = el("input", { id: "imp", type: "file", accept: ".json,application/json", onchange: async () => { if (!file.files[0]) return; try { restore(JSON.parse(await file.files[0].text())); } catch (_) { toast("백업 파일을 읽지 못했어요."); } } });
    const paste = el("textarea", { id: "imp-t", rows: 3, "aria-label": "백업 글" }), save_ = btn("파일로 받기", () => {}, "btn", { hidden: true });
    if (window.claude && window.claude.use) claude.use("downloads").then(d => { if (!d) return; save_.hidden = false; save_.onclick = () => d.save({ filename: `예측노트-${today()}.json`, data: backup() }).then(() => toast("백업을 받았어요."), () => toast("파일을 받지 않았어요.")); }).catch(() => {});
    root.append(el("div", { class: "narrow" }, head("관리"),
      el("section", {}, el("h2", { text: "저장되는 곳" }), el("p", { text: W[m] })),
      el("section", {}, el("h2", { text: "시세 새로 고침" }), el("label", { class: "check" }, el("input", { id: "auto", type: "checkbox", checked: !!settings().auto, onchange: (e) => { const auto = e.target.checked; save(s => s.setDoc("settings", { ...settings(), auto })); } }), el("span", {}, "페이지를 열 때 오래된 시세를 알아서 찾기", el("small", { style: "display:block", text: "하루에 한 번만 찾아요. 내 Claude 사용량을 써요. 종목 이름만 검색하고 수량과 금액은 보내지 않아요." })))),
      el("section", {}, el("h2", { text: "다른 사람과 함께 쓰기" }), el("p", { text: "이 페이지의 공유 버튼에서 링크를 보내면, 받은 사람은 빈 노트에서 시작해요. 저장 권한이 없는 링크라면 그 사람의 브라우저에 저장돼요. 증권사 연결 없이 표나 화면 캡처로 종목을 넣을 수 있어요." }), el("p", { class: "sub", text: "내 기록을 보여 주고 싶을 때는 예측 화면의 ‘글로 복사’나 돌아보기의 ‘요약 복사’를 쓰세요." })),
      el("section", {}, el("h2", { text: "백업" }), el("p", { class: "sub", text: "예측 전체와 직접 넣은 종목이 들어가요. 증권사에서 읽어 온 기록은 빠져요." }), el("div", { class: "acts", style: "margin:10px 0 18px" }, save_, btn("글로 복사", () => copy(backup(), "백업을 복사했어요. 메모장에 붙여 두세요."))),
        el("details", {}, el("summary", { text: "백업 불러오기" }), el("div", { style: "margin-top:12px" }, field("imp", "파일", file), field("imp-t", "또는 복사해 둔 글", paste), btn("불러오기", () => { try { restore(JSON.parse(paste.value)); } catch (_) { toast("백업 글을 읽지 못했어요. 처음부터 끝까지 붙여 넣었는지 확인해 주세요."); } })))),
      el("section", {}, el("h2", { text: "예시" }), el("div", { class: "acts" }, isDemo() ? btn("예시 끝내기", endDemo) : btn("예시로 둘러보기", startDemo), S.notes.some(n => n.example) ? btn("내 노트에 있는 예시 지우기", async () => { const ex = S.notes.filter(n => n.example); for (const n of ex) if (!await save(s => s.deleteNote(n.id))) return; render(true); toast("예시를 지웠어요.", () => ex.forEach(({ id, _seen, ...d }) => save(s => s.setNote(id, d)))); }) : null))));
  }
  const backup = () => JSON.stringify({ app: "prediction-note", version: 2, exportedAt: Date.now(), notes: S.notes.map(({ _seen, ...n }) => n), manual: S.docs.manual || { items: [] } });
  async function restore(o) {
    const b = C.validBackup(o); if (!b) { toast("예측노트 백업이 아니에요."); return; }
    const have = new Set(S.notes.map(n => n.id)), add = b.notes.filter(n => !have.has(n.id));
    for (const { id, ...d } of add) if (!await save(s => s.setNote(id, d))) return;
    const own = new Set(((S.docs.manual && S.docs.manual.items) || []).map(x => x.symbol)), items = b.manual.items.filter(x => !own.has(x.symbol)).map(x => ({ ...x, symbol: C.symbolOf(x.symbol) || x.symbol.slice(0, 16), name: String(x.name || x.symbol) }));
    if (items.length && !await putItems(items)) return;
    render(true); toast(`예측 ${add.length}개와 종목 ${items.length}개를 불러왔어요.${b.skipped ? ` 읽지 못한 ${b.skipped}개는 뺐어요.` : ""}`);
  }
  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done); } catch (_) { const t = el("textarea", { id: "cp", rows: 8, readonly: true, "aria-label": "복사할 글" }); t.value = text; dialog("길게 눌러 복사해 주세요", t, el("div", { class: "acts" }, btn("닫기", closeDlg))); t.select(); }
  }
  const shareOne = (n) => [title(n), `기준: ${C.criterion(n)}`, C.probOf(n) != null ? `확신: ${C.probOf(n)}%` : "", n.reason ? `근거: ${n.reason}` : "", n.review && n.review.verdict ? `결과: ${VERDICT[n.review.verdict]}${n.review.actual ? `, ${n.review.actual}` : ""}` : `${day(n.dueAt, true)}에 확인`, n.reflection && n.reflection.lesson ? `교훈: ${n.reflection.lesson}` : ""].filter(Boolean).join("\n");
  const shareAll = (s) => [`예측 ${s.n}개 확인, 적중률 ${s.rate}%`, s.stated != null ? `평균 확신 ${s.stated}%` : "", ...S.notes.filter(n => n.reflection && n.reflection.lesson).slice(0, 5).map(n => `교훈: ${n.reflection.lesson}`)].filter(Boolean).join("\n");

  /* ---------- 예시 ---------- */
  function startDemo() {
    const now = Date.now(), n = (id, ago, days, o) => [id, { v: 2, createdAt: now - ago * DAY, dueAt: now + (days - ago) * DAY, horizonDays: days, band: 0, ...o }];
    const done = (v, actual, lesson, causes) => ({ review: { verdict: v, actual, checkedAt: now - 5 * DAY, seen: true, by: "me" }, reflection: { lesson, causes, savedAt: now } });
    const mem = Store.memory({
      notes: Object.fromEntries([
        n("d1", 32, 30, { target: "가온전자 주가", symbol: "GAON", direction: "up", band: 5, prob: 75, reason: "새 공장이 돌기 시작해 다음 분기 이익이 늘 것 같다.", kill: "공장 가동이 미뤄진다", base: { price: 50000, date: C.isoDay(now - 32 * DAY) } }),
        n("d2", 12, 30, { target: "한빛 종합지수", direction: "flat", band: 3, prob: 60, reason: "좋은 소식과 나쁜 소식이 비슷하게 섞여 있다.", log: [{ at: now - 4 * DAY, text: "거래량이 줄었다. 생각은 그대로다." }] }),
        n("d3", 40, 90, { target: "누리바이오 주가", symbol: "NURI", direction: "down", band: 10, prob: 65, reason: "임상 결과 기대가 이미 가격에 들어간 것 같다." }),
        n("d4", 70, 60, { target: "두레은행 주가", direction: "up", prob: 80, ...done("hit", "20,000 → 21,400 (+7.00%)", "배당 기준일 전에는 생각보다 먼저 움직인다", ["근거가 정확했다"]) }),
        n("d5", 50, 30, { target: "가온전자 주가", direction: "up", band: 5, prob: 90, ...done("miss", "54,000 → 50,000 (−7.41%)", "모두가 기대한 실적은 이미 가격에 들어 있다", ["이미 가격에 반영됐다"]) }),
        n("d6", 45, 14, { target: "한빛 종합지수", direction: "down", band: 3, prob: 70, ...done("partial", "2,500 → 2,460 (−1.60%)", "방향만큼 폭도 근거가 필요하다", ["근거가 약했다"]) })]),
      docs: { manual: { items: [["GAON", "가온전자", 30, 46000, 50300], ["NURI", "누리바이오", 12, 88000, 81000], ["DURE", "두레은행", 80, 19500, 21400], ["HANB", "한빛지수 펀드", 40, 24800, 24600]].map(([symbol, name, q, avg, last]) => ({ symbol, name, qty: q, avg, last, currency: "KRW", at: now - DAY })) }, history: { points: [60, 45, 30, 15].map((d, i) => ({ d: C.isoDay(now - d * DAY), rate: [-.01, .03, .015, .04][i] })) } },
    }, "demo");
    S.store = mem; mem.watch(receive); $("#demo").hidden = false; go("home"); render(true);
  }
  function endDemo() { S.store = S.live; $("#demo").hidden = true; if (S.live) { S.notes = S.liveData ? S.liveData.notes : []; S.docs = S.liveData ? S.liveData.docs : {}; } go("home"); render(true); }
  $("#demo-end").onclick = endDemo;

  /* ---------- 길 찾기와 시작 ---------- */
  const VIEWS = { home, notes, stocks, review, prefs, write };
  function route() { const h = location.hash.slice(1); if (/^n-/.test(h)) return ["n", h.slice(2)]; if (/^e-/.test(h)) return ["e", h.slice(2)]; return [VIEWS[h] ? h : "home"]; }
  /* 글을 쓰는 중에는 새 데이터가 와도 화면을 다시 그리지 않고, 입력을 마치면 그린다. */
  function render(force) {
    const a = document.activeElement;
    if (!force && a && main.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { S.dirty = true; return; }
    S.dirty = false;
    const [v, id] = route(), y = scrollY;
    document.querySelectorAll("#nav a").forEach(x => { if (x.hash === "#" + (v === "n" || v === "e" ? "notes" : v)) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current"); });
    $("#go-write").hidden = v === "write" || v === "e";
    if (!S.loaded) return;
    main.replaceChildren();
    if (v === "n") detail(main, id); else if (v === "e") { const n = S.notes.find(x => x.id === id); if (n && !n.review && Date.now() - n.createdAt < DAY) write(main, id); else detail(main, id); } else VIEWS[v](main);
    scrollTo(0, y);
  }
  function show() { if (S.coach) S.coach.abort(); render(true); scrollTo(0, 0); main.focus({ preventScroll: true }); }
  addEventListener("hashchange", show);
  main.addEventListener("focusout", () => setTimeout(() => { if (S.dirty && !["write", "e"].includes(route()[0])) render(); }, 200));
  let autoTried = false;
  function receive({ notes: n, docs }) {
    const first = !S.loaded;
    if (!isDemo()) S.liveData = { notes: n, docs };
    S.notes = n; S.docs = docs; S.loaded = true;
    /* 쓰기 화면은 불러온 데이터에 기대지 않으므로 처음 한 번만 그린다. */
    if (first || !["write", "e"].includes(route()[0])) render();
    if (!isDemo() && !autoTried) { autoTried = true; AI.ready.then(() => { render(); const q = S.docs.quotes || {}; if (settings().auto && list().length && C.staleSymbols(list(), today()).length && Date.now() - (q.triedAt || 0) > 20 * 3600000) refresh(true); }); }
  }
  /* 실제 저장소 구독은 예시를 보는 동안에도 살아 있으므로 화면과 분리해 받는다. */
  const fromLive = (s) => (d) => { if (s !== S.live) return; if (isDemo()) S.liveData = d; else receive(d); };
  Store.open((e) => { if (!S.lost) { S.lost = true; toast(S.loaded ? "저장소와 연결이 끊겼어요. 페이지를 다시 열어 주세요." : "노트를 불러오지 못했어요."); } if (!S.loaded) main.replaceChildren(empty("노트를 불러오지 못했어요", "claude.ai에 로그인한 상태로 페이지를 다시 열어 주세요. 저장된 기록은 그대로 있어요.", btn("다시 불러오기", () => location.reload(), "btn main"))); })
    .then((s) => { S.store = S.live = s; s.watch(fromLive(s)); });
  render();
})();
