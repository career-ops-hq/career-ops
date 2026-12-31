# Private remote MCP access

This guide documents a provider-neutral, operator-managed way to reach a CareerOps workspace from a remote MCP client without adding hosted infrastructure to career-ops core. It follows the [project direction](https://github.com/career-ops-hq/career-ops/discussions/904): the workspace, the data and the MCP process stay on a machine the operator controls.

It pairs with the read-only [workspace-mcp plugin](https://github.com/theridgerugby/career-ops-plugin-workspace-mcp), which exposes a workspace over local stdio with four read-only tools: `workspace_summary`, `list_jobs`, `get_job` and `get_application_files`. It has no write tools, no command execution and no document-content reads. Networking stays outside core; this guide describes one way to bridge a remote client to that local stdio process.

## What this is not

- **Not a project-operated service.** No hosted aggregation, shared database or public dashboard is added. The operator owns the machine, the tunnel and the process.
- **Not a Streamable HTTP adapter.** Clients that require an HTTP endpoint are not covered by a stdio bridge. An adapter that adds one is a separate, separately maintained component (a community plugin or its own project). It carries its own authentication, access revocation, origin checks, transport security and compatibility responsibilities, and core does not ship one.
- **Not authorized by the tunnel alone.** A network tunnel carries bytes; it does not establish which tools a caller may use or which workspace they see. Authorization belongs in the bridge and the MCP process.

## Shape of a private bridge

```text
remote client  ->  authenticated private tunnel  ->  bridge on operator's machine
               ->  local stdio MCP server  ->  one fixed workspace
```

1. **The workspace and MCP server stay on the operator's machine.** Start the MCP server with `--code-root` and `--data-root` fixed at process startup, as the plugin's README describes. Those startup arguments, never tool arguments, choose the workspace, so a caller cannot select a different one.
2. **The bridge accepts only an authenticated client over the private tunnel** and speaks MCP stdio to the server process. It should:
   - authenticate each client before any MCP request reaches the server (per-client credentials or mutual TLS, stored outside the workspace);
   - allow the lifecycle and discovery methods `initialize`, `notifications/initialized`, `ping` and `tools/list`; allow `tools/call` only for the read-only tools `workspace_summary`, `list_jobs`, `get_job` and `get_application_files`; reject every other method and tool name;
   - bind to loopback and accept connections only from the operator-managed tunnel, never directly from the public internet;
   - run as a dedicated low-privilege account with filesystem access limited to the workspace files the server needs;
   - stop the server process and refuse further requests when the client disconnects or its access is revoked.
3. **The tunnel is any private, encrypted path the operator runs** (for example a VPN/WireGuard network, an SSH tunnel, or an authenticated tunnel service you operate). Do not publish a public DNS name or an unauthenticated listener for the MCP process.

The remote client receives the same read-only view a local client gets: aggregate tracker and inbox counts, application rows with scores, and the absolute paths and byte sizes of reports, CVs and cover letters. It cannot choose another workspace, read document contents, run commands or mutate state.

## Revocation and disconnection

Disconnecting a client or revoking its credential must stop access at the bridge before a request reaches the server. A disconnected or unauthorized client must receive no workspace data. Disabling the career-ops export hook does not stop a separately launched MCP process: end that process or its bridge session as well.

## Verify with synthetic data first

Before pointing a bridge at a real workspace, test with a temporary fixture containing fictional rows and files:

1. Run the MCP server locally and a client through the bridge.
2. Confirm the client gets the same aggregate counts as a local client.
3. Confirm a request cannot select another workspace, read document contents, run a command or mutate state.
4. Disconnect the client, and separately try an unauthorized credential; confirm no workspace data is returned.
5. Check that the bridge logs each client identity and each refused request.

## Privacy

A local MCP connection gives its client application rows including scores, inbox rows and the absolute paths and byte sizes of reports, CVs and cover letters. A cloud-backed client may send the fields it receives to its model provider under its own settings; review those settings before connecting. career-ops core sends nothing to a remote service for this setup, and the bridge should not add outbound calls of its own. Keep CV and profile data out of the bridge, the tunnel and any third-party service.

## Limits

- Compatibility is the operator's: the client must speak MCP over the bridge's transport. A client that can only launch a local stdio process needs a local bridge or a client that supports forwarding.
- The MCP process and the bridge are an API permission boundary, not an OS sandbox. Run reviewed, trusted code.
- No implementation changes are required in career-ops core for this setup.
