// Bazaar — browser client. Pure ES module, no build step. The server (a Durable
// Object) is authoritative; this file connects over WebSocket, renders the
// state it is sent, and forwards player intents back. The static DOM skeleton in
// index.html is filled once from the `config` message, then values are updated
// in place so input focus and the order forms are never clobbered.

// ---------- tiny DOM helper ----------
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

// Gold formatting: compact K/M suffix, with an optional coin glyph.
function fmtGold(n) {
  n = Math.round(n);
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a % 1e6 ? 1 : 0) + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(a % 1e3 ? 1 : 0) + "K";
  return String(n);
}
const gp = (n) => (n == null ? "—" : fmtGold(n) + " 🪙"); // gold price string

// ---------- state ----------
const S = {
  ws: null,
  token: localStorage.getItem("bazaar_token") || crypto.randomUUID(),
  name: localStorage.getItem("bazaar_name") || "",
  playerId: null,
  config: null,
  you: null,
  prices: {}, // resource -> last price
  serverOffset: 0, // serverNow - clientNow
  marketEls: {}, // resource -> { ... element refs }
  openRes: null, // resource whose order-book popup is open
  bookData: null,
  lastClaim: 0,
  retry: 0,
};
localStorage.setItem("bazaar_token", S.token);
const serverNow = () => Date.now() + S.serverOffset;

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

// ---------- message router ----------
function handle(m) {
  switch (m.t) {
    case "config": return onConfig(m);
    case "you": return onYou(m);
    case "market": return onMarket(m);
    case "book": return onBook(m);
    case "leaderboard": return onLeaderboard(m);
    case "news": return addNews(`${m.icon} ${m.headline}`, true);
    case "error": return toast(m.message, "err");
  }
}

// ---------- config: build the UI once ----------
function onConfig(m) {
  S.config = m;
  S.playerId = m.playerId;
  $("join-modal").classList.add("hidden");
  buildActions();
  buildCraft();
  buildMarket();
  buildShop();
}

function buildActions() {
  const box = $("actions");
  box.innerHTML = "";
  for (const a of S.config.actions) {
    const yld = a.yieldKind === "gold" ? `+${a.baseYield} 🪙` : `+${a.baseYield} ${iconOf(a.resource)}`;
    box.append(
      el("div", { class: "action", id: `act-${a.id}`, onclick: () => send({ t: "setAction", action: a.id }) }, [
        el("span", { class: "ic" }, a.icon),
        el("div", {}, [el("div", { class: "nm" }, a.name), el("div", { class: "ds" }, a.desc)]),
        el("div", { class: "meta" }, [`${(a.baseDurationMs / 1000).toFixed(0)}s`, el("br"), yld]),
      ]),
    );
  }
}

function buildCraft() {
  const box = $("craft-list");
  box.innerHTML = "";
  for (const r of S.config.recipes) {
    const ins = r.inputs.map((i) => `${i.qty}${iconOf(i.resource)}`).join(" + ");
    box.append(
      el("div", { class: "action", id: `craft-${r.id}`, onclick: () => send({ t: "setAction", action: `craft:${r.id}` }) }, [
        el("span", { class: "ic" }, r.icon),
        el("div", {}, [
          el("div", { class: "nm" }, r.name),
          el("div", { class: "ds" }, `${ins} → ${r.output.qty}${iconOf(r.output.resource)}`),
        ]),
        el("div", { class: "meta" }, `${(r.durationMs / 1000).toFixed(0)}s`),
      ]),
    );
  }
}

// ---------- compact market cards (main page) ----------
function buildMarket() {
  const box = $("market-list");
  box.innerHTML = "";
  S.marketEls = {};
  for (const r of S.config.resources) {
    const price = el("span", { class: "mc-price" }, "—");
    const spark = el("svg", { class: "mc-spark", viewBox: "0 0 240 26", preserveAspectRatio: "none" });
    const bid = el("span", { class: "bidv" }, "bid —");
    const ask = el("span", { class: "askv" }, "ask —");
    const qtyIn = el("input", { class: "mono", type: "number", min: "1", value: "1" });
    S.marketEls[r.id] = { price, spark, bid, ask, qtyIn, lastVal: null };
    const market = (side) => send({ t: "order", resource: r.id, side, orderType: "market", qty: Number(qtyIn.value) });
    box.append(
      el("div", { class: "mcard" }, [
        el("div", { class: "mc-top" }, [
          el("span", { class: "mc-ic" }, r.icon),
          el("span", { class: "mc-nm" }, r.name),
          el("span", { class: "tier" }, `T${r.tier}`),
          price,
        ]),
        spark,
        el("div", { class: "mc-ba" }, [bid, ask]),
        el("div", { class: "mc-trade" }, [
          el("span", { class: "muted small" }, "qty"),
          qtyIn,
          el("button", { class: "buy", onclick: () => market("buy") }, "Buy"),
          el("button", { class: "sell", onclick: () => market("sell") }, "Sell"),
          el("button", { class: "mc-book", onclick: () => openBook(r.id) }, "Order book ▸"),
        ]),
      ]),
    );
  }
}

