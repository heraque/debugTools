# Security

Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/heraque/debugTools/security/advisories/new), not in public issues.

Only the latest release gets fixes.

Things that count as vulnerabilities here:

- a way to run commands or pass extra arguments to `ping`, `mtr`, `traceroute`, `whois` or `curl` through tool input;
- a way to call the HTTP transport without a valid `MCP_API_KEY`;
- a way to make either image run as root or gain privileges.

The MCP server is a network probe by design: anyone holding the API key can make it connect to any host and port it can reach, including private addresses. That is expected behavior, not a bug. See "Security" in [mcp-server/README.md](mcp-server/README.md#security).
