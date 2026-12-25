import fs from 'node:fs';
import PDFDocument from 'pdfkit';

const MARGIN = 56;

const FONT_CANDIDATES = [
  process.env.PDF_FONT_PATH,
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf',
].filter(Boolean);

export function findPdfFont() {
  for (const candidate of FONT_CANDIDATES) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

export function pdfPaperSize(paper) {
  return paper === 'A4' ? 'A4' : 'LETTER';
}

export function generateTextPdf({ text, outputPath, paper = 'A4', fontPath = findPdfFont() }) {
  return new Promise((resolve, reject) => {
    if (typeof text !== 'string' || !text.trim()) {
      reject(new Error('There is no text to print.'));
      return;
    }
    const normalized = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
    const doc = new PDFDocument({
      size: pdfPaperSize(paper),
      margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
      autoFirstPage: false,
      info: {
        Title: 'Pasted text',
        Creator: 'Print',
      },
    });
    const stream = fs.createWriteStream(outputPath);
    stream.on('error', reject);
    stream.on('finish', () => resolve(outputPath));
    doc.on('error', reject);
    doc.pipe(stream);
    doc.addPage();
    if (fontPath) doc.font(fontPath);
    doc.fontSize(11.5);
    const width = doc.page.width - MARGIN * 2;
    doc.text(normalized, {
      width,
      lineGap: 2.5,
      align: 'left',
    });
    doc.end();
  });
}
