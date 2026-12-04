import type { ActionHash } from '@holochain/client';
import type { FileStorageClient } from '@holochain-open-dev/file-storage';
import type { ArkClient } from '../ark-client';
import type { TreeStore } from '../stores/tree.svelte';
import type { DocumentSummary, Folder } from '../types';
import { folderPath as ancestorsOf } from '../tree/paths';
import { parseFrontMatter } from './frontmatter';
import { decodeAttachment, isIndexableText } from '../attachments/text';
import { readFileBytes, withReadRetry } from './read-files';

export interface ImportFile {
  name: string;
  text: string;
  /** The file's modification time (ms), the date of last resort. */
  lastModified?: number;
}

/**
 * Front-matter keys the importer turns into something else (title, date,
 * filing, attachments, import id) or that describe an export rather than the
 * document. Every OTHER key is kept as document metadata, which is what lets
 * an export this tool was not written for — HackMD's `tags`, say — arrive
 * with everything it carried.
 */
const CONSUMED = new Set([
  'title',
  'date',
  'meeting_date',
  'folder',
  'committee',
  'attachments',
  'drupal_node',
  'import_id',
  'prior_versions',
]);

/** Mirrors MAX_META_BYTES in the integrity zome. */
const MAX_META_BYTES = 8 * 1024;
const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * The front-matter keys to keep, in order, stopping short of the DNA's
 * metadata limit: one oversized stray key must cost that key, not the
 * document (an invalid create stops the whole import).
 */
function extraMeta(meta: Record<string, string>, reserved: number): Record<string, string> {
  const out: Record<string, string> = {};
  let used = reserved;
  for (const [k, v] of Object.entries(meta)) {
    if (CONSUMED.has(k) || !k) continue;
    const size = bytes(k) + bytes(v);
    if (used + size > MAX_META_BYTES) continue;
    used += size;
    out[k] = v;
  }
  return out;
}

/** YYYY-MM-DD in local time, which is the day the file's owner saw. */
function isoDay(ms: number | undefined): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface PlannedDoc {
  name: string;
  title: string;
  date: string;
  /**
   * Where the document belongs, as a "/"-joined path from the root:
   * "Finance and Legal/2014". A single segment — which is all a Drupal export's
   * `committee:` key ever produces — is a root folder, exactly as before.
   * ark's own export writes the full path as `folder:`, which is what lets a
   * nested tree survive a round trip instead of being flattened.
   *
   * Empty means filed nowhere — the document lands in the Unfiled bin.
   */
  folderPath: string;
  import_id: string;
  body: string;
  attachments: string[];
  /** Front matter the importer does not interpret, kept as metadata (tags…). */
  meta: Record<string, string>;
  /** Whether the file itself named a folder, as opposed to being given one. */
  namedFolder: boolean;
}

export interface ImportPlan {
  create: PlannedDoc[];
  skipped: { name: string; import_id: string }[];
  /** Folder PATHS that do not exist yet; runImport creates each segment. */
  newFolders: string[];
  /**
   * New files titled "Untitled" with a blank body — notes that were opened
   * and never written in, which a HackMD export includes all the same. Always
   * listed; left out of `create` only under `ignoreEmptyUntitled`.
   */
  emptyUntitled: { name: string }[];
}

export interface PlanOptions {
  /**
   * Where documents that name no folder go; empty leaves them unfiled. For a
   * flat export (HackMD: one directory, no folder key anywhere) — see
   * `suggestedFolder`.
   */
  defaultFolder?: string;
  /** Leave empty "Untitled" notes out of the import. */
  ignoreEmptyUntitled?: boolean;
}

/**
 * Every live folder by its full path from the root. Path rather than bare
 * name, because thirteen committees each have a "2014" and matching an import
 * to whichever one happened to be first in the list would file it wrongly.
 */
function pathsOf(folders: Folder[]): Map<string, string> {
  const live = folders.filter((f) => !f.deleted);
  const byPath = new Map<string, string>();
  for (const folder of live) {
    byPath.set(
      ancestorsOf(live, folder.id)
        .map((f) => f.name)
        .join('/'),
      folder.id,
    );
  }
  return byPath;
}

/**
 * The folder a path names, if it already exists.
 *
 * A single-segment path also matches a folder of that name at ANY depth — the
 * behaviour every `committee:`-based import has always had, kept so that
 * re-importing a Drupal export into an archive whose committees were since
 * tucked under a parent still lands where it did before.
 */
function resolvePath(byPath: Map<string, string>, path: string): string | undefined {
  const exact = byPath.get(path);
  if (exact || path.includes('/')) return exact;
  for (const [known, id] of byPath) {
    if (known === path || known.endsWith(`/${path}`)) return id;
  }
  return undefined;
}

