/**
 * Bootstrap Icons ("file-earmark-text"), matching the inline-data-URI style
 * `shoelace.ts` uses for the same reason: no fetch, no assets directory,
 * nothing to go wrong in a sandboxed offline iframe.
 */
function fileIcon(bodyPath: string): string {
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 16 16"><path d="M9.5 0H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V4.5L9.5 0Zm0 1v2A1.5 1.5 0 0 0 11 4.5h2V14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1h5.5Z"/>${bodyPath}</svg>`,
    )
  );
}

/** The icon Moss shows beside a document: in the pocket, and in search hits. */
export const DOCUMENT_ICON = fileIcon(
  '<path d="M5.5 7a.5.5 0 0 0 0 1h5a.5.5 0 0 0 0-1h-5ZM5 9.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5a.5.5 0 0 1-.5-.5ZM5.5 11a.5.5 0 0 0 0 1h2a.5.5 0 0 0 0-1h-2Z"/>',
);
