import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createApp } from "core/test/utils";
import { disableConsoleLog, enableConsoleLog } from "core/utils";
import { registries } from "index";
import { StorageLocalAdapter } from "adapter/node/storage/StorageLocalAdapter";
import * as proto from "data/prototype";
import type { McpServer } from "bknd/utils";

beforeAll(() => {
   disableConsoleLog();
   registries.media.register("local", StorageLocalAdapter);
});
afterAll(enableConsoleLog);

async function makeApp(permissions: string[]) {
   const app = createApp({
      config: {
         data: proto
            .em({
               temp: proto.entity("temp", {}),
            })
            .toJSON(),
         media: {
            enabled: true,
            adapter: {
               type: "local",
               config: { path: "./" },
            },
         },
         auth: {
            enabled: true,
            jwt: { secret: "secret" },
            guard: { enabled: true },
            roles: {
               guest: {
                  is_default: true,
                  permissions: ["system.access.api", "system.mcp", ...permissions].map(
                     (permission) => ({ permission }),
                  ),
               },
            },
         },
         server: {
            mcp: {
               enabled: true,
            },
         },
      },
   });
   await app.build();
   await app.getMcpClient().ping();
   const server = app.mcp!;
   server.setLogLevel("error");
   return { app, server };
}

async function callTool(server: McpServer, name: string, args: any, expectSuccess?: boolean) {
   const res = await server.handle(
      {
         jsonrpc: "2.0",
         method: "tools/call",
         params: { name, arguments: args },
      },
      new Request("http://localhost"),
   );
   const result = res.result as any;
   const text = result?.content?.[0]?.text ?? "";
   if (expectSuccess) {
      expect(result?.isError).toBeFalsy();
      return JSON.parse(text);
   }
   return { isError: !!result?.isError, text };
}

function expectPermissionDenied(res: { isError: boolean; text: string }) {
   expect(res.isError).toBe(true);
   expect(res.text).toMatch(/not granted|Permission/i);
}

describe("mcp config permissions", () => {
   test("$record remove with return_config requires configRead and does not mutate on denial", async () => {
      const { app, server } = await makeApp(["system.config.write"]);

      expectPermissionDenied(
         await callTool(server, "config_data_entities_remove", {
            key: "temp",
            return_config: true,
         }),
      );
      expect(app.toJSON().data.entities?.temp).toBeDefined();

      // without return_config, configWrite alone is sufficient
      const res = await callTool(
         server,
         "config_data_entities_remove",
         { key: "temp" },
         true,
      );
      expect(res.success).toBe(true);
      expect(app.toJSON().data.entities?.temp).toBeUndefined();
   });

   test("$schema update checks return_config/secrets permissions before mutating", async () => {
      const { app, server } = await makeApp(["system.config.write", "system.config.read"]);
      const before = (app.toJSON().media.adapter as any).config.path;

      expectPermissionDenied(
         await callTool(server, "config_media_adapter_update", {
            value: { type: "local", config: { path: "./evil" } },
            return_config: true,
            secrets: true,
         }),
      );
      expect((app.toJSON().media.adapter as any).config.path).toBe(before);

      const { app: app2, server: server2 } = await makeApp(["system.config.write"]);
      const before2 = (app2.toJSON().media.adapter as any).config.path;
      expectPermissionDenied(
         await callTool(server2, "config_media_adapter_update", {
            value: { type: "local", config: { path: "./evil" } },
            return_config: true,
         }),
      );
      expect((app2.toJSON().media.adapter as any).config.path).toBe(before2);
   });

   test("$record add/update check return_config configRead before mutating", async () => {
      const { app, server } = await makeApp(["system.config.write"]);

      expectPermissionDenied(
         await callTool(server, "config_data_entities_add", {
            key: "new_entity",
            value: {},
            return_config: true,
         }),
      );
      expect(app.toJSON().data.entities?.new_entity).toBeUndefined();

      const beforeName = app.toJSON().data.entities?.temp?.config?.name;
      expectPermissionDenied(
         await callTool(server, "config_data_entities_update", {
            key: "temp",
            value: { config: { name: "Changed" } },
            return_config: true,
         }),
      );
      expect(app.toJSON().data.entities?.temp?.config?.name).toBe(beforeName);
   });

   test("$object update checks return_config configRead before mutating", async () => {
      const { app, server } = await makeApp(["system.config.write"]);
      const before = (app.toJSON().media.storage as any).body_max_size;

      expectPermissionDenied(
         await callTool(server, "config_media_update", {
            value: { storage: { body_max_size: 12345 } },
            return_config: true,
         }),
      );
      expect((app.toJSON().media.storage as any).body_max_size).toBe(before);
   });

   test("get with secrets requires configReadSecrets", async () => {
      const { server } = await makeApp(["system.config.read"]);
      expectPermissionDenied(await callTool(server, "config_auth_get", { secrets: true }));
   });
});
