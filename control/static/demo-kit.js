/* Demo Control: the generic admin pages of a demo, drawn from its manifest (demo.json; the contract is AGENTS.md of
   demo-control). Every demo gets the same settings, in the same places:
   - envPanel: the stack in the selected environment: the health of its API, its parts, its links, its demo accounts
     (Demo Control draws the environment controls above it: create, start, stop),
   - Services: one card for each seam (local or virtual), applied with demo.modes, then its virtual services in
     BlazeMeter (start, stop, reset),
   - Tests: the same six sections for every demo: On this machine, Test data, BlazeMeter, Perfecto, API Monitoring,
     GitHub Actions. An empty section says which field of demo.json fills it.
   - Isolated services: the parts that start alone, or a note.
   A module calls window.DemoKit(ctx, manifest, hooks) and adds only what is special to its demo.
   hooks (all optional): envWhy() -> a reason that replaces the environment check, switchesWhy() -> a reason that
   locks the cards, lead() -> the lead text of the Tests page. */
(function () {
  "use strict";

  const GROUPS = [
    { k: "machine", title: "On this machine", c: "var(--svc)", field: "tests", what: "test that runs on this machine" },
    { k: "data", title: "Test data", c: "var(--td)", field: "environment.packs.templates or resets", what: "data pack or reset" },
    { k: "blazemeter", title: "BlazeMeter", c: "var(--bzm)", field: "blazemeter", what: "BlazeMeter test" },
    { k: "perfecto", title: "Perfecto", c: "var(--perf)", field: "perfecto", what: "Perfecto AI suite" },
    { k: "apimon", title: "API Monitoring", c: "var(--bzm)", field: "apiMonitoring", what: "API Monitoring bucket" },
    { k: "pipelines", title: "GitHub Actions", c: "var(--ink)", field: "pipelines", what: "pipeline in GitHub Actions" },
  ];
  const TYPE_GROUP = { load: "blazemeter", perfecto: "perfecto", apimon: "apimon", pipeline: "pipelines", reset: "data", pack: "data" };

  window.DemoKit = function (ctx, M, hooks = {}) {
    const { $, $$, esc, act } = ctx;
    const id = M.id, E = M.env || {}, U = M.urls || {};
    const st = (e) => e?.demos?.[id] || {};
    const fact = (dt, dd, cls = "") => `<div><dt>${esc(dt)}</dt><dd class="${cls}">${dd}</dd></div>`;
    const busyEnv = () => ctx.runningJob((j) => j.kind?.env === ctx.envName() && j.kind?.type === "env");
    const SEAMS = (E.seams || []).filter((s) => s.opts).map((s) => ({ ...s, k: s.key }));
    const seamNow = () => { const d = st(ctx.env()); return Object.fromEntries(SEAMS.map((s) => [s.k, d.seams?.[s.k] || s.default])); };
    const seamName = (k, v) => SEAMS.find((s) => s.k === k)?.opts.find((o) => o.v === v)?.name || v;
    const lastHtml = (j) => `<i></i>${j.status === "running" ? "Running · " + ctx.dur(j) : `${j.status[0].toUpperCase() + j.status.slice(1)} · ${ctx.ago(j.ended || j.started)} ago`}`;
    const vsName = (k) => (M.virtualServices || []).find((v) => v.key === k)?.name || k;
    const groupOf = (t) => t.group || TYPE_GROUP[t.type] || "machine";
    const tests = () => (M.tests || []).filter((t) => t.type !== "part-test");
    const shortName = M.short || M.name;

    /** Is the demo ready in the selected environment? "" when yes, else the reason. */
    function envWhy() {
      const h = hooks.envWhy?.(); if (h) return h;
      const e = ctx.env();
      if (!e) return `Create an environment of ${M.name} first, on its Overview page.`;
      if (!e.running) return "Start the environment first.";
      if (E.health && st(e).health !== 200) return `Wait until the ${shortName} API is healthy.`;
      return "";
    }
    /** The option objects chosen on a row. */
    const chosen = (t, params) => (t.params || []).map((p) => (p.options || []).find((o) => typeof o === "object" && String(o.value) === String(params[p.key] ?? ""))).filter(Boolean);
    /** The reason a test or a reset cannot run now, or "". params: the values chosen on its row. */
    function needWhy(t, params = {}) {
      const T = ctx.tools();
      if (t.bzmKey && !T.blazemeter) return "Needs the BlazeMeter key (api-key.json in SECRETS_DIR).";
      if (t.std === "perfecto" && !T.patLocal && !(M.perfecto?.workflow && T.github))
        return M.perfecto?.workflow ? "Needs a PAT token (pat-api-token.txt in SECRETS_DIR) or a signed-in gh." : "Needs a PAT token (pat-api-token.txt in SECRETS_DIR).";
      if (t.std === "apiMonitoring" && !T.apimonBy?.[id])
        return `Needs ${M.apiMonitoring?.trigger || id + "-apimon-trigger-url.txt"} and ${M.apiMonitoring?.token || "api-testing-token.txt"} in SECRETS_DIR.`;
      if (t.type === "pipeline" && !T.github) return "Needs a signed-in gh (gh auth login).";
      const pub = t.publicUrl || chosen(t, params).some((o) => o.publicUrl);
      if (t.needs === "env" || pub) { const w = envWhy(); if (w) return w; }
      if (pub && !ctx.env()?.tunnel?.running) return `Needs the public URL of ${ctx.envName()}. Open it on the Environments page.`;
      return ctx.vsGateWhy(t, params, t.needs === "env" ? st(ctx.env()).vs : []);
    }

    /* ---------- generic state for the shell ---------- */
    function status() {
      const e = ctx.env();
      if (!e) return { cls: "", text: "No environment yet", short: "none" };
      const busy = busyEnv();
      if (busy) return { cls: "warn", text: busy.label + "…", short: "changing" };
      if (!e.running) return { cls: "", text: "Stopped", short: "stopped" };
      const good = !E.health || st(e).health === 200;
      return { cls: good ? "ok" : "warn", text: `${shortName} ${good ? "running" : "starting"}`, short: good ? "running" : "starting" };
    }
    const hint = () => { const e = ctx.env(); return !e ? "" : `The ${M.name} stack runs in ${e.name}, with its own gateway and data stores.`; };
    const virtualInUse = (e) => (e ? SEAMS.filter((s) => (st(e).seams?.[s.k] || s.default) === "virtual").map((s) => s.title) : null);

    /* ---------- the stack panel at the top of the Overview page of the demo ---------- */
    function envPanel(slot) {
      if (!slot) return;
      const a = M.accounts;
      slot.hidden = false;
      slot.innerHTML = `
        <div class="panel-head">
          <div><div class="title-row"><h2>${esc(shortName)} stack</h2><span class="state" id="${id}-badge"></span></div>
          <p class="sub">${esc(E.about || "")}</p></div>
        </div>
        <dl class="facts" id="${id}-facts"></dl>
        <div class="links" id="${id}-links"></div>
        <p class="note" id="${id}-note"></p>
        ${a ? `<details class="accounts"><summary>${esc(a.title || "Demo accounts")}</summary>${a.note ? `<p class="sub">${esc(a.note)}</p>` : ""}
          <div class="tbl-wrap"><table class="tbl"><tbody>${(a.rows || []).map(([l, v]) => `<tr><td>${esc(l)}</td><td class="name">${esc(v)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}`;
    }
    function updateEnvPanel() {
      if (!$(`#${id}-badge`)) return;
      const e = ctx.env(), d = st(e), up = !!e && e.running > 0, busy = busyEnv(), ok = !E.health || d.health === 200;
      $(`#${id}-badge`).className = "state " + (busy ? "warn busy" : up && ok ? "ok" : up ? "warn" : "");
      $(`#${id}-badge`).textContent = busy ? "Changing…" : !e ? "No environment" : !up ? "Stopped" : ok ? "Running" : "Starting";
      const now = seamNow();
      const facts = e ? (E.health && up ? fact("API", d.health === 200 ? "Healthy" : "Not answering", d.health === 200 ? "ok" : "bad") : "")
        + SEAMS.map((s) => fact(s.title, esc(seamName(s.k, now[s.k])), now[s.k] === "virtual" ? "sv" : "")).join("")
        + (E.apiBase ? fact("Address", `localhost:${e.port}${esc(E.apiBase)}`) : "") : "";
      if ($(`#${id}-facts`).innerHTML !== facts) $(`#${id}-facts`).innerHTML = facts;
      const links = up ? (E.links || []).map((l) => `<a class="ext" href="http://localhost:${e.port}${esc(l.path)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join("")
        + (E.health ? `<a class="ext" href="http://localhost:${e.port}${esc(E.health)}" target="_blank" rel="noopener">API health</a>` : "") : "";
      if ($(`#${id}-links`).innerHTML !== links) $(`#${id}-links`).innerHTML = links;
      $(`#${id}-note`).textContent = busy ? `${busy.label} · ${busy.last || "starting…"}` : "";
    }

    /* ---------- seams and virtual services ---------- */
    const SW = ctx.switches({
      id: `${id}-switches`, seams: SEAMS, now: seamNow, busy: busyEnv,
      enabled: () => hooks.switchesWhy?.() || (!ctx.env() ? `Create an environment of ${M.name} first, on its Overview page.` : ""),
      apply: (d, lines) => act("demo.modes", { demo: id, env: ctx.envName(), seams: { ...seamNow(), ...d } },
        { confirm: [`Apply ${lines.length === 1 ? "this change" : "these changes"} to ${ctx.envName()}?`, `${lines.join(" ")} Only the parts that change restart.`, "Apply"] }),
    });
    /** Its virtual services in BlazeMeter, by group, with Start, Stop and Reset. */
    function vsTable() {
      const vs = M.virtualServices || [];
      if (!vs.length) return emptyPanel("Virtual services", "virtualServices", "BlazeMeter virtual service");
      const groups = [...new Set(vs.map((v) => v.group || "Virtual services"))];
      return `<section class="panel flush">
        <div class="toolbar"><div><h2>Its virtual services in BlazeMeter</h2><small data-kit-vsage></small></div><button class="btn sm" type="button" data-kit-vsrefresh>Refresh</button></div>
        <div class="tbl-wrap"><table class="tbl">
          <thead><tr><th>Virtual service</th><th>Stands in for</th><th>Status</th><th><span class="sr">Actions</span></th></tr></thead>
          <tbody>${groups.map((g) => (groups.length > 1 ? `<tr class="grp"><td colspan="4">${esc(g)}</td></tr>` : "") + vs.filter((v) => (v.group || "Virtual services") === g).map((v) => `
            <tr data-kit-vs="${esc(v.key)}"><td class="name">${esc(v.name)}${v.hasUrl === false ? `<br><small class="for">No URL in the secrets file of ${esc(M.name)}</small>` : ""}</td>
            <td class="for">${esc(v.for || "")}${v.contract ? `<br><small>contract <span class="mono">${esc(v.contract.split("/").pop())}</span></small>` : ""}</td>
            <td><span class="state" data-kit-vsst></span></td>
            <td class="acts"><button class="btn sm" type="button" data-kit-vsop="start">Start</button><button class="btn sm" type="button" data-kit-vsop="stop">Stop</button><button class="btn sm" type="button" data-kit-vsop="reset">Reset</button></td></tr>`).join("")).join("")}</tbody>
        </table></div></section>`;
    }
    const emptyPanel = (title, field, what) => `<section class="panel"><div><h2>${esc(title)}</h2><p class="sub">${esc(M.name)} has no ${esc(what)} yet. Add <code>${esc(field)}</code> to its demo.json (AGENTS.md of demo-control explains each field).</p></div></section>`;
    const vsRows = vsTable; // the name of the last versions

    /* ---------- tests ---------- */
    function row(kind, t, btn) {
      const opts = (t.params || []).map((p) => `<select data-kit-param="${esc(p.key)}" aria-label="${esc(p.label)}">${(p.options || []).map((o) => typeof o === "object" ? `<option value="${esc(o.value)}">${esc(o.label || o.value)}</option>` : `<option>${esc(o)}</option>`).join("")}</select>`).join("");
      return `<div class="trow" data-kit-${kind}="${esc(t.key)}"><div><b data-kit-title>${esc(t.title.replace("{env}", ctx.envName()))}</b><span class="desc">${esc(t.desc || "")}</span>${opts ? `<div class="opts">${opts}</div>` : ""}<span class="why" hidden></span><div class="tlinks" data-kit-tl></div></div>
        <div class="t-side"><button class="last" type="button" hidden></button><button class="btn sm${kind === "reset" ? " primary" : ""}" type="button" data-kit-go data-label="${esc(btn)}">${esc(btn)}</button></div></div>`;
    }
    const testRows = (g) => tests().filter((t) => !g || groupOf(t) === g).map((t) => row("test", t, t.button || "Run")).join("");
    const resetRows = () => (M.resets || []).map((t) => row("reset", t, t.button || t.title)).join("");
    const packRow = () => (M.environment?.packs || []).length ? `<div class="trow" data-kit-pack><div><b>Make a data pack</b><span class="desc">Fresh, linked records for one test case in ${esc(ctx.envName() || "the environment")}, made through the API of the stack (bin/env pack).</span>
        <div class="opts"><select data-kit-packtpl aria-label="Data pack template">${M.environment.packs.map((x) => `<option>${esc(x)}</option>`).join("")}</select></div><span class="why" hidden></span></div>
        <div class="t-side"><button class="last" type="button" hidden></button><button class="btn sm" type="button" data-kit-go data-label="Make">Make</button></div></div>` : "";
    const emptyRow = (g) => `<div class="trow"><div><b>Not set up</b><span class="desc">${esc(M.name)} has no ${esc(g.what)} yet. Add <code>${esc(g.field)}</code> to its demo.json (AGENTS.md of demo-control explains each field).</span></div><div class="t-side"></div></div>`;
    const bzmRows = () => testRows("blazemeter");
    const perfectoRow = () => testRows("perfecto");
    /** The links of a group, under its rows: the project, the app, the buckets. */
    function groupLinks(g) {
      if (g === "blazemeter" && M.blazemeter?.project) return ctx.extLink("BlazeMeter project", M.blazemeter.project);
      if (g === "perfecto" && U.perfecto) return ctx.extLink("Autonomous Testing", U.perfecto.autonomous) + ctx.extLink("Smart Reporting", U.perfecto.reporting) + ctx.extLink("Workflow", U.perfecto.workflow);
      return "";
    }
    /** The links of the last job of a row: its report in BlazeMeter, Perfecto or GitHub. */
    function jobLinks(j) {
      return (j?.links || []).filter((u) => !/trycloudflare/.test(u)).slice(-2).map((u) => ctx.extLink(
        /perfectomobile|autonomous-testing/.test(u) ? "Last Perfecto report" : /github\.com/.test(u) ? "Last workflow run" : /blazemeter/.test(u) ? "Last report" : "Last run", u)).join("");
    }
    /** The links on the row of a test: what it runs and its last result. */
    function rowLinks(t, params, last) {
      const R = ctx.reports() || {};
      if (t.std === "blazemeter") {
        const tid = params.test, bt = (M.blazemeter?.tests || []).find((x) => String(x.id) === String(tid)), r = R.bzm?.[String(tid)];
        return `<div class="tl-line">${ctx.extLink("Open the test", bt?.url)}${r ? `<span class="tl-item">${ctx.extLink("Last report", r.url)}${ctx.resChip(r)}</span>` : `<span class="tl-item"><span class="tres">no run yet</span></span>`}</div>`;
      }
      if (t.std === "apiMonitoring") {
        const b = M.apiMonitoring?.buckets || [], api = R.apimon || {};
        return b.map((x) => { const u = (U.apimon || []).find((y) => y.key === x.key) || { tests: {} };
          return `<div class="tl-line"><span class="tl-k">${esc(x.name)}</span>${ctx.extLink("Bucket", u.url)}${(x.tests || []).map((y) => `<span class="tl-item">${ctx.extLink(y.name, u.tests[String(y.id)])}${ctx.resChip(api[String(y.id)])}</span>`).join("")}</div>`; }).join("")
          + (b.some((x) => !x.run) ? `<small class="tl-note">${b.filter((x) => !x.run).map((x) => `“${esc(x.name)}”`).join(", ")} ${b.filter((x) => !x.run).length === 1 ? "runs" : "run"} on a schedule in BlazeMeter. Run starts only “${esc(b.find((x) => x.run)?.name || "")}”.</small>` : "");
      }
      if (t.type === "pipeline") return `<div class="tl-line">${ctx.extLink("Open the workflow", U.pipelines?.[t.key])}${jobLinks(last)}</div>`;
      const jl = jobLinks(last);
      return jl ? `<div class="tl-line">${jl}</div>` : "";
    }

    /** Wire every kit row under root. Call once after the rows are in the page. */
    function wire(root) {
      $$("[data-kit-vs]", root).forEach((r) => $$("[data-kit-vsop]", r).forEach((b) => b.addEventListener("click", () => {
        const k = r.dataset.kitVs, op = b.dataset.kitVsop;
        act("vs." + op, { vs: k }, op === "stop" ? { confirm: [`Stop ${vsName(k)}?`, "Everything that uses this virtual service gets errors until it runs again. Its state stays until the next reset.", "Stop"] }
          : op === "reset" ? { confirm: [`Reset ${vsName(k)}?`, "Its stored records go back to the baseline records. Records that tests made are lost.", "Reset"] } : {});
      })));
      const refresh = $("[data-kit-vsrefresh]", root); if (refresh) refresh.onclick = () => ctx.loadVS(true);
      for (const kind of ["test", "reset"]) {
        $$(`[data-kit-${kind}]`, root).forEach((r) => {
          const t = (kind === "test" ? M.tests : M.resets).find((x) => x.key === r.dataset[kind === "test" ? "kitTest" : "kitReset"]);
          const params = () => Object.fromEntries($$("[data-kit-param]", r).map((x) => [x.dataset.kitParam, x.value]));
          $("[data-kit-go]", r).addEventListener("click", () => {
            const p = params(), opt = chosen(t, p), text = [t.confirm, ...opt.map((o) => o.confirm || o.note)].filter(Boolean).join(" ");
            const label = `${t.label || t.title}${opt.length ? " · " + opt.map((o) => o.label).join(", ") : ""}`;
            act("demo." + kind, { demo: id, key: t.key, env: ctx.envName(), params: p }, text ? { confirm: [`${label.replace("{env}", ctx.envName())}?`, text, t.button || "Run"] } : {});
          });
          $$("[data-kit-param]", r).forEach((x) => x.addEventListener("change", () => update()));
        });
      }
      $$("[data-kit-pack]", root).forEach((r) => $("[data-kit-go]", r).addEventListener("click", () => act("env.pack", { demo: id, env: ctx.envName(), template: $("[data-kit-packtpl]", r).value })));
      $$(".trow .last", root).forEach((l) => l.addEventListener("click", (ev) => { if (ev.currentTarget.dataset.job) ctx.openJob(ev.currentTarget.dataset.job); }));
    }
    function setLast(r, running, last, why, b = $("[data-kit-go]", r)) {
      const w = $(".why", r); w.textContent = why; w.hidden = !why;
      b.disabled = !!why || !!running; b.textContent = running ? "Running…" : b.dataset.label;
      const l = $(".last", r); l.hidden = !last;
      if (last) { l.dataset.job = last.id; l.className = "last " + last.status; l.innerHTML = lastHtml(last); }
    }
    /** Update every kit row in the page. */
    function update() {
      SW.update();
      const vage = $("[data-kit-vsage]");
      if (vage) { const a = ctx.vsAge(); vage.textContent = ctx.vsError() || (a == null ? "Reading the status from BlazeMeter…" : `${ctx.vsRunning(id)} of ${(M.virtualServices || []).length} running · status read ${a < 5 ? "now" : a + " s ago"}`); }
      for (const r of $$("[data-kit-vs]")) {
        const k = r.dataset.kitVs, s = ctx.vs(k), vbusy = ctx.runningJob((j) => j.kind?.type === "vs" && j.kind?.node === (M.virtualServices || []).find((v) => v.key === k)?.node);
        const d = $("[data-kit-vsst]", r);
        d.className = "state " + (vbusy ? "warn busy" : s === "RUNNING" ? "sv" : "");
        d.textContent = vbusy ? "Working…" : s === "RUNNING" ? "Running" : s === "…" ? "…" : s === "NOT_DEPLOYED" ? "Not deployed" : s.charAt(0) + s.slice(1).toLowerCase();
        $$("[data-kit-vsop]", r).forEach((b) => { const op = b.dataset.kitVsop; b.hidden = s === "…" || s === "UNKNOWN" || (op === "start" ? s === "RUNNING" : s !== "RUNNING"); b.disabled = !!vbusy; });
      }
      for (const kind of ["test", "reset"]) {
        for (const r of $$(`[data-kit-${kind}]`)) {
          const t = (kind === "test" ? M.tests : M.resets).find((x) => x.key === r.dataset[kind === "test" ? "kitTest" : "kitReset"]);
          if (!t) continue;
          const mine = (j) => j.kind?.demo === id && j.kind?.key === t.key && (t.needs !== "env" || j.kind?.env === ctx.envName());
          const params = Object.fromEntries($$("[data-kit-param]", r).map((x) => [x.dataset.kitParam, x.value]));
          const last = ctx.jobs().find(mine);
          setLast(r, ctx.runningJob(mine), last, needWhy(t, params));
          const tl = $("[data-kit-tl]", r);
          if (tl) { const h = rowLinks(t, params, last); if (tl.dataset.h !== h) { tl.innerHTML = h; tl.dataset.h = h; } }
        }
      }
      for (const r of $$("[data-kit-pack]")) {
        const mine = (j) => j.kind?.demo === id && j.kind?.type === "pack" && j.kind?.env === ctx.envName();
        setLast(r, ctx.runningJob(mine), ctx.jobs().find(mine), envWhy());
      }
      if ($("[data-kit-tl]") && Date.now() - ctx.reportsAt() > 120000 && (M.blazemeter || M.apiMonitoring)) ctx.loadReports();
    }

    /** The Tests, Services and Isolated services pages. extra (all optional): data (html at the top of Test data),
     *  tests (html after the sections), vsLead (the lead of Services), parts (the html of Isolated services). */
    function buildPages(extra = {}) {
      SW.reset();
      $("#b-tests").innerHTML = GROUPS.map((g) => {
        const rows = g.k === "data" ? (extra.data || "") + packRow() + resetRows() + testRows("data") : testRows(g.k);
        const gl = groupLinks(g.k);
        return `<section class="panel flush tgroup" data-kit-group="${g.k}"><div class="tgroup-head" style="--c:${g.c}"><i></i><h2>${esc(g.title)}</h2></div>
          ${rows || emptyRow(g)}${gl ? `<div class="trow"><div class="tlinks"><div class="tl-line"><span class="tl-k">Links</span>${gl}</div></div><div class="t-side"></div></div>` : ""}</section>`;
      }).join("") + (extra.tests || "");
      $("#b-virtual-services").innerHTML = `<div class="sw-head"><h2>Parts of the stack: local or virtual</h2><p class="sub">${esc(extra.vsLead || "One card for each part that a BlazeMeter virtual service can replace. Choose the local service or the virtual service, then select Apply.")}</p></div>
        ${hooks.switchesHtml?.() || (SEAMS.length ? SW.html() : emptyPanel("Parts of the stack", "env.seams", "part that a virtual service can replace"))}
        ${vsTable()}
        <p class="note">A running virtual service uses the BlazeMeter Service Virtualization allowance. Stop it when nothing uses it.</p>`;
      SW.wire();
      $("#b-parts").innerHTML = extra.parts || emptyPanel(`No isolated service for ${M.name}`, "environment.parts", "service that starts alone, with virtual services for what it calls");
      $("#tests-lead").textContent = hooks.lead?.() || `Run a ${M.name} test against ${ctx.envName() || "its environment"}. A test that uses devices, engines or the pipeline asks first.`;
      wire($("#b-tests")); wire($("#b-virtual-services"));
      if (M.blazemeter || M.apiMonitoring) ctx.loadReports();
      update();
    }

    return { st, seamNow, lastHtml, envWhy, needWhy, status, hint, virtualInUse, envPanel, updateEnvPanel, SW, vsRows, vsTable, testRows, resetRows, bzmRows, perfectoRow, packRow, wire, update, buildPages, GROUPS };
  };
})();
