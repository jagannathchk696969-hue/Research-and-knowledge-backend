import { randomUUID } from 'crypto';
import { getSupabaseAdmin } from '../config/supabase.js';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

function sanitizeFileName(name) {
  return String(name || 'document.pdf')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
}

export async function uploadPdfToStorage({ userId, fileName, buffer }) {
  const supabase = getSupabaseAdmin();
  const safeName = sanitizeFileName(fileName);
  const storagePath = `${userId}/${randomUUID()}-${safeName}`;

  const { error } = await supabase.storage
    .from(env.SUPABASE_STORAGE_BUCKET)
    .upload(storagePath, buffer, {
      contentType: 'application/pdf',
      upsert: false,
    });

  if (error) {
    throw new AppError(
      `Failed to store PDF in Supabase Storage: ${error.message}`,
      502,
      'STORAGE_UPLOAD_ERROR'
    );
  }

  return storagePath;
}

export async function deletePdfFromStorage(storagePath) {
  if (!storagePath) return;
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.storage
    .from(env.SUPABASE_STORAGE_BUCKET)
    .remove([storagePath]);

  if (error) {
    console.warn('[Storage Delete Warning]', error.message);
  }
}

export async function createSignedDocumentUrl(storagePath, expiresInSeconds = 300) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage
    .from(env.SUPABASE_STORAGE_BUCKET)
    .createSignedUrl(storagePath, expiresInSeconds);

  if (error) {
    throw new AppError(`Could not generate document preview URL: ${error.message}`, 502, 'STORAGE_URL_ERROR');
  }
  return data.signedUrl;
}

