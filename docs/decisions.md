# Decisions in force

The choices that govern the code and should not be undone without an argument
in review. Source comments cite them by number. Larger features are tracked as
[GitHub issues](https://github.com/fmadore/iwac-mcp-server/issues); smaller
items in [TODO.md](../TODO.md).

| # | Decision |
|---|---|
| D1 | **Read-only.** No tool writes to the collection or the dataset. |
| D2 | **Data from the Hugging Face dataset**, lazily downloaded per subset and queried through DuckDB views; the server never queries islam.zmo.de's Omeka S at request time. |
| D3 | **Every result carries its canonical `url`** on islam.zmo.de; citations use it. Since IWAC-SEO 1.9.0 it is derived in one place (`src/tools/shared/urls.ts`) from `identifier` and `o:id`, never read from the dataset's `iwac_url`; ids stay the namespaced `<subset>:<o:id>`. |
| D4 | **Public by default.** The private full mirror needs an explicit opt-in, and HTTP mode serves it only with a second flag (`IWAC_ALLOW_PRIVATE_HTTP`). |
| D5 | **HTTP mode refuses to start without a bearer token.** The public endpoint is open through nginx, which holds the token; the container is never reachable unauthenticated. |
| D6 | **Tool names are stable**: tools are added, not renamed. |
| D7 | **One keyword rule** (v5.0.0): every word must occur, a quoted phrase as written, `keyword_mode: "literal"` for one substring. The same columns answer it in every tool: title, tags, abstracts, table of contents and full text. |
| D8 | **Strict inputs** (v5.0.0): unknown argument names are errors. |
| D9 | **Instructions ≤ 2,048 characters**, citation rule and interpretive guardrails first; methods live in the skill. |
| D10 | **Token discipline is gated**: the always-on footprint against a committed baseline under a 16,000-token ceiling, and every tool's worst case under 20,000 tokens. |
| D11 | **Provenance on every success**: the full record in `_meta`, a compact summary in text, the snapshot id hashing the file identities. |
| D12 | **Registrations are recorded once and replayed** onto each per-request server; handlers hold no per-server state. |
| D13 | **Per-OS desktop bundles**, because DuckDB and onnxruntime are native. |
| D14 | **The Node major is coordinated by hand** across the Dockerfile, the workflows, `engines` and `@types/node`; Dependabot never moves it. |
| D15 | **Releases are immutable**: a version published on GitHub or the MCP Registry is never replaced; fix with a new version. The published bytes are the tested bytes. |
| D16 | **The skill has one source**, `.agents/skills/iwac-mcp/`, embedded at build time and served over SEP-2640. |
| D17 | **One named default sentiment model** (v6.0.0: `claude-haiku-5-5`, for reach), chosen by id; single-model surfaces name it, the consensus is never a model, and moving it is a major version. |
| D18 | **The handshake name is `iwac-mcp-server`** (decided 2026-11-18). The MCP Registry entry and the Server Card use the namespaced `io.github.fmadore/iwac-mcp-server`, which their schemas require; its last segment is the handshake name, so the two do not contradict. Clients and logs key on the handshake name, so it does not move. |
| D19 | **A tag answers to its usual names** (decided 2026-12-24). The alternate names of the authority index resolve a `subject` filter, and the answer says which tag was used. A name stands only for tags that items of that subset carry; one that several of them share is never guessed. Full text is public for under half of the press, unevenly by country and decade, so tags are the basis for comparison and a keyword count carries a note when its coverage is uneven. |
| D20 | **Order is stated, never scored** (decided 2026-12-24). A keyword search is ordered by where the words occur (tag or name, title, abstract, text) and says so in `order`; no relevance score is returned, because a number would read as a measurement. |
