// Bazaar — browser client. Pure ES module, no build step. The server (a Durable
// Object) is authoritative; this file connects over WebSocket, renders the state
// it is sent, and forwards intents back. Layout: a left nav switches the center
// view; the right panel holds Inventory / Equipment tabs.

// ---------- helpers ----------
function el(tag, props = {}, children = []) {
  const ns = tag === "svg" || tag === "polyline" ? "http://www.w3.org/2000/svg" : null;
  const e = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.setAttribute("class", v);
    else if (k === "html") e.innerHTML = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v != null) e.setAttribute(k, v);
  }
  for (const c of [].concat(children)) if (c != null) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const $ = (id) => document.getElementById(id);
function fmtGold(n) {
  n = Math.round(n);
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(a % 1e9 ? 1 : 0) + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(a % 1e6 ? 1 : 0) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(a % 1e3 ? 1 : 0) + "K";
  return String(n);
}
const gp = (n) => (n == null ? "—" : fmtGold(n) + " 🪙");
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;

// ---------- state ----------
const S = {
  ws: null,
  token: localStorage.getItem("bazaar_token") || crypto.randomUUID(),
  name: localStorage.getItem("bazaar_name") || "",
  playerId: null,
  config: null,
  you: null,
  market: null,
  prices: {},
  leaderRows: [],
  serverOffset: 0,
  view: "gather",
  rightTab: "inv",
  marketEls: {},
  openRes: null,
  bookData: null,
  lastClaim: 0,
  claiming: false,
  retry: 0,
};
localStorage.setItem("bazaar_token", S.token);
const serverNow = () => Date.now() + S.serverOffset;

const NAV = [
  { id: "gather", icon: "⛏️", label: "Gather" },
  { id: "market", icon: "⚖️", label: "Market" },
  { id: "buildings", icon: "🏗️", label: "Buildings" },
  { id: "expeditions", icon: "🧭", label: "Expeditions" },
  { id: "upgrades", icon: "⚡", label: "Upgrades" },
  { id: "leaderboard", icon: "🏆", label: "Leaderboard" },
];

// ---------- connection ----------
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  S.ws = ws;
  ws.onopen = () => {
    S.retry = 0;
    $("conn").classList.add("on");
    if (S.name) send({ t: "join", name: S.name, token: S.token });
  };
  ws.onclose = () => {
    $("conn").classList.remove("on");
    S.retry = Math.min(S.retry + 1, 6);
    setTimeout(connect, 300 * 2 ** S.retry);
  };
  ws.onmessage = (ev) => handle(JSON.parse(ev.data));
}
function send(msg) {
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(msg));
}

function handle(m) {
  switch (m.t) {
    case "config": return onConfig(m);
    case "you": return onYou(m);
    case "market": return onMarket(m);
    case "book": return onBook(m);
    case "leaderboard": return onLeaderboard(m);
    case "news": return (addToast(`${m.icon} ${m.headline}`, "good"));
    case "error": return addToast(m.message, "err");
  }
}

// ---------- config / boot of UI ----------
function onConfig(m) {
  S.config = m;
  S.playerId = m.playerId;
  $("join-modal").classList.add("hidden");
  renderSidebar();
  renderRightTabs();
  renderCenter();
  renderRight();
}
function renderSidebar() {
  const box = $("sidebar");
  box.innerHTML = "";
  for (const n of NAV) {
    box.append(
      el("div", { class: "nav-item" + (S.view === n.id ? " active" : ""), onclick: () => setView(n.id) }, [
        el("span", { class: "ic" }, n.icon),
        el("span", { class: "label" }, n.label),
      ]),
    );
  }
}
function setView(id) {
  S.view = id;
  renderSidebar();
  renderCenter();
}

// ---------- center views ----------
function renderCenter() {
  const c = $("center");
  if (!S.config) return;
  c.innerHTML = "";
  ({
    gather: buildGather,
    market: buildMarket,
    buildings: buildBuildings,
    expeditions: buildExpeditions,
    upgrades: buildUpgrades,
    leaderboard: buildLeaderboard,
  })[S.view](c);
}
function head(title, sub) {
  return el("div", { class: "view-head" }, [el("h2", {}, title), sub ? el("span", { class: "sub" }, sub) : null]);
}

