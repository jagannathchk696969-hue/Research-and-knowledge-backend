import {
  getCurrentUser,
  loginUser,
  registerUser,
  requestPasswordReset,
  resetUserPassword,
  updateUserProfile,
} from '../services/authService.js';
import { sendWelcomeEmail } from '../tools/emailService.js';
import { AppError } from '../utils/errors.js';

export async function register(req, res, next) {
  try {
    const result = await registerUser(req.body);
    res.status(201).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function login(req, res, next) {
  try {
    const result = await loginUser(req.body);
    res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function logout(_req, res) {
  res.status(200).json({
    success: true,
    data: { message: 'Signed out successfully.' },
  });
}

export async function me(req, res, next) {
  try {
    const user = await getCurrentUser(req.user.id);
    res.status(200).json({ success: true, data: { user } });
  } catch (err) {
    next(err);
  }
}

export async function updateProfile(req, res, next) {
  try {
    const user = await updateUserProfile(req.user.id, req.body);
    res.status(200).json({ success: true, data: { user } });
  } catch (err) {
    next(err);
  }
}

export async function forgotPassword(req, res, next) {
  try {
    const result = await requestPasswordReset(req.body);
    res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function resetPassword(req, res, next) {
  try {
    const result = await resetUserPassword(req.body);
    res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

export async function sendTestEmail(req, res, next) {
  try {
    const result = await sendWelcomeEmail({
      email: req.user.email,
      fullName: req.user.full_name || req.user.email,
    });
    if (!result.sent) {
      throw new AppError(`Brevo email delivery failed: ${result.reason}`, 502, 'BREVO_SEND_FAILED');
    }
    res.status(200).json({
      success: true,
      data: {
        sent: true,
        messageId: result.messageId,
        recipient: req.user.email,
      },
    });
  } catch (err) {
    next(err);
  }
}

