import { describe, expect, it, vi } from 'vitest';
import { matchAttachments, planImport, runImport, suggestedFolder } from './importer';
import type { DocumentSummary, Folder } from '../types';

const file = (name: string, text: string) => ({ name, text });

const minutes = (node: number, committee: string, date: string) =>
  file(
    `${date} ${committee}.md`,
    `---\ntitle: "${committee} Minutes: ${date}"\ncommittee: ${committee}\nmeeting_date: ${date}\ndrupal_node: ${node}\n---\n\nBody for ${node}.\n`,
  );

const minutesText = (node: number, committee: string, date: string, attachment: string) =>
  `---\ntitle: "${committee} Minutes: ${date}"\ncommittee: ${committee}\nmeeting_date: ${date}\ndrupal_node: ${node}\nattachments:\n  - "${attachment}"\n---\n\nBody for ${node}.\n`;

const minutesWithAttachment = (node: number, committee: string, date: string, attachment: string) =>
  file(`${date} ${committee}.md`, minutesText(node, committee, date, attachment));

const folders: Folder[] = [
  { id: 'fnl', name: 'Finance and Legal', parent: null, order: 0, deleted: false },
];

const existingDoc = (importId: string): DocumentSummary => ({
  original: new Uint8Array([1]) as any,
  latest: new Uint8Array([1]) as any,
  author: new Uint8Array([1]) as any,
  created_at: 0,
  updated_at: 0,
  body: '',
  meta: { import_id: importId },
});

describe('planImport', () => {
  it('plans one document per file with folder, title and date mapped', () => {
    const plan = planImport([minutes(1802, 'Finance and Legal', '2026-08-12')], [], folders);
    expect(plan.create).toHaveLength(1);
    expect(plan.create[0].folderPath).toEqual('Finance and Legal');
    expect(plan.create[0].date).toEqual('2026-08-12');
    expect(plan.create[0].import_id).toEqual('drupal:1802');
    expect(plan.create[0].body.trim()).toEqual('Body for 1802.');
  });

  it('leaves a document with no folder or committee filed nowhere', () => {
    // ark's export omits `folder:` for unfiled documents, so a default folder
    // name here would file every unfiled document on a round trip through
    // export and back.
    const plan = planImport(
      [file('loose.md', '---\ntitle: Loose note\ndate: 2019-04-04\n---\n\nBody.\n')],
      [],
      folders,
    );
    expect(plan.create[0].folderPath).toEqual('');
    expect(plan.newFolders).toEqual([]);
  });

  it('lists folders that do not exist yet', () => {
    const plan = planImport([minutes(1, 'Community Life', '2026-01-01')], [], folders);
    expect(plan.newFolders).toEqual(['Community Life']);
  });

  it('does not list a folder that already exists', () => {
    const plan = planImport([minutes(1, 'Finance and Legal', '2026-01-01')], [], folders);
    expect(plan.newFolders).toEqual([]);
  });

  it('skips a file whose import_id is already in the archive', () => {
    const existing = [existingDoc('drupal:1802')];
    const plan = planImport([minutes(1802, 'Finance and Legal', '2026-08-12')], existing, folders);
    expect(plan.create).toEqual([]);
    expect(plan.skipped).toEqual([
      { name: '2026-08-12 Finance and Legal.md', import_id: 'drupal:1802' },
    ]);
  });

  it('falls back to a filename-based import_id with no drupal_node', () => {
    const plan = planImport([file('notes.md', '---\ntitle: Notes\n---\nbody')], [], folders);
    expect(plan.create[0].import_id).toEqual('file:notes.md');
  });

  it('dedupes two files that claim the same import_id', () => {
    const dupe = minutes(1802, 'Finance and Legal', '2026-08-12');
    const plan = planImport([dupe, { ...dupe, name: 'copy.md' }], [], folders);
    expect(plan.create).toHaveLength(1);
    expect(plan.skipped).toHaveLength(1);
  });
});