function buildGather(c) {
  c.append(head("Gather", "Pick a job — it auto-repeats. Switch any time."));
  const list = el("div", { class: "grid-list" });
  for (const a of S.config.actions) {
    const yld = a.yieldKind === "gold" ? "🪙" : iconOf(a.resource);
    list.append(
      el("div", { class: "action" + (S.you && S.you.currentAction === a.id ? " active" : ""), onclick: () => send({ t: "setAction", action: a.id }) }, [
        el("span", { class: "ic" }, a.icon),
        el("div", {}, [el("div", { class: "nm" }, a.name), el("div", { class: "ds" }, a.desc)]),
        el("div", { class: "meta" }, [`${(a.baseDurationMs / 1000).toFixed(0)}s`, el("br"), `+ ${yld}`]),
      ]),
    );
  }
  c.append(list);
  c.append(el("h3", { class: "rp-h" }, "Crafting"));
  const craft = el("div", { class: "grid-list" });
  for (const r of S.config.recipes) {
    const ins = r.inputs.map((i) => `${i.qty}${iconOf(i.resource)}`).join(" + ");
    craft.append(
      el("div", { class: "action" + (S.you && S.you.currentAction === `craft:${r.id}` ? " active" : ""), onclick: () => send({ t: "setAction", action: `craft:${r.id}` }) }, [
        el("span", { class: "ic" }, r.icon),
        el("div", {}, [el("div", { class: "nm" }, r.name), el("div", { class: "ds" }, `${ins} → ${r.output.qty}${iconOf(r.output.resource)}`)]),
        el("div", { class: "meta" }, `${(r.durationMs / 1000).toFixed(0)}s`),
      ]),
    );
  }
  c.append(craft);
}

function buildingCost(def, level) {
  const L = level + 1;
  return { resource: Math.ceil(def.costBase * Math.pow(L, def.costExp)), gold: Math.ceil(def.goldBase * Math.pow(L, def.costExp)) };
}
function bonusText(def, level) {
  const v = def.perLevel * level;
  return def.isPct ? `+${(v * 100).toFixed(0)}% ${def.desc.toLowerCase().replace(/\.$/, "")}` : `+${v} carry capacity`;
}
function buildBuildings(c) {
  c.append(head("Buildings", "Spend resources for permanent boosts. Costs climb fast."));
  if (!S.you) return;
  const list = el("div", { class: "grid-list" });
  for (const def of S.config.buildings) {
    const level = S.you.buildings[def.key] || 0;
    const cost = buildingCost(def, level);
    const have = S.you.inventory[def.consumes] || 0;
    const can = have >= cost.resource && S.you.gold >= cost.gold;
    list.append(
      el("div", { class: "bld" }, [
        el("div", { class: "h" }, [el("span", { class: "ic" }, def.icon), el("span", { class: "nm" }, def.name), el("span", { class: "lv" }, `Lv ${level}`)]),
        el("div", { class: "bonus" }, level > 0 ? bonusText(def, level) : el("span", { class: "muted" }, def.desc)),
        el("div", { class: "row" }, [
          el("span", { class: "cost" }, [`Next: ${cost.resource} ${iconOf(def.consumes)} + ${gp(cost.gold)}`]),
          el("button", { disabled: can ? null : "true", onclick: () => send({ t: "building", key: def.key }) }, "Upgrade"),
        ]),
      ]),
    );
  }
  c.append(list);
}

