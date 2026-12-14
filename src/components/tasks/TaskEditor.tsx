'use client';

import { useState, useMemo, useRef } from 'react';
import RichField from '@/components/RichField';
import DecimalInput from '@/components/DecimalInput';
import { isRichEmpty, sanitizeRichHtml } from '@/lib/richText';
import { parseNumber } from '@/lib/quiz/scoring';
import {
  BLOOM, DIFFICULTY, ANSWER_GROUPS, answerGroupOf, SOURCES, emptyTask, isChoice, correctIds, LETTERS,
  type TaskDraft, type TaskOption, type AnswerKind,
} from '@/lib/tasks/types';
import { splitChoices, stripDuplicateChoices } from '@/lib/tasks/choices';
import { topicsOf, topicInfo, topicLabel, chapterInfo, allCurricula } from '@/lib/tasks/topics';
import { Chip, Rich, btn, tinyLabel, input } from './ui';
import { downscaleImage } from '@/lib/quiz/image';
import { gapWords, matchColumns, matchHorizontal, isPair, taskHtml, labelCells, matchBubbles, MAX_MATCH_BUBBLES } from '@/lib/tasks/display';

const uid = () => crypto.randomUUID();

function problemsOf(t: TaskDraft): string[] {
  const p: string[] = [];
  if (isRichEmpty(t.body)) p.push('vpiši besedilo naloge');
  if (isChoice(t.answer_kind)) {
    const filled = (t.options ?? []).filter(o => o.text.trim());
    if (filled.length < 2) p.push('potrebni sta vsaj 2 možnosti');
    if (!correctIds(t).some(id => filled.some(o => o.id === id))) p.push(t.answer_kind === 'multi' ? 'označi vsaj eno pravilno možnost' : 'označi pravilno možnost');
  }
  if (t.answer_kind === 'numeric' && parseNumber(t.correct ?? '') === null) p.push('vpiši pravilno številsko vrednost');
  if (t.answer_kind === 'gap' && !gapWords(t.body).length) p.push('manjkajočo besedo zapiši v dvojnih oglatih oklepajih, npr. [[newton]]');
  if (t.answer_kind === 'label' && !labelCells(t.options).length) p.push('dodaj vsaj eno sliko ali besedno zvezo');
  if (t.answer_kind === 'match' && matchColumns(t.options).left.length < 2) p.push('vpiši vsaj 2 para za povezovanje');
  return p;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
      <span style={tinyLabel}>{label}</span>
      {children}
    </div>
  );
}

