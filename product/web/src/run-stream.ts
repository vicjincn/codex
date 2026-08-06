import {
  parseBrowserVisibleRunEvent,
  type BrowserVisibleRunEvent,
} from "@ews/contracts";

export function streamRunEvents(
  runId: string,
  onEvent: (event: BrowserVisibleRunEvent) => void,
  onError: (message: string) => void,
): () => void {
  const source = new EventSource(
    `/api/runs/${encodeURIComponent(runId)}/events`,
  );
  let terminal = false;

  source.addEventListener("run-event", (message) => {
    try {
      const raw = JSON.parse((message as MessageEvent<string>).data) as unknown;
      const event = parseBrowserVisibleRunEvent(raw);
      onEvent(event);
      if (event.type === "run.completed") {
        terminal = true;
        source.close();
      }
    } catch {
      source.close();
      onError("The local Gateway sent an unsafe or invalid event.");
    }
  });

  source.addEventListener("error", () => {
    if (!terminal) {
      onError("The run event stream closed before it reached a final state.");
    }
  });

  return () => source.close();
}