function expSlotCost(slots) {
  return Math.ceil(2000 * Math.pow(slots, 2.2));
}
function expSuccess(ep, def) {
  const denom = Math.max(60, def.epReq);
  return Math.max(0.05, Math.min(0.97, def.baseSuccess + 0.5 * ((ep - def.epReq) / denom)));
}
function buildExpeditions(c) {
  if (!S.you) return;
  c.append(head("Expeditions", `Dispatch explorers for gear. Your Expedition Power: ${S.you.ep} ⚔`));
  const slots = S.you.expeditionSlots;
  const running = {};
  for (const e of S.you.expeditions) running[e.slot] = e;

  for (let i = 0; i < slots; i++) {
    const r = running[i];
    if (r) {
      const def = S.config.expeditions.find((d) => d.tier === r.tier);
      const left = Math.max(0, r.endsAt - serverNow());
      const prog = def ? 1 - left / def.durationMs : 1;
      c.append(
        el("div", { class: "exp-slot busy" }, [
          el("div", {}, [el("b", {}, `${def ? def.icon + " " + def.name : "Expedition"}`), el("span", { class: "muted small" }, `  · slot ${i + 1}`)]),
          el("div", { class: "exp-bar" }, [
            el("div", { class: "fill", style: `width:${Math.min(100, prog * 100).toFixed(1)}%` }),
            el("div", { class: "txt" }, left > 0 ? `returning in ${fmtTime(left)}` : "returning…"),
          ]),
        ]),
      );
    } else {
      const picks = el("div", { class: "tier-pick" });
      for (const def of S.config.expeditions) {
        const okSupply = def.supply.every((s) => (S.you.inventory[s.resource] || 0) >= s.qty);
        picks.append(
          el("button", { disabled: okSupply ? null : "true", title: `${pct(expSuccess(S.you.ep, def))} success`, onclick: () => send({ t: "dispatch", slot: i, tier: def.tier }) }, `${def.icon} T${def.tier}`),
        );
      }
      c.append(el("div", { class: "exp-slot" }, [el("div", { class: "muted" }, `Slot ${i + 1} — idle. Choose an expedition:`), picks]));
    }
  }

  // buy slot
  if (slots < 5) {
    const cost = expSlotCost(slots);
    c.append(
      el("div", { class: "row", style: "margin:10px 0" }, [
        el("button", { disabled: S.you.gold >= cost ? null : "true", onclick: () => send({ t: "buyExpSlot" }) }, `Buy explorer slot · ${gp(cost)}`),
      ]),
    );
  }

  // reference cards
  c.append(el("h3", { class: "rp-h" }, "Destinations"));
  const grid = el("div", { class: "grid-list" });
  for (const def of S.config.expeditions) {
    const supply = def.supply.map((s) => `${s.qty}${iconOf(s.resource)}`).join(" ");
    grid.append(
      el("div", { class: "tier-card" }, [
        el("div", { class: "h" }, [el("span", {}, def.icon), el("span", {}, `T${def.tier} ${def.name}`)]),
        el("div", { class: "meta" }, [
          `⏱ ${fmtTime(def.durationMs)} · needs ${def.epReq} ⚔`, el("br"),
          `Supplies: ${supply} · Reward: ${gp(def.goldReward)} + gear`, el("br"),
          `Success at your EP: `, el("b", { class: "up" }, pct(expSuccess(S.you.ep, def))),
        ]),
      ]),
    );
  }
  c.append(grid);
}

function buildUpgrades(c) {
  c.append(head("Gold Upgrades", "Quick early boosts bought with gold."));
  if (!S.you) return;
  const list = el("div", { class: "grid-list" });
  for (const u of S.config.upgrades) {
    const lvl = (S.you.upgrades && S.you.upgrades[u.key]) || 0;
    const maxed = lvl >= u.maxLevel;
    const cost = Math.round(u.baseCost * u.costGrowth ** lvl);
    list.append(
      el("div", { class: "upg" }, [
        el("div", { class: "h" }, [el("span", {}, u.icon), el("span", { class: "nm" }, u.name), el("span", { class: "lvl" }, `Lv ${lvl}/${u.maxLevel}`)]),
        el("div", { class: "ds" }, u.desc),
        el("button", { disabled: maxed || S.you.gold < cost ? "true" : null, onclick: () => send({ t: "upgrade", key: u.key }) }, maxed ? "Maxed" : `Buy · ${gp(cost)}`),
      ]),
    );
  }
  c.append(list);
}

function buildLeaderboard(c) {
  c.append(head("Leaderboard", "Ranked by net worth (gold + goods + open orders)."));
  const list = el("div", { class: "grid-list" });
  if (!S.leaderRows.length) list.append(el("div", { class: "empty" }, "No traders yet."));
  S.leaderRows.forEach((row, i) => {
    list.append(
      el("div", { class: "lead" + (row.id === S.playerId ? " me" : "") }, [
        el("span", { class: "rk" }, `#${i + 1}`),
        el("span", {}, row.name),
        el("span", { class: "nw mono" }, gp(row.netWorth)),
      ]),
    );
  });
  c.append(list);
}

