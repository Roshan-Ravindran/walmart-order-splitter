"""GUI bill splitter that reads a Walmart "Order details" PDF instead of
scraping the live order page (the Chrome extension's approach), since Walmart
periodically restyles the page and breaks the extension's selectors.

To get the input PDF: open the order on walmart.ca, Ctrl+P / Cmd+P, and
"Save as PDF".

Run:
    pip install -r requirements.txt
    python app.py [path-to-order.pdf]
"""
import json
import sys
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

from parser import ParsedOrder, parse_pdf

STATE_FILE = Path(__file__).parent / "order_state.json"
DEFAULT_FRIENDS = ["Danush", "Roshan"]


def load_all_state() -> dict:
    if STATE_FILE.exists():
        try:
            return json.loads(STATE_FILE.read_text())
        except (json.JSONDecodeError, OSError):
            return {}
    return {}


def save_all_state(state: dict) -> None:
    STATE_FILE.write_text(json.dumps(state, indent=2))


class ItemRow:
    """One item's checkboxes/shares across all friends."""

    def __init__(self, parent, app: "App", index: int, name: str, qty: int, price: float):
        self.app = app
        self.index = index
        self.price = price
        self.checked = {}   # friend -> tk.BooleanVar
        self.shares = {}    # friend -> tk.IntVar

        self.frame = ttk.Frame(parent)
        self.frame.pack(fill="x", pady=2, padx=4)

        label_text = f"{name} (Qty {qty}) - ${price:.2f}"
        ttk.Label(self.frame, text=label_text, wraplength=360, justify="left").pack(
            side="left", anchor="w"
        )

        controls = ttk.Frame(self.frame)
        controls.pack(side="right")

        for friend in app.friends:
            fframe = ttk.Frame(controls)
            fframe.pack(side="left", padx=6)

            checked_var = tk.BooleanVar(value=False)
            share_var = tk.IntVar(value=1)
            self.checked[friend] = checked_var
            self.shares[friend] = share_var

            cb = ttk.Checkbutton(
                fframe, text=friend, variable=checked_var,
                command=lambda f=friend: self._on_change(f),
            )
            cb.pack(side="left")

            share_spin = ttk.Spinbox(
                fframe, from_=1, to=99, width=3, textvariable=share_var,
                command=lambda f=friend: self._on_change(f),
            )
            share_spin.pack(side="left")
            share_var.trace_add("write", lambda *_, f=friend: self._on_change(f))

    def _on_change(self, friend):
        self.app.on_item_changed(self.index)

    def selected_friends(self):
        return [f for f in self.app.friends if self.checked[f].get()]

    def split(self):
        """Returns {friend: dollar_amount} for currently checked friends."""
        selected = self.selected_friends()
        if not selected:
            return {}
        total_shares = sum(max(1, self.shares[f].get() or 1) for f in selected)
        unit = self.price / total_shares
        return {f: round(unit * max(1, self.shares[f].get() or 1), 2) for f in selected}

    def to_state(self):
        return {
            f: {"checked": self.checked[f].get(), "share": self.shares[f].get()}
            for f in self.app.friends
        }

    def from_state(self, state: dict):
        for f, val in state.items():
            if f in self.checked:
                self.checked[f].set(val.get("checked", False))
                self.shares[f].set(val.get("share", 1))


class ChargesRow:
    """Extra charges (bag fee, taxes, delivery, etc.) split equally, no shares."""

    def __init__(self, parent, app: "App", amount: float, breakdown: list[str]):
        self.app = app
        self.amount = amount
        self.checked = {}

        self.frame = ttk.LabelFrame(parent, text="Extra Charges")
        self.frame.pack(fill="x", pady=(10, 2), padx=4)

        desc = " + ".join(breakdown) if breakdown else "none"
        ttk.Label(self.frame, text=f"${amount:.2f}  ({desc})").pack(
            side="left", anchor="w", padx=4, pady=4
        )

        controls = ttk.Frame(self.frame)
        controls.pack(side="right")
        for friend in app.friends:
            checked_var = tk.BooleanVar(value=False)
            self.checked[friend] = checked_var
            ttk.Checkbutton(
                controls, text=friend, variable=checked_var,
                command=lambda f=friend: self.app.on_charges_changed(),
            ).pack(side="left", padx=6)

    def selected_friends(self):
        return [f for f in self.app.friends if self.checked[f].get()]

    def split(self):
        selected = self.selected_friends()
        if not selected:
            return {}
        share = round(self.amount / len(selected), 2)
        return {f: share for f in selected}

    def to_state(self):
        return {f: self.checked[f].get() for f in self.app.friends}

    def from_state(self, state: dict):
        for f, val in state.items():
            if f in self.checked:
                self.checked[f].set(val)


