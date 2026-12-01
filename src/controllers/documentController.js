import { getSupabaseAdmin } from '../config/supabase.js';
import { assertPdfMagicBytes } from '../middleware/upload.js';
import { chunkPdfPages, extractPdfPages } from '../tools/pdfReaderTool.js';
import {
  createSignedDocumentUrl,
  deletePdfFromStorage,
  uploadPdfToStorage,
} from '../services/storageService.js';
import { AppError } from '../utils/errors.js';

export async function uploadDocument(req, res, next) {
  let uploadedStoragePath = null;
  let docRecordId = null;

  try {
    if (!req.file) {
      throw new AppError('Please attach a PDF file to upload.', 400, 'MISSING_FILE');
    }

    assertPdfMagicBytes(req.file.buffer);
    const supabase = getSupabaseAdmin();

    // 1. Upload raw PDF to Supabase Storage under user's folder
    uploadedStoragePath = await uploadPdfToStorage({
      userId: req.user.id,
      fileName: req.file.originalname,
      buffer: req.file.buffer,
    });

    // 2. Create document row in processing state
    const { data: docRow, error: insertErr } = await supabase
      .from('uploaded_documents')
      .insert({
        user_id: req.user.id,
        file_name: req.file.originalname,
        file_size_bytes: req.file.size,
        storage_path: uploadedStoragePath,
        processing_status: 'processing',
      })
      .select('*')
      .single();

    if (insertErr) {
      throw new AppError(`Failed to save document metadata: ${insertErr.message}`, 500, 'DB_ERROR');
    }
    docRecordId = docRow.id;

    // 3. Extract text with page numbers and split into chunks
    const extracted = await extractPdfPages(req.file.buffer);
    const chunks = chunkPdfPages(extracted.pages);

    if (chunks.length === 0) {
      throw new AppError(
        'No extractable text found in this PDF. Scanned image-only PDFs without embedded text are not supported.',
        400,
        'NO_TEXT_IN_PDF'
      );
    }

    const chunkRows = chunks.map((c) => ({
      document_id: docRow.id,
      user_id: req.user.id,
      chunk_index: c.chunkIndex,
      page_number: c.pageNumber,
      content: c.content,
      token_estimate: c.tokenEstimate,
    }));

    const { error: chunkErr } = await supabase.from('document_chunks').insert(chunkRows);
    if (chunkErr) {
      throw new AppError(`Failed to store document chunks: ${chunkErr.message}`, 500, 'DB_ERROR');
    }

    const summaryExcerpt = extracted.pages[0]?.text?.slice(0, 400) || '';

    const { data: readyDoc, error: updateErr } = await supabase
      .from('uploaded_documents')
      .update({
        processing_status: 'ready',
        page_count: extracted.pageCount,
        extracted_summary: summaryExcerpt,
      })
      .eq('id', docRow.id)
      .eq('user_id', req.user.id)
      .select('*')
      .single();

    if (updateErr) {
      throw new AppError(`Failed to finalize document status: ${updateErr.message}`, 500, 'DB_ERROR');
    }

    res.status(201).json({
      success: true,
      data: {
        document: readyDoc,
        chunkCount: chunkRows.length,
      },
    });
  } catch (err) {
    if (docRecordId) {
      const supabase = getSupabaseAdmin();
      await supabase
        .from('uploaded_documents')
        .update({ processing_status: 'failed', error_message: err.message })
        .eq('id', docRecordId)
        .eq('user_id', req.user.id);
    } else if (uploadedStoragePath) {
      await deletePdfFromStorage(uploadedStoragePath);
    }
    next(err);
  }
}

export async function listDocuments(req, res, next) {
  try {
    const supabase = getSupabaseAdmin();
    const search = String(req.query.q || '').trim();

    let query = supabase
      .from('uploaded_documents')
      .select('*')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });

    if (search) {
      query = query.ilike('file_name', `%${search}%`);
    }

    const { data: documents, error } = await query;
    if (error) throw new AppError(`Failed to load documents: ${error.message}`, 500, 'DB_ERROR');

    res.status(200).json({ success: true, data: { documents: documents || [] } });
  } catch (err) {
    next(err);
  }
}

export async function getDocument(req, res, next) {
  try {
    const { id } = req.params;
    const supabase = getSupabaseAdmin();

    const { data: document, error } = await supabase
      .from('uploaded_documents')
      .select('*')
      .eq('id', id)
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (error) throw new AppError(`Failed to load document: ${error.message}`, 500, 'DB_ERROR');
    if (!document) throw new AppError('Document not found.', 404, 'DOCUMENT_NOT_FOUND');

    const { data: chunks } = await supabase
      .from('document_chunks')
      .select('id, chunk_index, page_number, content, token_estimate')
      .eq('document_id', id)
      .eq('user_id', req.user.id)
      .order('chunk_index', { ascending: true })
      .limit(50);

    let previewUrl = null;
    try {
      previewUrl = await createSignedDocumentUrl(document.storage_path, 300);
    } catch {
      previewUrl = null;
    }

    res.status(200).json({
      success: true,
      data: {
        document,
        chunks: chunks || [],
        previewUrl,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteDocument(req, res, next) {
  try {
    const { id } = req.params;
    const supabase = getSupabaseAdmin();

    const { data: document, error } = await supabase
      .from('uploaded_documents')
      .select('id, storage_path')
      .eq('id', id)
      .eq('user_id', req.user.id)
      .maybeSingle();

    if (error) throw new AppError(`Failed to query document: ${error.message}`, 500, 'DB_ERROR');
    if (!document) throw new AppError('Document not found.', 404, 'DOCUMENT_NOT_FOUND');

    await deletePdfFromStorage(document.storage_path);

    const { error: delErr } = await supabase
      .from('uploaded_documents')
      .delete()
      .eq('id', id)
      .eq('user_id', req.user.id);

    if (delErr) throw new AppError(`Failed to delete document: ${delErr.message}`, 500, 'DB_ERROR');

    res.status(200).json({
      success: true,
      data: { deleted: true, id },
    });
  } catch (err) {
    next(err);
  }
}