// ---------- market view ----------
function buildMarket(c) {
  c.append(el("div", { id: "events-banner" }));
  S.marketEls = {};
  const wrap = el("div", { class: "grid-list" });
  for (const r of S.config.resources) {
    const price = el("span", { class: "mc-price" }, "—");
    const spark = el("svg", { class: "mc-spark", viewBox: "0 0 240 26", preserveAspectRatio: "none" });
    const bid = el("span", { class: "bidv" }, "bid —");
    const ask = el("span", { class: "askv" }, "ask —");
    const qtyIn = el("input", { class: "mono", type: "number", min: "1", value: "1" });
    S.marketEls[r.id] = { price, spark, bid, ask, qtyIn, lastVal: null };
    const market = (side) => send({ t: "order", resource: r.id, side, orderType: "market", qty: Number(qtyIn.value) });
    wrap.append(
      el("div", { class: "mcard" }, [
        el("div", { class: "mc-top" }, [el("span", { class: "mc-ic" }, r.icon), el("span", { class: "mc-nm" }, r.name), el("span", { class: "tier" }, `T${r.tier}`), price]),
        spark,
        el("div", { class: "mc-ba" }, [bid, ask]),
        el("div", { class: "mc-trade" }, [
          el("span", { class: "muted small" }, "qty"), qtyIn,
          el("button", { class: "buy", onclick: () => market("buy") }, "Buy"),
          el("button", { class: "sell", onclick: () => market("sell") }, "Sell"),
          el("button", { class: "mc-book", onclick: () => openBook(r.id) }, "Order book ▸"),
        ]),
      ]),
    );
  }
  c.append(wrap);
  if (S.market) updateMarketCards();
}
function updateMarketCards() {
  if (!S.market) return;
  for (const r of S.market.resources) {
    S.prices[r.id] = r.last;
    const e = S.marketEls[r.id];
    if (!e) continue;
    if (e.lastVal != null && r.last !== e.lastVal) { e.price.classList.remove("up", "down"); e.price.classList.add(r.last > e.lastVal ? "up" : "down"); }
    e.lastVal = r.last;
    e.price.textContent = gp(r.last);
    e.bid.textContent = `bid ${gp(r.bid)}`;
    e.ask.textContent = `ask ${gp(r.ask)}`;
    drawSpark(e.spark, r.history);
  }
  const banner = $("events-banner");
  if (banner) {
    banner.innerHTML = "";
    for (const ev of S.market.events || []) {
      const secs = Math.max(0, Math.round((ev.endsAt - serverNow()) / 1000));
      banner.append(el("div", { class: "event" }, [el("span", {}, ev.icon), el("span", {}, ev.headline), el("span", { class: "tl" }, `${secs}s`)]));
    }
  }
}
function drawSpark(svg, hist) {
  svg.innerHTML = "";
  if (!hist || hist.length < 2) return;
  const W = 240, H = 26, min = Math.min(...hist), max = Math.max(...hist), span = max - min || 1;
  const pts = hist.map((v, i) => `${(i / (hist.length - 1)) * W},${H - 2 - ((v - min) / span) * (H - 4)}`).join(" ");
  svg.append(el("polyline", { points: pts, fill: "none", stroke: hist[hist.length - 1] >= hist[0] ? "#3fb950" : "#f85149", "stroke-width": "1.5" }));
}

