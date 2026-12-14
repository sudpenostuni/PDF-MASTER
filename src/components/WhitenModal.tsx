import React, { useState } from 'react';
import { X, Sparkles, Wand2, Palette, Cpu } from 'lucide-react';
import { cn } from '@/lib/utils';
import { type CpuPowerMode, getWorkerCountForMode } from '@/lib/pdf-utils';

interface WhitenModalProps {
  isOpen: boolean;
  onConfirm: (level: number, keepColor: boolean, cpuPower: CpuPowerMode) => void;
  onCancel: () => void;
  selectedPagesCount: number;
}

export function WhitenModal({ isOpen, onConfirm, onCancel, selectedPagesCount }: WhitenModalProps) {
  const [level, setLevel] = useState<number>(2); // Default to Recommended Level 2
  const [keepColor, setKeepColor] = useState<boolean>(true); // Default to keeping colors
  const [cpuPower, setCpuPower] = useState<CpuPowerMode>('max');

  if (!isOpen) return null;

  const levels = [
    {
      id: 1,
      name: 'Livello 1: Leggero',
      desc: 'Elimina le sfumature gialle leggere e uniformi, preservando al massimo i dettagli fini e i tratti sottili di matita o penna.',
      intensity: 'Leggero'
    },
    {
      id: 2,
      name: 'Livello 2: Consigliato',
      desc: 'Bilanciamento ideale. Elimina la maggior parte delle carte ingiallite o dei retroscena grigi tipici delle fotocopie e scansioni.',
      intensity: 'Ottimale'
    },
    {
      id: 3,
      name: 'Livello 3: Forte',
      desc: 'Elimina ombre marcate, pieghe forti della carta o bordi scuri della scansione. Ottimo per scansioni fotografiche con luce non uniforme.',
      intensity: 'Alto'
    },
    {
      id: 4,
      name: 'Livello 4: Massimo',
      desc: 'Contrasto estremo. Converte lo sfondo in bianco puro, ideale per fogli molto scuri, ingialliti dal tempo o copertine vintage.',
      intensity: 'Massimo'
    }
  ];

  const cpuModes: { id: CpuPowerMode; label: string; cores: number }[] = [
    { id: 'balanced', label: 'Bilanciata', cores: getWorkerCountForMode('balanced') },
    { id: 'fast', label: 'Veloce', cores: getWorkerCountForMode('fast') },
    { id: 'max', label: 'Massima', cores: getWorkerCountForMode('max') },
  ];

  const handleConfirm = () => {
    onConfirm(level, keepColor, cpuPower);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 overflow-hidden">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-indigo-50/50 flex-shrink-0">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-600 animate-pulse" />
            <h3 className="text-lg font-bold text-slate-800">Rimuovi Ingiallimento & Sbianca Carta</h3>
          </div>
          <button onClick={onCancel} className="text-slate-400 hover:text-slate-600 transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>
        
        {/* Body */}
        <div className="p-6 space-y-5 overflow-y-auto flex-1">
          <div>
            <p className="text-sm text-slate-600 leading-relaxed">
              Questa funzione analizza i canali colore delle scansioni, <strong className="text-slate-800">neutralizza l'alone giallo o grigio della carta</strong> e porta lo sfondo a bianco puro, riducendo l'uso di inchiostro in fase di stampa.
            </p>
            {selectedPagesCount > 0 ? (
              <p className="text-xs bg-indigo-100 text-indigo-800 px-3 py-1.5 rounded-md font-medium mt-2.5 inline-block">
                Applicato alle {selectedPagesCount} pagine selezionate
              </p>
            ) : (
              <p className="text-xs bg-amber-50 text-amber-800 border border-amber-100 px-3 py-1.5 rounded-md font-medium mt-2.5 inline-block">
                Nessuna pagina selezionata: verrà applicato a TUTTE le pagine del documento
              </p>
            )}
          </div>

          {/* Levels Select */}
          <div className="space-y-3">
            <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider block">
              Livello di ottimizzazione sfondo
            </label>
            <div className="grid grid-cols-1 gap-2.5">
              {levels.map((lvl) => (
                <div
                  key={lvl.id}
                  onClick={() => setLevel(lvl.id)}
                  className={cn(
                    "flex items-start gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all select-none",
                    level === lvl.id
                      ? "border-indigo-600 bg-indigo-50/40 shadow-sm"
                      : "border-slate-100 hover:border-slate-200 bg-slate-50/50"
                  )}
                >
                  <div className="mt-0.5">
                    <div className={cn(
                      "w-4 h-4 rounded-full border flex items-center justify-center",
                      level === lvl.id ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300"
                    )}>
                      {level === lvl.id && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                    </div>
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sm text-slate-800">{lvl.name}</span>
                      <span className={cn(
                        "text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider",
                        lvl.id === 1 ? "bg-emerald-100 text-emerald-800" :
                        lvl.id === 2 ? "bg-indigo-100 text-indigo-800" :
                        lvl.id === 3 ? "bg-amber-100 text-amber-800" : "bg-rose-100 text-rose-800"
                      )}>
                        {lvl.intensity}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 leading-normal">{lvl.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Color Option Switch */}
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-100">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Palette className="w-5 h-5 text-indigo-600 flex-shrink-0" />
                <div>
                  <h4 className="text-sm font-semibold text-slate-800">Preserva i colori originali</h4>
                  <p className="text-xs text-slate-500">Mantieni loghi, firme, timbri o sottolineature colorate</p>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={keepColor}
                  onChange={(e) => setKeepColor(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
              </label>
            </div>
          </div>

          {/* Parallel CPU Power Selector */}
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-100 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-indigo-600 flex-shrink-0" />
                <h4 className="text-sm font-semibold text-slate-800">Potenza CPU (Batch Parallelo)</h4>
              </div>
              <span className="text-xs font-mono font-semibold text-indigo-700">
                {getWorkerCountForMode(cpuPower)} core attivi
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 bg-slate-200/70 p-1 rounded-lg">
              {cpuModes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setCpuPower(m.id)}
                  className={cn(
                    'py-1.5 px-2 text-xs font-medium rounded-md transition-all flex flex-col items-center leading-tight',
                    cpuPower === m.id
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  <span>{m.label}</span>
                  <span className="text-[10px] opacity-75 font-mono">
                    {m.id === 'max' ? `${m.cores} (tutti)` : `${m.cores} core`}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 bg-slate-50 border-t border-slate-100 flex-shrink-0">
          <button
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-800 transition-colors"
          >
            Annulla
          </button>
          <button
            onClick={handleConfirm}
            className="flex items-center gap-2 px-5 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 active:bg-indigo-800 shadow-md transition-colors"
          >
            <Wand2 className="w-4 h-4" />
            Elabora Documento
          </button>
        </div>

      </div>
    </div>
  );
}
