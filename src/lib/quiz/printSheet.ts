import type { Task } from '@/lib/tasks/types';
import type { Quiz, ImgLayout } from './types';
import { questionMatchesTask } from '@/lib/tasks/fromQuestion';
import { stripDuplicateChoices } from '@/lib/tasks/choices';
import { taskHtml, autoAnswerText, labelCells, labelAnswers, labelTable, stripLabelTable, matchBubbles, type LabelCell, type MatchBubbles } from '@/lib/tasks/display';
import { promptText } from '@/lib/tasks/toQuiz';

/** Vprašanje na tiskanem kvizu: izbirno (krogci A–F na vrhu) ali prosto (račun / zapis odgovora). */
export interface PrintItem {
  id: string;
  choice: boolean;
  /** več pravilnih možnosti (pobarva se več krogcev) */
  multi?: boolean;
  /** besedilo vprašanja kot HTML */
  html: string;
  /** besedilo vprašanja brez oblikovanja (posnetek seje za statistiko) */
  prompt: string;
  /** `keepPlace`: ob mešanju odgovorov ostane na svojem mestu (npr. »nič od naštetega«) */
  options: { id: string; text: string; keepPlace?: boolean }[];
  /** vrstnega reda možnosti se ne meša (drži / ne drži) */
  noShuffle?: boolean;
  /** naloga »poimenuj«: `options` so polja (besedilo = pravilen odgovor); vrstni red se meša z odgovori */
  label?: boolean;
  /** »poimenuj«: vsebina polj (slika / besedna zveza) v izvirnem vrstnem redu */
  cells?: LabelCell[];
  /** povezovanje s krogci: v okvirju z odgovori ima vrstico (npr. 5.1, 5.2 …) za vsak levi pojem */
  match?: MatchBubbles;
  /** id-ji pravilnih možnosti */
  correct: string[];
  points: number;
  /** prostor za odgovor pri prostih vprašanjih (mm) */
  space: number;
  /** rešitev (postopek, HTML) iz baze nalog — za stran z rešitvami na koncu tiska */
  solution?: string;
  /** pravilni odgovor kot besedilo (številska in odprta vprašanja) */
  answerText?: string;
  /** »Odgovor / rešitev« naloge iz baze (HTML, tudi s slikami) — za stran z rezultatom učenca */
  answerHtml?: string;
  /** razmik pod nalogo (mm), če ga je učitelj nastavil v urejevalniku A4 */
  gapAfter?: number;
  /** razmik pod nalogo pri dveh testih na en list (mm) */
  gapHalf?: number;
  /** brez okvirčka za točke (nastavitev kviza) */
  hidePoints?: boolean;
  /** dvostolpična naloga (pol širine lista; dve zaporedni v isti vrsti) */
  half?: boolean;
  /** postavitev slik v nalogi (širina, odmik; mm) */
  imgs?: (ImgLayout | null)[];
}

const hasText = (h?: string) => !!h && h.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() !== '';
/** Ali ima postavka rešitev za stran z rešitvami: pravilno izbirno možnost, odgovor ali postopek iz baze? */
export const hasSolutionText = (i: PrintItem) => (i.choice && i.correct.length > 0) || hasText(i.solution) || !!i.answerText?.trim();

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const plainHtml = (s: string) => esc(s).replace(/\n/g, '<br>');

export function itemsFromTasks(tasks: Task[], toPlain: (html: string) => string): PrintItem[] {
  return tasks.map(t => {
    const choice = (t.answer_kind === 'mc' || t.answer_kind === 'multi' || t.answer_kind === 'tf') && !!t.options && t.options.length >= 2;
    const correct = !choice ? [] : t.answer_kind === 'multi' ? (t.correct ?? '').split(',').filter(Boolean) : t.correct ? [t.correct] : [];
    return {
      id: t.id, choice, multi: t.answer_kind === 'multi', html: taskHtml(t), prompt: toPlain(taskHtml(t, false, true)),
      options: choice ? t.options!.map(o => ({ id: o.id, text: o.text })) : [],
      ...(t.answer_kind === 'label' ? labelFields(labelCells(t.options)) : {}),
      ...(t.answer_kind === 'match' && matchBubbles(t.options) ? { match: matchBubbles(t.options) } : {}),
      noShuffle: t.answer_kind === 'tf',
      correct, points: t.points > 0 ? t.points : 1,
      space: t.answer_kind === 'label' ? 0 : t.answer_kind === 'numeric' ? 15 : t.answer_kind === 'short' ? 15 : 25,
      solution: hasText(t.solution ?? undefined) ? t.solution! : undefined,
      answerText: !choice ? autoAnswerText(t) ?? (t.answer_kind === 'numeric' && t.correct ? `${t.correct}${t.tolerance ? ` ± ${String(t.tolerance).replace('.', ',')}` : ''}${t.unit ? ` ${t.unit}` : ''}` : hasText(t.answer ?? undefined) ? toPlain(t.answer!) : undefined) : undefined,
    };
  });
}

