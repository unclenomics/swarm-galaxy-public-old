import { frame } from "./frames.js";

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const pad = (n) => String(n).padStart(2, "0");
const time = (n) => pad(Math.floor(n / 60)) + ":" + pad(n % 60);
const btn = (action, label, style = "", disabled = false) =>
  `<button type="button" data-action="${action}" class="${style}" ${disabled ? "disabled" : ""}>${esc(label)}</button>`;
const field = (key, label, value = "", extra = "") =>
  `<label>${label}<input name="${key}" value="${esc(value)}" ${extra}></label>`;
const area = (key, label, value, extra = "") =>
  `<label>${label}<textarea name="${key}" rows="2" ${extra}>${esc(value)}</textarea></label>`;
const options = (rows, selected) =>
  Object.entries(rows)
    .map(
      ([id, name]) =>
        `<option value="${esc(id)}" ${id === selected ? "selected" : ""}>${esc(name)}</option>`,
    )
    .join("");
const pair = (label, value) => `<dt>${label}</dt><dd>${esc(value || "—")}</dd>`;
const tag = (state) => `<span class="sj-tag" data-state="${esc(state)}">${esc(state)}</span>`;

/** @returns {import('../contracts.js').FilmTransport} */
export function rehearsal(id, send, read) {
  return {
    async submit(request) {
      const board = await send({ action: "retry", ids: [id], request });
      return board.shots[id].takes.at(-1);
    },
    async status(takeId) {
      const take = (await read()).shots[id].takes.find((t) => t.id === takeId);
      if (!take) throw new Error("This take does not belong to the shot.");
      return take;
    },
  };
}

function editor(shot, data, ticket) {
  const d = shot?.edit || { camera: "Wide · locked", seconds: 8 };
  const pins = shot
    ? ""
    : `
    <label>Original ticket<select name="ticket" required>${options(
      Object.fromEntries(Object.entries(data.tickets).map(([k, v]) => [k, k + " · " + v.title])),
      ticket,
    )}</select></label>
    <div class="sj-cols">${field("scenario", "Scenario", "", "required maxlength=140")}
    ${field("target", "Target", "preview", "required maxlength=40")}</div>
    ${field("sha", "After revision", "", "required pattern=[0-9a-f]{40}")}
    ${field("before", "Before revision · optional", "", "pattern=[0-9a-f]{40}")}
    <label><input type="checkbox" name="audio"> Capture game audio</label>`;
  const catalog = Object.fromEntries(
    Object.entries(data.sources).map(([k, v]) => [k, v.title + " · v" + v.version]),
  );
  return `<form data-command="${shot ? "edit" : "create"}">
    ${pins}${field("title", "Shot title", d.title, "required maxlength=88")}
    <div class="sj-cols">${field("camera", "Camera", d.camera, 'list="angles" required maxlength=100')}
      <datalist id="angles"><option>Wide · locked</option><option>Medium · track</option><option>Close · push in</option></datalist>
      ${field("seconds", "Seconds", d.seconds, "type=number min=1 max=600 required")}</div>
    ${area("script", "Script & action", d.script, "required maxlength=1500")}
    ${area("voice", "Voice", d.voice, "maxlength=500")}
    ${field("sound", "Sound cues", d.sound, "maxlength=500")}
    ${field("references", "References", d.references, "maxlength=500")}
    ${shot && Object.keys(catalog).length ? `<label>Campaign shoot<select name="source"><option value="">Unlinked</option>${options(catalog, d.source?.id)}</select></label>` : ""}
    <footer>${btn("cancel", "Cancel")}<button class="primary">${shot ? "Save storyboard" : "Add shot"}</button></footer>
  </form>`;
}

