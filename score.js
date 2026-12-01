import { unzipSync, strFromU8 } from "./vendor/fflate.js";

const children = (node, tag) =>
  Array.from(node.children).filter((e) => e.localName === tag);
const pick = (node, selector) =>
  node.querySelector(selector)?.textContent.trim() || "";
const EPS = 0.00001;
const XML_LIMIT = 24 * 1024 * 1024;

function documentFor(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror"))
    throw new Error("This file contains invalid XML.");
  return doc;
}

export async function readScoreFile(file) {
  if (file.size > XML_LIMIT)
    throw new Error("Choose a score smaller than 24 MB.");
  if (!/\.mxl$/i.test(file.name)) return file.text();
  const raw = new Uint8Array(await file.arrayBuffer());
  function member(path) {
    const entry = unzipSync(raw, {
      filter: (e) => e.name === path && e.originalSize <= XML_LIMIT,
    })[path];
    if (!entry)
      throw new Error(
        "The compressed score is missing a readable MusicXML document.",
      );
    return strFromU8(entry);
  }
  const container = documentFor(member("META-INF/container.xml"));
  const path = container.querySelector("rootfile")?.getAttribute("full-path");
  if (!path) throw new Error("The MXL archive has no score.");
  return member(path);
}

export function describeScore(xml) {
  const doc = documentFor(xml);
  if (doc.documentElement.localName !== "score-partwise")
    throw new Error("Choose a partwise MusicXML score.");
  const actual = children(doc.documentElement, "part");
  const parts = Array.from(doc.querySelectorAll("part-list > score-part"))
    .map((p) => ({
      id: p.id || p.getAttribute("id"),
      name: pick(p, "part-name"),
    }))
    .filter((p) => actual.some((a) => a.getAttribute("id") === p.id));
  if (!parts.length) throw new Error("No instrument parts were found.");
  return {
    doc,
    parts,
    title: pick(doc, "work-title") || pick(doc, "movement-title"),
    composer: pick(doc, 'creator[type="composer"]'),
  };
}

function safeXml(doc, partId) {
  const copy = doc.cloneNode(true);
  for (const el of [
    ...copy.querySelectorAll("score-partwise > part, part-list > score-part"),
  ]) {
    if (el.getAttribute("id") !== partId) el.remove();
  }
  // Only score notation is needed. Remove external media before engraving a personal import.
  for (const el of copy.querySelectorAll(
    "credit, link, image, opus, bookmark, grouping, part-group, identification > miscellaneous",
  ))
    el.remove();
  for (const el of copy.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      if (
        attr.localName === "href" ||
        attr.localName === "source" ||
        attr.name.startsWith("on")
      )
        el.removeAttributeNode(attr);
    }
  }
  return new XMLSerializer().serializeToString(copy.documentElement);
}

