import React from 'react';
import { X, ArrowDownToLine, Scale, FilePlus2, Info } from 'lucide-react';

export type BlankPageInsertMode = 'push_all' | 'balance_count';

interface InsertBlankPageModalProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  pushTitle?: string;
  pushDescription: string;
  pushMeta?: string;
  balanceTitle?: string;
  balanceDescription: string;
  balanceMeta?: string;
  balanceDisabled?: boolean;
  balanceDisabledReason?: string;
  onSelect: (mode: BlankPageInsertMode) => void;
  onClose: () => void;
}

export const InsertBlankPageModal: React.FC<InsertBlankPageModalProps> = ({
  isOpen,
  title,
  subtitle,
  pushTitle = 'Spinge tutte le successive',
  pushDescription,
  pushMeta,
  balanceTitle = 'Pareggia il conteggio (riassorbe lo scarto)',
  balanceDescription,
  balanceMeta,
  balanceDisabled = false,
  balanceDisabledReason,
  onSelect,
  onClose,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-slate-900/55 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-xl shadow-xl max-w-lg w-full overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0 mt-0.5">
              <FilePlus2 className="w-4 h-4 text-blue-700" />
            </div>
            <div>
              <h3 className="font-display text-sm font-bold text-slate-900">
                {title}
              </h3>
              {subtitle && (
                <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded"
            title="Chiudi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          {/* Option 1: Push all subsequent */}
          <button
            type="button"
            onClick={() => onSelect('push_all')}
            className="w-full text-left p-4 rounded-lg border border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 transition-colors group"
          >
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-md bg-slate-100 group-hover:bg-blue-100 text-slate-700 group-hover:text-blue-800 flex items-center justify-center shrink-0 mt-0.5 transition-colors">
                <ArrowDownToLine className="w-4 h-4" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900">
                    {pushTitle}
                  </span>
                  {pushMeta && (
                    <span className="text-[11px] font-mono tabular-nums font-semibold text-blue-700 shrink-0">
                      {pushMeta}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  {pushDescription}
                </p>
              </div>
            </div>
          </button>

          {/* Option 2: Balance count (absorb slack) */}
          <button
            type="button"
            disabled={balanceDisabled}
            onClick={() => onSelect('balance_count')}
            className={`w-full text-left p-4 rounded-lg border transition-colors group ${
              balanceDisabled
                ? 'border-slate-200 bg-slate-50 opacity-60 cursor-not-allowed'
                : 'border-slate-200 hover:border-emerald-500 hover:bg-emerald-50/40'
            }`}
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 mt-0.5 transition-colors ${
                  balanceDisabled
                    ? 'bg-slate-200 text-slate-500'
                    : 'bg-emerald-50 group-hover:bg-emerald-100 text-emerald-700'
                }`}
              >
                <Scale className="w-4 h-4" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900">
                    {balanceTitle}
                  </span>
                  {balanceMeta && !balanceDisabled && (
                    <span className="text-[11px] font-mono tabular-nums font-semibold text-emerald-700 shrink-0">
                      {balanceMeta}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  {balanceDisabled && balanceDisabledReason
                    ? balanceDisabledReason
                    : balanceDescription}
                </p>
              </div>
            </div>
          </button>

          <div className="pt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
            <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Puoi sempre annullare l&apos;inserimento con Ctrl+Z (Undo).</span>
          </div>
        </div>

        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-md"
          >
            Annulla
          </button>
        </div>
      </div>
    </div>
  );
};