/** Polje para pri povezovanju oz. polje naloge »poimenuj«: besedilo in/ali slika (gumb 🖼, lepljenje ali spuščanje slike v polje). */
function PairCell({ text, img, placeholder, onText, onImg }: {
  text: string; img?: string; placeholder: string; onText: (v: string) => void; onImg: (v: string | undefined) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState(false);
  const take = async (f: File | undefined) => {
    if (!f) return;
    setErr(false);
    try { onImg(await downscaleImage(f)); } catch { setErr(true); }
  };
  const imageIn = (l: FileList) => Array.from(l).find(f => f.type.startsWith('image/'));
  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', gap: '4px', alignItems: 'center' }}
      onDragOver={e => e.preventDefault()}
      onDrop={e => { const f = imageIn(e.dataTransfer.files); if (f) { e.preventDefault(); void take(f); } }}>
      {img && (
        <span style={{ position: 'relative', flexShrink: 0, lineHeight: 0 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={img} alt="Vstavljena slika" style={{ height: '44px', maxWidth: '80px', objectFit: 'contain', background: '#fff', border: '1px solid var(--hairline)', borderRadius: '4px' }} />
          <button type="button" title="Odstrani sliko" aria-label="Odstrani sliko" onClick={() => { if (window.confirm('Odstranim sliko?')) onImg(undefined); }}
            style={{ position: 'absolute', top: '-6px', right: '-6px', width: '18px', height: '18px', lineHeight: '14px', padding: 0, borderRadius: '50%', border: '1px solid var(--hairline)', background: '#fff', color: '#c0392b', cursor: 'pointer', fontSize: '12px' }}>×</button>
        </span>
      )}
      <input value={text} placeholder={img ? 'Besedilo ob sliki (neobvezno)' : placeholder} onChange={e => onText(e.target.value)}
        onPaste={e => { const f = imageIn(e.clipboardData.files); if (f && !e.clipboardData.getData('text/plain')) { e.preventDefault(); void take(f); } }}
        style={{ ...input, flex: 1, minWidth: 0 }} />
      <button type="button" title={img ? 'Zamenjaj sliko' : 'Vstavi sliko'} aria-label={img ? 'Zamenjaj sliko' : 'Vstavi sliko'} onClick={() => file.current?.click()}
        style={{ ...btn(), padding: '4px 7px', ...(err ? { borderColor: '#c0392b' } : {}) }}>🖼</button>
      {err && <span style={{ fontSize: '11px', color: '#c0392b' }}>Slike ni bilo mogoče prebrati</span>}
      <input ref={file} type="file" accept="image/*" hidden onChange={e => { void take(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}

/** Urejevalnik naloge iz baze. `fixedTopic` = odprto iz podpoglavja učnega načrta (že povezano). */
export default function TaskEditor({ initial, fixedTopic, onSave, onCancel, saveLabel, altSave }: {
  initial?: TaskDraft;
  fixedTopic?: string;
  onSave: (draft: TaskDraft) => Promise<unknown>;
  onCancel: () => void;
  /** besedilo glavnega gumba (privzeto »Shrani« / »Dodaj nalogo«) */
  saveLabel?: string;
  /** drug način shranjevanja (npr. »Shrani kot novo različico«) */
  altSave?: { label: string; title?: string; onSave: (draft: TaskDraft) => Promise<unknown> };
}) {
  const [t, setT] = useState<TaskDraft>(() => {
    const base = initial ?? emptyTask(fixedTopic ? { topics: [fixedTopic], curriculum: fixedTopic.split(':')[0] } : {});
    return stripDuplicateChoices(base) ?? base; // možnosti A–D so v poljih spodaj, ne še enkrat v besedilu
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tagText, setTagText] = useState((initial?.tags ?? []).join(', '));
  const [pickCurr, setPickCurr] = useState(t.curriculum ?? allCurricula()[0]?.id ?? '');
  const [pickChapter, setPickChapter] = useState('');
  const up = (patch: Partial<TaskDraft>) => setT(prev => ({ ...prev, ...patch }));
  const problems = problemsOf(t);

  const horizontal = matchHorizontal(t.options);
  const setHorizontal = (h: boolean) => up({ options: (t.options ?? []).map(o => ({ ...o, dir: h ? 'h' as const : undefined })) });
  // funkcijsko, ker se slika obdeluje asinhrono (vmes lahko uporabnik že piše naprej)
  const setPair = (id: string, patch: Partial<TaskOption>) => setT(prev => ({ ...prev, options: (prev.options ?? []).map(x => (x.id === id ? { ...x, ...patch } : x)) }));

  const setKind = (k: AnswerKind) => {
    if (k === 'match') up({ answer_kind: k, options: t.answer_kind === 'match' && t.options?.length ? t.options : [0, 1, 2].map(() => ({ id: uid(), text: '', match: '' })), correct: null });
    else if (k === 'label') up({ answer_kind: k, options: t.answer_kind === 'label' && t.options?.length ? t.options : [0, 1, 2].map(() => ({ id: uid(), text: '', match: '' })), correct: null });
    else if (k === 'gap') up({ answer_kind: k, options: null, correct: null });
    else if (k === 'tf') up({ answer_kind: k, options: [{ id: uid(), text: 'Drži' }, { id: uid(), text: 'Ne drži' }], correct: null });
    else if (k === 'mc' || k === 'multi') {
      const keep = (t.answer_kind === 'mc' || t.answer_kind === 'multi') && t.options;
      const hasText = (t.options ?? []).some(o => o.text.trim());
      // besedilo že vsebuje »A) … B) …« in polja za možnosti so prazna → možnosti preselimo v polja (nič se ne izgubi)
      const sp = !hasText ? splitChoices(t.body) : null;
      if (sp) up({ answer_kind: k, body: sp.stem, options: sp.options.map(text => ({ id: uid(), text })), correct: null });
      else {
        // mc ↔ multi: pravilne možnosti ostanejo (multi → mc obdrži prvo)
        const ids = keep ? correctIds(t) : [];
        up({ answer_kind: k, options: keep ? t.options : [0, 1, 2, 3].map(() => ({ id: uid(), text: '' })), correct: !ids.length ? null : k === 'multi' ? ids.join(',') : ids[0] });
      }
    }
    else up({ answer_kind: k, options: null, correct: k === 'numeric' ? (t.answer_kind === 'numeric' ? t.correct : '') : null });
  };

  // Predmet → poglavje (po razredih) → podpoglavje, vse iz učnega načrta
  const chapterOptions = useMemo(() => {
    const byGrade = new Map<number, { key: string; label: string }[]>();
    for (const tp of topicsOf(pickCurr)) {
      const g = tp.grade ?? 0;
      const list = byGrade.get(g) ?? [];
      if (!list.some(c => c.key === tp.chapterKey)) list.push({ key: tp.chapterKey, label: tp.chapter });
      byGrade.set(g, list);
    }
    return [...byGrade.entries()];
  }, [pickCurr]);
  const topicOptions = useMemo(() => topicsOf(pickCurr).filter(tp => tp.chapterKey === pickChapter), [pickCurr, pickChapter]);
  const topicStandards = t.topics.flatMap(k => (topicInfo(k)?.standards ?? []).map(s => ({ ...s, topic: k })));

  const save = async (handler: (draft: TaskDraft) => Promise<unknown> = onSave) => {
    if (problems.length || busy) return;
    setBusy(true); setError(null);
    try {
      const tags = tagText.split(',').map(s => s.trim()).filter(Boolean);
      const clean = (h: string | null) => (h && !isRichEmpty(h) ? sanitizeRichHtml(h).html : null);
      await handler({ ...t, tags, body: sanitizeRichHtml(t.body).html, answer: clean(t.answer), solution: clean(t.solution) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    // urejevalnik je obarvan (svetlo modra podlaga, moder rob), da je jasno vidno, katera naloga se ureja
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontFamily: 'var(--font-sans)',
      background: '#e9f1fb', border: '2px solid #6f9bd1', borderRadius: 'var(--r-md)', padding: '14px 16px 16px', boxShadow: '0 4px 18px rgba(31,79,138,0.14)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '-2px 0 2px', fontSize: '12px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#1f4f8a' }}>
        <span style={{ fontSize: '14px' }}>✎</span>{initial?.id ? 'Urejanje naloge' : 'Nova naloga'}
      </div>
      <Field label="Oblika odgovora">
        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
          {ANSWER_GROUPS.map(a => (
            <Chip key={a.id} active={answerGroupOf(t.answer_kind) === a.id} title={a.hint}
              onClick={() => { if (answerGroupOf(t.answer_kind) !== a.id) setKind(a.id); }}>
              {a.name}
            </Chip>
          ))}
        </div>
        {answerGroupOf(t.answer_kind) === 'open' && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--body)', marginTop: '6px', cursor: 'pointer' }}>
            <input type="checkbox" checked={t.answer_kind === 'numeric'} onChange={e => setKind(e.target.checked ? 'numeric' : 'open')} />
            odgovor je število (vrednost, toleranca, enota — v kvizu se točkuje samodejno)
          </label>
        )}
      </Field>

      <Field label={isChoice(t.answer_kind) ? 'Vprašanje (možnosti A–D so spodaj)' : t.answer_kind === 'gap' ? 'Besedilo — manjkajočo besedo ali besedno zvezo zapiši v [[dvojnih oglatih oklepajih]]' : t.answer_kind === 'match' ? 'Navodilo (npr. »Poveži pojem z ustrezno enoto.«) — pari so spodaj' : t.answer_kind === 'label' ? 'Navodilo (npr. »Poimenuj orodja na slikah.«) — slike so spodaj' : 'Besedilo naloge'}>
        <RichField value={t.body} onChange={v => up({ body: v })} minHeight={isChoice(t.answer_kind) ? 40 : 70} allowImage onSubmit={() => void save()}
          placeholder="Besedilo naloge … (prilepi lahko iz Worda — enačbe, ulomki, x², √ ostanejo; sliko ali posnetek zaslona prilepiš kar sem)" />
      </Field>

      {isChoice(t.answer_kind) && (
        <Field label={t.answer_kind === 'multi' ? 'Možnosti — označi vse pravilne (lahko jih je več)' : 'Možnosti — označi pravilno'}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
            {(t.options ?? []).map((o, i) => {
              const right = correctIds(t).includes(o.id);
              return (
                <div key={o.id} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <button type="button" onClick={() => up({ correct: t.answer_kind === 'multi' ? (right ? correctIds(t).filter(x => x !== o.id) : [...correctIds(t), o.id]).join(',') || null : o.id })} title={right ? 'Pravilen odgovor' : 'Označi kot pravilen'}
                    style={{ width: '28px', height: '28px', flexShrink: 0, borderRadius: '50%', cursor: 'pointer', fontSize: '12px', fontWeight: 700,
                      border: `2px solid ${right ? 'var(--green-ok)' : 'var(--hairline)'}`, background: right ? 'var(--green-ok)' : 'transparent', color: right ? '#fff' : 'var(--muted)' }}>
                    {right ? '✓' : LETTERS[i]}
                  </button>
                  <input value={o.text} disabled={t.answer_kind === 'tf'} placeholder={`Možnost ${LETTERS[i]}`}
                    onChange={e => up({ options: t.options!.map(x => (x.id === o.id ? { ...x, text: e.target.value } : x)) })}
                    style={{ ...input, flex: 1, borderColor: right ? 'var(--green-ok)' : 'var(--hairline)' }} />
                  {(t.answer_kind === 'mc' || t.answer_kind === 'multi') && t.options!.length > 2 && (
                    <button type="button" onClick={() => up({ options: t.options!.filter(x => x.id !== o.id), correct: t.answer_kind === 'multi' ? (correctIds(t).filter(x => x !== o.id).join(',') || null) : right ? null : t.correct })}
                      style={{ ...btn(), padding: '4px 8px', color: '#c0392b' }}>×</button>
                  )}
                </div>
              );
            })}
            {(t.answer_kind === 'mc' ? (t.options?.length ?? 0) < 6 : t.answer_kind === 'multi' && (t.options?.length ?? 0) < LETTERS.length) && (
              <button type="button" onClick={() => up({ options: [...(t.options ?? []), { id: uid(), text: '' }] })} style={{ ...btn(), alignSelf: 'flex-start' }}>+ Možnost</button>
            )}
          </div>
        </Field>
      )}

      {t.answer_kind === 'gap' && (
        <div style={{ fontSize: '12px', color: gapWords(t.body).length ? 'var(--green-ok)' : 'var(--muted)', marginTop: '-6px' }}>
          {gapWords(t.body).length
            ? <>Manjkajoče: <b>{gapWords(t.body).join(' · ')}</b> — učenec namesto njih vidi črto ________</>
            : <>Npr. »Enota za silo je [[newton]].« — učenec vidi »Enota za silo je ________.«</>}
        </div>
      )}

      {t.answer_kind === 'match' && (
        <Field label={horizontal ? 'Pari — zgornja vrstica in pripadajoči pojem v spodnji (spodnja vrstica se pri učencu premeša)' : 'Pari — levo pojem, desno pripadajoči pojem (desni stolpec se pri učencu premeša)'}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
            <div style={{ display: 'flex', gap: '4px', alignItems: 'center', marginBottom: '3px' }}>
              <span style={{ fontSize: '12px', color: 'var(--muted)', marginRight: '4px' }}>Postavitev:</span>
              <Chip active={!horizontal} title="Dva stolpca: pojmi levo, pari desno" onClick={() => setHorizontal(false)}>Navpično</Chip>
              <Chip active={horizontal} title="Dve vrstici: pojmi zgoraj, pari spodaj" onClick={() => setHorizontal(true)}>Vodoravno</Chip>
            </div>
            {(() => {
              const tooMany = matchColumns(t.options).right.length > MAX_MATCH_BUBBLES;
              const on = !t.options?.some(o => o.noAuto);
              const b = matchBubbles(t.options);
              return (
                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '12px', color: tooMany ? 'var(--muted)' : 'var(--body)', cursor: tooMany ? 'default' : 'pointer', marginBottom: '3px' }}>
                  <input type="checkbox" checked={on && !tooMany} disabled={tooMany} style={{ marginTop: '2px' }}
                    onChange={e => up({ options: (t.options ?? []).map(o => ({ ...o, noAuto: e.target.checked ? undefined : true })) })} />
                  <span>Samodejno točkuj s skeniranjem (krogci v okvirju z odgovori){tooMany ? ` — največ ${MAX_MATCH_BUBBLES} pojmov ${horizontal ? 'spodaj' : 'desno'}, sicer točke vpišeš ročno`
                    : b ? `: vsaka napaka −0,5 točke; ob vseh napačnih ostane ${String(Math.max(0, t.points - 0.5 * b.rows)).replace('.', ',')} od ${String(t.points).replace('.', ',')} točk` : ''}</span>
                </label>
              );
            })()}
            {(t.options ?? []).map((o, i) => (
              <div key={o.id} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <span style={{ width: '22px', fontSize: '12px', fontWeight: 700, color: 'var(--muted)', textAlign: 'right' }}>{isPair(o) ? `${(t.options ?? []).slice(0, i + 1).filter(isPair).length}.` : ''}</span>
                <PairCell text={o.text} img={o.img} placeholder={`${horizontal ? 'Zgoraj' : 'Levo'} ${i + 1} (prazno = odvečen pojem ${horizontal ? 'spodaj' : 'desno'})`}
                  onText={v => setPair(o.id, { text: v })} onImg={v => setPair(o.id, { img: v })} />
                <span style={{ color: 'var(--muted)' }}>↔</span>
                <PairCell text={o.match ?? ''} img={o.matchImg} placeholder={horizontal ? 'Spodaj' : 'Desno'}
                  onText={v => setPair(o.id, { match: v })} onImg={v => setPair(o.id, { matchImg: v })} />
                {t.options!.length > 2 && (
                  <button type="button" title="Odstrani par" onClick={() => up({ options: t.options!.filter(x => x.id !== o.id) })} style={{ ...btn(), padding: '4px 8px', color: '#c0392b' }}>×</button>
                )}
              </div>
            ))}
            {(t.options?.length ?? 0) < 26 && (
              <button type="button" onClick={() => up({ options: [...(t.options ?? []), { id: uid(), text: '', match: '', ...(horizontal ? { dir: 'h' as const } : {}) }] })} style={{ ...btn(), alignSelf: 'flex-start' }}>+ Par</button>
            )}
            <span style={{ fontSize: '12px', color: 'var(--muted)' }}>Sliko dodaš z gumbom 🖼 ali jo prilepiš v polje; lahko je ob besedilu ali namesto njega. Odvečen pojem (da naloga ni prelahka): {horizontal ? 'zgornje' : 'levo'} polje pusti prazno.</span>
            {matchColumns(t.options).left.length > 0 && (
              <div style={{ marginTop: '4px', overflowX: 'auto' }}>
                <span style={tinyLabel}>Predogled (kot ga vidi učenec)</span>
                <Rich html={taskHtml({ answer_kind: 'match', body: '', options: t.options })} style={{ fontSize: '13px' }} />
              </div>
            )}
          </div>
        </Field>
      )}

      {t.answer_kind === 'label' && (
        <Field label="Polja — slika ali besedna zveza nad črto in pravilen odgovor">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
            {(t.options ?? []).map((o, i) => (
              <div key={o.id} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                <span style={{ width: '22px', fontSize: '12px', fontWeight: 700, color: 'var(--muted)', textAlign: 'right' }}>{i + 1}.</span>
                <PairCell text={o.text} img={o.img} placeholder="Slika 🖼 ali besedna zveza"
                  onText={v => setPair(o.id, { text: v })} onImg={v => setPair(o.id, { img: v })} />
                <span style={{ color: 'var(--muted)' }}>→</span>
                <input value={o.match ?? ''} placeholder="Pravilen odgovor (na črti)" onChange={e => setPair(o.id, { match: e.target.value })} style={{ ...input, flex: 1, minWidth: 0 }} />
                {t.options!.length > 1 && (
                  <button type="button" title="Odstrani polje" onClick={() => { if ((!o.text.trim() && !o.img && !o.match?.trim()) || window.confirm('Odstranim polje?')) up({ options: t.options!.filter(x => x.id !== o.id) }); }} style={{ ...btn(), padding: '4px 8px', color: '#c0392b' }}>×</button>
                )}
              </div>
            ))}
            {(t.options?.length ?? 0) < 12 && (
              <button type="button" onClick={() => up({ options: [...(t.options ?? []), { id: uid(), text: '', match: '' }] })} style={{ ...btn(), alignSelf: 'flex-start' }}>+ Polje</button>
            )}
            <span style={{ fontSize: '12px', color: 'var(--muted)' }}>Sliko dodaš z gumbom 🖼 ali jo prilepiš v polje. Če je na listu vključeno »Premešaj odgovore«, se vrstni red slik premeša.</span>
            {labelCells(t.options).length > 0 && (
              <div style={{ marginTop: '4px' }}>
                <span style={tinyLabel}>Predogled (kot ga vidi učenec)</span>
                <Rich html={taskHtml({ answer_kind: 'label', body: '', options: t.options })} style={{ fontSize: '13px' }} />
              </div>
            )}
          </div>
        </Field>
      )}

      {t.answer_kind === 'numeric' && (
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <Field label="Pravilna vrednost">
            <input value={t.correct ?? ''} inputMode="decimal" placeholder="npr. 9,81" onChange={e => up({ correct: e.target.value })}
              style={{ ...input, width: '130px', borderColor: t.correct && parseNumber(t.correct) === null ? '#c0392b' : 'var(--hairline)' }} />
          </Field>
          <Field label="Toleranca ±">
            <DecimalInput allowEmpty value={t.tolerance} onChange={n => up({ tolerance: n })} style={{ ...input, width: '100px' }} />
          </Field>
          <Field label="Enota">
            <input value={t.unit ?? ''} placeholder="npr. N" onChange={e => up({ unit: e.target.value || null })} style={{ ...input, width: '90px' }} />
          </Field>
        </div>
      )}

      {(t.answer_kind === 'short' || t.answer_kind === 'open') && (
        <Field label="Odgovor / rešitev (neobvezno)">
          <RichField value={t.answer ?? ''} onChange={v => up({ answer: v })} minHeight={36} allowImage placeholder="Končni odgovor" />
        </Field>
      )}

      <Field label="Postopek / namig (neobvezno)">
        <RichField value={t.solution ?? ''} onChange={v => up({ solution: v })} minHeight={36} allowImage placeholder="Postopek reševanja ali namig" />
      </Field>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '12px' }}>
        <Field label="Težavnost">
          <div style={{ display: 'flex', gap: '4px' }}>
            {DIFFICULTY.map(d => <Chip key={d.level} active={t.difficulty === d.level} color={d.color} onClick={() => up({ difficulty: t.difficulty === d.level ? null : d.level })}>{d.name}</Chip>)}
          </div>
        </Field>
        <Field label={`Bloom${t.bloom ? ` — ${BLOOM[t.bloom - 1].name}` : ''}`}>
          <div style={{ display: 'flex', gap: '4px' }}>
            {BLOOM.map(b => <Chip key={b.level} square active={t.bloom === b.level} color={b.color} title={`${b.name} — ${b.hint}`} onClick={() => up({ bloom: t.bloom === b.level ? null : b.level })}>{b.level}</Chip>)}
          </div>
        </Field>
      </div>

      <Field label="Učni načrt — poglavje / podpoglavje">
        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' }}>
          {t.chapters.map(k => {
            const ci = chapterInfo(k);
            return (
              <span key={k} title="Naloga je povezana s poglavjem (brez podpoglavja)" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: 'var(--forest)', border: '1px dashed var(--forest)', borderRadius: '4px', padding: '2px 4px 2px 8px' }}>
                {ci ? `${ci.grade ? `${ci.grade}. r · ` : ''}${ci.label}` : k} <span style={{ color: 'var(--muted)' }}>(poglavje)</span>
                <button type="button" onClick={() => up({ chapters: t.chapters.filter(x => x !== k) })}
                  style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '14px', lineHeight: 1 }}>×</button>
              </span>
            );
          })}
          {t.topics.map(k => (
            <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: 'var(--forest)', border: '1px solid var(--hairline)', borderRadius: '4px', padding: '2px 4px 2px 8px' }}>
              {topicLabel(k)}
              <button type="button" onClick={() => up({ topics: t.topics.filter(x => x !== k), standards: t.standards.filter(id => !topicInfo(k)?.standards.some(s => s.id === id)) })}
                style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '14px', lineHeight: 1 }}>×</button>
            </span>
          ))}
          <select value={pickCurr} onChange={e => { setPickCurr(e.target.value); setPickChapter(''); }} title="Predmet" style={{ ...input, padding: '4px 6px' }}>
            {allCurricula().map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={pickChapter} onChange={e => setPickChapter(e.target.value)} title="Poglavje" style={{ ...input, padding: '4px 6px', maxWidth: '240px' }}>
            <option value="">poglavje …</option>
            {chapterOptions.map(([g, list]) => (
              <optgroup key={g} label={g ? `${g}. razred` : 'brez razreda'}>
                {list.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
              </optgroup>
            ))}
          </select>
          <select value="" disabled={!pickChapter} title="Podpoglavje"
            onChange={e => {
              const k = e.target.value;
              if (k === '__chapter__') { if (!t.chapters.includes(pickChapter)) up({ chapters: [...t.chapters, pickChapter], curriculum: t.curriculum ?? pickCurr }); }
              else if (k && !t.topics.includes(k)) up({ topics: [...t.topics, k], curriculum: t.curriculum ?? pickCurr });
            }}
            style={{ ...input, padding: '4px 6px', maxWidth: '280px', opacity: pickChapter ? 1 : 0.5 }}>
            <option value="">{pickChapter ? '+ dodaj podpoglavje …' : 'najprej izberi poglavje'}</option>
            {pickChapter && !t.chapters.includes(pickChapter) && <option value="__chapter__">★ samo poglavje (brez podpoglavja)</option>}
            {topicOptions.filter(o => !t.topics.includes(o.key)).map(o => (
              <option key={o.key} value={o.key}>{o.number} {o.title}</option>
            ))}
          </select>
        </div>
      </Field>

      {topicStandards.length > 0 && (
        <Field label="Standardi znanja, ki jih naloga preverja">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', maxHeight: '170px', overflowY: 'auto', border: '1px solid var(--hairline)', borderRadius: 'var(--r-sm)', padding: '6px 8px' }}>
            {topicStandards.map(s => (
              <label key={`${s.topic}-${s.id}`} style={{ display: 'flex', gap: '6px', alignItems: 'flex-start', fontSize: '12px', color: 'var(--body)', cursor: 'pointer', lineHeight: 1.4 }}>
                <input type="checkbox" checked={t.standards.includes(s.id)} style={{ marginTop: '2px' }}
                  onChange={e => up({ standards: e.target.checked ? [...t.standards, s.id] : t.standards.filter(x => x !== s.id) })} />
                <span>{s.text.replace(/\*\*/g, '')}{s.minimalni && <b style={{ marginLeft: '4px', color: 'var(--forest)' }}>M</b>}</span>
              </label>
            ))}
          </div>
        </Field>
      )}

      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Field label="Točke">
          <DecimalInput value={t.points} onChange={n => up({ points: n ?? 0 })} style={{ ...input, width: '70px' }} />
        </Field>
        <Field label="Čas (min)">
          <input type="number" min={0} value={t.minutes ?? ''} onChange={e => up({ minutes: e.target.value === '' ? null : Math.max(0, Math.round(Number(e.target.value))) })} style={{ ...input, width: '70px' }} />
        </Field>
        <Field label="Vir">
          <select value={t.source ?? ''} onChange={e => up({ source: e.target.value || null })} style={input}>
            {SOURCES.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Ključniki (z vejico)">
          <input value={tagText} onChange={e => setTagText(e.target.value)} placeholder="npr. gostota, vzgon" style={{ ...input, width: '200px' }} />
        </Field>
        <Field label="Stanje">
          <div style={{ display: 'flex', gap: '4px' }}>
            <Chip active={t.status === 'verified'} onClick={() => up({ status: 'verified' })}>preverjena</Chip>
            <Chip active={t.status === 'draft'} color="#b7791f" onClick={() => up({ status: 'draft' })}>osnutek</Chip>
          </div>
        </Field>
      </div>

      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid var(--hairline)', paddingTop: '10px' }}>
        <button type="button" onClick={() => void save()} disabled={!!problems.length || busy}
          style={{ ...btn(true), opacity: problems.length || busy ? 0.5 : 1, cursor: problems.length || busy ? 'not-allowed' : 'pointer' }}>
          {busy ? 'Shranjujem …' : saveLabel ?? (initial?.id ? 'Shrani' : 'Dodaj nalogo')}
        </button>
        {altSave && (
          <button type="button" onClick={() => void save(altSave.onSave)} disabled={!!problems.length || busy} title={altSave.title}
            style={{ ...btn(), opacity: problems.length || busy ? 0.5 : 1, cursor: problems.length || busy ? 'not-allowed' : 'pointer' }}>
            {altSave.label}
          </button>
        )}
        <button type="button" onClick={onCancel} style={btn()}>Prekliči</button>
        {problems.length > 0 && <span style={{ fontSize: '12px', color: '#b7791f' }}>⚠ {problems.join(' · ')}</span>}
        {error && <span style={{ fontSize: '12px', color: '#c0392b' }}>{error}</span>}
      </div>
    </div>
  );
}
