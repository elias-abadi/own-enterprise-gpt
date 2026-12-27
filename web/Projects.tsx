import { useAui } from "@assistant-ui/react";
import { FolderClosed, Plus, X } from "lucide-react";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { Chats } from "./ChatList.tsx";
import { forgetProject } from "./chatStore.ts";
import { FileView } from "./Files.tsx";
import type { StoredFile } from "./files.ts";
import {
  addProjectFile,
  changeProject,
  createProject,
  deleteProject,
  listProjects,
  loadProject,
  loadProjectFile,
  type Project,
  ProjectContext,
  type ProjectName,
  removeProjectFile,
} from "./projectStore.ts";
import { NameInput, Row } from "./Row.tsx";

/** Knows all projects and keeps the open one ready. */
export function ProjectProvider({ id, open, children }: { id: string | undefined; open: (id: string | undefined) => void; children: ReactNode }) {
  const [all, setAll] = useState<ProjectName[]>();
  const [loaded, setLoaded] = useState<Project>();
  const latest = useRef(id);
  latest.current = id;

  const reload = async () => {
    // After deleting or creating, another one is already open than at the time of the click.
    const id = latest.current;
    const list = listProjects().then(setAll, () => setAll(undefined));
    if (id) {
      const project = await loadProject(id).catch(() => undefined);
      // By now another one may be open.
      if (latest.current === id) setLoaded(project);
    }
    await list;
  };
  useEffect(() => {
    reload();
    // The next time it opens, the old state should not appear first.
    return () => setLoaded(undefined);
  }, [id]);

  const current = loaded?.id === id ? loaded : undefined;
  const selected = current ?? all?.find((project) => project.id === id);
  return <ProjectContext value={{ all, selected, current, open, reload }}>{children}</ProjectContext>;
}

/** The projects in the sidebar. */
export function ProjectList({ onOpen }: { onOpen: () => void }) {
  const aui = useAui();
  const { all, selected, open, reload } = useContext(ProjectContext);
  const [isNaming, setIsNaming] = useState(false);
  const [problem, setProblem] = useState("");

  /** Makes a change and then shows the new state. */
  const run = (change: () => Promise<unknown>) =>
    change().then(
      () => (setProblem(""), reload()),
      (error) => setProblem(error.message),
    );

  return (
    <>
      <h2>Projects</h2>
      {all?.map(({ id, name }) => (
        <Row
          key={id}
          title={name}
          isActive={id === selected?.id}
          question="Delete for good, with all chats and files?"
          onOpen={() => {
            open(id);
            onOpen();
          }}
          onRename={(next) => run(() => changeProject(id, { name: next }))}
          onDelete={() =>
            run(async () => {
              const undo = forgetProject(id);
              await deleteProject(id).catch((error) => {
                undo();
                throw error;
              });
              if (id === selected?.id) open(undefined);
              await aui.threads().reload();
            })
          }
        />
      ))}
      {isNaming ? (
        <NameInput
          label="Project name"
          onDone={(name) => {
            setIsNaming(false);
            if (!name) return;
            run(async () => {
              const project = await createProject(name);
              open(project.id);
              onOpen();
            });
          }}
        />
      ) : (
        <button className="new-project" onClick={() => setIsNaming(true)}>
          <Plus /> New project
        </button>
      )}
      {problem && (
        <p className="danger" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

/** Shown at the top next to the company name while a project is open. */
export function ProjectTitle() {
  const { selected, open } = useContext(ProjectContext);
  if (!selected) return null;
  return (
    <button className="project-title" title="To the project" onClick={() => open(selected.id)}>
      <FolderClosed />
      <span>{selected.name}</span>
    </button>
  );
}

/** Shown on a project's page below the input field. */
export function ProjectPage({ project }: { project: Project }) {
  const page = useRef<HTMLDivElement>(null);
  // The chat before may have been scrolled far down.
  useEffect(() => void page.current?.closest(".viewport")?.scrollTo(0, 0), [project.id]);
  return (
    <div className="project" ref={page}>
      <Instructions key={project.id} project={project} />
      <ProjectFiles project={project} />
      <section className="wide">
        <h2>Chats</h2>
        <Chats project={project.id} />
      </section>
    </div>
  );
}

function Instructions({ project }: { project: Project }) {
  const { reload } = useContext(ProjectContext);
  const [text, setText] = useState(project.instructions);
  const [state, setState] = useState("");
  const saved = useRef(project.instructions);

  const save = async () => {
    if (text === saved.current) return;
    const before = saved.current;
    saved.current = text;
    try {
      await changeProject(project.id, { instructions: text });
      setState("Saved");
      await reload();
    } catch (error) {
      saved.current = before;
      setState("Not saved. " + (error as Error).message);
    }
  };
  // Shortly after the last letter, and at once when leaving the field.
  useEffect(() => {
    const timer = setTimeout(save, 800);
    return () => clearTimeout(timer);
  }, [text]);
  // Nothing is lost if someone moves on right away, for example with "Back".
  const latestSave = useRef(save);
  latestSave.current = save;
  useEffect(() => () => void latestSave.current(), []);

  return (
    <section>
      <h2>
        Anweisungen <small role="status">{state}</small>
      </h2>
      <textarea
        aria-label="Instructions for this project"
        placeholder="What should apply in every chat of this project?"
        maxLength={8000}
        rows={5}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setState("");
        }}
        onBlur={save}
      />
    </section>
  );
}

type Upload = { id: string; name: string; problem?: string };

function ProjectFiles({ project }: { project: Project }) {
  const { reload } = useContext(ProjectContext);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const drop = (id: string) => setUploads((all) => all.filter((u) => u.id !== id));

  const add = (files: File[]) =>
    Promise.all(
      files.map(async (file) => {
        const id = crypto.randomUUID();
        setUploads((all) => [...all, { id, name: file.name }]);
        try {
          await addProjectFile(project.id, file);
          await reload();
          drop(id);
        } catch (error) {
          setUploads((all) => all.map((u) => (u.id === id ? { ...u, problem: (error as Error).message } : u)));
        }
      }),
    );

  return (
    <section>
      <h2>Files</h2>
      <div className="files">
        {project.files.map((file) => (
          <ProjectFile key={file.id} project={project.id} file={file} onRemove={() => removeProjectFile(project.id, file.id).then(reload, reload)} />
        ))}
        {uploads.map(({ id, name, problem }) => (
          <div key={id} className="file" data-state={problem ? "incomplete" : "running"}>
            <FileView id={id} file={{ id, name, info: problem ?? "Reading …", text: "", images: [] }} load={async () => undefined} />
            {problem && <RemoveButton name={name} onClick={() => drop(id)} />}
          </div>
        ))}
        <label className="add-file">
          <Plus /> Add file
          <input
            type="file"
            multiple
            onChange={(e) => {
              add([...(e.target.files ?? [])]);
              // Otherwise the same file could not be chosen a second time.
              e.target.value = "";
            }}
          />
        </label>
      </div>
    </section>
  );
}

/** A file of the project. Without onRemove only to show its preview next to a chat. */
export function ProjectFile({ project, file, onRemove }: { project: string; file: StoredFile; onRemove?: () => void }) {
  return (
    <div className="file" data-state="complete">
      <FileView id={file.id} file={file} load={() => loadProjectFile(project, file.id)} />
      {onRemove && <RemoveButton name={file.name} onClick={onRemove} />}
    </div>
  );
}

function RemoveButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button className="icon" aria-label={`Remove ${name}`} title="Remove" onClick={onClick}>
      <X />
    </button>
  );
}
