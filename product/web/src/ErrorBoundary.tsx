import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { failed: boolean };

/** Keeps an unexpected renderer failure recoverable without exposing details. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    console.error("EWS-runtime renderer failed; details were suppressed.");
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="fatal-error" role="alert">
        <div>
          <strong>工作台遇到了意外错误</strong>
          <p>对话历史仍由 Codex runtime 保存。重新载入后可继续。</p>
          <button type="button" onClick={() => window.location.reload()}>
            重新载入
          </button>
        </div>
      </main>
    );
  }
}