// ---------- right panel ----------
function renderRightTabs() {
  const box = $("right-tabs");
  box.innerHTML = "";
  for (const [id, label] of [["inv", "Inventory"], ["equip", "Equipment"]]) {
    box.append(el("button", { class: S.rightTab === id ? "on" : "", onclick: () => { S.rightTab = id; renderRightTabs(); renderRight(); } }, label));
  }
}
function renderRight() {
  const c = $("right-content");
  if (!S.config || !S.you) return;
  c.innerHTML = "";
  if (S.rightTab === "inv") renderInventory(c);
  else renderEquipment(c);
}
function renderInventory(c) {
  c.append(el("div", { class: "gold-line" }, [el("span", {}, "🪙"), el("span", {}, "Gold"), el("span", { class: "v mono" }, fmtGold(S.you.gold))]));
  c.append(el("div", { class: "rp-h" }, "Resources"));
  const rg = el("div", { class: "inv-grid" });
  let any = false;
  for (const r of S.config.resources) {
    const q = S.you.inventory[r.id] || 0;
    if (q <= 0) continue;
    any = true;
    rg.append(el("div", { class: "cell", title: `${r.name}: ${q} (${gp(q * (S.prices[r.id] || 0))})` }, [r.icon, el("span", { class: "qty" }, fmtGold(q))]));
  }
  if (!any) rg.append(el("div", { class: "empty" }, "Empty — go gather."));
  c.append(rg);

  c.append(el("div", { class: "rp-h" }, `Gear · click to equip (${S.you.items.length})`));
  const gg = el("div", { class: "inv-grid" });
  if (!S.you.items.length) gg.append(el("div", { class: "empty" }, "No loose gear."));
  for (const it of S.you.items) gg.append(gearCell(it, true));
  c.append(gg);
}
function gearCell(it, equippable) {
  return el(
    "div",
    { class: "cell gear", style: `border-color:${rarityColor(it.rarity)}`, onclick: equippable ? () => send({ t: "equip", itemId: it.id }) : null },
    [it.icon, el("span", { class: "qty" }, "⚔" + it.ep), gearTip(it, equippable)],
  );
}
function gearTip(it, scrappable) {
  const lines = [el("div", { class: "tname", style: `color:${rarityColor(it.rarity)}` }, it.name)];
  for (const a of it.affixes) lines.push(el("div", { class: "aff" }, affixText(a)));
  lines.push(el("div", { class: "ep" }, `+${it.ep} Expedition Power`));
  if (scrappable) lines.push(el("button", { class: "sell", style: "margin-top:6px;padding:3px 8px;font-size:11px", onclick: (e) => { e.stopPropagation(); send({ t: "scrap", itemId: it.id }); } }, "Scrap (+25 🪙)"));
  return el("div", { class: "tip" }, lines);
}
function affixText(a) {
  return a.isPct ? `+${(a.value * 100).toFixed(1)}% ${a.name}` : `+${a.value} ${a.name}`;
}
function renderEquipment(c) {
  const b = S.you.bonuses;
  c.append(
    el("div", { class: "eq-stats" }, [
      statRow("Build Score", fmtGold(S.you.score)),
      statRow("Expedition Power", S.you.ep + " ⚔"),
      statRow("Net Worth", gp(S.you.netWorth)),
      el("hr", { style: "border:none;border-top:1px solid var(--line);margin:6px 0" }),
      statRow("Action Speed", "+" + pct(b.speedPct)),
      statRow("Yield", "+" + pct(b.yieldPct)),
      statRow("Crit Chance", pct(b.critChance)),
      statRow("Gold Find", "+" + pct(b.goldFind)),
      statRow("Market Fee", "-" + pct(b.feeReduction, 1)),
      statRow("Capacity", "+" + b.capacityBonus),
    ]),
  );
  const grid = el("div", { class: "eq-grid" });
  for (const slot of S.config.equipSlots) {
    const it = S.you.equipment[slot.key];
    if (it) {
      grid.append(
        el("div", { class: "eq-slot filled", style: `border-color:${rarityColor(it.rarity)}`, onclick: () => send({ t: "unequip", slot: slot.key }) }, [
          el("span", { class: "se" }, it.icon),
          el("span", { class: "sn" }, slot.name),
          gearTip(it, false),
        ]),
      );
    } else {
      grid.append(el("div", { class: "eq-slot empty" }, [el("span", { class: "se" }, slot.icon), el("span", { class: "sn" }, slot.name)]));
    }
  }
  c.append(grid);
}
function statRow(k, v) {
  return el("div", { class: "r" }, [el("span", { class: "muted" }, k), el("b", {}, v)]);
}
function rarityColor(key) {
  const r = S.config.rarities.find((x) => x.key === key);
  return r ? r.color : "#9aa6b2";
}