export function parsePart(doc, partId) {
  const part = children(doc.documentElement, "part").find(
    (p) => p.getAttribute("id") === partId,
  );
  if (!part) throw new Error("The selected violin part is missing.");
  let divisions = 1,
    beats = 4,
    beatType = 4,
    start = 0,
    transpose = 0;
  const measures = [];
  for (const m of children(part, "measure")) {
    const index = measures.length;
    const label = m.getAttribute("number") || String(index + 1);
    let cursor = 0,
      previous = 0,
      length = 0;
    const voices = [];
    for (const el of m.children) {
      if (el.localName === "attributes") {
        divisions = Number(pick(el, "divisions")) || divisions;
        const groups = pick(el, "time > beats");
        if (groups)
          beats = groups.split("+").reduce((s, n) => s + Number(n), 0) || beats;
        beatType = Number(pick(el, "time > beat-type")) || beatType;
        if (el.querySelector("transpose"))
          transpose =
            Number(pick(el, "transpose > chromatic")) +
            12 * Number(pick(el, "transpose > octave-change"));
        continue;
      }
      const duration = Number(pick(el, "duration")) / divisions;
      if (el.localName === "backup") {
        cursor = Math.max(0, cursor - duration);
        continue;
      }
      if (el.localName === "forward") {
        cursor += duration;
        length = Math.max(length, cursor);
        continue;
      }
      if (el.localName !== "note" || duration <= 0 || el.querySelector("grace"))
        continue;
      const chord = !!el.querySelector("chord");
      const at = chord ? previous : cursor;
      let midi = null;
      const step = pick(el, "pitch > step");
      if (step)
        midi =
          12 * (Number(pick(el, "pitch > octave")) + 1) +
          { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[step] +
          Number(pick(el, "pitch > alter")) +
          transpose;
      voices.push({
        at,
        duration,
        midi,
        tieStop: !!el.querySelector('tie[type="stop"], tied[type="stop"]'),
        tieStart: !!el.querySelector('tie[type="start"], tied[type="start"]'),
      });
      if (!chord) {
        previous = at;
        cursor += duration;
      }
      length = Math.max(length, at + duration);
    }
    length = length || (beats * 4) / beatType;
    const times = [
      ...new Set([0, ...voices.map((v) => Math.round(v.at * 100000) / 100000)]),
    ].sort((a, b) => a - b);
    const events = times
      .map((at, k) => {
        const sounding = voices.filter(
          (v) =>
            v.midi !== null && v.at <= at + EPS && v.at + v.duration > at + EPS,
        );
        const pitches = [...new Set(sounding.map((v) => v.midi))];
        const duration = Math.min(
          (times[k + 1] ?? length) - at,
          sounding.length
            ? Math.max(...sounding.map((v) => v.at + v.duration - at))
            : length - at,
        );
        return {
          id: index + "-" + k,
          measure: index,
          at,
          beat: start + at,
          duration,
          midi: pitches.length > 1 ? pitches : (pitches[0] ?? null),
          tieStop: sounding.length === 1 && sounding[0].tieStop,
          tieStart: sounding.length === 1 && sounding[0].tieStart,
        };
      })
      .filter((e) => e.duration > EPS);
    measures.push({ index, label, start, length, events });
    start += length;
  }
  if (!measures.some((m) => m.events.some((e) => e.midi !== null)))
    throw new Error("This part has no pitched notes. Choose the violin part.");
  const tempo =
    Number(part.querySelector("sound[tempo]")?.getAttribute("tempo")) || 80;
  return {
    xml: safeXml(doc, partId),
    measures,
    tempo: Math.round(Math.min(240, Math.max(30, tempo))),
    writtenOrder: !!part.querySelector(
      "repeat, ending, sound[segno], sound[dacapo]",
    ),
  };
}

export function passage(score, first, last) {
  const notes = [];
  for (const m of score.measures.slice(first, last + 1)) {
    for (const event of m.events) {
      const prev = notes.at(-1);
      if (
        prev?.tieStart &&
        event.tieStop &&
        prev.midi === event.midi &&
        Math.abs(prev.beat + prev.duration - event.beat) < EPS
      ) {
        prev.duration += event.duration;
        prev.tieStart = event.tieStart;
      } else notes.push({ ...event });
    }
    const end = notes.at(-1);
    const gap = m.start + m.length - (end.beat + end.duration);
    if (gap > EPS)
      notes.push({
        id: "gap-" + m.index,
        measure: m.index,
        beat: end.beat + end.duration,
        duration: gap,
        midi: null,
      });
  }
  return notes;
}

let database;
function db() {
  if (!database)
    database = new Promise((resolve, reject) => {
      const req = indexedDB.open("arco-violin-studio", 1);
      req.onupgradeneeded = () =>
        req.result.createObjectStore("scores", { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  return database;
}
export async function localScores() {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction("scores").objectStore("scores").getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
export async function saveScore(score) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("scores", "readwrite");
    tx.objectStore("scores").put(score);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
