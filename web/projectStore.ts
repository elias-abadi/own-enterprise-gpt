import { createContext } from "react";
import { sizeProblem, type StoredFile } from "./files.ts";

export type ProjectName = { id: string; name: string };
export type Project = ProjectName & { instructions: string; files: StoredFile[] };

type Projects = {
  /** undefined while the list is loading or if that fails. */
  all: ProjectName[] | undefined;
  /** The project whose page or chat is open. The name is there before the rest has loaded. */
  selected: ProjectName | undefined;
  current: Project | undefined;
  open: (id: string | undefined) => void;
  /** Fetches the list and the open project again. */
  reload: () => Promise<void>;
};
export const ProjectContext = createContext<Projects>({ all: undefined, selected: undefined, current: undefined, open: () => {}, reload: async () => {} });

/** The latest change still running. Whoever reads afterwards should already see it. */
let saving: Promise<unknown> = Promise.resolve();

async function request(method: string, path: string, body?: object) {
  const response = await fetch("/api/projects" + path, {
    method,
    headers: body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {},
    body: body instanceof FormData ? body : body && JSON.stringify(body),
  }).catch(() => undefined);
  if (!response) throw new Error("The server is not available right now.");
  if (!response.ok) throw new Error(await response.text());
  return response;
}

export async function listProjects(): Promise<ProjectName[]> {
  return (await request("GET", "")).json();
}

export async function loadProject(id: string): Promise<Project> {
  await saving.catch(() => {});
  return (await request("GET", `/${id}`)).json();
}

export async function createProject(name: string): Promise<ProjectName> {
  return (await request("POST", "", { name })).json();
}

export function changeProject(id: string, change: { name?: string; instructions?: string }) {
  const sent = request("PATCH", `/${id}`, change);
  saving = sent;
  return sent;
}

export const deleteProject = (id: string) => request("DELETE", `/${id}`);

export async function addProjectFile(id: string, file: File) {
  const tooBig = sizeProblem(file);
  if (tooBig) throw new Error(tooBig);
  const body = new FormData();
  body.append("file", file);
  await request("POST", `/${id}/files`, body);
}

export const removeProjectFile = (id: string, fileId: string) => request("DELETE", `/${id}/files/${fileId}`);

/** Fetches the original of a project file. undefined if it does not exist. */
export async function loadProjectFile(id: string, fileId: string) {
  return (await request("GET", `/${id}/files/${fileId}`).catch(() => undefined))?.blob();
}
