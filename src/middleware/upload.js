import multer from 'multer';
import { AppError } from '../utils/errors.js';

const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

const storage = multer.memoryStorage();

function fileFilter(_req, file, cb) {
  const isPdfMime = file.mimetype === 'application/pdf' || file.mimetype === 'application/x-pdf';
  const isPdfExt = file.originalname?.toLowerCase().endsWith('.pdf');
  if (!isPdfMime || !isPdfExt) {
    cb(new AppError('Only valid PDF (.pdf) documents are allowed.', 400, 'INVALID_FILE_TYPE'));
    return;
  }
  cb(null, true);
}

export const pdfUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 5,
  },
});

export function assertPdfMagicBytes(buffer) {
  if (!buffer || buffer.length < 5) {
    throw new AppError('Uploaded PDF file is empty or corrupted.', 400, 'EMPTY_PDF');
  }
  const header = buffer.subarray(0, 5).toString('ascii');
  if (!header.startsWith('%PDF-')) {
    throw new AppError('File signature is not a valid PDF document.', 400, 'INVALID_PDF_SIGNATURE');
  }
}