function buildShop() {
  const box = $("shop-list");
  box.innerHTML = "";
  S.shopEls = {};
  for (const u of S.config.upgrades) {
    const lvl = el("span", { class: "lvl" }, "");
    const btn = el("button", { onclick: () => send({ t: "upgrade", key: u.key }) }, "Buy");
    S.shopEls[u.key] = { lvl, btn, def: u };
    box.append(
      el("div", { class: "upg" }, [
        el("div", { class: "h" }, [el("span", {}, u.icon), el("span", { class: "nm" }, u.name), lvl]),
        el("div", { class: "ds" }, u.desc),
        btn,
      ]),
    );
  }
}

// ---------- you ----------
function onYou(m) {
  S.you = m;
  S.claiming = false; // a claim round-trip resolved
  S.serverOffset = m.now - Date.now();
  $("gold").textContent = fmtGold(m.gold);
  $("networth").textContent = fmtGold(m.netWorth);
  $("pname").textContent = S.name;

  for (const a of S.config.actions) $(`act-${a.id}`).classList.toggle("active", m.currentAction === a.id);
  for (const r of S.config.recipes) $(`craft-${r.id}`).classList.toggle("active", m.currentAction === `craft:${r.id}`);

  renderInventory();
  renderOrders();
  renderShop();
  updateBar();
}

function renderInventory() {
  const box = $("inventory-list");
  box.innerHTML = "";
  // gold is just another item in the bag, pinned to the top
  box.append(
    el("div", { class: "inv" }, [
      el("span", { class: "ic" }, "🪙"),
      el("span", {}, "Gold"),
      el("span", { class: "q mono gold" }, fmtGold(S.you.gold)),
      el("span", { class: "v" }, ""),
    ]),
  );
  const inv = S.you.inventory;
  for (const r of S.config.resources) {
    const q = inv[r.id] || 0;
    if (q <= 0) continue;
    box.append(
      el("div", { class: "inv" }, [
        el("span", { class: "ic" }, r.icon),
        el("span", {}, r.name),
        el("span", { class: "q mono" }, q),
        el("span", { class: "v mono muted" }, gp(q * (S.prices[r.id] || 0))),
      ]),
    );
  }
}

function renderOrders() {
  const box = $("orders-list");
  box.innerHTML = "";
  if (!S.you.orders.length) return box.append(el("div", { class: "empty" }, "No open orders."));
  for (const o of S.you.orders) {
    box.append(
      el("div", { class: "order" }, [
        el("span", { class: `side-${o.side}` }, o.side.toUpperCase()),
        el("span", {}, `${o.qty} ${iconOf(o.resource)} @ ${gp(o.price)}`),
        el("button", { onclick: () => send({ t: "cancel", orderId: o.id }) }, "✕"),
      ]),
    );
  }
}

function renderShop() {
  for (const [key, e] of Object.entries(S.shopEls)) {
    const lvl = (S.you.upgrades && S.you.upgrades[key]) || 0;
    const maxed = lvl >= e.def.maxLevel;
    e.lvl.textContent = `Lv ${lvl}/${e.def.maxLevel}`;
    if (maxed) {
      e.btn.textContent = "Maxed";
      e.btn.disabled = true;
    } else {
      const cost = Math.round(e.def.baseCost * e.def.costGrowth ** lvl);
      e.btn.textContent = `Buy · ${gp(cost)}`;
      e.btn.disabled = !S.you || S.you.gold < cost;
    }
  }
}

// ---------- market ticks ----------
function onMarket(m) {
  S.serverOffset = m.now - Date.now();
  for (const r of m.resources) {
    S.prices[r.id] = r.last;
    const e = S.marketEls[r.id];
    if (!e) continue;
    if (e.lastVal != null && r.last !== e.lastVal) {
      e.price.classList.remove("up", "down");
      e.price.classList.add(r.last > e.lastVal ? "up" : "down");
    }
    e.lastVal = r.last;
    e.price.textContent = gp(r.last);
    e.bid.textContent = `bid ${gp(r.bid)}`;
    e.ask.textContent = `ask ${gp(r.ask)}`;
    drawSpark(e.spark, r.history);
  }
  renderEvents(m.events);
  if (S.you) renderInventory(); // refresh inventory values against new prices
}

