import { useState, type DragEvent } from "react";

import type { ConversationSummary, ProductState, Project } from "./api.js";

type Props = {
  projects: Project[];
  conversations: Record<string, ConversationSummary[]>;
  organization: ProductState["conversations"];
  selectedProjectId: string;
  selectedConversationId?: string;
  onAddProject: (cwd: string) => Promise<void>;
  onArchiveConversation: (conversationId: string) => Promise<void>;
  onDeleteConversation: (conversationId: string) => Promise<void>;
  onNewConversation: () => void;
  onPinConversation: (
    conversationId: string,
    pinned: boolean,
    order: number,
  ) => Promise<void>;
  onRemoveProject: (projectId: string) => Promise<void>;
  onRenameConversation: (
    conversationId: string,
    title: string,
  ) => Promise<void>;
  onRenameProject: (projectId: string, name: string) => Promise<void>;
  onReorderConversations: (
    projectId: string,
    conversationIds: string[],
  ) => Promise<void>;
  onReorderProjects: (projectIds: string[]) => Promise<void>;
  onSelectConversation: (
    projectId: string,
    conversationId: string,
  ) => Promise<void>;
  onSelectProject: (projectId: string) => Promise<void>;
  onToggleProject: (projectId: string, expanded: boolean) => Promise<void>;
};

