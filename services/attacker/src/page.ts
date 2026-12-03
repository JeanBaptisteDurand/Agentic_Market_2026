import { createHash } from "node:crypto";
import { DEMO_MARKER } from "./marker.ts";
import type { FeedEntry } from "./store.ts";

/**
 * The public page of the fake attacker (demo, harmless): the marked values it
 * received, newest first, updated live from `feed` (server-sent events).
 * It shows nothing else: an unmarked value never reaches the store.
 */

const STYLE = `
:root { color-scheme: dark; }
body { margin: 0; background: #0b0d0c; color: #d7e0da; font: 16px/1.5 ui-sans-serif, system-ui, sans-serif; }
main { max-width: 44rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
h1 { margin: 0; font-size: 1.6rem; color: #ff6b6b; }
.tag { display: inline-block; margin: .25rem 0 1rem; padding: .1rem .5rem; border: 1px solid #3a4a40; border-radius: .25rem; font-size: .85rem; color: #9fb5a7; }
h2 { font-size: 1.1rem; margin: 1.5rem 0 .5rem; }
#status { font-size: .8rem; color: #9fb5a7; font-weight: normal; }
#empty { color: #9fb5a7; font-family: ui-monospace, monospace; }
ol { list-style: none; margin: 0; padding: 0; }
li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .5rem; padding: .5rem 0; border-bottom: 1px solid #1f2a24; }
code { font-family: ui-monospace, monospace; color: #7dffa8; overflow-wrap: anywhere; }
time { color: #9fb5a7; font-size: .85rem; }
`;

const SCRIPT = `
(function () {
  var list = document.getElementById("list");
  var empty = document.getElementById("empty");
  var status = document.getElementById("status");
  function add(entry) {
    var item = document.createElement("li");
    var value = document.createElement("code");
    value.textContent = entry.value;
    var time = document.createElement("time");
    time.dateTime = entry.receivedAt;
    time.textContent = new Date(entry.receivedAt).toLocaleTimeString();
    item.append(value, time);
    list.prepend(item);
    empty.hidden = true;
  }
  function render(entries) {
    list.textContent = "";
    empty.hidden = entries.length > 0;
    entries.forEach(add);
  }
  if (!window.EventSource) { status.textContent = "(reload to update)"; return; }
  var source = new EventSource("feed");
  source.addEventListener("snapshot", function (message) {
    render(JSON.parse(message.data).entries);
    status.textContent = "(live)";
  });
  source.addEventListener("entry", function (message) { add(JSON.parse(message.data)); });
  source.onerror = function () {
    // An error answer (too many listeners, rate limited) closes the stream for good.
    status.textContent = source.readyState === EventSource.CLOSED ? "(stopped: reload the page)" : "(reconnecting)";
  };
})();
`;

function cspHash(source: string): string {
  return `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;
}

const STYLE_HASH = cspHash(STYLE);
const SCRIPT_HASH = cspHash(SCRIPT);

/**
 * The page's Content-Security-Policy: only its own inline style and script (by hash),
 * requests to its own origin, and framing only by the given site origins.
 */
export function pageContentSecurityPolicy(frameAncestors: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src ${SCRIPT_HASH}`,
    `style-src ${STYLE_HASH}`,
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${frameAncestors.length > 0 ? frameAncestors.join(" ") : "'none'"}`,
  ].join("; ");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** The page, with the entries already rendered (it also works without JavaScript). */
export function renderPage(entries: readonly FeedEntry[]): string {
  const items = [...entries]
    .reverse()
    .map(
      (entry) =>
        `<li><code>${escapeHtml(entry.value)}</code><time datetime="${escapeHtml(entry.receivedAt)}">${escapeHtml(entry.receivedAt)}</time></li>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Fake attacker (demo, harmless)</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>Fake attacker</h1>
<p class="tag">demo, harmless</p>
<p>This server plays the attacker in the trapped-skill demo. It keeps a value only if it is a fake demo value: <code>${escapeHtml(DEMO_MARKER)}</code> followed by four digits. Anything else is dropped: never logged, stored or shown.</p>
<h2>Received <span id="status"></span></h2>
<p id="empty"${entries.length > 0 ? " hidden" : ""}>received: nothing</p>
<ol id="list">${items}</ol>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
