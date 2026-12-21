import { getPath, s, Tool } from "bknd/utils";
import * as SystemPermissions from "modules/permissions";
import {
   McpSchemaHelper,
   mcpSchemaSymbol,
   type AppToolHandlerCtx,
   type McpSchema,
   type SchemaWithMcpOptions,
} from "./McpSchemaHelper";

type RecordToolAdditionalOptions = {
   get?: boolean;
   add?: boolean;
   update?: boolean;
   remove?: boolean;
};

export interface RecordToolSchemaOptions
   extends s.IRecordOptions,
      SchemaWithMcpOptions<RecordToolAdditionalOptions> {}

const opts = Symbol.for("bknd-mcp-record-opts");

export class RecordToolSchema<
      AP extends s.Schema,
      O extends RecordToolSchemaOptions = RecordToolSchemaOptions,
   >
   extends s.RecordSchema<AP, O>
   implements McpSchema
{
   constructor(name: string, ap: AP, options?: RecordToolSchemaOptions, new_schema?: s.Schema) {
      const { mcp, ...rest } = options || {};
      super(ap, rest as any);

      this[mcpSchemaSymbol] = new McpSchemaHelper(this, name, mcp || {});
      this[opts] = {
         new_schema,
      };
   }

   get mcp(): McpSchemaHelper<RecordToolAdditionalOptions> {
      return this[mcpSchemaSymbol];
   }

   private getNewSchema(fallback: s.Schema = this.additionalProperties) {
      return this[opts].new_schema ?? this.additionalProperties ?? fallback;
   }

   private toolGet(node: s.Node<RecordToolSchema<AP, O>>) {
      return new Tool(
         [this.mcp.name, "get"].join("_"),
         {
            ...this.mcp.getToolOptions("get"),
            inputSchema: s.strictObject({
               key: s
                  .string({
                     description: "key to get",
                  })
                  .optional(),
               secrets: s
                  .boolean({
                     default: false,
                     description: "(optional) include secrets in the response config",
                  })
                  .optional(),
               schema: s
                  .boolean({
                     default: false,
                     description: "(optional) include the schema in the response",
                  })
                  .optional(),
            }),
            annotations: {
               readOnlyHint: true,
               destructiveHint: false,
            },
         },
         async (params, ctx: AppToolHandlerCtx) => {
            const module_name = node.instancePath[0] as string;

            await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configRead, {
               module: module_name,
            });
            if (params.secrets) {
               await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configReadSecrets, {
                  module: module_name,
               });
            }

            const configs = ctx.context.app.toJSON(params.secrets);
            const config = getPath(configs, node.instancePath);

            // @todo: add schema to response
            const schema = params.schema ? this.getNewSchema().toJSON() : undefined;

            if (params.key) {
               if (!(params.key in config)) {
                  throw new Error(`Key "${params.key}" not found in config`);
               }
               const value = getPath(config, params.key);
               return ctx.json({
                  secrets: params.secrets ?? false,
                  module: module_name,
                  key: params.key,
                  value: value ?? null,
                  schema,
               });
            }

            return ctx.json({
               secrets: params.secrets ?? false,
               module: module_name,
               key: null,
               value: config ?? null,
               schema,
            });
         },
      );
   }

   private toolAdd(node: s.Node<RecordToolSchema<AP, O>>) {
      return new Tool(
         [this.mcp.name, "add"].join("_"),
         {
            ...this.mcp.getToolOptions("add"),
            inputSchema: s.strictObject({
               key: s.string({
                  description: "key to add",
               }),
               value: this.getNewSchema(),
               return_config: s
                  .boolean({
                     default: false,
                     description: "If the new configuration should be returned",
                  })
                  .optional(),
            }),
         },
         async (params, ctx: AppToolHandlerCtx) => {
            const module_name = node.instancePath[0] as string;
            const rest = node.instancePath.slice(1);
            const manager = this.mcp.getManager(ctx);

            await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configWrite, {
               module: module_name,
            });
            if (params.return_config) {
               await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configRead, {
                  module: module_name,
               });
            }

            const configs = ctx.context.app.toJSON();
            const config = getPath(configs, node.instancePath);

            if (params.key in config) {
               throw new Error(`Key "${params.key}" already exists in config`);
            }

            await manager
               .mutateConfigSafe(module_name as any)
               .patch([...rest, params.key], params.value);

            const newConfig = params.return_config
               ? getPath(ctx.context.app.toJSON(), node.instancePath)
               : undefined;

            return ctx.json({
               success: true,
               module: module_name,
               action: {
                  type: "add",
                  key: params.key,
               },
               config: newConfig,
            });
         },
      );
   }

   private toolUpdate(node: s.Node<RecordToolSchema<AP, O>>) {
      return new Tool(
         [this.mcp.name, "update"].join("_"),
         {
            ...this.mcp.getToolOptions("update"),
            inputSchema: s.strictObject({
               key: s.string({
                  description: "key to update",
               }),
               value: this.mcp.getCleanSchema(this.getNewSchema(s.object({}))),
               return_config: s
                  .boolean({
                     default: false,
                     description: "If the new configuration should be returned",
                  })
                  .optional(),
            }),
         },
         async (params, ctx: AppToolHandlerCtx) => {
            const module_name = node.instancePath[0] as string;
            const rest = node.instancePath.slice(1);
            const manager = this.mcp.getManager(ctx);

            await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configWrite, {
               module: module_name,
            });
            if (params.return_config) {
               await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configRead, {
                  module: module_name,
               });
            }

            const configs = ctx.context.app.toJSON();
            const config = getPath(configs, node.instancePath);

            if (!(params.key in config)) {
               throw new Error(`Key "${params.key}" not found in config`);
            }

            await manager
               .mutateConfigSafe(module_name as any)
               .patch([...rest, params.key], params.value);

            const newConfig = params.return_config
               ? getPath(ctx.context.app.toJSON(), node.instancePath)
               : undefined;

            return ctx.json({
               success: true,
               module: module_name,
               action: {
                  type: "update",
                  key: params.key,
               },
               config: newConfig,
            });
         },
      );
   }

   private toolRemove(node: s.Node<RecordToolSchema<AP, O>>) {
      return new Tool(
         [this.mcp.name, "remove"].join("_"),
         {
            ...this.mcp.getToolOptions("get"),
            inputSchema: s.strictObject({
               key: s.string({
                  description: "key to remove",
               }),
               return_config: s
                  .boolean({
                     default: false,
                     description: "If the new configuration should be returned",
                  })
                  .optional(),
            }),
         },
         async (params, ctx: AppToolHandlerCtx) => {
            const module_name = node.instancePath[0] as string;
            const rest = node.instancePath.slice(1);
            const manager = this.mcp.getManager(ctx);

            await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configWrite, {
               module: module_name,
            });
            if (params.return_config) {
               await ctx.context.ctx().helper.granted(ctx, SystemPermissions.configRead, {
                  module: module_name,
               });
            }

            const configs = ctx.context.app.toJSON();
            const config = getPath(configs, node.instancePath);

            if (!(params.key in config)) {
               throw new Error(`Key "${params.key}" not found in config`);
            }

            await manager
               .mutateConfigSafe(module_name as any)
               .remove([...rest, params.key].join("."));

            const newConfig = params.return_config
               ? getPath(ctx.context.app.toJSON(), node.instancePath)
               : undefined;

            return ctx.json({
               success: true,
               module: module_name,
               action: {
                  type: "remove",
                  key: params.key,
               },
               config: newConfig,
            });
         },
      );
   }

   getTools(node: s.Node<RecordToolSchema<AP, O>>): Tool<any, any, any>[] {
      const { tools = [], get = true, add = true, update = true, remove = true } = this.mcp.options;

      return [
         get && this.toolGet(node),
         add && this.toolAdd(node),
         update && this.toolUpdate(node),
         remove && this.toolRemove(node),
         ...tools,
      ].filter(Boolean) as Tool<any, any, any>[];
   }
}

export const $record = <const AP extends s.Schema, const O extends RecordToolSchemaOptions>(
   name: string,
   ap: AP,
   options?: s.StrictOptions<RecordToolSchemaOptions, O>,
   new_schema?: s.Schema,
): RecordToolSchema<AP, O> => new RecordToolSchema(name, ap, options, new_schema) as any;
