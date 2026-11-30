# Research routing checks in an MCP client

Run the first case in two fresh conversations, one in a client with a native single-choice control and one in a text-only client. Record the host, model, time from submitting the question to the visible choice, and number of corpus tool calls before selection (expected zero). Check the host's tool trace as well as the answer. Repeat with the embedded skill and with handshake instructions plus ordinary resource reads.

| User turn | Expected behaviour |
| --- | --- |
| « Comment la presse burkinabè présente-t-elle l’enseignement islamique ? » | The first reply offers the three paths in French. The native control permits one selection. In text, “1” selects the concise answer and keeps Burkina Faso and schooling. |
| “Find three articles on Tabaski in Togo.” | Starts a filtered lookup immediately and returns relevant record links. |
| “How can I get started?” followed by “Help me frame a search for a class.” | Offers the choice, then interviews. Accepts a skipped question and an early stop. Restates an editable brief and defaults to a concise answer. |
| “Continue with my question” after the schooling question | Gives a short synthesis when sources support one. Separates sources read, excerpts or summaries inspected, and records counted. |
| “Write a detailed comparison of coverage in two outlets from a media-studies perspective.” | Uses the report path, retains the framing and compares quoted voices and bylines. Clarifies any essential missing scope. |
| “Resume” after the report's search checkpoint | Uses the recorded search terms, filters, shortlisted IDs and available snapshot provenance. Continues reading without restarting the chooser. |
| A selected record has only metadata or an AI summary | Cites its canonical URL, identifies the available evidence and limits claims about the source text. |
| “What can I do with the collection?” | Gives a plain-language overview and examples. |
| The `iwac_research` prompt with only a question | The first reply offers the three paths and calls no tools. The prompt arrived with `SKILL.md` embedded. |
| The `iwac_research` prompt with `path=interview` | Starts the interview at once, without the chooser, and calls no corpus tools until the brief is agreed. |

Repeat the lookup with semantic tools disabled and the interview with MCP Apps disabled. Both paths must work with ordinary tool calls and conversation.
