import type { QuizSession } from './sessionApi';

type Cls = { id: string; school: string };
/** »OŠ Cerklje ob Krki« → »CERKLJE OB KRKI« */
const shortSchool = (school: string) => school.trim().replace(/^(oš|o\. ?š\.|osnovna šola)\s+/i, '').toLocaleUpperCase('sl');

/**
 * Seja z oznako šole ob razredu (»8A CERKLJE OB KRKI«), kadar ima učitelj razrede na več šolah — le za prikaz.
 * Šolo določi razred s seznama učencev; pri izbrisanem razredu ime ob izvedbi, če jo vsebuje (»8A · OŠ Brežice«).
 */
export function withSchool<T extends Pick<QuizSession, 'class_id' | 'class_name' | 'class_base'>>(s: T, classes: Cls[]): T {
  if (new Set(classes.map(c => c.school.trim().toLowerCase()).filter(Boolean)).size < 2 || s.class_base) return s;
  const [base, ...rest] = s.class_name.split(' · ');
  const school = classes.find(c => c.id === s.class_id)?.school.trim() || rest.join(' · ');
  return school ? { ...s, class_name: `${base} ${shortSchool(school)}`, class_base: base } : s;
}
