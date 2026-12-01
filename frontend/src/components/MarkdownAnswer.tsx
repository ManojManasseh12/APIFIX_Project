import { Component, useMemo, useState } from "react";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Citation } from "../types";

/**
 * Render assistant answers as safe Markdown.
 *
 * Security: react-markdown is used without rehype-raw, so any HTML in the
 * model output is shown as text and can never inject markup or scripts.
 *
 * Streaming: partial Markdown (an open fence, a half-written list) is parsed
 * by react-markdown without crashing; an error boundary falls back to plain
 * text if a malformed frame ever does throw.
 */

/** Pull the raw text out of a React node tree (used for code copy). */
function extractText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (typeof node === "object" && "props" in node) {
    return extractText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return "";
}

function languageOf(children: ReactNode): string {
  const first = Array.isArray(children) ? children[0] : children;
  if (first && typeof first === "object" && "props" in first) {
    const className = (first as { props?: { className?: string } }).props?.className;
    const match = className ? /language-([\w-]+)/.exec(className) : null;
    if (match) return match[1];
  }
  return "text";
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const language = languageOf(children);
  const code = extractText(children).replace(/\n$/, "");

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked — leave the label unchanged rather than lying.
    }
  }

  return (
    <div className="md-code">
      <div className="md-code-head">
        <span>{language}</span>
        <button
          type="button"
          onClick={() => void copyCode()}
          aria-label="Copy code"
          className="md-code-copy"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}

class MarkdownBoundary extends Component<
  { children: ReactNode; fallback: string; contentKey: number },
  { failed: boolean; contentKey: number }
> {
  state = { failed: false, contentKey: this.props.contentKey };

  static getDerivedStateFromProps(
    props: { contentKey: number },
    state: { failed: boolean; contentKey: number }
  ) {
    if (props.contentKey !== state.contentKey) {
      return { failed: false, contentKey: props.contentKey };
    }
    return null;
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <div className="whitespace-pre-wrap">{this.props.fallback}</div>;
    }
    return this.props.children;
  }
}

export function MarkdownAnswer({
  content,
  citations,
  className = "",
}: {
  content: string;
  citations?: Citation[];
  className?: string;
}) {
  const citationMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const citation of citations ?? []) {
      map.set(citation.chunk_id, citation.source_url);
    }
    return map;
  }, [citations]);

  // Turn bare markers like [KB-CONCEPT-WEBHOOK] into internal links so the
  // link renderer can turn them into chips. Skip markers already used as a
  // Markdown link target.
  const prepared = useMemo(
    () =>
      content.replace(
        /\[(KB-[A-Z0-9-]+)\](?!\()/g,
        (_match, id: string) => `[${id}](#cite-${id})`
      ),
    [content]
  );

  const components: Components = {
    pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
    a: ({ href, children }) => {
      if (href && href.startsWith("#cite-")) {
        const id = href.slice("#cite-".length);
        const url = citationMap.get(id);
        return url ? (
          <a href={url} target="_blank" rel="noreferrer" className="md-citation">
            {id}
          </a>
        ) : (
          <span className="md-citation">{id}</span>
        );
      }
      return (
        <a href={href} target="_blank" rel="noreferrer" className="md-link">
          {children}
        </a>
      );
    },
  };

  return (
    <MarkdownBoundary fallback={content} contentKey={content.length}>
      <div className={`md-answer ${className}`.trim()}>
        <Markdown remarkPlugins={[remarkGfm]} components={components}>
          {prepared}
        </Markdown>
      </div>
    </MarkdownBoundary>
  );
}
