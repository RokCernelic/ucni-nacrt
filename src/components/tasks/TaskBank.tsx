'use client';

import { taskHasImage } from '@/lib/tasks/display';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { useTasks } from '@/hooks/useTasks';
import { useTaskSelection } from '@/hooks/useTaskSelection';
import { BLOOM, DIFFICULTY, ANSWER_GROUPS, answerGroupOf, SOURCES, type Task, type BloomLevel, type Difficulty, type AnswerKind } from '@/lib/tasks/types';
import { allCurricula, topicsOf, topicInfo, chaptersOf, chapterInfo, chapterKeysOf, hasMinimalStandard } from '@/lib/tasks/topics';
import TaskList from './TaskList';
import { plural } from '@/lib/quiz/format';
import BuildTest from './BuildTest';
import { downloadTasksZip } from '@/lib/tasks/exportJson';
import ImportJsonTasks from './ImportJsonTasks';
import { downloadAiGuide } from '@/lib/tasks/aiGuide';
import { plainKey } from '@/lib/tasks/import';
import { offerUndo } from '@/lib/undoStore';
import { orderTasks, groupTasks, isNested } from '@/lib/tasks/order';
import { Chip, tinyLabel, input, btn } from './ui';

const plain = (html: string | null) => (html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').toLowerCase();
const hasImage = (t: Task) => taskHasImage(t);
/** Naloga omenja sliko (ali ima oznako »manjka slika«), slike pa nima. */
const missingImage = (t: Task) => !hasImage(t) && (t.tags.some(x => x.toLowerCase() === 'manjka slika')
  || /\[\s*slika|na sliki|kaže slika|kot kaže slika|glej sliko|prikazano na sliki|s slike|na skici|kaže skica/i.test(plain(t.body)));
const toggleIn = <T,>(set: Set<T>, v: T) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n; };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
      <span style={{ ...tinyLabel, minWidth: '118px' }}>{label}</span>
      {children}
    </div>
  );
}

/** Način izbirnika (iz urejevalnika kviza): baza se odpre čez cel zaslon in izbrane naloge se dodajo v kviz. */
export interface BankPicker { title: string; onClose: () => void; onAdd: (tasks: Task[]) => void }

