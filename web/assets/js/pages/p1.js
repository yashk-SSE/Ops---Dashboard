// HOTO -> Installation V3 (D-111): "How fast do HOTOs become installs, and where do they wait?"
//  1. Cluster table (All / BAU / Expansion): HOTOs MTD, installs MTD split by HOTO month (M0 / M1 / M2+, D-125), HOTO -> install P50 / P75 / P90,
//     not installed, stuck (global stuck rule), over 90 days.
//  2. Trend: M0 / M1 / M2 conversion by month, or HOTO -> install P50 / P90 by month / week / day.
//  3–7 (D-133, the Control Tower's "This month" tab): 3. installation vintage mix M0–M5+ (payment mode, MTD / entire month);
//     4. the same with State -> Cluster -> Payment mode and DISCOM work filters; 5. HOTOs per month, MTD vs full month, by payment mode;
//     6. M0 / M1 / M2 MTD by state or cluster, this month vs last; 7. DISCOM work impact on M0 / M1. 5–7 follow block 4's filters.
//  8. HOTO-day skew (Prasanna's TAT brief): share of HOTOs installed in the same month, by HOTO day of month.
//  9. Cluster x lane TAT with the network's best per lane (the brief's "art of the possible").
// 10. Cluster x stage (Pre-RTI / RTI / Post-RTI, or OMS status).  11. People.  12. Month on month (above the list, D-123).  13. Not-installed list.
// Definitions: docs/metrics/p1-hoto-to-install.md, docs/metrics/stage-glossary.md, docs/dashboard/redesign-v3-pages-proposal.md.
import { el, dataTable, segmented, projectList } from "../ui.js";
import { label, fmtDay, monthKey, monthBounds, monthLabel, monthsBetween, shiftMonth } from "../data.js";
import { fmtInt, percentile } from "../stats.js";
import * as M from "../metrics.js";
import { momTables, block, tierTable, openList, stageMatrix, daySpanOf, daySpanSwitch, chartClusters, peopleBoard, blockFilters, deferred } from "../layout.js";
import { lineChart, barChart, stackedBarChart, withTable } from "../charts.js";
import { p1FactList, p2FactList, p1PendingList } from "../lists.js";
import { pushModel } from "../push.js";

const SKIP = new Set(["", "—", "Not mapped"]);
const OMS_ORDER = ["Pending Onboarding", "Pending DEV Schedule", "DEV scheduled", "In 3D Design", "3D Design Approval", "3D Design & Installation guide verification",
  "Awaiting Client Design Approval", "Payment 1 Scheduled", "Payment 1 Confirmation", "EMI Dependancy System Task", "Payment 2 Scheduled", "Payment 2 Confirmation",
  "Pending PO Approval", "Pending Material Delivery Schedule", "Pending Material Delivery", "Pending Installation"];
const RTI_GROUPS = M.RTI_GROUPS;  // shared with Installations vs plan (D-132)
const SKEW = [[1, 7, "Days 1–7"], [8, 14, "8–14"], [15, 21, "15–21"], [22, 27, "22–27"], [28, 31, "28–31"]];
const MIN_LANE_N = 40;  // the brief: cells with 40+ installs carry a distribution
const pctTxt = (p) => (p == null ? "–" : `${Math.round(p)}%`);
const box = (kids) => el("div", { class: "card" }, kids);
const convTone = (p) => (p == null ? "flat" : p >= 50 ? "good" : p >= 25 ? "warn" : "bad");
// D-133: day -> month index / day of month, as lookups (the vintage blocks touch every HOTO several times; a Date per touch cost ~2 s)
const DAY_N = 8000, DAY_MI = new Int32Array(DAY_N), DAY_DOM = new Uint8Array(DAY_N);
for (let d = 0; d < DAY_N; d++) { const x = new Date(Date.UTC(2020, 0, 1) + d * 86400000); DAY_MI[d] = x.getUTCFullYear() * 12 + x.getUTCMonth(); DAY_DOM[d] = x.getUTCDate(); }
const dayMI = (d) => (d >= 0 && d < DAY_N ? DAY_MI[d] : (() => { const x = new Date(Date.UTC(2020, 0, 1) + d * 86400000); return x.getUTCFullYear() * 12 + x.getUTCMonth(); })());
const dayDOM = (d) => (d >= 0 && d < DAY_N ? DAY_DOM[d] : new Date(Date.UTC(2020, 0, 1) + d * 86400000).getUTCDate());

