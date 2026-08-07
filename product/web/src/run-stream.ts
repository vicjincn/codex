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
      onError("本地 Gateway 返回了不安全或无效的事件。");
    }
  });

  source.addEventListener("error", () => {
    if (!terminal) {
      onError("运行事件流在到达最终状态前已关闭。");
    }
  });

  return () => source.close();
}
