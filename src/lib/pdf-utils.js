import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { run, errorText } from './run.js';
import { AppError } from '../errors.js';

const PDF_MAGIC = Buffer.from('%PDF-');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

async function readHead(filePath, length = 1024) {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function hasPdfMagic(filePath) {
  const head = await readHead(filePath);
  return head.includes(PDF_MAGIC);
}

export async function hasZipMagic(filePath) {
  const head = await readHead(filePath, 4);
  return head.length === 4 && head.equals(ZIP_MAGIC);
}

export async function validateDocxZip(filePath, config) {
  if (!(await hasZipMagic(filePath))) return false;
  try {
    const { stdout } = await run(config.unzipBin, ['-Z1', filePath], { timeout: 10_000 });
    return stdout.split(/\r?\n/).includes('word/document.xml');
  } catch {
    return false;
  }
}

export async function inspectPdf(pdfPath, config) {
  let stdout;
  try {
    ({ stdout } = await run(config.pdfinfoBin, [pdfPath], { timeout: 20_000 }));
  } catch (error) {
    const details = errorText(error).toLowerCase();
    if (details.includes('password') || details.includes('encrypted')) {
      throw new AppError(400, 'pdf_locked', 'This PDF is password-protected. Remove the password and try again.');
    }
    throw new AppError(400, 'invalid_pdf', 'That PDF could not be opened. It may be damaged. Try saving it again or use a different file.');
  }
  const pagesMatch = /^Pages:\s+(\d+)\s*$/m.exec(stdout);
  if (!pagesMatch) {
    throw new AppError(400, 'invalid_pdf', 'That PDF could not be opened. It may be damaged. Try saving it again or use a different file.');
  }
  const pages = Number(pagesMatch[1]);
  if (!Number.isInteger(pages) || pages < 1) {
    throw new AppError(400, 'empty_pdf', 'That PDF has no pages to print.');
  }
  return { pages };
}

export async function makePreview(pdfPath, previewPath, config) {
  // pdftoppm treats the last argument as a filename prefix and appends ".png".
  const outputPrefix = previewPath.endsWith('.png') ? previewPath.slice(0, -4) : previewPath;
  try {
    await run(
      config.pdftoppmBin,
      [
        '-png',
        '-r', String(config.previewDpi),
        '-f', '1',
        '-l', '1',
        '-singlefile',
        pdfPath,
        outputPrefix,
      ],
      { timeout: 45_000 },
    );
  } catch (error) {
    throw new AppError(500, 'preview_failed', 'We could not make a preview of this document. Try a different file.');
  }
  try {
    const stat = await fs.stat(previewPath);
    if (stat.size < 100) throw new Error('empty preview');
  } catch {
    throw new AppError(500, 'preview_failed', 'We could not make a preview of this document. Try a different file.');
  }
  return previewPath;
}

export async function convertDocxToPdf({ inputPath, jobDir, config }) {
  const homeDir = `${jobDir}/lo-home`;
  const profileDir = `${jobDir}/lo-profile`;
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(profileDir, { recursive: true });

  const args = [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    '--headless',
    '--norestore',
    '--nolockcheck',
    '--nodefault',
    '--convert-to',
    'pdf',
    '--outdir',
    jobDir,
    inputPath,
  ];

  try {
    await run(config.sofficeBin, args, {
      timeout: config.docxTimeoutMs,
      env: {
        HOME: homeDir,
        TMPDIR: jobDir,
      },
    });
  } catch (error) {
    const timedOut = error.killed || error.signal === 'SIGKILL' || error.code === 'ETIMEDOUT';
    if (timedOut) {
      throw new AppError(
        504,
        'docx_timeout',
        'This Word document took too long to prepare. Try saving it as a PDF and uploading that instead.',
      );
    }
    throw new AppError(
      400,
      'docx_failed',
      'This Word document could not be opened. Try saving it as a PDF and uploading that instead.',
    );
  }

  const generated = inputPath.replace(/\.[^.\\/]+$/, '.pdf');
  const outputPath = `${jobDir}/output.pdf`;
  try {
    await fs.rename(generated, outputPath);
  } catch {
    throw new AppError(
      400,
      'docx_failed',
      'This Word document could not be converted. Try saving it as a PDF and uploading that instead.',
    );
  }
  return outputPath;
}