function takePanel(s, data, editable) {
  const ticket = data.tickets[s.linked || s.input.who];
  const r = s.input,
    latest = s.takes.at(-1),
    dup = data.duplicates[r.id];
  const rights =
    data.role === "owner" &&
    !latest &&
    s.state === "Ready" &&
    r.clip &&
    ["checked", "filmed"].includes(r.status);
  const count = Math.max(r.attempts, r.status === "pending" ? 0 : 1) + s.takes.length;
  return `<aside class="sj-panel sj-take" aria-label="Take details">
    <div class="sj-row"><h2>Take ${pad(count)}</h2>${tag(s.state)}</div>
    <div class="sj-kind">${s.marketing ? "Eligible for marketing review" : "Private QA"} · ${latest ? "Simulation" : "Original"}</div>
    <dl>${pair("Scenario", r.scenario || "Screen tour")}${pair("Target", r.target)}
       ${pair("Before", r.before?.slice(0, 10))}${pair("After", r.sha?.slice(0, 10))}
       ${pair("Sound", r.sound ? "Capture on" : "Capture off")}
       ${pair("Script ID", r.id)}${pair("Batch", latest?.batch || r.batch)}
       ${latest ? pair("Take ID", latest.id) : r.job ? pair("Job", r.job) : ""}
       ${r.start != null ? pair("Reel in", r.start + "s") : ""}</dl>
    ${ticket?.holds?.length ? `<p class="sj-warn">${esc(ticket.holds.join(" · "))}</p>` : ""}
    ${dup ? `<p class="sj-warn">Same setup as ${esc(dup)}. Only the original can run.</p>${btn("original", "Go to original")}` : ""}
    ${
      s.state === "Failed"
        ? `<p class="sj-warn">The previous attempt failed. No clip was filed.</p>
       ${editable && !dup ? btn("retry", "Retry failed shot", "primary") : ""}`
        : ""
    }
    ${s.state === "Simulating" && editable ? btn("finish", "Finish simulated take", "primary") : ""}
    ${s.state === "Reserved" ? "<p>The original queue still holds this shot.</p>" : ""}
    ${s.state === "Check clip" ? "<p>Verify the original artifact before doing anything else.</p>" : ""}
    ${latest?.artifact ? '<p class="sj-good">Fixture receipt saved · no media created.</p>' : ""}
    <div class="sj-buttons">${btn("trace", "Ticket " + r.who + " ↗")}${btn("history", "Take history")}</div>
    <h3>Review notes</h3><p>${esc(s.notes || "No notes yet.")}</p>
    <div class="sj-buttons">${editable ? btn("note", s.notes ? "Edit notes" : "Add notes", "sj-link") : ""}
    ${rights ? btn("rights", "Usage rights", "sj-link") : ""}</div>
  </aside>`;
}

