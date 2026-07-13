// Reads the order details straight from the page's own print-receipt text
// (the same DOM node Walmart uses for its print/PDF stylesheet), hands it
// off to the bundled split.html page via localStorage, and opens it. No
// server, no terminal commands - everything runs inside the extension.
//
// This deliberately avoids scraping individual price/name elements - those
// selectors are what broke every time Walmart restyled the page - since the
// print-receipt block has stayed stable across those redesigns.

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
        // has it, so pull it from there too and let split.js reconcile.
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

    localStorage.setItem("pendingOrder", JSON.stringify({ text, ts: Date.now() }));
    await chrome.tabs.create({ url: chrome.runtime.getURL("split.html") });
    statusEl.textContent = "Opened in Order Splitter.";
  } catch (err) {
    statusEl.textContent = `Something went wrong: ${err.message}`;
  } finally {
    splitBtn.disabled = false;
  }
});
