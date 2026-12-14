/**
 * Prikaz nalog »vstavljanje besed« (gap) in »povezovanje« (match).
 *
 * Vstavljanje besed: manjkajoča beseda ali besedna zveza je v besedilu naloge zapisana v dvojnih oglatih oklepajih,
 * npr. »Enota za silo je [[newton]].« Učenec vidi črto (________), učitelj in rešitve pa besedo.
 *
 * Povezovanje: pari v `options` — `text` = pojem v levem stolpcu, `match` = pripadajoči pojem v desnem stolpcu;
 * vrstica s praznim `text` je dodaten (odvečen) pojem le v desnem stolpcu. Levi stolpec je oštevilčen (1, 2, 3 …),
 * desni označen s črkami (A, B, C …) v premešanem (a stalnem) vrstnem redu; učenec ob številko vpiše črko.
 * Pojem je lahko tudi slika (`img` levo, `matchImg` desno), z besedilom ali brez. Postavitev: navpično (dva stolpca)
 * ali vodoravno (dve vrstici, vmes vrstica za črke) — `dir: 'h'` pri parih.
 *
 * Poimenuj (label): slike ali besedne zveze v mreži, pod vsako oštevilčena črta za odgovor. `options`: `text` / `img` = kar je
 * nad črto, `match` = pravilen odgovor. Vrstni red se na listu lahko premeša (»Premešaj odgovore«; lib/quiz/printSheet.ts).
 */
import type { TaskOption } from './types';

const GAP_RE = /\[\[([\s\S]*?)\]\]/g;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const plain = (h: string) => h.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
const LET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

type T = { answer_kind: string; body: string; options: TaskOption[] | null };

/** Manjkajoče besede v vrstnem redu, kot so v besedilu. */
export const gapWords = (body: string): string[] => [...body.matchAll(GAP_RE)].map(m => plain(m[1])).filter(Boolean);

/** Črta namesto manjkajoče besede (dolžina malo daljša od besede, da ne izda odgovora). */
const blank = (w: string) => '_'.repeat(Math.max(10, Math.min(30, Math.round(plain(w).length * 1.6))));

const hasL = (o: TaskOption) => !!(o.text.trim() || o.img);
const hasR = (o: TaskOption) => !!(o.match?.trim() || o.matchImg);
/** Ali ima par izpolnjeni obe strani (besedilo ali slika)? */
export const isPair = (o: TaskOption) => hasL(o) && hasR(o);
export const matchHorizontal = (options: TaskOption[] | null) => !!options?.some(o => o.dir === 'h');
/** Ali je v nalogi slika (v besedilu ali v parih za povezovanje)? */
export const taskHasImage = (t: T) => /<img\b/i.test(t.body) || ((t.answer_kind === 'match' || t.answer_kind === 'label') && !!t.options?.some(o => o.img || o.matchImg));

/** Pari za povezovanje (z obema stranema) in desni stolpec (s črkami, premešan, a vedno enako). */
export function matchColumns(options: TaskOption[] | null) {
  const all = (options ?? []).filter(o => hasL(o) || hasR(o));
  const pairs = all.filter(isPair);
  const hash = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
  const right = all.filter(hasR).sort((a, b) => hash(a.id) - hash(b.id) || a.id.localeCompare(b.id))
    .map((o, i) => ({ id: o.id, text: o.match?.trim() ?? '', img: o.matchImg, letter: LET[i] ?? '?' }));
  const left = pairs.map((o, i) => ({ id: o.id, text: o.text.trim(), img: o.img, n: i + 1, letter: right.find(r => r.id === o.id)?.letter ?? '?' }));
  return { left, right };
}

/** Vsebina celice; alt="par" / "par-h" (vodoravno) označuje sliko v paru (velikost: globals.css, Word, LaTeX). */
const cell = (mark: string, c: { text: string; img?: string }, plainOnly: boolean, h = false) => {
  const img = !c.img ? '' : plainOnly ? '[slika]' : `<img src="${esc(c.img).replace(/"/g, '&quot;')}" alt="${h ? 'par-h' : 'par'}">`;
  return [mark, esc(c.text), img].filter(Boolean).join(' ');
};

/** Samodejno točkovanje povezovanja s krogci: število vrstic (levi pojmi), krogcev v vrstici (desni) in pravilne črke. */
export interface MatchBubbles { rows: number; opts: number; key: string[] }
/** Okvir z odgovori ima prostor za največ 6 krogcev (A–F) v vrstici. */
export const MAX_MATCH_BUBBLES = 6;
export function matchBubbles(options: TaskOption[] | null): MatchBubbles | undefined {
  if (options?.some(o => o.noAuto)) return undefined;
  const { left, right } = matchColumns(options);
  return left.length && right.length >= 2 && right.length <= MAX_MATCH_BUBBLES ? { rows: left.length, opts: right.length, key: left.map(l => l.letter) } : undefined;
}

function matchTable(options: TaskOption[] | null, solved: boolean, plainOnly: boolean): string {
  const { left, right } = matchColumns(options);
  if (!left.length) return '';
  const rows = Math.max(left.length, right.length);
  if (matchHorizontal(options) && !plainOnly) {
    const row = (f: (i: number) => string) => `<tr>${Array.from({ length: rows }, (_, i) => `<td>${f(i)}</td>`).join('')}</tr>`;
    return '<table><tbody>'
      + row(i => (left[i] ? cell(`${left[i].n}.`, left[i], false, true) : ''))
      + row(i => (left[i] && solved ? `<b>${left[i].letter}</b>` : '&nbsp;'))
      + row(i => (right[i] ? cell(`${right[i].letter})`, right[i], false, true) : ''))
      + '</tbody></table>';
  }
  let html = '<table><tbody>';
  for (let i = 0; i < rows; i++) {
    const l = left[i], r = right[i];
    html += `<tr><td>${l ? cell(`${l.n}.`, l, plainOnly) : ''}</td><td>${l ? (solved ? `<b>${l.letter}</b>` : '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;') : ''}</td><td>${r ? cell(`${r.letter})`, r, plainOnly) : ''}</td></tr>`;
  }
  return html + '</tbody></table>';
}

