import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { BookOpen, ArrowRight, Save } from 'lucide-react';
import { v4 as uuidv4 } from 'uuid';
import {
  loadRegisterProfiles,
  saveRegisterProfiles,
  loadActiveProfileId,
  saveActiveProfileId,
  createNewRegisterProfile,
  exportProfilesToJson,
  parseImportedProfilesJson,
} from '../../lib/register-profiles';
import {
  loadSourcePdf,
  buildInitialSpreads,
  runRegisterCoherenceBatch,
  clearRegisterPreviewCache,
} from '../../lib/register-batch';
import type {
  RegisterProfile,
  RightAngle,
  SourcePdfDocument,
  SpreadPair,
  SpreadHalfSlot,
  SpreadOverrides,
  CoherenceCheckReport,
  CoherenceSuggestionType,
} from '../../lib/register-types';
import { RegisterSidebar } from './RegisterSidebar';
import { RegisterUploadPairStep } from './RegisterUploadPairStep';
import { RegisterCropAlignStep } from './RegisterCropAlignStep';
import { RegisterShadowStep } from './RegisterShadowStep';
import { RegisterExportStep } from './RegisterExportStep';
import type { BlankPageInsertMode } from '../InsertBlankPageModal';

type RegisterStepId = 'pair' | 'calibrate' | 'shadow' | 'export';

interface RegisterWorkspaceProps {
  onExitRegisterMode: () => void;
  onOpenExportedPdfInEditor: (bytes: Uint8Array, fileName: string) => void;
}

