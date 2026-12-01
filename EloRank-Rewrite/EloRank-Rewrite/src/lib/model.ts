export interface Entry {
  id: string;
  source_id: string;
  name: string;
  nationality: string;
  position: string;
  team: string;
  years: number[];
  detail: string;
  signature?: string;
  source: string;
  is_legend: boolean;
  image_url: string | null;
}
export interface Standing {
  id: string;
  current_elo: number;
  wins: number;
  losses: number;
  total_votes: number;
  rank?: number;
}
export type Card = Entry & Standing;
export interface Vote {
  ticket: string;
  winner: string;
  loser: string;
  expires: number;
  actor: string;
  network: string;
}
export interface Receipt {
  winner: string;
  loser: string;
  delta: number;
  winnerElo: number;
  loserElo: number;
  rank: number;
  previousRank: number;
}
export interface Store {
  standings(ids?: string[]): Promise<Standing[]>;
  randomPair(): Promise<string[]>;
  vote(v: Vote): Promise<Receipt>;
}
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function calculateElo(winner: number, loser: number) {
  const difference = winner - loser;
  const scale = Math.min(1, Math.max(0, (Math.abs(difference) - 50) / 350));
  const k = 20 + (difference < 0 ? 20 : -10) * scale;
  const expected = 1 / (1 + 10 ** (-difference / 400));
  return Math.max(1, Math.round(k * (1 - expected)));
}