function studio(root, endpoint, project, csrf) {
  let board,
    id,
    busy = false,
    filter = "All",
    page = 0;
  const size = 8;
  root.className = "sj";
  root.innerHTML =
    '<div class="sj-live" role="status"></div><div class="sj-page"></div><dialog aria-labelledby="sj-title"></dialog>';
  const find = (selector) => root.querySelector(selector);
  const modal = find("dialog"),
    live = find(".sj-live");
  const shot = () => (id ? board.shots[id] : undefined);
  const owner = () => board.role === "owner";
  const edit = () => board.role !== "viewer";
  function pop(title, html) {
    modal.innerHTML = `<header class="sj-row"><h2 id="sj-title">${esc(title)}</h2>${btn("cancel", "Close")}</header>
      <div role="alert"></div>${html}`;
    modal.showModal();
    modal.scrollTop = 0;
  }
  function notice(message, error = false) {
    const el = modal.open ? modal.querySelector('[role="alert"]') : live;
    el.classList.toggle("sj-error", error);
    el.textContent = message;
    if (error) {
      el.tabIndex = -1;
      el.focus();
    }
  }
  async function request(cmd) {
    const init = {};
    if (cmd) {
      const json = JSON.stringify({ ...cmd, revision: board.revision });
      if (csrf) {
        init.method = "POST";
        init.body = new FormData();
        init.body.set("csrf", csrf);
        init.body.set("command", new Blob([json], { type: "application/json" }), "command.json");
      } else {
        init.method = "PUT";
        init.body = json;
        init.headers = { "Content-Type": "application/json" };
      }
    }
    const response = await fetch(endpoint, init);
    if (response.status === 413)
      throw new Error("The copy exceeds 256 KB. Choose a smaller sanitized copy.");
    if (!response.headers.get("content-type")?.includes("json"))
      throw new Error("Workspace unavailable. Check sign-in and reload.");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load Script Jobs.");
    data.duplicates = Object.assign(Object.create(null), data.duplicates);
    data.shots = Object.assign(Object.create(null), data.shots);
    return data;
  }
  function rows() {
    return board.order.filter(
      (k) =>
        filter === "All" ||
        (filter === "Duplicates"
          ? board.duplicates[k]
          : filter === "Marketing"
            ? board.shots[k].marketing
            : board.shots[k].state === filter),
    );
  }
  function paint() {
    const all = board.order,
      keys = rows();
    if (!keys.includes(id)) id = keys[0];
    page = Math.max(0, Math.floor(keys.indexOf(id) / size));
    const visible = keys.slice(page * size, page * size + size);
    const position = all.indexOf(id),
      s = shot(),
      d = s?.edit;
    const length = all.reduce((sum, k) => sum + board.shots[k].edit.seconds, 0);
    const start = all.slice(0, position).reduce((sum, k) => sum + board.shots[k].edit.seconds, 0);
    const list = visible
      .map((k) => {
        const item = board.shots[k];
        return `<button type="button" class="sj-item" data-id="${esc(k)}" aria-pressed="${k === id}">
        <span>${pad(all.indexOf(k) + 1)}</span><span><strong>${esc(item.edit.title)}</strong>
        <small>${esc(item.input.who)} · ${esc(item.edit.seconds)}s</small></span>
        ${tag(board.duplicates[k] ? "Duplicate" : item.state)}</button>`;
      })
      .join("");
    const states = [
      "All",
      ...new Set(Object.values(board.shots).map((i) => i.state)),
      "Duplicates",
      "Marketing",
    ];
    find(".sj-page").innerHTML = `
    <div class="sj-top sj-row">
      <div><div class="sj-kicker">Content &nbsp; / &nbsp; ${esc(project)}</div><h1>Script Jobs</h1></div>
      <div class="sj-buttons">${btn("reload", "Reload")}${owner() ? btn("import", "Import copy") : ""}
        ${btn("handoff", "Queue handoff")}${edit() ? btn("new", "+ New shot", "primary") : ""}</div>
    </div>
    <div class="sj-band sj-row"><span><b>Rehearsal</b> &nbsp;·&nbsp; No recorder connected</span>
      <span>Writer &nbsp;<b>${board.writer}</b> &nbsp; / &nbsp; ${Object.values(board.shots).filter((x) => ["Reserved", "Simulating"].includes(x.state)).length} reserved</span>
      ${btn("receipt", "Snapshot " + board.sequence + " · Reconcile ↗", "sj-link")}</div>
    <div class="sj-desk">
    <section class="sj-panel sj-list"><div class="sj-row"><h2>Shot list</h2><small>${keys.length} of ${all.length}</small></div>
      <select aria-label="Filter shots">${options(Object.fromEntries(states.map((key) => [key, key === "All" ? "All shots" : key])), filter)}</select>
      ${list || "<p>No matching shots.</p>"}
      ${keys.length > size ? `<div class="sj-row">${btn("prev", "Previous", "", !page)}${page + 1} / ${Math.ceil(keys.length / size)}${btn("next", "Next", "", (page + 1) * size >= keys.length)}</div>` : ""}
      ${edit() && all.length ? btn("batch", "Plan batch", "sj-batch") : ""}</section>
    ${
      s
        ? `<section class="sj-panel sj-editor">
      <div class="sj-row"><span class="sj-kicker">Storyboard &nbsp; / &nbsp; ${pad(position + 1)}</span>
        <div class="sj-buttons">${edit() ? btn("earlier", "Earlier", "", !position) + btn("later", "Later", "", position === all.length - 1) : ""}</div></div>
      <figure>${frame(s)}<figcaption>Framing sketch &nbsp; / &nbsp; ${time(start)} – ${time(start + d.seconds)}</figcaption></figure>
      <div class="sj-row"><h2>${esc(d.title)}</h2>${edit() ? btn("edit", "Edit shot", "primary") : ""}</div>
      <div class="sj-kind">${esc(d.camera)} &nbsp; · &nbsp; ${d.seconds} seconds</div>
      <p class="sj-copy">${esc(d.script || "Add direction for this shot in the storyboard.")}</p>
      <dl>${pair("Voice", d.voice)}${pair("Sound", d.sound)}${pair("References", d.references)}
      ${d.source ? pair("Campaign", d.source.title + " · v" + d.source.version) : ""}</dl>
    </section>${takePanel(s, board, edit())}`
        : `<section class="sj-panel sj-empty"><h2>${all.length ? "Nothing in this filter" : "Build your first sequence"}</h2>
      <p>${all.length ? "Choose All shots to return to the sequence." : "Start with a project ticket or bring in a sanitized film script. Imported shots stay private."}</p>
      ${!all.length && owner() ? btn("import", "Choose a film script", "primary") : ""}</section>`
    }
    </div>
    ${
      s
        ? `<section class="sj-panel sj-strip"><div class="sj-row"><h2>Sequence</h2><span>${all.length} shots &nbsp; / &nbsp; ${time(length)}</span></div>
    <div class="sj-frames">${all
      .slice(Math.max(0, Math.min(position - 3, all.length - 7)))
      .slice(0, 7)
      .map(
        (k) => `
      <button type="button" data-id="${esc(k)}" aria-pressed="${k === id}" aria-label="Select ${esc(board.shots[k].edit.title)}">
      ${frame(board.shots[k])}<span>${pad(all.indexOf(k) + 1)} · ${board.shots[k].edit.seconds}s</span></button>`,
      )
      .join("")}</div></section>`
        : ""
    }`;
  }
  async function commit(command) {
    const next = await request(command);
    if (command.action === "import") id = next.order[0];
    if (command.action === "create") id = next.order.at(-1);
    if (command.action !== "move") filter = "All";
    board = next;
    modal.close();
    paint();
    notice(board.message);
    return next;
  }
  function audit() {
    const r = board.receipt;
    pop(
      "Import reconciliation",
      `<p>Snapshot ${board.sequence} · Version 1 · Source records only</p>
      <dl>${pair("Original IDs", String(r.total))}${pair("Reserved", String(r.reservations.length))}
      ${pair("Clips", String(r.clips.length))}${pair("Reels", String(r.reels.length))}
      ${pair("Segments", String(r.segments))}${pair("Past failures", String(r.earlierFailures))}
      ${pair("Duplicates", String(Object.keys(board.duplicates).length))}</dl>
      <p>${Object.entries(r.states)
        .map(([k, v]) => v + " " + esc(k))
        .join(" · ")}</p>
      <h3>Active reservations</h3>${r.reservations.map((x) => `<p>${esc([x.id, x.job, x.lane, x.batch].filter(Boolean).join(" · "))}</p>`).join("") || "<p>None</p>"}
      <details><summary>All IDs and media references</summary><pre>${esc(JSON.stringify(r, null, 2))}</pre></details>
      <h3>Recent actions</h3>${board.events
        .slice()
        .reverse()
        .map((e) => `<p>${e.revision} · ${esc(e.message)}</p>`)
        .join("")}`,
    );
  }
  function open(action) {
    const s = shot(),
      r = s?.input,
      latest = s?.takes.at(-1);
    switch (action) {
      case "edit":
      case "new":
        if (action === "new" && !Object.keys(board.tickets).length)
          return pop("New shot", "<p>Create a ticket on this project’s work board first.</p>");
        return pop(
          action === "new" ? "New shot" : "Edit storyboard",
          editor(action === "new" ? null : s, board, root.dataset.ticket),
        );
      case "note":
      case "rights": {
        const rights = action === "rights";
        return pop(
          rights ? "Usage rights" : "Review notes",
          `<form data-command="${action}">
          ${rights ? "<p>Enter the clearance for this checked clip to make it eligible for marketing review. Clear it to return to private QA. Nothing is published.</p>" : ""}
          ${rights ? area("rights", "Clearance", s.rights, "maxlength=500") : area("notes", "Notes", s.notes, "maxlength=1200")}
          <button class="primary">Save ${rights ? "rights" : "notes"}</button></form>`,
        );
      }
      case "receipt":
        return audit();
      case "import":
        return pop(
          "Import film script",
          `<p>Choose a sanitized version 1 copy with its manifests. Original IDs are preserved. A repeat import won’t replace your edits.</p>
          <form data-command="import"><label>Film script copy<input name="copy" type="file" accept=".json" required></label>
          <button class="primary">Import snapshot</button></form>`,
        );
      case "handoff": {
        const to = board.writer === "Film script" ? "Script Jobs" : "Film script";
        const held = Object.values(board.shots).filter((x) =>
          ["Reserved", "Simulating"].includes(x.state),
        );
        return pop(
          "Queue handoff",
          `<h3>Current writer · ${board.writer}</h3>
          <p>This rehearsal has one writer. Handing back control keeps the take history and never sends a recording request.</p>
          ${held.length ? `<p class="sj-warn">${held.length} outstanding. ${to === "Script Jobs" ? "Import a newer snapshot after the queue drains." : "Finish the simulated takes first."}</p>` : ""}
          ${held.map((x) => `<p>${esc(x.input.id)} · ${esc(x.edit.title)}</p>`).join("")}
          ${owner() ? btn("switch", "Transfer to " + to, "primary", held.length > 0) : "<p>Only an owner can transfer control.</p>"}`,
        );
      }
      case "trace": {
        const key = s.linked || r.who;
        const ticket = Object.hasOwn(board.tickets, key) ? board.tickets[key] : null;
        const link =
          owner() && !Object.hasOwn(board.tickets, r.who) && Object.keys(board.tickets).length
            ? `<form data-command="link"><label>Match to a project ticket<select name="ticket">
            <option value="">Unlinked</option>${options(
              Object.fromEntries(
                Object.entries(board.tickets).map(([k, v]) => [k, k + " · " + v.title]),
              ),
              s.linked,
            )}</select></label><button>Save ticket link</button></form>`
            : "";
        return pop(
          "Original review · " + r.who,
          `<h3>${esc(ticket?.title || "External ticket")}</h3>
          <p>${ticket ? esc(ticket.state) : "No linked ticket in this project. Use the original review ID below."}</p>
          <dl>${pair("Ticket", r.who)}${pair("Script ID", r.id)}${pair("Job", r.job)}
          ${pair("Before", r.before)}${pair("After", r.sha)}${pair("Original clip", r.clip)}
          ${pair("Reel", r.reel)}${pair("Review ID", r.reel ? r.batch + ":" + r.id : r.id)}
          ${latest ? pair("Simulation", latest.artifact || latest.id) : ""}</dl>
          ${ticket?.url ? `<a class="sj-cta" href="${esc(ticket.url)}">Open ticket ${esc(key)} ↗</a>` : ""}${ticket?.shoot ? `<p><a href="${esc(ticket.shoot.url)}">Open Content shoot ${esc(ticket.shoot.id)} · v${ticket.shoot.version}</a></p>` : ""}${link}`,
        );
      }
      case "history":
        return pop(
          "Take history",
          `<h3>Original · ${esc(r.status)}</h3>
          <p>${esc(r.id)} · ${r.attempts} attempts${r.failedInReel ? " · Previous failure in " + esc(r.failedInReel) : ""}</p>
          ${s.takes
            .map(
              (t) => `<h3>Simulation · ${esc(t.state)}</h3><p>${esc(t.id)} · ${esc(t.batch)}</p>
          <p>${esc(t.edit.camera)} · ${esc(t.edit.script)}</p><p>${esc(t.artifact)}</p>`,
            )
            .join("")}${btn("trace", "Original review")}`,
        );
      case "batch": {
        const pending = board.order.filter(
          (k) => board.shots[k].state === "Pending" && !board.duplicates[k],
        );
        return pop(
          "Plan batch",
          `<p>Only unique pending shots can be selected. Each uses its pinned revisions.</p>
          <form data-command="batch">${pending.map((k) => `<label><input type="checkbox" name="ids" value="${esc(k)}"> ${esc(board.shots[k].edit.title)} · ${esc(k)}</label>`).join("") || "<p>No pending shots.</p>"}
          <button class="primary" ${pending.length ? "" : "disabled"}>Reserve batch</button></form>`,
        );
      }
      default:
        return null;
    }
  }
  async function run(job) {
    if (busy) return;
    busy = true;
    try {
      await job();
    } catch (error) {
      notice(error.message, true);
    } finally {
      busy = false;
    }
  }
  root.addEventListener("change", (e) => {
    if (e.target.matches(".sj-list select")) {
      filter = e.target.value;
      id = null;
      paint();
      find(".sj-list select").focus();
    }
  });
  root.addEventListener("submit", (e) => {
    e.preventDefault();
    run(async () => {
      const f = new FormData(e.target);
      const action = e.target.dataset.command;
      if (action === "import") {
        const file = f.get("copy");
        if (file.size > 262144) throw new Error("Choose a sanitized copy under 256 KB.");
        let snapshot;
        try {
          snapshot = JSON.parse(await file.text());
        } catch {
          throw new Error("Unreadable JSON. Choose a valid copy.");
        }
        await commit({ action, snapshot });
      } else if (action === "batch") await commit({ action, ids: f.getAll("ids") });
      else
        await commit({
          ...Object.fromEntries(f),
          action,
          id,
          seconds: Number(f.get("seconds")),
          audio: f.has("audio"),
        });
    });
  });
  async function refresh() {
    board = await request();
    const preferred = root.dataset.ticket;
    if (!id && preferred) {
      id = board.order.find(
        (k) => (board.shots[k].linked || board.shots[k].input.who) === preferred,
      );
      if (!id && edit()) open("new");
    }
    filter = "All";
    paint();
    notice("");
  }
  root.addEventListener("click", (e) => {
    const target = e.target.closest("button");
    if (!target || target.type === "submit") return;
    run(async () => {
      const a = target.dataset.action;
      if (target.dataset.id) {
        id = target.dataset.id;
        if (!rows().includes(id)) filter = "All";
        paint();
        find('.sj-item[aria-pressed="true"]').focus({ preventScroll: true });
        return;
      }
      if (a === "cancel") return modal.close();
      if (a === "reload") return refresh();
      if (a === "next" || a === "prev") {
        id = rows()[(page + (a === "next" ? 1 : -1)) * size];
        return paint();
      }
      if (a === "original") {
        id = board.duplicates[id];
        filter = "All";
        return paint();
      }
      if (a === "earlier" || a === "later")
        return commit({ action: "move", id, offset: a === "earlier" ? -1 : 1 });
      if (a === "switch")
        return commit({
          action: "handoff",
          to: board.writer === "Film script" ? "Script Jobs" : "Film script",
        });
      if (a === "retry") {
        const r = shot().input;
        return rehearsal(id, commit, request).submit({
          scenario: r.scenario,
          revision: r.sha,
          baseRevision: r.before,
        });
      }
      if (a === "finish") {
        const take = shot().takes.at(-1).id;
        await commit({ action: "finish", id, take });
        await rehearsal(id, commit, request).status(take);
        return;
      }
      open(a);
    });
  });
  run(refresh);
  return root;
}

export const scriptJobs = {
  screens: [
    {
      id: "script-jobs",
      label: "Script Jobs",
      render({ workspace, project }) {
        const root = document.createElement("section");
        if (workspace.kind === "read-only") {
          root.textContent =
            "This example is read-only. Choose a writable workspace to open Script Jobs.";
          return root;
        }
        return studio(
          root,
          "/api/script-jobs/" + (project?.id || "blank"),
          project?.name || workspace.name,
        );
      },
    },
  ],
};

const main = document.querySelector("main[data-studio]");
if (main) studio(main, main.dataset.studio, main.dataset.project, main.dataset.csrf);
