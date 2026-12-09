'use client';
import type { PrintItem } from './printSheet';

import { useEffect, useState, type CSSProperties } from 'react';

/** Nastavitve tiska kviza (zapomnijo se v brskalniku; skupne urejevalniku kviza in oknu za tisk). */
export interface PrintPrefs {
  /** za vsakega učenca svoj test (ime, QR) — sicer enak list za vse */
  perStudent: boolean;
  shuffleQ: boolean;
  shuffleO: boolean;
  /** verziji A in B */
  ab: boolean;
  noHead: boolean;
  noFrame: boolean;
  /** skupni list s QR kodo (učenca izbereš pri skeniranju) */
  scanShared: boolean;
  withSolutions: boolean;
  /** ločilne črte med nalogami v predogledu (za vlečenje razmika) stalno vidne */
  showGaps: boolean;
}

const KEY = 'kviz-tisk-nastavitve';
const EVT = 'kviz-tisk-nastavitve';
const DEFAULTS: PrintPrefs = { perStudent: true, shuffleQ: true, shuffleO: true, ab: false, noHead: false, noFrame: false, scanShared: false, withSolutions: true, showGaps: false };

function read(): PrintPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
    // starejše ločene nastavitve
    const old = (k: string) => localStorage.getItem(k) === '1';
    return { ...DEFAULTS, noHead: old('kviz-tisk-brez-glave'), noFrame: old('kviz-tisk-brez-okvirja'), scanShared: old('kviz-tisk-skupni-skener') };
  } catch { return DEFAULTS; }
}

export function usePrintPrefs(): [PrintPrefs, (patch: Partial<PrintPrefs>) => void] {
  const [prefs, setPrefs] = useState<PrintPrefs>(DEFAULTS);
  useEffect(() => {
    const sync = () => setPrefs(read());
    sync();
    window.addEventListener(EVT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(EVT, sync); window.removeEventListener('storage', sync); };
  }, []);
  const set = (patch: Partial<PrintPrefs>) => {
    const next = { ...read(), ...patch };
    setPrefs(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
    window.dispatchEvent(new Event(EVT));
  };
  return [prefs, set];
}

/** Velikost pisave nalog na listu (pt): privzeto 10, korak 0,5. */
export const DEFAULT_FONT = 10;
export const clampFont = (pt: number) => Math.max(7, Math.min(16, Math.round(pt * 2) / 2));
/** CSS spremenljivka za velikost pisave lista (globals.css: --pqz-fs) */
export const fontVar = (pt?: number): CSSProperties | undefined => (pt && pt !== DEFAULT_FONT ? ({ '--pqz-fs': `${pt}pt` } as CSSProperties) : undefined);

/** Kako je list v urejevalniku kviza prikazan glede na nastavitve tiska (predogled v živo). */
export interface SheetPreview {
  /** vzorčno ime (list po učencih) ali null (črta za ime) */
  name: string | null;
  withQr: boolean;
  /** seme mešanja (null = brez) */
  seed: string | null;
  questions: boolean;
  options: boolean;
  variant?: string;
  /** razredi za skrito glavo / okvir */
  hideCls: string;
  fontSize?: number;
  /** naloge verzije B (zamenjane z različicami iz baze); uporabijo se, ko je `variant` 'B' */
  itemsB?: PrintItem[] | null;
}

export function sheetPreview(p: PrintPrefs, fontSize: number | undefined, variant: 'A' | 'B'): SheetPreview {
  const questions = (p.perStudent || p.ab) && p.shuffleQ;
  const options = p.shuffleO;
  const base = 'predogled';
  return {
    name: p.perStudent ? 'IME IN PRIIMEK' : null,
    withQr: p.perStudent || p.scanShared,
    seed: questions || options ? (p.ab ? `${base}~verzija~${variant}` : base) : null,
    questions, options,
    ...(p.ab ? { variant } : {}),
    hideCls: `${p.noHead ? ' pqz-nohead' : ''}${p.noFrame ? ' pqz-noframe' : ''}${p.showGaps ? ' pqz-showgaps' : ''}`,
    fontSize,
  };
}
