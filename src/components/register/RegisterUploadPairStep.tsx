import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Upload,
  FileText,
  RotateCw,
  ArrowLeftRight,
  PlusSquare,
  MinusSquare,
  Eye,
  EyeOff,
  ShieldCheck,
  AlertTriangle,
  XCircle,
  CheckCircle2,
  ScanSearch,
  Undo2,
  RefreshCw,
  X,
  Loader2,
  Sparkles,
  ArrowRight,
  ArrowLeft,
  Maximize2,
} from 'lucide-react';
import {
  getCachedThumbnail,
  requestPageThumbnail,
} from '../../lib/thumbnail-cache';
import { renderRegisterPreviewHalf } from '../../lib/register-batch';
import { composeRegisterSpreadRaw } from '../../lib/register-processors';
import {
  resolveHalfRotation,
  type RegisterProfile,
  type RegisterPairingMode,
  type RightAngle,
  type SourcePdfDocument,
  type SpreadPair,
  type SpreadHalfSlot,
  type CoherenceCheckReport,
  type CoherenceSuggestionType,
} from '../../lib/register-types';
import {
  InsertBlankPageModal,
  type BlankPageInsertMode,
} from '../InsertBlankPageModal';
import { DualPlateViewerModal } from './DualPlateViewerModal';

const ANGLES: RightAngle[] = [0, 90, 180, 270];

interface LazyHalfThumbProps {
  source: SourcePdfDocument | undefined;
  pageIndex: number;
  rotation: RightAngle;
  label: string;
}

const LazyHalfThumb: React.FC<LazyHalfThumbProps> = React.memo(
  ({ source, pageIndex, rotation, label }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
    const [url, setUrl] = useState<string | null>(() =>
      source ? getCachedThumbnail(source.id, pageIndex, 180) : null
    );

    useEffect(() => {
      if (!source) {
        setUrl(null);
        return;
      }
      const cached = getCachedThumbnail(source.id, pageIndex, 180);
      if (cached) {
        setUrl(cached);
        return;
      }
      setUrl(null);
    }, [source, pageIndex]);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const obs = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            setVisible(true);
            obs.disconnect();
          }
        },
        { rootMargin: '250px' }
      );
      obs.observe(el);
      return () => obs.disconnect();
    }, []);

    useEffect(() => {
      if (!visible || !source || url) return;
      const ctrl = new AbortController();
      requestPageThumbnail(
        { id: source.id, data: source.data },
        pageIndex,
        180,
        ctrl.signal
      )
        .then((u) => setUrl(u))
        .catch(() => {
          // aborted or cleared
        });
      return () => ctrl.abort();
    }, [visible, source, pageIndex, url]);

    return (
      <div
        ref={containerRef}
        className="relative w-full h-36 bg-slate-100 border border-slate-200 rounded overflow-hidden flex items-center justify-center"
      >
        {url ? (
          <img
            src={url}
            alt={label}
            className="max-w-full max-h-full object-contain transition-transform duration-150"
            style={{
              transform: `rotate(${rotation}deg) scale(${rotation === 90 || rotation === 270 ? 0.72 : 1})`,
            }}
            draggable={false}
          />
        ) : (
          <div className="flex flex-col items-center gap-1 text-slate-400 text-[10px] font-mono">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>p.{pageIndex + 1}</span>
          </div>
        )}
        <span className="absolute bottom-1 left-1 px-1.5 py-0.5 text-[10px] font-mono tabular-nums bg-slate-900/75 text-white rounded">
          {label}
        </span>
        {rotation !== 0 && (
          <span className="absolute top-1 right-1 px-1 py-0.5 text-[10px] font-mono tabular-nums bg-white/90 text-slate-700 border border-slate-200 rounded">
            {rotation}°
          </span>
        )}
      </div>
    );
  }
);

interface SeamInspectModalProps {
  spread: SpreadPair;
  spreadNumber: number;
  report?: CoherenceCheckReport;
  sourceMap: Map<string, SourcePdfDocument>;
  profile: RegisterProfile;
  onClose: () => void;
  onMarkVerified: (spreadId: string) => void;
  onApplySuggestion: (spreadIndex: number, type: CoherenceSuggestionType) => void;
  spreadIndex: number;
}

