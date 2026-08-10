import { Fragment, type ReactNode } from "react";

export function MarkdownMessage({ content }: { content: string }) {
  return <div className="markdown-message">{renderBlocks(content)}</div>;
}

function renderBlocks(content: string): ReactNode[] {
  const lines = content.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const fence = line.match(/^```([^\s`]*)\s*$/u);
    if (fence) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/u.test(lines[index]!)) {
        code.push(lines[index]!);
        index += 1;
      }
      index += 1;
      blocks.push(
        <div className="code-block" key={`code-${index}`}>
          {fence[1] ? <span>{fence[1]}</span> : null}
          <pre>
            <code>{code.join("\n")}</code>
          </pre>
        </div>,
      );
      continue;
    }
    if (isTableHeader(lines, index)) {
      const rows = [splitTableRow(line)];
      index += 2;
      while (index < lines.length && lines[index]!.includes("|")) {
        rows.push(splitTableRow(lines[index]!));
        index += 1;
      }
      blocks.push(
        <div className="table-scroll" key={`table-${index}`}>
          <table>
            <thead>
              <tr>
                {rows[0]!.map((cell, cellIndex) => (
                  <th key={cellIndex}>{inline(cell)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(1).map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{inline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/u);
    if (heading) {
      const level = heading[1]!.length;
      const children = inline(heading[2]!);
      blocks.push(
        level === 1 ? (
          <h2 key={index}>{children}</h2>
        ) : level === 2 ? (
          <h3 key={index}>{children}</h3>
        ) : (
          <h4 key={index}>{children}</h4>
        ),
      );
      index += 1;
      continue;
    }
    if (/^[-*]\s+/u.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*]\s+/u.test(lines[index]!)) {
        items.push(lines[index]!.replace(/^[-*]\s+/u, ""));
        index += 1;
      }
      blocks.push(
        <ul key={`list-${index}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{inline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\d+\.\s+/u.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/u.test(lines[index]!)) {
        items.push(lines[index]!.replace(/^\d+\.\s+/u, ""));
        index += 1;
      }
      blocks.push(
        <ol key={`list-${index}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{inline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }
    const paragraph = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index]!.trim() &&
      !/^```|^#{1,3}\s|^[-*]\s|^\d+\.\s/u.test(lines[index]!) &&
      !isTableHeader(lines, index)
    ) {
      paragraph.push(lines[index]!);
      index += 1;
    }
    blocks.push(
      <p key={`paragraph-${index}`}>{inline(paragraph.join("\n"))}</p>,
    );
  }
  return blocks;
}

function inline(content: string): ReactNode[] {
  const pattern =
    /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\n)/gu;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of content.matchAll(pattern)) {
    const offset = match.index ?? 0;
    if (offset > cursor) nodes.push(content.slice(cursor, offset));
    if (match[2] && match[3]) {
      nodes.push(
        <a
          key={offset}
          href={match[3]}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            if (!window.ewsDesktop) return;
            event.preventDefault();
            void window.ewsDesktop.openExternal(match[3]!);
          }}
        >
          {match[2]}
        </a>,
      );
    } else if (match[4]) {
      nodes.push(<code key={offset}>{match[4]}</code>);
    } else if (match[5]) {
      nodes.push(<strong key={offset}>{match[5]}</strong>);
    } else {
      nodes.push(<br key={offset} />);
    }
    cursor = offset + match[0].length;
  }
  if (cursor < content.length) nodes.push(content.slice(cursor));
  return nodes.map((node, index) => <Fragment key={index}>{node}</Fragment>);
}

function isTableHeader(lines: string[], index: number): boolean {
  return (
    lines[index]?.includes("|") === true &&
    /^\s*\|?\s*:?-{3,}/u.test(lines[index + 1] ?? "")
  );
}

function splitTableRow(value: string): string[] {
  return value
    .trim()
    .replace(/^\||\|$/gu, "")
    .split("|")
    .map((cell) => cell.trim());
}
