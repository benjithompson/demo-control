/* The live system map engine of Demo Control. Each demo draws its own diagram (drivelink-map.js,
   arcwell-map.js) with the builders group, lane, node, edge and chips. Two views on one SVG:
   - "arch": an architecture diagram. Clients on the left, the DriveLink platform in the middle (gateway, services,
     data), the dependencies that DriveLink does not control on the right. Every link is a straight or right-angled line.
   - "layers": one lane for each owner, top to bottom, with one Perforce product card in line with the lane where it
     removes a blocker.
   Elements of one view only have the class "a" or "l"; the class v-arch or v-layers on the SVG hides the other view.
   The architecture view has two levels of detail (setSummary):
   - detailed: every service, virtual service and partner, and the gateway routes.
   - high level: one card for each component. meta.summary.of maps each detailed part to the card that holds it.
     The high-level cards (class "sum-only") take their state from the parts that they hold. A line between two
     detailed parts (class "detail-only") is drawn on the high-level line between their cards, so the same
     travel(), pulse() and focus() calls work at both levels.
   window.DemoMap.create(svg, draw) -> { N, E, G, meta, setView, view, setSummary, summary, setNode, setUse, setShown, collapse, unusedWhy, focus,
                                         travel, chain, pulse, start, stop, running, stopAll, reduced } */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const el = (tag, attrs = {}, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };
  const W = 1020, H = 520;

  function create(svg, draw) {
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const defs = el("defs");
    const mid = "arw-" + (svg.id || "map");
    const mk = el("marker", { id: mid, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto", markerUnits: "userSpaceOnUse" });
    mk.append(el("path", { d: "M0,0 L10,5 L0,10 z", class: "arw" }));
    defs.append(mk);
    svg.append(defs);
    const L = {};
    for (const k of ["groups", "edges", "nodes", "packets"]) { L[k] = el("g", { class: "L-" + k }); svg.append(L[k]); }
    const N = {}, E = {}, G = {};
    const fits = [];
    let view = "arch";

    /* ---------- groups and lanes ---------- */
    function group(id, v, x, y, w, h, label, o = {}) {
      const g = el("g", { class: `grp ${o.cls || ""} ${v}`, id: "g-" + id });
      g.append(el("rect", { x, y, width: w, height: h, rx: 14, class: "gb" }));
      const t = el("text", { x: x + 14, y: y + 21, class: "t-grp" }, label);
      g.append(t);
      if (o.tab) {
        const tw = o.tab.length * 6.6 + 20;
        const tx = x + w - tw - 12;
        const tab = el("g", { class: "tab " + o.tab_cls });
        tab.append(el("rect", { x: tx, y: y - 10, width: tw, height: 20, rx: 10 }));
        tab.append(el("text", { x: tx + tw / 2, y: y + 3.5, "text-anchor": "middle" }, o.tab));
        g.append(tab);
      }
      L.groups.append(g);
      G[id] = { g, x, y, w, h, view: v };
    }
    function lane(k, l) {
      const g = el("g", { class: "lane l", id: "lane-" + k });
      g.append(el("rect", { x: 16, y: l.y, width: 744, height: l.h, rx: 12, class: "gb" }));
      const t1 = el("text", { x: 32, y: l.y + l.h / 2 - 3, class: "t-lane" }, l.title);
      const t2 = el("text", { x: 32, y: l.y + l.h / 2 + 14, class: "t-lane-sub" }, l.sub);
      g.append(t1, t2);
      fits.push([t2, 168]);
      L.groups.append(g);
      G["lane-" + k] = { g, x: 16, y: l.y, w: 744, h: l.h };
    }

    /* ---------- nodes ---------- */
    // kind: "card" (tag, title, sub), "row" (one line: dot, name, team), "chip" (tag, mono title), "prod" (product card)
    function node(id, v, kind, x, y, w, h, o = {}) {
      const g = el("g", { class: `node k-${kind} ${o.cls || ""} ${v}`, id: "n-" + id, tabindex: "0", role: "button", "data-node": id });
      const tip = el("title", {}, o.title);
      g.append(tip);
      g.append(el("rect", { x, y, width: w, height: h, rx: kind === "row" ? 8 : 10, class: "nb" }));
      const n = { g, x, y, w, h, tip, view: v, kind, title: o.title, tag: o.tag || "", sub: o.sub || "", lines: o.lines || [] };
      if (kind === "row") {
        g.append(el("circle", { cx: x + 15, cy: y + h / 2, r: 4.5, class: "sdot" }));
        n.t = el("text", { x: x + 28, y: y + h / 2 + 4.5, class: "t-mono" }, o.title);
        n.tagEl = el("text", { x: x + w - 12, y: y + h / 2 + 4, class: "t-team", "text-anchor": "end" }, o.tag);
        g.append(n.t, n.tagEl);
        fits.push([n.t, w - 150]);
      } else if (o.center) {
        // Centered card (high-level view): the tag, the title and the sub are one block, centered in both directions.
        const rows = [o.tag && ["t-tag", 11, "tagEl", o.tag, w - 44], [o.big ? "t-big" : "t-title", o.big ? 21 : 18, "t", o.title, w - 24],
          o.sub != null && ["t-sub", 14, "subEl", o.sub, w - 28]].filter(Boolean);
        const gap = 3, total = rows.reduce((a, r) => a + r[1], 0) + gap * (rows.length - 1);
        let top = y + (h - total) / 2;
        for (const [cls, size, key, text, room] of rows) {
          n[key] = el("text", { x: x + w / 2, y: top + size / 2, class: cls, "text-anchor": "middle", "dominant-baseline": "central" }, text);
          g.append(n[key]); fits.push([n[key], room]);
          top += size + gap;
        }
        g.append(el("circle", { cx: x + w - 13, cy: y + 13, r: 4, class: "sdot" }));
      } else {
        let ty = y + (o.compact ? 12 : 18);
        if (kind === "prod") ty = y + Math.max(20, h / 2 - 16);
        if (o.oneLine) ty = y + h / 2 + 5;
        if (!o.oneLine) {
          n.tagEl = el("text", { x: x + 14, y: ty, class: "t-tag" }, o.tag || "");
          g.append(n.tagEl);
          fits.push([n.tagEl, w - 44]);
        }
        const titleY = o.oneLine ? ty : ty + (kind === "chip" ? (o.compact ? 14 : 17) : kind === "prod" ? 21 : 19);
        n.t = el("text", { x: x + 14, y: titleY, class: kind === "chip" ? "t-mono" : kind === "prod" ? "t-prod" : o.big ? "t-big" : "t-title" }, o.title);
        g.append(n.t);
        fits.push([n.t, (o.liveRight ? w - 240 : w - 36)]);
        if (o.sub != null && kind !== "chip") {
          n.subEl = el("text", { x: x + 14, y: titleY + (kind === "prod" ? 19 : 16), class: "t-sub" + (o.subCls ? " " + o.subCls : "") }, o.sub);
          g.append(n.subEl);
          fits.push([n.subEl, w - 26]);
        }
        n.lineEls = (o.lines || []).map((s, i) => {
          const ln = el("text", { x: x + 14, y: y + (o.linesAt || 90) + i * 17, class: "t-route" }, s);
          g.append(ln); fits.push([ln, w - 24]); return ln;
        });
        if (o.liveRight) {
          n.liveEl = el("text", { x: x + w - 30, y: titleY, class: "t-live", "text-anchor": "end" }, "");
          g.append(n.liveEl);
        }
        g.append(el("circle", { cx: x + w - 15, cy: y + 15, r: 4.5, class: "sdot" }));
      }
      L.nodes.append(g);
      N[id] = n;
      return n;
    }

    /* ---------- edges ---------- */
    function edge(id, v, from, to, d, cls = "") {
      const g = el("g", { class: `edge ${cls} ${v}`, id: "e-" + id });
      const p = el("path", { d, "marker-end": cls.includes("noarrow") ? null : `url(#${mid})` });
      g.append(p);
      L.edges.append(g);
      E[id] = { g, p, from, to, view: v, d };
    }

    /* ---------- the demo draws its diagram with these builders ---------- */
    const chipSets = [];
    /** Team chips inside a node, placed by measured text width so that they never overflow the box. */
    function chips(nodeId, labels, x, y) {
      const set = labels.map((c) => {
        const cg = el("g", { class: "chipg" });
        const r = el("rect", { x, y, width: 40, height: 20, rx: 10 });
        const tx = el("text", { x: x + 9, y: y + 13.5 }, c);
        cg.append(r, tx);
        N[nodeId].g.append(cg);
        return [r, tx];
      });
      chipSets.push([x, set]);
    }
    /** A color key (high-level view): one swatch and one label for each tone, laid out by measured text width. */
    const legends = [];
    function legend(id, v, x, y, items, cls = "") {
      const g = el("g", { class: `legend ${cls} ${v}`, id: "lg-" + id });
      const set = items.map(([label, tone]) => {
        const sw = el("rect", { x, y: y - 6, width: 12, height: 12, rx: 3, class: "sw " + tone });
        const tx = el("text", { x: x + 18, y, class: "t-legend", "dominant-baseline": "central" }, label);
        g.append(sw, tx); return [sw, tx];
      });
      L.groups.append(g);
      legends.push([x, set]);
    }
    function layoutChips() {
      for (const [x0, set] of legends) {
        let cx = x0;
        for (const [sw, tx] of set) {
          let w = 0;
          try { w = tx.getComputedTextLength(); } catch (e) { /* hidden */ }
          if (!w) break;
          sw.setAttribute("x", cx); tx.setAttribute("x", cx + 18);
          cx += 18 + w + 22;
        }
      }
      for (const [x0, set] of chipSets) {
        let cx = x0;
        for (const [r, tx] of set) {
          let w = 0;
          try { w = tx.getComputedTextLength(); } catch (e) { /* hidden */ }
          if (!w) break;
          r.setAttribute("x", cx); r.setAttribute("width", w + 16); tx.setAttribute("x", cx + 8);
          cx += w + 16 + 5;
        }
      }
    }
    const meta = draw({ group, lane, node, edge, chips, legend, N, E, G }) || {};

    /* ---------- the high-level architecture view ---------- */
    const SM = meta.summary || { of: {}, live: {} };
    const sOf = (id) => SM.of[id] || id;
    const SUMS = {};    // high-level card -> the detailed parts that it holds
    const sumIx = {};   // "from>to" of a high-level line -> its id
    for (const [d, s] of Object.entries(SM.of)) { (SUMS[s] = SUMS[s] || []).push(d); (N[d] || G[d])?.g.classList.add("detail-only"); }
    for (const [id, e] of Object.entries(E)) {
      if (e.g.classList.contains("sum-only")) sumIx[e.from + ">" + e.to] = id;
      else if (e.view === "a" && (SM.of[e.from] || SM.of[e.to])) e.g.classList.add("detail-only");
    }
    /** The high-level line that a detailed line is drawn on (none: it is inside one card). */
    const sumEdge = (e) => sumIx[sOf(e.from) + ">" + sOf(e.to)];
    let summary = false, syncQ = false, inSync = false;
    function queueSync() { if (inSync || syncQ || !Object.keys(SUMS).length) return; syncQ = true; queueMicrotask(() => { syncQ = false; sync(); }); }
    const has = (g, c) => g.classList.contains(c);
    /** Paint each high-level card and line from the parts that it holds. */
    function sync() {
      inSync = true;
      try {
        for (const [sid, ids] of Object.entries(SUMS)) {
          if (G[sid]) {
            // A high-level group: grey, gone or pink (BlazeMeter SV answers) as the groups that it replaces.
            const gs = ids.map((id) => G[id]).filter(Boolean), g = G[sid].g;
            for (const c of ["g-sv", "no-tab"]) g.classList.toggle(c, gs.some((x) => has(x.g, c)));
            for (const c of ["gone", "unused"]) g.classList.toggle(c, gs.length > 0 && gs.every((x) => has(x.g, c)));
            continue;
          }
          const n = N[sid]; if (!n) continue;
          const ms = ids.map((id) => N[id] && { id, n: N[id], st: (STATES.find((c) => has(N[id].g, c)) || "").slice(3), live: N[id].live || "",
            used: !has(N[id].g, "unused"), shown: !has(N[id].g, "seam-off"), gone: has(N[id].g, "gone"), virtual: has(N[id].g, "virtual"), sim: has(N[id].g, "sim") }).filter(Boolean);
          if (!ms.length) continue;
          const act = ms.filter((m) => m.used && m.shown && !m.gone), pool = act.length ? act : ms, sts = pool.map((m) => m.st);
          const st = sts.includes("err") ? "err" : sts.includes("warn") ? "warn" : sts.every((x) => x === sts[0]) ? sts[0] : sts.includes("off") ? "warn" : sts.includes("ok") ? "ok" : sts[0];
          // live(ms, act, N) can also return: st (state), used, hidden (not drawn).
          const L = (SM.live?.[sid] || (() => ({})))(ms, act, N) || {};
          setNode(sid, L.st || st, L.live != null ? L.live : (pool[0]?.live || ""), { sub: L.sub, title: L.title, tag: L.tag, virtual: act.some((m) => m.virtual), gone: ms.every((m) => m.gone) });
          n.g.classList.toggle("sim", act.length ? act.every((m) => m.sim) : ms.some((m) => m.sim));
          n.g.classList.toggle("seam-off", !ms.some((m) => m.shown) || !!L.hidden);
          const unused = L.used != null ? !L.used : ms.every((m) => !m.used);
          n.g.classList.toggle("unused", unused);
          n.why = unused ? (ms.map((m) => m.n.why).find(Boolean) || "") : "";
        }
        const mem = {};
        for (const e of Object.values(E)) if (has(e.g, "detail-only")) { const s = sumEdge(e); if (s) (mem[s] = mem[s] || []).push(e); }
        for (const [id, ms] of Object.entries(mem)) {
          const g = E[id].g, used = ms.filter((m) => !has(m.g, "unused") && !has(m.g, "seam-off"));
          g.classList.toggle("unused", !ms.some((m) => !has(m.g, "unused")));
          g.classList.toggle("seam-off", !ms.some((m) => !has(m.g, "seam-off")));
          g.classList.toggle("virtual", used.some((m) => has(m.g, "virtual")));
        }
        // A high-level line to or from a card that is not drawn is not drawn either.
        for (const e of Object.values(E)) if (has(e.g, "sum-only")) {
          const end = (id) => N[id] && has(N[id].g, "sum-only") && has(N[id].g, "seam-off");
          if (end(e.from) || end(e.to)) e.g.classList.add("seam-off");
          else if (!mem[Object.keys(E).find((k) => E[k] === e)]) e.g.classList.remove("seam-off");
        }
        // meta.summary.bypass {a: b}: line b is drawn (with the state of line a) when line a is not drawn.
        for (const [a, b] of Object.entries(SM.bypass || {})) {
          const off = has(E[a].g, "seam-off");
          E[b].g.classList.toggle("seam-off", !off);
          E[b].g.classList.toggle("unused", has(E[a].g, "unused"));
        }
      } finally { inSync = false; }
    }

    /* ---------- text that must fit its box ---------- */
    function fitAll() {
      layoutChips();
      for (const [t, room] of fits) {
        t.removeAttribute("textLength"); t.removeAttribute("lengthAdjust");
        try { if (room > 0 && t.getComputedTextLength() > room) { t.setAttribute("textLength", room); t.setAttribute("lengthAdjust", "spacingAndGlyphs"); } } catch (e) { /* hidden */ }
      }
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAll);
    setTimeout(fitAll, 50);

    /* ---------- view ---------- */
    function setView(v) {
      view = v === "layers" ? "layers" : "arch";
      // The architecture view can be wider than the layers view (meta.archW).
      // meta.archX0 < 0: a column left of x = 0 (Perfecto, which tests the clients from outside).
      const x0 = view === "arch" ? meta.archX0 || 0 : 0;
      svg.setAttribute("viewBox", `${x0} 0 ${view === "arch" ? archWidth() - x0 : W} ${H}`);
      svg.classList.toggle("v-arch", view === "arch");
      svg.classList.toggle("v-layers", view === "layers");
      L.packets.replaceChildren();
      setTimeout(fitAll, 30);
    }
    /** High level (true) or detailed (false). Only the architecture view has the two levels. */
    function setSummary(on) {
      summary = !!on;
      svg.classList.toggle("sum", summary);
      L.packets.replaceChildren();
      sync();
      setTimeout(fitAll, 30);
    }

    /* ---------- live state ---------- */
    var STATES = ["st-ok", "st-warn", "st-off", "st-err", "st-sv", "st-idle"]; // var: sync() can run before this line
    function setNode(id, st, live, extra = {}) {
      const n = N[id]; if (!n) return;
      STATES.forEach((s) => n.g.classList.remove(s));
      if (st) n.g.classList.add("st-" + st);
      const title = extra.title != null ? extra.title : n.title;
      if (n.t && n.t.textContent !== title) { n.t.textContent = title; setTimeout(fitAll, 0); }
      if (n.tagEl && extra.tag != null && n.tagEl.textContent !== extra.tag) n.tagEl.textContent = extra.tag;
      else if (n.tagEl && extra.tag == null && n.tagEl.textContent !== n.tag) n.tagEl.textContent = n.tag;
      const sub = extra.sub != null ? extra.sub : n.sub;
      if (n.subEl && n.subEl.textContent !== sub) { n.subEl.textContent = sub; setTimeout(fitAll, 0); }
      (n.lineEls || []).forEach((ln, i) => { const s = extra.lines ? (extra.lines[i] || "") : n.lines[i]; if (ln.textContent !== s) { ln.textContent = s; setTimeout(fitAll, 0); } });
      if (n.liveEl && live != null && n.liveEl.textContent !== live) n.liveEl.textContent = live;
      n.live = live || "";
      n.tip.textContent = live ? `${title} · ${live}` : title;
      n.g.classList.toggle("virtual", !!extra.virtual);
      n.g.classList.toggle("gone", !!extra.gone);
      queueSync();
    }
    /** Mark a node, an edge or a group as not in use in the current routing (grey). why: the reason, for the info line. */
    function setUse(id, inUse, why = "") {
      const x = N[id] || E[id] || G[id]; if (!x) return;
      x.g.classList.toggle("unused", !inUse);
      x.why = inUse ? "" : why;
      queueSync();
    }
    /* ---------- collapse: close the gap of a seam that is not drawn ----------
       meta.cuts {key: {at, dx}}: in the architecture view, when the cut "key" is on, every part right of x = at moves
       left by dx, a group that spans x = at gets narrower, and the lines are redrawn to match. Two cuts: "api" (the API
       seam) and "deps" (the partner seam). */
    var cutsOn = {}; // var: setView() reads it before this line runs
    const CUTS = meta.cuts || {};
    const shiftOf = (x) => Object.entries(CUTS).reduce((a, [k, c]) => a + (cutsOn[k] && x >= c.at ? c.dx : 0), 0);
    const shiftPath = (d) => d.replace(/([MLH])\s*(-?[\d.]+)(,-?[\d.]+)?/g, (m, c, a, b) => `${c}${+a - shiftOf(+a)}${b || ""}`);
    function collapse(on, key = "api") {
      on = !!on && !!CUTS[key];
      if (!!cutsOn[key] === on) return;
      cutsOn[key] = on;
      for (const n of Object.values(N)) if (n.view === "a") { const dx = shiftOf(n.x); n.g.setAttribute("transform", dx ? `translate(${-dx},0)` : ""); }
      for (const gr of Object.values(G)) {
        if (gr.view !== "a") continue;
        const dx = shiftOf(gr.x);
        gr.g.setAttribute("transform", dx ? `translate(${-dx},0)` : "");
        gr.g.querySelector(".gb").setAttribute("width", gr.w - (shiftOf(gr.x + gr.w) - dx));
      }
      for (const e of Object.values(E)) if (e.view === "a") e.p.setAttribute("d", shiftPath(e.d));
      if (view === "arch") setView("arch");
    }
    function archWidth() { return (meta.archW || W) - Object.entries(CUTS).reduce((a, [k, c]) => a + (cutsOn[k] ? c.dx : 0), 0); }
    /** Redraw a line (the architecture view keeps the cuts). */
    function setPath(id, d) {
      const e = E[id]; if (!e || e.d === d) return;
      e.d = d; e.p.setAttribute("d", e.view === "a" ? shiftPath(d) : d);
      queueSync();
    }
    /** Move and resize a chip vertically (a virtual service that covers only the routes it answers). */
    function setBox(id, y, h) {
      const n = N[id]; if (!n || (n.y === y && n.h === h)) return;
      const dy = y - n.y; n.y = y; n.h = h;
      const r = n.g.querySelector(".nb"); r.setAttribute("y", y); r.setAttribute("height", h);
      for (const t of n.g.querySelectorAll("text, circle")) {
        const k = t.tagName === "circle" ? "cy" : "y";
        t.setAttribute(k, +t.getAttribute(k) + dy);
      }
    }
    /** Draw or hide a part (a seam that nothing uses is not drawn). */
    function setShown(id, on) { const x = N[id] || E[id] || G[id]; if (x) x.g.classList.toggle("seam-off", !on); queueSync(); }
    const unusedWhy = (id) => (N[id] || G[id])?.why || "";
    let focusTimer = null;
    /** Highlight nodes and groups, dim the rest, for ms milliseconds (0 = until the next call). */
    function focus(ids = [], ms = 0) {
      clearTimeout(focusTimer);
      ids = [...new Set([...ids, ...ids.map(sOf)])]; // a detailed part lights the high-level card that holds it
      Object.values(N).forEach((n) => n.g.classList.toggle("hl", ids.includes(n.g.dataset.node)));
      Object.entries(G).forEach(([k, g]) => g.g.classList.toggle("hl", ids.includes(k)));
      Object.values(E).forEach((e) => e.g.classList.toggle("hl", !e.g.classList.contains("unused") && ids.includes(e.from) && (ids.includes(e.to) || e.g.classList.contains("tool"))));
      svg.classList.toggle("focus", ids.length > 0);
      if (ms) focusTimer = setTimeout(() => focus(), ms);
    }

    /* ---------- motion ---------- */
    let alive = new Set();
    const tokenOk = (t) => alive.has(t);
    const shown = (e) => (e.view === "l") === (view === "layers");
    function pulse(id) {
      const n = N[summary ? sOf(id) : id]; if (!n) return;
      n.g.classList.remove("hit"); void n.g.getBBox(); n.g.classList.add("hit");
    }
    const color = (c) => ({ ok: "var(--ok)", bad: "var(--bad)", warn: "var(--warn)", sv: "var(--sv)", perf: "var(--perf)", bzm: "var(--bzm)", td: "var(--td)", bus: "var(--bus)" }[c] || "var(--hi)");
    function travel(id, o = {}) {
      let e = E[id]; if (!e) return Promise.resolve();
      if (summary && has(e.g, "detail-only")) {
        // High level: the packet goes along the line between the two cards; a line inside one card is not drawn.
        e = E[sumEdge(e)];
        const by = e && has(e.g, "seam-off") && SM.bypass?.[Object.keys(E).find((k) => E[k] === e)];
        if (by) e = E[by];
        if (!e || has(e.g, "seam-off")) return Promise.resolve();
      } else if (!summary && has(e.g, "sum-only")) return Promise.resolve();
      if (o.token != null && !tokenOk(o.token)) return Promise.resolve();
      if (!shown(e)) return new Promise((r) => setTimeout(r, 200));
      if (e.g.classList.contains("unused")) return Promise.resolve();
      // During a Show, every part that a request passes through lights up and stays lit.
      if (svg.classList.contains("focus")) { e.g.classList.add("hl"); for (const id of [e.from, e.to]) (N[id] || G[id])?.g.classList.add("hl"); }
      e.g.classList.add("on");
      const off = () => setTimeout(() => e.g.classList.remove("on"), 900);
      const target = o.rev ? e.from : e.to;
      const len = e.p.getTotalLength();
      const dur = (o.dur || Math.max(420, len * 2.4)) / (o.speed || 1);
      if (reduced || !len) { pulse(target); off(); return new Promise((r) => setTimeout(r, 250)); }
      const c = el("circle", { r: o.r || 5, class: "pk", style: `fill:${color(o.c)}` });
      L.packets.append(c);
      return new Promise((res) => {
        let t0 = null;
        function step(ts) {
          if ((o.token != null && !tokenOk(o.token)) || !c.isConnected) { c.remove(); off(); return res(); }
          if (t0 == null) t0 = ts;
          const k = Math.min(1, (ts - t0) / dur);
          const ez = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
          const pt = e.p.getPointAtLength((o.rev ? 1 - ez : ez) * len);
          c.setAttribute("cx", pt.x); c.setAttribute("cy", pt.y);
          if (k < 1) requestAnimationFrame(step);
          else { c.remove(); pulse(target); off(); res(); }
        }
        requestAnimationFrame(step);
      });
    }
    async function chain(token, steps, base = {}) {
      for (const s of steps) {
        if (!tokenOk(token)) return;
        if (typeof s === "function") { await s(); continue; }
        if (Array.isArray(s)) { await Promise.all(s.map((x) => (typeof x === "string" ? travel(x, { ...base, token }) : Array.isArray(x) ? chain(token, x, base) : travel(x.e, { ...base, ...x, token })))); continue; }
        if (typeof s === "string") await travel(s, { ...base, token });
        else await travel(s.e, { ...base, ...s, token });
      }
    }
    const start = (token) => alive.add(token);
    const stop = (token) => alive.delete(token);
    const running = (token) => alive.has(token);
    const stopAll = () => { alive = new Set(); L.packets.replaceChildren(); };
    return { N, E, G, meta, setView, view: () => view, setSummary, summary: () => summary, setNode, setUse, setShown, setPath, setBox, collapse, unusedWhy, focus, travel, chain, pulse, start, stop, running, stopAll, reduced, fitAll };
  }

  window.DemoMap = { create };
})();
