# Privacy policy: IWAC MCP server

*Last updated: 7 December 2026*

This policy covers the **IWAC MCP server**, the read-only research interface to
the [Islam West Africa Collection (IWAC)](https://islam.zmo.de/s/westafrica/)
that AI assistants such as Claude and ChatGPT connect to. It covers all three
ways of using it:

- the **hosted endpoint** at `https://islam.zmo.de/mcp`;
- the **desktop extension** (`.mcpb`) for Claude Desktop, which runs on your
  own computer;
- the **Docker image**, which anyone can run on their own server.

## In short

- **No accounts, no logins, no cookies.** The server never asks who you are.
- **Your conversation stays with your AI assistant.** The server receives only
  the search requests your assistant sends it, never the conversation itself.
- **Search terms are not stored.** The hosted endpoint answers each request and
  keeps no record of what was searched.
- **The web server keeps a short technical log**: IP address, time, and which
  address was requested. Old entries are overwritten automatically.
- **No analytics, no advertising, no tracking, no profiling.** Nothing is sold
  or shared.
- **The desktop extension runs on your computer.** Your searches never leave
  it.

## Who is responsible

The IWAC MCP server is maintained by **Frédérick Madore** (University of
Bayreuth), editor of the Islam West Africa Collection. The hosted endpoint runs
on the server that hosts the IWAC website, at the Leibniz-Zentrum Moderner
Orient (ZMO), Berlin.

**Contact:** frederick.madore@uni-bayreuth.de, or open an issue at
[github.com/fmadore/iwac-mcp-server/issues](https://github.com/fmadore/iwac-mcp-server/issues).
Do not put personal details in a public issue; write by email instead.

## What this policy does not cover

- **Your AI assistant.** Claude, ChatGPT and other assistants process your
  conversation under their own privacy policies, for example
  [Anthropic's](https://www.anthropic.com/legal/privacy) and
  [OpenAI's](https://openai.com/policies/privacy-policy). They decide what to
  send to this server.
- **The IWAC website** (`islam.zmo.de`) and ZMO's network, which follow
  [ZMO's privacy policy](https://www.zmo.de/datenschutz).
- **Hugging Face**, which hosts the dataset and the search model, and follows
  [its own privacy policy](https://huggingface.co/privacy).

## 1. The hosted endpoint (`islam.zmo.de/mcp`)

### What the server receives

When your assistant uses the IWAC connector, it sends the server a **tool
call**: the name of a tool (for example a keyword search) and its arguments,
such as search terms, filters, dates, or the identifier of an item to read.
Your assistant writes these arguments from your conversation, so they may
contain words you typed. Avoid asking for searches that contain personal
information you do not want to leave your assistant.

The server does **not** receive your conversation, your name, your email
address, your account with the AI provider, or any file you uploaded to it.

### How a request is handled

The server answers each request from its own copy of the **public** IWAC
dataset, in memory, and sends the result back. It is stateless: it issues no
session identifier, and it keeps nothing about a request once it has answered.
Semantic ("by meaning") search encodes the query on the same server, with an
openly published model; the query text is not sent to any outside service.

The hosted endpoint serves only public data. It needs no login and accepts no
personal access token.

### What is logged

- **Web server access log.** For every HTTP request, the web server (nginx)
  records the IP address of the connecting computer, the date and time, the
  request method and path (for example `POST /mcp`), the response status and
  size, the referring page, and the client's user-agent string. It does **not**
  record the body of the request, so **tool arguments and search terms are not
  logged**.
  - When you use the connector through Claude or ChatGPT, the connecting
    computer is the AI provider's server, so the log holds its address, not
    yours.
  - When a client on your own machine connects directly (Claude Code, MCP
    Inspector, a browser-based tool), the log holds your IP address.
- **Application log.** The server logs its own start-up, data downloads and
  errors. It does not log search requests. An unexpected internal error is
  logged with its technical error message.
- **Rate limiting.** To protect the service from abuse, the web server counts
  requests per IP address. These counters are held in memory only and are not
  written to disk.

### How long logs are kept

Logs are kept in size-limited files on the server. The web server's log holds
at most about 1 GB for the whole IWAC website, and the application log about
30 MB. When a file is full, the oldest entries are deleted automatically.
Logs are not backed up, archived, combined with other data, or used for
statistics or profiling. They are read only to keep the service running and
secure, and to investigate faults or abuse.

Requests also pass through ZMO's network on their way to the server, under
[ZMO's privacy policy](https://www.zmo.de/datenschutz).

### Discovery files

The public files `https://islam.zmo.de/mcp/server-card` and
`https://islam.zmo.de/.well-known/ai-catalog.json` (and `ard.json`) describe the
server to clients. They contain no personal data, and requests for them are
logged like any other request.

## 2. The desktop extension (Claude Desktop)

The desktop extension runs entirely on your computer:

- **Searches never leave your computer**, semantic search included. Nothing is
  sent to the maintainer or to ZMO.
- **Downloads from Hugging Face.** On first use, and when the dataset changes,
  the extension downloads the dataset (about 265 MB) and, for semantic search,
  the query model (about 350 MB) from `huggingface.co`. Hugging Face sees your
  IP address, as with any download. The files are cached in
  `~/.iwac-mcp/cache/` unless you choose another folder; delete it at any time.
- **Optional Hugging Face token.** If you enable the private full-text dataset,
  the extension sends your token **only to Hugging Face**, to download that
  dataset. Claude Desktop stores it as a sensitive setting. It is never sent to
  the maintainer or to anyone else.
- **No telemetry.** The extension reports no usage, crashes or statistics.

## 3. Self-hosted copies

Anyone may run the Docker image on their own server. The operator of that copy
is responsible for it, not the maintainer. The server's defaults are those
described above. An operator can also send semantic-search queries to an
embedding service of their choosing (`IWAC_EMBEDDING_PROVIDER=local`); this is
off by default and is not used by the hosted endpoint.

## 4. Interactive views

In assistants that support interactive views (MCP Apps), some tools display
charts, a map or a research workbench inside the conversation. These views load
nothing from the internet: no map tiles, fonts, scripts or trackers. The links
they show (to `islam.zmo.de`, Wikidata, ORCID or OpenAlex) are opened only if
you click them.

## 5. Personal data in the collection

IWAC is an archive of press articles, publications, documents and photographs,
some of which name living people. That material is published on the IWAC
website and is outside the scope of this policy, which concerns data about the
people who **use** the server. Questions or requests about a person named in the
collection can be sent to the contact address above.

## 6. Children

The server is a research tool for a general audience. It has no accounts and
does not knowingly collect personal data from anyone, including children.

## 7. Legal basis and your rights

The hosted endpoint is operated in Germany, and the EU General Data Protection
Regulation (GDPR) applies. The web server's logs are processed on the basis of
a legitimate interest (Article 6(1)(f) GDPR) in operating the service and
keeping it secure.

You have the right to request access to, correction or erasure of your personal
data, to restrict or object to its processing, and to lodge a complaint with a
data protection supervisory authority. The logs contain IP addresses but no
names, so to find entries about you we need the IP address you used and the
approximate time of your requests. Write to the contact address above.

## 8. Changes to this policy

Changes are published on this page, with a new date at the top. The full
history is in the
[repository's Git history](https://github.com/fmadore/iwac-mcp-server/commits/main/docs/privacy.md).
