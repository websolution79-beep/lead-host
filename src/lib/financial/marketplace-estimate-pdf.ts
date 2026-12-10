import { jsPDF } from "jspdf";

type EstimateRow = { label: string; value: string };

type EstimateReport = {
  brandName: string;
  reportTitle: string;
  headerText: string | null;
  leadTitle: string;
  location: string | null;
  monthlyNet: string;
  annualNet: string;
  analysis: EstimateRow[];
  metrics: EstimateRow[];
  channelMix: string;
  disclaimer: string;
  contactDetails: string | null;
  internalOnly: boolean;
};

const ink = "#172334";
const muted = "#4B5968";
const green = "#08765A";

export function createMarketplaceEstimatePdf(report: EstimateReport) {
  const doc = new jsPDF({ format: "a4", unit: "mm", compress: true });
  const margin = 18;
  const right = 210 - margin;
  const width = right - margin;
  const bottom = 274;
  let y = margin;

  doc.setProperties({ title: report.reportTitle, subject: report.leadTitle, author: report.brandName });

  function ensureSpace(height: number) {
    if (y + height > bottom) {
      doc.addPage();
      y = margin;
    }
  }

  function paragraph(value: string, size = 10, color = ink, bold = false) {
    doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size).setTextColor(color);
    const lineHeight = size * 0.46;
    const lines: string[] = doc.splitTextToSize(value.replace(/[\u00a0\u202f]/g, " "), width);
    for (const line of lines) {
      ensureSpace(lineHeight);
      doc.text(line, margin, y, { baseline: "top" });
      y += lineHeight;
    }
  }

  function section(title: string, minHeight = 24) {
    y += 6;
    ensureSpace(minHeight);
    paragraph(title, 13, green, true);
    y += 3;
  }

  function row({ label, value }: EstimateRow) {
    ensureSpace(9);
    doc.setDrawColor("#DFE6E9").line(margin, y + 8, right, y + 8);
    doc.setFont("helvetica", "normal").setFontSize(10).setTextColor(ink);
    doc.text(label, margin, y + 5);
    doc.setFont("helvetica", "bold");
    doc.text(value.replace(/[\u00a0\u202f]/g, " "), right, y + 5, { align: "right" });
    y += 9;
  }

  paragraph(report.brandName, 11, green, true);
  if (report.internalOnly) paragraph("SOLO TEAM INTERNO", 9, muted, true);
  if (report.headerText) paragraph(report.headerText, 10, muted);
  y += 5;
  paragraph(report.reportTitle, 21, ink, true);
  y += 2;
  paragraph(report.leadTitle, 14, ink, true);
  if (report.location) paragraph(report.location, 10, muted);

  y += 8;
  ensureSpace(37);
  doc.setFillColor("#EFF8F4").rect(margin, y, width, 34, "F");
  doc.setFillColor(green).rect(margin, y, 1, 34, "F");
  doc.setFont("helvetica", "bold").setTextColor(green).setFontSize(10);
  doc.text("NETTO MENSILE IMMOBILE", margin + 6, y + 8);
  doc.setFontSize(24).setTextColor(ink);
  doc.text(report.monthlyNet.replace(/[\u00a0\u202f]/g, " "), margin + 6, y + 20);
  doc.setFontSize(10);
  doc.text(`Netto annuo immobile: ${report.annualNet.replace(/[\u00a0\u202f]/g, " ")}`, margin + 6, y + 28);
  y += 37;

  section("Analisi finanziaria");
  report.analysis.forEach(row);
  section("Metriche chiave");
  report.metrics.forEach(row);

  section("Parametri e note");
  paragraph(report.channelMix, 10, muted);
  if (report.disclaimer) {
    y += 3;
    paragraph(report.disclaimer, 9, muted);
  }
  if (report.contactDetails) {
    y += 4;
    paragraph(report.contactDetails, 9, muted);
  }

  const pageCount = doc.getNumberOfPages();
  for (let page = 1; page <= pageCount; page++) {
    doc.setPage(page).setDrawColor("#DFE6E9").line(margin, 281, right, 281);
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(muted);
    doc.text(report.internalOnly ? "Documento interno" : "Stima indicativa", margin, 286);
    doc.text(`${page} / ${pageCount}`, right, 286, { align: "right" });
  }
  return doc;
}

export function marketplaceEstimatePdfFilename(title: string) {
  const slug = title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70).replace(/-$/, "");
  return `stima-finanziaria${slug ? `-${slug}` : ""}.pdf`;
}
