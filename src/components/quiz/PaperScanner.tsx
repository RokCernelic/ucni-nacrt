'use client';

import { joinChoiceIds, parseNumber, matchValue, parseMatch, matchPoints } from '@/lib/quiz/scoring';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { joinChannel, joinStatsChannel, setManualPoints, loadExcluded } from '@/lib/quiz/sessionApi';
import { loadPaperSession, savePaperAnswers, isPaperOpen, paperScannedAt, loadStudentAnswers, assignPaperSheet, type PaperSession } from '@/lib/quiz/paperSession';
import { frameGeometry, parseToken, type FrameGeometry, type SheetLayout, type LayoutItem, paperLayout, SHARED_SHEET } from '@/lib/quiz/printSheet';
import { toGray, locate, readLocated, project, type SheetReading } from '@/lib/quiz/omr';

type Item = LayoutItem & { correct: string[]; points: number };
interface Loaded { session: PaperSession; students: { student_id: string; name: string; submitted_at: string | null }[]; channel: ReturnType<typeof joinChannel> }
type Pupil = { student_id: string; name: string; submitted_at: string | null };
interface Hit {
  sessionId: string; studentId: string; name: string;
  /** QR koda lista: id učenca ali »-x« / »-a« / »-b« pri skupnem listu (učenca izbere učitelj) */
  sheetKey: string;
  /** skupni list: oznaka lista in učenci razreda za izbiro */
  shared?: { label: string; pupils: Pupil[] };
  layout: SheetLayout<Item>; geom: FrameGeometry; reading: SheetReading;
  /** izbrani krogci po vprašanjih (indeksi), po potrebi popravljeni ročno */
  chosen: number[][];
  /** naloge, ki jih skener ne prebere: točke vpiše učitelj (n = številka na listu tega učenca) */
  manual: { id: string; n: number; prompt: string; points: number }[];
  /** povezovanje s krogci: prva celica okvirja (za izbirnimi), pravilne črke tega lista in točke naloge */
  matches: { id: string; n: number; start: number; key: string[]; points: number }[];
  /** vpisane točke (besedilo polja); `loaded` = prej shranjene vrednosti so naložene */
  manualVals: Record<string, string>;
  manualSaved: Record<string, string> | null;
  /** naloge, izvzete iz točkovanja (ne štejejo v točke) */
  excluded: string[];
}

const sig = (h: { studentId: string; reading: SheetReading }) => `${h.studentId}|${h.reading.cells.map(c => c.chosen.join(',')).join(';')}`;

