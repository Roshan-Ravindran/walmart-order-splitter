// Reads the order details straight from the page's own print-receipt text
// (the same DOM node Walmart uses for its print/PDF stylesheet), sends it to
// the local Order Splitter app for parsing, and opens the split UI for it.
// This deliberately avoids scraping individual price/name elements - those
// selectors are what broke every time Walmart restyled the page - since the
// print-receipt block has stayed stable across those redesigns.

const SERVER_URL = "http://127.0.0.1:5000";

const splitBtn = document.getElementById("split-btn");
const statusEl = document.getElementById("status");

splitBtn.addEventListener("click", async () => {
  splitBtn.disabled = true;
  statusEl.textContent = "Reading order from the page...";

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    const injectionResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        // Deliberately not using .innerText here: it depends on CSS layout
        // (block vs inline, visibility) to decide where line breaks go, and
        // that's exactly the kind of thing Walmart changes across redesigns.
        // Walking the actual text nodes gives one field per line regardless
        // of how the page happens to be styled.
        function fieldsOf(root) {
          const lines = [];
          (function walk(node) {
            if (node.nodeType === Node.TEXT_NODE) {
              const t = node.textContent.trim();
              if (t) lines.push(t);
              return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            if (window.getComputedStyle(node).display === "none") return;
            node.childNodes.forEach(walk);
          })(root);
          return lines.join("\n");
        }

        const receipt = document.querySelector('[data-testid="print-receipt-layout"]');
        if (!receipt) return null;

        // The print block sometimes omits an explicit "Total" line when
        // Total equals Subtotal exactly; the live summary element always
        // has it, so pull it from there too and let the server reconcile.
        let total = null;
        const totalEl = document.querySelector(".bill-order-total-payment");
        if (totalEl) {
          const m = totalEl.textContent.match(/\$([\d,]+\.\d{2})/);
          if (m) total = m[1];
        }
        return { text: fieldsOf(receipt), total };
      },
    });

    const result = injectionResults && injectionResults[0] && injectionResults[0].result;
    if (!result || !result.text) {
      statusEl.textContent =
        "No order details found. Make sure you're on a Walmart order details page.";
      return;
    }

    let text = result.text;
    if (result.total) {
      text += `\nTotal\n$${result.total}`;
    }

    statusEl.textContent = "Sending to Order Splitter...";
    const res = await fetch(`${SERVER_URL}/api/parse-text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to parse this order.");

    await chrome.tabs.create({
      url: `${SERVER_URL}/?order=${encodeURIComponent(data.order_id)}`,
    });
    statusEl.textContent = "Opened in Order Splitter.";
  } catch (err) {
    statusEl.textContent = `${err.message} (Is the Order Splitter app running at ${SERVER_URL}?)`;
  } finally {
    splitBtn.disabled = false;
  }
});
