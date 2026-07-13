// Order Splitter split UI, bundled into the extension - no server involved.
// popup.js drops { text, total } into localStorage under "pendingOrder"
// before opening this page; parser.js (loaded before this script) turns
// that into structured order data entirely in the browser.

const fileNameLabel = document.getElementById("file-name");
const rawTextBox = document.getElementById("raw-text-box");
const textPlaceholder = document.getElementById("text-placeholder");

const friendsInput = document.getElementById("friends-input");
const updateFriendsBtn = document.getElementById("update-friends-btn");

const emptyState = document.getElementById("empty-state");
const orderMetaEl = document.getElementById("order-meta");
const itemsListEl = document.getElementById("items-list");
const chargesCardEl = document.getElementById("charges-card");
const totalsRowEl = document.getElementById("totals-row");
const actionsRowEl = document.getElementById("actions-row");
const summarySectionEl = document.getElementById("summary-section");
const summaryBoxEl = document.getElementById("summary-box");
const statusMsgEl = document.getElementById("status-msg");

const copyBtn = document.getElementById("copy-btn");
const clearBtn = document.getElementById("clear-btn");

let friends = loadFriends();
let order = null; // parsed order data, from parseDomText()
let itemState = []; // per-item: { [friend]: { checked: bool, share: number } }
let chargesState = {}; // { [friend]: bool }

friendsInput.value = friends.join(", ");

function loadFriends() {
  try {
    const saved = JSON.parse(localStorage.getItem("friends"));
    if (Array.isArray(saved) && saved.length) return saved;
  } catch (e) {
    /* fall through to default */
  }
  return ["Danush", "Roshan"];
}

function saveFriends() {
  localStorage.setItem("friends", JSON.stringify(friends));
}

function stateKey(orderId) {
  return `order-${orderId}`;
}

function loadOrderState(orderId) {
  try {
    return JSON.parse(localStorage.getItem(stateKey(orderId))) || null;
  } catch (e) {
    return null;
  }
}

function persistState() {
  if (!order || !order.order_id) return;
  const payload = { items: {}, charges: chargesState };
  itemState.forEach((s, idx) => {
    if (s) payload.items[idx] = s;
  });
  localStorage.setItem(stateKey(order.order_id), JSON.stringify(payload));
}

function money(n) {
  return `$${(Math.round(n * 100) / 100).toFixed(2)}`;
}

// ---- bootstrap from the extension handoff ----

function loadPendingOrder() {
  let pending;
  try {
    pending = JSON.parse(localStorage.getItem("pendingOrder"));
  } catch (e) {
    pending = null;
  }

  if (!pending || !pending.text) {
    return; // leave the empty-state placeholders showing
  }

  let parsed;
  try {
    parsed = parseDomText(pending.text);
  } catch (e) {
    setStatus(`Failed to parse the order: ${e.message}`, true);
    return;
  }

  if (!parsed.items.length) {
    setStatus(
      "No line items found in the page text. Make sure you're on a Walmart order details page.",
      true
    );
    return;
  }

  order = parsed;
  order.raw_text = pending.text;
  itemState = order.items.map(() => null);
  chargesState = {};

  fileNameLabel.textContent = `Order ${order.order_id || "unknown"}`;
  rawTextBox.hidden = false;
  rawTextBox.textContent = pending.text;
  textPlaceholder.hidden = true;

  renderOrder();
}

loadPendingOrder();

// ---- friends ----

updateFriendsBtn.addEventListener("click", () => {
  const parsed = friendsInput.value
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);
  if (!parsed.length) {
    setStatus("Enter at least one friend name.", true);
    return;
  }
  friends = parsed;
  saveFriends();
  if (order) renderOrder();
});

// ---- rendering ----

function renderOrder() {
  emptyState.hidden = true;
  orderMetaEl.hidden = false;
  totalsRowEl.hidden = false;
  actionsRowEl.hidden = false;
  summarySectionEl.hidden = false;

  renderMeta();
  renderItems();
  renderCharges();

  const saved = loadOrderState(order.order_id);
  if (saved) restoreState(saved);

  updateAll();
}