/**
 * HTML odprtega vprašanja z možnostmi: naloge »več možnosti« so v kvizu odprta vprašanja; možnosti so v besedilu
 * (vrstice »A) …«), v obogatenem HTML-ju naloge pa jih ni — dodaj jih, da se vidijo in natisnejo.
 */
export function openQuestionHtml(q: { prompt: string; html?: string }): string | undefined {
  if (!q.html) return undefined;
  const opts = q.prompt.split('\n').filter(l => /^[A-L]\) /.test(l.trim()));
  if (!opts.length) return q.html;
  const plainHtml2 = q.html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ');
  const first = opts[0].trim().slice(3).trim();
  if (first && plainHtml2.includes(first)) return q.html; // možnosti so že v HTML-ju
  return `${q.html}<p class="opts-multi">${opts.map(l => esc(l.trim())).join('<br>')}</p>`;
}

export function itemsFromQuiz(quiz: Quiz, tasksById?: Map<string, Task>): PrintItem[] {
  return quiz.questions.map((q): PrintItem => {
    const t = q.taskId ? tasksById?.get(q.taskId) : undefined;
    const sol = t?.solution ?? undefined;
    const solution = hasText(sol) || !!sol?.includes('<img') ? sol! : undefined;
    const answerHtml = t?.answer && (hasText(t.answer) || t.answer.includes('<img')) ? t.answer : undefined;
    const img = q.image ? `<p><img src="${q.image}" alt=""></p>` : '';
    // vprašanje je enako nalogi v bazi → natisne se obogateno besedilo naloge (formule, oblikovanje), sicer navadno besedilo
    const fromBank = !!t && q.kind !== 'open' && questionMatchesTask(q, t);
    const bankHtml = fromBank ? (stripDuplicateChoices(t!)?.body ?? t!.body) : null;
    const html = bankHtml != null && hasText(bankHtml) ? bankHtml : `<p>${plainHtml(promptText(q))}</p>${img}`;
    const gap = { ...(q.gapAfter != null ? { gapAfter: q.gapAfter } : {}), ...(q.gapHalf != null ? { gapHalf: q.gapHalf } : {}), ...(quiz.sheet?.hidePoints ? { hidePoints: true } : {}), ...(q.imgs?.some(Boolean) ? { imgs: q.imgs } : {}), ...(q.half ? { half: true } : {}), ...(answerHtml ? { answerHtml } : {}) };
    // naloga »več možnosti« iz banke (v kvizu odprto vprašanje): na listu dobi krogce, skener jo točkuje
    if (q.kind === 'open' && t) {
      const ids = t.answer_kind === 'multi' ? (t.correct ?? '').split(',').filter(Boolean) : [];
      if (t.options && t.options.length >= 2 && ids.length && ids.every(id => t.options!.some(o => o.id === id))) {
        const prompt = q.prompt.split('\n').filter(l => !/^[A-L]\) /.test(l.trim())).join('\n').trim();
        const body = stripDuplicateChoices(t)?.body ?? t.body;
        return { id: q.id, choice: true, multi: true, html: body || `<p>${plainHtml(prompt)}</p>${img}`, prompt, options: t.options.map(o => ({ id: o.id, text: o.text })), correct: ids, points: q.points, space: 0, solution, ...gap };
      }
    }
    if (q.kind === 'mc') return { id: q.id, choice: true, ...(q.multi ? { multi: true } : {}), html, prompt: q.prompt, options: q.options.map(o => ({ id: o.id, text: o.text, ...(o.keepPlace ? { keepPlace: true } : {}) })), noShuffle: q.options.length === 2 && q.options[0].text === 'Drži' && q.options[1].text === 'Ne drži', correct: q.multi ? (q.correct ?? '').split(',').filter(Boolean) : q.correct ? [q.correct] : [], points: q.points, space: 0, solution, ...gap };
    // povezovanje: pravilne črke iz naloge v bazi, če se ujema s kvizom (velja tudi za prej dodane naloge), sicer iz kviza
    const match = q.kind !== 'open' ? undefined : t?.answer_kind === 'match' && q.answer === autoAnswerText(t) ? matchBubbles(t.options) : q.match;
    if (q.kind === 'open') return { id: q.id, choice: false, html: openQuestionHtml(q) || `<p>${plainHtml(q.prompt)}</p>${img}`, prompt: q.prompt, options: [], correct: [], points: q.points, space: clampSpace(q.space ?? 25), solution, answerText: q.answer?.trim() || undefined, ...(q.label ? labelFields(q.label) : {}), ...(match ? { match } : {}), ...gap };
    return { id: q.id, choice: false, html, prompt: q.prompt, options: [], correct: [], points: q.points, space: clampSpace(q.space ?? 15), solution, answerText: `${q.correct}${q.tolerance ? ` ± ${String(q.tolerance).replace('.', ',')}` : ''}${q.unit ? ` ${q.unit}` : ''}`, ...gap };
  });
}

