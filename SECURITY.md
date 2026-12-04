# Segurança

Reporte vulnerabilidades de forma privada pelo [GitHub Security Advisories](https://github.com/heraque/debugTools/security/advisories/new), não em issues públicas.

Só a release mais recente recebe correções.

O que conta como vulnerabilidade aqui:

- um jeito de executar comandos ou passar argumentos extras para `ping`, `mtr`, `traceroute`, `whois` ou `curl` pelo input de uma ferramenta;
- um jeito de chamar o transporte HTTP sem uma `MCP_API_KEY` válida;
- um jeito de fazer qualquer uma das imagens rodar como root ou ganhar privilégios.

O servidor MCP é uma sonda de rede por definição: quem tem a chave consegue fazer ele conectar em qualquer host e porta que ele alcança, inclusive endereços privados. Isso é o comportamento esperado, não um bug. Veja "Segurança" em [mcp-server/README.md](mcp-server/README.md#segurança).
