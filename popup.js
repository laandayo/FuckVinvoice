const DEFAULT_SAMPLE = `Giấy A4;Ram;95;70000
Giấy One;Ram;2;85000
Bìa;Ram;2;70000
Bút ký;Cái;17;50000
Bút TL-036;Hộp;2;290000
Túi cúc (mỏng);Cái;50;3000
Túi cúc đựng tài liệu (loại dày);Cái;50;8000
Bàn dập;cái;2;87000
Giấy nhớ;Tệp;15;10000
Kẹp màu;Hộp;6;71000
Bút màu đánh dấu;Cái;2;15000
Kẹp 32 màu;Hộp;10;86000
Kẹp 25 đen;Hộp;6;25000
Băng dán gáy;Lố;3;180000
Cờ tổ quốc, đảng;Lá;2;95000
Bì thư;Tệp;100;600`;

const rawLinesEl = document.getElementById("rawLines");
const csvFileEl = document.getElementById("csvFile");
const divideTaxEl = document.getElementById("divideTax");
const useCommaEl = document.getElementById("useComma");
const statusEl = document.getElementById("status");
const btnFillEl = document.getElementById("btnFill");
const btnClearEl = document.getElementById("btnClear");

function setStatus(msg) {
  statusEl.textContent = msg;
}

function parseNumberFlexible(val) {
  if (typeof val === "number") return val;
  if (!val) return 0;
  let s = String(val).trim().replace(/\s+/g, "");
  if (s.includes(".") && s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(",")) {
    s = s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function parseDelimitedText(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const parsed = [];
  for (const line of lines) {
    if (/^tên\s*hàng/i.test(line) || /^tổng\s*cộng/i.test(line)) continue;
    const parts = (line.includes("\t") ? line.split("\t") : line.split(";")).map((p) => p.trim());
    if (parts.length < 4) continue;
    const [name, unit, qtyRaw, priceRaw, note = ""] = parts;
    const qty = parseNumberFlexible(qtyRaw);
    const origPrice = parseNumberFlexible(priceRaw);
    if (!name) continue;
    parsed.push({ name, unit, qty, origPrice, note });
  }
  return parsed;
}

chrome.storage.local.get(["vinvoice_raw", "vinvoice_div108", "vinvoice_comma"], (res) => {
  rawLinesEl.value = res.vinvoice_raw !== undefined ? res.vinvoice_raw : DEFAULT_SAMPLE;
  if (typeof res.vinvoice_div108 === "boolean") divideTaxEl.checked = res.vinvoice_div108;
  if (typeof res.vinvoice_comma === "boolean") useCommaEl.checked = res.vinvoice_comma;
});

function savePrefs() {
  chrome.storage.local.set({
    vinvoice_raw: rawLinesEl.value,
    vinvoice_div108: divideTaxEl.checked,
    vinvoice_comma: useCommaEl.checked
  });
}

rawLinesEl.addEventListener("input", savePrefs);
divideTaxEl.addEventListener("change", savePrefs);
useCommaEl.addEventListener("change", savePrefs);

csvFileEl.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const items = parseDelimitedText(text);
    if (items.length === 0) {
      setStatus("Không đọc được dòng hợp lệ (cần 4 cột cách nhau bằng dấu ; hoặc Tab).");
      return;
    }
    rawLinesEl.value = items
      .map((it) => `${it.name};${it.unit};${it.qty};${it.origPrice}${it.note ? ";" + it.note : ""}`)
      .join("\n");
    savePrefs();
    setStatus(`Đã đọc ${items.length} mặt hàng từ "${file.name}". Bấm "Điền vào hóa đơn" để chạy.`);
  } catch (err) {
    setStatus("Lỗi đọc file: " + err.message);
  }
});

btnClearEl.addEventListener("click", () => {
  rawLinesEl.value = "";
  savePrefs();
  setStatus("Đã xóa nội dung.");
});

btnFillEl.addEventListener("click", async () => {
  const items = parseDelimitedText(rawLinesEl.value);
  if (items.length === 0) {
    setStatus("Chưa có dữ liệu hợp lệ (cần ít nhất 4 cột phân tách bởi dấu ; hoặc Tab).");
    return;
  }
  savePrefs();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    setStatus("Không tìm thấy tab đang mở.");
    return;
  }

  btnFillEl.disabled = true;
  const payload = {
    items,
    divideTax: divideTaxEl.checked,
    useComma: useCommaEl.checked
  };

  chrome.runtime.sendMessage({ type: "VINVOICE_RUN_IN_TAB", tabId: tab.id, payload }, () => {
    window.close();
  });
});
