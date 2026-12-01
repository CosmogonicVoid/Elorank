import type { Card, Receipt } from "./model.ts";

interface Round {
  cards: Card[];
  label: string;
  ticket: string;
  local: boolean;
}

interface Board {
  players: Card[];
  count: number;
  page: number;
  countries: string[];
  eras: number[];
  local: boolean;
}

const positions: Record<string, string> = {
  GK: "Goalkeeper",
  DF: "Defender",
  MF: "Midfielder",
  FW: "Forward",
};

const flagCodes: Record<string, string> = {
  Argentina: "ar", Australia: "au", Belgium: "be", Brazil: "br",
  Bulgaria: "bg", Cameroon: "cm", Chile: "cl", Colombia: "co",
  "Costa Rica": "cr", Croatia: "hr", Egypt: "eg", England: "gb-eng",
  France: "fr", Germany: "de", Hungary: "hu", Italy: "it",
  "Ivory Coast": "ci", Morocco: "ma", Netherlands: "nl", Norway: "no",
  Poland: "pl", Portugal: "pt", Romania: "ro", Scotland: "gb-sct",
  Senegal: "sn", "South Korea": "kr", Spain: "es", Sweden: "se",
  Ukraine: "ua", Uruguay: "uy", "West Germany": "de",
};

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, c => entities[c]!);
}

function profileLink(id: string): string {
  return "/?" + new URLSearchParams({ player: id });
}

function country(player: Card): string {
  const code = flagCodes[player.nationality];
  const flag = code ? `<img class="flag" src="/flags/${code}.svg" alt="">` : "";
  return `${flag}${esc(player.nationality)}`;
}

function art(player: Card): string {
  const words = player.name.trim().split(/\s+/);
  const initials = words
    .filter((_, i) => i === 0 || i === words.length - 1)
    .map(word => word.charAt(0))
    .join("");

  const image = player.image_url
    ? `<img class="portrait" src="${esc(player.image_url)}" alt="">`
    : "";

  return `<div class="art">
    <span class="initials" aria-hidden="true">${esc(initials)}</span>
    ${image}
  </div>`;
}

function playerCard(player: Card, index: number): string {
  return `<article class="card">
    <div class="card-top">
      <span>${player.is_legend ? "Legend series" : "Player index"}</span>
      <span>${esc(player.position)}</span>
    </div>
    ${art(player)}
    <div class="card-body">
      <p class="country">${country(player)} · ${esc(positions[player.position] || player.position)}</p>
      <h2><a href="${profileLink(player.id)}">${esc(player.name)}</a></h2>
      <p class="detail">${esc(player.detail)}</p>
      <div class="stats">
        <span><strong>${esc(player.current_elo)}</strong> ELO</span>
        <span>${esc(player.total_votes)} votes</span>
      </div>
      <button class="pick" type="button" data-pick="${index}">
        Vote ${esc(player.name)} <span aria-hidden="true">↗</span>
      </button>
    </div>
  </article>`;
}

function filterSelect(
  name: string,
  label: string,
  options: [string, string][],
  selected: string | null,
): string {
  const choices = options.map(([value, text]) =>
    `<option value="${esc(value)}"${value === selected ? " selected" : ""}>${esc(text)}</option>`
  ).join("");

  return `<label>${label}<select name="${name}">
    <option value="">All</option>${choices}
  </select></label>`;
}

async function api<T>(
  query: URLSearchParams,
  signal: AbortSignal,
  body?: object,
): Promise<T> {
  const response = await fetch("/api/battle?" + query, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    signal,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(data.error || "Request failed."), {
      status: response.status,
    });
  }
  return data as T;
}

