import "dotenv/config";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import axios from "axios";

const LOKI_URL_PROD = "https://grafana.fungamer.io/grafana/api/datasources/proxy/uid/loki";
const LOKI_URL = process.env.LOKI_URL ?? LOKI_URL_PROD;
const LOKI_USER = process.env.LOKI_USER;
const LOKI_PASSWORD = process.env.LOKI_PASSWORD;

if (!LOKI_USER || !LOKI_PASSWORD) {
  console.error("LOKI_USER and LOKI_PASSWORD environment variables are required");
  process.exit(1);
}

const server = new Server(
  { name: "loki-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "query_logs",
      description: "Query logs from Loki using LogQL",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: 'LogQL query, e.g. {app="bot-manager"} |= "error"' },
          start: { type: "string", description: "Start time (RFC3339 or Unix ns), default: 1h ago" },
          end: { type: "string", description: "End time (RFC3339 or Unix ns), default: now" },
          limit: { type: "number", description: "Max log lines to return", default: 100 },
        },
        required: ["query"],
      },
    },
    {
      name: "list_labels",
      description: "List all available label names in Loki",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_label_values",
      description: "Get values for a specific Loki label",
      inputSchema: {
        type: "object",
        properties: {
          label: { type: "string", description: "Label name, e.g. app, env, service" },
        },
        required: ["label"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const headers = LOKI_USER && LOKI_PASSWORD
    ? { Authorization: `Basic ${Buffer.from(`${LOKI_USER}:${LOKI_PASSWORD}`).toString("base64")}` }
    : {};

  try {
    if (request.params.name === "query_logs") {
      const { query, start, end, limit = 100 } = request.params.arguments as any;
      const now = Date.now() * 1_000_000;
      const oneHourAgo = (Date.now() - 3_600_000) * 1_000_000;

      const { data } = await axios.get(`${LOKI_URL}/loki/api/v1/query_range`, {
        headers,
        params: {
          query,
          start: start ?? oneHourAgo,
          end: end ?? now,
          limit: Number(limit),
          direction: "backward",
        },
      });

      const lines = data.data.result.flatMap((stream: any) =>
        stream.values.map(([ts, line]: [string, string]) => ({
          timestamp: new Date(Number(ts) / 1_000_000).toISOString(),
          labels: stream.stream,
          line,
        }))
      );

      return {
        content: [{ type: "text", text: JSON.stringify(lines, null, 2) }],
      };
    }

    if (request.params.name === "list_labels") {
      const { data } = await axios.get(`${LOKI_URL}/loki/api/v1/labels`, { headers });
      return {
        content: [{ type: "text", text: JSON.stringify(data.data, null, 2) }],
      };
    }

    if (request.params.name === "get_label_values") {
      const { label } = request.params.arguments as any;
      const { data } = await axios.get(`${LOKI_URL}/loki/api/v1/label/${label}/values`, { headers });
      return {
        content: [{ type: "text", text: JSON.stringify(data.data, null, 2) }],
      };
    }

    throw new Error(`Unknown tool: ${request.params.name}`);
  } catch (err: any) {
    const url = err?.config?.url;
    const status = err?.response?.status;
    const responseData = JSON.stringify(err?.response?.data);
    console.error(`[loki-mcp] ${status} ${url} — ${responseData}`);
    const message = err?.response?.data?.message ?? err?.message ?? String(err);
    return {
      isError: true,
      content: [{ type: "text", text: `Loki error: ${message}` }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