// ---------- you / market / leaderboard handlers ----------
function onYou(m) {
  S.you = m;
  S.claiming = false;
  S.serverOffset = m.now - Date.now();
  $("gold").textContent = fmtGold(m.gold);
  $("score").textContent = fmtGold(m.score);
  $("networth").textContent = fmtGold(m.netWorth);
  $("pname").textContent = S.name;
  if (["gather", "buildings", "expeditions", "upgrades"].includes(S.view)) renderCenter();
  renderRight();
  updateBar();
}
function onMarket(m) {
  S.market = m;
  S.serverOffset = m.now - Date.now();
  for (const r of m.resources) S.prices[r.id] = r.last;
  if (S.view === "market") updateMarketCards();
  if (S.you && S.rightTab === "inv") renderRight();
}
function onLeaderboard(m) {
  S.leaderRows = m.rows;
  if (S.view === "leaderboard") renderCenter();
}

// ---------- action bar ----------
function currentActionInfo() {
  if (!S.you || !S.you.currentAction || !S.config) return null;
  const ca = S.you.currentAction;
  if (ca.startsWith("craft:")) {
    const r = S.config.recipes.find((x) => x.id === ca.slice(6));
    return r && { icon: r.icon, label: r.name, yield: `+${r.output.qty} ${iconOf(r.output.resource)}` };
  }
  const a = S.config.actions.find((x) => x.id === ca);
  return a && { icon: a.icon, label: a.name, yield: a.yieldKind === "gold" ? "+ 🪙" : `+ ${iconOf(a.resource)}` };
}
function updateBar() {
  const info = currentActionInfo();
  const fill = $("ab-fill");
  if (!info || !S.you || S.you.actionStartedAt == null || !S.you.actionDurationMs) {
    fill.style.transition = "none"; fill.style.width = "0%";
    $("ab-icon").textContent = "💤"; $("ab-label").textContent = "Idle"; $("ab-yield").textContent = "";
    return;
  }
  $("ab-icon").textContent = info.icon;
  $("ab-label").textContent = info.label;
  $("ab-yield").textContent = info.yield;
  const dur = S.you.actionDurationMs;
  const elapsed = Math.max(0, serverNow() - S.you.actionStartedAt);
  fill.style.transition = "none";
  fill.style.width = Math.min(100, (elapsed / dur) * 100) + "%";
  void fill.offsetWidth;
  fill.style.transition = `width ${Math.max(0, dur - elapsed)}ms linear`;
  fill.style.width = "100%";
  updateStatus();
}
function updateStatus() {
  const info = currentActionInfo();
  if (!info || !S.you || S.you.actionStartedAt == null || !S.you.actionDurationMs) { $("ab-status").textContent = "idle"; return; }
  const remaining = Math.max(0, S.you.actionDurationMs - (serverNow() - S.you.actionStartedAt));
  $("actionbar").firstElementChild.classList.toggle("ready", remaining <= 60);
  $("ab-status").textContent = remaining <= 60 ? "↻" : `↻ ${Math.ceil(remaining / 1000)}s`;
}
function autoTick() {
  if (!S.you || S.you.actionStartedAt == null || !S.you.actionDurationMs) return;
  const elapsed = serverNow() - S.you.actionStartedAt;
  if (elapsed >= S.you.actionDurationMs && (!S.claiming || Date.now() - S.lastClaim > 3000)) {
    S.claiming = true;
    S.lastClaim = Date.now();
    send({ t: "claim" });
  }
}

