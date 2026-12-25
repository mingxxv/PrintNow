import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PAPER_SIZES = ['A4', 'Letter'];

export function normalizePaper(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'a4') return 'A4';
  if (v === 'letter' || v === 'us-letter' || v === '8.5x11') return 'Letter';
  return null;
}

function readInt(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: expected an integer between ${min} and ${max}`);
  }
  return value;
}

function readBool(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).toLowerCase());
}

export function loadConfig(env = process.env) {
  const tlsKeyPath = env.TLS_KEY_PATH ? path.resolve(env.TLS_KEY_PATH) : '';
  const tlsCertPath = env.TLS_CERT_PATH ? path.resolve(env.TLS_CERT_PATH) : '';
  if (Boolean(tlsKeyPath) !== Boolean(tlsCertPath)) {
    throw new Error('TLS_KEY_PATH and TLS_CERT_PATH must be set together');
  }
  const tls = Boolean(tlsKeyPath);

  const defaultPaper = normalizePaper(env.DEFAULT_PAPER || 'A4');
  if (!defaultPaper) {
    throw new Error(`Invalid DEFAULT_PAPER: expected one of ${PAPER_SIZES.join(', ')}`);
  }

  const host = env.HOST || '0.0.0.0';
  const port = readInt(env, 'PORT', tls ? 443 : 8080, { min: 0, max: 65535 });
  let httpPort = readInt(env, 'HTTP_PORT', tls ? 80 : 0, { min: 0, max: 65535 });
  if (httpPort === port) httpPort = 0;

  const dataDir = path.resolve(env.DATA_DIR || path.join(PROJECT_ROOT, 'data'));
  const maxUploadMb = readInt(env, 'MAX_UPLOAD_MB', 50, { min: 1, max: 500 });

  return {
    host,
    port,
    httpPort,
    tls,
    tlsKeyPath,
    tlsCertPath,
    appName: env.APP_NAME || 'Print',
    defaultPaper,
    dataDir,
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    maxUploadMb,
    maxTextChars: readInt(env, 'MAX_TEXT_CHARS', 500_000, { min: 1, max: 5_000_000 }),
    maxCopies: readInt(env, 'MAX_COPIES', 99, { min: 1, max: 999 }),
    maxPages: readInt(env, 'MAX_PAGES', 500, { min: 1, max: 10_000 }),
    jobTtlMs: readInt(env, 'JOB_TTL_MS', 30 * 60 * 1000, { min: 60_000 }),
    jobSweepMs: readInt(env, 'JOB_SWEEP_MS', 60_000, { min: 1_000 }),
    docxTimeoutMs: readInt(env, 'DOCX_TIMEOUT_MS', 60_000, { min: 1_000 }),
    previewDpi: readInt(env, 'PREVIEW_DPI', 80, { min: 30, max: 200 }),
    printerQueue: env.PRINTER_QUEUE || '',
    printScaling: env.PRINT_SCALING || 'fit',
    pdfinfoBin: env.PDFINFO_BIN || 'pdfinfo',
    pdftoppmBin: env.PDFTOPPM_BIN || 'pdftoppm',
    sofficeBin: env.SOFFICE_BIN || 'soffice',
    lpBin: env.LP_BIN || 'lp',
    lpstatBin: env.LPSTAT_BIN || 'lpstat',
    cancelBin: env.CANCEL_BIN || 'cancel',
    unzipBin: env.UNZIP_BIN || 'unzip',
    logLevel: env.LOG_LEVEL || (env.NODE_ENV === 'test' ? 'error' : 'info'),
    trustProxy: readBool(env, 'TRUST_PROXY', false),
  };
}

export function describeConfig(config) {
  return {
    host: config.host,
    port: config.port,
    httpPort: config.httpPort,
    tls: config.tls,
    appName: config.appName,
    defaultPaper: config.defaultPaper,
    printerQueue: config.printerQueue || null,
    dataDir: config.dataDir,
  };
}