export const RegisterWorkspace: React.FC<RegisterWorkspaceProps> = ({
  onExitRegisterMode,
  onOpenExportedPdfInEditor,
}) => {
  // Profiles state persisted in localStorage
  const [profiles, setProfiles] = useState<RegisterProfile[]>(() => loadRegisterProfiles());
  const [activeProfileId, setActiveProfileId] = useState<string>(() => {
    const initial = loadRegisterProfiles();
    return loadActiveProfileId(initial);
  });

  const savedActiveProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0],
    [profiles, activeProfileId]
  );

  const [draftProfile, setDraftProfile] = useState<RegisterProfile>(() => savedActiveProfile);
  const [step, setStep] = useState<RegisterStepId>('pair');
  const [pairWizardStep, setPairWizardStep] = useState<1 | 2>(1);

  const [sources, setSources] = useState<{
    left: SourcePdfDocument | null;
    right: SourcePdfDocument | null;
    combined: SourcePdfDocument | null;
  }>({ left: null, right: null, combined: null });

  const [spreads, setSpreads] = useState<SpreadPair[]>([]);
  const [undoStack, setUndoStack] = useState<SpreadPair[][]>([]);
  const [selectedSpreadIndex, setSelectedSpreadIndex] = useState(0);

  const [coherenceReports, setCoherenceReports] = useState<Map<string, CoherenceCheckReport>>(
    () => new Map()
  );
  const [coherenceRunning, setCoherenceRunning] = useState(false);
  const [coherenceProgress, setCoherenceProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const coherenceAbortRef = useRef<AbortController | null>(null);

  const isDirty = useMemo(() => {
    return JSON.stringify(draftProfile) !== JSON.stringify(savedActiveProfile);
  }, [draftProfile, savedActiveProfile]);

  const sourceMap = useMemo(() => {
    const map = new Map<string, SourcePdfDocument>();
    if (sources.left) map.set(sources.left.id, sources.left);
    if (sources.right) map.set(sources.right.id, sources.right);
    if (sources.combined) map.set(sources.combined.id, sources.combined);
    return map;
  }, [sources]);

  useEffect(() => {
    return () => {
      clearRegisterPreviewCache();
    };
  }, []);

  // Keyboard Ctrl+Z for pairing edits on Step 1
  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setSpreads(last);
      return prev.slice(0, -1);
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (step === 'pair' && undoStack.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [step, undoStack.length, handleUndo]);

  const pushUndoAndSetSpreads = (updater: (prev: SpreadPair[]) => SpreadPair[]) => {
    setSpreads((prev) => {
      setUndoStack((stack) => [...stack.slice(-24), prev]);
      return updater(prev);
    });
  };

  // Profile actions
  const handleSelectProfile = (id: string) => {
    const found = profiles.find((p) => p.id === id);
    if (!found) return;
    setActiveProfileId(id);
    saveActiveProfileId(id);
    setDraftProfile(found);
  };

  const handleUpdateProfile = (patch: Partial<RegisterProfile>) => {
    setDraftProfile((prev) => {
      const next = { ...prev, ...patch };
      // If pairingMode or swapAlternatingStart changed and sources exist, rebuild automatically
      if (
        (patch.pairingMode !== undefined && patch.pairingMode !== prev.pairingMode) ||
        (patch.swapAlternatingStart !== undefined &&
          patch.swapAlternatingStart !== prev.swapAlternatingStart)
      ) {
        const rebuilt = buildInitialSpreads(sources, next);
        setSpreads(rebuilt);
        setUndoStack([]);
        setCoherenceReports(new Map());
        setSelectedSpreadIndex(0);
      }
      return next;
    });
  };

  const handleSaveProfile = () => {
    const updated: RegisterProfile = {
      ...draftProfile,
      updatedAt: new Date().toISOString(),
    };
    const nextList = profiles.map((p) => (p.id === updated.id ? updated : p));
    setProfiles(nextList);
    setDraftProfile(updated);
    saveRegisterProfiles(nextList);
  };

  const handleCreateProfile = (name: string, notes: string) => {
    const created = createNewRegisterProfile(draftProfile, name, notes);
    const nextList = [...profiles, created];
    setProfiles(nextList);
    saveRegisterProfiles(nextList);
    setActiveProfileId(created.id);
    saveActiveProfileId(created.id);
    setDraftProfile(created);
  };

  const handleDuplicateProfile = (id: string) => {
    const base = profiles.find((p) => p.id === id);
    if (!base) return;
    const dup = createNewRegisterProfile(base, `${base.name} (Copia)`, base.notes);
    const nextList = [...profiles, dup];
    setProfiles(nextList);
    saveRegisterProfiles(nextList);
    setActiveProfileId(dup.id);
    saveActiveProfileId(dup.id);
    setDraftProfile(dup);
  };

  const handleDeleteProfile = (id: string) => {
    const target = profiles.find((p) => p.id === id);
    if (!target || target.isBuiltIn) return;
    const nextList = profiles.filter((p) => p.id !== id);
    setProfiles(nextList);
    saveRegisterProfiles(nextList);
    if (activeProfileId === id && nextList.length > 0) {
      setActiveProfileId(nextList[0].id);
      saveActiveProfileId(nextList[0].id);
      setDraftProfile(nextList[0]);
    }
  };

  const handleExportProfiles = () => {
    const json = exportProfilesToJson(profiles);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'profili_registri_ostuni.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportProfiles = (jsonText: string) => {
    try {
      const imported = parseImportedProfilesJson(jsonText);
      const nextList = [...profiles, ...imported];
      setProfiles(nextList);
      saveRegisterProfiles(nextList);
      return { ok: true, count: imported.length };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message || 'File JSON non valido.',
      };
    }
  };

  // Source ingestion & auto pairing
  const handleLoadPdf = async (file: File, role: 'left' | 'right' | 'combined') => {
    const loaded = await loadSourcePdf(file, role);
    clearRegisterPreviewCache();
    const nextSources = {
      ...sources,
      [role]: loaded,
    };
    setSources(nextSources);
    const rebuilt = buildInitialSpreads(nextSources, draftProfile);
    setSpreads(rebuilt);
    setUndoStack([]);
    setCoherenceReports(new Map());
    setSelectedSpreadIndex(0);
  };

  const handleRebuildAutoSpreads = () => {
    pushUndoAndSetSpreads(() => buildInitialSpreads(sources, draftProfile));
    setCoherenceReports(new Map());
    setSelectedSpreadIndex(0);
  };

  const handleResetWorkspace = () => {
    coherenceAbortRef.current?.abort();
    clearRegisterPreviewCache();
    setSources({ left: null, right: null, combined: null });
    setSpreads([]);
    setUndoStack([]);
    setCoherenceReports(new Map());
    setSelectedSpreadIndex(0);
    setPairWizardStep(1);
    setStep('pair');
  };

  // Manual pairing correction primitives
  const handleSwapSpread = (index: number) => {
    pushUndoAndSetSpreads((prev) =>
      prev.map((sp, i) =>
        i === index ? { ...sp, left: sp.right, right: sp.left, verifiedOk: false } : sp
      )
    );
  };

  const handleInsertBlankShift = (
    index: number,
    side: 'left' | 'right',
    mode: BlankPageInsertMode = 'push_all'
  ) => {
    pushUndoAndSetSpreads((prev) => {
      const leftStream = prev.map((s) => s.left);
      const rightStream = prev.map((s) => s.right);
      const targetStream = side === 'left' ? leftStream : rightStream;

      if (mode === 'balance_count') {
        // Shift subsequent slots ONLY up to the first available empty slot at k >= index
        const firstEmptyIdx = targetStream.findIndex((slot, k) => k >= index && slot === null);
        if (firstEmptyIdx !== -1) {
          targetStream.splice(firstEmptyIdx, 1);
          targetStream.splice(index, 0, null);
        } else {
          // Safety fallback: do not drop real pages if no empty slot exists
          return prev;
        }
      } else {
        // 'push_all': push ALL subsequent slots forward by 1
        targetStream.splice(index, 0, null);
      }

      const maxLen = Math.max(leftStream.length, rightStream.length);
      const next: SpreadPair[] = [];
      for (let i = 0; i < maxLen; i++) {
        const l = leftStream[i] ?? null;
        const r = rightStream[i] ?? null;
        // Trim extra trailing completely-empty rows beyond the pushed content
        if (!l && !r && i >= prev.length) continue;
        next.push({
          id: prev[i]?.id ?? uuidv4(),
          left: l,
          right: r,
          included: prev[i]?.included ?? true,
          verifiedOk: i < index ? prev[i]?.verifiedOk : false,
          overrides: prev[i]?.overrides,
        });
      }
      return next;
    });
  };

  const handleRemoveHalfShift = (index: number, side: 'left' | 'right') => {
    pushUndoAndSetSpreads((prev) => {
      const leftStream = prev.map((s) => s.left);
      const rightStream = prev.map((s) => s.right);

      if (side === 'left') {
        leftStream.splice(index, 1);
      } else {
        rightStream.splice(index, 1);
      }

      const maxLen = Math.max(leftStream.length, rightStream.length);
      const next: SpreadPair[] = [];
      for (let i = 0; i < maxLen; i++) {
        const l = leftStream[i] ?? null;
        const r = rightStream[i] ?? null;
        if (!l && !r) continue;
        next.push({
          id: prev[i]?.id ?? uuidv4(),
          left: l,
          right: r,
          included: prev[i]?.included ?? true,
          verifiedOk: i < index ? prev[i]?.verifiedOk : false,
          overrides: prev[i]?.overrides,
        });
      }
      return next;
    });
  };

  const handleRotateHalfOverride = (
    index: number,
    side: 'left' | 'right',
    stepDeg: RightAngle = 90
  ) => {
    pushUndoAndSetSpreads((prev) =>
      prev.map((sp, i) => {
        if (i !== index) return sp;
        const slot = side === 'left' ? sp.left : sp.right;
        if (!slot) return sp;
        const currentRot =
          slot.rotationOverride !== undefined
            ? slot.rotationOverride
            : (() => {
                const isOdd = (slot.pageIndex + 1) % 2 === 1;
                if (side === 'left') {
                  return isOdd
                    ? draftProfile.leftOddRotation
                    : draftProfile.leftEvenRotation;
                }
                return isOdd
                  ? draftProfile.rightOddRotation
                  : draftProfile.rightEvenRotation;
              })();
        const nextRot = ((currentRot + stepDeg) % 360) as RightAngle;
        const updatedSlot: SpreadHalfSlot = { ...slot, rotationOverride: nextRot };
        return side === 'left'
          ? { ...sp, left: updatedSlot, verifiedOk: false }
          : { ...sp, right: updatedSlot, verifiedOk: false };
      })
    );
  };

  const handleAssignHalfSlot = (
    index: number,
    side: 'left' | 'right',
    slot: SpreadHalfSlot | null
  ) => {
    pushUndoAndSetSpreads((prev) =>
      prev.map((sp, i) => {
        if (i !== index) return sp;
        return side === 'left'
          ? { ...sp, left: slot, verifiedOk: false }
          : { ...sp, right: slot, verifiedOk: false };
      })
    );
  };

  const handleToggleInclude = (index: number) => {
    pushUndoAndSetSpreads((prev) =>
      prev.map((sp, i) => (i === index ? { ...sp, included: !sp.included } : sp))
    );
  };

  const handleMarkVerified = (spreadId: string) => {
    setSpreads((prev) =>
      prev.map((sp) => (sp.id === spreadId ? { ...sp, verifiedOk: true } : sp))
    );
    setCoherenceReports((prev) => {
      const next = new Map<string, CoherenceCheckReport>(prev);
      const existing = next.get(spreadId);
      if (existing) {
        next.set(spreadId, { ...existing, status: 'verified' });
      }
      return next;
    });
  };

  const handleApplySuggestion = (index: number, type: CoherenceSuggestionType) => {
    if (type === 'insert_blank_left') {
      const hasSlack = spreads.some((s, k) => k >= index && s.left === null);
      handleInsertBlankShift(index, 'left', hasSlack ? 'balance_count' : 'push_all');
    } else if (type === 'insert_blank_right') {
      const hasSlack = spreads.some((s, k) => k >= index && s.right === null);
      handleInsertBlankShift(index, 'right', hasSlack ? 'balance_count' : 'push_all');
    } else if (type === 'remove_left') handleRemoveHalfShift(index, 'left');
    else if (type === 'remove_right') handleRemoveHalfShift(index, 'right');
    else if (type === 'rotate_left_180') handleRotateHalfOverride(index, 'left', 180);
    else if (type === 'rotate_right_180') handleRotateHalfOverride(index, 'right', 180);
  };

  const handleUpdateSpreadOverrides = (
    index: number,
    overrides: SpreadOverrides | undefined
  ) => {
    setSpreads((prev) =>
      prev.map((sp, i) => (i === index ? { ...sp, overrides } : sp))
    );
  };

  // Run SX ↔ DX Coherence Verification
  const handleRunCoherenceCheck = async () => {
    if (spreads.length === 0) return;
    coherenceAbortRef.current?.abort();
    const ctrl = new AbortController();
    coherenceAbortRef.current = ctrl;
    setCoherenceRunning(true);
    setCoherenceProgress({ current: 0, total: spreads.length });

    try {
      const reports = await runRegisterCoherenceBatch(
        sourceMap,
        spreads,
        draftProfile,
        (current, total) => setCoherenceProgress({ current, total }),
        ctrl.signal
      );
      const map = new Map<string, CoherenceCheckReport>();
      for (const r of reports) {
        map.set(r.spreadId, r);
      }
      setCoherenceReports(map);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.error('Errore verifica coerenza:', err);
      }
    } finally {
      setCoherenceRunning(false);
      setCoherenceProgress(null);
      coherenceAbortRef.current = null;
    }
  };

  const includedCount = useMemo(
    () => spreads.filter((s) => s.included && (s.left || s.right)).length,
    [spreads]
  );

  const steps: Array<{ id: RegisterStepId; num: string; label: string }> = [
    { id: 'pair', num: '1', label: 'Carica & Abbina' },
    { id: 'calibrate', num: '2', label: 'Taglio & Righe' },
    { id: 'shadow', num: '3', label: 'Pulizia & Ombra' },
    { id: 'export', num: '4', label: 'Esporta' },
  ];

  const handlePrimaryNext = () => {
    if (step === 'pair') setStep('calibrate');
    else if (step === 'calibrate') setStep('shadow');
    else if (step === 'shadow') setStep('export');
    else if (isDirty) handleSaveProfile();
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col text-slate-900">
      {/* Exact 3-Zone 1-Row Top Bar */}
      <header className="h-14 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-4 shrink-0">
        {/* Zone 1: Wordmark */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-md bg-blue-700 text-white flex items-center justify-center shrink-0">
            <BookOpen className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-sm font-bold text-slate-900 leading-tight truncate">
              Gestione Registri
            </h1>
            <p className="text-[11px] text-slate-500 truncate leading-tight">
              {draftProfile.name}
            </p>
          </div>
        </div>

        {/* Zone 2: 4 Single-Line Workflow Links */}
        <nav
          aria-label="Fasi ricostruzione registro"
          className="hidden md:flex items-center gap-1"
        >
          {steps.map((s) => {
            const active = step === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(s.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                  active
                    ? 'bg-blue-50 text-blue-800 border border-blue-200'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-transparent'
                }`}
              >
                <span className="font-mono text-[11px] opacity-75">{s.num}.</span>
                {s.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center shrink-0">
          {step !== 'export' ? (
            <button
              type="button"
              onClick={handlePrimaryNext}
              disabled={spreads.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded-md transition-colors"
            >
              {step === 'pair'
                ? 'Avanti: Taglio & Righe'
                : step === 'calibrate'
                  ? 'Avanti: Pulizia & Ombra'
                  : 'Avanti: Esporta'}
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSaveProfile}
              disabled={!isDirty}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded-md transition-colors"
            >
              <Save className="w-3.5 h-3.5" />
              Salva Profilo
            </button>
          )}
        </div>
      </header>

      {/* Main Workspace Body */}
      <div className="flex flex-1 min-h-0">
        <RegisterSidebar
          profiles={profiles}
          activeProfileId={activeProfileId}
          draftProfile={draftProfile}
          isDirty={isDirty}
          sources={sources}
          spreadCount={spreads.length}
          includedCount={includedCount}
          onExitRegisterMode={onExitRegisterMode}
          onSelectProfile={handleSelectProfile}
          onSaveProfile={handleSaveProfile}
          onCreateProfile={handleCreateProfile}
          onDuplicateProfile={handleDuplicateProfile}
          onDeleteProfile={handleDeleteProfile}
          onExportProfiles={handleExportProfiles}
          onImportProfiles={handleImportProfiles}
          onResetWorkspace={handleResetWorkspace}
        />

        <main className="flex-1 min-w-0 overflow-y-auto h-[calc(100vh-56px)]">
          {step === 'pair' && (
            <RegisterUploadPairStep
              profile={draftProfile}
              sources={sources}
              sourceMap={sourceMap}
              spreads={spreads}
              wizardStep={pairWizardStep}
              onChangeWizardStep={setPairWizardStep}
              coherenceReports={coherenceReports}
              coherenceRunning={coherenceRunning}
              coherenceProgress={coherenceProgress}
              canUndo={undoStack.length > 0}
              onUpdateProfile={handleUpdateProfile}
              onLoadPdf={handleLoadPdf}
              onRebuildAutoSpreads={handleRebuildAutoSpreads}
              onUndo={handleUndo}
              onRunCoherenceCheck={handleRunCoherenceCheck}
              onCancelCoherenceCheck={() => coherenceAbortRef.current?.abort()}
              onSwapSpread={handleSwapSpread}
              onInsertBlankShift={handleInsertBlankShift}
              onRemoveHalfShift={handleRemoveHalfShift}
              onRotateHalfOverride={handleRotateHalfOverride}
              onAssignHalfSlot={handleAssignHalfSlot}
              onToggleInclude={handleToggleInclude}
              onMarkVerified={handleMarkVerified}
              onApplySuggestion={handleApplySuggestion}
              onProceedToCalibrate={(idx) => {
                if (idx !== undefined) setSelectedSpreadIndex(idx);
                setStep('calibrate');
              }}
            />
          )}

          {step === 'calibrate' && (
            <RegisterCropAlignStep
              profile={draftProfile}
              sourceMap={sourceMap}
              spreads={spreads}
              selectedIndex={selectedSpreadIndex}
              coherenceReports={coherenceReports}
              onSelectSpread={setSelectedSpreadIndex}
              onUpdateProfile={handleUpdateProfile}
              onUpdateSpreadOverrides={handleUpdateSpreadOverrides}
            />
          )}

          {step === 'shadow' && (
            <RegisterShadowStep
              profile={draftProfile}
              sourceMap={sourceMap}
              spreads={spreads}
              selectedIndex={selectedSpreadIndex}
              onSelectSpread={setSelectedSpreadIndex}
              onUpdateProfile={handleUpdateProfile}
              onUpdateSpreadOverrides={handleUpdateSpreadOverrides}
            />
          )}

          {step === 'export' && (
            <RegisterExportStep
              profile={draftProfile}
              sourceMap={sourceMap}
              spreads={spreads}
              coherenceReports={coherenceReports}
              onUpdateProfile={handleUpdateProfile}
              onJumpToAnomalies={() => {
                setPairWizardStep(2);
                setStep('pair');
              }}
              onOpenExportedPdfInEditor={onOpenExportedPdfInEditor}
            />
          )}
        </main>
      </div>
    </div>
  );
};
