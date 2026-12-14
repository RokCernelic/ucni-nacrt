'use client';

import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import type { Question } from './types';
import type { LayoutItem, PrintItem } from './printSheet';
import { withManualQuestions, type QuizSession } from './sessionApi';
import { sortByLastName } from '@/lib/names';

/** Podatki natisnjenega kviza v seji (stolpec `paper`): dovolj, da skener obnovi razpored vsakega lista. */
export interface PaperInfo {
  salt: string;
  /** vsaj nekaj se premeša (starejše seje: vprašanja in odgovori) */
  shuffle: boolean;
  shuffleQuestions?: boolean;
  shuffleOptions?: boolean;
  /** izrecen vrstni red vprašanj po učencih (id učenca → id-ji vprašanj po številkah); ima prednost pred mešanjem */
  orders?: Record<string, string[]>;
  /** verziji A / B: id učenca → verzija (seme mešanja je skupno verziji, ne učencu) */
  variants?: Record<string, string>;
  /** verzija B z drugimi nalogami: id vprašanja → pravilni odgovor naloge B (starejše seje) */
  altB?: Record<string, string>;
  /** rešitve nalog (postopek, HTML) za stran z rezultatom učenca: id vprašanja → rešitev */
  sols?: Record<string, string>;
  /** odgovori prostih nalog (»Odgovor / rešitev« naloge v bazi) za stran z rezultatom: id vprašanja → odgovor (HTML ali besedilo) */
  ans?: Record<string, string>;
  /** besedilo nalog (HTML s slikami) za stran z rezultatom: id vprašanja → HTML */
  bodies?: Record<string, string>;
  /** rešitve in odgovori so bili (naknadno) dodani iz baze nalog */
  solsFilled?: boolean;
  /** verzija B z drugimi nalogami: besedilo, možnosti, odgovor in rešitev naloge B (za stran z rezultatom) */
  textB?: Record<string, PaperText>;
  /** vse postavke v izvirnem vrstnem redu (brez besedila) */
  items: (LayoutItem & { correct: string[]; points: number })[];
}
/** Besedilo naloge za stran z rezultatom (verzija B). */
export interface PaperText { prompt: string; html?: string; options?: { id: string; text: string }[]; answer?: string; solution?: string; /** povezovanje: pravilne črke naloge B */ key?: string[] }
export type PaperSession = QuizSession & { paper: PaperInfo | null };

const sols = (items: PrintItem[]) => {
  const o = Object.fromEntries(items.flatMap(i => (i.solution ? [[i.id, i.solution]] : [])));
  return Object.keys(o).length ? o : undefined;
};
const ansOf = (items: PrintItem[]) => {
  const o = Object.fromEntries(items.flatMap(i => (!i.choice && (i.answerHtml || i.answerText?.trim()) ? [[i.id, i.answerHtml || i.answerText!.trim()]] : [])));
  return Object.keys(o).length ? o : undefined;
};
const textB = (items: PrintItem[], itemsB?: PrintItem[]) => {
  if (!itemsB) return undefined;
  const a = new Map(items.map(i => [i.id, i]));
  const o: Record<string, PaperText> = {};
  for (const b of itemsB) {
    const x = a.get(b.id);
    if (!x || x.html === b.html) continue;
    o[b.id] = { prompt: b.prompt, html: b.html, ...(b.choice || b.label ? { options: b.options.map(p => ({ id: p.id, text: p.text })) } : {}), ...(b.match ? { key: b.match.key } : {}), ...(b.answerText ? { answer: b.answerText } : {}), ...(b.solution ? { solution: b.solution } : {}) };
  }
  return Object.keys(o).length ? o : undefined;
};

const code = () => Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('');

/**
 * Ustvari sejo za natisnjen kviz (odprta, dokler je učitelj ročno ne konča; brez naprav): odgovori iz skenerja gredo v iste
 * tabele kot pri kvizu v živo, zato je statistika skupna. V posnetek vprašanj gredo le izbirna
 * z eno pravilno možnostjo (samodejno točkovanje); ostalo učitelj pregleda ročno.
 */
