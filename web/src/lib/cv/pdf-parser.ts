// TypeScript wrapper for pdf-parser runtime module.
import { parseCvTextToMarkdown as parseCvTextToMarkdownRuntime } from "./pdf-parser.mjs";

export type ParsedCV = {
  rawText: string;
  markdown: string;
  candidate: {
    fullName?: string;
    title?: string;
    email?: string;
    phone?: string;
    location?: string;
    linkedin?: string;
    github?: string;
    portfolio?: string;
  };
  targetRoles: string[];
  skills: string[];
};

export function parseCvTextToMarkdown(rawText: string): ParsedCV {
  return parseCvTextToMarkdownRuntime(rawText) as ParsedCV;
}
