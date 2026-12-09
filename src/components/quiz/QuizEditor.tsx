'use client';

import { offerUndo } from '@/lib/undoStore';
import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { openQuestionHtml, itemsFromQuiz, layoutSheet, hasSolutionText } from '@/lib/quiz/printSheet';
import SolutionsPage from './SolutionsPage';
import { variantBItems } from '@/lib/quiz/variantB';
import QuizPaper from '@/components/quiz/QuizPaper';
import DecimalInput from '@/components/DecimalInput';
import QuizHalvesPreview from '@/components/quiz/QuizHalvesPreview';
import QuestionTaskDrawer, { questionFromTask } from '@/components/quiz/QuestionTaskDrawer';
import { useAuth } from '@/hooks/useAuth';
import {
  useQuizLibrary, folderPath, cloneQuestion, QuizStorageFullError,
  newMcQuestion, newTrueFalseQuestion, newNumericQuestion, newOpenQuestion,
} from '@/hooks/useQuizLibrary';
import { questionProblems, parseNumber, NUMERIC_REL_TOLERANCE } from '@/lib/quiz/scoring';
import { downscaleImage } from '@/lib/quiz/image';
import { questionsLabel, pointsLabel, formatNumber, dateTimeLabel } from '@/lib/quiz/format';
import type { Quiz, Question, McQuestion, NumericQuestion, QuizFolder, ImgLayout } from '@/lib/quiz/types';
import StartSessionDialog from '@/components/quiz/StartSessionDialog';
import { PrintPanel } from '@/components/quiz/PrintQuizDialog';
import { usePrintPrefs, sheetPreview, clampFont, fontVar, DEFAULT_FONT } from '@/lib/quiz/printPrefs';
import { useMasterClasses } from '@/hooks/useMasterClasses';
import { useRoster } from '@/hooks/useRoster';
import { sortByLastName } from '@/lib/names';
import { scoringSignature } from '@/lib/quiz/sessionApi';
import { useTasks } from '@/hooks/useTasks';
import { Rich, TaskBadges } from '@/components/tasks/ui';
import type { Task } from '@/lib/tasks/types';
import TaskBank from '@/components/tasks/TaskBank';
import { useTaskSelection } from '@/hooks/useTaskSelection';
import { tasksToQuestions } from '@/lib/tasks/toQuiz';
import { questionToDraft, questionMatchesTask, quizTag } from '@/lib/tasks/fromQuestion';
import OptText from '@/components/OptText';

const LETTERS = 'ABCDEF';
const MAX_OPTIONS = 6;

const input: React.CSSProperties = {
  fontFamily: 'var(--font-sans)', fontSize: '14px', color: 'var(--ink)', background: 'var(--canvas)',
  border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', padding: '8px 10px', outline: 'none', boxSizing: 'border-box',
};
const btn = (primary = false): React.CSSProperties => ({
  fontFamily: 'var(--font-sans)', fontSize: '12px', fontWeight: primary ? 600 : 500,
  color: primary ? '#fff' : 'var(--forest)', background: primary ? 'var(--forest)' : 'transparent',
  border: primary ? 'none' : '1px solid var(--hairline)', borderRadius: 'var(--r-sm)',
  padding: '7px 12px', cursor: 'pointer', whiteSpace: 'nowrap',
});
const iconBtn: React.CSSProperties = {
  fontFamily: 'var(--font-sans)', fontSize: '13px', color: 'var(--muted)', background: 'transparent',
  border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', width: '30px', height: '30px', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
};
const label: React.CSSProperties = {
  fontFamily: 'var(--font-sans)', fontSize: '10px', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--muted)',
};

function flatFolders(folders: QuizFolder[], parentId: string | null = null, depth = 0): { f: QuizFolder; depth: number }[] {
  return folders.filter(f => f.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name, 'sl'))
    .flatMap(f => [{ f, depth }, ...flatFolders(folders, f.id, depth + 1)]);
}

/** Večvrstično polje; z `onImage` lahko vanj prilepiš (npr. posnetek zaslona) ali povlečeš sliko — postane slika vprašanja. */
function AutoTextarea({ value, onChange, placeholder, onImage }: { value: string; onChange: (v: string) => void; placeholder?: string; onImage?: (f: File) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; } }, [value]);
  const imageOf = (files: FileList | null | undefined) => Array.from(files ?? []).find(f => f.type.startsWith('image/'));
  return (
    <textarea ref={ref} value={value} rows={2} placeholder={placeholder}
      onChange={e => onChange(e.target.value)}
      onPaste={onImage ? e => { const img = imageOf(e.clipboardData.files); if (img) { e.preventDefault(); onImage(img); } } : undefined}
      onDrop={onImage ? e => { const img = imageOf(e.dataTransfer.files); if (img) { e.preventDefault(); onImage(img); } } : undefined}
      style={{ ...input, width: '100%', resize: 'none', lineHeight: 1.5, overflow: 'hidden', fontSize: '15px' }} />
  );
}

