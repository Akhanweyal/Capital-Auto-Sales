import { signedDocUrl } from "./documents.js";
import { pdfPageImages } from "./auctionDoc.js";

const toDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = reject;
    r.readAsDataURL(blob);
  });

// One stored document as printable page pictures: a photo is one page, a PDF
// is one picture per page. Throws if the file can't be fetched or shown (for
// example an iPhone HEIC photo a desktop browser can't display) — the caller
// lists that document on the cover sheet as "print it from its own View link"
// instead of leaving it out silently.
export async function loadDocumentPages(doc) {
  const url = await signedDocUrl(doc.path, 600);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch failed (${res.status})`);
  const blob = await res.blob();
  const isPdf = /pdf/i.test(blob.type) || /\.pdf$/i.test(doc.file_name || "");
  if (isPdf) {
    const { images, total } = await pdfPageImages(blob);
    return { pages: images, total, truncated: total > images.length };
  }
  if (/^image\//i.test(blob.type)) {
    const src = await toDataUrl(blob);
    const img = new Image();
    img.src = src;
    await img.decode();
    return { pages: [src], total: 1, truncated: false };
  }
  throw new Error("unsupported file type");
}

// Print one stored document straight from the site: it is turned into page
// pictures and sent to the browser's print dialog through a hidden frame, so
// the person never has to download or open the file first.
export async function printStoredDocument(doc) {
  const { pages } = await loadDocumentPages(doc);
  const name = String(doc.label || doc.file_name || "Document").replace(/[<>&"]/g, "");
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const d = frame.contentDocument;
  d.open();
  d.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title><style>` +
      `@page{margin:.4in}html,body{margin:0}` +
      `img{display:block;width:100%;max-height:10.1in;object-fit:contain;page-break-after:always}` +
      `img:last-child{page-break-after:auto}</style></head><body>` +
      pages.map((src) => `<img src="${src}" alt="">`).join("") +
      `</body></html>`
  );
  d.close();
  await Promise.all(Array.from(d.images).map((im) => (im.decode ? im.decode().catch(() => {}) : Promise.resolve())));
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.remove(), 120000);
}
