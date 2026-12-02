/* Demo Control: the page. It polls the local server, paints the live state on the diagram,
   and starts the fixed actions that the server allows.
   Home (#/): the diagram only, for customers. Admin console (#/admin/<page>): every control.
   Demos: every demo describes itself in a manifest (demo.json): DriveLink (the base demo), Arcwell Health, Perfectum.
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
  let envName = store.get("dl.env", "");   // "" selects the first environment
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

  /* ---------- pages ---------- */
  /* Two scopes. GLOBAL pages are the same for every demo; the other pages show the selected demo. */
  const GLOBAL = ["environment", "setup", "activity"];
  const ADMIN = ["environment", "setup", "activity", "stack", "tests", "parts"];
  const TITLES = { environment: "Environments", setup: "Tools and keys", activity: "Activity", stack: "Stack", tests: "Tests", parts: "Isolated services" };
  /** The pages of the last versions: their links open the page that holds them now. */
  const MOVED = { routing: "stack", "virtual-services": "stack", app: "stack" };
  const isAdmin = () => document.body.dataset.area === "admin";
  /** Only the app that owns the parts that start alone (hook partEnvPage) has the page One service alone. */
  const hasParts = () => !Object.keys(PLUG).length || plug() === partOwner();
  function route() {
    const h = location.hash.replace(/^#\/?/, "");
    let [a, b] = h.split("/");
    if (ADMIN.includes(a) || MOVED[a]) { b = a; a = "admin"; } // the links of the last versions
    if (MOVED[b]) b = MOVED[b];
    if (a === "admin") {
      const saved = store.get("dl.adminPage", "environment");
      let page = ADMIN.includes(b) ? b : ADMIN.includes(saved) ? saved : "environment";
      if (MOVED[page]) page = MOVED[page];
      if (page === "parts" && !hasParts()) page = "stack";
      if (h !== "admin/" + page) history.replaceState(null, "", "#/admin/" + page);
      document.body.dataset.area = "admin";
      document.body.dataset.page = page;
      $$(".sidenav a").forEach((x) => { if (x.dataset.page === page) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current"); });
      store.set("dl.adminPage", page);
      document.title = GLOBAL.includes(page) ? `${TITLES[page]} · Demo Control` : `${TITLES[page]} · ${DEMO_NAME[demo]} · Demo Control`;
      stopShow();
    } else {
      if (h !== "") history.replaceState(null, "", "#/");
      document.body.dataset.area = "home";
      delete document.body.dataset.page;
      if (!$("#drawer").hidden) $("#drawer-close").click();
      document.title = `${DEMO_NAME[demo]} · Demo Control`;
    }
    closeMenu();
  }
  window.addEventListener("hashchange", route);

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

  /* ---------- the demo: which app and platform the diagram and the admin pages show ---------- */
  /** The labels that say which app an app page belongs to, and the app pages that this app has. */
  function renderScope() {
    const name = DEMO_NAME[demo] || "";
    $$(".app-scope").forEach((x) => { x.textContent = name; });
    $("#nav-parts").hidden = !hasParts();
  }
  function selectDemo(d) {
    stopShow();
    demo = DEMO_NAME[d] ? d : Object.keys(DEMO_NAME)[0];
    store.set("dl.demo", demo);
    document.body.dataset.demo = demo;
    $$(".demo-select").forEach((s) => { s.value = demo; });
    $$(".app-seg [data-demo]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.demo === demo)));
    $("#brand-name").textContent = DEMO_NAME[demo];
    $("#side-brand").textContent = DEMO_NAME[demo];
    renderScope();
    if (isNoGw() && !plug()?.partEnvPage) { envName = lastFull; store.set("dl.env", envName); }
    for (const [id, tk] of animating) { allMaps().forEach((m) => m.stop(tk)); animating.delete(id); }
    allMaps().forEach((m) => m.stopAll());
    builtFor = "";
    showMap();
    renderShows();
    route();
    render();
  }
  $$(".demo-select").forEach((s) => s.addEventListener("change", (ev) => selectDemo(ev.target.value)));
  $$(".app-seg [data-demo]").forEach((b) => b.addEventListener("click", () => { selectDemo(b.dataset.demo); if (b.closest(".menu")) closeMenu(); }));

  function closeMenu() { $("#menu-pop").hidden = true; $("#menu-btn").setAttribute("aria-expanded", "false"); }
  $("#menu-btn").addEventListener("click", (ev) => {
    ev.stopPropagation();
    const open = $("#menu-pop").hidden;
    $("#menu-pop").hidden = !open; $("#menu-btn").setAttribute("aria-expanded", String(open));
    if (open) $("#menu-pop a")?.focus();
  });
  document.addEventListener("click", (ev) => { if (!ev.target.closest(".menu")) closeMenu(); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("#menu-pop").hidden) { closeMenu(); $("#menu-btn").focus(); } });

  /* ---------- state helpers ---------- */
  const env = () => (ST?.envs || []).find((e) => e.name === envName && e.kind === "full");
  const fullEnvs = () => (ST?.envs || []).filter((e) => e.kind === "full");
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
    return `Needs ${stopped.length === 1 ? "a virtual service that is" : "virtual services that are"} not running: ${stopped.map((k) => `${name(k)} (${st(k)})`).join(", ")}. Start ${stopped.length === 1 ? "it" : "them"} on Virtual services.`;
  }
  const runningJob = (pred) => (ST?.jobs || []).find((j) => j.status === "running" && pred(j));
  function selectEnv(name) {
    envName = name; store.set("dl.env", envName);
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
    if (!e) return { cls: "", text: "No state file yet", short: "not set up" };
    const busy = runningJob((j) => j.kind?.env === envName && j.kind?.type === "env");
    if (busy) return { cls: "warn", text: busy.label + "…", short: "changing" };
    if (!e.running) return { cls: "", text: "Stopped", short: "stopped" };
    const good = e.running === e.total && e.health === 200;
    return { cls: good ? "ok" : "warn", text: `${good ? "Running" : "Starting"} · ${e.running} of ${e.total || 14} containers`, short: good ? "running" : "starting" };
  }
  /** The environment card of the sidebar (all apps: the state of the environment), and the chip on the home page
   * (the state of the app on show in it). */
  function renderEnvSelect() {
    const envs = fullEnvs();
    if (envs.length && !isNoGw() && !envs.find((e) => e.name === envName)) { envName = envs[0].name; builtFor = ""; }
    const g = envStatus(), s = plug()?.status ? plug().status() : g;
    const shown = isNoGw() ? "no-gateway" : envName;
    $("#ctx-env-name").textContent = shown;
    $("#env-state").innerHTML = `<i class="${g.cls}"></i>${esc(g.text)}`;
    $("#home-env").innerHTML = `<i class="${s.cls}"></i>${esc(shown)} · ${esc(s.short)}`;
    const e = env();
    for (const b of $$(".appbox [data-demo]")) {
      const m = (CAT?.manifests || []).find((x) => x.id === b.dataset.demo); if (!m) continue;
      const [cls, w] = isNoGw() ? ["", ""] : appState(m, e);
      $(".appdot", b).className = "appdot " + cls; $(".appst", b).textContent = w;
      b.title = isNoGw() ? m.name : `${m.name} is ${w.toLowerCase()} in ${envName}`;
    }
    $("#ctx-hint").textContent = isNoGw() ? "no-gateway is an isolated setup of DriveLink: only Care Console 2.0. The other demos need an environment."
      : !e ? "" : plug()?.hint ? plug().hint() : "";
  }
  /** The demos that run in an environment: the base demo always, every other demo when it is on. */
  const appsIn = (e) => (CAT?.manifests || []).filter((m) => m.base || e?.demos?.[m.id]?.on).map((m) => m.name);
  const baseDemo = () => (CAT?.manifests || []).find((m) => m.base)?.id;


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
  let envBuilt = "", setupBuilt = false;
  function buildAdmin() {
    builtFor = demo + ":" + envName;
    if (envBuilt !== envName) buildEnvPage();
    if (!setupBuilt) buildSetupPage();
    buildAppPage();
    plug()?.buildAdmin();
    const c = CAT.links;
    const links = [["BlazeMeter project", c.blazemeter], ["API Monitoring", CAT.apimon?.[0]?.url], ["Perfecto", c.perfecto], ["Smart Reporting", CAT.reportLinks?.perfectoReporting], ["Autonomous Testing", c.autonomous], ["GitHub Actions", c.github]].filter(([, u]) => u);
    $("#side-links").innerHTML = links.map(([n, u]) => `<a class="ext" href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join("");
    $("#menu-links").innerHTML = links.map(([n, u]) => `<a class="ext" role="menuitem" href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join("");
  }

  /* =====================================================================
     Environments (all demos): the list, then the selected environment. Only what the whole environment shares is here:
     start and stop, its demo stacks, the public URL, the reset of the test data, the containers.
     The settings of one demo stack are on its Stack page.
     ===================================================================== */
  const ENV_LIST = `<section class="panel flush">
      <div class="toolbar"><div><h2>Your environments</h2><small>Select one to work with. The diagram and every admin page then show it. Selecting does not start or change it.</small></div></div>
      <div class="tbl-wrap"><table class="tbl envtbl"><thead><tr><th>Environment</th><th>State</th><th>Demo stacks</th><th>Perfecto devices and BlazeMeter cloud</th></tr></thead>
      <tbody id="env-rows"></tbody></table></div></section>`;
  /** The apps that run in an environment: the base app always, every other app when it is on. */
  const appsOn = (e) => (CAT?.manifests || []).filter((m) => m.base || e?.demos?.[m.id]?.on);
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
    return `<div class="appchips">${appsOn(e).map((m) => {
      const vs = vsOfApp(m.id, e) || [];
      return `<span class="appchip${vs.length ? " sv" : ""}" title="${esc(vs.length ? `${m.name}. Virtual: ${vs.join(", ")}` : `${m.name}. Every part is real.`)}">${esc(m.short || m.name)}${vs.length ? `<small>${vs.length} virtual</small>` : ""}</span>`;
    }).join("")}</div>`;
  }
  /** One row of the environment list. */
  function envRow(e) {
    const ng = e.part === "no-gateway", name = ng ? NOGW : e.name, sel = name === envName;
    const st = ng ? (e.running ? ["ok", "Running"] : ["", "Stopped"])
      : !e.running ? ["", "Stopped"] : e.running === e.total && e.health === 200 ? ["ok", "Running"] : ["warn", "Starting"];
    const [rc, rt] = reach(e);
    return `<tr class="${sel ? "sel" : "pick"}" ${sel ? "" : `tabindex="0" role="button" aria-label="Show ${esc(name)}"`} data-env="${esc(name)}">
      <td><b class="mono">${esc(ng ? "no-gateway" : e.name)}</b>${sel ? ` <span class="showing">Selected</span>` : ""}<small>${ng ? "One part alone" : `localhost:${e.port}`}</small></td>
      <td><span class="env-state"><i class="${st[0]}"></i>${esc(st[1])}</span></td>
      <td>${appsCell(e)}</td><td><span class="${rc ? "route-to ok" : "muted"}">${esc(rt)}</span></td></tr>`;
  }
  /** Select an environment from the list. no-gateway belongs to the app that owns the parts: show that app with it. */
  function pickEnv(name) {
    const owner = partOwner();
    if (name === NOGW && owner && plug() !== owner) selectDemo(Object.keys(PLUG).find((k) => PLUG[k] === owner));
    selectEnv(name);
  }
  function updateEnvList() {
    const rows = $("#env-rows"); if (!rows) return;
    const list = fullEnvs();
    const html = list.length ? list.map(envRow).join("") : `<tr><td colspan="4" class="muted">No environment yet. Start one from the command line: platform/bin/env up --name drivelink.</td></tr>`;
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
    const groups = [group("Shared platform", "The gateway and the data stores. Every demo stack uses them.", ["gateway", "postgres", "mongo", "redis", "kafka"].map((x) => chip(x)).join(""))];
    let vsN = 0;
    const cloud = [];
    for (const m of CAT?.manifests || []) {
      const p = PLUG[m.id], on = !!e.demos?.[m.id]?.on;
      if (p?.runGroups) { const r = p.runGroups(e, chip, group); groups.push(...r.groups); cloud.push(...(r.cloud || [])); vsN += r.vsCount || 0; continue; }
      const svcs = (m.env?.services || []).filter((x) => e.containers?.[x]);
      groups.push(group(`${m.name} stack`, on ? "Its local services" : "Off in this environment", on && svcs.length ? svcs.map((x) => chip(x)).join("") : `<span class="muted">No containers</span>`));
      if (!on) continue;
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
    return `${e.name} runs ${apps} on this machine, with its own test data. `
      + (vs.length ? `Virtual services in use: ${vs.join(", ")}. ` : "No virtual services: your tests talk to the real parts. ")
      + (rt.startsWith("Yes") ? "Perfecto devices and BlazeMeter cloud engines can reach it." : e.secrets === "dev" ? "It uses demo passwords, so Perfecto devices and BlazeMeter cloud engines cannot reach it. Use it for tests on this machine and BlazeMeter tests on the private location." : "Open its public URL below so that Perfecto devices and BlazeMeter cloud engines can reach it.");
  }
  function buildEnvPage() {
    envBuilt = envName;
    const b = $("#b-environment");
    if (isNoGw()) { partOwner()?.partEnvPage(b, ENV_LIST); return; }
    b.innerHTML = ENV_LIST + `
    <section class="panel">
      <div class="panel-head">
        <div><div class="title-row"><h2 class="mono">${esc(envName)}</h2><span class="state" id="env-badge"></span></div><p class="sub" id="env-sub"></p></div>
        <div class="row"><button class="btn primary" id="env-up" type="button">Start</button><button class="btn" id="env-down" type="button">Stop</button></div>
      </div>
      <p class="env-sum" id="env-sum"></p>
      <dl class="facts" id="env-facts"></dl>
    </section>
    <section class="panel flush">
      <div class="toolbar"><div><h2>Demo stacks in this environment</h2><small>Each demo has its own stack: its local services and its virtual services. Select a stack to change it.</small></div></div>
      <div id="env-apps"></div>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h2>Access for Perfecto and BlazeMeter cloud</h2><p class="sub">Perfecto devices and BlazeMeter cloud engines are not on this machine. A public URL lets them reach every demo in this environment. BlazeMeter tests on the private location do not need it.</p></div>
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
      <div class="panel-head"><div><h2>Reset test data</h2><p class="sub">Deletes all the test data of every demo in this environment and starts it again with only the demo accounts. This cannot be undone.</p></div>
        <button class="btn danger" id="env-reset" type="button">Reset test data…</button></div>
    </section>`;
    $("#env-up").onclick = () => act("env.up", { env: envName });
    $("#env-down").onclick = () => act("env.down", { env: envName }, { confirm: [`Stop ${envName}?`, "All containers of this environment stop, for every demo in it. The data stays. Start it again with Start.", "Stop"] });
    $("#env-reset").onclick = () => act("env.reset", { env: envName }, { confirm: [`Reset the test data of ${envName}?`, "This deletes all the test data of every demo in this environment and starts it again with only the demo accounts. It takes a few minutes. This cannot be undone.", "Reset test data"] });
    $("#tun-open").onclick = () => act("env.expose", { env: envName });
    $("#tun-close").onclick = () => act("env.expose", { env: envName, stop: true }, { confirm: ["Close the public URL?", "Perfecto devices and BlazeMeter cloud engines can no longer reach this environment. The next public URL gets a new host name, so update the Perfecto scenarios that use it.", "Close"] });
    $("#tun-copy").onclick = async () => { const u = env()?.tunnel?.url; if (!u) return; try { await navigator.clipboard.writeText(u); toast("Copied the public URL."); } catch (err) { toast(u); } };
    $("#env-apps").addEventListener("click", (ev) => { const x = ev.target.closest("[data-open-app]"); if (!x) return; selectDemo(x.dataset.openApp); location.hash = "#/admin/stack"; });
  }
  const fact = (dt, dd, cls = "") => `<div><dt>${esc(dt)}</dt><dd class="${cls}">${dd}</dd></div>`;
  /** The state of one app in an environment: [class, word, detail]. */
  function appState(m, e) {
    const up = !!e && e.running > 0, d = e?.demos?.[m.id] || {};
    const busy = runningJob((j) => j.kind?.env === e?.name && j.kind?.type === "env" && (j.kind?.demo === m.id || !j.kind?.demo));
    if (busy) return ["warn busy", "Changing…", busy.label];
    if (m.base) return up ? (e.health === 200 ? ["ok", "On", "The base demo. Its stack is always on."] : ["warn", "Starting", "The base demo. Its stack is always on."]) : ["", "Stopped", "The base demo. Its stack starts with the environment."];
    if (!d.on) return ["", "Off", "Turn it on on its Stack page."];
    if (!up) return ["", "Stopped", "On. It starts with the environment."];
    const ok = !m.env?.health || d.health === 200;
    return ok ? ["ok", "On", "Runs on the shared platform."] : ["warn", "Starting", "Its API does not answer yet."];
  }
  /** One row of "Demo stacks in this environment". */
  function appRow(m, e) {
    const [cls, w, detail] = appState(m, e), vs = vsOfApp(m.id, e);
    const vsHtml = vs === null ? "" : vs.length ? vs.map((x) => `<span class="appchip sv">${esc(x)}</span>`).join("") : `<span class="muted">No virtual services · every part is real</span>`;
    const cur = m.id === demo;
    return `<div class="trow approw${cur ? " cur" : ""}"><div>
        <div class="title-row"><b>${esc(m.name)} stack</b><span class="state ${cls}">${esc(w)}</span>${cur ? `<span class="showing">Selected demo</span>` : ""}</div>
        <span class="desc">${esc(m.tagline || "")} · ${esc(detail)}</span>
        ${vsHtml ? `<div class="appchips">${vsHtml}</div>` : ""}</div>
      <div class="t-side"><button class="btn sm" type="button" data-open-app="${esc(m.id)}">Open stack<span aria-hidden="true"> ›</span></button></div></div>`;
  }
  function updateEnvPage() {
    if (isNoGw()) { partOwner()?.updatePartEnvPage(); return; }
    if (!$("#env-badge")) return;
    const e = env(), up = !!e && e.running > 0;
    const busy = runningJob((j) => j.kind?.env === envName && (j.kind?.type === "env" || j.kind?.type === "tunnel"));
    const s = envStatus();
    $("#env-badge").className = "state " + (busy ? "warn busy" : s.cls);
    $("#env-badge").textContent = busy ? "Changing…" : !e ? "Not set up" : !up ? "Stopped" : s.short === "running" ? "Running" : "Starting";
    $("#env-sub").textContent = !e ? "This environment has no state file. Start it once from the command line: platform/bin/env up." : busy ? busy.label + " · " + (busy.last || "starting…") : up ? `Gateway on localhost:${e.port}.` : "Start it to run the apps and their test data on this machine.";
    const total = e?.total || 14;
    const vsN = e ? allVirtual(e).length : 0;
    $("#env-facts").innerHTML = e ? fact("Demo stacks", esc(appsIn(e).join(" + ")))
      + fact("Health", e.health === 200 && e.running === total ? "All running" : up ? `${e.running} of ${total} running` : "Stopped", e.health === 200 && e.running === total ? "ok" : up ? "warn" : "")
      + fact("Virtual services", vsN ? `${vsN} in use` : "None", vsN ? "sv" : "")
      + fact("Perfecto and cloud access", e.tunnel.running ? "Open" : "Closed", e.tunnel.running ? "ok" : "")
      + fact("Address", "localhost:" + e.port) : "";
    $("#env-up").hidden = up; $("#env-down").hidden = !up;
    ["#env-up", "#env-down", "#env-reset", "#tun-open", "#tun-close"].forEach((x) => { $(x).disabled = !!busy || !e; });
    $("#env-reset").disabled = !!busy || !up;
    $("#env-sum").textContent = e ? envSummary(e) : "";
    const apps = e ? (CAT?.manifests || []).map((m) => appRow(m, e)).join("") : `<p class="empty">No environment.</p>`;
    if ($("#env-apps").dataset.h !== apps) { $("#env-apps").innerHTML = apps; $("#env-apps").dataset.h = apps; }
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
     Overview (one app): how the selected app runs in the selected environment. The panel of its plug-in
     (buildEnvPanel / updateEnvPanel): on or off, its API, its seams, its demo accounts, and what is special to it.
     ===================================================================== */
  function buildAppPage() {
    const b = $("#b-app"), m = (CAT?.manifests || []).find((x) => x.id === demo), p = plug();
    if (!m) { b.innerHTML = ""; return; }
    $("#stack-lead").textContent = `${m.tagline ? m.tagline + ". " : ""}The back end of ${m.name} in ${isNoGw() ? "no-gateway" : envName}: its local services and, for each part, a local service or a BlazeMeter virtual service. Nothing on this page changes another demo.`;
    $("#b-stack-extra").innerHTML = "";
    if (isNoGw()) {
      b.innerHTML = `<section class="panel"><div class="panel-head"><div><h2>Isolated setup: no-gateway</h2><p class="sub">no-gateway runs only Care Console 2.0, with BlazeMeter virtual services in place of the API. It is not an environment, so it has no stack. Start and stop it on Isolated services.</p></div>
        <a class="btn" href="#/admin/parts">Isolated services</a></div></section>`;
      return;
    }
    const head = m.base ? `<section class="panel" id="app-base">
        <div class="panel-head"><div><div class="title-row"><h2>${esc(m.name)} stack in <span class="mono">${esc(envName)}</span></h2><span class="state" id="app-base-badge"></span></div>
          <p class="sub">Always on: ${esc(m.name)} is the base demo, so every environment runs its stack. It starts and stops with the environment, on Environments.</p></div>
          <a class="btn" href="#/admin/environment">Environments</a></div>
        <div class="links" id="app-base-links"></div></section>` : "";
    b.innerHTML = head + `<section class="panel" id="slot-${esc(m.id)}"></section>`;
    p?.buildEnvPanel($("#slot-" + m.id));
    // What a demo adds after its panel (Perfectum: the Demo Apps on this Mac) goes below the parts of the stack.
    const slot = $("#slot-" + m.id);
    while (slot.nextElementSibling) $("#b-stack-extra").append(slot.nextElementSibling);
  }
  function updateAppPage() {
    if (isNoGw()) return;
    const e = env(), up = !!e && e.running > 0;
    if ($("#app-base-badge")) {
      const m = (CAT?.manifests || []).find((x) => x.id === demo), [cls, w] = appState(m, e);
      $("#app-base-badge").className = "state " + cls; $("#app-base-badge").textContent = w;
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
      <p class="note">The folders of the demos and the settings of one demo (for example the folders of the Perfectum Demo Apps) are in control.local.properties in the Demo Control folder. A missing setting of one demo shows on the Stack page of that demo.</p>`;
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
    updateEnvList(); updateEnvPage(); updateSetupPage(); updateAppPage();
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
        for (const seg of $$(".app-seg")) {
          const b = document.createElement("button");
          b.type = "button"; b.dataset.demo = m.id; b.setAttribute("aria-pressed", "false");
          if (seg.closest(".appbox")) b.innerHTML = `<i class="appdot"></i><span>${esc(m.name)}</span><small class="appst"></small>`;
          else b.textContent = m.name;
          b.addEventListener("click", () => { selectDemo(m.id); if (b.closest(".menu")) closeMenu(); });
          seg.append(b);
        }
      } catch (e) { console.warn(`Demo ${m.id}: ${e.message}`); }
    }
  }
  function showMap() { for (const [k, s] of Object.entries(SVGS)) s.classList.toggle("on", k === demo); }

  /* ---------- activity and the log drawer ---------- */
  function renderJobs() {
    const jobs = ST?.jobs || [];
    $("#jobs").innerHTML = jobs.length ? jobs.map((j) => `<button class="job ${j.status}" type="button" data-job="${j.id}"><i></i><span>${esc(j.label)}</span><span class="st">${esc(j.status)}</span><small>${j.status === "running" ? dur(j) : ago(j.ended || j.started) + " ago"}</small></button>`).join("")
      : `<span class="empty">Nothing has run yet. Start a test on the <a href="#/admin/tests">Tests</a> page.</span>`;
    $$("#jobs [data-job]").forEach((b) => b.addEventListener("click", () => openJob(b.dataset.job)));
    const n = jobs.filter((j) => j.status === "running").length;
    $("#nav-run").hidden = !n;
    $("#nav-run").textContent = n ? `${n} running` : "";
  }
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
      if ((j.kind?.demo || baseDemo()) !== demo) continue;   // a job animates on the diagram of its own demo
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
    $$(".app-seg [data-demo]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.demo === demo)));
    $("#brand-name").textContent = DEMO_NAME[demo];
    $("#side-brand").textContent = DEMO_NAME[demo];
    renderShows();
    route();
    try { CAT = await getJSON("/api/catalog"); } catch (e) { $("#ticker").textContent = "The control server does not answer. Start it with bin/control."; setTimeout(boot, 3000); return; }
    await loadPlugins();
    if (!DEMO_NAME[demo]) demo = Object.keys(DEMO_NAME)[0];
    document.body.dataset.demo = demo; $("#brand-name").textContent = DEMO_NAME[demo] || ""; $("#side-brand").textContent = DEMO_NAME[demo] || ""; renderShows(); renderScope(); route();
    $$(".app-seg [data-demo]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.demo === demo)));
    showMap();
    await poll();
    loadVS(false);
    setInterval(poll, 3000);
    setInterval(() => loadVS(false), 30000);
    setInterval(() => { if (ST) { renderJobs(); renderTicker(); } }, 1000);
  }
  boot();
})();
