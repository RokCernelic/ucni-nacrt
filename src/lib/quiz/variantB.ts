import type { Quiz, Question } from './types';
import type { Task } from '@/lib/tasks/types';
import { tasksToQuestions } from '@/lib/tasks/toQuiz';
import { itemsFromQuiz, type PrintItem } from './printSheet';

/**
 * Verzija B testa z drugimi nalogami: vsaka naloga kviza, ki ima v bazi različico (ugnezdeno nalogo — otroka ali
 * izvirnik / »sestro«), se v verziji B zamenja z eno od različic. Izbira je stalna (po id-ju vprašanja), da so
 * predogled, tisk, Word in rešitve enaki.
 *
 * Postavka B obdrži id vprašanja, točke, prostor za odgovor in razmike verzije A. Pri izbirnih nalogah se možnosti B
 * razporedijo tako, da pravilne stojijo na mestih pravilnih v A, in prevzamejo id-je možnosti A — zato skener,
 * mešanje in točkovanje delujejo brez sprememb (pravilen odgovor B ima id pravilnega odgovora A). Izbirna naloga se
 * zamenja le z enako zgrajeno različico (isto število možnosti in pravilnih); sicer ostane naloga A.
 */
export function variantBItems(quiz: Quiz, items: PrintItem[], tasks: Task[]): PrintItem[] {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const kids = new Map<string, Task[]>();
  for (const t of tasks) if (t.parent_id && byId.has(t.parent_id)) kids.set(t.parent_id, [...(kids.get(t.parent_id) ?? []), t]);
  const used = new Set(quiz.questions.map(q => q.taskId).filter((x): x is string => !!x));
  const taken = new Set<string>();
  const qById = new Map(quiz.questions.map(q => [q.id, q]));
  return items.map(a => {
    const q = qById.get(a.id);
    const t = q?.taskId ? byId.get(q.taskId) : undefined;
    if (!q || !t) return a;
    const root = t.parent_id ? byId.get(t.parent_id) ?? t : t;
    const fam = [root, ...(kids.get(root.id) ?? []), ...(root.id !== t.id ? kids.get(t.id) ?? [] : [])];
    const cands = [...new Map(fam.map(c => [c.id, c])).values()].filter(c => c.id !== t.id && !used.has(c.id) && !taken.has(c.id));
    if (!cands.length) return a;
    const start = hash(q.id) % cands.length;
    for (let k = 0; k < cands.length; k++) {
      const c = cands[(start + k) % cands.length];
      const b = toItem(c, q, quiz, a);
      if (b) { taken.add(c.id); return b; }
    }
    return a;
  });
}

function toItem(c: Task, q: Question, quiz: Quiz, a: PrintItem): PrintItem | null {
  const bq = tasksToQuestions([c]).questions[0];
  if (!bq) return null;
  const nq = { ...bq, id: q.id, points: q.points, gapAfter: q.gapAfter, gapHalf: q.gapHalf, half: q.half, imgs: undefined } as Question;
  const b = itemsFromQuiz({ ...quiz, questions: [nq] }, new Map([[c.id, c]]))[0];
  if (!b || b.choice !== a.choice) return null;
  const keep = { id: a.id, points: a.points, space: a.space };
  if (!!a.label !== !!b.label) return null;
  if (a.label && a.cells && b.cells) {
    // »poimenuj«: polja B prevzamejo id-je polj A, da je mešanje (in stran z rezultatom) enako
    if (a.cells.length !== b.cells.length) return null;
    const cells = b.cells.map((x, i) => ({ ...x, id: a.cells![i].id }));
    return { ...b, ...keep, cells, options: cells.map(x => ({ id: x.id, text: x.answer })) };
  }
  // povezovanje s krogci: okvir z odgovori mora biti enak kot v verziji A
  if (a.match?.rows !== b.match?.rows || a.match?.opts !== b.match?.opts) return null;
  if (!a.choice) return { ...b, ...keep };
  if (!!a.multi !== !!b.multi || !!a.noShuffle !== !!b.noShuffle || a.options.length !== b.options.length || a.correct.length !== b.correct.length || !b.correct.length) return null;
  const right = b.options.filter(o => b.correct.includes(o.id));
  const wrong = b.options.filter(o => !b.correct.includes(o.id));
  let r = 0, w = 0;
  const options = a.options.map(ao => {
    const bo = a.correct.includes(ao.id) ? right[r++] : wrong[w++];
    return { id: ao.id, text: bo.text, ...(ao.keepPlace ? { keepPlace: true } : {}) };
  });
  return { ...b, ...keep, options, correct: a.correct };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