export function mount(root: HTMLElement) {
  const controller = new AbortController();
  const signal = controller.signal;
  const url = new URL(location.href);
  const playerId = url.searchParams.get("player");
  const rankings = url.searchParams.get("view") === "rankings";

  root.innerHTML = `
    <header class="masthead">
      <div class="bar">
        <a href="/" class="brand"><i aria-hidden="true"></i>EloRank</a>
        <nav aria-label="Main navigation">
          <a href="/" ${!rankings && !playerId ? 'aria-current="page"' : ""}>Arena</a>
          <a href="/?view=rankings" ${rankings ? 'aria-current="page"' : ""}>Rankings</a>
        </nav>
      </div>
    </header>
    <main aria-busy="true"><p>Loading…</p></main>
    <div class="toast" role="status" aria-live="polite"></div>
    <footer>
      <strong>EloRank</strong><span class="scope"></span>
      <a href="/credits.txt">Data credits ↗</a>
    </footer>`;

  const main = root.querySelector("main")!;
  const toast = root.querySelector<HTMLElement>(".toast")!;
  let round: Round | null = null;
  let voting = false;
  let lockedPick: number | null = null;
  let toastTimer = 0;
  let recent: string[] = [];

  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem("er.recent") || "[]");
    if (Array.isArray(stored)) {
      recent = stored.filter((id): id is string => typeof id === "string").slice(-8);
    }
  } catch {
    recent = [];
  }

  function setScope(local: boolean) {
    root.querySelector(".scope")!.textContent = local
      ? "Local rankings · saved on this computer"
      : "Global rankings · community votes";
  }

  function notice(text: string) {
    toast.textContent = text;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.textContent = ""; }, 3200);
  }

  function fail(error: unknown) {
    if (signal.aborted) return;
    main.setAttribute("aria-busy", "false");
    main.innerHTML = `<section class="error">
      <h1>Couldn’t load this view.</h1>
      <p>${esc(error instanceof Error ? error.message : "Connection interrupted.")}</p>
      <button type="button" data-reload>Try again</button>
    </section>`;
  }

  async function loadRound(next = false) {
    round = null;
    lockedPick = null;
    main.setAttribute("aria-busy", "true");

    if (next) {
      url.searchParams.delete("pair");
      url.searchParams.delete("daily");
      history.replaceState(null, "", url);
    }

    const query = new URLSearchParams(url.search);
    query.set("recent", recent.join(","));

    try {
      const result = await api<Round>(query, signal);
      if (signal.aborted) return;
      if (result.cards.length !== 2 || result.cards[0].id === result.cards[1].id) {
        throw new Error("Two different players are needed for a matchup.");
      }

      round = result;
      setScope(result.local);
      recent = [...recent, ...result.cards.map(p => p.id)].slice(-8);
      try {
        sessionStorage.setItem("er.recent", JSON.stringify(recent));
      } catch {
        // Recent players are still tracked in memory.
      }

      main.innerHTML = `
        <section aria-label="Choose a player">
          <div class="round-head">
            <strong><i aria-hidden="true"></i>${esc(result.label)}</strong>
            <a href="/?daily=1">Daily debate ↗</a>
          </div>
          <div class="cards">
            ${result.cards.map(playerCard).join("")}
            <span class="versus" aria-hidden="true">vs</span>
          </div>
          <p class="result" role="status"></p>
          <div class="tools">
            <button class="skip" type="button" data-next>Skip pair →</button>
            <button type="button" data-share>Share this pair ↗</button>
          </div>
          <div class="share-result" role="status"></div>
        </section>`;

      main.setAttribute("aria-busy", "false");
      if (next) main.querySelector<HTMLButtonElement>(".pick")?.focus({ preventScroll: true });
    } catch (error) {
      fail(error);
    }
  }

  async function vote(index: number) {
    if (!round || voting || (lockedPick !== null && lockedPick !== index)) return;
    const current = round;
    const winner = current.cards[index];
    if (!winner) return;

    const picks = Array.from(main.querySelectorAll<HTMLButtonElement>(".pick"));
    const skip = main.querySelector<HTMLButtonElement>("[data-next]")!;
    const status = main.querySelector<HTMLElement>(".result")!;

    voting = true;
    lockedPick = index;
    picks.forEach(button => { button.disabled = true; });
    skip.disabled = true;
    status.textContent = "Saving your vote…";

    try {
      const receipt = await api<Receipt>(new URLSearchParams(), signal, {
        ticket: current.ticket,
        winner: winner.id,
      });

      if (signal.aborted) return;
      notice(`${winner.name} +${receipt.delta} Elo · now #${receipt.rank}`);
      await loadRound(true);
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = error instanceof Error ? error.message : "Vote unconfirmed.";
      const code = (error as { status?: number })?.status;
      if (code === 403 || code === 409 || code === 410) {
        skip.textContent = "New matchup →";
      } else {
        picks[index].disabled = false;
        picks[index].textContent = "Retry this vote";
      }
    } finally {
      voting = false;
      skip.disabled = false;
    }
  }

  async function showBoard() {
    const filters = url.searchParams;
    const query = new URLSearchParams(filters);
    query.set("action", "board");
    const board = await api<Board>(query, signal);
    if (signal.aborted) return;
    setScope(board.local);

    function pageLink(page: number) {
      const search = new URLSearchParams(filters);
      search.set("page", String(page));
      return esc("/?" + search);
    }

    const pages = Math.max(1, Math.ceil(board.count / 25));
    const rows = board.players.map(p => `<tr>
      <td>#${esc(p.rank)}</td>
      <td><a href="${profileLink(p.id)}">${esc(p.name)}</a>
        <small>${country(p)} · ${esc(p.position)}${p.total_votes < 10 ? " · Provisional" : ""}</small></td>
      <td>${esc(p.current_elo)}</td><td>${esc(p.total_votes)}</td>
    </tr>`).join("");

    main.innerHTML = `
      <h1>Player rankings</h1>
      <p>Equal ratings share a rank. Players are provisional until their tenth vote.</p>
      <form class="filters">
        <input type="hidden" name="view" value="rankings">
        <label>Player<input type="search" name="q" placeholder="Search a name"
          value="${esc(filters.get("q") || "")}"></label>
        ${filterSelect("country", "Nation", board.countries.map(c => [c, c]), filters.get("country"))}
        ${filterSelect("position", "Position", Object.entries(positions), filters.get("position"))}
        ${filterSelect("era", "Recorded era", board.eras.map(y => [String(y), `${y}s`]), filters.get("era"))}
        <button>Apply</button>
      </form>
      <div class="round-head"><strong>${board.count} players</strong><span>Ranked by Elo</span></div>
      <table><thead><tr><th>Rank</th><th>Player</th><th>Elo</th><th>Votes</th></tr></thead>
        <tbody>${rows}</tbody></table>
      ${board.count ? "" : '<p>No players match. <a href="/?view=rankings">Clear filters</a></p>'}
      <div class="tools">
        ${board.page > 1 ? `<a href="${pageLink(board.page - 1)}">← Previous</a>` : ""}
        <span>Page ${board.page} of ${pages}</span>
        ${board.page < pages ? `<a href="${pageLink(board.page + 1)}">Next →</a>` : ""}
      </div>`;
    main.setAttribute("aria-busy", "false");
  }

  async function showPlayer(id: string) {
    const data = await api<{ player: Card; local: boolean }>(
      new URLSearchParams({ action: "profile", id }), signal,
    );
    if (signal.aborted) return;
    setScope(data.local);
    const p = data.player;
    main.innerHTML = `
      <p><a href="/?view=rankings">← Rankings</a></p>
      <article class="profile">${art(p)}
        <div><p>${country(p)} · ${esc(positions[p.position] || p.position)}</p>
          <h1>${esc(p.name)}</h1><p>${esc(p.detail)}</p>
          <dl>
            <div><dt>Rank</dt><dd>#${esc(p.rank)}</dd></div>
            <div><dt>Elo</dt><dd>${esc(p.current_elo)}</dd></div>
            <div><dt>Wins</dt><dd>${esc(p.wins)}</dd></div>
            <div><dt>Losses</dt><dd>${esc(p.losses)}</dd></div>
          </dl>
          <p>${esc(p.total_votes)} votes · ${p.total_votes < 10 ? "Provisional" : "Established"}</p>
          <a href="${esc(p.source)}" rel="noreferrer">Career source ↗</a>
        </div>
      </article>`;
    main.setAttribute("aria-busy", "false");
  }

  root.addEventListener("error", event => {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.classList.contains("portrait")) {
      image.remove();
    }
  }, { capture: true, signal });

  root.addEventListener("click", async event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button");
    if (!button || button.disabled) return;

    if (button.hasAttribute("data-reload")) {
      location.reload();
    } else if (button.hasAttribute("data-next") && round && !voting) {
      await loadRound(true);
    } else if (button.hasAttribute("data-pick") && event.detail <= 1) {
      await vote(Number(button.dataset.pick));
    } else if (button.hasAttribute("data-share") && round) {
      const link = new URL("/", location.origin);
      link.searchParams.set("pair", round.cards.map(p => p.id).join("."));
      try {
        await navigator.clipboard.writeText(link.href);
        notice("Matchup link copied.");
      } catch {
        const field = document.createElement("input");
        field.readOnly = true;
        field.value = link.href;
        field.setAttribute("aria-label", "Copy matchup link");
        main.querySelector(".share-result")?.replaceChildren(field);
        field.select();
      }
    }
  }, { signal });

  if (playerId) void showPlayer(playerId).catch(fail);
  else if (rankings) void showBoard().catch(fail);
  else void loadRound();

  return () => {
    controller.abort();
    window.clearTimeout(toastTimer);
  };
}
