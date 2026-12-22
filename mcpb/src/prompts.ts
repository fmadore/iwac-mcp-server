// User-invocable MCP prompts.
//
// The host surfaces prompts for the USER to pick, so they cost nothing until
// invoked, unlike instructions that ride every request. They are also the one
// channel that hands a skill-less client (ChatGPT via the remote connector, a
// host with Skills over MCP switched off) the full research method.
//
// The method is not restated here. Each prompt embeds the skill's own files as
// resources (src/tools/skills.ts), so SKILL.md stays the single authoritative
// workflow and a prompt cannot drift from it (issue #50). What remains in this
// file is what the skill cannot know: the request itself, the path and lens the
// user picked, which tools this instance registers and which mirror it reads.
// Without an embedded skill (dev, or a build whose skill failed to load) the
// prompt falls back to a link to the skill resource.
import { completable } from "@modelcontextprotocol/server";
import { z } from "zod";
import { FULLTEXT_PROMPT_RULE } from "./coverage.js";
import type { Server } from "./tools/_shared.js";
import { registeredToolNames } from "./tools/register.js";
import { skillFile } from "./tools/skills.js";
import { VIEW_TOOLS } from "./viewContract.js";

const SKILL = "iwac-mcp";

/** The three paths of SKILL.md "First response", keyed by the value a host
 * offers when it completes the argument. The label is the skill's own wording. */
export const RESEARCH_PATHS = {
  concise: "Continue with my question: give a concise, sourced answer",
  interview: "Take a short interview: help me focus the search",
  report: "Produce a detailed report: compare sources and explain limitations",
} as const;
export type ResearchPath = keyof typeof RESEARCH_PATHS;

/** The lenses of references/research-lenses.md. */
export const RESEARCH_LENSES = ["history", "islamic studies", "media studies"] as const;

/** Other words for the paths, including the retired "brief" / "extended"
 * depths, so a habitual value lands on the path that replaced it. */
const PATH_ALIASES: Record<string, ResearchPath> = {
  concise: "concise",
  brief: "concise",
  answer: "concise",
  continue: "concise",
  interview: "interview",
  guided: "interview",
  report: "report",
  detailed: "report",
  extended: "report",
};
const PATH_NUMBERS: Record<string, ResearchPath> = { "1": "concise", "2": "interview", "3": "report" };

/** Resolve a typed path by number or by the prefix of its first word ("rep",
 * "2", "Detailed report"). One letter is too little to choose on ("a" would
 * mean "answer"). Undefined means no path chosen: the model offers
 * the choice instead of guessing one. */
export function resolvePath(value: string | undefined): ResearchPath | undefined {
  const v = (value ?? "").trim().toLowerCase();
  if (PATH_NUMBERS[v]) return PATH_NUMBERS[v];
  const word = v.split(/[^a-z]+/).find(Boolean);
  if (!word || word.length < 2) return undefined;
  const hit = Object.keys(PATH_ALIASES).find((alias) => alias.startsWith(word));
  return hit ? PATH_ALIASES[hit] : undefined;
}

/** Completion over a fixed vocabulary, by prefix. */
const complete = (values: readonly string[]) => (value: string | undefined) =>
  values.filter((v) => v.startsWith((value ?? "").trim().toLowerCase()));

type PromptContent =
  | { type: "text"; text: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; text: string } }
  | { type: "resource_link"; uri: string; name: string; mimeType: string };

const user = (content: PromptContent) => ({ role: "user" as const, content });

/** The skill files a prompt needs, embedded, or one link to the skill when the
 * build carries none. */
function skillMessages(paths: readonly string[]) {
  const files = paths.map((path) => skillFile(`${SKILL}/${path}`));
  if (files.every((file) => file !== undefined)) {
    return files.map((resource) => user({ type: "resource", resource }));
  }
  return [
    user({ type: "resource_link", uri: `skill://${SKILL}/SKILL.md`, name: `${SKILL} skill`, mimeType: "text/markdown" }),
  ];
}

const CITATION_RULE =
  "Cite every IWAC item with the full `url` from its result row, rendered as a markdown link, never a short " +
  'form like "art. #28576".';

// The UI-bearing tools already render a chart for free (VIEW_TOOLS, checked
// against tools/appUi.ts by the protocol test). Rebuilding those numbers as an
// artifact spends calls on a duplicate, and a host with no MCP Apps support
// renders nothing at all, so the figures have to survive in prose either way.
// Only registered ones are named: a tool profile can leave some out.
// The skill's own rule is SKILL.md "Workbench, Charts, and Selection Context";
// this copy names only the chart tools this instance actually registers.
function visualsRule(tools: ReadonlySet<string>): string {
  const charts = VIEW_TOOLS.filter((name) => tools.has(name));
  if (!charts.length) return "";
  const named = charts.length > 1 ? `${charts.slice(0, -1).join(", ")} and ${charts.at(-1)}` : charts[0];
  return (
    `CHARTS: ${named} render their own interactive chart at no extra cost on hosts that support it. ` +
    "Never rebuild those numbers as an artifact or analysis chart, and never call one of these tools just to " +
    "produce a picture. Quote the figures in prose so the answer also stands where nothing renders.\n\n"
  );
}

