import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { ProductStateStore } from "../src/product-state-store.js";
import { WorkspaceService } from "../src/workspace-service.js";

test("lists one project directory at a time using project-relative paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-workspace-"));
  const projectRoot = join(root, "project");
  await mkdir(join(projectRoot, "src"), { recursive: true });
  await Promise.all([
    writeFile(join(projectRoot, "README.md"), "# Workspace\n", "utf8"),
    writeFile(join(projectRoot, "src", "main.ts"), "export {};\n", "utf8"),
  ]);
  const store = await ProductStateStore.open({
    stateFile: join(root, "state.json"),
    defaultProject: { cwd: projectRoot, name: "Workspace" },
    createProjectId: () => "project_workspace",
  });
  const workspace = new WorkspaceService(store);

  try {
    assert.deepEqual(await workspace.list("project_workspace", ""), {
      path: "",
      entries: [
        {
          name: "src",
          path: "src",
          kind: "directory",
          editable: false,
        },
        {
          name: "README.md",
          path: "README.md",
          kind: "file",
          editable: true,
        },
      ],
    });
    assert.deepEqual(await workspace.list("project_workspace", "src"), {
      path: "src",
      entries: [
        {
          name: "main.ts",
          path: "src/main.ts",
          kind: "file",
          editable: true,
        },
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reads and saves text without overwriting a newer file version", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-workspace-edit-"));
  const projectRoot = join(root, "project");
  await mkdir(projectRoot, { recursive: true });
  const filePath = join(projectRoot, "notes.md");
  await writeFile(filePath, "first\n", "utf8");
  const store = await ProductStateStore.open({
    stateFile: join(root, "state.json"),
    defaultProject: { cwd: projectRoot, name: "Workspace" },
    createProjectId: () => "project_workspace",
  });
  const workspace = new WorkspaceService(store);

  try {
    const initial = await workspace.read("project_workspace", "notes.md");
    assert.equal(initial.path, "notes.md");
    assert.equal(initial.content, "first\n");
    assert.equal(initial.language, "markdown");
    assert.match(initial.version, /^[a-f0-9]{64}$/u);

    const saved = await workspace.write("project_workspace", "notes.md", {
      content: "second\n",
      expectedVersion: initial.version,
    });
    assert.equal(saved.content, "second\n");
    assert.notEqual(saved.version, initial.version);

    await assert.rejects(
      workspace.write("project_workspace", "notes.md", {
        content: "stale\n",
        expectedVersion: initial.version,
      }),
      /changed since it was opened/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects traversal and symlinks that escape the selected project", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-workspace-boundary-"));
  const projectRoot = join(root, "project");
  const secretPath = join(root, "secret.txt");
  await mkdir(projectRoot, { recursive: true });
  await writeFile(secretPath, "outside\n", "utf8");
  await writeFile(join(projectRoot, "invalid.txt"), Buffer.from([0xc3, 0x28]));
  await symlink(secretPath, join(projectRoot, "escaped.txt"));
  const store = await ProductStateStore.open({
    stateFile: join(root, "state.json"),
    defaultProject: { cwd: projectRoot, name: "Workspace" },
    createProjectId: () => "project_workspace",
  });
  const workspace = new WorkspaceService(store);

  try {
    await assert.rejects(
      workspace.read("project_workspace", "../secret.txt"),
      /stay inside the project/u,
    );
    await assert.rejects(
      workspace.read("project_workspace", "escaped.txt"),
      /stay inside the project/u,
    );
    await assert.rejects(
      workspace.read("project_workspace", "invalid.txt"),
      /UTF-8 text/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lists bounded project artifacts and previews supported binary output", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-workspace-artifacts-"));
  const projectRoot = join(root, "project");
  await mkdir(join(projectRoot, "reports"), { recursive: true });
  await mkdir(join(projectRoot, ".git"), { recursive: true });
  await Promise.all([
    writeFile(join(projectRoot, "reports", "summary.md"), "# Report\n", "utf8"),
    writeFile(
      join(projectRoot, "reports", "chart.png"),
      Buffer.from([1, 2, 3]),
    ),
    writeFile(join(projectRoot, ".git", "ignored.md"), "hidden\n", "utf8"),
  ]);
  const store = await ProductStateStore.open({
    stateFile: join(root, "state.json"),
    defaultProject: { cwd: projectRoot, name: "Workspace" },
    createProjectId: () => "project_workspace",
  });
  const workspace = new WorkspaceService(store);

  try {
    const artifacts = await workspace.listArtifacts("project_workspace");
    assert.deepEqual(
      artifacts.map(({ path, kind, mimeType, editable }) => ({
        path,
        kind,
        mimeType,
        editable,
      })),
      [
        {
          path: "reports/chart.png",
          kind: "image",
          mimeType: "image/png",
          editable: false,
        },
        {
          path: "reports/summary.md",
          kind: "document",
          mimeType: "text/markdown",
          editable: true,
        },
      ],
    );
    assert.deepEqual(
      await workspace.readArtifact("project_workspace", "reports/chart.png"),
      { content: Buffer.from([1, 2, 3]), mimeType: "image/png" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
