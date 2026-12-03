/* __NAME__: the diagram of the demo, drawn with the builders of Demo Control (demo-control: control/static/map.js).
   A starting point: replace the parts with the real parts of the demo. Keep the ids that control/module.js paints.
   Architecture view: Perfecto on the left (it tests the clients from outside), then the environment: its gateway, the
   API seam (where a BlazeMeter virtual service can answer) and the services.
   Layers view: one lane for each owner, with one Perforce product card in line with its lane. */
(function () {
  "use strict";
  const LANES = {
    front: { y: 16, h: 76, title: "CLIENTS", sub: "Apps and tests" },
    entry: { y: 100, h: 76, title: "THE WAY IN", sub: "The gateway" },
    svc: { y: 184, h: 92, title: "SERVICES", sub: "The API" },
    deps: { y: 284, h: 92, title: "VIRTUAL SERVICES", sub: "BlazeMeter SV" },
  };
  const SUMMARY = {
    bypass: {},
    of: { perfecto: "s-perf", platform: "s-plat", gw: "s-gw", pvs: "s-svc", "seam-api": "s-svc", api: "s-svc", services: "s-svc" },
    live: { "s-gw": (ms) => ({ live: ms[0]?.live || "" }), "s-svc": (ms) => ({ live: ms[0]?.live || "" }), "s-perf": (ms) => ({ live: ms[0]?.live || "" }) },
  };

  function draw({ group, lane, node, edge, legend }) {
    /* ======================= architecture view ======================= */
    node("perfecto", "a", "card", -152, 72, 136, 96, { tag: "PERFECTO", title: "AI tests", sub: "Real devices, browsers", cls: "prod perf", center: true });
    group("platform", "a", 16, 44, 700, 260, "__SHORT__ ENVIRONMENT", { cls: "g-platform" });
    node("gw", "a", "card", 32, 72, 150, 200, { tag: "NGINX", title: "API gateway", sub: "The way in", cls: "gw", lines: ["/__ID__/api → API"], linesAt: 108 });
    group("seam-api", "a", 196, 72, 164, 200, "API SEAM", { cls: "g-sv g-seam", tab: "BLAZEMETER SV", tab_cls: "sv" });
    node("pvs", "a", "chip", 204, 124, 148, 32, { tag: "BLAZEMETER SV · /__ID__/api", title: "virtual API", cls: "vsn seamvs", compact: true });
    group("services", "a", 374, 72, 324, 200, "SERVICES", { cls: "g-inner" });
    node("api", "a", "row", 388, 104, 296, 32, { tag: "__SHORT__", title: "__ID__-api", cls: "svc" });
    edge("perf-gw", "a", "perfecto", "gw", "M-16,120 H30", "tool perf");
    edge("gw-api", "a", "gw", "api", "M182,120 H386");
    edge("gw-pvs", "a", "gw", "pvs", "M182,140 H202", "vs");

    /* ============ architecture view, high level ============ */
    const C = (tone, more = "") => `sum-only tone ${tone} ${more}`.trim();
    group("s-plat", "a", 16, 72, 700, 220, "__SHORT__ ENVIRONMENT", { cls: "sum-only g-plat-sum" });
    node("s-perf", "a", "card", -152, 120, 136, 42, { tag: "PERFECTO", title: "AI tests", cls: C("tone-perf"), center: true });
    node("s-gw", "a", "card", 32, 120, 150, 140, { title: "API gateway", cls: C("tone-gw"), center: true });
    node("s-svc", "a", "card", 374, 120, 324, 140, { title: "__SHORT__ API", cls: C("tone-svc"), center: true, big: true });
    edge("s-perf-gw", "a", "s-perf", "s-gw", "M-16,141 H30", "sum-only tool perf");
    edge("s-gw-svc", "a", "s-gw", "s-svc", "M182,190 H372", "sum-only");
    legend("s-key", "a", -152, 320, [["Perfecto", "tone-perf"], ["Gateway", "tone-gw"], ["Services", "tone-svc"]], "sum-only");

    /* ======================= layers view ======================= */
    for (const [k, l] of Object.entries(LANES)) lane(k, l);
    node("o-gw", "l", "card", 212, 114, 532, 48, { tag: "THE WAY IN", title: "API gateway", cls: "gw", liveRight: true });
    node("o-svc", "l", "card", 212, 198, 532, 64, { tag: "1 SERVICE", title: "__ID__-api", cls: "svc", liveRight: true });
    node("o-vs", "l", "card", 212, 298, 532, 64, { tag: "BLAZEMETER SV", title: "The virtual API", sub: "Answers in place of __ID__-api", cls: "up" });
    node("perf", "l", "prod", 790, 16, 214, 76, { tag: "PERFECTO", title: "AI tests", sub: "→ Real devices and browsers", cls: "prod perf" });
    node("sv", "l", "prod", 790, 284, 214, 92, { tag: "BLAZEMETER SV", title: "A virtual API", sub: "→ The API seam", cls: "prod svp" });
    edge("ogw-osvc", "l", "o-gw", "o-svc", "M478,162 V196");
    edge("perf-l", "l", "perf", "lane-front", "M790,54 H762", "tool perf");
    edge("sv-l", "l", "sv", "lane-deps", "M790,330 H762", "tool svp");
    return { SERVICES: [["api", "__ID__-api", "__SHORT__"]], archW: 720, archX0: -168, cuts: {}, summary: SUMMARY };
  }
  window.DEMO_MAPS = window.DEMO_MAPS || {};
  window.DEMO_MAPS["__ID__"] = draw;
})();
