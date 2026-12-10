import { PDFDocument } from '@cantoo/pdf-lib';
import { pdfjs } from 'react-pdf';

export interface PdfInspectionResult {
  isEncrypted: boolean;
  needsUserPassword: boolean;
  pageCount?: number;
}

export type PrintPermission = 'highResolution' | 'lowResolution' | false;
export type PdfEncryptionAlgorithm = 'AES-256' | 'AES-128';

export interface ProtectPdfOptions {
  /** Password required to open the PDF (optional if setting owner-only restrictions) */
  userPassword: string;
  /** Password required to bypass permissions/restrictions (defaults to userPassword or random key) */
  ownerPassword: string;
  /** Encryption strength: AES-256 (ISO 32000-2, default) or AES-128 */
  algorithm: PdfEncryptionAlgorithm;
  printing: PrintPermission;
  modifying: boolean;
  copying: boolean;
  annotating: boolean;
  fillingForms: boolean;
}

export const DEFAULT_PROTECT_OPTIONS: ProtectPdfOptions = {
  userPassword: '',
  ownerPassword: '',
  algorithm: 'AES-256',
  printing: 'highResolution',
  modifying: false,
  copying: false,
  annotating: false,
  fillingForms: true,
};

export interface UnlockPdfResult {
  bytes: Uint8Array;
  pageCount: number;
  method: 'vector' | 'raster';
}

