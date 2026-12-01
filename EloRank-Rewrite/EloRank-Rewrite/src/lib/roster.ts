import raw from "../../data/players.json" with { type: "json" };
import type { Entry } from "./model.ts";
export const roster: Entry[] = raw;
export const byId = new Map(roster.map((p) => [p.id, p]));
export const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
