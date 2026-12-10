import React, { useState, useCallback, useEffect } from 'react';
import { useDropzone } from 'react-dropzone';
import { v4 as uuidv4 } from 'uuid';
import {
  X,
  Files,
  FileUp,
  ArrowUp,
  ArrowDown,
  Trash2,
  ArrowDownAZ,
  ArrowUpZA,
  ArrowUpDown,
  Download,
  FolderOpen,
  FileText,
  Loader2,
  AlertCircle,
  Plus,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { inspectPdfFile, mergePdfBuffers, downloadPdfBytes } from '@/lib/pdf-security';

interface MergeQueueItem {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  data: ArrayBuffer;
  isFromWorkspace?: boolean;
}

interface MergePdfModalProps {
  isOpen: boolean;
  hasWorkspacePages: boolean;
  workspacePageCount: number;
  onGetWorkspacePdf: () => Promise<{ name: string; data: ArrayBuffer; pageCount: number }>;
  onOpenInWorkspace: (bytes: Uint8Array, fileName: string) => Promise<void>;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function MergePdfModal({
  isOpen,
  hasWorkspacePages,
  workspacePageCount,
  onGetWorkspacePdf,
  onOpenInWorkspace,
  onClose,
}: MergePdfModalProps) {
  const [items, setItems] = useState<MergeQueueItem[]>([]);
  const [outputName, setOutputName] = useState('documento-unito.pdf');
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setErrorMsg(null);
      setProgress(0);
    }
  }, [isOpen]);

  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    if (acceptedFiles.length === 0) return;
    setErrorMsg(null);
    setIsLoadingFiles(true);

    const added: MergeQueueItem[] = [];
    const errors: string[] = [];

    for (const file of acceptedFiles) {
      try {
        const buffer = await file.arrayBuffer();
        const info = await inspectPdfFile(buffer);
        if (info.needsUserPassword) {
          errors.push(`"${file.name}" è protetto da password (sbloccalo prima con Sblocca PDF).`);
          continue;
        }
        added.push({
          id: uuidv4(),
          name: file.name,
          size: file.size,
          pageCount: info.pageCount ?? 0,
          data: buffer,
        });
      } catch {
        errors.push(`"${file.name}" non è un PDF valido o è danneggiato.`);
      }
    }

    if (added.length > 0) {
      setItems((prev) => [...prev, ...added]);
    }
    if (errors.length > 0) {
      setErrorMsg(errors.join(' '));
    }
    setIsLoadingFiles(false);
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: { 'application/pdf': ['.pdf'] } as any,
    multiple: true,
    disabled: isMerging,
  } as any);

  if (!isOpen) return null;

  const handleImportWorkspace = async () => {
    setErrorMsg(null);
    setIsLoadingFiles(true);
    try {
      const ws = await onGetWorkspacePdf();
      setItems((prev) => [
        ...prev,
        {
          id: uuidv4(),
          name: ws.name,
          size: ws.data.byteLength,
          pageCount: ws.pageCount,
          data: ws.data,
          isFromWorkspace: true,
        },
      ]);
    } catch {
      setErrorMsg('Impossibile importare il documento corrente dall\'area di lavoro.');
    } finally {
      setIsLoadingFiles(false);
    }
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    setItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  const sortAsc = () => {
    setItems((prev) => [...prev].sort((a, b) => a.name.localeCompare(b.name, 'it', { numeric: true })));
  };

  const sortDesc = () => {
    setItems((prev) => [...prev].sort((a, b) => b.name.localeCompare(a.name, 'it', { numeric: true })));
  };

  const reverseOrder = () => {
    setItems((prev) => [...prev].reverse());
  };

  const totalPages = items.reduce((acc, item) => acc + item.pageCount, 0);
  const totalSize = items.reduce((acc, item) => acc + item.size, 0);

  const runMerge = async (action: 'download' | 'workspace') => {
    if (items.length < 2) {
      setErrorMsg('Aggiungi almeno 2 file PDF per eseguire l\'unione.');
      return;
    }
    setErrorMsg(null);
    setIsMerging(true);
    setProgress(5);

    try {
      const mergedBytes = await mergePdfBuffers(
        items.map((it) => ({ name: it.name, data: it.data })),
        (pct) => setProgress(pct)
      );

      const finalName = outputName.trim() || 'documento-unito.pdf';
      const normalizedName = finalName.toLowerCase().endsWith('.pdf') ? finalName : `${finalName}.pdf`;

      if (action === 'download') {
        downloadPdfBytes(mergedBytes, normalizedName);
        setIsMerging(false);
        setItems([]);
        onClose();
      } else {
        await onOpenInWorkspace(mergedBytes, normalizedName);
        setIsMerging(false);
        setItems([]);
        onClose();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Errore durante l\'unione dei file PDF.');
      setIsMerging(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4 overflow-hidden">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50 flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center">
              <Files className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                Unisci PDF
              </h3>
              <p className="text-xs text-slate-500">
                Combina più file PDF nell&apos;ordine desiderato senza alcuna perdita di qualità
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isMerging}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-40"
            title="Chiudi"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 overflow-y-auto flex-1">
          {/* Dropzone + Workspace Import */}
          <div className="space-y-2.5">
            <div
              {...getRootProps()}
              className={cn(
                'border-2 border-dashed rounded-xl p-5 text-center transition-all cursor-pointer',
                isDragActive
                  ? 'border-blue-500 bg-blue-50/70'
                  : 'border-slate-300 hover:border-blue-400 hover:bg-slate-50'
              )}
            >
              <input {...getInputProps()} />
              <div className="flex flex-col items-center gap-1.5">
                {isLoadingFiles ? (
                  <Loader2 className="w-7 h-7 text-blue-600 animate-spin" />
                ) : (
                  <FileUp className="w-7 h-7 text-blue-600" />
                )}
                <p className="text-sm font-semibold text-slate-800">
                  {isDragActive
                    ? 'Rilascia i file PDF qui'
                    : 'Trascina qui più file PDF oppure clicca per selezionarli'}
                </p>
                <p className="text-xs text-slate-500">
                  Elaborazione locale nel browser · Mantiene testo vettoriale e qualità originale
                </p>
              </div>
            </div>

            {hasWorkspacePages && (
              <button
                type="button"
                onClick={handleImportWorkspace}
                disabled={isLoadingFiles || isMerging}
                className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg border border-blue-200 bg-blue-50/60 text-blue-800 hover:bg-blue-100/70 text-xs font-semibold transition-colors disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
                Aggiungi documento attuale dall&apos;area di lavoro ({workspacePageCount} pag.)
              </button>
            )}
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* File List & Sorting Controls */}
          {items.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-600">
                  {items.length} file · {totalPages} pagine totali · {formatBytes(totalSize)}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={sortAsc}
                    disabled={items.length < 2 || isMerging}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                    title="Ordina dalla A alla Z"
                  >
                    <ArrowDownAZ className="w-3.5 h-3.5" />
                    A-Z
                  </button>
                  <button
                    type="button"
                    onClick={sortDesc}
                    disabled={items.length < 2 || isMerging}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                    title="Ordina dalla Z alla A"
                  >
                    <ArrowUpZA className="w-3.5 h-3.5" />
                    Z-A
                  </button>
                  <button
                    type="button"
                    onClick={reverseOrder}
                    disabled={items.length < 2 || isMerging}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                    title="Inverti ordine"
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" />
                    Inverti
                  </button>
                  <button
                    type="button"
                    onClick={() => setItems([])}
                    disabled={isMerging}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                    title="Svuota elenco"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Svuota
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-60 overflow-y-auto">
                {items.map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex items-center gap-3 px-3.5 py-2.5 bg-white hover:bg-slate-50/80 transition-colors"
                  >
                    <span className="w-6 h-6 rounded-full bg-slate-100 text-slate-700 text-xs font-bold flex items-center justify-center flex-shrink-0">
                      {idx + 1}
                    </span>
                    <FileText className="w-4 h-4 text-blue-600 flex-shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-slate-800 truncate flex items-center gap-1.5">
                        <span className="truncate">{item.name}</span>
                        {item.isFromWorkspace && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 flex-shrink-0">
                            Area di lavoro
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {item.pageCount} {item.pageCount === 1 ? 'pagina' : 'pagine'} · {formatBytes(item.size)}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => moveItem(idx, -1)}
                        disabled={idx === 0 || isMerging}
                        className="p-1.5 rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 disabled:opacity-30"
                        title="Sposta su"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(idx, 1)}
                        disabled={idx === items.length - 1 || isMerging}
                        className="p-1.5 rounded-md text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 disabled:opacity-30"
                        title="Sposta giù"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        disabled={isMerging}
                        className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-30"
                        title="Rimuovi file"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Output Name */}
              <div>
                <label className="text-xs font-semibold text-slate-600 block mb-1">
                  Nome del file PDF risultante
                </label>
                <input
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  disabled={isMerging}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="documento-unito.pdf"
                />
              </div>
            </div>
          )}

          {/* Merge Progress */}
          {isMerging && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-medium text-blue-700">
                <span>Unione dei file in corso...</span>
                <span className="font-mono">{progress}%</span>
              </div>
              <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-200"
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
            disabled={isMerging}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 rounded-lg transition-colors disabled:opacity-40"
          >
            Annulla
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => runMerge('workspace')}
              disabled={items.length < 2 || isMerging}
              className="flex items-center gap-1.5 px-4 py-2 bg-white border border-blue-300 text-blue-700 rounded-lg text-sm font-semibold hover:bg-blue-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <FolderOpen className="w-4 h-4" />
              Apri nell&apos;area di lavoro
            </button>
            <button
              type="button"
              onClick={() => runMerge('download')}
              disabled={items.length < 2 || isMerging}
              className="flex items-center gap-1.5 px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 active:bg-blue-800 shadow-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isMerging ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              Scarica PDF unito
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