export function render(main, { data, state, setState, ctx }) {
  const f = data.p1, ci = f.ci, pci = f.pci, stages = f.stages, p2 = data.p2;
  const rows = M.p1Rows(data, state), p2r = M.p2Rows(data, state);
  const install = stages.find((s) => s.id === "F07") || stages.at(-1);
  const inR = M.inRange, last = ctx.last, R = M.stuckShort(ctx);
  const cl = (x) => label(f, "cluster", x[ci.cluster]), cl2 = (x) => label(p2, "cluster", x[p2.ci.cluster]);
  const instDay = (x) => { const d = x[ci[install.id]]; return d != null && d >= 0 ? x[ci.hoto_day] + d : null; };
  const conv = (rs, r, k) => M.mConversion(rs, r, k, (x) => x[ci.hoto_day], instDay);
  const hotoList = p1FactList(f, install.id), pendList = p1PendingList(f);
  const openHotos = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} HOTOs`, cols: hotoList.cols, rows: xs.map(hotoList.row), filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  // D-125: installs in the month (install -> commissioning facts), split by the HOTO month they came from:
  // M0 = HOTO this month, M1 = last month, M2+ = two or more months back (or no HOTO date)
  const AGE = { i0: "from M0 HOTOs", i1: "from M1 HOTOs", i2: "from M2+ HOTOs" };
  const p2l = p2FactList(p2);
  const openInst = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} installs`, cols: p2l.cols, rows: xs.map(p2l.row), noun: "installs", filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const mI = dayMI;  // month index (year * 12 + month) of a day
  const installsBy = (r2) => {
    const inst = r2.filter((x) => inR(x[p2.ci.installed_day], ctx.cur)), i0 = [], i1 = [], i2 = [];
    for (const x of inst) { const h = x[p2.ci.hoto_day], g = h == null ? 99 : mI(x[p2.ci.installed_day]) - mI(h); (g <= 0 ? i0 : g === 1 ? i1 : i2).push(x); }
    return { inst, nI: inst.length, i0, i1, i2, nM0: i0.length, nM1: i1.length, nM2: i2.length };
  };
  const lateCols = [...pendList.cols, { key: "late", label: "Late", tip: `Past its stage's limit in days from HOTO (stuck rule: ${R}, top bar)` }];
  const lateRow = (x) => ({ ...pendList.row(x), late: push.isStuck(x) ? `Late (past ${R})` : "Not late" });
  const openPend = (title, xs) => openList({ title, sub: `${fmtInt(xs.length)} projects · live · filter Late to see the late ones`, cols: lateCols, rows: [...xs].sort((a, b) => b[pci.days_since_hoto] - a[pci.days_since_hoto]).map(lateRow), filename: `${title.replace(/\W+/g, "_").toLowerCase()}.csv` });
  const btn = (n, onClick) => (n ? el("button", { type: "button", class: "link-btn", text: fmtInt(n), onclick: (e) => { e.stopPropagation(); onClick(); } }) : el("span", { class: "count", text: "0" }));

  // ---------------- 1 · cluster table
  const push = pushModel(data, state, ctx);  // active not-installed projects per cluster, with the stuck rule
  // clusters with HOTOs in the data, plus any cluster that only has old pending projects, so totals match the pipeline
  const clusters = [...new Set([...rows.map(cl), ...push.clusters])].filter((k) => !SKIP.has(k));
  const cRow = (name) => {
    const rs = M.groupBy(rows, cl)(name), r2 = M.groupBy(p2r, cl2)(name);
    const hotos = rs.filter((x) => inR(x[ci.hoto_day], ctx.cur));
    const ins = installsBy(r2);  // D-125: installs this month, split by the HOTO month they came from
    const tat = M.hotoToInstall(data, r2, ctx.cur), pend = push.of(name), stuck = push.stuck(name), old = pend.filter((x) => x[pci.days_since_hoto] > 90);
    return { name, hotos, nH: hotos.length, ...ins, p50: tat.p50, p75: tat.p75, p90: tat.p90, nTat: tat.count,
      pend, nP: pend.length, stuck, nS: stuck.length, old, nO: old.length };
  };
  const cRows = clusters.map(cRow);
  const ageCell = (k) => (v, r) => { const xs = r[k] || [];
    return el("span", { class: "split-cell" }, [r.footer || !xs.length ? fmtInt(xs.length) : btn(xs.length, () => openInst(`${r.name} · installs ${ctx.curText} · ${AGE[k]}`, xs)),
      el("small", { text: r.nI ? `${Math.round((100 * xs.length) / r.nI)}%` : "–" })]); };
  const dCell = (v) => (v == null ? "–" : `${Math.round(v)} d`);
  const cols = [
    { key: "name", label: "Cluster" },
    { key: "nH", label: "HOTOs MTD", num: true, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(v, () => openHotos(`${r.name} · HOTOs ${ctx.curText}`, r.hotos))) },
    { key: "nI", label: "Installs MTD", num: true, tip: "Projects installed this month (task 039B)", fmt: (v, r) => (r.footer ? fmtInt(v) : btn(v, () => openInst(`${r.name} · installs ${ctx.curText}`, r.inst))) },
    { key: "nM0", label: "From M0 HOTOs", num: true, tip: "Installs this month whose HOTO was this month; small = share of the installs", fmt: ageCell("i0") },
    { key: "nM1", label: "From M1 HOTOs", num: true, tip: "Installs this month whose HOTO was last month", fmt: ageCell("i1") },
    { key: "nM2", label: "From M2+ HOTOs", num: true, tip: "Installs this month whose HOTO was two or more months ago (or has no HOTO date)", fmt: ageCell("i2") },
    { key: "p50", label: "HOTO → install P50", num: true, tip: "Projects installed this month: days from HOTO to installation", fmt: dCell },
    { key: "p75", label: "P75", num: true, fmt: dCell },
    { key: "p90", label: "P90", num: true, fmt: dCell },
    { key: "nP", label: "Not installed", num: true, tip: "Active projects with HOTO done, not installed (live)", fmt: (v, r) => (r.footer ? fmtInt(v) : btn(v, () => openPend(`${r.name} · not installed`, r.pend))) },
    { key: "nS", label: "Stuck", num: true, tip: `Active, past its stage's limit in days from HOTO (stuck rule: ${R})`, fmt: (v, r) => (r.footer ? fmtInt(v) : btn(v, () => openPend(`${r.name} · stuck`, r.stuck))) },
    { key: "nO", label: "> 90 days", num: true, tip: "Active, HOTO more than 90 days ago, not installed", fmt: (v, r) => (r.footer ? fmtInt(v) : btn(v, () => openPend(`${r.name} · not installed > 90 days`, r.old))) },
  ];
  const totalOf = (rs, name) => {
    const names = new Set(rs.map((r) => r.name)), sub = rows.filter((x) => names.has(cl(x))), sub2 = p2r.filter((x) => names.has(cl2(x)));
    const tat = M.hotoToInstall(data, sub2, ctx.cur), s = (k) => rs.reduce((a, r) => a + r[k], 0);
    return { footer: true, name, nH: s("nH"), ...installsBy(sub2), p50: tat.p50, p75: tat.p75, p90: tat.p90, nP: s("nP"), nS: s("nS"), nO: s("nO") };
  };
  const sumParts = (t) => [el("span", {}, ["HOTOs ", el("b", { text: fmtInt(t.nH) })]), el("span", {}, ["Installs ", el("b", { text: fmtInt(t.nI) })]),
    el("span", {}, ["P50 ", el("b", { text: dCell(t.p50) })]), el("span", {}, ["Stuck ", el("b", { text: fmtInt(t.nS) })])];
  const allT = totalOf(cRows, "All clusters");
  const shareOf = (n) => (allT.nI ? `${Math.round((100 * n) / allT.nI)}%` : "–");
  main.append(block(1, "HOTO → installation by cluster", `${ctx.curText} · ${ctx.curRange} · installs this month split by the month of their HOTO · TAT of projects installed this month · pipeline live (active) · cohort conversion (M0 / M1 / M2+ of each HOTO month) is on # of HOTOs · click a count for its projects`,
    el("div", { class: "count", style: { margin: "0 0 8px" }, text: `All clusters: ${fmtInt(allT.nH)} HOTOs · ${fmtInt(allT.nI)} installs: ${fmtInt(allT.nM0)} from M0 HOTOs (${shareOf(allT.nM0)}), ${fmtInt(allT.nM1)} from M1 (${shareOf(allT.nM1)}), ${fmtInt(allT.nM2)} from M2+ (${shareOf(allT.nM2)}) · HOTO → install P50 ${dCell(allT.p50)} · ${fmtInt(allT.nP)} not installed, ${fmtInt(allT.nS)} stuck (${R})` }),
    tierTable({ rows: cRows, cols, totalOf, sumParts, tier: state.tier, onTier: (v) => setState({ tier: v }), sortKey: "nH", sortDir: -1 })));

  // ---------------- 2 · trend: conversion or TAT
  // D-125: the graph's own cluster picker (this graph only, inside the top-bar filters)
  const cp = chartClusters(state, setState, "p1", rows.map(cl));
  const gRows = rows.filter((x) => cp.keep(cl(x))), gP2 = p2r.filter((x) => cp.keep(cl2(x)));
  const trend = state.p1Trend === "tat" ? "tat" : "conv";
  const grain = ["mom", "wow", "dod"].includes(state.p1Grain) ? state.p1Grain : "mom";
  let chart, note;
  if (trend === "conv") {
    const months = monthsBetween(monthBounds(shiftMonth(ctx.key, -6))[0], Math.min(monthBounds(ctx.key)[1], last));
    const range = (k) => { const [a, b] = monthBounds(k); return [a, Math.min(b, last)]; };
    const series = [0, 1, 2].map((k) => months.map((m) => { const v = conv(gRows, range(m), k); return v.base >= 30 && v.pct != null ? Math.round(v.pct * 10) / 10 : null; }));
    chart = lineChart(months.map((m) => monthLabel(m) + (monthBounds(m)[1] > last ? " (MTD)" : "")), [
      { label: "M0", data: series[0], color: "--series-1" }, { label: "M1", data: series[1], color: "--series-2" }, { label: "M2", data: series[2], color: "--series-3" }], { yFormat: (v) => `${v}%`, height: 290 });
    note = "M0 = HOTOs of the month installed in the same month · M1 = last month's HOTOs installed in this month · M2 = two months back · this month to date";
  } else {
    const labels = [], p50 = [], p90 = [];
    const push2 = (lbl, r) => { const t = M.hotoToInstall(data, gP2, r); labels.push(lbl); p50.push(t.count >= 20 ? t.p50 : null); p90.push(t.count >= 20 ? t.p90 : null); };
    if (grain === "dod") for (let d = last - (daySpanOf(state) - 1); d <= last; d++) push2(fmtDay(d).slice(0, 6), [d, d]);
    else if (grain === "wow") for (let w = 11; w >= 0; w--) { const b = last - 7 * w, a = b - 6; push2(`${fmtDay(a).slice(0, 6)}–${fmtDay(b).slice(0, 6)}`, [a, b]); }
    else for (const k of monthsBetween(data.meta.windows.YTD[0], last)) { const [a, b] = monthBounds(k); push2(monthLabel(k) + (b > last ? " (MTD)" : ""), [a, Math.min(b, last)]); }
    chart = lineChart(labels, [{ label: "P50", data: p50, color: "--series-1" }, { label: "P90", data: p90, color: "--series-2" }], { yFormat: (v) => `${v} d`, height: 290 });
    note = "Projects installed in each period: days from HOTO to installation (periods with fewer than 20 installs left blank)";
  }
  main.append(block(2, "Conversion and speed over time", note + cp.note,
    box([el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start", gap: "10px" } }, [
      segmented([["conv", "Conversion (M0 / M1 / M2)"], ["tat", "HOTO → install TAT"]], trend, (v) => setState({ p1Trend: v }), "Trend"),
      trend === "tat" ? segmented([["mom", "Month"], ["wow", "Week"], ["dod", "Day"]], grain, (v) => setState({ p1Grain: v }), "Grain") : null,
      trend === "tat" && grain === "dod" ? daySpanSwitch(state, setState) : null, cp.node]), chart])));

  // ---------------- 3–7 · the Control Tower's "This month" views (D-133), all from the HOTO facts (one row per HOTO, with its install day):
  // installs in each of the last 5 months split by the month of their HOTO (vintage M0–M5+), each against its own HOTO cohort.
  // MTD = every month cut at the same day of month (the last complete day), the M0 cohort too; M1+ cohorts are full months.
  const VINT = ["M0", "M1", "M2", "M3", "M4", "M5+"], VCOL = ["--series-1", "--series-2", "--series-3", "--text-2", "--muted", "--muted"];  // M5+ = paler M4 (light: true)
  const PAY = [["DIRECT", "Direct", "--series-1"], ["NBFC", "NBFC", "--series-2"], ["PSU", "PSU", "--series-3"]];
  const domOf = dayDOM;
  const kIdx = (k) => { const [y, m] = k.split("-").map(Number); return y * 12 + m - 1; };
  const kOf = (n) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  const cutN = domOf(Math.min(monthBounds(ctx.key)[1], last));  // day of month every month is cut at (MTD)
  const vMonths = [-4, -3, -2, -1, 0].map((n) => shiftMonth(ctx.key, n));
  const payOf = (x) => label(f, "payment_lane", x[ci.payment_lane]);
  const discomOf = (x) => { const p = label(f, "permits", x[ci.permits]); return !p || p === "—" ? null : p === "None" ? "no" : "yes"; };
  const pf = (p) => (p == null ? "–" : `${Math.round(p * 10) / 10}%`);
  const vintage = (rs, mtd) => {
    const first = kIdx(vMonths[0]);
    const win = vMonths.map((k) => { const [a, b] = monthBounds(k); return [a, Math.min(b, last, mtd ? a + cutN - 1 : b)]; });  // installs counted in these days
    const full = new Map(), part = new Map(), hit = vMonths.map(() => VINT.map(() => []));
    let minM = Infinity;
    for (const x of rs) {
      const h = x[ci.hoto_day]; if (h == null || h > last) continue;
      const hm = mI(h); if (hm < minM) minM = hm;
      full.set(hm, (full.get(hm) || 0) + 1);
      if (domOf(h) <= cutN) part.set(hm, (part.get(hm) || 0) + 1);
      const i = instDay(x); if (i == null || i < h) continue;
      const j = mI(i) - first; if (j < 0 || j > 4 || i < win[j][0] || i > win[j][1]) continue;
      hit[j][Math.min(5, mI(i) - hm)].push(x);
    }
    return vMonths.map((k, j) => {
      const im = first + j;
      const base = [0, 1, 2, 3, 4].map((v) => (v === 0 && mtd ? part.get(im) : full.get(im - v)) || 0);
      let b5 = 0; for (const [hm, n] of full) if (hm <= im - 5) b5 += n;
      base.push(b5);
      const n = hit[j].map((xs) => xs.length);
      return { key: k, installs: n.reduce((a, b) => a + b, 0), n, base, hit: hit[j], minM, pct: n.map((c, v) => (base[v] ? (100 * c) / base[v] : null)) };
    });
  };
  const vTip = (r, v) => `${VINT[v]}: ${pf(r.pct[v])} (${fmtInt(r.n[v])} of ${fmtInt(r.base[v])} HOTOs${v === 5 && r.minM !== Infinity ? `, ${monthLabel(kOf(r.minM))} – ${monthLabel(kOf(kIdx(r.key) - 5))}` : ""})`;
  const vintageChart = (res, scope) => {
    const chart = barChart(res.map((r) => `${monthLabel(r.key)} (${fmtInt(r.installs)})`),
      VINT.map((nm, v) => ({ label: nm, color: VCOL[v], light: v === 5, data: res.map((r) => (r.pct[v] == null ? null : Math.round(r.pct[v] * 10) / 10)) })),
      { yFormat: (v) => `${v}%`, height: 320, tip: (v, j) => vTip(res[j], v),
        values: (v, j) => { const p = res[j].pct[v]; return p != null && p >= 0.5 ? pf(p) : null; },
        onBar: (v, j) => { const r = res[j]; if (r.hit[v].length) openHotos(`${monthLabel(r.key)} installs from ${VINT[v]} HOTOs${scope}`, r.hit[v]); } });
    const tCols = [{ key: "month", label: "Month" }, { key: "installs", label: "Installs", num: true, fmt: fmtInt },
      ...VINT.map((nm, v) => ({ key: `v${v}`, label: nm, num: true, fmt: (p, o) => el("span", { class: "split-cell", "data-tip": vTip(o.r, v) }, [pf(p), el("small", { text: `${fmtInt(o.r.n[v])} / ${fmtInt(o.r.base[v])}` })]) }))];
    const tRows = res.map((r) => { const o = { month: monthLabel(r.key), installs: r.installs, r }; VINT.forEach((nm, v) => { o[`v${v}`] = r.pct[v]; }); return o; }).reverse();
    return withTable(chart, tCols, tRows);
  };
  const actions = (kids) => el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start", gap: "10px", flexWrap: "wrap" } }, kids);
  const viewSeg = (v, key) => segmented([["mtd", "MTD"], ["full", "Entire month"]], v, (x) => setState({ [key]: x }), "View");
  const m5Txt = (res) => `M5+ = all HOTOs five or more months back${res[0] && res[0].minM !== Infinity ? ` (the data starts ${monthLabel(kOf(res[0].minM))})` : ""}`;
  const viewNote = (v, res) => (v === "mtd"
    ? `MTD vs MTD: every month is cut at day ${cutN} on both sides (installs and the M0 HOTOs), so the months compare like for like; M1+ cohorts are full months · ${m5Txt(res)}`
    : `Entire month: installs in the whole month (${monthLabel(ctx.key)} up to ${fmtDay(Math.min(monthBounds(ctx.key)[1], last))}); the M0 cohort is the whole month's HOTOs · ${m5Txt(res)}`);

  // 3 · installation vintage mix (payment mode + view only). Blocks 3–10 draw their chart / table just after the top of the page shows.
  const vPay = PAY.some(([p]) => p === state.vinPay) ? state.vinPay : "all", vView = state.vinView === "full" ? "full" : "mtd";
  main.append(block(3, "Installation vintage mix (M0–M5+)", `Data through day ${cutN} of ${monthLabel(ctx.key)} · each bar = installs in the month from one HOTO month ÷ that month's HOTOs, so the bars of a month don't add to 100% · brackets = installs in the month · click a bar for its projects`,
    deferred("p1vin3", () => {
      const res3 = vintage(vPay === "all" ? rows : rows.filter((x) => payOf(x) === vPay), vView === "mtd");
      const vt3 = vintageChart(res3, vPay === "all" ? "" : ` · ${vPay}`);
      return box([actions([segmented([["all", "Overall"], ...PAY.map(([p, t]) => [p, t])], vPay, (v) => setState({ vinPay: v }), "Payment mode"), viewSeg(vView, "vinView"), vt3.button]),
        el("div", { class: "count", style: { margin: "0 0 8px" }, text: viewNote(vView, res3) }), vt3.node]);
    })));

  // 4 · same view, filterable: State -> Cluster -> Payment mode, DISCOM work, view
  const bfV = blockFilters(state, setState, "p1Vintage", f, rows, { title: "Filters" });
  const vDis = ["yes", "no"].includes(state.vinDiscom) ? state.vinDiscom : "all", vView4 = state.vinView4 === "full" ? "full" : "mtd";
  const DIS_TXT = { all: "all", yes: "needs NC / PC / LC", no: "none" };
  const rows4a = bfV.note ? rows.filter(bfV.keep) : rows;  // before the DISCOM pick (block 7 splits by it)
  const rows4 = vDis === "all" ? rows4a : rows4a.filter((x) => discomOf(x) === vDis);
  const scope4 = `${bfV.note}${vDis === "all" ? "" : ` · DISCOM work: ${DIS_TXT[vDis]}`}`;
  main.append(block(4, "Same view, filterable", `By state, cluster, payment mode and DISCOM work (LC / NC / PC on the project) · blocks 5–7 follow these filters${scope4}`,
    box([bfV.node, deferred("p1vin4", () => {
      const res4 = vintage(rows4, vView4 === "mtd"), r4 = res4[4], vt4 = vintageChart(res4, scope4);
      return el("div", {}, [actions([segmented([["all", "All"], ["yes", "Needs NC / PC / LC"], ["no", "No DISCOM work"]], vDis, (v) => setState({ vinDiscom: v }), "DISCOM work"), viewSeg(vView4, "vinView4"), vt4.button]),
        vt4.node,
        el("div", { class: "count", style: { margin: "8px 0 0" }, text: `${bfV.note ? bfV.note.replace(/^ · /, "") : "All states, all clusters, all payment modes"} · DISCOM work: ${DIS_TXT[vDis]} · latest month M0 cohort: ${fmtInt(r4.base[0])} HOTOs, ${fmtInt(r4.n[0])} installed` })]);
    })])));

  // 5 · HOTOs per month (the cohorts): MTD (days 1..cutN) next to the full month, by payment mode
  const mtdTxt = `days 1–${cutN}`;
  main.append(block(5, "HOTOs per month: MTD and full month", `The cohorts behind the rates above, same filters as block 4 · left bar (solid) = ${mtdTxt} (MTD, the base of a month's M0), right bar (paler) = the full month (the base of M1+ in later months) · hover a segment for the count, click for the HOTOs`,
    deferred("p1vin5", () => {
      const first5 = kIdx(vMonths[0]);
      const hm5 = vMonths.map((k) => ({ key: k, mtd: Object.fromEntries(PAY.map(([p]) => [p, []])), full: Object.fromEntries(PAY.map(([p]) => [p, []])), other: 0 }));
      for (const x of rows4) {
        const h = x[ci.hoto_day]; if (h == null || h > last) continue;
        const j = mI(h) - first5; if (j < 0 || j > 4) continue;
        const o = hm5[j], p = payOf(x); if (!o.full[p]) { o.other += 1; continue; }
        o.full[p].push(x); if (domOf(h) <= cutN) o.mtd[p].push(x);
      }
      const sumOf = (o, st) => PAY.reduce((a, [p]) => a + o[st][p].length, 0);
      const s5 = [...PAY.map(([p, t, c]) => ({ label: t, color: c, stack: "mtd", p, data: hm5.map((o) => o.mtd[p].length) })),
        ...PAY.map(([p, t, c]) => ({ label: `${t} · full month`, color: c, stack: "full", p, light: true, legend: false, data: hm5.map((o) => o.full[p].length) }))];
      const hotoChart = stackedBarChart(vMonths.map((k) => monthLabel(k)), s5, { yFormat: (v) => fmtInt(v), height: 300,
        top: (st, j) => fmtInt(sumOf(hm5[j], st)),
        tip: (di, j) => `${s5[di].stack === "mtd" ? `MTD (${mtdTxt})` : "Full month"} · ${PAY[di % 3][1]}: ${fmtInt(s5[di].data[j])}`,
        onBar: (di, j) => { const sr = s5[di], xs = hm5[j][sr.stack][sr.p]; if (xs.length) openHotos(`${monthLabel(hm5[j].key)} HOTOs · ${sr.stack === "mtd" ? mtdTxt : "full month"} · ${PAY[di % 3][1]}${bfV.note}`, xs); } });
      const hCols = [{ key: "month", label: "Month" }, { key: "m", label: `MTD (${mtdTxt})`, num: true, fmt: fmtInt }, ...PAY.map(([p, t]) => ({ key: `m_${p}`, label: t, num: true, fmt: fmtInt })),
        { key: "fl", label: "Full month", num: true, fmt: fmtInt }, ...PAY.map(([p, t]) => ({ key: `f_${p}`, label: `${t} `, num: true, fmt: fmtInt }))];
      const hRows = hm5.map((o) => { const r = { month: monthLabel(o.key), m: sumOf(o, "mtd"), fl: sumOf(o, "full") }; for (const [p] of PAY) { r[`m_${p}`] = o.mtd[p].length; r[`f_${p}`] = o.full[p].length; } return r; }).reverse();
      const ht = withTable(hotoChart, hCols, hRows);
      return box([actions([ht.button]), ht.node]);
    })));

  // 6 · M0 / M1 / M2 MTD conversion by state or cluster: this month vs last month (the Control Tower's "lagging metrics")
  const lagBy = state.vinLagBy === "cluster" ? "cluster" : "region", lagWord = lagBy === "cluster" ? "Cluster" : "State";
  const lagKey = (x) => label(f, lagBy, x[ci[lagBy]]);
  const lagRow = (name, rs) => {
    const r = vintage(rs, true), cur = r[4], prev = r[3], o = { name, cur, prev };
    for (const v of [0, 1, 2]) {
      o[`c${v}`] = cur.base[v] >= 5 ? cur.pct[v] : null; o[`p${v}`] = prev.base[v] >= 5 ? prev.pct[v] : null;
      o[`d${v}`] = o[`c${v}`] != null && o[`p${v}`] != null ? o[`c${v}`] - o[`p${v}`] : null;
    }
    return o;
  };
  const lagPct = (v, which) => (p, o) => { const r = o[which]; return p == null ? el("span", { class: "count", text: r.base[v] ? `n ${r.base[v]}` : "–" }) : el("span", { "data-tip": vTip(r, v) }, pf(p)); };
  const lagD = (d) => (d == null ? "–" : Math.abs(d) < 0.05 ? el("span", { class: "count", text: "0.0 pp" }) : el("span", { class: `delta ${d > 0 ? "good" : "bad"}`, text: `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)} pp` }));
  const mThis = monthLabel(vMonths[4]), mPrev = monthLabel(vMonths[3]);
  const lagCols = [{ key: "name", label: lagWord }, ...[0, 1, 2].flatMap((v) => [
    { key: `c${v}`, label: `M${v} ${mThis}`, num: true, tip: `M${v} MTD: ${["this month's HOTOs installed in", "last month's HOTOs installed in", "HOTOs of two months back installed in"][v]} days 1–${cutN} of ${mThis}`, fmt: lagPct(v, "cur") },
    { key: `p${v}`, label: `M${v} ${mPrev}`, num: true, tip: `The same, one month earlier (days 1–${cutN} of ${mPrev})`, fmt: lagPct(v, "prev") },
    { key: `d${v}`, label: `M${v} Δ`, num: true, tip: "Change in points, this month vs last month", fmt: lagD }])];
  main.append(block(6, `M0 / M1 / M2 MTD conversion by ${lagWord.toLowerCase()}`, `${mThis} vs ${mPrev}, both through day ${cutN} · M0 = HOTOs of the month installed in the same days; M1 = last month's HOTOs installed in days 1–${cutN}; M2 = two months back · cohorts under 5 HOTOs show their size (n) · same filters as block 4${scope4}`,
    box([actions([segmented([["region", "By state"], ["cluster", "By cluster"]], lagBy, (v) => setState({ vinLagBy: v }), "Rows")]),
      deferred("p1lag", () => {
        const lagNames = [...new Set(rows4.map(lagKey))].filter((k) => !SKIP.has(k)).sort((a, b) => a.localeCompare(b));
        const lagRows = lagNames.map((n) => lagRow(n, M.groupBy(rows4, lagKey)(n)));
        const lagTot = { ...lagRow(lagBy === "cluster" ? "All clusters" : "All states", rows4), footer: true };
        return dataTable(lagCols, lagRows, { sortKey: "name", sortDir: 1, maxHeight: 520, footer: lagTot });
      })])));

  // 7 · DISCOM work impact on M0 / M1 (block 4's filters and view, without its DISCOM pick)
  const dPct = (v, which) => (p, o) => (p == null ? "–" : el("span", { "data-tip": vTip(o[which], v) }, pf(p)));
  const dGap = (g) => (g == null ? "–" : el("span", { class: `pill ${g >= 5 ? "bad" : g >= 2 ? "warn" : "flat"}`, "data-tip": "No-DISCOM-work rate minus the DISCOM-work rate: positive = projects that need DISCOM work install slower" }, `${g > 0 ? "+" : g < 0 ? "−" : ""}${Math.abs(g).toFixed(1)} pp`));
  main.append(block(7, "DISCOM work impact on early conversion (M0 / M1)", `Projects that need LC / NC / PC work vs those that don't, same install month · ${vView4 === "mtd" ? `MTD (days 1–${cutN})` : "entire months"} · follows block 4's filters and view${bfV.note} (not its DISCOM pick) · gap of 5 pp or more in red, 2–5 pp in amber`,
    deferred("p1discom", () => {
      const resNo = vintage(rows4a.filter((x) => discomOf(x) === "no"), vView4 === "mtd"), resYes = vintage(rows4a.filter((x) => discomOf(x) === "yes"), vView4 === "mtd");
      const dRows = vMonths.map((k, j) => { const o = { month: monthLabel(k), rn: resNo[j], ry: resYes[j] };
        for (const v of [0, 1]) { o[`n${v}`] = resNo[j].pct[v]; o[`y${v}`] = resYes[j].pct[v]; o[`g${v}`] = o[`n${v}`] != null && o[`y${v}`] != null ? o[`n${v}`] - o[`y${v}`] : null; }
        return o; }).reverse();
      const m1Gaps = dRows.filter((o) => o.g1 != null), slower = m1Gaps.filter((o) => o.g1 > 0), widest = m1Gaps.reduce((bb, o) => (!bb || o.g1 > bb.g1 ? o : bb), null);
      const patTxt = m1Gaps.length ? `Projects that need DISCOM work installed slower at M1 in ${slower.length} of ${m1Gaps.length} months${widest && widest.g1 > 0 ? `; widest gap ${widest.month}: ${pf(widest.n1)} without DISCOM work vs ${pf(widest.y1)} with it` : ""}.` : "";
      return box([dataTable([{ key: "month", label: "Install month" },
        { key: "n0", label: "M0 · no DISCOM work", num: true, fmt: dPct(0, "rn") }, { key: "y0", label: "M0 · DISCOM work", num: true, fmt: dPct(0, "ry") }, { key: "g0", label: "M0 gap", num: true, fmt: dGap },
        { key: "n1", label: "M1 · no DISCOM work", num: true, fmt: dPct(1, "rn") }, { key: "y1", label: "M1 · DISCOM work", num: true, fmt: dPct(1, "ry") }, { key: "g1", label: "M1 gap", num: true, fmt: dGap }],
        dRows, { noSort: true }),
        patTxt ? el("div", { class: "count", style: { margin: "8px 0 0" }, text: patTxt }) : null]);
    })));

  // ---------------- 8 · HOTO-day skew (last 3 full months of HOTOs)
  const skewMonths = [shiftMonth(ctx.key, -3), shiftMonth(ctx.key, -2), shiftMonth(ctx.key, -1)];
  main.append(block(8, "When in the month HOTOs land", `HOTOs of ${monthLabel(skewMonths[0])} – ${monthLabel(skewMonths[2])} · share installed in the same month, by HOTO day · a HOTO after the 27th almost never makes M0 · clusters with 30+ HOTOs`,
    deferred("p1skew", () => {
    const skFrom = monthBounds(skewMonths[0])[0], skTo = monthBounds(skewMonths[2])[1];
    const dom = dayDOM;
    const skewCells = (rs) => SKEW.map(([a, b]) => {
      const xs = rs.filter((x) => { const h = x[ci.hoto_day]; if (h == null || h < skFrom || h > skTo) return false; const dd = dom(h); return dd >= a && dd <= b; });
      const hit = xs.filter((x) => { const i = instDay(x); return i != null && monthKey(i) === monthKey(x[ci.hoto_day]); });
      const hs = new Set(hit); return { n: xs.length, hit: hit.length, p: xs.length ? (100 * hit.length) / xs.length : null, miss: xs.filter((x) => !hs.has(x)) };
    });
    const lateShare = (rs) => { const xs = rs.filter((x) => inR(x[ci.hoto_day], [skFrom, skTo])); return xs.length ? (100 * xs.filter((x) => dom(x[ci.hoto_day]) >= 22).length) / xs.length : null; };
    const lateNow = (rs) => {  // only once day 22 has passed, else every month reads 0%
      if (dom(ctx.cur[1]) < 22 && ctx.live) return null;
      const xs = rs.filter((x) => inR(x[ci.hoto_day], ctx.cur)); return xs.length ? (100 * xs.filter((x) => dom(x[ci.hoto_day]) >= 22).length) / xs.length : null; };
    const skRows = clusters.map((name) => { const rs = M.groupBy(rows, cl)(name); return { name, cells: skewCells(rs), n: rs.filter((x) => inR(x[ci.hoto_day], [skFrom, skTo])).length, late: lateShare(rs), lateNow: lateNow(rs) }; }).filter((r) => r.n >= 30);
    const skTot = { footer: true, name: "All clusters", cells: skewCells(rows), n: rows.filter((x) => inR(x[ci.hoto_day], [skFrom, skTo])).length, late: lateShare(rows), lateNow: lateNow(rows) };
    const skCell = (i) => (v, r) => { const c = r.cells[i]; if (!c.n || c.n < 10) return el("span", { class: "count", text: "·" });
      return el("span", { class: `pill ${convTone(c.p)}`, "data-tip": `${r.name} · HOTO on ${SKEW[i][2].replace("Days ", "days ")}: ${c.hit} of ${c.n} installed in the same month\nClick for the ${c.n - c.hit} that weren't`, role: r.footer ? null : "button",
        onclick: r.footer ? null : (e) => { e.stopPropagation(); openHotos(`${r.name} · HOTO ${SKEW[i][2]} · not installed in the same month`, c.miss); } }, pctTxt(c.p)); };
    skRows.forEach((r) => SKEW.forEach((_, i) => { r[`s${i}`] = r.cells[i].p; })); SKEW.forEach((_, i) => { skTot[`s${i}`] = skTot.cells[i].p; });
      return box(dataTable([{ key: "name", label: "Cluster" }, { key: "n", label: "HOTOs", num: true, fmt: fmtInt },
      ...SKEW.map(([, , lbl], i) => ({ key: `s${i}`, label: lbl, num: true, fmt: skCell(i) })),
      { key: "late", label: "HOTOs after the 22nd", num: true, tip: "Share of the cluster's HOTOs that land on day 22 or later (same 3 months)", fmt: (v) => pctTxt(v) },
      { key: "lateNow", label: `…this month`, num: true, tip: `Same share for ${ctx.curText} so far (shown once day 22 has passed)`, fmt: (v) => pctTxt(v) }], skRows, { sortKey: "late", sortDir: -1, maxHeight: 520, footer: skTot }));
    })));

  // ---------------- 9 · cluster x lane TAT with the network's best (HOTOs of the last 6 full months, installed)
  const lanes = (data.meta.lanes || []).slice();
  const from6 = ctx.cols.at(0).range[0], to6 = ctx.cols.at(-1).range[1];
  const tatOf = (x) => { const h = x[ci.hoto_day], i = instDay(x); return h != null && h >= from6 && h <= to6 && i != null && i >= h ? i - h : null; };
  const laneOf = (x) => label(f, "lane", x[ci.lane]);
  const dist = (xs) => { const t = xs.map(tatOf).filter((v) => v != null); return t.length ? { n: t.length, p10: percentile(t, 0.1), p50: percentile(t, 0.5), p90: percentile(t, 0.9) } : { n: 0 }; };
  // D-125: P10 / P50 / P90 switch (default P90); the network best follows it
  const Q = ["p10", "p50", "p90"].includes(state.p1LaneQ) ? state.p1LaneQ : "p90", QV = { p10: 0.1, p50: 0.5, p90: 0.9 }[Q], QL = Q.toUpperCase();
  main.append(block(9, "HOTO → install by cluster and lane, against the best", `HOTOs of ${monthLabel(monthKey(from6))} – ${monthLabel(monthKey(to6))} that are installed · ${QL} days, small = days slower than the network's best cluster for that lane at the same percentile (green within 3, amber within 10) · cells with ${MIN_LANE_N}+ installs · hover for all three`,
    el("div", { class: "card-actions", style: { marginBottom: "8px", justifyContent: "flex-start" } }, [segmented([["p10", "P10"], ["p50", "P50"], ["p90", "P90"]], Q, (v) => setState({ p1LaneQ: v }), "Percentile")]),
    deferred("p1lanes", () => {
    const best = {};  // network best per lane = the cluster with the lowest chosen percentile among cells with 40+ installs (all clusters, no filters)
    const allFacts = f.facts, allCl = (x) => label(f, "cluster", x[ci.cluster]);
    const byLane = new Map();  // lane -> cluster -> TATs, one pass over all HOTOs
    for (const x of allFacts) { const t = tatOf(x); if (t == null) continue; const ln = laneOf(x), k = allCl(x); let m = byLane.get(ln); if (!m) byLane.set(ln, (m = new Map())); let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(t); }
    for (const ln of lanes) {
      const by = byLane.get(ln) || new Map();
      let b = null; for (const [k, t] of by) { if (t.length < MIN_LANE_N || SKIP.has(k)) continue; const p = percentile(t, QV); if (!b || p < b.v) b = { name: k, v: p, n: t.length }; }
      best[ln] = b;
    }
    const lRows = clusters.map((name) => { const rs = M.groupBy(rows, cl)(name), r = { name, n: 0 }; for (const ln of lanes) { const d = dist(rs.filter((x) => laneOf(x) === ln)); r[ln] = d; r.n += d.n; } return r; }).filter((r) => r.n >= MIN_LANE_N);
    const lCell = (ln) => (d, r) => {
      if (!d || d.n < MIN_LANE_N) return el("span", { class: "count", text: d && d.n ? `n ${d.n}` : "·" });
      const b = best[ln], gap = b ? d[Q] - b.v : null, t = gap == null ? "flat" : gap <= 3 ? "good" : gap <= 10 ? "warn" : "bad";
      return el("span", { class: "split-cell", "data-tip": `${r.name} · ${ln}: P10 ${Math.round(d.p10)} · P50 ${Math.round(d.p50)} · P90 ${Math.round(d.p90)} days (${d.n} installs)${b ? `\nNetwork best ${QL}: ${b.name} ${Math.round(b.v)} days` : ""}` }, [
        `${Math.round(d[Q])} d`, gap != null ? el("small", { class: `t-${t}`, text: gap <= 0.5 ? "best" : `+${Math.round(gap)}` }) : null]);
    };
    const bestRow = { footer: true, name: `Network best (${QL})` }; for (const ln of lanes) bestRow[ln] = best[ln];
    const bestCell = (ln) => (d, r) => (r.footer ? (best[ln] ? el("span", { class: "split-cell" }, [`${Math.round(best[ln].v)} d`, el("small", { text: best[ln].name })]) : "–") : lCell(ln)(d, r));
      return box(dataTable([{ key: "name", label: "Cluster" }, { key: "n", label: "Installs", num: true, fmt: fmtInt }, ...lanes.map((ln) => ({ key: ln, label: ln, num: true, fmt: bestCell(ln) }))],
      lRows, { sortKey: "n", sortDir: -1, maxHeight: 560, footer: bestRow }));
    })));

  // ---------------- 10 · cluster x stage (Pre-RTI / RTI / Post-RTI, or OMS status)
  const holdOn = !!state.stageHold, view = state.p1StageView === "oms" ? "oms" : "ours";
  const pendSm = M.p1Pending(data, { ...state, hideCancelled: false }).filter((x) => { const s = label(f, "state", x[pci.state]); return s === "active" || (holdOn && s === "on-hold"); });
  const yard = M.stageP90s(data, ctx);
  const stageOf = (x) => label(f, "next_stage", x[pci.next_stage]);
  const late = push.isStuck;  // same rule as the Stuck counts
  const omsOf = (x) => { const v = label(f, "status", x[pci.status]); return v && v !== "—" ? v : "No status"; };
  main.append(block(10, "Where HOTOs wait: cluster × stage", `${fmtInt(pendSm.length)} with HOTO done, not installed (${holdOn ? "active + on-hold" : "active"}) · live · late = past the stage's limit (${R})`,
    el("div", { class: "card-actions", style: { marginBottom: "10px", justifyContent: "flex-start", gap: "10px" } }, [
      segmented([["ours", "Our stages"], ["oms", "OMS status"]], view, (v) => setState({ p1StageView: v }), "Stage view"),
      segmented([["active", "Active"], ["hold", "Active + on-hold"]], holdOn ? "hold" : "active", (v) => setState({ stageHold: v === "hold" }), "Projects")]),
    deferred("p1stage", () => box(stageMatrix({ items: pendSm, groupOf: (x) => label(f, "cluster", x[pci.cluster]), late, onCell: (xs, title) => openPend(title, xs), lateWord: `past ${R}`,
      stageOf: view === "oms" ? omsOf : stageOf, order: view === "oms" ? OMS_ORDER : stages.map((s) => s.name),
      colGroups: view === "oms" ? null : RTI_GROUPS, colLabel: (s) => s.replace(" (P1 collected / RFD)", "") })))));

  // ---------------- 13 · not-installed list (shown below the month on month)
  const pipe = M.p1Pending(data, state);
  const listBlock = block(13, "Not installed: project list", `${fmtInt(pipe.length)} projects · live · oldest HOTO first${state.hideCancelled ? " · active only" : " · active, on-hold and seeking cancellation"}`,
    box(projectList(lateCols, [...pipe].sort((a, b) => b[pci.days_since_hoto] - a[pci.days_since_hoto]).map(lateRow), { searchKeys: pendList.cols.filter((x) => !x.num).map((x) => x.key), sortKey: "days", sortDir: -1, filename: "hoto_to_install_pipeline.csv" })));
  main.append(listBlock);  // the month on month goes in above it (D-123)

  // ---------------- 11 / 12 · people, month on month (inserted above the list, D-123)
  const convM = (k) => (rs, r) => conv(rs, r, k).pct, convB = (k) => (rs, r) => conv(rs, r, k).base, h2i = (q) => (rs, r) => M.hotoToInstall(data, rs, r)[q];
  const metrics = [
  // D-126: live backlog for the people table (month on month leaves 'now' metrics out)
    { id: "pipe", label: "Not installed (now)", src: "pp", kind: "now", good: "down", value: (rs) => rs.length },
    { id: "hotos", label: "HOTOs", src: "f", kind: "count", good: "up", value: (rs, r) => rs.filter((x) => inR(x[ci.hoto_day], r)).length, pick: (rs, r) => rs.filter((x) => inR(x[ci.hoto_day], r)) },
    { id: "m0", label: "M0 conversion", src: "f", kind: "pct", good: "up", minBase: 30, value: convM(0), base: convB(0) },
    { id: "m1", label: "M1 conversion", src: "f", kind: "pct", good: "up", minBase: 30, value: convM(1), base: convB(1) },
    { id: "m2", label: "M2 conversion", src: "f", kind: "pct", good: "up", minBase: 30, value: convM(2), base: convB(2) },
    { id: "h2i", label: "HOTO → install P50", src: "i", kind: "days", good: "down", value: h2i("p50"), base: (rs, r) => M.hotoToInstall(data, rs, r).count },
    { id: "h2i75", label: "HOTO → install P75", src: "i", kind: "days", good: "down", value: h2i("p75"), base: (rs, r) => M.hotoToInstall(data, rs, r).count },
    { id: "h2i90", label: "HOTO → install P90", src: "i", kind: "days", good: "down", value: h2i("p90"), base: (rs, r) => M.hotoToInstall(data, rs, r).count },
  ];
  const pSrc = { pp: { file: f, ci: pci, rows: pipe }, f: { file: f, ci, rows, list: hotoList }, i: { file: p2, ci: p2.ci, rows: p2r, list: p2FactList(p2) } };
  main.insertBefore(block(11, "People: COM / SOH / ZOH / AD / AVP", `${ctx.curText} · ${ctx.curRange} · pick a level and a metric: leaderboard / laggerboard on that metric (counts on the change vs the same days last month, rates and TATs on their value; people with little volume left out), every metric in the table below · AD / AVP once the mapping is shared`,
    peopleBoard(metrics, ctx, pSrc, { state, setState, page: "p1" })), listBlock);  // D-126
  main.insertBefore(block(12, "Month on month", "Month to date and full months · M0 / M1 / M2 = share of each HOTO month installed in the same, next and following month",
    momTables(metrics, ctx, pSrc, { state, setState })), listBlock);
}