describe('runImport', () => {
  it('creates missing folders once and files each document into its folder', async () => {
    const ark = { createDocument: vi.fn(async (_input: any) => new Uint8Array([9]) as any) };
    const tree = { addFolder: vi.fn(async (name: string) => `id-${name}`) };
    const plan = planImport(
      [minutes(1, 'Community Life', '2026-01-01'), minutes(2, 'Community Life', '2026-02-01')],
      [],
      folders,
    );

    const result = await runImport(plan, { ark: ark as any, tree: tree as any, folders });

    expect(tree.addFolder).toHaveBeenCalledTimes(1);
    expect(ark.createDocument).toHaveBeenCalledTimes(2);
    expect(ark.createDocument.mock.calls[0][0].folder_id).toEqual('id-Community Life');
    expect(ark.createDocument.mock.calls[0][0].meta.import_id).toEqual('drupal:1');
    expect(result.created).toEqual(2);
  });

  it('reports progress after each document, not only at the end', async () => {
    // The import panel slices a large corpus into batches, so before this the
    // progress label could only move once per 25 documents — minutes of a
    // motionless number on the reference archive, which is what "the count
    // did not update" describes.
    const ark = { createDocument: vi.fn(async (_input: any) => new Uint8Array([9]) as any) };
    const tree = { addFolder: vi.fn(async (name: string) => `id-${name}`) };
    const plan = planImport(
      [
        minutes(1, 'Community Life', '2026-01-01'),
        minutes(2, 'Community Life', '2026-02-01'),
        minutes(3, 'Community Life', '2026-03-01'),
      ],
      [],
      folders,
    );

    const seen: number[] = [];
    await runImport(plan, {
      ark: ark as any,
      tree: tree as any,
      folders,
      onProgress: (n) => seen.push(n),
    });

    expect(seen).toEqual([1, 2, 3]);
  });

  it('creates a nested folder path a segment at a time, under the right parent', async () => {
    const ark = { createDocument: vi.fn(async (_input: any) => new Uint8Array([9]) as any) };
    const made: { name: string; parent: string | null }[] = [];
    const tree = {
      addFolder: vi.fn(async (name: string, parent: string | null) => {
        made.push({ name, parent });
        return `id-${name}`;
      }),
    };
    // What ark's own export writes: a full path, not a bare committee name.
    const exported = file(
      'Finance and Legal/2014/Special meeting.md',
      '---\ntitle: "Special meeting"\nfolder: "Finance and Legal/2014"\n---\nBody.\n',
    );
    const plan = planImport([exported], [], []);
    expect(plan.newFolders).toEqual(['Finance and Legal/2014']);

    await runImport(plan, { ark: ark as any, tree: tree as any, folders: [] });

    expect(made).toEqual([
      { name: 'Finance and Legal', parent: null },
      { name: '2014', parent: 'id-Finance and Legal' },
    ]);
    expect(ark.createDocument.mock.calls[0][0].folder_id).toEqual('id-2014');
  });

  it('files into an existing nested folder rather than making a second one', async () => {
    const ark = { createDocument: vi.fn(async (_input: any) => new Uint8Array([9]) as any) };
    const tree = { addFolder: vi.fn() };
    const nested: Folder[] = [
      ...folders,
      { id: 'y2014', name: '2014', parent: 'fnl', order: 0, deleted: false },
    ];
    const exported = file(
      'Finance and Legal/2014/Special meeting.md',
      '---\ntitle: "Special meeting"\nfolder: "Finance and Legal/2014"\n---\nBody.\n',
    );
    const plan = planImport([exported], [], nested);
    expect(plan.newFolders).toEqual([]);

    await runImport(plan, { ark: ark as any, tree: tree as any, folders: nested });

    expect(tree.addFolder).not.toHaveBeenCalled();
    expect(ark.createDocument.mock.calls[0][0].folder_id).toEqual('y2014');
  });

  it('indexes a text attachment during import, without waiting for a document to be opened', async () => {
    const ark = {
      createDocument: vi.fn(async (_input: any) => new Uint8Array([9]) as any),
      attachFile: vi.fn(async () => null),
    };
    const tree = { addFolder: vi.fn() };
    const files = { uploadFile: vi.fn(async () => new Uint8Array([7]) as any) };
    const plan = planImport(
      [minutesWithAttachment(1, 'Finance and Legal', '2026-01-01', 'notes.txt')],
      [],
      folders,
    );
    const notes = new File(['budget notes here'], 'notes.txt', { type: 'text/plain' });
    const attachments = new Map([[plan.create[0].import_id, [notes]]]);
    const onAttachmentText = vi.fn();

    await runImport(plan, {
      ark: ark as any,
      tree: tree as any,
      folders,
      files: files as any,
      attachments,
      onAttachmentText,
    });

    expect(ark.attachFile).toHaveBeenCalledTimes(1);
    expect(onAttachmentText).toHaveBeenCalledTimes(1);
    const [original, name, text] = onAttachmentText.mock.calls[0];
    expect(original).toEqual(new Uint8Array([9]));
    expect(name).toEqual('notes.txt');
    expect(text).toEqual('budget notes here');
  });

  it('does not index a non-text attachment', async () => {
    const ark = {
      createDocument: vi.fn(async (_input: any) => new Uint8Array([9]) as any),
      attachFile: vi.fn(async () => null),
    };
    const tree = { addFolder: vi.fn() };
    const files = { uploadFile: vi.fn(async () => new Uint8Array([7]) as any) };
    const plan = planImport(
      [minutesWithAttachment(1, 'Finance and Legal', '2026-01-01', 'budget.pdf')],
      [],
      folders,
    );
    const budget = new File(['x'], 'budget.pdf', { type: 'application/pdf' });
    const attachments = new Map([[plan.create[0].import_id, [budget]]]);
    const onAttachmentText = vi.fn();

    await runImport(plan, {
      ark: ark as any,
      tree: tree as any,
      folders,
      files: files as any,
      attachments,
      onAttachmentText,
    });

    expect(onAttachmentText).not.toHaveBeenCalled();
  });

  it('reports an attachment whose bytes cannot be read, and still creates the document', async () => {
    // Attachment File handles are read minutes after the folder was picked —
    // every document ahead of this one has been written since. A read that
    // fails there must cost the attachment and nothing else: losing the
    // document because its budget spreadsheet would not read is the one
    // outcome worse than an incomplete document plus a note.
    const failing = vi
      .spyOn(FileReader.prototype, 'readAsArrayBuffer')
      .mockImplementation(function (this: FileReader) {
        Object.defineProperty(this, 'error', {
          value: new DOMException('The requested file could not be read', 'NotReadableError'),
          configurable: true,
        });
        setTimeout(() => this.dispatchEvent(new ProgressEvent('error')), 0);
      });
    try {
      const ark = {
        createDocument: vi.fn(async (_input: any) => new Uint8Array([9]) as any),
        attachFile: vi.fn(async () => null),
      };
      const tree = { addFolder: vi.fn() };
      const files = { uploadFile: vi.fn(async () => new Uint8Array([7]) as any) };
      const plan = planImport(
        [minutesWithAttachment(1, 'Finance and Legal', '2026-01-01', 'budget.pdf')],
        [],
        folders,
      );
      const budget = new File(['x'], 'budget.pdf', { type: 'application/pdf' });

      const result = await runImport(plan, {
        ark: ark as any,
        tree: tree as any,
        folders,
        files: files as any,
        attachments: new Map([[plan.create[0].import_id, [budget]]]),
      });

      expect(result.created).toEqual(1);
      expect(result.attached).toEqual(0);
      expect(result.attachmentsFailed).toHaveLength(1);
      // Named, and named with the document it belongs to, so it can be found.
      expect(result.attachmentsFailed[0]).toContain('budget.pdf');
      expect(result.attachmentsFailed[0]).toContain('NotReadableError');
      // Nothing was written to file storage for a file that never read.
      expect(files.uploadFile).not.toHaveBeenCalled();
      expect(ark.attachFile).not.toHaveBeenCalled();
    } finally {
      failing.mockRestore();
    }
  });

  it('writes nothing when everything was skipped', async () => {
    const ark = { createDocument: vi.fn() };
    const tree = { addFolder: vi.fn() };
    const plan = planImport(
      [minutes(1802, 'Finance and Legal', '2026-08-12')],
      [existingDoc('drupal:1802')],
      folders,
    );
    const result = await runImport(plan, { ark: ark as any, tree: tree as any, folders });
    expect(ark.createDocument).not.toHaveBeenCalled();
    expect(result.created).toEqual(0);
  });
});

