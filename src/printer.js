import { run, errorText } from './lib/run.js';
import { AppError } from './errors.js';

const PRINTER_CACHE_MS = 2000;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function parsePrinterState(stdout) {
  const text = String(stdout || '');
  const first = text.split(/\r?\n/).find((line) => line.startsWith('printer ')) || text.trim();
  const lower = first.toLowerCase();

  if (/\bdisabled since\b/.test(lower)) {
    return {
      state: 'disabled',
      ready: false,
      label: 'Printer is paused',
      message: 'The printer is paused. Turn it off and back on, then try again.',
    };
  }
  if (first.includes('is idle')) {
    return { state: 'ready', ready: true, label: 'Printer ready', message: 'Ready to print.' };
  }
  if (first.includes('is printing')) {
    return { state: 'printing', ready: true, label: 'Printer is printing', message: 'The printer is currently printing.' };
  }
  if (first.includes('is paused')) {
    return {
      state: 'paused',
      ready: false,
      label: 'Printer is paused',
      message: 'The printer is paused. Turn it off and back on, then try again.',
    };
  }
  if (first.includes('is stopped') || first.includes('is not responding')) {
    return {
      state: 'stopped',
      ready: false,
      label: 'Printer needs attention',
      message: 'The printer needs attention. Check that it is on, has paper, and is plugged in.',
    };
  }
  return { state: 'unknown', ready: false, label: 'Printer not available', message: 'The printer is not ready right now.' };
}

function parseActiveJobs(stdout, jobId) {
  const lines = String(stdout || '').split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.trim().split(/\s+/)[0] === jobId);
  if (headerIndex === -1) return null;
  let status = '';
  for (let i = headerIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/^\s/.test(line)) break;
    const match = /^\s*Status:\s*(.+)$/i.exec(line);
    if (match) status = match[1].trim();
  }
  return { jobId, status };
}

export class Printer {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this._printerCache = null;
  }

  get queue() {
    return this.config.printerQueue;
  }

  isConfigured() {
    return Boolean(this.queue);
  }

  async getPrinterState() {
    if (!this.queue) {
      return {
        state: 'unconfigured',
        ready: false,
        label: 'Printer not set up',
        message: 'No printer queue is configured. Ask for help setting up the printer.',
        queue: null,
      };
    }
    const now = Date.now();
    if (this._printerCache && now - this._printerCache.at < PRINTER_CACHE_MS) {
      return this._printerCache.value;
    }
    let value;
    try {
      const { stdout } = await run(this.config.lpstatBin, ['-l', '-p', this.queue], { timeout: 5000 });
      value = { ...parsePrinterState(stdout), queue: this.queue };
    } catch (error) {
      const details = errorText(error);
      this.logger?.warn?.('printer status failed:', details);
      value = {
        state: 'unknown',
        ready: false,
        label: 'Printer not available',
        message: 'The printer is not available right now. Check that it is on and connected.',
        queue: this.queue,
      };
    }
    this._printerCache = { at: now, value };
    return value;
  }

  async submit({ pdfPath, copies, paper, pageRanges }) {
    if (!this.queue) {
      throw new AppError(
        503,
        'printer_unconfigured',
        'No printer is set up yet. Ask for help setting up the printer.',
      );
    }
    const args = [
      '-d', this.queue,
      '-n', String(copies),
      '-o', `media=${paper}`,
      '-o', `print-scaling=${this.config.printScaling}`,
    ];
    if (pageRanges) args.push('-o', `page-ranges=${pageRanges}`);
    args.push(pdfPath);

    let stdout;
    try {
      ({ stdout } = await run(this.config.lpBin, args, { timeout: 25_000 }));
    } catch (error) {
      const details = errorText(error);
      this.logger?.error?.('lp failed:', details);
      throw new AppError(
        503,
        'print_failed',
        'The printer could not be reached. Check that it is on and try again.',
      );
    }

    const match = /request id is\s+(\S+)/i.exec(stdout);
    if (!match) {
      this.logger?.error?.('lp output did not contain a job id:', stdout);
      throw new AppError(
        503,
        'print_failed',
        'The print job was sent, but the app could not track it. Check the printer before trying again.',
      );
    }
    return { jobId: match[1], queue: this.queue };
  }

  async #getActiveJob(jobId) {
    try {
      const { stdout } = await run(this.config.lpstatBin, ['-l', '-o', this.queue], { timeout: 5000 });
      return parseActiveJobs(stdout, jobId);
    } catch {
      return null;
    }
  }

  async #getCompletedJob(jobId) {
    try {
      const { stdout } = await run(
        this.config.lpstatBin,
        ['-W', 'completed', '-o', this.queue],
        { timeout: 5000 },
      );
      const pattern = new RegExp(`^${escapeRegExp(jobId)}(?:\\s|$)`, 'm');
      return pattern.test(stdout);
    } catch {
      return false;
    }
  }

  async getJobStatus(jobId) {
    const active = await this.#getActiveJob(jobId);
    if (active) {
      return { state: 'printing', detail: active.status || '' };
    }
    if (await this.#getCompletedJob(jobId)) {
      return { state: 'done', detail: '' };
    }
    return { state: 'unknown', detail: '' };
  }

  async cancelJob(jobId) {
    try {
      await run(this.config.cancelBin, [jobId], { timeout: 10_000 });
      return true;
    } catch (error) {
      this.logger?.warn?.('cancel failed:', errorText(error));
      return false;
    }
  }
}
