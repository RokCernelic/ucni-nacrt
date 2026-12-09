'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import QRCode from 'qrcode';
import { useMasterClasses } from '@/hooks/useMasterClasses';
import { useRoster } from '@/hooks/useRoster';
import { SheetHead, FrameView, ItemBody, type Sheet } from './QuizSheetParts';
import { HalvesPages, useHalvesPlan, findOrder, type HalvesPlan } from './HalvesSheet';
import SolutionsPage from './SolutionsPage';
import { layoutSheet, sheetToken, sheetSeed, variantSeed, SHARED_SHEET, frameGeometry, hasSolutionText, freeRows, type PrintItem, type SheetLayout } from '@/lib/quiz/printSheet';
import { createPaperSession } from '@/lib/quiz/paperSession';
import Link from 'next/link';
import { setPrintTitle } from '@/lib/printTitle';
import { PAGE_NUMBER_BOX } from '@/lib/printPage';
import { sortByLastName } from '@/lib/names';
import { usePrintPrefs, fontVar } from '@/lib/quiz/printPrefs';

export type { Sheet };

/** Počaka, da so vse slike v natisu (QR kode, slike vprašanj) naložene in dekodirane; največ nekaj sekund. */
async function imagesReady(timeoutMs = 5000) {
  const imgs = Array.from(document.querySelectorAll('.print-questions img')) as HTMLImageElement[];
  const one = (img: HTMLImageElement): Promise<unknown> => (img.complete && img.naturalWidth > 0
    ? (img.decode ? img.decode().catch(() => undefined) : Promise.resolve())
    : new Promise<void>(res => { img.onload = () => res(); img.onerror = () => res(); }));
  await Promise.race([Promise.all(imgs.map(one)), new Promise(res => setTimeout(res, timeoutMs))]);
  await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
}

/**
 * Možnosti in gumb za tisk kviza: enak list za vse (črta za ime) ali svoj test za vsakega učenca (ime, QR, skener);
 * premešanje vprašanj in/ali odgovorov. Uporabljata ga okno »Zaženi kviz« (način Natisnjeno) in samostojno okno za tisk.
 */
