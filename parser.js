// Parses the Walmart order page's own print-receipt text into structured
// order data, entirely client-side (no server involved).
//
// This is a JS port of parser.py's normalize_dom_text()/parse_text() from
// the walmart-pdf-order-splitter project - keep the two in sync if the
// page's text format changes again. See that file for the full rationale;
// short version: the print-receipt-layout node gives one field per line
// (name, then status, then "Qty N", then "$price"), and this reshapes that
// into "name status Qty N $price" before parsing it the same way the PDF
// export's flat text is parsed.

const STATUS_WORDS = [
  "You’re all set! No need to return this item",
  "You're all set! No need to return this item",
  "Weight-adjusted",
  "Shopped",
  "Unavailable",
  "Refunded",
  "Out of Stock",
  "Cancelled",
  "Canceled",
];
const UNAVAILABLE_STATUSES = new Set([
  "Unavailable",
  "Refunded",
  "Out of Stock",
  "Cancelled",
  "Canceled",
]);

const NBSP_RE = new RegExp("\\u00A0", "g"); // non-breaking space, as seen in charge labels
const BARE_AMOUNT_RE = /^\$([\d,]+\.\d{2})$/;
const SUBTOTAL_RE = /^Subtotal\s*\$([\d,]+\.\d{2})$/;
const SAVINGS_RE = /^Savings\s*-?\$([\d,]+\.\d{2})$/;
const TOTAL_RE = /^Total\s*\$([\d,]+\.\d{2})$/;
const ORDER_ID_RE = /Order#\s*(\S+)/;
const DATE_RE = /^[A-Z][a-z]{2} \d{2}, \d{4}$/;
// A charge line has a label followed by one or two dollar amounts, e.g.
// "Bag Fee $0.50" or "Free Delivery From Store $8.97 $0.00".
const CHARGE_RE = /^(.+?)\s*\$([\d,]+\.\d{2})(?:\s+\$([\d,]+\.\d{2}))?$/;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const ITEM_RE = new RegExp(
  "^(.+?)\\s*(?:(" +
    STATUS_WORDS.map(escapeRegExp).join("|") +
    "))?\\s+Qty\\s+(\\d+)\\s+\\$([\\d,]+\\.\\d{2})$"
);

function cleanAmount(text) {
  return parseFloat(text.replace(/,/g, ""));
}

function splitLines(text) {
  return text
    .split("\n")
    .map((ln) => ln.replace(NBSP_RE, " ").trim())
    .filter(Boolean);
}

// Reshapes the one-field-per-line print-receipt text into the flat,
// one-line-per-record shape parseFlatText() expects.
function normalizeDomText(text) {
  const lines = splitLines(text);
  const n = lines.length;

  const out = [];
  let pending = []; // name/description/status lines waiting for "Qty N"
  let section = "items";
  // Once past "Temporary hold", stop merging label+amount pairs - that
  // disclaimer paragraph ends in a dollar amount that is not a charge.
  let pastRealCharges = false;
  let i = 0;

  while (i < n) {
    const line = lines[i];

    if (section === "items") {
      if (DATE_RE.test(line) || ORDER_ID_RE.test(line)) {
        out.push(line);
        i += 1;
        continue;
      }

      const qtyMatch = line.match(/^Qty\s+(\d+)$/);
      if (qtyMatch && i + 1 < n && BARE_AMOUNT_RE.test(lines[i + 1])) {
        const qty = qtyMatch[1];
        const price = lines[i + 1].match(BARE_AMOUNT_RE)[1];
        let j = i + 2;
        while (j < n && BARE_AMOUNT_RE.test(lines[j])) j += 1;

        let status = null;
        if (pending.length && STATUS_WORDS.includes(pending[pending.length - 1])) {
          status = pending.pop();
        }
        const name = pending.join(" ").trim();
        pending = [];
        out.push(`${name}${status ? " " + status : ""} Qty ${qty} $${price}`);
        i = j;
        continue;
      }

      if (line === "Subtotal" && i + 1 < n && BARE_AMOUNT_RE.test(lines[i + 1])) {
        out.push(`Subtotal $${lines[i + 1].match(BARE_AMOUNT_RE)[1]}`);
        i += 2;
        section = "charges";
        pending = [];
        continue;
      }

      pending.push(line);
      i += 1;
      continue;
    }

    if (section === "charges") {
      if (line === "Total" && i + 1 < n && BARE_AMOUNT_RE.test(lines[i + 1])) {
        out.push(`Total $${lines[i + 1].match(BARE_AMOUNT_RE)[1]}`);
        i += 2;
        section = "done";
        continue;
      }

      if (line === "Savings" && i + 1 < n && /^-?\$[\d,]+\.\d{2}$/.test(lines[i + 1])) {
        const amount = lines[i + 1].match(/^-?\$([\d,]+\.\d{2})$/)[1];
        out.push(`Savings -$${amount}`);
        i += 2;
        continue;
      }

      if (line === "Temporary hold") {
        pastRealCharges = true;
      }

      if (
        !pastRealCharges &&
        i + 1 < n &&
        BARE_AMOUNT_RE.test(lines[i + 1]) &&
        !BARE_AMOUNT_RE.test(line)
      ) {
        let merged = `${line} $${lines[i + 1].match(BARE_AMOUNT_RE)[1]}`;
        let j = i + 2;
        if (j < n && BARE_AMOUNT_RE.test(lines[j])) {
          merged += ` $${lines[j].match(BARE_AMOUNT_RE)[1]}`;
          j += 1;
        }
        out.push(merged);
        i = j;
        continue;
      }

      out.push(line);
      i += 1;
      continue;
    }

    // section === "done": pass anything remaining through untouched;
    // parseFlatText() stops reading as soon as it sees the Total line above.
    out.push(line);
    i += 1;
  }

  return out.join("\n");
}

