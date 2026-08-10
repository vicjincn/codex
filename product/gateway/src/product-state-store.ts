import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

export type ProductProject = {
  id: string;
  name: string;
  cwd: string;
  expanded: boolean;
};

export type ConversationOrganization = {
  pinned: boolean;
  order: number;
  status?: "running" | "waitingApproval" | "completed" | "stopped" | "failed";
};

export type ProductState = {
  projects: ProductProject[];
  selectedProjectId: string;
  selectedConversationIds: Record<string, string>;
  conversations: Record<string, ConversationOrganization>;
};

type StoreOptions = {
  stateFile: string;
  defaultProject: { cwd: string; name: string };
  createProjectId?: () => string;
};

type AddProjectInput = {
  cwd: string;
  name?: string;
};

export class ProductStateStore {
  private persistence = Promise.resolve();

  private constructor(
    private readonly stateFile: string,
    private state: ProductState,
    private readonly createProjectId: () => string,
  ) {}

  static async open(options: StoreOptions): Promise<ProductStateStore> {
    const createProjectId =
      options.createProjectId ?? (() => `project_${randomUUID()}`);
    const persisted = await readState(options.stateFile);
    if (persisted) {
      return new ProductStateStore(
        options.stateFile,
        persisted,
        createProjectId,
      );
    }

    const cwd = await existingDirectory(options.defaultProject.cwd);
    const project: ProductProject = {
      id: createProjectId(),
      name: projectName(options.defaultProject.name, cwd),
      cwd,
      expanded: true,
    };
    const store = new ProductStateStore(
      options.stateFile,
      {
        projects: [project],
        selectedProjectId: project.id,
        selectedConversationIds: {},
        conversations: {},
      },
      createProjectId,
    );
    await store.persist();
    return store;
  }

  snapshot(): ProductState {
    return structuredClone(this.state);
  }

  project(projectId: string): ProductProject {
    const project = this.state.projects.find(({ id }) => id === projectId);
    if (!project) {
      throw new Error("Unknown project");
    }
    return { ...project };
  }

  async addProject(input: AddProjectInput): Promise<ProductProject> {
    const cwd = await existingDirectory(input.cwd);
    if (this.state.projects.some((project) => project.cwd === cwd)) {
      throw new Error("This local folder is already added");
    }
    const project: ProductProject = {
      id: this.createProjectId(),
      name: projectName(input.name, cwd),
      cwd,
      expanded: true,
    };
    this.state.projects.push(project);
    this.state.selectedProjectId = project.id;
    await this.persist();
    return { ...project };
  }

  async renameProject(projectId: string, name: string): Promise<void> {
    const project = this.mutableProject(projectId);
    project.name = projectName(name, project.cwd);
    await this.persist();
  }

  async removeProject(projectId: string): Promise<void> {
    const index = this.state.projects.findIndex(({ id }) => id === projectId);
    if (index < 0) {
      throw new Error("Unknown project");
    }
    if (this.state.projects.length === 1) {
      throw new Error("At least one project must remain");
    }
    this.state.projects.splice(index, 1);
    delete this.state.selectedConversationIds[projectId];
    if (this.state.selectedProjectId === projectId) {
      this.state.selectedProjectId =
        this.state.projects[
          Math.min(index, this.state.projects.length - 1)
        ]!.id;
    }
    await this.persist();
  }

  async setProjectExpanded(
    projectId: string,
    expanded: boolean,
  ): Promise<void> {
    this.mutableProject(projectId).expanded = expanded;
    await this.persist();
  }

  async reorderProjects(projectIds: string[]): Promise<void> {
    const current = new Set(this.state.projects.map(({ id }) => id));
    if (
      projectIds.length !== current.size ||
      new Set(projectIds).size !== current.size ||
      projectIds.some((id) => !current.has(id))
    ) {
      throw new Error("Project order must contain every project exactly once");
    }
    const byId = new Map(
      this.state.projects.map((project) => [project.id, project]),
    );
    this.state.projects = projectIds.map((id) => byId.get(id)!);
    await this.persist();
  }

