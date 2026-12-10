import React, { useState, useCallback, useEffect } from 'react';
import { useDropzone } from 'react-dropzone';
import {
  X,
  LockOpen,
  FileUp,
  Eye,
  EyeOff,
  Download,
  FolderOpen,
  FileText,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  inspectPdfFile,
  unlockPdfBytes,
  downloadPdfBytes,
  type PdfInspectionResult,
} from '@/lib/pdf-security';

interface UnlockPdfModalProps {
  isOpen: boolean;
  onOpenInWorkspace: (bytes: Uint8Array, fileName: string) => Promise<void>;
  onClose: () => void;
}

interface LoadedProtectedFile {
  name: string;
  size: number;
  data: ArrayBuffer;
  inspection: PdfInspectionResult;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function UnlockPdfModal({
  isOpen,
  onOpenInWorkspace,
  onClose,
}: UnlockPdfModalProps) {
  const [loadedFile, setLoadedFile] = useState<LoadedProtectedFile | null>(null);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isInspecting, setIsInspecting] = useState(false);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setErrorMsg(null);
      setProgress(0);
    } else {
      setPassword('');
      setShowPassword(false);
    }
  }, [isOpen]);

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const file = acceptedFiles[0];
    if (!file) return;

    setErrorMsg(null);
    setPassword('');
    setIsInspecting(true);

    try {
      const data = await file.arrayBuffer();
      const inspection = await inspectPdfFile(data);
      setLoadedFile({
        name: file.name,
        size: file.size,
        data,
        inspection,
      });
    } catch (err: any) {
      setLoadedFile(null);
      setErrorMsg(err?.message || 'Impossibile leggere il file PDF selezionato.');
    } finally {
      setIsInspecting(false);
    }
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'application/pdf': ['.pdf'] } as any,
    multiple: false,
    disabled: isUnlocking,
  } as any);

  if (!isOpen) return null;

  const runUnlock = async (action: 'download' | 'workspace') => {
    if (!loadedFile) return;
    if (loadedFile.inspection.needsUserPassword && !password) {
      setErrorMsg('Inserisci la password di apertura del file PDF.');
      return;
    }

    setErrorMsg(null);
    setIsUnlocking(true);
    setProgress(5);

    try {
      const result = await unlockPdfBytes(loadedFile.data, password, (pct) => setProgress(pct));
      const baseName = loadedFile.name.replace(/\.pdf$/i, '');
      const unlockedName = `${baseName}-sbloccato.pdf`;

      if (action === 'download') {
        downloadPdfBytes(result.bytes, unlockedName);
        setIsUnlocking(false);
        setLoadedFile(null);
        setPassword('');
        onClose();
      } else {
        await onOpenInWorkspace(result.bytes, unlockedName);
        setIsUnlocking(false);
        setLoadedFile(null);
        setPassword('');
        onClose();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossibile sbloccare il PDF. Verifica la password.');
      setIsUnlocking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4 overflow-hidden">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50 flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center">
              <LockOpen className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                Sblocca PDF
              </h3>
              <p className="text-xs text-slate-500">
                Rimuove password e restrizioni di stampa, copia e modifica dal tuo PDF
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isUnlocking}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-40"
            title="Chiudi"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 overflow-y-auto flex-1">
          {!loadedFile ? (
            <div
              {...getRootProps()}
              className={cn(
                'border-2 border-dashed rounded-xl p-7 text-center transition-all cursor-pointer',
                isDragActive
                  ? 'border-amber-500 bg-amber-50/70'
                  : 'border-slate-300 hover:border-amber-400 hover:bg-slate-50'
              )}
            >
              <input {...getInputProps()} />
              <div className="flex flex-col items-center gap-2">
                {isInspecting ? (
                  <Loader2 className="w-8 h-8 text-amber-600 animate-spin" />
                ) : (
                  <FileUp className="w-8 h-8 text-amber-600" />
                )}
                <p className="text-sm font-semibold text-slate-800">
                  {isDragActive
                    ? 'Rilascia qui il PDF protetto'
                    : 'Trascina un PDF protetto oppure clicca per selezionarlo'}
                </p>
                <p className="text-xs text-slate-500 max-w-sm">
                  Tutto avviene localmente nel browser: il file e la password non vengono mai inviati a server esterni.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Selected File Card */}
              <div className="flex items-center gap-3 p-3.5 rounded-xl border border-slate-200 bg-slate-50">
                <FileText className="w-5 h-5 text-amber-600 flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-slate-800 truncate">
                    {loadedFile.name}
                  </div>
                  <div className="text-xs text-slate-500">
                    {formatBytes(loadedFile.size)}
                    {loadedFile.inspection.pageCount !== undefined &&
                      ` · ${loadedFile.inspection.pageCount} ${loadedFile.inspection.pageCount === 1 ? 'pagina' : 'pagine'}`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLoadedFile(null);
                    setPassword('');
                    setErrorMsg(null);
                  }}
                  disabled={isUnlocking}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                  title="Cambia file"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              {/* Encryption Status Badge */}
              {loadedFile.inspection.needsUserPassword ? (
                <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                  <ShieldAlert className="w-4 h-4 flex-shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <div className="font-semibold">PDF protetto da password di apertura</div>
                    <p className="mt-0.5 text-amber-800">
                      Inserisci la password corrente qui sotto per rimuovere definitivamente la protezione.
                    </p>
                  </div>
                </div>
              ) : loadedFile.inspection.isEncrypted ? (
                <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs">
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-indigo-600" />
                  <div>
                    <div className="font-semibold">Restrizioni rilevate (nessuna password di apertura richiesta)</div>
                    <p className="mt-0.5 text-indigo-800">
                      Puoi rimuovere subito i blocchi di stampa, copia e modifica senza inserire alcuna password.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs">
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-emerald-600" />
                  <div>
                    <div className="font-semibold">Questo PDF non risulta protetto</div>
                    <p className="mt-0.5 text-emerald-800">
                      Puoi comunque salvarne una copia pulita o aprirlo direttamente nell&apos;area di lavoro.
                    </p>
                  </div>
                </div>
              )}

              {/* Password Field */}
              {(loadedFile.inspection.needsUserPassword || loadedFile.inspection.isEncrypted) && (
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1.5">
                    {loadedFile.inspection.needsUserPassword
                      ? 'Password del PDF (obbligatoria)'
                      : 'Password proprietario (opzionale)'}
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !isUnlocking) {
                          runUnlock('download');
                        }
                      }}
                      disabled={isUnlocking}
                      autoFocus={loadedFile.inspection.needsUserPassword}
                      placeholder={
                        loadedFile.inspection.needsUserPassword
                          ? 'Inserisci la password...'
                          : 'Lascia vuoto per rimuovere le restrizioni'
                      }
                      className="w-full pl-3.5 pr-10 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                      title={showPassword ? 'Nascondi password' : 'Mostra password'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Error Banner */}
          {errorMsg && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Unlock Progress */}
          {isUnlocking && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-medium text-amber-800">
                <span>Sblocco del PDF in corso...</span>
                <span className="font-mono">{progress}%</span>
              </div>
              <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-500 transition-all duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-4 bg-slate-50 border-t border-slate-200 flex-shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isUnlocking}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-40"
          >
            Annulla
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => runUnlock('workspace')}
              disabled={!loadedFile || isUnlocking}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-white border border-amber-300 text-amber-800 rounded-lg text-sm font-semibold hover:bg-amber-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <FolderOpen className="w-4 h-4" />
              Apri nell&apos;editor
            </button>
            <button
              type="button"
              onClick={() => runUnlock('download')}
              disabled={!loadedFile || isUnlocking}
              className="flex items-center gap-1.5 px-4 py-2 bg-amber-600 text-white rounded-lg text-sm font-semibold hover:bg-amber-700 active:bg-amber-800 shadow-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isUnlocking ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              Scarica sbloccato
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
