import { Check, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { addConnection, type Connection, PRESETS, removeConnection } from "./models.ts";

type Props = {
  /** undefined while the lists are loading. */
  connections: Connection[] | undefined;
  model: string;
  choose: (ref: string) => void;
  onRemove: (id: string) => void;
  /** Fetches the lists again. */
  reload: () => Promise<void>;
};

/** All models of all connected servers and providers. */
export function Connections({ connections, model, choose, onRemove, reload }: Props) {
  const [query, setQuery] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [removing, setRemoving] = useState("");
  const wanted = query.trim();

  if (!connections) return <p>Looking for models…</p>;
  if (isAdding || connections.length === 0) {
    return <NewConnection onDone={() => (void reload(), setIsAdding(false))} onCancel={connections.length ? () => setIsAdding(false) : undefined} />;
  }

  return <>
    <input className="search" aria-label="Model ID" placeholder="Search or enter a model ID"
      value={query} onChange={(e) => setQuery(e.target.value)} maxLength={400} autoComplete="off" />
    <div className="model-list">
      {connections.map((c) => <section key={c.id} aria-label={c.name}>
        <div className="connection">
          <h3>{c.name} <small>{c.label}</small></h3>
          {c.removable && <button className="remove-model" aria-label={`Remove ${c.name}`} title="Remove" onClick={() => setRemoving(c.id)}><Trash2 /></button>}
        </div>
        {removing === c.id && <div className="remove-confirm">
          <p>Remove {c.name} and its key from this app? Your chats will stay.</p>
          <button onClick={() => setRemoving("")}>Keep</button>
          <button onClick={async () => {
            if (!(await removeConnection(c.id))) return;
            onRemove(c.id);
            setRemoving("");
            await reload();
          }}>Remove connection</button>
        </div>}
        {c.problem ? <p>{c.problem}</p> : !c.models ? <p>Looking for models…</p> : c.models.length === 0 && <p>No models listed. Enter a model ID above.</p>}
        {c.models?.filter((m) => m.id.toLowerCase().includes(wanted.toLowerCase())).map((m) => (
          <button key={m.ref} onClick={() => choose(m.ref)} aria-pressed={m.ref === model}>
            {m.id}{m.ref === model && <Check />}
          </button>
        ))}
        {wanted && !c.models?.some((m) => m.id === wanted) && (
          <button onClick={() => choose(c.id === "default" ? wanted : `api:${c.id}:${wanted}`)}>Use “{wanted}”{connections.length > 1 && ` with ${c.name}`}</button>
        )}
      </section>)}
    </div>
    <div className="connection-actions">
      <button className="refresh" onClick={() => setIsAdding(true)}><Plus /> Add connection</button>
      <button className="refresh" onClick={() => void reload()}>Refresh list</button>
    </div>
  </>;
}

function NewConnection({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [preset, setPreset] = useState(PRESETS[0]!.name);
  const [url, setUrl] = useState(PRESETS[0]!.url);
  const [key, setKey] = useState("");
  const [problem, setProblem] = useState<string>();
  const [isBusy, setIsBusy] = useState(false);
  const isCloud = url.startsWith("https://");

  async function connect(e: FormEvent) {
    e.preventDefault();
    setIsBusy(true);
    const failed = await addConnection({ name: preset, url, key });
    setProblem(failed);
    setIsBusy(false);
    if (!failed) onDone();
  }

  return <form className="new-connection" onSubmit={connect}>
    <p>Use models from another program, your own server or a cloud provider.</p>
    <label>Provider
      <select value={preset} onChange={(e) => {
        const next = PRESETS.find((p) => p.name === e.target.value);
        setPreset(e.target.value);
        setUrl(next?.url ?? "");
        setProblem(undefined);
      }}>
        {PRESETS.map((p) => <option key={p.name}>{p.name}</option>)}
        <option value="">Other server</option>
      </select>
    </label>
    <label>Server address
      <input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/v1" maxLength={500} autoComplete="off" spellCheck={false} />
    </label>
    <label>API key{!isCloud && " (if needed)"}
      <input type="password" value={key} onChange={(e) => setKey(e.target.value)} maxLength={1000} autoComplete="off" />
    </label>
    {isCloud && <p>Your messages and files are sent to this provider when you use one of its models. It may charge you for that.</p>}
    {problem && <p className="problem" role="alert">{problem}</p>}
    <div className="choice">
      {onCancel && <button type="button" onClick={onCancel}>Cancel</button>}
      <button className="primary" disabled={isBusy}>{isBusy ? "Connecting…" : "Connect"}</button>
    </div>
  </form>;
}
