# PDF Order Splitter

A desktop GUI that splits a Walmart order between friends by reading the
order's exported PDF, instead of scraping the live order page (which is
what the Chrome extension in the rest of this repo does).

Walmart restyles the order page every so often, which breaks the
extension's DOM selectors. The "Order details" print/PDF export is plain,
stable text, so parsing it is much less fragile.

## Getting the input PDF

On the Walmart order details page: `Ctrl+P` (or `Cmd+P`) -> "Save as PDF".

## Setup

```
pip install -r requirements.txt
python app.py [optional path to order.pdf]
```

## What it handles

- Items, quantities, and prices.
- Extra charges (bag fee, taxes, delivery, etc.) as a single splittable lump,
  computed as `Total - sum(billable item prices)` so it stays correct even
  if Walmart adds a new fee type this doesn't explicitly recognize.
- Items marked "Unavailable"/"Refunded"/"Out of Stock"/"Canceled" are shown
  but excluded from the split - they were never actually charged.
- Items marked "Shopped", "Weight-adjusted", or "You're all set, no need to
  return this item" are ordinary billable items and are split normally.
- Per-friend checkboxes and share counts per item, same model as the
  Chrome extension.
- Selections are saved per Order# next to `app.py` in `order_state.json`,
  so reopening the same order's PDF restores your split.
- "Copy Summary to Clipboard" produces the same per-friend breakdown +
  totals text format as the extension's "Copy Data" button.

## Notes

`order_state.json` and any PDFs you drop in a local `bills/` folder contain
personal order data and are gitignored - keep it that way.