function parseFlatText(text) {
  const lines = splitLines(text);
  const n = lines.length;

  let orderId = null;
  let date = null;
  const items = [];
  const charges = [];
  let subtotal = null;
  let savings = null;
  let total = null;

  let section = "items"; // items -> charges -> done
  let i = 0;
  while (i < n) {
    const line = lines[i];

    if (orderId === null) {
      const m = line.match(ORDER_ID_RE);
      if (m) {
        orderId = m[1];
        i += 1;
        continue;
      }
    }
    if (date === null && DATE_RE.test(line)) {
      date = line;
      i += 1;
      continue;
    }

    if (section === "items") {
      const m = line.match(ITEM_RE);
      if (m) {
        items.push({
          name: m[1].trim(),
          status: m[2] || null,
          qty: parseInt(m[3], 10),
          price: cleanAmount(m[4]),
        });
        i += 1;
        while (i < n && BARE_AMOUNT_RE.test(lines[i])) i += 1;
        continue;
      }
      const sm = line.match(SUBTOTAL_RE);
      if (sm) {
        subtotal = cleanAmount(sm[1]);
        section = "charges";
        i += 1;
        if (i < n && SAVINGS_RE.test(lines[i])) {
          savings = cleanAmount(lines[i].match(SAVINGS_RE)[1]);
          i += 1;
          if (i < n && BARE_AMOUNT_RE.test(lines[i])) i += 1;
        }
        continue;
      }
      i += 1;
      continue;
    }

    if (section === "charges") {
      const tm = line.match(TOTAL_RE);
      if (tm) {
        total = cleanAmount(tm[1]);
        section = "done";
        i += 1;
        continue;
      }
      const cm = line.match(CHARGE_RE);
      if (cm) {
        const amount = cleanAmount(cm[3] || cm[2]);
        charges.push({ label: cm[1].trim(), amount });
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }

    break; // section === "done"
  }

  const isUnavailable = (status) => UNAVAILABLE_STATUSES.has(status);
  const billableItems = items.filter((it) => !isUnavailable(it.status));
  const billableItemsTotal =
    Math.round(billableItems.reduce((s, it) => s + it.price, 0) * 100) / 100;
  const extraChargesTotal =
    total === null
      ? Math.round(charges.reduce((s, c) => s + c.amount, 0) * 100) / 100
      : Math.round((total - billableItemsTotal) * 100) / 100;

  return {
    order_id: orderId,
    date,
    items: items.map((it) => ({ ...it, unavailable: isUnavailable(it.status) })),
    charges,
    subtotal,
    savings,
    total,
    billable_items_total: billableItemsTotal,
    extra_charges_total: extraChargesTotal,
  };
}

function parseDomText(text) {
  return parseFlatText(normalizeDomText(text));
}