const SeamInspectModal: React.FC<SeamInspectModalProps> = ({
  spread,
  spreadNumber,
  report,
  sourceMap,
  profile,
  onClose,
  onMarkVerified,
  onApplySuggestion,
  spreadIndex,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loading, setLoading] = useState(true);
  const [showGuides, setShowGuides] = useState(true);
  const [meta, setMeta] = useState<{
    seamX: number;
    width: number;
    height: number;
    deltaY: number;
    lineScore: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    const run = async () => {
      try {
        const leftSrc = spread.left ? sourceMap.get(spread.left.fileId) : undefined;
        const rightSrc = spread.right ? sourceMap.get(spread.right.fileId) : undefined;
        const [leftRaw, rightRaw] = await Promise.all([
          leftSrc && spread.left
            ? renderRegisterPreviewHalf(leftSrc, spread.left.pageIndex, 920)
            : Promise.resolve(null),
          rightSrc && spread.right
            ? renderRegisterPreviewHalf(rightSrc, spread.right.pageIndex, 920)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;

        const stitched = composeRegisterSpreadRaw({
          left:
            leftRaw && spread.left
              ? {
                  rgba: leftRaw.data,
                  width: leftRaw.width,
                  height: leftRaw.height,
                  rotation: resolveHalfRotation(spread.left, 'left', profile),
                }
              : null,
          right:
            rightRaw && spread.right
              ? {
                  rgba: rightRaw.data,
                  width: rightRaw.width,
                  height: rightRaw.height,
                  rotation: resolveHalfRotation(spread.right, 'right', profile),
                }
              : null,
          profile,
          overrides: spread.overrides,
          applyShadow: false,
        });
        if (cancelled) return;

        const canvas = canvasRef.current;
        if (canvas) {
          canvas.width = stitched.width;
          canvas.height = stitched.height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.putImageData(
              new ImageData(
                new Uint8ClampedArray(stitched.rgba),
                stitched.width,
                stitched.height
              ),
              0,
              0
            );
          }
        }
        setMeta({
          seamX: stitched.seamX,
          width: stitched.width,
          height: stitched.height,
          deltaY: stitched.detectedDeltaYPct,
          lineScore: stitched.lineContinuityScore,
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [spread, sourceMap, profile]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-lg shadow-xl max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-sm font-bold text-slate-900">
              Ispezione Giunzione — Prospetto #{spreadNumber}
            </h3>
            <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
              SX: {spread.left ? `pag. ${spread.left.pageIndex + 1}` : 'Vuota'} · DX:{' '}
              {spread.right ? `pag. ${spread.right.pageIndex + 1}` : 'Vuota'}
              {meta
                ? ` · ΔY rilevato ${meta.deltaY > 0 ? '+' : ''}${meta.deltaY.toFixed(2)}% · Continuità righe ${meta.lineScore}%`
                : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={showGuides}
                onChange={(e) => setShowGuides(e.target.checked)}
                className="rounded border-slate-300 text-blue-700"
              />
              Guide orizzontali
            </label>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {report && (
          <div
            className={`px-4 py-2.5 border-b text-xs flex flex-wrap items-center justify-between gap-3 ${
              report.status === 'error'
                ? 'bg-red-50 border-red-200 text-red-900'
                : report.status === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
            }`}
          >
            <div className="space-y-0.5">
              <div className="font-semibold">
                Punteggio coerenza: <span className="font-mono">{report.score}%</span> — {report.summary}
              </div>
              {report.suggestion && (
                <div className="text-[11px] opacity-90">{report.suggestion.message}</div>
              )}
            </div>
            <div className="flex items-center gap-2">
              {report.suggestion && (
                <button
                  type="button"
                  onClick={() => {
                    onApplySuggestion(spreadIndex, report.suggestion!.type);
                    onClose();
                  }}
                  className="px-2.5 py-1.5 text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded"
                >
                  Applica correzione suggerita
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onMarkVerified(spread.id);
                  onClose();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Segna verificato OK
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-auto bg-slate-100 p-4 flex items-center justify-center relative">
          {loading && (
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <Loader2 className="w-5 h-5 animate-spin text-blue-700" />
              Composizione anteprima giunzione...
            </div>
          )}
          <div className={`relative inline-block ${loading ? 'hidden' : ''}`}>
            <canvas
              ref={canvasRef}
              className="max-w-full max-h-[68vh] w-auto h-auto bg-white shadow border border-slate-300"
            />
            {showGuides && meta && (
              <svg
                className="pointer-events-none absolute inset-0 w-full h-full"
                viewBox={`0 0 ${meta.width} ${meta.height}`}
                preserveAspectRatio="none"
              >
                <line
                  x1={meta.seamX}
                  y1={0}
                  x2={meta.seamX}
                  y2={meta.height}
                  stroke="#1D4ED8"
                  strokeWidth={Math.max(1.5, meta.width / 600)}
                  strokeDasharray="8 5"
                />
                {[0.12, 0.25, 0.38, 0.5, 0.62, 0.75, 0.88].map((pct) => (
                  <line
                    key={pct}
                    x1={0}
                    y1={meta.height * pct}
                    x2={meta.width}
                    y2={meta.height * pct}
                    stroke="#059669"
                    strokeOpacity={0.65}
                    strokeWidth={Math.max(1, meta.width / 900)}
                  />
                ))}
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

interface RegisterUploadPairStepProps {
  profile: RegisterProfile;
  sources: {
    left: SourcePdfDocument | null;
    right: SourcePdfDocument | null;
    combined: SourcePdfDocument | null;
  };
  sourceMap: Map<string, SourcePdfDocument>;
  spreads: SpreadPair[];
  wizardStep: 1 | 2;
  onChangeWizardStep: (step: 1 | 2) => void;
  coherenceReports: Map<string, CoherenceCheckReport>;
  coherenceRunning: boolean;
  coherenceProgress: { current: number; total: number } | null;
  canUndo: boolean;
  onUpdateProfile: (patch: Partial<RegisterProfile>) => void;
  onLoadPdf: (file: File, role: 'left' | 'right' | 'combined') => Promise<void>;
  onRebuildAutoSpreads: () => void;
  onUndo: () => void;
  onRunCoherenceCheck: () => void;
  onCancelCoherenceCheck: () => void;
  onSwapSpread: (index: number) => void;
  onInsertBlankShift: (
    index: number,
    side: 'left' | 'right',
    mode: BlankPageInsertMode
  ) => void;
  onRemoveHalfShift: (index: number, side: 'left' | 'right') => void;
  onRotateHalfOverride: (index: number, side: 'left' | 'right') => void;
  onAssignHalfSlot: (
    index: number,
    side: 'left' | 'right',
    slot: SpreadHalfSlot | null
  ) => void;
  onToggleInclude: (index: number) => void;
  onMarkVerified: (spreadId: string) => void;
  onApplySuggestion: (index: number, type: CoherenceSuggestionType) => void;
  onProceedToCalibrate: (spreadIndex?: number) => void;
}

export const RegisterUploadPairStep: React.FC<RegisterUploadPairStepProps> = ({
  profile,
  sources,
  sourceMap,
  spreads,
  wizardStep,
  onChangeWizardStep,
  coherenceReports,
  coherenceRunning,
  coherenceProgress,
  canUndo,
  onUpdateProfile,
  onLoadPdf,
  onRebuildAutoSpreads,
  onUndo,
  onRunCoherenceCheck,
  onCancelCoherenceCheck,
  onSwapSpread,
  onInsertBlankShift,
  onRemoveHalfShift,
  onRotateHalfOverride,
  onAssignHalfSlot,
  onToggleInclude,
  onMarkVerified,
  onApplySuggestion,
  onProceedToCalibrate,
}) => {
  const [filter, setFilter] = useState<'all' | 'anomalies' | 'unpaired' | 'excluded'>('all');
  const [uploadingRole, setUploadingRole] = useState<'left' | 'right' | 'combined' | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [inspectIdx, setInspectIdx] = useState<number | null>(null);
  const [dualPlateIdx, setDualPlateIdx] = useState<number | null>(null);
  const [editingSlotKey, setEditingSlotKey] = useState<string | null>(null);
  const [blankInsertRequest, setBlankInsertRequest] = useState<{
    index: number;
    side: 'left' | 'right';
  } | null>(null);

  const leftInputRef = useRef<HTMLInputElement>(null);
  const rightInputRef = useRef<HTMLInputElement>(null);
  const combinedInputRef = useRef<HTMLInputElement>(null);

  const handleFilePicked = async (
    file: File | undefined,
    role: 'left' | 'right' | 'combined'
  ) => {
    if (!file) return;
    setUploadError(null);
    setUploadingRole(role);
    try {
      await onLoadPdf(file, role);
    } catch (err: any) {
      setUploadError(err?.message || 'Errore nel caricamento del PDF.');
    } finally {
      setUploadingRole(null);
    }
  };

  const handleDrop = (
    e: React.DragEvent,
    role: 'left' | 'right' | 'combined'
  ) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file && file.type === 'application/pdf') {
      handleFilePicked(file, role);
    }
  };

  const coherenceStats = useMemo(() => {
    let ok = 0;
    let warn = 0;
    let err = 0;
    for (const sp of spreads) {
      const r = coherenceReports.get(sp.id);
      if (!r) continue;
      if (r.status === 'ok' || r.status === 'verified') ok++;
      else if (r.status === 'warning') warn++;
      else if (r.status === 'error') err++;
    }
    return { ok, warn, err, totalChecked: ok + warn + err };
  }, [spreads, coherenceReports]);

  const unpairedCount = useMemo(
    () => spreads.filter((s) => !s.left || !s.right).length,
    [spreads]
  );

  const filteredEntries = useMemo(() => {
    return spreads
      .map((spread, index) => ({ spread, index }))
      .filter(({ spread }) => {
        if (filter === 'all') return true;
        if (filter === 'excluded') return !spread.included;
        if (filter === 'unpaired') return !spread.left || !spread.right;
        const rep = coherenceReports.get(spread.id);
        return rep ? rep.status === 'error' || rep.status === 'warning' : false;
      });
  }, [spreads, filter, coherenceReports]);

  const modeButtons: Array<{ id: RegisterPairingMode; label: string; desc: string }> = [
    {
      id: 'single_alternating',
      label: 'PDF Unico Alternato',
      desc: 'Default: Pag. 1 SX, Pag. 2 DX, Pag. 3 SX...',
    },
    {
      id: 'two_files',
      label: 'Due PDF (SX + DX)',
      desc: 'Prima parte + Seconda parte separati',
    },
    {
      id: 'single_halves',
      label: 'PDF Unico in 2 Blocchi',
      desc: 'Prima metà SX, seconda metà DX',
    },
  ];

  const pageCountDiff =
    profile.pairingMode === 'two_files' &&
    sources.left &&
    sources.right &&
    sources.left.pageCount !== sources.right.pageCount;

  const availableSources = Array.from<SourcePdfDocument>(sourceMap.values());

  // Compute exact preview numbers for the 2-option InsertBlankPageModal
  const blankModalInfo = useMemo(() => {
    if (!blankInsertRequest) return null;
    const { index, side } = blankInsertRequest;
    const sideLabel = side === 'left' ? 'SX (Sinistra)' : 'DX (Destra)';

    if (profile.pairingMode === 'single_alternating') {
      const swap = profile.swapAlternatingStart;
      const flat: Array<SpreadHalfSlot | null> = [];
      for (const sp of spreads) {
        if (swap) flat.push(sp.right, sp.left);
        else flat.push(sp.left, sp.right);
      }
      const slotOffset = side === 'left' ? (swap ? 1 : 0) : (swap ? 0 : 1);
      const flatPos = index * 2 + slotOffset;
      const firstEmptyAfter = flat.findIndex((slot, k) => k > flatPos && slot === null);

      const nonNullTail = flat.length > 0 && flat[flat.length - 1] !== null;
      const pushSpreads = nonNullTail ? spreads.length + 1 : spreads.length;

      if (firstEmptyAfter !== -1) {
        const targetSpreadNum = Math.floor(firstEmptyAfter / 2) + 1;
        const targetSideLabel =
          (firstEmptyAfter % 2 === 0) !== swap ? 'SX' : 'DX';
        return {
          title: `Inserisci Plancia Vuota — Prospetto #${index + 1} (${sideLabel})`,
          subtitle:
            'Modalità PDF Unico Alternato: le plance scorrono nella sequenza lineare SX → DX → SX → DX.',
          pushMeta: `${spreads.length} → ${pushSpreads} prospetti`,
          pushDescription: `Inserisce una plancia vuota qui e spinge in avanti tutte le facciate successive fino alla fine del registro.`,
          balanceDisabled: false,
          balanceMeta: `Riassorbe slot #${targetSpreadNum} ${targetSideLabel} (${spreads.length} invariati)`,
          balanceDescription: `Inserisce una plancia vuota al prospetto #${index + 1} (${side === 'left' ? 'SX' : 'DX'}) e fa scorrere le facciate successive solo fino allo slot vuoto del prospetto #${targetSpreadNum} (${targetSideLabel}), pareggiando il conteggio senza aumentare i prospetti.`,
          balanceDisabledReason: undefined,
        };
      }

      return {
        title: `Inserisci Plancia Vuota — Prospetto #${index + 1} (${sideLabel})`,
        subtitle:
          'Modalità PDF Unico Alternato: le plance scorrono nella sequenza lineare SX → DX → SX → DX.',
        pushMeta: `${spreads.length} → ${spreads.length + 1} prospetti`,
        pushDescription: `Inserisce una plancia vuota qui e spinge in avanti tutte le facciate successive (l'ultima facciata passerà al nuovo prospetto #${spreads.length + 1}).`,
        balanceDisabled: false,
        balanceMeta: `${spreads.length} → ${spreads.length + 1} prospetti (pari)`,
        balanceDescription: `Inserisce una plancia vuota qui e aggiunge una chiusura vuota in coda così tutti i prospetti rimangono accoppiati in numero pari.`,
        balanceDisabledReason: undefined,
      };
    }

    const stream = spreads.map((s) => (side === 'left' ? s.left : s.right));
    // Strictly k > index so an existing empty slot at `index` is never matched as no-op
    const firstEmptyIdx = stream.findIndex((slot, k) => k > index && slot === null);
    const hasTrailingNonNull = stream.length > 0 && stream[stream.length - 1] !== null;
    const pushTotal = hasTrailingNonNull ? spreads.length + 1 : spreads.length;

    return {
      title: `Inserisci Plancia Vuota — Prospetto #${index + 1} (${sideLabel})`,
      subtitle: 'Scegli come gestire le facciate successive di questo lato.',
      pushMeta: `${spreads.length} → ${pushTotal} prospetti`,
      pushDescription: `Inserisce una plancia vuota al prospetto #${index + 1} (${side === 'left' ? 'SX' : 'DX'}) e spinge in avanti tutte le facciate successive fino alla fine del registro.`,
      balanceDisabled: firstEmptyIdx === -1,
      balanceMeta:
        firstEmptyIdx !== -1
          ? `Riassorbe slot #${firstEmptyIdx + 1} (${spreads.length} invariati)`
          : undefined,
      balanceDescription:
        firstEmptyIdx !== -1
          ? `Inserisce una plancia vuota al prospetto #${index + 1} e fa scorrere le facciate ${side === 'left' ? 'SX' : 'DX'} solo fino al primo slot vuoto successivo (#${firstEmptyIdx + 1}), pareggiando il conteggio senza aumentare il numero di prospetti.`
          : '',
      balanceDisabledReason: `Su lato ${side === 'left' ? 'SX' : 'DX'} non ci sono slot vuoti successivi dopo il prospetto #${index + 1} da riassorbire. Usa "Spinge tutte le successive" per non perdere pagine scansionate.`,
    };
  }, [blankInsertRequest, spreads, profile.pairingMode, profile.swapAlternatingStart]);

  const openDualPlateAtFirstRelevant = () => {
    if (spreads.length === 0) return;
    const firstAnomalyIdx = spreads.findIndex((sp) => {
      const r = coherenceReports.get(sp.id);
      return r && (r.status === 'error' || r.status === 'warning');
    });
    setDualPlateIdx(firstAnomalyIdx !== -1 ? firstAnomalyIdx : 0);
  };

  return (
    <div className="p-5 space-y-5 max-w-[1640px] mx-auto">
      {/* 2-Step Guided Wizard Stepper */}
      <div className="bg-white border border-slate-200 rounded-lg p-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => onChangeWizardStep(1)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-semibold transition-colors ${
              wizardStep === 1
                ? 'bg-blue-700 text-white'
                : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full text-[11px] font-mono font-bold inline-flex items-center justify-center ${
                wizardStep === 1
                  ? 'bg-white/20 text-white'
                  : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {spreads.length > 0 && wizardStep === 2 ? '✓' : '1'}
            </span>
            <span>Passo 1 · Acquisizione &amp; Rotazioni</span>
          </button>

          <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />

          <button
            type="button"
            disabled={spreads.length === 0}
            onClick={() => onChangeWizardStep(2)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-semibold transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
              wizardStep === 2
                ? 'bg-blue-700 text-white'
                : 'bg-slate-50 text-slate-700 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full text-[11px] font-mono font-bold inline-flex items-center justify-center ${
                wizardStep === 2
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-200 text-slate-700'
              }`}
            >
              2
            </span>
            <span>Passo 2 · Verifica Coerenza &amp; Abbinamento</span>
            {spreads.length > 0 && (
              <span
                className={`font-mono tabular-nums text-[11px] ${
                  wizardStep === 2 ? 'text-blue-100' : 'text-slate-500'
                }`}
              >
                ({spreads.length})
              </span>
            )}
          </button>
        </div>

        {/* Full-page Dual-Plate Visual Verification Shortcut */}
        {spreads.length > 0 && (
          <button
            type="button"
            onClick={openDualPlateAtFirstRelevant}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors"
            title="Apri le 2 plance (SX e DX) a pagina intera per verifica visiva ravvicinata"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Verifica Visiva 2 Plance (Pagina Intera)
          </button>
        )}
      </div>

      {/* WIZARD PASSO 1: Acquisizione Scansioni & Rotazioni */}
      {wizardStep === 1 && (
        <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900">
                Passo 1 — Acquisizione Scansioni &amp; Modalità Abbinamento
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Carica i PDF delle facciate sinistra e destra e imposta le rotazioni pari/dispari prima di passare alla verifica coerenza.
              </p>
            </div>

            <div className="inline-flex bg-slate-100 p-0.5 rounded-md border border-slate-200">
              {modeButtons.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onUpdateProfile({ pairingMode: m.id })}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
                    profile.pairingMode === m.id
                      ? 'bg-white text-blue-800 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                  title={m.desc}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {profile.pairingMode === 'two_files' ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Left PDF Dropzone */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => handleDrop(e, 'left')}
                className={`border border-dashed rounded-md p-4 transition-colors flex items-center justify-between gap-3 ${
                  sources.left
                    ? 'border-blue-300 bg-blue-50/40'
                    : 'border-slate-300 bg-slate-50/60 hover:border-blue-400'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded bg-white border border-slate-200 flex items-center justify-center shrink-0">
                    {uploadingRole === 'left' ? (
                      <Loader2 className="w-4 h-4 text-blue-700 animate-spin" />
                    ) : (
                      <FileText className="w-4 h-4 text-blue-700" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900">
                      PDF Facciata Sinistra (Prima parte)
                    </div>
                    {sources.left ? (
                      <div className="text-xs text-slate-600 truncate font-mono tabular-nums">
                        {sources.left.name} · <strong>{sources.left.pageCount} pag.</strong>
                      </div>
                    ) : (
                      <div className="text-xs text-slate-500">
                        Trascina il file SX o clicca per selezionarlo
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => leftInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-800 bg-white hover:bg-blue-50 border border-blue-200 rounded shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {sources.left ? 'Cambia SX' : 'Carica SX'}
                </button>
                <input
                  ref={leftInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    handleFilePicked(e.target.files?.[0], 'left');
                    e.target.value = '';
                  }}
                />
              </div>

              {/* Right PDF Dropzone */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => handleDrop(e, 'right')}
                className={`border border-dashed rounded-md p-4 transition-colors flex items-center justify-between gap-3 ${
                  sources.right
                    ? 'border-blue-300 bg-blue-50/40'
                    : 'border-slate-300 bg-slate-50/60 hover:border-blue-400'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded bg-white border border-slate-200 flex items-center justify-center shrink-0">
                    {uploadingRole === 'right' ? (
                      <Loader2 className="w-4 h-4 text-blue-700 animate-spin" />
                    ) : (
                      <FileText className="w-4 h-4 text-blue-700" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900">
                      PDF Facciata Destra (Seconda parte)
                    </div>
                    {sources.right ? (
                      <div className="text-xs text-slate-600 truncate font-mono tabular-nums">
                        {sources.right.name} · <strong>{sources.right.pageCount} pag.</strong>
                      </div>
                    ) : (
                      <div className="text-xs text-slate-500">
                        Trascina il file DX o clicca per selezionarlo
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => rightInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-800 bg-white hover:bg-blue-50 border border-blue-200 rounded shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {sources.right ? 'Cambia DX' : 'Carica DX'}
                </button>
                <input
                  ref={rightInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    handleFilePicked(e.target.files?.[0], 'right');
                    e.target.value = '';
                  }}
                />
              </div>
            </div>
          ) : (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => handleDrop(e, 'combined')}
              className={`border border-dashed rounded-md p-4 transition-colors flex flex-wrap items-center justify-between gap-3 ${
                sources.combined
                  ? 'border-blue-300 bg-blue-50/40'
                  : 'border-slate-300 bg-slate-50/60 hover:border-blue-400'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded bg-white border border-slate-200 flex items-center justify-center shrink-0">
                  {uploadingRole === 'combined' ? (
                    <Loader2 className="w-4 h-4 text-blue-700 animate-spin" />
                  ) : (
                    <FileText className="w-4 h-4 text-blue-700" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900">
                    {profile.pairingMode === 'single_alternating'
                      ? 'PDF Unico Alternato (1-SX, 2-DX, 3-SX, 4-DX...)'
                      : 'PDF Unico in 2 Blocchi (Prima metà SX, Seconda metà DX)'}
                  </div>
                  {sources.combined ? (
                    <div className="text-xs text-slate-600 truncate font-mono tabular-nums">
                      {sources.combined.name} · <strong>{sources.combined.pageCount} pag.</strong>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-500">
                      Trascina qui il PDF completo del registro o selezionalo dal PC
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3">
                {profile.pairingMode === 'single_alternating' && (
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={profile.swapAlternatingStart}
                      onChange={(e) =>
                        onUpdateProfile({ swapAlternatingStart: e.target.checked })
                      }
                      className="rounded border-slate-300 text-blue-700"
                    />
                    Inizia con DX (1-DX, 2-SX)
                  </label>
                )}
                <button
                  type="button"
                  onClick={() => combinedInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-800 bg-white hover:bg-blue-50 border border-blue-200 rounded shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {sources.combined ? 'Cambia PDF' : 'Carica PDF'}
                </button>
                <input
                  ref={combinedInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    handleFilePicked(e.target.files?.[0], 'combined');
                    e.target.value = '';
                  }}
                />
              </div>
            </div>
          )}

          {uploadError && (
            <div className="px-3 py-2 text-xs text-red-800 bg-red-50 border border-red-200 rounded flex items-center gap-2">
              <XCircle className="w-4 h-4 text-red-600 shrink-0" />
              {uploadError}
            </div>
          )}

          {pageCountDiff && (
            <div className="px-3 py-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                I due file hanno un numero diverso di pagine (SX:{' '}
                <strong className="font-mono">{sources.left!.pageCount}</strong> vs DX:{' '}
                <strong className="font-mono">{sources.right!.pageCount}</strong>). Nel Passo 2 potrai eseguire la{' '}
                <strong>Verifica Coerenza</strong> e pareggiare il conteggio nel punto esatto.
              </span>
            </div>
          )}

          {/* Odd / Even Rotation Quick Strip */}
          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center gap-4 text-xs">
            <span className="font-semibold text-slate-700 flex items-center gap-1.5">
              <RotateCw className="w-3.5 h-3.5 text-slate-500" />
              Rotazioni Pari/Dispari:
            </span>

            {(
              [
                ['SX Dispari', 'leftOddRotation'],
                ['SX Pari', 'leftEvenRotation'],
                ['DX Dispari', 'rightOddRotation'],
                ['DX Pari', 'rightEvenRotation'],
              ] as const
            ).map(([label, key]) => (
              <label key={key} className="inline-flex items-center gap-1.5">
                <span className="text-slate-500">{label}</span>
                <select
                  value={profile[key]}
                  onChange={(e) =>
                    onUpdateProfile({ [key]: Number(e.target.value) as RightAngle })
                  }
                  className="px-2 py-1 text-xs font-mono tabular-nums bg-slate-50 border border-slate-300 rounded focus:outline-none focus:border-blue-600"
                >
                  {ANGLES.map((a) => (
                    <option key={a} value={a}>
                      {a === 270 ? '270° (-90°)' : `${a}°`}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {/* Live Quick Orientation Preview of First 2 Spreads */}
          {spreads.length > 0 && (
            <div className="pt-4 border-t border-slate-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-800">
                    Anteprima rapida orientamento (primi {Math.min(2, spreads.length)} prospetti)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Controlla che le pagine dispari e pari siano dritte prima di proseguire al Passo 2.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDualPlateIdx(0)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 border border-blue-200 rounded"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  Apri 2 Plance a pagina intera
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {spreads.slice(0, 2).map((sp, idx) => {
                  const lSrc = sp.left ? sourceMap.get(sp.left.fileId) : undefined;
                  const rSrc = sp.right ? sourceMap.get(sp.right.fileId) : undefined;
                  return (
                    <div
                      key={sp.id}
                      className="p-2.5 bg-slate-50 border border-slate-200 rounded-md space-y-2"
                    >
                      <div className="flex items-center justify-between text-[11px] font-mono text-slate-600">
                        <span className="font-bold text-slate-800">Prospetto #{idx + 1}</span>
                        <button
                          type="button"
                          onClick={() => setDualPlateIdx(idx)}
                          className="text-blue-700 hover:underline font-sans font-semibold"
                        >
                          Ingrandisci 2 plance
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {sp.left && lSrc ? (
                          <LazyHalfThumb
                            source={lSrc}
                            pageIndex={sp.left.pageIndex}
                            rotation={resolveHalfRotation(sp.left, 'left', profile)}
                            label={`SX p.${sp.left.pageIndex + 1}`}
                          />
                        ) : (
                          <div className="h-36 bg-white border border-dashed border-slate-300 rounded flex items-center justify-center text-[11px] text-slate-400">
                            SX vuoto
                          </div>
                        )}
                        {sp.right && rSrc ? (
                          <LazyHalfThumb
                            source={rSrc}
                            pageIndex={sp.right.pageIndex}
                            rotation={resolveHalfRotation(sp.right, 'right', profile)}
                            label={`DX p.${sp.right.pageIndex + 1}`}
                          />
                        ) : (
                          <div className="h-36 bg-white border border-dashed border-slate-300 rounded flex items-center justify-center text-[11px] text-slate-400">
                            DX vuoto
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Wizard Step 1 Footer */}
          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600 font-mono tabular-nums">
              {spreads.length > 0 ? (
                <span>
                  Generati <strong className="text-slate-900">{spreads.length} prospetti</strong>
                  {unpairedCount > 0 ? ` · ${unpairedCount} spaiati` : ' · tutti accoppiati'}
                </span>
              ) : (
                <span className="font-sans text-slate-500">
                  Carica i PDF del registro per attivare il Passo 2.
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={spreads.length === 0}
              onClick={() => onChangeWizardStep(2)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded-md transition-colors"
            >
              Avanti: Verifica Coerenza &amp; Abbinamento
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </section>
      )}

      {/* WIZARD PASSO 2: Verifica Coerenza SX ↔ DX & Griglia Abbinamenti */}
      {wizardStep === 2 && (
        <>
          <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-4 h-4 text-blue-700" />
                </div>
                <div>
                  <h2 className="font-display text-sm font-bold text-slate-900">
                    Passo 2 — Verifica Coerenza SX ↔ DX (Rilevamento Errori di Scansione)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Controlla la coerenza automatica o apri le 2 plance a pagina intera per la verifica visiva ravvicinata.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onChangeWizardStep(1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  File &amp; Rotazioni
                </button>
                <button
                  type="button"
                  onClick={onUndo}
                  disabled={!canUndo}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-40 border border-slate-200 rounded"
                  title="Annulla ultima modifica abbinamento (Ctrl+Z)"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  Annulla
                </button>
                <button
                  type="button"
                  onClick={onRebuildAutoSpreads}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded"
                  title="Rigenera automaticamente tutti gli abbinamenti dai PDF caricati"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Riabbina
                </button>

                {coherenceRunning ? (
                  <button
                    type="button"
                    onClick={onCancelCoherenceCheck}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded"
                  >
                    <X className="w-3.5 h-3.5" />
                    Annulla verifica
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onRunCoherenceCheck}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded transition-colors"
                  >
                    <ScanSearch className="w-3.5 h-3.5" />
                    {coherenceStats.totalChecked > 0
                      ? 'Riesegui Verifica Coerenza'
                      : 'Avvia Verifica Coerenza'}
                  </button>
                )}
              </div>
            </div>

            {coherenceRunning && coherenceProgress && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums">
                  <span>Analisi coerenza prospetti in corso...</span>
                  <span>
                    {coherenceProgress.current}/{coherenceProgress.total}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-100 rounded overflow-hidden">
                  <div
                    className="h-full bg-blue-700 transition-all duration-150"
                    style={{
                      width: `${Math.round(
                        (coherenceProgress.current / Math.max(1, coherenceProgress.total)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Coherence Summary + Filter Tabs */}
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                {coherenceStats.totalChecked > 0 ? (
                  <>
                    <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {coherenceStats.ok} coerenti
                    </span>
                    <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {coherenceStats.warn} da controllare
                    </span>
                    <span className="inline-flex items-center gap-1 text-red-700 font-semibold">
                      <XCircle className="w-3.5 h-3.5" />
                      {coherenceStats.err} possibili errori
                    </span>
                  </>
                ) : (
                  <span className="text-slate-500 font-sans">
                    Verifica non ancora eseguita · Totale prospetti:{' '}
                    <strong className="font-mono text-slate-800">{spreads.length}</strong>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 text-xs">
                {(
                  [
                    ['all', `Tutti (${spreads.length})`],
                    [
                      'anomalies',
                      `Anomalie (${coherenceStats.warn + coherenceStats.err})`,
                    ],
                    ['unpaired', `Spaiati (${unpairedCount})`],
                    [
                      'excluded',
                      `Esclusi (${spreads.filter((s) => !s.included).length})`,
                    ],
                  ] as const
                ).map(([tabId, label]) => (
                  <button
                    key={tabId}
                    type="button"
                    onClick={() => setFilter(tabId)}
                    className={`px-2.5 py-1 rounded font-medium transition-colors ${
                      filter === tabId
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Pairing Grid */}
          {filteredEntries.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-xs text-slate-500">
              Nessun prospetto corrisponde al filtro selezionato.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
              {filteredEntries.map(({ spread, index }) => {
                const report = coherenceReports.get(spread.id);
                const leftSrc = spread.left ? sourceMap.get(spread.left.fileId) : undefined;
                const rightSrc = spread.right ? sourceMap.get(spread.right.fileId) : undefined;
                const leftRot = spread.left
                  ? resolveHalfRotation(spread.left, 'left', profile)
                  : 0;
                const rightRot = spread.right
                  ? resolveHalfRotation(spread.right, 'right', profile)
                  : 0;

                const borderColor = !spread.included
                  ? 'border-slate-200 opacity-60'
                  : report?.status === 'error'
                    ? 'border-red-300 bg-red-50/15'
                    : report?.status === 'warning'
                      ? 'border-amber-300 bg-amber-50/15'
                      : 'border-slate-200';

                return (
                  <article
                    key={spread.id}
                    className={`bg-white border rounded-lg p-3 flex flex-col gap-2.5 ${borderColor}`}
                  >
                    {/* Header row */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-mono font-bold tabular-nums text-slate-900">
                          #{index + 1}
                        </span>
                        {report && (
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                              report.status === 'error'
                                ? 'text-red-700'
                                : report.status === 'warning'
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                            }`}
                          >
                            {report.status === 'error' ? (
                              <XCircle className="w-3.5 h-3.5 shrink-0" />
                            ) : report.status === 'warning' ? (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span className="font-mono tabular-nums">
                              {report.status === 'verified' ? 'OK' : `${report.score}%`}
                            </span>
                          </span>
                        )}
                        {!spread.included && (
                          <span className="text-[11px] font-semibold text-slate-500">
                            Escluso
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDualPlateIdx(index)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-blue-700 bg-blue-50/70 hover:bg-blue-100 rounded"
                          title="Visualizza le 2 plance a pagina intera per verifica visiva"
                        >
                          <Maximize2 className="w-3 h-3" />
                          2 Plance
                        </button>
                        <button
                          type="button"
                          onClick={() => setInspectIdx(index)}
                          className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] font-medium text-slate-600 hover:text-blue-700 hover:bg-slate-100 rounded"
                          title="Ispeziona la giunzione unita SX↔DX"
                        >
                          <ScanSearch className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onProceedToCalibrate(index)}
                          className="px-1.5 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded"
                          title="Apri questo prospetto in Fase 2 (Taglio & Righe)"
                        >
                          Calibra
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleInclude(index)}
                          className="p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded"
                          title={spread.included ? "Escludi dall'export" : "Includi nell'export"}
                        >
                          {spread.included ? (
                            <Eye className="w-3.5 h-3.5" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Two Halves Side-by-Side */}
                    <div className="grid grid-cols-2 gap-1.5">
                      {/* Left half */}
                      <div className="space-y-1">
                        <div
                          className="cursor-zoom-in"
                          onClick={() => setDualPlateIdx(index)}
                          title="Clicca per aprire le 2 plance a pagina intera"
                        >
                          {spread.left && leftSrc ? (
                            <LazyHalfThumb
                              source={leftSrc}
                              pageIndex={spread.left.pageIndex}
                              rotation={leftRot}
                              label={`SX p.${spread.left.pageIndex + 1}`}
                            />
                          ) : (
                            <div className="h-36 bg-slate-50 border border-dashed border-slate-300 rounded flex flex-col items-center justify-center text-[11px] text-slate-400">
                              <span>Slot SX vuoto</span>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-0.5">
                          <button
                            type="button"
                            onClick={() => onRotateHalfOverride(index, 'left')}
                            disabled={!spread.left}
                            className="px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-35 rounded inline-flex items-center gap-0.5"
                            title="Ruota solo questa facciata SX di +90°"
                          >
                            <RotateCw className="w-3 h-3" />
                            +90°
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setBlankInsertRequest({ index, side: 'left' })
                            }
                            className="px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-50 rounded inline-flex items-center gap-0.5"
                            title="Inserisci pagina vuota SX (scegli: spinge successive oppure pareggia conteggio)"
                          >
                            <PlusSquare className="w-3 h-3" />
                            +Vuota
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveHalfShift(index, 'left')}
                            className="px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 rounded inline-flex items-center gap-0.5"
                            title="Rimuovi questa pagina SX e fai risalire tutta la sequenza SX"
                          >
                            <MinusSquare className="w-3 h-3" />
                            Risali
                          </button>
                        </div>
                      </div>

                      {/* Right half */}
                      <div className="space-y-1">
                        <div
                          className="cursor-zoom-in"
                          onClick={() => setDualPlateIdx(index)}
                          title="Clicca per aprire le 2 plance a pagina intera"
                        >
                          {spread.right && rightSrc ? (
                            <LazyHalfThumb
                              source={rightSrc}
                              pageIndex={spread.right.pageIndex}
                              rotation={rightRot}
                              label={`DX p.${spread.right.pageIndex + 1}`}
                            />
                          ) : (
                            <div className="h-36 bg-slate-50 border border-dashed border-slate-300 rounded flex flex-col items-center justify-center text-[11px] text-slate-400">
                              <span>Slot DX vuoto</span>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-0.5">
                          <button
                            type="button"
                            onClick={() => onRotateHalfOverride(index, 'right')}
                            disabled={!spread.right}
                            className="px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-35 rounded inline-flex items-center gap-0.5"
                            title="Ruota solo questa facciata DX di +90°"
                          >
                            <RotateCw className="w-3 h-3" />
                            +90°
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setBlankInsertRequest({ index, side: 'right' })
                            }
                            className="px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 hover:bg-blue-50 rounded inline-flex items-center gap-0.5"
                            title="Inserisci pagina vuota DX (scegli: spinge successive oppure pareggia conteggio)"
                          >
                            <PlusSquare className="w-3 h-3" />
                            +Vuota
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveHalfShift(index, 'right')}
                            className="px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 rounded inline-flex items-center gap-0.5"
                            title="Rimuovi questa pagina DX e fai risalire tutta la sequenza DX"
                          >
                            <MinusSquare className="w-3 h-3" />
                            Risali
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Coherence Report & 1-click Suggestion Banner */}
                    {report && (report.status === 'error' || report.status === 'warning') && (
                      <div
                        className={`p-2 rounded border text-[11px] space-y-1.5 ${
                          report.status === 'error'
                            ? 'bg-red-50 border-red-200 text-red-900'
                            : 'bg-amber-50 border-amber-200 text-amber-900'
                        }`}
                      >
                        <div className="font-semibold leading-snug">{report.summary}</div>
                        {report.suggestion && (
                          <div className="space-y-1.5">
                            <p className="opacity-90 leading-snug">{report.suggestion.message}</p>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  onApplySuggestion(index, report.suggestion!.type)
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-blue-700 hover:bg-blue-800 text-white rounded"
                              >
                                <Sparkles className="w-3 h-3" />
                                Applica correzione
                              </button>
                              <button
                                type="button"
                                onClick={() => onMarkVerified(spread.id)}
                                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded"
                              >
                                Ignora (OK)
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Manual Swap & Arbitrary Page Assign Footer */}
                    <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => onSwapSpread(index)}
                        className="inline-flex items-center gap-1 text-slate-600 hover:text-blue-700 font-medium"
                      >
                        <ArrowLeftRight className="w-3 h-3" />
                        Inverti SX↔DX
                      </button>

                      {availableSources.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setEditingSlotKey(
                              editingSlotKey === spread.id ? null : spread.id
                            )
                          }
                          className="text-slate-500 hover:text-slate-800 font-medium"
                        >
                          {editingSlotKey === spread.id ? 'Chiudi scelta pag.' : 'Assegna pag.'}
                        </button>
                      )}
                    </div>

                    {editingSlotKey === spread.id && (
                      <div className="p-2 bg-slate-50 border border-slate-200 rounded space-y-2 text-[11px]">
                        {(['left', 'right'] as const).map((side) => {
                          const currentSlot = side === 'left' ? spread.left : spread.right;
                          const currentVal = currentSlot
                            ? `${currentSlot.fileId}::${currentSlot.pageIndex}`
                            : '';
                          return (
                            <label key={side} className="flex items-center gap-2">
                              <span className="w-7 font-mono font-semibold text-slate-600 uppercase">
                                {side === 'left' ? 'SX' : 'DX'}
                              </span>
                              <select
                                value={currentVal}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (!v) {
                                    onAssignHalfSlot(index, side, null);
                                    return;
                                  }
                                  const [fileId, pStr] = v.split('::');
                                  onAssignHalfSlot(index, side, {
                                    fileId,
                                    pageIndex: Number(pStr),
                                  });
                                }}
                                className="flex-1 px-2 py-1 bg-white border border-slate-300 rounded text-[11px] font-mono"
                              >
                                <option value="">(Slot vuoto)</option>
                                {availableSources.map((src) => (
                                  <optgroup
                                    key={src.id}
                                    label={`${src.role === 'left' ? 'SX' : src.role === 'right' ? 'DX' : 'PDF'}: ${src.name}`}
                                  >
                                    {Array.from({ length: src.pageCount }, (_, pIdx) => (
                                      <option key={pIdx} value={`${src.id}::${pIdx}`}>
                                        Pag. {pIdx + 1}
                                      </option>
                                    ))}
                                  </optgroup>
                                ))}
                              </select>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Enlarged Seam Inspection Modal */}
      {inspectIdx !== null && spreads[inspectIdx] && (
        <SeamInspectModal
          spread={spreads[inspectIdx]}
          spreadNumber={inspectIdx + 1}
          spreadIndex={inspectIdx}
          report={coherenceReports.get(spreads[inspectIdx].id)}
          sourceMap={sourceMap}
          profile={profile}
          onClose={() => setInspectIdx(null)}
          onMarkVerified={onMarkVerified}
          onApplySuggestion={onApplySuggestion}
        />
      )}

      {/* Full-Page Dual-Plate Visual Verification Viewer */}
      {dualPlateIdx !== null && spreads[dualPlateIdx] && (
        <DualPlateViewerModal
          spreads={spreads}
          currentIndex={dualPlateIdx}
          sourceMap={sourceMap}
          profile={profile}
          coherenceReports={coherenceReports}
          onChangeIndex={setDualPlateIdx}
          onClose={() => setDualPlateIdx(null)}
          onRequestInsertBlank={(idx, side) =>
            setBlankInsertRequest({ index: idx, side })
          }
          onRemoveHalfShift={onRemoveHalfShift}
          onRotateHalfOverride={onRotateHalfOverride}
          onSwapSpread={onSwapSpread}
          onMarkVerified={onMarkVerified}
          onApplySuggestion={onApplySuggestion}
          isChildModalOpen={Boolean(blankInsertRequest)}
        />
      )}

      {/* 2-Option Blank Page Insertion Modal */}
      {blankInsertRequest && blankModalInfo && (
        <InsertBlankPageModal
          isOpen
          title={blankModalInfo.title}
          subtitle={blankModalInfo.subtitle}
          pushDescription={blankModalInfo.pushDescription}
          pushMeta={blankModalInfo.pushMeta}
          balanceDescription={blankModalInfo.balanceDescription}
          balanceMeta={blankModalInfo.balanceMeta}
          balanceDisabled={blankModalInfo.balanceDisabled}
          balanceDisabledReason={blankModalInfo.balanceDisabledReason}
          onSelect={(mode) => {
            onInsertBlankShift(blankInsertRequest.index, blankInsertRequest.side, mode);
            setBlankInsertRequest(null);
          }}
          onClose={() => setBlankInsertRequest(null)}
        />
      )}
    </div>
  );
};