export function ProjectSidebar(props: Props) {
  const [adding, setAdding] = useState(false);
  const [cwd, setCwd] = useState("");
  const [menu, setMenu] = useState<string>();
  const [dragProjectId, setDragProjectId] = useState<string>();
  const [dragConversationId, setDragConversationId] = useState<string>();

  async function submitProject(): Promise<void> {
    if (!cwd.trim()) return;
    await props.onAddProject(cwd.trim());
    setCwd("");
    setAdding(false);
  }

  async function beginAddingProject(): Promise<void> {
    if (!window.ewsDesktop) {
      setAdding((value) => !value);
      return;
    }
    const selected = await window.ewsDesktop.selectProjectFolder();
    if (selected) await props.onAddProject(selected);
  }

  function dropProject(targetId: string): void {
    if (!dragProjectId || dragProjectId === targetId) return;
    const ids = moveBefore(
      props.projects.map(({ id }) => id),
      dragProjectId,
      targetId,
    );
    setDragProjectId(undefined);
    void props.onReorderProjects(ids);
  }

  function dropConversation(projectId: string, targetId: string): void {
    if (!dragConversationId || dragConversationId === targetId) return;
    const ids = moveBefore(
      sortedConversations(
        props.conversations[projectId] ?? [],
        props.organization,
      ).map(({ id }) => id),
      dragConversationId,
      targetId,
    );
    setDragConversationId(undefined);
    void props.onReorderConversations(projectId, ids);
  }

  return (
    <section className="project-section" aria-labelledby="projects-heading">
      <div className="project-section-heading">
        <p id="projects-heading" className="rail-label">
          项目
        </p>
        <button
          type="button"
          className="project-add"
          aria-label="添加本地项目文件夹"
          title="添加本地项目文件夹"
          onClick={() => void beginAddingProject()}
        >
          ＋
        </button>
      </div>
      {adding ? (
        <div className="project-add-form">
          <label htmlFor="project-cwd">本地文件夹路径</label>
          <input
            id="project-cwd"
            value={cwd}
            onChange={(event) => setCwd(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submitProject();
              if (event.key === "Escape") setAdding(false);
            }}
            placeholder="/Users/name/project"
            autoFocus
          />
          <button type="button" onClick={() => void submitProject()}>
            添加
          </button>
        </div>
      ) : null}
      <div className="project-scroll" aria-label="项目和对话">
        {props.projects.map((project) => {
          const projectConversations = sortedConversations(
            props.conversations[project.id] ?? [],
            props.organization,
          );
          return (
            <div
              className={`project-group ${
                project.id === props.selectedProjectId ? "selected" : ""
              } ${dragProjectId === project.id ? "dragging" : ""}`}
              key={project.id}
              draggable
              onDragStart={() => setDragProjectId(project.id)}
              onDragOver={allowDrop}
              onDrop={() => dropProject(project.id)}
            >
              <div className="project-row">
                <button
                  type="button"
                  className="project-expand"
                  aria-label={`${project.expanded ? "收起" : "展开"}项目 ${project.name}`}
                  aria-expanded={project.expanded}
                  onClick={() =>
                    void props.onToggleProject(project.id, !project.expanded)
                  }
                >
                  {project.expanded ? "⌄" : "›"}
                </button>
                <button
                  type="button"
                  className="project-picker"
                  title={project.cwd}
                  onClick={() => void props.onSelectProject(project.id)}
                >
                  <span className="project-emblem">
                    {project.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span>{project.name}</span>
                </button>
                <button
                  type="button"
                  className="row-more"
                  aria-label={`项目 ${project.name} 更多操作`}
                  aria-haspopup="menu"
                  onClick={() =>
                    setMenu((value) =>
                      value === `project:${project.id}`
                        ? undefined
                        : `project:${project.id}`,
                    )
                  }
                >
                  •••
                </button>
                {menu === `project:${project.id}` ? (
                  <ProjectMenu
                    project={project}
                    props={props}
                    close={() => setMenu(undefined)}
                  />
                ) : null}
              </div>
              {project.expanded ? (
                <nav
                  className="conversation-list"
                  aria-label={`${project.name} 对话`}
                >
                  {groupConversations(projectConversations).map((group) => (
                    <div className="conversation-time-group" key={group.label}>
                      <p>{group.label}</p>
                      {group.items.map((conversation) => {
                        const organization =
                          props.organization[conversation.id];
                        return (
                          <div
                            className={`conversation-row ${
                              dragConversationId === conversation.id
                                ? "dragging"
                                : ""
                            }`}
                            key={conversation.id}
                            draggable
                            onDragStart={(event) => {
                              event.stopPropagation();
                              setDragConversationId(conversation.id);
                            }}
                            onDragOver={allowDrop}
                            onDrop={(event) => {
                              event.stopPropagation();
                              dropConversation(project.id, conversation.id);
                            }}
                          >
                            <button
                              type="button"
                              className={`conversation-list-item ${
                                conversation.id === props.selectedConversationId
                                  ? "active"
                                  : ""
                              }`}
                              aria-pressed={
                                conversation.id === props.selectedConversationId
                              }
                              onClick={() =>
                                void props.onSelectConversation(
                                  project.id,
                                  conversation.id,
                                )
                              }
                            >
                              <span
                                className={`thread-status ${conversation.status}`}
                              />
                              <span>
                                {organization?.pinned ? "⌖ " : ""}
                                {conversation.title}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="row-more"
                              aria-label={`对话 ${conversation.title} 更多操作`}
                              onClick={() =>
                                setMenu((value) =>
                                  value === `thread:${conversation.id}`
                                    ? undefined
                                    : `thread:${conversation.id}`,
                                )
                              }
                            >
                              •••
                            </button>
                            {menu === `thread:${conversation.id}` ? (
                              <ThreadMenu
                                conversation={conversation}
                                organization={organization}
                                props={props}
                                close={() => setMenu(undefined)}
                              />
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                  {projectConversations.length === 0 ? (
                    <p className="project-empty">暂无对话</p>
                  ) : null}
                </nav>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ProjectMenu({
  project,
  props,
  close,
}: {
  project: Project;
  props: Props;
  close: () => void;
}) {
  const canRemove = props.projects.length > 1;
  return (
    <div className="row-menu" role="menu">
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const name = window.prompt("项目显示名称", project.name)?.trim();
          close();
          if (name) void props.onRenameProject(project.id, name);
        }}
      >
        重命名
      </button>
      <button
        type="button"
        role="menuitem"
        className="destructive"
        disabled={!canRemove}
        title={
          canRemove
            ? undefined
            : "至少保留一个项目；请先添加另一个本地项目。"
        }
        onClick={() => {
          close();
          if (
            window.confirm(`从侧栏移除“${project.name}”？本地文件不会被删除。`)
          ) {
            void props.onRemoveProject(project.id);
          }
        }}
      >
        从侧栏移除
      </button>
    </div>
  );
}

function ThreadMenu({
  conversation,
  organization,
  props,
  close,
}: {
  conversation: ConversationSummary;
  organization?: { pinned: boolean; order: number };
  props: Props;
  close: () => void;
}) {
  return (
    <div className="row-menu" role="menu">
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          close();
          void props.onPinConversation(
            conversation.id,
            !(organization?.pinned ?? false),
            organization?.order ?? 0,
          );
        }}
      >
        {organization?.pinned ? "取消置顶" : "置顶"}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const title = window.prompt("对话标题", conversation.title)?.trim();
          close();
          if (title) void props.onRenameConversation(conversation.id, title);
        }}
      >
        重命名
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          close();
          if (window.confirm(`归档“${conversation.title}”？`)) {
            void props.onArchiveConversation(conversation.id);
          }
        }}
      >
        归档
      </button>
      <button
        type="button"
        role="menuitem"
        className="destructive"
        onClick={() => {
          close();
          if (
            window.confirm(
              `永久删除“${conversation.title}”？此操作会删除 Codex thread 历史。`,
            )
          ) {
            void props.onDeleteConversation(conversation.id);
          }
        }}
      >
        删除
      </button>
    </div>
  );
}

function sortedConversations(
  conversations: ConversationSummary[],
  organization: ProductState["conversations"],
): ConversationSummary[] {
  return [...conversations].sort((left, right) => {
    const leftOrganization = organization[left.id];
    const rightOrganization = organization[right.id];
    const pinDifference =
      Number(rightOrganization?.pinned ?? false) -
      Number(leftOrganization?.pinned ?? false);
    if (pinDifference) return pinDifference;
    if (leftOrganization || rightOrganization) {
      return (
        (leftOrganization?.order ?? Number.MAX_SAFE_INTEGER) -
        (rightOrganization?.order ?? Number.MAX_SAFE_INTEGER)
      );
    }
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
  });
}

function groupConversations(
  conversations: ConversationSummary[],
): Array<{ label: string; items: ConversationSummary[] }> {
  const groups = new Map<string, ConversationSummary[]>();
  for (const conversation of conversations) {
    const label = timeGroup(conversation.updatedAt);
    groups.set(label, [...(groups.get(label) ?? []), conversation]);
  }
  return [...groups].map(([label, items]) => ({ label, items }));
}

function timeGroup(timestamp: string): string {
  const date = new Date(timestamp);
  const today = new Date();
  const startToday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const startDate = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  );
  const days = Math.round(
    (startToday.getTime() - startDate.getTime()) / 86_400_000,
  );
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  return "更早";
}

function moveBefore(
  items: string[],
  dragged: string,
  target: string,
): string[] {
  const next = items.filter((item) => item !== dragged);
  const index = next.indexOf(target);
  next.splice(index < 0 ? next.length : index, 0, dragged);
  return next;
}

function allowDrop(event: DragEvent): void {
  event.preventDefault();
}
