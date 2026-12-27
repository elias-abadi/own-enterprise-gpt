import { Sparkles } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

type Assistant = { id: string; name: string; description: string };
type Assistants = { all: Assistant[]; current: Assistant | undefined; open: (id: string) => void };

const AssistantContext = createContext<Assistants>({ all: [], current: undefined, open: () => {} });
export const useAssistants = () => useContext(AssistantContext);

/** Knows the assistants the company provides. */
export function AssistantProvider({ id, open, children }: { id: string | undefined; open: (id: string) => void; children: ReactNode }) {
  const [all, setAll] = useState<Assistant[]>([]);
  useEffect(() => {
    // The chat still works without them, so there is no error message here.
    fetch("/api/assistants").then((r) => (r.ok ? r.json() : [])).then(setAll).catch(() => {});
  }, []);
  return <AssistantContext value={{ all, current: all.find((a) => a.id === id), open }}>{children}</AssistantContext>;
}

/** To choose from on the start page. */
export function AssistantCards() {
  const { all, open } = useAssistants();
  if (all.length === 0) return null;
  return (
    <section className="assistants" aria-label="Assistants">
      {all.map(({ id, name, description }) => (
        <button key={id} onClick={() => open(id)}>
          <strong>{name}</strong>
          <span>{description}</span>
        </button>
      ))}
    </section>
  );
}

/** Shown at the top while working with an assistant. A click starts a new chat with it. */
export function AssistantTitle() {
  const { current, open } = useAssistants();
  if (!current) return null;
  return (
    <button className="project-title" title={`New chat with ${current.name}`} onClick={() => open(current.id)}>
      <Sparkles />
      <span>{current.name}</span>
    </button>
  );
}