export default function TaskBank({ picker }: { picker?: BankPicker } = {}) {
  const { user, loading } = useAuth();
  const { tasks, loaded, error, removeMany, restore } = useTasks();
  const { selected, setMany } = useTaskSelection();

  const [q, setQ] = useState('');
  const [currs, setCurrs] = useState<Set<string>>(new Set());
  const [grades, setGrades] = useState<Set<number>>(new Set());
  const [chapters, setChapters] = useState<Set<string>>(new Set());
  const [topicSel, setTopicSel] = useState<Set<string>>(new Set());
  const [diff, setDiff] = useState<Set<Difficulty>>(new Set());
  const [bloom, setBloom] = useState<Set<BloomLevel>>(new Set());
  const [aks, setAks] = useState<Set<AnswerKind>>(new Set());
  const [source, setSource] = useState('');
  const [status, setStatus] = useState<'' | 'verified' | 'draft'>('');
  const [onlyMin, setOnlyMin] = useState(false);
  const [noTopic, setNoTopic] = useState(false);
  const [unlinked, setUnlinked] = useState(false);
  const [img, setImg] = useState<'' | 'with' | 'without' | 'missing'>('');
  /** razvrstitev: po učnem načrtu (poglavja) ali po datumu (najnovejše najprej) */
  const [sort, setSort] = useState<'plan' | 'created' | 'updated'>('plan');

  // ponudba filtrov učnega načrta: vsak naslednji nivo le v okviru izbranega
  const allChapters = useMemo(() => allCurricula().flatMap(c => chaptersOf(c.id)), []);
  const allTopics = useMemo(() => allCurricula().flatMap(c => topicsOf(c.id)), []);
  const gradeOptions = useMemo(() => Array.from(new Set(allChapters.filter(c => !currs.size || currs.has(c.curriculum)).map(c => c.grade).filter((g): g is number => !!g))).sort((a, b) => b - a), [allChapters, currs]);
  const chapterOptions = useMemo(() => allChapters
    .filter(c => (!currs.size || currs.has(c.curriculum)) && (!grades.size || (c.grade !== null && grades.has(c.grade))))
    .map(c => ({ key: c.key, label: c.label, grade: c.grade, predmet: c.predmet })), [allChapters, currs, grades]);
  const topicOptions = useMemo(() => allTopics.filter(t => chapters.has(t.chapterKey)), [allTopics, chapters]);

  const filtered = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return tasks.filter((t: Task) => {
      if (words.length) {
        const hay = `${plain(t.body)} ${plain(t.answer)} ${plain(t.solution)} ${t.tags.join(' ').toLowerCase()} ${(t.options ?? []).map(o => o.text).join(' ').toLowerCase()}`;
        if (!words.every(w => hay.includes(w))) return false;
      }
      // naloga je povezana s poglavjem neposredno (t.chapters) ali prek podpoglavja
      const ckeys = chapterKeysOf(t);
      if (currs.size && !(t.curriculum && currs.has(t.curriculum)) && !ckeys.some(k => currs.has(k.split(':')[0]))) return false;
      if (grades.size && !ckeys.some(k => { const g = chapterInfo(k)?.grade; return g != null && grades.has(g); })) return false;
      if (chapters.size && !ckeys.some(k => chapters.has(k))) return false;
      if (topicSel.size && !t.topics.some(k => topicSel.has(k))) return false;
      if (diff.size && !(t.difficulty && diff.has(t.difficulty))) return false;
      if (bloom.size && !(t.bloom && bloom.has(t.bloom))) return false;
            if (aks.size && !aks.has(answerGroupOf(t.answer_kind))) return false;
      if (source && t.source !== source) return false;
      if (status && t.status !== status) return false;
      if (onlyMin && !hasMinimalStandard(t.standards, t.topics)) return false;
      if (noTopic && t.topics.some(k => topicInfo(k))) return false; // tudi naloge z ukinjenim podpoglavjem
      if (unlinked && (t.topics.length || t.chapters.length)) return false;
      if (img === 'with' && !hasImage(t)) return false;
      if (img === 'without' && hasImage(t)) return false;
      if (img === 'missing' && !missingImage(t)) return false;
      return true;
    });
  }, [tasks, q, currs, grades, chapters, topicSel, diff, bloom, aks, source, status, onlyMin, noTopic, unlinked, img]);

  // dvojniki (enako besedilo) — npr. po dvakratnem uvozu iste datoteke; obdrži najstarejšo
  const duplicates = useMemo(() => {
    const seen = new Map<string, Task>();
    const extra: string[] = [];
    for (const t of [...tasks].filter(x => !x.parent_id).sort((a, b) => a.created_at.localeCompare(b.created_at))) { // generirane (ugnezdene) niso dvojniki
      const k = plainKey(t.body);
      if (seen.has(k)) extra.push(t.id); else seen.set(k, t);
    }
    return extra;
  }, [tasks]);
  const [building, setBuilding] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipNote, setZipNote] = useState<string | null>(null);
  const [dedupBusy, setDedupBusy] = useState(false);
  const dedup = async () => {
    if (!confirm(`Odstranim ${duplicates.length} podvojenih nalog (enako besedilo)? Od vsake ostane najstarejša.`)) return;
    setDedupBusy(true);
    try {
      const ids = [...duplicates];
      const snap = await removeMany(ids); setMany(ids, false);
      offerUndo(`${ids.length} dvojnikov odstranjenih`, async () => { await restore(snap); });
    } finally { setDedupBusy(false); }
  };

  const [delBusy, setDelBusy] = useState(false);
  const deleteSelected = async (ids: string[]) => {
    if (!ids.length) return;
    if (!confirm(`Trajno izbrišem ${ids.length} ${plural(ids.length, 'izbrano nalogo', 'izbrani nalogi', 'izbrane naloge', 'izbranih nalog')}?`)) return;
    setDelBusy(true);
    try {
      const snap = await removeMany(ids); setMany(ids, false);
      offerUndo(`${ids.length} ${plural(ids.length, 'naloga izbrisana', 'nalogi izbrisani', 'naloge izbrisane', 'nalog izbrisanih')}`, async () => { await restore(snap); setMany(ids, true); });
    } finally { setDelBusy(false); }
  };

  // vrstni red kot v učnem načrtu; naloge samo s poglavjem so na začetku poglavja
  const ordered = useMemo(() => (sort === 'plan' ? orderTasks(filtered)
    : [...filtered].sort((a, b) => (sort === 'created' ? b.created_at.localeCompare(a.created_at) : (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at)))), [filtered, sort]);
  const groups = useMemo(() => groupTasks(ordered).map(g => ({
    ...g, topics: g.topics.map(t => ({ ...t, title: t.title || (g.chapterKey ? 'Brez podpoglavja' : '') })),
  })), [ordered]);

  // privzeti naslov generiranega kviza: izbrana poglavja (ali podpoglavja), sicer »Nov kviz«
  const defaultQuizTitle = (() => {
    const labels = [...chapters].map(k => chapterInfo(k)?.label).filter((l): l is string => !!l);
    return labels.length ? labels.slice(0, 2).join(', ') + (labels.length > 2 ? ' …' : '') : 'Nov kviz';
  })();

  const selectedInView = ordered.filter(t => selected.has(t.id));
  const allSelected = filtered.length > 0 && selectedInView.length === filtered.length;
  const anyFilter = q || currs.size || grades.size || chapters.size || topicSel.size || diff.size || bloom.size || aks.size || source || status || onlyMin || noTopic || unlinked || img;
  const reset = () => { setQ(''); setCurrs(new Set()); setGrades(new Set()); setChapters(new Set()); setTopicSel(new Set()); setDiff(new Set()); setBloom(new Set()); setAks(new Set()); setSource(''); setStatus(''); setOnlyMin(false); setNoTopic(false); setUnlinked(false); setImg(''); };

  if (loading) return null;

  const pickedTasks = picker ? orderTasks(tasks.filter(t => selected.has(t.id))) : [];

  return (
    <div style={picker ? { position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--surface, #f7f6f3)', overflowY: 'auto' } : undefined}>
      {picker ? (
        <div style={{ position: 'sticky', top: 0, zIndex: 5, background: 'var(--forest)', color: '#fff', padding: '12px 32px', display: 'flex', alignItems: 'center', gap: '12px', fontFamily: 'var(--font-sans)' }}>
          <b style={{ fontSize: '15px', flex: 1 }}>Dodaj naloge iz baze v kviz »{picker.title || 'Nov kviz'}«</b>
          <span style={{ fontSize: '12px', opacity: 0.7 }}>Obkljukaj eno ali več nalog</span>
          <button onClick={picker.onClose} style={{ ...btn(), color: '#fff', borderColor: 'rgba(255,255,255,0.4)' }}>Zapri</button>
        </div>
      ) : (
      <div style={{ background: 'var(--forest)', padding: '28px 32px 24px' }}>
        <div style={{ maxWidth: '1100px', margin: '0 auto', width: '100%' }}>
          <p style={{ fontFamily: 'var(--font-sans)', fontSize: '10px', fontWeight: 600, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.4)', margin: '0 0 6px' }}>Kvizi</p>
          <h1 style={{ fontFamily: 'var(--font-serif)', fontSize: 'clamp(32px,4vw,48px)', fontWeight: 300, color: '#fff', lineHeight: 1 }}>Baza nalog</h1>
        </div>
      </div>
      )}

      <div style={{ width: '100%', maxWidth: '1100px', margin: '0 auto', padding: '24px 32px 80px', fontFamily: 'var(--font-sans)' }}>
        {!user ? (
          <p style={{ fontSize: '14px', color: 'var(--muted)' }}>Za bazo nalog se <Link href="/login" style={{ color: 'var(--forest)', fontWeight: 500 }}>prijavite</Link>.</p>
        ) : (
          <>
            {/* filtri */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', background: 'var(--canvas)', border: '1px solid var(--hairline)', borderRadius: 'var(--r-md)', padding: '14px 16px', marginBottom: '16px' }}>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="🔍 Išči po besedilu, rešitvi, ključnikih …" style={{ ...input, flex: '1 1 260px' }} />
              </div>
              <Row label="Predmet">
                {allCurricula().map(c => (
                  <Chip key={c.id} active={currs.has(c.id)} onClick={() => { setCurrs(toggleIn(currs, c.id)); setChapters(new Set()); setTopicSel(new Set()); }}>{c.name}</Chip>
                ))}
              </Row>
              <Row label="Razred">
                {gradeOptions.map(g => (
                  <Chip key={g} active={grades.has(g)} onClick={() => { setGrades(toggleIn(grades, g)); setChapters(new Set()); setTopicSel(new Set()); }}>{g}. razred</Chip>
                ))}
              </Row>
              <Row label="Poglavje">
                {chapterOptions.map(c => (
                  <Chip key={c.key} active={chapters.has(c.key)} title={`${c.predmet}${c.grade ? ` · ${c.grade}. razred` : ''}`}
                    onClick={() => { const next = toggleIn(chapters, c.key); setChapters(next); setTopicSel(new Set([...topicSel].filter(k => next.has(topicInfo(k)?.chapterKey ?? '')))); }}>
                    {c.label}
                  </Chip>
                ))}
              </Row>
              {topicOptions.length > 0 && (
                <Row label="Podpoglavje">
                  {topicOptions.map(t => <Chip key={t.key} active={topicSel.has(t.key)} onClick={() => setTopicSel(toggleIn(topicSel, t.key))}>{t.number} {t.title}</Chip>)}
                </Row>
              )}
              <Row label="Težavnost">{DIFFICULTY.map(d => <Chip key={d.level} active={diff.has(d.level)} color={d.color} onClick={() => setDiff(toggleIn(diff, d.level))}>{d.name}</Chip>)}</Row>
              <Row label="Bloom">{BLOOM.map(b => <Chip key={b.level} active={bloom.has(b.level)} color={b.color} title={b.hint} onClick={() => setBloom(toggleIn(bloom, b.level))}>{b.level} · {b.name}</Chip>)}</Row>
              <Row label="Oblika odgovora">{ANSWER_GROUPS.map(a => <Chip key={a.id} active={aks.has(a.id)} title={a.hint} onClick={() => setAks(toggleIn(aks, a.id))}>{a.name}</Chip>)}</Row>
              <Row label="Slika">
                <Chip active={img === 'with'} onClick={() => setImg(img === 'with' ? '' : 'with')} title="Naloge, ki imajo v besedilu sliko">s sliko</Chip>
                <Chip active={img === 'without'} onClick={() => setImg(img === 'without' ? '' : 'without')} title="Naloge brez slike">brez slike</Chip>
                <Chip active={img === 'missing'} color="#c0392b" onClick={() => setImg(img === 'missing' ? '' : 'missing')}
                  title="Naloga omenja sliko (»na sliki«, »kot kaže slika«, [slika: …] ali oznaka »manjka slika«), slike pa nima">manjka slika ({tasks.filter(missingImage).length})</Chip>
              </Row>
              <Row label="Razvrsti">
                <Chip active={sort === 'plan'} onClick={() => setSort('plan')} title="Po poglavjih in podpoglavjih učnega načrta">po učnem načrtu</Chip>
                <Chip active={sort === 'created'} onClick={() => setSort('created')} title="Najnovejše dodane naloge na vrhu">nazadnje dodane</Chip>
                <Chip active={sort === 'updated'} onClick={() => setSort('updated')} title="Nazadnje urejene naloge na vrhu">nazadnje spremenjene</Chip>
              </Row>
              <Row label="Ostalo">
                <select value={source} onChange={e => setSource(e.target.value)} style={{ ...input, padding: '3px 6px', fontSize: '12px' }}>
                  <option value="">vsi viri</option>
                  {SOURCES.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                <Chip active={status === 'verified'} onClick={() => setStatus(status === 'verified' ? '' : 'verified')}>preverjene</Chip>
                <Chip active={status === 'draft'} color="#b7791f" onClick={() => setStatus(status === 'draft' ? '' : 'draft')}>osnutki</Chip>
                <Chip active={onlyMin} onClick={() => setOnlyMin(!onlyMin)} title="Naloge, ki preverjajo vsaj en minimalni standard znanja">minimalni standardi (M)</Chip>
                <Chip active={noTopic} onClick={() => setNoTopic(!noTopic)} title="Naloge brez podpoglavja (tudi tiste, ki so povezane samo s poglavjem ali z ukinjenim podpoglavjem)">brez podpoglavja</Chip>
                <Chip active={unlinked} onClick={() => setUnlinked(!unlinked)} title="Naloge, ki niso povezane z nobenim poglavjem ali podpoglavjem">nepovezane z učnim načrtom</Chip>
                {anyFilter && <button onClick={reset} style={{ ...btn(), padding: '3px 9px', fontSize: '11px' }}>počisti filtre</button>}
              </Row>
            </div>

            {error && <p style={{ color: '#c0392b', fontSize: '13px' }}>{error}</p>}
            {building && <BuildTest pool={filtered} defaultTitle={defaultQuizTitle} onClose={() => setBuilding(false)} />}
            {loaded && (
              <>
                <TaskList tasks={[]} leading={<>
              <span style={{ fontSize: '13px', color: 'var(--muted)' }}>
                {loaded ? <>{anyFilter ? `${filtered.length} od ${tasks.length} nalog` : `${tasks.length} ${plural(tasks.length, 'naloga', 'nalogi', 'naloge', 'nalog')}`}</> : 'Nalagam …'}
              </span>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' }}>
                <input type="checkbox" checked={allSelected} disabled={!filtered.length} onChange={e => setMany(filtered.map(t => t.id), e.target.checked)} />
                izberi vse{anyFilter ? ' (v filtru)' : ''}
              </label>
              {!picker && <ImportJsonTasks />}
              {!picker && (
                <button onClick={downloadAiGuide} style={btn()}
                  title="Prenesi navodila (JSON) za AI: kako pripraviti nove ali pregledati in dopolniti naloge iz drugih virov, da jih uvoziš z »⬆ Uvozi ZIP« — z vsemi metapodatki in katalogom poglavij, podpoglavij in standardov">
                  ⬇ Navodila za AI
                </button>
              )}
              {!picker && (() => {
                const chosen = orderTasks(tasks.filter(t => selected.has(t.id)));
                const list = chosen.length ? chosen : orderTasks(tasks);
                return (
                  <button onClick={() => { setZipBusy(true); setZipNote(null); void downloadTasksZip(list).then(r => setZipNote(r.missing ? `${r.missing} slik ni bilo mogoče prenesti — ostale so kot povezava.` : null)).finally(() => setZipBusy(false)); }}
                    disabled={!list.length || zipBusy}
                    title={chosen.length ? 'Izvozi obkljukane naloge v ZIP: naloge.json (enačbe, rešitve, metapodatki, povezave) + mapa slike/' : 'Nič ni obkljukano: izvozi VSE naloge v bazi v ZIP (varnostna kopija s slikami)'}
                    style={{ ...btn(), opacity: list.length && !zipBusy ? 1 : 0.45 }}>
                    {zipBusy ? 'Pripravljam ZIP …' : `⬇ Izvozi ZIP (${chosen.length ? list.length : `vse ${list.length}`})`}
                  </button>
                );
              })()}
              {zipNote && <span style={{ fontSize: '12px', color: '#b7791f' }}>{zipNote}</span>}
              {!picker && duplicates.length > 0 && (
                <button onClick={() => void dedup()} disabled={dedupBusy}
                  style={{ ...btn(), color: '#b7791f', borderColor: '#ecd9a8', opacity: dedupBusy ? 0.5 : 1 }}>
                  {dedupBusy ? 'Odstranjujem …' : `⚠ ${duplicates.length} dvojnikov — odstrani`}
                </button>
              )}
              {!picker && selectedInView.length > 0 && (
                <button onClick={() => void deleteSelected(selectedInView.map(t => t.id))} disabled={delBusy}
                  title="Trajno izbriše obkljukane naloge, ki so trenutno vidne (izbor iz drugih poglavij ostane)"
                  style={{ ...btn(), color: '#c0392b', borderColor: '#e8b4ad', opacity: delBusy ? 0.5 : 1 }}>
                  {delBusy ? 'Brišem …' : `🗑 Izbriši izbrane v pogledu (${selectedInView.length})`}
                </button>
              )}
            </>} extraAction={picker ? undefined : (<button onClick={() => setBuilding(true)} disabled={!filtered.length}
                title="Iz nalog v trenutnem filtru sestavi kviz: število nalog, delež po taksonomiji in obliki odgovora, iz baze ali generirano (AI)"
                style={{ ...btn(true), padding: '7px 14px', opacity: filtered.length ? 1 : 0.45, cursor: filtered.length ? 'pointer' : 'not-allowed' }}>
                🧪 Generiraj kviz
              </button>)} emptyText={anyFilter && !ordered.length ? 'Ni nalog, ki ustrezajo filtrom.' : !tasks.length ? 'Baza je še prazna. Dodaj prvo nalogo.' : undefined} />
                {sort !== 'plan' ? (
                  <section style={{ marginTop: '26px' }}>
                    <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '24px', fontWeight: 400, color: 'var(--ink)', margin: '0 0 10px', borderBottom: '1px solid var(--hairline)', paddingBottom: '6px' }}>
                      {sort === 'created' ? 'Nazadnje dodane' : 'Nazadnje spremenjene'} <span style={{ fontSize: '15px', color: 'var(--muted)' }}>· {ordered.length}</span>
                    </h2>
                    <TaskList tasks={ordered} showAdd={false} flat showDate />
                  </section>
                ) : (() => {
                  let n = 0;
                  return groups.map(g => (
                    <section key={g.chapter} style={{ marginTop: '26px' }}>
                      <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '24px', fontWeight: 400, color: 'var(--ink)', margin: '0 0 10px', borderBottom: '1px solid var(--hairline)', paddingBottom: '6px' }}>
                        {g.chapter}
                      </h2>
                      {g.topics.map(sub => {
                        const start = n; { const ids = new Set(sub.tasks.map(x => x.id)); n += sub.tasks.filter(x => !isNested(x, ids)).length; }
                        return (
                          <div key={sub.key || 'none'} style={{ marginBottom: '18px' }}>
                            {sub.title && (
                              <h3 style={{ fontFamily: 'var(--font-sans)', fontSize: '13px', fontWeight: 600, color: 'var(--forest)', margin: '0 0 8px' }}>
                                {sub.title} <span style={{ fontWeight: 400, color: 'var(--muted)' }}>· {sub.tasks.length}</span>
                              </h3>
                            )}
                            {(() => {
                              // naloge iste oblike odgovora skupaj (z oznako), znotraj po težavnosti in Bloomu (orderTasks)
                              const ids = new Set(sub.tasks.map(x => x.id));
                              const byId = new Map(sub.tasks.map(x => [x.id, x]));
                              const runs: { kind: string; tasks: Task[] }[] = [];
                              for (const x of sub.tasks) {
                                const root = isNested(x, ids) ? byId.get(x.parent_id!)! : x;
                                const kind = answerGroupOf(root.answer_kind);
                                const last = runs[runs.length - 1];
                                if (last && last.kind === kind) last.tasks.push(x); else runs.push({ kind, tasks: [x] });
                              }
                              let k = start;
                              return runs.map((r, ri) => {
                                const s0 = k; k += r.tasks.filter(x => !isNested(x, ids)).length;
                                return (
                                  <div key={`${r.kind}-${ri}`} style={{ marginBottom: '8px' }}>
                                    {runs.length > 1 && (
                                      <div style={{ fontFamily: 'var(--font-sans)', fontSize: '11px', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--muted)', margin: '6px 0 5px' }}>
                                        {ANSWER_GROUPS.find(a => a.id === r.kind)?.name ?? r.kind} <span style={{ fontWeight: 400 }}>· {r.tasks.length}</span>
                                      </div>
                                    )}
                                    <TaskList tasks={r.tasks} hideTopic={sub.key} hideChapter={g.chapterKey} showAdd={false} startIndex={s0} />
                                  </div>
                                );
                              });
                            })()}
                          </div>
                        );
                      })}
                    </section>
                  ));
                })()}
              </>
            )}
          </>
        )}
      </div>
      {picker && (
        <div style={{ position: 'sticky', bottom: 0, zIndex: 5, background: 'var(--canvas)', borderTop: '1px solid var(--hairline)', boxShadow: '0 -4px 18px rgba(0,0,0,.08)', padding: '10px 32px', display: 'flex', alignItems: 'center', gap: '12px', fontFamily: 'var(--font-sans)' }}>
          <span style={{ fontSize: '13px', color: 'var(--forest)', fontWeight: 600 }}>Izbrano: {pickedTasks.length}</span>
          <span style={{ flex: 1 }} />
          <button onClick={picker.onClose} style={btn()}>Prekliči</button>
          <button onClick={() => picker.onAdd(pickedTasks)} disabled={!pickedTasks.length}
            style={{ ...btn(true), padding: '7px 16px', opacity: pickedTasks.length ? 1 : 0.45, cursor: pickedTasks.length ? 'pointer' : 'not-allowed' }}>
            + Dodaj v kviz ({pickedTasks.length})
          </button>
        </div>
      )}
    </div>
  );
}
