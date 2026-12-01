const paths = {
  strings:
    "M3 17c3-1 4-8 6-10M7 20c4-3 6-12 8-17M12 21c4-5 6-12 8-16M13 3l-1 3m-1 4-2 6",
  stand: "M3 4h18l-2 11H5L3 4Zm9 11v6m-5 0 5-4 5 4M8 8h3m2 0h3m-8 3h7",
  library: "M3 4h4v16H3zM9 4h4v16H9zM15 6l4-1 3 14-4 1z",
  folder: "M3 7V5h7l2 2h9v13H3z",
  upload: "M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5",
  violin:
    "M4 20l3-3m0-6c2-1 1-3 3-4 1 0 2 1 3 0l6-6 3 3-6 6c-1 1 1 2 0 4-1 2-3 1-4 3 0 2-2 3-4 3-3 0-5-3-4-6 0-1 1-2 3-3zM9 14l9-10",
  disc: "M12 22a10 10 0 1 0 0-20 10 10 0 1 0 0 20Zm0-7a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  score:
    "M4 3h12l4 4v14H4zM15 3v5h5M9 16v-5l5-1v5M9 16c-3-1-4 2-2 2 1 0 2-1 2-2Zm5-1c-3-1-4 2-2 2 1 0 2-1 2-2Z",
  expand: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  sliders: "M4 5h5m4 0h7M4 12h10m4 0h2M4 19h2m4 0h10M9 3v4m5 3v4m-7 3v4",
  metro: "M9 3h6l5 18H4zM10 15l8-9M8 17h8",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3 2",
  mic: "M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zm-4 6a7 7 0 0 0 14 0m-7 7v3m-4 0h8",
  play: "m7 4 13 8-13 8z",
  stop: "M6 6h12v12H6z",
  repeat: "M4 10V7h14l-3-3m3 3-3 3M20 14v3H6l3 3m-3-3 3-3",
  wave: "M2 12h3l2-5 3 11 3-15 3 17 2-8h4",
  search: "M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm5-2 6 6",
  close: "M5 5l14 14M19 5 5 19",
  note: "M8 16V5l11-2v11m-11 2c-4-1-7 2-5 4s5 0 5-4Zm11-2c-4-1-7 2-5 4s5 0 5-4Z",
};
export function icons(root = document) {
  for (const el of root.querySelectorAll("i[data-icon]")) {
    const path = paths[el.dataset.icon];
    if (path)
      el.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
        path +
        '"/></svg>';
  }
}
