export type CalendarProblem = "access_lost" | "failed";

export interface CalendarStatus {
  email: string;
  /** Calendar id by staff id. */
  links: Record<string, string>;
  /** Epoch of the last complete sync. */
  syncedAt: number | null;
  problem: CalendarProblem | null;
}
