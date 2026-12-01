import React, { useState } from 'react';
import { css } from '../css';
import { GOLD, CARD, CARD_CLASS } from '../theme';

const INPUT_STYLE = 'background:oklch(0.12 0.06 240);border:1px solid oklch(0.58 0.18 204);border-radius:6px;padding:8px 10px;color:oklch(0.92 0.015 228);font-size:12.5px;font-family:inherit;';

export default function BrainTab({ brainEntities, activeTasks, openEntityDetail, createEntity, setEntityPaused, reorderEntities }) {
  // New-entity form (2026-12-01) -- local to this tab, nothing else needs it
  const [addOpen, setAddOpen] = useState(false);
  const [newIcon, setNewIcon] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [resumeError, setResumeError] = useState('');
  // drag-to-reorder (2026-12-01): which card is being dragged / hovered over
  const [dragId, setDragId] = useState(null);
  const [overId, setOverId] = useState(null);
  const [reorderError, setReorderError] = useState('');
  const endDrag = () => { setDragId(null); setOverId(null); };
  const dropOn = async (targetId) => {
    const dragged = dragId;
    endDrag();
    if (dragged == null || dragged === targetId) return;
    setReorderError('');
    const r = await reorderEntities(dragged, targetId);
    if (!r.ok) setReorderError(r.error);
  };

  const resetForm = () => { setAddOpen(false); setNewIcon(''); setNewName(''); setNewDesc(''); setFormError(''); };
  const submitNew = async () => {
    if (!newName.trim() || saving) return;
    setSaving(true);
    setFormError('');
    const r = await createEntity({ name: newName, icon: newIcon, description: newDesc });
    setSaving(false);
    if (r.ok) resetForm(); else setFormError(r.error);
  };
  const resume = async (e, id) => {
    e.stopPropagation();
    setResumeError('');
    const r = await setEntityPaused(id, false);
    if (!r.ok) setResumeError(r.error);
  };

  const activeEntities = brainEntities.filter((en) => !en.paused);
  const pausedEntities = brainEntities.filter((en) => en.paused);

  const decorated = activeEntities.map((en) => {
    const forEntity = activeTasks.filter((t) => t.entity === en.name.toUpperCase());
    const keyTasks = forEntity.filter((t) => t.key);
    const todayTasks = forEntity.filter((t) => t.timeframe === 'TODAY');
    // what to actually preview on the card: key tasks first (starred, so most
    // important), then today's tasks, deduping anything that's both
    const seen = new Set();
    const highlight = [...keyTasks, ...todayTasks].filter((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
    return {
      ...en,
      open: forEntity.length,
      key: keyTasks.length,
      today: todayTasks.length,
      highlightTasks: highlight.slice(0, 3),
      highlightMore: Math.max(0, highlight.length - 3),
    };
  });

  return (
    <div style={css('flex:1;padding:28px 36px;display:flex;flex-direction:column;gap:22px;')}>
      <div style={css('display:flex;align-items:center;justify-content:space-between;')}>
        <div style={css('font-size:20px;font-weight:700;letter-spacing:-0.01em;')}>
          BRAIN <span style={css('color:oklch(0.55 0.025 228);font-weight:500;')}>{'// '}{activeEntities.length} ENTITIES{pausedEntities.length > 0 ? ' · ' + pausedEntities.length + ' PAUSED' : ''}</span>
        </div>
        <div
          className="elo-btn-hover"
          onClick={() => (addOpen ? resetForm() : setAddOpen(true))}
          style={css('font-size:11px;font-weight:700;letter-spacing:0.06em;padding:8px 14px;border-radius:7px;cursor:pointer;background:' + (addOpen ? 'oklch(0.24 0.08 232)' : 'oklch(0.58 0.18 204)') + ';')}
        >
          {addOpen ? 'CANCEL' : '+ NEW ENTITY'}
        </div>
      </div>

      {addOpen && (
        <div className={CARD_CLASS} style={css(CARD + 'padding:18px 20px;display:flex;flex-direction:column;gap:12px;')}>
          <div style={css('font-size:10px;font-weight:700;letter-spacing:0.1em;color:oklch(0.55 0.025 228);')}>NEW LIFE AREA</div>
          <div style={css('display:flex;gap:10px;align-items:center;flex-wrap:wrap;')}>
            <input
              value={newIcon} onChange={(e) => setNewIcon(e.target.value)} placeholder="📁" maxLength={8}
              title="An emoji for this area (optional)"
              style={css(INPUT_STYLE + 'width:60px;text-align:center;font-size:16px;')}
            />
            <input
              autoFocus value={newName} onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitNew(); if (e.key === 'Escape') resetForm(); }}
              placeholder="Name, e.g. Mr. Fado" maxLength={40}
              style={css(INPUT_STYLE + 'width:240px;')}
            />
            <input
              value={newDesc} onChange={(e) => setNewDesc(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitNew(); }}
              placeholder="One line on what it is (helps the AI file tasks here correctly)"
              style={css(INPUT_STYLE + 'flex:1;min-width:260px;')}
            />
            <div
              className="elo-btn-hover" onClick={submitNew}
              style={css('font-size:11px;font-weight:700;letter-spacing:0.06em;padding:9px 16px;border-radius:7px;cursor:pointer;background:oklch(0.58 0.18 204);' + ((!newName.trim() || saving) ? 'opacity:0.45;cursor:default;' : ''))}
            >
              {saving ? 'CREATING…' : 'CREATE'}
            </div>
          </div>
          {formError && <div style={css('font-size:12px;color:oklch(0.72 0.17 25);')}>{formError}</div>}
        </div>
      )}

      {reorderError && <div style={css('font-size:12px;color:oklch(0.72 0.17 25);')}>{reorderError}</div>}
      <div style={css('display:grid;grid-template-columns:repeat(4, 1fr);gap:20px;')}>
        {decorated.map((en) => (
          <div
            key={en.id}
            className={'elo-entity-card ' + CARD_CLASS}
            draggable
            onDragStart={(e) => { setDragId(en.id); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(en.id)); } catch { /* some browsers restrict this */ } }}
            onDragOver={(e) => { if (dragId != null) { e.preventDefault(); if (overId !== en.id) setOverId(en.id); } }}
            onDrop={(e) => { e.preventDefault(); dropOn(en.id); }}
            onDragEnd={endDrag}
            onClick={() => openEntityDetail(en.id)}
            style={css(CARD + 'padding:24px;cursor:grab;transition:filter 0.15s ease, transform 0.15s ease, opacity 0.15s ease;display:flex;flex-direction:column;' +
              (dragId === en.id ? 'opacity:0.35;' : '') +
              (overId === en.id && dragId !== en.id ? 'outline:2px dashed oklch(0.8 0.19 200);outline-offset:3px;' : ''))}
          >
            <div style={css('display:flex;align-items:center;gap:12px;margin-bottom:12px;')}>
              <div style={css('font-size:26px;')}>{en.icon}</div>
              <div style={css('font-size:18px;font-weight:700;')}>{en.name}</div>
            </div>
            <div style={css('font-size:13px;color:oklch(0.6 0.025 228);margin-bottom:18px;line-height:1.5;')}>{en.desc}</div>
            <div style={css('display:flex;gap:16px;flex-wrap:wrap;')}>
              <div style={css('display:flex;align-items:center;gap:7px;')}>
                <div style={css('width:8px;height:8px;border-radius:50%;background:oklch(0.8 0.19 200);')} />
                <div style={css('font-size:13px;font-weight:600;')}>{en.open} <span style={css('color:oklch(0.55 0.025 228);font-weight:500;')}>OPEN</span></div>
              </div>
              <div style={css('display:flex;align-items:center;gap:7px;')}>
                <div style={css('width:8px;height:8px;border-radius:50%;background:oklch(0.62 0.2 235);')} />
                <div style={css('font-size:13px;font-weight:600;')}>{en.key} <span style={css('color:oklch(0.55 0.025 228);font-weight:500;')}>KEY</span></div>
              </div>
              <div style={css('display:flex;align-items:center;gap:7px;')}>
                <div style={css('width:8px;height:8px;border-radius:50%;background:oklch(0.86 0.17 195);')} />
                <div style={css('font-size:13px;font-weight:600;')}>{en.today} <span style={css('color:oklch(0.55 0.025 228);font-weight:500;')}>TODAY</span></div>
              </div>
            </div>

            {en.highlightTasks.length > 0 && (
              <div style={css('display:flex;flex-direction:column;gap:8px;margin-top:16px;padding-top:16px;border-top:1px solid oklch(0.48 0.14 210);')}>
                {en.highlightTasks.map((t) => (
                  <div key={t.id} style={css('display:flex;align-items:center;gap:8px;min-width:0;')}>
                    <span style={css('flex-shrink:0;font-size:11px;color:' + (t.key ? GOLD : 'oklch(0.62 0.2 235)') + ';')}>{t.key ? '★' : '•'}</span>
                    <span style={css('font-size:12.5px;color:oklch(0.75 0.02 228);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;')}>{t.title}</span>
                  </div>
                ))}
                {en.highlightMore > 0 && (
                  <div style={css('font-size:11px;color:oklch(0.5 0.025 228);')}>+{en.highlightMore} more</div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {activeEntities.length === 0 && (
        <div style={css('color:oklch(0.5 0.025 228);font-size:13px;')}>
          {brainEntities.length === 0 ? 'No entities yet — hit + NEW ENTITY to create your first life area.' : 'Every area is paused — resume one below, or create a new one.'}
        </div>
      )}

      {pausedEntities.length > 0 && (
        <div style={css('display:flex;flex-direction:column;gap:12px;')}>
          <div style={css('font-size:10px;font-weight:700;letter-spacing:0.1em;color:oklch(0.55 0.025 228);')}>
            PAUSED · {pausedEntities.length} <span style={css('font-weight:500;letter-spacing:0.02em;')}>— hidden everywhere else, tasks kept safe until you resume</span>
          </div>
          {resumeError && <div style={css('font-size:12px;color:oklch(0.72 0.17 25);')}>{resumeError}</div>}
          <div style={css('display:grid;grid-template-columns:repeat(4, 1fr);gap:20px;')}>
            {pausedEntities.map((en) => (
              <div
                key={en.id}
                className={'elo-entity-card ' + CARD_CLASS}
                onClick={() => openEntityDetail(en.id)}
                style={css(CARD + 'padding:18px 20px;cursor:pointer;opacity:0.6;transition:filter 0.15s ease, transform 0.15s ease, opacity 0.15s ease;display:flex;flex-direction:column;gap:10px;')}
              >
                <div style={css('display:flex;align-items:center;gap:10px;')}>
                  <div style={css('font-size:22px;filter:grayscale(0.7);')}>{en.icon}</div>
                  <div style={css('font-size:15px;font-weight:700;flex:1;min-width:0;')}>{en.name}</div>
                  <div style={css('font-size:9px;font-weight:700;letter-spacing:0.06em;padding:3px 7px;border-radius:5px;background:oklch(0.3 0.03 228);color:oklch(0.75 0.02 228);')}>PAUSED</div>
                </div>
                {en.desc && <div style={css('font-size:12px;color:oklch(0.6 0.025 228);line-height:1.5;')}>{en.desc}</div>}
                <div
                  className="elo-btn-hover" onClick={(e) => resume(e, en.id)}
                  style={css('align-self:flex-start;font-size:10px;font-weight:700;letter-spacing:0.06em;padding:6px 12px;border-radius:6px;cursor:pointer;background:oklch(0.58 0.18 204);')}
                >
                  ▶ RESUME
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
