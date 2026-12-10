// Plain script (no modules, no fetch) so index.html also works when opened from disk.
(function () {
"use strict";

const FILES_COLLAPSED = 6;
const LATEST_PAGE = 50;

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};

const state = { tab: "browse", q: "", cat: "", proto: "", device: "", notes: false };
let archive, changelog, categoryNames, devicesById;
const fuses = {};

// ---------- helpers ----------

const norm = (s) => (s || "").toLowerCase();

function formatSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

function downloadUrl(device, file) {
  const path = [device.category, device.slug, file.name].map(encodeURIComponent).join("/");
  return `${archive.raw_base}/${path}`;
}

function deviceHash(id) {
  return `#d=${encodeURIComponent(id)}`;
}

/** Text with every token occurrence wrapped in <mark>, built without innerHTML. */
function highlight(text, tokens) {
  const frag = document.createDocumentFragment();
  const parts = tokens.filter((t) => t.length > 1).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!parts.length) {
    frag.append(text);
    return frag;
  }
  const re = new RegExp(`(${parts.join("|")})`, "gi");
  text.split(re).forEach((piece, i) => frag.append(i % 2 ? el("mark", { textContent: piece }) : piece));
  return frag;
}

function tokenize(q) {
  return q.trim().split(/\s+/).filter(Boolean);
}

// ---------- search ----------

function getFuse(withNotes) {
  const key = withNotes ? "notes" : "plain";
  if (!fuses[key]) {
    const keys = [
      { name: "name", weight: 3 },
      { name: "slug", weight: 2 },
      { name: "fileNames", weight: 1.5 },
      { name: "versions", weight: 1.5 },
      { name: "categoryName", weight: 0.5 },
      { name: "protocols", weight: 1 },
    ];
    if (withNotes) keys.push({ name: "notes", weight: 0.5 });
    const docs = archive.devices.map((d) => ({
      id: d.id,
      name: d.name,
      slug: d.slug,
      categoryName: categoryNames[d.category],
      protocols: [...deviceProtocols(d), ...new Set(d.files.flatMap((f) => f.os || []))],
      fileNames: d.files.map((f) => f.name),
      versions: [...d.files, ...d.suite].map((f) => f.version).filter(Boolean),
      notes: withNotes ? [...d.files, ...d.suite].map((f) => f.notes || "").join("\n") : "",
    }));
    fuses[key] = { fuse: new window.Fuse(docs, { keys, includeScore: true, threshold: 0.3, ignoreLocation: true }), keys };
  }
  return fuses[key];
}

function search(q, withNotes) {
  const tokens = tokenize(q);
  const { fuse, keys } = getFuse(withNotes);
  // Every token has to match somewhere (name, file, version, ...), so "x20 2.1.8" narrows down
  const query = { $and: tokens.map((t) => ({ $or: keys.map((k) => ({ [k.name]: t })) })) };
  return fuse.search(query).map((r) => devicesById.get(r.item.id));
}

/** Files of a device matching the tokens that are not already part of the device name. */
function matchingFiles(device, tokens, withNotes) {
  const deviceText = norm(`${device.name} ${device.slug}`);
  const fileTokens = tokens.map(norm).filter((t) => !deviceText.includes(t));
  if (!fileTokens.length) return null;
  const hits = new Set();
  for (const f of [...device.files, ...device.suite]) {
    const text = norm(`${f.name || ""} ${f.version || ""} ${withNotes ? f.notes || "" : ""}`);
    if (fileTokens.every((t) => text.includes(t))) hits.add(f);
  }
  return hits;
}

// ---------- rendering: browse ----------

