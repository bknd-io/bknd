import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { createApp } from "core/test/utils";
import * as proto from "data/prototype";
import type { CreateAppConfig } from "App";
import { disableConsoleLog, enableConsoleLog } from "core/utils/test";

beforeAll(disableConsoleLog);
afterAll(enableConsoleLog);

function makeApp(schema: any, roles: any) {
   return createApp({
      config: {
         data: schema.toJSON(),
         auth: {
            enabled: true,
            jwt: { secret: "secret" },
            guard: { enabled: true },
            roles,
         },
      } satisfies Partial<CreateAppConfig["config"]>,
   });
}

function refSchema() {
   return proto.em(
      {
         users: proto.entity("users", { name: proto.text() }),
         posts: proto.entity("posts", {
            title: proto.text(),
            secret: proto.text(),
         }),
         comments: proto.entity("comments", {
            text: proto.text(),
            secret: proto.text({ hidden: true }),
         }),
      },
      ({ relation }, { users, posts, comments }) => {
         relation(comments).manyToOne(posts);
         relation(comments).manyToOne(users);
      },
   );
}

describe("security follow-up regressions", () => {
   it("read-by-reference validates child fields and enforces server constraints independently of user $or", async () => {
      const app = makeApp(refSchema(), {
         guest: {
            is_default: true,
            permissions: [
               { permission: "system.access.api" },
               { permission: "data.entity.read" },
            ],
         },
      });
      await app.build();

      const [p1, p2] = await app.em
         .mutator("posts")
         .insertMany([
            { title: "p1", secret: "parent-secret-1" },
            { title: "p2", secret: "parent-secret-2" },
         ])
         .then((r) => r.data);
      const [, c2] = await app.em
         .mutator("comments")
         .insertMany([
            { text: "t1", secret: "child-secret-1", posts_id: p1.id },
            { text: "t2", secret: "child-secret-2", posts_id: p2.id },
         ])
         .then((r) => r.data);

      // hidden child field must be rejected via reference endpoint too
      {
         const res = await app.server.request(
            `/api/data/entity/posts/${p2.id}/comments?where=` +
               encodeURIComponent(JSON.stringify({ secret: { $eq: "child-secret-2" } })),
         );
         expect(res.status).toBe(422);
      }

      // unqualified child field should work (validated against child entity)
      {
         const res = await app.server.request(
            `/api/data/entity/posts/${p2.id}/comments?where=` +
               encodeURIComponent(JSON.stringify({ text: "t2" })),
         );
         expect(res.status).toBe(200);
         expect(await res.json().then((r: any) => r.data)).toEqual([c2]);
      }

      // top-level $or cannot leak rows belonging to another parent
      {
         const res = await app.server.request(
            `/api/data/entity/posts/${p2.id}/comments?where=` +
               encodeURIComponent(JSON.stringify({ $or: { "comments.text": "t1" } })),
         );
         expect(res.status).toBe(200);
         expect(await res.json().then((r: any) => r.data)).toEqual([]);
      }
   });

   it("read-by-reference enforces child entity read permission", async () => {
      const app = makeApp(refSchema(), {
         guest: {
            is_default: true,
            permissions: [
               { permission: "system.access.api" },
               {
                  permission: "data.entity.read",
                  effect: "deny",
                  policies: [{ condition: { entity: "posts" }, effect: "allow" }],
               },
            ],
         },
      });
      await app.build();

      const post = await app.em
         .mutator("posts")
         .insertOne({ title: "p", secret: "s" })
         .then((r) => r.data);
      await app.em.mutator("comments").insertOne({ text: "secret-comment", posts_id: post.id });

      const direct = await app.server.request("/api/data/entity/comments");
      expect(direct.status).toBe(403);

      const byRef = await app.server.request(`/api/data/entity/posts/${post.id}/comments`);
      expect(byRef.status).toBe(403);
   });

   it("evaluates hidden-field filter policies in SQL for read-by-reference, update one and delete one", async () => {
      const schema = () =>
         proto.em(
            {
               posts: proto.entity("posts", {
                  title: proto.text(),
                  secret: proto.text({ hidden: true }),
               }),
               comments: proto.entity("comments", {
                  text: proto.text(),
               }),
            },
            ({ relation }, { posts, comments }) => {
               relation(comments).manyToOne(posts);
            },
         );

      const makePolicyApp = (filter: any) =>
         makeApp(schema(), {
            guest: {
               is_default: true,
               permissions: [
                  { permission: "system.access.api" },
                  {
                     permission: "data.entity.read",
                     policies: [{ condition: { entity: "posts" }, effect: "filter", filter }],
                  },
                  {
                     permission: "data.entity.update",
                     policies: [{ condition: { entity: "posts" }, effect: "filter", filter }],
                  },
                  {
                     permission: "data.entity.delete",
                     policies: [{ condition: { entity: "posts" }, effect: "filter", filter }],
                  },
               ],
            },
         });

      // $ne policy: rows where secret === "blocked" must NOT be allowed
      {
         const app = makePolicyApp({ secret: { $ne: "blocked" } });
         await app.build();
         const [blocked, ok] = await app.em
            .mutator("posts")
            .insertMany([
               { title: "blocked", secret: "blocked" },
               { title: "ok", secret: "ok" },
            ])
            .then((r) => r.data);
         await app.em
            .mutator("comments")
            .insertMany([
               { text: "blocked-comment", posts_id: blocked.id },
               { text: "ok-comment", posts_id: ok.id },
            ]);

         // PATCH blocked row must be denied and unchanged
         {
            const res = await app.server.request(`/api/data/entity/posts/${blocked.id}`, {
               method: "PATCH",
               headers: { "Content-Type": "application/json" },
               body: JSON.stringify({ title: "hacked" }),
            });
            expect(res.status).toBe(403);
            const row = await app.em.repo("posts").findId(blocked.id).then((r) => r.data);
            expect(row.title).toBe("blocked");
         }

         // PATCH allowed row succeeds
         {
            const res = await app.server.request(`/api/data/entity/posts/${ok.id}`, {
               method: "PATCH",
               headers: { "Content-Type": "application/json" },
               body: JSON.stringify({ title: "updated" }),
            });
            expect(res.status).toBe(200);
         }

         // DELETE blocked row denied, allowed row succeeds
         {
            const res = await app.server.request(`/api/data/entity/posts/${blocked.id}`, {
               method: "DELETE",
            });
            expect(res.status).toBe(403);
            const res2 = await app.server.request(`/api/data/entity/posts/${ok.id}`, {
               method: "DELETE",
            });
            expect(res2.status).toBe(200);
         }

         // read-by-reference parent hidden filter
         {
            const app2 = makePolicyApp({ secret: { $ne: "blocked" } });
            await app2.build();
            const [blocked2, ok2] = await app2.em
               .mutator("posts")
               .insertMany([
                  { title: "blocked", secret: "blocked" },
                  { title: "ok", secret: "ok" },
               ])
               .then((r) => r.data);
            await app2.em
               .mutator("comments")
               .insertMany([
                  { text: "blocked-comment", posts_id: blocked2.id },
                  { text: "ok-comment", posts_id: ok2.id },
               ]);

            expect(
               (await app2.server.request(`/api/data/entity/posts/${blocked2.id}/comments`))
                  .status,
            ).toBe(404);
            expect(
               (await app2.server.request(`/api/data/entity/posts/${ok2.id}/comments`)).status,
            ).toBe(200);
         }
      }

      // $eq policy: hidden field matching must not falsely deny
      {
         const app = makePolicyApp({ secret: { $eq: "ok" } });
         await app.build();
         const post = await app.em
            .mutator("posts")
            .insertOne({ title: "post", secret: "ok" })
            .then((r) => r.data);
         await app.em.mutator("comments").insertOne({ text: "c", posts_id: post.id });

         const byRef = await app.server.request(`/api/data/entity/posts/${post.id}/comments`);
         expect(byRef.status).toBe(200);

         const patch = await app.server.request(`/api/data/entity/posts/${post.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: "changed" }),
         });
         expect(patch.status).toBe(200);
      }
   });

   it("honors policy conditions that reference the id in read-by-reference", async () => {
      const app = makeApp(refSchema(), {
         guest: {
            is_default: true,
            permissions: [
               { permission: "system.access.api" },
               {
                  permission: "data.entity.read",
                  policies: [
                     {
                        condition: { entity: "posts" },
                        effect: "filter",
                        filter: { id: { $eq: 1 } },
                     },
                  ],
               },
            ],
         },
      });
      await app.build();

      const [p1, p2] = await app.em
         .mutator("posts")
         .insertMany([
            { title: "p1", secret: "s1" },
            { title: "p2", secret: "s2" },
         ])
         .then((r) => r.data);
      await app.em
         .mutator("comments")
         .insertMany([
            { text: "c1", posts_id: p1.id },
            { text: "c2", posts_id: p2.id },
         ]);

      expect((await app.server.request(`/api/data/entity/posts/${p1.id}`)).status).toBe(200);
      expect((await app.server.request(`/api/data/entity/posts/${p2.id}`)).status).toBe(404);
      expect(
         (await app.server.request(`/api/data/entity/posts/${p1.id}/comments`)).status,
      ).toBe(200);
      expect(
         (await app.server.request(`/api/data/entity/posts/${p2.id}/comments`)).status,
      ).toBe(404);
   });

   it("applies joined-entity RLS filters with actual SQL aliases for custom relations", async () => {
      const schema = proto.em(
         {
            authors: proto.entity("authors", {
               name: proto.text(),
            }),
            posts: proto.entity("posts", {
               title: proto.text(),
            }),
            categories: proto.entity("categories", {
               name: proto.text(),
            }),
            attachments: proto.entity("attachments", {
               path: proto.text(),
            }),
         },
         ({ relation }, { authors, posts, categories, attachments }) => {
            relation(posts).manyToOne(authors, { mappedBy: "author" });
            relation(categories).polyToMany(attachments, { mappedBy: "items" });
         },
      );

      const app = makeApp(schema, {
         guest: {
            is_default: true,
            permissions: [
               { permission: "system.access.api" },
               {
                  permission: "data.entity.read",
                  policies: [
                     {
                        condition: { entity: "authors" },
                        effect: "filter",
                        filter: { name: { $eq: "alice" } },
                     },
                     {
                        condition: { entity: "attachments" },
                        effect: "filter",
                        filter: { path: { $eq: "pub" } },
                     },
                  ],
               },
            ],
         },
      });
      await app.build();

      const [alice, bob] = await app.em
         .mutator("authors")
         .insertMany([{ name: "alice" }, { name: "bob" }])
         .then((r) => r.data);
      const [pAlice, pBob] = await app.em
         .mutator("posts")
         .insertMany([
            { title: "alice-post", author_id: alice.id },
            { title: "bob-post", author_id: bob.id },
         ])
         .then((r) => r.data);

      // custom mappedBy join must not SQL error and must apply joined RLS
      {
         const res = await app.server.request("/api/data/entity/posts?join=author");
         expect(res.status).toBe(200);
         const data = await res.json().then((r: any) => r.data);
         expect(data).toEqual([pAlice]);
      }

      // custom mappedBy read-by-reference must work and enforce parent RLS
      {
         const res = await app.server.request(`/api/data/entity/authors/${alice.id}/posts`);
         expect(res.status).toBe(200);
         const data = await res.json().then((r: any) => r.data);
         expect(data).toEqual([pAlice]);

         const blocked = await app.server.request(`/api/data/entity/authors/${bob.id}/posts`);
         expect(blocked.status).toBe(404);
      }

      // nested `with` must also enforce the related entity's RLS
      {
         const res = await app.server.request("/api/data/entity/posts/query", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ with: { author: {} } }),
         });
         expect(res.status).toBe(200);
         const data = await res.json().then((r: any) => r.data);
         expect(data.find((p: any) => p.id === pAlice.id).author.name).toBe("alice");
         expect(data.find((p: any) => p.id === pBob.id).author).toBeNull();
      }

      const [catPub, catHidden] = await app.em
         .mutator("categories")
         .insertMany([{ name: "pub-cat" }, { name: "hidden-cat" }])
         .then((r) => r.data);
      await app.em.mutator("attachments").insertMany([
         {
            path: "pub",
            reference: "categories.items",
            entity_id: catPub.id,
         },
         {
            path: "hidden",
            reference: "categories.items",
            entity_id: catHidden.id,
         },
      ]);

      // polymorphic custom mappedBy join must not SQL error and must apply joined RLS
      {
         const res = await app.server.request("/api/data/entity/categories?join=items");
         expect(res.status).toBe(200);
         const data = await res.json().then((r: any) => r.data);
         expect(data.map((c: any) => c.id)).toEqual([catPub.id]);
      }

      // a where predicate on the joined alias cannot leak rows outside joined RLS
      {
         const res = await app.server.request(
            "/api/data/entity/categories?join=items&where=" +
               encodeURIComponent(JSON.stringify({ "attachments.path": "hidden" })),
         );
         expect(res.status).toBe(200);
         expect(await res.json().then((r: any) => r.data)).toEqual([]);
      }
   });
});
