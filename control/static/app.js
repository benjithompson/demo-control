/* Demo Control: the page. It polls the local server, paints the live state on the diagram,
   and starts the fixed actions that the server allows.
   Home (#/): the diagram only, for customers. Admin console (#/admin/<page>): every control.
   Demos: every demo describes itself in a manifest (demo.json) in its own repository. The demos are independent: an
   environment belongs to one demo and runs only its stack (ST.envs[].demo).
   The page loads the scripts of each demo (catalog.manifests[].scripts) at start-up; they register
   window.DEMO_MAPS[id] and window.DEMO_PLUGINS[id]. The demo selector chooses which one the diagram and the admin
   pages show. This file holds no demo: PLUG[demo] has paint, SHOWS, SHOW, ANIM, INFO, ticker, buildAdmin,
   updateAdmin, buildEnvPanel and updateEnvPanel, and may have the other hooks that this file calls
   (status, hint, virtualInUse, showIds, envLinks, runGroups, publicPath, partEnvPage, onReports). */
(function () {
  "use strict";
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get(k, d) { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private window */ } },
  };

  const maps = {};                           // one diagram for each demo (loadPlugins)
  const allMaps = () => Object.values(maps);
  const SVGS = {};
  const DEMO_NAME = {};                      // id -> name, from the manifests (loadPlugins)
  const savedDemo = store.get("dl.demo", "drivelink");
  let demo = savedDemo;                      // checked against the manifests in boot()
  const curMap = () => maps[demo];
  let CAT = null, ST = null, VS = { data: {}, at: 0, error: "" };
  const envKey = (d) => "dl.env." + d;     // the selected environment of each demo
  let envName = store.get(envKey(savedDemo), "");   // "" selects the first environment of the demo
  let builtFor = "";

  const CTX = {
    $, $$, esc, sleep, store, current: () => demo, state: () => ST, vsInfo: () => VS, fullEnvs: () => fullEnvs(), part: (p) => part(p),
    isNoGw: () => isNoGw(), NOGW: "iso-no-gateway", lastFull: () => lastFull, word: { ok: "running", warn: "starting", err: "unhealthy", off: "stopped" },
    selectEnv: (n) => selectEnv(n), tickInfo: (t, ms) => tickInfo(t, ms), appsIn: (e) => appsIn(e), fact: (a, b, c) => fact(a, b, c), envStatus: () => envStatus(),
    vsRunning: () => vsRunning(), routeTo: (h) => { location.hash = h; }, reportsAt: () => reportsAt, act: (...a) => act(...a), toast: (x) => toast(x), env: () => env(), envName: () => envName,
    cs: (e, s) => cs(e, s), tools: () => ST?.tools || {}, cat: () => CAT, runningJob: (f) => runningJob(f), jobs: () => ST?.jobs || [],
    openJob: (id) => openJob(id), dur: (j) => dur(j), ago: (x) => ago(x), info: (t) => tickInfo(t, 60000),
    switches: (cfg) => makeSwitches(cfg), vs: (k) => vsOf(k), vsState: (k) => vsState(k), vsAge: () => (VS.at ? Math.round(Date.now() / 1000 - VS.at) : null), vsError: () => VS.error,
    loadVS: (f) => loadVS(f), vsGateWhy: (t, p, e) => vsGateWhy(t, p, e), reports: () => REPORTS, loadReports: () => loadReports(), extLink: (l, u) => extLink(l, u), resChip: (r) => resChip(r),
  };
  const PLUG = {};                       // the demos with a manifest (loadPlugins)
  const plug = () => PLUG[demo];
  /** The plug-in that owns the environments of one part alone (iso-<part>), or undefined. */
  const partOwner = () => Object.values(PLUG).find((p) => p.partEnvPage);

  /* ---------- server calls ---------- */
  async function getJSON(url) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    return r.json();
  }
  async function act(name, params = {}, opts = {}) {
    if (opts.confirm) {
      const ok = await confirmBox(opts.confirm[0], opts.confirm[1], opts.confirm[2]);
      if (!ok) return false;
    }
    try {
      const r = await fetch("/api/actions/" + name, { method: "POST", headers: { "Content-Type": "application/json", "X-Demo-Control": "1" }, body: JSON.stringify(params) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { toast(body.error || "The action did not start."); return false; }
      toast("Started: " + body.label);
      if (isAdmin()) openJob(body.id);
      poll();
      return true;
    } catch (e) { toast("The control server does not answer. Is it running?"); return false; }
  }

  /* ---------- small UI pieces ---------- */
  let toastTimer = null;
  function toast(t) {
    const el = $("#toast"); el.textContent = t; el.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
  }
  function confirmBox(title, text, yes = "Continue") {
    const m = $("#modal");
    $("#modal-title").textContent = title; $("#modal-text").textContent = text; $("#modal-yes").textContent = yes;
    m.hidden = false; $("#modal-no").focus();
    return new Promise((res) => {
      const done = (v) => { m.hidden = true; $("#modal-yes").onclick = $("#modal-no").onclick = null; document.removeEventListener("keydown", key); res(v); };
      const key = (e) => { if (e.key === "Escape") done(false); };
      document.addEventListener("keydown", key);
      $("#modal-yes").onclick = () => done(true);
      $("#modal-no").onclick = () => done(false);
    });
  }
  const ago = (t) => { const s = Math.max(0, Math.round(Date.now() / 1000 - t)); return s < 60 ? s + " s" : s < 3600 ? Math.round(s / 60) + " min" : s < 86400 ? Math.round(s / 3600) + " h" : Math.round(s / 86400) + " d"; };
  const dur = (j) => { const s = Math.round((j.ended || Date.now() / 1000) - j.started); return s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s"; };

  /* ---------- pages ----------
     Two levels, like an organization and its projects:
     - workspace pages, the same for every demo:  #/admin/<page>                (GLOBAL)
     - demo pages, for one demo:                   #/admin/demo/<id>/<section>   (SECTIONS)
     The environment picker at the top of the admin console chooses the environment of the selected demo that its
     pages show. */
  const GLOBAL = ["demos", "environment", "setup", "activity"];
  const SECTIONS = ["overview", "apps", "services", "tests", "parts", "activity"];
  const TITLES = { demos: "Demos", environment: "Environments", setup: "Tools and keys", activity: "Activity" };
  const SEC_TITLES = { overview: "Overview", apps: "Apps", services: "Services", tests: "Tests", parts: "Isolated services", activity: "Activity" };
  /** The pages of the last versions (one level, for the selected demo): their links open the demo page that holds them now. */
  const MOVED = { stack: "overview", app: "overview", routing: "services", "virtual-services": "services", tests: "tests", parts: "parts" };
  const isAdmin = () => document.body.dataset.area === "admin";
  /** Only the demo that owns the parts that start alone (hook partEnvPage) has the page Isolated services. */
  const hasParts = () => !Object.keys(PLUG).length || plug() === partOwner();
  /** A demo has the page Apps when its plug-in adds panels after its stack panel (Perfectum: the Demo Apps on this Mac). */
  let hasApps = false;
  const sectionOn = (s) => SECTIONS.includes(s) && (s !== "parts" || hasParts()) && (s !== "apps" || hasApps || builtFor !== demo + ":" + envName);
  const demoHref = (id, s = "overview") => `#/admin/demo/${encodeURIComponent(id)}/${s}`;
  let scope = "global", page = "demos", lastRoute = "";
  function route() {
    const h = location.hash.replace(/^#\/?/, "");
    let seg = h.split("/").map((x) => decodeURIComponent(x));
    if (GLOBAL.includes(seg[0]) || MOVED[seg[0]]) seg = ["admin", ...seg];   // the links of the last versions
    if (seg[0] === "admin") {
      const ready = Object.keys(DEMO_NAME).length > 0;
      let sc, pg, id = demo;
      if (seg[1] === "demo") { sc = "demo"; id = seg[2] || demo; pg = seg[3]; }
      else if (MOVED[seg[1]]) { sc = "demo"; pg = MOVED[seg[1]]; }
      else if (GLOBAL.includes(seg[1])) { sc = "global"; pg = seg[1]; }
      else {
        const saved = store.get("dl.adminRoute", "").split("/");
        if (saved[0] === "demo") { sc = "demo"; id = saved[1] || demo; pg = saved[2]; } else { sc = "global"; pg = GLOBAL.includes(saved[0]) ? saved[0] : "demos"; }
      }
      if (sc === "demo" && ready) {
        if (!DEMO_NAME[id]) id = demo;
        if (id !== demo) setDemo(id);
        if (!sectionOn(pg)) pg = "overview";
      } else if (sc === "demo") { pg = SECTIONS.includes(pg) ? pg : "overview"; }
      scope = sc; page = pg;
      const want = sc === "demo" ? `admin/demo/${encodeURIComponent(ready ? demo : id)}/${pg}` : `admin/${pg}`;
      if (h !== want && (ready || sc === "global")) history.replaceState(null, "", "#/" + want);
      document.body.dataset.area = "admin";
      document.body.dataset.scope = sc;
      document.body.dataset.page = pg;
      $$(".admin-pages > .page").forEach((p) => { p.hidden = !(p.dataset.scope === sc && p.dataset.page === pg); });
      $$("[data-nav]").forEach((x) => { if (x.dataset.nav === `${sc}:${pg}`) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current"); });
      store.set("dl.adminRoute", sc === "demo" ? `demo/${ready ? demo : id}/${pg}` : pg);
      document.title = sc === "global" ? `${TITLES[pg]} · Demo Control` : `${SEC_TITLES[pg]} · ${DEMO_NAME[demo] || ""} · Demo Control`;
      renderCrumbs();
      stopShow();
      closePickers();
      if (lastRoute !== want) { lastRoute = want; window.scrollTo(0, 0); }
    } else {
      lastRoute = "";
      if (h !== "") history.replaceState(null, "", "#/");
      document.body.dataset.area = "home";
      delete document.body.dataset.page;
      delete document.body.dataset.scope;
      if (!$("#drawer").hidden) $("#drawer-close").click();
      document.title = `${DEMO_NAME[demo] || "Demo Control"} · Demo Control`;
    }
    closeMenu();
  }
  window.addEventListener("hashchange", route);
  /** The breadcrumb at the top of the admin console: Demos › <demo> › <page>, or Demo Control › <page>. */
  function renderCrumbs() {
    const el = $("#crumbs"); if (!el) return;
    const sep = `<span class="sep" aria-hidden="true">/</span>`;
    el.innerHTML = scope === "demo"
      ? `<a href="#/admin/demos">Demos</a>${sep}<a href="${demoHref(demo)}"${page === "overview" ? ` aria-current="page"` : ""}>${esc(DEMO_NAME[demo] || demo)}</a>${page !== "overview" ? `${sep}<span aria-current="page">${esc(SEC_TITLES[page])}</span>` : ""}`
      : `<span>Workspace</span>${sep}<span aria-current="page">${esc(TITLES[page] || "")}</span>`;
  }

  /* ---------- home: diagram view and menu ---------- */
  function setView(v) {
    allMaps().forEach((m) => m.setView(v));
    $("#view-arch").setAttribute("aria-pressed", String(v !== "layers"));
    $("#view-layers").setAttribute("aria-pressed", String(v === "layers"));
    $("#level-seg").hidden = v === "layers"; // only the architecture view has two levels of detail
    store.set("dl.view", v);
    if (ST && CAT) render();
  }
  $("#view-arch").addEventListener("click", () => setView("arch"));
  $("#view-layers").addEventListener("click", () => setView("layers"));
  setView(store.get("dl.view", "arch") === "layers" ? "layers" : "arch");
  /** The level of detail of the architecture view: "high" (one card for each component) or "detail" (as built). */
  function setLevel(l) {
    const high = l === "high";
    allMaps().forEach((m) => m.setSummary(high));
    $("#level-high").setAttribute("aria-pressed", String(high));
    $("#level-detail").setAttribute("aria-pressed", String(!high));
    store.set("dl.level", high ? "high" : "detail");
    if (ST && CAT) render();
  }
  $("#level-high").addEventListener("click", () => setLevel("high"));
  $("#level-detail").addEventListener("click", () => setLevel("detail"));
  setLevel(store.get("dl.level", "detail"));

  /* ---------- the demo: which demo the diagram and the demo pages show ---------- */
  const manifest = (id = demo) => (CAT?.manifests || []).find((x) => x.id === id);
  /** A small square with the first letter of the demo, in a color made from its id: the demos are easy to tell apart in long lists. */
  function avatar(id, cls = "") {
    let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360;
    const name = DEMO_NAME[id] || id;
    return `<span class="avatar ${cls}" style="--h:${h}" aria-hidden="true">${esc(name.replace(/[^A-Za-z0-9]/g, "").charAt(0).toUpperCase())}</span>`;
  }
  /** The labels that say which demo a demo page belongs to, and the demo pages that this demo has. */
  function renderScope() {
    const name = DEMO_NAME[demo] || "";
    $$(".app-scope").forEach((x) => { x.textContent = name; });
    $("#nav-parts").hidden = !hasParts();
    $("#nav-apps").hidden = !hasApps;
    $$("[data-sec]").forEach((a) => { a.href = demoHref(demo, a.dataset.sec); });
    $("#demo-btn-name").textContent = name;
    $("#demo-btn-av").outerHTML = avatar(demo).replace('class="avatar ', 'id="demo-btn-av" class="avatar ');
    $("#h-overview").textContent = name;
    $("#ov-av").outerHTML = avatar(demo, "lg").replace('class="avatar ', 'id="ov-av" class="avatar ');
    $("#menu-admin").href = demoHref(demo);
    $("#menu-admin-sub").textContent = `Settings, services and tests of ${name}`;
    renderCrumbs();
  }
  /** Change the selected demo. It does not change the address: route() and selectDemo() do. */
  function setDemo(d) {
    stopShow();
    demo = DEMO_NAME[d] ? d : Object.keys(DEMO_NAME)[0];
    store.set("dl.demo", demo);
    document.body.dataset.demo = demo;
    $("#brand-name").textContent = DEMO_NAME[demo];
    hasApps = false;
    envName = store.get(envKey(demo), "");
    for (const [id, tk] of animating) { allMaps().forEach((m) => m.stop(tk)); animating.delete(id); }
    allMaps().forEach((m) => m.stopAll());
    builtFor = "";
    renderScope();
    showMap();
    renderShows();
    renderMenu();
    render();
  }
  /** Select a demo from a switcher. In the admin console, open the same page of the other demo (or its overview). */
  function selectDemo(d) {
    if (isAdmin()) {
      const s = scope === "demo" ? page : "overview";
      location.hash = demoHref(d, s === "parts" || s === "apps" ? "overview" : s);
      if (scope === "global") return;   // the hashchange opens the demo
    }
    setDemo(d);
    route();
  }

  /* ---------- home: the menu (the demo switch, the admin console, the links of the demo) ---------- */
  function closeMenu() { $("#menu-pop").hidden = true; $("#menu-btn").setAttribute("aria-expanded", "false"); }
  /** The demo switch of the menu. With many demos, a search field filters the list. */
  function renderMenu() {
    const all = (CAT?.manifests || []).filter((m) => DEMO_NAME[m.id]);
    const q = $("#menu-q"); q.hidden = all.length <= 6;
    const t = q.hidden ? "" : q.value.trim().toLowerCase();
    const list = all.filter((m) => !t || `${m.name} ${m.short || ""} ${m.tagline || ""}`.toLowerCase().includes(t));
    $("#menu-demos").innerHTML = list.length ? list.map((m) => `<button type="button" role="menuitemradio" aria-checked="${m.id === demo}" data-demo="${esc(m.id)}">${avatar(m.id)}<span><b>${esc(m.name)}</b><small>${esc(m.tagline || "")}</small></span></button>`).join("")
      : `<p class="menu-none">No demo matches.</p>`;
    $("#menu-links-label").textContent = `Links · ${DEMO_NAME[demo] || ""}`;
    const res = resources(manifest());
    $("#menu-links").innerHTML = res.length ? res.map((r) => `<a class="ext" role="menuitem" href="${esc(r.url)}" target="_blank" rel="noopener"><span><b>${esc(r.label)}</b><small>${esc(r.group)}</small></span></a>`).join("")
      : `<p class="menu-none">This demo has no links. Add them to its demo.json.</p>`;
  }
  $("#menu-q").addEventListener("input", renderMenu);
  $("#menu-demos").addEventListener("click", (ev) => { const b = ev.target.closest("[data-demo]"); if (!b) return; closeMenu(); selectDemo(b.dataset.demo); });
  $("#menu-btn").addEventListener("click", (ev) => {
    ev.stopPropagation();
    const open = $("#menu-pop").hidden;
    $("#menu-pop").hidden = !open; $("#menu-btn").setAttribute("aria-expanded", String(open));
    if (open) { renderMenu(); ($("#menu-q").hidden ? $("#menu-demos [aria-checked=true]") || $("#menu-pop a") : $("#menu-q")).focus(); }
  });
  document.addEventListener("click", (ev) => { if (!ev.target.closest(".menu")) closeMenu(); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("#menu-pop").hidden) { closeMenu(); $("#menu-btn").focus(); } });

  /* ---------- the links of a demo: its BlazeMeter project, its Autonomous Testing app, its reports ----------
     From its manifest (blazemeter.project, perfecto.autonomous, links), and for the demo whose plug-in adds keys at the
     top of the catalog (CAT.topDemo: links, reportLinks, apimon) those links too. */
  const RES_GROUPS = ["BlazeMeter", "Perfecto", "Code and pipelines", "More"];
  function resources(m) {
    if (!m || !CAT) return [];
    const L = CAT.links || {}, R = CAT.reportLinks || {}, out = [], top = m.id === CAT.topDemo;
    const add = (group, label, url, sub = "") => { if (url && /^https?:\/\//.test(url) && !out.some((x) => x.url === url)) out.push({ group: RES_GROUPS.includes(group) ? group : "More", label, url, sub }); };
    for (const l of m.links || []) add(l.group, l.label, l.url, l.desc);
    add("BlazeMeter", "BlazeMeter project", m.blazemeter?.project || (top ? L.blazemeter : ""), "Performance tests, reports and Test Data");
    if (top) for (const b of CAT.apimon || []) add("BlazeMeter", `API Monitoring: ${b.name}`, b.url, b.checks);
    const pat = m.perfecto?.autonomous || (top ? L.autonomous || R.autonomous : "");
    add("Perfecto", /\/application\/\d+/.test(pat || "") ? "Autonomous Testing app" : "Autonomous Testing", pat, (m.perfecto?.suites || []).map((s) => s.name).join(", ") || "AI test scenarios and suites");
    if (m.perfecto || top) {
      add("Perfecto", "Smart Reporting", R.perfectoReporting, "The reports of the Perfecto runs");
      add("Perfecto", "Perfecto", L.perfecto, "Real devices and browsers");
    }
    if (top) add("Code and pipelines", "GitHub Actions", L.github, "The workflows of the demo");
    return out.sort((a, b) => RES_GROUPS.indexOf(a.group) - RES_GROUPS.indexOf(b.group));
  }
  const RES_TONE = { BlazeMeter: "bzm", Perfecto: "perf" };
  const hostOf = (u) => { try { return new URL(u).host; } catch (e) { return ""; } };

  /* ---------- pickers: the demo switcher (sidebar) and the environment picker (top of the admin console) ----------
     A button opens a list. With a search field, the field keeps the focus (combobox); the arrow keys move in the list,
     Enter selects, Escape closes. */
  const pickers = [];
  function makePicker({ btn, pop, list, q, items, onPick }) {
    let active = 0, shown = [];
    const focusEl = () => q || list;
    function fill() {
      const activeId = shown[active]?.id;
      const t = (q?.value || "").trim().toLowerCase();
      shown = items().filter((x) => !t || x.text.toLowerCase().includes(t));
      active = Math.max(0, shown.findIndex((x) => x.id === activeId));
      if (activeId === undefined || !shown.some((x) => x.id === activeId)) active = Math.max(0, shown.findIndex((x) => x.selected));
      const html = shown.length ? shown.map((x, i) => `<li role="option" id="${list.id}-${i}" data-id="${esc(x.id)}" aria-selected="${x.selected}">${x.html}</li>`).join("") : `<li class="none">No match</li>`;
      if (list.dataset.h !== html) { list.innerHTML = html; list.dataset.h = html; }
      mark();
    }
    function mark() {
      const opts = $$("[role=option]", list);
      opts.forEach((li, i) => li.classList.toggle("active", i === active));
      focusEl().setAttribute("aria-activedescendant", opts[active]?.id || "");
      opts[active]?.scrollIntoView({ block: "nearest" });
    }
    function open() { closePickers(); pop.hidden = false; btn.setAttribute("aria-expanded", "true"); if (q) q.value = ""; shown = []; fill(); focusEl().focus(); }
    function close(focus) { if (pop.hidden) return; pop.hidden = true; btn.setAttribute("aria-expanded", "false"); if (focus) btn.focus(); }
    function pick(i) { const x = shown[i]; if (!x) return; close(true); onPick(x.id); }
    btn.addEventListener("click", (ev) => { ev.stopPropagation(); if (pop.hidden) open(); else close(true); });
    btn.addEventListener("keydown", (ev) => { if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && pop.hidden) { ev.preventDefault(); open(); } });
    list.addEventListener("click", (ev) => { const li = ev.target.closest("[role=option]"); if (li) pick(+li.id.slice(list.id.length + 1)); });
    focusEl().addEventListener("keydown", (ev) => {
      const k = ev.key;
      if (k === "ArrowDown" || k === "ArrowUp") { ev.preventDefault(); active = Math.min(shown.length - 1, Math.max(0, active + (k === "ArrowDown" ? 1 : -1))); mark(); }
      else if (k === "Home" && !q) { ev.preventDefault(); active = 0; mark(); }
      else if (k === "End" && !q) { ev.preventDefault(); active = shown.length - 1; mark(); }
      else if (k === "Enter") { ev.preventDefault(); pick(active); }
      else if (k === "Escape") { ev.preventDefault(); ev.stopPropagation(); close(true); }
      else if (k === "Tab") close(false);
    });
    q?.addEventListener("input", () => { shown = []; fill(); });
    pop.addEventListener("click", (ev) => { if (ev.target.closest("a")) close(false); });
    const p = { refresh: () => { if (!pop.hidden) fill(); }, close, el: btn.parentElement };
    pickers.push(p);
    return p;
  }
  function closePickers() { pickers.forEach((p) => p.close(false)); }
  document.addEventListener("click", (ev) => { pickers.forEach((p) => { if (!p.el.contains(ev.target)) p.close(false); }); });

  /** The demo switcher: every demo, with the state of its selected environment. */
  const demoPicker = makePicker({
    btn: $("#demo-btn"), pop: $("#demo-pop"), list: $("#demo-list"), q: $("#demo-q"),
    items: () => (CAT?.manifests || []).filter((m) => DEMO_NAME[m.id]).map((m) => {
      const [cls, w] = m.id === demo && isNoGw() ? ["", ""] : appState(m, envOf(m.id));
      return { id: m.id, selected: m.id === demo, text: `${m.name} ${m.short || ""} ${m.tagline || ""}`,
        html: `${avatar(m.id)}<span class="opt-txt"><b>${esc(m.name)}</b><small>${esc(m.tagline || "")}</small></span>${w ? `<span class="opt-st"><i class="appdot ${cls}"></i>${esc(w)}</span>` : ""}` };
    }),
    onPick: (id) => selectDemo(id),
  });
  /** The environment picker: the environments of the selected demo, with their state. */
  const envPicker = makePicker({
    btn: $("#env-btn"), pop: $("#env-pop"), list: $("#env-list"), q: null,
    items: () => fullEnvs().map((e) => {
      const [c, w] = envWord(e);
      return { id: e.name, selected: e.name === envName, text: e.name,
        html: `<i class="dot ${c}"></i><span class="opt-txt"><b class="mono">${esc(e.name)}</b><small>localhost:${esc(e.port)} · ${esc(DEMO_NAME[e.demo] || e.demo)}</small></span><span class="opt-st">${esc(w)}</span>` };
    }),
    onPick: (n) => pickEnv(n),
  });

  /* ---------- state helpers ---------- */
  /** The environments of one demo (each environment belongs to one demo), and the selected one of a demo. */
  const envsOf = (id) => (ST?.envs || []).filter((e) => e.kind === "full" && e.demo === id);
  const envOf = (id) => { const l = envsOf(id), n = id === demo ? envName : store.get(envKey(id), ""); return l.find((e) => e.name === n) || l[0]; };
  const env = () => envsOf(demo).find((e) => e.name === envName);
  const fullEnvs = () => envsOf(demo);
  const allFull = () => (ST?.envs || []).filter((e) => e.kind === "full");
  const part = (p) => (ST?.envs || []).find((e) => e.part === p);
  const NOGW = "iso-no-gateway";
  const isNoGw = () => envName === NOGW;
  let lastFull = store.get("dl.lastFull", "");
  const cs = (e, svc) => {
    const c = e?.containers?.[svc];
    if (!c) return "off";
    return { healthy: "ok", running: "ok", starting: "warn", unhealthy: "err" }[c.health] || "off";
  };
  const word = { ok: "running", warn: "starting", err: "unhealthy", off: "stopped" };
  const vsOf = (key) => VS.data?.[key]?.status || (VS.at ? "UNKNOWN" : "…");
  const vsState = (k) => { const s = vsOf(k); return s === "RUNNING" ? "sv" : s === "…" || s === "UNKNOWN" ? "idle" : "off"; };
  const vsRunning = () => (CAT?.virtualServices || []).filter((v) => VS.data?.[v.key]?.status === "RUNNING").length;
  /** The gate of "env run" on the page (bin/vs_gate.py): the virtual services that a command relies on must be RUNNING.
   * t: a test, reset or command of the catalog (t.vs); params: the values chosen; envVs: the virtual services that the
   * seams of its demo use in the environment (for "needs": "env"). Returns the reason, or "" (also while the status
   * is not read yet, or cannot be read: then "env run" decides). */
  function vsGateWhy(t, params = {}, envVs = []) {
    const opt = (t.params || []).flatMap((p) => (p.options || []).filter((o) => typeof o === "object" && String(o.value) === String(params[p.key] ?? "")).flatMap((o) => o.vs || []));
    const keys = [...new Set([...(t.vs || []), ...opt, ...(envVs || [])])];
    const stopped = keys.filter((k) => VS.data?.[k]?.status && VS.data[k].status !== "RUNNING");
    if (!stopped.length) return "";
    const all = (CAT?.manifests || []).flatMap((m) => m.virtualServices || []);
    const name = (k) => all.find((v) => v.key === k)?.name || k;
    const st = (k) => { const s = VS.data[k].status; return s === "NOT_DEPLOYED" ? "not deployed" : s.toLowerCase(); };
    return `Needs ${stopped.length === 1 ? "a virtual service that is" : "virtual services that are"} not running: ${stopped.map((k) => `${name(k)} (${st(k)})`).join(", ")}. Start ${stopped.length === 1 ? "it" : "them"} on the Services page of the demo.`;
  }
  const runningJob = (pred) => (ST?.jobs || []).find((j) => j.status === "running" && pred(j));
  function selectEnv(name) {
    envName = name; store.set(envKey(demo), envName);
    stopShow();
    if (name !== NOGW) { lastFull = name; store.set("dl.lastFull", name); }
    builtFor = ""; render();
  }

  /* ---------- the selected environment: sidebar selector and home chip ---------- */
  function envStatus() {
    if (isNoGw()) {
      const ng = part("no-gateway"), run = ng?.running > 0;
      return { cls: run ? "ok" : "", text: run ? "Running · 1 container" : "Stopped", short: run ? "running" : "stopped" };
    }
    const e = env();
    const busy = runningJob((j) => j.kind?.env === envName && j.kind?.type === "env");
    if (!e) return busy ? { cls: "warn", text: busy.label + "…", short: "creating" } : { cls: "", text: "No environment yet", short: "none" };
    if (busy) return { cls: "warn", text: busy.label + "…", short: "changing" };
    if (!e.running) return { cls: "", text: "Stopped", short: "stopped" };
    const good = e.running === e.total && e.health === 200;
    return { cls: good ? "ok" : "warn", text: `${good ? "Running" : "Starting"} · ${e.running} of ${e.total} containers`, short: good ? "running" : "starting" };
  }
  /** The state of an environment in one word: [class, word]. */
  function envWord(e) {
    if (!e) return ["", "Not set up"];
    if (runningJob((j) => j.kind?.env === e.name && (j.kind?.type === "env" || j.kind?.type === "tunnel"))) return ["warn", "Changing"];
    if (!e.running) return ["", "Stopped"];
    return e.running === e.total && e.health === 200 ? ["ok", "Running"] : ["warn", "Starting"];
  }
  /** The environment picker at the top of the admin console, the demo switcher, and the chip on the home page
   * (the state of the demo on show in the environment). */
  function renderEnvSelect() {
    const envs = fullEnvs();
    if (!isNoGw() && !envs.find((e) => e.name === envName)) { const n = envs[0]?.name || ""; if (n !== envName) { envName = n; builtFor = ""; } }
    const g = envStatus(), s = plug()?.status ? plug().status() : g;
    const shown = isNoGw() ? "no-gateway" : envName;
    $("#env-btn-name").textContent = shown || "none";
    $("#env-dot").className = "dot " + g.cls;
    $("#env-btn-st").textContent = g.short;
    $("#env-btn").title = `${shown || "No environment"}: ${g.text}. The pages of ${DEMO_NAME[demo] || "the demo"} show this environment.`;
    $("#home-env").innerHTML = `<i class="${s.cls}"></i>${esc(shown || "no environment")} · ${esc(s.short)}`;
    const m = manifest(), [cls, w] = isNoGw() || !m ? ["", ""] : appState(m, env());
    $("#demo-btn-st").innerHTML = isNoGw() ? "Isolated setup: no-gateway" : w ? `<i class="appdot ${cls}"></i>${esc(w)} in ${esc(envName)}` : "";
    demoPicker.refresh(); envPicker.refresh();
  }
  /** The demo that runs in an environment (an environment belongs to one demo), as a list of names. */
  const appsIn = (e) => appsOn(e).map((m) => m.name);


  /* ---------- home: where each Perforce product fits ---------- */
  let showing = null;
  const showsOf = () => (plug()?.SHOWS || {});
  function renderShows() {
    $("#shows-list").innerHTML = Object.entries(showsOf()).map(([k, s]) => `<button type="button" class="pchip ${s.cls || k}" data-show="${k}"><i></i>${esc(s.label)}</button>`).join("");
    }
  function stopShow() {
    if (!showing) return;
    allMaps().forEach((m) => m.stop(showing)); showing = null;
    allMaps().forEach((m) => m.focus()); tickInfo("", 0);
    $$(".pchip").forEach((c) => c.classList.remove("on"));
  }
  async function show(k) {
    const s = showsOf()[k]; if (!s) return;
    const m = curMap(), run = plug()?.SHOW || {};
    const again = showing && $(`.pchip[data-show="${k}"]`).classList.contains("on");
    stopShow();
    if (again) return;
    const tk = `show-${k}-${Date.now()}`;
    showing = tk; m.start(tk);
    $$(".pchip").forEach((c) => c.classList.toggle("on", c.dataset.show === k));
    // Highlight only the parts that the current routing uses; parts not in use stay grey.
    const ids = plug()?.showIds ? plug().showIds(k) : (m.view() === "layers" ? s.layers : s.arch);
    const lit = ids.filter((id) => { const g = (m.N[id] || m.G[id])?.g; return g && !g.classList.contains("unused") && !g.classList.contains("gone"); });
    m.focus(lit);
    tickInfo(s.text + (lit.length ? "" : " · The current setup does not use it: there is no gateway."), 60000);
    const t0 = Date.now();
    try { await run[k](tk); } catch (err) { /* the view changed */ }
    // Keep the highlight long enough to read, also when the animation is short.
    await sleep(Math.max(1200, 8000 - (Date.now() - t0)));
    if (showing === tk) stopShow();
  }
  // renderShows() replaces the buttons when the demo changes: listen on the list, not on each button.
  $("#shows-list").addEventListener("click", (ev) => { const b = ev.target.closest("[data-show]"); if (b) show(b.dataset.show); });

  /* =====================================================================
     Admin console
     ===================================================================== */
  function makeSwitches(cfg) {
    let draft = null;
    const name = (k, v) => cfg.seams.find((x) => x.k === k).opts.find((o) => o.v === v)?.name || v;
    const html = () => `<form id="${cfg.id}" class="switches">
      ${cfg.seams.map((sm) => `<section class="panel sw-card"><fieldset class="seam-set">
        <legend><b>${esc(sm.title)}</b><span>${esc(sm.what)}</span></legend>
        <p class="sw-why">${esc(sm.why)}</p>
        <div class="choices">${sm.opts.map((o) => `<label class="choice${o.vs ? " is-virtual" : ""}" data-v="${o.v}">
          <input type="radio" name="${sm.k}" value="${o.v}" id="${cfg.id}-${sm.k}-${o.v}">
          <b>${esc(o.name)}</b><small>${esc(o.desc)}</small>
          ${o.vs ? `<span class="vsline" data-vs="${o.vs.join(",")}"></span>` : ""}
          <span class="tagc"></span></label>`).join("")}</div>
      </fieldset></section>`).join("")}
      <div class="applybar" id="${cfg.id}-bar"><p id="${cfg.id}-text"></p>
        <div class="row"><button class="btn" id="${cfg.id}-undo" type="button">Discard</button><button class="btn primary" id="${cfg.id}-apply" type="submit">Apply</button></div></div>
    </form>`;
    function wire() {
      const f = $("#" + cfg.id); if (!f) return;
      $$("input[type=radio]", f).forEach((r) => r.addEventListener("change", () => { draft = { ...(draft || cfg.now()), [r.name]: r.value }; update(); }));
      $("#" + cfg.id + "-undo").onclick = () => { draft = null; update(); };
      // Start the virtual services that a choice needs, from the card itself.
      f.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-vsstart]"); if (!b) return;
        ev.preventDefault();
        for (const k of b.dataset.vsstart.split(",")) act("vs.start", { vs: k });
      });
      f.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (!draft) return;
        const now = cfg.now();
        const lines = cfg.seams.filter((sm) => draft[sm.k] !== now[sm.k]).map((sm) => `${sm.title}: ${name(sm.k, now[sm.k])} → ${name(sm.k, draft[sm.k])}.`);
        if (await cfg.apply(draft, lines)) update();
      });
    }
    function update() {
      const f = $("#" + cfg.id); if (!f) return;
      const now = cfg.now(), busy = cfg.busy(), off = cfg.enabled();
      if (draft && cfg.seams.every((sm) => draft[sm.k] === now[sm.k])) draft = null;
      const d = draft || now;
      const changed = cfg.seams.filter((sm) => d[sm.k] !== now[sm.k]);
      for (const sm of cfg.seams) for (const o of sm.opts) {
        const r = $(`#${cfg.id}-${sm.k}-${o.v}`); if (!r) continue;
        const lab = r.closest(".choice"), cur = now[sm.k] === o.v, pick = d[sm.k] === o.v;
        r.checked = pick; r.disabled = !!off || !!busy;
        lab.classList.toggle("changed", pick && !cur);
        $(".tagc", lab).textContent = cur ? "Now" : pick ? "New" : "";
        $(".tagc", lab).hidden = !cur && !pick;
        const vl = $(".vsline", lab); if (!vl) continue;
        const keys = vl.dataset.vs.split(","), stopped = keys.filter((k) => vsOf(k) !== "RUNNING");
        const starting = runningJob((j) => j.kind?.type === "vs" && keys.some((k) => (CAT?.virtualServices || []).concat(...(CAT?.manifests || []).map((m) => m.virtualServices || [])).find((v) => v.key === k)?.node === j.kind?.node));
        const h = !VS.at ? "Reading the status from BlazeMeter…"
          : starting ? "Starting in BlazeMeter…"
          : !stopped.length ? (keys.length === 1 ? "Running in BlazeMeter" : `All ${keys.length} running in BlazeMeter`)
          : `${stopped.length === keys.length ? "Not running" : `${keys.length - stopped.length} of ${keys.length} running`} in BlazeMeter <button class="btn sm" type="button" data-vsstart="${stopped.join(",")}">Start</button>`;
        vl.className = "vsline state " + (!VS.at || starting ? "warn busy" : stopped.length ? "warn" : "sv");
        if (vl.dataset.h !== h) { vl.innerHTML = h; vl.dataset.h = h; }
      }
      const need = changed.some((sm) => d[sm.k] === "virtual" && sm.opts.find((o) => o.v === "virtual").vs.some((k) => vsOf(k) !== "RUNNING")) && VS.at > 0;
      $("#" + cfg.id + "-bar").classList.toggle("dirty", changed.length > 0);
      $("#" + cfg.id + "-apply").disabled = !changed.length || !!busy || need || !!off;
      $("#" + cfg.id + "-undo").disabled = !changed.length || !!busy;
      $("#" + cfg.id + "-text").innerHTML = off ? esc(off)
        : busy ? `Applying… ${esc(busy.last || "")}`
        : !changed.length ? "No changes. The environment uses the choices marked <b>Now</b>."
        : `<b>${changed.length} ${changed.length === 1 ? "change" : "changes"} not applied.</b> `
          + (need ? `<span class="warn">Start the virtual service first: select <b>Start</b> on its card.</span>` : "Apply restarts only what changes (1–3 minutes).");
    }
    return { html, wire, update, reset: () => { draft = null; } };
  }
  let envBuilt = "", setupBuilt = false, demosBuilt = false;
  function buildAdmin() {
    builtFor = demo + ":" + envName;
    if (envBuilt !== envName) buildEnvPage();
    if (!setupBuilt) buildSetupPage();
    if (!demosBuilt) buildDemosPage();
    buildAppPage();
    plug()?.buildAdmin();
    buildOverview();
    const res = resources(manifest());
    $("#side-links-label").textContent = `Links · ${manifest()?.short || DEMO_NAME[demo] || ""}`;
    $("#side-links").innerHTML = res.length ? res.map((r) => `<a class="ext" href="${esc(r.url)}" target="_blank" rel="noopener" title="${esc(r.sub)}">${esc(r.label)}</a>`).join("") : `<span class="muted">No links</span>`;
    renderMenu();
    renderScope();
    if (isAdmin() && scope === "demo") route();   // the demo pages that this demo has are known now
  }

  /* =====================================================================
     Demos (workspace): every demo, as cards, with the state of its selected environment.
     A search field and a filter keep the list usable with tens of demos.
     ===================================================================== */
  let demoFilter = store.get("dl.demoFilter", "all");
  function buildDemosPage() {
    demosBuilt = true;
    $("#b-demos").innerHTML = `<div class="listbar">
        <label class="search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
          <input type="search" id="demos-q" placeholder="Find a demo by name or story" aria-label="Find a demo" autocomplete="off"></label>
        <div class="seg seg-sm" role="group" aria-label="Show" id="demos-filter">
          <button type="button" data-f="all">All</button><button type="button" data-f="on">Running</button><button type="button" data-f="off">Not running</button></div>
        <small class="muted" id="demos-count"></small></div>
      <div class="dcards" id="demo-cards"></div>`;
    $("#demos-q").addEventListener("input", updateDemosPage);
    $$("#demos-filter [data-f]").forEach((b) => b.addEventListener("click", () => { demoFilter = b.dataset.f; store.set("dl.demoFilter", demoFilter); updateDemosPage(); }));
  }
  function updateDemosPage() {
    const box = $("#demo-cards"); if (!box) return;
    const t = $("#demos-q").value.trim().toLowerCase();
    const all = (CAT?.manifests || []).filter((m) => DEMO_NAME[m.id]);
    $("#nav-demos-n").textContent = all.length || "";
    $$("#demos-filter [data-f]").forEach((b) => { b.setAttribute("aria-pressed", String(b.dataset.f === demoFilter)); });
    const list = all.filter((m) => {
      if (t && !`${m.name} ${m.short || ""} ${m.tagline || ""}`.toLowerCase().includes(t)) return false;
      const on = envsOf(m.id).some((x) => x.running > 0);
      return demoFilter === "all" || (demoFilter === "on" ? on : !on);
    });
    $("#demos-count").textContent = list.length === all.length ? `${all.length} demo${all.length === 1 ? "" : "s"}` : `${list.length} of ${all.length}`;
    const html = list.length ? list.map((m) => demoCard(m, envOf(m.id))).join("") : `<p class="empty">No demo matches. Clear the search or choose All.</p>`;
    if (box.dataset.h !== html) { box.innerHTML = html; box.dataset.h = html; }
  }
  function demoCard(m, e) {
    const [cls, w, detail] = m.id === demo && isNoGw() ? ["", "—", "no-gateway is selected"] : appState(m, e);
    const vs = e ? vsOfApp(m.id, e) : null, nTests = (m.tests || []).length + (m.blazemeter?.tests || []).length + (m.perfecto ? 1 : 0), nEnv = envsOf(m.id).length;
    const facts = [nEnv ? `${nEnv} environment${nEnv > 1 ? "s" : ""}` : "No environment", vs?.length ? `${vs.length} virtual part${vs.length > 1 ? "s" : ""}` : vs ? "All parts local" : "", (m.virtualServices || []).length ? `${m.virtualServices.length} virtual service${m.virtualServices.length > 1 ? "s" : ""}` : "", nTests ? `${nTests} test${nTests > 1 ? "s" : ""}` : ""].filter(Boolean);
    return `<a class="dcard${m.id === demo ? " cur" : ""}" href="${demoHref(m.id)}">
      <div class="dcard-top">${avatar(m.id)}<div class="dcard-name"><b>${esc(m.name)}</b>${m.id === demo ? `<small>Selected</small>` : ""}</div>
        <span class="state ${cls}" title="${esc(detail)}">${esc(w)}${e && w !== "No environment" ? ` <small class="mono">${esc(e.name)}</small>` : ""}</span></div>
      <p>${esc(m.tagline || "")}</p>
      <div class="dcard-facts">${facts.map((f) => `<span>${esc(f)}</span>`).join("")}</div></a>`;
  }

  /* =====================================================================
     Overview (one demo): its selected environment and its stack (the panel of its plug-in), its parts at a glance,
     its recent jobs, and its links.
     ===================================================================== */
  function buildOverview() {
    const m = manifest(); if (!m) return;
    $("#ov-resources").innerHTML = `<div class="panel-head"><div><h2 id="ov-resources-h">Links</h2><p class="sub">The places where the tests, the reports and the code of ${esc(m.name)} live.</p></div></div>
      <div class="rtiles" id="ov-rtiles"></div>`;
    const res = resources(m);
    $("#ov-rtiles").innerHTML = res.length ? RES_GROUPS.filter((g) => res.some((r) => r.group === g)).map((g) => `<div class="rgrp"><span class="eyebrow">${esc(g)}</span>
      ${res.filter((r) => r.group === g).map((r) => `<a class="rtile ${RES_TONE[g] || ""}" href="${esc(r.url)}" target="_blank" rel="noopener"><i></i><span><b>${esc(r.label)}</b><small>${esc(r.sub || hostOf(r.url))}</small></span></a>`).join("")}</div>`).join("")
      : `<p class="note">No links yet. Add <code>blazemeter.project</code>, <code>perfecto.autonomous</code> or <code>links</code> to the demo.json of ${esc(m.name)}.</p>`;
  }
  function updateOverview() {
    const m = manifest(); if (!m || !$("#ov-services")) return;
    const e = env(), on = !!e, vs = e ? vsOfApp(m.id, e) : null;
    const nSeams = (m.env?.seams || []).length;
    const svc = isNoGw() ? `<p class="note">no-gateway is selected: it is not an environment. Select an environment at the top of the page.</p>`
      : !e ? `<p class="note">${esc(m.name)} has no environment yet. Create one above.</p>`
      : `<ul class="glance">${(vs || []).length ? vs.map((x) => `<li><span>${esc(x)}</span><span class="state sv">Virtual</span></li>`).join("") : `<li><span>Every part</span><span class="state ok">Local</span></li>`}</ul>`;
    const sh = `<div class="panel-head"><div><h2 id="ov-services-h">Services${e || isNoGw() ? ` in <span class="mono">${esc(isNoGw() ? "no-gateway" : envName)}</span>` : ""}</h2>
        <p class="sub">${nSeams || (vs || []).length ? "For each part: a local service, or a BlazeMeter virtual service." : "The local services of the stack."}</p></div>
        <a class="btn sm" href="${demoHref(demo, "services")}">Change<span aria-hidden="true"> ›</span></a></div>${svc}`;
    if ($("#ov-services").dataset.h !== sh) { $("#ov-services").innerHTML = sh; $("#ov-services").dataset.h = sh; }
    const jobs = (ST?.jobs || []).filter((j) => jobDemo(j) === demo).slice(0, 4);
    const ah = `<div class="panel-head"><div><h2 id="ov-activity-h">Recent activity</h2><p class="sub">The last jobs of ${esc(m.name)} in this session.</p></div>
        <a class="btn sm" href="${demoHref(demo, "tests")}">Run a test<span aria-hidden="true"> ›</span></a></div>
      ${jobs.length ? `<div class="jobs mini">${jobs.map(jobHtml).join("")}</div><a class="more" href="${demoHref(demo, "activity")}">All activity of ${esc(m.short || m.name)} ›</a>` : `<p class="note">Nothing has run yet.</p>`}`;
    if ($("#ov-activity").dataset.h !== ah) { $("#ov-activity").innerHTML = ah; $("#ov-activity").dataset.h = ah; }
    const hint = isNoGw() || !on ? "" : plug()?.hint ? plug().hint() : "";
    $("#stack-lead").textContent = `${m.tagline ? m.tagline + "." : ""}${hint ? " " + hint : ""}`;
  }

  /* =====================================================================
     Environments (all demos): every environment of every demo, then the selected environment: start and stop, the
     public URL, the reset of the test data, the containers. An environment belongs to one demo and runs only its stack.
     The settings of the stack are on the pages of that demo (Overview, Services).
     ===================================================================== */
  const ENV_LIST = `<section class="panel flush">
      <div class="toolbar"><div><h2>Your environments</h2><small>Each environment runs the stack of one demo. Select one to work with: its demo and every page of that demo then show it. Selecting does not start or change it.</small></div>
        <form class="row env-new" id="env-new"><select id="env-new-demo" aria-label="Demo of the new environment"></select><input id="env-new-name" class="mono" aria-label="Name of the new environment" placeholder="name" autocomplete="off" spellcheck="false" pattern="[a-z0-9][a-z0-9_-]*"><button class="btn" type="submit">Create</button></form></div>
      <div class="tbl-wrap"><table class="tbl envtbl"><thead><tr><th>Environment</th><th>Demo</th><th>State</th><th>Perfecto devices and BlazeMeter cloud</th></tr></thead>
      <tbody id="env-rows"></tbody></table></div></section>`;
  /** The demo that runs in an environment, as a list of manifests (empty when it is not known). */
  const appsOn = (e) => (CAT?.manifests || []).filter((m) => m.id === e?.demo);
  /** The parts that a BlazeMeter virtual service replaces in an environment, for one app. null: the app is off there. */
  const vsOfApp = (id, e) => { const p = e.part ? partOwner() : PLUG[id]; return p?.virtualInUse ? p.virtualInUse(e) : []; };
  /** Every part that a virtual service replaces in an environment, over all the apps in it: ["Arcwell: Portal API", …]. */
  const allVirtual = (e) => appsOn(e).flatMap((m) => (vsOfApp(m.id, e) || []).map((x) => `${m.short || m.name}: ${x}`));
  /** Can Perfecto devices and BlazeMeter cloud engines reach the environment? They are not on this machine: they need the public URL. */
  function reach(e) {
    if (e.part) return ["", partOwner()?.partReach?.(e) || "Not needed"];
    if (e.tunnel?.running) return ["ok", "Yes · public URL open"];
    if (e.secrets === "dev") return ["", "No · demo passwords, cannot be public"];
    return ["", "Not now · open its public URL"];
  }
  /** The Apps cell of the list: one chip for each app that runs, pink when a virtual service replaces a part of it. */
  function appsCell(e) {
    if (e.part) {
      const p = partOwner(), vs = vsOfApp(null, e) || [];
      return `<span class="muted">${esc(p?.partApps?.(e) || e.part)}</span>${vs.length ? `<div class="appchips">${vs.map((x) => `<span class="appchip sv">${esc(x)}</span>`).join("")}</div>` : ""}`;
    }
    // The demo of the environment, pink when a virtual service replaces a part of it.
    return `<div class="appchips">${appsOn(e).map((m) => {
      const vs = vsOfApp(m.id, e) || [];
      return `<span class="appchip${vs.length ? " sv" : ""}" title="${esc(vs.length ? `${m.name}. Virtual: ${vs.join(", ")}` : `${m.name}. Every part is local.`)}">${avatar(m.id)}${esc(m.short || m.name)}${vs.length ? `<small>${vs.length} virtual</small>` : ""}</span>`;
    }).join("") || `<span class="muted">${esc(e.demo || "?")}</span>`}</div>`;
  }
  /** One row of the environment list. */
  function envRow(e) {
    const ng = e.part === "no-gateway", name = ng ? NOGW : e.name, sel = name === envName && e.demo === demo;
    const st = ng ? (e.running ? ["ok", "Running"] : ["", "Stopped"])
      : !e.running ? ["", "Stopped"] : e.running === e.total && e.health === 200 ? ["ok", "Running"] : ["warn", "Starting"];
    const [rc, rt] = reach(e);
    return `<tr class="${sel ? "sel" : "pick"}" ${sel ? "" : `tabindex="0" role="button" aria-label="Show ${esc(name)}"`} data-env="${esc(name)}">
      <td><b class="mono">${esc(ng ? "no-gateway" : e.name)}</b>${sel ? ` <span class="showing">Selected</span>` : ""}<small>${ng ? "One part alone" : `localhost:${e.port}`}</small></td>
      <td>${appsCell(e)}</td>
      <td><span class="env-state"><i class="${st[0]}"></i>${esc(st[1])}</span></td><td><span class="${rc ? "route-to ok" : "muted"}">${esc(rt)}</span></td></tr>`;
  }
  /** Select an environment from the list: it also selects its demo. */
  function pickEnv(name) {
    const e = (ST?.envs || []).find((x) => (x.part === "no-gateway" ? NOGW : x.name) === name);
    if (e?.demo && e.demo !== demo) { store.set(envKey(e.demo), name); setDemo(e.demo); }
    selectEnv(name);
  }
  /** The form "Create" above the list: a new environment of one demo (bin/env up --demo <id> --name <name>). */
  function wireEnvNew() {
    const f = $("#env-new"); if (!f || f.dataset.w) return;
    f.dataset.w = "1";
    const sel = $("#env-new-demo"), name = $("#env-new-name");
    const ms = (CAT?.manifests || []).filter((m) => DEMO_NAME[m.id] && m.environment?.has);
    sel.innerHTML = ms.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("");
    sel.value = ms.some((m) => m.id === demo) ? demo : ms[0]?.id || "";
    const hint = () => { const m = manifest(sel.value), base = m?.environment?.defaultName || sel.value, taken = new Set((ST?.envs || []).map((e) => e.name)); let n = base, i = 2; while (taken.has(n)) n = `${base}-${i++}`; name.placeholder = n; };
    sel.addEventListener("change", hint); hint();
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const n = name.value.trim() || name.placeholder;
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(n)) { toast("Use lower-case letters, digits, '-' and '_' for the name."); return; }
      if (await act("env.create", { demo: sel.value, name: n }, { confirm: [`Create ${n} for ${DEMO_NAME[sel.value]}?`, `This builds and starts the ${DEMO_NAME[sel.value]} stack on this machine, on the next free port. The first start can take some minutes.`, "Create"] })) {
        name.value = ""; store.set(envKey(sel.value), n);
      }
    });
  }
  function updateEnvList() {
    const rows = $("#env-rows"); if (!rows) return;
    wireEnvNew();
    const list = allFull();
    const html = list.length ? list.map(envRow).join("") : `<tr><td colspan="4" class="muted">No environment yet. Create one above, or from the command line: bin/env up --demo &lt;id&gt;.</td></tr>`;
    if (rows.dataset.h !== html) {
      rows.innerHTML = html; rows.dataset.h = html;
      $$("tr.pick", rows).forEach((tr) => {
        tr.addEventListener("click", () => pickEnv(tr.dataset.env));
        tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pickEnv(tr.dataset.env); } });
      });
    }
  }
  /** What runs in an environment: the platform parts, then the parts of each demo (hook runGroups), then the virtual services. */
  function runsHtml(e) {
    const chip = (svc, note = "") => { const st = cs(e, svc); return `<span class="cchip ${st}${note ? " idle" : ""}" title="${esc(word[st] + (note ? " · " + note : ""))}"><i></i>${esc(svc)}${note ? `<small>${esc(note)}</small>` : ""}</span>`; };
    const group = (title, note, svcs) => `<div class="rgroup"><div class="rg-head"><b>${esc(title)}</b><small>${esc(note)}</small></div><div class="cchips">${svcs}</div></div>`;
    const infra = ["gateway", "postgres", "mongo", "redis", "kafka"].filter((x) => e.containers?.[x]);
    const groups = infra.length ? [group("Gateway and data stores", "The entry point and the stores of this stack.", infra.map((x) => chip(x)).join(""))] : [];
    let vsN = 0;
    const cloud = [];
    for (const m of appsOn(e)) {
      const p = PLUG[m.id], on = true;
      if (p?.runGroups) { const r = p.runGroups(e, chip, group); groups.push(...r.groups); cloud.push(...(r.cloud || [])); vsN += r.vsCount || 0; continue; }
      const svcs = (m.env?.services || []).filter((x) => e.containers?.[x]);
      groups.push(group(`${m.name} stack`, "Its local services", svcs.length ? svcs.map((x) => chip(x)).join("") : `<span class="muted">No containers</span>`));
      // Its virtual services in use: the "vs" of the chosen option of each part (env.seams of the manifest).
      const d = e.demos?.[m.id] || {};
      const keys = [...new Set((m.env?.seams || []).flatMap((sm) => (sm.opts || []).find((o) => o.v === (d.seams?.[sm.key] || sm.default))?.vs || []))];
      for (const k of keys) {
        const v = (m.virtualServices || []).find((x) => x.key === k), st = vsOf(k);
        cloud.push(`<span class="cchip ${st === "RUNNING" ? "sv" : "warn"}" title="${esc((v?.name || k) + " · " + st.toLowerCase())}"><i></i>${esc(v?.name || k)}<small>for ${esc(m.short || m.name)}</small></span>`);
      }
      vsN += keys.length;
    }
    groups.push(`<div class="rgroup cloud"><div class="rg-head"><b>In BlazeMeter, not on this machine</b><small>${vsN ? "The virtual services that this environment uses" : "None: every call goes to a part on this machine"}</small></div>
      <div class="cchips">${cloud.join("")}</div></div>`);
    const local = Object.keys(e.containers || {}).filter((x) => !x.endsWith("-init")).length;
    return { html: groups.join(""), count: `${local} containers on this machine${vsN ? ` · ${vsN} virtual service${vsN > 1 ? "s" : ""} in BlazeMeter` : ""}` };
  }
  /** What a QA engineer needs to know about the environment, in two or three sentences. */
  function envSummary(e) {
    const vs = allVirtual(e);
    const apps = appsIn(e).join(", ");
    const [, rt] = reach(e);
    return `${e.name} runs the ${apps || "demo"} stack on this machine, with its own test data. `
      + (vs.length > 4 ? `${vs.length} parts use virtual services: see the table below. ` : vs.length ? `Virtual services in use: ${vs.join(", ")}. ` : "No virtual services: your tests talk to the local parts. ")
      + (rt.startsWith("Yes") ? "Perfecto devices and BlazeMeter cloud engines can reach it." : e.secrets === "dev" ? "It uses demo passwords, so Perfecto devices and BlazeMeter cloud engines cannot reach it. Use it for tests on this machine and BlazeMeter tests on the private location." : "Open its public URL below so that Perfecto devices and BlazeMeter cloud engines can reach it.");
  }
  function buildEnvPage() {
    envBuilt = envName;
    const b = $("#b-environment");
    if (isNoGw()) { partOwner()?.partEnvPage(b, ENV_LIST); return; }
    b.innerHTML = ENV_LIST + `
    <section class="panel">
      <div class="panel-head">
        <div><div class="title-row"><h2 class="mono">${esc(envName || "No environment")}</h2><span class="state" id="env-badge"></span></div><p class="sub" id="env-sub"></p></div>
        <div class="row"><button class="btn primary" id="env-up" type="button">Start</button><button class="btn" id="env-down" type="button">Stop</button><a class="btn" id="env-open" href="${demoHref(demo)}">Open ${esc(DEMO_NAME[demo] || "the demo")}<span aria-hidden="true"> ›</span></a></div>
      </div>
      <p class="env-sum" id="env-sum"></p>
      <dl class="facts" id="env-facts"></dl>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Access for Perfecto and BlazeMeter cloud</h2><p class="sub">Perfecto devices and BlazeMeter cloud engines are not on this machine. A public URL lets them reach this environment. BlazeMeter tests on the private location do not need it.</p></div>
        <div class="row"><button class="btn primary" id="tun-open" type="button">Open public URL</button><button class="btn" id="tun-copy" type="button">Copy URL</button><button class="btn" id="tun-close" type="button">Close</button></div></div>
      <p class="note" id="tun-text"></p>
      <div class="url" id="tun-url" hidden></div>
    </section>
    <section class="panel">
      <details class="runs-box"><summary><b>What runs on this machine</b> <small id="runs-count"></small></summary>
        <p class="sub">For troubleshooting. Each box is a container of this environment.</p>
        <div class="runs" id="runs"></div></details>
    </section>
    <section class="panel danger">
      <div class="panel-head"><div><h2>Reset test data</h2><p class="sub">Deletes all the test data of this environment and starts it again with only the demo accounts. This cannot be undone.</p></div>
        <button class="btn danger" id="env-reset" type="button">Reset test data…</button></div>
    </section>`;
    $("#env-up").onclick = () => act("env.up", { env: envName });
    $("#env-down").onclick = () => act("env.down", { env: envName }, { confirm: [`Stop ${envName}?`, "All containers of this environment stop. The data stays. Start it again with Start.", "Stop"] });
    $("#env-reset").onclick = () => act("env.reset", { env: envName }, { confirm: [`Reset the test data of ${envName}?`, "This deletes all the test data of this environment and starts it again with only the demo accounts. It takes a few minutes. This cannot be undone.", "Reset test data"] });
    $("#tun-open").onclick = () => act("env.expose", { env: envName });
    $("#tun-close").onclick = () => act("env.expose", { env: envName, stop: true }, { confirm: ["Close the public URL?", "Perfecto devices and BlazeMeter cloud engines can no longer reach this environment. The next public URL gets a new host name, so update the Perfecto scenarios that use it.", "Close"] });
    $("#tun-copy").onclick = async () => { const u = env()?.tunnel?.url; if (!u) return; try { await navigator.clipboard.writeText(u); toast("Copied the public URL."); } catch (err) { toast(u); } };
  }
  const fact = (dt, dd, cls = "") => `<div><dt>${esc(dt)}</dt><dd class="${cls}">${dd}</dd></div>`;
  /** The state of a demo in one of its environments: [class, word, detail]. */
  function appState(m, e) {
    const busy = runningJob((j) => j.kind?.type === "env" && j.kind?.demo === m.id && (!e || j.kind?.env === e.name));
    if (busy) return ["warn busy", e ? "Changing…" : "Creating…", busy.label];
    if (!e) return ["", "No environment", "Create one on its Overview page or on Environments."];
    const up = e.running > 0, d = e.demos?.[m.id] || {};
    if (!up) return ["", "Stopped", `${e.name} is stopped.`];
    const ok = (!m.env?.health || d.health === 200) && e.running === e.total;
    return ok ? ["ok", "Running", `Runs in ${e.name}.`] : ["warn", "Starting", "Its API does not answer yet."];
  }
  function updateEnvPage() {
    if (isNoGw()) { partOwner()?.updatePartEnvPage(); return; }
    if (!$("#env-badge")) return;
    const e = env(), up = !!e && e.running > 0;
    const busy = runningJob((j) => j.kind?.env === envName && (j.kind?.type === "env" || j.kind?.type === "tunnel"));
    const s = envStatus();
    $("#env-badge").className = "state " + (busy ? "warn busy" : s.cls);
    $("#env-badge").textContent = busy ? "Changing…" : !e ? "Not set up" : !up ? "Stopped" : s.short === "running" ? "Running" : "Starting";
    $("#env-sub").textContent = !e ? `${DEMO_NAME[demo] || "This demo"} has no environment yet. Create one with the form above.` : busy ? busy.label + " · " + (busy.last || "starting…") : up ? `Gateway on localhost:${e.port}.` : "Start it to run the stack and its test data on this machine.";
    const total = e?.total || 0;
    const vsN = e ? allVirtual(e).length : 0;
    $("#env-open").hidden = !e;
    $("#env-facts").innerHTML = e ? fact("Demo", esc(appsIn(e).join(", ") || e.demo))
      + fact("Health", e.health === 200 && e.running === total ? "All running" : up ? `${e.running} of ${total} running` : "Stopped", e.health === 200 && e.running === total ? "ok" : up ? "warn" : "")
      + fact("Virtual services", vsN ? `${vsN} in use` : "None", vsN ? "sv" : "")
      + fact("Perfecto and cloud access", e.tunnel.running ? "Open" : "Closed", e.tunnel.running ? "ok" : "")
      + fact("Address", "localhost:" + e.port) : "";
    $("#env-up").hidden = up; $("#env-down").hidden = !up;
    ["#env-up", "#env-down", "#env-reset", "#tun-open", "#tun-close"].forEach((x) => { $(x).disabled = !!busy || !e; });
    $("#env-reset").disabled = !!busy || !up;
    $("#env-sum").textContent = e ? envSummary(e) : "";
    const r = e ? runsHtml(e) : { html: "", count: "" };
    if ($("#runs").dataset.h !== r.html) { $("#runs").innerHTML = r.html; $("#runs").dataset.h = r.html; }
    $("#runs-count").textContent = r.count;
    const tun = e?.tunnel || {};
    const dev = e?.secrets === "dev";
    $("#tun-text").textContent = tun.running ? (tun.health === 200 ? "Open. Perfecto devices and BlazeMeter cloud engines reach the environment through this URL." : "Open, but the URL does not answer yet.") : dev ? "Not possible. This environment uses demo passwords, so it must stay on this machine. Use an environment with random passwords for Perfecto devices." : up ? "Closed. Only this machine reaches the environment." : "Closed. Start the environment first.";
    $("#tun-url").hidden = !tun.url;
    const tpath = Object.values(PLUG).find((p) => p.publicPath)?.publicPath || "/";
    $("#tun-url").innerHTML = tun.url ? `<a href="${esc(tun.url)}${esc(tpath)}" target="_blank" rel="noopener">${esc(tun.url)}</a>` : "";
    $("#tun-open").hidden = !!tun.running; $("#tun-close").hidden = !tun.running; $("#tun-copy").hidden = !tun.url;
    $("#tun-open").disabled = !!busy || !up || dev;
  }

  /* =====================================================================
     The top of the Overview of one demo: its selected environment (create, start, stop), then the panel of its plug-in
     (buildEnvPanel / updateEnvPanel): its API, its parts, its demo accounts.
     What the plug-in adds after its panel (Perfectum: the Demo Apps on this Mac) goes to the page Apps.
     ===================================================================== */
  function buildAppPage() {
    const b = $("#b-app"), m = manifest(), p = plug();
    $("#b-stack-extra").innerHTML = "";
    hasApps = false;
    if (!m) { b.innerHTML = ""; return; }
    $("#services-lead").textContent = `For each part of the ${m.name} stack in ${isNoGw() ? "no-gateway" : envName}: a local service on this machine, or a BlazeMeter virtual service. Nothing on this page changes another demo.`;
    if (isNoGw()) {
      b.innerHTML = `<section class="panel"><div class="panel-head"><div><h2>Isolated setup: no-gateway</h2><p class="sub">no-gateway runs only Care Console 2.0, with BlazeMeter virtual services in place of the API. It is not an environment, so it has no stack. Start and stop it on Isolated services.</p></div>
        <a class="btn" href="${demoHref(demo, "parts")}">Isolated services</a></div></section>`;
      return;
    }
    const head = `<section class="panel" id="app-base">
        <div class="panel-head"><div><div class="title-row"><h2>${envName ? `Environment <span class="mono">${esc(envName)}</span>` : "No environment yet"}</h2><span class="state" id="app-base-badge"></span></div>
          <p class="sub" id="app-base-sub"></p></div>
          <div class="row"><button class="btn primary" id="app-create" type="button">Create environment</button><button class="btn primary" id="app-up" type="button">Start</button><button class="btn" id="app-down" type="button">Stop</button>
          <a class="btn" href="#/admin/environment">Environments<span aria-hidden="true"> ›</span></a></div></div>
        <div class="links" id="app-base-links"></div></section>`;
    b.innerHTML = head + `<section class="panel" id="slot-${esc(m.id)}"></section>`;
    $("#app-up").onclick = () => act("env.up", { env: envName });
    $("#app-down").onclick = () => act("env.down", { env: envName }, { confirm: [`Stop ${envName}?`, `All containers of the ${m.name} stack in ${envName} stop. The data stays. Start it again with Start.`, "Stop"] });
    $("#app-create").onclick = () => {
      const base = m.environment?.defaultName || m.id, taken = new Set((ST?.envs || []).map((e) => e.name));
      let n = base, i = 2; while (taken.has(n)) n = `${base}-${i++}`;
      act("env.create", { demo: m.id, name: n }, { confirm: [`Create ${n} for ${m.name}?`, `This builds and starts the ${m.name} stack on this machine, on the next free port. The first start can take some minutes.`, "Create"] })
        .then((ok) => { if (ok) store.set(envKey(m.id), n); });
    };
    p?.buildEnvPanel($("#slot-" + m.id));
    const slot = $("#slot-" + m.id);
    while (slot.nextElementSibling) $("#b-stack-extra").append(slot.nextElementSibling);
    hasApps = $("#b-stack-extra").children.length > 0;
  }
  function updateAppPage() {
    if (isNoGw()) return;
    const e = env(), up = !!e && e.running > 0;
    if ($("#app-base-badge")) {
      const m = manifest(), [cls, w, detail] = appState(m, e), busy = runningJob((j) => j.kind?.type === "env" && j.kind?.demo === demo);
      $("#app-base-badge").className = "state " + cls; $("#app-base-badge").textContent = w;
      $("#app-base-sub").textContent = busy ? `${busy.label} · ${busy.last || "starting…"}`
        : !e ? (m?.environment?.has ? `An environment runs the ${m.name} stack on this machine, with its own test data. Create one to start it.` : `${m?.name || "This demo"} has no environment section in its demo.json.`)
        : up ? `localhost:${e.port} · ${e.running} of ${e.total} containers running.${cls === "warn" ? " " + detail : ""}` : `${e.name} is stopped. Start it to run the ${m.name} stack on this machine.`;
      $("#app-create").hidden = !!e || !m?.environment?.has; $("#app-up").hidden = !e || up; $("#app-down").hidden = !e || !up;
      ["#app-create", "#app-up", "#app-down"].forEach((x) => { $(x).disabled = !!busy; });
      const links = up && plug()?.envLinks ? plug().envLinks(e) : "";
      if ($("#app-base-links").innerHTML !== links) $("#app-base-links").innerHTML = links;
    }
    plug()?.updateEnvPanel();
  }

  /* =====================================================================
     Tools and keys (all apps): what this machine has. From GET /api/state (tools, privateLocation).
     ===================================================================== */
  const TOOLS = [
    { k: "docker", name: "Docker", for: "Every test environment", from: "Docker Desktop on this machine" },
    { k: "blazemeter", name: "BlazeMeter API key", for: "Virtual services, BlazeMeter tests and their reports", from: "api-key.json in SECRETS_DIR" },
    { k: "apiMonitoring", name: "API Monitoring trigger", for: "The API Monitoring tests", from: "api-testing-trigger-url.txt and api-testing-token.txt in SECRETS_DIR" },
    { k: "patLocal", name: "Perfecto token", for: "Perfecto AI suites from this machine. Without it, the page starts them through GitHub.", from: "pat-api-token.txt or pat-authorization.txt in SECRETS_DIR, or PAT_AUTHORIZATION" },
    { k: "github", name: "GitHub CLI", for: "The full pipeline and the Perfecto suites through GitHub", from: "gh auth login" },
    { k: "privateLocation", name: "BlazeMeter private location", for: "BlazeMeter tests on this machine, without a public URL", from: "The bzm-crane container", run: true },
  ];
  const toolOk = (t) => (t.run ? !!ST?.privateLocation?.running : !!ST?.tools?.[t.k]);
  function buildSetupPage() {
    setupBuilt = true;
    $("#b-setup").innerHTML = `<section class="panel flush"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Tool or key</th><th>State</th><th>What it is for</th><th>Where it comes from</th></tr></thead>
      <tbody id="setup-rows"></tbody></table></div></section>
      <p class="note">The folders of the demos and the settings of one demo (for example the folders of the Perfectum Demo Apps) are in control.local.properties in the Demo Control folder. A missing setting of one demo shows on the pages of that demo.</p>`;
  }
  function updateSetupPage() {
    const rows = $("#setup-rows"); if (!rows) return;
    const html = TOOLS.map((t) => { const ok = toolOk(t); return `<tr><td><b>${esc(t.name)}</b></td>
      <td><span class="state ${ok ? "ok" : "warn"}">${t.run ? (ok ? "Running" : "Not running") : ok ? "Ready" : "Missing"}</span></td>
      <td>${esc(t.for)}</td><td class="for">${esc(t.from)}</td></tr>`; }).join("");
    if (rows.dataset.h !== html) { rows.innerHTML = html; rows.dataset.h = html; }
    const missing = TOOLS.filter((t) => !t.run && !toolOk(t)).length;
    $("#nav-setup").hidden = !missing; $("#nav-setup").textContent = missing ? `${missing} missing` : "";
  }

  /* ---------- links to the tests and their reports in BlazeMeter, Perfecto, API Monitoring and GitHub ---------- */
  let REPORTS = null, reportsAt = 0;
  async function loadReports(force = false) {
    reportsAt = Date.now();
    try { REPORTS = (await getJSON("/api/reports" + (force ? "?refresh=1" : ""))).data; } catch (err) { /* keep the last answer */ }
    for (const p of Object.values(PLUG)) p.onReports?.();
  }
  const extLink = (label, url) => url ? `<a class="tlink" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}<span aria-hidden="true"> ↗</span></a>` : "";
  const RES_WORD = { pass: "passed", passed: "passed", fail: "failed", failed: "failed", error: "error", abort: "stopped", aborted: "stopped", running: "running", working: "running" };
  /** The result of the last run, as a small chip: "passed · 3 h ago". */
  function resChip(r) {
    if (!r || !r.result) return "";
    const w = RES_WORD[String(r.result).toLowerCase()] || String(r.result).toLowerCase();
    const cls = w === "passed" ? "ok" : w === "running" ? "run" : w === "failed" || w === "error" ? "bad" : "";
    return `<span class="tres ${cls}">${esc(w)}${r.at ? ` · ${ago(r.at)} ago` : ""}</span>`;
  }
  function updateAdmin() {
    if (!CAT) return;
    if (builtFor !== demo + ":" + envName) buildAdmin();
    updateEnvList(); updateEnvPage(); updateSetupPage(); updateDemosPage(); updateAppPage(); updateOverview();
    plug()?.updateAdmin();
  }

  function selectNode(id) {
    const m = curMap();
    $$(".map .node.sel").forEach((n) => n.classList.remove("sel"));
    m.N[id]?.g.classList.add("sel");
    setTimeout(() => m.N[id]?.g.classList.remove("sel"), 8000);
    m.pulse(id);
    const why = m.unusedWhy(id);
    tickInfo(((plug()?.INFO || {})[id] || "") + (why ? ` · Not in use now: ${why}` : ""), why ? 14000 : 10000);
  }
  function wireSvg(svgEl) {
    svgEl.addEventListener("click", (ev) => { const n = ev.target.closest("[data-node]"); if (n) selectNode(n.dataset.node); });
    svgEl.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { const n = ev.target.closest("[data-node]"); if (n) { ev.preventDefault(); selectNode(n.dataset.node); } } });
  }
  Object.values(SVGS).forEach(wireSvg);

  /* ---------- demos with a manifest: load their scripts, then make their diagram, plug-in and selector buttons ---------- */
  const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Cannot load " + src)); document.body.append(s); });
  async function loadPlugins() {
    for (const m of CAT.manifests || []) {
      try {
        for (const src of m.scripts || []) await loadScript(src);
        const draw = window.DEMO_MAPS?.[m.id], make = window.DEMO_PLUGINS?.[m.id];
        if (!draw || !make) { console.warn(`Demo ${m.id}: its scripts register no diagram or no plug-in.`); continue; }
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "map"); svg.id = "map-" + m.id; svg.setAttribute("role", "img");
        const t = document.createElementNS("http://www.w3.org/2000/svg", "title");
        t.textContent = `${m.name} system diagram: who owns each part, and where Perforce testing fits`;
        svg.append(t); $(".stage").append(svg); SVGS[m.id] = svg; wireSvg(svg);
        maps[m.id] = window.DemoMap.create(svg, draw);
        maps[m.id].setView(store.get("dl.view", "arch") === "layers" ? "layers" : "arch");
        maps[m.id].setSummary(store.get("dl.level", "detail") === "high");
        DEMO_NAME[m.id] = m.name;
        PLUG[m.id] = make({ ...CTX, map: maps[m.id], manifest: m, plugin: () => ST?.plugins?.[m.id], current: () => demo });
      } catch (e) { console.warn(`Demo ${m.id}: ${e.message}`); }
    }
  }
  function showMap() { for (const [k, s] of Object.entries(SVGS)) s.classList.toggle("on", k === demo); }

  /* ---------- activity and the log drawer ---------- */
  /** The demo of a job: the server sets it for every job of a demo, its environments and its virtual services. */
  const jobDemo = (j) => j.kind?.demo || "";
  const jobHtml = (j) => `<button class="job ${j.status}" type="button" data-job="${j.id}"><i></i><span>${esc(j.label)}</span><span class="st">${esc(j.status)}</span><small>${j.status === "running" ? dur(j) : ago(j.ended || j.started) + " ago"}</small></button>`;
  function setHtml(el, html) { if (el && el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; } }
  function renderJobs() {
    const jobs = ST?.jobs || [];
    const f = $("#jobs-filter"), ids = (CAT?.manifests || []).filter((m) => DEMO_NAME[m.id]);
    const opts = `<option value="">All demos</option><option value="-">No demo</option>` + ids.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("");
    if (f.dataset.h !== opts) { const v = f.value; f.innerHTML = opts; f.dataset.h = opts; f.value = v; }
    const show = jobs.filter((j) => !f.value || (f.value === "-" ? !jobDemo(j) : jobDemo(j) === f.value));
    $("#jobs-count").textContent = jobs.length ? `${show.length === jobs.length ? jobs.length : `${show.length} of ${jobs.length}`} job${jobs.length === 1 ? "" : "s"}` : "";
    setHtml($("#jobs"), show.length ? show.map(jobHtml).join("") : `<span class="empty">${jobs.length ? "No job of this demo yet." : "Nothing has run yet. Open a demo and start a test on its Tests page."}</span>`);
    const mine = jobs.filter((j) => jobDemo(j) === demo);
    setHtml($("#demo-jobs"), mine.length ? mine.map(jobHtml).join("") : `<span class="empty">Nothing of ${esc(DEMO_NAME[demo] || "this demo")} has run yet. Start a test on its <a href="${demoHref(demo, "tests")}">Tests</a> page.</span>`);
    const n = jobs.filter((j) => j.status === "running").length, dn = mine.filter((j) => j.status === "running").length;
    $("#nav-run").hidden = !n; $("#nav-run").textContent = n ? `${n} running` : "";
    $("#nav-drun").hidden = !dn; $("#nav-drun").textContent = dn ? `${dn} running` : "";
  }
  $("#jobs-filter").addEventListener("change", renderJobs);
  for (const id of ["#jobs", "#demo-jobs", "#ov-activity"]) $(id).addEventListener("click", (ev) => { const b = ev.target.closest("[data-job]"); if (b) openJob(b.dataset.job); });
  let drawerJob = null, drawerFrom = 0, drawerTimer = null;
  function openJob(id) {
    drawerJob = id; drawerFrom = 0; $("#drawer-log").textContent = ""; $("#drawer").hidden = false;
    clearTimeout(drawerTimer); pollJob();
  }
  async function pollJob() {
    if (!drawerJob) return;
    try {
      const j = await getJSON(`/api/jobs/${drawerJob}?since=${drawerFrom}`);
      $("#drawer-title").textContent = j.label;
      $("#drawer-sub").textContent = `${j.status} · ${dur(j)}`;
      $("#drawer-links").innerHTML = (j.links || []).map((l) => `<a href="${esc(l)}" target="_blank" rel="noopener">${l.includes("blazemeter") ? "BlazeMeter report" : l.includes("github") ? "GitHub run" : l.includes("perfecto") ? "Smart Reporting" : "Public URL"}</a>`).join("");
      $("#drawer-cancel").hidden = j.status !== "running";
      if (j.lines?.length) {
        const log = $("#drawer-log");
        const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
        log.textContent += j.lines.join("\n") + "\n";
        drawerFrom = j.from + j.lines.length;
        if (atEnd) log.scrollTop = log.scrollHeight;
      }
      if (j.status === "running") drawerTimer = setTimeout(pollJob, 1200);
    } catch (e) { drawerTimer = setTimeout(pollJob, 3000); }
  }
  $("#drawer-close").addEventListener("click", () => { drawerJob = null; $("#drawer").hidden = true; clearTimeout(drawerTimer); });
  $("#drawer-cancel").addEventListener("click", async () => {
    if (!drawerJob) return;
    if (!(await confirmBox("Cancel this job?", "The command stops. A BlazeMeter test or a GitHub run that already started keeps running there.", "Cancel job"))) return;
    await fetch(`/api/jobs/${drawerJob}/cancel`, { method: "POST", headers: { "X-Demo-Control": "1" } });
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#drawer").hidden && $("#modal").hidden) $("#drawer-close").click(); });

  /* ---------- caption under the diagram ---------- */
  let info = "", infoUntil = 0;
  function tickInfo(text, ms) { info = text; infoUntil = text ? Date.now() + ms : 0; renderTicker(); }
  function renderTicker() {
    const run = (ST?.jobs || []).filter((j) => j.status === "running");
    $("#tick-dot").classList.toggle("live", run.length > 0);
    const t = $("#ticker");
    const showInfo = Date.now() < infoUntil;
    t.classList.toggle("info", showInfo);
    if (showInfo) { t.textContent = info; return; }
    if (run.length) { t.textContent = `Running: ${run.map((j) => j.label).join(", ")}`; return; }
    t.textContent = plug()?.ticker ? plug().ticker() : "";
  }

  /* ---------- animations: running jobs and the Show buttons ---------- */
  const animating = new Map();
  function syncAnimations() {
    const running = new Set((ST?.jobs || []).filter((j) => j.status === "running").map((j) => j.id));
    for (const [id, tk] of animating) if (!running.has(id)) { allMaps().forEach((m) => m.stop(tk)); animating.delete(id); }
    for (const j of ST?.jobs || []) {
      if (j.status !== "running" || animating.has(j.id)) continue;
      if (jobDemo(j) !== demo) continue;   // a job animates on the diagram of its own demo
      const fn = (plug()?.ANIM || {})[j.kind?.type];
      if (!fn) continue;
      const tk = "job-" + j.id, m = curMap();
      animating.set(j.id, tk);
      m.start(tk);
      (async () => { while (m.running(tk)) { try { await fn(tk, j); } catch (e) { await sleep(1000); } } })();
    }
  }

  /* ---------- polling ---------- */
  let lastJobsSig = "";
  async function poll() {
    try {
      ST = await getJSON("/api/state");
      render();
      const sig = (ST.jobs || []).map((j) => j.id + j.status).join();
      if (sig !== lastJobsSig) {
        if (lastJobsSig && (ST.jobs || []).some((j) => j.action.startsWith("vs.") && j.status !== "running")) loadVS(false);
        lastJobsSig = sig;
      }
    } catch (e) {
      $("#ticker").textContent = "The control server does not answer. Start it with bin/control.";
    }
  }
  async function loadVS(force) {
    try {
      const v = await getJSON("/api/vs" + (force ? "?refresh=1" : ""));
      if (v.at) VS = v;
      if (v.busy || !v.at) setTimeout(() => loadVS(false), 2500);
      render();
    } catch (e) { /* keep the last values */ }
  }
  function render() {
    if (!ST || !CAT) return;
    renderEnvSelect();
    plug()?.paint();
    updateAdmin(); renderJobs(); renderTicker(); syncAnimations();
  }
  async function boot() {
    document.body.dataset.demo = demo;
    renderShows();
    route();
    try { CAT = await getJSON("/api/catalog"); } catch (e) { $("#ticker").textContent = "The control server does not answer. Start it with bin/control."; setTimeout(boot, 3000); return; }
    await loadPlugins();
    if (!DEMO_NAME[demo]) demo = Object.keys(DEMO_NAME)[0];
    document.body.dataset.demo = demo; $("#brand-name").textContent = DEMO_NAME[demo] || ""; renderShows(); renderScope(); renderMenu(); route();
    showMap();
    await poll();
    loadVS(false);
    setInterval(poll, 3000);
    setInterval(() => loadVS(false), 30000);
    setInterval(() => { if (ST) { renderJobs(); renderTicker(); } }, 1000);
  }
  boot();
})();