function renderMeta() {
  orderMetaEl.innerHTML = "";
  const fields = [
    ["Order#", order.order_id || "unknown"],
    ["Date", order.date || "unknown"],
    ["Total charged", order.total != null ? money(order.total) : "?"],
  ];
  if (order.savings) fields.push(["Savings", money(order.savings)]);
  fields.forEach(([label, value]) => {
    const span = document.createElement("span");
    const b = document.createElement("b");
    b.textContent = `${label}: `;
    span.appendChild(b);
    span.appendChild(document.createTextNode(value));
    orderMetaEl.appendChild(span);
  });
}

function renderItems() {
  itemsListEl.innerHTML = "";
  order.items.forEach((item, idx) => {
    if (item.unavailable) {
      const div = document.createElement("div");
      div.className = "unavailable-row";
      div.textContent = `${item.name} (Qty ${item.qty}) — ${item.status}, not charged, excluded from split`;
      itemsListEl.appendChild(div);
      return;
    }

    itemState[idx] = itemState[idx] || {};
    friends.forEach((f) => {
      if (!itemState[idx][f]) itemState[idx][f] = { checked: false, share: 1 };
    });

    const row = document.createElement("div");
    row.className = "item-row";

    const info = document.createElement("div");
    info.className = "item-info";

    const qtyBadge = document.createElement("span");
    qtyBadge.className = "qty-badge" + (item.qty > 1 ? " qty-multi" : "");
    qtyBadge.textContent = item.qty > 1 ? `×${item.qty}` : "Qty 1";
    info.appendChild(qtyBadge);

    const name = document.createElement("span");
    name.className = "item-name";
    name.textContent = item.name;
    info.appendChild(name);

    const price = document.createElement("span");
    price.className = "item-price";
    price.textContent = money(item.price);
    info.appendChild(price);

    if (item.qty > 1) {
      const hint = document.createElement("span");
      hint.className = "unit-price-hint";
      hint.textContent = `(${money(item.price / item.qty)} each)`;
      info.appendChild(hint);
    }

    row.appendChild(info);

    const controls = document.createElement("div");
    controls.className = "friend-controls";
    friends.forEach((friend) => {
      controls.appendChild(buildFriendControl(idx, friend, true));
    });
    row.appendChild(controls);

    itemsListEl.appendChild(row);
  });
}

function buildFriendControl(idx, friend, withShare) {
  const wrap = document.createElement("label");
  wrap.className = "friend-control";

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = itemState[idx][friend].checked;
  checkbox.addEventListener("change", () => {
    itemState[idx][friend].checked = checkbox.checked;
    if (shareInput) shareInput.disabled = !checkbox.checked;
    updateAll();
  });
  wrap.appendChild(checkbox);

  const label = document.createElement("span");
  label.textContent = friend;
  wrap.appendChild(label);

  let shareInput = null;
  if (withShare) {
    shareInput = document.createElement("input");
    shareInput.type = "number";
    shareInput.min = "1";
    shareInput.value = itemState[idx][friend].share;
    shareInput.disabled = !checkbox.checked;
    shareInput.addEventListener("input", () => {
      const val = Math.max(1, parseInt(shareInput.value, 10) || 1);
      itemState[idx][friend].share = val;
      updateAll();
    });
    wrap.appendChild(shareInput);
  }

  return wrap;
}

function renderCharges() {
  chargesCardEl.innerHTML = "";
  chargesCardEl.hidden = false;

  friends.forEach((f) => {
    if (!(f in chargesState)) chargesState[f] = false;
  });

  const header = document.createElement("div");
  header.className = "charges-header";
  const h3 = document.createElement("h3");
  h3.textContent = "Extra Charges";
  const amount = document.createElement("span");
  amount.className = "charges-amount";
  amount.textContent = money(order.extra_charges_total);
  header.appendChild(h3);
  header.appendChild(amount);
  chargesCardEl.appendChild(header);

  const breakdown = document.createElement("div");
  breakdown.className = "charges-breakdown";
  breakdown.textContent = order.charges.length
    ? order.charges.map((c) => `${c.label} ${money(c.amount)}`).join("  +  ")
    : "no itemized charges found";
  chargesCardEl.appendChild(breakdown);

  const controls = document.createElement("div");
  controls.className = "friend-controls";
  controls.style.marginTop = "10px";
  friends.forEach((friend) => {
    const wrap = document.createElement("label");
    wrap.className = "friend-control";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = chargesState[friend];
    checkbox.addEventListener("change", () => {
      chargesState[friend] = checkbox.checked;
      updateAll();
    });
    const label = document.createElement("span");
    label.textContent = friend;
    wrap.appendChild(checkbox);
    wrap.appendChild(label);
    controls.appendChild(wrap);
  });
  chargesCardEl.appendChild(controls);
}

