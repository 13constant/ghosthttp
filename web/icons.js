const paths = {
  filter:'M3 6h5m4 0h9M3 18h11m4 0h3M3 12h13m4 0h1M8 4v4m8 8v4m2-10v4',
  activity:'M2 12h5l3-9 4 18 3-9h5',
  history:'M3 11a9 9 0 1 1 2 7M3 4v7h6M12 7v5l3 2',
  compare:'M5 7v10a2 2 0 0 0 2 2h6m-3-3 3 3-3 3M19 17V7a2 2 0 0 0-2-2h-6m3-3-3 3 3 3M7.5 4.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM21.5 19.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  copy:'M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM16 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h1',
  settings:'M9.5 3 10 2h4l.6 2.4 2 .9 2.2-1.2 2.8 3-1.2 2 1 2.1 1.6.6v3.1l-2.3.6-1 2 1 2.2-2.8 2.4-2.1-1.2-2 .8-.6 1.8h-3.6L9 21l-2-.9-2.2 1.2-2.6-3 1.2-2-1-2-1.7-.6v-3.6l2.3-.6 1-2-1-2 2.8-2.5 2.1 1.3 1.6-.6ZM16 12.5a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  pause:'M7 5h3v14H7zM14 5h3v14h-3z',play:'M6 4.7c0-1 .8-1.3 1.6-.8L20 11.2c.7.4.7 1.2 0 1.6L7.6 20.1c-.8.5-1.6.2-1.6-.8z',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  star:'m12 2 3.1 6.4 7 1-5 5 1.1 7-6.2-3.3-6.2 3.3 1.1-7-5-5 7-1z',
  search:'M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM16 16l5 5',
  chevronDown:'m6 9 6 6 6-6',chevronLeft:'m15 6-6 6 6 6',chevronRight:'m9 6 6 6-6 6',arrowUp:'M12 20V4m-6 6 6-6 6 6',arrowDown:'M12 4v16m-6-6 6 6 6-6',
  x:'m6 6 12 12M6 18 18 6',check:'m5 12 4 4 10-10',
  success:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  layers:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  data:'M4 6c0-5 16-5 16 0S4 11 4 6v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0',
  braces:'M9 3H7a2 2 0 0 0-2 2v5l-2 2 2 2v5a2 2 0 0 0 2 2h2M15 3h2a2 2 0 0 1 2 2v5l2 2-2 2v5a2 2 0 0 1-2 2h-2',
  expand:'M9 3H3v6M15 3h6v6M3 15v6h6m12-6v6h-6',
  shrink:'M3 9h6V3m6 0v6h6M9 21v-6H3m12 6v-6h6',
  shield:'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5zM8.5 11.5l2.5 2.7 5-5',
  swap:'M3 8h18l-4-4m4 12H3l4 4',
  alert:'M12 3 2 21h20L12 3Zm0 6v5m0 3v.5',
  arrow:'M3 12h18m-6-6 6 6-6 6',
  terminal:'m4 6 6 6-6 6m9 0h7',
}

export function icon(name) {
  const fill = ['pause','play'].includes(name) ? 'currentColor' : 'none'
  return `<svg class="ico" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="${fill}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`
}
document.querySelectorAll('[data-icon]').forEach(el => el.outerHTML = icon(el.dataset.icon))
