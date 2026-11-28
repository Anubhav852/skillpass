import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { config } from "./config";

export interface PdfCertificate {
  certificateNumber: string;
  verificationId: string;
  candidateName: string;
  courseName: string;
  centreCode: string;
  issuedAt: Date;
}

// The QR code holds only the public verification URL with the random identifier.
// No personal data and no database id are encoded in it.
export async function renderCertificatePdf(c: PdfCertificate): Promise<Buffer> {
  const qr = await QRCode.toBuffer(`${config.publicVerifyBaseUrl}/${c.verificationId}`, { margin: 1, width: 240 });
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 56,
      info: { Title: `Certificate ${c.certificateNumber}`, Author: "Navodaya Skills Mission" },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (d: Buffer) => chunks.push(d));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const width = doc.page.width - 112;
    doc.rect(28, 28, doc.page.width - 56, doc.page.height - 56).lineWidth(2).stroke("#1f3a5f");

    doc.font("Helvetica-Bold").fontSize(26).fillColor("#1f3a5f").text("Certificate of Completion", 56, 110, { width, align: "center" });
    doc.font("Helvetica").fontSize(12).fillColor("#444444").text("Navodaya Skills Mission", { align: "center" });

    doc.moveDown(2).text("This is to certify that", { align: "center" });
    doc.moveDown(0.8).font("Helvetica-Bold").fontSize(24).fillColor("#000000").text(c.candidateName, { align: "center" });
    doc.moveDown(0.8).font("Helvetica").fontSize(12).fillColor("#444444").text("has successfully completed the course", { align: "center" });
    doc.moveDown(0.8).font("Helvetica-Bold").fontSize(18).fillColor("#000000").text(c.courseName, { align: "center" });

    doc.moveDown(2).font("Helvetica").fontSize(11).fillColor("#444444");
    doc.text(`Certificate number: ${c.certificateNumber}`, { align: "center" });
    doc.text(`Training centre: ${c.centreCode}`, { align: "center" });
    doc.text(`Issued on: ${c.issuedAt.toISOString().slice(0, 10)}`, { align: "center" });

    const y = doc.y + 28;
    doc.image(qr, (doc.page.width - 130) / 2, y, { width: 130 });
    doc.fontSize(9).text("Scan to verify this certificate", 56, y + 138, { width, align: "center" });
    doc.end();
  });
}
