import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { noMarkdownImages } from "@/lib/markdown-options.mjs";

// react-markdown + remark-gfm with the dashboard's image guard. Client views load
// this through next/dynamic so the markdown pipeline (~140 KB) stays out of their
// route entry chunks; the guard is applied last so a caller cannot undo it.
export default function GfmMarkdown(props: Omit<Options, "remarkPlugins">) {
  return <ReactMarkdown {...props} remarkPlugins={[remarkGfm]} {...noMarkdownImages} />;
}