// ---------- order-book popup ----------
function openBook(res) {
  S.openRes = res;
  S.bookData = null;
  const r = S.config.resources.find((x) => x.id === res);
  $("book-title").textContent = `${r.icon} ${r.name} — Order Book`;
  $("book-mid-icon").textContent = r.icon;
  $("book-mid-price").textContent = "—";
  $("asks-body").innerHTML = "";
  $("bids-body").innerHTML = "";
  $("new-sell-form").classList.add("hidden");
  $("new-buy-form").classList.add("hidden");
  $("book-modal").classList.remove("hidden");
  send({ t: "watch", resource: res });
}
function closeBook() {
  S.openRes = null;
  $("book-modal").classList.add("hidden");
  send({ t: "watch", resource: null });
}
function onBook(m) {
  if (m.resource !== S.openRes) return;
  S.bookData = m;
  const r = S.config.resources.find((x) => x.id === m.resource);
  $("book-mid-price").textContent = gp(m.last);
  renderBookSide($("asks-body"), m.asks, "buy", r);
  renderBookSide($("bids-body"), m.bids, "sell", r);
}
function renderBookSide(tbody, rows, action, r) {
  tbody.innerHTML = "";
  if (!rows.length) return tbody.append(el("tr", { class: "empty-row" }, el("td", { colspan: "3" }, "No listings")));
  rows.forEach((row, i) => {
    const label = (action === "buy" ? "Buy" : "Sell") + (i === 0 ? "" : " ↑");
    const btn = row.mine
      ? el("button", { class: "tbtn mine", disabled: "true" }, "Yours")
      : el("button", { class: "tbtn " + action, onclick: () => takeFromBook(r.id, action, row) }, label);
    tbody.append(el("tr", { class: row.mine ? "mine" : "" }, [el("td", {}, String(row.qty)), el("td", { class: "px" }, gp(row.price)), el("td", {}, btn)]));
  });
}
function takeFromBook(resId, action, row) {
  if (action === "buy") {
    const qty = Math.min(row.qty, S.you ? Math.floor(S.you.gold / row.price) : 0);
    if (qty <= 0) return addToast("Not enough gold", "err");
    send({ t: "order", resource: resId, side: "buy", orderType: "limit", price: row.price, qty });
  } else {
    const qty = Math.min(row.qty, (S.you && S.you.inventory[resId]) || 0);
    if (qty <= 0) return addToast("You have none to sell", "err");
    send({ t: "order", resource: resId, side: "sell", orderType: "limit", price: row.price, qty });
  }
}
function buildListingForms() {
  for (const side of ["sell", "buy"]) {
    const form = $(`new-${side}-form`);
    form.innerHTML = "";
    const qty = el("input", { class: "mono", type: "number", min: "1", value: "1", placeholder: "qty" });
    const price = el("input", { class: "mono", type: "number", min: "1", placeholder: "price" });
    const confirm = el("button", { class: side === "sell" ? "sell" : "buy", onclick: () => {
      if (!S.openRes) return;
      send({ t: "order", resource: S.openRes, side, orderType: "limit", price: Number(price.value), qty: Number(qty.value) });
      form.classList.add("hidden");
    } }, side === "sell" ? "List Sell" : "List Buy");
    form.append(qty, price, confirm);
    S[`${side}Form`] = { price };
  }
}
function toggleForm(side) {
  const form = $(`new-${side}-form`);
  const nowHidden = form.classList.toggle("hidden");
  if (!nowHidden && S.bookData) S[`${side}Form`].price.value = S.bookData.last || "";
}

// ---------- misc ----------
function iconOf(resId) {
  const r = S.config && S.config.resources.find((x) => x.id === resId);
  return r ? r.icon : resId;
}
function fmtTime(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}
function addToast(text, kind = "") {
  const t = el("div", { class: "toast " + kind }, text);
  $("toasts").append(t);
  setTimeout(() => t.remove(), 3200);
}

// ---------- boot ----------
function boot() {
  buildListingForms();
  $("book-close").addEventListener("click", closeBook);
  $("new-sell-btn").addEventListener("click", () => toggleForm("sell"));
  $("new-buy-btn").addEventListener("click", () => toggleForm("buy"));
  $("book-modal").addEventListener("click", (e) => { if (e.target === $("book-modal")) closeBook(); });

  const nameIn = $("join-name");
  nameIn.value = S.name;
  const doJoin = () => {
    const name = nameIn.value.trim() || "Trader";
    S.name = name;
    localStorage.setItem("bazaar_name", name);
    $("join-status").textContent = "Entering…";
    send({ t: "join", name, token: S.token });
  };
  $("join-btn").addEventListener("click", doJoin);
  nameIn.addEventListener("keydown", (e) => e.key === "Enter" && doJoin());

  connect();
  setInterval(autoTick, 500);
  setInterval(() => {
    updateStatus();
    if (S.view === "expeditions") renderCenter(); // live timers
  }, 1000);
}
boot();