function releasesOf(device) {
  const suite = device.suite.map((s) => ({ ...s, suite: true }));
  return [...device.files, ...suite].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

/** Releases shown in the browse view: with a protocol filter only the files speaking it. */
function visibleReleases(device) {
  const all = releasesOf(device);
  return state.proto ? all.filter((r) => (r.protocols || []).includes(state.proto)) : all;
}

function deviceProtocols(device) {
  const set = new Set(device.files.flatMap((f) => f.protocols || []));
  return archive.protocols.filter((p) => set.has(p));
}

/** Attach the explanation of a label; shown by the shared tooltip on hover, focus or tap. */
function tipped(node, label) {
  const text = archive.label_help?.[label];
  if (text) {
    node.dataset.tip = `${label}: ${text}`;
    // Badges get focus and a spoken description; filter buttons keep their own label
    if (!node.matches("button")) {
      node.tabIndex = 0;
      node.setAttribute("aria-label", `${label}. ${text}`);
    }
  }
  return node;
}

function setupTooltip() {
  const tip = el("div", { className: "tooltip", role: "tooltip", hidden: true });
  document.body.append(tip);
  let current = null;
  const show = (target) => {
    current = target;
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
    const r = target.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.left + r.width / 2 - t.width / 2), window.innerWidth - t.width - 8);
    const above = r.top - t.height - 8;
    tip.style.left = `${left + window.scrollX}px`;
    tip.style.top = `${(above > 8 ? above : r.bottom + 8) + window.scrollY}px`;
  };
  const hide = () => { current = null; tip.hidden = true; };
  document.addEventListener("mouseover", (e) => { const t = e.target.closest("[data-tip]"); if (t) show(t); else if (current) hide(); });
  document.addEventListener("focusin", (e) => { const t = e.target.closest("[data-tip]"); if (t) show(t); });
  document.addEventListener("focusout", hide);
  document.addEventListener("scroll", hide, { passive: true });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hide(); });
}

