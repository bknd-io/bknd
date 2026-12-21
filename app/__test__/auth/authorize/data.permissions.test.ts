import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { createApp } from "core/test/utils";
import type { CreateAppConfig } from "App";
import * as proto from "data/prototype";
import { mergeObject } from "core/utils/objects";
import type { App, DB } from "bknd";
import type { CreateUserPayload } from "auth/AppAuth";
import { disableConsoleLog, enableConsoleLog } from "core/utils/test";

beforeAll(disableConsoleLog);
afterAll(enableConsoleLog);

async function makeApp(config: Partial<CreateAppConfig["config"]> = {}) {
   const app = createApp({
      config: mergeObject(
         {
            data: proto
               .em(
                  {
                     users: proto.systemEntity("users", {}),
                     posts: proto.entity("posts", {
                        title: proto.text(),
                        content: proto.text(),
                     }),
                     comments: proto.entity("comments", {
                        content: proto.text(),
                     }),
                  },
                  ({ relation }, { users, posts, comments }) => {
                     relation(posts).manyToOne(users);
                     relation(comments).manyToOne(posts);
                  },
               )
               .toJSON(),
            auth: {
               enabled: true,
               jwt: {
                  secret: "secret",
               },
            },
         },
         config,
      ),
   });
   await app.build();

   return app;
}

async function createUsers(app: App, users: CreateUserPayload[]) {
   return Promise.all(
      users.map(async (user) => {
         return await app.createUser(user);
      }),
   );
}

async function loadFixtures(app: App, fixtures: Record<string, any[]> = {}) {
   const results = {} as any;
   for (const [entity, data] of Object.entries(fixtures)) {
      results[entity] = await app.em
         .mutator(entity as any)
         .insertMany(data)
         .then((result) => result.data);
   }
   return results;
}

