export class AppError extends Error {
  constructor(status, code, message, options = {}) {
    super(message, options);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.expose = options.expose ?? status < 500;
  }
}

export function isAppError(err) {
  return err instanceof AppError;
}

export function errorBody(err) {
  if (isAppError(err)) {
    return {
      error: {
        code: err.code,
        message: err.expose ? err.message : 'Something went wrong. Please try again.',
      },
    };
  }
  return {
    error: {
      code: 'internal_error',
      message: 'Something went wrong. Please try again.',
    },
  };
}