/**
 * Vrstice nalog za ročni pregled: dvostolpična naloga (`half`) in naslednja dvostolpična naloga sta v isti vrstici
 * (leva, desna); osamljena dvostolpična naloga zasede levo polovico. Ostale naloge so čez celo širino.
 */
export function freeRows<C extends { item: { half?: boolean } }>(list: C[]): C[][] {
  const rows: C[][] = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].item.half && list[i + 1]?.item.half) { rows.push([list[i], list[i + 1]]); i++; }
    else rows.push([list[i]]);
  }
  return rows;
}

/** Prostor za odgovor (mm): od 0 do skoraj cele strani. */
export const clampSpace = (mm: number) => Math.max(0, Math.min(240, Math.round(mm)));

/** Deterministični generator (mulberry32) iz besedilnega semena — enak kot v sedežnem redu. */
function makeRng(seed: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Premeša možnosti, a tiste s `keepPlace` pusti na njihovem mestu. */
function shuffleOptions<O extends { keepPlace?: boolean }>(arr: O[], rng: () => number): O[] {
  const free = shuffled(arr.filter(o => !o.keepPlace), rng);
  let i = 0;
  return arr.map(o => (o.keepPlace ? o : free[i++]));
}

function shuffled<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Postavka za razpored: pri skeniranju zadošča brez besedila (id, izbirnost, možnosti). */
export type LayoutItem = Pick<PrintItem, 'id' | 'choice' | 'multi' | 'options' | 'noShuffle' | 'label' | 'match'>;
export interface SheetItem<T extends LayoutItem = PrintItem> { n: number; item: T; options: { letter: string; id: string; text: string }[] }
export interface SheetLayout<T extends LayoutItem = PrintItem> { choice: SheetItem<T>[]; free: SheetItem<T>[] }

export const LETTERS = 'ABCDEFGHIJKL';

/**
 * Razpored enega lista: izbirna vprašanja zgoraj (številčenje od 1), prosta za njimi.
 * Z `seed` se vrstni red vprašanj in možnosti določi deterministično (isti seed → isti list),
 * zato skener iz QR kode ugotovi, katera črka je katera izvirna možnost.
 */
export function layoutSheet<T extends LayoutItem>(items: T[], seed: string | null, opts: { questions?: boolean; options?: boolean; order?: string[] } = {}): SheetLayout<T> {
  const rng = seed ? makeRng(seed) : null;
  const qRng = opts.questions === false ? null : rng;
  const oRng = opts.options === false ? null : rng;
  // izrecen vrstni red (npr. razporeditev za dva testa na list: številčenje gre po vrsti v bralnem redu) ima prednost pred mešanjem
  const pos = opts.order ? new Map(opts.order.map((id, i) => [id, i])) : null;
  const order = <U extends { id: string },>(a: U[]) => (pos ? [...a].sort((x, y) => (pos.get(x.id) ?? 1e9) - (pos.get(y.id) ?? 1e9)) : qRng ? shuffled(a, qRng) : a);
  const choice = order(items.filter(i => i.choice));
  const free = order(items.filter(i => !i.choice));
  let n = 0;
  const wrap = (item: T): SheetItem<T> => ({
    n: ++n, item,
    // »poimenuj« ima svoje seme, da ne vpliva na mešanje izbirnih nalog
    options: (oRng && item.label ? shuffled(item.options, makeRng(`${seed}~${item.id}`)) : oRng && item.choice && !item.noShuffle ? shuffleOptions(item.options, oRng) : item.options).map((o, i) => ({ letter: LETTERS[i], id: o.id, text: o.text })),
  });
  return { choice: choice.map(wrap), free: free.map(wrap) };
}

/**
 * Postavka, kot je na listu: pri »poimenuj« so polja, odgovori in nastavitve slik v vrstnem redu tega lista.
 * `orig[i]` = zaporedna številka i-te prikazane slike v izvirnem besedilu naloge (za shranjevanje velikosti slik).
 */
export function shownItem(c: SheetItem): SheetItem & { orig?: number[] } {
  const { cells, imgs } = c.item;
  if (!c.item.label || !cells) return c;
  const body = stripLabelTable(c.item.html);
  const nBody = (body.match(/<img\b/gi) ?? []).length;
  const withImg = cells.filter(x => x.img).map(x => x.id);
  const ordered = c.options.flatMap(o => cells.filter(x => x.id === o.id));
  const orig = [...Array.from({ length: nBody }, (_, i) => i), ...ordered.filter(x => x.img).map(x => nBody + withImg.indexOf(x.id))];
  return { ...c, orig, item: { ...c.item, html: body + labelTable(ordered),
    prompt: c.item.prompt.replace(/\n1\. [\s\S]*$/, ''), // brez seznama polj (izvirni vrstni red)
    answerText: ordered.some(x => x.answer) ? labelAnswers(ordered.map(x => x.answer)) : undefined,
    ...(imgs ? { imgs: orig.map(i => imgs[i] ?? null) } : {}) } };
}
const labelFields = (cells: LabelCell[]) => ({ label: true, cells, options: cells.map(x => ({ id: x.id, text: x.answer })) });

/** Vsebina QR kode: verzija | seja (natisnjen kviz) | učenec. Brez osebnih podatkov. */
/**
 * Vsebina QR kode: spletni naslov /r/<seja>/<učenec>. Učenec jo odpre s kamero telefona in vidi svoj rezultat
 * (ko učitelj kviz zaključi); skener v aplikaciji iz nje prebere sejo in učenca. Zapisano z velikimi črkami,
 * da je QR koda v alfanumeričnem načinu (manj gosta); id-ji se pri branju pretvorijo nazaj v male črke.
 */
export const sheetToken = (sessionId: string, studentId: string, origin = typeof window !== 'undefined' ? window.location.origin : 'https://ucni-nacrt.vercel.app') =>
  `${origin}/R/${sessionId}/${studentId}`.toUpperCase();
export function parseToken(s: string): { sessionId: string; studentId: string } | null {
  const t = s.trim();
  const m = /^UN1\|([0-9a-f-]{36})\|(.+)$/i.exec(t); // starejši listi
  if (m) return { sessionId: m[1].toLowerCase(), studentId: m[2] };
  const u = /\/R\/([0-9A-F-]{36})\/([^/?#\s]+)\/?$/i.exec(t);
  return u ? { sessionId: u[1].toLowerCase(), studentId: decodeURIComponent(u[2]).toLowerCase() } : null;
}
/** Kaj se premeša na listu: vprašanja in/ali vrstni red odgovorov (starejše seje: `shuffle` = oboje). */
export const shuffleOpts = (p: { shuffle: boolean; shuffleQuestions?: boolean; shuffleOptions?: boolean }) => ({
  questions: p.shuffleQuestions ?? p.shuffle, options: p.shuffleOptions ?? p.shuffle,
});
/** Seme mešanja za učenca (sol je shranjena v seji). */
export const sheetSeed = (salt: string, studentId: string) => `${salt}${studentId}`;
/** Predpona »učenca« v QR kodi skupnega lista (»-X«, »-A«, »-B«): učenca izbere učitelj pri skeniranju. Znak je v
 *  alfanumeričnem naboru QR, zato koda ostane redka. */
export const SHARED_SHEET = '-';
/** Seme verzije A / B (vsi učenci z isto verzijo imajo enak list). */
export const variantSeed = (salt: string, variant: string) => `${salt}~verzija~${variant}`;

/** Razpored lista učenca iz podatkov seje (mešanje po učencu ali po verziji A / B, izrecen vrstni red). */
export function paperLayout<T extends LayoutItem>(paper: { items: T[]; salt: string; shuffle: boolean; shuffleQuestions?: boolean; shuffleOptions?: boolean; orders?: Record<string, string[]>; variants?: Record<string, string> }, studentId: string): SheetLayout<T> {
  const v = paper.variants?.[studentId];
  const seed = paper.shuffle ? (v ? variantSeed(paper.salt, v) : sheetSeed(paper.salt, studentId)) : null;
  return layoutSheet(paper.items, seed, { ...shuffleOpts(paper), order: paper.orders?.[studentId] });
}

// ───────────────────────── geometrija okvirja z odgovori (mm) ─────────────────────────
// Okvir se natisne z absolutnimi merami; skener iz istih mer izračuna, kje so krogci.

export const FRAME = {
  w: 178,          // širina (A4 210 mm − 2 × 16 mm rob)
  mark: 4,         // stranica črnega kvadratka
  markInset: 1.5,  // odmik kvadratka od roba okvirja
  rowY0: 3.5,      // prva vrstica krogcev (brez naslova v okvirju)
  rowH: 7.2,
  padX: 9,
  qr: 22,
  qrGap: 4,
  colGap: 3,
  numW: 5,         // številka vprašanja
  bubGap: 1,
  bottom: 3.5,
} as const;

export interface FrameGeometry {
  w: number; h: number;
  /** središča kvadratkov: zgoraj levo, zgoraj desno, spodaj levo, spodaj desno */
  marks: [number, number][];
  qr: { x: number; y: number; size: number } | null;
  bub: number;
  rows: number;
  colW: number;
  /** `label`: oznaka vrstice povezovanja (npr. »5.2«); `match`: naloga in zaporedna vrstica. Te celice so za izbirnimi. */
  cells: { n: number; label?: string; match?: { id: string; row: number }; multi: boolean; x: number; y: number; bubbles: { letter: string; optionId: string; cx: number; cy: number }[] }[];
}

/** Brez nalog s krogci: namesto okvirja le QR koda (desno zgoraj), naloge tečejo ob njej. */
export const qrOnly = <T extends LayoutItem>(layout: SheetLayout<T>, withQr: boolean) => withQr && layout.choice.length === 0 && !layout.free.some(c => c.item.match);

export function frameGeometry<T extends LayoutItem>(layout: SheetLayout<T>, withQr: boolean): FrameGeometry {
  const F = FRAME;
  if (qrOnly(layout, withQr)) return { w: F.qr, h: F.qr, rows: 0, colW: 0, bub: 0, cells: [], marks: [], qr: { x: 0, y: 0, size: F.qr } };
  // vrstice s krogci: izbirne naloge, za njimi (le na listih za skeniranje) povezovanje — vrstica za vsak levi pojem
  type Row = Pick<FrameGeometry['cells'][number], 'n' | 'label' | 'match' | 'multi'> & { options: { letter: string; id: string }[] };
  const list: Row[] = [
    ...layout.choice.map(c => ({ n: c.n, multi: !!c.item.multi, options: c.options })),
    ...(withQr ? layout.free : []).flatMap(c => Array.from({ length: c.item.match?.rows ?? 0 }, (_, r): Row => ({
      n: c.n, label: `${c.n}.${r + 1}`, match: { id: c.item.id, row: r }, multi: false,
      options: Array.from({ length: c.item.match!.opts }, (_, k) => ({ letter: LETTERS[k], id: LETTERS[k] })) }))),
  ];
  const n = list.length;
  const rows = Math.max(1, Math.ceil(n / 4));
  const areaW = F.w - F.padX - (withQr ? F.qr + F.qrGap : 0) - F.padX;
  const colW = (areaW - 3 * F.colGap) / 4;
  const maxOpts = Math.max(1, ...list.map(c => c.options.length));
  const avail = colW - F.numW - F.bubGap;
  const bub = Math.max(3.4, Math.min(5.6, Math.floor(((avail - (maxOpts - 1) * F.bubGap) / maxOpts) * 10) / 10));
  const h = Math.max(F.rowY0 + rows * F.rowH, withQr ? F.rowY0 + F.qr : 0) + F.bottom;
  const cells = list.map((c, i) => {
    const col = Math.floor(i / rows), row = i % rows;
    const x = F.padX + col * (colW + F.colGap);
    const y = F.rowY0 + row * F.rowH;
    return {
      n: c.n, ...(c.label ? { label: c.label, match: c.match } : {}), multi: c.multi, x, y,
      bubbles: c.options.map((o, k) => ({ letter: o.letter, optionId: o.id, cx: x + F.numW + F.bubGap + bub / 2 + k * (bub + F.bubGap), cy: y + F.rowH / 2 })),
    };
  });
  const m = F.markInset + F.mark / 2;
  return {
    w: F.w, h, rows, colW, bub, cells,
    marks: [[m, m], [F.w - m, m], [m, h - m], [F.w - m, h - m]],
    qr: withQr ? { x: F.w - F.padX - F.qr, y: F.rowY0, size: F.qr } : null,
  };
}
