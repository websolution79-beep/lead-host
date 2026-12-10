import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";

export async function downloadMarketplaceEstimatePdf(report: HTMLElement, leadTitle: string) {
  const [logo] = await Promise.all([inlineLogo(report), document.fonts.ready]);
  const bounds = report.getBoundingClientRect();
  const scale = 2;
  const blockEnds = Array.from(report.children, (element) => Math.round((element.getBoundingClientRect().bottom - bounds.top) * scale));
  const canvas = await html2canvas(report, {
    scale,
    backgroundColor: "#ffffff",
    logging: false,
    onclone(clonedDocument, clonedReport) {
      normalizeReportColors(clonedDocument, clonedReport);
      if (logo) {
        const image = clonedReport.querySelector("img");
        if (image) image.src = logo;
      }
    },
  });

  const pdf = new jsPDF({ format: "a4", unit: "mm", compress: true });
  const margin = 8;
  const width = pdf.internal.pageSize.getWidth() - 2 * margin;
  const height = pdf.internal.pageSize.getHeight() - 2 * margin;
  const minScale = width / canvas.width;
  // Fit ordinary reports on one page. Break longer ones at section ends where possible.
  const fitTolerance = bounds.width < 520 ? 2.25 : 1.15;
  const ratio = canvas.height * minScale <= height * fitTolerance
    ? Math.min(minScale, height / canvas.height)
    : minScale;
  const maxRows = Math.floor(height / ratio);
  const x = (pdf.internal.pageSize.getWidth() - canvas.width * ratio) / 2;
  const slice = document.createElement("canvas");
  slice.width = canvas.width;
  const sliceContext = slice.getContext("2d");
  if (!sliceContext || !canvas.width || !canvas.height) throw new Error("Cannot render estimate PDF");

  for (let top = 0; top < canvas.height;) {
    const limit = Math.min(top + maxRows, canvas.height);
    const split = limit < canvas.height
      ? blockEnds.reduce<number | undefined>((best, end) => end > top + maxRows * 0.5 && end <= limit ? end : best, undefined)
      : undefined;
    const rows = (split ?? limit) - top;
    slice.height = rows;
    sliceContext.drawImage(canvas, 0, top, canvas.width, rows, 0, 0, canvas.width, rows);
    if (top > 0) pdf.addPage();
    pdf.addImage(slice, "PNG", x, margin, canvas.width * ratio, rows * ratio, undefined, "FAST");
    top += rows;
  }
  pdf.setProperties({ title: "Stima finanziaria", subject: leadTitle });
  pdf.save(marketplaceEstimatePdfFilename(leadTitle));
}

async function inlineLogo(report: HTMLElement) {
  const image = report.querySelector("img");
  if (!image) return null;
  await image.decode();
  const url = image.currentSrc || image.src;
  if (url.startsWith("data:")) return url;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Cannot load estimate logo");
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function normalizeReportColors(doc: Document, report: HTMLElement) {
  const paint = doc.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const view = doc.defaultView;
  if (!paint || !view) return;
  const styles = new Map<string, string>();
  const properties = [
    "color", "background-color", "border-top-color", "border-right-color",
    "border-bottom-color", "border-left-color", "box-shadow", "text-shadow",
    "outline-color", "text-decoration-color",
  ];
  // Tailwind computes several palette colors in OKLCH, which html2canvas cannot parse.
  for (const element of [report, ...report.querySelectorAll<HTMLElement>("*")]) {
    const computed = view.getComputedStyle(element);
    for (const property of properties) {
      const current = computed.getPropertyValue(property);
      const normalized = current.replace(/(?:oklch|oklab|lab|lch|color)\([^()]*\)/g, (value) => {
        const cached = styles.get(value);
        if (cached) return cached;
        paint.clearRect(0, 0, 1, 1);
        paint.fillStyle = value;
        paint.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
        const rgb = `rgba(${r}, ${g}, ${b}, ${a / 255})`;
        styles.set(value, rgb);
        return rgb;
      });
      if (normalized !== current) element.style.setProperty(property, normalized);
    }
  }
}

function marketplaceEstimatePdfFilename(title: string) {
  const slug = title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70).replace(/-$/, "");
  return `stima-finanziaria${slug ? `-${slug}` : ""}.pdf`;
}
