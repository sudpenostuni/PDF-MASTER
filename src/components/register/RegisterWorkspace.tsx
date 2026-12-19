import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ArrowLeft, ArrowRight, Save, SlidersHorizontal, RotateCcw } from 'lucide-react';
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
  buildInitialSpreads,
  pagesToRegisterSpreads,
  registerSpreadsToPages,
  runRegisterCoherenceBatch,
  clearRegisterPreviewCache,
} from '../../lib/register-batch';
import {
  loadPDF,
  type PDFFile,
  type PageItem,
} from '../../lib/pdf-utils';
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
  isActive: boolean;
  sharedFiles: PDFFile[];
  sharedPages: PageItem[];
  sharedAssetRevision: number;
  onSyncSharedAssetsFromRegister: (nextFiles: PDFFile[], nextPages: PageItem[]) => void;
  onClearSharedAssets: () => void;
  onExitRegisterMode: () => void;
  onOpenExportedPdfInEditor: (bytes: Uint8Array, fileName: string) => void;
}

function pdfFileToSource(
  file: PDFFile | undefined,
  role: 'left' | 'right' | 'combined'
): SourcePdfDocument | null {
  if (!file) return null;
  return {
    id: file.id,
    name: file.name,
    role,
    data: file.data,
    pageCount: file.pageCount,
  };
}

