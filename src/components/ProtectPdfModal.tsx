import React, { useState, useCallback, useEffect } from 'react';
import { useDropzone } from 'react-dropzone';
import {
  X,
  Lock,
  FileUp,
  Eye,
  EyeOff,
  Download,
  FileText,
  Loader2,
  AlertCircle,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  inspectPdfFile,
  protectPdfBytes,
  downloadPdfBytes,
  DEFAULT_PROTECT_OPTIONS,
  type ProtectPdfOptions,
  type PrintPermission,
  type PdfEncryptionAlgorithm,
} from '@/lib/pdf-security';

interface ProtectPdfModalProps {
  isOpen: boolean;
  hasWorkspacePages: boolean;
  workspacePageCount: number;
  selectedPagesCount: number;
  onGetWorkspacePdf: () => Promise<{ name: string; data: ArrayBuffer }>;
  onClose: () => void;
}

type SourceMode = 'workspace' | 'external';

function getPasswordStrength(pwd: string): { label: string; color: string; score: number } {
  if (!pwd) return { label: '', color: 'bg-slate-200', score: 0 };
  let score = 0;
  if (pwd.length >= 6) score++;
  if (pwd.length >= 10) score++;
  if (/[A-Z]/.test(pwd) && /[a-z]/.test(pwd)) score++;
  if (/\d/.test(pwd) && /[^A-Za-z0-9]/.test(pwd)) score++;

  if (score <= 1) return { label: 'Debole', color: 'bg-rose-500', score: 1 };
  if (score === 2) return { label: 'Media', color: 'bg-amber-500', score: 2 };
  if (score === 3) return { label: 'Buona', color: 'bg-emerald-500', score: 3 };
  return { label: 'Forte', color: 'bg-emerald-600', score: 4 };
}

