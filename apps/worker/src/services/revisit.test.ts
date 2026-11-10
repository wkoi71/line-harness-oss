import { describe, it, expect, vi, afterEach } from 'vitest';
import { restartFollowUpOnRevisit } from './revisit.js';

const VISIT_TAG = 'tag-visited';
const AT_RISK_TAG = 'tag-at-risk';

const FOLLOW_UP_STEPS = [
  { order: 1, delay: 840, reach: null }, // thanks, next day
  { order: 2, delay: 8640, reach: null }, // day 7
  { order: 3, delay: 33120, reach: null },
  { order: 4, delay: 43200, reach: AT_RISK_TAG },
];

interface Call {
  sql: string;
  args: unknown[];
}

function fakeDb(opts: { enrolled: boolean; delivering?: boolean }) {
  const runs: Call[] = [];
  const db = {
    prepare: (sql: string) => {
      const stmt = (args: unknown[]) => ({
        first: async () => {
          if (sql.includes('FROM friend_scenarios')) return opts.enrolled ? { id: 'fs-followup' } : null;
          return null;
        },
        all: async () => {
          if (sql.includes('FROM scenarios s')) {
            return {
              results: [
                { id: 'sc-followup', trigger_type: 'tag_added', trigger_tag_id: VISIT_TAG, is_active: 1, delivery_mode: 'relative' },
                { id: 'sc-comeback', trigger_type: 'tag_added', trigger_tag_id: AT_RISK_TAG, is_active: 1, delivery_mode: 'relative' },
                { id: 'sc-welcome', trigger_type: 'friend_add', trigger_tag_id: null, is_active: 1, delivery_mode: 'relative' },
              ],
            };
          }
          if (sql.includes('FROM scenario_steps')) {
            const [scenarioId] = args as [string];
            if (scenarioId !== 'sc-followup') return { results: [] };
            return {
              results: FOLLOW_UP_STEPS.map((s) => ({
                id: `step-${s.order}`,
                scenario_id: 'sc-followup',
                step_order: s.order,
                delay_minutes: s.delay,
                offset_days: null,
                offset_minutes: null,
                delivery_time: null,
                on_reach_tag_id: s.reach,
              })),
            };
          }
          return { results: [] };
        },
        run: async () => {
          runs.push({ sql, args });
          const blocked = opts.delivering && sql.includes("status != 'delivering'");
          return { meta: { changes: blocked ? 0 : 1 } };
        },
      });
      return { bind: (...args: unknown[]) => stmt(args), ...stmt([]) };
    },
  } as unknown as D1Database;
  return { db, runs };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('restartFollowUpOnRevisit', () => {
  it('removes the at-risk tag, stops the comeback scenario, and restarts the follow-up after its first step', async () => {
    vi.useFakeTimers();
    // 2026-11-09 21:00 JST
    vi.setSystemTime(new Date('2026-11-09T12:00:00Z'));
    const { db, runs } = fakeDb({ enrolled: true });

    await restartFollowUpOnRevisit(db, 'f1', VISIT_TAG);

    const untag = runs.find((r) => r.sql.includes('DELETE FROM friend_tags'));
    expect(untag?.args).toEqual(['f1', AT_RISK_TAG]);

    const stops = runs.filter((r) => r.sql.includes("status IN ('active', 'paused')"));
    expect(stops.map((r) => r.args.slice(1))).toEqual([['f1', 'sc-comeback']]);

    const restart = runs.find((r) => r.sql.includes('started_at = ?'));
    expect(restart).toBeDefined();
    const [currentStepOrder, nextDeliveryAt, , , id] = restart!.args;
    expect(id).toBe('fs-followup');
    // Step 1 (thanks) counts as already sent, so step 2 is next…
    expect(currentStepOrder).toBe(1);
    // …at its usual time: 840 + 8640 minutes after the visit = 11-16 11:00 JST.
    expect(nextDeliveryAt).toBe('2026-11-16T11:00:00.000+09:00');
  });

  it('does nothing for a friend who was never enrolled in the follow-up', async () => {
    const { db, runs } = fakeDb({ enrolled: false });

    await restartFollowUpOnRevisit(db, 'f1', VISIT_TAG);

    expect(runs).toEqual([]);
  });

  it('ignores scenarios triggered by other tags', async () => {
    const { db, runs } = fakeDb({ enrolled: true });

    await restartFollowUpOnRevisit(db, 'f1', 'some-other-tag');

    expect(runs).toEqual([]);
  });
});
