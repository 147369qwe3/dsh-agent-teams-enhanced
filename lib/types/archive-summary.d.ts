/**
 * Human-readable archive summary.
 *
 * Archiving a team moves its `team.json` (tasks, dependency graph, mailboxes)
 * under `<stateRoot>/archive/<teamId>/` and writes nothing else, so a month
 * later the only way to learn what the team did is to parse JSON by hand. This
 * module renders a bounded Markdown digest next to the archive: who was on the
 * team, which tasks carried a quality gate, which verdicts were recorded, what
 * the review findings were, and which files changed.
 *
 * The renderer is pure: it takes a `TeamState` and returns text. Writing it to
 * disk stays in `state.ts`, and a failure to write must never undo an archive
 * that already succeeded.
 */
import type { TeamState } from './types.ts';
/**
 * Render the archive digest for one team.
 * @param team - the team record as it was archived.
 * @param archivedAt - archive timestamp, defaults to now.
 * @returns Markdown text, bounded to `MAX_SUMMARY_CHARS`.
 */
export declare function archiveSummaryMarkdown(team: TeamState, archivedAt?: Date, archive?: {
    path: string;
    generation: string;
}): string;
