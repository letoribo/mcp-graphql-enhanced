# mcp-graphql-enhanced
[![Glama](https://glama.ai/mcp/servers/@letoribo/mcp-graphql-enhanced/badge)](https://glama.ai/mcp/servers/@letoribo/mcp-graphql-enhanced)

[![mcp-graphql-enhanced MCP server](https://glama.ai/mcp/servers/letoribo/mcp-graphql-enhanced/badges/score.svg)](https://glama.ai/mcp/servers/letoribo/mcp-graphql-enhanced)[![Smithery Listed](https://img.shields.io/badge/smithery-listed-ff5601?style=flat&logo=rocket&logoColor=white)](https://smithery.ai/servers/letoribo/mcp-graphql-enhanced)[![npm version](https://img.shields.io/npm/v/@letoribo/mcp-graphql-enhanced?style=flat-square)](https://www.npmjs.com/package/@letoribo/mcp-graphql-enhanced)[![MCP Registry](https://img.shields.io/badge/MCP_Registry-io.github.letoribo%2Fmcp--graphql--enhanced-007ec6?style=flat-square)](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.letoribo%2Fmcp-graphql-enhanced/versions/latest)[![Agent Trust Fabric](https://trust.redthreadsec.com/badge/mcp/io.github.letoribo/mcp-graphql-enhanced.svg)](https://trust.redthreadsec.com/v/mcp/io.github.letoribo/mcp-graphql-enhanced)[![M8ven Verified](https://m8ven.ai/badge/mcp/letoribo/mcp-graphql-enhanced?variant=verified)](https://m8ven.ai/mcp/letoribo/mcp-graphql-enhanced?s=readme)[![jsDelivr](https://data.jsdelivr.com/v1/package/npm/@letoribo/mcp-graphql-enhanced/badge)](https://www.jsdelivr.com/package/npm/@letoribo/mcp-graphql-enhanced)[![Green AI](https://img.shields.io/badge/Green_AI---98%25_token_overhead-2ea44f?style=flat-square&logo=leaf&logoColor=white)](https://github.com/letoribo/mcp-graphql-enhanced/discussions/8)[![Live Playground](https://shields.io/badge/Live_Playground-Schema_Compressor-58a6ff?style=flat-square&logo=graphql&logoColor=magenta)](https://letoribo.github.io/mcp-graphql-enhanced/)

An **enhanced MCP (Model Context Protocol) server for GraphQL** that fixes real-world interoperability issues between LLMs and GraphQL APIs.
> Drop-in replacement for `mcp-graphql` — with dynamic headers, robust variables parsing, and zero breaking changes.

#### 🎯 What is mcp-graphql-enhanced?
`mcp-graphql-enhanced` is a high-performance, federated GraphQL gateway designed to act as a workhorse for LLM agents. It bridges the gap between massive, complex GraphQL ecosystems and the context-limited environment of AI assistants. Unlike standard "all-or-nothing" introspection tools that crash under the weight of large schemas (like GitHub's or enterprise-grade Neo4j graphs), this server provides surgical control over how your agent perceives and interacts with your data.

#### 💡 Why do you need it?
If you have ever seen the `<error>Tool result is too large</error>` while trying to introspect your API, you are already hitting the limits of standard MCP implementations. Here is why `mcp-graphql-enhanced` is a practical choice for professional environments:

* **Avoid the 1MB Ceiling:** It shifts the responsibility for scope from the server to the caller. Instead of a unilateral "everything or nothing" dump, you get a **compact domain manifest** (collapsing boilerplate `Input`/`Enum`/`Scalar` types and grouping large mutation sets by verb) plus granular control via `filter`, `typeNames`, and `typeDepth`.
* **Surgical Precision:** Search across root queries, mutations, and `Type.field` paths with `filter` (prioritizing core domain entities), or selectively introspect only the nodes you need (`Repository`, `User`, `Message`), keeping your context window clean and your LLM focused.
* **Predictability over Immunity:** It doesn't promise "unlimited" capacity—it promises predictability. In enterprise systems, you need a tool that lets you navigate the graph surgically and fail predictably if you overstep, rather than a "black box" that dies on you the moment the schema grows.
* **Constant Footprint vs. Tool Explosion:** Static REST-wrapped MCP servers face an inherent completeness paradox—exposing dozens of hand-crafted tools consumes tens of thousands of transport tokens on `tools/list` while still leaving large parts of the underlying API unreachable. With zero API-specific wrapper code, `mcp-graphql-enhanced` exposes **100% of any GraphQL schema**—queries, mutations, and real-time WebSocket subscriptions—through three lean primitives (`introspect-schema` + `query-graphql` + `subscribe-graphql`) at a sub-1K `tools/list` transport footprint, and automatically supports new fields the moment the upstream schema evolves.

> **Demonstration (Full-Graph Coverage & Maintainer Discussion — `v4.x`):** Compare the two-tool GraphQL approach (`v4.x`) against static REST tool catalogs on live GitHub API workloads, including architectural feedback from GitHub MCP maintainer `@SamMorrowDrums`:
> 🔗 Context Window & Token Overhead Benchmark ([GitHub Discussion #3891](https://github.com/github/github-mcp-server/discussions/3891))

#### 📊 Live Cross-Platform Benchmarks (`Atlassian / Bitbucket` · `GitHub` · `GitLab`)

Real-world token footprints measured in Claude Desktop across the three major Git/DevOps GraphQL ecosystems:

| Benchmark / Case Study | Scope Executed | Measured Footprint | Discussion |
| :--- | :--- | :--- | :--- |
| **Taming the Mega-Schema: Atlassian GraphQL Gateway (Bitbucket)** | Full schema discovery + cursor pagination across **135 repositories** (`3` pages) + self-healing on `BadOperationNameException` | **14,785 tokens** *(45.1 KB wire traffic, `<1%` of full AGG SDL)* | [Discussion #17](https://github.com/letoribo/mcp-graphql-enhanced/discussions/17) |
| **Above Vendor Silos: GitLab + GitHub Multi-Node Federation** | Simultaneous cross-platform audit of **8 PRs/MRs** (with diff stats) + **37 releases** across two schemas in one instance | **~11,500 tokens** *(vs. `~70k–130k` for dual vendor MCP servers)* | [Discussion #16](https://github.com/letoribo/mcp-graphql-enhanced/discussions/16) |
| **Progressive Schema Disclosure & Transport Benchmark (`v5.2.0`)** | Live GitHub GraphQL API workloads vs. official `github-mcp-server` | **1,617 tokens** *(vs. `67,487` tokens — **41.7× smaller**)* | [Discussion #8](https://github.com/letoribo/mcp-graphql-enhanced/discussions/8)

## 💬 Community & Support

* **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/letoribo/mcp-graphql-enhanced/issues)
* **Questions & Architecture Discussions:** [GitHub Discussions](https://github.com/letoribo/mcp-graphql-enhanced/discussions)

This is the best place to share feedback, report issues, or suggest new "enhanced" features for the bridge.

## ✨ Key Enhancements
* ✅ **Real-Time GraphQL Subscriptions (`graphql-ws`, since v5.5.0)** — Subscribe to live GraphQL WebSocket streams via `subscribe-graphql` (`subscribe`, `wait`, `poll`, `list`, `unsubscribe`) with a bounded ring-buffer (50 events/stream), federated root-field routing, `graphql://subscriptions/{subscriptionId}` MCP resources, and built-in WebSocket proxying in GraphiQL 3.
* ✅ **Hybrid Schema + Endpoint Stitching (since v5.1.0)** — Combine a local or remote SDL `SCHEMA` file with a live `ENDPOINT` simultaneously: introspect and validate AST against the unified supergraph contract while routing live queries and mutations to `ENDPOINT`.
* ✅ **Dynamic Endpoint Switching** — Hot-swap targets on the fly directly via tool arguments without restarting the server or losing session context.
* ✅ **Built-in GraphiQL IDE** — Visual playground at / (or /graphql, /graphiql) with pre-configured headers for instant testing and introspection.
* ✅ **Dual Transport** — Supports both **STDIO** (for local CLI/client tools) and **HTTP/JSON-RPC** (for external/browser clients).
* ✅ **Dynamic headers** — pass `Authorization`, `X-API-Key`, etc., via tool arguments (no config restarts)
* ✅ **Robust variables parsing** — fixes `“Query variables must be a null or an object”` error
* ✅ **Smart introspection** — returns a compact domain manifest (grouping mutations by verb and collapsing boilerplate `Input`/`Enum`/`Scalar` types), supports keyword search across queries, mutations, and `Type.field` paths (via `filter`), selective SDL retrieval (via `typeNames`), and recursive depth control (via `typeDepth`).
* ✅ **Full MCP compatibility** — works with **Claude Desktop**, **Groq Desktop**, **Google Antigravity**, **Glama**, **Gemini CLI**, **Hermes Agent** and any standard MCP client
* ✅ **Secure by default** — mutations disabled unless explicitly enabled
* ✅ **Dynamic Schema Evolution** — Smart diagnostics and gap analysis for servers that regenerate GraphQL types on-the-fly (like Neo4j).
* ✅ **Deep Observability** — Automatic Cypher extraction and cleaning from GraphQL extensions.

### 🔍 Compact Domain Manifest & Substring Filtering (`v5.2.0+`)

When introspecting massive schemas (like GitHub's 1MB+ GraphQL API) or federated multi-node setups, calling `introspect-schema` without arguments returns a **token-efficient domain overview** instead of dumping thousands of boilerplate types:
* **Action-Grouped Mutations:** Large mutation sets are grouped by verb prefix (`update* (72), create* (34), delete* (30)...`).
* **Domain-First Entity Filtering:** `Input`, `Enum`, `Scalar`, and high-frequency suffix groups (`*Payload`, `*Edge`, `*Connection`) are collapsed out of the initial overview while remaining fully queryable.
* **Targeted Substring Search (`filter`):** Pass `filter: "<keyword>"` (e.g., `filter: "discussion"`) to search across root queries, mutations, types, and `Type.field` paths—with core domain entities ranked first.
* **Deterministic Conflict Disambiguation:** Overlapping type names across federated endpoints (such as `User` or `Repository`) are automatically separated by origin node (`User_from_localhost_6274`, `User_from_localhost_6275`) with `_meta.origin_node` attribution.

## 🔥 Dynamic Endpoint Switching
The bridge allows LLMs or clients to dynamically target different GraphQL endpoints at runtime within a single session without requiring server restarts or configuration changes.

Simply pass the optional `endpoint` parameter in `query-graphql` or `introspect-schema`:
* **Zero Downtime**: Hot-swaps the underlying schema and clears internal caches instantly.
* **Context Preservation**: Keeps the MCP connection open while shifting queries between different environments (e.g., switching from a Discord ingest node to a Neo4j graph database).

## 🚀 Federated Multi-Node Architecture (since v3.9.1)

The server operates as a Federated GraphQL Gateway capable of querying multiple independent GraphQL environments through a single endpoint.

* **Zero Breaking Changes**: If you provide a single URL in `ENDPOINT`, the server behaves exactly as before.

* **Federated Capability Discovery**: During startup, all configured endpoints are introspected to build a federated manifest used for routing, relevance analysis, and node selection.

* **Stable Runtime Introspection**: Direct GraphQL introspection queries (`__schema`, `__type`) are always resolved against the first configured endpoint. This preserves a consistent schema model and avoids corruption caused by merging independent introspection trees.

* **Selective Node Routing**: The federated manifest is consulted before execution to determine whether a query is relevant to a node, reducing unnecessary requests and improving performance.

* **Schema-Adaptive Broadcasts**: Queries are automatically pruned against each participating schema before execution. Unsupported fields and empty selection branches are removed on a per-node basis, allowing a single query to operate across heterogeneous GraphQL environments.

* **Smart Aggregation**: When multiple comma-separated URLs are provided, the server broadcasts queries, aggregates responses, and performs universal deep object-level deduplication.

* **Conflict Handling**: Structural differences between identically named types across nodes are detected and exposed safely.

* **Unified Graph Experience**: Independent GraphQL systems can be queried through a single endpoint, including combinations such as GitHub GraphQL, Neo4j GraphQL, and custom GraphQL APIs.

* **Bypass Free Tier Limits**: Useful for Free Tier cloud databases (for example Neo4j Aura). Data can be distributed across multiple instances while remaining queryable through a single federated gateway.

#### Proof of Concept:
See a real-world demonstration of multi-node federated orchestration in action, where Claude Desktop executes a cross-API workflow (`GitHub Discussions` + `Discord`) through a credential-free `stdio` umbrella gateway:
🔗 **[Zero-Trust Federated GraphQL Proxy (GitHub + Discord)](https://github.com/letoribo/mcp-graphql-enhanced/discussions/7)** — Live video recording and unedited Claude Desktop trace with zero auth tokens in `claude_desktop_config.json`.

#### 💡 Use Case: Bridging WSL and Windows (PowerShell)
A common challenge for Windows developers is the network isolation between the Windows Subsystem for Linux (WSL) and the host OS. This feature allows you to bridge these two worlds into a "Unified Nervous System".  

Example configuration for Claude Desktop:
```bash
{
  "ENDPOINT": "http://DESKTOP-NAME.local:2311/graphql,http://127.0.0.1:4000/graphql"
}
```
*   **Hybrid Ecosystem**: Seamlessly query and aggregate data across Windows-native processes (PowerShell) and Linux-based environments (WSL).  

*   **mDNS Support**: By using .local addresses, the bridge automatically resolves the host machine's IP from within the WSL environment.  

*   **Transparent Aggregation**: The AI assistant interacts with a single unified schema, unaware that the data is being fetched from different operating systems simultaneously.

## 🔍 Advanced Observability & Cypher
The bridge provides deep insights into how the LLM interacts with your graph database. 

### 🕸️ Automated Cypher Extraction
For GraphQL server implementations that return query execution plans (like `@neo4j/graphql`), the bridge automatically:
1. **Detects** `extensions.cypher` in the response.
2. **Sanitizes** the output by stripping internal headers (like `CYPHER 5` or empty `PARAMS`).
3. **Injects** a clean Cypher block directly into the tool's output for the AI to analyze.

> **Note:** This feature requires your GraphQL server to be configured to include debug information in the response extensions.

---
## 🎨 Visual Command Center (GraphiQL)
Unlike standard MCP servers, this one provides a visual interface for humans. When running with `ENABLE_HTTP=true`, you can open a full-featured **GraphiQL IDE** in your browser.

* **Endpoint:** `http://localhost:6274/` (or /graphql, /graphiql)
* **Headers:** Environment `HEADERS` (like GitHub tokens) are applied server-side and are never embedded in the GraphiQL page.

## 💻 HTTP / Dual Transport

This server runs in **dual transport mode**, supporting both the standard **STDIO** communication (used by most MCP clients) and an **HTTP JSON-RPC** endpoint on port `6274`.

This allows external systems, web applications, and direct `curl` commands to access the server's tools with **live request logging** in your terminal (`[HTTP-RPC]` logs).


| **Endpoint** | **Method** | **Description** |
| :--- | :--- | :--- |
| `/graphiql` | `GET` | Human Interface: The visual GraphQL IDE (with live `graphql-ws` subscription support). |
| `/graphql` | `WS` | WebSocket proxy (`graphql-ws` protocol) routing browser subscriptions to the active or federated upstream node. |
| `/manifest` | `GET` | Browser-friendly Domain Manifest inspector (`text/plain` or `application/json`). Supports `?endpoint=`, `?filter=`, `?typeNames=`, and `?typeDepth=` query params. |
| `/mcp` | `POST` | The main JSON-RPC 2.0 endpoint for tool execution. |
| `/health` | `GET` | Simple health check, returns `{ status: 'ok' }`. |

### 🛡️ HTTP Security
* **Loopback by default:** the HTTP server binds to `127.0.0.1`. It binds to `0.0.0.0` only when the platform sets `PORT` (Render, Railway) or when running inside Docker. Requests whose `Host` header is not `localhost` / `127.0.0.1` / `[::1]` are refused on a loopback bind (DNS-rebinding protection).
* **CORS allowlist:** browser requests are accepted only from `http(s)://localhost`, `http(s)://127.0.0.1`, `http(s)://[::1]` (any port), `app://` (desktop apps such as `mcp-graphiql`), or the deployment's own origin (same host as the `Host` header). Requests with no `Origin` header (CLI, `curl`, `mcp-remote`, server-side Node `fetch`) are unaffected. A POST or preflight from any other origin gets `403`.
* **`null` and `file://` origins are refused:** any website can send `Origin: null` from a sandboxed iframe, including to a server bound to `127.0.0.1` on your own machine, so allowing it would let any page drive your tools.
* **No inbound auth on public deployments:** when bound publicly, anyone who can reach the port can call the tools with your `HEADERS`. Put access control in front of it (platform auth, private network).

### Resolving Port Conflicts (EADDRINUSE) and Automatic Port Selection

The server defaults to port `6274`. If you encounter an `EADDRINUSE: address already in use :::6274` error (common in local development due to stale processes), the server will automatically find the next available port (up to 10 attempts, not spawning multiple servers).

This ensures the server starts successfully even when the default is blocked. **Always check the server logs for the final bound port** (e.g., `[HTTP] Started server on http://localhost:6275`) if your `curl` or client tool fails on the default `6274`.

To **force a specific port** (e.g., for guaranteed external firewall settings), you can still explicitly set the `MCP_PORT` environment variable:

```bash
MCP_PORT=8080 npx @letoribo/mcp-graphql-enhanced
```

### Testing the HTTP Endpoint
You can test the endpoint using `curl` as long as the server is running (e.g., via `npm run dev`):
#### Test the health check (assuming the server bound to the default or found the next available port)
```bash
curl http://localhost:6274/health
```
#### Testing the JSON-RPC Transport
```
curl -X POST http://localhost:6274/mcp  \
-H "Content-Type: application/json"  \
-d '{
  "jsonrpc":"2.0",
  "method":"tools/list",
  "params":{},
  "id":1
}'

curl -X POST http://localhost:6274/mcp \
-H "Content-Type: application/json" \
-d '{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "introspect-schema",
    "arguments": {}
  },
  "id": 2
}'

curl -X POST http://localhost:6274/mcp \
-H "Content-Type: application/json" \
-d '{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "introspect-schema",
    "arguments": {
      "endpoint": "https://mcp-neo4j-discord.vercel.app/api/graphiql"
    }
  },
  "id": 3
}'

curl -X POST http://localhost:6274/mcp \
-H "Content-Type: application/json" \
-d '{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "introspect-schema",
    "arguments": {
      "typeNames": ["User", "Message"]
    }
  },
  "id": 4
}'

curl -X POST http://localhost:6274/mcp \
-H "Content-Type: application/json" \
-d '{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "introspect-schema",
    "arguments": {
      "typeNames": ["Message"],
      "typeDepth": 4
    }
  },
  "id": 5
}'

# Substring Search Across Manifest (`filter`)
curl -X POST http://localhost:6274/mcp \
-H "Content-Type: application/json" \
-d '{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "introspect-schema",
    "arguments": {
      "filter": "discussion"
    }
  },
  "id": 6
}'

curl -X POST http://localhost:6274/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "query-graphql",
      "arguments": {
        "query": "{ guildChannels(guild_id: \"1312302100125843476\") { name id topic } }"
      }
    },
    "id": 7
  }'

# Executing query with dynamic endpoint switching
curl -X POST http://localhost:6274/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "query-graphql",
      "arguments": {
        "endpoint": "https://mcp-neo4j-discord.vercel.app/api/graphiql",
        "query": "{ getGuilds { name } }"
      }
    },
    "id": 8
  }'

# Targeted introspection with depth control and dynamic endpoint switching
curl -X POST http://localhost:6274/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "introspect-schema",
      "arguments": {
        "endpoint": "https://mcp-neo4j-discord.vercel.app/api/graphiql",
        "typeNames": ["Message"],
        "typeDepth": 1
      }
    },
    "id": 9
  }'


# Dry-run query validation without network execution (v5.3.0+)
curl -X POST http://localhost:6274/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "query-graphql",
      "arguments": {
        "query": "{ country(code: \"UA\") { name capital } }",
        "validateOnly": true
      }
    },
    "id": 10
  }'

# Read native MCP Resource graphql://manifest (v5.3.0+)
curl -X POST http://localhost:6274/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "resources/read",
    "params": {
      "uri": "graphql://manifest"
    },
    "id": 11
  }'

# Open a GraphQL WebSocket subscription stream (v5.5.0+)
curl -X POST http://localhost:6274/mcp \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "subscribe-graphql",
      "arguments": {
        "action": "subscribe",
        "query": "subscription { beatHit { layerId target note } }"
      }
    },
    "id": 12
  }'
```
 (using port 6275 if 6274 was busy)
```
curl -X POST http://localhost:6275/mcp -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"query-graphql","arguments":{"query":"query { __typename }"}},"id":1}'
```
GET /manifest
```
# Public / unauthenticated endpoint
curl "https://mcp-graphql-enhanced-0d8c6a.dockhold.app/manifest?endpoint=https://paradiddles-system.vercel.app/api/graphql"

# Authenticated endpoint (optional Authorization or X-GraphQL-Authorization header)
curl -H "Authorization: Bearer github_pat_..." \
  "https://mcp-graphql-enhanced-0d8c6a.dockhold.app/manifest?endpoint=https://api.github.com/graphql&filter=tree"

curl -H "Authorization: Bearer github_pat_..." \
  "https://mcp-graphql-enhanced-0d8c6a.dockhold.app/manifest?endpoint=https://api.github.com/graphql&typeNames=Tree&typeDepth=1"
```

#### 🔍 Use the official MCP Inspector to test your server live:
```
npx @modelcontextprotocol/inspector \
  -e ENDPOINT=https://api.example.com/graphql \
  npx @letoribo/mcp-graphql-enhanced
```
### Environment Variables
> **Note:** As of version 1.0.0, command line arguments have been replaced with environment variables.

| Environment Variable | Description | Default |
| :--- | :--- | :--- |
| `ENDPOINT` | GraphQL endpoint(s). Supports comma-separated list. | `""` *(Safe offline fallback mode with built-in Tips & Tricks)* |
| `HEADERS` | JSON string containing headers for requests | `{}` |
| `ALLOW_MUTATIONS` | Enable mutation operations (disabled by default) | `false` |
| `NAME` | Name of the MCP server | `mcp-graphql-enhanced` |
| `SCHEMA` | Path to a local GraphQL schema file or URL | - |
| `MCP_PORT` | Port for the HTTP/JSON-RPC server. | `6274` |
| `ENABLE_HTTP` | Enable HTTP transport: `auto` (default), `true`, or `false` | `auto` |
**Note on `ENABLE_HTTP`:** 
- `auto` (default): Automatically enables HTTP only when running in MCP Inspector.
- `true`: Always enable HTTP server
- `false`: Disable HTTP server completely
### 🚀 Examples
#### 1. Quick Start
Basic startup in secure offline mode (launches with built-in Tips & Tricks and no external network traffic):
```bash
npx @letoribo/mcp-graphql-enhanced
```
To connect your custom backend, pass the `ENDPOINT` variable:
```
ENDPOINT=https://api.example.com/graphql \
npx @letoribo/mcp-graphql-enhanced
```
#### 2. Configuration & Authentication
Running with custom headers (e.g., for API keys or Bearer tokens).
```
ENDPOINT=https://api.example.com/graphql \
HEADERS='{"Authorization":"Bearer xyz"}' \
npx @letoribo/mcp-graphql-enhanced
```
#### 3. Advanced Integration
**Decoupled Schema Execution (Local or Remote SDL)**

You can run the bridge decoupled from a live GraphQL execution engine by pointing `SCHEMA` to either a local `.graphql` file or a remote raw SDL URL (`http://` or `https://`). 

This mode is particularly useful for:
- **Offline Query Building & AST Validation:** Allow agents to introspect types and validate complex GraphQL queries against a schema contract before a backend is deployed or accessible.
- **Synthetic Data Generation:** Enable agents to inspect domain entities and generate realistic, schema-compliant mock payloads and test fixtures without touching production endpoints.

👉 **See it in action:** Check out this [shared Claude session](https://claude.ai/share/fddccc2a-3682-46ae-b274-227e1e480211) demonstrating how an agent inspects a local SDL schema, designs a service-dependency graph, and executes clean multi-step mutations.

**Using a local `.graphql` file:**
```
SCHEMA=./schema.graphql \
npx @letoribo/mcp-graphql-enhanced
```
**Fetching a remote public SDL (via raw URL):**
```
SCHEMA=https://raw.githubusercontent.com/graphql/swapi-graphql/master/schema.graphql \
npx @letoribo/mcp-graphql-enhanced
```
**Fetching a remote private SDL (via HEADERS or Query Token):**

Option A: Using HTTP headers
```
SCHEMA=https://raw.githubusercontent.com/letoribo/private-repo/refs/heads/master/api/schema.graphql \
HEADERS='{"Authorization": "Bearer ghp_your_token"}' \
npx @letoribo/mcp-graphql-enhanced
```
Option B: Using a query parameter token
```
SCHEMA=https://raw.githubusercontent.com/letoribo/private-repo/refs/heads/master/api/schema.graphql?token=GHSAT0AAAAAAEBD6K7HA3MCVCS2Q7QPAVFI2X4S7UA \
npx @letoribo/mcp-graphql-enhanced
```

**Hybrid Mode (`SCHEMA` + `ENDPOINT` simultaneously):**

When both `SCHEMA` (local file or remote URL) and `ENDPOINT` are provided, the bridge automatically stitches them into a unified supergraph—merging unique types and root fields (`Query` / `Mutation`) from the live endpoint into your canonical SDL contract (with local/remote SDL definitions taking priority on duplicates):
- **Introspection & AST Validation** run against the stitched contract.
- **Query & Mutation Execution** routes directly to the live `ENDPOINT` without needing per-call `endpoint` overrides.

```bash
SCHEMA=./schema.graphql \
ENDPOINT=https://api.example.com/graphql \
ALLOW_MUTATIONS=true \
npx @letoribo/mcp-graphql-enhanced
```

Enabling Mutations (Writes) Mutations are disabled by default for security. To enable them:
```
ENDPOINT=http://localhost:3000/graphql \
ALLOW_MUTATIONS=true \
npx @letoribo/mcp-graphql-enhanced
```
Multi-Node Architecture (Federation) Aggregating data from multiple sources into a single unified graph.
```
ENDPOINT=https://mcp-discord.vercel.app/api/graphiql,https://mcp-neo4j-discord.vercel.app/api/graphiql \
npx @letoribo/mcp-graphql-enhanced
```
#### 4. Customizing Environment
Example of port configuration and development mode settings.
```
# Change the HTTP port
MCP_PORT=8080 npx @letoribo/mcp-graphql-enhanced

# Test targeted introspection and explore the schema visually:
ENDPOINT=https://api.github.com/graphql \
HEADERS='{"Authorization":"Bearer YOUR_GITHUB_TOKEN"}' \
ENABLE_HTTP=true \
npx @letoribo/mcp-graphql-enhanced

# Then visit http://localhost:6274/graphiql
```
#### 5. Interactive Launch with mcpgql (Recommended)
If you want to skip manual environment variable setup, use our CLI tool available on [npm](https://www.npmjs.com/package/@letoribo/mcpgql).
If installed globally (`npm install -g @letoribo/mcpgql`), simply run:
```
mcpgql
```
Alternatively, you can run it without global installation using:
```
npx @letoribo/mcpgql@latest
```
- **Zero-config start**: Automatic discovery and template initialization.
- **Interactive selection**: Toggle multiple endpoints and permissions on the fly.
- **Bridge mode**: Automatically handles the Federated Bridge setup on localhost:6274.  
### ☁️ Deploy to Cloud
This server is fully containerized and optimized for long-running processes.
### Recommended Hosting
| Platform | Recommended PORT | Notes |
| :--- | :--- | :--- |
| ***Railway*** | `8080` | Set `PORT` in Variables and update Networking ingress port. |
| ***Render*** | `10000` | Set `PORT` in Environment Variables. |
| **Azure Container Apps** | `8080` | Set `PORT` and `ENABLE_HTTP=true` in Environment Variables, then enable Ingress targeting the same port. |
| **Dockhold** | Set by Dockhold (`PORT`) | Set `ENABLE_HTTP=true` and `HOST=0.0.0.0`; `PORT`, `DOCKHOLD_APP_URL`, and `DOCKHOLD_APP_HOSTNAME` are injected automatically. See [Deploying to Dockhold](#deploying-to-dockhold).

#### Quick Azure CLI Deployment

```bash
az containerapp up \
  --name mcp-graphql-enhanced \
  --resource-group mcp-graphql-rg \
  --image ghcr.io/letoribo/mcp-graphql-enhanced:latest \
  --ingress external \
  --target-port 8080 \
  --env-vars ENABLE_HTTP=true PORT=8080
```

[![Deploy on Railway](https://railway.app/button.svg)](https://railway.app/new?template=https://github.com/letoribo/mcp-graphql-enhanced)

**Important:** 
* For hosted environments, you **must** set the environment variable `ENABLE_HTTP=true` in your platform's settings to ensure the HTTP transport layer is active.
* Ensure your hosting provider's public networking settings are configured to route traffic to the port defined in your `PORT` environment variable to avoid `502 Bad Gateway` errors.

#### Deploying to Dockhold

Dockhold builds the root `Dockerfile` from GitHub and serves the bridge over HTTPS. It sets `PORT`, so the server binds to `0.0.0.0` without extra settings.

1. Open the [deploy form](https://app.dockhold.eu/new?repo=https://github.com/letoribo/mcp-graphql-enhanced&ref=oss-mcp-graphql-enhanced) with this repo filled in, or pick your fork.
2. Set the variables:

   | Variable | Value |
   | :--- | :--- |
   | `ENABLE_HTTP` | `true` |
   | `ENDPOINT` | Your GraphQL endpoint(s). |
   | `HEADERS` | Upstream credentials, e.g. `{"Authorization":"Bearer <upstream-token>"}`. Add it as a secret, not as a plain variable: in the **Secrets** list under **Environment** on the deploy form, or later with **New secret** on the app's **Variables** page. |
   | `ALLOW_MUTATIONS` | Leave unset (`false`) unless clients need to write. |

3. Make the app private: on the app's **Access** page, set visibility to **Private** and create a token. Requests without the token get `401` before they reach the bridge. Without this step, anyone with the URL can call the tools with your `HEADERS`. Private apps need a paid Dockhold plan (December 2026, see [pricing](https://dockhold.eu/pricing)). On a public app, leave `HEADERS` unset.
4. Connect a client with the token in the `Authorization` header.

   Claude Code:

   ```bash
   claude mcp add --transport http graphql https://<your-app>.dockhold.app/mcp \
     --header "Authorization: Bearer <access-token>"
   ```

   Claude Desktop, through `mcp-remote`:

   ```json
   {
     "mcpServers": {
       "mcp-graphql-enhanced": {
         "command": "npx",
         "args": [
           "mcp-remote",
           "https://<your-app>.dockhold.app/mcp",
           "--header",
           "Authorization:${AUTH_HEADER}"
         ],
         "env": { "AUTH_HEADER": "Bearer <access-token>" }
       }
     }
   }
   ```

**Upstream credentials on a private app:** `Authorization` carries the access token, so it cannot also carry an upstream token. Keep upstream credentials in `HEADERS`, or pass them in the tools' `headers` argument.

**Trust boundary:** TLS ends at Dockhold's edge, so the access token and any credentials a client sends with a request are readable there. The bridge's own log sanitizing covers the bridge's logs, not the edge. The same holds for any host that terminates TLS in front of the bridge.

More on access tokens: [Dockhold private apps](https://dockhold.eu/docs/concepts/private-apps).

### ⚠️ Concurrent Cloud Usage & Dynamic Endpoints

While `mcp-graphql-enhanced` supports switching target endpoints on the fly via the optional `endpoint` argument, keep state mutability in mind when running in hosted/shared environments (e.g., Render, Railway, Dockhold):

* **State Isolation:** Providing an `endpoint` argument dynamically updates the active graph context for the server instance.
* **Best Practice for Concurrent Cloud Requests:** If multiple clients, agent sessions, or automated workers share the same cloud instance, **always pass the `endpoint` explicitly in every tool call** (`query-graphql`, `introspect-schema`) and in `GET /manifest` requests (`?endpoint=...`, with optional `Authorization` / `X-GraphQL-Authorization` headers for protected endpoints).
* **Preventing Context Drift:** Relying on the implicitly cached endpoint in a shared environment can lead to race conditions where a concurrent call from another session switches the active upstream URL under your feet.

### 🌐 Public Live Gateways (Hosted SSE/HTTP Bridges)

If you want to test the bridge instantly without running local Node.js processes, use our hosted cloud endpoints:

[![Cloudflare Workers](https://img.shields.io/badge/cloudflare-deployed-F38020?style=flat&logo=cloudflare&logoColor=white&labelColor=555)](https://mcp-graphql-enhanced.letoribo.workers.dev/mcp)
[![Vercel Deployment](https://img.shields.io/badge/vercel-deployed-4c1?style=flat&logo=vercel&logoColor=white&labelColor=555)](https://mcp-graphql-enhanced.vercel.app/mcp)

| Platform | Edge Runtime | Public MCP Endpoint |
| :--- | :--- | :--- |
| **Cloudflare Workers** | Workers V8 (Global Edge) | [`mcp-graphql-enhanced.letoribo.workers.dev/mcp`](https://mcp-graphql-enhanced.letoribo.workers.dev/mcp) |
| **Vercel** | Node.js Serverless | [`mcp-graphql-enhanced.vercel.app/mcp`](https://mcp-graphql-enhanced.vercel.app/mcp) |

> **Note:** Public gateways operate in shared environments. Remember to supply your explicit `endpoint` and `headers` in tool calls to ensure request isolation.

### 🖥️ Claude Desktop Configuration Examples
You can connect Claude Desktop to your GraphQL API using either the npx package (recommended for simplicity) or the Docker image (ideal for reproducibility and isolation).
### ✅ Option 1: Using npx
```bash
{
  "mcpServers": {
    "mcp-graphql-enhanced": {
      "command": "npx",
      "args": ["@letoribo/mcp-graphql-enhanced"],
      "env": {
        "ENDPOINT": "https://your-api.com/graphql"
      }
    }
  }
}
```
### 🐳 Option 2: Using Docker (auto-pull supported)
```bash
{
  "mcpServers": {
    "mcp-graphql-enhanced": {
      "command": "sh",
      "args": [
        "-c",
        "docker run --rm -i -e ENDPOINT=$ENDPOINT -e HEADERS=$HEADERS -e ALLOW_MUTATIONS=$ALLOW_MUTATIONS ghcr.io/letoribo/mcp-graphql-enhanced:main"
      ],
      "env": {
        "ENDPOINT": "https://your-api.com/graphql",
        "HEADERS": "{\"Authorization\": \"Bearer YOUR_TOKEN\"}",
        "ALLOW_MUTATIONS": "false"
      }
    }
  }
}
```
### 🧪 Option 3: Using node with local build (for development)
If you’ve cloned the repo and built the project (npm run build → outputs to dist/):
```bash
{
  "mcpServers": {
    "mcp-graphql-enhanced": {
      "command": "node",
      "args": ["dist/index.js"],
      "env": {
        "ENDPOINT": "https://your-api.com/graphql",
        "ALLOW_MUTATIONS": "true"
      }
    }
  }
}
```
## 🖥️ Live Playground Integration (`mcp-graphiql`)
Ever wished your GraphQL queries generated inside Claude Desktop or Antigravity would auto-populate directly into your GraphiQL playground in real time?

`@letoribo/mcp-graphql-enhanced` provides an HTTP/SSE bridge to [mcp-graphiql](https://github.com/letoribo/mcp-graphiql). Whenever your AI agent calls `query-graphql`, the payload streams instantly into an active GraphiQL tab, while `introspect-schema` hot-reloads and updates the Docs explorer in real time when switching endpoints.
## Resources (since v5.3.0)
- **`graphql://manifest`** (`federated-manifest`, `text/plain`): Exposes the ultra-compact Federated Domain Manifest as a native MCP resource. Clients like Claude Desktop or Cursor can attach `@graphql://manifest` directly into the prompt context for zero-turn schema awareness (~98%+ smaller than raw introspection).
- **`graphql://subscriptions/{subscriptionId}`** (`subscription-stream-buffer`, `application/json`, since v5.5.0): Native MCP resource template exposing the bounded ring-buffer of an active WebSocket subscription without draining it. Emits `notifications/resources/list_changed` and `notifications/resources/updated` as live events arrive.
- **HTTP Mirror (`GET /manifest`, since v5.4.0):** In dual-transport HTTP mode, the exact same manifest can be opened directly in any browser at `http://localhost:6274/manifest` (with optional `?endpoint=`, `?filter=`, `?typeNames=`, and `?typeDepth=` parameters).
## Available Tools
The server provides three core tools covering the entire GraphQL specification (`Query`, `Mutation`, and `Subscription`):
1. **introspect-schema**: Retrieves a compact domain manifest, searches matching schema elements, or extracts lean JSON type definitions for specific types and root fields. Use this first to navigate the graph structure.
  - ***Arguments:***
    - `filter` *(optional, string)*: Case-insensitive substring filter to search matching root queries, mutations, types, and `Type.field` paths in the manifest (prioritizing core domain entities).
    - `typeNames` *(optional, array)*: List of specific types or root fields to introspect (e.g., `["User", "Message"]`, max 20). Returns lean JSON definitions (omitting null descriptions, empty arguments, and redundant leaf fields) and automatically disambiguates overlapping type names across federated nodes (`<Type>_from_<origin>`).
    - `typeDepth` *(optional, number)*: Controls the recursion level of nested fields (Default: `2`). 
      > **Note:** `typeDepth` is only functional when `typeNames` is provided to narrow the scope.
    - `endpoint` *(optional, string)*: Target GraphQL HTTP/HTTPS URL to dynamically switch endpoint on the fly before executing introspection.
    - `headers` *(optional, string)*: JSON stringified object of custom HTTP headers (e.g., `'{"Authorization": "Bearer token"}'`).
    - **Note:** Compact manifest discovery, `filter`, and scoped introspection (`typeNames` and `typeDepth`) work across live endpoints, standalone SDL files (`SCHEMA`), and hybrid `SCHEMA` + `ENDPOINT` setups.
2. **query-graphql**: Execute GraphQL queries against the endpoint. By default, mutations are disabled unless `ALLOW_MUTATIONS` is set to `true`.
  - ***Arguments:***
    - `query` *(required, string)*: The GraphQL query or mutation string.
    - `variables` *(optional, string)*: JSON stringified object of variables.
    - `endpoint` *(optional, string)*: Target GraphQL HTTP/HTTPS URL to dynamically switch endpoint on the fly before executing query.
    - `headers` *(optional, string)*: JSON stringified object of custom HTTP headers (e.g., `'{"Authorization": "Bearer token"}'`).
    - `validateOnly` *(optional, boolean)*: Dry-run validation flag (default: `false`). When `true`, validates query syntax, arguments, and field types against cached node schemas without sending any network request.
3. **subscribe-graphql** *(since v5.5.0)*: Manage real-time GraphQL WebSocket subscriptions (`graphql-ws` protocol) with a bounded event ring-buffer (up to 50 events per stream) and automatic federated node routing.
  - ***Arguments:***
    - `action` *(optional, string)*: Lifecycle operation — `"subscribe"` (opens a WS stream and returns `subscriptionId`), `"wait"` (blocks up to `timeoutMs` until the next event arrives, ideal for sequential agent turns), `"poll"` (drains all buffered events received since last check), `"list"` (lists active streams), or `"unsubscribe"` (closes the WebSocket and frees resources).
    - `query` *(optional, string)*: GraphQL `subscription` document string (required for `action: "subscribe"`, e.g., `'subscription { beatHit { layerId target note } }'`).
    - `variables` *(optional, string)*: JSON-encoded string of GraphQL operation variables.
    - `subscriptionId` *(optional, string)*: Target subscription ID returned by `action: "subscribe"` (required for `"wait"`, `"poll"`, and `"unsubscribe"`).
    - `timeoutMs` *(optional, number)*: Maximum wait time in milliseconds for `action: "wait"` (default: `15000`, range: `500–60000`).
    - `endpoint` *(optional, string)*: Target GraphQL HTTP/WS URL overriding the default `ENDPOINT`.
    - `headers` *(optional, string)*: JSON-encoded string of extra `connectionParams` / auth headers (enforced by the same `ENDPOINT` scope rules as HTTP requests).

💡 Note: Dynamic Headers vs Static env
Previously, auth tokens had to be hardcoded statically at startup inside the configuration's "env" block (e.g., in claude_desktop_config.json).

With the optional headers argument added directly to query-graphql and introspect-schema, you get total dynamic control:
* Keep Secrets in Your Terminal: You don't have to feed your private tokens (like GitHub PATs or Bearer keys) directly into Claude's prompt or static setup. Just set "ENABLE_HTTP": "true", run your cURL commands or local scripts directly in the terminal, and pass headers there. Any headers passed at runtime will override static tokens from your config file. Otherwise, Claude might just laugh at you for sharing your raw secret tokens in the chat!
* On-the-Fly Switching: You can dynamically inject different auth headers per request or per endpoint right at execution time without restarting the MCP server.

## 🔒 Security & Privacy Notice

> **No Implicit External Traffic:**
> We removed the hardcoded default endpoint (previously pointing to our official demo graph endpoint, which automated security scanners flagged as an unchosen third-party host). 
> 
> If no `ENDPOINT` environment variable is explicitly provided, the bridge no longer initiates any network requests. Instead, it securely boots into an **offline local fallback mode** powered by an embedded schema with built-in documentation and Tips & Tricks. Zero data leaks, zero scanner warnings.

### Core Security Guidelines:
* **Mutations Disabled by Default:** Operations that modify persistent state are blocked out-of-the-box unless `ALLOW_MUTATIONS=true` is explicitly set.
* **Input Validation:** Always validate `HEADERS` and `SCHEMA` inputs in production environments.
* **Transport Credentials:** Use HTTPS endpoints and short-lived authorization tokens where possible.

## Customize for your own server
This is a very generic implementation where it allows for complete introspection and for your users to do whatever (including mutations). If you need a more specific implementation I'd suggest to just create your own MCP and lock down tool calling for clients to only input specific query fields and/or variables. You can use this as a reference.

---

> **Note on Contributors**
>
> Claude Code was **not** used in this project. If you're curious how Claude ended up as a co-author via custom MCP architecture, feel free to ask!