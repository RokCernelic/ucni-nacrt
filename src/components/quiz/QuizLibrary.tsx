'use client';

import RoundToggle, { DONE_BG, GripIcon, ChevronIcon, sectionHead } from '@/components/RoundToggle';
import { offerUndo, snapshotStorage } from '@/lib/undoStore';
import { useState, useRef, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import ActiveSessions from '@/components/quiz/ActiveSessions';
import { useQuizLibrary, QuizStorageFullError } from '@/hooks/useQuizLibrary';
import { questionProblems } from '@/lib/quiz/scoring';
import { deleteEmptySessionsOfQuiz, loadQuizRunStatus } from '@/lib/quiz/sessionApi';
import { questionsLabel, pointsLabel, dateTimeLabel } from '@/lib/quiz/format';
import QuizStats from '@/components/quiz/QuizStats';
import StartSessionDialog from '@/components/quiz/StartSessionDialog';
import type { Quiz, QuizFolder } from '@/lib/quiz/types';

const OPEN_KEY = 'kvizi-odprte-mape'; // localStorage (le ta naprava): katere mape so razprte

const RESULTS_KEY = 'kvizi-odprti-rezultati'; // localStorage: pri katerih kvizih so razprti rezultati

const btn = (primary = false): React.CSSProperties => ({
  fontFamily: 'var(--font-sans)', fontSize: '12px', fontWeight: primary ? 600 : 500,
  color: primary ? '#fff' : 'var(--forest)', background: primary ? 'var(--forest)' : 'transparent',
  border: primary ? 'none' : '1px solid var(--hairline)', borderRadius: 'var(--r-sm)',
  padding: '7px 14px', cursor: 'pointer', whiteSpace: 'nowrap',
});
const smallBtn: React.CSSProperties = {
  fontFamily: 'var(--font-sans)', fontSize: '11px', fontWeight: 500, color: 'var(--muted)',
  background: 'transparent', border: 'none', padding: '4px 6px', cursor: 'pointer',
};

function FolderIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.3l2 2.2h8.7A1.5 1.5 0 0 1 21 8.7v9.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
    </svg>
  );
}

/** Vse mape kot seznam z zamikom (za izbirnik »Premakni v«). */
function flatFolders(folders: QuizFolder[], parentId: string | null = null, depth = 0): { f: QuizFolder; depth: number }[] {
  return folders
    .filter(f => f.parentId === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, 'sl'))
    .flatMap(f => [{ f, depth }, ...flatFolders(folders, f.id, depth + 1)]);
}

