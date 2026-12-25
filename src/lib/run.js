import { execFile } from 'node:child_process';

export const BASE_ENV = {
  LANG: 'C',
  LC_ALL: 'C',
  ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
};

export function run(bin, args = [], options = {}) {
  const {
    timeout = 30_000,
    maxBuffer = 16 * 1024 * 1024,
    env = {},
    cwd,
  } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      {
        encoding: 'utf8',
        timeout,
        maxBuffer,
        cwd,
        killSignal: 'SIGKILL',
        windowsHide: true,
        env: { ...process.env, ...BASE_ENV, ...env },
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout || '';
          error.stderr = stderr || '';
          reject(error);
          return;
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      },
    );
    child.on('error', () => {
      // The callback handles normal spawn errors; this listener keeps an
      // unhandled 'error' event from crashing the process.
    });
  });
}

export function errorText(error) {
  if (!error) return '';
  return [error.stderr, error.stdout, error.message].filter(Boolean).join('\n').trim();
}
