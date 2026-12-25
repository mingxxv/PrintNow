import { AppError } from '../errors.js';
import { normalizePaper } from '../config.js';

const PAGE_RANGE_RE = /^(\d+)(?:-(\d+))?$/;

export function parseCopies(value, maxCopies = 99) {
  if (value === undefined || value === null || value === '') return 1;
  const copies = Number(value);
  if (!Number.isInteger(copies) || copies < 1) {
    throw new AppError(400, 'invalid_copies', 'Copies must be a whole number of at least 1.');
  }
  if (copies > maxCopies) {
    throw new AppError(400, 'invalid_copies', `You can print up to ${maxCopies} copies at a time.`);
  }
  return copies;
}

export function parsePageRange(value, pageCount) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new AppError(400, 'invalid_pages', 'Pages must look like 1-3 or 5.');
  }
  if (!Number.isInteger(pageCount) || pageCount < 1) {
    throw new AppError(400, 'invalid_pages', 'This document has no printable pages.');
  }
  let raw = String(value).trim();
  if (!raw || raw.toLowerCase() === 'all' || raw.toLowerCase() === 'all pages') return null;
  raw = raw.replace(/\s+/g, '').replace(/[–—]/g, '-');
  if (!raw) return null;

  const parts = raw.split(',');
  if (parts.some((part) => part === '')) {
    throw new AppError(400, 'invalid_pages', 'Pages must look like 1-3 or 5.');
  }

  const normalized = [];
  for (const part of parts) {
    const match = PAGE_RANGE_RE.exec(part);
    if (!match) {
      throw new AppError(400, 'invalid_pages', 'Pages must look like 1-3 or 5.');
    }
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (start < 1 || end < 1 || start > end) {
      throw new AppError(400, 'invalid_pages', 'Pages must look like 1-3 or 5.');
    }
    if (end > pageCount) {
      const noun = pageCount === 1 ? 'page' : 'pages';
      throw new AppError(400, 'invalid_pages', `This document has ${pageCount} ${noun}. Choose pages between 1 and ${pageCount}.`);
    }
    normalized.push(start === end ? String(start) : `${start}-${end}`);
  }
  return normalized.length ? normalized.join(',') : null;
}

export function validatePrintOptions(input, { pageCount, maxCopies = 99, defaultPaper = 'A4' } = {}) {
  const body = input && typeof input === 'object' ? input : {};
  const copies = parseCopies(body.copies, maxCopies);
  const paper = body.paper === undefined || body.paper === null || body.paper === ''
    ? defaultPaper
    : normalizePaper(body.paper);
  if (!paper) {
    throw new AppError(400, 'invalid_paper', 'Choose A4 or Letter paper.');
  }
  const pageRanges = parsePageRange(body.pages, pageCount);
  return { copies, paper, pageRanges };
}

export function cleanDisplayName(name, fallback = 'Document') {
  if (typeof name !== 'string') return fallback;
  const base = name.replace(/\\/g, '/').split('/').pop() || fallback;
  // Control characters and anything that could be confusing in a filename.
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 120 ? `${cleaned.slice(0, 117)}...` : cleaned;
}