export const RegisterWorkspace: React.FC<RegisterWorkspaceProps> = ({
  isActive,
  sharedFiles,
  sharedPages,
  sharedAssetRevision,
  onSyncSharedAssetsFromRegister,
  onClearSharedAssets,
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
  const [profilesDrawerOpen, setProfilesDrawerOpen] = useState(false);

  // Maps shared PDFFile IDs to Left / Right / Combined roles
  const [roleFileIds, setRoleFileIds] = useState<{
    leftFileId: string | null;
    rightFileId: string | null;
    combinedFileId: string | null;
  }>({ leftFileId: null, rightFileId: null, combinedFileId: null });

  const [spreads, setSpreads] = useState<SpreadPair[]>([]);
  const spreadsRef = useRef<SpreadPair[]>(spreads);
  spreadsRef.current = spreads;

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

  // Resolve effective role IDs against sharedFiles (so files loaded in Gestione PDF are auto-mapped!)
  const resolvedRoleIds = useMemo(() => {
    const byId = new Set(sharedFiles.map((f) => f.id));
    let leftFileId = roleFileIds.leftFileId && byId.has(roleFileIds.leftFileId) ? roleFileIds.leftFileId : null;
    let rightFileId = roleFileIds.rightFileId && byId.has(roleFileIds.rightFileId) ? roleFileIds.rightFileId : null;
    let combinedFileId =
      roleFileIds.combinedFileId && byId.has(roleFileIds.combinedFileId)
        ? roleFileIds.combinedFileId
        : null;

    if (sharedFiles.length > 0) {
      if (!combinedFileId) combinedFileId = sharedFiles[0].id;
      if (!leftFileId) leftFileId = sharedFiles[0].id;
      if (!rightFileId && sharedFiles.length >= 2) {
        rightFileId = sharedFiles.find((f) => f.id !== leftFileId)?.id ?? null;
      }
    }
    return { leftFileId, rightFileId, combinedFileId };
  }, [sharedFiles, roleFileIds]);

  const sources = useMemo(() => {
    const findFile = (id: string | null) =>
      id ? sharedFiles.find((f) => f.id === id) : undefined;
    return {
      left: pdfFileToSource(findFile(resolvedRoleIds.leftFileId), 'left'),
      right: pdfFileToSource(findFile(resolvedRoleIds.rightFileId), 'right'),
      combined: pdfFileToSource(findFile(resolvedRoleIds.combinedFileId), 'combined'),
    };
  }, [sharedFiles, resolvedRoleIds]);

  const sourceMap = useMemo(() => {
    const map = new Map<string, SourcePdfDocument>();
    for (const f of sharedFiles) {
      const role: 'left' | 'right' | 'combined' =
        f.id === resolvedRoleIds.leftFileId
          ? 'left'
          : f.id === resolvedRoleIds.rightFileId
            ? 'right'
            : 'combined';
      map.set(f.id, {
        id: f.id,
        name: f.name,
        role,
        data: f.data,
        pageCount: f.pageCount,
      });
    }
    return map;
  }, [sharedFiles, resolvedRoleIds]);

  // Synchronize sharedPages (from Gestione PDF) into Register Mode whenever Gestione PDF updates assets
  const lastSyncedRevisionRef = useRef<number>(-1);
  useEffect(() => {
    if (lastSyncedRevisionRef.current === sharedAssetRevision) return;
    lastSyncedRevisionRef.current = sharedAssetRevision;

    clearRegisterPreviewCache();

    if (sharedPages.length === 0) {
      setSpreads([]);
      setUndoStack([]);
      setCoherenceReports(new Map());
      setSelectedSpreadIndex(0);
      return;
    }

    // If user loaded a single PDF in Gestione PDF while active profile was 'two_files',
    // automatically adapt pairing mode to 'single_alternating' so both halves appear immediately!
    let effectiveProfile = draftProfile;
    if (sharedFiles.length === 1 && draftProfile.pairingMode === 'two_files') {
      effectiveProfile = { ...draftProfile, pairingMode: 'single_alternating' };
      setDraftProfile(effectiveProfile);
    }

    const syncedSpreads = pagesToRegisterSpreads(
      sharedPages,
      effectiveProfile,
      resolvedRoleIds,
      spreadsRef.current
    );
    setSpreads(syncedSpreads);
    setCoherenceReports(new Map());
    setSelectedSpreadIndex((idx) => Math.max(0, Math.min(syncedSpreads.length - 1, idx)));
  }, [sharedAssetRevision, sharedPages, sharedFiles.length, draftProfile, resolvedRoleIds]);

  useEffect(() => {
    return () => {
      clearRegisterPreviewCache();
    };
  }, []);

  // Helper that updates spreads cleanly (no nested setState) AND syncs back to Gestione PDF immediately!
  const applySpreadsChange = useCallback(
    (
      updater: (prev: SpreadPair[]) => SpreadPair[],
      options: { recordUndo?: boolean; profileOverride?: RegisterProfile; filesOverride?: PDFFile[] } = {}
    ) => {
      const prev = spreadsRef.current;
      const next = updater(prev);
      if (next === prev) return;

      if (options.recordUndo !== false) {
        setUndoStack((stack) => [...stack.slice(-24), prev]);
      }
      spreadsRef.current = next;
      setSpreads(next);

      const activeProf = options.profileOverride ?? draftProfile;
      const activeFiles = options.filesOverride ?? sharedFiles;
      const projectedPages = registerSpreadsToPages(next, activeProf);
      onSyncSharedAssetsFromRegister(activeFiles, projectedPages);
    },
    [draftProfile, sharedFiles, onSyncSharedAssetsFromRegister]
  );

  // Keyboard Ctrl+Z for pairing edits on Step 1 (only while Register Mode is active!)
  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      spreadsRef.current = last;
      setSpreads(last);
      const projectedPages = registerSpreadsToPages(last, draftProfile);
      onSyncSharedAssetsFromRegister(sharedFiles, projectedPages);
      return prev.slice(0, -1);
    });
  }, [draftProfile, sharedFiles, onSyncSharedAssetsFromRegister]);

  useEffect(() => {
    if (!isActive) return;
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
  }, [isActive, step, undoStack.length, handleUndo]);

  // Profile actions
  const handleSelectProfile = (id: string) => {
    const found = profiles.find((p) => p.id === id);
    if (!found) return;
    setActiveProfileId(id);
    saveActiveProfileId(id);
    setDraftProfile(found);
    if (sharedPages.length > 0) {
      const rebuilt = pagesToRegisterSpreads(sharedPages, found, resolvedRoleIds, spreadsRef.current);
      spreadsRef.current = rebuilt;
      setSpreads(rebuilt);
      setCoherenceReports(new Map());
    }
  };

  const handleUpdateProfile = (patch: Partial<RegisterProfile>) => {
    const prev = draftProfile;
    const next = { ...prev, ...patch };
    setDraftProfile(next);

    if (
      (patch.pairingMode !== undefined && patch.pairingMode !== prev.pairingMode) ||
      (patch.swapAlternatingStart !== undefined &&
        patch.swapAlternatingStart !== prev.swapAlternatingStart)
    ) {
      const rebuilt =
        sharedPages.length > 0
          ? pagesToRegisterSpreads(sharedPages, next, resolvedRoleIds)
          : buildInitialSpreads(sources, next);
      spreadsRef.current = rebuilt;
      setSpreads(rebuilt);
      setUndoStack([]);
      setCoherenceReports(new Map());
      setSelectedSpreadIndex(0);
    }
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

  // Source ingestion -> stores directly in sharedFiles & sharedPages so Gestione PDF sees them too!
  const handleLoadPdf = async (file: File, role: 'left' | 'right' | 'combined') => {
    const loadedPdf = await loadPDF(file);
    clearRegisterPreviewCache();

    let nextFiles: PDFFile[];
    let nextRoleIds = { ...resolvedRoleIds };

    if (role === 'combined') {
      nextFiles = [loadedPdf];
      nextRoleIds = {
        leftFileId: loadedPdf.id,
        rightFileId: null,
        combinedFileId: loadedPdf.id,
      };
    } else if (role === 'left') {
      const keepRight = resolvedRoleIds.rightFileId
        ? sharedFiles.find((f) => f.id === resolvedRoleIds.rightFileId)
        : undefined;
      nextFiles = keepRight && keepRight.id !== loadedPdf.id ? [loadedPdf, keepRight] : [loadedPdf];
      nextRoleIds = {
        leftFileId: loadedPdf.id,
        rightFileId: keepRight ? keepRight.id : null,
        combinedFileId: loadedPdf.id,
      };
    } else {
      const keepLeft = resolvedRoleIds.leftFileId
        ? sharedFiles.find((f) => f.id === resolvedRoleIds.leftFileId)
        : undefined;
      nextFiles = keepLeft && keepLeft.id !== loadedPdf.id ? [keepLeft, loadedPdf] : [loadedPdf];
      nextRoleIds = {
        leftFileId: keepLeft ? keepLeft.id : null,
        rightFileId: loadedPdf.id,
        combinedFileId: keepLeft ? keepLeft.id : loadedPdf.id,
      };
    }

    setRoleFileIds(nextRoleIds);

    const nextSources = {
      left: pdfFileToSource(
        nextFiles.find((f) => f.id === nextRoleIds.leftFileId),
        'left'
      ),
      right: pdfFileToSource(
        nextFiles.find((f) => f.id === nextRoleIds.rightFileId),
        'right'
      ),
      combined: pdfFileToSource(
        nextFiles.find((f) => f.id === nextRoleIds.combinedFileId),
        'combined'
      ),
    };

    const rebuilt = buildInitialSpreads(nextSources, draftProfile);
    spreadsRef.current = rebuilt;
    setSpreads(rebuilt);
    setUndoStack([]);
    setCoherenceReports(new Map());
    setSelectedSpreadIndex(0);

    const projectedPages = registerSpreadsToPages(rebuilt, draftProfile);
    onSyncSharedAssetsFromRegister(nextFiles, projectedPages);
  };

  const handleRebuildAutoSpreads = () => {
    applySpreadsChange(() => buildInitialSpreads(sources, draftProfile));
    setCoherenceReports(new Map());
    setSelectedSpreadIndex(0);
  };

  const handleResetWorkspace = () => {
    coherenceAbortRef.current?.abort();
    clearRegisterPreviewCache();
    setRoleFileIds({ leftFileId: null, rightFileId: null, combinedFileId: null });
    spreadsRef.current = [];
    setSpreads([]);
    setUndoStack([]);
    setCoherenceReports(new Map());
    setSelectedSpreadIndex(0);
    setPairWizardStep(1);
    setStep('pair');
    onClearSharedAssets();
  };

  // Manual pairing correction primitives (all synced bidirectionally with Gestione PDF!)
  const handleSwapSpread = (index: number) => {
    applySpreadsChange((prev) =>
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
    applySpreadsChange((prev) => {
      if (prev.length === 0) return prev;

      // Single alternating PDF: true linear sequence [L0, R0, L1, R1, ...]
      if (draftProfile.pairingMode === 'single_alternating') {
        const swap = draftProfile.swapAlternatingStart;
        const flat: Array<SpreadHalfSlot | null> = [];
        for (const sp of prev) {
          if (swap) flat.push(sp.right, sp.left);
          else flat.push(sp.left, sp.right);
        }

        const slotOffset = side === 'left' ? (swap ? 1 : 0) : (swap ? 0 : 1);
        const flatPos = Math.max(0, Math.min(flat.length, index * 2 + slotOffset));

        if (mode === 'balance_count') {
          // Shift ONLY up to the first available empty slot strictly after flatPos
          const firstEmptyAfter = flat.findIndex((slot, k) => k > flatPos && slot === null);
          if (firstEmptyAfter !== -1) {
            flat.splice(firstEmptyAfter, 1);
            flat.splice(flatPos, 0, null);
          } else {
            // No empty slot after flatPos: insert blank here + keep total spreads even
            flat.splice(flatPos, 0, null);
            if (flat.length % 2 === 1) {
              flat.push(null);
            }
          }
        } else {
          // 'push_all': push EVERY subsequent plate forward by 1 half-plate
          flat.splice(flatPos, 0, null);
        }

        // Trim any extra trailing [null, null] pairs beyond original length
        while (
          flat.length > prev.length * 2 &&
          flat[flat.length - 1] === null &&
          flat[flat.length - 2] === null
        ) {
          flat.pop();
          flat.pop();
        }

        const next: SpreadPair[] = [];
        for (let i = 0; i < flat.length; i += 2) {
          const spIdx = i / 2;
          const first = flat[i] ?? null;
          const second = i + 1 < flat.length ? (flat[i + 1] ?? null) : null;
          if (!first && !second && spIdx >= prev.length) continue;
          next.push({
            id: prev[spIdx]?.id ?? uuidv4(),
            left: swap ? second : first,
            right: swap ? first : second,
            included: prev[spIdx]?.included ?? true,
            verifiedOk: spIdx < index ? prev[spIdx]?.verifiedOk : false,
            overrides: prev[spIdx]?.overrides,
          });
        }
        return next;
      }

      // Two independent streams (two_files or single_halves)
      const leftStream = prev.map((s) => s.left);
      const rightStream = prev.map((s) => s.right);
      const targetStream = side === 'left' ? leftStream : rightStream;

      if (mode === 'balance_count') {
        // Strictly k > index so an existing empty slot at `index` is never a no-op!
        const firstEmptyIdx = targetStream.findIndex((slot, k) => k > index && slot === null);
        if (firstEmptyIdx !== -1) {
          targetStream.splice(firstEmptyIdx, 1);
          targetStream.splice(index, 0, null);
        } else {
          return prev;
        }
      } else {
        targetStream.splice(index, 0, null);
      }

      const maxLen = Math.max(leftStream.length, rightStream.length);
      const next: SpreadPair[] = [];
      for (let i = 0; i < maxLen; i++) {
        const l = leftStream[i] ?? null;
        const r = rightStream[i] ?? null;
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
    applySpreadsChange((prev) => {
      if (draftProfile.pairingMode === 'single_alternating') {
        const swap = draftProfile.swapAlternatingStart;
        const flat: Array<SpreadHalfSlot | null> = [];
        for (const sp of prev) {
          if (swap) flat.push(sp.right, sp.left);
          else flat.push(sp.left, sp.right);
        }
        const slotOffset = side === 'left' ? (swap ? 1 : 0) : (swap ? 0 : 1);
        const flatPos = index * 2 + slotOffset;
        if (flatPos >= 0 && flatPos < flat.length) {
          flat.splice(flatPos, 1);
        }
        while (flat.length > 0 && flat[flat.length - 1] === null) {
          flat.pop();
        }
        const next: SpreadPair[] = [];
        for (let i = 0; i < flat.length; i += 2) {
          const spIdx = i / 2;
          const first = flat[i] ?? null;
          const second = i + 1 < flat.length ? (flat[i + 1] ?? null) : null;
          next.push({
            id: prev[spIdx]?.id ?? uuidv4(),
            left: swap ? second : first,
            right: swap ? first : second,
            included: prev[spIdx]?.included ?? true,
            verifiedOk: spIdx < index ? prev[spIdx]?.verifiedOk : false,
            overrides: prev[spIdx]?.overrides,
          });
        }
        return next;
      }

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
    applySpreadsChange((prev) =>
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
    applySpreadsChange((prev) =>
      prev.map((sp, i) => {
        if (i !== index) return sp;
        return side === 'left'
          ? { ...sp, left: slot, verifiedOk: false }
          : { ...sp, right: slot, verifiedOk: false };
      })
    );
  };

  const handleToggleInclude = (index: number) => {
    applySpreadsChange((prev) =>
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
      const hasSlack =
        draftProfile.pairingMode === 'single_alternating'
          ? true
          : spreadsRef.current.some((s, k) => k > index && s.left === null);
      handleInsertBlankShift(index, 'left', hasSlack ? 'balance_count' : 'push_all');
    } else if (type === 'insert_blank_right') {
      const hasSlack =
        draftProfile.pairingMode === 'single_alternating'
          ? true
          : spreadsRef.current.some((s, k) => k > index && s.right === null);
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
      {/* Full-Width Single-Row Top Bar */}
      <header className="h-14 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-3 shrink-0">
        {/* Zone 1: Back to Gestione PDF + Compact Profile Drawer Trigger */}
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onExitRegisterMode}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md transition-colors shrink-0"
            title="Torna alla modalità classica Gestione PDF mantenendo i file caricati"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-slate-500" />
            <span className="hidden sm:inline">Gestione PDF</span>
          </button>

          <button
            type="button"
            onClick={() => setProfilesDrawerOpen(true)}
            className="inline-flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-50 border border-slate-200 rounded-md transition-colors min-w-0 max-w-[230px]"
            title="Apri gestione profili salvati, JSON e stato file caricati"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-blue-700 shrink-0" />
            <span className="truncate font-semibold">{draftProfile.name}</span>
            {isDirty && (
              <span
                className="w-2 h-2 rounded-full bg-amber-500 shrink-0"
                title="Modifiche non salvate nel profilo"
              />
            )}
          </button>

          {spreads.length > 0 && (
            <button
              type="button"
              onClick={handleResetWorkspace}
              className="hidden lg:inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors shrink-0"
              title="Svuota registro corrente per iniziarne uno nuovo"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Svuota
            </button>
          )}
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

        {/* Zone 3: Quick Save (when dirty) + Single Primary Action */}
        <div className="flex items-center gap-2 shrink-0">
          {isDirty && step !== 'export' && (
            <button
              type="button"
              onClick={handleSaveProfile}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-md transition-colors"
              title="Salva le impostazioni correnti nel profilo attivo"
            >
              <Save className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Salva</span>
            </button>
          )}
          {step !== 'export' ? (
            <button
              type="button"
              onClick={handlePrimaryNext}
              disabled={spreads.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded-md transition-colors"
            >
              {step === 'pair'
                ? 'Avanti: Taglio & Deskew'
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

      {/* On-demand Slide-over Profiles Drawer (0px occupied when closed!) */}
      <RegisterSidebar
        isOpen={profilesDrawerOpen}
        onClose={() => setProfilesDrawerOpen(false)}
        profiles={profiles}
        activeProfileId={activeProfileId}
        draftProfile={draftProfile}
        isDirty={isDirty}
        sources={sources}
        spreadCount={spreads.length}
        includedCount={includedCount}
        onExitRegisterMode={() => {
          setProfilesDrawerOpen(false);
          onExitRegisterMode();
        }}
        onSelectProfile={(id) => {
          handleSelectProfile(id);
          setProfilesDrawerOpen(false);
        }}
        onSaveProfile={handleSaveProfile}
        onCreateProfile={handleCreateProfile}
        onDuplicateProfile={handleDuplicateProfile}
        onDeleteProfile={handleDeleteProfile}
        onExportProfiles={handleExportProfiles}
        onImportProfiles={handleImportProfiles}
        onResetWorkspace={() => {
          setProfilesDrawerOpen(false);
          handleResetWorkspace();
        }}
      />

      {/* Full-Width Main Workspace Body */}
      <div className="flex flex-1 min-h-0">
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
