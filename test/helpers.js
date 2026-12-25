import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { createApp } from '../src/app.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.join(HERE, 'fixtures');

export async function waitFor(predicate, { timeoutMs = 10_000, intervalMs = 50 } = {}) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw lastError || new Error('Timed out waiting for condition');
}

export function makePdfWithPages(filePath, pages = 1) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ autoFirstPage: false, size: 'A4' });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', async () => {
      try {
        await fs.writeFile(filePath, Buffer.concat(chunks));
        resolve(filePath);
      } catch (error) {
        reject(error);
      }
    });
    doc.on('error', reject);
    for (let i = 1; i <= pages; i += 1) {
      doc.addPage();
      doc.fontSize(18).text(`Test page ${i}`);
    }
    doc.end();
  });
}

export async function startTestApp({ env = {}, autoCompleteMs = 250, printerQueue = 'fake-queue' } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'print-test-'));
  const dataDir = path.join(dir, 'data');
  const stateDir = path.join(dir, 'cups');
  process.env.FAKE_CUPS_STATE = stateDir;
  if (autoCompleteMs === null) delete process.env.FAKE_CUPS_AUTOCOMPLETE_MS;
  else process.env.FAKE_CUPS_AUTOCOMPLETE_MS = String(autoCompleteMs);

  const config = loadConfig({
    DATA_DIR: dataDir,
    PRINTER_QUEUE: printerQueue,
    LP_BIN: path.join(FIXTURES_DIR, 'lp'),
    LPSTAT_BIN: path.join(FIXTURES_DIR, 'lpstat'),
    CANCEL_BIN: path.join(FIXTURES_DIR, 'cancel'),
    LOG_LEVEL: 'silent',
    ...env,
  });
  const logger = createLogger('silent');
  const app = await createApp({ config, logger });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    server,
    baseUrl,
    config,
    stateDir,
    dataDir,
    dir,
    async cleanup() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await app.locals.service.close();
      delete process.env.FAKE_CUPS_STATE;
      delete process.env.FAKE_CUPS_AUTOCOMPLETE_MS;
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

export async function getJob(baseUrl, jobId) {
  const response = await fetch(`${baseUrl}/api/jobs/${jobId}`, { cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

export function waitForJob(baseUrl, jobId, predicate, options = {}) {
  return waitFor(async () => {
    const { response, data } = await getJob(baseUrl, jobId);
    if (!response.ok) throw new Error(data.error?.message || `job query failed (${response.status})`);
    if (data.job.state === 'error' && !predicate(data.job)) {
      throw new Error(data.job.error?.message || 'job failed');
    }
    return predicate(data.job) ? data.job : null;
  }, options);
}

export async function uploadFile(baseUrl, filename, buffer, type = 'application/octet-stream') {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type }), filename);
  return fetch(`${baseUrl}/api/jobs`, { method: 'POST', body: form });
}

export async function getFakeCupsState(stateDir) {
  try {
    return JSON.parse(await fs.readFile(path.join(stateDir, 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}
