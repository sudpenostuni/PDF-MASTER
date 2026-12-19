import React, { useState, useRef, useMemo } from 'react';
import {
  Download,
  Cpu,
  AlertTriangle,
  CheckCircle2,
  FileOutput,
  ExternalLink,
  X,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import {
  getHardwareCores,
  getWorkerCountForMode,
  getDeviceMemoryGB,
} from '../../lib/worker-pool';
import {
  exportRegisterSpreadsPdf,
  type RegisterExportProgress,
} from '../../lib/register-batch';
import type {
  CpuPowerMode,
  ShadowOutputQuality,
} from '../../lib/image-processors';
import type {
  RegisterProfile,
  SourcePdfDocument,
  SpreadPair,
  CoherenceCheckReport,
} from '../../lib/register-types';

interface RegisterExportStepProps {
  profile: RegisterProfile;
  sourceMap: Map<string, SourcePdfDocument>;
  spreads: SpreadPair[];
  coherenceReports: Map<string, CoherenceCheckReport>;
  onUpdateProfile: (patch: Partial<RegisterProfile>) => void;
  onJumpToAnomalies: () => void;
  onOpenExportedPdfInEditor: (bytes: Uint8Array, fileName: string) => void;
}

export const RegisterExportStep: React.FC<RegisterExportStepProps> = ({
  profile,
  sourceMap,
  spreads,
  coherenceReports,
  onUpdateProfile,
  onJumpToAnomalies,
  onOpenExportedPdfInEditor,
}) => {
  const includedSpreads = useMemo(
    () => spreads.filter((s) => s.included && (s.left || s.right)),
    [spreads]
  );

  const unresolvedAnomalies = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    for (const sp of includedSpreads) {
      const r = coherenceReports.get(sp.id);
      if (!r) continue;
      if (r.status === 'error') errors++;
      else if (r.status === 'warning') warnings++;
    }
    return { errors, warnings, total: errors + warnings };
  }, [includedSpreads, coherenceReports]);

  const [fileName, setFileName] = useState(() => {
    const clean = profile.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    return `${clean || 'registro'}_prospetti_uniti.pdf`;
  });
  const [rangeMode, setRangeMode] = useState<'all' | 'custom'>('all');
  const [rangeStart, setRangeStart] = useState(1);
  const [rangeEnd, setRangeEnd] = useState(() => Math.min(5, Math.max(1, includedSpreads.length)));
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<RegisterExportProgress | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportedResult, setExportedResult] = useState<{
    bytes: Uint8Array;
    fileName: string;
    pages: number;
    durationSec: number;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const cores = getHardwareCores();
  const ramGb = getDeviceMemoryGB();
  const activeWorkers = getWorkerCountForMode(profile.cpuPower);

  const effectiveCount =
    rangeMode === 'all'
      ? includedSpreads.length
      : Math.max(
          0,
          Math.min(includedSpreads.length, rangeEnd) - Math.max(1, rangeStart) + 1
        );

  const handleStartExport = async () => {
    if (includedSpreads.length === 0) return;
    setExportError(null);
    setExportedResult(null);
    setExporting(true);

    const controller = new AbortController();
    abortRef.current = controller;
    const t0 = performance.now();

    try {
      const safeName = fileName.trim().toLowerCase().endsWith('.pdf')
        ? fileName.trim()
        : `${fileName.trim() || 'registro_prospetti'}.pdf`;

      const bytes = await exportRegisterSpreadsPdf(
        sourceMap,
        spreads,
        profile,
        {
          rangeStart: rangeMode === 'custom' ? rangeStart : 1,
          rangeEnd: rangeMode === 'custom' ? rangeEnd : includedSpreads.length,
          signal: controller.signal,
        },
        (p) => setProgress(p)
      );

      const durationSec = Math.max(0.1, (performance.now() - t0) / 1000);
      setExportedResult({
        bytes,
        fileName: safeName,
        pages: effectiveCount,
        durationSec,
      });
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setExportError(err?.message || 'Errore durante la generazione del PDF.');
      }
    } finally {
      setExporting(false);
      abortRef.current = null;
    }
  };

  const handleDownloadResult = () => {
    if (!exportedResult) return;
    const blob = new Blob([exportedResult.bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = exportedResult.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-5">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Prospetti Inclusi
          </div>
          <div className="mt-1 text-2xl font-mono font-bold tabular-nums text-slate-900">
            {includedSpreads.length}
            <span className="text-xs font-normal text-slate-400 ml-1">
              / {spreads.length}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Motore Multi-Core
          </div>
          <div className="mt-1 text-2xl font-mono font-bold tabular-nums text-blue-700">
            {activeWorkers}
            <span className="text-xs font-normal text-slate-500 ml-1">
              worker ({cores} core{ramGb ? ` · ${ramGb}GB` : ''})
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Verifica Coerenza
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
            {coherenceReports.size === 0 ? (
              <span className="text-slate-500">Non eseguita</span>
            ) : unresolvedAnomalies.total === 0 ? (
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <ShieldCheck className="w-4 h-4" />
                Nessuna anomalia
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-amber-700 font-mono tabular-nums">
                <AlertTriangle className="w-4 h-4" />
                {unresolvedAnomalies.errors} err · {unresolvedAnomalies.warnings} avvisi
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Unresolved Anomalies Safety Banner */}
      {unresolvedAnomalies.total > 0 && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong>
                Ci sono {unresolvedAnomalies.total} anomalie di coerenza SX ↔ DX ancora da verificare.
              </strong>
              <p className="mt-0.5 opacity-90">
                Puoi comunque esportare il registro oppure tornare alla Fase 1 per controllarle prima della consegna.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onJumpToAnomalies}
            className="px-3 py-1.5 text-xs font-semibold text-amber-900 bg-white hover:bg-amber-100 border border-amber-300 rounded"
          >
            Controlla anomalie
          </button>
        </div>
      )}

      {/* Export Configuration Card */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div>
            <h2 className="font-display text-sm font-bold text-slate-900">
              Impostazioni Esportazione PDF Archivistico
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Profilo applicato: <strong>{profile.name}</strong>
            </p>
          </div>
        </div>

        {/* File Name */}
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-700">
            Nome del file PDF di destinazione
          </label>
          <input
            type="text"
            value={fileName}
            onChange={(e) => setFileName(e.target.value)}
            disabled={exporting}
            className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          />
        </div>

        {/* Quality Tier */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-700">
            Qualità di ricostruzione
          </span>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {(
              [
                {
                  id: 'original',
                  title: 'Originale 1:1 (Archivio)',
                  desc: 'Risoluzione nativa dello scanner (fino a 300+ DPI), massima leggibilità calligrafica.',
                },
                {
                  id: 'compact',
                  title: 'Compatta Bilanciata',
                  desc: 'Ottimo compromesso tra peso del file e nitidezza per consultazione d\'ufficio.',
                },
                {
                  id: 'fast_draft',
                  title: 'Ultra-Veloce (Bozza)',
                  desc: 'Generazione rapidissima per testare l\'intero registro in pochi secondi.',
                },
              ] as Array<{ id: ShadowOutputQuality; title: string; desc: string }>
            ).map((q) => (
              <button
                key={q.id}
                type="button"
                disabled={exporting}
                onClick={() => onUpdateProfile({ qualityMode: q.id })}
                className={`text-left p-3 rounded-md border transition-colors ${
                  profile.qualityMode === q.id
                    ? 'bg-blue-50 border-blue-400'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-bold text-slate-900">{q.title}</div>
                <div className="text-[11px] text-slate-500 mt-1 leading-snug">{q.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Range & Uniform Page Size & CPU Mode */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
          <div className="space-y-2.5">
            <span className="block text-xs font-semibold text-slate-700">
              Intervallo prospetti
            </span>
            <div className="flex items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="rangeMode"
                  checked={rangeMode === 'all'}
                  onChange={() => setRangeMode('all')}
                  disabled={exporting}
                  className="text-blue-700"
                />
                Tutti ({includedSpreads.length})
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="rangeMode"
                  checked={rangeMode === 'custom'}
                  onChange={() => setRangeMode('custom')}
                  disabled={exporting}
                  className="text-blue-700"
                />
                Intervallo di prova
              </label>
            </div>
            {rangeMode === 'custom' && (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-500">Da</span>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, includedSpreads.length)}
                  value={rangeStart}
                  onChange={(e) => setRangeStart(Math.max(1, Number(e.target.value)))}
                  disabled={exporting}
                  className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                />
                <span className="text-slate-500">a</span>
                <input
                  type="number"
                  min={rangeStart}
                  max={Math.max(1, includedSpreads.length)}
                  value={rangeEnd}
                  onChange={(e) =>
                    setRangeEnd(
                      Math.min(Math.max(1, includedSpreads.length), Math.max(rangeStart, Number(e.target.value)))
                    )
                  }
                  disabled={exporting}
                  className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                />
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-700 pt-2 cursor-pointer">
              <input
                type="checkbox"
                checked={profile.uniformPageSize}
                onChange={(e) => onUpdateProfile({ uniformPageSize: e.target.checked })}
                disabled={exporting}
                className="rounded border-slate-300 text-blue-700"
              />
              Uniforma formato pagina finale su tutti i prospetti
            </label>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-blue-700" />
              Potenza CPU Multi-Core
            </span>
            <div className="grid grid-cols-3 gap-1.5 text-xs">
              {(
                [
                  ['balanced', 'Bilanciata'],
                  ['fast', 'Veloce'],
                  ['max', 'Massima'],
                ] as Array<[CpuPowerMode, string]>
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  disabled={exporting}
                  onClick={() => onUpdateProfile({ cpuPower: mode })}
                  className={`py-1.5 rounded border font-semibold ${
                    profile.cpuPower === mode
                      ? 'bg-blue-50 border-blue-300 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">
              Usa <strong className="font-mono">{activeWorkers}</strong> thread paralleli con trasferimento zero-copy per massimizzare la velocità su registri lunghi.
            </p>
          </div>
        </div>

        {/* Action + Progress */}
        <div className="pt-4 border-t border-slate-200 space-y-3">
          {!exporting ? (
            <button
              type="button"
              onClick={handleStartExport}
              disabled={effectiveCount === 0}
              className="w-full py-2.5 px-4 inline-flex items-center justify-center gap-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded-md transition-colors"
            >
              <FileOutput className="w-4 h-4" />
              Genera PDF Prospetti ({effectiveCount} {effectiveCount === 1 ? 'prospetto' : 'prospetti'})
            </button>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-2 font-semibold text-blue-800">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {progress?.phase === 'preparing'
                    ? 'Preparazione pipeline multi-core...'
                    : progress?.phase === 'saving'
                      ? 'Assemblaggio finale PDF archivistico...'
                      : `Ricomposizione prospetti (${progress?.completed ?? 0} / ${progress?.total ?? effectiveCount})`}
                </span>
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded"
                >
                  <X className="w-3.5 h-3.5" />
                  Annulla
                </button>
              </div>
              <div className="w-full h-2 bg-slate-100 rounded overflow-hidden">
                <div
                  className="h-full bg-blue-700 transition-all duration-150"
                  style={{
                    width: `${
                      progress
                        ? Math.round((progress.completed / Math.max(1, progress.total)) * 100)
                        : 5
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          {exportError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded text-xs text-red-800">
              {exportError}
            </div>
          )}
        </div>
      </section>

      {/* Export Completed Result Card */}
      {exportedResult && (
        <section className="bg-emerald-50 border border-emerald-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-display text-sm font-bold text-emerald-950">
                PDF Prospetti Generato con Successo
              </h3>
              <p className="text-xs text-emerald-900 font-mono tabular-nums mt-0.5">
                {exportedResult.fileName} · {exportedResult.pages} prospetti ·{' '}
                {(exportedResult.bytes.byteLength / (1024 * 1024)).toFixed(2)} MB ·{' '}
                {exportedResult.durationSec.toFixed(1)}s
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadResult}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md"
            >
              <Download className="w-4 h-4" />
              Scarica PDF
            </button>
            <button
              type="button"
              onClick={() =>
                onOpenExportedPdfInEditor(exportedResult.bytes, exportedResult.fileName)
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-md"
            >
              <ExternalLink className="w-3.5 h-3.5 text-blue-700" />
              Apri in Gestione PDF
            </button>
          </div>
        </section>
      )}
    </div>
  );
};