export function ProtectPdfModal({
  isOpen,
  hasWorkspacePages,
  workspacePageCount,
  selectedPagesCount,
  onGetWorkspacePdf,
  onClose,
}: ProtectPdfModalProps) {
  const [sourceMode, setSourceMode] = useState<SourceMode>(hasWorkspacePages ? 'workspace' : 'external');
  const [externalFile, setExternalFile] = useState<{
    name: string;
    size: number;
    pageCount?: number;
    data: ArrayBuffer;
  } | null>(null);
  const [options, setOptions] = useState<ProtectPdfOptions>(DEFAULT_PROTECT_OPTIONS);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showUserPwd, setShowUserPwd] = useState(false);
  const [showOwnerPwd, setShowOwnerPwd] = useState(false);
  const [outputName, setOutputName] = useState('documento-protetto.pdf');
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isEncrypting, setIsEncrypting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSourceMode(hasWorkspacePages ? 'workspace' : 'external');
      setErrorMsg(null);
      setOptions(DEFAULT_PROTECT_OPTIONS);
      setConfirmPassword('');
      setShowUserPwd(false);
      setShowOwnerPwd(false);
      setOutputName('documento-protetto.pdf');
    }
  }, [isOpen, hasWorkspacePages]);

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    const file = acceptedFiles[0];
    if (!file) return;
    setErrorMsg(null);
    setIsLoadingFile(true);
    try {
      const data = await file.arrayBuffer();
      const info = await inspectPdfFile(data);
      if (info.needsUserPassword) {
        setErrorMsg('Questo PDF è già protetto da password di apertura. Sbloccalo prima con "Sblocca PDF".');
        setExternalFile(null);
        return;
      }
      setExternalFile({
        name: file.name,
        size: file.size,
        pageCount: info.pageCount,
        data,
      });
      const base = file.name.replace(/\.pdf$/i, '');
      setOutputName(`${base}-protetto.pdf`);
    } catch (err: any) {
      setExternalFile(null);
      setErrorMsg(err?.message || 'File PDF non valido o danneggiato.');
    } finally {
      setIsLoadingFile(false);
    }
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'application/pdf': ['.pdf'] } as any,
    multiple: false,
    disabled: isEncrypting,
  } as any);

  if (!isOpen) return null;

  const updateOption = <K extends keyof ProtectPdfOptions>(
    key: K,
    value: ProtectPdfOptions[K]
  ) => {
    setOptions((prev) => ({ ...prev, [key]: value }));
    if (errorMsg) setErrorMsg(null);
  };

  const strength = getPasswordStrength(options.userPassword);

  const handleProtectAndDownload = async () => {
    setErrorMsg(null);

    if (sourceMode === 'external' && !externalFile) {
      setErrorMsg('Seleziona un file PDF da proteggere.');
      return;
    }

    const userPwd = options.userPassword.trim();
    const ownerPwd = options.ownerPassword.trim();

    if (!userPwd && !ownerPwd) {
      setErrorMsg('Inserisci almeno una password di apertura oppure una password proprietario per bloccare i permessi.');
      return;
    }

    if (userPwd && userPwd !== confirmPassword.trim()) {
      setErrorMsg('La password di apertura e la conferma non coincidono.');
      return;
    }

    setIsEncrypting(true);
    try {
      let sourceData: ArrayBuffer;
      let defaultName = outputName.trim() || 'documento-protetto.pdf';

      if (sourceMode === 'workspace') {
        const ws = await onGetWorkspacePdf();
        sourceData = ws.data;
        if (!outputName.trim()) {
          defaultName = `${ws.name.replace(/\.pdf$/i, '')}-protetto.pdf`;
        }
      } else {
        sourceData = externalFile!.data;
      }

      const encryptedBytes = await protectPdfBytes(sourceData, options);
      downloadPdfBytes(encryptedBytes, defaultName);

      setIsEncrypting(false);
      setExternalFile(null);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Errore durante la crittografia del PDF.');
      setIsEncrypting(false);
    }
  };

  const printModes: { id: PrintPermission; label: string }[] = [
    { id: 'highResolution', label: 'Alta qualità' },
    { id: 'lowResolution', label: 'Bassa qualità' },
    { id: false, label: 'Disabilitata' },
  ];

  const algorithms: { id: PdfEncryptionAlgorithm; label: string }[] = [
    { id: 'AES-256', label: 'AES-256 (Consigliata)' },
    { id: 'AES-128', label: 'AES-128 (Compatibilità)' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4 overflow-hidden">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50 flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                Proteggi PDF con Password
              </h3>
              <p className="text-xs text-slate-500">
                Cifra il documento in locale con AES-256 e imposta i permessi di accesso
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isEncrypting}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-40"
            title="Chiudi"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 overflow-y-auto flex-1">
          {/* Source Selector */}
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-lg">
              <button
                type="button"
                onClick={() => setSourceMode('workspace')}
                disabled={!hasWorkspacePages || isEncrypting}
                className={cn(
                  'py-2 px-3 text-xs font-semibold rounded-md transition-all disabled:opacity-40 disabled:cursor-not-allowed',
                  sourceMode === 'workspace'
                    ? 'bg-white text-rose-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                Documento attuale {hasWorkspacePages ? `(${selectedPagesCount > 0 ? `${selectedPagesCount} sel.` : `${workspacePageCount} pag.`})` : '(vuoto)'}
              </button>
              <button
                type="button"
                onClick={() => setSourceMode('external')}
                disabled={isEncrypting}
                className={cn(
                  'py-2 px-3 text-xs font-semibold rounded-md transition-all',
                  sourceMode === 'external'
                    ? 'bg-white text-rose-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                Carica PDF esterno
              </button>
            </div>

            {sourceMode === 'workspace' ? (
              <div className="text-xs bg-rose-50 text-rose-900 border border-rose-200 px-3.5 py-2.5 rounded-xl font-medium">
                {selectedPagesCount > 0 ? (
                  <>Verranno cifrate ed esportate le <strong>{selectedPagesCount} pagine selezionate</strong> nell&apos;area di lavoro.</>
                ) : (
                  <>Verrà cifrato ed esportato l&apos;intero documento corrente (<strong>{workspacePageCount} pagine</strong>).</>
                )}
              </div>
            ) : !externalFile ? (
              <div
                {...getRootProps()}
                className={cn(
                  'border-2 border-dashed rounded-xl p-5 text-center transition-all cursor-pointer',
                  isDragActive
                    ? 'border-rose-500 bg-rose-50/70'
                    : 'border-slate-300 hover:border-rose-400 hover:bg-slate-50'
                )}
              >
                <input {...getInputProps()} />
                <div className="flex flex-col items-center gap-1.5">
                  {isLoadingFile ? (
                    <Loader2 className="w-7 h-7 text-rose-600 animate-spin" />
                  ) : (
                    <FileUp className="w-7 h-7 text-rose-600" />
                  )}
                  <p className="text-sm font-semibold text-slate-800">
                    Trascina qui un file PDF oppure clicca per selezionarlo
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 bg-slate-50">
                <FileText className="w-5 h-5 text-rose-600 flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-slate-800 truncate">{externalFile.name}</div>
                  <div className="text-xs text-slate-500">
                    {externalFile.pageCount !== undefined ? `${externalFile.pageCount} pagine · ` : ''}
                    {(externalFile.size / (1024 * 1024)).toFixed(2)} MB
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setExternalFile(null)}
                  disabled={isEncrypting}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                  title="Cambia file"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* Passwords Section */}
          <div className="space-y-3.5 pt-2 border-t border-slate-100">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Password di apertura (Utente)
                </label>
                <div className="relative">
                  <input
                    type={showUserPwd ? 'text' : 'password'}
                    value={options.userPassword}
                    onChange={(e) => updateOption('userPassword', e.target.value)}
                    disabled={isEncrypting}
                    placeholder="Richiesta per aprire il PDF"
                    className="w-full pl-3 pr-9 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowUserPwd((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                  >
                    {showUserPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {options.userPassword && (
                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="flex-1 h-1.5 bg-slate-200 rounded-full overflow-hidden flex gap-0.5">
                      {[1, 2, 3, 4].map((step) => (
                        <div
                          key={step}
                          className={cn(
                            'flex-1 rounded-full transition-colors',
                            step <= strength.score ? strength.color : 'bg-transparent'
                          )}
                        />
                      ))}
                    </div>
                    <span className="text-[11px] font-medium text-slate-600">{strength.label}</span>
                  </div>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Conferma password di apertura
                </label>
                <input
                  type={showUserPwd ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  disabled={isEncrypting || !options.userPassword}
                  placeholder="Ripeti password"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-rose-500 disabled:bg-slate-100 disabled:text-slate-400"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Password proprietario / permessi (opzionale)
              </label>
              <div className="relative">
                <input
                  type={showOwnerPwd ? 'text' : 'password'}
                  value={options.ownerPassword}
                  onChange={(e) => updateOption('ownerPassword', e.target.value)}
                  disabled={isEncrypting}
                  placeholder="Lascia vuota per usare la password di apertura"
                  className="w-full pl-3 pr-9 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
                />
                <button
                  type="button"
                  onClick={() => setShowOwnerPwd((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                >
                  {showOwnerPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 mt-1">
                Per limitare solo stampa/copia senza richiedere una password all&apos;apertura, lascia vuota la password di apertura e compila solo questa.
              </p>
            </div>
          </div>

          {/* Permissions & Cipher */}
          <div className="space-y-3.5 pt-2 border-t border-slate-100">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wider">
              <ShieldCheck className="w-3.5 h-3.5 text-rose-600" />
              Permessi del Documento
            </div>

            {/* Print permission */}
            <div>
              <div className="text-xs font-medium text-slate-700 mb-1.5">Permesso di stampa</div>
              <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                {printModes.map((pm) => (
                  <button
                    key={String(pm.id)}
                    type="button"
                    onClick={() => updateOption('printing', pm.id)}
                    disabled={isEncrypting}
                    className={cn(
                      'py-1.5 text-xs font-medium rounded-md transition-all',
                      options.printing === pm.id
                        ? 'bg-white text-rose-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    {pm.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Permission checkboxes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="flex items-center gap-2.5 p-2.5 rounded-lg bg-slate-50 border border-slate-100 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={options.copying}
                  onChange={(e) => updateOption('copying', e.target.checked)}
                  disabled={isEncrypting}
                  className="rounded accent-rose-600 w-4 h-4"
                />
                <span className="text-xs font-medium text-slate-700">Consenti copia testo e immagini</span>
              </label>

              <label className="flex items-center gap-2.5 p-2.5 rounded-lg bg-slate-50 border border-slate-100 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={options.modifying}
                  onChange={(e) => updateOption('modifying', e.target.checked)}
                  disabled={isEncrypting}
                  className="rounded accent-rose-600 w-4 h-4"
                />
                <span className="text-xs font-medium text-slate-700">Consenti modifica documento</span>
              </label>

              <label className="flex items-center gap-2.5 p-2.5 rounded-lg bg-slate-50 border border-slate-100 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={options.annotating}
                  onChange={(e) => updateOption('annotating', e.target.checked)}
                  disabled={isEncrypting}
                  className="rounded accent-rose-600 w-4 h-4"
                />
                <span className="text-xs font-medium text-slate-700">Consenti commenti e annotazioni</span>
              </label>

              <label className="flex items-center gap-2.5 p-2.5 rounded-lg bg-slate-50 border border-slate-100 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={options.fillingForms}
                  onChange={(e) => updateOption('fillingForms', e.target.checked)}
                  disabled={isEncrypting}
                  className="rounded accent-rose-600 w-4 h-4"
                />
                <span className="text-xs font-medium text-slate-700">Consenti compilazione moduli</span>
              </label>
            </div>

            {/* Algorithm & Output Name */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="text-xs font-medium text-slate-700 mb-1">Crittografia</div>
                <div className="grid grid-cols-2 gap-1 bg-slate-100 p-1 rounded-lg">
                  {algorithms.map((alg) => (
                    <button
                      key={alg.id}
                      type="button"
                      onClick={() => updateOption('algorithm', alg.id)}
                      disabled={isEncrypting}
                      className={cn(
                        'py-1.5 px-1 text-[11px] font-medium rounded-md transition-all',
                        options.algorithm === alg.id
                          ? 'bg-white text-rose-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      {alg.id}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-slate-700 block mb-1">
                  Nome file in uscita
                </label>
                <input
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  disabled={isEncrypting}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
                  placeholder="documento-protetto.pdf"
                />
              </div>
            </div>
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 bg-slate-50 border-t border-slate-200 flex-shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isEncrypting}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-40"
          >
            Annulla
          </button>
          <button
            type="button"
            onClick={handleProtectAndDownload}
            disabled={isEncrypting || (sourceMode === 'external' && !externalFile)}
            className="flex items-center gap-2 px-5 py-2.5 bg-rose-600 text-white rounded-lg text-sm font-semibold hover:bg-rose-700 active:bg-rose-800 shadow-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {isEncrypting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            Proteggi e Scarica PDF
          </button>
        </div>
      </div>
    </div>
  );
}
