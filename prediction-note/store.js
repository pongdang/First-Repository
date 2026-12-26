/* 저장소. 화면은 어디에 저장되는지 몰라도 된다.
   owner   : 페이지 주인. 예전 위치(notes, portfolio/*)를 그대로 쓴다. 규칙으로 주인만 읽고 쓴다.
   private : 공유받은 사람. data/users/<id>/book 아래에 저장되고 주인도 볼 수 없다.
   local   : 저장 권한이 없는 사람. 이 브라우저에만 저장한다. */
const Store = (() => {
  const LOCAL = "pnote-local-v1";
  const DOCS = ["current", "manual", "quotes", "history", "settings"];
  const readLocal = () => { try { return JSON.parse(localStorage.getItem(LOCAL) || "null"); } catch (_) { return null; } };
  const clean = (o) => JSON.parse(JSON.stringify(o));
  const merge = (a, b) => { const o = { ...(a || {}) }; for (const k in b) o[k] = b[k] && typeof b[k] === "object" && !Array.isArray(b[k]) ? merge(o[k] && typeof o[k] === "object" ? o[k] : {}, b[k]) : b[k]; return o; };

  function memory(initial, mode, persist) {
    const data = { notes: (initial && initial.notes) || {}, docs: (initial && initial.docs) || {} };
    let cb = () => {};
    const push = () => { if (persist) persist(data); emit(); };
    const emit = () => cb({ notes: Object.entries(data.notes).map(([id, d]) => ({ id, ...clean(d) })), docs: clean(data.docs) });
    return {
      mode, data,
      watch(f) { cb = f; emit(); },
      async setNote(id, d) { data.notes[id] = clean(d); push(); },
      async patchNote(id, d) { data.notes[id] = merge(data.notes[id], clean(d)); push(); },
      async deleteNote(id) { delete data.notes[id]; push(); },
      async setDoc(name, d) { data.docs[name] = clean(d); push(); },
    };
  }
  const local = () => memory(readLocal(), "local", (d) => { localStorage.setItem(LOCAL, JSON.stringify(d)); });

  function remote(db, prefix, mode, onLost) {
    const notes = db.collection(prefix + "notes"), doc = (n) => db.doc(prefix + "portfolio/" + n);
    const state = { notes: [], docs: {} };
    const queue = {};
    /* 같은 문서에는 한 번에 하나씩 쓴다. */
    const serial = (key, job) => {
      const p = (queue[key] || Promise.resolve()).catch(() => {}).then(job);
      queue[key] = p; return p;
    };
    return {
      mode, state,
      watch(f) {
        const waiting = new Set(["notes", ...DOCS]);
        const got = (k) => { waiting.delete(k); if (!waiting.size) f({ notes: state.notes, docs: { ...state.docs } }); };
        notes.onSnapshot((s) => { state.notes = s.docs.map(d => ({ ...d.data(), id: d.id })); got("notes"); }, onLost);
        DOCS.forEach(n => doc(n).onSnapshot((s) => { state.docs[n] = s.exists ? s.data() : null; got(n); }, onLost));
      },
      setNote: (id, d) => serial("n" + id, () => notes.doc(id).set(clean(d))),
      patchNote: (id, d) => serial("n" + id, () => notes.doc(id).update(clean(d))),
      deleteNote: (id) => serial("n" + id, () => notes.doc(id).delete()),
      setDoc: (n, d) => serial("d" + n, () => doc(n).set(clean(d))),
    };
  }

  async function open(onLost) {
    if (!window.claude || !window.claude.use) return local();
    const [db, user] = await Promise.all([claude.use("db").catch(() => null), claude.use("user").catch(() => null)]);
    if (!db) return local();
    let owner = user ? await user.isOwner().catch(() => null) : null;
    if (owner == null) owner = await db.collection("notes").limit(1).get().then(s => !s.empty).catch(() => false);
    if (owner) return remote(db, "", "owner", onLost);
    const saved = readLocal();
    if (saved && Object.keys(saved.notes || {}).length + Object.keys(saved.docs || {}).length) return local();
    const id = user ? await user.id().catch(() => null) : null;
    return id ? remote(db, `data/users/${id}/book/`, "private", onLost) : local();
  }
  return { open, local, memory };
})();