export default function QuizLibrary() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const lib = useQuizLibrary();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  // izvedbe po kvizih: mapa je zelena (zaključena), ko so vsi njeni kvizi izvedeni in vse izvedbe zaključene
  const [runs, setRuns] = useState<Map<string, { runs: number; open: boolean }> | null>(null);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    const load = () => loadQuizRunStatus().then(m => { if (alive) setRuns(m); }).catch(() => {});
    void load();
    const onVis = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; document.removeEventListener('visibilitychange', onVis); };
  }, [user]);
  const [draggingQuiz, setDraggingQuiz] = useState<string | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null); // '' pomeni koren
  const dragQuizId = useRef<string | null>(null);

  // razprte mape (drevo kot v učnem načrtu): zapomnjeno na tej napravi
  const [openFolders, setOpenFolders] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')); } catch { return new Set(); }
  });
  const toggleFolder = (id: string, on?: boolean) => setOpenFolders(prev => {
    const n = new Set(prev);
    if (on ?? !n.has(id)) n.add(id); else n.delete(id);
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...n])); } catch { /* ignore */ }
    return n;
  });

  const [openResults, setOpenResults] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(RESULTS_KEY) ?? '[]')); } catch { return new Set(); }
  });
  const toggleResults = (id: string) => setOpenResults(prev => {
    const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id);
    try { localStorage.setItem(RESULTS_KEY, JSON.stringify([...n])); } catch { /* ignore */ }
    return n;
  });
  // vrnitev s podrobnih rezultatov (/kvizi#kviz-…): pomakni se na kviz, iz katerega so bili odprti
  const ready = !loading && lib.loaded;
  useEffect(() => {
    if (ready && location.hash.startsWith('#kviz-')) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'center' });
  }, [ready]);

  // ime kviza: klik odpre kviz (s kratkim zamikom, da ga dvoklik lahko prekliče), dvoklik ga preimenuje
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopClick = () => { if (clickTimer.current) clearTimeout(clickTimer.current); clickTimer.current = null; };
  useEffect(() => stopClick, []);
  const titleClick = (e: React.MouseEvent, id: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.detail === 0) return; // nov zavihek ali tipkovnica: običajna povezava
    e.preventDefault();
    stopClick();
    if (e.detail === 1) clickTimer.current = setTimeout(() => router.push(`/kvizi/${id}`), 280);
  };
  const titleDoubleClick = (e: React.MouseEvent, id: string) => { e.preventDefault(); stopClick(); setRenaming(id); };

  const guard = (fn: () => void) => {
    try { setError(null); fn(); }
    catch (e) { setError(e instanceof QuizStorageFullError ? e.message : 'Shranjevanje ni uspelo.'); }
  };

  // Povleci-in-spusti kviz na mapo (podmapo v seznamu ali mapo v poti zgoraj), da ga premakneš vanjo.
  // Ciljna mapa potuje prek data-folder-id (''=koren), ne prek zaprtja, da ostanejo ročniki stabilni.
  const onFolderDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (!dragQuizId.current) return;
    e.preventDefault();
    setDragOverFolder(e.currentTarget.dataset.folderId ?? '');
  };
  const onFolderDragLeave = (e: React.DragEvent<HTMLElement>) => {
    const id = e.currentTarget.dataset.folderId ?? '';
    setDragOverFolder(prev => (prev === id ? null : prev));
  };
  const onFolderDrop = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    const folderId = e.currentTarget.dataset.folderId || null; // '' (koren) -> null
    const id = dragQuizId.current;
    dragQuizId.current = null; setDraggingQuiz(null); setDragOverFolder(null);
    if (id) guard(() => lib.updateQuiz(id, { folderId }));
  };
  if (loading || !lib.loaded) return null;

  // po datumu nastanka, najnovejši zgoraj
  const sortQuizzes = (list: Quiz[]) => [...list].sort((a, b) => b.createdAt - a.createdAt);
  const quizzesIn = (folderId: string | null) => sortQuizzes(lib.quizzes.filter(q => q.folderId === folderId));
  const foldersIn = (parentId: string | null) => lib.folders.filter(f => f.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name, 'sl'));
  const allFolders = flatFolders(lib.folders);
  /** vsi kvizi v mapi, tudi v podmapah */
  const allQuizzesIn = (folderId: string): Quiz[] => [...lib.quizzes.filter(q => q.folderId === folderId), ...lib.folders.filter(f => f.parentId === folderId).flatMap(f => allQuizzesIn(f.id))];
  const countIn = (folderId: string): number => {
    const direct = lib.quizzes.filter(q => q.folderId === folderId).length;
    return direct + lib.folders.filter(f => f.parentId === folderId).reduce((n, f) => n + countIn(f.id), 0);
  };

  /** Levi odmik vrstice: vsebina podmape je zamaknjena, sicer so vrstice poravnane kot v učnem načrtu. */
  const indent = (depth: number) => 20 + depth * 24;

  const renderQuiz = (q: Quiz, depth = 0) => {
    const run = runs?.get(q.id);
    const done = !!run && run.runs > 0 && !run.open; // izveden in vse izvedbe zaključene
    const showResults = openResults.has(q.id);
    const incomplete = q.questions.filter(x => questionProblems(x).length > 0).length;
                  const maxPoints = q.questions.reduce((s, x) => s + x.points, 0);
                  const meta = (
                        <div style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', color: 'var(--muted)', marginTop: '2px' }}>
                          {questionsLabel(q.questions.length)} · {pointsLabel(maxPoints)} · ustvarjen {dateTimeLabel(q.createdAt)}{q.updatedAt - q.createdAt > 60000 && ` · spremenjen ${dateTimeLabel(q.updatedAt)}`}
                          {' · '}
                          {incomplete > 0
                            ? <span style={{ color: '#b7791f' }}>⚠ nedokončano: {incomplete}</span>
                            : <span style={{ color: 'var(--green-ok)' }}>✓ pripravljen</span>}
                        </div>
                  );
                  return (
                    <div key={q.id} id={`kviz-${q.id}`} style={{ borderBottom: '1px solid var(--hairline)', background: done ? DONE_BG : 'var(--canvas)', transition: 'background 0.2s' }}>
                    <div
                      draggable={renaming !== q.id}
                      onDragStart={e => { dragQuizId.current = q.id; setDraggingQuiz(q.id); e.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnd={() => { dragQuizId.current = null; setDraggingQuiz(null); setDragOverFolder(null); }}
                      title="Povleci na mapo (zgoraj ali v seznamu), da premakneš kviz vanjo"
                      style={{ padding: `11px 20px 11px ${indent(depth)}px`, display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', cursor: 'grab', opacity: draggingQuiz === q.id ? 0.4 : 1 }}>
                      <span style={{ color: 'var(--muted)', flexShrink: 0, alignSelf: 'flex-start', marginTop: '3px' }}><GripIcon /></span>
                      {renaming === q.id ? (
                        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                          <input autoFocus defaultValue={q.title} aria-label="Ime kviza" onFocus={e => e.currentTarget.select()}
                            onBlur={e => { const t = e.currentTarget.value.trim(); if (t && t !== q.title) guard(() => lib.updateQuiz(q.id, { title: t })); setRenaming(null); }}
                            onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.value = q.title; if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur(); }}
                            style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'var(--font-sans)', fontSize: '13px', fontWeight: 500, color: 'var(--ink)', background: '#fff', border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', padding: '4px 6px' }} />
                          {meta}
                        </div>
                      ) : (
                      <Link href={`/kvizi/${q.id}`} draggable={false} style={{ flex: '1 1 200px', minWidth: 0, textDecoration: 'none' }}>
                        <div title="Klik: odpri · dvoklik: preimenuj" onClick={e => titleClick(e, q.id)} onDoubleClick={e => titleDoubleClick(e, q.id)} style={{ fontFamily: 'var(--font-sans)', fontSize: '13px', fontWeight: 500, color: done ? 'var(--green-ok)' : 'var(--ink)' }}>{q.title || 'Brez naslova'}</div>
                        {meta}
                      </Link>
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', flexShrink: 0, maxWidth: '100%' }}>
                        <select value={q.folderId ?? ''} title="Premakni v mapo"
                          onChange={e => guard(() => lib.updateQuiz(q.id, { folderId: e.target.value || null }))}
                          style={{ fontFamily: 'var(--font-sans)', fontSize: '12px', color: 'var(--ink)', border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', padding: '5px 4px', background: 'var(--canvas)', width: '112px' }}>
                          <option value="">📁 Vsi kvizi (koren)</option>
                          {allFolders.map(({ f, depth }) => <option key={f.id} value={f.id}>{'  '.repeat(depth)}📁 {f.name}</option>)}
                        </select>
                        <button style={{ ...btn(), padding: '7px 10px', opacity: incomplete > 0 ? 0.5 : 1 }} disabled={incomplete > 0} title={incomplete > 0 ? 'Najprej dokončaj vsa vprašanja' : 'Zaženi kot projekcijo z razredom ali natisni'}
                          onClick={() => setStarting(q.id)}>Zaženi</button>
                        <Link href={`/kvizi/${q.id}`} style={{ ...btn(), padding: '7px 10px', textDecoration: 'none' }}>Uredi</Link>
                        <button onClick={() => toggleResults(q.id)} aria-expanded={showResults} style={{ ...btn(), padding: '7px 10px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                          title={showResults ? 'Skrij rezultate' : 'Pokaži rezultate izvedb tega kviza'}><ChevronIcon open={showResults} /> Rezultati</button>
                        <button style={{ ...btn(), padding: '7px 10px' }} onClick={() => guard(() => lib.duplicateQuiz(q.id))}>Podvoji</button>
                        <button style={{ ...btn(), padding: '7px 10px', color: '#c0392b', borderColor: '#e0b4ae' }}
                          onClick={() => {
                            if (!confirm(`Izbrišem kviz »${q.title}«? Izvedbe brez rezultatov se izbrišejo, rezultati izvedb, pri katerih so učenci sodelovali, pa ostanejo v Rezultatih.`)) return;
                            const undo = snapshotStorage(['ucni-nacrt-quizzes', 'ucni-nacrt-quiz-folders']);
                            guard(() => lib.deleteQuiz(q.id));
                            // prazne izvedbe se izbrišejo šele, ko mine čas za razveljavitev
                            let undone = false;
                            const t = setTimeout(() => { if (!undone) void deleteEmptySessionsOfQuiz(q.id).catch(() => { /* statistika ostane, kviz je izbrisan */ }); }, 10000);
                            offerUndo(`Kviz »${q.title}« izbrisan`, async () => { undone = true; clearTimeout(t); await undo(); });
                          }}>Izbriši</button>
                      </div>
                    </div>
                    {showResults && (
                      <div style={{ borderTop: '1px solid var(--hairline)' }}>
                        <button onClick={() => toggleResults(q.id)} style={sectionHead(true, indent(depth) + 24)} title="Skrij rezultate"><ChevronIcon open /> Rezultati</button>
                        <div style={{ padding: `0 20px 6px ${indent(depth) + 24}px`, background: '#fafaf8' }}>
                          <Suspense fallback={null}><QuizStats embedQuiz={q.id} /></Suspense>
                        </div>
                      </div>
                    )}
                    </div>
                  );
  };

  const renderFolder = (f: QuizFolder, depth: number): React.ReactNode => {
    const isOpen = openFolders.has(f.id);
    const inside = allQuizzesIn(f.id);
    const done = !!runs && inside.length > 0 && inside.every(q => { const r = runs.get(q.id); return !!r && r.runs > 0 && !r.open; });
    const subs = foldersIn(f.id), qs = quizzesIn(f.id);
    return (
      <div key={f.id} style={isOpen ? undefined : { borderBottom: '1px solid var(--hairline)' }}>
        <div data-folder-id={f.id} onDragOver={onFolderDragOver} onDragLeave={onFolderDragLeave} onDrop={onFolderDrop}
          onClick={() => { if (renaming !== f.id) toggleFolder(f.id); }}
          style={{ display: 'flex', alignItems: 'center', gap: '14px', padding: `16px 20px 16px ${indent(depth)}px`, cursor: 'pointer', fontFamily: 'var(--font-sans)',
            background: dragOverFolder === f.id ? '#e9f2ea' : done ? DONE_BG : 'transparent', transition: 'background 0.2s' }}
          title={done ? 'Vsi kvizi v mapi so izvedeni in vse izvedbe zaključene' : undefined}>
          <RoundToggle open={isOpen} done={done} />
          <span style={{ color: done ? 'var(--green-ok)' : 'var(--forest)', display: 'flex' }}><FolderIcon /></span>
          {renaming === f.id ? (
            <input autoFocus defaultValue={f.name} onClick={e => e.stopPropagation()}
              onFocus={e => e.currentTarget.select()}
              onBlur={e => { lib.renameFolder(f.id, e.currentTarget.value.trim() || f.name); setRenaming(null); }}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null); }}
              style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-sans)', fontSize: '14px', border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', padding: '4px 6px' }} />
          ) : (
            <span style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-serif)', fontSize: '20px', fontWeight: 400, letterSpacing: '0.01em', color: done ? 'var(--green-ok)' : 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {f.name} <span style={{ fontFamily: 'var(--font-sans)', fontWeight: 400, fontSize: '13px', color: 'var(--muted)' }}>· {countIn(f.id)}</span>
            </span>
          )}
          <span onClick={e => e.stopPropagation()} style={{ display: 'flex', gap: '2px' }}>
            <button title="Preimenuj" style={smallBtn} onClick={() => setRenaming(f.id)}>✎</button>
            <button title="Izbriši mapo (vsebina gre v nadrejeno mapo)" style={smallBtn}
              onClick={() => {
                if (!confirm(`Izbrišem mapo »${f.name}«? Kvizi in podmape se premaknejo eno raven višje.`)) return;
                const undo = snapshotStorage(['ucni-nacrt-quizzes', 'ucni-nacrt-quiz-folders']);
                guard(() => lib.deleteFolder(f.id));
                offerUndo(`Mapa »${f.name}« izbrisana`, undo);
              }}>×</button>
          </span>
        </div>
        {isOpen && (
          <div style={{ borderTop: '1px solid var(--hairline)' }}>
            {subs.map(sf => renderFolder(sf, depth + 1))}
            {qs.map(q => renderQuiz(q, depth))}
            {!subs.length && !qs.length && <p style={{ fontSize: '12px', color: 'var(--muted)', margin: 0, padding: `11px 20px 11px ${indent(depth)}px`, borderBottom: '1px solid var(--hairline)', fontFamily: 'var(--font-sans)' }}>Mapa je prazna. Kviz premakneš vanjo s povlekom ali z izbirnikom pri kvizu.</p>}
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <div style={{ background: 'var(--forest)', padding: '32px 32px 28px' }}>
        <div style={{ maxWidth: '1100px', margin: '0 auto', width: '100%' }}>
          <p style={{ fontFamily: 'var(--font-sans)', fontSize: '10px', fontWeight: 600, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.4)', margin: '0 0 6px' }}>
            Knjižnica
          </p>
          <h1 style={{ fontFamily: 'var(--font-serif)', fontSize: 'clamp(32px,4vw,48px)', fontWeight: 300, color: '#fff', lineHeight: 1 }}>Kvizi</h1>
        </div>
      </div>

      <div style={{ width: '100%', maxWidth: '1100px', margin: '0 auto', padding: '28px 32px 64px' }}>
        {!user ? (
          <p style={{ fontSize: '14px', color: 'var(--muted)' }}>
            Za kvize se <Link href="/login" style={{ color: 'var(--forest)', fontWeight: 500 }}>prijavite</Link>.
          </p>
        ) : (
          <>
            <ActiveSessions />

            {/* pot + orodja */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '18px' }}>
              <span style={{ flex: '1 1 auto' }} />
              <button style={btn()} onClick={() => guard(() => { const id = lib.createFolder('Nova mapa', null); setRenaming(id); })}>+ Nova mapa</button>
              <button style={btn(true)} onClick={() => guard(() => { const id = lib.createQuiz(null); router.push(`/kvizi/${id}`); })}>+ Nov kviz</button>
              <Link href="/kvizi/skener" style={{ ...btn(), textDecoration: 'none' }} title="Telefon kot skener natisnjenih kvizov (okvir z odgovori)">📷 Skener</Link>
            </div>

            {error && <p style={{ fontSize: '13px', color: '#c0392b', marginBottom: '12px' }}>{error}</p>}

            {/* drevo: mape (razpri / skrij) s podmapami in kvizi, nato kvizi brez mape */}
            <div style={lib.quizzes.length || lib.folders.length ? { border: '1px solid var(--hairline)', borderBottom: 'none', borderRadius: 'var(--r-md)', background: 'var(--canvas)', overflow: 'hidden' } : undefined}>
              {foldersIn(null).map(f => renderFolder(f, 0))}
              {foldersIn(null).length > 0 && quizzesIn(null).length > 0 && (
                <div data-folder-id="" onDragOver={onFolderDragOver} onDragLeave={onFolderDragLeave} onDrop={onFolderDrop}
                  style={{ fontFamily: 'var(--font-sans)', fontSize: '10px', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: dragOverFolder === '' ? '#fff' : 'var(--muted)',
                    background: dragOverFolder === '' ? 'var(--forest)' : 'var(--cream)', borderBottom: '1px solid var(--hairline)', padding: '8px 20px' }}>
                  Brez mape
                </div>
              )}
              {quizzesIn(null).map(q => renderQuiz(q))}
              {!lib.quizzes.length && !lib.folders.length && (
                <p style={{ fontSize: '13px', color: 'var(--muted)' }}>Tu še ni kvizov. Ustvari prvega z gumbom »+ Nov kviz«.</p>
              )}
            </div>
          </>
        )}
      </div>
      {starting && lib.quizzes.find(x => x.id === starting) && (
        <StartSessionDialog quiz={lib.quizzes.find(x => x.id === starting)!} onClose={() => setStarting(null)} />
      )}
    </div>
  );
}