describe("data permissions", async () => {
   const app = await makeApp({
      server: {
         mcp: {
            enabled: true,
         },
      },
      auth: {
         guard: {
            enabled: true,
         },
         roles: {
            guest: {
               is_default: true,
               permissions: [
                  {
                     permission: "system.access.api",
                  },
                  {
                     permission: "data.entity.read",
                     policies: [
                        {
                           condition: {
                              entity: "posts",
                           },
                           effect: "filter",
                           filter: {
                              users_id: { $isnull: 1 },
                           },
                        },
                     ],
                  },
                  {
                     permission: "data.entity.create",
                     policies: [
                        {
                           condition: {
                              entity: "posts",
                           },
                           effect: "filter",
                           filter: {
                              users_id: { $isnull: 1 },
                           },
                        },
                     ],
                  },
                  {
                     permission: "data.entity.update",
                     policies: [
                        {
                           condition: {
                              entity: "posts",
                           },
                           effect: "filter",
                           filter: {
                              users_id: { $isnull: 1 },
                           },
                        },
                     ],
                  },
                  {
                     permission: "data.entity.delete",
                     policies: [
                        {
                           condition: { entity: "posts" },
                        },
                        {
                           condition: { entity: "posts" },
                           effect: "filter",
                           filter: {
                              users_id: { $isnull: 1 },
                           },
                        },
                     ],
                  },
               ],
            },
         },
      },
   });
   const users = [
      { email: "foo@example.com", password: "password" },
      { email: "bar@example.com", password: "password" },
   ];
   const fixtures = {
      posts: [
         { content: "post 1", users_id: 1 },
         { content: "post 2", users_id: 2 },
         { content: "post 3", users_id: null },
      ],
      comments: [
         { content: "comment 1", posts_id: 1 },
         { content: "comment 2", posts_id: 2 },
         { content: "comment 3", posts_id: 3 },
      ],
   };
   await createUsers(app, users);
   const results = await loadFixtures(app, fixtures);

   describe("http", async () => {
      it("read many", async () => {
         // many only includes posts with users_id is null
         const res = await app.server.request("/api/data/entity/posts");
         const data = await res.json().then((r: any) => r.data);
         expect(data).toEqual([results.posts[2]]);

         // same with /query
         {
            const res = await app.server.request("/api/data/entity/posts/query", {
               method: "POST",
            });
            const data = await res.json().then((r: any) => r.data);
            expect(data).toEqual([results.posts[2]]);
         }
      });

      it("read one", async () => {
         // one only includes posts with users_id is null
         {
            const res = await app.server.request("/api/data/entity/posts/1");
            const data = await res.json().then((r: any) => r.data);
            expect(res.status).toBe(404);
            expect(data).toBeUndefined();
         }

         // read one by allowed id
         {
            const res = await app.server.request("/api/data/entity/posts/3");
            const data = await res.json().then((r: any) => r.data);
            expect(res.status).toBe(200);
            expect(data).toEqual(results.posts[2]);
         }
      });

      it("read many by reference", async () => {
         // parent matches RLS filter (users_id IS NULL) => children are readable
         const res = await app.server.request("/api/data/entity/posts/3/comments");
         const data = await res.json().then((r: any) => r.data);
         expect(res.status).toBe(200);
         expect(data).toEqual(results.comments.filter((c: any) => c.posts_id === 3));

         // parent does NOT match RLS filter (users_id IS NOT NULL) => 404
         const res2 = await app.server.request("/api/data/entity/posts/1/comments");
         expect(res2.status).toBe(404);

         // nonexistent parent => 404 as well (no existence oracle)
         const res3 = await app.server.request("/api/data/entity/posts/99999/comments");
         expect(res3.status).toBe(404);
      });

      it("mutation create one", async () => {
         // not allowed
         {
            const res = await app.server.request("/api/data/entity/posts", {
               method: "POST",
               body: JSON.stringify({ content: "post 4" }),
            });
            expect(res.status).toBe(403);
         }
         // allowed
         {
            const res = await app.server.request("/api/data/entity/posts", {
               method: "POST",
               body: JSON.stringify({ content: "post 4", users_id: null }),
            });
            expect(res.status).toBe(201);
         }
      });

      it("mutation update one", async () => {
         // update one: not allowed
         const res = await app.server.request("/api/data/entity/posts/1", {
            method: "PATCH",
            body: JSON.stringify({ content: "post 4" }),
         });
         expect(res.status).toBe(403);

         {
            // update one: allowed
            const res = await app.server.request("/api/data/entity/posts/3", {
               method: "PATCH",
               body: JSON.stringify({ content: "post 3 (updated)" }),
            });
            expect(res.status).toBe(200);
            expect(await res.json().then((r: any) => r.data.content)).toBe("post 3 (updated)");
         }
      });

      it("mutation update many", async () => {
         const umUser = await app.createUser({
            email: "um@test.com",
            password: "password",
         });
         await app.em.mutator("posts").insertOne({
            content: "um-vis",
            users_id: null,
         });
         await app.em.mutator("posts").insertOne({
            content: "um-hid",
            users_id: umUser.id,
         });

         // update many: user where (users_id IS NOT NULL) contradicts the RLS filter
         // (users_id IS NULL). With correct AND semantics, no rows match and nothing
         // is updated. This proves RLS is ANDed with the user where, not merged/overridden.
         const res = await app.server.request("/api/data/entity/posts", {
            method: "PATCH",
            headers: {
               "Content-Type": "application/json",
            },
            body: JSON.stringify({
               update: { content: "post 4" },
               where: { users_id: { $isnull: 0 } },
            }),
         });
         expect(res.status).toBe(200);
         const updated = await res.json().then((r: any) => r.data);
         expect(updated).toEqual([]);

         // verify: RLS-visible row was not changed
         const all = await app.em.repo("posts").findMany({
            select: ["content", "users_id"],
         });
         const visRow = all.data.find((p: any) => p.content === "um-vis");
         expect(visRow.content).toBe("um-vis");
         const hidRow = all.data.find((p: any) => p.content === "um-hid");
         expect(hidRow.content).toBe("um-hid");
      });

      const count = async () => {
         const {
            data: { count: _count },
         } = await app.em.repo("posts").count();
         return _count;
      };
      it("mutation delete one", async () => {
         const initial = await count();

         // delete one: not allowed
         const res = await app.server.request("/api/data/entity/posts/1", {
            method: "DELETE",
         });
         expect(res.status).toBe(403);
         expect(await count()).toBe(initial);

         {
            // delete one: allowed
            const res = await app.server.request("/api/data/entity/posts/3", {
               method: "DELETE",
            });
            expect(res.status).toBe(200);
            expect(await count()).toBe(initial - 1);
         }
      });

      it("mutation delete many", async () => {
         // delete many: not allowed
         const res = await app.server.request("/api/data/entity/posts", {
            method: "DELETE",
            headers: {
               "Content-Type": "application/json",
            },
            body: JSON.stringify({
               where: {},
            }),
         });
         expect(res.status).toBe(200);

         // only deleted posts with users_id is null
         const remaining = await app.em
            .repo("posts")
            .findMany()
            .then((r) => r.data);
         expect(remaining.every((p: any) => p.users_id !== null)).toBe(true);
      });

      it("fn/count applies RLS filter", async () => {
         const countUser = await app.createUser({
            email: "count@test.com",
            password: "password",
         });
         await app.em.mutator("posts").insertMany([
            { content: "cnt-vis", users_id: null },
            { content: "cnt-hid", users_id: countUser.id },
         ]);

         // count with where matching an RLS-visible row: RLS ANDs with user where => 1
         let res = await app.server.request("/api/data/entity/posts/fn/count", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: { $eq: "cnt-vis" } }),
         });
         expect(res.status).toBe(200);
         let { count: _count } = await res.json();
         expect(_count).toBe(1);

         // count with where matching a non-RLS row: RLS ANDs with user where => 0
         res = await app.server.request("/api/data/entity/posts/fn/count", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: { $eq: "cnt-hid" } }),
         });
         expect(res.status).toBe(200);
         ({ count: _count } = await res.json());
         expect(_count).toBe(0);
      });

      it("fn/exists applies RLS filter", async () => {
         const existsUser = await app.createUser({
            email: "exists@test.com",
            password: "password",
         });
         await app.em.mutator("posts").insertMany([
            { content: "ext-vis", users_id: null },
            { content: "ext-hid", users_id: existsUser.id },
         ]);

         // exists for an RLS-visible row
         let res = await app.server.request("/api/data/entity/posts/fn/exists", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: { $eq: "ext-vis" } }),
         });
         expect(res.status).toBe(200);
         let { exists: _exists } = await res.json();
         expect(_exists).toBe(true);

         // exists for a real but non-RLS row: false (RLS ANDs with user where)
         res = await app.server.request("/api/data/entity/posts/fn/exists", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: { $eq: "ext-hid" } }),
         });
         expect(res.status).toBe(200);
         ({ exists: _exists } = await res.json());
         expect(_exists).toBe(false);
      });

      it("top-level $or cannot bypass RLS filter", async () => {
         const orUser = await app.createUser({
            email: "or@test.com",
            password: "password",
         });
         await app.em.mutator("posts").insertOne({
            content: "or-bypass",
            users_id: orUser.id,
         });

         // $or on a column not in the RLS filter.
         // Before the fix: WHERE (<rls>) OR (<attacker>) => row leaked.
         // After the fix: WHERE (<user>) AND (<rls>) => row excluded.
         const res = await app.server.request(
            "/api/data/entity/posts?where=" +
               encodeURIComponent(JSON.stringify({ $or: { content: "or-bypass" } })),
         );
         expect(res.status).toBe(200);
         const data = await res.json().then((r: any) => r.data);
         expect(data).toEqual([]);
      });

      it("hidden read fields are rejected in where", async () => {
         const hiddenApp = await makeApp({
            data: proto
               .em(
                  {
                     posts: proto.entity("posts", {
                        title: proto.text(),
                        secret: proto.text({ hidden: true }),
                     }),
                  },
                  ({ relation }, { posts }) => {},
               )
               .toJSON(),
            auth: {
               enabled: true,
               jwt: { secret: "secret" },
               guard: { enabled: true },
               roles: {
                  guest: {
                     is_default: true,
                     permissions: [
                        { permission: "system.access.api" },
                        { permission: "data.entity.read" },
                     ],
                  },
               },
            },
         });
         await hiddenApp.build();

         await hiddenApp.em.mutator("posts").insertOne({
            title: "visible",
            secret: "hidden-value",
         });

         // filtering by a hidden field must be rejected
         const res = await hiddenApp.server.request(
            "/api/data/entity/posts?where=" +
               encodeURIComponent(JSON.stringify({ secret: { $eq: "hidden-value" } })),
         );
         expect(res.status).toBe(422);
      });

      it("meta.total is bounded by RLS scope", async () => {
         // Insert extra rows that are NOT visible under RLS (users_id != null)
         const totalUser = await app.createUser({
            email: "total@test.com",
            password: "password",
         });
         await app.em.mutator("posts").insertMany([
            { content: "tot-vis", users_id: null },
            { content: "tot-hid-1", users_id: totalUser.id },
            { content: "tot-hid-2", users_id: totalUser.id },
         ]);

         const visibleCount = await app.em
            .repo("posts")
            .count({ users_id: { $isnull: 1 } })
            .then((r) => r.data.count);
         const allCount = await app.em.repo("posts").count().then((r) => r.data.count);

         // Query with a user where + pagination: count is user-filtered,
         // total is RLS-bounded but ignores user where/limit/offset.
         const res = await app.server.request(
            "/api/data/entity/posts?where=" +
               encodeURIComponent(JSON.stringify({ content: "tot-vis" })) +
               "&limit=1",
         );
         expect(res.status).toBe(200);
         const body = (await res.json()) as any;

         expect(body.data.length).toBe(1);
         expect(body.meta.count).toBe(1);
         expect(body.meta.total).toBe(visibleCount);
         expect(body.meta.total).toBeLessThan(allCount);
      });

      it("Mutator rejects hidden read fields in mass update where", async () => {
         // Try to update using a hidden field in where - should be rejected
         // First, create an entity with a hidden field via a separate app
         const hiddenApp = await makeApp({
            data: proto
               .em(
                  {
                     posts: proto.entity("posts", {
                        title: proto.text(),
                        secret: proto.text({ hidden: true }),
                     }),
                  },
                  ({ relation }, { posts }) => {},
               )
               .toJSON(),
            auth: {
               enabled: true,
               jwt: { secret: "secret" },
               guard: { enabled: true },
               roles: {
                  guest: {
                     is_default: true,
                     permissions: [
                        { permission: "system.access.api" },
                        { permission: "data.entity.update" },
                     ],
                  },
               },
            },
         });
         await hiddenApp.build();
         await hiddenApp.em.mutator("posts").insertOne({
            title: "mut-vis",
            secret: "mut-secret",
         });

         const res = await hiddenApp.server.request("/api/data/entity/posts", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
               update: { title: "changed" },
               where: { secret: { $eq: "mut-secret" } },
            }),
         });
         expect(res.status).toBe(422);
      });
   });
});
