import { createServer } from "node:http";

const runId = "run_01J0E2E";
const approvalId = "approval_01J0E2E";
let stream;

const send = (event) =>
  stream?.write(`event: run-event\ndata: ${JSON.stringify(event)}\n\n`);

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/api/skills") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        skills: [
          {
            name: "research-demo",
            description: "A short, structured research brief.",
            enabled: true,
          },
        ],
      }),
    );
    return;
  }

  if (request.method === "POST" && request.url === "/api/runs") {
    for await (const _chunk of request) {
      // Consume the browser request body; its contents are not inspected by this mock.
    }
    response.writeHead(201, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ runId }));
    return;
  }

  if (request.method === "GET" && request.url === `/api/runs/${runId}/events`) {
    stream = response;
    response.writeHead(200, {
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "Content-Type": "text/event-stream",
    });
    send({
      type: "run.started",
      runId,
      occurredAt: "2026-08-06T04:30:00.000Z",
    });
    send({
      type: "approval.requested",
      runId,
      occurredAt: "2026-08-06T04:30:01.000Z",
      approvalId,
      message: "Allow the requested local action to continue?",
    });
    return;
  }

  if (
    request.method === "POST" &&
    request.url === `/api/runs/${runId}/approve`
  ) {
    for await (const _chunk of request) {
      // Consume the browser request body; its contents are not inspected by this mock.
    }
    response.writeHead(204);
    response.end();
    send({
      type: "assistant.delta",
      runId,
      occurredAt: "2026-08-06T04:30:02.000Z",
      delta: "The approved action completed.",
    });
    send({
      type: "run.completed",
      runId,
      occurredAt: "2026-08-06T04:30:03.000Z",
      status: "completed",
    });
    stream?.end();
    return;
  }

  response.writeHead(404);
  response.end();
}).listen(4318, "127.0.0.1");
