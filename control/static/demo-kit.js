/* Demo Control: the generic admin panels of a demo with a manifest (demo.json, see control/demo_manifests.py).
   A demo module calls window.DemoKit(ctx, manifest) and gets the panels that every demo has, drawn from the manifest:
   - envPanel: on or off in the selected environment, the health of its API, its seams, its demo accounts,
   - switches: one card for each seam (Real or Virtual), applied with the action demo.modes,
   - vsRows: its virtual services with Start and Stop,
   - testRows / resetRows: its tests and resets (actions demo.test, demo.reset), with the reason a row cannot run,
   - perfectoRow: the links to its Perfecto suites (manifest perfecto.suites: [{name, id?}]).
   A module adds only what is special to its demo. */
(function () {
  "use strict";

  window.DemoKit = function (ctx, M) {
    const { $, $$, esc, act } = ctx;
    const id = M.id, E = M.env || {};
    const st = (e) => e?.demos?.[id] || {};
    const fact = (dt, dd, cls = "") => `<div><dt>${esc(dt)}</dt><dd class="${cls}">${dd}</dd></div>`;
    const busyEnv = () => ctx.runningJob((j) => j.kind?.env === ctx.envName() && j.kind?.type === "env");
    const SEAMS = (E.seams || []).map((s) => ({ ...s, k: s.key }));
    const seamNow = () => { const d = st(ctx.env()); return Object.fromEntries(SEAMS.map((s) => [s.k, d.seams?.[s.k] || s.default])); };
    const seamName = (k, v) => SEAMS.find((s) => s.k === k)?.opts.find((o) => o.v === v)?.name || v;
    const lastHtml = (j) => `<i></i>${j.status === "running" ? "Running · " + ctx.dur(j) : `${j.status[0].toUpperCase() + j.status.slice(1)} · ${ctx.ago(j.ended || j.started)} ago`}`;
    const vsName = (k) => (M.virtualServices || []).find((v) => v.key === k)?.name || k;

    /** Is the demo ready in the selected environment? "" when yes, else the reason. */
    function envWhy() {
      const e = ctx.env(), d = st(e);
      if (!e || !e.running) return "Start the environment first.";
      if (!d.on) return `Turn the ${M.name} stack on first, on its Stack page.`;
      if (E.health && d.health !== 200) return `Wait until the ${M.short || M.name} API is healthy.`;
      return "";
    }
    /** The reason a test or a reset cannot run now, or "". params: the values chosen on its row. */
    function needWhy(t, params = {}) {
      if (t.bzmKey && !ctx.tools().blazemeter) return "Needs the BlazeMeter key (api-key.json).";
      if (t.needs === "env") { const w = envWhy(); if (w) return w; }
      return ctx.vsGateWhy(t, params, t.needs === "env" ? st(ctx.env()).vs : []);
    }

    /* ---------- generic state for the shell ---------- */
    function status() {
      const e = ctx.env();
      if (!e) return { cls: "", text: "No state file yet", short: "not set up" };
      const busy = busyEnv();
      if (busy) return { cls: "warn", text: busy.label + "…", short: "changing" };
      if (!e.running) return { cls: "", text: "Stopped", short: "stopped" };
      const d = st(e);
      if (!d.on) return { cls: "", text: `Running · ${M.short || M.name} is off`, short: `${M.short || M.name} off` };
      const good = !E.health || d.health === 200;
      return { cls: good ? "ok" : "warn", text: `${M.short || M.name} ${good ? "running" : "starting"}`, short: good ? "running" : "starting" };
    }
    const hint = () => { const e = ctx.env(); return !e ? "" : st(e).on ? `The ${M.name} stack runs in ${e.name}, on the shared platform: the gateway and the data stores.` : `The ${M.name} stack is off in ${e.name}. Turn it on on its Stack page.`; };
    const virtualInUse = (e) => (st(e).on ? SEAMS.filter((s) => (st(e).seams?.[s.k] || s.default) === "virtual").map((s) => s.title) : null);

    /* ---------- the panel at the top of the Stack page of the demo ---------- */
    function envPanel(slot) {
      const n = ctx.envName();
      if (!slot) return;
      const a = M.accounts;
      slot.innerHTML = `
        <div class="panel-head">
          <div><div class="title-row"><h2>${esc(M.name)} stack in <span class="mono">${esc(n)}</span></h2><span class="state" id="${id}-badge"></span></div>
          <p class="sub">${esc(E.about || "")}</p></div>
          <div class="row"><button class="btn primary" id="${id}-on" type="button">Turn on</button><button class="btn" id="${id}-off" type="button">Turn off</button></div>
        </div>
        <dl class="facts" id="${id}-facts"></dl>
        <div class="links" id="${id}-links"></div>
        <p class="note" id="${id}-note"></p>
        ${a ? `<details class="accounts"><summary>${esc(a.title || "Demo accounts")}</summary>${a.note ? `<p class="sub">${esc(a.note)}</p>` : ""}
          <div class="tbl-wrap"><table class="tbl"><tbody>${(a.rows || []).map(([l, v]) => `<tr><td>${esc(l)}</td><td class="name">${esc(v)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}`;
      $(`#${id}-on`).onclick = () => act("demo.enable", { demo: id, env: n, on: true }, { confirm: [`Add ${M.name} to ${n}?`, E.onConfirm || "", "Turn on"] });
      $(`#${id}-off`).onclick = () => act("demo.enable", { demo: id, env: n, on: false }, { confirm: [`Remove ${M.name} from ${n}?`, E.offConfirm || "", "Turn off"] });
    }
    function updateEnvPanel() {
      if (!$(`#${id}-badge`)) return;
      const e = ctx.env(), d = st(e), on = !!d.on, up = !!e && e.running > 0, busy = busyEnv(), ok = !E.health || d.health === 200;
      $(`#${id}-badge`).className = "state " + (busy ? "warn busy" : on && ok ? "ok" : on ? "warn" : "");
      $(`#${id}-badge`).textContent = busy ? "Changing…" : !e ? "No environment" : !on ? "Off" : ok ? "On" : "Starting";
      const now = seamNow();
      $(`#${id}-facts`).innerHTML = e && on ? (E.health ? fact("API", d.health === 200 ? "Healthy" : "Not answering", d.health === 200 ? "ok" : "bad") : "")
        + SEAMS.map((s) => fact(s.title, esc(seamName(s.k, now[s.k])), now[s.k] === "virtual" ? "sv" : "")).join("")
        + (E.apiBase ? fact("Address", `localhost:${e.port}${esc(E.apiBase)}`) : "") : "";
      $(`#${id}-on`).hidden = on; $(`#${id}-off`).hidden = !on;
      $(`#${id}-on`).disabled = $(`#${id}-off`).disabled = !!busy || !e || !up;
      const links = on && up ? (E.links || []).map((l) => `<a class="ext" href="http://localhost:${e.port}${esc(l.path)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join("")
        + (E.health ? `<a class="ext" href="http://localhost:${e.port}${esc(E.health)}" target="_blank" rel="noopener">API health</a>` : "") : "";
      if ($(`#${id}-links`).innerHTML !== links) $(`#${id}-links`).innerHTML = links;
      $(`#${id}-note`).textContent = busy ? `${busy.label} · ${busy.last || "starting…"}` : !e ? "" : !up ? "Start the environment first." : on ? "" : `Off in this environment.`;
    }

    /* ---------- seams and virtual services ---------- */
    const SW = ctx.switches({
      id: `${id}-switches`, seams: SEAMS, now: seamNow, busy: busyEnv,
      enabled: () => (!ctx.env() ? "This environment is not set up yet." : !st(ctx.env()).on ? `The ${M.name} stack is off in this environment. Turn it on at the top of this page.` : ""),
      apply: (d, lines) => act("demo.modes", { demo: id, env: ctx.envName(), seams: { ...seamNow(), ...d } },
        { confirm: [`Apply ${lines.length === 1 ? "this change" : "these changes"} to ${ctx.envName()}?`, `${lines.join(" ")} Only the parts that change restart.`, "Apply"] }),
    });
    const vsRows = () => (M.virtualServices || []).map((v) => `
      <div class="trow" data-kit-vs="${v.key}"><div><b>${esc(v.name)}</b><span class="desc">${esc(v.for || "")}${v.contract ? ` · contract <span class="mono">${esc(v.contract.split("/").pop())}</span>` : ""}</span><span class="why" hidden></span></div>
        <div class="t-side"><span class="state" data-kit-vsst></span><button class="btn sm" type="button" data-kit-vsop="start">Start</button><button class="btn sm" type="button" data-kit-vsop="stop">Stop</button></div></div>`).join("");
    const testRows = () => (M.tests || []).map((t) => row("test", t, t.button || "Run")).join("");
    const resetRows = () => (M.resets || []).map((t) => row("reset", t, t.button || t.title)).join("");
    function row(kind, t, btn) {
      const opts = (t.params || []).map((p) => `<select data-kit-param="${esc(p.key)}" aria-label="${esc(p.label)}">${p.options.map((o) => typeof o === "object" ? `<option value="${esc(o.value)}">${esc(o.label || o.value)}</option>` : `<option>${esc(o)}</option>`).join("")}</select>`).join("");
      return `<div class="trow" data-kit-${kind}="${t.key}"><div><b data-kit-title>${esc(t.title.replace("{env}", ctx.envName()))}</b><span class="desc">${esc(t.desc || "")}</span>${opts ? `<div class="opts">${opts}</div>` : ""}<span class="why" hidden></span></div>
        <div class="t-side"><button class="last" type="button" hidden></button><button class="btn sm${kind === "reset" ? " primary" : ""}" type="button" data-kit-go data-label="${esc(btn)}">${esc(btn)}</button></div></div>`;
    }
    const bzmRows = () => (M.blazemeter?.tests || []).map((t) => `<div class="trow"><div><b>${esc(t.title || t.name)}</b><span class="desc">${esc(t.desc || "")}</span>
        <div class="tlinks" data-kit-bzm="${t.id}"></div><span class="why">${esc(t.why || "Start it in BlazeMeter. It uses BlazeMeter engine time.")}</span></div><div class="t-side"></div></div>`).join("");
    const perfectoRow = () => {
      const p = M.perfecto; if (!p) return "";
      return `<div class="trow"><div><b>${esc(p.title || "Perfecto")}</b><span class="desc">${esc(p.desc || "")}</span>
        <div class="tlinks"><div class="tl-line">${p.autonomous ? ctx.extLink("Autonomous Testing", p.autonomous) : ""}${(p.suites || []).map((x) => `<span class="tl-item">${esc(x.name)}${x.id ? ` <small class="muted">suite ${x.id}</small>` : ""}</span>`).join("")}${ctx.extLink("Smart Reporting", ctx.cat()?.reportLinks?.perfectoReporting)}</div></div>
        <span class="why">Start the suite in Autonomous Testing. It uses Perfecto browser or device time.</span></div><div class="t-side"></div></div>`;
    };
    /** Wire every kit row under root. Call once after the rows are in the page. */
    function wire(root) {
      $$("[data-kit-vs]", root).forEach((r) => $$("[data-kit-vsop]", r).forEach((b) => b.addEventListener("click", () => {
        const k = r.dataset.kitVs, op = b.dataset.kitVsop;
        act("vs." + op, { vs: k }, op === "stop" ? { confirm: [`Stop ${vsName(k)}?`, "Everything that uses this virtual service gets errors until it runs again. Its state stays until the next reset.", "Stop"] } : {});
      })));
      for (const kind of ["test", "reset"]) {
        $$(`[data-kit-${kind}]`, root).forEach((r) => {
          const t = (kind === "test" ? M.tests : M.resets).find((x) => x.key === r.dataset[kind === "test" ? "kitTest" : "kitReset"]);
          $("[data-kit-go]", r).addEventListener("click", () => act("demo." + kind, { demo: id, key: t.key, env: ctx.envName(), params: Object.fromEntries($$("[data-kit-param]", r).map((x) => [x.dataset.kitParam, x.value])) },
            t.confirm ? { confirm: [`${t.label || t.title}?`, t.confirm, t.title] } : {}));
          $(".last", r).addEventListener("click", (ev) => { if (ev.currentTarget.dataset.job) ctx.openJob(ev.currentTarget.dataset.job); });
        });
      }
    }
    /** Update every kit row in the page. */
    function update() {
      SW.update();
      for (const el of $$("[data-kit-bzm]")) {
        const t = (M.blazemeter?.tests || []).find((x) => String(x.id) === el.dataset.kitBzm), rep = ctx.reports()?.bzm?.[el.dataset.kitBzm];
        const html = `<div class="tl-line">${ctx.extLink("Open the test", t.url)}${rep ? `<span class="tl-item">${ctx.extLink("Last report", rep.url)}${ctx.resChip(rep)}</span>` : `<span class="tl-item"><span class="tres">no run yet</span></span>`}</div>`;
        if (el.innerHTML !== html) el.innerHTML = html;
      }
      for (const r of $$("[data-kit-vs]")) {
        const k = r.dataset.kitVs, s = ctx.vs(k), vbusy = ctx.runningJob((j) => j.kind?.type === "vs" && j.kind?.node === (M.virtualServices || []).find((v) => v.key === k)?.node);
        const d = $("[data-kit-vsst]", r);
        d.className = "state " + (vbusy ? "warn busy" : s === "RUNNING" ? "sv" : "");
        d.textContent = vbusy ? "Working…" : s === "RUNNING" ? "Running" : s === "…" ? "…" : s === "NOT_DEPLOYED" ? "Not deployed" : s.charAt(0) + s.slice(1).toLowerCase();
        $("[data-kit-vsop=start]", r).hidden = s === "RUNNING" || s === "…";
        $("[data-kit-vsop=stop]", r).hidden = s !== "RUNNING";
        $$("[data-kit-vsop]", r).forEach((b) => { b.disabled = !!vbusy; });
      }
      for (const kind of ["test", "reset"]) {
        for (const r of $$(`[data-kit-${kind}]`)) {
          const t = (kind === "test" ? M.tests : M.resets).find((x) => x.key === r.dataset[kind === "test" ? "kitTest" : "kitReset"]);
          const mine = (j) => j.kind?.demo === id && j.kind?.key === t.key && (t.needs !== "env" || j.kind?.env === ctx.envName());
          const params = Object.fromEntries($$("[data-kit-param]", r).map((x) => [x.dataset.kitParam, x.value]));
          const running = ctx.runningJob(mine), last = ctx.jobs().find(mine), why = needWhy(t, params);
          const w = $(".why", r); w.textContent = why; w.hidden = !why;
          const b = $("[data-kit-go]", r); b.disabled = !!why || !!running; b.textContent = running ? "Running…" : b.dataset.label;
          const l = $(".last", r); l.hidden = !last;
          if (last) { l.dataset.job = last.id; l.className = "last " + last.status; l.innerHTML = lastHtml(last); }
        }
      }
    }

    /** The default Run tests, Virtual services and One service alone pages. extra: html to add to each page. */
    function buildPages(extra = {}) {
      SW.reset();
      const n = ctx.envName();
      $("#b-tests").innerHTML = `
        ${M.tests?.length ? `<section class="panel flush tgroup"><div class="tgroup-head" style="--c:var(--svc)"><i></i><h2>On this machine</h2></div>${testRows()}</section>` : ""}
        ${M.resets?.length || extra.data ? `<section class="panel flush tgroup"><div class="tgroup-head" style="--c:var(--td)"><i></i><h2>${esc(M.dataTitle || "Demo data")}</h2></div>${extra.data || ""}${resetRows()}</section>` : ""}
        ${M.blazemeter?.tests?.length ? `<section class="panel flush tgroup"><div class="tgroup-head" style="--c:var(--bzm)"><i></i><h2>BlazeMeter</h2></div>${bzmRows()}</section>` : ""}
        ${M.perfecto ? `<section class="panel flush tgroup"><div class="tgroup-head" style="--c:var(--perf)"><i></i><h2>Perfecto</h2></div>${perfectoRow()}</section>` : ""}
        ${extra.tests || ""}`;
      $("#b-virtual-services").innerHTML = `<div class="sw-head"><h2>Parts of the stack: local or virtual</h2><p class="sub">${esc(extra.vsLead || "One card for each part that a BlazeMeter virtual service can replace. Choose the local service or the virtual service, then select Apply.")}</p></div>
        ${SW.html()}
        ${M.virtualServices?.length ? `<section class="panel flush tgroup"><div class="tgroup-head" style="--c:var(--sv)"><i></i><h2>Its virtual services in BlazeMeter</h2></div>${vsRows()}</section>` : ""}
        <p class="note">A running virtual service uses the BlazeMeter Service Virtualization allowance. Stop it when nothing uses it.</p>`;
      SW.wire();
      $("#b-parts").innerHTML = extra.parts || `<section class="panel"><div><h2>Not available for ${esc(M.name)}</h2><p class="sub">This demo has no service that starts alone yet.</p></div></section>`;
      $("#tests-lead").textContent = `Run a ${M.name} test. A test that uses devices, engines or the pipeline asks first.`;
      wire($("#b-tests")); wire($("#b-virtual-services"));
      if (M.blazemeter) ctx.loadReports();
    }

    return { st, seamNow, lastHtml, envWhy, needWhy, status, hint, virtualInUse, envPanel, updateEnvPanel, SW, vsRows, testRows, resetRows, bzmRows, perfectoRow, wire, update, buildPages };
  };
})();
