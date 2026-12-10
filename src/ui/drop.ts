/**
 * Files dropped on the page. Both modes take drops: the file mode opens one file in its editor,
 * the project mode opens folders, zips and sets of files. A drop is taken while its event runs,
 * as the browser takes the items back after; the entries it gives stay readable.
 */

export interface Drop {
  /** What was dropped, as entries that tell files from folders, where the browser gives them. */
  entries: FileSystemEntry[];
  files: File[];
}

export const isZip = (file: File) => /\.zip$/i.test(file.name);

function takeDrop(transfer: DataTransfer): Drop | undefined {
  const entries = [...transfer.items].flatMap((item) => {
    const entry = item.kind === 'file' ? item.webkitGetAsEntry() : null;
    return entry ? [entry] : [];
  });
  const files = [...transfer.files];
  return entries.length || files.length ? { entries, files } : undefined;
}

/** The drop's one plain file, which the editor can open: not a folder, a zip or one of several. */
export function loneFile({ entries, files }: Drop): File | undefined {
  const [file] = files;
  if (files.length !== 1 || !file || isZip(file)) return undefined;
  if (entries.length > 1 || entries[0]?.isDirectory) return undefined;
  return file;
}

/**
 * Takes files dropped anywhere on the page while `panel` is shown, and marks the panel with
 * `data-drop` while they are dragged over it.
 */
export function acceptDrops(panel: HTMLElement, onDrop: (drop: Drop) => void): void {
  const carriesFiles = (event: DragEvent) =>
    !panel.hidden && !!event.dataTransfer?.types.includes('Files');
  document.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    panel.dataset.drop = '';
  });
  document.addEventListener('dragleave', (event) => {
    if (event.relatedTarget === null) delete panel.dataset.drop;
  });
  document.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    delete panel.dataset.drop;
    const drop = event.dataTransfer && takeDrop(event.dataTransfer);
    if (drop) onDrop(drop);
  });
}
