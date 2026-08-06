import { FormEvent, useEffect, useMemo, useRef, useState } from "react";

import type { BrowserVisibleRunEvent } from "@ews/contracts";

import { approveRun, listSkills, startRun, type BrowserSkill } from "./api.js";
import { streamRunEvents } from "./run-stream.js";
import "./styles.css";

type RunStatus = "idle" | "running" | "completed" | "failed" | "cancelled";

export default function App() {
  const [request, setRequest] = useState("");
  const [skills, setSkills] = useState<BrowserSkill[]>([]);
  const [skillName, setSkillName] = useState("");
  const [runId, setRunId] = useState<string>();
  const [events, setEvents] = useState<BrowserVisibleRunEvent[]>([]);
  const [status, setStatus] = useState<RunStatus>("idle");
  const [error, setError] = useState<string>();
  const [approving, setApproving] = useState<string>();
  const stopStream = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    void listSkills()
      .then(setSkills)
      .catch(() => setSkills([]));
    return () => stopStream.current?.();
  }, []);

  const orderedEvents = useMemo(
    () =>
      [...events].sort((left, right) =>
        left.occurredAt.localeCompare(right.occurredAt),
      ),
    [events],
  );
  const ledgerEvents = useMemo(
    () => coalesceAssistantDeltas(orderedEvents),
    [orderedEvents],
  );

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!request.trim() || status === "running") {
      return;
    }

    stopStream.current?.();
    setError(undefined);
    setEvents([]);
    setStatus("running");

    try {
      const run = await startRun({
        request: request.trim(),
        ...(skillName ? { skillName } : {}),
      });
      setRunId(run.runId);
      stopStream.current = streamRunEvents(
        run.runId,
        (nextEvent) => {
          setEvents((current) => [...current, nextEvent]);
          if (nextEvent.type === "run.completed") {
            setStatus(nextEvent.status);
          }
        },
        (message) => {
          setError(message);
          setStatus("failed");
        },
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to start the run.",
      );
      setStatus("failed");
    }
  }

  async function approve(
    event: Extract<BrowserVisibleRunEvent, { type: "approval.requested" }>,
  ): Promise<void> {
    if (!runId) {
      return;
    }
    setApproving(event.approvalId);
    setError(undefined);
    try {
      await approveRun(runId, event.approvalId);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Unable to apply the approval.",
      );
    } finally {
      setApproving(undefined);
    }
  }

  return (
    <main className="workbench-shell">
      <header className="masthead">
        <p className="eyebrow">Expert Workbench / Local preview</p>
        <div className="masthead-line">
          <h1>
            Deliberate work,
            <br />
            visible as it happens.
          </h1>
          <p>
            A local control surface for one bounded Codex run. Only reviewed,
            product-safe events reach this page.
          </p>
        </div>
      </header>

      <section className="request-panel" aria-labelledby="request-heading">
        <div className="section-label">
          <span>01</span>
          <h2 id="request-heading">Frame the request</h2>
        </div>
        <form onSubmit={submit}>
          <label htmlFor="request">Request</label>
          <textarea
            id="request"
            value={request}
            onChange={(event) => setRequest(event.target.value)}
            placeholder="What should this local expert run investigate or produce?"
            rows={5}
          />
          <label htmlFor="skill">Skill</label>
          <select
            id="skill"
            value={skillName}
            onChange={(event) => setSkillName(event.target.value)}
          >
            <option value="">No fixture Skill</option>
            {skills.map((skill) => (
              <option
                key={skill.name}
                value={skill.name}
                disabled={!skill.enabled}
              >
                {skill.name}
              </option>
            ))}
          </select>
          {skillName ? (
            <p className="skill-description">
              {skills.find((skill) => skill.name === skillName)?.description}
            </p>
          ) : null}
          <div className="form-footer">
            <p>Runs stay local. Approval is always explicit.</p>
            <button
              type="submit"
              disabled={!request.trim() || status === "running"}
            >
              {status === "running" ? "Starting run…" : "Run request"}
            </button>
          </div>
        </form>
      </section>

      <section className="run-panel" aria-labelledby="run-heading">
        <div className="section-label">
          <span>02</span>
          <h2 id="run-heading">Run ledger</h2>
        </div>
        <div className="run-meta" aria-live="polite">
          <span className={`status-dot status-${status}`} aria-hidden="true" />
          <span>{statusLabel(status)}</span>
          {runId ? (
            <span className="run-reference">Reference {runId}</span>
          ) : null}
        </div>

        {error ? (
          <p className="error-message" role="alert">
            {error}
          </p>
        ) : null}

        <ol className="event-ledger" aria-label="Run events">
          {ledgerEvents.length === 0 ? (
            <li className="empty-ledger">
              Your safely projected run events will appear here.
            </li>
          ) : (
            ledgerEvents.map((event, index) => (
              <EventRow
                key={`${event.type}-${event.occurredAt}-${index}`}
                event={event}
                approving={approving}
                onApprove={approve}
              />
            ))
          )}
        </ol>
      </section>
    </main>
  );
}

function coalesceAssistantDeltas(
  events: readonly BrowserVisibleRunEvent[],
): BrowserVisibleRunEvent[] {
  return events.reduce<BrowserVisibleRunEvent[]>((coalesced, event) => {
    const previous = coalesced.at(-1);
    if (
      previous?.type === "assistant.delta" &&
      event.type === "assistant.delta"
    ) {
      previous.delta += event.delta;
      return coalesced;
    }
    coalesced.push({ ...event });
    return coalesced;
  }, []);
}

function EventRow({
  event,
  approving,
  onApprove,
}: {
  event: BrowserVisibleRunEvent;
  approving: string | undefined;
  onApprove: (
    event: Extract<BrowserVisibleRunEvent, { type: "approval.requested" }>,
  ) => Promise<void>;
}) {
  const time = new Date(event.occurredAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  if (event.type === "assistant.delta") {
    return (
      <li className="event-row assistant-event">
        <time>{time}</time>
        <p>{event.delta}</p>
      </li>
    );
  }

  if (event.type === "approval.requested") {
    return (
      <li className="approval-card">
        <div>
          <p className="event-kicker">Approval needed</p>
          <p>{event.message}</p>
        </div>
        <button
          type="button"
          onClick={() => void onApprove(event)}
          disabled={approving === event.approvalId}
        >
          {approving === event.approvalId ? "Approving…" : "Approve"}
        </button>
      </li>
    );
  }

  if (event.type === "run.completed") {
    return (
      <li className="event-row final-event">
        <time>{time}</time>
        <p>Run {event.status}.</p>
      </li>
    );
  }

  return (
    <li className="event-row">
      <time>{time}</time>
      <p>Run started.</p>
    </li>
  );
}

function statusLabel(status: RunStatus): string {
  return {
    idle: "Awaiting a request",
    running: "Run in progress",
    completed: "Completed",
    failed: "Failed",
    cancelled: "Cancelled",
  }[status];
}
