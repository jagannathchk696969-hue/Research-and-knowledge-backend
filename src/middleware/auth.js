import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

export function signAuthToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      full_name: user.full_name,
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN }
  );
}

export function verifyAuthToken(token) {
  try {
    return jwt.verify(token, env.JWT_SECRET);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      throw new AppError('Your session has expired. Please sign in again.', 401, 'TOKEN_EXPIRED');
    }
    throw new AppError('Invalid authentication token.', 401, 'INVALID_TOKEN');
  }
}

export function requireAuth(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    let token = '';

    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (req.query?.token && typeof req.query.token === 'string') {
      // Allows EventSource (SSE) connections to authenticate cleanly
      token = req.query.token.trim();
    }

    if (!token) {
      throw new AppError('Authentication required. Provide a valid Bearer token.', 401, 'UNAUTHORIZED');
    }

    const decoded = verifyAuthToken(token);
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      full_name: decoded.full_name,
    };
    next();
  } catch (err) {
    next(err);
  }
}