/** Telefon kot skener natisnjenih kvizov: kamera → okvir z odgovori → točke → shrani k učencu (skupna statistika). */
export default function PaperScanner() {
  const { user, loading } = useAuth();
  const statsCh = useRef<ReturnType<typeof joinStatsChannel> | null>(null);
  useEffect(() => {
    if (!user) return;
    const ch = joinStatsChannel(user.id, () => {});
    statsCh.current = ch;
    return () => { ch.close(); statsCh.current = null; };
  }, [user]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const work = useRef<HTMLCanvasElement | null>(null);
  const sessions = useRef(new Map<string, Promise<Loaded>>());
  const lastSig = useRef<{ s: string; n: number }>({ s: '', n: 0 });
  /** od kdaj berem list tega učenca: ob negotovem branju (rumeno) skener še nekaj časa poskuša dobiti zanesljivo sliko */
  const firstSeen = useRef<{ id: string; t: number }>({ id: '', t: 0 });
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('Usmeri kamero v okvir z odgovori (vsi štirje črni kvadratki in QR koda).');
  const [hit, setHit] = useState<Hit | null>(null);
  const [saved, setSaved] = useState<Record<string, number>>({});
  /** ali je bil ta list že shranjen (tudi z druge naprave z istim računom) — čas zadnje shranitve */
  const [scannedAt, setScannedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // rezultati ležeče (zasukani za 90° v desno), ko je zaslon pokončen — telefon med skeniranjem drži ležeče
  const [landscape, setLandscapeState] = useState(true);
  const [portraitScreen, setPortraitScreen] = useState(true);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- branje nastavitve in usmerjenosti zaslona ob prvem izrisu
    try { if (localStorage.getItem('skener-lezece') === '0') setLandscapeState(false); } catch { /* ignore */ }
    const mq = window.matchMedia('(orientation: portrait)');
    const on = () => setPortraitScreen(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const setLandscape = (v: boolean) => { setLandscapeState(v); try { localStorage.setItem('skener-lezece', v ? '1' : '0'); } catch { /* ignore */ } };
  const paused = useRef(false);
  useEffect(() => { paused.current = !!hit; }, [hit]);

  /** Ali je seja še odprta (učitelj je ni ročno končal)? Rezultat velja nekaj sekund, da ne preverjamo ob vsaki sličici. */
  const openCache = useRef(new Map<string, { t: number; open: boolean }>());
  const sessionOpen = useCallback(async (id: string, fresh = false) => {
    const c = openCache.current.get(id);
    if (!fresh && c && Date.now() - c.t < 4000) return c.open;
    const open = await isPaperOpen(id);
    openCache.current.set(id, { t: Date.now(), open });
    return open;
  }, []);

  const getSession = useCallback((id: string) => {
    let p = sessions.current.get(id);
    if (!p) {
      p = loadPaperSession(id).then(r => ({ ...r, channel: joinChannel(r.session.code, () => {}) }));
      p.catch(() => sessions.current.delete(id));
      sessions.current.set(id, p);
    }
    return p;
  }, []);

  useEffect(() => () => { void Promise.all([...sessions.current.values()]).then(all => all.forEach(s => s.channel.close())).catch(() => {}); }, []);

  const start = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      const v = videoRef.current!;
      v.srcObject = stream;
      await v.play();
      setRunning(true);
    } catch (e) {
      setError(`Kamere ni bilo mogoče vklopiti: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => () => {
    const s = videoRef.current?.srcObject as MediaStream | null;
    s?.getTracks().forEach(t => t.stop());
  }, []);

  // kamera se vklopi takoj ob odprtju skenerja (gumb ostane za ponovni vklop / če brskalnik zavrne)
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!user || autoStarted.current) return;
    const t = setTimeout(() => { autoStarted.current = true; void start(); }, 0);
    return () => clearTimeout(t);
  }, [user]);

  const stopCamera = () => {
    const s = videoRef.current?.srcObject as MediaStream | null;
    s?.getTracks().forEach(t => t.stop());
    if (videoRef.current) videoRef.current.srcObject = null;
    setRunning(false);
  };

  // med skeniranjem skrij glavo aplikacije (meni, ura) — več prostora za sliko
  useEffect(() => {
    if (!running) return;
    const root = document.documentElement;
    root.classList.add('scanner-full');
    return () => root.classList.remove('scanner-full');
  }, [running]);

  // zanka branja okvirja (nekajkrat na sekundo; slika kamere je prikazana neodvisno kot video)
  useEffect(() => {
    if (!running) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stop) return;
      const v = videoRef.current;
      if (v && v.videoWidth && !paused.current) {
        const scale = Math.min(1, 1600 / Math.max(v.videoWidth, v.videoHeight));
        const w = Math.round(v.videoWidth * scale), h = Math.round(v.videoHeight * scale);
        const c = (work.current ??= document.createElement('canvas'));
        c.width = w; c.height = h;
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(v, 0, 0, w, h);
        const img = ctx.getImageData(0, 0, w, h);
        const g = toGray(img.data, w, h);
        const loc = locate(img.data, w, h, g);
        let drawn: { reading: SheetReading; geom: FrameGeometry } | null = null;
        if (!loc) setStatus('Iščem okvir … (vsi štirje črni kvadratki morajo biti v sliki)');
        else {
          const tok = parseToken(loc.token);
          if (!tok) setStatus('To ni QR koda natisnjenega kviza.');
          else {
            try {
              const s = await getSession(tok.sessionId);
              const paper = s.session.paper;
              // skupni list (enak za vse ali verzija A / B): učenca izbere učitelj po branju
              const sharedKey = tok.studentId.startsWith(SHARED_SHEET);
              const sv = sharedKey ? paper?.variants?.[tok.studentId] : undefined;
              const st = sharedKey ? (paper ? { student_id: '', name: sv && sv !== 'X' ? `List ${sv}` : 'Skupni list' } : undefined) : s.students.find(x => x.student_id === tok.studentId);
              if (!paper || !st) setStatus('List ne pripada nobeni od tvojih sej.');
              else if (!(await sessionOpen(tok.sessionId))) setStatus('Ta seja je končana — skeniranje ni več mogoče.');
              else {
                const layout = paperLayout(paper, tok.studentId);
                const geom = frameGeometry(layout, true);
                const reading = readLocated(g, geom, loc);
                if (!reading) setStatus('Okvir ni dovolj jasen — približaj ali poravnaj list.');
                else {
                  drawn = { reading, geom };
                  const sg = sig({ studentId: tok.studentId, reading });
                  lastSig.current = lastSig.current.s === sg ? { s: sg, n: lastSig.current.n + 1 } : { s: sg, n: 1 };
                  if (firstSeen.current.id !== tok.studentId) firstSeen.current = { id: tok.studentId, t: Date.now() };
                  const unsure = reading.cells.some(c => c.uncertain);
                  // negotovo branje: še do ~3 s poskušaj (drug kot, manj odseva); šele nato pokaži, kar je prebrano
                  const waitMore = unsure && Date.now() - firstSeen.current.t < 3000;
                  setStatus(waitMore ? `${st.name}: nekateri krogci niso jasni — drži telefon pri miru, berem znova …` : `${st.name}: berem …`);
                  if (lastSig.current.n >= 2 && !waitMore) {
                    firstSeen.current = { id: '', t: 0 };
                    const nOf = new Map([...layout.choice, ...layout.free].map(c => [c.item.id, c.n]));
                    const isB = paper.variants?.[tok.studentId] === 'B';
                    const matches = layout.free.flatMap(c => {
                      const start = geom.cells.findIndex(x => x.match?.id === c.item.id);
                      const points = s.session.quiz.questions.find(q => q.id === c.item.id)?.points ?? c.item.points;
                      return c.item.match && start >= 0 ? [{ id: c.item.id, n: c.n, start, points, key: (isB && paper.textB?.[c.item.id]?.key) || c.item.match.key }] : [];
                    });
                    const manual = s.session.quiz.questions.filter(q => q.kind === 'open' && q.manual && !matches.some(m => m.id === q.id))
                      .map(q => ({ id: q.id, n: nOf.get(q.id) ?? 0, prompt: q.prompt, points: q.points })).sort((a, b) => a.n - b.n);
                    setHit({ sessionId: tok.sessionId, studentId: sharedKey ? '' : tok.studentId, name: sharedKey ? '' : st.name, sheetKey: tok.studentId,
                      ...(sharedKey ? { shared: { label: st.name, pupils: s.students.filter(x => !x.student_id.startsWith('__')) } } : {}),
                      layout, geom, reading, chosen: reading.cells.map(c => c.chosen), matches, manual, manualVals: {}, manualSaved: null, excluded: s.session.quiz.excluded ?? [] });
                    void loadExcluded(tok.sessionId).then(ex => setHit(h => (h && h.sessionId === tok.sessionId ? { ...h, excluded: ex } : h))).catch(() => {});
                    setScannedAt(null);
                    try { navigator.vibrate?.(60); } catch { /* ignore */ }
                    if (!sharedKey && manual.length) void loadStudentAnswers(tok.sessionId, tok.studentId).then(prev => {
                      const saved = Object.fromEntries(manual.filter(m => prev[m.id] != null).map(m => [m.id, String(prev[m.id]).replace('.', ',')]));
                      setHit(h => (h && h.studentId === tok.studentId && h.sessionId === tok.sessionId ? { ...h, manualSaved: saved, manualVals: { ...saved, ...h.manualVals } } : h));
                    }).catch(() => {});
                    if (!sharedKey) void paperScannedAt(tok.sessionId, tok.studentId).then(setScannedAt).catch(() => {});
                  }
                }
              }
            } catch (e) { setStatus(`Seje ni bilo mogoče naložiti: ${e instanceof Error ? e.message : String(e)}`); }
          }
        }
        // prikaz: oznake čez živo sliko (sama slika je video, zato teče gladko)
        const view = viewRef.current;
        if (view) {
          if (view.width !== w || view.height !== h) { view.width = w; view.height = h; }
          const vc = view.getContext('2d')!;
          vc.clearRect(0, 0, w, h);
          if (drawn) {
            const { reading, geom } = drawn;
            vc.lineWidth = Math.max(2, w / 500);
            geom.cells.forEach((cell, i) => cell.bubbles.forEach((b, k) => {
              const [x, y] = project(reading.H, b.cx, b.cy);
              const [x2] = project(reading.H, b.cx + geom.bub / 2, b.cy);
              const on = reading.cells[i].chosen.includes(k);
              const unsure = !on && reading.cells[i].uncertain;
              if (!on && !unsure) return;
              vc.strokeStyle = on ? '#16a34a' : '#f59e0b';
              vc.beginPath(); vc.arc(x, y, Math.abs(x2 - x) + 3, 0, Math.PI * 2); vc.stroke();
            }));
            vc.fillStyle = '#16a34a';
            reading.marks.forEach(([x, y]) => { vc.fillRect(x - 5, y - 5, 10, 10); });
          }
        }
      }
      timer = setTimeout(() => void tick(), 120);
    };
    void tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [running, getSession, sessionOpen]);

  // točkovanje prebranega lista
  const score = hit ? hit.layout.choice.map((c, i) => {
    const ids = hit.chosen[i].map(k => c.options[k]?.id).filter(Boolean) as string[];
    const correct = c.item.correct;
    const ok = correct.length > 0 && ids.length === correct.length && ids.every(id => correct.includes(id));
    return { excluded: hit.excluded.includes(c.item.id), n: c.n, letters: hit.chosen[i].map(k => c.options[k]?.letter).join(''), right: c.options.filter(o => correct.includes(o.id)).map(o => o.letter).join(''), ok, points: c.item.points, uncertain: hit.reading.cells[i].uncertain, nOpts: c.options.length, multi: !!c.item.multi };
  }) : [];
  // povezovanje: označene črke po vrsticah → točke naloge (−0,5 za vsako napako)
  const matchOf = (m: Hit['matches'][number]) => {
    const marks = m.key.map((_, r) => { const ch = hit!.chosen[m.start + r] ?? []; return ch.length > 1 ? 'X' : ch.length ? 'ABCDEFGHIJKL'[ch[0]] : ''; });
    const value = matchValue(marks, m.key);
    return { marks, value, gained: matchPoints(m.points, parseMatch(value)!), excluded: hit!.excluded.includes(m.id) };
  };
  const matched = hit ? hit.matches.map(m => ({ ...m, ...matchOf(m) })) : [];
  /** vse vrstice s krogci (izbirne, nato povezovanje) v vrstnem redu okvirja na listu */
  const bubbleRows = [
    ...score.map(r => ({ ...r, key: String(r.n) })),
    ...matched.flatMap(m => m.key.map((k, r) => ({ key: `${m.n}.${r + 1}`, excluded: m.excluded, right: k, ok: m.marks[r] === k, uncertain: hit!.reading.cells[m.start + r].uncertain, nOpts: hit!.geom.cells[m.start + r].bubbles.length, multi: false }))),
  ];
  const manualOf = (m: { id: string; points: number }) => {
    const raw = hit?.manualVals[m.id]?.trim();
    if (!raw) return null;
    const n = parseNumber(raw);
    return n === null || n < 0 || n > m.points ? NaN : n;
  };
  const manualBad = hit ? hit.manual.filter(m => Number.isNaN(manualOf(m))) : [];
  // izvzete naloge (v rezultatih »Izvzemi iz točkovanja«) ne štejejo
  const manualIn = hit ? hit.manual.filter(m => !hit.excluded.includes(m.id)) : [];
  const got = score.reduce((s, r) => s + (r.ok && !r.excluded ? r.points : 0), 0) + manualIn.reduce((s, m) => s + (manualOf(m) || 0), 0) + matched.reduce((s, m) => s + (m.excluded ? 0 : m.gained), 0);
  const max = score.reduce((s, r) => s + (r.excluded ? 0 : r.points), 0) + manualIn.reduce((s, m) => s + m.points, 0) + matched.reduce((s, m) => s + (m.excluded ? 0 : m.points), 0);

  const toggle = (qi: number, k: number) => setHit(h => {
    if (!h) return h;
    const multi = !!h.layout.choice[qi]?.item.multi;
    const cur = h.chosen[qi];
    const next = cur.includes(k) ? cur.filter(x => x !== k) : multi ? [...cur, k].sort() : [k];
    return { ...h, chosen: h.chosen.map((c, i) => (i === qi ? next : c)) };
  });

  /** Skupni list: izbira učenca (naloži njegove prej vpisane točke in čas zadnjega skeniranja). */
  const pickStudent = (id: string) => {
    const h0 = hit;
    if (!h0?.shared) return;
    const p = h0.shared.pupils.find(x => x.student_id === id);
    setHit(h => (h ? { ...h, studentId: id, name: p?.name ?? '', manualVals: {}, manualSaved: null } : h));
    setScannedAt(null); setError(null);
    if (!id) return;
    void paperScannedAt(h0.sessionId, id).then(setScannedAt).catch(() => {});
    if (h0.manual.length) void loadStudentAnswers(h0.sessionId, id).then(prev => {
      const sv = Object.fromEntries(h0.manual.filter(m => prev[m.id] != null).map(m => [m.id, String(prev[m.id]).replace('.', ',')]));
      setHit(h => (h && h.studentId === id ? { ...h, manualSaved: sv, manualVals: { ...sv, ...h.manualVals } } : h));
    }).catch(() => {});
  };

  const save = async () => {
    if (!hit) return;
    if (!hit.studentId) { setError('Izberi učenca, ki je pisal ta list.'); return; }
    if (manualBad.length) { setError(`Točke pri nalogi ${manualBad.map(m => m.n).join(', ')} niso veljavne (od 0 do največ točk naloge).`); return; }
    setBusy(true); setError(null);
    try {
      if (!(await sessionOpen(hit.sessionId, true))) {
        setError('Ta seja je bila medtem končana — rezultat ni shranjen.');
        setHit(null); lastSig.current = { s: '', n: 0 };
        return;
      }
      const s = await getSession(hit.sessionId);
      // skupni list: učenec dobi verzijo in vrstni red tega lista (za rezultate in njegovo stran z rezultatom)
      if (hit.shared) s.session.paper = await assignPaperSheet(hit.sessionId, hit.studentId, hit.sheetKey);
      const scored = new Set((s.session.quiz.questions ?? []).map(q => q.id));
      const answers = hit.layout.choice.flatMap((c, i) => {
        if (!scored.has(c.item.id)) return [];
        const ids = hit.chosen[i].map(k => c.options[k]?.id).filter(Boolean) as string[];
        if (!ids.length) return [];
        return [{ questionId: c.item.id, value: c.item.multi ? joinChoiceIds(ids) : ids.length === 1 ? ids[0] : 'X' }];
      });
      for (const m of matched) if (scored.has(m.id)) answers.push({ questionId: m.id, value: m.value });
      // ročno vpisane točke (prazno = ne spreminjaj; izbrisano polje = pobriši prej shranjene točke)
      for (const m of hit.manual) { const v = manualOf(m); if (v !== null && !Number.isNaN(v)) answers.push({ questionId: m.id, value: String(v) }); }
      const keep = hit.manual.filter(m => manualOf(m) === null).map(m => m.id);
      await savePaperAnswers(hit.sessionId, hit.studentId, answers, keep);
      for (const m of hit.manual) if (manualOf(m) === null && hit.manualSaved?.[m.id]) await setManualPoints(hit.sessionId, hit.studentId, m.id, null);
      s.channel.send('answers');
      statsCh.current?.send('answers');
      setSaved(m => ({ ...m, [hit.studentId]: got }));
      setStatus(`✓ Shranjeno: ${hit.name} (${got}/${max}). Naslednji list …`);
      lastSig.current = { s: '', n: 0 };
      setHit(null);
    } catch (e) {
      setError(`Shranjevanje ni uspelo: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  if (loading) return null;
  if (!user) return <p style={{ padding: '40px 20px', textAlign: 'center', fontFamily: 'var(--font-sans)' }}>Za skeniranje se <Link href="/login" style={{ color: 'var(--forest)' }}>prijavi</Link> z istim računom kot na računalniku.</p>;

  const btnS = (primary = false): React.CSSProperties => ({ fontFamily: 'var(--font-sans)', fontSize: '15px', fontWeight: 600, padding: '12px 18px', borderRadius: '10px', border: primary ? 'none' : '1px solid var(--hairline)', background: primary ? 'var(--forest)' : 'var(--canvas)', color: primary ? '#fff' : 'var(--ink)', cursor: 'pointer' });

  return (
    <div style={{ maxWidth: '760px', margin: '0 auto', padding: '12px', fontFamily: 'var(--font-sans)' }}>
      {!running && <h1 style={{ fontFamily: 'var(--font-serif)', fontSize: '24px', fontWeight: 400, margin: '4px 0 8px' }}>Skener natisnjenih kvizov</h1>}
      {/* živa slika kamere (tekoč video); oznake prebranega okvirja v prozorni plasti čez */}
      <div style={{ position: 'relative', display: running && !hit ? 'block' : 'none', borderRadius: '10px', overflow: 'hidden', background: '#000' }}>
        <video ref={videoRef} playsInline muted style={{ display: 'block', width: '100%' }} />
        <canvas ref={viewRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
      </div>
      {!running ? (
        <div style={{ padding: '20px 0' }}>
          <p style={{ fontSize: '14px', color: 'var(--muted)', lineHeight: 1.5 }}>
            Telefon drži nad listom tako, da je v sliki cel okvir z odgovori (štirje črni kvadratki v kotih in QR koda). Okvir naj zapolni čim več zaslona; list je lahko tudi obrnjen.
          </p>
          <button onClick={() => void start()} style={btnS(true)}>📷 Vklopi kamero</button>
        </div>
      ) : (
        <>
          {!hit && <div style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '8px 0' }}>
            <p style={{ fontSize: '13px', color: 'var(--muted)', margin: 0, flex: 1 }}>{status}</p>
            <button onClick={stopCamera} style={{ ...btnS(), fontSize: '13px', padding: '8px 12px', flexShrink: 0 }}>✕ Ustavi kamero</button>
          </div>}
        </>
      )}
      {error && <p style={{ color: '#c0392b', fontSize: '13px' }}>{error}</p>}

      {hit && (() => {
        // brez posnetka: učitelj ima list pred sabo — samo prebrani odgovori in ročni popravki
        const turned = landscape && portraitScreen;
        const body = (<>
          <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '6px 12px', margin: '4px 0 6px' }}>
            {hit.shared ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '13px', color: 'var(--muted)' }}>{hit.shared.label} — kdo ga je pisal?</span>
                <select value={hit.studentId} onChange={e => pickStudent(e.target.value)}
                  style={{ fontSize: '17px', fontWeight: 700, padding: '6px 8px', borderRadius: '8px', fontFamily: 'var(--font-sans)', maxWidth: '100%',
                    border: `1.5px solid ${hit.studentId ? 'var(--hairline)' : '#b7791f'}`, background: hit.studentId ? '#fff' : '#fff7e6', color: 'var(--ink)' }}>
                  <option value="">— izberi učenca —</option>
                  {hit.shared.pupils.map(p => <option key={p.student_id} value={p.student_id}>{p.submitted_at || saved[p.student_id] !== undefined ? '✓ ' : ''}{p.name}</option>)}
                </select>
              </span>
            ) : <b style={{ fontSize: '20px' }}>{hit.name}</b>}
            <span style={{ fontSize: '20px', color: 'var(--forest)', fontWeight: 700 }}>{String(got).replace('.', ',')} / {String(max).replace('.', ',')}</span>
            {(saved[hit.studentId] !== undefined || scannedAt) && <span style={{ fontSize: '12px', color: '#b7791f' }}>
              že skeniran{scannedAt ? ` (${new Date(scannedAt).toLocaleTimeString('sl-SI', { hour: '2-digit', minute: '2-digit' })}${saved[hit.studentId] === undefined ? ', na drugi napravi' : ''})` : ''} — shranitev prepiše
            </span>}
          </div>
          <p style={{ fontSize: '13px', color: 'var(--muted)', margin: '0 0 12px' }}>Primerjaj z listom. Tapni črko, da popraviš. Zelena = pravilno, rdeča = napačno, rumena = negotovo branje ali brez odgovora.</p>
          {/* ležeče: kot okvir na listu (4 stolpci, naloge po stolpcih od zgoraj navzdol); pokončno: 2 stolpca */}
          <div style={{ display: 'grid', gridTemplateColumns: turned ? 'repeat(4, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))', gap: turned ? '3px 8px' : '4px 10px' }}>
            {bubbleRows.map((r, qi) => {
              // barva vrstice = povratna informacija: zelena pravilno, rdeča napačno, rumena negotovo branje ali prazno
              const empty = hit.chosen[qi].length === 0;
              const bg = r.uncertain || empty ? '#fff1d6' : !r.right || r.excluded ? 'transparent' : r.ok ? '#e2f3df' : '#fbe2df';
              const bub = turned ? 23 : 27;
              return (
              <div key={r.key} title={r.excluded ? 'Izvzeto iz točkovanja' : r.right && !r.ok ? `Pravilno: ${r.right}` : undefined}
                style={{ ...(turned ? { gridColumn: Math.floor(qi / hit.geom.rows) + 1, gridRow: (qi % hit.geom.rows) + 1 } : {}), display: 'flex', alignItems: 'center', gap: turned ? '2px' : '3px', padding: turned ? '3px 2px' : '5px 2px', borderRadius: '6px', background: bg, borderBottom: '1px solid var(--hairline)', minWidth: 0, opacity: r.excluded ? 0.45 : 1 }}>
                <span style={{ width: turned ? '24px' : '28px', flexShrink: 0, textAlign: 'right', fontSize: '13px', fontWeight: 700, marginRight: '2px' }}>{r.key}{r.multi ? '+' : ''}</span>
                {Array.from({ length: r.nOpts }, (_, k) => {
                  const on = hit.chosen[qi].includes(k);
                  return (
                    <button key={k} onClick={() => toggle(qi, k)}
                      style={{ width: `${bub}px`, height: `${bub}px`, flexShrink: 0, borderRadius: '50%', border: '1.5px solid var(--ink)', fontSize: '11px', fontWeight: 700, padding: 0, cursor: 'pointer', background: on ? 'var(--ink)' : 'transparent', color: on ? '#fff' : 'var(--muted)' }}>
                      {'ABCDEFGHIJKL'[k]}
                    </button>
                  );
                })}
              </div>
              );
            })}
          </div>
          {matched.length > 0 && (
            <p style={{ fontSize: '13px', margin: '10px 0 0' }}>
              {matched.map(m => <span key={m.id} style={{ marginRight: '14px', opacity: m.excluded ? 0.45 : 1 }}>Povezovanje {m.n}: <b>{String(m.gained).replace('.', ',')} / {String(m.points).replace('.', ',')}</b></span>)}
              <span style={{ color: 'var(--muted)' }}>(−0,5 za vsako napako)</span>
            </p>
          )}
          {hit.manual.length > 0 && (
            <div style={{ marginTop: '14px' }}>
              <div style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--muted)', margin: '0 0 6px' }}>Točke za ostale naloge (vpiši ročno)</div>
              <div style={{ display: 'grid', gridTemplateColumns: turned ? 'repeat(auto-fill, minmax(230px, 1fr))' : 'repeat(2, minmax(0, 1fr))', gap: '4px 10px' }}>
                {hit.manual.map(m => {
                  const v = manualOf(m);
                  const bad = Number.isNaN(v);
                  return (
                    <label key={m.id} title={hit.excluded.includes(m.id) ? 'Izvzeto iz točkovanja' : m.prompt} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 2px', borderBottom: '1px solid var(--hairline)', opacity: hit.excluded.includes(m.id) ? 0.45 : 1 }}>
                      <span style={{ width: '24px', flexShrink: 0, textAlign: 'right', fontSize: '13px', fontWeight: 700 }}>{m.n || '·'}</span>
                      <span style={{ flex: 1, minWidth: 0, fontSize: '12px', color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.prompt}</span>
                      <input value={hit.manualVals[m.id] ?? ''} inputMode="decimal" placeholder="–"
                        onChange={e => { const val = e.target.value.slice(0, 5); setHit(h => (h ? { ...h, manualVals: { ...h.manualVals, [m.id]: val } } : h)); }}
                        style={{ width: '48px', flexShrink: 0, textAlign: 'center', fontSize: '17px', fontWeight: 700, padding: '5px 2px', borderRadius: '8px', fontFamily: 'var(--font-sans)',
                          border: `1.5px solid ${bad ? '#c0392b' : 'var(--hairline)'}`, color: bad ? '#c0392b' : 'var(--ink)', background: '#fff' }} />
                      <span style={{ fontSize: '13px', color: 'var(--muted)', whiteSpace: 'nowrap' }}>/ {String(m.points).replace('.', ',')}</span>
                    </label>
                  );
                })}
              </div>
              <p style={{ fontSize: '12px', color: 'var(--muted)', margin: '6px 0 0' }}>Prazno polje = še ni pregledano. Točke lahko vpišeš ali popraviš tudi kasneje v rezultatih.</p>
            </div>
          )}
        </>);
        const buttons = (<>
          <button onClick={() => void save()} disabled={busy || !hit.studentId} title={hit.studentId ? undefined : 'Najprej izberi učenca'} style={{ ...btnS(true), flex: 1, opacity: busy || !hit.studentId ? 0.6 : 1 }}>{busy ? 'Shranjujem …' : '✓ Shrani in naprej'}</button>
          <button onClick={() => { lastSig.current = { s: '', n: 0 }; setHit(null); }} disabled={busy} style={btnS()}>Skeniraj znova</button>
          {portraitScreen && <button onClick={() => setLandscape(!landscape)} title={landscape ? 'Prikaži pokončno' : 'Prikaži ležeče (zasukano za 90° v desno)'}
            style={{ ...btnS(), padding: '12px 14px' }}>{landscape ? '▯' : '▭'}</button>}
        </>);
        const barStyle: React.CSSProperties = { display: 'flex', gap: '8px', background: 'var(--canvas)', borderTop: '1px solid var(--hairline)', boxShadow: '0 -6px 24px rgba(0,0,0,.12)' };
        if (turned) return (
          // telefon drži ležeče (zaslon zaklenjen pokončno): stran zasukana za 90° v desno čez cel zaslon
          <div style={{ position: 'fixed', top: 0, left: 0, width: '100dvh', height: '100vw', zIndex: 60, background: 'var(--canvas)',
            transformOrigin: 'top left', transform: 'rotate(90deg) translateY(-100%)', display: 'flex', flexDirection: 'column' }}>
            <div style={{ flex: 1, overflowY: 'auto', padding: '8px 10px' }}>{body}</div>
            <div style={{ ...barStyle, padding: '10px 14px' }}>{buttons}</div>
          </div>
        );
        return (
          <div style={{ paddingBottom: '84px' }}>
            {body}
            <div style={{ ...barStyle, position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 50, padding: '12px 14px calc(12px + env(safe-area-inset-bottom))' }}>{buttons}</div>
          </div>
        );
      })()}

      {Object.keys(saved).length > 0 && !hit && (
        <p style={{ fontSize: '13px', color: 'var(--forest)' }}>Skeniranih v tej seji: {Object.keys(saved).length}</p>
      )}
    </div>
  );
}
