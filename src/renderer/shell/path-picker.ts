export interface PathPickerRequest {
  title: string;
  /** `directory` returns the folder that is open; `files` returns matching files picked inside it. */
  mode: 'directory' | 'files';
  /** Lower-case extensions without the dot; files mode only. Empty lists every file. */
  extensions?: readonly string[];
  /** Allow several files; files mode only. */
  multiple?: boolean;
  /**
   * The folder being chosen may not exist yet — a backup destination, an
   * output folder. This is the native dialog's "新建文件夹": the operation
   * that follows the pick creates what was named.
   */
  create?: boolean;
}

export type PathPickerOutcome = string[] | null;
export type PathPickerOpener = (request: PathPickerRequest) => Promise<PathPickerOutcome>;

let opener: PathPickerOpener | null = null;

/** The mounted dialog registers itself here. Returns the one it replaced. */
export function setPathPickerOpener(next: PathPickerOpener | null): PathPickerOpener | null {
  const previous = opener;
  opener = next;
  return previous;
}

/**
 * Asks the person to pick a local path. Resolves null when the dialog is
 * cancelled, and also where no dialog is mounted — the Electron window uses
 * native dialogs and never gets here.
 */
export function requestPaths(request: PathPickerRequest): Promise<PathPickerOutcome> {
  return opener ? opener(request) : Promise.resolve(null);
}