/** What a chosen path asks for beyond the skill's own description of it. */
const PATH_REQUEST: Record<ResearchPath, string> = {
  concise:
    'The user chose the concise path. Follow SKILL.md "Research paths" for it: work proportionately (a lookup ' +
    "needs only a targeted search and linked records; a short synthesis reads only the sources its claims need), " +
    "and offer deeper research if the question outgrows it instead of escalating on your own.",
  interview:
    "The user chose the guided interview. Follow references/interview.md: ask up to three to five questions, " +
    "skipping anything the question already answers, restate the editable brief, then give a concise answer " +
    "unless the user asks for a report. Call no corpus tools until the brief is agreed.",
  report:
    'The user chose the detailed report. Follow SKILL.md "Research paths" and its five-phase workflow in two ' +
    "checkpointed segments, reading the reference files it names as you reach them.",
};

const CHOOSER =
  'No path is chosen yet. Apply SKILL.md "First response": offer the three paths in the language of the ' +
  "question, as a native single-choice control if this client has one or a numbered list otherwise " +
  `(1. ${RESEARCH_PATHS.concise}; 2. ${RESEARCH_PATHS.interview}; 3. ${RESEARCH_PATHS.report}), then wait. ` +
  "Call no tools before the user answers, and keep the question so they never need to retype it.";

export function registerPrompts(server: Server): void {
  server.registerPrompt(
    "iwac_research",
    {
      title: "IWAC research",
      description:
        "Ask the IWAC collection a research question and choose how to proceed: a concise sourced answer, a " +
        "short guided interview to focus the search, or a detailed report. Leave the path empty to be offered " +
        "the choice. Brings the iwac-mcp research skill with it.",
      argsSchema: z.object({
        question: z.string().describe("The research question, in any language"),
        // Hosts offer the values as the user types (`completion/complete`), the
        // nearest thing to a single-choice control a prompt argument has. The
        // SDK unwraps .optional() before it looks for the completer, so it sits inside.
        path: completable(
          z
            .string()
            .describe(
              "concise (a concise, sourced answer) | interview (a short interview to focus the search) | " +
                "report (a detailed report). Leave empty to be offered the choice.",
            ),
          complete(Object.keys(RESEARCH_PATHS)),
        ).optional(),
        lens: completable(
          z.string().describe("Optional disciplinary perspective: history | islamic studies | media studies"),
          complete(RESEARCH_LENSES),
        ).optional(),
      }),
    },
    ({ question, path, lens }) => {
      const chosen = resolvePath(path);
      const lensName = (lens ?? "").trim();
      const files = ["SKILL.md"];
      if (chosen === "interview") files.push("references/interview.md");
      if (lensName) files.push("references/research-lenses.md");
      const lensLine = lensName
        ? `\n\nLens: ${lensName}. Apply its row in references/research-lenses.md: it shapes what to search, ` +
          "read and compare, not the length of the answer."
        : "";

      return {
        messages: [
          ...skillMessages(files),
          user({
            type: "text",
            text:
              `Research this question with the IWAC MCP tools, following the ${SKILL} skill: ${question}\n\n` +
              `${chosen ? PATH_REQUEST[chosen] : CHOOSER}${lensLine}\n\n` +
              `The skill's reference files are resources at skill://${SKILL}/references/<file>; read one only ` +
              "when the skill calls for it. Use only the tools this server lists: the skill describes the full " +
              "set, and an instance can serve fewer.\n\n" +
              `${visualsRule(registeredToolNames())}${CITATION_RULE}\n\nFull text on this server (this takes precedence over the skill): ${FULLTEXT_PROMPT_RULE}`,
          }),
        ],
      };
    },
  );

  server.registerPrompt(
    "iwac_overview",
    {
      title: "What is in the IWAC collection?",
      description:
        "A plain-language tour of what the Islam West Africa Collection holds and the kinds of questions it " +
        "can answer — no research run, no tool enumeration.",
      argsSchema: z.object({}),
    },
    () => ({
      messages: [
        ...skillMessages(["references/capabilities-overview.md"]),
        user({
          type: "text",
          text:
            "Give me a plain-language overview of the Islam West Africa Collection, drawing on the capabilities " +
            "overview: what kinds of material it holds, which countries and years it covers, and the kinds of " +
            "research questions it can actually answer. Call get_collection_stats once so the figures and " +
            "`fulltext_coverage` are live. Do not enumerate the tools, and do not start a research project; end " +
            "by offering two or three concrete example questions I could ask.",
        }),
      ],
    }),
  );
}
