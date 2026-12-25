import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PROJECT_ROOT, PAPER_SIZES, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { Printer } from './printer.js';
import { JobService } from './jobs.js';
import { AppError, errorBody } from './errors.js';

const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const VIEWS_DIR = path.join(PROJECT_ROOT, 'views');

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'",
  );
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
}

function apiNoStore(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

export async function createApp({
  config = loadConfig(),
  logger = createLogger(config.logLevel),
  printer = new Printer({ config, logger }),
  jobService = null,
} = {}) {
  const service = jobService || new JobService({ config, printer, logger });
  if (!jobService) await service.init();

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', true);
  app.locals.appName = config.appName;
  app.set('views', VIEWS_DIR);
  app.set('view engine', 'ejs');

  app.use(securityHeaders);

  const upload = multer({
    storage: multer.diskStorage({
      destination: service.incomingDir,
      filename: (req, file, cb) => cb(null, `${randomUUID()}.upload`),
    }),
    defParamCharset: 'utf8',
    limits: {
      fileSize: config.maxUploadBytes,
      files: 1,
      fields: 5,
    },
  });

  app.get('/', (req, res) => {
    res.render('index', { appName: config.appName, maxUploadMb: config.maxUploadMb });
  });

  app.get('/manifest.webmanifest', (req, res) => {
    res.type('application/manifest+json');
    res.json({
      id: '/',
      name: config.appName,
      short_name: config.appName,
      description: 'Print documents to the home printer.',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      display_override: ['standalone', 'minimal-ui'],
      orientation: 'any',
      background_color: '#f2f5fa',
      theme_color: '#1f5eff',
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    });
  });

  app.use(express.static(PUBLIC_DIR, {
    index: false,
    etag: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith(`${path.sep}sw.js`)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Service-Worker-Allowed', '/');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  app.use('/api', apiNoStore);
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/status', async (req, res, next) => {
    try {
      const printerState = await printer.getPrinterState();
      res.json({
        printer: printerState,
        config: {
          appName: config.appName,
          defaultPaper: config.defaultPaper,
          paperSizes: PAPER_SIZES,
          maxCopies: config.maxCopies,
          maxUploadMb: config.maxUploadMb,
          maxTextChars: config.maxTextChars,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/jobs', upload.single('file'), async (req, res, next) => {
    try {
      const job = await service.createJob({
        file: req.file,
        text: req.file ? undefined : req.body?.text,
      });
      res.status(202).json({ job: service.toPublicJob(job) });
    } catch (error) {
      if (req.file?.path) {
        await fs.promises.rm(req.file.path, { force: true }).catch(() => {});
      }
      next(error);
    }
  });

  app.get('/api/jobs/:id', async (req, res, next) => {
    try {
      const job = await service.getPublicJob(req.params.id);
      const printerState = await printer.getPrinterState();
      res.json({ job, printer: printerState });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/jobs/:id/preview', async (req, res, next) => {
    try {
      const previewPath = await service.getPreviewPath(req.params.id);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.sendFile(previewPath, (error) => {
        if (error && !res.headersSent) next(error);
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/jobs/:id/print', async (req, res, next) => {
    try {
      const job = await service.startPrint(req.params.id, req.body);
      res.json({ job });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/jobs/:id/cancel', async (req, res, next) => {
    try {
      const job = await service.cancelPrint(req.params.id);
      res.json({ job });
    } catch (error) {
      next(error);
    }
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Not found.' } });
  });

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);

    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: {
            code: 'file_too_large',
            message: `That file is too large. The limit is ${config.maxUploadMb} MB.`,
          },
        });
      }
      return res.status(400).json({
        error: { code: 'upload_failed', message: 'That file could not be uploaded. Try again.' },
      });
    }
    if (error?.type === 'entity.too.large') {
      return res.status(413).json({
        error: { code: 'text_too_long', message: 'That text is too long. Try printing it in smaller parts.' },
      });
    }
    if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
      return res.status(400).json({ error: { code: 'invalid_json', message: 'Invalid request.' } });
    }
    if (!(error instanceof AppError)) {
      logger.error?.('request failed:', error);
    }
    const status = error instanceof AppError ? error.status : (Number.isInteger(error?.status) ? error.status : 500);
    res.status(status).json(errorBody(error instanceof AppError ? error : new AppError(500, 'internal_error', 'Something went wrong. Please try again.')));
  });

  app.locals.service = service;
  app.locals.printer = printer;
  return app;
}
