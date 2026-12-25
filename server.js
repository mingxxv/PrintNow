import http from 'node:http';
import { loadConfig, describeConfig } from './src/config.js';
import { createLogger } from './src/logger.js';
import { createApp } from './src/app.js';

async function main() {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const app = await createApp({ config, logger });
  const service = app.locals.service;

  const shutdown = async (signal) => {
    logger.info?.(`received ${signal}, shutting down`);
    server.close();
    server.closeAllConnections?.();
    await service.close();
    process.exit(0);
  };

  const server = http.createServer(app);
  server.on('error', (error) => {
    logger.error?.('HTTP server error:', error);
    process.exit(1);
  });
  server.listen(config.port, config.host, () => {
    logger.info?.(`PrintNow listening at http://${config.host}:${config.port}`, describeConfig(config));
  });

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