function drawSpark(svg, hist) {
  svg.innerHTML = "";
  if (!hist || hist.length < 2) return;
  const W = 240, H = 26;
  const min = Math.min(...hist), max = Math.max(...hist), span = max - min || 1;
  const pts = hist.map((v, i) => `${(i / (hist.length - 1)) * W},${H - 2 - ((v - min) / span) * (H - 4)}`).join(" ");
  const rising = hist[hist.length - 1] >= hist[0];
  svg.append(el("polyline", { points: pts, fill: "none", stroke: rising ? "#3fb950" : "#f85149", "stroke-width": "1.5" }));
}

function renderEvents(events) {
  const box = $("events-banner");
  box.innerHTML = "";
  for (const ev of events || []) {
    const secs = Math.max(0, Math.round((ev.endsAt - serverNow()) / 1000));
    box.append(
      el("div", { class: "event" }, [
        el("span", { class: "ic" }, ev.icon),
        el("span", {}, ev.headline),
        el("span", { class: "tl" }, `${secs}s`),
      ]),
    );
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
  renderBookSide($("asks-body"), m.asks, "buy", r); // asks: you BUY from a seller
  renderBookSide($("bids-body"), m.bids, "sell", r); // bids: you SELL to a buyer
}
function renderBookSide(tbody, rows, action, r) {
  tbody.innerHTML = "";
  if (!rows.length) {
    return tbody.append(el("tr", { class: "empty-row" }, el("td", { colspan: "3" }, "No listings")));
  }
  rows.forEach((row, i) => {
    const label = (action === "buy" ? "Buy" : "Sell") + (i === 0 ? "" : " ↑");
    const btn = row.mine
      ? el("button", { class: "tbtn mine", disabled: "true" }, "Yours")
      : el("button", { class: "tbtn " + action, onclick: () => takeFromBook(r.id, action, row) }, label);
    tbody.append(
      el("tr", { class: row.mine ? "mine" : "" }, [
        el("td", {}, String(row.qty)),
        el("td", { class: "px" }, gp(row.price)),
        el("td", {}, btn),
      ]),
    );
  });
}
function takeFromBook(resId, action, row) {
  if (action === "buy") {
    const afford = S.you ? Math.floor(S.you.gold / row.price) : 0;
    const qty = Math.min(row.qty, afford);
    if (qty <= 0) return toast("Not enough gold", "err");
    send({ t: "order", resource: resId, side: "buy", orderType: "limit", price: row.price, qty });
  } else {
    const have = (S.you && S.you.inventory[resId]) || 0;
    const qty = Math.min(row.qty, have);
    if (qty <= 0) return toast("You have none to sell", "err");
    send({ t: "order", resource: resId, side: "sell", orderType: "limit", price: row.price, qty });
  }
}
function buildListingForms() {
  for (const side of ["sell", "buy"]) {
    const form = $(`new-${side}-form`);
    form.innerHTML = "";
    const qty = el("input", { class: "mono", type: "number", min: "1", value: "1", placeholder: "qty" });
    const price = el("input", { class: "mono", type: "number", min: "1", placeholder: "price" });
    const confirm = el(
      "button",
      {
        class: side === "sell" ? "sell" : "buy",
        onclick: () => {
          if (!S.openRes) return;
          send({ t: "order", resource: S.openRes, side, orderType: "limit", price: Number(price.value), qty: Number(qty.value) });
          form.classList.add("hidden");
        },
      },
      side === "sell" ? "List Sell" : "List Buy",
    );
    form.append(qty, price, confirm);
    S[`${side}Form`] = { price };
  }
}
function toggleForm(side) {
  const form = $(`new-${side}-form`);
  const nowHidden = form.classList.toggle("hidden");
  if (!nowHidden && S.bookData) S[`${side}Form`].price.value = S.bookData.last || "";
}

// ---------- leaderboard ----------
function onLeaderboard(m) {
  const box = $("leaderboard-list");
  box.innerHTML = "";
  if (!m.rows.length) return box.append(el("div", { class: "empty" }, "No traders yet."));
  m.rows.forEach((row, i) => {
    box.append(
      el("div", { class: "lead" + (row.id === S.playerId ? " me" : "") }, [
        el("span", { class: "rk" }, `#${i + 1}`),
        el("span", {}, row.name),
        el("span", { class: "nw mono" }, gp(row.netWorth)),
      ]),
    );
  });
}

// ---------- action bar (auto-repeats; no manual collect) ----------
function effDuration(baseMs) {
  const speed = (S.you && S.you.upgrades && S.you.upgrades.speed) || 0;
  return Math.round(baseMs * 0.92 ** speed);
}
function currentActionInfo() {
  if (!S.you || !S.you.currentAction || !S.config) return null;
  const ca = S.you.currentAction;
  if (ca.startsWith("craft:")) {
    const r = S.config.recipes.find((x) => x.id === ca.slice(6));
    return r && { icon: r.icon, label: r.name, baseMs: r.durationMs, yield: `+${r.output.qty} ${iconOf(r.output.resource)}` };
  }
  const a = S.config.actions.find((x) => x.id === ca);
  if (!a) return null;
  const yl = (S.you.upgrades && S.you.upgrades.yield) || 0;
  const yld = a.yieldKind === "gold" ? `+${a.baseYield + 2 * yl} 🪙` : `+${a.baseYield + yl} ${iconOf(a.resource)}`;
  return { icon: a.icon, label: a.name, baseMs: a.baseDurationMs, yield: yld };
}

// The bar fills via a CSS transition (compositor-driven) restarted on each
// cycle, instead of a per-frame JS loop — smoother, cheaper, and it lets the
// page settle between cycles. Called whenever the action/timer changes (onYou).
function updateBar() {
  const info = currentActionInfo();
  const fill = $("ab-fill");
  if (!info || !S.you || S.you.actionStartedAt == null) {
    fill.style.transition = "none";
    fill.style.width = "0%";
    $("ab-icon").textContent = "💤";
    $("ab-label").textContent = "Idle";
    $("ab-yield").textContent = "";
    return;
  }
  $("ab-icon").textContent = info.icon;
  $("ab-label").textContent = info.label;
  $("ab-yield").textContent = info.yield;
  const dur = effDuration(info.baseMs);
  const elapsed = Math.max(0, serverNow() - S.you.actionStartedAt);
  const startPct = Math.min(100, (elapsed / dur) * 100);
  const remaining = Math.max(0, dur - elapsed);
  fill.style.transition = "none";
  fill.style.width = startPct + "%";
  void fill.offsetWidth; // force reflow so the next change animates
  fill.style.transition = `width ${remaining}ms linear`;
  fill.style.width = "100%";
  updateStatus();
}

// Countdown text ticks once a second (a 16ms-per-frame loop would keep the page
// from ever going idle).
function updateStatus() {
  const info = currentActionInfo();
  if (!info || !S.you || S.you.actionStartedAt == null) {
    $("ab-status").textContent = "idle";
    return;
  }
  const remaining = Math.max(0, effDuration(info.baseMs) - (serverNow() - S.you.actionStartedAt));
  const inner = $("actionbar").firstElementChild;
  inner.classList.toggle("ready", remaining <= 60);
  $("ab-status").textContent = remaining <= 60 ? "↻ collecting…" : `↻ ${Math.ceil(remaining / 1000)}s`;
}

// Auto-repeat lives on a timer, not the render loop, so progression continues
// even in a backgrounded tab. One claim is in flight at a time (cleared when its
// `you` arrives); a 3s fallback recovers a lost round-trip.
function autoTick() {
  const info = currentActionInfo();
  if (!info || !S.you || S.you.actionStartedAt == null) return;
  const elapsed = serverNow() - S.you.actionStartedAt;
  if (elapsed >= effDuration(info.baseMs) && (!S.claiming || Date.now() - S.lastClaim > 3000)) {
    S.claiming = true;
    S.lastClaim = Date.now();
    send({ t: "claim" });
  }
}

// ---------- misc ui ----------
function iconOf(resId) {
  const r = S.config && S.config.resources.find((x) => x.id === resId);
  return r ? r.icon : resId;
}
function addNews(text, important) {
  const box = $("news");
  box.prepend(el("div", { class: "item", html: important ? `<b>${text}</b>` : text }));
  while (box.children.length > 30) box.lastChild.remove();
}
function toast(text, kind = "") {
  const t = el("div", { class: "toast " + kind }, text);
  $("toasts").append(t);
  setTimeout(() => t.remove(), 2600);
}

// ---------- boot ----------
function boot() {
  buildListingForms();
  $("book-close").addEventListener("click", closeBook);
  $("new-sell-btn").addEventListener("click", () => toggleForm("sell"));
  $("new-buy-btn").addEventListener("click", () => toggleForm("buy"));
  $("book-modal").addEventListener("click", (e) => {
    if (e.target === $("book-modal")) closeBook();
  });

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
  setInterval(autoTick, 500); // progression, independent of rendering
  setInterval(updateStatus, 1000); // countdown text
}
boot();