/** Polje naloge »poimenuj«: besedna zveza in/ali slika nad črto, `answer` = pravilen odgovor. */
export interface LabelCell { id: string; text: string; img?: string; answer: string }
export const labelCells = (options: TaskOption[] | null): LabelCell[] =>
  (options ?? []).filter(hasL).map(o => ({ id: o.id, text: o.text.trim(), ...(o.img ? { img: o.img } : {}), answer: o.match?.trim() ?? '' }));
/** Rešitev: »1. srce, 2. pljuča« (številke črt na listu). */
export const labelAnswers = (answers: string[]) => answers.map((a, i) => `${i + 1}. ${a || '—'}`).join(', ');

/** Mreža polj: vrstica s slikami / besedami in pod njo vrstica s črtami (slog: globals.css, table.lbl; Word in LaTeX posebej). */
export function labelTable(cells: LabelCell[], solved = false, plainOnly = false): string {
  if (!cells.length) return '';
  if (plainOnly) return cells.map((c, i) => `<p>${cell(`${i + 1}.`, c, true)}: __________</p>`).join('');
  const n = cells.length, cols = n <= 4 ? n : n <= 6 ? 3 : 4;
  let html = '<table class="lbl"><tbody>';
  for (let r = 0; r < n; r += cols) {
    const row = Array.from({ length: cols }, (_, k) => ({ c: cells[r + k] as LabelCell | undefined, i: r + k + 1 }));
    html += `<tr>${row.map(({ c }) => `<td>${c ? [c.img ? `<img src="${esc(c.img).replace(/"/g, '&quot;')}" alt="label">` : '', esc(c.text)].filter(Boolean).join('<br>') : ''}</td>`).join('')}</tr>`
      + `<tr>${row.map(({ c, i }) => (c ? `<td>${i}. ${solved ? `<b>${esc(c.answer)}</b>` : ''}</td>` : '<th></th>')).join('')}</tr>`;
  }
  return html + '</tbody></table>';
}
/** Besedilo naloge brez mreže polj (mreža se na listu zapiše znova v premešanem vrstnem redu). */
export const stripLabelTable = (html: string) => html.replace(/<table class="lbl">[\s\S]*?<\/table>/g, '');

/**
 * HTML naloge za prikaz: pri vstavljanju besed črte namesto manjkajočih besed (`solved`: besede krepko podčrtane),
 * pri povezovanju besedilo + tabela parov (`solved`: vpisane pravilne črke). Ostale oblike: besedilo, kot je.
 * `plainOnly`: za pretvorbo v navadno besedilo — pari vedno po vrsticah, namesto slike v paru »[slika]«.
 */
export function taskHtml(t: T, solved = false, plainOnly = false): string {
  if (t.answer_kind === 'gap') return t.body.replace(GAP_RE, (_, w: string) => (solved ? `<b><u>${w}</u></b>` : blank(w)));
  if (t.answer_kind === 'match') return t.body + matchTable(t.options, solved, plainOnly);
  if (t.answer_kind === 'label') return t.body + labelTable(labelCells(t.options), solved, plainOnly);
  return t.body;
}

/** Rešitev kot besedilo: manjkajoče besede oz. pari »1 – C, 2 – A …«; za ostale oblike null. */
export function autoAnswerText(t: T): string | null {
  if (t.answer_kind === 'gap') { const w = gapWords(t.body); return w.length ? w.join('; ') : null; }
  if (t.answer_kind === 'match') { const { left } = matchColumns(t.options); return left.length ? left.map(l => `${l.n} – ${l.letter}`).join(', ') : null; }
  if (t.answer_kind === 'label') { const c = labelCells(t.options); return c.some(x => x.answer) ? labelAnswers(c.map(x => x.answer)) : null; }
  return null;
}

/**
 * Besedilo naloge za vstavljanje besed brez oznak [[…]] (npr. ko AI pozabi oklepaje): manjkajoče besede `words` vstavi
 * namesto črt (___ ali …) po vrsti, sicer obda prvo pojavitev besede v besedilu (izven HTML oznak). Če oznake že so, vrne nespremenjeno.
 */
export function ensureGapMarkers(body: string, words: string[]): string {
  if (GAP_RE.test(body)) { GAP_RE.lastIndex = 0; return body; }
  GAP_RE.lastIndex = 0;
  const ws = words.map(w => w.trim()).filter(Boolean);
  if (!ws.length) return body;
  let out = body, i = 0;
  // 1) črte / tri pike namesto manjkajočih besed
  out = out.replace(/_{3,}|\.{3,}|…/g, m => (i < ws.length ? `[[${ws[i++]}]]` : m));
  if (i === ws.length) return out;
  // 2) preostale besede: prva pojavitev v besedilu (ne znotraj oznak)
  for (const w of ws.slice(i)) {
    const re = new RegExp(`(^|>)([^<]*?)(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'i');
    if (re.test(out)) out = out.replace(re, (_, a: string, b: string, c: string) => `${a}${b}[[${c}]]`);
  }
  return out;
}
