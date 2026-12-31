/**
 * LibraryPanel (Prompt 5): the saved-scripts list. Create, open, rename,
 * duplicate and delete-with-undo, plus export-all and import-with-a-plan.
 *
 * The panel talks straight to the LibraryStore and re-reads it on every
 * render; App re-renders it through the store's onChange callback. Nothing
 * here decides import conflicts silently: every conflict gets an explicit
 * choice, and anything left undecided is skipped.
 */
import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ConflictResolution, ImportAnalysis, ImportReport } from './library';
import { describeImportPlan, scriptTitle } from './library';
import type { LibraryStore } from './libraryStore';
import Sheet from './Sheet';
import Icon from './icons';

export interface LibraryPanelProps {
  store: LibraryStore;
  activeScriptId: string | null;
  /** Open a script for editing (and close the panel). */
  onOpen(id: string): void;
  /** The active script was replaced or deleted by an import/delete. */
  onActiveChanged(): void;
  onClose(): void;
  accountLine?: ReactNode;
}

type ImportPhase =
  | { kind: 'plan'; analysis: ImportAnalysis }
  | { kind: 'report'; report: ImportReport }
  | null;

export default function LibraryPanel({
  store,
  activeScriptId,
  onOpen,
  onActiveChanged,
  onClose,
  accountLine,
}: LibraryPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [importPhase, setImportPhase] = useState<ImportPhase>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [resolutions, setResolutions] = useState<{
    scripts: Record<string, ConflictResolution>;
    presets: Record<string, ConflictResolution>;
  }>({ scripts: {}, presets: {} });

  const scripts = store.listScripts().sort((a, b) => b.updatedAt - a.updatedAt);
  const undoable = store.getUndoable();
  const saveProblem = store.getSaveProblem();

  const handleNew = (): void => {
    const script = store.createScript('Untitled script');
    onOpen(script.id);
  };

  const handleDelete = (id: string): void => {
    store.deleteScript(id);
    if (id === activeScriptId) onActiveChanged();
  };

  const handleUndo = (): void => {
    store.undoDelete();
  };

  const commitRename = (): void => {
    if (editingId !== null) store.renameScript(editingId, editingName);
    setEditingId(null);
    setEditingName('');
  };

  const handleExport = (): void => {
    const blob = new Blob([store.exportText()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'audio-teleprompter-scripts.json';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const handleFilePicked = async (file: File): Promise<void> => {
    setImportError(null);
    try {
      const text = await file.text();
      const result = store.analyseImport(text);
      if (!result.ok) {
        setImportError(result.error);
        return;
      }
      setResolutions({ scripts: {}, presets: {} });
      setImportPhase({ kind: 'plan', analysis: result.analysis });
    } catch {
      setImportError('That file could not be read.');
    }
  };

  const setScriptResolution = (id: string, resolution: ConflictResolution): void => {
    setResolutions((prev) => ({ ...prev, scripts: { ...prev.scripts, [id]: resolution } }));
  };

  const setPresetResolution = (name: string, resolution: ConflictResolution): void => {
    const key = name.toLowerCase();
    setResolutions((prev) => ({ ...prev, presets: { ...prev.presets, [key]: resolution } }));
  };

  const handleApplyImport = (): void => {
    if (importPhase === null || importPhase.kind !== 'plan') return;
    const report = store.applyImport(importPhase.analysis, resolutions);
    setImportPhase({ kind: 'report', report });
    onActiveChanged();
  };

  return (
    <Sheet title="My scripts" onClose={onClose}>
      <div className="library">

        {saveProblem !== null && (
          <p className="notice notice-warning" role="alert">
            {saveProblem === 'full'
              ? 'Device storage is full — the latest changes are not saved. Export your scripts and free up space.'
              : 'This browser is blocking storage. Your scripts stay on screen but are not saved between visits.'}
          </p>
        )}
        {store.getLoadProblem() !== null && (
          <p className="notice notice-warning" role="alert">
            {store.getLoadProblem()}
          </p>
        )}

        {importPhase !== null ? (
          importPhase.kind === 'plan' ? (
            <div className="import-plan">
              <p>{describeImportPlan(importPhase.analysis)}</p>
              <p className="hint">
                Nothing is overwritten unless you choose to. Anything you leave undecided is skipped.
              </p>

              {importPhase.analysis.conflicts.map((conflict) => (
                <fieldset className="import-conflict" key={conflict.incoming.id}>
                  <legend>
                    “{conflict.incoming.name}” exists here and differs from the file.
                  </legend>
                  <ResolutionPicker
                    value={resolutions.scripts[conflict.incoming.id]}
                    onChange={(resolution) => setScriptResolution(conflict.incoming.id, resolution)}
                    copyLabel={`“${conflict.incoming.name} (imported)”`}
                  />
                </fieldset>
              ))}

              {importPhase.analysis.presetConflicts.map((conflict) => (
                <fieldset className="import-conflict" key={conflict.incoming.id}>
                  <legend>
                    Preset “{conflict.incoming.name}” exists here and differs from the file.
                  </legend>
                  <ResolutionPicker
                    value={resolutions.presets[conflict.incoming.name.toLowerCase()]}
                    onChange={(resolution) =>
                      setPresetResolution(conflict.incoming.name, resolution)
                    }
                    copyLabel={`“${conflict.incoming.name} (imported)”`}
                  />
                </fieldset>
              ))}

              <div className="dialog-buttons">
                <button type="button" className="btn btn-accent" onClick={handleApplyImport}>
                  Import
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setImportPhase(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="import-report">
              <p>
                Imported: {importPhase.report.added} added, {importPhase.report.replaced} replaced,{' '}
                {importPhase.report.keptAsCopies} kept as copies, {importPhase.report.skipped} skipped.
              </p>
              {importPhase.report.presetNotes.map((note) => (
                <p className="hint" key={note}>
                  {note}
                </p>
              ))}
              <button type="button" className="btn" onClick={() => setImportPhase(null)}>
                Done
              </button>
            </div>
          )
        ) : (
          <>
            {importError !== null && (
              <p className="notice notice-warning" role="alert">
                {importError}
              </p>
            )}

            {undoable !== null && (
              <p className="notice" role="status">
                Deleted “{scriptTitle(undoable)}”.{' '}
                <button type="button" className="link-btn" onClick={handleUndo}>
                  Undo
                </button>
              </p>
            )}

            {scripts.length === 0 ? (
              <p className="hint">
                No saved scripts yet. Create one, or import a file from another device.
              </p>
            ) : (
              <ul className="library-list">
                {scripts.map((script) => (
                  <li
                    className={`library-row${script.id === activeScriptId ? ' library-row-active' : ''}`}
                    key={script.id}
                  >
                    {editingId === script.id ? (
                      <form
                        className="library-rename"
                        onSubmit={(event) => {
                          event.preventDefault();
                          commitRename();
                        }}
                      >
                        <input
                          type="text"
                          value={editingName}
                          aria-label="Script name"
                          autoFocus
                          onChange={(event) => setEditingName(event.target.value)}
                          onBlur={commitRename}
                        />
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="library-name"
                        onClick={() => onOpen(script.id)}
                      >
                        <span>
                          {scriptTitle(script)}
                          {script.id === activeScriptId ? ' (open)' : ''}
                        </span>
                        <span className="hint">
                          {wordCount(script.text)} words ·{' '}
                          {new Date(script.updatedAt).toLocaleDateString(undefined, {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </span>
                      </button>
                    )}
                    <span className="library-actions">
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          setEditingId(script.id);
                          setEditingName(script.name);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => store.duplicateScript(script.id)}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        className="link-btn link-danger"
                        onClick={() => handleDelete(script.id)}
                      >
                        Delete
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {accountLine}

            <div className="library-footer">
              <button type="button" className="btn btn-solid" onClick={handleNew}>
                <Icon name="plus" />
                New script
              </button>
              <button type="button" className="btn" onClick={handleExport}>
                Export all
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => fileInputRef.current?.click()}
              >
                Import…
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file !== undefined) void handleFilePicked(file);
                }}
              />
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

function ResolutionPicker({
  value,
  onChange,
  copyLabel,
}: {
  value: ConflictResolution | undefined;
  onChange(resolution: ConflictResolution): void;
  copyLabel: string;
}) {
  const current = value ?? 'skip';
  // Each conflict needs its own radio group, or choosing in one clears another.
  const group = useId();
  return (
    <span className="resolution-picker">
      <label>
        <input
          type="radio"
          name={group}
          checked={current === 'replace'}
          onChange={() => onChange('replace')}
        />{' '}
        Replace the version on this device
      </label>
      <label>
        <input
          type="radio"
          name={group}
          checked={current === 'keep-both'}
          onChange={() => onChange('keep-both')}
        />{' '}
        Keep both — add the file's version as {copyLabel}
      </label>
      <label>
        <input
          type="radio"
          name={group}
          checked={current === 'skip'}
          onChange={() => onChange('skip')}
        />{' '}
        Skip this one
      </label>
    </span>
  );
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word !== '').length;
}