describe('matchAttachments', () => {
  it('matches a document whose named attachment is present among the picked files', () => {
    const plan = planImport(
      [minutesWithAttachment(1, 'Finance and Legal', '2026-01-01', 'budget.pdf')],
      [],
      folders,
    );
    const budget = new File(['x'], 'budget.pdf');
    const matches = matchAttachments(plan.create, [{ name: 'budget.pdf', file: budget }]);
    expect(matches.byImportId.get(plan.create[0].import_id)).toEqual([budget]);
    expect(matches.unmatched).toEqual([]);
  });

  it('leaves a document unmatched when its named attachment was not among the picked files', () => {
    const plan = planImport(
      [minutesWithAttachment(2, 'Finance and Legal', '2026-01-02', 'roster.pdf')],
      [],
      folders,
    );
    const matches = matchAttachments(plan.create, []);
    expect(matches.byImportId.has(plan.create[0].import_id)).toBe(false);
    expect(matches.unmatched).toEqual([
      { title: plan.create[0].title, name: 'roster.pdf', reason: 'not found' },
    ]);
  });

  it('matches by basename when the picked file carries a directory prefix and only one candidate exists', () => {
    const plan = planImport(
      [minutesWithAttachment(3, 'Finance and Legal', '2026-01-03', 'roster.pdf')],
      [],
      folders,
    );
    const roster = new File(['x'], 'roster.pdf');
    const matches = matchAttachments(plan.create, [
      { name: 'finance-and-legal/roster.pdf', file: roster },
    ]);
    expect(matches.byImportId.get(plan.create[0].import_id)).toEqual([roster]);
  });

  it('prefers the attachment in the same directory when the same name recurs across the export', () => {
    const doc1 = file(
      'ad-hoc/2003-01-01 Ad Hoc.md',
      minutesText(101, 'Ad Hoc', '2003-01-01', 'agenda.pdf'),
    );
    const doc2 = file(
      'finance-and-legal/2003-01-02 Finance and Legal.md',
      minutesText(102, 'Finance and Legal', '2003-01-02', 'agenda.pdf'),
    );
    const plan = planImport([doc1, doc2], [], folders);
    const agendaForAdHoc = new File(['1'], 'agenda.pdf');
    const agendaForFinance = new File(['2'], 'agenda.pdf');
    const matches = matchAttachments(plan.create, [
      { name: 'ad-hoc/agenda.pdf', file: agendaForAdHoc },
      { name: 'finance-and-legal/agenda.pdf', file: agendaForFinance },
    ]);

    const planned1 = plan.create.find((d) => d.import_id === 'drupal:101')!;
    const planned2 = plan.create.find((d) => d.import_id === 'drupal:102')!;
    expect(matches.byImportId.get(planned1.import_id)).toEqual([agendaForAdHoc]);
    expect(matches.byImportId.get(planned2.import_id)).toEqual([agendaForFinance]);
    expect(matches.unmatched).toEqual([]);
  });

  it('reports "not found" when the named attachment matches no picked file at all', () => {
    const doc = file(
      'ad-hoc/2003-02-01 Ad Hoc.md',
      minutesText(103, 'Ad Hoc', '2003-02-01', 'missing.pdf'),
    );
    const plan = planImport([doc], [], folders);
    const matches = matchAttachments(plan.create, []);
    expect(matches.byImportId.has(plan.create[0].import_id)).toBe(false);
    expect(matches.unmatched).toEqual([
      { title: plan.create[0].title, name: 'missing.pdf', reason: 'not found' },
    ]);
  });

  it('reports "ambiguous" when several files share a name and none is in the document\'s directory', () => {
    const doc = file(
      'membership/2003-03-01 Membership.md',
      minutesText(104, 'Membership', '2003-03-01', 'agenda.pdf'),
    );
    const plan = planImport([doc], [], folders);
    const agendaA = new File(['a'], 'agenda.pdf');
    const agendaB = new File(['b'], 'agenda.pdf');
    const matches = matchAttachments(plan.create, [
      { name: 'ad-hoc/agenda.pdf', file: agendaA },
      { name: 'finance-and-legal/agenda.pdf', file: agendaB },
    ]);
    expect(matches.byImportId.has(plan.create[0].import_id)).toBe(false);
    expect(matches.unmatched).toEqual([
      { title: plan.create[0].title, name: 'agenda.pdf', reason: 'ambiguous' },
    ]);
  });
});