export async function createPaperSession(opts: {
  title: string; quizId: string | null; classId: string; className: string;
  students: { id: string; name: string; pin?: string }[]; items: PrintItem[]; shuffleQuestions: boolean; shuffleOptions: boolean;
  /** sol mešanja (če jo kličoči že potrebuje za izračun prileganja); sicer se izžreba */
  salt?: string;
  orders?: Record<string, string[]>;
  /** verziji A / B: id učenca → 'A' | 'B' (vsi z isto verzijo imajo enak list) */
  variants?: Record<string, string>;
  /** naloge verzije B (isti id-ji kot `items`) */
  itemsB?: PrintItem[];
}): Promise<PaperSession> {
  const sb = getSupabaseBrowserClient();
  const salt = opts.salt ?? Math.random().toString(36).slice(2, 10);
  const questions: Question[] = opts.items
    .filter(i => i.choice && (i.multi ? i.correct.length >= 1 : i.correct.length === 1))
    .map(i => ({ id: i.id, kind: 'mc', prompt: i.prompt, points: i.points, options: i.options, correct: i.multi ? [...i.correct].sort().join(',') : i.correct[0], ...(i.multi ? { multi: true } : {}) }));
  // ostale naloge (račun, kratek odgovor …): točke vpiše učitelj
  const scanned = new Set(questions.map(q => q.id));
  for (const i of opts.items) if (!scanned.has(i.id) && i.points > 0) questions.push({ id: i.id, kind: 'open', manual: true, prompt: i.prompt, points: i.points });
  const paper: PaperInfo = {
    salt, shuffle: opts.shuffleQuestions || opts.shuffleOptions, shuffleQuestions: opts.shuffleQuestions, shuffleOptions: opts.shuffleOptions, ...(opts.orders ? { orders: opts.orders } : {}), ...(opts.variants ? { variants: opts.variants } : {}), ...(sols(opts.items) ? { sols: sols(opts.items) } : {}), ...(ansOf(opts.items) ? { ans: ansOf(opts.items) } : {}), solsFilled: true, bodies: Object.fromEntries(opts.items.map(i => [i.id, i.html])), ...(textB(opts.items, opts.itemsB) ? { textB: textB(opts.items, opts.itemsB) } : {}),
    items: opts.items.map(i => ({ id: i.id, choice: i.choice, multi: i.multi, ...(i.label ? { label: true } : {}), ...(i.match ? { match: i.match } : {}), options: i.options.map(o => ({ id: o.id, text: i.label ? o.text : '', ...(o.keepPlace ? { keepPlace: true } : {}) })), noShuffle: i.noShuffle, correct: i.correct, points: i.points })),
  };
  const { data, error } = await sb.from('quiz_sessions').insert({
    code: code(), quiz_id: opts.quizId, quiz_title: opts.title || 'Kviz', quiz: { questions },
    class_id: opts.classId, class_name: opts.className, mode: 'student', shuffle: opts.shuffleQuestions || opts.shuffleOptions, show_solutions: false,
    status: 'open', phase: 'revealed', paper,
  }).select().single();
  if (error) throw new Error(error.message);
  const session = data as PaperSession;
  const rows = opts.students.map((s, i) => ({ session_id: session.id, student_id: s.id, name: s.name, pin: s.pin || `p${String(i).padStart(3, '0')}` }));
  const { error: e2 } = await sb.from('quiz_session_students').insert(rows);
  if (e2) { await sb.from('quiz_sessions').delete().eq('id', session.id); throw new Error(e2.message); }
  return session;
}

export async function loadPaperSession(id: string) {
  const sb = getSupabaseBrowserClient();
  const [s, st] = await Promise.all([
    sb.from('quiz_sessions').select('*').eq('id', id).single(),
    sb.from('quiz_session_students').select('student_id, name, submitted_at').eq('session_id', id),
  ]);
  if (s.error) throw new Error(s.error.message);
  return { session: withManualQuestions(s.data as PaperSession), students: sortByLastName((st.data ?? []) as { student_id: string; name: string; submitted_at: string | null }[]) };
}