function restoreState(saved) {
  Object.entries(saved.items || {}).forEach(([idx, friendMap]) => {
    if (itemState[idx]) {
      Object.entries(friendMap).forEach(([friend, val]) => {
        if (itemState[idx][friend]) itemState[idx][friend] = val;
      });
    }
  });
  Object.entries(saved.charges || {}).forEach(([friend, checked]) => {
    if (friend in chargesState) chargesState[friend] = checked;
  });
  // re-render controls with restored values
  renderItems();
  renderCharges();
}

// ---- computation ----

function splitItem(idx) {
  const item = order.items[idx];
  const state = itemState[idx];
  if (!state) return {};
  const selected = friends.filter((f) => state[f] && state[f].checked);
  if (!selected.length) return {};
  const totalShares = selected.reduce((sum, f) => sum + Math.max(1, state[f].share), 0);
  const unit = item.price / totalShares;
  const result = {};
  selected.forEach((f) => {
    result[f] = Math.round(unit * Math.max(1, state[f].share) * 100) / 100;
  });
  return result;
}

function splitCharges() {
  const selected = friends.filter((f) => chargesState[f]);
  if (!selected.length) return {};
  const share = Math.round((order.extra_charges_total / selected.length) * 100) / 100;
  const result = {};
  selected.forEach((f) => (result[f] = share));
  return result;
}

function updateAll() {
  updateTotals();
  updateSummary();
  persistState();
}

function updateTotals() {
  totalsRowEl.innerHTML = "";
  const totals = {};
  friends.forEach((f) => (totals[f] = 0));

  order.items.forEach((item, idx) => {
    if (item.unavailable) return;
    const split = splitItem(idx);
    Object.entries(split).forEach(([f, amt]) => (totals[f] += amt));
  });
  Object.entries(splitCharges()).forEach(([f, amt]) => (totals[f] += amt));

  friends.forEach((friend) => {
    const div = document.createElement("div");
    div.className = "total-item";
    div.textContent = `${friend}: `;
    const amt = document.createElement("span");
    amt.className = "amount";
    amt.textContent = money(totals[friend]);
    div.appendChild(amt);
    totalsRowEl.appendChild(div);
  });
}

function buildSummaryText() {
  const perFriendEntries = {};
  friends.forEach((f) => (perFriendEntries[f] = []));

  order.items.forEach((item, idx) => {
    if (item.unavailable) return;
    const split = splitItem(idx);
    Object.entries(split).forEach(([f, amt]) => {
      perFriendEntries[f].push(`  ${item.name} - ${money(amt)}`);
    });
  });
  Object.entries(splitCharges()).forEach(([f, amt]) => {
    perFriendEntries[f].push(`  Extra Charges - ${money(amt)}`);
  });

  const lines = [];
  friends.forEach((friend) => {
    lines.push(`${friend}:`);
    if (!perFriendEntries[friend].length) {
      lines.push("  (nothing assigned)");
    } else {
      lines.push(...perFriendEntries[friend]);
    }
    lines.push("");
  });

  lines.push("Total:");
  friends.forEach((friend) => {
    const total = perFriendEntries[friend].reduce((sum, line) => {
      const match = line.match(/\$([\d.]+)$/);
      return sum + (match ? parseFloat(match[1]) : 0);
    }, 0);
    lines.push(`${friend}: ${money(total)}`);
  });

  return lines.join("\n");
}

function updateSummary() {
  summaryBoxEl.textContent = buildSummaryText();
}

// ---- actions ----

copyBtn.addEventListener("click", () => {
  navigator.clipboard
    .writeText(summaryBoxEl.textContent)
    .then(() => setStatus("Copied summary to clipboard."))
    .catch(() => setStatus("Couldn't access clipboard.", true));
});

clearBtn.addEventListener("click", () => {
  if (!order || !order.order_id) return;
  localStorage.removeItem(stateKey(order.order_id));
  itemState = order.items.map(() => null);
  chargesState = {};
  renderItems();
  renderCharges();
  updateAll();
  setStatus("Cleared saved selections for this order.");
});

function setStatus(msg, isError) {
  statusMsgEl.textContent = msg;
  statusMsgEl.style.color = isError ? "var(--danger)" : "";
}
