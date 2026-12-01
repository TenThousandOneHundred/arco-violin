const symbols = {
  correct: "✓",
  pitch: "♯",
  rhythm: "◷",
  "pitch-rhythm": "♯◷",
  missed: "–",
  unassessed: "?",
};
export class MusicStand {
  constructor(sheet, viewport, onMeasure) {
    this.sheet = sheet;
    this.viewport = viewport;
    this.onMeasure = onMeasure;
    this.events = new Map();
    this.nodes = new Map();
    this.marks = new Map();
    sheet.addEventListener("click", (event) => {
      const id = event.target.closest("[data-event]")?.dataset.event;
      if (id) this.onMeasure(this.events.get(id).measure);
    });
    let width = 0,
      timer;
    this.observer = new ResizeObserver(() => {
      const next = sheet.clientWidth;
      if (next > 0 && next !== width) {
        width = next;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (this.display && this.sheet.offsetWidth) this.draw();
        }, 90);
      }
    });
    this.observer.observe(sheet);
  }
  async load(score) {
    const holder = document.createElement("div");
    holder.style.width = "100%";
    const display = new window.opensheetmusicdisplay.OpenSheetMusicDisplay(
      holder,
      {
        backend: "svg",
        autoResize: false,
        drawTitle: false,
        drawSubtitle: false,
        drawCredits: false,
        drawComposer: false,
        drawLyricist: false,
        drawPartNames: false,
        drawPartAbbreviations: false,
        drawMetronomeMarks: true,
        renderSingleHorizontalStaffline: false,
        newSystemFromXML: true,
        newPageFromXML: false,
        defaultColorMusic: "#292d25",
      },
    );
    display.EngravingRules.RenderMultipleRestMeasures = false;
    display.EngravingRules.AutoGenerateMultipleRestMeasuresFromRestMeasures = false;
    display.EngravingRules.UseXMLMeasureNumbers = true;
    await display.load(
      new DOMParser().parseFromString(score.xml, "application/xml"),
    );
    this.score = score;
    this.display = display;
    this.holder = holder;
    this.results = [];
    this.current = null;
    this.events = new Map(
      score.measures.flatMap((m) => m.events.map((e) => [e.id, e])),
    );
    this.sheet.replaceChildren(holder);
    this.viewport.scrollTop = 0;
    this.draw();
  }
  draw() {
    this.display.Zoom = this.sheet.clientWidth < 460 ? 0.77 : 0.89;
    this.display.render();
    this.nodes.clear();
    this.removeOverlays();
    this.display.GraphicSheet.MeasureList.forEach((row, idx) => {
      const events = this.score.measures[idx]?.events;
      if (!events) return;
      for (const measure of row)
        for (const entry of measure?.staffEntries || []) {
          const at = entry.relInMeasureTimestamp.RealValue * 4;
          const event = events.find((e) => Math.abs(e.at - at) < 0.0001);
          if (!event) continue;
          for (const voice of entry.graphicalVoiceEntries)
            for (const note of voice.notes) {
              const node = note.getSVGGElement?.();
              if (node) {
                node.dataset.event = event.id;
                this.nodes.set(event.id, node);
              }
            }
        }
    });
    this.feedback(this.results);
    this.cursor(this.current, false);
  }
  removeOverlays() {
    this.head?.remove();
    this.head = null;
    for (const el of this.marks.values()) el.remove();
    this.marks.clear();
  }
  reset() {
    this.results = [];
    this.current = null;
    this.removeOverlays();
  }
  rect(id) {
    const el = this.nodes.get(id);
    if (!el) return;
    const a = el.getBoundingClientRect(),
      b = this.sheet.getBoundingClientRect();
    return {
      x: a.left - b.left + a.width / 2,
      y: a.top - b.top,
      height: a.height,
    };
  }
  feedback(results) {
    this.results = results;
    for (const r of results) {
      const existing = this.marks.get(r.id);
      if (existing) {
        if (existing.dataset.grade !== r.status) {
          existing.dataset.grade = r.status;
          existing.className = "note-mark " + r.status;
          existing.textContent = symbols[r.status] || "?";
        }
        continue;
      }
      const pos = this.rect(r.id);
      if (!pos) continue;
      const mark = document.createElement("span");
      mark.className = "note-mark " + r.status;
      mark.dataset.grade = r.status;
      mark.textContent = symbols[r.status] || "?";
      mark.style.left = pos.x + "px";
      mark.style.top = pos.y + pos.height + 1 + "px";
      this.sheet.append(mark);
      this.marks.set(r.id, mark);
    }
  }
  cursor(id, scroll = true) {
    this.current = id;
    const pos = this.rect(id);
    if (!pos) {
      if (this.head) this.head.hidden = true;
      return;
    }
    if (!this.head) {
      this.head = document.createElement("div");
      this.head.className = "playhead";
      this.sheet.append(this.head);
    }
    this.head.hidden = false;
    this.head.style.left = pos.x - 8 + "px";
    this.head.style.top = pos.y - 8 + "px";
    this.head.style.height = pos.height + 17 + "px";
    if (scroll) {
      const box = this.head.getBoundingClientRect(),
        vp = this.viewport.getBoundingClientRect();
      if (box.top < vp.top + 6 || box.bottom > vp.bottom - 8)
        this.viewport.scrollTop +=
          box.top - vp.top - this.viewport.clientHeight * 0.27;
    }
  }
}