export function PrintPanel({ items, itemsB, title, quizId, cls, students, classPicker, onCancel, colGap, fontSize, halvesFixed, compact }: {
  items: PrintItem[]; title: string; quizId: string | null; colGap?: number;
  /** naloge verzije B (različice iz baze, isti id-ji kot `items`); uporabijo se pri »Verziji A in B« */ itemsB?: PrintItem[] | null;
  /** velikost pisave nalog (pt) */ fontSize?: number;
  /** dva testa na list določa pogled (urejevalnik); izbira se ne pokaže */ halvesFixed?: boolean;
  /** le gumbi (nastavitve so v orodni vrstici urejevalnika) */ compact?: boolean;
  cls?: { id: string; name: string }; students: { id: string; name: string; pin?: string }[];
  classPicker?: React.ReactNode; onCancel: () => void;
}) {
  const [prefs, setPrefs] = usePrintPrefs();
  const { perStudent, shuffleQ, shuffleO, ab, noHead, noFrame, withSolutions } = prefs;
  const setPerStudent = (v: boolean) => setPrefs({ perStudent: v });
  const setShuffleQ = (v: boolean) => setPrefs({ shuffleQ: v });
  const setShuffleO = (v: boolean) => setPrefs({ shuffleO: v });
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** po tisku po učencih: seja za skener in rezultate */
  const [printed, setPrinted] = useState<{ sessionId: string; scanQr: string } | null>(null);
  const [preview, setPreview] = useState<{ sheets: Sheet[]; idx: number; halves?: boolean } | null>(null);
  /** dva testa na en list A4 (zgoraj / spodaj) */
  const [halvesRaw, setHalves] = useState(false);
  const halves = halvesFixed ?? halvesRaw;
  /** brez glave lista (razred, naslov, datum, ime) in brez okvirja z odgovori — zapomni se za naslednji tisk */
  const setNoHead = (v: boolean) => setPrefs({ noHead: v });
  const setNoFrame = (v: boolean) => setPrefs({ noFrame: v });
  /** razredi korena tiska / predogleda za skrito glavo in okvir */
  const hideCls = `${noHead ? ' pqz-nohead' : ''}${noFrame ? ' pqz-noframe' : ''}${prefs.seps ? '' : ' pqz-nosep'}`;
  /** stran z rešitvami (za učitelja) kot zadnja stran natisa — če rešitve obstajajo */
  const hasSolutions = useMemo(() => items.some(hasSolutionText), [items]);
  const setWithSolutions = (v: boolean) => setPrefs({ withSolutions: v });
  const [solItems, setSolItems] = useState<PrintItem[] | null>(null);
  /** izbor vprašanj, s katerim se je natisnilo dva testa na list (za izris strani) */
  const [printPlan, setPrintPlan] = useState<HalvesPlan | null>(null);
  /** rešitve po verzijah A / B (razpored lista vsake verzije) */
  const [solVariants, setSolVariants] = useState<{ v: string; layout: SheetLayout }[] | null>(null);
  const variantLayouts = (list: Sheet[]) => ['A', 'B'].flatMap(v => { const sh = list.find(x => x.variant === v); return sh ? [{ v, layout: sh.layout }] : []; });
  /** dve verziji testa (A in B): učenci izmenično po seznamu; vsi z isto verzijo imajo enak list */
  const setAb = (v: boolean) => setPrefs({ ab: v });
  /** vprašanja se mešajo pri listih po učencih in pri verzijah A / B; pri enakem listu je vrstni red vprašanj izviren */
  const qShuffle = (perStudent || ab) && shuffleQ;
  /** verzija učenca (po vrsti v seznamu: A, B, A, B …) */
  const variantOf = (i: number) => (i % 2 === 0 ? 'A' : 'B');
  /** seme mešanja lista učenca: pri A / B skupno verziji */
  const seedOf = (salt: string, stId: string, i: number) => (ab ? variantSeed(salt, variantOf(i)) : sheetSeed(salt, stId));
  /** skupni listi (enak list za vse): en list ali verziji A in B */
  const sharedKeys = ab ? ['A', 'B'] : ['X'];
  /** skupni list s QR kodo seje: pri skeniranju izbereš učenca; zapomni se za naslednji tisk */
  const scanSharedRaw = prefs.scanShared;
  const setScanShared = (v: boolean) => setPrefs({ scanShared: v });
  /** skeniranje skupnega lista (brez okvirja z odgovori ni mogoče) */
  const scanShared = !perStudent && scanSharedRaw && !noFrame;
  /** verzija B z drugimi nalogami (različice iz baze) */
  const bMap = useMemo(() => (ab && itemsB ? new Map(itemsB.map(i => [i.id, i])) : null), [ab, itemsB]);
  const forVariant = (list: PrintItem[], v?: string) => (v === 'B' && bMap ? list.map(i => bMap.get(i.id) ?? i) : list);
  const hp = useHalvesPlan(items, halves, perStudent || scanShared, title, fontSize, ab ? itemsB : null);
  /** vprašanja, ki se prilegajo (pri dveh testih na list se preostala odrežejo za vse učence enako) */
  const effItems = useMemo(() => (halves && hp.plan ? items.filter(i => hp.plan!.keptIds.has(i.id)) : items), [halves, hp.plan, items]);

  const nChoice = items.filter(i => i.choice).length;
  const canPrint = items.length > 0 && !busy && (!(perStudent || scanShared) || (!!cls && students.length > 0)) && (!halves || (!!hp.plan && effItems.length > 0));

  /** Listi za tisk: po učencih (QR + premešanje po soli seje) ali en enak list. */
  const buildSheets = async (listItems: PrintItem[], sessionId?: string, salt?: string, eqSeed?: string, orders?: Record<string, string[]>): Promise<Sheet[]> => {
    if (perStudent && sessionId && salt) {
      return Promise.all(students.map(async (st, i) => ({
        key: st.id, name: st.name, ...(ab ? { variant: variantOf(i) } : {}),
        qr: await QRCode.toDataURL(sheetToken(sessionId, st.id), { margin: 0, width: 240, errorCorrectionLevel: 'M' }),
        // izrecen vrstni red (dva testa na list): številčenje gre po vrsti v bralnem redu; odgovori se po želji premešajo
        layout: orders?.[st.id]
          ? layoutSheet(forVariant(listItems, ab ? variantOf(i) : undefined), shuffleO ? seedOf(salt, st.id, i) : null, { questions: false, options: shuffleO, order: orders[st.id] })
          : layoutSheet(forVariant(listItems, ab ? variantOf(i) : undefined), qShuffle || shuffleO ? seedOf(salt, st.id, i) : null, { questions: qShuffle, options: shuffleO }),
      })));
    }
    // enak list brez imen: en list (X) ali verziji A in B; s sejo (skeniranje) še QR koda lista — učenca izbereš pri skeniranju
    const base = salt ?? eqSeed ?? crypto.randomUUID();
    return Promise.all(sharedKeys.map(async v => {
      const seed = variantSeed(base, v);
      const order = orders?.[v];
      return {
        key: v, name: null, ...(ab ? { variant: v } : {}), ...(sessionId ? { shared: true } : {}),
        qr: sessionId ? await QRCode.toDataURL(sheetToken(sessionId, `${SHARED_SHEET}${v}`), { margin: 0, width: 240, errorCorrectionLevel: 'M' }) : null,
        layout: order
          ? layoutSheet(forVariant(listItems, v), shuffleO ? seed : null, { questions: false, options: shuffleO, order })
          : layoutSheet(forVariant(listItems, v), qShuffle || shuffleO ? seed : null, { questions: qShuffle, options: shuffleO }),
      };
    }));
  };

  /** odgovori prostih nalog verzije B (za stran z rezultatom učenca) */
  const altB = (list: PrintItem[]) => (bMap ? Object.fromEntries(list.flatMap(i => { const b = bMap.get(i.id); return b && b !== i && !i.choice && b.answerText ? [[i.id, b.answerText]] : []; })) : undefined);

  /** Vrstni red vprašanj za dva testa na list: številke po vrsti v bralnem redu, pri mešanju vprašanj drugačen za vsakega učenca. */
  const halvesOrder = (plan: HalvesPlan, forItems: PrintItem[], key: string | null, withQr: boolean): string[] => {
    const o = findOrder(forItems, plan.m, withQr, key);
    if (!o) throw new Error('Vprašanj ni mogoče razporediti na polovici lista — zmanjšaj število nalog.');
    return o;
  };

  /** Vrstni red skupnih listov (X ali A in B) za dva testa na list. */
  const sharedOrders = (plan: HalvesPlan, forItems: PrintItem[], base: string, withQr: boolean) =>
    Object.fromEntries(sharedKeys.map(v => [v, halvesOrder(plan, forItems, qShuffle ? variantSeed(base, v) : null, withQr)]));

  /** Izvoz v Word: isti listi kot pri tisku (glava, okvir s krogci in QR kodo kot slika, naloge, rešitve). */
  const exportWord = async () => {
    setBusy(true); setError(null);
    try {
      const prep = await prepare();
      if (!prep) return;
      const { buildPrintDocx } = await import('@/lib/quizDocx');
      const blob = await buildPrintDocx({
        title, className: cls?.name, sheets: prep.list, noHead, noFrame, fontSize,
        solutions: withSolutions && hasSolutions ? (ab ? variantLayouts(prep.list) : [{ layout: layoutSheet(prep.printItems, null) }]) : null,
      });
      const name = `${title || 'Kviz'}${cls && (perStudent || scanShared) ? ` ${cls.name}` : ''}`.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Kviz';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `${name}.docx`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      setError(`Izvoz v Word ni uspel: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  /** Predogled: en list (ne cel razred) z vzorčnim imenom, datumom in QR kodo; pri dveh testih na list dva vzorčna testa. */
  const openPreview = async () => {
    setBusy(true); setError(null);
    try {
      // pri dveh testih na list vzorca uporabljata seme iz izračuna prileganja, zato se zagotovo prilegata
      const mk = async (key: string, seed: string, variant?: string): Promise<Sheet> => ({
        key, name: 'IME IN PRIIMEK', ...(variant ? { variant } : {}),
        qr: await QRCode.toDataURL(sheetToken('00000000-0000-0000-0000-000000000000', key), { margin: 0, width: 240, errorCorrectionLevel: 'M' }),
        layout: halves && hp.plan
          ? layoutSheet(forVariant(effItems, variant), shuffleO ? seed : null, { questions: false, options: shuffleO, order: halvesOrder(hp.plan, effItems, qShuffle ? seed : null, true) })
          : layoutSheet(forVariant(effItems, variant), qShuffle || shuffleO ? seed : null, { questions: qShuffle, options: shuffleO }),
      });
      const rnd = () => Math.random().toString(36).slice(2, 10);
      const pv = rnd();
      if (ab && perStudent) {
        setPreview({ sheets: [await mk('predogled-A', variantSeed(pv, 'A'), 'A'), await mk('predogled-B', variantSeed(pv, 'B'), 'B')], idx: 0, halves });
      } else if (!perStudent) {
        const fake = scanShared ? '00000000-0000-0000-0000-000000000000' : undefined;
        setPreview({ sheets: await buildSheets(effItems, fake, pv, undefined, halves ? sharedOrders(hp.plan!, effItems, pv, scanShared) : undefined), idx: 0, halves });
      } else if (halves) {
        setPreview({ sheets: [await mk('predogled-1', 'predogled0'), await mk('predogled-2', 'predogled1')], idx: 0, halves: true });
      } else {
        setPreview({ sheets: [await mk('predogled', rnd())], idx: 0 });
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  /** Listi za tisk ali izvoz: izbor vprašanj (dva testa na list), seja za skener (po učencih / skupni list s skeniranjem). */
  const prepare = async (): Promise<{ list: Sheet[]; exact: HalvesPlan | null; printItems: PrintItem[] } | null> => {
      const salt = Math.random().toString(36).slice(2, 10);
      let printItems = items;
      let exact: HalvesPlan | null = null;
      if (halves) {
        // izbor vprašanj je skupen vsem učencem (enako težki testi); vsak list ima svojo razporeditev po stolpcih
        exact = hp.plan;
        if (!exact) throw new Error('Meritev vprašanj še ni pripravljena — poskusi znova.');
        printItems = items.filter(i => exact!.keptIds.has(i.id));
        if (!printItems.length) throw new Error('Nobeno vprašanje se ne prilega na polovico lista.');
      }
      let list: Sheet[];
      if (perStudent) {
        if (!cls) return null;
        // dva testa na list: vrstni red vprašanj po učencih (številke po vrsti); shranjen v seji za skener in točkovanje
        const orders = exact ? Object.fromEntries(students.map((st, i) => [st.id, halvesOrder(exact!, printItems, qShuffle ? seedOf(salt, st.id, i) : null, true)])) : undefined;
        const variants = ab ? Object.fromEntries(students.map((st, i) => [st.id, variantOf(i)])) : undefined;
        // seja za skeniranje (odgovori gredo v skupno statistiko kvizov)
        const session = await createPaperSession({ title, quizId, classId: cls.id, className: cls.name, students, items: printItems, shuffleQuestions: qShuffle, shuffleOptions: shuffleO, salt, orders, variants, altB: altB(printItems) });
        list = await buildSheets(printItems, session.id, session.paper!.salt, undefined, orders);
        setPrinted({ sessionId: session.id, scanQr: await QRCode.toDataURL(`${window.location.origin}/kvizi/skener`, { margin: 1, width: 220 }) });
      } else {
        const orders = exact ? sharedOrders(exact, printItems, salt, scanShared) : undefined;
        if (scanShared) {
          if (!cls) return null;
          // seja s skupnimi listi: list ima QR kodo »-X« / »-A« / »-B«; učenca izbereš pri skeniranju
          const k = (v: string) => `${SHARED_SHEET}${v.toLowerCase()}`;
          const session = await createPaperSession({ title, quizId, classId: cls.id, className: cls.name, students, items: printItems, shuffleQuestions: qShuffle, shuffleOptions: shuffleO, salt,
            orders: orders ? Object.fromEntries(Object.entries(orders).map(([v, o]) => [k(v), o])) : undefined,
            variants: Object.fromEntries(sharedKeys.map(v => [k(v), v])), altB: altB(printItems) });
          list = await buildSheets(printItems, session.id, salt, undefined, orders);
          setPrinted({ sessionId: session.id, scanQr: await QRCode.toDataURL(`${window.location.origin}/kvizi/skener`, { margin: 1, width: 220 }) });
        } else {
          list = await buildSheets(printItems, undefined, salt, undefined, orders);
        }
      }
      return { list, exact, printItems };
  };

  const print = async () => {
    setBusy(true); setError(null);
    try {
      const prep = await prepare();
      if (!prep) return;
      const { list, exact, printItems } = prep;
      const style = document.createElement('style');
      // odmik zgoraj/spodaj tudi na nadaljnjih straneh; številčenje strani le pri skupnem listu
      // (pri listih po učencih bi se štetje nadaljevalo čez vse učence — to bi motilo)
      style.textContent = halves
        ? '@page { size: A4 portrait; margin: 0; }'
        : perStudent
        ? '@page { size: A4 portrait; margin: 10mm 0; }'
        : `@page { size: A4 portrait; margin: 10mm 0 15mm; ${PAGE_NUMBER_BOX} }`;
      document.head.appendChild(style);
      const root = document.documentElement;
      const restoreTitle = setPrintTitle(title);
      const done = () => { root.classList.remove('printing-questions'); setSheets(null); setPrintPlan(null); setSolItems(null); setSolVariants(null); style.remove(); restoreTitle(); window.removeEventListener('afterprint', done); };
      flushSync(() => { setPrintPlan(exact); setSolItems(withSolutions && hasSolutions ? printItems : null); setSolVariants(ab ? variantLayouts(list) : null); setSheets(list); });
      root.classList.add('printing-questions');
      window.addEventListener('afterprint', done);
      // QR kode so slike (data URL): počakaj, da so naložene in dekodirane, sicer jih brskalnik natisne prazne
      await imagesReady();
      window.print();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const labelStyle: React.CSSProperties = { fontFamily: 'var(--font-sans)', fontSize: '13px', color: 'var(--ink)', display: 'flex', gap: '10px', alignItems: 'flex-start', marginBottom: '10px', cursor: 'pointer' };

  return (
    <>
      {!compact && (<>
      <label style={labelStyle}>
            <input type="radio" checked={!perStudent} onChange={() => setPerStudent(false)} style={{ marginTop: '3px' }} />
            <span>Enak vrstni red za vse<span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>Na vrhu črta za ime in priimek; isti list za vse. Brez QR kode.</span></span>
          </label>
          {!perStudent && (
            <label style={{ ...labelStyle, margin: '0 0 12px 26px' }}>
              <input type="checkbox" checked={shuffleO} onChange={e => setShuffleO(e.target.checked)} style={{ marginTop: '3px' }} />
              <span>Premešaj odgovore<span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>Vrstni red možnosti (A, B, C …) se premeša le pri izbirnih nalogah (ne pri da / ne, številskih in odprtih); vsi dobijo isti list.</span></span>
            </label>
          )}
          {!perStudent && !noFrame && (
            <div style={{ margin: '0 0 12px 26px' }}>
              <label style={{ ...labelStyle, marginBottom: scanShared ? '8px' : 0 }}>
                <input type="checkbox" checked={scanShared} onChange={e => setScanShared(e.target.checked)} style={{ marginTop: '3px' }} />
                <span>Omogoči skeniranje<span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>Na list se doda QR koda; pri skeniranju izbereš, kateri učenec iz razreda je pisal ta list (tudi učenci, ki test pišejo naknadno).</span></span>
              </label>
              {scanShared && (<>
                {classPicker}
                <div style={{ fontSize: '12px', color: students.length ? 'var(--muted)' : '#b7791f' }}>
                  {!cls ? 'Izberi razred.' : students.length ? `${students.length} učencev za izbiro pri skeniranju` : 'Ta razred nima učencev.'}
                </div>
              </>)}
            </div>
          )}
          <label style={labelStyle}>
            <input type="radio" checked={perStudent} onChange={() => setPerStudent(true)} style={{ marginTop: '3px' }} />
            <span>Za vsakega učenca svoj test<span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>Ime in priimek, QR koda in obrazec za vsakega; en PDF za tisk.</span></span>
          </label>

          {perStudent && (
            <div style={{ margin: '0 0 12px 26px' }}>
              {classPicker}
              <div style={{ fontSize: '12px', color: students.length ? 'var(--muted)' : '#b7791f', marginBottom: '8px' }}>
                {!cls ? 'Izberi razred.' : students.length ? `${students.length} učencev` : 'Ta razred nima učencev.'}
              </div>
              <label style={{ ...labelStyle, marginBottom: '8px' }}>
                <input type="checkbox" checked={shuffleQ} onChange={e => setShuffleQ(e.target.checked)} style={{ marginTop: '3px' }} />
                <span>Premešaj vprašanja<span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>{ab ? 'Verziji A in B imata različen vrstni red vprašanj.' : 'Vsak učenec ima drugačen vrstni red vprašanj.'}</span></span>
              </label>
              <label style={{ ...labelStyle, marginBottom: 0 }}>
                <input type="checkbox" checked={shuffleO} onChange={e => setShuffleO(e.target.checked)} style={{ marginTop: '3px' }} />
                <span>Premešaj odgovore<span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>Vsak učenec ima drugačen vrstni red možnosti, a le pri izbirnih nalogah (ne pri da / ne, številskih in odprtih); črke v obrazcu ustrezajo njegovemu listu.</span></span>
              </label>
            </div>
          )}

          <label style={{ ...labelStyle, margin: '14px 0 4px' }}>
            <input type="checkbox" checked={ab} onChange={e => setAb(e.target.checked)} style={{ marginTop: '3px' }} />
            <span>Verziji A in B
              <span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>
                {perStudent
                  ? 'Dva različno premešana testa (ne za vsakega učenca svoj): učenci po vrsti v seznamu dobijo izmenično A, B, A, B … Oznaka verzije je ob naslovu; skener in rezultati jo upoštevajo.'
                  : 'Dva različno premešana testa (list A in list B, oznaka ob naslovu); natisni jih, kolikor jih potrebuješ.'}
                {' '}Rešitve so za vsako verzijo posebej.
                {ab && !shuffleQ && !shuffleO && <b style={{ display: 'block', color: '#b7791f' }}>⚠ Vklopi mešanje vprašanj ali odgovorov, sicer sta verziji enaki.</b>}
              </span>
            </span>
          </label>
          {ab && !perStudent && (
            <label style={{ ...labelStyle, margin: '0 0 4px 26px' }}>
              <input type="checkbox" checked={shuffleQ} onChange={e => setShuffleQ(e.target.checked)} style={{ marginTop: '3px' }} />
              <span>Premešaj vprašanja<span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>Verziji imata različen vrstni red vprašanj (odgovore premeša »Premešaj odgovore« zgoraj).</span></span>
            </label>
          )}
      {halvesFixed == null && (
          <label style={{ ...labelStyle, margin: '14px 0 4px' }}>
        <input type="checkbox" checked={halves} onChange={e => setHalves(e.target.checked)} style={{ marginTop: '3px' }} />
        <span>Dva testa na en list A4 (privarčuj papir)
          <span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>
            {perStudent ? 'Zgoraj en učenec, spodaj drugi; črtkana ločnica po sredini. ' : 'Isti test zgoraj in spodaj; črtkana ločnica po sredini. '}
            Test je lahko dolg največ dve polovici (spredaj in zadaj, dvostransko tiskanje); vprašanja, ki se ne prilegajo, se odrežejo.
          </span>
        </span>
      </label>
      )}
      {halves && (
        <div style={{ margin: '0 0 8px 26px', fontSize: '12px', fontWeight: 600, color: !hp.plan ? 'var(--muted)' : hp.plan.droppedItems.length ? '#b7791f' : 'var(--green-ok)' }}>
          {!hp.plan ? 'Merim …'
            : hp.plan.droppedItems.length === 0 ? `✓ Prilegajo se vsa vprašanja (${hp.plan.total}).`
            : `⚠ Prilega se ${hp.plan.kept} od ${hp.plan.total} vprašanj. Odrezano za vse učence enako: ${hp.plan.droppedItems.map(d => `»${d.prompt.replace(/\s+/g, ' ').slice(0, 40)}${d.prompt.length > 40 ? '…' : ''}«`).join(', ')}. Zmanjšaj število nalog ali jih odstrani sam.`}
        </div>
      )}
      </>)}
      {hp.node}
      {!compact && (<>
      <label style={{ ...labelStyle, margin: '14px 0 4px' }}>
        <input type="checkbox" checked={!noHead} onChange={e => setNoHead(!e.target.checked)} style={{ marginTop: '3px' }} />
        <span>Glava
          <span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>
            Natisne vrstico z razredom, naslovom, datumom in imenom (ter napis nad QR kodo). Brez glave okvir z odgovori in QR koda ostaneta, skeniranje deluje.{perStudent ? ' Brez glave se ime učenca ne natisne — list prepozna skener po QR kodi.' : ''}
          </span>
        </span>
      </label>
      <label style={{ ...labelStyle, margin: '10px 0 4px' }}>
        <input type="checkbox" checked={!noFrame} onChange={e => setNoFrame(!e.target.checked)} style={{ marginTop: '3px' }} />
        <span>Okvir z odgovori
          <span style={{ display: 'block', fontSize: '12px', color: noFrame ? '#b7791f' : 'var(--muted)' }}>
            Natisne okvir s krogci, črnimi kvadratki in QR kodo (za skeniranje). Brez okvirja učenci izbirne naloge rešijo kar ob možnostih (npr. obkrožijo črko).{noFrame ? ' ⚠ Takega lista ni mogoče skenirati; rezultate vpišeš ročno.' : ''}
          </span>
        </span>
      </label>
      {hasSolutions && (
        <label style={{ ...labelStyle, margin: '14px 0 4px' }}>
          <input type="checkbox" checked={withSolutions} onChange={e => setWithSolutions(e.target.checked)} style={{ marginTop: '3px' }} />
          <span>Dodaj stran z rešitvami (za učitelja)
            <span style={{ display: 'block', fontSize: '12px', color: 'var(--muted)' }}>Zadnja stran natisa: pravilni odgovori in rešitve iz baze nalog. Natisne se enkrat, ne za vsakega učenca.</span>
          </span>
        </label>
      )}
      </>)}

      {error && <p style={{ fontSize: '13px', color: '#c0392b', margin: '8px 0 0' }}>{error}</p>}
          {printed && (
            <div style={{ display: 'flex', gap: '14px', alignItems: 'center', marginTop: '14px', padding: '12px', border: '1px solid var(--hairline)', borderRadius: 'var(--r-md)', background: 'var(--surface)' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={printed.scanQr} alt="" style={{ width: '110px', height: '110px', flex: 'none' }} />
              <div style={{ fontSize: '13px', color: 'var(--ink)', lineHeight: 1.5 }}>
                <b>Skeniranje:</b> s telefonom odpri to kodo (Učni načrt → Kvizi → Skener), prijavi se z istim računom in skeniraj okvirje z odgovori. Isti list lahko skeniraš večkrat (velja zadnje skeniranje). Seja je med aktivnimi, dokler je ne končaš — potem skeniranje ni več mogoče.
                <div style={{ marginTop: '6px' }}><Link href={`/kvizi/seja/${printed.sessionId}`} style={{ color: 'var(--forest)', fontWeight: 600 }}>Rezultati tega tiska →</Link></div>
              </div>
            </div>
          )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: compact ? 0 : '18px' }}>
        {!compact && <button onClick={onCancel} style={{ fontSize: '13px', padding: '9px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)', background: 'transparent', color: 'var(--ink)', cursor: 'pointer' }}>Prekliči</button>}
        {!compact && <button onClick={() => void openPreview()} disabled={!canPrint}
          title="Prikaže, kako bo list videti na papirju (brez tiskanja in brez ustvarjanja seje)"
          style={{ fontSize: '13px', padding: '9px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)', background: 'transparent', color: 'var(--forest)', cursor: canPrint ? 'pointer' : 'not-allowed', opacity: canPrint ? 1 : 0.5 }}>
          👁 Predogled
        </button>}
        <button onClick={() => void exportWord()} disabled={!canPrint}
          title={`Prenese iste liste kot tisk kot Wordov dokument (.docx): glava, okvir s krogci in QR kodo, naloge${perStudent || scanShared ? ' — tako kot tisk ustvari sejo za skener' : ''}${halves ? '; vsak test na svoji strani (dva testa na list le pri tisku)' : ''}`}
          style={{ fontSize: '13px', padding: '9px 16px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)', background: 'transparent', color: 'var(--forest)', cursor: canPrint ? 'pointer' : 'not-allowed', opacity: canPrint ? 1 : 0.5 }}>
          ⬇ Izvozi v Word
        </button>
        <button onClick={() => void print()} disabled={!canPrint}
          style={{ fontSize: '13px', fontWeight: 600, padding: '9px 18px', borderRadius: 'var(--r-sm)', border: 'none', background: 'var(--forest)', color: '#fff', cursor: canPrint ? 'pointer' : 'not-allowed', opacity: canPrint ? 1 : 0.5 }}>
          {busy ? 'Pripravljam …' : `🖨 Natisni${perStudent && students.length ? ` (${students.length} listov)` : ab ? ' (A in B)' : ''}`}
        </button>
      </div>

      {preview && createPortal(
        <div className="no-print" onClick={() => setPreview(null)} style={{ position: 'fixed', inset: 0, zIndex: 500, background: 'rgba(20,30,25,0.6)', display: 'flex', flexDirection: 'column' }}>
          <div onClick={e => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 16px', background: 'var(--canvas)', fontFamily: 'var(--font-sans)', fontSize: '13px', color: 'var(--ink)' }}>
            <b>Predogled</b>
            <span style={{ flex: 1, color: 'var(--muted)', fontSize: '12px' }}>
              {preview.halves && hp.plan ? (
                <>
                  <b style={{ color: hp.plan.droppedItems.length ? '#b7791f' : 'var(--green-ok)' }}>
                    {hp.plan.droppedItems.length ? `Prilega se ${hp.plan.kept} od ${hp.plan.total} vprašanj — odrezanih: ${hp.plan.droppedItems.length}` : `Prilegajo se vsa vprašanja (${hp.plan.total})`}
                  </b>
                  {' · levo sprednja, desno hrbtna stran (zgoraj en test, spodaj drug).'}
                </>
              ) : perStudent ? 'Vzorčen list (ime, datum in QR koda so primer); premešanje je naključno — vsak natisnjen list bo premešan drugače.' : shuffleO ? 'Premešanje je naključno — natisnjen list bo premešan drugače.' : ''}
            </span>
            <button onClick={() => { setPreview(null); void print(); }} style={{ fontSize: '13px', fontWeight: 600, padding: '7px 14px', borderRadius: 'var(--r-sm)', border: 'none', background: 'var(--forest)', color: '#fff', cursor: 'pointer' }}>🖨 Natisni</button>
            <button onClick={() => setPreview(null)} style={{ fontSize: '13px', padding: '7px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)', background: 'transparent', cursor: 'pointer' }}>Zapri</button>
          </div>
          <div onClick={e => e.stopPropagation()} style={{ flex: 1, overflow: 'auto', padding: '16px' }}>
            {preview.halves && hp.plan ? (
              <div className={`pqz-preview${hideCls}`} style={{ display: 'flex', gap: '20px', justifyContent: 'center', flexWrap: 'wrap', zoom: 0.6, ...fontVar(fontSize) }}>
                <HalvesPages sheets={preview.sheets} plan={hp.plan} title={title} placeholder duplicate={!perStudent && preview.sheets.length === 1} />
              </div>
            ) : (
              preview.sheets.map(sh => (
                <div key={sh.key} className={`pqz-preview${hideCls}`} style={{ width: 'fit-content', margin: '0 auto', ...fontVar(fontSize) }}>
                  <QuizSheet sheet={sh} title={title} placeholder colGap={colGap} />
                </div>
              ))
            )}
            {withSolutions && hasSolutions && (ab ? variantLayouts(preview.sheets) : [null]).map(sv => (
              <div key={sv?.v ?? 'sol'} className="pqz-preview" style={{ width: 'fit-content', margin: '0 auto' }}>
                <SolutionsPage items={effItems} title={title} layout={sv?.layout} variant={sv?.v} />
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}

      {sheets && createPortal(
        <div className={`print-questions pqz${hideCls}`} style={fontVar(fontSize)} aria-hidden>
          {printPlan
            ? <HalvesPages sheets={sheets} plan={printPlan} title={title} className={cls?.name} duplicate={!perStudent && sheets.length === 1} />
            : sheets.map(sh => <QuizSheet key={sh.key} sheet={sh} title={title} className={cls?.name} colGap={colGap} />)}
          {solItems && (solVariants
            ? solVariants.map(sv => <SolutionsPage key={sv.v} items={solItems} title={title} halves={!!printPlan} layout={sv.layout} variant={sv.v} />)
            : <SolutionsPage items={solItems} title={title} halves={!!printPlan} />)}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Samostojno okno za tisk kviza (npr. iz izbranih nalog): izbira razreda + PrintPanel. */
export default function PrintQuizDialog({ items, title, quizId, defaultClassId, onClose }: {
  items: PrintItem[]; title: string; quizId: string | null; defaultClassId?: string; onClose: () => void;
}) {
  const { classes } = useMasterClasses();
  const [pickedClass, setPickedClass] = useState('');
  const classId = pickedClass || (classes.some(c => c.id === defaultClassId) ? defaultClassId! : classes[0]?.id ?? '');
  const { students: roster } = useRoster(classId || undefined);
  const students = useMemo(() => sortByLastName(roster), [roster]);
  const cls = classes.find(c => c.id === classId);
  const nChoice = items.filter(i => i.choice).length;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div onClick={e => { e.stopPropagation(); onClose(); }} className="no-print" style={{ position: 'fixed', inset: 0, zIndex: 300, background: 'rgba(20,30,25,0.45)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '6vh 16px', overflowY: 'auto' }}>
      <div onClick={e => e.stopPropagation()} role="dialog" aria-label="Natisni kviz"
        style={{ background: 'var(--canvas)', borderRadius: 'var(--r-lg)', padding: '24px 26px', width: '100%', maxWidth: '520px', fontFamily: 'var(--font-sans)' }}>
        <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '26px', fontWeight: 400, margin: '0 0 4px', color: 'var(--ink)' }}>Natisni kviz</h2>
        <p style={{ fontSize: '13px', color: 'var(--muted)', margin: '0 0 16px' }}>
          {title} · {items.length} vprašanj ({nChoice} izbirnih v obrazcu na vrhu, {items.length - nChoice} za ročno reševanje in pregled)
        </p>
        <PrintPanel items={items} title={title} quizId={quizId} cls={cls} students={students} onCancel={onClose}
          classPicker={
            <select value={classId} onChange={e => setPickedClass(e.target.value)}
              style={{ width: '100%', padding: '8px 10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--hairline)', background: 'var(--canvas)', color: 'var(--ink)', fontSize: '13px', marginBottom: '6px' }}>
              {classes.map(c => <option key={c.id} value={c.id}>{c.name}{c.school ? ` · ${c.school}` : ''}</option>)}
            </select>
          } />
      </div>
    </div>
  );
}

/** En natisnjen list (glava, okvir z odgovori, vprašanja). `colGap` = razmik med stolpcema izbirnih nalog (mm). */
export function QuizSheet({ sheet: sh, title, className, placeholder, colGap }: { sheet: Sheet; title: string; className?: string; placeholder?: boolean; colGap?: number }) {
  return (
    <section className="pqz-sheet">
      <SheetHead sheet={sh} title={title} className={className} placeholder={placeholder} />
      <FrameView sheet={sh} />
      {(['choice', 'free'] as const).map(g => sh.layout[g].length > 0 && (
        <ol className={`pqz-list${g === 'choice' ? ' pqz-cols2' : ''}`} key={g} style={{ listStyle: 'none', padding: 0, ...(g === 'choice' && colGap != null ? { columnGap: `${colGap}mm` } : {}) }}>
          {g === 'choice' ? sh.layout[g].map(c => (
            <li className="pqz-item pqz-c" key={c.n} style={itemGapStyle(c.item.gapAfter)}><ItemBody c={c} /></li>
          )) : freeRows(sh.layout.free).map(row => row[0].item.half ? (
            // dvostolpični nalogi v isti vrstici
            <li className="pqz-row2" key={`r${row[0].n}`} style={colGap != null ? { columnGap: `${colGap}mm` } : undefined}>
              {row.map(c => <div className="pqz-item" key={c.n} style={itemGapStyle(c.item.gapAfter)}><ItemBody c={c} /></div>)}
            </li>
          ) : (
            <li className="pqz-item" key={row[0].n} style={itemGapStyle(row[0].item.gapAfter)}><ItemBody c={row[0]} /></li>
          ))}
        </ol>
      ))}
    </section>
  );
}

/** Razmik pod nalogo, ki ga je učitelj nastavil v urejevalniku A4 (sicer privzeti iz sloga lista). */
export const itemGapStyle = (gap?: number): React.CSSProperties | undefined => (gap != null ? { marginBottom: `${gap}mm` } : undefined);