  async selectProject(projectId: string): Promise<void> {
    this.mutableProject(projectId);
    this.state.selectedProjectId = projectId;
    await this.persist();
  }

  async selectConversation(
    projectId: string,
    conversationId: string | undefined,
  ): Promise<void> {
    this.mutableProject(projectId);
    if (conversationId) {
      requireConversationId(conversationId);
      this.state.selectedConversationIds[projectId] = conversationId;
    } else {
      delete this.state.selectedConversationIds[projectId];
    }
    await this.persist();
  }

  async updateConversation(
    conversationId: string,
    organization: ConversationOrganization,
  ): Promise<void> {
    requireConversationId(conversationId);
    if (!Number.isSafeInteger(organization.order) || organization.order < 0) {
      throw new Error("Conversation order must be a non-negative integer");
    }
    this.state.conversations[conversationId] = {
      ...this.state.conversations[conversationId],
      ...organization,
    };
    await this.persist();
  }

  async setConversationStatus(
    conversationId: string,
    status: NonNullable<ConversationOrganization["status"]>,
  ): Promise<void> {
    requireConversationId(conversationId);
    this.state.conversations[conversationId] = {
      pinned: false,
      order: Number.MAX_SAFE_INTEGER,
      ...this.state.conversations[conversationId],
      status,
    };
    await this.persist();
  }

  async removeConversation(conversationId: string): Promise<void> {
    requireConversationId(conversationId);
    delete this.state.conversations[conversationId];
    for (const [projectId, selectedId] of Object.entries(
      this.state.selectedConversationIds,
    )) {
      if (selectedId === conversationId) {
        delete this.state.selectedConversationIds[projectId];
      }
    }
    await this.persist();
  }

  private mutableProject(projectId: string): ProductProject {
    const project = this.state.projects.find(({ id }) => id === projectId);
    if (!project) {
      throw new Error("Unknown project");
    }
    return project;
  }

  private async persist(): Promise<void> {
    const snapshot = structuredClone(this.state);
    this.persistence = this.persistence
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.stateFile), { recursive: true });
        const temporary = `${this.stateFile}.${process.pid}.tmp`;
        await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
        await rename(temporary, this.stateFile);
      });
    await this.persistence;
  }
}

async function existingDirectory(value: string): Promise<string> {
  const cwd = resolve(value.trim());
  try {
    if ((await stat(cwd)).isDirectory()) {
      return cwd;
    }
  } catch {
    // Converted to a stable product error below.
  }
  throw new Error("Project cwd must be an existing local folder");
}

async function readState(stateFile: string): Promise<ProductState | undefined> {
  let raw: string;
  try {
    raw = await readFile(stateFile, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isProductState(parsed)) {
    throw new Error("EWS-runtime product state is invalid");
  }
  return parsed;
}

function projectName(value: string | undefined, cwd: string): string {
  const name = value?.trim() || basename(cwd);
  if (!name) {
    throw new Error("A project display name is required");
  }
  return name.slice(0, 120);
}

function requireConversationId(value: string): void {
  if (!/^conversation_[A-Za-z0-9_-]{20}$/u.test(value)) {
    throw new Error("Invalid conversation ID");
  }
}

function isProductState(value: unknown): value is ProductState {
  if (!isRecord(value) || !Array.isArray(value.projects)) {
    return false;
  }
  if (
    typeof value.selectedProjectId !== "string" ||
    !isStringRecord(value.selectedConversationIds) ||
    !isRecord(value.conversations)
  ) {
    return false;
  }
  return value.projects.every(
    (project) =>
      isRecord(project) &&
      typeof project.id === "string" &&
      typeof project.name === "string" &&
      typeof project.cwd === "string" &&
      typeof project.expanded === "boolean",
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    isRecord(value) &&
    Object.values(value).every((item) => typeof item === "string")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(value: unknown): value is NodeJS.ErrnoException {
  return value instanceof Error;
}