describe('a flat export with only title and tags (HackMD)', () => {
  const MODIFIED = new Date(2024, 6, 16, 14, 49).getTime();
  const note = (name: string, front: string) => ({
    name: `HackMD_Team_1/${name}`,
    text: `---\n${front}\n---\n\nBody.\n`,
    lastModified: MODIFIED,
  });

  it('keeps tags and other unknown front matter as document metadata', () => {
    const plan = planImport([note('a.md', 'title: A\ntags: [unyt, tech-doc]\nlang: en')], [], []);
    expect(plan.create[0].meta).toEqual({ tags: 'unyt, tech-doc', lang: 'en' });
  });

  it('does not copy the keys the importer already consumes', () => {
    const plan = planImport([minutes(1802, 'Finance and Legal', '2026-08-12')], [], folders);
    expect(plan.create[0].meta).toEqual({});
  });

  it('drops extra metadata that would break the 8 KB metadata limit', () => {
    const plan = planImport([note('a.md', `title: A\ntags: [x]\nblob: ${'z'.repeat(9000)}`)], [], []);
    expect(plan.create[0].meta).toEqual({ tags: 'x' });
  });

  it('dates a document with no date key from the file modification time', () => {
    const plan = planImport([note('a.md', 'title: A')], [], []);
    expect(plan.create[0].date).toEqual('2024-07-16');
  });

  it('leaves an explicitly empty date empty', () => {
    // ark's own export writes `date: ""` for an undated document.
    const plan = planImport([note('a.md', 'title: A\ndate: ""')], [], []);
    expect(plan.create[0].date).toEqual('');
  });

  it('files folderless documents into the default folder when one is given', () => {
    const plan = planImport(
      [note('a.md', 'title: A'), note('b.md', 'title: B\nfolder: Finance and Legal')],
      [],
      folders,
      { defaultFolder: 'HackMD' },
    );
    expect(plan.create.map((d) => d.folderPath)).toEqual(['HackMD', 'Finance and Legal']);
    expect(plan.newFolders).toEqual(['HackMD']);
  });

  it('suggests the picked directory when no document names a folder', () => {
    const plan = planImport([note('a.md', 'title: A'), note('b.md', 'title: B')], [], []);
    expect(suggestedFolder(plan)).toEqual('HackMD_Team_1');
  });

  it('suggests nothing when any document names a folder', () => {
    const plan = planImport(
      [note('a.md', 'title: A'), note('b.md', 'title: B\nfolder: Finance and Legal')],
      [],
      folders,
    );
    expect(suggestedFolder(plan)).toEqual('');
  });

  it('suggests nothing for individually picked files', () => {
    const plan = planImport([file('a.md', '---\ntitle: A\n---\nBody')], [], []);
    expect(suggestedFolder(plan)).toEqual('');
  });

  it('writes the extra metadata with the document', async () => {
    const plan = planImport([note('a.md', 'title: A\ntags: [unyt]')], [], []);
    const createDocument = vi.fn(async () => new Uint8Array([9]));
    await runImport(plan, {
      ark: { createDocument } as any,
      tree: { addFolder: vi.fn() } as any,
      folders: [],
    });
    expect(createDocument).toHaveBeenCalledWith({
      body: '\nBody.\n',
      meta: { tags: 'unyt', title: 'A', date: '2024-07-16', import_id: 'file:HackMD_Team_1/a.md' },
      folder_id: null,
    });
  });
});

