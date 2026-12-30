import { Check, ChevronDown, Download, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Connections } from "./Connections.tsx";
import { connectionOf, isDownload, type Models, nameOf } from "./models.ts";

type Item = { id: string; size: number; installed: boolean };
type Library = {
  models: Item[];
  engine: number;
  job?: { id: string; phase: string; bytes: number; total: number };
};
const size = (n: number) => n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : Math.ceil(n / 1e6) + " MB";
const descriptions: Record<string, string> = {
  "Qwen3-4B": "For everyday writing, questions and summaries",
  "Qwen3-1.7B": "For short conversations and quick edits",
  "Qwen3-0.6B": "Smallest download for trying local chat",
};

async function library(): Promise<Library> {
  const response = await fetch("/api/local");
  if (!response.ok) throw Error();
  return response.json();
}

type Props = {
  model: string;
  /** Opens by itself once it is clear that nothing is chosen yet. */
  isReady: boolean;
  /** undefined while the lists are loading. */
  models: Models | undefined;
  reload: () => Promise<void>;
  select: (ref: string) => void;
};

export function ModelPicker({ model, isReady, models, reload, select }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Library>();
  const [remote, setRemote] = useState(false);
  const [picked, pick] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState("");
  const job = data?.job;
  const busy = pending || !!job;
  const first = !model && !data?.models.some((m) => m.installed);
  const selected = data?.models.find((m) => m.id === picked) ?? data?.models.find((m) => m.installed) ?? data?.models[0];

  function open() {
    setError("");
    setRemove("");
    pick(isDownload(model) ? nameOf(model) : "");
    setRemote(!!model && !isDownload(model));
    dialog.current?.showModal();
    void reload();
    library().then(setData).catch(() => setError("Could not load models. Reopen this window to retry."));
  }

  useEffect(() => {
    if (!model && isReady) open();
  }, [isReady]);

  useEffect(() => {
    if (!busy) return;
    let stopped = false;
    const timer = setInterval(() => {
      library().then((next) => { if (!stopped) setData(next); }).catch(() => {});
    }, 500);
    return () => { stopped = true; clearInterval(timer); };
  }, [busy]);

  function choose(ref: string) {
    select(ref);
    void reload();
    dialog.current?.close();
    document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
  }

  async function act(action: "use" | "remove" | "cancel", id: string) {
    if (action !== "cancel") setPending(true);
    setError("");
    try {
      const result = await fetch("/api/local/" + action, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }),
      });
      if (!result.ok) throw Error();
      const reply = await result.json();
      if (reply.error) setError(reply.error);
      else if (action === "use" && reply.id) choose("download:" + reply.id);
      else if (action === "remove" && model === "download:" + id) select("");
      setData(await library());
    } catch {
      setError("The app lost its connection. Reopen Models to check progress.");
    } finally {
      if (action !== "cancel") setPending(false);
      setRemove("");
    }
  }

  return <>
    <button className="model-toggle" aria-label="Choose model" aria-haspopup="dialog" onClick={open}>
      <span>{nameOf(model) || "Choose model"}</span><ChevronDown />
    </button>
    <dialog className="models" ref={dialog} aria-labelledby="model-title" onCancel={(e) => { if (busy) e.preventDefault(); }}>
      <div className="model-heading">
        <h2 id="model-title">{first ? "Start with a local model" : "Models"}</h2>
        <button aria-label="Close model picker" disabled={busy} onClick={() => dialog.current?.close()}><X /></button>
      </div>
      {first && <p>Download once, then chat offline on this computer.</p>}
      <div className="model-tabs">
        <button disabled={busy} aria-pressed={!remote} onClick={() => setRemote(false)}>On this device</button>
        <button disabled={busy} aria-pressed={remote} onClick={() => setRemote(true)}>Connections</button>
      </div>
      {remote ? <Connections connections={models?.connections} model={model} choose={choose} onRemove={(id) => connectionOf(model) === id && select("")} reload={reload} /> :
        data && selected ? <>
          {data.models.map((m, i) => <div className="catalog-row" key={m.id} data-selected={selected === m}>
            <button disabled={busy} aria-pressed={selected === m} onClick={() => { pick(m.id); setRemove(""); setError(""); }}>
              <span className="radio">{selected === m && <Check />}</span>
              <span><strong>{m.id}</strong>{i === 0 && first && <small>Recommended</small>}<span>{descriptions[m.id]}</span></span>
              <span className="model-size">{size(m.size)}{m.installed && <span>Installed</span>}</span>
            </button>
            {m.installed && <button className="remove-model" disabled={busy} aria-label={"Remove " + m.id} onClick={() => setRemove(m.id)}><Trash2 /></button>}
          </div>)}
          {remove ? <div className="remove-confirm">
            <p>Remove {remove} from this computer? Your chats will stay.</p>
            <button onClick={() => setRemove("")}>Keep</button>
            <button disabled={busy} onClick={() => act("remove", remove)}>Remove model</button>
          </div> : busy ? <div className="setup-progress" role="status">
            <span>{job?.phase ?? "Preparing"} {job?.phase === "Downloading" && job.id}…</span>
            {job && job.total > 0 && job.phase !== "Loading" && <>
              <progress max={job.total} value={job.bytes} />
              <span>{size(job.bytes)} of {size(job.total)}</span>
              <button onClick={() => act("cancel", job.id)}>Cancel</button>
            </>}
          </div> : <>
            <p className="setup-note">{!selected.installed && "Model from Hugging Face. "}{!!data.engine && "Includes llama.cpp from GitHub (" + size(data.engine) + "). "}{selected.installed && !data.engine && "Available offline on this computer."}</p>
            <button className="start-model" onClick={() => act("use", selected.id)}>
              {!selected.installed && <Download />}{selected.installed ? "Use " + selected.id : "Download & chat · " + size(selected.size + data.engine)}
            </button>
          </>}
        </> : !error && <p>Loading models…</p>}
      {error && <p className="problem" role="alert">{error}</p>}
    </dialog>
  </>;
}
