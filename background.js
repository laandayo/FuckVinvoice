chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "VINVOICE_RUN_IN_TAB" && msg.tabId) {
    const { tabId, payload } = msg;
    setTimeout(async () => {
      try {
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          world: "MAIN",
          func: runVInvoiceFillInFocusedPage,
          args: [payload]
        });
      } catch (err) {
        console.error("[V-Invoice AutoFill] Lỗi executeScript:", err);
      }
    }, 150);
    sendResponse({ started: true });
    return true;
  }
});

async function runVInvoiceFillInFocusedPage(payload) {
  const getItemRows = () =>
    Array.from(document.querySelectorAll("tr")).filter((tr) =>
      tr.querySelector('textarea[placeholder="--Lựa chọn--"], textarea.filter-input')
    );

  const initialRows = getItemRows();
  if (initialRows.length === 0) return;

  if (window.__vinvoiceAutoFillLock) return;
  window.__vinvoiceAutoFillLock = true;

  const showToast = (text, bg = "#1e3a8a") => {
    let el = document.getElementById("__vinvoice_toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "__vinvoice_toast";
      Object.assign(el.style, {
        position: "fixed",
        top: "16px",
        right: "16px",
        zIndex: "999999",
        padding: "10px 14px",
        borderRadius: "8px",
        color: "#fff",
        fontFamily: "Arial, sans-serif",
        fontSize: "13px",
        fontWeight: "600",
        boxShadow: "0 4px 12px rgba(0,0,0,0.2)",
        transition: "opacity 0.25s"
      });
      document.body.appendChild(el);
    }
    el.style.background = bg;
    el.style.opacity = "1";
    el.textContent = text;
  };

  try {
    const { items, divideTax, useComma } = payload;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    showToast(`Đang điền ${items.length} mặt hàng vào hóa đơn...`, "#1d4ed8");

    function setTextOrArea(el, val) {
      if (!el) return false;
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      el.focus();
      if (desc && desc.set) desc.set.call(el, String(val));
      else el.value = String(val);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("blur", { bubbles: true }));
      return true;
    }

    // Tìm Angular FormGroup từ __ngContext__ của phần tử bất kỳ trong bảng (chạy trong MAIN world)
    function findInvoiceFormGroup(seedEl) {
      const visited = new Set();
      let cur = seedEl;
      while (cur && cur !== document.body) {
        const ctx = cur.__ngContext__;
        const lView = Array.isArray(ctx) ? ctx : ctx && Array.isArray(ctx.lView) ? ctx.lView : null;
        if (lView) {
          for (const slot of lView) {
            if (!slot || typeof slot !== "object" || slot instanceof Node || visited.has(slot)) continue;
            visited.add(slot);
            if (slot.controls && typeof slot.controls === "object") {
              const keys = Object.keys(slot.controls);
              if (keys.some((k) => k.startsWith("productName-") || k.startsWith("quantity-"))) {
                return slot;
              }
            }
            for (const val of Object.values(slot)) {
              if (val && typeof val === "object" && val.controls && typeof val.controls === "object") {
                const keys = Object.keys(val.controls);
                if (keys.some((k) => k.startsWith("productName-") || k.startsWith("quantity-"))) {
                  return val;
                }
              }
            }
          }
        }
        cur = cur.parentElement;
      }
      return null;
    }

    // Điền Tên hàng hóa vào widget autocomplete textarea#movies + đồng bộ FormControl productName-*
    async function fillProductNameComplete(row, td, name, formGroup) {
      const ta = td?.querySelector("textarea#movies, textarea.filter-input, textarea");
      if (!ta) return;

      const target = String(name);
      const desc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");

      ta.focus();
      if (desc && desc.set) desc.set.call(ta, "");
      else ta.value = "";
      ta.dispatchEvent(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true }));
      await sleep(8);

      // Gõ từng ký tự bằng InputEvent + keyup để component autocomplete nhận diện text nhập vào
      let typed = "";
      for (const ch of target) {
        typed += ch;
        if (desc && desc.set) desc.set.call(ta, typed);
        else ta.value = typed;
        ta.dispatchEvent(new InputEvent("input", { data: ch, inputType: "insertText", bubbles: true }));
        ta.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
      }

      ta.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(35);

      // Đóng danh sách gợi ý nếu đang mở nhưng vẫn giữ text tự nhập
      const dropdownItems = Array.from(
        document.querySelectorAll(".dropdown-menu li, .dropdown-item, ul.suggestions li, .autocomplete-suggestions div")
      ).filter((el) => el.offsetParent !== null);

      const exactMatch = dropdownItems.find(
        (el) => el.textContent.trim().toLowerCase() === target.toLowerCase()
      );
      if (exactMatch) {
        exactMatch.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        exactMatch.click();
      } else {
        ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      }

      ta.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      ta.dispatchEvent(new Event("blur", { bubbles: true }));

      // Đồng bộ trực tiếp vào Angular FormControl productName-<suffix> để vượt qua kiểm tra required khi bấm Lập hóa đơn nháp
      const fg = formGroup || findInvoiceFormGroup(row);
      if (fg && fg.controls) {
        // Lấy suffix từ các control cùng dòng (vd: quantity-3 -> suffix = "-3")
        const namedEl = row.querySelector('[name^="quantity-"], [name^="unitName-"], [name^="price-"]');
        const suffixMatch = namedEl?.name?.match(/(-\d+)$/);
        const ctrlKey = suffixMatch ? `productName${suffixMatch[1]}` : null;
        const ctrl = ctrlKey ? fg.controls[ctrlKey] : null;
        if (ctrl && typeof ctrl.setValue === "function") {
          if (!ctrl.value || String(ctrl.value).trim() !== target) {
            ctrl.setValue(target);
          }
          if (typeof ctrl.markAsDirty === "function") ctrl.markAsDirty();
          if (typeof ctrl.markAsTouched === "function") ctrl.markAsTouched();
          if (typeof ctrl.updateValueAndValidity === "function") ctrl.updateValueAndValidity();
        }
      }
    }

    // Giữ nguyên logic nhập số chuẩn của v2.2 (giúp định dạng 64.814,81 và tự tính Thành tiền)
    async function typeSmartNumber(el, str) {
      if (!el) return;
      el.focus();
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(10);

      for (const ch of String(str)) {
        const prevVal = el.value || "";
        const code = ch === "," ? "Comma" : ch === "." ? "Period" : `Digit${ch}`;

        el.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: ch,
            code,
            bubbles: true
          })
        );
        el.dispatchEvent(
          new KeyboardEvent("keypress", {
            key: ch,
            charCode: ch.charCodeAt(0),
            keyCode: ch.charCodeAt(0),
            bubbles: true
          })
        );

        if ((el.value || "") === prevVal) {
          el.value = prevVal + ch;
        }

        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent("keyup", { key: ch, code, bubbles: true }));
        await sleep(18);
      }

      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    }

    const addBtn = Array.from(document.querySelectorAll("button, a")).find((el) =>
      /thêm hàng hóa/i.test(el.textContent || "")
    );

    let rows = initialRows;
    let guard = 0;
    while (rows.length < items.length && addBtn && guard < 100) {
      addBtn.click();
      await sleep(200);
      rows = getItemRows();
      guard++;
    }

    const formGroup = findInvoiceFormGroup(rows[0]);
    const sep = useComma ? "," : ".";
    let filledCount = 0;

    for (let i = 0; i < items.length; i++) {
      const row = rows[i];
      if (!row) break;

      const item = items[i];
      const rawPrice = divideTax ? item.origPrice / 1.08 : item.origPrice;
      const p2 = Number(rawPrice.toFixed(2));
      const priceStr = p2.toFixed(2).replace(".", sep);
      const qtyStr = String(item.qty).replace(".", sep);
      const tds = Array.from(row.querySelectorAll("td"));

      // 1. Tên hàng hóa (kèm cập nhật FormControl productName-*)
      await fillProductNameComplete(row, tds[2], item.name, formGroup);

      // 2. Đơn vị tính
      setTextOrArea(tds[3]?.querySelector("textarea, input"), item.unit);

      // 3. Số lượng
      const qtyEl = tds[4]?.querySelector("input");
      await typeSmartNumber(qtyEl, qtyStr);

      // 4. Đơn giá
      const priceEl = tds[5]?.querySelector("input");
      await typeSmartNumber(priceEl, priceStr);

      // 5. Ghi chú (nếu có)
      if (item.note) {
        setTextOrArea(tds[7]?.querySelector("textarea, input"), item.note);
      }

      filledCount++;
      await sleep(40);
    }

    // Kiểm tra lại xem còn control productName-* nào bị lỗi required không
    const finalFg = formGroup || findInvoiceFormGroup(rows[0]);
    let remainingInvalid = 0;
    if (finalFg && finalFg.controls) {
      for (const [k, c] of Object.entries(finalFg.controls)) {
        if (k.startsWith("productName-") && c && c.invalid) {
          remainingInvalid++;
        }
      }
    }

    if (remainingInvalid === 0) {
      showToast(`Hoàn tất điền ${filledCount}/${items.length} mặt hàng (đã xác nhận tên hàng)!`, "#15803d");
    } else {
      showToast(`Đã điền ${filledCount}/${items.length} dòng (còn ${remainingInvalid} tên hàng chưa đồng bộ).`, "#b45309");
    }

    setTimeout(() => {
      const el = document.getElementById("__vinvoice_toast");
      if (el) el.style.opacity = "0";
    }, 4000);
  } finally {
    window.__vinvoiceAutoFillLock = false;
  }
}