describe('empty "Untitled" notes', () => {
  // HackMD exports every note ever opened, including the ones nobody typed in:
  // a title of "Untitled" over a blank body.
  const files = [
    file('Untitled (1).md', '---\ntitle: Untitled\n\n---\n\n'),
    file('Untitled (2).md', '---\ntitle: Untitled\n---\n\nActually has text.\n'),
    file('heloo.md', '---\ntitle: heloo\n---\n\n'),
    file('Real.md', '---\ntitle: Real\n---\n\nBody.\n'),
  ];

  it('counts them but imports them unless asked to ignore', () => {
    const plan = planImport(files, [], []);
    expect(plan.emptyUntitled).toHaveLength(1);
    expect(plan.create).toHaveLength(4);
  });

  it('leaves them out of the import when ignoring, and nothing else', () => {
    const plan = planImport(files, [], [], { ignoreEmptyUntitled: true });
    expect(plan.emptyUntitled.map((f) => f.name)).toEqual(['Untitled (1).md']);
    expect(plan.create.map((d) => d.name)).toEqual(['Untitled (2).md', 'heloo.md', 'Real.md']);
  });

  it('does not make a folder only an ignored note would have used', () => {
    const plan = planImport(
      [file('Untitled.md', '---\ntitle: Untitled\nfolder: Scratch\n---\n')],
      [],
      [],
      { ignoreEmptyUntitled: true },
    );
    expect(plan.newFolders).toEqual([]);
  });
});