/**
 * A dry run. Nothing is written until runImport is called with this plan, so
 * the user sees exactly what an import will do — including what it will skip
 * because the archive already has it.
 */
export function planImport(
  files: ImportFile[],
  existing: DocumentSummary[],
  folders: Folder[],
  { defaultFolder = '', ignoreEmptyUntitled = false }: PlanOptions = {},
): ImportPlan {
  const known = new Set(
    existing.map((doc) => doc.meta.import_id).filter((id): id is string => Boolean(id)),
  );
  const byPath = pathsOf(folders);

  const create: PlannedDoc[] = [];
  const skipped: { name: string; import_id: string }[] = [];
  const newFolders: string[] = [];
  const emptyUntitled: { name: string }[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    const { meta, body } = parseFrontMatter(file.text);
    const import_id = meta.drupal_node ? `drupal:${meta.drupal_node}` : `file:${file.name}`;

    if (known.has(import_id) || seen.has(import_id)) {
      skipped.push({ name: file.name, import_id });
      continue;
    }
    seen.add(import_id);

    if (!body.trim() && /^untitled$/i.test((meta.title ?? '').trim())) {
      emptyUntitled.push({ name: file.name });
      if (ignoreEmptyUntitled) continue;
    }

    // `folder` is what ark's own export writes (a full path); `committee` is
    // what the Drupal export carries (one root folder). Either way this is a
    // path, and one with no separator is a root folder.
    //
    // Neither key means the document is filed nowhere, and it stays nowhere —
    // it belongs in the Unfiled bin, not in a folder literally named "Unfiled".
    // Export omits `folder:` for exactly these documents, so inventing a folder
    // here would mean a round trip through export and back silently files every
    // unfiled document.
    const named = meta.folder || meta.committee || '';
    const path = named || defaultFolder.trim();
    if (path && !resolvePath(byPath, path) && !newFolders.includes(path)) newFolders.push(path);

    const title = meta.title || baseOf(file.name).replace(/\.md$/i, '');
    // A file with no date key at all (HackMD) is dated by its modification
    // time. One whose date is present but empty stays undated: that is what
    // ark's own export writes for an undated document.
    const date =
      meta.meeting_date ||
      meta.date ||
      ('date' in meta || 'meeting_date' in meta ? '' : isoDay(file.lastModified));
    const reserved = bytes(`title${title}date${date}import_id${import_id}`);

    create.push({
      name: file.name,
      title,
      date,
      folderPath: path,
      namedFolder: Boolean(named),
      meta: extraMeta(meta, reserved),
      import_id,
      body,
      attachments: (meta.attachments ?? '')
        .split(/[,\n]/)
        .map((a) => a.trim())
        .filter(Boolean),
    });
  }

  return { create, skipped, newFolders, emptyUntitled };
}

/**
 * The folder to offer for a flat export: the directory the user picked, when
 * not one document names a folder of its own. Anything else — a single
 * document that does, or files picked individually — suggests nothing, so an
 * ark export's deliberately unfiled documents stay unfiled on the way back in.
 */
export function suggestedFolder(plan: ImportPlan): string {
  if (plan.create.length === 0 || plan.create.some((doc) => doc.namedFolder)) return '';
  const tops = new Set(
    plan.create.map((doc) => (doc.name.includes('/') ? doc.name.split('/')[0] : '')),
  );
  return tops.size === 1 ? [...tops][0] : '';
}

export interface AttachmentMatch {
  byImportId: Map<string, File[]>;
  /** Named in front matter but not attachable, with the reason. */
  unmatched: { title: string; name: string; reason: 'not found' | 'ambiguous' }[];
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p: string) => p.split('/').pop() ?? p;

/**
 * Match each planned document's front-matter attachment names against the files
 * the user picked.
 *
 * Prefers a file in the same directory as the document, because generic names
 * recur across an export — several meetings can each ship an `agenda.pdf`. A
 * global first-wins match would attach one meeting's agenda to every document
 * that mentions the name, and a plausible wrong attachment is worse than a
 * missing one: nobody goes looking for it. Where the name is genuinely
 * ambiguous this reports rather than guesses.
 */
export function matchAttachments(
  planned: PlannedDoc[],
  files: { name: string; file: File }[],
): AttachmentMatch {
  const byBase = new Map<string, { dir: string; file: File }[]>();
  for (const f of files) {
    const base = baseOf(f.name);
    byBase.set(base, [...(byBase.get(base) ?? []), { dir: dirOf(f.name), file: f.file }]);
  }

  const byImportId = new Map<string, File[]>();
  const unmatched: AttachmentMatch['unmatched'] = [];
  for (const doc of planned) {
    const docDir = dirOf(doc.name);
    const matched: File[] = [];
    for (const wanted of doc.attachments) {
      const candidates = byBase.get(baseOf(wanted)) ?? [];
      const sameDir = candidates.filter((c) => c.dir === docDir);
      const pick =
        sameDir.length === 1 ? sameDir[0] : candidates.length === 1 ? candidates[0] : undefined;
      if (pick) matched.push(pick.file);
      else {
        unmatched.push({
          title: doc.title,
          name: wanted,
          reason: candidates.length === 0 ? 'not found' : 'ambiguous',
        });
      }
    }
    if (matched.length) byImportId.set(doc.import_id, matched);
  }
  return { byImportId, unmatched };
}

