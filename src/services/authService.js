import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { getSupabaseAdmin } from '../config/supabase.js';
import { env } from '../config/env.js';
import { signAuthToken } from '../middleware/auth.js';
import { AppError } from '../utils/errors.js';
import { sendPasswordResetEmail, sendWelcomeEmail } from '../tools/emailService.js';

const BCRYPT_ROUNDS = 12;

function sanitizeProfile(profile) {
  if (!profile) return null;
  return {
    id: profile.id,
    fullName: profile.full_name,
    email: profile.email,
    avatarUrl: profile.avatar_url,
    emailVerified: profile.email_verified,
    researchPreferences: profile.research_preferences || {
      defaultDepth: 'standard',
      defaultSourceMode: 'both',
      emailNotifications: true,
    },
    createdAt: profile.created_at,
  };
}

export async function registerUser({ fullName, email, password }) {
  const supabase = getSupabaseAdmin();

  const { data: existing, error: lookupError } = await supabase
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle();

  if (lookupError) {
    throw new AppError(`Database error checking user account: ${lookupError.message}`, 500, 'DB_ERROR');
  }
  if (existing) {
    throw new AppError('An account with this email already exists.', 409, 'EMAIL_EXISTS');
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const { data: created, error: insertError } = await supabase
    .from('profiles')
    .insert({
      full_name: fullName,
      email,
      password_hash: passwordHash,
    })
    .select('id, full_name, email, avatar_url, email_verified, research_preferences, created_at')
    .single();

  if (insertError) {
    throw new AppError(`Failed to create user profile: ${insertError.message}`, 500, 'DB_ERROR');
  }

  // Fire-and-forget welcome email via Brevo (never blocks signup)
  sendWelcomeEmail({ email: created.email, fullName: created.full_name }).catch(() => {});

  const token = signAuthToken(created);
  return {
    user: sanitizeProfile(created),
    token,
  };
}

export async function loginUser({ email, password }) {
  const supabase = getSupabaseAdmin();

  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, full_name, email, password_hash, avatar_url, email_verified, research_preferences, created_at')
    .eq('email', email)
    .maybeSingle();

  if (error) {
    throw new AppError(`Database error during login: ${error.message}`, 500, 'DB_ERROR');
  }

  if (!profile) {
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  const passwordMatches = await bcrypt.compare(password, profile.password_hash);
  if (!passwordMatches) {
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  const token = signAuthToken(profile);
  return {
    user: sanitizeProfile(profile),
    token,
  };
}

export async function getCurrentUser(userId) {
  const supabase = getSupabaseAdmin();

  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, full_name, email, avatar_url, email_verified, research_preferences, created_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new AppError(`Failed to fetch user profile: ${error.message}`, 500, 'DB_ERROR');
  }
  if (!profile) {
    throw new AppError('User profile not found.', 404, 'USER_NOT_FOUND');
  }

  return sanitizeProfile(profile);
}

export async function updateUserProfile(userId, updates) {
  const supabase = getSupabaseAdmin();
  const payload = {};
  if (updates.fullName) payload.full_name = updates.fullName;
  if (updates.researchPreferences) {
    const existing = await getCurrentUser(userId);
    payload.research_preferences = {
      ...existing.researchPreferences,
      ...updates.researchPreferences,
    };
  }

  const { data: updated, error } = await supabase
    .from('profiles')
    .update(payload)
    .eq('id', userId)
    .select('id, full_name, email, avatar_url, email_verified, research_preferences, created_at')
    .single();

  if (error) {
    throw new AppError(`Failed to update profile: ${error.message}`, 500, 'DB_ERROR');
  }

  return sanitizeProfile(updated);
}

export async function requestPasswordReset({ email }) {
  const supabase = getSupabaseAdmin();
  const { data: profile } = await supabase
    .from('profiles')
    .select('id, full_name, email')
    .eq('email', email)
    .maybeSingle();

  // Always return neutral confirmation to prevent account enumeration
  if (!profile) {
    return { message: 'If an account exists for that email, a reset link has been sent.' };
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  await supabase.from('password_reset_tokens').insert({
    user_id: profile.id,
    token_hash: tokenHash,
    expires_at: expiresAt,
  });

  const resetUrl = `${env.FRONTEND_URL}/auth?mode=reset&token=${rawToken}`;
  await sendPasswordResetEmail({
    email: profile.email,
    fullName: profile.full_name,
    resetUrl,
  });

  return {
    message: 'If an account exists for that email, a reset link has been sent.',
  };
}

export async function resetUserPassword({ token, password }) {
  const supabase = getSupabaseAdmin();
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  const { data: record, error } = await supabase
    .from('password_reset_tokens')
    .select('id, user_id, expires_at, used_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !record) {
    throw new AppError('Password reset token is invalid.', 400, 'INVALID_RESET_TOKEN');
  }
  if (record.used_at) {
    throw new AppError('This password reset link has already been used.', 400, 'USED_RESET_TOKEN');
  }
  if (new Date(record.expires_at).getTime() < Date.now()) {
    throw new AppError('This password reset link has expired.', 400, 'EXPIRED_RESET_TOKEN');
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const { error: updateErr } = await supabase
    .from('profiles')
    .update({ password_hash: passwordHash })
    .eq('id', record.user_id);

  if (updateErr) {
    throw new AppError(`Failed to update password: ${updateErr.message}`, 500, 'DB_ERROR');
  }

  await supabase
    .from('password_reset_tokens')
    .update({ used_at: new Date().toISOString() })
    .eq('id', record.id);

  return { message: 'Your password has been updated. You can now sign in.' };
}