function QuestionCard({ q, index, total, onChange, onMove, onDuplicate, onDelete, onError, onDone }: {
  q: Question; index: number; total: number; onDone?: () => void;
  onChange: (q: Question) => void; onMove: (dir: -1 | 1) => void; onDuplicate: () => void; onDelete: () => void;
  onError: (msg: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const problems = questionProblems(q);

  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    try { onChange({ ...q, image: await downscaleImage(file) }); }
    catch (e) { onError(e instanceof Error ? e.message : 'Slike ni bilo mogoče naložiti.'); }
  };

  const setMc = (patch: Partial<McQuestion>) => onChange({ ...(q as McQuestion), ...patch });
  const setNum = (patch: Partial<NumericQuestion>) => onChange({ ...(q as NumericQuestion), ...patch });

  return (
    <div style={{ background: 'var(--canvas)', border: `1px solid ${problems.length ? '#ecd9a8' : 'var(--hairline)'}`, borderRadius: 'var(--r-md)', padding: '16px 18px' }}>
      {/* glava */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px', flexWrap: 'wrap' }}>
        <span style={{ fontFamily: 'var(--font-serif)', fontSize: '22px', color: 'var(--forest)', lineHeight: 1, minWidth: '26px' }}>{index + 1}</span>
        <span style={{ ...label, background: 'var(--cream, #f3efe6)', padding: '3px 8px', borderRadius: '4px' }}>
          {q.kind === 'numeric' ? 'Kratek odgovor (število)' : q.kind === 'open' ? 'Odprto (ročni pregled)' : 'ABCD'}
        </span>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontFamily: 'var(--font-sans)', fontSize: '12px', color: 'var(--muted)', marginLeft: '6px' }}>
          točke
          <DecimalInput value={q.points}
            onChange={n => onChange({ ...q, points: n ?? 0 })}
            style={{ ...input, width: '64px', padding: '4px 6px', fontSize: '13px' }} />
        </span>
        <span style={{ flex: 1 }} />
        {onDone && <button style={{ ...btn(true), padding: '5px 12px' }} onClick={onDone} title="Zapri urejanje (pogled kot v bazi nalog)">✓ Končano</button>}
        <button title="Premakni gor" style={{ ...iconBtn, opacity: index === 0 ? 0.35 : 1 }} disabled={index === 0} onClick={() => onMove(-1)}>↑</button>
        <button title="Premakni dol" style={{ ...iconBtn, opacity: index === total - 1 ? 0.35 : 1 }} disabled={index === total - 1} onClick={() => onMove(1)}>↓</button>
        <button title="Podvoji vprašanje" style={iconBtn} onClick={onDuplicate}>⧉</button>
        <button title="Izbriši vprašanje" style={{ ...iconBtn, color: '#c0392b' }} onClick={onDelete}>×</button>
      </div>

      {/* besedilo + slika */}
      <AutoTextarea value={q.prompt} onChange={v => onChange({ ...q, prompt: v })} placeholder="Besedilo vprašanja … (sliko, npr. posnetek zaslona, lahko prilepiš kar sem)"
        onImage={f => void pickImage(f)} />
      <div style={{ marginTop: '8px', display: 'flex', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
        {q.image ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={q.image} alt="" style={{ maxWidth: '320px', maxHeight: '220px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <button style={btn()} onClick={() => fileRef.current?.click()}>Zamenjaj sliko</button>
              <button style={{ ...btn(), color: '#c0392b' }} onClick={() => onChange({ ...q, image: undefined })}>Odstrani sliko</button>
            </div>
          </>
        ) : (
          <button style={btn()} onClick={() => fileRef.current?.click()}>+ Slika</button>
        )}
        <input ref={fileRef} type="file" accept="image/*" hidden
          onChange={e => { void pickImage(e.target.files?.[0]); e.target.value = ''; }} />
      </div>

      {/* odgovori */}
      {q.kind === 'mc' ? (
        <div style={{ marginTop: '14px' }}>
          <div style={{ ...label, marginBottom: '8px' }}>Možnosti — označi pravilno</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {q.options.map((o, oi) => {
              const isRight = q.correct === o.id;
              return (
                <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button title={isRight ? 'Pravilen odgovor' : 'Označi kot pravilen'} onClick={() => setMc({ correct: o.id })}
                    style={{ width: '32px', height: '32px', flexShrink: 0, borderRadius: '50%', cursor: 'pointer', fontFamily: 'var(--font-sans)', fontSize: '13px', fontWeight: 700,
                      border: `2px solid ${isRight ? 'var(--green-ok)' : 'var(--hairline)'}`,
                      background: isRight ? 'var(--green-ok)' : 'transparent', color: isRight ? '#fff' : 'var(--muted)' }}>
                    {isRight ? '✓' : LETTERS[oi]}
                  </button>
                  <input value={o.text} placeholder={`Možnost ${LETTERS[oi]}`}
                    onChange={e => setMc({ options: q.options.map(x => x.id === o.id ? { ...x, text: e.target.value } : x) })}
                    style={{ ...input, flex: 1, minWidth: 0, borderColor: isRight ? 'var(--green-ok)' : 'var(--hairline)' }} />
                  <label title="Ob mešanju ostane na tem mestu (npr. »nič od naštetega«)"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontFamily: 'var(--font-sans)', fontSize: '11px', color: o.keepPlace ? 'var(--forest)' : 'var(--muted)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    <input type="checkbox" checked={!!o.keepPlace}
                      onChange={e => setMc({ options: q.options.map(x => x.id === o.id ? { ...x, keepPlace: e.target.checked } : x) })} />
                    ohrani mesto
                  </label>
                  <button title="Odstrani možnost" style={{ ...iconBtn, opacity: q.options.length <= 2 ? 0.35 : 1 }} disabled={q.options.length <= 2}
                    onClick={() => setMc({ options: q.options.filter(x => x.id !== o.id), correct: q.correct === o.id ? null : q.correct })}>×</button>
                </div>
              );
            })}
          </div>
          {q.options.length < MAX_OPTIONS && (
            <button style={{ ...btn(), marginTop: '8px' }}
              onClick={() => setMc({ options: [...q.options, { id: crypto.randomUUID(), text: '' }] })}>+ Možnost</button>
          )}
        </div>
      ) : q.kind === 'open' ? (
        <div style={{ marginTop: '14px' }}>
          <div style={{ ...label, marginBottom: '6px' }}>Vzorčni odgovor / rešitev (vidiš le ti)</div>
          <AutoTextarea value={q.answer ?? ''} onChange={v => onChange({ ...q, answer: v })} placeholder="npr. A = F · s = 420 J" />
          <p style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', color: 'var(--muted)', margin: '6px 0 0' }}>
            Odprto vprašanje se ne točkuje samodejno — na natisnjenem listu dobi prostor za odgovor, na iPadu kratko okence.
          </p>
        </div>
      ) : (
        <div style={{ marginTop: '14px', display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={label}>Pravilna vrednost</span>
            <input value={q.correct} inputMode="decimal" placeholder="npr. 9,81"
              onChange={e => setNum({ correct: e.target.value })}
              style={{ ...input, width: '160px', borderColor: q.correct && parseNumber(q.correct) === null ? '#c0392b' : 'var(--hairline)' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={label}>Toleranca ±</span>
            <DecimalInput value={q.tolerance}
              onChange={n => setNum({ tolerance: n ?? 0 })}
              style={{ ...input, width: '120px' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={label}>Enota</span>
            <input value={q.unit ?? ''} placeholder="npr. J"
              onChange={e => setNum({ unit: e.target.value.trim() || undefined })}
              style={{ ...input, width: '90px' }} />
          </label>
          <p style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', color: 'var(--muted)', margin: 0, lineHeight: 1.5, flex: '1 1 220px' }}>
            {(() => {
              const v = parseNumber(q.correct);
              if (v === null) return 'Učenec vpiše število, z enoto ali brez; vejica in pika sta enakovredni.';
              const range = Math.max(q.tolerance, Math.abs(v) * NUMERIC_REL_TOLERANCE);
              return `Pravilno približno od ${formatNumber(v - range)} do ${formatNumber(v + range)}${q.unit ? ` ${q.unit}` : ''} (±${q.tolerance > Math.abs(v) * NUMERIC_REL_TOLERANCE ? 'toleranca' : '5 %'}; priznano tudi napačno zaokroževanje). Enota je lahko zapisana ali ne, s presledkom ali brez${q.unit ? `; z drugo predpono (npr. k${q.unit}) se pretvori` : ''}.`;
            })()}
          </p>
        </div>
      )}

      {problems.length > 0 && (
        <p style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', color: '#b7791f', margin: '12px 0 0' }}>⚠ {problems.join(' · ')}</p>
      )}
    </div>
  );
}

const badgeStyle = (bg: string, color = '#fff'): React.CSSProperties => ({
  fontFamily: 'var(--font-sans)', fontSize: '10px', fontWeight: 700, color, background: bg, borderRadius: '4px', padding: '2px 6px', whiteSpace: 'nowrap',
});

/** Vprašanje v enakem pogledu kot naloga v bazi nalog (oznake iz povezane naloge), z gumbi za urejanje. */
function QuestionView({ q, index, total, task, active, onEdit, onGenerate, onMove, onDuplicate, onDelete }: {
  q: Question; index: number; total: number; task?: Task;
  /** odprta v stranskem oknu */
  active?: boolean;
  onEdit: () => void; onGenerate: () => void; onMove: (dir: -1 | 1) => void; onDuplicate: () => void; onDelete: () => void;
}) {
  const problems = questionProblems(q);
  const small: React.CSSProperties = { ...btn(), padding: '3px 9px', fontSize: '11px' };
  return (
    <div style={{ border: `1px solid ${active ? '#6f9bd1' : problems.length ? '#ecd9a8' : 'var(--hairline)'}`, boxShadow: active ? '0 0 0 1px #6f9bd1' : undefined, borderRadius: 'var(--r-md)', background: active ? '#f3f8fe' : 'var(--canvas)', padding: '10px 12px', fontSize: '16px', color: 'var(--body)', lineHeight: 1.5, fontFamily: 'var(--font-sans)' }}>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
        <span style={{ color: 'var(--muted)', minWidth: '22px', fontVariantNumeric: 'tabular-nums' }}>{index + 1}.</span>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {q.kind === 'open' && q.html ? <Rich html={openQuestionHtml(q) ?? q.html} /> : <div style={{ whiteSpace: 'pre-wrap' }}>{q.prompt || <i style={{ color: 'var(--muted)' }}>(brez besedila)</i>}</div>}
          {q.image && !(q.kind === 'open' && q.html?.includes('<img')) && (/* slika je že v besedilu naloge */ /* eslint-disable-next-line @next/next/no-img-element */
            <img src={q.image} alt="" style={{ maxWidth: '280px', maxHeight: '180px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)' }} />)}
          {q.kind === 'mc' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {q.options.map((o, oi) => {
                const right = q.correct === o.id;
                return (
                  <div key={o.id} style={{ color: right ? 'var(--green-ok)' : undefined, fontWeight: right ? 600 : 400 }}>
                    <b style={{ fontWeight: 700 }}>{LETTERS[oi]})</b> <OptText text={o.text} />{right && ' ✓'}
                  </div>
                );
              })}
            </div>
          )}
          {q.kind === 'numeric' && (
            <div style={{ fontSize: '14px', color: 'var(--muted)' }}>Rešitev: {q.correct}{q.tolerance ? ` ± ${formatNumber(q.tolerance)}` : ''}</div>
          )}
          {q.kind === 'open' && q.answer && (
            <div style={{ fontSize: '14px', color: 'var(--muted)', whiteSpace: 'pre-wrap' }}>Rešitev: {q.answer}</div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
            {task ? <TaskBadges task={task} /> : (
              <span style={badgeStyle('transparent', 'var(--muted)')}>{q.kind === 'numeric' ? 'odprt odgovor (število) · kviz' : q.kind === 'open' ? 'odprt odgovor (ročni pregled)' : 'ABCD · kviz'}</span>
            )}
            <span style={badgeStyle('var(--surface)', 'var(--body)')}>{pointsLabel(q.points)}</span>
            {problems.length > 0 && <span style={{ fontSize: '11px', color: '#b7791f' }}>⚠ {problems.join(' · ')}</span>}
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flexShrink: 0 }}>
          <button onClick={onEdit} style={small}>✎ Uredi</button>
          <button onClick={onGenerate} style={small} title="Z umetno inteligenco (Claude) ustvari novo nalogo iz te: podobno, težjo, lažjo, drugačne oblike …">✨ Generiraj</button>
          <div style={{ display: 'flex', gap: '4px' }}>
            <button title="Premakni gor" disabled={index === 0} onClick={() => onMove(-1)} style={{ ...small, flex: 1, opacity: index === 0 ? 0.35 : 1 }}>↑</button>
            <button title="Premakni dol" disabled={index === total - 1} onClick={() => onMove(1)} style={{ ...small, flex: 1, opacity: index === total - 1 ? 0.35 : 1 }}>↓</button>
          </div>
          <button onClick={onDuplicate} style={small}>⧉ Podvoji</button>
          <button onClick={onDelete} style={{ ...small, color: '#c0392b', borderColor: '#e0b4ae' }}>× Odstrani</button>
        </div>
      </div>
    </div>
  );
}

/** Baza nalog čez cel zaslon: obkljukaš naloge in jih dodaš v kviz. Obstoječi izbor (za tisk) se med tem skrije in nato povrne. */
function BankPickerShell({ title, onAdd, onClose }: { title: string; onAdd: (tasks: Task[]) => void; onClose: () => void }) {
  const { selected, setMany } = useTaskSelection();
  const selRef = useRef<Set<string>>(selected);
  useEffect(() => { selRef.current = selected; });
  useEffect(() => {
    const stash = [...selRef.current];
    setMany(stash, false);
    return () => { setMany([...selRef.current], false); setMany(stash, true); };
  }, [setMany]);
  return <TaskBank picker={{ title, onAdd, onClose }} />;
}

export default function QuizEditor({ quizId }: { quizId: string }) {
  const { user, loading } = useAuth();
  const lib = useQuizLibrary();
  const { tasks, save: saveTask, loaded: tasksLoaded } = useTasks();
  const [wordBusy, setWordBusy] = useState(false);
  const [prefs, setPrefs] = usePrintPrefs();
  /** ogled verzije A ali B (ko je vklopljeno »Verziji A in B«) */
  const [abView, setAbView] = useState<'A' | 'B'>('A');
  const { classes } = useMasterClasses();
  const [pickedClass, setPickedClass] = useState(() => { try { return localStorage.getItem('kviz-tisk-razred') ?? ''; } catch { return ''; } });
  const printClassId = classes.some(c => c.id === pickedClass) ? pickedClass : classes[0]?.id ?? '';
  const { students: roster } = useRoster(printClassId || undefined);
  const printStudents = useMemo(() => sortByLastName(roster), [roster]);
  const taskById = useMemo(() => new Map(tasks.map(t => [t.id, t])), [tasks]);
  /** pogled: list A4 (privzeto) ali seznam vprašanj */
  const [view, setView] = useState<'a4' | 'list' | 'halves'>(() => { try { const v = localStorage.getItem('kviz-pogled'); return v === 'list' || v === 'halves' ? v : 'a4'; } catch { return 'a4'; } });
  const switchView = (v: 'a4' | 'list' | 'halves') => { setView(v); try { localStorage.setItem('kviz-pogled', v); } catch { /* ignore */ } };
  /** naloga, odprta v stranskem urejevalniku (id vprašanja ali '__new') */
  const [active, setActiveId] = useState<string | null>(null);
  /** stransko okno z urejevalnikom: ob zaprtju ostane vsebina (animacija), zato je odprtost ločena od izbrane naloge */
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** vsako odprtje = svež urejevalnik (tudi za isto nalogo) */
  const [openSeq, setOpenSeq] = useState(0);
  /** stransko okno v načinu »✨ Generiraj« */
  const [drawerGen, setDrawerGen] = useState(false);
  const setActive = (id: string | null, gen = false) => { if (id) { setActiveId(id); setDrawerGen(gen); setDrawerOpen(true); setOpenSeq(n => n + 1); } else setDrawerOpen(false); };
  /** vprašanja, posodobljena iz baze nalog ob odprtju kviza (z možnostjo razveljavitve) */
  const [bankSync, setBankSync] = useState<{ n: number; prev: Question[] } | null>(null);
  const synced = useRef(false);
  const [picking, setPicking] = useState(false);
  const [bankBusy, setBankBusy] = useState(false);
  /** vprašanja, ki so odprta za urejanje (ostala so v pogledu kot v bazi nalog) */
  const [editing, setEditing] = useState<Set<string>>(new Set());
  const toggleEditing = (id: string, on: boolean) => setEditing(prev => { const n = new Set(prev); if (on) n.add(id); else n.delete(id); return n; });
  const [draft, setDraft] = useState<Quiz | null>(null);
  const [status, setStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Quiz | null>(null);
  const draftRef = useRef<Quiz | null>(null);
  /** zadnje shranjeno točkovanje (za prenos sprememb v izvedbe) */
  const scoringRef = useRef<string | null>(null);
  const [scoringNote, setScoringNote] = useState<string | null>(null);
  useEffect(() => { draftRef.current = draft; });

  // naloži kviz enkrat (nadaljnje urejanje teče prek osnutka)
  useEffect(() => {
    if (!lib.loaded || draft) return;
    const q = lib.quizzes.find(x => x.id === quizId);
    if (q) {
      scoringRef.current = scoringSignature(q.questions);
      setDraft(q);
      // prazna (nova) vprašanja se odprejo za urejanje, ostala so v pogledu kot v bazi nalog
      setEditing(new Set(q.questions.filter(x => !x.prompt.trim() && !x.image).map(x => x.id)));
    }
  }, [lib.loaded, lib.quizzes, quizId, draft]);

  const { updateQuiz } = lib;
  const flush = useCallback(() => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const q = pending.current;
    if (!q) return;
    pending.current = null;
    try {
      updateQuiz(q.id, { title: q.title, folderId: q.folderId, questions: q.questions, sheet: q.sheet });
      setStatus('saved'); setError(null);
      // spremenjeno točkovanje (točke, pravilni odgovor, toleranca) → posodobi tudi vse izvedbe tega kviza
      const sig = scoringSignature(q.questions);
      if (scoringRef.current !== null && sig !== scoringRef.current) {
        // izvedbe se ne posodobijo same: učitelj novo točkovanje potrdi v Rezultatih posamezne izvedbe
        if (q.lastUsedAt) setScoringNote('Točkovanje je spremenjeno. Izvedbe tega kviza ga prevzamejo, ko v Rezultatih pri izvedbi potrdiš »↻ Posodobi točkovanje«.');
      }
      scoringRef.current = sig;
    } catch (e) {
      setStatus('error');
      setError(e instanceof QuizStorageFullError ? e.message : 'Shranjevanje ni uspelo.');
    }
  }, [updateQuiz]);

  // shrani pri zapustitvi strani
  useEffect(() => {
    const onUnload = () => flush();
    window.addEventListener('beforeunload', onUnload);
    return () => { window.removeEventListener('beforeunload', onUnload); flush(); };
  }, [flush]);

  // ob odprtju: naloge, ki so bile medtem spremenjene v bazi nalog, se posodobijo tudi v kvizu
  useEffect(() => {
    if (synced.current || !draft || !tasksLoaded) return;
    synced.current = true;
    const map = new Map(tasks.map(t => [t.id, t]));
    let n = 0;
    const questions = draft.questions.map(q => {
      const t = q.taskId ? map.get(q.taskId) : undefined;
      if (!t || questionMatchesTask(q, t)) return q;
      n++;
      return questionFromTask(t, q);
    });
    if (n) {
      // enkratna uskladitev z bazo nalog (zunanji vir), ko sta kviz in baza naložena
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBankSync({ n, prev: draft.questions });
      const next = { ...draft, questions };
      setDraft(next); pending.current = next; setStatus('saving');
      saveTimer.current = setTimeout(flush, 500);
    }
  }, [draft, tasksLoaded, tasks, flush]);

  const update = (next: Quiz) => {
    draftRef.current = next; // zaporedne spremembe (npr. vlečenje razmika) gradijo na zadnjem stanju
    setDraft(next);
    pending.current = next;
    setStatus('saving');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 500);
  };

  // ── nastavitve tiska v orodni vrstici (predogled v živo + gumb Natisni) ──
  const printItems = useMemo(() => (draft ? itemsFromQuiz(draft, taskById) : []), [draft, taskById]);
  /** verzija B: naloge zamenjane z različicami iz baze (ugnezdene naloge) */
  const printItemsB = useMemo(() => (draft && prefs.ab ? variantBItems(draft, printItems, tasks) : null), [draft, prefs.ab, printItems, tasks]);
  const pvSheet = { ...sheetPreview(prefs, draft?.sheet?.fontSize, abView), itemsB: printItemsB };

  if (loading || !lib.loaded) return null;

  if (!user) {
    return <div style={{ maxWidth: '900px', margin: '0 auto', padding: '32px' }}><p style={{ fontSize: '14px', color: 'var(--muted)' }}>Za urejanje kvizov se <Link href="/login" style={{ color: 'var(--forest)', fontWeight: 500 }}>prijavite</Link>.</p></div>;
  }
  if (!draft) {
    return <div style={{ maxWidth: '900px', margin: '0 auto', padding: '32px' }}><p style={{ fontSize: '14px', color: 'var(--muted)' }}>Kviz ne obstaja. <Link href="/kvizi" style={{ color: 'var(--forest)' }}>Nazaj na kvize</Link></p></div>;
  }

  const setQuestions = (questions: Question[]) => update({ ...draft, questions });
  const addQuestion = (q: Question) => { setQuestions([...draft.questions, q]); toggleEditing(q.id, true); };
  const replaceQ = (i: number, q: Question) => setQuestions(draft.questions.map((x, j) => j === i ? q : x));
  /** Spremeni eno vprašanje glede na najnovejše stanje kviza (varno tudi po asinhronem shranjevanju v bazo). */
  const patchQ = (id: string, patch: Partial<Question>) => {
    const d = draftRef.current;
    if (d) update({ ...d, questions: d.questions.map(x => (x.id === id ? ({ ...x, ...patch } as Question) : x)) });
  };

  /**
   * Konec urejanja vprašanja: ročno napisano vprašanje se doda v bazo nalog; urejeno vprašanje iz baze dobi kopijo,
   * ugnezdeno pod izvirno nalogo (kopija je od tedaj povezana z vprašanjem; nadaljnja urejanja jo posodabljajo).
   */
  const finishEditing = async (i: number) => {
    const q = draft.questions[i];
    toggleEditing(q.id, false);
    if ((!q.prompt.trim() && !q.image) || questionProblems(q).length || !tasksLoaded) return; // nedokončano vprašanje še ne gre v bazo
    const tag = quizTag(draft.id);
    const task = q.taskId ? taskById.get(q.taskId) : undefined;
    if (task && questionMatchesTask(q, task)) return;          // nespremenjeno
    setBankBusy(true);
    try {
      if (!task) {
        const saved = await saveTask(questionToDraft(q, { tag }));
        patchQ(q.id, { taskId: saved.id });
      } else if (task.tags.includes(tag)) {
        await saveTask({ ...questionToDraft(q, { base: task, parentId: task.parent_id, tag }), id: task.id });
      } else {
        const saved = await saveTask(questionToDraft(q, { base: task, parentId: task.parent_id ?? task.id, tag }));
        patchQ(q.id, { taskId: saved.id });
      }
    } catch (e) { setError(`V bazo nalog ni bilo mogoče shraniti: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setBankBusy(false); }
  };

  // ── list A4 ──
  const replaceQById = (id: string, nq: Question) => {
    const d = draftRef.current;
    if (d) update({ ...d, questions: d.questions.map(x => (x.id === id ? nq : x)) });
  };
  /** premik naloge na listu: znotraj iste skupine (izbirne zgoraj / ostale spodaj) */
  const moveOnSheet = (id: string, dir: -1 | 1) => {
    const d = draftRef.current;
    if (!d) return;
    const choice = new Set(itemsFromQuiz(d, taskById).filter(i => i.choice).map(i => i.id));
    const same = d.questions.filter(q => choice.has(q.id) === choice.has(id));
    const other = same[same.findIndex(q => q.id === id) + dir];
    if (!other) return;
    const qs = [...d.questions];
    const a = qs.findIndex(q => q.id === id), b = qs.findIndex(q => q.id === other.id);
    [qs[a], qs[b]] = [qs[b], qs[a]];
    update({ ...d, questions: qs });
  };
  const setSpacing = (id: string, kind: 'gap' | 'gapHalf' | 'space', mm: number | null) => {
    const d = draftRef.current;
    if (!d) return;
    const field = kind === 'gap' ? 'gapAfter' : kind === 'gapHalf' ? 'gapHalf' : 'space';
    update({ ...d, questions: d.questions.map(x => (x.id !== id ? x : ({ ...x, [field]: mm ?? undefined } as Question))) });
  };
  /** velikost / položaj slike v nalogi na listu (velja za oba pogleda in tisk) */
  const setImg = (id: string, index: number, layout: ImgLayout | null) => {
    const d = draftRef.current;
    if (!d) return;
    update({ ...d, questions: d.questions.map(x => {
      if (x.id !== id) return x;
      const imgs = [...(x.imgs ?? [])];
      imgs[index] = layout;
      return { ...x, imgs: imgs.some(Boolean) ? imgs : undefined } as Question;
    }) });
  };
  /** dvostolpična naloga na listu A4 */
  const setHalf = (id: string, half: boolean) => {
    const d = draftRef.current;
    if (d) update({ ...d, questions: d.questions.map(x => (x.id !== id ? x : ({ ...x, half: half || undefined } as Question))) });
  };
  const setFont = (pt: number) => {
    const d = draftRef.current;
    if (d) update({ ...d, sheet: { ...d.sheet, fontSize: clampFont(pt) === DEFAULT_FONT ? undefined : clampFont(pt) } });
  };
  const setHidePoints = (hide: boolean) => {
    const d = draftRef.current;
    if (d) update({ ...d, sheet: { ...d.sheet, hidePoints: hide || undefined } });
  };
  /** razmik med vsemi nalogami: vse dobijo enak razmik (prejšnji enotni ± 1 mm); posamezen razmik se potem lahko spet vleče */
  const stepGap = (halves: boolean, delta: number) => {
    const d = draftRef.current;
    if (!d) return;
    const cur = halves ? d.sheet?.gapHalfAll ?? 3.5 : d.sheet?.gapAll ?? 6;
    const mm = Math.max(0, Math.min(30, Math.round((cur + delta) * 2) / 2));
    const field = halves ? 'gapHalf' : 'gapAfter';
    update({ ...d, sheet: { ...d.sheet, ...(halves ? { gapHalfAll: mm } : { gapAll: mm }) }, questions: d.questions.map(x => ({ ...x, [field]: mm } as Question)) });
  };
  const openNewTask = () => { flush(); setActive('__new'); };
  const openBank = () => { flush(); setPicking(true); };
  const setColGap = (mm: number | null) => {
    const d = draftRef.current;
    if (d) update({ ...d, sheet: { ...d.sheet, colGap: mm ?? undefined } });
  };
  const deleteById = (id: string) => {
    const d = draftRef.current;
    const i = d ? d.questions.findIndex(q => q.id === id) : -1;
    if (!d || i < 0) return;
    if (confirm(`Odstranim vprašanje ${i + 1} iz kviza? (Naloga v bazi ostane.)`)) {
      const prev = d.questions;
      update({ ...d, questions: d.questions.filter(q => q.id !== id) }); if (drawerOpen && active === id) setActive(null);
      offerUndo(`Vprašanje ${i + 1} odstranjeno`, async () => { const cur = draftRef.current; if (cur) update({ ...cur, questions: prev }); });
    }
  };
  const duplicateById = (id: string) => {
    const d = draftRef.current;
    const i = d ? d.questions.findIndex(q => q.id === id) : -1;
    if (d && i >= 0) update({ ...d, questions: [...d.questions.slice(0, i + 1), cloneQuestion(d.questions[i]), ...d.questions.slice(i + 1)] });
  };
  const onTaskSaved = (saved: Task) => {
    const d = draftRef.current;
    if (!d) return;
    if (active === '__new') update({ ...d, questions: [...d.questions, questionFromTask(saved)] });
    else if (active) { const q = d.questions.find(x => x.id === active); if (q) replaceQById(active, questionFromTask(saved, q)); }
    setActive(null);
  };
  /** generirana naloga: dopolnjena zamenja vprašanje, nova se doda takoj za njim */
  const onGenerated = (saved: Task, mode: 'similar' | 'variant' | 'complete') => {
    const d = draftRef.current;
    const q = d && active ? d.questions.find(x => x.id === active) : undefined;
    if (d && q) {
      if (mode === 'complete') replaceQById(q.id, questionFromTask(saved, q));
      else { const i = d.questions.indexOf(q); update({ ...d, questions: [...d.questions.slice(0, i + 1), questionFromTask(saved), ...d.questions.slice(i + 1)] }); }
    }
    setActive(null);
  };
  /** Izvoz v Word (.docx): isti vrstni red in številke kot na listu A4. */
  const exportWord = async () => {
    const d = draftRef.current ?? draft;
    setWordBusy(true);
    try {
      const { buildQuizDocx } = await import('@/lib/quizDocx');
      const blob = await buildQuizDocx(d, taskById);
      const name = (d.title || 'Kviz').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Kviz';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `${name}.docx`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { alert(`Izvoz v Word ni uspel: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setWordBusy(false); }
  };
  /** številka naloge na listu (izbirne najprej) */
  const sheetNumber = (id: string) => {
    const items = itemsFromQuiz(draft, taskById);
    const order = [...items.filter(i => i.choice), ...items.filter(i => !i.choice)];
    return order.findIndex(i => i.id === id) + 1;
  };
  const activeQ = active && active !== '__new' ? draft.questions.find(q => q.id === active) ?? null : null;

  const addFromBank = (picked: Task[]) => {
    const { questions } = tasksToQuestions(picked);
    update({ ...draft, questions: [...draft.questions, ...questions] });
    setPicking(false);
  };

  const moveQ = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= draft.questions.length) return;
    const qs = [...draft.questions];
    [qs[i], qs[j]] = [qs[j], qs[i]];
    setQuestions(qs);
  };


  const incomplete = draft.questions.filter(q => questionProblems(q).length > 0).length;
  const maxPoints = draft.questions.reduce((s, q) => s + q.points, 0);
  const path = folderPath(lib.folders, draft.folderId);

  return (
    <div>
      <div style={{ background: 'var(--forest)', padding: '28px 32px 24px' }}>
        <div style={{ maxWidth: '1100px', margin: '0 auto', width: '100%' }}>
          <Link href="/kvizi" onClick={flush} style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', color: 'rgba(255,255,255,0.6)', textDecoration: 'none' }}>
            ← Kvizi{path.length ? ` / ${path.map(f => f.name).join(' / ')}` : ''}
          </Link>
          <input value={draft.title} placeholder="Naslov kviza"
            onChange={e => update({ ...draft, title: e.target.value })}
            style={{ display: 'block', width: '100%', marginTop: '10px', background: 'transparent', border: 'none', borderBottom: '1px solid rgba(255,255,255,0.25)', outline: 'none', color: '#fff', fontFamily: 'var(--font-serif)', fontSize: 'clamp(28px,4vw,42px)', fontWeight: 300, padding: '2px 0 6px' }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', marginTop: '12px', fontFamily: 'var(--font-sans)', fontSize: '12px', color: 'rgba(255,255,255,0.65)' }}>
            <span>{questionsLabel(draft.questions.length)} · {pointsLabel(maxPoints)} · ustvarjen {dateTimeLabel(draft.createdAt)}</span>
            {incomplete > 0 ? <span style={{ color: '#f6d48a' }}>⚠ nedokončano: {incomplete}</span> : <span style={{ color: '#bfe3c0' }}>✓ pripravljen</span>}
            <span style={{ flex: 1 }} />
            <select value={draft.folderId ?? ''} onChange={e => update({ ...draft, folderId: e.target.value || null })}
              style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', background: 'rgba(255,255,255,0.08)', color: '#fff', border: '1px solid rgba(255,255,255,0.25)', borderRadius: 'var(--r-sm)', padding: '4px 6px' }}>
              <option value="" style={{ color: '#222' }}>📁 Vsi kvizi (koren)</option>
              {flatFolders(lib.folders).map(({ f, depth }) => <option key={f.id} value={f.id} style={{ color: '#222' }}>{'  '.repeat(depth)}📁 {f.name}</option>)}
            </select>
            <span style={{ color: status === 'error' ? '#f5b7b1' : 'rgba(255,255,255,0.5)' }}>
              {status === 'saving' ? 'Shranjujem …' : status === 'error' ? 'Ni shranjeno' : 'Shranjeno ✓'}
            </span>
            {draft.lastUsedAt && (
              <Link href={`/kvizi/${draft.id}/zgodovina`} title="Pretekle seje in primerjava med razredi"
                style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', fontWeight: 500, color: 'rgba(255,255,255,0.75)', background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.25)', borderRadius: 'var(--r-sm)', padding: '6px 12px', textDecoration: 'none' }}>
                Zgodovina
              </Link>
            )}
            <button disabled={incomplete > 0 || draft.questions.length === 0}
              title={incomplete > 0 ? 'Najprej dokončaj vsa vprašanja' : 'Zaženi sejo z razredom'}
              onClick={() => { flush(); setStarting(true); }}
              style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', fontWeight: 600, background: '#fff', color: 'var(--forest)', border: 'none', borderRadius: 'var(--r-sm)', padding: '6px 12px', cursor: incomplete > 0 ? 'not-allowed' : 'pointer', opacity: incomplete > 0 ? 0.5 : 1 }}>
              ▶ Zaženi
            </button>
          </div>
        </div>
      </div>

      <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '24px 32px 80px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px', fontFamily: 'var(--font-sans)' }}>
          <div style={{ display: 'inline-flex', border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', overflow: 'hidden' }}>
            {([['a4', '📄 List A4'], ['halves', '▤ Dva testa na en A4'], ['list', '☰ Seznam vprašanj']] as const).map(([v, l]) => (
              <button key={v} onClick={() => { switchView(v); setActive(null); }}
                style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', fontWeight: view === v ? 600 : 500, padding: '6px 12px', border: 'none', cursor: 'pointer',
                  background: view === v ? 'var(--forest)' : 'transparent', color: view === v ? '#fff' : 'var(--forest)' }}>{l}</button>
            ))}
          </div>
          {view === 'list' && <button onClick={() => void exportWord()} disabled={wordBusy || draft.questions.length === 0}
            title="Prenese kviz kot Wordov dokument (.docx), ki ga lahko urejaš: naloge, možnosti, prostor za odgovor in na koncu rešitve"
            style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', fontWeight: 500, padding: '6px 12px', borderRadius: 'var(--r-sm)', cursor: 'pointer', whiteSpace: 'nowrap',
              border: '1px solid var(--hairline)', background: 'transparent', color: 'var(--forest)', opacity: wordBusy ? 0.6 : 1 }}>
            {wordBusy ? '… pripravljam' : '⬇ Izvozi v Word'}
          </button>}
          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>
            {view === 'a4' ? 'Kot natisnjen list: klik na nalogo jo odpre, črtkane ločilne črte povlečeš za razmik.'
              : view === 'halves' ? 'Kot natisnjena dva testa na en list A4 (zgoraj in spodaj): klik na nalogo jo odpre, črtkane ločilne črte povlečeš za razmik.'
              : 'Vprašanja za kviz v živo (tablice) in podrobne nastavitve.'}
          </span>
        </div>
        {view !== 'list' && (() => {
          const chk = (on: boolean, set: (v: boolean) => void, text: string, title: string, disabled = false) => (
            <label title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: disabled ? 'var(--muted)' : 'var(--ink)', cursor: disabled ? 'default' : 'pointer', whiteSpace: 'nowrap', opacity: disabled ? 0.55 : 1 }}>
              <input type="checkbox" checked={on} disabled={disabled} onChange={e => set(e.target.checked)} />{text}
            </label>
          );
          const fs = draft.sheet?.fontSize ?? DEFAULT_FONT;
          const needClass = prefs.perStudent || (prefs.scanShared && !prefs.noFrame);
          const canShuffleQ = prefs.perStudent || prefs.ab;
          const small: React.CSSProperties = { fontFamily: 'var(--font-sans)', fontSize: '12px', padding: '4px 8px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)', background: 'var(--canvas)', color: 'var(--ink)' };
          const row: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 14px' };
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', margin: '-4px 0 14px', padding: '10px 12px', border: '1px solid var(--hairline)', borderRadius: 'var(--r-md)', background: 'var(--surface)', fontFamily: 'var(--font-sans)' }}>
              <div style={row}>
                <b style={{ fontSize: '12px', color: 'var(--forest)' }}>Nastavitve lista</b>
                <select value={prefs.perStudent ? 'u' : 'x'} onChange={e => setPrefs({ perStudent: e.target.value === 'u' })} style={small}
                  title="Enak list za vse (črta za ime) ali za vsakega učenca svoj list (ime, QR koda, skener)">
                  <option value="x">Enak list za vse</option>
                  <option value="u">Za vsakega učenca svoj test</option>
                </select>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }} title="Velikost pisave nalog na listu (velja tudi za tisk in Word)">
                  <button onClick={() => setFont(fs - 0.5)} disabled={fs <= 7} style={{ ...small, cursor: 'pointer', fontWeight: 600, padding: '3px 8px' }}>A−</button>
                  <span style={{ fontSize: '12px', minWidth: '38px', textAlign: 'center', color: 'var(--ink)' }}>{String(fs).replace('.', ',')} pt</span>
                  <button onClick={() => setFont(fs + 0.5)} disabled={fs >= 16} style={{ ...small, cursor: 'pointer', fontWeight: 600, padding: '3px 8px', fontSize: '14px' }}>A+</button>
                </span>
                {(() => {
                  const hv = view === 'halves';
                  const g = hv ? draft.sheet?.gapHalfAll : draft.sheet?.gapAll;
                  return (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }} title="Razmik med nalogami: vse naloge dobijo enak razmik (posamezen razmik lahko nato povlečeš s črtkano črto)">
                      <span style={{ fontSize: '12px', color: 'var(--muted)' }}>Razmik</span>
                      <button onClick={() => stepGap(hv, -1)} disabled={g === 0} style={{ ...small, cursor: 'pointer', fontWeight: 600, padding: '3px 8px' }}>−</button>
                      <span style={{ fontSize: '12px', minWidth: '52px', textAlign: 'center', color: 'var(--ink)' }}>{g == null ? 'privzeto' : `${String(g).replace('.', ',')} mm`}</span>
                      <button onClick={() => stepGap(hv, 1)} disabled={g === 30} style={{ ...small, cursor: 'pointer', fontWeight: 600, padding: '3px 8px' }}>+</button>
                    </span>
                  );
                })()}
                <span style={{ flex: 1 }} />
                <button style={btn(true)} onClick={openNewTask} title="Odpre urejevalnik naloge (kot v bazi nalog); naloga se shrani v bazo in doda v kviz">+ Nova naloga</button>
                <button style={{ ...btn(), borderColor: 'var(--forest)', fontWeight: 600 }} onClick={openBank}
                  title="Odpre bazo nalog: obkljukaš eno ali več nalog in jih dodaš v kviz">+ Iz baze nalog</button>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}>
                  <PrintPanel compact items={printItems} itemsB={printItemsB} title={draft.title} quizId={draft.id} colGap={draft.sheet?.colGap} fontSize={draft.sheet?.fontSize}
                    halvesFixed={view === 'halves'} cls={classes.find(c => c.id === printClassId)} students={printStudents} onCancel={() => {}} />
                </div>
              </div>
              <div style={row}>
                {chk(prefs.perStudent ? !prefs.noFrame : prefs.scanShared && !prefs.noFrame, v => setPrefs({ scanShared: v }), 'Omogoči skeniranje',
                  prefs.noFrame ? 'Brez okvirja z odgovori lista ni mogoče skenirati' : prefs.perStudent ? 'Listi za vsakega učenca imajo vedno QR kodo za skeniranje' : 'Na list se doda QR koda; pri skeniranju izbereš, kateri učenec je pisal ta list',
                  prefs.perStudent || prefs.noFrame)}
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', opacity: needClass ? 1 : 0.5 }}>
                  <span style={{ fontSize: '12px', color: 'var(--muted)' }}>za razred</span>
                  <select value={printClassId} disabled={!needClass} onChange={e => { setPickedClass(e.target.value); try { localStorage.setItem('kviz-tisk-razred', e.target.value); } catch { /* ignore */ } }}
                    style={{ ...small, cursor: needClass ? 'pointer' : 'default' }}
                    title={!needClass ? 'Razred izbereš, ko je vklopljeno skeniranje ali list za vsakega učenca' : prefs.perStudent ? 'Razred: za vsakega učenca se natisne svoj list' : 'Razred, iz katerega izbereš učenca pri skeniranju'}>
                    {classes.length === 0 && <option value="">— ni razredov —</option>}
                    {classes.map(c => <option key={c.id} value={c.id}>{c.name}{c.school ? ` · ${c.school}` : ''}</option>)}
                  </select>
                  <span style={{ fontSize: '12px', minWidth: '96px', color: needClass && !printStudents.length ? '#b7791f' : 'var(--muted)' }}>{printStudents.length ? `${printStudents.length} učencev` : 'razred nima učencev'}</span>
                </span>
                {chk(prefs.shuffleQ && canShuffleQ, v => setPrefs({ shuffleQ: v }), 'Premešaj vprašanja', canShuffleQ ? 'Vrstni red vprašanj se premeša (po učencih oz. po verzijah A / B). Predogled kaže en primer.' : 'Pri enakem listu za vse se vprašanja ne mešajo (le pri listih po učencih ali verzijah A / B)', !canShuffleQ)}
                {chk(prefs.shuffleO, v => setPrefs({ shuffleO: v }), 'Premešaj odgovore', 'Vrstni red možnosti pri izbirnih nalogah (ne pri da / ne). Predogled kaže en primer.')}
                {chk(prefs.ab, v => setPrefs({ ab: v }), 'Verziji A in B', 'Dva različno premešana testa; oznaka verzije je ob naslovu')}
                <span style={{ display: 'inline-flex', border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', overflow: 'hidden', opacity: prefs.ab ? 1 : 0.45 }} title={prefs.ab ? 'Katero verzijo prikaže predogled' : 'Vklopi »Verziji A in B«'}>
                  {(['A', 'B'] as const).map(v => <button key={v} disabled={!prefs.ab} onClick={() => setAbView(v)} style={{ fontSize: '12px', fontWeight: 600, padding: '3px 9px', border: 'none', cursor: prefs.ab ? 'pointer' : 'default', background: prefs.ab && abView === v ? 'var(--forest)' : 'transparent', color: prefs.ab && abView === v ? '#fff' : 'var(--forest)' }}>{v}</button>)}
                </span>
                {chk(!prefs.noHead, v => setPrefs({ noHead: !v }), 'Glava', 'Vrstica z razredom, naslovom, datumom in imenom')}
                {chk(!prefs.noFrame, v => setPrefs({ noFrame: !v }), 'Okvir z odgovori', 'Okvir s krogci in QR kodo — brez njega lista ni mogoče skenirati')}
                <label title="Okvirčki za točke ob nalogah; brez njih dobijo naloge več prostora" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--ink)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                  <input type="checkbox" checked={!draft.sheet?.hidePoints} onChange={e => setHidePoints(!e.target.checked)} />Točke ob nalogah
                </label>
                {chk(prefs.showGaps, v => setPrefs({ showGaps: v }), 'Ločilne črte', 'Črtkane črte na vrhu nalog (z vlečenjem spremeniš razmik) so stalno vidne; sicer se pokažejo, ko greš z miško čeznje. Ne natisnejo se.')}
                {chk(prefs.withSolutions, v => setPrefs({ withSolutions: v }), 'Stran z rešitvami', 'Na koncu natisa stran s pravilnimi odgovori in rešitvami (za učitelja)')}
              </div>
            </div>
          );
        })()}
        {bankSync && (
          <p style={{ fontFamily: 'var(--font-sans)', fontSize: '13px', color: '#2c4a6e', background: '#e9f1fb', border: '1px solid #c8d6e8', borderRadius: 'var(--r-sm)', padding: '8px 12px', margin: '0 0 14px', display: 'flex', gap: '10px', alignItems: 'center' }}>
            <span style={{ flex: 1 }}>Iz baze nalog posodobljeno: {questionsLabel(bankSync.n)} (naloge so bile medtem spremenjene v bazi).</span>
            <button style={btn()} onClick={() => { const d = draftRef.current; if (d) update({ ...d, questions: bankSync.prev }); setBankSync(null); }}>Razveljavi</button>
            <button style={{ ...iconBtn, width: '24px', height: '24px' }} title="Zapri" onClick={() => setBankSync(null)}>×</button>
          </p>
        )}
        {error && <p style={{ fontFamily: 'var(--font-sans)', fontSize: '13px', color: '#c0392b', margin: '0 0 14px' }}>{error}</p>}
        {scoringNote && <p style={{ fontFamily: 'var(--font-sans)', fontSize: '13px', color: '#8a5a00', background: '#fdf6e3', border: '1px solid #ecd9a8', borderRadius: 'var(--r-sm)', padding: '8px 12px', margin: '0 0 14px' }}>{scoringNote}</p>}

        {view === 'list' && <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px', padding: '14px', border: '1px dashed var(--hairline)', borderRadius: 'var(--r-md)', alignItems: 'center' }}>
          <span style={{ ...label, marginRight: '4px' }}>Dodaj vprašanje</span>
            <>
              <button style={btn(true)} onClick={() => addQuestion(newMcQuestion())}>+ ABCD</button>
              <button style={btn()} onClick={() => addQuestion(newTrueFalseQuestion())}>+ Da / ne</button>
              <button style={btn()} onClick={() => addQuestion(newNumericQuestion())}>+ Kratek odgovor (število)</button>
              <button style={btn()} onClick={() => addQuestion(newOpenQuestion())}>+ Odprto</button>
            </>
          <button style={{ ...btn(), borderColor: 'var(--forest)', fontWeight: 600 }} onClick={() => { flush(); setPicking(true); }}
            title="Odpre bazo nalog: obkljukaš eno ali več nalog in jih dodaš v kviz">+ Iz baze nalog</button>
          <span style={{ flex: 1 }} />
        </div>}


        {view === 'a4' && (
          <div style={{ overflowX: 'auto', margin: '0 -32px', padding: '4px 0 8px' }}>
            <QuizPaper quiz={draft} tasksById={taskById} activeId={drawerOpen ? active : null}
              onOpen={id => { flush(); setActive(id); }} onMove={moveOnSheet} onDuplicate={duplicateById} onDelete={deleteById}
              onSpacing={setSpacing} onColGap={setColGap} onImg={setImg} onHalf={setHalf} preview={pvSheet} />
          </div>
        )}
        {view === 'halves' && <QuizHalvesPreview quiz={draft} tasksById={taskById} activeId={drawerOpen ? active : null} onOpen={id => { flush(); setActive(id); }}
          onSpacing={(id, kind, mm) => setSpacing(id, kind === 'gap' ? 'gapHalf' : 'space', mm)} onImg={setImg} onHalf={setHalf} preview={pvSheet} />}
        {view !== 'list' && prefs.withSolutions && printItems.some(hasSolutionText) && (() => {
          const pv = pvSheet;
          const solItems = abView === 'B' && printItemsB ? printItemsB : printItems;
          const layout = prefs.ab ? layoutSheet(solItems, pv.seed, { questions: pv.questions, options: pv.options }) : undefined;
          return (
            <div style={{ overflowX: 'auto', margin: '16px -32px 0', padding: '4px 0 8px' }}>
              <div className="pqz-preview" style={{ width: 'fit-content', margin: '0 auto', ...fontVar(draft.sheet?.fontSize) }}>
                <SolutionsPage items={solItems} title={draft.title} layout={layout} variant={prefs.ab ? abView : undefined} />
              </div>
            </div>
          );
        })()}
        {view === 'list' && <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {draft.questions.map((q, i) => {
            const dup = () => setQuestions([...draft.questions.slice(0, i + 1), cloneQuestion(q), ...draft.questions.slice(i + 1)]);
            const del = () => {
              if (!confirm(`Odstranim vprašanje ${i + 1} iz kviza? (Naloga v bazi ostane.)`)) return;
              const prev = draft.questions;
              setQuestions(draft.questions.filter((_, j) => j !== i));
              offerUndo(`Vprašanje ${i + 1} odstranjeno`, async () => { const cur = draftRef.current; if (cur) update({ ...cur, questions: prev }); });
            };
            return editing.has(q.id) ? (
              <QuestionCard key={q.id} q={q} index={i} total={draft.questions.length}
                onChange={nq => replaceQ(i, nq)} onMove={dir => moveQ(i, dir)} onDuplicate={dup} onDelete={del}
                onError={msg => setError(msg)} onDone={() => void finishEditing(i)} />
            ) : (
              <QuestionView key={q.id} q={q} index={i} total={draft.questions.length} task={q.taskId ? taskById.get(q.taskId) : undefined}
                active={drawerOpen && active === q.id}
                onEdit={() => { flush(); setActive(q.id); }} onGenerate={() => { flush(); setActive(q.id, true); }} onMove={dir => moveQ(i, dir)} onDuplicate={dup} onDelete={del} />
            );
          })}
        </div>}
      </div>
      {starting && <StartSessionDialog quiz={draft} onClose={() => setStarting(false)} />}
      {picking && <BankPickerShell title={draft.title} onAdd={addFromBank} onClose={() => setPicking(false)} />}
      {active && (
        <QuestionTaskDrawer open={drawerOpen} editorKey={`${active}-${openSeq}`} question={activeQ}
          number={activeQ ? (view === 'list' ? draft.questions.indexOf(activeQ) + 1 : sheetNumber(activeQ.id)) : null}
          generate={drawerGen} onGenerated={onGenerated}
          task={activeQ?.taskId ? taskById.get(activeQ.taskId) : undefined} quizId={draft.id}
          save={saveTask} onSaved={onTaskSaved} onClose={() => setActive(null)} />
      )}
      {bankBusy && <div style={{ position: 'fixed', right: '16px', bottom: '16px', background: 'var(--forest)', color: '#fff', fontFamily: 'var(--font-sans)', fontSize: '12px', padding: '8px 12px', borderRadius: 'var(--r-sm)' }}>Shranjujem v bazo nalog …</div>}
    </div>
  );
}
