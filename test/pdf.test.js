import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { generateTextPdf, findPdfFont } from '../src/lib/text-to-pdf.js';
import { inspectPdf, makePreview } from '../src/lib/pdf-utils.js';

test('generateTextPdf makes a printable PDF and preview', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'print-pdf-test-'));
  try {
    const config = loadConfig({});
    const outputPath = path.join(dir, 'output.pdf');
    await generateTextPdf({
      text: 'Hello from the test.\n\nA second paragraph with café accents and “quotes”.\n' + 'One more line. '.repeat(20),
      outputPath,
      paper: 'A4',
    });
    assert.ok(findPdfFont(), 'expected a DejaVu/Liberation font on the test machine');
    const { pages } = await inspectPdf(outputPath, config);
    assert.ok(pages >= 1);
    const previewPath = await makePreview(outputPath, path.join(dir, 'preview.png'), config);
    const stat = await fs.stat(previewPath);
    assert.ok(stat.size > 500);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('inspectPdf rejects a file that is not a PDF', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'print-pdf-test-'));
  try {
    const bogus = path.join(dir, 'bogus.pdf');
    await fs.writeFile(bogus, 'not a pdf');
    await assert.rejects(() => inspectPdf(bogus, loadConfig({})), /could not be opened/i);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
