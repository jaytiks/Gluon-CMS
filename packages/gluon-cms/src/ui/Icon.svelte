<script>
  /** Small inline icons. Always decorative: the button or link around them carries the name. */
  let { name } = $props();

  const MIRRORED = new Set(['undo', 'redo', 'listBullet', 'listOrdered', 'quote']);

  /** @type {Record<string, string>} */
  const paths = {
    up: 'M12 5l-7 7h4v7h6v-7h4z',
    down: 'M12 19l7-7h-4V5H9v7H5z',
    copy: 'M8 8h11v11H8zM5 5h11v2H7v9H5z',
    trash: 'M6 7h12l-1 13H7zM9 4h6l1 2H8z',
    plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
    eye: 'M12 5C6.5 5 2.7 9.2 1.5 12c1.2 2.8 5 7 10.5 7s9.3-4.2 10.5-7C21.3 9.2 17.5 5 12 5zm0 11.5a4.5 4.5 0 110-9 4.5 4.5 0 010 9zm0-2.5a2 2 0 100-4 2 2 0 000 4z',
    desktop: 'M3 4h18v12H3zm2 2v8h14V6zM8 18h8v2H8z',
    phone: 'M7 2h10v20H7zm2 2v14h6V4z',
    close: 'M6.4 5L12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4z',
    menu: 'M4 6h16v2H4zM4 11h16v2H4zM4 16h16v2H4z',
    chevronDown: 'M6 9l6 6 6-6-1.4-1.4L12 12.2 7.4 7.6z',
    chevronUp: 'M6 15l6-6 6 6-1.4 1.4L12 11.8l-4.6 4.6z',
    sortAsc: 'M12 6l5 6H7z',
    sortDesc: 'M12 18l-5-6h10z',
    sortNone: 'M12 4l4 5H8zM12 20l-4-5h8z',
    filter: 'M4 5h16l-6 7v6l-4 2v-8z',
    search: 'M10 4a6 6 0 104.5 10l5 5 1.5-1.5-5-5A6 6 0 0010 4zm0 2a4 4 0 110 8 4 4 0 010-8z',
    bold: 'M8 4h5a4 4 0 012.8 6.9A4 4 0 0114 20H8zm3 3v4h2a2 2 0 000-4zm0 7v3h3a1.5 1.5 0 000-3z',
    italic: 'M10 4h8v2h-3l-3 12h3v2H7v-2h3l3-12h-3z',
    underline: 'M7 4h2v7a3 3 0 006 0V4h2v7a5 5 0 01-10 0zM5 19h14v2H5z',
    strike: 'M4 11h16v2H4zM12 4c3 0 5 1.5 5 4h-2c0-1.2-1.2-2-3-2s-3 .8-3 2c0 .5.3 1 .8 1.3H7.1A3.6 3.6 0 017 8c0-2.5 2-4 5-4zm3 10.5c.6.5 1 1.2 1 2.5 0 2.5-2 3-4 3-3 0-5-1.5-5-4h2c0 1.2 1.3 2 3 2s2-.6 2-1.5c0-.8-.4-1.4-1-2z',
    code: 'M8.6 16.6L4 12l4.6-4.6L10 8.8 6.8 12l3.2 3.2zm6.8 0L20 12l-4.6-4.6L14 8.8l3.2 3.2-3.2 3.2z',
    listBullet: 'M4 5.5a1.5 1.5 0 103 0 1.5 1.5 0 00-3 0zM9 5h11v2H9zM4 12a1.5 1.5 0 103 0 1.5 1.5 0 00-3 0zm5-1h11v2H9zm-5 7.5a1.5 1.5 0 103 0 1.5 1.5 0 00-3 0zM9 17h11v2H9z',
    listOrdered: 'M4 4h2v5H5V5H4zm5 1h11v2H9zm0 6h11v2H9zm0 6h11v2H9zM4 11h3v1l-2 2h2v1H4v-1l2-2H4zm0 6h3v4H4v-1h2v-.5H5v-1h1V18H4z',
    quote: 'M6 17h3l2-4V7H5v6h3zm8 0h3l2-4V7h-6v6h3z',
    hr: 'M4 11h16v2H4z',
    link: 'M10.6 13.4a1 1 0 010-1.4l3-3a1 1 0 111.4 1.4l-3 3a1 1 0 01-1.4 0zM8 18a4 4 0 01-2.8-6.8l2-2 1.4 1.4-2 2A2 2 0 009.4 15.4l2-2 1.4 1.4-2 2A4 4 0 018 18zm8.8-5.2l-1.4-1.4 2-2a2 2 0 00-2.8-2.8l-2 2-1.4-1.4 2-2a4 4 0 015.6 5.6z',
    image: 'M4 5h16v14H4zm2 2v8l4-4 3 3 2-2 3 3V7zm9 1.5a1.5 1.5 0 110 3 1.5 1.5 0 010-3z',
    undo: 'M9 7V4L4 9l5 5v-3h5a4 4 0 010 8h-3v2h3a6 6 0 000-12z',
    redo: 'M15 7V4l5 5-5 5v-3h-5a4 4 0 000 8h3v2h-3a6 6 0 010-12z',
    file: 'M6 3h8l5 5v13H6zm7 1.5V9h4.5z',
    folder: 'M3 5h7l2 2.5h9V19H3z',
    grid: 'M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z',
    table: 'M4 5h16v3H4zm0 5h16v3H4zm0 5h16v3H4z',
    upload: 'M11 16V8l-3 3-1.4-1.4L12 4.2l5.4 5.4L16 11l-3-3v8zM5 18h14v2H5z'
  };
</script>

<!-- Icons that point along the line of text are mirrored in right-to-left layouts. -->
<svg class="g-icon" class:g-icon--mirror={MIRRORED.has(name)} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor">
  <path d={paths[name] ?? ''} />
</svg>
