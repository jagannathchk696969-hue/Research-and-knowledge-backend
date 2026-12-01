import { AppError } from '../utils/errors.js';

export function validate(schema, source = 'body') {
  return (req, _res, next) => {
    const result = schema.safeParse(req[source]);
    if (!result.success) {
      const formatted = result.error.flatten();
      return next(
        new AppError('Validation failed. Please check the highlighted fields.', 400, 'VALIDATION_ERROR', formatted)
      );
    }
    req[source] = result.data;
    return next();
  };
}

