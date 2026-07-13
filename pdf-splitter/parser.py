"""Parses a Walmart "Order details" PDF (the one you get from the browser's
Print > Save as PDF on the order page) into structured order data.

The print view is plain, stable text - unlike the live order page, Walmart
doesn't restyle it every few months, so this is a much sturdier extraction
source than scraping the DOM.

A few quirks of the print export that this parser accounts for:

- Each item line may carry a fulfillment status before "Qty" (e.g. "Shopped",
  "Weight-adjusted", "Unavailable", "You're all set! No need to return this
  item"). "Unavailable"/"Refunded"/etc. mean the item was never actually
  charged, so those are excluded from the splittable item list.
- Substituted/weight-adjusted items sometimes have 1-2 extra bare "$X.XX"
  lines directly after them (a duplicated strikethrough original-price
  render) which aren't separate items or charges and must be skipped.
- A "Savings -$X.XX" line (with a bare restated subtotal line right after
  it) sits between the pre-savings Subtotal and the actual charges - it's
  not a charge either.
- Item prices as printed are already post-discount, so the reliable way to
  get the total of non-itemized charges (bag fee, taxes, delivery, etc.) is
  Total minus the sum of billable item prices, rather than trusting the
  "Subtotal" line (which is pre-savings) or summing charge lines (new fee
  types could appear that we don't otherwise recognize).
"""
import re
from dataclasses import dataclass, field

from pypdf import PdfReader

STATUS_WORDS = [
    "You’re all set! No need to return this item",
    "You're all set! No need to return this item",
    "Weight-adjusted",
    "Shopped",
    "Unavailable",
    "Refunded",
    "Out of Stock",
    "Cancelled",
    "Canceled",
]
UNAVAILABLE_STATUSES = {"Unavailable", "Refunded", "Out of Stock", "Cancelled", "Canceled"}

_STATUS_ALTERNATION = "|".join(re.escape(s) for s in STATUS_WORDS)
ITEM_RE = re.compile(
    r"^(?P<name>.+?)\s*(?:(?P<status>" + _STATUS_ALTERNATION + r"))?"
    r"\s+Qty\s+(?P<qty>\d+)\s+\$(?P<price>[\d,]+\.\d{2})$"
)
BARE_AMOUNT_RE = re.compile(r"^\$([\d,]+\.\d{2})$")
SUBTOTAL_RE = re.compile(r"^Subtotal\s*\$([\d,]+\.\d{2})$")
SAVINGS_RE = re.compile(r"^Savings\s*-?\$([\d,]+\.\d{2})$")
TOTAL_RE = re.compile(r"^Total\s*\$([\d,]+\.\d{2})$")
ORDER_ID_RE = re.compile(r"Order#\s*(\S+)")
DATE_RE = re.compile(r"^[A-Z][a-z]{2} \d{2}, \d{4}$")
# A charge line has a label followed by one or two dollar amounts, e.g.
# "Bag Fee $0.50" or "Free Delivery From Store $8.97 $0.00" (strikethrough
# original price followed by what was actually charged).
CHARGE_RE = re.compile(r"^(.+?)\s*\$([\d,]+\.\d{2})(?:\s+\$([\d,]+\.\d{2}))?$")


@dataclass
class OrderItem:
    name: str
    qty: int
    price: float
    status: str | None = None

    @property
    def unavailable(self) -> bool:
        return self.status in UNAVAILABLE_STATUSES


@dataclass
class Charge:
    label: str
    amount: float


@dataclass
class ParsedOrder:
    order_id: str | None
    date: str | None
    items: list[OrderItem] = field(default_factory=list)
    charges: list[Charge] = field(default_factory=list)
    subtotal: float | None = None  # pre-savings, as printed - informational only
    savings: float | None = None
    total: float | None = None

    @property
    def billable_items(self) -> list[OrderItem]:
        return [i for i in self.items if not i.unavailable]

    @property
    def billable_items_total(self) -> float:
        return round(sum(i.price for i in self.billable_items), 2)

    @property
    def extra_charges_total(self) -> float:
        if self.total is None:
            return round(sum(c.amount for c in self.charges), 2)
        return round(self.total - self.billable_items_total, 2)


def _clean_amount(text: str) -> float:
    return float(text.replace(",", ""))


def parse_pdf(path: str) -> ParsedOrder:
    reader = PdfReader(path)
    text = "\n".join(page.extract_text() or "" for page in reader.pages)
    return parse_text(text)


def parse_text(text: str) -> ParsedOrder:
    lines = [ln.replace("\xa0", " ").strip() for ln in text.splitlines()]
    lines = [ln for ln in lines if ln]

    order_id = None
    date = None
    items: list[OrderItem] = []
    charges: list[Charge] = []
    subtotal = None
    savings = None
    total = None

    section = "items"  # items -> charges -> done
    i = 0
    while i < len(lines):
        line = lines[i]

        if order_id is None:
            m = ORDER_ID_RE.search(line)
            if m:
                order_id = m.group(1)
                i += 1
                continue
        if date is None and DATE_RE.match(line):
            date = line
            i += 1
            continue

        if section == "items":
            m = ITEM_RE.match(line)
            if m:
                items.append(
                    OrderItem(
                        m.group("name").strip(),
                        int(m.group("qty")),
                        _clean_amount(m.group("price")),
                        m.group("status"),
                    )
                )
                i += 1
                # Skip duplicated bare-price artifact lines that sometimes
                # follow a substituted/weight-adjusted item.
                while i < len(lines) and BARE_AMOUNT_RE.match(lines[i]):
                    i += 1
                continue
            m = SUBTOTAL_RE.match(line)
            if m:
                subtotal = _clean_amount(m.group(1))
                section = "charges"
                i += 1
                # "Savings -$X.XX" followed by a bare restated subtotal line
                # can appear here; neither is a real charge.
                if i < len(lines) and SAVINGS_RE.match(lines[i]):
                    savings = _clean_amount(SAVINGS_RE.match(lines[i]).group(1))
                    i += 1
                    if i < len(lines) and BARE_AMOUNT_RE.match(lines[i]):
                        i += 1
                continue
            # date/order# lines or anything else before Subtotal are ignored
            i += 1
            continue

        if section == "charges":
            m = TOTAL_RE.match(line)
            if m:
                total = _clean_amount(m.group(1))
                section = "done"
                i += 1
                continue
            m = CHARGE_RE.match(line)
            if m:
                label, first_amount, second_amount = m.groups()
                amount = _clean_amount(second_amount if second_amount else first_amount)
                charges.append(Charge(label.strip(), amount))
                i += 1
                continue
            i += 1
            continue

        # section == "done": ignore Temporary hold / payment method / disclaimer text
        break

    return ParsedOrder(
        order_id=order_id,
        date=date,
        items=items,
        charges=charges,
        subtotal=subtotal,
        savings=savings,
        total=total,
    )
