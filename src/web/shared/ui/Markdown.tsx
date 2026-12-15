// Renders assistant markdown text with GitHub-flavored syntax and LaTeX math support.
import { isValidElement, memo, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import type { Nodes } from "mdast";
import "katex/dist/katex.min.css";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { VFile } from "vfile";
import { copyText } from "../lib/clipboard";

// remark-math renders single-line `$$…$$` as inline math, but chat output
// usually means a display block, so $$-delimited nodes become math-display.
function remarkInlineDisplayMath() {
  return (tree: Nodes, file: VFile): void => {
    const upgrade = (node: Nodes): void => {
      const { start, end } = node.position ?? {};
      if (node.type === "inlineMath" && start?.offset !== undefined && end?.offset !== undefined) {
        if (String(file).slice(start.offset, end.offset).startsWith("$$")) {
          node.data = {
            ...node.data,
            hProperties: { ...(node.data?.hProperties ?? {}), className: ["language-math", "math-display"] },
          };
        }
      }
      for (const child of "children" in node ? node.children : []) upgrade(child);
    };
    upgrade(tree);
  };
}

// Collect the plain text of a rendered code element so it can be copied.
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

// Fenced code: a header with the language and a copy button above the scrolling block.
function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
  const [copied, setCopied] = useState(false);
  const code = isValidElement(children) ? children as ReactElement<{ className?: string; children?: ReactNode }> : null;
  const language = /language-([\w+-]+)/.exec(code?.props.className || "")?.[1] || "text";
  const copy = async () => {
    if (!await copyText(textOf(children).replace(/\n$/, ""))) return;
    setCopied(true); window.setTimeout(() => setCopied(false), 1400);
  };
  return <div className="code-block">
    <div className="code-head"><span>{language}</span><button type="button" className={`code-copy ${copied ? "done" : ""}`} onClick={copy}>{copied ? "Copied" : "Copy"}</button></div>
    <pre {...props}>{children}</pre>
  </div>;
}

const components = {
  pre: CodeBlock,
  table: (props: ComponentProps<"table">) => <div className="table-wrap"><table {...props} /></div>,
  a: (props: ComponentProps<"a">) => <a {...props} target="_blank" rel="noreferrer" />,
};

const remarkPlugins = [remarkGfm, remarkMath, remarkInlineDisplayMath];
const rehypePlugins: NonNullable<ComponentProps<typeof ReactMarkdown>["rehypePlugins"]> = [[rehypeKatex, { throwOnError: false }]];

// Render the given markdown inside the shared styling wrapper; `streaming` adds the live caret.
// Memoized: parsing is the costliest part of a long transcript, so unchanged text is never re-parsed.
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div className={`markdown ${streaming ? "streaming" : ""}`}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