/** Shrani prebrane odgovore enega lista (prepiše prejšnje skeniranje tega učenca). */
export async function savePaperAnswers(sessionId: string, studentId: string, answers: { questionId: string; value: string }[], keep: string[] = []) {
  // Več naprav lahko skenira hkrati (isti račun na več telefonih): upsert namesto »izbriši + vstavi«, da se sočasni
  // shranitvi istega lista ne spotakneta ob podvojene ključe — obvelja zadnja; nato odstrani odgovore, ki jih na listu ni več.
  const sb = getSupabaseBrowserClient();
  const now = new Date().toISOString();
  if (answers.length) {
    const { error } = await sb.from('quiz_answers').upsert(
      answers.map(a => ({ session_id: sessionId, student_id: studentId, question_id: a.questionId, value: a.value, answered_at: now })),
      { onConflict: 'session_id,student_id,question_id' });
    if (error) throw new Error(error.message);
  }
  let del = sb.from('quiz_answers').delete().eq('session_id', sessionId).eq('student_id', studentId);
  // `keep`: odgovori, ki jih to shranjevanje ne sme pobrisati (npr. ročno vpisane točke, ki jih skener ni spremenil)
  const ids = [...answers.map(a => a.questionId), ...keep];
  if (ids.length) del = del.not('question_id', 'in', `(${ids.map(id => `"${id.replace(/"/g, '')}"`).join(',')})`);
  const { error: d } = await del;
  if (d) throw new Error(d.message);
  const { error: e3 } = await sb.from('quiz_session_students').update({ submitted_at: now, joined_at: now }).eq('session_id', sessionId).eq('student_id', studentId);
  if (e3) throw new Error(e3.message);
}

/**
 * Skupni list (QR »-X« / »-A« / »-B«), ki ga je pri skeniranju učitelj pripisal učencu: učenec dobi verzijo in vrstni red
 * tega lista, da rezultati, njegova stran z rezultatom in ponovna skeniranja uporabljajo isti razpored. Vrne posodobljen `paper`.
 */
export async function assignPaperSheet(sessionId: string, studentId: string, sheetKey: string): Promise<PaperInfo> {
  const sb = getSupabaseBrowserClient();
  const { data, error } = await sb.from('quiz_sessions').select('paper').eq('id', sessionId).single();
  if (error) throw new Error(error.message);
  const paper = (data as { paper: PaperInfo }).paper;
  const variants = { ...(paper.variants ?? {}) };
  if (paper.variants?.[sheetKey]) variants[studentId] = paper.variants[sheetKey]; else delete variants[studentId];
  const orders = paper.orders ? { ...paper.orders } : undefined;
  if (orders) { if (orders[sheetKey]) orders[studentId] = orders[sheetKey]; else delete orders[studentId]; }
  const next: PaperInfo = { ...paper, variants, ...(orders ? { orders } : {}) };
  const { error: e2 } = await sb.from('quiz_sessions').update({ paper: next }).eq('id', sessionId);
  if (e2) throw new Error(e2.message);
  return next;
}

/** Shranjeni odgovori enega učenca (npr. ročno vpisane točke) — id vprašanja → vrednost. */
export async function loadStudentAnswers(sessionId: string, studentId: string): Promise<Record<string, string>> {
  const { data, error } = await getSupabaseBrowserClient().from('quiz_answers').select('question_id, value').eq('session_id', sessionId).eq('student_id', studentId);
  if (error) throw new Error(error.message);
  return Object.fromEntries(((data ?? []) as { question_id: string; value: string }[]).map(a => [a.question_id, a.value]));
}

/** Kdaj je bil list tega učenca nazadnje shranjen (tudi z druge naprave); null = še ni skeniran. */
export async function paperScannedAt(sessionId: string, studentId: string): Promise<string | null> {
  const { data } = await getSupabaseBrowserClient().from('quiz_session_students').select('submitted_at')
    .eq('session_id', sessionId).eq('student_id', studentId).maybeSingle();
  return (data as { submitted_at: string | null } | null)?.submitted_at ?? null;
}

