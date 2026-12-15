import type { CSSProperties } from 'react';

/**
 * Okrogel gumb za razpri / skrij, kot pri poglavjih učnega načrta: temno zelen s puščico,
 * zaključeno (`done`) svetlejše zeleno s kljukico.
 */
export default function RoundToggle({ open, done, size = 28 }: { open: boolean; done?: boolean; size?: number }) {
  return (
    <span style={{ width: `${size}px`, height: `${size}px`, borderRadius: '50%', flexShrink: 0, background: done ? 'var(--green-ok)' : 'var(--forest)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#fff', transition: 'background 0.3s' }}>
      {done ? (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2 6L5 9L10 3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ transition: 'transform 0.2s', transform: open ? 'rotate(90deg)' : 'none' }}>
          <path d="M5 3L9 7L5 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

/** Ozadje in barva naslova zaključene vrstice (kot obkljukano poglavje / podpoglavje). */
export const DONE_BG = '#f4fbf4';

/** Ročaj za povlek vrstice (kot pri poglavjih in podpoglavjih učnega načrta). */
export function GripIcon() {
  return (
    <svg width="10" height="14" viewBox="0 0 10 14" fill="none" style={{ flexShrink: 0 }}>
      <circle cx="3" cy="3" r="1.2" fill="currentColor" />
      <circle cx="7" cy="3" r="1.2" fill="currentColor" />
      <circle cx="3" cy="7" r="1.2" fill="currentColor" />
      <circle cx="7" cy="7" r="1.2" fill="currentColor" />
      <circle cx="3" cy="11" r="1.2" fill="currentColor" />
      <circle cx="7" cy="11" r="1.2" fill="currentColor" />
    </svg>
  );
}

/** Puščica naslova razdelka (kot »Cilji« / »Standardi znanja«). */
export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none"
      style={{ transition: 'transform 0.2s', transform: open ? 'rotate(90deg)' : 'none', flexShrink: 0 }}>
      <path d="M5 3L9 7L5 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Naslov razdelka pod vrstico (kot »Cilji« / »Standardi znanja« pri podpoglavju); `left` je odmik besedila. */
export const sectionHead = (open: boolean, left = 44): CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: '5px', width: '100%', background: 'none', border: 'none', padding: `6px 20px 6px ${left}px`, cursor: 'pointer',
  textAlign: 'left', fontFamily: 'var(--font-sans)', fontSize: '10px', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', color: open ? 'var(--forest)' : 'var(--muted)',
});
