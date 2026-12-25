import { useMemo, useState } from 'preact/hooks';
import { col, toast, useCol, navigate } from './state';
import { NavBar, NumberRow, Row, SelectRow, SwitchRow, choose, confirm, prompt } from './components';
import type { DeckConfig } from '../core/types';
import { DEFAULT_CONFIG_ID } from '../core/collection';
import { DEFAULT_W, memoryFromSm2, normalizeWeights } from '../core/fsrs';
import { simulateRetention, type SimCard } from '../core/simulator';
import { buildTrainingSet, ignoreReviewsBeforeMs, trainingReviewCount } from '../core/optimizer';
import { CardState } from '../core/types';
import { easyDaysOf } from '../core/scheduler';

function StepsRow(props: { label: string; sub?: string; value: number[]; onChange: (v: number[]) => void }) {
  const fmt = (v: number[]) => v.map((m) => (m >= 1440 && m % 1440 === 0 ? `${m / 1440}d` : m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`)).join(' ');
  const [text, setText] = useState(fmt(props.value));
  const [err, setErr] = useState(false);
  const commit = () => {
    const parts = text.trim().split(/[\s,]+/).filter(Boolean);
    const out: number[] = [];
    for (const p of parts) {
      const m = /^(\d+(?:\.\d+)?)([smhd]?)$/i.exec(p);
      if (!m) return setErr(true);
      const n = Number(m[1]);
      const unit = m[2].toLowerCase() || 'm';
      out.push(unit === 's' ? n / 60 : unit === 'h' ? n * 60 : unit === 'd' ? n * 1440 : n);
    }
    setErr(false);
    props.onChange(out);
    setText(fmt(out));
  };
  return (
    <div class="row static">
      <div class="grow">
        <div>{props.label}</div>
        {props.sub && <div class="sub">{props.sub}</div>}
      </div>
      <input
        type="text"
        style={{ width: '130px', minHeight: '36px', padding: '6px 10px', textAlign: 'right', borderColor: err ? 'var(--danger)' : undefined }}
        value={text}
        onInput={(e) => setText((e.target as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </div>
  );
}

export function DeckOptions({ deckId }: { deckId: number }) {
  useCol();
  const deck = col.decks.get(deckId);
  const [optimizing, setOptimizing] = useState<number | null>(null);
  const conf = col.configFor(deckId);
  const users = [...col.decks.values()].filter((d) => d.configId === conf.id).length;
  const set = (patch: Partial<DeckConfig>) => col.saveConfig({ ...conf, ...patch });
  const fsrs = col.settings.scheduler === 'fsrs';
  const sim = useMemo(() => {
    if (!fsrs) return [];
    // Exact preset match, like reschedule-all: child decks on another
    // preset belong to that preset's simulator, not this one.
    const ids = new Set([...col.decks.values()].filter((d) => d.configId === conf.id).map((d) => d.id));
    const w = normalizeWeights(conf.fsrsParams);
    const cards: SimCard[] = [];
    for (const c of col.cards.values()) {
      if (c.state !== CardState.Review || c.suspended || !ids.has(c.odid ?? c.deckId)) continue;
      const mem =
        c.stability && c.difficulty
          ? { stability: c.stability, difficulty: c.difficulty }
          : memoryFromSm2(w, c.ivl, c.ease, conf.historicalRetention ?? 0.9);
      const lastDay = (c.odue ?? c.due) - Math.max(1, c.ivl);
      cards.push({
        stability: mem.stability,
        difficulty: mem.difficulty,
        dueInDays: (c.odue ?? c.due) - col.today,
        elapsedDays: Math.max(0, col.today - lastDay),
      });
    }
    return [0.8, 0.85, 0.9, 0.95].map((retention) =>
      simulateRetention(w, cards, retention, { days: 365, newPerDay: Math.min(conf.newPerDay, 100), maxIvl: conf.maxIvl }),
    );
    // col.version bumps on every collection change, so the table
    // refreshes after Reschedule/Optimize instead of showing the
    // pre-change pool. newPerDay is capped at 100 for the estimate so
    // an extreme setting cannot freeze this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fsrs, conf.id, conf.fsrsParams, conf.newPerDay, conf.maxIvl, conf.historicalRetention, col.version]);
  // The confirmation dialogs promise "Undo reverses it", so the result
  // toast must offer that Undo (#227). Reschedule-all is one undoable
  // transaction, but only when it changed something: with zero changes
  // no undo entry is pushed, and an Undo button would reverse whatever
  // operation came before it. The label check covers the same hazard if
  // another operation lands while the toast is still up.
  const rescheduleToast = (r: { examined: number; changed: number }) => {
    if (r.examined === 0) return toast('No review cards in this preset yet');
    toast(
      `Rescheduled ${r.changed} of ${r.examined} review cards`,
      r.changed > 0
        ? {
            label: 'Undo',
            run: () => {
              if (col.undoLabel === 'Reschedule cards') col.undo();
            },
          }
        : undefined,
    );
  };
  const reschedule = async () => {
    if (
      await confirm(
        'Reschedule cards?',
        'Recompute every review card in this preset from its review history, using the current parameters and desired retention? Some cards may become overdue. Undo reverses it.',
        'Reschedule',
      )
    ) {
      rescheduleToast(col.rescheduleAllFsrs(conf.id));
    }
  };

  // The revlog the optimizer fits: cards in this preset's decks and
  // their subdecks. The guidance count and the Optimize run share this
  // gathering and the training-set builder, so the count shown is the
  // count fitted (#228).
  const presetRevlog = () => {
    const ids = new Set(
      [...col.decks.values()].filter((d) => d.configId === conf.id).flatMap((d) => col.deckAndChildren(d.id).map((x) => x.id)),
    );
    const cardIds = new Set([...col.cards.values()].filter((c) => ids.has(c.odid ?? c.deckId)).map((c) => c.id));
    return [...col.revlog.values()].filter((r) => cardIds.has(r.cardId));
  };
  const optimizeReviews = useMemo(() => {
    if (!fsrs) return 0;
    const data = buildTrainingSet(presetRevlog(), col.settings.rolloverHour, ignoreReviewsBeforeMs(conf.ignoreReviewsBefore));
    return trainingReviewCount(data);
    // col.version bumps on every collection change, so the count follows
    // new reviews and cutoff edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fsrs, conf.id, conf.ignoreReviewsBefore, col.version]);

  if (!deck) return <div class="empty-state">Deck not found.</div>;

  const optimize = async () => {
    setOptimizing(0);
    try {
      const { runOptimizer } = await import('../core/optimizerClient');
      const res = await runOptimizer(presetRevlog(), col.settings.rolloverHour, {
        initial: normalizeWeights(conf.fsrsParams),
        ignoreBeforeMs: ignoreReviewsBeforeMs(conf.ignoreReviewsBefore),
        onProgress: (f) => setOptimizing(f),
      });
      set({ fsrsParams: res.w });
      toast(`Optimized on ${res.reviews} reviews · log loss ${res.before.toFixed(4)} → ${res.after.toFixed(4)}`);
      if (await confirm('Reschedule cards?', 'Apply the new parameters to every review card in this preset now? Due dates are recomputed from review history and some cards may become overdue. Undo reverses it.', 'Reschedule')) {
        rescheduleToast(col.rescheduleAllFsrs(conf.id));
      }
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setOptimizing(null);
    }
  };

  return (
    <div class="screen">
      <NavBar title="Deck Options" backTo="" add={false} />
      <div class="content">
        <p class="center muted" style="margin:0 0 12px">{deck.name}</p>
        <div class="group-title">Preset</div>
        <div class="group">
          <button
            class="row"
            onClick={async () => {
              const v = await choose(
                'Preset',
                [...col.configs.values()].map((c) => ({ label: `${c.id === conf.id ? '✓ ' : ''}${c.name}`, value: c.id })),
              );
              if (v) col.setDeckConfig(deckId, v);
            }}
          >
            <div class="grow">
              {conf.name}
              <div class="sub">Used by {users} deck{users === 1 ? '' : 's'}</div>
            </div>
            <span class="value">Change</span>
          </button>
          <Row
            onClick={async () => {
              const name = await prompt('New preset', `${conf.name} copy`, { ok: 'Add' });
              if (!name) return;
              const c = col.addConfig(name, conf);
              col.setDeckConfig(deckId, c.id);
            }}
          >
            Clone preset
          </Row>
          <Row
            onClick={async () => {
              const name = await prompt('Rename preset', conf.name, { ok: 'Rename' });
              if (name) set({ name });
            }}
          >
            Rename preset
          </Row>
          <Row onClick={() => col.setDeckConfig(deckId, conf.id, true)}>Apply to all subdecks</Row>
          {conf.id !== DEFAULT_CONFIG_ID && (
            <Row
              class="danger"
              onClick={async () => {
                if (await confirm('Remove preset?', 'Decks using it switch to Default.', 'Remove', true)) col.removeConfig(conf.id);
              }}
            >
              <span style="color:var(--danger)">Remove preset</span>
            </Row>
          )}
        </div>

        <div class="group-title">Daily limits</div>
        <div class="group">
          <NumberRow label="New cards/day" value={conf.newPerDay} min={0} max={9999} onChange={(newPerDay) => set({ newPerDay })} />
          <NumberRow label="Maximum reviews/day" value={conf.revPerDay} min={0} max={99999} onChange={(revPerDay) => set({ revPerDay })} />
        </div>

        <div class="group-title">New cards</div>
        <div class="group">
          <StepsRow label="Learning steps" sub="e.g. 1m 10m, or 10m 1d" value={conf.learnSteps} onChange={(learnSteps) => set({ learnSteps })} />
          {!fsrs && (
            <>
              <NumberRow label="Graduating interval (days)" value={conf.graduatingIvl} min={1} onChange={(graduatingIvl) => set({ graduatingIvl })} />
              <NumberRow label="Easy interval (days)" value={conf.easyIvl} min={1} onChange={(easyIvl) => set({ easyIvl })} />
            </>
          )}
          <SelectRow
            label="Insertion order"
            value={conf.newOrder}
            options={[
              { label: 'Sequential', value: 'due' },
              { label: 'Random', value: 'random' },
            ]}
            onChange={(newOrder) => set({ newOrder })}
          />
          <SelectRow
            label="New card gather order"
            sub="When studying this deck: how new cards are picked from it and its subdecks"
            value={conf.newGather === 'random' ? 'randomCards' : (conf.newGather ?? 'deck')}
            options={[
              { label: 'Deck', value: 'deck' },
              { label: 'Deck, then random notes', value: 'deckRandomNotes' },
              { label: 'Position: lowest first', value: 'lowestPosition' },
              { label: 'Position: highest first', value: 'highestPosition' },
              { label: 'Random notes', value: 'randomNotes' },
              { label: 'Random cards', value: 'randomCards' },
            ]}
            onChange={(newGather) => set({ newGather })}
          />
          <SelectRow
            label="New card sort order"
            sub="How gathered new cards are ordered: card template first puts every first-template card before second-template cards"
            value={conf.newSort ?? 'template'}
            options={[
              { label: 'Card template, then gather order', value: 'template' },
              { label: 'Gather order', value: 'none' },
              { label: 'Card template, then random', value: 'templateRandom' },
              { label: 'Random note, then card template', value: 'randomNoteTemplate' },
              { label: 'Random', value: 'randomCard' },
            ]}
            onChange={(newSort) => set({ newSort })}
          />
          <SelectRow
            label="Review sort order"
            value={conf.reviewSort ?? 'due'}
            options={[
              { label: 'Due date, then random', value: 'due' },
              { label: 'Due date, then deck', value: 'dayDeck' },
              { label: 'Deck, then due date', value: 'deckDay' },
              { label: 'Ascending intervals', value: 'ivlAsc' },
              { label: 'Descending intervals', value: 'ivlDesc' },
              ...(fsrs
                ? [
                    { label: 'Ascending difficulty', value: 'easeDesc' as const },
                    { label: 'Descending difficulty', value: 'easeAsc' as const },
                    { label: 'Ascending retrievability', value: 'retrievabilityAsc' as const },
                    { label: 'Descending retrievability', value: 'retrievabilityDesc' as const },
                  ]
                : [
                    { label: 'Ascending ease', value: 'easeAsc' as const },
                    { label: 'Descending ease', value: 'easeDesc' as const },
                  ]),
              { label: 'Relative overdueness', value: 'relativeOverdueness' },
              { label: 'Random', value: 'random' },
              { label: 'Order added', value: 'added' },
              { label: 'Latest added first', value: 'reverseAdded' },
            ]}
            onChange={(reviewSort) => set({ reviewSort })}
          />
          <SelectRow
            label="New/review order"
            value={conf.newMix}
            options={[
              { label: 'Mix with reviews', value: 'mix' },
              { label: 'Show after reviews', value: 'after' },
              { label: 'Show before reviews', value: 'before' },
            ]}
            onChange={(newMix) => set({ newMix })}
          />
          <SelectRow
            label="Interday learning/review order"
            value={conf.interdayMix ?? 'mix'}
            options={[
              { label: 'Mix with reviews', value: 'mix' },
              { label: 'Show after reviews', value: 'after' },
              { label: 'Show before reviews', value: 'before' },
            ]}
            onChange={(interdayMix) => set({ interdayMix })}
          />
        </div>

        <div class="group-title">Lapses</div>
        <div class="group">
          <StepsRow label="Relearning steps" value={conf.relearnSteps} onChange={(relearnSteps) => set({ relearnSteps })} />
          {!fsrs && (
            <>
              <NumberRow label="Minimum interval" value={conf.minIvl} min={1} onChange={(minIvl) => set({ minIvl })} />
              <NumberRow label="New interval (× old)" value={conf.lapseMult} min={0} max={1} step={0.05} onChange={(lapseMult) => set({ lapseMult })} />
            </>
          )}
          <NumberRow label="Leech threshold (lapses)" value={conf.leechThreshold} min={1} onChange={(leechThreshold) => set({ leechThreshold })} />
          <SelectRow
            label="Leech action"
            value={conf.leechAction}
            options={[
              { label: 'Tag only', value: 'tag' },
              { label: 'Suspend card', value: 'suspend' },
            ]}
            onChange={(leechAction) => set({ leechAction })}
          />
        </div>

        <div class="group-title">Burying</div>
        <div class="group">
          <SwitchRow label="Bury new siblings" checked={conf.buryNew} onChange={(buryNew) => set({ buryNew })} />
          <SwitchRow label="Bury review siblings" checked={conf.buryReview} onChange={(buryReview) => set({ buryReview })} />
          <SwitchRow label="Bury interday learning siblings" checked={conf.buryInterday} onChange={(buryInterday) => set({ buryInterday })} />
        </div>

        <div class="group-title">Easy days</div>
        <div class="group">
          {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((day, i) => (
            <SelectRow
              label={day}
              value={easyDaysOf(conf)[i]}
              options={[
                { label: 'Normal', value: 1 },
                { label: 'Reduced', value: 0.5 },
                { label: 'Minimum', value: 0 },
              ]}
              onChange={(value) => {
                const easyDays = easyDaysOf(conf);
                easyDays[i] = value;
                set({ easyDays });
              }}
            />
          ))}
        </div>
        <p class="group-footer">The load balancer avoids landing reviews on reduced and minimum days. It can be turned off in Settings.</p>

        {fsrs ? (
          <>
            <div class="group-title">FSRS</div>
            <div class="group">
              <NumberRow
                label="Desired retention (%)"
                sub="Preset value. Lower = fewer reviews, more forgetting."
                value={Math.round(conf.desiredRetention * 100)}
                min={70}
                max={99}
                step={1}
                onChange={(percent) => set({ desiredRetention: percent / 100 })}
              />
              {!deck.dyn && (
                <>
                  {/* An unusable stored override schedules as inherit
                      (effectiveDesiredRetention), so it displays as
                      inherit too. */}
                  <SelectRow
                    label="This deck's retention"
                    sub="Overrides the preset for this deck only; subdecks keep their own setting."
                    value={
                      deck.desiredRetention !== undefined &&
                      Number.isFinite(deck.desiredRetention) &&
                      deck.desiredRetention > 0 &&
                      deck.desiredRetention < 1
                        ? 'custom'
                        : 'inherit'
                    }
                    options={[
                      { label: `Inherit preset (${Math.round(conf.desiredRetention * 100)}%)`, value: 'inherit' },
                      { label: 'Custom for this deck', value: 'custom' },
                    ]}
                    onChange={(mode) =>
                      col.setDeckDesiredRetention(deckId, mode === 'custom' ? conf.desiredRetention : undefined)
                    }
                  />
                  {deck.desiredRetention !== undefined &&
                    Number.isFinite(deck.desiredRetention) &&
                    deck.desiredRetention > 0 &&
                    deck.desiredRetention < 1 && (
                    <NumberRow
                      label="Deck desired retention (%)"
                      value={Math.round(deck.desiredRetention * 100)}
                      min={70}
                      max={99}
                      step={1}
                      onChange={(percent) => col.setDeckDesiredRetention(deckId, percent / 100)}
                    />
                  )}
                </>
              )}
              <NumberRow label="Maximum interval (days)" value={conf.maxIvl} min={1} max={36500} onChange={(maxIvl) => set({ maxIvl })} />
              <div class="row static" style="display:block">
                <div class="sub" style="margin-bottom:6px">Parameters {conf.fsrsParams.length ? '' : '(defaults)'}</div>
                <textarea
                  style="min-height:70px;font-family:ui-monospace,monospace;font-size:12px"
                  value={normalizeWeights(conf.fsrsParams).join(', ')}
                  onChange={(e) => {
                    const v = (e.target as HTMLTextAreaElement).value.split(/[\s,]+/).filter(Boolean).map(Number);
                    if (v.length && ![17, 19, 21].includes(v.length)) return toast('Expected 17, 19 or 21 numbers');
                    set({ fsrsParams: v.length ? normalizeWeights(v) : [] });
                  }}
                />
              </div>
              {/* Wraps on phone widths: label on its own line, date
                  input and Clear below, instead of a skinny column. */}
              <div class="row static" style={{ flexWrap: 'wrap' }}>
                <div class="grow" style={{ flex: '1 1 180px' }}>
                  <div>Ignore reviews before</div>
                  <div class="sub">Optimizer only: earlier reviews are excluded from the fit. Leave empty to use the full history.</div>
                </div>
                <input
                  type="date"
                  aria-label="Ignore reviews before"
                  value={conf.ignoreReviewsBefore ?? ''}
                  onChange={(e) => {
                    const v = (e.target as HTMLInputElement).value;
                    set({ ignoreReviewsBefore: ignoreReviewsBeforeMs(v) !== undefined ? v : undefined });
                  }}
                />
                {conf.ignoreReviewsBefore && (
                  <button class="text-btn" onClick={() => set({ ignoreReviewsBefore: undefined })}>
                    Clear
                  </button>
                )}
              </div>
              <button class="row" disabled={optimizing !== null} onClick={() => void optimize()}>
                <div class="grow">
                  {optimizing !== null ? `Optimizing… ${Math.round(optimizing * 100)}%` : 'Optimize parameters'}
                  <div class="sub">
                    Fits FSRS to this preset's review history (runs locally). {optimizeReviews.toLocaleString()} reviews will be
                    used; about 1,000 are recommended before optimizing.
                  </div>
                  {optimizing !== null && (
                    <div class="progress" style="margin-top:8px">
                      <div style={{ width: `${optimizing * 100}%` }} />
                    </div>
                  )}
                </div>
              </button>
              <Row onClick={() => set({ fsrsParams: [] })}>
                <span>Reset parameters to defaults</span>
              </Row>
              <button class="row" onClick={() => void reschedule()}>
                <div class="grow">
                  Reschedule cards
                  <div class="sub">Recompute due dates from review history with the current parameters and retention</div>
                </div>
              </button>
              <div class="row static" style="display:block">
                <div>Retention simulator</div>
                <div class="sub" style="margin-bottom:6px">
                  Estimated workload over the next year for this preset's active review cards plus new cards, at each desired retention. Reviews/day includes new-card first reviews.
                </div>
                <div class="table-scroll">
                  <table class="simple compact">
                    <thead>
                      <tr>
                        <th>Retention</th>
                        <th>Reviews/day</th>
                        <th>Memorized</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sim.map((r) => (
                        <tr key={r.retention}>
                          <td>{Math.round(r.retention * 100)}%</td>
                          <td>{(r.reviewsPerDay + Math.min(conf.newPerDay, 100)).toFixed(1)}</td>
                          <td>{Math.round(r.memorized)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <p class="group-footer">Default parameters: FSRS-6 ({DEFAULT_W.length} weights).</p>
          </>
        ) : (
          <>
            <div class="group-title">Advanced (SM-2)</div>
            <div class="group">
              <NumberRow label="Maximum interval (days)" value={conf.maxIvl} min={1} max={36500} onChange={(maxIvl) => set({ maxIvl })} />
              <NumberRow label="Starting ease" value={conf.startingEase} min={1.31} max={5} step={0.05} onChange={(startingEase) => set({ startingEase })} />
              <NumberRow label="Easy bonus" value={conf.easyBonus} min={1} max={5} step={0.05} onChange={(easyBonus) => set({ easyBonus })} />
              <NumberRow label="Interval modifier" value={conf.ivlModifier} min={0.5} max={2} step={0.05} onChange={(ivlModifier) => set({ ivlModifier })} />
              <NumberRow label="Hard interval" value={conf.hardFactor} min={0.5} max={2} step={0.05} onChange={(hardFactor) => set({ hardFactor })} />
            </div>
          </>
        )}
        <p class="center">
          <button class="text-btn" onClick={() => navigate('settings')}>
            Scheduler: {fsrs ? 'FSRS' : 'SM-2'} (change in Settings)
          </button>
        </p>
      </div>
    </div>
  );
}

export function Presets() {
  useCol();
  return (
    <div class="screen">
      <NavBar title="Presets" backTo="settings" add={false} />
      <div class="content">
        <div class="group">
          {[...col.configs.values()].map((c) => {
            const decks = [...col.decks.values()].filter((d) => d.configId === c.id && !d.dyn);
            return (
              <Row
                sub={`${c.newPerDay} new · ${c.revPerDay >= 9999 ? 'unlimited reviews' : `${c.revPerDay} reviews`} · ${decks.length} deck(s)`}
                chevron
                onClick={async () => {
                  const d = decks[0];
                  if (d) return navigate(`options/${d.id}`);
                  // An unused preset cannot be opened (options are
                  // reached through a deck), so this list is the only
                  // place it can be removed (#227). The Default preset
                  // is never removable.
                  if (c.id === DEFAULT_CONFIG_ID) return toast('No deck uses this preset');
                  if (await confirm('Remove preset?', `No deck uses "${c.name}". Remove it?`, 'Remove', true)) {
                    col.removeConfig(c.id);
                    toast(`Preset "${c.name}" removed`);
                  }
                }}
              >
                {c.name}
              </Row>
            );
          })}
        </div>
      </div>
    </div>
  );
}
