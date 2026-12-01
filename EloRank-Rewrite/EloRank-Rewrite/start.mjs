import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, extname } from "node:path";
import { Readable } from "node:stream";
import { stripTypeScriptTypes } from "node:module";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const { handle } = await import("./src/lib/api.ts");
const client = stripTypeScriptTypes(readFileSync("src/lib/client.ts", "utf8"));
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>EloRank · Football Aura Index</title><link rel="stylesheet" href="/arena.css"></head><body><div id="arena">Opening the football index…</div><script type="module">import {mount} from "/client.js";mount(document.querySelector("#arena"));</script></body></html>';
const server = http.createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/api/battle") {
      const options = { method: req.method, headers: req.headers };
      if (req.method === "POST") {
        options.body = Readable.toWeb(req);
        options.duplex = "half";
      }
      const response = await handle(
        new Request("http://" + req.headers.host + req.url, options),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
      return;
    }
    if (req.method !== "GET") {
      res.writeHead(405);
      res.end();
      return;
    }
    if (path === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }
    if (path === "/client.js") {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end(client);
      return;
    }
    if (
      path === "/arena.css" ||
      path === "/credits.txt" ||
      /^\/flags\/[a-z-]+\.svg$/.test(path) ||
      /^\/portraits\/[0-9]{1,3}\.webp$/.test(path)
    ) {
      const file = join("public", path.slice(1));
      if (existsSync(file)) {
        res.writeHead(200, {
          "Content-Type": {
            ".css": "text/css",
            ".webp": "image/webp",
            ".svg": "image/svg+xml",
            ".txt": "text/plain; charset=utf-8",
          }[extname(file)],
        });
        res.end(readFileSync(file));
        return;
      }
    }
    res.writeHead(404);
    res.end("Not found");
  } catch {
    res.writeHead(500);
    res.end("Request failed");
  }
});
const port = Number(process.env.PORT || 3000);
server.on("error", (err) => {
  if (err.code === "EADDRINUSE" && !process.env.PORT) {
    server.listen(0, "127.0.0.1");
    return;
  }
  console.error("Could not start EloRank:", err.message);
  process.exitCode = 1;
});
server.on("listening", () => {
  const address = "http://127.0.0.1:" + server.address().port;
  console.log("EloRank: " + address + " — keep this terminal open.");
  if (process.platform === "win32" && process.argv.includes("--open")) {
    const browser = spawn(
      "rundll32.exe",
      ["url.dll,FileProtocolHandler", address],
      { detached: true, stdio: "ignore" },
    );
    browser.on("error", () =>
      console.log("Open " + address + " in your browser."),
    );
    browser.unref();
  }
});
server.listen(port, "127.0.0.1");
