import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

type Props = {
  title: string;
  isActive: boolean;
  /** Shown before deleting. */
  question: string;
  onOpen: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
};

/** A row in the sidebar: open, rename, delete. */
export function Row({ title, isActive, question, onOpen, onRename, onDelete }: Props) {
  const [mode, setMode] = useState<"show" | "rename" | "delete">("show");

  if (mode === "rename") {
    const save = (next: string) => {
      if (next && next !== title) onRename(next);
      setMode("show");
    };
    return <NameInput label="New name" name={title} onDone={save} />;
  }

  if (mode === "delete") {
    return (
      <div className="chat confirm" role="group" aria-label={`Delete ${title}?`}>
        <span>{question}</span>
        <button className="link danger" onClick={onDelete}>
          Delete
        </button>
        <button className="link" autoFocus onClick={() => setMode("show")}>
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div className="chat" data-active={isActive || undefined}>
      <button className="open" title={title} onClick={onOpen}>
        {title}
      </button>
      <button aria-label={`Rename ${title}`} title="Rename" onClick={() => setMode("rename")}>
        <Pencil />
      </button>
      <button aria-label={`Delete ${title}`} title="Delete" onClick={() => setMode("delete")}>
        <Trash2 />
      </button>
    </div>
  );
}

/** Reports the name on Enter or when clicking elsewhere, and an empty one on Escape. */
export function NameInput({ label, name = "", onDone }: { label: string; name?: string; onDone: (name: string) => void }) {
  return (
    <input
      className="rename"
      aria-label={label}
      placeholder={label}
      autoFocus
      defaultValue={name}
      maxLength={100}
      onFocus={(e) => e.target.select()}
      onBlur={(e) => onDone(e.target.value.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = "";
          e.currentTarget.blur();
        }
      }}
    />
  );
}