/** Ali je seja natisnjenega kviza še odprta (skeniranje dovoljeno)? Po ročnem koncu seje skeniranje ni več mogoče. */
export async function isPaperOpen(sessionId: string): Promise<boolean> {
  const { data, error } = await getSupabaseBrowserClient().from('quiz_sessions').select('status').eq('id', sessionId).single();
  if (error) throw new Error(error.message);
  return data?.status === 'open';
}

/**
 * Rešitve za seje, natisnjene pred shranjevanjem rešitev v sejo: učitelj (prijavljen, v svojem brskalniku s kvizi)
 * jih ob odprtju strani z rezultatom doda iz baze nalog — nato jih vidijo vsi učenci. Vrne rešitve ali null.
 */
export async function backfillPaperSols(sessionId: string): Promise<{ sols: Record<string, string>; ans: Record<string, string>; bodies: Record<string, string> } | null> {
  try {
    const sb = getSupabaseBrowserClient();
    const { data } = await sb.from('quiz_sessions').select('quiz_id, paper').eq('id', sessionId).maybeSingle();
    const row = data as { quiz_id: string | null; paper: PaperInfo | null } | null;
    if (!row?.paper || (row.paper.solsFilled && row.paper.bodies) || !row.quiz_id) return null;
    type Q = { id: string; questions: Question[] };
    const parse = (v: unknown): Q[] => { try { const x = typeof v === 'string' ? JSON.parse(v) : v; return Array.isArray(x) ? x as Q[] : []; } catch { return []; } };
    let quiz = parse(localStorage.getItem('ucni-nacrt-quizzes')).find(q => q.id === row.quiz_id);
    if (!quiz) {
      // kvizi iz oblaka (učitelj na drugi napravi)
      const uid = (await sb.auth.getUser()).data.user?.id;
      const { data: ud } = uid ? await sb.from('user_data').select('data').eq('user_id', uid).maybeSingle() : { data: null };
      quiz = parse((ud as { data?: Record<string, unknown> } | null)?.data?.['ucni-nacrt-quizzes']).find(q => q.id === row.quiz_id);
    }
    if (!quiz) return null;
    const taskOf = new Map(quiz.questions.flatMap(q => (q.taskId ? [[q.id, q.taskId] as const] : [])));
    const ids = [...new Set(row.paper.items.flatMap(i => (taskOf.has(i.id) ? [taskOf.get(i.id)!] : [])))];
    if (!ids.length) { await sb.from('quiz_sessions').update({ paper: { ...row.paper, solsFilled: true, bodies: row.paper.bodies ?? {} } }).eq('id', sessionId); return null; }
    const { data: tasks } = await sb.from('tasks').select('id, body, answer, solution').in('id', ids);
    const rows = (tasks ?? []) as { id: string; body: string | null; answer: string | null; solution: string | null }[];
    const bodyBy = new Map(rows.map(t => [t.id, t.body]));
    const solBy = new Map(rows.map(t => [t.id, t.solution]));
    const ansBy = new Map(rows.map(t => [t.id, t.answer]));
    const filled = (h?: string | null) => !!h && (h.includes('<img') || h.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() !== '');
    const sols = Object.fromEntries(row.paper.items.flatMap(i => { const s = solBy.get(taskOf.get(i.id) ?? ''); return filled(s) ? [[i.id, s!]] : []; }));
    const ans = { ...(row.paper.ans ?? {}), ...Object.fromEntries(row.paper.items.flatMap(i => { const a = ansBy.get(taskOf.get(i.id) ?? ''); return !i.choice && filled(a) ? [[i.id, a!]] : []; })) };
    const all = { ...(row.paper.sols ?? {}), ...sols };
    // besedilo prostih nalog iz baze (izbirne: besedilo ima že posnetek seje, telo naloge bi podvojilo možnosti)
    const bodies = { ...Object.fromEntries(row.paper.items.flatMap(i => { const b = bodyBy.get(taskOf.get(i.id) ?? ''); return !i.choice && filled(b) ? [[i.id, b!]] : []; })), ...(row.paper.bodies ?? {}) };
    const { error } = await sb.from('quiz_sessions').update({ paper: { ...row.paper, sols: all, ans, bodies, solsFilled: true } }).eq('id', sessionId);
    return error ? null : { sols: all, ans, bodies };
  } catch { return null; }
}
