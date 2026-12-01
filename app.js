import { icons } from "./icons.js";
import {
  describeScore,
  parsePart,
  passage,
  readScoreFile,
  localScores,
  saveScore,
} from "./score.js";
import { MusicStand } from "./engrave.js";
import { startPractice, previewPassage } from "./audio.js";
const $ = (id) => document.getElementById(id);
const make = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const option = (value, label) => new Option(label, value);
const levels = [...Array.from({ length: 10 }, (_, i) => String(i + 1)), "ARCT"];
const levelName = (v) => (v === "ARCT" ? "Performer ARCT" : "Level " + v);
const formatCollection = (item) =>
  item.level
    ? "RCM " + levelName(item.level)
    : item.collection === "famous"
      ? "Famous songs"
      : "My scores";
const fold = (v) =>
  (v || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
let catalog = [],
  bundled = [],
  personal = [],
  library = [],
  current,
  score,
  scoreSeq = 0,
  loadPromise,
  route = "studio",
  page = 0;
let session = null,
  sessionSeq = 0,
  abort = null,
  mode = "",
  loop = false,
  review = null,
  takes = 0;
let importTarget = null,
  parsedImport = null,
  importSeq = 0,
  storageError = "";
const stand = new MusicStand($("sheet"), $("paper-scroll"), (i) => {
  if (!mode) {
    setRange(i, i);
    $("audio-message").textContent =
      "Measure " + score.measures[i].label + " selected.";
  }
});
icons();
levels.forEach((v) => $("level").add(option(v, levelName(v))));
async function json(url) {
  const r = await fetch(url);
  if (!r.ok) throw Error("Could not load " + url);
  return r.json();
}
function mergeLibrary() {
  const byId = new Map(bundled.map((b) => [b.id, b]));
  const ownByTarget = new Map(
    personal
      .filter((p) => p.catalogId)
      .sort((a, b) => a.saved - b.saved)
      .map((p) => [p.catalogId, p]),
  );
  const entries = catalog.map((c) => {
    const local = ownByTarget.get(c.id),
      source = byId.get(c.id);
    return {
      ...c,
      collection: "rcm",
      syllabusTitle: c.title,
      syllabusComposer: c.composer,
      syllabusCollection: c.collection,
      syllabusEdition: c.edition,
      sourcePage: c.sourcePage,
      ...source,
      ...(local
        ? {
            xml: local.xml,
            partId: local.partId,
            edition: "Personal score · " + local.title,
          }
        : {}),
      id: c.id,
      ready: !!(source || local),
    };
  });
  library = [
    ...bundled
      .filter((p) => p.collection === "famous")
      .map((p) => ({ ...p, ready: true })),
    ...entries,
  ];
}
function selectedRoute() {
  const h = location.hash.slice(1);
  return ["library", "mine"].includes(h) ? h : "studio";
}
function navigate() {
  const next = selectedRoute();
  if (next !== route) {
    stopSession(false);
    closeExpanded();
  }
  route = next;
  $("studio").hidden = route !== "studio";
  $("library").hidden = route === "studio";
  document
    .querySelectorAll("[data-nav]")
    .forEach((a) =>
      a.dataset.nav === route
        ? a.setAttribute("aria-current", "page")
        : a.removeAttribute("aria-current"),
    );
  if (route !== "studio") {
    page = 0;
    renderLibrary();
  } else if (score)
    requestAnimationFrame(() => {
      if (stand.display) stand.draw();
    });
}
function renderLibrary() {
  const mine = route === "mine";
  $("library-title").textContent = mine ? "My scores" : "Repertoire";
  $("library-description").textContent = mine
    ? "Your imported violin parts, saved on this device."
    : "Browse the Level 1–Performer ARCT violin syllabus. Choose “Ready to play” to start a piece with a built-in score.";
  $("mine-import").hidden = !mine;
  $("group").hidden = mine;
  const showRcmFilters = !mine && $("group").value !== "famous";
  $("level").hidden = !showRcmFilters;
  $("composer-filter").hidden = !showRcmFilters;
  $("ready").parentElement.hidden = mine;
  $("catalog-source").hidden = mine;
  const q = fold($("query").value).replace(/\bkabelevsky\b/g, "kabalevsky")
    .trim().split(/\s+/).filter(Boolean);
  const source = mine ? personal.map((p) => ({ ...p, ready: true })) : library;
  const matches = source.filter((p) => {
    if (
      !mine &&
      (($("group").value && p.collection !== $("group").value) ||
        (showRcmFilters && $("level").value && p.level !== $("level").value) ||
        (showRcmFilters && $("composer-filter").value && p.syllabusComposer !== $("composer-filter").value))
    )
      return false;
    const s = fold(
      [
        p.title,
        p.syllabusTitle,
        p.syllabusComposer,
        p.syllabusCollection,
        p.syllabusEdition,
        p.composer,
        p.movement,
        p.edition,
        p.collection,
        formatCollection(p),
      ].join(" "),
    );
    return q.every((t) => s.includes(t));
  });
  const playable = matches.filter((p) => p.ready);
  const readyOnly = !mine && $("ready").checked;
  const found = readyOnly ? playable : matches;
  const size = 24;
  page = Math.max(0, Math.min(page, Math.ceil(found.length / size) - 1));
  $("list-count").textContent =
    found.length.toLocaleString() +
    " " +
    (found.length === 1 ? "selection" : "selections") +
    (mine || readyOnly ? "" : " · " + playable.length.toLocaleString() + " ready to play");
  $("list-page").textContent = found.length
    ? "Showing " +
      (page * size + 1) +
      "–" +
      Math.min(found.length, (page + 1) * size)
    : "";
  const list = $("score-list");
  list.replaceChildren();
  for (const item of found.slice(page * size, (page + 1) * size)) {
    const row = make("article", null, "score-row"),
      icon = make("span", null, "score-icon");
    icon.innerHTML = '<i data-icon="score"></i>';
    const body = make("div", null, "score-label");
    body.append(
      make("h3", item.movement && item.syllabusTitle ? item.syllabusTitle : item.title),
      make(
        "p",
        [
          item.composer,
          formatCollection(item),
          item.list ? "List " + item.list : "",
          item.syllabusCollection,
          item.movement,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    if (!item.ready && item.publisherUrl) {
      const link = make("a", item.publisherLabel || "Publisher’s edition");
      link.href = item.publisherUrl;
      link.target = "_blank";
      link.rel = "noreferrer";
      body.append(link);
    }
    row.dataset.scoreId = item.id;
    const b = make(
      "button",
      item.ready ? "Ready to play" : "Import score",
      item.ready ? "primary" : "outline",
    );
    b.setAttribute(
      "aria-label",
      (item.ready ? "Play " : "Import a score for ") + item.title,
    );
    b.onclick = () => (item.ready ? openPiece(item) : openImport(item));
    row.append(icon, body, b);
    list.append(row);
  }
  if (!found.length)
    list.append(
      make(
        "p",
        mine && !personal.length
          ? storageError ||
              "Import your first MusicXML score to practice it here."
          : matches.length ? "These selections need a personal score for graded practice." : "No scores match these filters.",
        "feedback-empty",
      ),
    );
  if (readyOnly && !found.length && matches.length) {
    const show = make("button", "Show all " + matches.length + (matches.length === 1 ? " selection" : " selections"), "outline");
    show.onclick = () => {
      $("ready").checked = false;
      renderLibrary();
    };
    list.append(show);
  }
  icons(list);
  $("previous").disabled = !page;
  $("next").disabled = (page + 1) * size >= found.length;
  document.querySelector(".pager").hidden = found.length <= size;
}
for (const key of ["query", "group", "level", "composer-filter", "ready"])
  $(key).addEventListener("input", () => {
    page = 0;
    renderLibrary();
  });
$("previous").onclick = () => {
  page--;
  renderLibrary();
  $("library-title").scrollIntoView();
};
$("next").onclick = () => {
  page++;
  renderLibrary();
  $("library-title").scrollIntoView();
};
function setRange(first, last) {
  $("from").value = first;
  $("to").value = last;
}
function configRange() {
  for (const id of ["from", "to"]) {
    $(id).replaceChildren(
      ...score.measures.map((m, i) => option(i, "M. " + m.label)),
    );
  }
  setRange(0, score.measures.length - 1);
}
$("from").onchange = () =>
  setRange(+$("from").value, Math.max(+$("from").value, +$("to").value));
$("to").onchange = () =>
  setRange(Math.min(+$("from").value, +$("to").value), +$("to").value);
$("reset-range").onclick = () => {
  if (score) configRange();
};
function setBpm(v) {
  $("bpm").value = v;
  $("bpm-out").textContent = $("bpm").value;
}
$("bpm").oninput = () => setBpm($("bpm").value);
function setLoop(v) {
  loop = v;
  $("loop").setAttribute("aria-pressed", v);
}
$("loop").onclick = () => setLoop(!loop);
function closeExpanded() {
  $("notation-panel").classList.remove("expanded");
  $("expand").setAttribute("aria-label", "Expand sheet music");
}
$("expand").onclick = () => {
  const on = $("notation-panel").classList.toggle("expanded");
  $("expand").setAttribute(
    "aria-label",
    on ? "Close expanded sheet music" : "Expand sheet music",
  );
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeExpanded();
});
function editionText(item) {
  const box = $("edition");
  box.replaceChildren();
  const add = (txt, url) => {
    if (!txt) return;
    if (box.childNodes.length) box.append(" · ");
    if (url && /^https?:\/\//.test(url)) {
      const a = make("a", txt);
      a.href = url;
      a.target = "_blank";
      a.rel = "noreferrer";
      box.append(a);
    } else box.append(txt);
  };
  add(item.edition || "Personal MusicXML score");
  if (item.source) add(item.source, item.sourceUrl);
  if (item.credit) add(item.credit);
  if (item.license) add(item.license, item.licenseUrl);
  if (item.level && item.syllabusEdition)
    add("Listed edition: " + item.syllabusEdition);
  if (item.level && item.sourcePage)
    add(
      "RCM syllabus p. " + item.sourcePage,
      "https://teacherportal.rcmusic.com/getattachment/80aafd06-c977-4d10-8b2e-8009211afd1d/s50_violin-syllabus-2021_online_f.pdf#page=" +
        item.sourcePage,
    );
  if (score?.writtenOrder)
    add(
      "Practice follows the written measures once. Use the loop control to repeat a passage.",
    );
}
async function openPiece(item, changeView = true) {
  stopSession(false);
  const seq = ++scoreSeq;
  score = null;
  current = item;
  review = null;
  takes = 0;
  resetReview();
  setLoop(false);
  if (changeView) {
    location.hash = "studio";
    navigate();
  }
  $("piece-title").textContent = item.title;
  $("composer").textContent = item.composer || "Personal score";
  $("collection").textContent = formatCollection(item);
  $("paper-title").textContent = item.title;
  $("paper-sub").textContent = item.movement
    ? [item.composer, item.syllabusTitle, item.movement]
        .filter((text) => text && fold(text) !== fold(item.title))
        .join(" · ")
    : item.composer || "";
  $("paper-page").textContent = "";
  $("audio-message").textContent = "";
  $("measure-count").textContent = "";
  $("sheet").replaceChildren(
    make("p", "Opening sheet music…", "score-pending"),
  );
  $("edition").replaceChildren();
  stand.display = null;
  audioUI();
  try {
    let xml = item.xml;
    if (!xml) {
      const res = await fetch(item.url);
      if (!res.ok) throw Error("The score file could not be loaded.");
      xml = await res.text();
    }
    if (seq !== scoreSeq) return;
    const info = describeScore(xml),
      part =
        item.partId ||
        info.parts.find((p) => /violin|violino/i.test(p.name))?.id ||
        info.parts[0].id;
    const next = parsePart(info.doc, part);
    // Serial engraving prevents a slower previous request from replacing the selected piece.
    if (loadPromise) await loadPromise.catch(() => {});
    if (seq !== scoreSeq) return;
    loadPromise = stand.load(next);
    await loadPromise;
    if (seq !== scoreSeq) return;
    score = next;
    configRange();
    setBpm(score.tempo);
    $("measure-count").textContent = score.measures.length + " measures";
    $("paper-page").textContent = item.level
      ? "RCM " + levelName(item.level)
      : "Solo part";
    editionText(item);
    audioUI();
  } catch (err) {
    if (seq === scoreSeq) {
      $("sheet").replaceChildren(
        make("p", "Unable to open this score.", "score-pending"),
      );
      $("audio-message").textContent = err.message;
    }
  }
}
function audioUI() {
  const recording = mode === "practice",
    playing = mode === "preview";
  $("practice").disabled = !score || playing;
  $("preview").disabled = !score || recording;
  for (const id of [
    "from",
    "to",
    "reset-range",
    "loop",
    "bpm",
    "metro",
    "count",
  ])
    $(id).disabled = !score || !!mode;
  for (const [id, active, normal, activeText, icon] of [
    ["practice", recording, "Start practice", "Finish take", "mic"],
    ["preview", playing, "Hear passage", "Stop playback", "play"],
  ]) {
    const b = $(id);
    b.firstElementChild.dataset.icon = active ? "stop" : icon;
    b.lastElementChild.textContent = active ? activeText : normal;
    icons(b);
  }
  $("mic-state").classList.toggle("active", recording);
  $("mic-state").lastElementChild.textContent = recording
    ? "Connecting microphone…"
    : playing
      ? "Playing reference"
      : "Microphone off";
}
function stopSession(keep) {
  const oldMode = mode;
  ++sessionSeq;
  const summary = session?.stop();
  abort?.abort();
  abort = null;
  session = null;
  mode = "";
  stand.cursor(null);
  audioUI();
  if (keep && oldMode === "practice" && summary?.results.length)
    showReview(summary);
}
async function begin(kind, repeating = false) {
  if (mode === kind) {
    stopSession(true);
    return;
  }
  if (!score || mode) return;
  const token = ++sessionSeq;
  mode = kind;
  abort = new AbortController();
  const selected = passage(score, +$("from").value, +$("to").value);
  if (kind === "practice") {
    stand.reset();
    if (!repeating) resetReview();
  } else stand.cursor(null);
  $("audio-message").textContent = "";
  audioUI();
  try {
    const handle = await (kind === "practice" ? startPractice : previewPassage)(
      {
        notes: selected,
        bpm: +$("bpm").value,
        countIn: $("count").checked ? 4 : 0,
        metronome: $("metro").checked,
        signal: abort.signal,
        onUpdate: (data) => {
          if (token !== sessionSeq) return;
          if (data.phase === "count-in") {
            $("mic-state").lastElementChild.textContent =
              "Count in · " + data.countdown;
            return;
          }
          const event = stand.events.get(data.noteId);
          const pos = event
            ? " · M. " + score.measures[event.measure].label
            : "";
          $("mic-state").lastElementChild.textContent =
            (kind === "practice" ? "Listening" : "Playing reference") + pos;
          if (stand.current !== data.noteId) stand.cursor(data.noteId);
          if (kind === "practice") stand.feedback(data.results);
        },
        onFinish: (summary) => {
          if (token !== sessionSeq) return;
          session = null;
          mode = "";
          abort = null;
          stand.cursor(null);
          audioUI();
          if (kind === "practice" && summary) showReview(summary);
          if (loop && route === "studio") begin(kind, true);
        },
        onError: (err) => {
          if (token === sessionSeq) {
            stopSession(false);
            $("audio-message").textContent = err.message;
          }
        },
      },
    );
    if (token !== sessionSeq) handle.stop();
    else session = handle;
  } catch (err) {
    if (token !== sessionSeq) return;
    stopSession(false);
    $("audio-message").textContent =
      err.name === "NotAllowedError"
        ? "Microphone access was denied. Allow microphone access in your browser, then start a new take."
        : err.name === "NotFoundError"
          ? "No microphone was found. Connect one and start again."
          : err.message;
  }
}
$("practice").onclick = () => begin("practice");
$("preview").onclick = () => begin("preview");
function resetReview() {
  review = null;
  $("take-status").textContent = "No take yet";
  $("take-details").replaceChildren(
    make(
      "p",
      "Play a take to see your pitch and rhythm accuracy here.",
      "feedback-empty",
    ),
  );
}
const pitchName = (n) =>
  ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"][
    Math.round(n) % 12
  ] +
  (Math.floor(n / 12) - 1);
function showReview(summary) {
  review = summary;
  takes++;
  stand.feedback(summary.results);
  $("take-status").textContent = "Take " + takes;
  const box = $("take-details");
  box.replaceChildren();
  const metrics = make("div", null, "metrics");
  for (const [name, value] of [
    ["Pitch accuracy", summary.pitchAccuracy],
    ["Rhythm accuracy", summary.rhythmAccuracy],
    ["Notes assessed", summary.coverage],
  ]) {
    const m = make("div");
    m.append(
      make("strong", Number.isFinite(value) ? Math.round(value) + "%" : "—"),
      make("span", name),
    );
    metrics.append(m);
  }
  box.append(metrics);
  const groups = new Map();
  for (const r of summary.results) {
    const e = stand.events.get(r.id);
    if (!e) continue;
    if (!groups.has(e.measure)) groups.set(e.measure, []);
    groups.get(e.measure).push([e, r]);
  }
  for (const [idx, items] of groups) {
    const detail = make("details", null, "measure-review");
    const flagged = items.filter(([, r]) => r.status !== "correct").length;
    detail.append(
      make(
        "summary",
        "Measure " +
          score.measures[idx].label +
          " · " +
          (flagged ? flagged + " to review" : "On target"),
      ),
    );
    for (const [e, r] of items) {
      const tone = Array.isArray(e.midi) ? "Chord" : pitchName(e.midi);
      const pitch =
        r.cents == null
          ? ""
          : r.cents === 0
            ? "Centered"
            : Math.abs(r.cents) + "¢ " + (r.cents > 0 ? "sharp" : "flat");
      const timing =
        r.timingMs == null
          ? ""
          : r.timingMs === 0
            ? "On beat"
            : Math.abs(r.timingMs) +
              " ms " +
              (r.timingMs > 0 ? "late" : "early");
      detail.append(
        make(
          "p",
          [
            tone,
            r.status === "unassessed"
              ? "Unassessed"
              : r.status === "missed"
                ? "Missed"
                : pitch,
            timing,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
    }
    const retry = make("button", "Loop this measure slower", "outline");
    retry.onclick = () => {
      if (mode) stopSession(false);
      setRange(idx, idx);
      setBpm(Math.max(30, Math.round(+$("bpm").value * 0.8)));
      setLoop(true);
      begin("practice");
    };
    detail.append(retry);
    box.append(detail);
  }
}
function openImport(item = null) {
  stopSession(false);
  ++importSeq;
  importTarget = item;
  parsedImport = null;
  $("import-form").reset();
  $("import-fields").hidden = true;
  $("save-import").disabled = true;
  $("import-message").textContent = "";
  $("attach-info").textContent = item
    ? "Attach your violin part for " +
      [item.title, item.movement].filter(Boolean).join(" · ") +
      ". " +
      (item.syllabusEdition || item.edition || "")
    : "Add violin sheet music to My scores on this device.";
  $("importer").showModal();
}
$("top-import").onclick = () => openImport();
$("mine-import").onclick = () => openImport();
$("dismiss").onclick = () => $("importer").close();
$("importer").addEventListener("close", () => {
  ++importSeq;
  parsedImport = null;
});
$("file").onchange = async () => {
  const file = $("file").files[0],
    seq = ++importSeq;
  parsedImport = null;
  $("import-fields").hidden = true;
  $("save-import").disabled = true;
  if (!file) return;
  try {
    $("import-message").textContent = "Reading " + file.name + "…";
    const xml = await readScoreFile(file);
    if (seq !== importSeq) return;
    const desc = describeScore(xml);
    $("import-title").value =
      importTarget?.title || desc.title || file.name.replace(/\.[^.]+$/, "");
    $("part").replaceChildren(
      ...desc.parts.map((p) => option(p.id, p.name || p.id)),
    );
    $("part").value = (
      desc.parts.find((p) => /violin|violino/i.test(p.name)) || desc.parts[0]
    ).id;
    parsedImport = desc;
    $("import-fields").hidden = false;
    $("save-import").disabled = false;
    $("import-message").textContent = file.name;
  } catch (err) {
    if (seq === importSeq) $("import-message").textContent = err.message;
  }
};
$("import-form").onsubmit = async (event) => {
  event.preventDefault();
  if (!parsedImport) return;
  $("save-import").disabled = true;
  try {
    const partId = $("part").value,
      clean = parsePart(parsedImport.doc, partId);
    const item = {
      id: crypto.randomUUID(),
      catalogId: importTarget?.id || null,
      title: $("import-title").value.trim() || "Personal score",
      composer: parsedImport.composer || importTarget?.composer || "",
      level: importTarget?.level,
      list: importTarget?.list,
      movement: importTarget?.movement,
      collection: "personal",
      partId,
      xml: clean.xml,
      saved: Date.now(),
      edition:
        "Personal score · " +
        ($("part").selectedOptions[0]?.textContent || "Violin"),
    };
    await saveScore(item);
    personal.push(item);
    mergeLibrary();
    $("importer").close();
    openPiece(item);
  } catch (err) {
    $("save-import").disabled = false;
    $("import-message").textContent =
      "Unable to save this score. " + err.message;
  }
};
window.addEventListener("hashchange", navigate);
window.addEventListener("pagehide", () => stopSession(false));
async function init() {
  try {
    [bundled, catalog, personal] = await Promise.all([
      json("scores/manifest.json"),
      json("catalog.json"),
      localScores().catch(() => {
        storageError = "Local score storage is unavailable in this browser.";
        return [];
      }),
    ]);
    const composers = [...new Set(catalog.map((piece) => piece.composer).filter(Boolean))];
    composers.sort((a, b) => a.localeCompare(b));
    for (const composer of composers) $("composer-filter").add(option(composer, composer));
    const params = new URLSearchParams(location.search);
    const composer = params.get("composer");
    if (composers.includes(composer)) $("composer-filter").value = composer;
    $("query").value = params.get("q") || "";
    mergeLibrary();
    navigate();
    const initial =
      library.find((p) => p.id === "ode-to-joy") ||
      library.find((p) => p.ready);
    if (route === "studio") await openPiece(initial, false);
    else {
      const firstOpen = () => {
        if (selectedRoute() === "studio" && !current) {
          window.removeEventListener("hashchange", firstOpen);
          openPiece(initial, false);
        }
      };
      window.addEventListener("hashchange", firstOpen);
    }
  } catch (err) {
    $("audio-message").textContent =
      "The studio could not open. " + err.message;
  }
}
init();
