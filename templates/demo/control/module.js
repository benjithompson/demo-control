/* __NAME__ in Demo Control: the live diagram and the Show texts of the __NAME__ demo.
   Owner: the __NAME__ demo. Demo Control loads this file from ../demo.json (control.scripts). Every admin page (the
   stack, Services, Tests, Isolated services) comes from the manifest through window.DemoKit, the same as for every
   demo. This module paints control/map.js and adds only what is special to this demo.
   window.DEMO_PLUGINS["__ID__"](ctx) -> { paint, SHOWS, SHOW, ANIM, INFO, ticker, status, hint, virtualInUse,
                                          buildAdmin, updateAdmin, buildEnvPanel, updateEnvPanel } */
(function () {
  "use strict";

  window.DEMO_PLUGINS = window.DEMO_PLUGINS || {};
  window.DEMO_PLUGINS["__ID__"] = function (ctx) {
    const { map, sleep } = ctx;
    const M = ctx.manifest;
    const kit = window.DemoKit(ctx, M);
    const OV = () => map.view() === "layers";
    const word = { ok: "running", warn: "starting", err: "unhealthy", off: "stopped" };

    /* ---------- the diagram ---------- */
    function paint() {
      const e = ctx.env(), d = kit.st(e), virt = (d.seams?.api || "services") === "virtual";
      const g = ctx.cs(e, "gateway"), a = ctx.cs(e, "__ID__-api");
      map.setNode("gw", g, e ? `localhost:${e.port} · ${word[g]}` : "No environment");
      map.setNode("o-gw", g, e ? `localhost:${e.port} · ${word[g]}` : "No environment");
      map.setNode("api", virt ? "idle" : a, virt ? "The virtual API answers in its place" : word[a]);
      map.setNode("o-svc", virt ? "idle" : a, virt ? "The virtual API answers in its place" : word[a]);
      map.setNode("pvs", virt ? "sv" : "idle", virt ? "Answers /__ID__/api" : "Not in use", { virtual: virt });
      map.setNode("o-vs", virt ? "sv" : "idle", virt ? "Answers /__ID__/api" : "Not in use", { virtual: virt });
      map.setNode("perfecto", "idle", M.perfecto?.suites?.[0]?.name || "No suite yet");
      map.setNode("perf", "idle", M.perfecto?.suites?.[0]?.name || "No suite yet");
      map.setNode("sv", virt ? "sv" : "idle", virt ? "In use" : "Not in use");
      map.setShown("pvs", virt); map.setShown("gw-pvs", virt);
      map.setUse("api", !virt, "The gateway sends /__ID__/api to the virtual service.");
    }

    /* ---------- Show texts and animations ---------- */
    const SHOWS = {
      perf: { label: "Perfecto", text: "Perfecto · Plain-language AI tests run the clients of __NAME__ on real devices and browsers.",
        arch: ["perfecto", "gw"], layers: ["perf", "lane-front"] },
      sv: { label: "Service Virtualization", text: "BlazeMeter Service Virtualization · A virtual service answers in place of __ID__-api on the API seam.",
        arch: ["seam-api", "pvs"], layers: ["sv", "o-vs", "lane-deps"] },
    };
    const INFO = {
      perfecto: "Perfecto · it tests the clients of __NAME__ from outside: AI scenarios on real devices and browsers.",
      gw: "API gateway (nginx) · the only way in: /__ID__/api.",
      pvs: "The virtual API · a BlazeMeter virtual service on the API seam. It answers when the API part is Virtual.",
      api: "__ID__-api · the API of __NAME__.",
      "o-gw": "API gateway · the only way in.", "o-svc": "__ID__-api · the API of __NAME__.", "o-vs": "The virtual API · BlazeMeter SV.",
      perf: SHOWS.perf.text, sv: SHOWS.sv.text,
    };
    const ANIM = {
      env: async (tk) => { for (const id of OV() ? ["o-svc", "o-gw"] : ["api", "gw"]) { if (!map.running(tk)) return; map.pulse(id); await sleep(300); } },
      api: async (tk) => { await map.chain(tk, OV() ? ["ogw-osvc", { e: "ogw-osvc", rev: true, c: "ok" }] : ["gw-api", { e: "gw-api", rev: true, c: "ok" }]); },
      perfecto: async (tk) => { if (!OV()) await map.chain(tk, [{ e: "perf-gw", c: "perf" }, { e: "perf-gw", rev: true, c: "ok" }]); else map.pulse("perf"); await sleep(600); },
      vs: async () => { map.pulse(OV() ? "sv" : "pvs"); await sleep(900); },
    };
    const SHOW = {
      perf: async (tk) => { for (let i = 0; i < 2 && map.running(tk); i++) await ANIM.perfecto(tk); },
      sv: async (tk) => { for (let i = 0; i < 2 && map.running(tk); i++) await ANIM.vs(tk); },
    };
    function ticker() {
      const e = ctx.env(), v = kit.virtualInUse(e) || [];
      return e ? `${e.name} is ${kit.status().short} · ${v.length ? "virtual services: " + v.join(", ") : "no virtual services"}. Select a part to learn what it is.` : "No environment yet.";
    }

    /* ---------- admin: every page comes from the manifest (DemoKit) ---------- */
    return { paint, SHOWS, SHOW, ANIM, INFO, ticker, status: kit.status, hint: kit.hint, virtualInUse: kit.virtualInUse,
      buildAdmin: () => kit.buildPages(), updateAdmin: () => kit.update(), buildEnvPanel: kit.envPanel, updateEnvPanel: kit.updateEnvPanel };
  };
})();
