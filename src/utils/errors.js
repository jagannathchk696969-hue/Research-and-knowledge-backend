export class AppError extends Error {
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class CancelledError extends AppError {
  constructor(message = 'Research task was cancelled by user.') {
    super(message, 499, 'TASK_CANCELLED');
    this.name = 'CancelledError';
  }
}

export function isCancelledError(err) {
  return err?.name === 'CancelledError' || err?.name === 'AbortError' || err?.code === 'TASK_CANCELLED';
}

