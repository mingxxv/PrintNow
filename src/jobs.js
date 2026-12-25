import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './errors.js';
import { validatePrintOptions, cleanDisplayName } from './lib/validate.js';
import { hasPdfMagic, validateDocxZip, inspectPdf, makePreview, convertDocxToPdf } from './lib/pdf-utils.js';
import { generateTextPdf } from './lib/text-to-pdf.js';
import { SerialQueue } from './queue.js';

const PRINT_UNKNOWN_TIMEOUT_MS = 20_000;

const SUBDIRS = ['jobs', 'incoming', 'tmp'];

export class JobStore {
  constructor() {
    this.jobs = new Map();
  }

  create(job) {
    this.jobs.set(job.id, job);
    return job;
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  delete(id) {
    this.jobs.delete(id);
  }

  all() {
    return [...this.jobs.values()];
  }
}

export class JobService {
  constructor({ config, printer, logger, prepareQueue = new SerialQueue() }) {
    this.config = config;
    this.printer = printer;
    this.logger = logger;
    this.prepareQueue = prepareQueue;
    this.store = new JobStore();
    this.jobsDir = path.join(config.dataDir, 'jobs');
    this.incomingDir = path.join(config.dataDir, 'incoming');
    this.timer = null;
  }

  async init() {
    await fs.mkdir(this.config.dataDir, { recursive: true });
    for (const name of SUBDIRS) {
      const dir = path.join(this.config.dataDir, name);
      await fs.rm(dir, { recursive: true, force: true });
      await fs.mkdir(dir, { recursive: true });
    }
    this.timer = setInterval(() => {
      this.sweep().catch((error) => this.logger?.error?.('job sweep failed:', error));
    }, this.config.jobSweepMs);
    this.timer.unref?.();
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  jobDir(jobId) {
    return path.join(this.jobsDir, jobId);
  }

  async createJob({ file, text } = {}) {
    if (file) return this.#createFileJob(file);
    if (text !== undefined) return this.#createTextJob(text);
    throw new AppError(400, 'missing_file', 'Choose a PDF or Word document to print.');
  }

  async #createFileJob(file) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext !== '.pdf' && ext !== '.docx') {
      throw new AppError(400, 'unsupported_file', 'Please choose a PDF or a Word document (.docx).');
    }
    const kind = ext === '.pdf' ? 'pdf' : 'docx';
    const id = randomUUID();
    const dir = this.jobDir(id);
    await fs.mkdir(dir, { recursive: true });
    const inputPath = path.join(dir, kind === 'pdf' ? 'input.pdf' : 'input.docx');
    try {
      await fs.rename(file.path, inputPath);
    } catch {
      await fs.copyFile(file.path, inputPath);
      await fs.rm(file.path, { force: true });
    }

    const now = Date.now();
    const job = {
      id,
      kind,
      name: cleanDisplayName(file.originalname, kind === 'pdf' ? 'Document.pdf' : 'Document.docx'),
      state: 'preparing',
      createdAt: now,
      updatedAt: now,
      pages: null,
      previewReady: false,
      previewPath: null,
      pdfPath: null,
      inputPath,
      text: null,
      error: null,
      print: null,
    };
    this.store.create(job);
    this.#enqueuePrepare(job);
    return job;
  }