function generateRandomOwnerPassword(): string {
  const bytes = new Uint8Array(18);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function copySafeMetadata(src: PDFDocument, dst: PDFDocument) {
  try {
    const title = src.getTitle();
    if (title) dst.setTitle(title);
    const author = src.getAuthor();
    if (author) dst.setAuthor(author);
    const subject = src.getSubject();
    if (subject) dst.setSubject(subject);
    const keywords = src.getKeywords();
    if (keywords) dst.setKeywords([keywords]);
    const creator = src.getCreator();
    if (creator) dst.setCreator(creator);
  } catch {
    // Metadata copying is best-effort only
  }
}

/**
 * Inspects a PDF file buffer to determine whether it is encrypted,
 * whether it requires a user password to open, and its page count when readable.
 */
export async function inspectPdfFile(data: ArrayBuffer): Promise<PdfInspectionResult> {
  // 1. Try loading with no password first
  try {
    const doc = await PDFDocument.load(data.slice(0));
    return {
      isEncrypted: doc.isEncrypted,
      needsUserPassword: false,
      pageCount: doc.getPageCount(),
    };
  } catch {
    // Might be encrypted or require empty password
  }

  // 2. Try loading with explicit empty password (handles owner-only restricted PDFs)
  try {
    const doc = await PDFDocument.load(data.slice(0), { password: '' });
    return {
      isEncrypted: true,
      needsUserPassword: false,
      pageCount: doc.getPageCount(),
    };
  } catch {
    // Requires a non-empty user password or uses an unsupported cipher
  }

  // 3. Inspect header ignoring encryption to confirm encrypted flag
  try {
    const doc = await PDFDocument.load(data.slice(0), { ignoreEncryption: true });
    if (doc.isEncrypted) {
      return {
        isEncrypted: true,
        needsUserPassword: true,
        pageCount: doc.getPageCount(),
      };
    }
  } catch {
    // Fallback to pdf.js inspection
  }

  // 4. Final verification with PDF.js
  let pdfJsDoc: any = null;
  try {
    pdfJsDoc = await pdfjs.getDocument({ data: data.slice(0) }).promise;
    const count = pdfJsDoc.numPages;
    await pdfJsDoc.destroy();
    return {
      isEncrypted: false,
      needsUserPassword: false,
      pageCount: count,
    };
  } catch (err: any) {
    if (pdfJsDoc) {
      try {
        await pdfJsDoc.destroy();
      } catch {
        // ignore
      }
    }
    if (err?.name === 'PasswordException') {
      return {
        isEncrypted: true,
        needsUserPassword: true,
      };
    }
    throw new Error('Il file selezionato non è un PDF valido o è danneggiato.');
  }
}

/**
 * Unlocks a password-protected or restriction-locked PDF.
 * Prefers lossless vector decryption via @cantoo/pdf-lib (copying all pages into a
 * fresh unencrypted PDFDocument). Falls back to 1:1 high-res PDF.js reconstruction
 * if an exotic/legacy cipher is encountered.
 */
export async function unlockPdfBytes(
  data: ArrayBuffer,
  password: string,
  onProgress?: (progress: number) => void
): Promise<UnlockPdfResult> {
  onProgress?.(10);

  // 1. Primary path: lossless vector unlock via @cantoo/pdf-lib
  try {
    const srcDoc = await PDFDocument.load(data.slice(0), { password });
    const pageCount = srcDoc.getPageCount();
    const unlockedDoc = await PDFDocument.create();
    copySafeMetadata(srcDoc, unlockedDoc);

    const indices = srcDoc.getPageIndices();
    const copiedPages = await unlockedDoc.copyPages(srcDoc, indices);
    for (let i = 0; i < copiedPages.length; i++) {
      unlockedDoc.addPage(copiedPages[i]);
      if (onProgress && i % 5 === 0) {
        onProgress(15 + Math.round(((i + 1) / Math.max(1, copiedPages.length)) * 70));
      }
    }

    const bytes = await unlockedDoc.save();
    onProgress?.(100);
    return { bytes, pageCount, method: 'vector' };
  } catch (cantooErr: any) {
    // Verify with PDF.js whether the password itself is wrong OR if it's an unsupported cipher
    let pdfJsDoc: any = null;
    try {
      pdfJsDoc = await pdfjs.getDocument({
        data: data.slice(0),
        password: password || undefined,
      }).promise;

      // PDF.js successfully opened the file -> rebuild cleanly at high quality (300 DPI cap)
      const numPages = pdfJsDoc.numPages;
      const unlockedDoc = await PDFDocument.create();
      const maxDim = 4400;
      const targetScale = 300 / 72;

      for (let i = 1; i <= numPages; i++) {
        const page = await pdfJsDoc.getPage(i);
        const baseVp = page.getViewport({ scale: 1.0 });
        const scale = Math.min(targetScale, maxDim / Math.max(baseVp.width, baseVp.height));
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Contesto canvas non disponibile');

        await (page.render as any)({ canvasContext: ctx, viewport }).promise;
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', 0.95)
        );
        canvas.width = 0;
        canvas.height = 0;

        if (!blob) throw new Error('Errore durante la codifica della pagina sbloccata');
        const imgBytes = await blob.arrayBuffer();
        const jpgImg = await unlockedDoc.embedJpg(imgBytes);
        const newPage = unlockedDoc.addPage([baseVp.width, baseVp.height]);
        newPage.drawImage(jpgImg, {
          x: 0,
          y: 0,
          width: baseVp.width,
          height: baseVp.height,
        });

        onProgress?.(15 + Math.round((i / numPages) * 80));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      const bytes = await unlockedDoc.save();
      onProgress?.(100);
      return { bytes, pageCount: numPages, method: 'raster' };
    } catch (pdfJsErr: any) {
      if (pdfJsErr?.name === 'PasswordException') {
        throw new Error(
          password
            ? 'Password errata. Verifica la password inserita e riprova.'
            : 'Questo PDF è protetto da password di apertura: inserisci la password per sbloccarlo.'
        );
      }
      const msg = String(cantooErr?.message || pdfJsErr?.message || '');
      if (msg.toLowerCase().includes('password') || msg.toLowerCase().includes('decrypt')) {
        throw new Error(
          password
            ? 'Password errata. Verifica la password inserita e riprova.'
            : 'Questo PDF richiede una password per essere sbloccato.'
        );
      }
      throw new Error('Impossibile sbloccare il file PDF. Verifica che il file non sia danneggiato.');
    } finally {
      if (pdfJsDoc) {
        try {
          await pdfJsDoc.destroy();
        } catch {
          // ignore
        }
      }
    }
  }
}

/**
 * Encrypts a PDF with user/owner passwords and granular permissions (AES-256 or AES-128).
 * Copies pages into a clean PDFDocument first so PDF/A claims or prior encryption metadata
 * never block encryption.
 */
export async function protectPdfBytes(
  data: ArrayBuffer,
  options: ProtectPdfOptions
): Promise<Uint8Array> {
  const userPwd = options.userPassword.trim();
  const ownerPwd = options.ownerPassword.trim() || userPwd || generateRandomOwnerPassword();

  const srcDoc = await PDFDocument.load(data.slice(0), { password: '' });
  const freshDoc = await PDFDocument.create();
  copySafeMetadata(srcDoc, freshDoc);

  const copiedPages = await freshDoc.copyPages(srcDoc, srcDoc.getPageIndices());
  for (const page of copiedPages) {
    freshDoc.addPage(page);
  }

  freshDoc.encrypt({
    userPassword: userPwd,
    ownerPassword: ownerPwd,
    algorithm: options.algorithm,
    permissions: {
      printing: options.printing,
      modifying: options.modifying,
      copying: options.copying,
      annotating: options.annotating,
      fillingForms: options.fillingForms,
      contentAccessibility: options.copying,
      documentAssembly: options.modifying,
    },
  });

  return await freshDoc.save();
}

/**
 * Merges an ordered list of PDF buffers into a single lossless vector PDF.
 */
export async function mergePdfBuffers(
  items: Array<{ name: string; data: ArrayBuffer }>,
  onProgress?: (progress: number) => void
): Promise<Uint8Array> {
  const mergedDoc = await PDFDocument.create();
  const total = items.length;

  for (let i = 0; i < total; i++) {
    const item = items[i];
    let srcDoc: PDFDocument;
    try {
      srcDoc = await PDFDocument.load(item.data.slice(0), { password: '' });
    } catch {
      throw new Error(
        `Impossibile leggere "${item.name}": il file potrebbe essere protetto da password. Sbloccalo prima con "Sblocca PDF".`
      );
    }

    const copiedPages = await mergedDoc.copyPages(srcDoc, srcDoc.getPageIndices());
    for (const page of copiedPages) {
      mergedDoc.addPage(page);
    }

    onProgress?.(Math.round(((i + 1) / Math.max(1, total)) * 92));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const outBytes = await mergedDoc.save();
  onProgress?.(100);
  return outBytes;
}

/**
 * Triggers a browser file download for a PDF byte array.
 */
export function downloadPdfBytes(bytes: Uint8Array, filename: string): void {
  const cleanName = filename.trim().toLowerCase().endsWith('.pdf')
    ? filename.trim()
    : `${filename.trim() || 'documento'}.pdf`;
  const blob = new Blob([bytes.slice()], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = cleanName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