export async function runImport(
  plan: ImportPlan,
  deps: {
    ark: ArkClient;
    tree: TreeStore;
    folders: Folder[];
    files?: FileStorageClient;
    attachments?: Map<string, File[]>;
    /**
     * Called with a text attachment's decoded content as it is uploaded, so
     * the search index picks it up during import rather than waiting for a
     * human to open the document and trigger `Attachments.svelte`'s own
     * indexing. Optional and narrow (not the SearchStore itself) so this
     * module does not depend on the store.
     */
    onAttachmentText?: (original: ActionHash, name: string, text: string) => void;
    /**
     * Called with the running count of documents created in THIS call, after
     * each one lands. The caller slices a large import into batches, so a
     * per-batch count is as fine-grained as the progress label could get
     * without this: 25 documents on the reference archive is minutes of a
     * frozen number, which is exactly what "the count did not update" is
     * describing. Optional, and reports a count rather than taking the store,
     * so this module keeps depending on nothing above it.
     */
    onProgress?: (created: number) => void;
  },
): Promise<{ created: number; attached: number; attachmentsFailed: string[] }> {
  const byPath = pathsOf(deps.folders);
  // Each missing path is created a segment at a time, so importing into
  // "Finance and Legal/2014" makes the year under the committee rather than a
  // root folder whose name contains a slash.
  for (const path of plan.newFolders) {
    let parent: string | null = null;
    let sofar = '';
    for (const segment of path.split('/').filter(Boolean)) {
      sofar = sofar ? `${sofar}/${segment}` : segment;
      const existing = resolvePath(byPath, sofar);
      if (existing) {
        parent = existing;
        continue;
      }
      const id: string = await deps.tree.addFolder(segment, parent);
      byPath.set(sofar, id);
      parent = id;
    }
  }

  let created = 0;
  let attached = 0;
  const attachmentsFailed: string[] = [];
  for (const planned of plan.create) {
    const original = await deps.ark.createDocument({
      body: planned.body,
      meta: {
        ...planned.meta,
        title: planned.title,
        date: planned.date,
        import_id: planned.import_id,
      },
      folder_id: planned.folderPath
        ? (resolvePath(byPath, planned.folderPath) ?? null)
        : null,
    });
    created++;
    deps.onProgress?.(created);

    // Attachments are part of the archive, so a failure here is reported, not
    // thrown: losing the document because its budget spreadsheet would not
    // upload would be a worse outcome than an incomplete document plus a note.
    const files = deps.attachments?.get(planned.import_id) ?? [];
    for (const file of files) {
      try {
        // Read the bytes here rather than letting `uploadFile` read them.
        //
        // These `File` handles were acquired when the folder was picked and
        // are read minutes later, once every document ahead of this one has
        // been written — by far the most exposed read in the import, and
        // `NotReadableError` is specifically the error for a handle that has
        // gone bad since it was taken. Owning the read is what makes a retry
        // possible at all: retrying `uploadFile` would re-send chunks already
        // committed, while retrying a read costs nothing but the read.
        //
        // Two other things fall out of it. `uploadFile` splits the file and
        // reads every chunk with `Promise.all`, so a large attachment was
        // itself an unbounded read; from an in-memory blob it touches no file
        // at all. And a text attachment used to be read twice — once to
        // upload, once to index — which is now once.
        const bytes = await withReadRetry(() => readFileBytes(file));
        const upload = new File([bytes], file.name, {
          type: file.type,
          lastModified: file.lastModified,
        });
        const hash = await deps.files!.uploadFile(upload);
        await deps.ark.attachFile(original, hash);
        attached++;
        // Index eagerly, right while the bytes are already in hand, instead
        // of leaving attachment search dead until someone happens to open
        // this document. Twenty-five files (one import slice) is trivial to
        // do eagerly.
        if (deps.onAttachmentText && isIndexableText(file.name, file.type)) {
          deps.onAttachmentText(original, file.name, decodeAttachment(bytes));
        }
      } catch (e) {
        attachmentsFailed.push(`${planned.title}: ${file.name} (${e})`);
      }
    }
  }
  return { created, attached, attachmentsFailed };
}
