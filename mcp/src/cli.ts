import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {parseCliArgs, TidelineMcpError} from './config.ts';
import {createTidelineMcpServer} from './server.ts';

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2), process.env);
  if (parsed.help) {
    process.stdout.write(parsed.usage);
    process.exit(0);
  }

  const {server, vault} = createTidelineMcpServer(parsed.options);
  await vault.refresh();

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  if (err instanceof TidelineMcpError) {
    process.stderr.write(`[tideline-mcp] ${err.code}: ${err.message}\n`);
  } else {
    process.stderr.write(`[tideline-mcp] FATAL: ${err instanceof Error ? err.message : String(err)}\n`);
  }
  process.exit(1);
});
