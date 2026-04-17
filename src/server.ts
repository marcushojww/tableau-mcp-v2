import { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { normalizeObjectSchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  InitializeRequest,
  ListToolsRequestSchema,
  ServerNotification,
  ServerRequest,
  SetLevelRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

import pkg from '../package.json';
import { getConfig } from './config.js';
import { getTableauServerInfo } from './getTableauServerInfo';
import { setNotificationLevel } from './logging/notification.js';
import { getTableauAuthInfo } from './server/oauth/getTableauAuthInfo';
import { TableauAuthInfo } from './server/oauth/schemas.js';
import { Tool } from './tools/tool.js';
import { TableauRequestHandlerExtra } from './tools/toolContext.js';
import { toolNames } from './tools/toolName.js';
import { toolFactories } from './tools/tools.js';
import { sanitizeJsonSchemaForOpenApi30 } from './server/sanitizeJsonSchema.js';
import { getConfigWithOverrides } from './utils/mcpSiteSettings';
import { Provider } from './utils/provider.js';

export const serverName = 'tableau-mcp';
export const serverVersion = pkg.version;
export const userAgent = `${serverName}/${serverVersion}`;
const LIST_TOOLS_METHOD = 'tools/list';
const EMPTY_OBJECT_JSON_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

export type ClientInfo = InitializeRequest['params']['clientInfo'];

type RegisteredToolLike = {
  title?: string;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: unknown;
  execution?: unknown;
  _meta?: Record<string, unknown>;
  enabled: boolean;
};

export class Server extends McpServer {
  readonly name: string;
  readonly version: string;

  // Note that the McpServer class does expose a (poorly named) "getClientVersion()" method that returns the client info,
  // but the value of the field it returns is only set during the initialization lifecycle request.
  //
  // With HTTP transport, we create a new instance of the Server class for *each* request, so we store the client info
  // provided by the client in its initialization lifecycle request in the session store,
  // and pass it to the constructor with each post-initialization request.
  //
  // With stdio transport, we can use the getClientVersion() method to get the client info.
  private readonly _clientInfo: ClientInfo | undefined;

  get clientInfo(): ClientInfo | undefined {
    return this._clientInfo ?? this.server.getClientVersion();
  }

  constructor({ clientInfo }: { clientInfo?: ClientInfo } = {}) {
    super(
      {
        name: serverName,
        version: serverVersion,
      },
      {
        capabilities: {
          logging: {},
          tools: {},
        },
      },
    );

    this.name = serverName;
    this.version = serverVersion;
    this._clientInfo = clientInfo;
  }

  registerTools = async (tableauAuthInfo?: TableauAuthInfo): Promise<void> => {
    const config = getConfig();

    for (const {
      name,
      description,
      paramsSchema,
      annotations,
      callback,
    } of await this._getToolsToRegister(tableauAuthInfo)) {
      const toolCallback: ToolCallback<typeof paramsSchema> = async (
        args: typeof paramsSchema,
        extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
      ) => {
        const tableauToolCallback = await Provider.from(callback);
        const tableauRequestHandlerExtra: TableauRequestHandlerExtra = {
          ...extra,
          config,
          server: this,
          get tableauAuthInfo() {
            return getTableauAuthInfo(extra.authInfo);
          },
          _userLuid: undefined,
          _siteLuid: undefined,
          getUserLuid() {
            return (
              tableauRequestHandlerExtra._userLuid ??
              getTableauAuthInfo(extra.authInfo)?.userId ??
              ''
            );
          },
          setUserLuid(userLuid: string) {
            tableauRequestHandlerExtra._userLuid = userLuid;
          },
          getSiteLuid() {
            return (
              tableauRequestHandlerExtra._siteLuid ??
              getTableauAuthInfo(extra.authInfo)?.siteId ??
              ''
            );
          },
          setSiteLuid(siteLuid: string) {
            tableauRequestHandlerExtra._siteLuid = siteLuid;
          },
          getConfigWithOverrides: async () =>
            getConfigWithOverrides({ restApiArgs: tableauRequestHandlerExtra }),
        };

        return tableauToolCallback(args, tableauRequestHandlerExtra);
      };

      this.registerTool(
        name,
        {
          description: await Provider.from(description),
          inputSchema: await Provider.from(paramsSchema),
          annotations: await Provider.from(annotations),
        },
        toolCallback,
      );
    }
  };

  registerRequestHandlers = (): void => {
    this.server.setRequestHandler(SetLevelRequestSchema, async (request) => {
      setNotificationLevel(this, request.params.level);
      return {};
    });
  };

  override async connect(transport: Transport): Promise<void> {
    this.installToolsListRequestHandler();
    await super.connect(transport);
  }

  private installToolsListRequestHandler(): void {
    const registeredTools = this.getRegisteredTools();

    this.server.removeRequestHandler(LIST_TOOLS_METHOD);
    this.server.setRequestHandler(ListToolsRequestSchema, async (_request, extra) => {
      const tools = Object.entries(registeredTools)
        .filter(([, tool]) => tool.enabled)
        .map(([name, tool]) => {
          const normalizedInputSchema = normalizeObjectSchema(tool.inputSchema as never);
          const renderedInputSchema = normalizedInputSchema
            ? toJsonSchemaCompat(normalizedInputSchema, {
                strictUnions: true,
                pipeStrategy: 'input',
              })
            : EMPTY_OBJECT_JSON_SCHEMA;

          const toolDefinition: Record<string, unknown> = {
            name,
            title: tool.title,
            description: tool.description,
            inputSchema: sanitizeJsonSchemaForOpenApi30(renderedInputSchema),
            annotations: tool.annotations,
            execution: tool.execution,
            _meta: tool._meta,
          };

          if (tool.outputSchema) {
            const normalizedOutputSchema = normalizeObjectSchema(tool.outputSchema as never);
            if (normalizedOutputSchema) {
              const renderedOutputSchema = toJsonSchemaCompat(normalizedOutputSchema, {
                strictUnions: true,
                pipeStrategy: 'output',
              });
              toolDefinition.outputSchema = sanitizeJsonSchemaForOpenApi30(renderedOutputSchema);
            }
          }

          return toolDefinition;
        });

      const clientInfo = this.clientInfo;
      const payload = { tools };
      const approxBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
      const toolNames = tools.map((tool) => String(tool.name));

      console.log(
        `[tools/list] requestId=${extra.requestId.toString()} sessionId=${extra.sessionId ?? ''} client="${clientInfo?.name ?? 'unknown'}/${clientInfo?.version ?? 'unknown'}" auth=${extra.authInfo ? 'present' : 'absent'}`,
      );
      console.log(
        `[tools/list] returning toolCount=${tools.length} approxBytes=${approxBytes} tools=[${toolNames.join(', ')}]`,
      );
      if (process.env.DEBUG_DUMP_TOOLS_LIST === '1') {
        console.log(`[tools/list:dump] ${JSON.stringify(payload)}`);
      }

      return payload;
    });
  }

  private getRegisteredTools(): Record<string, RegisteredToolLike> {
    const mcpServer = this as unknown as { _registeredTools?: Record<string, RegisteredToolLike> };
    return mcpServer._registeredTools ?? {};
  }

  private _getToolsToRegister = async (
    tableauAuthInfo?: TableauAuthInfo,
  ): Promise<Array<Tool<any>>> => {
    const config = getConfig();
    const configOverrides = await getConfigWithOverrides({
      restApiArgs: {
        server: this,
        tableauAuthInfo,
        disableLogging: true, // MCP server is not connected yet so we can't send logging notifications
      },
    });

    const tableauServerInfo = await getTableauServerInfo(config.server || tableauAuthInfo?.server);

    const { includeTools, excludeTools } = configOverrides;

    const allTools = toolFactories.map((toolFactory) =>
      toolFactory(this, tableauServerInfo.productVersion),
    );
    const toolsToRegister: typeof allTools = [];
    for (const tool of allTools) {
      if (await Provider.from(tool.disabled)) continue;
      if (includeTools.length > 0 && !includeTools.includes(tool.name)) continue;
      if (excludeTools.length > 0 && excludeTools.includes(tool.name)) continue;
      toolsToRegister.push(tool);
    }

    if (toolsToRegister.length === 0) {
      throw new Error(`
          No tools to register.
          Tools available = [${toolNames.join(', ')}].
          EXCLUDE_TOOLS = [${excludeTools.join(', ')}].
          INCLUDE_TOOLS = [${includeTools.join(', ')}]
        `);
    }

    return toolsToRegister;
  };
}

export const exportedForTesting = {
  Server,
};
