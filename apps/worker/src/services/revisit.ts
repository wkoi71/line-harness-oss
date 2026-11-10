import {
  getScenarios,
  getScenarioSteps,
  computeNextDeliveryAt,
  removeTagFromFriend,
  restartFriendScenario,
  stopFriendScenario,
} from '@line-crm/db';

/** JST wall-clock Date → "+09:00" ISO string, the format friend_scenarios stores. */
function toJstIso(jstClock: Date): string {
  return jstClock.toISOString().slice(0, -1) + '+09:00';
}

/**
 * A customer who has already been tagged as visited stamped again on a later
 * business day: they came back, so the post-visit follow-up should count from
 * this visit, not the first one.
 *
 * For every active follow-up scenario triggered by the visit tag:
 *  1. Undo what its reach tags set up — remove each tag its steps attach (e.g.
 *     状態:離脱リスク) and stop any unfinished scenario those tags trigger (the
 *     comeback sequence). The friend is plainly not lapsed.
 *  2. Rewind the friend's enrollment to run again from now, skipping the
 *     first step. The first step is the "thanks for coming" note; repeating it
 *     after every visit reads as spam. Later steps keep their usual timing, as
 *     if the first had gone out on schedule.
 *
 * Best-effort by design: the caller has already committed the stamp.
 */
export async function restartFollowUpOnRevisit(
  db: D1Database,
  friendId: string,
  visitTagId: string,
): Promise<void> {
  const scenarios = await getScenarios(db);
  const followUps = scenarios.filter(
    (s) => s.trigger_type === 'tag_added' && s.is_active && s.trigger_tag_id === visitTagId,
  );

  for (const scenario of followUps) {
    const enrollment = await db
      .prepare(
        `SELECT id FROM friend_scenarios WHERE friend_id = ? AND scenario_id = ?
         ORDER BY started_at DESC LIMIT 1`,
      )
      .bind(friendId, scenario.id)
      .first<{ id: string }>();
    if (!enrollment) continue;

    const steps = await getScenarioSteps(db, scenario.id);
    const [first, second] = steps;
    if (!first || !second) continue;

    const reachTagIds = [...new Set(steps.map((s) => s.on_reach_tag_id).filter((t): t is string => !!t))];
    for (const tagId of reachTagIds) {
      await removeTagFromFriend(db, friendId, tagId);
      for (const chained of scenarios) {
        if (chained.trigger_type === 'tag_added' && chained.trigger_tag_id === tagId) {
          await stopFriendScenario(db, friendId, chained.id);
        }
      }
    }

    const now = new Date(Date.now() + 9 * 60 * 60_000);
    const mode = { delivery_mode: scenario.delivery_mode };
    const firstAt = computeNextDeliveryAt(mode, first, { enrolledAt: now, previousDeliveredAt: now, now });
    const secondAt = computeNextDeliveryAt(mode, second, { enrolledAt: now, previousDeliveredAt: firstAt, now });
    await restartFriendScenario(db, enrollment.id, first.step_order, toJstIso(secondAt));
  }
}
