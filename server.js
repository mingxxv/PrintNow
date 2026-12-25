import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { loadConfig, describeConfig } from './src/config.js';
import { createLogger } from './src/logger.js';
import { createApp } from './src/app.js';

function readTls(config) {
  return {
    key: fs.readFileSync(config.tlsKeyPath),
    cert: fs.readFileSync(config.tlsCertPath),
  };
}

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const app = await createApp({ config, logger });
  const service = app.locals.service;
  const closeables = [];

  const shutdown = async (signal) => {
    logger.info?.(`received ${signal}, shutting down`);
    for (const server of closeables) {
      server.close();
      server.closeAllConnections?.();
    }
    await service.close();
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  if (config.tls) {
    let tls;
    try {
      tls = readTls(config);
    } catch (error) {
      logger.error?.('Could not read TLS certificate/key:', error.message);
      process.exit(1);
    }
    const httpsServer = https.createServer(tls, app);
    httpsServer.on('error', (error) => {
      logger.error?.('HTTPS server error:', error);
      process.exit(1);
    });
    httpsServer.listen(config.port, config.host, () => {
      logger.info?.(`Print app listening at https://${config.host}:${config.port}`, describeConfig(config));
    });
    closeables.push(httpsServer);

    if (config.httpPort) {
      const httpServer = http.createServer((req, res) => {
        let host = req.headers.host || 'localhost';
        if (!host.startsWith('[')) host = host.replace(/:\d+$/, '');
        const location = `https://${host}${req.url || '/'}`;
        res.writeHead(308, { Location: location, 'Cache-Control': 'no-store' });
        res.end();
      });
      httpServer.on('error', (error) => {
        logger.error?.('HTTP redirect server error:', error);
        process.exit(1);
      });
      httpServer.listen(config.httpPort, config.host, () => {
        logger.info?.(`HTTP redirect listening on ${config.host}:${config.httpPort}`);
      });
      closeables.push(httpServer);
    }

    process.on('SIGHUP', () => {
      try {
        const next = readTls(config);
        httpsServer.setSecureContext(next);
        logger.info?.('TLS certificate reloaded');
      } catch (error) {
        logger.error?.('Could not reload TLS certificate:', error.message);
      }
    });
  } else {
    const httpServer = http.createServer(app);
    httpServer.on('error', (error) => {
      logger.error?.('HTTP server error:', error);
      process.exit(1);
    });
    httpServer.listen(config.port, config.host, () => {
      logger.info?.(`Print app listening at http://${config.host}:${config.port}`, describeConfig(config));
    });
    closeables.push(httpServer);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
