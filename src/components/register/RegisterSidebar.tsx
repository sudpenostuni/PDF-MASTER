import React, { useState, useRef } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Plus,
  Copy,
  Trash2,
  Save,
  Download,
  Upload,
  FileText,
  RotateCcw,
  Check,
  X,
  AlertCircle,
} from 'lucide-react';
import type { RegisterProfile, SourcePdfDocument } from '../../lib/register-types';

interface RegisterSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  profiles: RegisterProfile[];
  activeProfileId: string;
  draftProfile: RegisterProfile;
  isDirty: boolean;
  sources: {
    left: SourcePdfDocument | null;
    right: SourcePdfDocument | null;
    combined: SourcePdfDocument | null;
  };
  spreadCount: number;
  includedCount: number;
  onExitRegisterMode: () => void;
  onSelectProfile: (id: string) => void;
  onSaveProfile: () => void;
  onCreateProfile: (name: string, notes: string) => void;
  onDuplicateProfile: (id: string) => void;
  onDeleteProfile: (id: string) => void;
  onExportProfiles: () => void;
  onImportProfiles: (jsonText: string) => { ok: boolean; error?: string; count?: number };
  onResetWorkspace: () => void;
}

export const RegisterSidebar: React.FC<RegisterSidebarProps> = ({
  isOpen,
  onClose,
  profiles,
  activeProfileId,
  draftProfile,
  isDirty,
  sources,
  spreadCount,
  includedCount,
  onExitRegisterMode,
  onSelectProfile,
  onSaveProfile,
  onCreateProfile,
  onDuplicateProfile,
  onDeleteProfile,
  onExportProfiles,
  onImportProfiles,
  onResetWorkspace,
}) => {
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [importFeedback, setImportFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    onCreateProfile(trimmed, newNotes.trim());
    setNewName('');
    setNewNotes('');
    setShowNewForm(false);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = onImportProfiles(text);
      if (res.ok) {
        setImportFeedback({
          type: 'ok',
          text: `Importati ${res.count ?? 0} profili.`,
        });
      } else {
        setImportFeedback({
          type: 'err',
          text: res.error || 'File JSON non valido.',
        });
      }
    } catch {
      setImportFeedback({ type: 'err', text: 'Impossibile leggere il file.' });
    }
    e.target.value = '';
    setTimeout(() => setImportFeedback(null), 4000);
  };

  const activeSources = (() => {
    const raw =
      draftProfile.pairingMode === 'two_files'
        ? [sources.left, sources.right]
        : [sources.combined];
    const seen = new Set<string>();
    const list: SourcePdfDocument[] = [];
    for (const s of raw) {
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        list.push(s);
      }
    }
    return list;
  })();

  return (
    <div className="fixed inset-0 z-50 flex">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
        onClick={onClose}
      />

      {/* Slide-over Drawer Panel */}
      <aside className="relative z-10 w-[300px] max-w-[88vw] bg-white border-r border-slate-200 shadow-2xl flex flex-col h-full select-none">
        {/* Drawer Header */}
        <div className="px-3.5 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <BookOpen className="w-4 h-4 text-blue-700" />
            Profili &amp; Registro Caricato
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 rounded transition-colors"
            title="Chiudi pannello profili"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Profiles Section */}
        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Profili Salvati
            </div>
          <button
            type="button"
            onClick={() => setShowNewForm((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 rounded transition-colors"
            title="Salva configurazione corrente come nuovo profilo"
          >
            <Plus className="w-3.5 h-3.5" />
            Nuovo
          </button>
        </div>

        {/* Dirty profile indicator + quick save */}
        {isDirty && (
          <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-md space-y-2">
            <div className="flex items-start gap-1.5 text-[11px] text-amber-900 leading-snug">
              <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Modifiche non salvate su <strong>{draftProfile.name}</strong>.
              </span>
            </div>
            <button
              type="button"
              onClick={onSaveProfile}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              Salva nel profilo
            </button>
          </div>
        )}

        {/* Inline New Profile Form */}
        {showNewForm && (
          <form
            onSubmit={handleCreateSubmit}
            className="p-2.5 bg-slate-50 border border-slate-200 rounded-md space-y-2"
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Es. Edilizia 1994 – Ostuni"
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600"
              autoFocus
            />
            <textarea
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Note formato/rotazione (opzionale)"
              rows={2}
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:border-blue-600 resize-none"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                disabled={!newName.trim()}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded"
              >
                <Check className="w-3.5 h-3.5" />
                Crea profilo
              </button>
              <button
                type="button"
                onClick={() => setShowNewForm(false)}
                className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-200 rounded"
                title="Annulla"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        )}

        {/* Profile List */}
        <div className="space-y-1.5">
          {profiles.map((prof) => {
            const isActive = prof.id === activeProfileId;
            return (
              <div
                key={prof.id}
                className={`group rounded-md border transition-colors ${
                  isActive
                    ? 'bg-blue-50/70 border-blue-300'
                    : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectProfile(prof.id)}
                  className="w-full text-left px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-xs font-semibold leading-snug truncate ${
                        isActive ? 'text-blue-900' : 'text-slate-800'
                      }`}
                    >
                      {prof.name}
                    </span>
                    {isActive && (
                      <span className="text-[10px] font-mono font-semibold text-blue-700 shrink-0">
                        ATTIVO
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500">
                    <span>
                      SX {prof.leftOddRotation}°/{prof.leftEvenRotation}°
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>
                      DX {prof.rightOddRotation}°/{prof.rightEvenRotation}°
                    </span>
                  </div>
                </button>

                <div className="flex items-center justify-between px-2.5 py-1 border-t border-slate-100 text-[11px] text-slate-500">
                  <span className="truncate">
                    {prof.pairingMode === 'two_files'
                      ? '2 PDF (SX+DX)'
                      : prof.pairingMode === 'single_alternating'
                        ? 'PDF Alternato'
                        : 'PDF 2 Blocchi'}
                  </span>
                  <div className="flex items-center gap-1 opacity-75 group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => onDuplicateProfile(prof.id)}
                      className="p-1 text-slate-500 hover:text-blue-700 hover:bg-white rounded"
                      title="Duplica profilo"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    {!prof.isBuiltIn && (
                      <button
                        type="button"
                        onClick={() => onDeleteProfile(prof.id)}
                        className="p-1 text-slate-500 hover:text-red-600 hover:bg-white rounded"
                        title="Elimina profilo personalizzato"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* JSON Export / Import */}
        <div className="pt-2 border-t border-slate-200 flex items-center gap-1.5">
          <button
            type="button"
            onClick={onExportProfiles}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded transition-colors"
            title="Esporta tutti i profili su file JSON"
          >
            <Download className="w-3 h-3 text-slate-500" />
            Esporta JSON
          </button>
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded transition-colors"
            title="Importa profili da file JSON"
          >
            <Upload className="w-3 h-3 text-slate-500" />
            Importa JSON
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={handleImportFile}
          />
        </div>

        {importFeedback && (
          <div
            className={`px-2.5 py-1.5 text-[11px] rounded border ${
              importFeedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {importFeedback.text}
          </div>
        )}
      </div>

      {/* Loaded Files Summary Footer */}
      <div className="p-3 border-t border-slate-200 bg-slate-50/70 space-y-2">
        <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          <span>Registro Caricato</span>
          <span className="font-mono tabular-nums text-slate-700">
            {includedCount}/{spreadCount} prospetti
          </span>
        </div>

        {activeSources.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            Nessun PDF caricato. Carica le facciate nella Fase 1.
          </p>
        ) : (
          <div className="space-y-1">
            {activeSources.map((src) => (
              <div
                key={`${src.role}-${src.id}`}
                className="flex items-center justify-between gap-2 text-[11px] text-slate-700"
              >
                <span className="flex items-center gap-1.5 truncate">
                  <FileText className="w-3 h-3 text-blue-600 shrink-0" />
                  <span className="truncate" title={src.name}>
                    {src.role === 'left'
                      ? 'SX: '
                      : src.role === 'right'
                        ? 'DX: '
                        : 'Unico: '}
                    {src.name}
                  </span>
                </span>
                <span className="font-mono tabular-nums text-slate-500 shrink-0">
                  {src.pageCount}p
                </span>
              </div>
            ))}
          </div>
        )}

        {activeSources.length > 0 && (
          <button
            type="button"
            onClick={onResetWorkspace}
            className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 border border-slate-200 rounded transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            Nuovo registro (svuota)
          </button>
        )}

        <button
          type="button"
          onClick={onExitRegisterMode}
          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded transition-colors"
        >
          <ArrowLeft className="w-3 h-3 text-slate-500" />
          Torna a Gestione PDF
        </button>
      </div>
    </aside>
    </div>
  );
};