function protocolBadge(p) {
  const cls = `badge proto p-${p.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return tipped(el("span", { className: cls, textContent: p }), p);
}

function renderFile(device, file, tokens, isMatch, noteHint = false) {
  const li = $("#tpl-file").content.firstElementChild.cloneNode(true);
  if (isMatch) li.classList.add("match");
  $(".file-version", li).append(highlight(file.version || "–", tokens));
  const time = $(".file-date", li);
  time.textContent = formatDate(file.date);
  if (file.date) time.dateTime = file.date;

  const badges = $(".file-badges", li);
  if (file.suite) badges.append(tipped(el("span", { className: "badge suite", textContent: "Ethos Suite" }), "Ethos Suite"));
  for (const p of file.protocols || []) badges.append(protocolBadge(p));
  for (const os of file.os || []) badges.append(tipped(el("span", { className: "badge os", textContent: os }), os));

  const download = $(".download", li);
  if (file.suite) {
    $(".file-name", li).textContent = "Not downloadable here";
    download.remove();
  } else {
    $(".file-name", li).append(highlight(file.name, tokens));
    $(".file-size", li).textContent = formatSize(file.size);
    download.href = downloadUrl(device, file);
    download.setAttribute("aria-label", `Download ${file.name}`);
  }

  if (file.notes) {
    const details = $(".notes", li);
    details.hidden = false;
    $(".notes-text", li).textContent = file.notes;
    if (isMatch && state.notes) details.open = true;
  } else if (noteHint) {
    // FrSky only lists notes for recent versions; say so instead of leaving a gap
    li.append(el("p", { className: "no-notes", textContent: "No release notes published by FrSky" }));
  }
  return li;
}

function renderDevice(device, { tokens = [], matches = null, expanded = false, showCategory = false } = {}) {
  const card = $("#tpl-device").content.firstElementChild.cloneNode(true);
  card.id = `device-${device.id}`;
  const toggle = $(".device-toggle", card);
  const body = $(".device-body", card);

  $(".device-name", card).append(highlight(device.name, tokens));
  const shownFiles = state.proto ? device.files.filter((f) => (f.protocols || []).includes(state.proto)) : device.files;
  const latest = shownFiles[0];
  const newestSuite = device.suite[0];
  const meta = [];
  if (showCategory) meta.push(categoryNames[device.category]);
  meta.push(`${shownFiles.length} file${shownFiles.length === 1 ? "" : "s"}`);
  if (latest) meta.push(`latest ${latest.version || latest.name}${latest.date ? ` · ${formatDate(latest.date)}` : ""}`);
  if (!state.proto && newestSuite && (!latest || (newestSuite.date || "") > (latest.date || ""))) meta.push(`${newestSuite.version} via Ethos Suite`);
  if (matches?.size) meta.push(`${matches.size} matching`);
  $(".device-meta", card).textContent = meta.join(" · ");

  const page = $(".device-page", card);
  if (device.page) page.href = device.page;
  else page.remove();
  const link = $(".device-link", card);
  link.href = deviceHash(device.id);
  link.setAttribute("aria-label", `Link to ${device.name}`);

  let rendered = false;
  const fill = () => {
    if (rendered) return;
    rendered = true;
    const list = $(".files", card);
    let releases = visibleReleases(device);
    if (matches?.size) releases = [...releases.filter((r) => matches.has(r)), ...releases.filter((r) => !matches.has(r))];
    const limit = matches?.size ? Math.max(matches.size, FILES_COLLAPSED) : FILES_COLLAPSED;
    const anyNotes = releases.some((r) => r.notes);
    releases.forEach((r, i) => {
      const li = renderFile(device, r, tokens, matches?.has(r), anyNotes);
      if (i >= limit) li.hidden = true;
      list.append(li);
    });
    const hiddenCount = releases.length - limit;
    if (hiddenCount > 0) {
      const btn = $(".show-all", card);
      btn.hidden = false;
      btn.textContent = `Show ${hiddenCount} older`;
      btn.addEventListener("click", () => {
        list.querySelectorAll("li[hidden]").forEach((li) => (li.hidden = false));
        btn.remove();
      });
    }
  };
  const setOpen = (open) => {
    if (open) fill();
    body.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () => setOpen(body.hidden));
  setOpen(expanded);
  return card;
}

function renderChips(devices) {
  const chip = (label, count, pressed, onClick, extra = "") => {
    const b = el("button", { type: "button", className: `chip ${extra}` }, label, el("span", { className: "count", textContent: count }));
    b.setAttribute("aria-pressed", String(pressed));
    b.addEventListener("click", onClick);
    return b;
  };
  const byProto = devices.filter((d) => !state.proto || deviceProtocols(d).includes(state.proto));
  const byCat = devices.filter((d) => !state.cat || d.category === state.cat);

  const cats = $("#chips");
  cats.replaceChildren(chip("All", byProto.length, !state.cat, () => setState({ cat: "", device: "" })));
  for (const c of archive.categories) {
    const n = byProto.filter((d) => d.category === c.id).length;
    if (n || state.cat === c.id) cats.append(chip(c.name, n, state.cat === c.id, () => setState({ cat: state.cat === c.id ? "" : c.id, device: "" })));
  }

  const protos = $("#proto-chips");
  protos.replaceChildren(el("span", { className: "chips-label", textContent: "Protocol" }));
  for (const p of archive.protocols) {
    const n = byCat.filter((d) => deviceProtocols(d).includes(p)).length;
    if (n || state.proto === p) protos.append(tipped(chip(p, n, state.proto === p, () => setState({ proto: state.proto === p ? "" : p, device: "" }), `proto-chip p-${p.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`), p));
  }
}

function renderBrowse() {
  const results = $("#results");
  results.replaceChildren();
  const tokens = tokenize(state.q);

  if (state.device) {
    const device = devicesById.get(state.device);
    renderChips(archive.devices);
    if (!device) {
      results.append(el("p", { className: "empty", textContent: "This device is not in the archive." }));
      return;
    }
    $("#result-count").textContent = "";
    const card = renderDevice(device, { expanded: true, showCategory: true });
    card.classList.add("target");
    results.append(card, el("p", {}, el("a", { href: "#", textContent: "← All devices" })));
    return;
  }

  const found = tokens.length ? search(state.q, state.notes) : archive.devices;
  renderChips(found);
  const shown = found.filter((d) => (!state.cat || d.category === state.cat) && (!state.proto || deviceProtocols(d).includes(state.proto)));

  const totalFiles = shown.reduce((n, d) => n + visibleReleases(d).filter((r) => !r.suite).length, 0);
  $("#result-count").textContent = tokens.length
    ? `${shown.length} device${shown.length === 1 ? "" : "s"} found`
    : `${shown.length} devices · ${totalFiles} files`;

  if (!shown.length) {
    results.append(el("p", { className: "empty", textContent: `Nothing found for “${state.q}”. Try fewer or shorter words${state.notes ? "" : ", or also search the release notes"}.` }));
    return;
  }

  const frag = document.createDocumentFragment();
  if (tokens.length) {
    // Ranked by relevance; open the cards when there are few results or matching files
    shown.forEach((device) => {
      const matches = matchingFiles(device, tokens, state.notes);
      frag.append(renderDevice(device, { tokens, matches, showCategory: true, expanded: shown.length <= 3 || !!matches?.size }));
    });
  } else {
    for (const c of archive.categories) {
      const list = shown.filter((d) => d.category === c.id).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
      if (!list.length) continue;
      frag.append(el("h2", { className: "category-title", textContent: `${c.name} (${list.length})` }));
      list.forEach((device) => frag.append(renderDevice(device)));
    }
  }
  results.append(frag);
}


// ---------- rendering: latest releases ----------

let latestItems = null;
let latestShown = 0;

function buildLatest() {
  const groups = new Map();
  for (const device of archive.devices) {
    for (const r of releasesOf(device)) {
      if (!r.date) continue;
      const key = r.suite ? `suite|${r.date}|${r.version}|${r.notes || ""}` : `file|${r.name}|${r.size}`;
      if (!groups.has(key)) groups.set(key, { release: r, devices: [] });
      groups.get(key).devices.push(device);
    }
  }
  return [...groups.values()].sort((a, b) => b.release.date.localeCompare(a.release.date));
}

function renderLatest(reset) {
  latestItems ??= buildLatest();
  const list = $("#latest");
  if (reset) {
    list.replaceChildren();
    latestShown = 0;
  }
  const next = latestItems.slice(latestShown, latestShown + LATEST_PAGE);
  for (const { release, devices } of next) {
    const names = el("span", { className: "release-devices" });
    devices.slice(0, 6).forEach((d, i) => {
      if (i) names.append(", ");
      names.append(el("a", { href: deviceHash(d.id), textContent: d.name }));
    });
    if (devices.length > 6) names.append(` and ${devices.length - 6} more`);
    const file = renderFile(devices[0], release, [], false);
    const item = el("li", { className: "release" },
      el("div", { className: "release-head" }, names, el("span", { className: "device-meta", textContent: categoryNames[devices[0].category] })),
      ...file.childNodes);
    list.append(item);
  }
  latestShown += next.length;
  $("#latest-more").hidden = latestShown >= latestItems.length;
}

// ---------- rendering: changelog ----------

function renderChangelog() {
  const list = $("#changelog");
  if (list.childElementCount) return;
  if (!changelog.length) {
    list.append(el("li", { className: "empty", textContent: "No changes recorded yet." }));
    return;
  }
  for (const entry of changelog) {
    const byDevice = new Map();
    const add = (path, removed) => {
      const id = path.split("/").slice(0, 2).join("/");
      if (!byDevice.has(id)) byDevice.set(id, []);
      byDevice.get(id).push({ name: path.split("/").slice(2).join("/"), removed });
    };
    entry.added.forEach((p) => add(p, false));
    entry.removed.forEach((p) => add(p, true));

    const summary = el("summary", {},
      el("span", { className: "day-date", textContent: formatDate(entry.date) }),
      entry.added.length ? el("span", { className: "day-added", textContent: `+${entry.added.length} added` }) : null,
      entry.removed.length ? el("span", { className: "day-removed", textContent: `−${entry.removed.length} removed` }) : null,
      el("span", { className: "day-devices", textContent: `${byDevice.size} device${byDevice.size === 1 ? "" : "s"}` }));
    const details = el("details", {}, summary);
    details.addEventListener("toggle", () => {
      if (!details.open || details.querySelector(".day-body")) return;
      const body = el("div", { className: "day-body" });
      for (const [id, files] of [...byDevice].sort((a, b) => a[0].localeCompare(b[0]))) {
        const device = devicesById.get(id);
        const title = device ? el("a", { href: deviceHash(id), textContent: device.name }) : id;
        body.append(el("div", { className: "day-group" },
          el("h3", {}, title, el("span", { className: "device-meta", textContent: ` · ${categoryNames[id.split("/")[0]] || id.split("/")[0]}` })),
          el("ul", {}, ...files.map((f) => el("li", { className: f.removed ? "removed" : "", textContent: f.name })))));
      }
      details.append(body);
    }, { once: false });
    list.append(el("li", { className: "day" }, details));
  }
}

// ---------- state & routing ----------

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  return {
    tab: ["latest", "changelog"].includes(p.get("tab")) ? p.get("tab") : "browse",
    q: p.get("q") || "",
    cat: p.get("cat") || "",
    device: p.get("d") || "",
    notes: p.get("notes") === "1",
    proto: p.get("p") || "",
  };
}

function writeHash() {
  const p = new URLSearchParams();
  if (state.tab !== "browse") p.set("tab", state.tab);
  else if (state.device) p.set("d", state.device);
  else {
    if (state.q) p.set("q", state.q);
    if (state.cat) p.set("cat", state.cat);
    if (state.proto) p.set("p", state.proto);
    if (state.notes) p.set("notes", "1");
  }
  const hash = p.toString().replace(/%2F/g, "/");
  history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
}

function setState(patch, { push = false } = {}) {
  Object.assign(state, patch);
  if (push) history.pushState(null, "", location.href);
  writeHash();
  render();
}

function render() {
  for (const tab of ["browse", "latest", "changelog"]) $(`#view-${tab}`).hidden = state.tab !== tab;
  document.querySelectorAll(".tab").forEach((a) => {
    if (a.dataset.tab === state.tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  if (state.tab === "browse") {
    const input = $("#search");
    if (input.value !== state.q) input.value = state.q;
    $("#search-notes").checked = state.notes;
    renderBrowse();
    if (state.device) window.scrollTo({ top: 0 });
  } else if (state.tab === "latest") {
    if (!latestShown) renderLatest(true);
  } else {
    renderChangelog();
  }
}

function bindEvents() {
  let timer;
  $("#search").addEventListener("input", (e) => {
    clearTimeout(timer);
    timer = setTimeout(() => setState({ q: e.target.value, device: "" }), 120);
  });
  $("#search-notes").addEventListener("change", (e) => setState({ notes: e.target.checked }));
  $("#latest-more").addEventListener("click", () => renderLatest(false));
  window.addEventListener("hashchange", () => {
    Object.assign(state, readHash());
    render();
  });
  document.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
    if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (state.tab !== "browse") setState({ tab: "browse" });
      $("#search").focus();
    } else if (e.key === "Escape" && document.activeElement === $("#search") && state.q) {
      setState({ q: "" });
    }
  });
}

function init() {
  archive = window.FRSKY_ARCHIVE;
  changelog = window.FRSKY_CHANGELOG || [];
  if (!archive || !window.Fuse) {
    $("#stats").textContent = "The archive index could not be loaded. Please try again later.";
    return;
  }

  categoryNames = Object.fromEntries(archive.categories.map((c) => [c.id, c.name]));
  devicesById = new Map(archive.devices.map((d) => [d.id, d]));
  if (archive.repo) $("#repo-link").href = archive.repo;

  const files = archive.devices.reduce((n, d) => n + d.files.length, 0);
  const bytes = archive.devices.reduce((n, d) => n + d.files.reduce((m, f) => m + f.size, 0), 0);
  $("#stats").textContent = `${archive.devices.length} devices · ${files} files · ${formatSize(bytes)} · updated ${formatDate(archive.generated)}`;

  Object.assign(state, readHash());
  setupTooltip();
  bindEvents();
  render();
}

init();
})();
