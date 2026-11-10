import { describe, it, expect, vi } from 'vitest';
import { processStepDeliveries } from './step-delivery.js';
import type { LineClient } from '@line-crm/line-sdk';

/**
 * A step's on_reach_tag_id must behave like any other automatic tag attach:
 * a tag_added scenario triggered by that tag gets enrolled. Production relied
 * on this to chain "来店後フォロー" (last step tags 状態:離脱リスク) into
 * "復帰喚起" (triggered by 状態:離脱リスク); with a bare INSERT the chained
 * scenario never started.
 */

const REACH_TAG = 'tag-at-risk';
const CHAINED_SCENARIO = 'sc-comeback';

function reachTagMockDb(opts: { tagAlreadyPresent: boolean }) {
  const enrollments: { friendId: string; scenarioId: string }[] = [];
  const tagInserts: { friendId: string; tagId: string }[] = [];

  const db = {
    prepare: (sql: string) => {
      const stmt = (args: unknown[]) => ({
        first: async () => {
          if (sql.includes('FROM friends')) {
            return {
              id: 'f1',
              line_user_id: 'U1',
              display_name: 'Test',
              is_following: 1,
              user_id: null,
              metadata: null,
              line_account_id: null,
            };
          }
          if (sql.includes('delivery_mode FROM scenarios')) return { delivery_mode: 'relative' };
          if (sql.includes('FROM scenario_steps') && sql.includes('LIMIT 1')) {
            return { step_order: 1, delay_minutes: 1440, offset_days: null, offset_minutes: null, delivery_time: null };
          }
          if (sql.includes('SELECT * FROM friend_scenarios WHERE id')) return { id: args[0] };
          return null; // incl. "already enrolled?" lookup → not enrolled
        },
        all: async () => {
          if (sql.includes('FROM friend_scenarios')) {
            return {
              results: [
                {
                  id: 'fs1',
                  friend_id: 'f1',
                  scenario_id: 'sc-followup',
                  current_step_order: 1,
                  status: 'active',
                  next_delivery_at: '2026-01-01T00:00:00+09:00',
                  started_at: '2026-01-01T00:00:00+09:00',
                },
              ],
            };
          }
          if (sql.includes('FROM scenario_steps')) {
            return {
              results: [1, 2].map((order) => ({
                id: `step-${order}`,
                scenario_id: 'sc-followup',
                step_order: order,
                message_type: 'text',
                message_content: `msg ${order}`,
                template_id: null,
                delay_minutes: 10,
                offset_days: null,
                offset_minutes: null,
                delivery_time: null,
                condition_type: null,
                condition_value: null,
                next_step_on_false: null,
                on_reach_tag_id: order === 2 ? REACH_TAG : null,
              })),
            };
          }
          if (sql.includes('FROM scenarios s')) {
            return {
              results: [
                { id: CHAINED_SCENARIO, trigger_type: 'tag_added', trigger_tag_id: REACH_TAG, is_active: 1 },
                { id: 'sc-other', trigger_type: 'tag_added', trigger_tag_id: 'some-other-tag', is_active: 1 },
              ],
            };
          }
          return { results: [] };
        },
        run: async () => {
          if (sql.includes("SET status = 'delivering'")) return { meta: { changes: 1 } };
          if (sql.includes('INTO friend_tags')) {
            tagInserts.push({ friendId: args[0] as string, tagId: args[1] as string });
            return { meta: { changes: opts.tagAlreadyPresent ? 0 : 1 } };
          }
          if (sql.includes('INTO friend_scenarios')) {
            enrollments.push({ friendId: args[1] as string, scenarioId: args[2] as string });
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        },
      });
      return { bind: (...args: unknown[]) => stmt(args), ...stmt([]) };
    },
  } as unknown as D1Database;

  return { db, enrollments, tagInserts };
}

function lineClient(): LineClient {
  return { pushMessage: vi.fn(async () => ({})) } as unknown as LineClient;
}

describe('step on_reach_tag_id', () => {
  it('enrolls the friend in the tag_added scenario triggered by the reached tag', async () => {
    const { db, enrollments, tagInserts } = reachTagMockDb({ tagAlreadyPresent: false });

    await processStepDeliveries(db, lineClient());

    expect(tagInserts).toEqual([{ friendId: 'f1', tagId: REACH_TAG }]);
    expect(enrollments).toEqual([{ friendId: 'f1', scenarioId: CHAINED_SCENARIO }]);
  });

  it('does not re-enroll when the friend already had the tag', async () => {
    const { db, enrollments } = reachTagMockDb({ tagAlreadyPresent: true });

    await processStepDeliveries(db, lineClient());

    expect(enrollments).toEqual([]);
  });
});