class App:
    def __init__(self, root: tk.Tk, initial_pdf: str | None = None):
        self.root = root
        self.root.title("Walmart Order Splitter (PDF)")
        self.root.geometry("760x640")

        self.friends = list(DEFAULT_FRIENDS)
        self.order: ParsedOrder | None = None
        self.item_rows: list[ItemRow] = []
        self.charges_row: ChargesRow | None = None
        self.all_state = load_all_state()

        self._build_chrome()
        if initial_pdf:
            self.load_pdf(initial_pdf)

    # ---- chrome (top bar, scroll area, bottom bar) ----
    def _build_chrome(self):
        top = ttk.Frame(self.root)
        top.pack(fill="x", padx=8, pady=6)

        ttk.Button(top, text="Open PDF...", command=self.choose_pdf).pack(side="left")
        self.file_label = ttk.Label(top, text="No file loaded")
        self.file_label.pack(side="left", padx=10)

        friends_row = ttk.Frame(self.root)
        friends_row.pack(fill="x", padx=8)
        ttk.Label(friends_row, text="Friends (comma-separated):").pack(side="left")
        self.friends_entry = ttk.Entry(friends_row, width=40)
        self.friends_entry.insert(0, ", ".join(self.friends))
        self.friends_entry.pack(side="left", padx=6)
        ttk.Button(friends_row, text="Update", command=self.update_friends).pack(side="left")

        # scrollable item area
        container = ttk.Frame(self.root)
        container.pack(fill="both", expand=True, padx=8, pady=8)

        canvas = tk.Canvas(container, borderwidth=0, highlightthickness=0)
        scrollbar = ttk.Scrollbar(container, orient="vertical", command=canvas.yview)
        self.items_frame = ttk.Frame(canvas)

        self.items_frame.bind(
            "<Configure>", lambda e: canvas.configure(scrollregion=canvas.bbox("all"))
        )
        canvas.create_window((0, 0), window=self.items_frame, anchor="nw")
        canvas.configure(yscrollcommand=scrollbar.set)

        canvas.pack(side="left", fill="both", expand=True)
        scrollbar.pack(side="right", fill="y")

        def _on_mousewheel(event):
            canvas.yview_scroll(int(-1 * (event.delta / 120)), "units")

        canvas.bind_all("<MouseWheel>", _on_mousewheel)

        # totals
        totals_frame = ttk.Frame(self.root)
        totals_frame.pack(fill="x", padx=8, pady=(0, 6))
        self.total_labels = {}
        for friend in self.friends:
            lbl = ttk.Label(totals_frame, text=f"{friend} Total: $0.00", font=("", 10, "bold"))
            lbl.pack(side="left", padx=12)
            self.total_labels[friend] = lbl

        # bottom buttons
        bottom = ttk.Frame(self.root)
        bottom.pack(fill="x", padx=8, pady=(0, 8))
        ttk.Button(bottom, text="Copy Summary to Clipboard", command=self.copy_summary).pack(
            side="left"
        )
        ttk.Button(
            bottom, text="Clear Saved Selections for this Order", command=self.clear_state
        ).pack(side="left", padx=10)
        self.status_label = ttk.Label(bottom, text="")
        self.status_label.pack(side="left", padx=10)

    # ---- friends management ----
    def update_friends(self):
        raw = self.friends_entry.get()
        new_friends = [f.strip() for f in raw.split(",") if f.strip()]
        if not new_friends:
            messagebox.showerror("Invalid input", "Enter at least one friend name.")
            return
        self.friends = new_friends
        if self.order:
            self.render_order(self.order)

    # ---- pdf loading ----
    def choose_pdf(self):
        path = filedialog.askopenfilename(
            title="Select Walmart order PDF",
            filetypes=[("PDF files", "*.pdf"), ("All files", "*.*")],
        )
        if path:
            self.load_pdf(path)

    def load_pdf(self, path: str):
        try:
            order = parse_pdf(path)
        except Exception as exc:  # noqa: BLE001 - surface any parse failure to the user
            messagebox.showerror("Failed to parse PDF", str(exc))
            return

        if not order.items:
            messagebox.showwarning(
                "No items found",
                "Could not find any line items in this PDF. Make sure it was "
                "exported from the Walmart order details page (Print > Save as PDF).",
            )
        self.file_label.config(text=f"{Path(path).name}  (Order# {order.order_id or '?'})")
        self.render_order(order)

    # ---- rendering ----
    def render_order(self, order: ParsedOrder):
        self.order = order
        for child in self.items_frame.winfo_children():
            child.destroy()
        self.item_rows = []

        for i, item in enumerate(order.items):
            if item.unavailable:
                note = ttk.Label(
                    self.items_frame,
                    text=f"{item.name} (Qty {item.qty}) - {item.status}, not charged, "
                    "excluded from split",
                    foreground="gray",
                    font=("", 9, "italic"),
                    wraplength=700,
                    justify="left",
                )
                note.pack(fill="x", pady=2, padx=4, anchor="w")
                continue
            row = ItemRow(self.items_frame, self, i, item.name, item.qty, item.price)
            self.item_rows.append(row)

        breakdown = [f"{c.label} ${c.amount:.2f}" for c in order.charges]
        self.charges_row = ChargesRow(self.items_frame, self, order.extra_charges_total, breakdown)

        self._rebuild_totals_row()
        self._restore_state()
        self.update_totals()

    def _rebuild_totals_row(self):
        # remove old totals row entirely and add a fresh one before the bottom buttons
        for lbl in self.total_labels.values():
            lbl.destroy()
        self.total_labels = {}

        totals_frame = ttk.Frame(self.root)
        totals_frame.pack(fill="x", padx=8, pady=(0, 6), before=self.status_label.master)
        for friend in self.friends:
            lbl = ttk.Label(totals_frame, text=f"{friend} Total: $0.00", font=("", 10, "bold"))
            lbl.pack(side="left", padx=12)
            self.total_labels[friend] = lbl

    # ---- state persistence ----
    def _order_key(self) -> str | None:
        if not self.order or not self.order.order_id:
            return None
        return self.order.order_id

    def _restore_state(self):
        key = self._order_key()
        if not key or key not in self.all_state:
            return
        saved = self.all_state[key]
        for i, row in enumerate(self.item_rows):
            if str(i) in saved.get("items", {}):
                row.from_state(saved["items"][str(i)])
        if self.charges_row and "charges" in saved:
            self.charges_row.from_state(saved["charges"])

    def _persist_state(self):
        key = self._order_key()
        if not key:
            return
        self.all_state[key] = {
            "items": {str(i): row.to_state() for i, row in enumerate(self.item_rows)},
            "charges": self.charges_row.to_state() if self.charges_row else {},
        }
        save_all_state(self.all_state)

    def clear_state(self):
        key = self._order_key()
        if key and key in self.all_state:
            del self.all_state[key]
            save_all_state(self.all_state)
        if self.order:
            self.render_order(self.order)
        self.status_label.config(text="Cleared saved selections for this order.")

    # ---- totals / callbacks ----
    def on_item_changed(self, index: int):
        self.update_totals()
        self._persist_state()

    def on_charges_changed(self):
        self.update_totals()
        self._persist_state()

    def update_totals(self):
        per_friend = {f: 0.0 for f in self.friends}
        for row in self.item_rows:
            for friend, amount in row.split().items():
                per_friend[friend] += amount
        if self.charges_row:
            for friend, amount in self.charges_row.split().items():
                per_friend[friend] += amount

        for friend, lbl in self.total_labels.items():
            lbl.config(text=f"{friend} Total: ${per_friend.get(friend, 0.0):.2f}")

    # ---- clipboard summary ----
    def copy_summary(self):
        if not self.order:
            return
        lines = []
        per_friend_entries = {f: [] for f in self.friends}
        for row in self.item_rows:
            for friend, amount in row.split().items():
                per_friend_entries[friend].append((row.app.order.items[row.index].name, amount))
        if self.charges_row:
            for friend, amount in self.charges_row.split().items():
                per_friend_entries[friend].append(("Extra Charges", amount))

        for friend in self.friends:
            lines.append(f"{friend}:")
            entries = per_friend_entries[friend]
            if not entries:
                lines.append("  (nothing assigned)")
            for name, amount in entries:
                lines.append(f"  {name} - ${amount:.2f}")
            lines.append("")

        lines.append("Total:")
        for friend in self.friends:
            total = sum(amount for _, amount in per_friend_entries[friend])
            lines.append(f"{friend}: ${total:.2f}")

        text = "\n".join(lines)
        self.root.clipboard_clear()
        self.root.clipboard_append(text)
        self.status_label.config(text="Copied summary to clipboard.")


def main():
    initial_pdf = sys.argv[1] if len(sys.argv) > 1 else None
    root = tk.Tk()
    App(root, initial_pdf)
    root.mainloop()


if __name__ == "__main__":
    main()
