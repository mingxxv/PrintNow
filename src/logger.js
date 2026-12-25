const levels = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

export function createLogger(level = 'info') {
  const threshold = levels[level] ?? levels.info;
  const write = (name, stream, args) => {
    if (levels[name] < threshold) return;
    stream(`[${new Date().toISOString()}] [${name}]`, ...args);
  };
  return {
    debug: (...args) => write('debug', console.debug, args),
    info: (...args) => write('info', console.log, args),
    warn: (...args) => write('warn', console.warn, args),
    error: (...args) => write('error', console.error, args),
  };
}
