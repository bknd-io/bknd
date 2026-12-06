import { afterAll, describe, expect, test } from "bun:test";
import { Entity, EntityManager } from "data/entities";
import { JsonField, TextField } from "data/fields";
import { getDummyConnection } from "./helper";

const { dummyConnection, afterAllCleanup } = getDummyConnection();
afterAll(afterAllCleanup);

describe("sort by nested JSON field", async () => {
   const nodes = new Entity("nodes", [new TextField("title"), new JsonField("metadata")]);

   const em = new EntityManager([nodes], dummyConnection);

   await em.schema().sync({ force: true });

   await em.mutator(nodes).insertOne({ title: "a", metadata: { size: 30 } });
   await em.mutator(nodes).insertOne({ title: "b", metadata: { size: 5 } });
   await em.mutator(nodes).insertOne({ title: "c", metadata: { size: 100 } });

   test("sort ascending by metadata.size orders numerically", async () => {
      const query = await em.repository(nodes).findMany({
         sort: { by: "metadata.size", dir: "asc" },
      });

      expect(query.data?.map((row) => row.title)).toEqual(["b", "a", "c"]);
   });

   test("sort descending by metadata.size orders numerically", async () => {
      const query = await em.repository(nodes).findMany({
         sort: { by: "metadata.size", dir: "desc" },
      });

      expect(query.data?.map((row) => row.title)).toEqual(["c", "a", "b"]);
   });

   test("sort by a dotted path on a non-JSON field is rejected", async () => {
      expect(() =>
         em.repository(nodes).getValidOptions({ sort: { by: "title.foo", dir: "asc" } }),
      ).toThrow(`Invalid sort field "title.foo"`);
   });

   test("sort by an unknown field is still rejected", async () => {
      expect(() =>
         em.repository(nodes).getValidOptions({ sort: { by: "nope", dir: "asc" } }),
      ).toThrow(`Invalid sort field "nope"`);
   });

   test("sort by a plain field still works", async () => {
      const query = await em.repository(nodes).findMany({
         sort: { by: "id", dir: "desc" },
      });

      expect(query.data?.map((row) => row.title)).toEqual(["c", "b", "a"]);
   });
});