  async #createTextJob(text) {
    if (typeof text !== 'string' || !text.trim()) {
      throw new AppError(400, 'empty_text', 'Type or paste some text first.');
    }
    const value = text.replace(/\r\n?/g, '\n');
    if (value.length > this.config.maxTextChars) {
      throw new AppError(413, 'text_too_long', 'That text is too long. Try printing it in smaller parts.');
    }
    const id = randomUUID();
    const dir = this.jobDir(id);
    await fs.mkdir(dir, { recursive: true });
    const now = Date.now();
    const job = {
      id,
      kind: 'text',
      name: 'Pasted text',
      state: 'preparing',
      createdAt: now,
      updatedAt: now,
      pages: null,
      previewReady: false,
      previewPath: null,
      pdfPath: null,
      inputPath: null,
      text: value,
      error: null,
      print: null,
    };
    this.store.create(job);
    this.#enqueuePrepare(job);
    return job;
  }

  #enqueuePrepare(job) {
    this.prepareQueue
      .enqueue(() => this.#prepare(job))
      .catch((error) => this.logger?.error?.('prepare queue failed:', error));
  }

  async #prepare(job) {
    const dir = this.jobDir(job.id);
    try {
      let pdfPath;
      if (job.kind === 'pdf') {
        if (!(await hasPdfMagic(job.inputPath))) {
          throw new AppError(400, 'invalid_pdf', 'That file is not a valid PDF. Try saving it again or use a different file.');
        }
        pdfPath = job.inputPath;
      } else if (job.kind === 'docx') {
        if (!(await validateDocxZip(job.inputPath, this.config))) {
          throw new AppError(400, 'invalid_docx', 'That file is not a valid Word document (.docx). Try saving it as a PDF and uploading that instead.');
        }
        pdfPath = await convertDocxToPdf({ inputPath: job.inputPath, jobDir: dir, config: this.config });
      } else if (job.kind === 'text') {
        pdfPath = path.join(dir, 'output.pdf');
        await generateTextPdf({ text: job.text, outputPath: pdfPath, paper: this.config.defaultPaper });
      } else {
        throw new AppError(400, 'unsupported_file', 'This file type is not supported.');
      }

      const { pages } = await inspectPdf(pdfPath, this.config);
      if (pages > this.config.maxPages) {
        throw new AppError(
          400,
          'too_many_pages',
          `This document has ${pages} pages. The limit is ${this.config.maxPages} pages at a time.`,
        );
      }
      const previewPath = path.join(dir, 'preview.png');
      await makePreview(pdfPath, previewPath, this.config);
      job.pdfPath = pdfPath;
      job.previewPath = previewPath;
      job.pages = pages;
      job.previewReady = true;
      job.state = 'ready';
      job.error = null;
      job.updatedAt = Date.now();
    } catch (error) {
      const message = error instanceof AppError
        ? error.message
        : 'Something went wrong while preparing this document. Please try again.';
      job.state = 'error';
      job.previewReady = false;
      job.pages = null;
      job.error = { code: error.code || 'prepare_failed', message };
      job.updatedAt = Date.now();
      if (error instanceof AppError) {
        this.logger?.warn?.('prepare failed:', error.code, error.message);
      } else {
        this.logger?.error?.('prepare failed:', error);
      }
    }
  }

  async getPublicJob(id) {
    const job = this.store.get(id);
    if (!job) {
      throw new AppError(404, 'job_not_found', 'This document is no longer available. Please start again.');
    }
    await this.refreshJob(job);
    return this.toPublicJob(job);
  }

  async getPreviewPath(id) {
    const job = this.store.get(id);
    if (!job || !job.previewReady || !job.previewPath) {
      throw new AppError(404, 'preview_not_found', 'This preview is not ready yet.');
    }
    try {
      await fs.access(job.previewPath);
    } catch {
      throw new AppError(404, 'preview_not_found', 'This preview is no longer available. Please start again.');
    }
    return job.previewPath;
  }

  async startPrint(id, options) {
    const job = this.store.get(id);
    if (!job) {
      throw new AppError(404, 'job_not_found', 'This document is no longer available. Please start again.');
    }
    if (job.state === 'printing') {
      throw new AppError(409, 'already_printing', 'This document is already printing.');
    }
    if (job.state !== 'ready' || !job.pdfPath) {
      throw new AppError(
        409,
        'job_not_ready',
        job.state === 'preparing'
          ? 'This document is still getting ready. Please wait a moment.'
          : 'This document can no longer be printed. Please start again.',
      );
    }
    const settings = validatePrintOptions(options, {
      pageCount: job.pages,
      maxCopies: this.config.maxCopies,
      defaultPaper: this.config.defaultPaper,
    });

    job.state = 'printing';
    job.error = null;
    job.updatedAt = Date.now();
    job.print = {
      state: 'sending',
      jobId: null,
      queue: this.printer.queue,
      submittedAt: Date.now(),
      message: 'Sending to the printer…',
      unknownSince: null,
      waiting: false,
    };

    try {
      const result = await this.printer.submit({
        pdfPath: job.pdfPath,
        copies: settings.copies,
        paper: settings.paper,
        pageRanges: settings.pageRanges,
      });
      job.print.state = 'printing';
      job.print.jobId = result.jobId;
      job.print.queue = result.queue;
      job.print.submittedAt = Date.now();
      job.print.message = 'Printing…';
      job.updatedAt = Date.now();
      return this.toPublicJob(job);
    } catch (error) {
      const message = error instanceof AppError
        ? error.message
        : 'Something went wrong while sending the job to the printer. Please try again.';
      job.state = 'error';
      job.error = { code: error.code || 'print_failed', message };
      job.print.state = 'error';
      job.print.message = message;
      job.print.finishedAt = Date.now();
      job.updatedAt = Date.now();
      this.logger?.error?.('print submit failed:', error);
      if (error instanceof AppError) throw error;
      throw new AppError(500, 'print_failed', message);
    }
  }

  async refreshJob(job) {
    if (!job || !job.print || job.print.state !== 'printing' || !job.print.jobId) {
      return job;
    }
    const status = await this.printer.getJobStatus(job.print.jobId);
    if (status.state === 'printing') {
      job.print.unknownSince = null;
      job.print.waiting = /waiting|held/i.test(status.detail || '');
      job.print.message = job.print.waiting ? 'Waiting for the printer…' : 'Printing…';
      job.print.state = 'printing';
      return job;
    }
    if (status.state === 'done') {
      job.print.unknownSince = null;
      job.print.waiting = false;
      job.print.state = 'done';
      job.print.message = 'Printed.';
      job.print.finishedAt = Date.now();
      job.state = 'done';
      job.updatedAt = Date.now();
      return job;
    }

    if (job.print.unknownSince == null) job.print.unknownSince = Date.now();
    if (Date.now() - job.print.unknownSince > PRINT_UNKNOWN_TIMEOUT_MS) {
      const message = 'The printer did not finish this job. Check the printer and try again.';
      job.print.state = 'error';
      job.print.message = message;
      job.print.finishedAt = Date.now();
      job.state = 'error';
      job.error = { code: 'print_unknown', message };
      job.updatedAt = Date.now();
    }
    return job;
  }

  async cancelPrint(id) {
    const job = this.store.get(id);
    if (!job) {
      throw new AppError(404, 'job_not_found', 'This document is no longer available. Please start again.');
    }
    await this.refreshJob(job);
    if (job.state !== 'printing' || !job.print?.jobId) {
      throw new AppError(409, 'not_printing', 'This print job is not printing right now.');
    }
    const ok = await this.printer.cancelJob(job.print.jobId);
    if (!ok) {
      throw new AppError(503, 'cancel_failed', 'We could not cancel the print job. It may have already finished.');
    }
    job.state = 'canceled';
    job.print.state = 'canceled';
    job.print.message = 'Printing canceled.';
    job.print.finishedAt = Date.now();
    job.updatedAt = Date.now();
    return this.toPublicJob(job);
  }

  toPublicJob(job) {
    const print = job.print
      ? {
          state: job.print.state,
          message: job.print.message || '',
          waiting: Boolean(job.print.waiting),
        }
      : null;
    return {
      id: job.id,
      name: job.name,
      kind: job.kind,
      state: job.state,
      pages: job.pages,
      previewReady: job.previewReady,
      previewUrl: job.previewReady ? `/api/jobs/${job.id}/preview` : null,
      error: job.error,
      print,
      cancelAvailable: job.state === 'printing' && job.print?.state === 'printing' && Boolean(job.print.jobId),
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  async sweep() {
    const now = Date.now();
    for (const job of this.store.all()) {
      if (now - job.createdAt <= this.config.jobTtlMs) continue;
      if (job.state === 'preparing' || job.state === 'printing') continue;
      this.store.delete(job.id);
      await fs.rm(this.jobDir(job.id), { recursive: true, force: true });
    }
  }
}
