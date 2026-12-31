/** Every saved script beside the editor, on screens wide enough for it. */
import type { ReactNode } from 'react';
import type { StoredScript } from './library';
import { scriptTitle } from './library';

export default function ScriptSidebar({
  scripts,
  activeScriptId,
  onOpen,
  accountLine,
}: {
  scripts: StoredScript[];
  activeScriptId: string | null;
  onOpen(id: string): void;
  accountLine?: ReactNode;
}) {
  const newestFirst = [...scripts].sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <nav className="script-list" aria-label="Saved scripts">
      <h2>Saved scripts</h2>
      <ul>
        {newestFirst.map((script) => (
          <li key={script.id}>
            <button
              type="button"
              aria-current={script.id === activeScriptId ? 'true' : undefined}
              onClick={() => {
                if (script.id !== activeScriptId) onOpen(script.id);
              }}
            >
              <span className="script-list-name">{scriptTitle(script)}</span>
              <span className="hint">
                {new Date(script.updatedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {accountLine}
    </nav>
  );
}
