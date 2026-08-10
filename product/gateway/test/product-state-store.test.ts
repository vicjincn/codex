import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ProductStateStore } from "../src/product-state-store.js";

test("persists real projects, ordering, expansion, and last selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-product-state-"));
  const repository = join(root, "repository");
  const research = join(root, "research");
  await Promise.all([mkdir(repository), mkdir(research)]);
  const stateFile = join(root, "state", "product.json");
  const ids = ["project_repository", "project_research"];

  try {
    const store = await ProductStateStore.open({
      stateFile,
      defaultProject: { cwd: repository, name: "EWS-runtime" },
      createProjectId: () => ids.shift()!,
    });
    assert.deepEqual(store.snapshot(), {
      projects: [
        {
          id: "project_repository",
          name: "EWS-runtime",
          cwd: repository,
          expanded: true,
        },
      ],
      selectedProjectId: "project_repository",
      selectedConversationIds: {},
      conversations: {},
    });

    const added = await store.addProject({ cwd: research });
    assert.deepEqual(added, {
      id: "project_research",
      name: "research",
      cwd: research,
      expanded: true,
    });
    await store.renameProject(added.id, "研究资料");
    await store.setProjectExpanded("project_repository", false);
    await store.reorderProjects([added.id, "project_repository"]);
    await store.selectProject(added.id);
    await store.selectConversation(
      added.id,
      "conversation_ABCDEFGHIJKLMNOPQRST",
    );

    const reloaded = await ProductStateStore.open({
      stateFile,
      defaultProject: { cwd: repository, name: "ignored default" },
    });
    assert.deepEqual(reloaded.snapshot(), {
      projects: [
        {
          id: "project_research",
          name: "研究资料",
          cwd: research,
          expanded: true,
        },
        {
          id: "project_repository",
          name: "EWS-runtime",
          cwd: repository,
          expanded: false,
        },
      ],
      selectedProjectId: "project_research",
      selectedConversationIds: {
        project_research: "conversation_ABCDEFGHIJKLMNOPQRST",
      },
      conversations: {},
    });
    assert.equal(
      JSON.parse(await readFile(stateFile, "utf8")).projects[0].cwd,
      research,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("removes only the product record and persists conversation organization", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-product-state-"));
  const repository = join(root, "repository");
  const second = join(root, "second");
  await Promise.all([mkdir(repository), mkdir(second)]);
  const stateFile = join(root, "product.json");
  const ids = ["project_repository", "project_second"];

  try {
    const store = await ProductStateStore.open({
      stateFile,
      defaultProject: { cwd: repository, name: "Repository" },
      createProjectId: () => ids.shift()!,
    });
    const project = await store.addProject({ cwd: second, name: "Second" });
    await store.updateConversation("conversation_ABCDEFGHIJKLMNOPQRST", {
      pinned: true,
      order: 4,
    });
    await store.setConversationStatus(
      "conversation_ABCDEFGHIJKLMNOPQRST",
      "stopped",
    );
    await store.removeProject(project.id);

    assert.deepEqual(store.snapshot(), {
      projects: [
        {
          id: "project_repository",
          name: "Repository",
          cwd: repository,
          expanded: true,
        },
      ],
      selectedProjectId: "project_repository",
      selectedConversationIds: {},
      conversations: {
        conversation_ABCDEFGHIJKLMNOPQRST: {
          pinned: true,
          order: 4,
          status: "stopped",
        },
      },
    });
    assert.equal((await stat(second)).isDirectory(), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects missing folders, duplicate cwd values, and invalid reorder sets", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-product-state-"));
  const repository = join(root, "repository");
  await mkdir(repository);

  try {
    const store = await ProductStateStore.open({
      stateFile: join(root, "product.json"),
      defaultProject: { cwd: repository, name: "Repository" },
      createProjectId: () => "project_repository",
    });
    await assert.rejects(
      store.addProject({ cwd: join(root, "missing") }),
      /existing local folder/u,
    );
    await assert.rejects(
      store.addProject({ cwd: repository }),
      /already added/u,
    );
    await assert.rejects(
      store.reorderProjects(["project_repository", "project_unknown"]),
      /exactly once/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
